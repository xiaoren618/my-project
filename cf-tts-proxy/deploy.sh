#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
SECRETS_TMP="$(mktemp "${TMPDIR:-/tmp}/cf-tts-secrets.XXXXXX.json")"
chmod 600 "$SECRETS_TMP"
trap 'rm -f "$SECRETS_TMP"' EXIT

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
  echo "请输入 Fish Audio API Key（在 fish.audio 复制；输入时不会回显字符，粘贴后直接按回车，不填则直接回车跳过）："
  printf "FISH_API_KEY: "
  IFS= read -rs RAW_FISH
  echo ""
  FISH_API_KEY="$(clean_secret "$RAW_FISH")"
fi
export FISH_API_KEY

if [ -z "${GEMINI_API_KEY:-}" ]; then
  echo ""
  echo "请输入 Gemini API Key（在 aistudio.google.com/api-keys 复制；输入时不会回显字符，粘贴后直接按回车，不填则直接回车跳过）："
  printf "GEMINI_API_KEY: "
  IFS= read -rs RAW_GEMINI
  echo ""
  GEMINI_API_KEY="$(clean_secret "$RAW_GEMINI")"
fi
export GEMINI_API_KEY

node -e '
const fs = require("node:fs");
const obj = {};
if (process.env.FISH_API_KEY) obj.FISH_API_KEY = process.env.FISH_API_KEY;
if (process.env.GEMINI_API_KEY) obj.GEMINI_API_KEY = process.env.GEMINI_API_KEY;
fs.writeFileSync(process.argv[1], JSON.stringify(obj), { mode: 0o600 });
' "$SECRETS_TMP"

echo ""
echo "🚀 正在部署 Cloudflare Worker（moyun-tts-cf-proxy）并注入密钥..."
DEPLOY_OUT="$(cf deploy --secrets-file "$SECRETS_TMP" 2>&1)"
printf '%s\n' "$DEPLOY_OUT"

WORKER_URL="$(printf '%s' "$DEPLOY_OUT" | grep -Eo 'https://[a-zA-Z0-9.-]+\.workers\.dev' | head -n 1 || true)"
if [ -z "$WORKER_URL" ]; then
  echo "⚠️ 未自动提取到 workers.dev 地址，请检查上方输出后手动填写到 app.js 中的 CF_TTS_ENDPOINT。"
  exit 1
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

if [ -n "${FISH_API_KEY:-}" ]; then
  echo "🐟 校验 Fish Audio 免 Key 合成..."
  HTTP_CODE=$(curl -sS --max-time 25 -o /tmp/cf_fish_verify.mp3 -w "%{http_code}" \
    -X POST "$SPEECH_URL" \
    -H "Content-Type: application/json" \
    -d '{"input":"你好，Fish Audio 音色已通过 Cloudflare Worker 验收。","voice":"fish:7f92f8afb8ec43bf81429cc1c9199cb1","speed":1.0}')
  SIZE=$(wc -c < /tmp/cf_fish_verify.mp3 | tr -d ' ')
  rm -f /tmp/cf_fish_verify.mp3
  echo "Fish Audio -> HTTP ${HTTP_CODE}, ${SIZE} bytes"
fi

if [ -n "${GEMINI_API_KEY:-}" ]; then
  echo "✨ 校验 Gemini 3.8 Flash-Lite TTS 免 Key 合成..."
  HTTP_CODE=$(curl -sS --max-time 25 -o /tmp/cf_gemini_verify.wav -w "%{http_code}" \
    -X POST "$SPEECH_URL" \
    -H "Content-Type: application/json" \
    -d '{"input":"你好，Gemini 原生语音合成已通过验收。","voice":"gemini:Kore","speed":1.0}')
  SIZE=$(wc -c < /tmp/cf_gemini_verify.wav | tr -d ' ')
  rm -f /tmp/cf_gemini_verify.wav
  echo "Gemini TTS -> HTTP ${HTTP_CODE}, ${SIZE} bytes"
fi

echo ""
echo "✅ 全部完成！请执行 git push 将更新后的 app.js 推送到 GitHub Pages。"
