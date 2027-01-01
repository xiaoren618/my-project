#!/usr/bin/env bash
set -euo pipefail

# 墨韵听书 — 零付费个人 Apple ID 7 天签名自动/一键续签脚本
# 支持参数：
#   --auto       后台定时巡检模式（距上次成功签名 < 5 天直接静默退出）
#   --force      无视 5 天间隔强制立即重新签名安装
#   --no-launch  安装后不自动拉起前台 App

AUTO_MODE=0
FORCE_MODE=0
NO_LAUNCH=0
for arg in "$@"; do
  case "$arg" in
    --auto) AUTO_MODE=1 ;;
    --force) FORCE_MODE=1 ;;
    --no-launch) NO_LAUNCH=1 ;;
    -h|--help)
      printf '用法：%s [--auto] [--force] [--no-launch]\n' "$0"
      exit 0
      ;;
    *)
      printf '未知参数：%s\n' "$arg" >&2
      exit 1
      ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
IOS_DIR="$SCRIPT_DIR/MoYunAudio"
WEBAPP_DIR="$IOS_DIR/WebApp"
PROJ_PATH="$IOS_DIR/MoYunAudio.xcodeproj"
DERIVED_DIR="$HOME/Library/Caches/MoYunAudioRenewDerivedData"
LAST_SIGN_FILE="$HOME/.moyun-audio-last-sign"
LAST_NOTIFY_FILE="$HOME/.moyun-audio-last-notify"
MIN_INTERVAL_SEC=432000   # 5 天
NOTIFY_INTERVAL_SEC=86400 # 24 小时
BUNDLE_ID="com.moyun.audio.finf"

