#!/usr/bin/env bash
# macOS / Linux 版的会话跳转：解析 agent-autoloop://open?session=...&cwd=... 并打开终端。
# 用法：open-claude-session.sh "agent-autoloop://open?session=xxx&cwd=/path/to/work"
# macOS 要让它能被点击触发，需要包一个 .app（见 docs/runbook.md）。
set -euo pipefail

URI="${1:-}"
LOG="$HOME/.agent-autoloop/logs/open-session.log"
mkdir -p "$(dirname "$LOG")"
echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $URI" >>"$LOG" 2>/dev/null || true

query() {
  printf '%s' "$URI" | sed -n "s/.*[?&]$1=\([^&]*\).*/\1/p" | head -1
}

SESSION="$(query session)"
CWD="$(query cwd)"

if ! printf '%s' "$SESSION" | grep -Eq '^[0-9a-fA-F-]{10,}$'; then
  SESSION=""
fi
if [ -z "$CWD" ] || [ ! -d "$CWD" ]; then
  CWD="$HOME"
fi

if [ -n "$SESSION" ] && command -v claude >/dev/null 2>&1; then
  CMD="claude --resume $SESSION"
else
  CMD="node \"\$HOME/.agent-autoloop/app/bin/agent-autoloop.ts\" status"
fi

if [ "$(uname)" = "Darwin" ]; then
  osascript -e "tell application \"Terminal\" to do script \"cd '${CWD//\"/\\\"}' && ${CMD//\"/\\\"}\""
  osascript -e 'tell application "Terminal" to activate'
else
  if command -v gnome-terminal >/dev/null 2>&1; then
    gnome-terminal -- bash -lc "cd '$CWD' && $CMD; exec bash"
  elif command -v x-terminal-emulator >/dev/null 2>&1; then
    x-terminal-emulator -e bash -lc "cd '$CWD' && $CMD; exec bash"
  else
    echo "没找到可用终端，请手动执行：cd '$CWD' && $CMD"
    exit 1
  fi
fi
