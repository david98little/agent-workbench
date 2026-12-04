#!/usr/bin/env node
// 会话侦察扫描器：把近 N 小时内改动过的 Claude/Codex 会话，提炼成「用户发言摘要」清单。
// 只读，不改文件；输出 JSON，供 Agent 判断哪些是新事项。
// 用法：node session-scan.mjs [--hours 26] [--max-sessions 30] [--per-session 10]
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const argv = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : fallback;
};

const HOURS = Number(opt("hours", "26"));
const MAX_SESSIONS = Number(opt("max-sessions", "30"));
const PER_SESSION = Number(opt("per-session", "10"));
const CUT = 240;

const HOME = process.env.USERPROFILE ?? process.env.HOME ?? "";
const CLAUDE_ROOT = path.join(HOME, ".claude", "projects");
const CODEX_ROOT = path.join(HOME, ".codex", "sessions");

const cutoff = Date.now() - HOURS * 3600 * 1000;

function* jsonlLines(file) {
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed[0] !== "{") continue;
    try {
      yield JSON.parse(trimmed);
    } catch {
      // 跳过坏行
    }
  }
}

const cut = (text, length) => [...String(text ?? "").replace(/\s+/g, " ").trim()].slice(0, length).join("");

/** 像系统注入 / 环境上下文 / 工具输出的，不算用户发言 */
function looksSystem(text) {
  const t = text.trim();
  if (!t) return true;
  if (t.startsWith("<") || t.startsWith("# AGENTS.md") || t.startsWith("# CLAUDE.md")) return true;
  if (t.startsWith("Agent 自动化中台按规则")) return true; // autoloop 派活提示词，不是人说的
  if (t.includes("<system-reminder>") || t.includes("<environment_context>")) return true;
  if (t.startsWith("Caveat:") || t.startsWith("This session is being continued")) return true;
  return false;
}

function claudeSession(file, mtime) {
  let project = null;
  let sessionId = path.basename(file, ".jsonl");
  const messages = [];
  for (const d of jsonlLines(file)) {
    if (d?.cwd && !project) project = d.cwd;
    if (d?.sessionId) sessionId = d.sessionId;
    if (d?.type !== "user") continue;
    if (d.isMeta) continue;
    const origin = d.origin?.kind;
    if (origin && origin !== "human") continue;
    const content = d.message?.content;
    let text = "";
    if (typeof content === "string") text = content;
    else if (Array.isArray(content)) {
      text = content
        .filter((item) => item && item.type === "text" && typeof item.text === "string")
        .map((item) => item.text)
        .join("\n");
    }
    if (!text || looksSystem(text)) continue;
    messages.push(cut(text, CUT));
  }
  return { kind: "claude", file, project, sessionId, mtime, messages };
}

function codexSession(file, mtime) {
  let project = null;
  let sessionId = path.basename(file, ".jsonl").replace(/^rollout-/, "").replace(/\.jsonl$/, "");
  const messages = [];
  for (const d of jsonlLines(file)) {
    if (d?.type === "session_meta" && d.payload) {
      project = d.payload.cwd ?? project;
      sessionId = d.payload.session_id ?? sessionId;
      continue;
    }
    if (d?.type !== "response_item") continue;
    const p = d.payload;
    if (!p || p.type !== "message" || p.role !== "user") continue;
    const text = (p.content ?? [])
      .filter((item) => item && item.type === "input_text" && typeof item.text === "string")
      .map((item) => item.text)
      .join("\n");
    if (!text || looksSystem(text)) continue;
    // Codex 也会把用户发言记两遍（response_item + 环境注入），相邻重复的去掉
    const trimmed = cut(text, CUT);
    if (messages[messages.length - 1] !== trimmed) messages.push(trimmed);
  }
  return { kind: "codex", file, project, sessionId, mtime, messages };
}

const sessions = [];

function collectClaude() {
  let dirs = [];
  try {
    dirs = readdirSync(CLAUDE_ROOT, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch {
    return;
  }
  for (const dir of dirs) {
    const at = path.join(CLAUDE_ROOT, dir);
    let files = [];
    try {
      files = readdirSync(at).filter((f) => f.endsWith(".jsonl"));
    } catch {
      continue;
    }
    for (const f of files) {
      const file = path.join(at, f);
      let mtime;
      try {
        mtime = statSync(file).mtimeMs;
      } catch {
        continue;
      }
      if (mtime < cutoff) continue;
      const s = claudeSession(file, mtime);
      if (s.messages.length) sessions.push(s);
    }
  }
}

function collectCodex() {
  const stack = [CODEX_ROOT];
  let seen = 0;
  while (stack.length && seen < 4000) {
    const dir = stack.pop();
    let entries = [];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.name.endsWith(".jsonl")) {
        seen++;
        let mtime;
        try {
          mtime = statSync(full).mtimeMs;
        } catch {
          continue;
        }
        if (mtime < cutoff) continue;
        const s = codexSession(full, mtime);
        if (s.messages.length) sessions.push(s);
      }
    }
  }
}

collectClaude();
collectCodex();

sessions.sort((a, b) => b.mtime - a.mtime);
const picked = sessions.slice(0, MAX_SESSIONS).map((s) => ({
  agent: s.kind,
  project: s.project,
  sessionId: s.sessionId,
  updated: new Date(s.mtime).toISOString(),
  userTurns: s.messages.length,
  messages: s.messages.slice(-PER_SESSION),
  file: s.file,
}));

console.log(
  JSON.stringify(
    {
      scannedAt: new Date().toISOString(),
      hours: HOURS,
      totalSessions: sessions.length,
      picked: picked.length,
      sessions: picked,
    },
    null,
    1,
  ),
);
