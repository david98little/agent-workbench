#!/usr/bin/env node
// 09:00 补发安静时段（18:00–次日 09:00）攒下的卡片。
// 队列：~/.agent-autoloop/outbox/pending.jsonl（send-card.mjs 在安静时段写入）。
// 用法：node flush-outbox.mjs [--dry-run]
//   发成功的移出队列；发失败的留在队列里，下次再试（超过 5 次的放弃并记录，避免无限堆积）。
// 只有这张队列里的卡片会被补发；中台自己的卡片由 notify 通道在 09:00 恢复后自动送达。
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveLarkCli } from "../lib/larkcli.mjs";

const LARK_ENTRY = resolveLarkCli();

const outbox = path.join(process.env.USERPROFILE ?? os.homedir(), ".agent-autoloop", "outbox");
const file = path.join(outbox, "pending.jsonl");
const dryRun = process.argv.includes("--dry-run");

if (!existsSync(file)) {
  console.log("补发队列是空的");
  process.exit(0);
}

const rows = readFileSync(file, "utf8")
  .split("\n")
  .map((line) => line.trim())
  .filter(Boolean)
  .map((line) => {
    try {
      return JSON.parse(line);
    } catch {
      return null;
    }
  })
  .filter(Boolean);

if (!rows.length) {
  console.log("补发队列是空的");
  process.exit(0);
}

// 同一张卡夜里被写了两遍只发一次。
const seen = new Set();
const unique = rows.filter((row) => {
  const key = `${row.chatId}|${row.title}|${row.body}`;
  if (seen.has(key)) return false;
  seen.add(key);
  return true;
});

if (dryRun) {
  console.log(`待补发 ${unique.length} 张（去重前 ${rows.length} 条）：`);
  for (const row of unique) console.log(`- ${row.title}（${row.at}）`);
  process.exit(0);
}

const cardOf = (row) => ({
  config: { wide_screen_mode: true },
  header: { template: row.template || "blue", title: { tag: "plain_text", content: row.title || "通知" } },
  elements: [{ tag: "markdown", content: row.body }],
});

const failed = [];
for (const row of unique) {
  const args = [
    "im", "+messages-send",
    "--chat-id", row.chatId || (process.env.FEISHU_CHAT_ID ?? ""),
    "--as", row.as || "bot",
    "--msg-type", "interactive",
    "--content", JSON.stringify(cardOf(row)),
    "--format", "json",
  ];
  const [program, full] = existsSync(LARK_ENTRY)
    ? [process.execPath, [LARK_ENTRY, ...args]]
    : ["lark-cli", args];
  try {
    const out = execFileSync(program, full, { encoding: "utf8", windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
    console.log(`已补发：${row.title} → ${out.slice(0, 160)}`);
  } catch (error) {
    const attempts = (row.attempts || 0) + 1;
    console.error(`补发失败（第 ${attempts} 次）：${row.title} —— ${String(error?.stderr ?? error?.message ?? error).slice(0, 300)}`);
    if (attempts <= 5) failed.push({ ...row, attempts });
    else console.error(`放弃：${row.title}（连续失败 ${attempts} 次）`);
  }
}

const tmp = `${file}.tmp`;
writeFileSync(tmp, failed.map((row) => JSON.stringify(row)).join("\n") + (failed.length ? "\n" : ""), "utf8");
renameSync(tmp, file);
console.log(`补发完成：成功 ${unique.length - failed.length} 张，留队 ${failed.length} 张`);
