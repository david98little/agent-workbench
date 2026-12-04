#!/usr/bin/env node
// 事项台账 CLI —— 个人任务引擎的记录层。
// 库：~/.task-engine/engine.db（Node 内置 node:sqlite，零依赖）
// 阶段：pending 待确认 → doing 执行中 → review 待验收 → done 已完成；旁路 shelved 搁置 / archived 归档。
import { DatabaseSync } from "node:sqlite";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";

const HOME = process.env.TE_HOME ?? path.join(process.env.USERPROFILE ?? process.env.HOME ?? "", ".task-engine");
const DB_FILE = process.env.TE_DB ?? path.join(HOME, "engine.db");
mkdirSync(path.dirname(DB_FILE), { recursive: true });

const db = new DatabaseSync(DB_FILE);
db.exec("PRAGMA journal_mode=WAL");
db.exec(`
CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'manual',
  source_ref TEXT,
  project TEXT,
  stage TEXT NOT NULL DEFAULT 'pending',
  note TEXT,
  session TEXT,
  link TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  done_at TEXT
);
CREATE TABLE IF NOT EXISTS events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id TEXT NOT NULL,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  detail TEXT
);
`);

// v2：建议下一步（AI 简报维护），老库自动补列
{
  const cols = db.prepare("PRAGMA table_info(items)").all().map((c) => c.name);
  if (!cols.includes("advice")) db.exec("ALTER TABLE items ADD COLUMN advice TEXT");
  // v3：优先级 / 截止日期
  if (!cols.includes("priority")) db.exec("ALTER TABLE items ADD COLUMN priority TEXT");
  if (!cols.includes("due")) db.exec("ALTER TABLE items ADD COLUMN due TEXT");
  // v4：事项类型（个人 / 公司）
  if (!cols.includes("kind")) db.exec("ALTER TABLE items ADD COLUMN kind TEXT");
  // v5：负责人（跟进对象，存姓名；空 = 自己或不对接外部）
  if (!cols.includes("owner")) db.exec("ALTER TABLE items ADD COLUMN owner TEXT");
  // v6：团队角色 / 自主级别 / 任务工作目录 / 审核门
  if (!cols.includes("role")) db.exec("ALTER TABLE items ADD COLUMN role TEXT");
  if (!cols.includes("autonomy")) db.exec("ALTER TABLE items ADD COLUMN autonomy TEXT");
  if (!cols.includes("workdir")) db.exec("ALTER TABLE items ADD COLUMN workdir TEXT");
  if (!cols.includes("audit_result")) db.exec("ALTER TABLE items ADD COLUMN audit_result TEXT");
  if (!cols.includes("review_round")) db.exec("ALTER TABLE items ADD COLUMN review_round INTEGER NOT NULL DEFAULT 0");
  // v7：实况状态（与工作流阶段分开，反映现实进展）
  if (!cols.includes("status")) db.exec("ALTER TABLE items ADD COLUMN status TEXT");
}

const STAGES = {
  pending: "待确认",
  doing: "执行中",
  review: "待验收",
  done: "已完成",
  shelved: "搁置",
  archived: "归档",
};
const FLOW = {
  pending: ["doing", "shelved", "archived"],
  doing: ["review", "shelved", "pending"],
  review: ["done", "doing", "shelved"],
  done: ["archived"],
  shelved: ["pending", "archived"],
  archived: ["pending"],
};
const STATUSES = ["待确认", "待派", "进行中", "等待外部", "待验收", "已完成", "已上线", "停滞", "待核实", "搁置", "取消", "归档"];
const STATUS_BY_STAGE = {
  pending: "待确认",
  doing: "进行中",
  review: "待验收",
  done: "已完成",
  shelved: "搁置",
  archived: "归档",
};

const argv = process.argv.slice(2);
const command = argv[0];
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : fallback;
};
const has = (name) => argv.includes(`--${name}`);
const positional = argv.slice(1).filter((a, i, all) => !a.startsWith("--") && !(i > 0 && all[i - 1].startsWith("--")));

