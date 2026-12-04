#!/usr/bin/env node
// 巡检飞书消息，发现「更新到 localpre」「开发好了」「已上线」这类交付/部署通知，输出 agent-autoloop 事件。
// 身份：本人（--as user），只读；按消息 id 去重，重复运行不会重复触发。
// 用法：node watch-deploy.mjs [--query 关键词1,关键词2] [--hours 26] [--chats oc_xxx,oc_yyy]
// 没给 --chats 就搜本人可见的全部会话。命中词写进事件 detail，由 Agent 判断「明确/不明确」。
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveLarkCli } from "../lib/larkcli.mjs";

// Windows 上 lark-cli 是 npm 的 .cmd 壳，node 直接执行不到，走它的 JS 入口。
const LARK_ENTRY = resolveLarkCli();

const argv = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};

const DEFAULT_KEYWORDS = [
  "localpre",
  "更新到",
  "已部署",
  "部署完成",
  "已上线",
  "上线了",
  "开发好了",
  "发版",
  "可以测了",
];
const keywords = opt("query", DEFAULT_KEYWORDS.join(",")).split(",").map((s) => s.trim()).filter(Boolean);
const hours = Number(opt("hours", "26"));
const chats = opt("chats", "").split(",").map((s) => s.trim()).filter(Boolean);
// 信号三档：
//   strong 测试环境 → 可自动复测
//   release 正式环境/上线 → 不测试，只提醒用户自己简单验证
//   weak 其余 → 发卡片问
const STRONG = /localpre|测试环境/i;
const RELEASE = /正式环境|生产环境|已上线|上线了|已发版/i;

function isoLocal(date) {
  const pad = (n) => String(n).padStart(2, "0");
  const off = -date.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  const abs = Math.abs(off);
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  );
}

function lark(args) {
  const [program, argv] = existsSync(LARK_ENTRY)
    ? [process.execPath, [LARK_ENTRY, ...args]]
    : ["lark-cli", args];
  const out = execFileSync(program, argv, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
    shell: program === "lark-cli",
  });
  return JSON.parse(out);
}

const start = isoLocal(new Date(Date.now() - hours * 3600 * 1000));
// id → { msg, hits }：同一句话可能命中多个关键词，合并记录。
const found = new Map();

for (const query of keywords) {
  let data;
  try {
    data = lark([
      "im", "+messages-search",
      "--query", query,
      "--as", "user",
      "--start", start,
      "--page-size", "50",
      "--format", "json",
    ]);
  } catch (error) {
    // 授权过期之类的失败：不产出事件，把原因打在最后一条回复里。中台会把它当一轮失败。
    console.error(String(error?.message ?? error).slice(0, 800));
    process.exit(1);
  }
  for (const msg of data?.data?.messages ?? []) {
    const id = msg?.message_id;
    if (!id) continue;
    if (msg.deleted || msg.sender?.sender_type !== "user") continue;
    if (msg.msg_type !== "text" && msg.msg_type !== "post") continue;
    if (chats.length && !chats.includes(msg.chat_id)) continue;
    const content = String(msg.content ?? "");
    // 搜索是模糊匹配，回到原文确认真的包含这个词，压掉无关命中。
    if (!content.toLowerCase().includes(query.toLowerCase())) continue;
    const hit = found.get(id);
    if (hit) hit.hits.add(query);
    else found.set(id, { msg, hits: new Set([query]) });
  }
}

// 回复消息带上被回复的原文，判断「更新了什么」时有上下文。
function repliedText(messageId) {
  try {
    const data = lark(["im", "+messages-mget", "--message-ids", messageId, "--as", "user", "--format", "json"]);
    const list = data?.data?.messages ?? data?.data?.items ?? [];
    return String(list?.[0]?.content ?? "").slice(0, 500);
  } catch {
    return "";
  }
}

const cut = (text, length) => [...String(text ?? "")].slice(0, length).join("");
const events = [...found.values()].map(({ msg, hits }) => {
  const who = msg.sender?.name ?? msg.sender?.id ?? "某人";
  const parent = msg.reply_to ? repliedText(msg.reply_to) : "";
  const where = msg.chat_type === "p2p" ? `与 ${who} 的私聊` : `群聊 ${msg.chat_id}`;
  const words = [...hits].join("、");
  const content = String(msg.content ?? "");
  const signal = STRONG.test(content) || [...hits].some((w) => STRONG.test(w))
    ? "强信号：明确指向测试环境，可自动复测"
    : RELEASE.test(content)
      ? "上线信号：指向正式环境，不测试，只提醒本人简单验证"
      : "弱信号：需判断是否明确";
  return {
    id: `lark-${msg.message_id}`,
    type: "feedback.update",
    subject: msg.message_id,
    summary: cut(`${who}：${msg.content}`, 200),
    detail: [
      `时间：${msg.create_time}`,
      `位置：${where}`,
      `原文：${cut(msg.content, 1000)}`,
      `命中关键词：${words}（${signal}）`,
      parent ? `被回复的消息：${cut(parent, 500)}` : "",
      msg.message_app_link ? `消息链接：${msg.message_app_link}` : "",
    ].filter(Boolean).join("\n"),
    link: msg.message_app_link ?? "",
  };
});

console.log(`查了 ${keywords.length} 个关键词，近 ${hours} 小时命中 ${events.length} 条交付/部署相关消息`);
console.log("");
console.log("```agent-autoloop");
console.log(JSON.stringify({ events }));
console.log("```");