TMP_DIR="$(mktemp -d)"
chmod 700 "$TMP_DIR"
cleanup() {
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT INT TERM

log() {
  printf '[%s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"
}

notify_user() {
  local title="$1"
  local message="$2"
  osascript -e "display notification \"${message}\" with title \"${title}\"" >/dev/null 2>&1 || true
}

write_secure_stamp() {
  local target="$1"
  local val="$2"
  local tmp_file="$TMP_DIR/stamp.$$"
  printf '%s\n' "$val" > "$tmp_file"
  chmod 600 "$tmp_file"
  mv -f "$tmp_file" "$target"
}

read_stamp() {
  local target="$1"
  if [[ -f "$target" ]]; then
    local raw
    raw="$(cat "$target" 2>/dev/null || true)"
    raw="${raw//[[:space:]]/}"
    if [[ "$raw" =~ ^[0-9]+$ ]]; then
      printf '%s' "$raw"
      return 0
    fi
  fi
  printf '0'
}

NOW_TS="$(date +%s)"

# 0. 自动巡检模式：距上次成功签名未满 5 天则静默退出
if [[ "$AUTO_MODE" -eq 1 && "$FORCE_MODE" -eq 0 ]]; then
  LAST_SIGN_TS="$(read_stamp "$LAST_SIGN_FILE")"
  ELAPSED=$(( NOW_TS - LAST_SIGN_TS ))
  if [[ "$LAST_SIGN_TS" -gt 0 && "$ELAPSED" -lt "$MIN_INTERVAL_SEC" ]]; then
    exit 0
  fi
fi

# 1. 查找完整版 Xcode Developer 目录
FOUND_DEV_DIR=""
if [[ -n "${DEVELOPER_DIR:-}" && -x "${DEVELOPER_DIR}/usr/bin/xcodebuild" ]]; then
  FOUND_DEV_DIR="$DEVELOPER_DIR"
elif [[ -x "/Applications/Xcode.app/Contents/Developer/usr/bin/xcodebuild" ]]; then
  FOUND_DEV_DIR="/Applications/Xcode.app/Contents/Developer"
elif [[ -x "$HOME/Downloads/Xcode.app/Contents/Developer/usr/bin/xcodebuild" ]]; then
  FOUND_DEV_DIR="$HOME/Downloads/Xcode.app/Contents/Developer"
else
  CUR_SELECT=""
  if xcode-select -p > "$TMP_DIR/xcode-select.txt" 2>/dev/null; then
    CUR_SELECT="$(cat "$TMP_DIR/xcode-select.txt")"
  fi
  if [[ -n "$CUR_SELECT" && -x "${CUR_SELECT}/usr/bin/xcodebuild" ]]; then
    FOUND_DEV_DIR="$CUR_SELECT"
  fi
fi

if [[ -z "$FOUND_DEV_DIR" ]]; then
  log "错误：未找到完整版 Xcode（已检查 /Applications/Xcode.app 与 ~/Downloads/Xcode.app）。"
  if [[ "$AUTO_MODE" -eq 1 ]]; then
    notify_user "墨韵听书续签失败" "未找到完整版 Xcode，请确认 Xcode.app 位置"
  fi
  exit 1
fi
export DEVELOPER_DIR="$FOUND_DEV_DIR"
log "已定位 Xcode 开发目录。"

# 2. 动态读取本机 Xcode 登录的免费 Personal Team（不打印明文 Team ID 或邮箱）
PLIST_FILE="$TMP_DIR/xcode-prefs.plist"
chmod 600 "$TMP_DIR/xcode-prefs.plist" 2>/dev/null || true
if ! defaults export com.apple.dt.Xcode - > "$PLIST_FILE" 2>"$TMP_DIR/defaults.err"; then
  log "错误：无法读取 Xcode 配置（请确认已在 Xcode Settings → Accounts 登录免费 Apple ID）。"
  cat "$TMP_DIR/defaults.err" >&2 || true
  exit 1
fi
chmod 600 "$PLIST_FILE"

TEAM_FILE="$TMP_DIR/team.txt"
python3 - "$PLIST_FILE" "$TEAM_FILE" <<'PYEOF'
import plistlib, sys

plist_path, out_path = sys.argv[1], sys.argv[2]
with open(plist_path, "rb") as f:
    data = plistlib.load(f)

teams_by_id = data.get("IDEProvisioningTeamByIdentifier") or {}
free_candidates = []
other_candidates = []

def collect(obj):
    if isinstance(obj, dict):
        tid = obj.get("teamID")
        if isinstance(tid, str) and tid.strip():
            if obj.get("isFreeProvisioningTeam"):
                free_candidates.append(tid.strip())
            else:
                other_candidates.append(tid.strip())
        for v in obj.values():
            collect(v)
    elif isinstance(obj, list):
        for item in obj:
            collect(item)

collect(teams_by_id)
chosen = free_candidates[0] if free_candidates else (other_candidates[0] if other_candidates else "")
if not chosen:
    sys.exit(2)
with open(out_path, "w", encoding="utf-8") as f:
    f.write(chosen)
PYEOF
if [[ ! -s "$TEAM_FILE" ]]; then
  log "错误：未在 Xcode 中找到可用的 Personal Team，请先打开 Xcode → Settings → Accounts 登录免费 Apple ID。"
  exit 1
fi
chmod 600 "$TEAM_FILE"
TEAM_ID="$(cat "$TEAM_FILE")"
log "已读取本机 Xcode Personal Team（已脱敏）。"

# 动态读取工程当前 Bundle ID（默认回退 com.moyun.audio.finf）
if [[ -f "$IOS_DIR/project.yml" ]]; then
  DETECTED_BID="$(python3 - "$IOS_DIR/project.yml" <<'PYEOF'
import re, sys
text = open(sys.argv[1], "r", encoding="utf-8").read()
m = re.search(r"MoYunAudio:.*?PRODUCT_BUNDLE_IDENTIFIER:\s*([A-Za-z0-9._-]+)", text, re.S)
print(m.group(1) if m else "")
PYEOF
)"
  if [[ -n "$DETECTED_BID" ]]; then
    BUNDLE_ID="$DETECTED_BID"
  fi
fi

# 3. 探测已连接或同 Wi-Fi 配对的 iPhone（兼容 wired / localNetwork）
DEVICES_JSON="$TMP_DIR/devices.json"
xcrun devicectl list devices --timeout 5 --json-output "$DEVICES_JSON" > "$TMP_DIR/devicectl-list.log" 2>&1 || true

DEVICE_INFO_FILE="$TMP_DIR/device.txt"
DEV_RC=0
python3 - "$DEVICES_JSON" "$DEVICE_INFO_FILE" <<'PYEOF' || DEV_RC=$?
import json, os, sys

json_path, out_path = sys.argv[1], sys.argv[2]
if not os.path.exists(json_path) or os.path.getsize(json_path) == 0:
    sys.exit(3)

with open(json_path, "r", encoding="utf-8") as f:
    data = json.load(f)

