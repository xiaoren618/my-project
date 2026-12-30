#!/usr/bin/env bash
set -euo pipefail

export CLOUDSDK_PYTHON="${CLOUDSDK_PYTHON:-$HOME/.local/share/uv/python/cpython-3.12-macos-aarch64-none/bin/python3.12}"
GCLOUD="${GCLOUD:-$HOME/google-cloud-sdk/bin/gcloud}"
PROJECT_ID="lateral-compound-g4flp"
REGION="asia-south1"
SERVICE="moyun-tts-proxy"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ENDPOINT="https://moyun-tts-proxy-1071353872454.asia-south1.run.app"

if [ ! -x "$GCLOUD" ]; then
  echo "❌ 未找到 gcloud CLI：$GCLOUD"
  exit 1
fi

ACTIVE_ACC=$("$GCLOUD" auth list --filter=status:ACTIVE --format="value(account)" 2>/dev/null || true)
if [ -z "$ACTIVE_ACC" ]; then
  echo "🔐 当前 gcloud 未登录，正在打开浏览器授权 Google Cloud 账号..."
  "$GCLOUD" auth login
fi

"$GCLOUD" config set project "$PROJECT_ID" >/dev/null

if [ -z "${FISH_API_KEY:-}" ]; then
  echo ""
  echo "请输入 Fish Audio API Key（可在 https://fish.audio/app/api-keys 复制，直接回车则跳过注入）："
  printf "FISH_API_KEY: "
  IFS= read -rs RAW_KEY
  echo ""
  FISH_API_KEY="$(printf '%s' "$RAW_KEY" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//")"
fi

ENV_ARGS=()
if [ -n "${FISH_API_KEY:-}" ]; then
  MASKED="${FISH_API_KEY:0:4}****${FISH_API_KEY: -4}"
  echo "✅ 已读取 FISH_API_KEY（${MASKED}），部署后所有用户可免填 Key 使用 Fish Audio 音色。"
  ENV_ARGS+=(--set-env-vars "FISH_API_KEY=${FISH_API_KEY}")
else
  echo "⚠️ 未输入 FISH_API_KEY，本次仅更新 Edge-TTS 稳定性与 Fish Audio 代理路由。"
fi

echo "🚀 正在部署 ${SERVICE} 到 Cloud Run（${PROJECT_ID} / ${REGION}）..."
"$GCLOUD" run deploy "$SERVICE" \
  --source="$SCRIPT_DIR" \
  --region="$REGION" \
  --platform=managed \
  --allow-unauthenticated \
  --max-instances=1 \
  --no-cpu-boost \
  --no-build \
  "${ENV_ARGS[@]}"

echo ""
echo "🔍 正在校验服务健康状态..."
curl -sS --max-time 10 "${ENDPOINT}/health"
echo ""

if [ -n "${FISH_API_KEY:-}" ]; then
  echo "🎙️ 正在验证 Fish Audio 音色免 Key 合成..."
  HTTP_CODE=$(curl -sS --max-time 20 -o /tmp/moyun_fish_verify.mp3 -w "%{http_code}" \
    -X POST "${ENDPOINT}/v1/audio/speech" \
    -H "Content-Type: application/json" \
    -d '{"input":"你好，Fish Audio 音色验证成功。","voice":"fish:7f92f8afb8ec43bf81429cc1c9199cb1","speed":1.0}')
  SIZE=$(wc -c < /tmp/moyun_fish_verify.mp3 | tr -d ' ')
  rm -f /tmp/moyun_fish_verify.mp3
  if [ "$HTTP_CODE" = "200" ] && [ "$SIZE" -gt 1000 ]; then
    echo "✅ Fish Audio 免 Key 合成验收通过（HTTP 200，${SIZE} bytes）！"
  else
    echo "❌ Fish Audio 合成校验失败（HTTP ${HTTP_CODE}，${SIZE} bytes），请检查 FISH_API_KEY 是否有效。"
    exit 1
  fi
fi
