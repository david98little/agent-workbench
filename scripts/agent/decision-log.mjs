#!/usr/bin/env node
// 决策日志：追加 / 查询 ~/.task-engine/decisions.jsonl
// 用法：node decision-log.mjs add --json '{"item_id":"T-...","type":"验收","chosen":"通过"}'
//       node decision-log.mjs list [--since 2026-12-01] [--limit 200] [--json]
//       node decision-log.mjs path
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

const HOME = process.env.USERPROFILE ?? process.env.HOME ?? "";
const FILE = process.env.DECISION_LOG ?? path.join(HOME, ".task-engine", "decisions.jsonl");
const argv = process.argv.slice(2);
const command = argv[0];
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : fallback;
};
const has = (name) => argv.includes(`--${name}`);

function readAll() {
  if (!existsSync(FILE)) return [];
  return readFileSync(FILE, "utf8")
    .split("\n")
    .filter((line) => line.trim().startsWith("{"))
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

function usage() {
  console.log(`决策日志 decision-log
  add --json '<json>'      # 追加一条；按 item_id+type+chosen+日期去重
  list [--since 日期] [--limit N] [--json]
  path
`);
}

if (command === "add") {
  let raw = opt("json", null);
  if (!raw) raw = readFileSync(0, "utf8");
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    console.error("要 JSON：--json '{...}' 或标准输入");
    process.exit(1);
  }
  const at = String(data.at ?? new Date().toISOString());
  const key = String(
    data.key ?? [at.slice(0, 10), data.item_id ?? "", data.type ?? "", data.chosen ?? ""].join("|"),
  );
  const rows = readAll();
  if (rows.some((row) => row.key === key)) {
    console.log("duplicate");
    process.exit(0);
  }
  mkdirSync(path.dirname(FILE), { recursive: true });
  appendFileSync(FILE, `${JSON.stringify({ ...data, at, key })}\n`, "utf8");
  console.log("logged");
} else if (command === "list") {
  const since = opt("since", null);
  const limit = Number(opt("limit", "200"));
  let rows = readAll();
  if (since) rows = rows.filter((row) => String(row.at) >= since);
  rows = rows.slice(-limit);
  if (has("json")) {
    console.log(JSON.stringify({ count: rows.length, items: rows }, null, 1));
  } else {
    for (const row of rows) {
      console.log(`${row.at} | ${row.item_id || "-"} | ${row.type || "-"} | ${row.chosen || "-"} | ${row.source || "-"}`);
    }
  }
} else if (command === "path") {
  console.log(FILE);
} else {
  usage();
  process.exit(command ? 1 : 0);
}