devices = data.get("result", {}).get("devices", []) or []
candidates = []
for d in devices:
    hw = d.get("hardwareProperties") or {}
    props = d.get("deviceProperties") or {}
    conn = d.get("connectionProperties") or {}
    if hw.get("platform") != "iOS" and hw.get("deviceType") != "iPhone":
        continue
    if hw.get("reality") and hw.get("reality") != "physical":
        continue
    tunnel = (conn.get("tunnelState") or "").lower()
    pairing = (conn.get("pairingState") or "").lower()
    transport = (conn.get("transportType") or "").lower()
    if tunnel in ("connected", "available") or (pairing == "paired" and transport in ("wired", "localnetwork")):
        cid = d.get("identifier") or ""
        udid = hw.get("udid") or ""
        name = props.get("name") or "iPhone"
        if cid and udid:
            score = 0 if tunnel == "connected" else 1
            if transport == "wired":
                score -= 0.5
            candidates.append((score, cid, udid, name, transport or tunnel))

if not candidates:
    sys.exit(4)

candidates.sort(key=lambda item: item[0])
_, cid, udid, name, mode = candidates[0]
with open(out_path, "w", encoding="utf-8") as f:
    f.write(f"{cid}\n{udid}\n{name}\n{mode}\n")
PYEOF

if [[ "$DEV_RC" -ne 0 || ! -s "$DEVICE_INFO_FILE" ]]; then
  if [[ "$AUTO_MODE" -eq 1 ]]; then
    LAST_NOTIFY_TS="$(read_stamp "$LAST_NOTIFY_FILE")"
    if [[ $(( NOW_TS - LAST_NOTIFY_TS )) -ge "$NOTIFY_INTERVAL_SEC" ]]; then
      notify_user "墨韵听书续签提醒" "墨韵听书签名剩余不足 2 天，请将 iPhone 连接 Mac（或保持同 Wi-Fi）即可自动续签"
      write_secure_stamp "$LAST_NOTIFY_FILE" "$NOW_TS"
    fi
    log "暂未检测到可续签的 iPhone，已按自动模式跳过。"
    exit 0
  fi
  log "未检测到已连接的 iPhone 真机。"
  printf '\n请按以下步骤操作后重试：\n'
  printf '  1) 若用无线续签：确保 iPhone 与 Mac 连在同一个 Wi-Fi，并将 iPhone 解锁亮屏后重试；\n'
  printf '  2) 若仍未发现：用数据线将 iPhone 连接 Mac 并点「信任此电脑」（CoreDevice 配对后即可支持无线续签）。\n\n'
  exit 1
fi

COREDEVICE_ID="$(sed -n '1p' "$DEVICE_INFO_FILE")"
HW_UDID="$(sed -n '2p' "$DEVICE_INFO_FILE")"
DEV_NAME="$(sed -n '3p' "$DEVICE_INFO_FILE")"
CONN_MODE="$(sed -n '4p' "$DEVICE_INFO_FILE")"
log "已检测到目标真机：${DEV_NAME}（连接方式：${CONN_MODE}）。"

# 4. 同步最新前端静态资源到 WebApp/
log "正在同步最新前端文件到 ios/MoYunAudio/WebApp/ ..."
rm -rf "$WEBAPP_DIR"
mkdir -p "$WEBAPP_DIR"
cp "$REPO_ROOT/index.html" \
   "$REPO_ROOT/styles.css" \
   "$REPO_ROOT/app.js" \
   "$REPO_ROOT/epub.js" \
   "$REPO_ROOT/manifest.json" \
   "$REPO_ROOT/sw.js" \
   "$REPO_ROOT/icon.svg" \
   "$REPO_ROOT/icon-192.png" \
   "$REPO_ROOT/icon-512.png" \
   "$WEBAPP_DIR/"
cp -R "$REPO_ROOT/src" "$WEBAPP_DIR/"

# 4.5 若在工作区交互运行，顺手更新 ~/Developer/MoYunAudioAutoRenew 免TCC后台镜像
AUTO_MIRROR="$HOME/Developer/MoYunAudioAutoRenew"
if [[ "$REPO_ROOT" != "$AUTO_MIRROR" && -d "$AUTO_MIRROR" ]]; then
  mkdir -p "$AUTO_MIRROR/ios"
  cp "$REPO_ROOT/index.html" "$REPO_ROOT/styles.css" "$REPO_ROOT/app.js" "$REPO_ROOT/epub.js" "$REPO_ROOT/manifest.json" "$REPO_ROOT/sw.js" "$REPO_ROOT/icon.svg" "$REPO_ROOT/icon-192.png" "$REPO_ROOT/icon-512.png" "$AUTO_MIRROR/"
  rm -rf "$AUTO_MIRROR/src" "$AUTO_MIRROR/ios/MoYunAudio"
  cp -R "$REPO_ROOT/src" "$AUTO_MIRROR/"
  cp -R "$IOS_DIR" "$AUTO_MIRROR/ios/"
  cp "$SCRIPT_DIR/renew-iphone.sh" "$AUTO_MIRROR/ios/renew-iphone.sh"
  chmod +x "$AUTO_MIRROR/ios/renew-iphone.sh"
