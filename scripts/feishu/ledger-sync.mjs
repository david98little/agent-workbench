#!/usr/bin/env node
// 台账 ⇄ 飞书「事项跟进」表 双向同步。
// 台账（~/.task-engine/engine.db）为主；表里改了阶段会在下一轮同步回写台账。
// 三方合并：记住上次推送时的阶段。表里阶段 ≠ 上次推送值 → 视为用户改表，表赢；否则台账变了就推表。
// 用法：node ledger-sync.mjs [--dry-run]
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { resolveLarkCli } from "../lib/larkcli.mjs";

const BASE = (process.env.FEISHU_BASE_TOKEN ?? "");
const TABLE = (process.env.FEISHU_TABLE_ID ?? "");
const NODE = process.execPath;
const LARK_ENTRY = resolveLarkCli();
const HOME = process.env.USERPROFILE ?? process.env.HOME ?? "";
const DB = process.env.TE_DB ?? path.join(HOME, ".task-engine", "engine.db");
const STATE = path.join(HOME, ".task-engine", "state", "ledger-sync.json");
const TE = path.join(HOME, ".task-engine", "bin", "te.mjs");
const DRY = process.argv.includes("--dry-run");
const TWO_WAY = process.argv.includes("--two-way");
const ONE_WAY = !TWO_WAY;

const NAMES = { pending: "待确认", doing: "执行中", review: "待验收", done: "已完成", shelved: "搁置", archived: "归档" };
const KEYS = Object.fromEntries(Object.entries(NAMES).map(([k, v]) => [v, k]));

const cut = (text, length) => [...String(text ?? "").replace(/\s+/g, " ").trim()].slice(0, length).join("");
const ms = (text) => {
  const t = Date.parse(String(text).replace(" ", "T"));
  return Number.isFinite(t) ? t : Date.now();
};

function lark(args, options = {}) {
  const out = execFileSync(NODE, [LARK_ENTRY, ...args], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  });
  try {
    const parsed = JSON.parse(out);
    if (parsed && parsed.ok === false) {
      throw new Error(JSON.stringify(parsed.error ?? parsed).slice(0, 300));
    }
  } catch (error) {
    if (error instanceof SyntaxError) return out; // 非 JSON 输出（如 ndjson 清单）
    throw error;
  }
  return out;
}

/** 项目字段是动态选项，从源表取现有选项；账套里的简称做一次映射，源表没有的名字就不写 */
const PROJECT_ALIAS = {}; // 账套简称 → 源表选项名，按需填
const SOURCE_TABLE = process.env.FEISHU_SOURCE_TABLE_ID ?? TABLE;
const PROJECT_FIELD = process.env.FEISHU_PROJECT_FIELD_ID ?? "";
function projectOptions() {
  try {
    if (!PROJECT_FIELD) return null;
    const out = lark([
      "base", "+field-get",
      "--base-token", process.env.FEISHU_SOURCE_BASE_TOKEN ?? BASE,
      "--table-id", SOURCE_TABLE,
      "--field-id", PROJECT_FIELD,
      "--as", "user",
      "--format", "json",
    ]);
    const field = JSON.parse(out)?.data?.field ?? {};
    return new Set((field.options ?? []).map((o) => o.name));
  } catch {
    return null; // 取不到就都不写 项目
  }
}

