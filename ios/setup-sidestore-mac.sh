#!/usr/bin/env bash
set -euo pipefail

# 墨韵听书 — Mac 一次性安装 SideStore 引导脚本（之后即可脱离电脑在手机上自签与续签）
# 绝不索取、读取或保存你的 Apple ID 密码

SOURCE_URL="https://moyun-audio.sy169856982.workers.dev/sidestore-source.json"
SIDESTORE_URL="https://sidestore.io/"

TMP_DIR="$(mktemp -d)"
chmod 700 "$TMP_DIR"
cleanup() {
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT INT TERM

trim_input() {
  local s="$1"
  s="${s#"${s%%[![:space:]]*}"}"
  s="${s%"${s##*[![:space:]]}"}"
  printf '%s' "$s"
}

printf '\n=== 墨韵听书 · 手机一键自签（SideStore）一次性配置向导 ===\n\n'
printf '说明：配置完成后，今后每 7 天只需在 iPhone 上打开 StosVPN + SideStore 点一下 Refresh，\n'
printf '      或配合 iOS「快捷指令」充电自动续签，彻底无需再插电脑。\n\n'

# 1. 检测当前连接的 iPhone
FOUND_DEV_DIR=""
if [[ -x "/Applications/Xcode.app/Contents/Developer/usr/bin/xcrun" ]]; then
  FOUND_DEV_DIR="/Applications/Xcode.app/Contents/Developer"
elif [[ -x "$HOME/Downloads/Xcode.app/Contents/Developer/usr/bin/xcrun" ]]; then
  FOUND_DEV_DIR="$HOME/Downloads/Xcode.app/Contents/Developer"
fi

if [[ -n "$FOUND_DEV_DIR" ]]; then
  DEV_JSON="$TMP_DIR/devices.json"
  DEVELOPER_DIR="$FOUND_DEV_DIR" xcrun devicectl list devices --timeout 5 --json-output "$DEV_JSON" >/dev/null 2>&1 || true
  if [[ -s "$DEV_JSON" ]]; then
    python3 - "$DEV_JSON" <<'PYEOF'
import json, sys
data = json.load(open(sys.argv[1], "r", encoding="utf-8"))
found = []
for d in data.get("result", {}).get("devices", []) or []:
    hw = d.get("hardwareProperties") or {}
    props = d.get("deviceProperties") or {}
    conn = d.get("connectionProperties") or {}
    if hw.get("reality") == "physical" and hw.get("platform") == "iOS":
        found.append((props.get("name", "iPhone"), conn.get("tunnelState", "unknown"), conn.get("transportType", "unknown")))
if found:
    for name, state, tr in found:
        print(f"[已检测到真机] {name}（状态：{state}，连接：{tr}）")
else:
    print("[提示] 暂未检测到已连接的 iPhone，请用数据线连接并解锁。")
PYEOF
  fi
fi

# 2. 一次性安装指引
printf '\n--- 一次性准备步骤（约 3–5 分钟）---\n'
printf '1) 在 iPhone App Store 搜索并安装免费工具：StosVPN（或 LocalDevVPN）\n'
printf '2) 在 Mac 下载并打开官方安装器 iloader（SideStore 官网提供）：%s\n' "$SIDESTORE_URL"
printf '   • 用数据线连接 iPhone，在 iloader 内登录普通免费 Apple ID（仅本地直连苹果服务器）\n'
printf '   • 选择一键安装 SideStore 并自动生成/导入配对文件（.mobiledevicepairing）\n'
printf '3) 在 iPhone 上信任开发者并开启 StosVPN，打开 SideStore 完成登录与首次 Refresh\n'
printf '4) **重要**：卸载或覆盖前，先在旧版墨韵听书 App 里点击「设置 → 导出备份 (.json)」保存书架与进度！\n'
printf '5) 在 SideStore → Sources 右上角「+」粘贴墨韵听书专属更新源：\n'
printf '   %s\n' "$SOURCE_URL"
printf '   添加后即可直接在手机一键安装与更新墨韵听书！\n\n'

printf '是否现在将专属源 URL 复制到剪贴板并打开 SideStore 官网？[Y/n]: '
IFS= read -r ANS
ANS="$(trim_input "${ANS:-Y}")"
if [[ "$ANS" != "n" && "$ANS" != "N" ]]; then
  printf '%s' "$SOURCE_URL" | pbcopy
  printf '已复制源地址到剪贴板：%s\n' "$SOURCE_URL"
  open "$SIDESTORE_URL"
fi

printf '\n进阶省心技巧（全自动免点）：\n'
printf '  在 iPhone「快捷指令 → 自动化」中新建：\n'
printf '  条件：接入电源时（或每周定时） → 动作：打开 StosVPN → 连接 VPN → 等待 2 秒 → SideStore「Refresh All Apps」\n'