fi

# 5. 使用固定 DerivedData 增量编译并自动刷新免费签名（带最多 3 次重试）
if [[ ! -d "$PROJ_PATH" ]]; then
  log "错误：未找到工程文件 $PROJ_PATH"
  exit 1
fi
mkdir -p "$DERIVED_DIR"

BUILD_LOG="$TMP_DIR/xcodebuild.log"
BUILD_OK=0
for attempt in 1 2 3; do
  log "正在编译并签名 MoYunAudio（第 ${attempt}/3 次）..."
  set +e
  xcodebuild \
    -project "$PROJ_PATH" \
    -scheme MoYunAudio \
    -configuration Debug \
    -destination "id=${HW_UDID}" \
    -derivedDataPath "$DERIVED_DIR" \
    -allowProvisioningUpdates \
    DEVELOPMENT_TEAM="$TEAM_ID" \
    build > "$BUILD_LOG" 2>&1
  RC=$?
  set -e
  if [[ "$RC" -eq 0 ]]; then
    BUILD_OK=1
    break
  fi
  if [[ "$attempt" -lt 3 ]]; then
    log "本次编译/签名未成功（退出码 ${RC}），3 秒后重试..."
    sleep 3
  fi
done

if [[ "$BUILD_OK" -ne 1 ]]; then
  log "错误：编译或签名失败，最后 40 行日志（已脱敏）如下："
  tail -n 40 "$BUILD_LOG" | sed -E 's/DEVELOPMENT_TEAM = [A-Z0-9]+/DEVELOPMENT_TEAM = <REDACTED>/g; s/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/<REDACTED_EMAIL>/g' >&2 || true
  if [[ "$AUTO_MODE" -eq 1 ]]; then
    notify_user "墨韵听书续签失败" "编译或签名失败，请双击运行「双击续签墨韵听书.command」查看详情"
  fi
  exit 1
fi

APP_PATH="$DERIVED_DIR/Build/Products/Debug-iphoneos/MoYunAudio.app"
if [[ ! -d "$APP_PATH" ]]; then
  log "错误：未找到构建产物 $APP_PATH"
  exit 1
fi

# 6. 覆盖安装到 iPhone（保留本地书籍、进度与开发者信任）
INSTALL_LOG="$TMP_DIR/install.log"
log "正在覆盖安装到 ${DEV_NAME}（保留书籍与阅读进度）..."
set +e
xcrun devicectl device install app --device "$COREDEVICE_ID" "$APP_PATH" 2>&1 | tee "$INSTALL_LOG"
INSTALL_RC="${PIPESTATUS[0]}"
set -e
if [[ "$INSTALL_RC" -ne 0 ]]; then
  log "错误：安装失败（退出码 ${INSTALL_RC}）。"
  if [[ "$AUTO_MODE" -eq 1 ]]; then
    notify_user "墨韵听书续签失败" "安装到 iPhone 失败，请解锁手机后双击续签脚本重试"
  fi
  exit 1
fi

# 7. 非自动模式且未禁用时拉起 App
if [[ "$AUTO_MODE" -eq 0 && "$NO_LAUNCH" -eq 0 ]]; then
  log "正在真机上启动墨韵听书..."
  xcrun devicectl device process launch --device "$COREDEVICE_ID" "$BUNDLE_ID" > "$TMP_DIR/launch.log" 2>&1 || true
fi

# 8. 记录本次签名时间戳并汇报有效期
SIGN_TS="$(date +%s)"
write_secure_stamp "$LAST_SIGN_FILE" "$SIGN_TS"
EXPIRE_AT="$(date -v+7d '+%Y-%m-%d %H:%M')"
log "续签与安装完成！新有效期预计至：${EXPIRE_AT}"
if [[ "$AUTO_MODE" -eq 1 ]]; then
  notify_user "墨韵听书已自动续签成功" "新有效期 7 天（预计至 ${EXPIRE_AT}）"
fi
