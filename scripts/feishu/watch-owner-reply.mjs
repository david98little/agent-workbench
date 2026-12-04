#!/usr/bin/env node
// 盯负责人回复：读台账里「执行中/待验收」且有负责人的事项，搜与这些负责人的私聊新消息，
// 命中产出 owner.reply 事件，交给 Agent 关联事项并决定下一步。
// 身份：本人（--as user），只读；按 message_id 去重，存 ~/.task-engine/state/owner-reply.json。
// 用法：node watch-owner-reply.mjs [--hours 26] [--min-interval 0]
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveLarkCli } from "../lib/larkcli.mjs";

const LARK_ENTRY = resolveLarkCli();

const TE_HOME = process.env.TE_HOME ?? path.join(os.homedir(), ".task-engine");
const TE = process.env.TE_BIN ?? path.join(TE_HOME, "bin", "te.mjs");

const STATE_DIR = path.join(TE_HOME, "state");
const STATE_FILE = path.join(STATE_DIR, "owner-reply.json");
const CONTACTS_FILE = path.join(STATE_DIR, "contacts.json");
const SELF_OPEN_ID = process.env.SELF_OPEN_ID ?? (process.env.FEISHU_OWNER_OPEN_ID ?? "");

const argv = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : fallback;
};
const HOURS = Number(opt("hours", "26"));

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
  const [program, full] = existsSync(LARK_ENTRY)
    ? [process.execPath, [LARK_ENTRY, ...args]]
    : ["lark-cli", args];
  const out = execFileSync(program, full, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  return JSON.parse(out);
}

const readJson = (file, fallback) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
};

mkdirSync(STATE_DIR, { recursive: true });

// 1) 台账里的活跃事项（执行中/待验收）与负责人
let items = [];
try {
  const out = execFileSync(process.execPath, [TE, "list", "--json"], { encoding: "utf8", windowsHide: true });
  items = JSON.parse(out).items ?? [];
} catch (error) {
  console.error(String(error?.message ?? error).slice(0, 500));
  process.exit(1);
}
const active = items.filter((it) => (it.stage === "doing" || it.stage === "review") && it.owner);
const owners = [...new Set(active.map((it) => it.owner))];
if (!owners.length) {
  console.log("台账里没有带负责人的活跃事项，跳过。");
  console.log("\n```agent-autoloop");
  console.log(JSON.stringify({ events: [] }));
  console.log("```");
  process.exit(0);
}

// 2) 负责人 → p2p chat_id（缓存优先，缺的用通讯录解析）
const contacts = readJson(CONTACTS_FILE, {});
let contactsDirty = false;
for (const name of owners) {
  if (contacts[name]?.chat_id) continue;
  try {
    const data = lark(["contact", "+search-user", "--query", name, "--as", "user", "--format", "json"]);
    const user = (data?.data?.users ?? []).find((u) => u.localized_name === name) ?? data?.data?.users?.[0];
    if (user?.open_id) {
      contacts[name] = { open_id: user.open_id, chat_id: user.p2p_chat_id ?? "" };
      contactsDirty = true;
    }
  } catch (error) {
    console.error(`解析 ${name} 失败：${String(error?.message ?? error).slice(0, 300)}`);
  }
}
if (contactsDirty) writeFileSync(CONTACTS_FILE, JSON.stringify(contacts, null, 1));

// 3) 搜与每个负责人的私聊新消息
const state = readJson(STATE_FILE, { seen: [] });
const seen = new Set(state.seen);
const start = isoLocal(new Date(Date.now() - HOURS * 3600 * 1000));
const cut = (t, n) => [...String(t ?? "")].slice(0, n).join("");
const events = [];

