#!/usr/bin/env bash
set -euo pipefail

# 墨韵听书 — 零付费原生 iOS 启动与准备向导
# 支持：1) Xcode CarPlay 模拟器免审批调试  2) 个人免费 Apple ID USB 7天真机侧载

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
IOS_DIR="$SCRIPT_DIR/MoYunAudio"
WEBAPP_DIR="$IOS_DIR/WebApp"
PROJ_PATH="$IOS_DIR/MoYunAudio.xcodeproj"
PBXPROJ_PATH="$PROJ_PATH/project.pbxproj"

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
  s="${s#\"}"
  s="${s%\"}"
  s="${s#\'}"
  s="${s%\'}"
  printf '%s' "$s"
}

printf '\n=== 墨韵听书 · 零付费原生 iOS 向导 ===\n'

# 1. 同步最新前端静态文件到 WebApp/
printf '\n[1/3] 正在同步最新前端文件到 ios/MoYunAudio/WebApp/ ...\n'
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
printf '同步完成。\n'

# 2. 检查完整版 Xcode
printf '\n[2/3] 正在检查完整版 Xcode ...\n'
if [[ ! -d "/Applications/Xcode.app" ]]; then
  MACOS_VER="$(sw_vers -productVersion 2>/dev/null || echo '未知')"
  printf '当前未检测到 /Applications/Xcode.app（仅有 Command Line Tools，macOS %s）。\n' "$MACOS_VER"
  printf '提示：Mac App Store 最新版 Xcode 要求更高系统版本；可免升级直接从 Apple 官网下载兼容历史版（普通免费 Apple ID 即可登录）：\n'
  printf '  • Xcode 26.0（最低要求 macOS 15.6，兼容 iOS 26 真机）\n'
  printf '  • Xcode 16.4（最低要求 macOS 15.3，兼容 iOS 18 及以下）\n'
  printf '是否现在用浏览器打开 Apple 官方下载页？[Y/n]: '
  IFS= read -r OPEN_URL
  OPEN_URL="$(trim_input "${OPEN_URL:-Y}")"
  if [[ "$OPEN_URL" != "n" && "$OPEN_URL" != "N" ]]; then
    open "https://developer.apple.com/download/all/?q=Xcode"
  fi
  printf '\n下载 .xip 并解压拖入「应用程序」后，再次运行本脚本即可一键打开工程。\n'
  exit 0
fi

XCODE_DEV="/Applications/Xcode.app/Contents/Developer"
CUR_DEV="$(xcode-select -p 2>/dev/null || true)"
if [[ "$CUR_DEV" != "$XCODE_DEV" ]]; then
  printf '提示：当前 xcode-select 指向 %s。\n' "$CUR_DEV"
  printf '如需切换至完整 Xcode，可执行：sudo xcode-select -s %s\n' "$XCODE_DEV"
fi

# 3. 选择零付费调试模式
printf '\n[3/3] 请选择零付费模式：\n'
printf '  1) Xcode CarPlay 模拟器调试（推荐 · 免审批、免登录 Apple ID）\n'
printf '  2) 个人免费 Apple ID USB 侧载真机（7天有效，需插线信任设备）\n'
printf '请输入 1 或 2 [默认 1]: '
IFS= read -r MODE_RAW
MODE="$(trim_input "${MODE_RAW:-1}")"

if [[ "$MODE" == "2" ]]; then
  printf '\n个人免费 Apple ID 真机侧载要求 Bundle ID 全球唯一。\n'
  printf '请输入你的唯一 Bundle ID 后缀（仅字母/数字，留空保留当前值）:\n> '
  IFS= read -r SUFFIX_RAW
  SUFFIX="$(trim_input "${SUFFIX_RAW:-}")"
  if [[ -n "$SUFFIX" ]]; then
    if [[ ! "$SUFFIX" =~ ^[a-zA-Z0-9-]+$ ]]; then
      printf '错误：后缀仅支持英文字母、数字和短横线。\n'
      exit 1
    fi
    NEW_BID="com.moyun.audio.${SUFFIX}"
    if [[ -f "$PBXPROJ_PATH" ]]; then
      sed -i '' "s/PRODUCT_BUNDLE_IDENTIFIER = com\.moyun\.audio;/PRODUCT_BUNDLE_IDENTIFIER = ${NEW_BID};/g" "$PBXPROJ_PATH"
    fi
    sed -i '' "s/PRODUCT_BUNDLE_IDENTIFIER: com\.moyun\.audio\$/PRODUCT_BUNDLE_IDENTIFIER: ${NEW_BID}/" "$IOS_DIR/project.yml"
    printf '已将侧载 Target Bundle ID 更新为：%s\n' "$NEW_BID"
  fi
  printf '\n打开 Xcode 后操作：\n'
  printf '  • 顶部 Scheme 选 MoYunAudio（无 CarPlay 受限权限）\n'
  printf '  • Xcode -> Settings -> Accounts 登录普通免费 Apple ID\n'
  printf '  • Signing & Capabilities 选择 Personal Team，运行设备选 iPhone，点 Run (⌘R)\n'
  printf '  • 首次运行需在 iPhone 设置 -> 通用 -> VPN 与设备管理 中信任开发者\n'
else
  printf '\n打开 Xcode 后操作：\n'
  printf '  • 顶部 Scheme 选 MoYunAudioCarPlaySim\n'
  printf '  • 运行设备选任意 iPhone 模拟器，点 Run (⌘R)\n'
  printf '  • 模拟器菜单栏打开 I/O -> External Displays -> CarPlay\n'
fi

if [[ -d "$PROJ_PATH" ]]; then
  open "$PROJ_PATH"
elif command -v xcodegen >/dev/null 2>&1; then
  (cd "$IOS_DIR" && xcodegen generate)
  open "$PROJ_PATH"
else
  printf '\n未找到预生成的 MoYunAudio.xcodeproj，且本机未安装 xcodegen。\n'
  printf '请先安装 xcodegen（brew install xcodegen）或在 GitHub 仓库拉取最新提交。\n'
  exit 1
fi
