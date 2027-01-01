#!/usr/bin/env bash
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
"$SCRIPT_DIR/renew-iphone.sh" --force
RC=$?

printf '\n'
if [[ "$RC" -eq 0 ]]; then
  printf '已完成续签，按任意键关闭此窗口...\n'
else
  printf '续签未完成（退出码 %d），请查看上方提示，按任意键关闭此窗口...\n' "$RC"
fi
read -n 1 -s -r _ || true
exit "$RC"
