#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
SECRETS_DIR="$(mktemp -d)"
SECRETS_TMP="${SECRETS_DIR}/secrets.json"
AUTH_HEADER_TMP="${SECRETS_DIR}/fish_auth.hdr"
chmod 700 "$SECRETS_DIR"
trap 'rm -rf "$SECRETS_DIR"' EXIT

WORKER_URL="https://moyun-tts-cf-proxy.sy169856982.workers.dev"
SPEECH_URL="${WORKER_URL}/v1/audio/speech"

cd "$SCRIPT_DIR"

echo "🔍 检查 Cloudflare 登录状态..."
if ! cf auth whoami 2>/dev/null | grep -q '"authenticated": true'; then
  echo "🔐 尚未登录 Cloudflare，正在打开浏览器完成授权..."
  cf auth login
fi

clean_secret() {
  printf '%s' "$1" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//"
}

if [ -z "${FISH_API_KEY:-}" ]; then
  echo ""
  echo "请输入新的 Fish Audio API Key（请确保已勾选 TTS / 语音合成权限或 Full Access；输入时不回显字符，粘贴后直接按回车）："
  printf "FISH_API_KEY: "
  IFS= read -rs RAW_FISH
  echo ""
  FISH_API_KEY="$(clean_secret "$RAW_FISH")"
fi
export FISH_API_KEY

if [ -z "${FISH_API_KEY:-}" ]; then
  echo "❌ FISH_API_KEY 不能为空。"
  exit 1
fi

printf 'Authorization: Bearer %s\n' "$FISH_API_KEY" > "$AUTH_HEADER_TMP"
chmod 600 "$AUTH_HEADER_TMP"

echo ""
echo "🔎 正在预检 Fish Audio 密钥 TTS 权限..."
PRECHECK_FILE="${SECRETS_DIR}/fish_precheck.mp3"
PRECHECK_CODE="$(curl -sS --retry 2 --max-time 20 -o "$PRECHECK_FILE" -w "%{http_code}" \
  -X POST "https://api.fish.audio/v1/tts" \
  -H @"$AUTH_HEADER_TMP" \
  -H "Content-Type: application/json" \
  -H "model: s3-pro-free" \
  -d '{"text":"你好","reference_id":"7f92f8afb8ec43bf81429cc1c9199cb1","format":"mp3"}')"
PRECHECK_SIZE="$(wc -c < "$PRECHECK_FILE" | tr -d ' ')"

if [ "$PRECHECK_CODE" != "200" ] || [ "$PRECHECK_SIZE" -le 1000 ]; then
  echo "❌ Fish Audio 密钥权限预检未通过（HTTP ${PRECHECK_CODE}，${PRECHECK_SIZE} bytes）："
  head -c 300 "$PRECHECK_FILE" || true
  echo ""
  echo "请确认该密钥已勾选 TTS（语音合成）权限或 Full Access，然后重新运行。"
  exit 1
fi
echo "✅ Fish Audio 密钥权限预检通过，开始同步到 Cloudflare Worker..."

node -e '
const fs = require("node:fs");
fs.writeFileSync(
  process.argv[1],
  JSON.stringify({ FISH_API_KEY: process.env.FISH_API_KEY }),
  { mode: 0o600 }
);
' "$SECRETS_TMP"

echo ""
echo "🚀 正在仅更新 Cloudflare Worker（moyun-tts-cf-proxy）的 FISH_API_KEY（保留已配置的 GEMINI_API_KEY）..."
DEPLOY_RC=1
for attempt in 1 2 3; do
  if [ "$attempt" -gt 1 ]; then
    echo "🔁 网络波动，2 秒后进行第 ${attempt}/3 次重试..."
    sleep 2
  fi
  set +e
  cf deploy --secrets-file "$SECRETS_TMP"
  DEPLOY_RC=$?
  set -e
  if [ "$DEPLOY_RC" -eq 0 ]; then
    break
  fi
done

if [ "$DEPLOY_RC" -ne 0 ]; then
  echo "❌ 更新失败（已重试 3 次，退出码 ${DEPLOY_RC}），请检查上方报错信息或网络状态。"
  exit "$DEPLOY_RC"
fi

echo ""
echo "🐟 正在验收 Fish Audio 免 Key 合成..."
VERIFY_FILE="${SECRETS_DIR}/fish_verify.mp3"
HTTP_CODE="$(curl -sS --retry 2 --max-time 25 -o "$VERIFY_FILE" -w "%{http_code}" \
  -X POST "$SPEECH_URL" \
  -H "Content-Type: application/json" \
  -d '{"input":"你好，Fish Audio 音色权限验证成功。","voice":"fish:7f92f8afb8ec43bf81429cc1c9199cb1","speed":1.0}')"
SIZE="$(wc -c < "$VERIFY_FILE" | tr -d ' ')"

if [ "$HTTP_CODE" = "200" ] && [ "$SIZE" -gt 1000 ]; then
  echo "✅ Fish Audio 免 Key 合成验收通过！（HTTP ${HTTP_CODE}，${SIZE} bytes）"
else
  echo "❌ Fish Audio 合成校验未通过（HTTP ${HTTP_CODE}，${SIZE} bytes）："
  head -c 300 "$VERIFY_FILE" || true
  echo ""
  exit 1
fi
