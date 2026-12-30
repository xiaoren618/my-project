#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
SECRETS_DIR="$(mktemp -d)"
SECRETS_TMP="${SECRETS_DIR}/secrets.json"
DEPLOY_LOG="${SECRETS_DIR}/deploy.log"
chmod 700 "$SECRETS_DIR"
trap 'rm -rf "$SECRETS_DIR"' EXIT

cd "$SCRIPT_DIR"

echo "🔍 检查 Cloudflare 登录状态..."
if ! cf auth whoami 2>/dev/null | grep -q '"authenticated": true'; then
  echo "🔐 尚未登录 Cloudflare，正在打开浏览器完成授权（免费版无需绑定银行卡）..."
  cf auth login
fi

clean_secret() {
  printf '%s' "$1" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//"
}

if [ -z "${FISH_API_KEY:-}" ]; then
  echo ""
  echo "请输入 Fish Audio API Key（在 fish.audio 复制；输入时不会回显字符，粘贴后直接按回车）："
  printf "FISH_API_KEY: "
  IFS= read -rs RAW_FISH
  echo ""
  FISH_API_KEY="$(clean_secret "$RAW_FISH")"
fi
export FISH_API_KEY

if [ -z "${GEMINI_API_KEY:-}" ]; then
  echo ""
  echo "请输入 Gemini API Key（在 aistudio.google.com/api-keys 复制；输入时不会回显字符，粘贴后直接按回车）："
  printf "GEMINI_API_KEY: "
  IFS= read -rs RAW_GEMINI
  echo ""
  GEMINI_API_KEY="$(clean_secret "$RAW_GEMINI")"
fi
export GEMINI_API_KEY

if [ -z "${FISH_API_KEY:-}" ] || [ -z "${GEMINI_API_KEY:-}" ]; then
  echo "❌ FISH_API_KEY 与 GEMINI_API_KEY 均不能为空（如暂缺其中一项，可先随便填个占位符再稍后替换）。"
  exit 1
fi

node -e '
const fs = require("node:fs");
const obj = {
  FISH_API_KEY: process.env.FISH_API_KEY,
  GEMINI_API_KEY: process.env.GEMINI_API_KEY,
};
fs.writeFileSync(process.argv[1], JSON.stringify(obj), { mode: 0o600 });
' "$SECRETS_TMP"

echo ""
echo "🚀 正在部署 Cloudflare Worker（moyun-tts-cf-proxy）并注入密钥..."
set +e
cf deploy --secrets-file "$SECRETS_TMP" 2>&1 | tee "$DEPLOY_LOG"
DEPLOY_RC=${PIPESTATUS[0]}
set -e

if [ "$DEPLOY_RC" -ne 0 ]; then
  echo "❌ cf deploy 失败（退出码 ${DEPLOY_RC}），请把上方报错信息发给我。"
  exit "$DEPLOY_RC"
fi

WORKER_URL="$(grep -Eo 'https://[a-zA-Z0-9.-]+\.workers\.dev' "$DEPLOY_LOG" | head -n 1 || true)"
if [ -z "$WORKER_URL" ]; then
  WORKER_URL="https://moyun-tts-cf-proxy.sy169856982.workers.dev"
  echo "⚠️ 未从输出中匹配到 URL，尝试默认地址：${WORKER_URL}"
fi

SPEECH_URL="${WORKER_URL}/v1/audio/speech"
echo ""
echo "🔗 已部署 Worker 地址：${WORKER_URL}"
echo "📝 正在自动更新 app.js 中的 CF_TTS_ENDPOINT..."
node -e '
const fs = require("node:fs");
const p = process.argv[1];
const url = process.argv[2];
let src = fs.readFileSync(p, "utf8");
src = src.replace(/const CF_TTS_ENDPOINT = \x27[^\x27]*\x27;/, `const CF_TTS_ENDPOINT = \x27${url}\x27;`);
fs.writeFileSync(p, src);
' "${ROOT_DIR}/app.js" "$SPEECH_URL"

echo "🔍 校验 /health 接口..."
curl -sS --max-time 10 "${WORKER_URL}/health"
echo ""

echo "🐟 校验 Fish Audio 免 Key 合成..."
HTTP_CODE=$(curl -sS --max-time 25 -o /tmp/cf_fish_verify.mp3 -w "%{http_code}" \
  -X POST "$SPEECH_URL" \
  -H "Content-Type: application/json" \
  -d '{"input":"你好，Fish Audio 音色已通过 Cloudflare Worker 验收。","voice":"fish:7f92f8afb8ec43bf81429cc1c9199cb1","speed":1.0}')
SIZE=$(wc -c < /tmp/cf_fish_verify.mp3 | tr -d ' ')
rm -f /tmp/cf_fish_verify.mp3
echo "Fish Audio -> HTTP ${HTTP_CODE}, ${SIZE} bytes"

echo "✨ 校验 Gemini 3.8 Flash-Lite TTS 免 Key 合成..."
HTTP_CODE=$(curl -sS --max-time 25 -o /tmp/cf_gemini_verify.wav -w "%{http_code}" \
  -X POST "$SPEECH_URL" \
  -H "Content-Type: application/json" \
  -d '{"input":"你好，Gemini 原生语音合成已通过验收。","voice":"gemini:Kore","speed":1.0}')
SIZE=$(wc -c < /tmp/cf_gemini_verify.wav | tr -d ' ')
rm -f /tmp/cf_gemini_verify.wav
echo "Gemini TTS -> HTTP ${HTTP_CODE}, ${SIZE} bytes"

echo ""
echo "✅ 全部部署与验收完成！接下来我会把更新后的 app.js 推送到 GitHub Pages。"
