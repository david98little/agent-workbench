#!/usr/bin/env node
// 把 autoloop/rules.template.json 里的占位符替换成真实值，写出 ~/.agent-autoloop/rules.json。
// 用法：node bin/render-rules.mjs [--config 路径] [--out 路径] [--dry-run]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const argv = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : fallback;
};

const configPath = opt("config", path.join(os.homedir(), ".workbench", "config.json"));
const outPath = opt("out", path.join(os.homedir(), ".agent-autoloop", "rules.json"));
const dryRun = argv.includes("--dry-run");

if (!fs.existsSync(configPath)) {
  console.error(`找不到配置：${configPath}`);
  console.error("先复制 config/workbench.config.example.json 到 ~/.workbench/config.json 并填写。");
  process.exit(1);
}

const cfg = JSON.parse(fs.readFileSync(configPath, "utf8"));
const home = cfg.home || os.homedir();
const workdir = cfg.workdir || path.join(home, "workbench-work");
const f = cfg.feishu || {};

const values = {
  HOME: home,
  WORKDIR: workdir,
  WORKER: cfg.worker || os.hostname(),
  OWNER_NAME: cfg.ownerName || "我",
  FEISHU_TENANT: f.tenant || "",
  FEISHU_CHAT_ID: f.chatId || "",
  FEISHU_OWNER_OPEN_ID: f.ownerOpenId || "",
  BASE_TOKEN: f.baseToken || "",
  TABLE_ID: f.tableId || "",
  FEISHU_TABLE_URL: f.tableUrl || "",
};

const template = fs.readFileSync(path.join(ROOT, "autoloop", "rules.template.json"), "utf8");

// 占位符都嵌在 JSON 字符串里，替换值必须按 JSON 字符串转义（否则 Windows 反斜杠会破坏结构）
const rendered = template.replace(/\{\{([A-Z_]+)\}\}/g, (match, key) => {
  if (!(key in values)) return match;
  const escaped = JSON.stringify(String(values[key])).slice(1, -1);
  return escaped;
});

if (dryRun) {
  console.log(rendered);
  process.exit(0);
}

JSON.parse(rendered); // 渲染后必须仍是合法 JSON
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, rendered, "utf8");

const missing = Object.entries(values).filter(([, v]) => !v).map(([k]) => k);
console.log(`已写入 ${outPath}`);
if (missing.length) console.log(`未填写的占位符：${missing.join(", ")}（相关规则可能跑不通）`);