const now = () => {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const today = () => now().slice(0, 10).replaceAll("-", "");
const todayDate = () => now().slice(0, 10);

function nextId() {
  const prefix = `T-${today()}-`;
  const row = db
    .prepare("SELECT id FROM items WHERE id LIKE ? ORDER BY id DESC LIMIT 1")
    .get(`${prefix}%`);
  const n = row ? Number(String(row.id).slice(prefix.length)) + 1 : 1;
  return `${prefix}${String(n).padStart(2, "0")}`;
}

function mustItem(id) {
  const item = db.prepare("SELECT * FROM items WHERE id = ?").get(id);
  if (!item) {
    console.error(`没有这个事项：${id}`);
    process.exit(1);
  }
  return item;
}

function record(itemId, kind, detail) {
  db.prepare("INSERT INTO events (item_id, at, kind, detail) VALUES (?, ?, ?, ?)").run(itemId, now(), kind, detail ?? null);
}

function usage() {
  console.log(`事项台账 te

  te add --title "事项名" [--source manual|session|feishu|watcher] [--project 项目] [--note 说明] [--session 会话id] [--link 链接] [--priority 高/中/低] [--due YYYY-MM-DD] [--kind 个人/公司] [--owner 负责人] [--status 状态]
  te list [--stage pending|doing|review|done|shelved|archived] [--all] [--json]
  te show <id> [--json]
  te stage <id> <新阶段> [--reason "原因"]
  te meta <id> [--priority 高/中/低] [--due YYYY-MM-DD] [--kind 个人/公司] [--owner 负责人]
  te work <id> [--title 标题] [--force]   # 创建任务工作目录（task/coverage/review/evidence）
  te task <id> [--role 调度|侦察|执行|审核|沟通|汇报] [--autonomy A|B|C|D] [--workdir 路径]
  te audit <id> --result pass|return|unverifiable [--round N] [--note 说明]  # 审核门：通过才进待验收
  te status <id> <状态> [--note 原因]   # 实况状态：待确认/待派/进行中/等待外部/待验收/已完成/已上线/停滞/待核实/搁置/取消/归档
  te rename <id> --title "新名称"
  te merge <源id> <目标id>     # 环节并入事项：事件迁移、源条目归档
  te log <id> --note "进展"
  te advice <id> --note "建议下一步（简报维护）"
  te session <id> <会话id或链接>
  te context <id>          # 输出该事项的完整上下文 JSON（给 Agent 用）
`);
}

function add() {
  const title = opt("title");
  if (!title) {
    console.error("要 --title");
    process.exit(1);
  }
  const status = opt("status", "待确认");
  if (!STATUSES.includes(status)) {
    console.error(`状态要是：${STATUSES.join(" / ")}`);
    process.exit(1);
  }
  const id = nextId();
  const at = now();
  db.prepare(
    `INSERT INTO items (id, title, source, source_ref, project, stage, note, session, link, priority, due, kind, owner, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    title,
    opt("source", "manual"),
    opt("source-ref", null),
    opt("project", null),
    opt("note", null),
    opt("session", null),
    opt("link", null),
    opt("priority", null),
    opt("due", null),
    opt("kind", null),
    opt("owner", null),
    status,
    at,
    at,
  );
  record(id, "created", `来源 ${opt("source", "manual")}`);
  console.log(id);
}

function list() {
  const stage = opt("stage", null);
  const all = has("all");
  const rows = db
    .prepare(
      `SELECT * FROM items ${stage ? "WHERE stage = ?" : all ? "" : "WHERE stage != 'archived'"} ORDER BY updated_at DESC`,
    )
    .all(...(stage ? [stage] : []));
  if (has("json")) {
    console.log(JSON.stringify({ count: rows.length, items: rows }, null, 1));
    return;
  }
  if (!rows.length) {
    console.log("台账是空的。");
    return;
  }
  const order = ["pending", "doing", "review", "done", "shelved", "archived"];
  for (const key of order) {
    const group = rows.filter((r) => r.stage === key);
    if (!group.length) continue;
    console.log(`\n${STAGES[key]}（${group.length}）`);
    for (const r of group) {
      const project = r.project ? `｜${r.project}` : "";
      const session = r.session ? "｜有会话" : "";
      const flags = [
        r.kind ? `【${r.kind}】` : "",
        r.role ? `【${r.role}】` : "",
        r.status ? `【${r.status}】` : "",
        r.priority ? `【${r.priority}】` : "",
        r.due ? (r.due < todayDate() ? `逾期 ${r.due}` : `截止 ${r.due}`) : "",
        r.owner ? `负责人 ${r.owner}` : "",
      ].filter(Boolean).join(" ");
      console.log(`  ${r.id}  ${r.title}${project}${session}${flags ? `  ${flags}` : ""}  （更新 ${r.updated_at}）`);
    }
  }
  console.log("");
}

function show(id) {
  const item = mustItem(id);
  const events = db.prepare("SELECT * FROM events WHERE item_id = ? ORDER BY seq").all(id);
  if (has("json")) {
    console.log(JSON.stringify({ item, events }, null, 1));
    return;
  }
  console.log(`${item.id}  ${item.title}`);
  console.log(`阶段：${STAGES[item.stage]}（${item.stage}）${item.project ? `｜项目：${item.project}` : ""}${item.source ? `｜来源：${item.source}` : ""}`);
  {const marks = [];
  if (item.kind) marks.push(`类型 ${item.kind}`);
    if (item.status) marks.push(`实况 ${item.status}`);
    if (item.role) marks.push(`角色 ${item.role}`);
    if (item.autonomy) marks.push(`自主 ${item.autonomy}`);
    if (item.audit_result) marks.push(`审核 ${item.audit_result}（第 ${item.review_round ?? 0} 轮）`);
    if (item.priority) marks.push(`优先级 ${item.priority}`);
    if (item.due) marks.push(item.due < todayDate() ? `截止 ${item.due}（逾期）` : `截止 ${item.due}`);
    if (item.owner) marks.push(`负责人 ${item.owner}`);
    if (marks.length) console.log(marks.join("｜"));}
  if (item.session) console.log(`会话：${item.session}`);
  if (item.link) console.log(`链接：${item.link}`);
  if (item.note) console.log(`说明：${item.note}`);
  if (item.advice) console.log(`建议：${item.advice}`);
  if (item.workdir) console.log(`工作目录：${item.workdir}`);
  console.log(`创建 ${item.created_at}｜更新 ${item.updated_at}${item.done_at ? `｜完成 ${item.done_at}` : ""}`);
  if (events.length) {
    console.log("\n时间线：");
    for (const e of events) console.log(`  ${e.at}  ${e.kind}${e.detail ? `  ${e.detail}` : ""}`);
  }
}

function stage(id) {
  const item = mustItem(id);
  const to = positional[1];
  if (!to || !(to in STAGES)) {
    console.error(`新阶段要是：${Object.keys(STAGES).join(" / ")}`);
    process.exit(1);
  }
  if (to === item.stage) {
    console.log(`已经是「${STAGES[to]}」了。`);
    return;
  }
  const allowed = FLOW[item.stage] ?? [];
  if (!allowed.includes(to) && !has("force")) {
    console.error(`不能从「${STAGES[item.stage]}」直接到「${STAGES[to]}」。允许：${allowed.map((s) => STAGES[s]).join(" / ")}（确需跳过加 --force）`);
    process.exit(1);
  }
  const at = now();
  const doneAt = to === "done" ? at : null;
  const nextStatus =
    to === "done"
      ? item.status === "已上线"
        ? "已上线"
        : "已完成"
      : to === "review" && item.status === "已上线"
        ? "已上线"
        : STATUS_BY_STAGE[to] ?? item.status;
  db.prepare("UPDATE items SET stage = ?, status = ?, updated_at = ?, done_at = ? WHERE id = ?").run(to, nextStatus, at, doneAt, id);
  record(
    id,
    "stage",
    `${STAGES[item.stage]} → ${STAGES[to]}${nextStatus !== item.status ? `｜实况 ${item.status || "—"} → ${nextStatus}` : ""}${opt("reason") ? `：${opt("reason")}` : ""}`,
  );
  console.log(`${id} ${STAGES[item.stage]} → ${STAGES[to]}`);
}

function logNote(id) {
  mustItem(id);
  const note = opt("note");
  if (!note) {
    console.error("要 --note");
    process.exit(1);
  }
  db.prepare("UPDATE items SET updated_at = ? WHERE id = ?").run(now(), id);
  record(id, "note", note);
  console.log("记下了。");
}

function advice(id) {
  mustItem(id);
  const note = opt("note");
  if (!note) {
    console.error("要 --note");
    process.exit(1);
  }
  db.prepare("UPDATE items SET advice = ?, updated_at = ? WHERE id = ?").run(note, now(), id);
  record(id, "advice", note);
  console.log("建议已更新。");
}

function meta(id) {
  const item = mustItem(id);
  const priority = opt("priority", null);
  const due = opt("due", null);
  const kind = opt("kind", null);
  const owner = opt("owner", null);
  if (priority === null && due === null && kind === null && owner === null) {
    console.error("要 --priority / --due / --kind / --owner（传空字符串可清空）");
    process.exit(1);
  }
  const next = {
    priority: priority === null ? item.priority : priority,
    due: due === null ? item.due : due,
    kind: kind === null ? item.kind : kind,
    owner: owner === null ? item.owner : owner,
  };
  db.prepare("UPDATE items SET priority = ?, due = ?, kind = ?, owner = ?, updated_at = ? WHERE id = ?").run(
    next.priority,
    next.due,
    next.kind,
    next.owner,
    now(),
    id,
  );
  record(id, "meta", `类型 ${next.kind || "—"}｜优先级 ${next.priority || "—"}｜截止 ${next.due || "—"}｜负责人 ${next.owner || "—"}`);
  console.log(`已更新：类型 ${next.kind || "—"}，优先级 ${next.priority || "—"}，截止 ${next.due || "—"}，负责人 ${next.owner || "—"}`);
}

const ROLES = new Set(["调度", "侦察", "执行", "审核", "沟通", "汇报"]);
const AUTONOMY = new Set(["A", "B", "C", "D"]);

function work(id) {
  const item = mustItem(id);
  const script = path.join(
    process.env.USERPROFILE ?? process.env.HOME ?? "",
    ".claude",
    "scripts",
    "agent",
    "task-workdir.mjs",
  );
  const args = [script, id, "--title", opt("title", item.title)];
  if (has("force")) args.push("--force");
  let dir;
  try {
    dir = execFileSync(process.execPath, args, { encoding: "utf8", windowsHide: true })
      .trim()
      .split(/\r?\n/)
      .pop();
  } catch (error) {
    console.error(`创建工作目录失败：${String(error?.message ?? error).slice(0, 500)}`);
    process.exit(1);
  }
  db.prepare("UPDATE items SET workdir = ?, updated_at = ? WHERE id = ?").run(dir, now(), id);
  record(id, "workdir", dir);
  console.log(dir);
}

function task(id) {
  const item = mustItem(id);
  const role = opt("role", null);
  const autonomy = opt("autonomy", null);
  const workdir = opt("workdir", null);
  if (role === null && autonomy === null && workdir === null) {
    console.error("要 --role / --autonomy / --workdir");
    process.exit(1);
  }
  if (role !== null && !ROLES.has(role)) {
    console.error(`角色要是：${[...ROLES].join(" / ")}`);
    process.exit(1);
  }
  if (autonomy !== null && !AUTONOMY.has(autonomy)) {
    console.error("自主级别要是：A / B / C / D");
    process.exit(1);
  }
  const next = {
    role: role === null ? item.role : role,
    autonomy: autonomy === null ? item.autonomy : autonomy,
    workdir: workdir === null ? item.workdir : workdir,
  };
  db.prepare("UPDATE items SET role = ?, autonomy = ?, workdir = ?, updated_at = ? WHERE id = ?").run(
    next.role,
    next.autonomy,
    next.workdir,
    now(),
    id,
  );
  record(id, "task", `角色 ${next.role || "—"}｜自主 ${next.autonomy || "—"}｜目录 ${next.workdir || "—"}`);
  console.log(`已更新：角色 ${next.role || "—"}，自主级别 ${next.autonomy || "—"}，目录 ${next.workdir || "—"}`);
}

function audit(id) {
  const item = mustItem(id);
  const raw = opt("result", null);
  const resultMap = {
    pass: "通过",
    "通过": "通过",
    return: "退回",
    returned: "退回",
    "退回": "退回",
    unverifiable: "无法核实",
    "无法核实": "无法核实",
  };
  const result = raw ? resultMap[raw] : null;
  if (!result) {
    console.error("要 --result pass|return|unverifiable（或 通过/退回/无法核实）");
    process.exit(1);
  }
  const round = Number(opt("round", (item.review_round ?? 0) + 1));
  if (!Number.isFinite(round) || round < 1) {
    console.error("--round 要是正整数");
    process.exit(1);
  }
  const note = opt("note", "");
  let toStage = item.stage;
  if (result === "通过") {
    if (item.stage === "doing") toStage = "review";
    else if (item.stage !== "review") {
      console.error(`当前阶段「${STAGES[item.stage]}」不能审核通过，要先把事项推进到执行中`);
      process.exit(1);
    }
  } else if (result === "退回") {
    if (item.stage === "review") toStage = "doing";
    else if (item.stage !== "doing") {
      console.error(`当前阶段「${STAGES[item.stage]}」不能退回，要先把事项推进到执行中`);
      process.exit(1);
    }
  } else if (!["doing", "review"].includes(item.stage)) {
    console.error(`当前阶段「${STAGES[item.stage]}」不能标记无法核实`);
    process.exit(1);
  }
  const nextStatus =
    result === "通过"
      ? item.status === "已上线"
        ? "已上线"
        : "待验收"
      : result === "退回"
        ? "进行中"
        : "待核实";
  db.prepare("UPDATE items SET stage = ?, status = ?, audit_result = ?, review_round = ?, updated_at = ? WHERE id = ?").run(
    toStage,
    nextStatus,
    result,
    round,
    now(),
    id,
  );
  record(id, "audit", `第 ${round} 轮：${result}${note ? `｜${note}` : ""}`);
  console.log(
    `${id} 审核第 ${round} 轮：${result}${toStage !== item.stage ? `（阶段 ${STAGES[item.stage]} → ${STAGES[toStage]}）` : ""}`,
  );
  if (result === "退回" && round >= 2) console.log("已到第二轮退回：按约定应挂起并升级给用户。");
}

function setStatus(id) {
  const item = mustItem(id);
  const next = positional[1];
  if (!next || !STATUSES.includes(next)) {
    console.error(`状态要是：${STATUSES.join(" / ")}`);
    process.exit(1);
  }
  const note = opt("note", "");
  db.prepare("UPDATE items SET status = ?, updated_at = ? WHERE id = ?").run(next, now(), id);
  record(id, "status", `${item.status ? `${item.status} → ` : ""}${next}${note ? `：${note}` : ""}`);
  console.log(`${id} 实况：${item.status || "—"} → ${next}`);
}

function rename(id) {
  const item = mustItem(id);
  const title = opt("title");
  if (!title) {
    console.error("要 --title");
    process.exit(1);
  }
  db.prepare("UPDATE items SET title = ?, updated_at = ? WHERE id = ?").run(title, now(), id);
  record(id, "rename", `${item.title} → ${title}`);
  console.log(`已改名：${item.title} → ${title}`);
}

/** 把 source 并入 target：事件迁移、源条目归档；target 空字段继承 source */
function merge(sourceId, targetId) {
  const source = mustItem(sourceId);
  const target = mustItem(targetId);
  if (sourceId === targetId) {
    console.error("不能合并到自己");
    process.exit(1);
  }
  const at = now();
  db.prepare("UPDATE events SET item_id = ? WHERE item_id = ?").run(targetId, sourceId);
  const inherited = [];
  for (const key of ["project", "session", "priority", "due", "owner"]) {
    if (!target[key] && source[key]) inherited.push([key, source[key]]);
  }
  if (inherited.length) {
    db.prepare(`UPDATE items SET ${inherited.map(([k]) => `${k} = ?`).join(", ")}, updated_at = ? WHERE id = ?`).run(
      ...inherited.map(([, v]) => v),
      at,
      targetId,
    );
  }
  record(targetId, "merge", `并入 ${sourceId}《${source.title}》${inherited.length ? `，继承 ${inherited.map(([k]) => k).join("/")}` : ""}`);
  db.prepare("UPDATE items SET stage = 'archived', updated_at = ? WHERE id = ?").run(at, sourceId);
  record(sourceId, "merge", `已并入 ${targetId}《${target.title}》`);
  console.log(`已合并：${sourceId}《${source.title}》→ ${targetId}《${target.title}》`);
}

function session(id) {
  mustItem(id);
  const value = positional[1];
  if (!value) {
    console.error("要会话 id 或链接");
    process.exit(1);
  }
  db.prepare("UPDATE items SET session = ?, updated_at = ? WHERE id = ?").run(value, now(), id);
  record(id, "session", value);
  console.log("会话已绑定。");
}

function context(id) {
  const item = mustItem(id);
  const events = db.prepare("SELECT * FROM events WHERE item_id = ? ORDER BY seq").all(id);
  console.log(
    JSON.stringify(
      {
        item,
        stageName: STAGES[item.stage],
        allowedNext: (FLOW[item.stage] ?? []).map((s) => ({ stage: s, name: STAGES[s] })),
        events,
      },
      null,
      1,
    ),
  );
}

switch (command) {
  case "add":
    add();
    break;
  case "list":
    list();
    break;
  case "show":
    show(positional[0]);
    break;
  case "stage":
    stage(positional[0]);
    break;
  case "log":
    logNote(positional[0]);
    break;
  case "advice":
    advice(positional[0]);
    break;
  case "meta":
    meta(positional[0]);
    break;
  case "work":
    work(positional[0]);
    break;
  case "task":
    task(positional[0]);
    break;
  case "audit":
    audit(positional[0]);
    break;
  case "status":
    setStatus(positional[0]);
    break;
  case "rename":
    rename(positional[0]);
    break;
  case "merge": {
    const [sourceId, targetId] = positional;
    if (!sourceId || !targetId) {
      console.error("用法：te merge <源事项id> <目标事项id>");
      process.exit(1);
    }
    merge(sourceId, targetId);
    break;
  }
  case "session":
    session(positional[0]);
    break;
  case "context":
    context(positional[0]);
    break;
  default:
    usage();
    process.exit(command ? 1 : 0);
}
