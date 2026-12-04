#!/usr/bin/env node
// 发一张飞书交互卡片：标题 + markdown 正文，比纯文本好读。
// 用法：node send-card.mjs --title "标题" --text "**正文**（markdown）" [--template blue|orange|red|green|grey] [--chat-id oc_xxx] [--as bot|user] [--dry-run] [--force]
//   也可 --file body.md 从文件读正文；--dry-run 只打印卡片 JSON 不发送。
//   18:00–次日 09:00（北京时间）是安静时段：卡片不直接发，转存到 ~/.agent-autoloop/outbox/pending.jsonl，09:00 由 flush-outbox.mjs 补发。
//   --force 绕过安静时段立即发（仅限本人此刻明确要求）。
// 默认发到用户与机器人的私聊（chat id 取 FEISHU_CHAT_ID 或 --chat-id），机器人身份。
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { isQuiet, quietLabel } from "./quiet-hours.mjs";
import { resolveLarkCli } from "../lib/larkcli.mjs";

const LARK_ENTRY = resolveLarkCli();

const argv = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : fallback;
};

const title = opt("title", "通知");
const template = opt("template", "blue");
const chatId = opt("chat-id", (process.env.FEISHU_CHAT_ID ?? ""));
const as = opt("as", "bot");
const file = opt("file", "");
const body = file ? readFileSync(file, "utf8") : opt("text", "");

if (!body.trim()) {
  console.error("正文是空的：用 --text 或 --file 给内容");
  process.exit(1);
}

const card = {
  config: { wide_screen_mode: true },
  header: {
    template,
    title: { tag: "plain_text", content: title },
  },
  elements: [{ tag: "markdown", content: body }],
};

const args = [
  "im", "+messages-send",
  "--chat-id", chatId,
  "--as", as,
  "--msg-type", "interactive",
  "--content", JSON.stringify(card),
  "--format", "json",
];

if (argv.includes("--dry-run")) {
  console.log(JSON.stringify(card, null, 1));
  process.exit(0);
}

// 安静时段不打扰：转存，等 09:00 补发。
if (!argv.includes("--force") && isQuiet()) {
  const outbox = path.join(process.env.USERPROFILE ?? os.homedir(), ".agent-autoloop", "outbox");
  mkdirSync(outbox, { recursive: true });
  const entry = {
    at: new Date().toISOString(),
    chatId,
    as,
    template,
    title,
    body,
    source: process.env.AGENT_AUTOLOOP_QUIET_SOURCE ?? "send-card",
    attempts: 0,
  };
  appendFileSync(path.join(outbox, "pending.jsonl"), JSON.stringify(entry) + "\n", "utf8");
  console.log(`安静时段（${quietLabel()}）：不推送，已转存 09:00 补发 —— ${title}`);
  process.exit(0);
}

const [program, full] = existsSync(LARK_ENTRY)
  ? [process.execPath, [LARK_ENTRY, ...args]]
  : ["lark-cli", args];
try {
  const out = execFileSync(program, full, { encoding: "utf8", windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
  const data = JSON.parse(out);
  const id = data?.data?.message_id ?? "";
  console.log(id ? `已发送：${id}` : out.slice(0, 300));
} catch (error) {
  console.error(String(error?.stderr ?? error?.message ?? error).slice(0, 800));
  process.exit(1);
}
