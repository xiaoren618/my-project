#!/usr/bin/env bash
set -euo pipefail

# 墨韵听书 — Mac 一次性安装 SideStore 引导脚本（适配 Shadowrocket 小火箭 / WireGuard）
# 绝不索取、读取或保存你的 Apple ID 密码

SOURCE_URL="https://moyun-audio.sy169856982.workers.dev/sidestore-source.json"
ILOADER_RELEASES_URL="https://github.com/nab138/iloader/releases"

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

printf '\n=== 墨韵听书 · 手机一键自签（SideStore + 小火箭）一次性配置向导 ===\n\n'
printf '说明：配置完成后，今后每 7 天只需在 iPhone 连接 Wi-Fi、开启小火箭后\n'
printf '      打开 SideStore 点一下 Refresh All，即可彻底摆脱电脑。\n\n'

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

# 2. 一次性安装指引（StosVPN / LocalDevVPN 已下架，改用 Shadowrocket 或 WireGuard）
printf '\n--- 一次性配置步骤（约 3–5 分钟）---\n'
printf '1) 在 Mac 用官方安装器 iloader 安装 SideStore 并推送配对文件：\n'
printf '   • 用数据线连接 iPhone，在 iloader 登录普通免费 Apple ID（仅直连苹果服务器）\n'
printf '   • 选中设备，一键安装 SideStore 并自动导入配对文件（.mobiledevicepairing）\n'
printf '2) 在 iPhone 设置 → 通用 → VPN 与设备管理 信任开发者；\n'
printf '3) 配置本地回环 VPN（二选一）：\n'
printf '   【方案 A · 已有 Shadowrocket 小火箭（零新增 App）】\n'
printf '     • 小火箭 → 设置 → 隧道：关闭「强制路由」与「包含所有网络」\n'
printf '     • 小火箭 → 设置最底部「包含路由」：添加 10.7.0.1/32 并开启\n'
printf '     • SideStore → Settings：开启 EMProxy (WireGuard) Server，关闭 Use Local VPN，确认 Device IP 为 10.7.0.1\n'
printf '   【方案 B · 外区 App Store 免费 WireGuard】\n'
printf '     • 下载 WireGuard 并导入 SideStore 官方 SideStore.conf，开启隧道\n'
printf '4) **重要**：切换前先在旧版墨韵听书 App 内点击「设置 → 导出备份 (.json)」保存书架与进度！\n'
printf '5) 保持连接 Wi-Fi 且开启小火箭/WireGuard，打开 SideStore 登录并完成首次 Refresh，\n'
printf '   然后进入 Sources → 右上角「+」粘贴墨韵听书更新源：\n'
printf '   %s\n\n' "$SOURCE_URL"

# 3. 复制源地址并自动拉起 iloader（若未安装则打开官方下载页）
printf '%s' "$SOURCE_URL" | pbcopy
printf '已复制墨韵听书更新源到剪贴板：%s\n' "$SOURCE_URL"

ILOADER_APP=""
if [[ -d "/Applications/iloader.app" ]]; then
  ILOADER_APP="/Applications/iloader.app"
elif [[ -d "$HOME/Applications/iloader.app" ]]; then
  ILOADER_APP="$HOME/Applications/iloader.app"
fi

if [[ -n "$ILOADER_APP" ]]; then
  printf '检测到已安装 %s，是否立即打开？[Y/n]: ' "$ILOADER_APP"
  IFS= read -r ANS
  ANS="$(trim_input "${ANS:-Y}")"
  if [[ "$ANS" != "n" && "$ANS" != "N" ]]; then
    open "$ILOADER_APP"
  fi
else
  printf '未检测到 iloader.app，是否打开官方下载页？[Y/n]: '
  IFS= read -r ANS
  ANS="$(trim_input "${ANS:-Y}")"
  if [[ "$ANS" != "n" && "$ANS" != "N" ]]; then
    open "$ILOADER_RELEASES_URL"
  fi
fi

printf '\n进阶省心技巧（全自动免点）：\n'
printf '  在 iPhone「快捷指令 → 自动化」中新建：\n'
printf '  条件：接入电源时（或每周定时） → 动作：连接 VPN（小火箭） → 等待 2 秒 → SideStore「Refresh All Apps」\n'
