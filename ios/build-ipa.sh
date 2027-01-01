#!/usr/bin/env bash
set -euo pipefail

# 墨韵听书 — 构建无签名 iOS 真机 IPA（供 SideStore / AltStore 手机一键自签）

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
IOS_DIR="$SCRIPT_DIR/MoYunAudio"
WEBAPP_DIR="$IOS_DIR/WebApp"
PROJ_PATH="$IOS_DIR/MoYunAudio.xcodeproj"
DIST_DIR="$SCRIPT_DIR/dist"
OUT_IPA="$DIST_DIR/MoYunAudio.ipa"

TMP_DIR="$(mktemp -d)"
chmod 700 "$TMP_DIR"
cleanup() {
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT INT TERM

log() {
  printf '[%s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"
}

# 1. 自动定位完整版 Xcode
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
  exit 1
fi
export DEVELOPER_DIR="$FOUND_DEV_DIR"

# 2. 同步最新前端静态文件到 ios/MoYunAudio/WebApp/
log "正在同步最新前端资源到 ios/MoYunAudio/WebApp/ ..."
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

# 3. 无签名 Release iphoneos 编译
DERIVED_DIR="$TMP_DIR/derived"
BUILD_LOG="$TMP_DIR/xcodebuild.log"
log "正在构建无签名 Release iphoneos 应用包 (MoYunAudio) ..."
set +e
xcodebuild \
  -project "$PROJ_PATH" \
  -scheme MoYunAudio \
  -configuration Release \
  -sdk iphoneos \
  -derivedDataPath "$DERIVED_DIR" \
  CODE_SIGNING_ALLOWED=NO \
  CODE_SIGNING_REQUIRED=NO \
  CODE_SIGN_IDENTITY="" \
  build > "$BUILD_LOG" 2>&1
BUILD_RC=$?
set -e
if [[ "$BUILD_RC" -ne 0 ]]; then
  log "错误：编译失败（退出码 ${BUILD_RC}），最后 50 行日志如下："
  tail -n 50 "$BUILD_LOG" >&2 || true
  exit 1
fi

APP_PATH="$DERIVED_DIR/Build/Products/Release-iphoneos/MoYunAudio.app"
if [[ ! -d "$APP_PATH" ]]; then
  log "错误：未找到构建产物 $APP_PATH"
  exit 1
fi

# 4. 打包标准无签名 IPA
STAGE_DIR="$TMP_DIR/ipa-stage"
mkdir -p "$STAGE_DIR/Payload" "$DIST_DIR"
cp -R "$APP_PATH" "$STAGE_DIR/Payload/MoYunAudio.app"
rm -f "$OUT_IPA"
(cd "$STAGE_DIR" && zip -qry "$OUT_IPA" Payload)

# 5. 校验 Info.plist 元数据并输出精确字节数
INFO_PLIST="$APP_PATH/Info.plist"
BID="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$INFO_PLIST")"
VER="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$INFO_PLIST")"
BUILD_NUM="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$INFO_PLIST")"
SIZE_BYTES="$(stat -f%z "$OUT_IPA")"

log "IPA 打包完成！"
printf '  路径：%s\n' "$OUT_IPA"
printf '  Bundle ID：%s\n' "$BID"
printf '  版本：%s (%s)\n' "$VER" "$BUILD_NUM"
printf '  精确大小：%s bytes\n' "$SIZE_BYTES"
