#!/usr/bin/env node
// 监听「你 ↔ 机器人」的飞书私聊：把新消息转成 agent-autoloop 事件（feishu.message）。
// 只收你本人发的文本消息；用消息 id 记已读，重复运行不会重复触发。
// 用法：node inbox-watch.mjs [--chat oc_xxx] [--init]
//   --init 只记录当前消息为已读、不产出事件（首次部署用，避免回放历史）。
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveLarkCli } from "../lib/larkcli.mjs";

const LARK_ENTRY = resolveLarkCli();

const argv = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : fallback;
};

// 默认会话 = 用户与机器人的私聊
const CHAT = opt("chat", (process.env.FEISHU_CHAT_ID ?? ""));
const OWNER = opt("owner", (process.env.FEISHU_OWNER_OPEN_ID ?? ""));
const INIT = argv.includes("--init");

const HOME = path.join(process.env.USERPROFILE ?? process.env.HOME ?? "", ".task-engine");
const STATE = path.join(HOME, "state", "feishu-inbox.json");

function lark(args) {
  const [program, list] = existsSync(LARK_ENTRY)
    ? [process.execPath, [LARK_ENTRY, ...args]]
    : ["lark-cli", args];
  const out = execFileSync(program, list, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
    shell: program === "lark-cli",
  });
  return JSON.parse(out);
}

let state = { chat_id: CHAT, seen: [] };
if (existsSync(STATE)) {
  try {
    state = JSON.parse(readFileSync(STATE, "utf8"));
  } catch {
    // 状态文件坏了就从头开始，最多重复几条，中台按消息 id 去重。
  }
}
const seen = new Set(Array.isArray(state.seen) ? state.seen : []);

let data;
try {
  data = lark([
    "im", "+chat-messages-list",
    "--chat-id", CHAT,
    "--as", "bot",
    "--order", "desc",
    "--page-size", "50",
    "--format", "json",
  ]);
} catch (error) {
  console.error(String(error?.message ?? error).slice(0, 800));
  process.exit(1);
}

const messages = data?.data?.messages ?? data?.data?.items ?? [];

function textOf(message) {
  const raw = String(message.content ?? "");
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed === "string") return parsed;
    if (parsed && typeof parsed.text === "string") return parsed.text;
    if (parsed && parsed.title) return parsed.title;
    return raw;
  } catch {
    return raw; // 已经是明文
  }
}

const fresh = [];
for (const message of messages) {
  const id = message.message_id;
  if (!id || seen.has(id)) continue;
  seen.add(id);
  if (message.sender?.sender_type !== "user" || message.sender?.id !== OWNER) continue;
  if (message.msg_type !== "text" && message.msg_type !== "post") continue;
  fresh.push(message);
}

// 只保留最近 300 条 id，状态文件不膨胀
state = { chat_id: CHAT, seen: [...seen].slice(-300) };
mkdirSync(path.dirname(STATE), { recursive: true });
writeFileSync(STATE, JSON.stringify(state, null, 1));

// 按时间正序处理
fresh.sort((a, b) => Number(a.create_time ?? 0) - Number(b.create_time ?? 0));

const cut = (text, length) => [...String(text ?? "")].slice(0, length).join("");
const events = INIT ? [] : fresh.map((message) => ({
  id: `lark-msg-${message.message_id}`,
  type: "feishu.message",
  subject: message.message_id,
  summary: cut(`飞书私聊：${textOf(message)}`, 200),
  detail: [
    `时间：${message.create_time ?? ""}`,
    `会话：机器人私聊 ${CHAT}`,
    `原文：${cut(textOf(message), 2000)}`,
    `消息链接：https://applink.feishu.cn/client/chat/open?openChatId=${CHAT}`,
  ].join("\n"),
  link: `https://applink.feishu.cn/client/chat/open?openChatId=${CHAT}`,
}));

console.log(INIT ? "初始化：把当前消息记为已读" : `飞书私聊：新消息 ${events.length} 条`);
console.log("");
console.log("```agent-autoloop");
console.log(JSON.stringify({ events }));
console.log("```");
