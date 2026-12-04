// 跨平台定位 lark-cli 的入口脚本。
// 优先级：LARK_CLI_ENTRY 环境变量 → 各平台常见全局安装路径 → `npm root -g` → 返回 "lark-cli"（交给 PATH）。
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const REL = ["@larksuite", "cli", "scripts", "run.js"];

export function resolveLarkCli() {
  if (process.env.LARK_CLI_ENTRY) return process.env.LARK_CLI_ENTRY;

  const candidates = [
    // Windows：npm 全局目录
    path.join(process.env.APPDATA ?? "", "npm", "node_modules", ...REL),
    // macOS / Linux：常见全局前缀
    "/opt/homebrew/lib/node_modules/@larksuite/cli/scripts/run.js",
    "/usr/local/lib/node_modules/@larksuite/cli/scripts/run.js",
    path.join(os.homedir(), ".npm-global", "lib", "node_modules", ...REL),
  ];

  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }

  try {
    const root = execFileSync("npm", ["root", "-g"], { encoding: "utf8" }).trim();
    if (root) {
      const p = path.join(root, ...REL);
      if (fs.existsSync(p)) return p;
    }
  } catch {
    // npm 不在 PATH 就忽略
  }

  return "lark-cli";
}
