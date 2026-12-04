#!/usr/bin/env node
// 为台账事项创建任务工作目录：task.md / coverage.md / review.md / evidence/
// 用法：node task-workdir.mjs <编号> [--title 标题] [--force]
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const HOME = process.env.USERPROFILE ?? process.env.HOME ?? "";
const ROOT = path.join(HOME, ".task-engine");
const TEMPLATES = path.join(ROOT, "templates");

const argv = process.argv.slice(2);
const id = argv.find((arg) => !arg.startsWith("--"));
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : fallback;
};
const title = opt("title", "");
const force = argv.includes("--force");

if (!id) {
  console.error("用法：node task-workdir.mjs <编号> [--title 标题] [--force]");
  process.exit(1);
}

const dir = path.join(ROOT, "work", id);
if (existsSync(dir) && !force) {
  console.log(dir);
  process.exit(0);
}

mkdirSync(path.join(dir, "evidence"), { recursive: true });
const fill = (name, replacements) => {
  let text = readFileSync(path.join(TEMPLATES, name), "utf8");
  for (const [from, to] of Object.entries(replacements)) text = text.split(from).join(to);
  writeFileSync(path.join(dir, name), text, "utf8");
};
fill("task.md", { "<编号>": id, "<标题>": title });
fill("coverage.md", { "<编号>": id });
fill("review.md", { "<编号>": id });
fill("report.md", { "<编号>": id });
console.log(dir);
