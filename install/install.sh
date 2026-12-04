#!/usr/bin/env bash
# 安装智能体工作台到当前用户目录（macOS / Linux）。
# 用法：./install/install.sh [--force]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
FORCE=0
[ "${1:-}" = "--force" ] && FORCE=1

command -v node >/dev/null 2>&1 || { echo "需要 Node.js 22 或更高版本"; exit 1; }
MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
[ "$MAJOR" -ge 22 ] || { echo "需要 Node.js 22+，当前 $MAJOR"; exit 1; }

install_dir() {
  local src="$1" dst="$2" label="$3"
  if [ -e "$dst" ] && [ "$FORCE" = "0" ]; then
    echo "跳过 $label（已存在：$dst）"
    return
  fi
  if [ -e "$dst" ]; then
    mv "$dst" "$dst.bak-$(date +%Y%m%d%H%M%S)"
    echo "已备份旧版本 $dst"
  fi
  mkdir -p "$(dirname "$dst")"
  cp -R "$src" "$dst"
  echo "已安装 $label → $dst"
}

install_dir "$ROOT/task-engine" "$HOME/.task-engine" "台账引擎"

mkdir -p "$HOME/.claude/scripts"
for part in agent feishu env lib; do
  install_dir "$ROOT/scripts/$part" "$HOME/.claude/scripts/$part" "脚本 $part"
done
install_dir "$ROOT/scripts/session-scan.mjs" "$HOME/.claude/scripts/session-scan.mjs" "脚本 session-scan"

mkdir -p "$HOME/.claude/skills"
for d in "$ROOT"/skills/*/; do
  name="$(basename "$d")"
  install_dir "$d" "$HOME/.claude/skills/$name" "技能 $name"
done

install_dir "$ROOT/autoloop/plugins/notify" "$HOME/.agent-autoloop/plugins/notify" "通知插件"

mkdir -p "$HOME/.workbench"
if [ ! -f "$HOME/.workbench/config.json" ]; then
  cp "$ROOT/config/workbench.config.example.json" "$HOME/.workbench/config.json"
  echo "已生成 $HOME/.workbench/config.json（请填写飞书相关字段）"
fi

if [ -f "$HOME/.workbench/config.json" ]; then
  node "$ROOT/bin/render-rules.mjs" --config "$HOME/.workbench/config.json" || true
fi

cat <<'EOF'

下一步：
  1. 编辑 ~/.workbench/config.json，填飞书 tenant / chatId / ownerOpenId / baseToken / tableId
  2. node bin/render-rules.mjs         # 重新渲染 ~/.agent-autoloop/rules.json
  3. 安装并初始化中台：见 docs/runbook.md
EOF