/** 以 ndjson 导出整表（带 record_id 与类型化字段） */
function readTable() {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "ledger-sync-"));
  try {
    lark([
      "base", "+record-list",
      "--base-token", BASE,
      "--table-id", TABLE,
      "--as", "user",
      "--format", "ndjson",
      "--output", "./rows.ndjson",
      "--overwrite",
      "--minimal-stdout",
    ], { cwd: tmp });
    const file = path.join(tmp, "rows.ndjson");
    if (!existsSync(file)) return [];
    return readFileSync(file, "utf8")
      .split("\n")
      .filter((line) => line.trim().startsWith("{"))
      .map((line) => JSON.parse(line));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function readLedger() {
  const db = new DatabaseSync(DB, { readOnly: true });
  try {
    const items = db.prepare("SELECT * FROM items").all();
    const eventsOf = db.prepare("SELECT * FROM events WHERE item_id = ? ORDER BY seq");
    const KINDS = { created: "创建", stage: "阶段", note: "进展", advice: "建议", session: "会话" };
    return items.map((item) => {
      const lines = eventsOf.all(item.id).map((event) => {
        const at = String(event.at ?? "");
        const stamp = at.length >= 16 ? at.slice(5, 16) : at; // MM-DD HH:mm
        const detail = cut(event.detail ?? "", 140);
        return `${stamp} ${KINDS[event.kind] ?? event.kind}${detail ? `｜${detail}` : ""}`;
      });
      return { ...item, timeline: lines.slice(-40).join("\n") };
    });
  } finally {
    db.close();
  }
}

/** 会话字段规范化为桌面端可识别的深链 */
function sessionLink(item) {
  const value = String(item.session ?? "").trim();
  if (!value) return "";
  if (value.startsWith("claude://")) return value;
  if (/^[0-9a-f-]{36}$/i.test(value)) return `claude://resume?session=${value}`;
  return value;
}

function teStage(id, key, reason) {
  if (DRY) {
    console.log(`[dry] te stage ${id} ${key} (${reason})`);
    return;
  }
  execFileSync(NODE, [TE, "stage", id, key, "--force", "--reason", reason], { encoding: "utf8" });
}

function teMeta(id, fields) {
  if (DRY) {
    console.log(`[dry] te meta ${id} ${JSON.stringify(fields)}`);
    return;
  }
  const args = [TE, "meta", id];
  if ("priority" in fields) args.push("--priority", fields.priority);
  if ("due" in fields) args.push("--due", fields.due);
  execFileSync(NODE, args, { encoding: "utf8" });
}

function value(field) {
  if (Array.isArray(field)) return field.length ? field[0] : "";
  return field ?? "";
}

function pushRow(item, recordId, projects) {
  const name = NAMES[item.stage] ?? item.stage;
  const fields = {
    事项: item.title,
    台账编号: item.id,
    阶段: name,
    来源: item.source ?? "",
    主会话: sessionLink(item),
    处置日志: item.timeline ?? "",
    建议下一步: item.advice ?? "",
    实况状态: item.status ?? "",
    类型: item.kind || null,
    优先级: item.priority || null,
    截止日期: item.due ? Date.parse(`${item.due}T00:00:00`) : null,
  };
  const mapped = item.project ? (PROJECT_ALIAS[item.project] ?? item.project) : "";
  if (mapped && (!projects || projects.has(mapped))) fields.项目 = mapped;
  if (recordId) {
    lark(["base", "+record-batch-update", "--base-token", BASE, "--table-id", TABLE, "--as", "user",
      "--json", JSON.stringify({ update_records: { [recordId]: fields } })]);
  } else {
    lark(["base", "+record-batch-create", "--base-token", BASE, "--table-id", TABLE, "--as", "user",
      "--json", JSON.stringify({ create_records: [fields] })]);
  }
}

const state = existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : { push: {} };
state.push ??= {};

const rows = readTable();
const byCode = new Map();
for (const row of rows) {
  const code = value(row.台账编号);
  if (code) byCode.set(code, row);
}

const items = readLedger();
const projects = projectOptions();
let pulled = 0;
let pushed = 0;
let created = 0;
const problems = [];

for (const item of items) {
  const row = byCode.get(item.id);
  const lastPush = state.push[item.id] ?? {};
  const lastPushed = lastPush.stage;
  const tableStage = row ? value(row.阶段) : "";

  // ① 表 → 台账：表里的阶段和上次推送的不一样，说明是人改的
  if (!ONE_WAY && row && tableStage && tableStage !== lastPushed && tableStage !== NAMES[item.stage]) {
    const key = KEYS[tableStage];
    if (key) {
      try {
        teStage(item.id, key, "飞书表更新");
        item.stage = key;
        pulled++;
      } catch (error) {
        problems.push(`${item.id} 表→台账失败：${String(error?.message ?? error).slice(0, 120)}`);
      }
    } else {
      problems.push(`${item.id} 表里阶段「${tableStage}」不认识`);
    }
  }

  // ①b 表 → 台账：优先级 / 截止日期（同样按「和上次推送值不同 = 人改的」判断）
  const tablePriority = row ? value(row.优先级) : "";
  if (!ONE_WAY && row && tablePriority && tablePriority !== (lastPush.priority ?? "") && tablePriority !== (item.priority ?? "")) {
    try {
      teMeta(item.id, { priority: tablePriority });
      item.priority = tablePriority;
      pulled++;
    } catch (error) {
      problems.push(`${item.id} 优先级表→台账失败：${String(error?.message ?? error).slice(0, 120)}`);
    }
  }
  const tableDue = row && row.截止日期 ? String(row.截止日期).slice(0, 10) : "";
  if (!ONE_WAY && row && tableDue && tableDue !== (lastPush.due ?? "") && tableDue !== (item.due ?? "")) {
    try {
      teMeta(item.id, { due: tableDue });
      item.due = tableDue;
      pulled++;
    } catch (error) {
      problems.push(`${item.id} 截止日期表→台账失败：${String(error?.message ?? error).slice(0, 120)}`);
    }
  }
  const tableKind = row ? value(row.类型) : "";
  if (!ONE_WAY && row && tableKind && tableKind !== (lastPush.kind ?? "") && tableKind !== (item.kind ?? "")) {
    try {
      teMeta(item.id, { kind: tableKind });
      item.kind = tableKind;
      pulled++;
    } catch (error) {
      problems.push(`${item.id} 类型表→台账失败：${String(error?.message ?? error).slice(0, 120)}`);
    }
  }

  // ② 台账 → 表：新增或内容有变化
  const name = NAMES[item.stage] ?? item.stage;
  const needsPush =
    !row ||
    name !== tableStage ||
    value(row.事项) !== item.title ||
    value(row.主会话) !== sessionLink(item) ||
    value(row.处置日志) !== (item.timeline ?? "") ||
    value(row.建议下一步) !== (item.advice ?? "") ||
    value(row.实况状态) !== (item.status ?? "") ||
    value(row.类型) !== (item.kind ?? "") ||
    value(row.优先级) !== (item.priority ?? "") ||
    (row ? String(row.截止日期 ?? "").slice(0, 10) : "") !== (item.due ?? "");
  if (needsPush) {
    try {
      if (DRY) {
        console.log(`[dry] ${row ? "update" : "create"} ${item.id} ${name}`);
      } else {
        pushRow(item, row?.record_id, projects);
      }
      row ? pushed++ : created++;
      state.push[item.id] = {
        stage: name,
        priority: item.priority ?? "",
        due: item.due ?? "",
        kind: item.kind ?? "",
        at: new Date().toISOString(),
      };
    } catch (error) {
      problems.push(`${item.id} 台账→表失败：${String(error?.message ?? error).slice(0, 120)}`);
    }
  }
}

if (!DRY) {
  mkdirSync(path.dirname(STATE), { recursive: true });
  writeFileSync(STATE, JSON.stringify(state, null, 1));
}

console.log(`同步完成（${ONE_WAY ? "单向：台账→表" : "双向"}）：台账 ${items.length} 条｜表→台账 ${pulled}｜台账→表 ${pushed}｜新建 ${created}`);
if (problems.length) {
  console.log("问题：");
  for (const p of problems) console.log(`- ${p}`);
  process.exitCode = problems.length ? 1 : 0;
}
