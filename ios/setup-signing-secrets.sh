#!/usr/bin/env bash
set -euo pipefail

# 墨韵听书原生 iOS 签名凭证交互式配置脚本
# 安全策略：临时目录 chmod 700，子文件 chmod 600，退出自动清理；不回显明文密码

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

REPO_SLUG="xiaoren618/my-project"
printf '\n=== 墨韵听书 iOS 签名 Secrets 配置向导 ===\n'
printf '目标 GitHub 仓库：%s\n\n' "$REPO_SLUG"

if ! command -v gh >/dev/null 2>&1; then
  printf '错误：未检测到 gh CLI，请先安装并登录（brew install gh && gh auth login）。\n'
  exit 1
fi

printf '步骤 1/4：请输入 Apple 签名证书 (.p12) 文件路径（可拖入终端）：\n> '
IFS= read -r RAW_P12
P12_PATH="$(trim_input "$RAW_P12")"
if [[ -z "$P12_PATH" || ! -f "$P12_PATH" ]]; then
  printf '错误：未找到证书文件：%s\n' "$P12_PATH"
  exit 1
fi

printf '步骤 2/4：请输入 .p12 证书导出密码（输入时不会回显）：\n> '
IFS= read -rs RAW_PASS
printf '\n'
CERT_PASS="$(trim_input "$RAW_PASS")"
if [[ -z "$CERT_PASS" ]]; then
  printf '错误：证书密码不能为空。\n'
  exit 1
fi

printf '步骤 3/4：请输入描述文件 (.mobileprovision) 路径（可拖入终端）：\n> '
IFS= read -r RAW_PROFILE
PROFILE_PATH="$(trim_input "$RAW_PROFILE")"
if [[ -z "$PROFILE_PATH" || ! -f "$PROFILE_PATH" ]]; then
  printf '错误：未找到描述文件：%s\n' "$PROFILE_PATH"
  exit 1
fi

printf '步骤 4/4：请输入 10 位 Apple Team ID（例如 ABCDE12345）：\n> '
IFS= read -r RAW_TEAM
TEAM_ID="$(trim_input "$RAW_TEAM")"
if [[ ! "$TEAM_ID" =~ ^[A-Z0-9]{10}$ ]]; then
  printf '错误：Team ID 应为 10 位大写字母或数字，当前输入长度：%d\n' "${#TEAM_ID}"
  exit 1
fi

if command -v openssl >/dev/null 2>&1; then
  printf '\n正在校验 .p12 证书密码...\n'
  openssl pkcs12 -in "$P12_PATH" -passin "pass:${CERT_PASS}" -noout >/dev/null 2>"$TMP_DIR/p12_err.log" || {
    printf '错误：.p12 证书密码校验失败，请检查文件或密码。\n'
    exit 1
  }
  printf '证书校验通过。\n'
fi

P12_B64_FILE="$TMP_DIR/p12.b64"
PROFILE_B64_FILE="$TMP_DIR/profile.b64"
PASS_FILE="$TMP_DIR/cert.pass"
TEAM_FILE="$TMP_DIR/team.id"

base64 < "$P12_PATH" | tr -d '\n' > "$P12_B64_FILE"
base64 < "$PROFILE_PATH" | tr -d '\n' > "$PROFILE_B64_FILE"
printf '%s' "$CERT_PASS" > "$PASS_FILE"
printf '%s' "$TEAM_ID" > "$TEAM_FILE"
chmod 600 "$P12_B64_FILE" "$PROFILE_B64_FILE" "$PASS_FILE" "$TEAM_FILE"

printf '\n正在写入 GitHub Actions Secrets（脱敏摘要）...\n'
upload_secret() {
  local name="$1"
  local file_path="$2"
  local log_file="$TMP_DIR/${name}.log"
  gh secret set "$name" --repo "$REPO_SLUG" < "$file_path" 2>&1 | tee "$log_file" >/dev/null
  local rc="${PIPESTATUS[0]}"
  if [[ "$rc" -ne 0 ]]; then
    printf '失败：%s（退出码 %d）\n' "$name" "$rc"
    cat "$log_file"
    exit "$rc"
  fi
  printf '已配置：%s\n' "$name"
}

upload_secret "IOS_CERT_P12_BASE64" "$P12_B64_FILE"
upload_secret "IOS_CERT_PASSWORD" "$PASS_FILE"
upload_secret "IOS_PROVISION_PROFILE_BASE64" "$PROFILE_B64_FILE"
upload_secret "APPLE_TEAM_ID" "$TEAM_FILE"

printf '\n全部 4 项签名 Secrets 配置完成！\n'
printf '接下来可在 GitHub Actions 手动触发 “Build Native iOS + CarPlay (Xcode)” 生成签名 .ipa。\n'