for (const name of owners) {
  const chatId = contacts[name]?.chat_id;
  if (!chatId) continue;
  let messages = [];
  try {
    const data = lark([
      "im", "+messages-search",
      "--chat-id", chatId,
      "--start", start,
      "--page-size", "50",
      "--page-all",
      "--as", "user",
      "--format", "json",
    ]);
    messages = data?.data?.messages ?? [];
  } catch (error) {
    console.error(`搜 ${name} 的消息失败：${String(error?.message ?? error).slice(0, 300)}`);
    continue;
  }

  // 保留双方消息：对方的消息产出事件，自己的消息作为上下文（交办内容往往在自己发的消息里）
  const all = [];
  for (const msg of messages) {
    const id = msg?.message_id;
    if (!id) continue;
    if (msg.deleted) continue;
    if (msg.sender?.sender_type !== "user") continue;
    if (!["text", "post", "image", "file"].includes(msg.msg_type)) continue;
    all.push({ msg, self: msg.sender?.id === SELF_OPEN_ID });
  }
  all.sort((a, b) => String(a.msg.create_time).localeCompare(String(b.msg.create_time)));

  const plain = (m) => String(m.content ?? "").replace(/\s+/g, "").replace(/\[[^\]]*\]/g, "");
  const isSmallTalk = (m) => /^(好的?|好嘞|收到|ok|okay|嗯+|👌|👍|谢谢|辛苦了)[。！!~～]?$/i.test(plain(m));

  // 对方的新消息 → 候选事件；自己的新消息 → 上下文
  const fresh = [];
  const selfContext = [];
  for (const { msg, self } of all) {
    const id = msg.message_id;
    if (seen.has(id)) continue;
    if (self) {
      selfContext.push(msg);
      seen.add(id);
      continue;
    }
    fresh.push(msg);
  }
  // 已读水位里没有的旧自己消息（首次运行/补扫窗口内的）也要能被引用
  for (const { msg, self } of all) {
    if (self && !selfContext.includes(msg)) selfContext.push(msg);
  }
  if (!fresh.length) continue;

  // 同一负责人连续发言（相邻 ≤15 分钟）合并成一个事件，避免一次对话触发多轮处理
  fresh.sort((a, b) => String(a.create_time).localeCompare(String(b.create_time)));
  const groups = [];
  for (const msg of fresh) {
    const t = Date.parse(String(msg.create_time).replace(" ", "T")) || 0;
    const last = groups[groups.length - 1];
    if (last && t - last.lastT <= 15 * 60 * 1000) {
      last.msgs.push(msg);
      last.lastT = t;
    } else {
      groups.push({ msgs: [msg], lastT: t });
    }
  }

  const toMs = (m) => Date.parse(String(m.create_time).replace(" ", "T")) || 0;
  const related = active.filter((it) => it.owner === name);
  for (const group of groups) {
    const first = group.msgs[0];
    const groupStart = toMs(first);
    // 该组之前 2 小时内你发的消息（最多 3 条），作为交办上下文
    const before = selfContext
      .filter((m) => {
        const t = toMs(m);
        return t <= groupStart + 60 * 1000 && groupStart - t <= 2 * 3600 * 1000;
      })
      .slice(-3);
    const allSmallTalk = group.msgs.every((m) => isSmallTalk(m));
    if (allSmallTalk && !before.length) {
      // 纯寒暄且没有上下文：不产出事件（省处理轮次）
      for (const m of group.msgs) seen.add(m.message_id);
      continue;
    }
    const youLines = before.map((m) => {
      const content = String(m.content ?? "") || `[${m.msg_type}]`;
      return `· ${m.create_time}  ${cut(content, 300)}`;
    });
    const lines = group.msgs.map((m) => {
      const content = String(m.content ?? "") || `[${m.msg_type}]`;
      return `· ${m.create_time}  ${cut(content, 400)}`;
    });
    events.push({
      id: `owner-${first.message_id}`,
      type: "owner.reply",
      subject: first.message_id,
      summary: cut(`${name}（${group.msgs.length} 条）：${String(first.content ?? "").replace(/\s+/g, " ")}`, 200),
      detail: [
        `负责人：${name}（私聊 ${chatId}）`,
        youLines.length ? `你之前发的（交办上下文）：` : "",
        ...youLines,
        youLines.length ? `` : "",
        `对方新消息 ${group.msgs.length} 条：`,
        ...lines,
        ``,
        `该负责人名下活跃事项：`,
        ...related.map(
          (it) =>
            `  ${it.id}《${it.title}》｜${it.stage === "review" ? "待验收" : "执行中"}｜${it.priority ? `优先级${it.priority}` : ""}${it.due ? `｜截止${it.due}` : ""}` +
            `${it.advice ? `\n    建议：${cut(it.advice, 200)}` : ""}`,
        ),
        first.message_app_link ? `消息链接：${first.message_app_link}` : "",
      ]
        .filter((l) => l !== null)
        .join("\n"),
      link: first.message_app_link ?? "",
    });
    for (const m of group.msgs) seen.add(m.message_id);
  }
}

// 4) 去重水位落盘（保留最近 800 条）
const seenList = [...seen].slice(-800);
writeFileSync(STATE_FILE, JSON.stringify({ seen: seenList, updatedAt: new Date().toISOString() }, null, 1));

console.log(`盯了 ${owners.length} 位负责人（${owners.join("、")}），近 ${HOURS} 小时新回复 ${events.length} 条`);
console.log("");
console.log("```agent-autoloop");
console.log(JSON.stringify({ events }));
console.log("```");
