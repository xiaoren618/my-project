#!/usr/bin/env bash
set -euo pipefail

# 墨韵听书 — 安全临时放行 /etc/hosts 模拟器域名并下载 iOS Simulator Runtime
# 规则：
# 1. 自动生成带时间戳的 /etc/hosts 备份；
# 2. 仅临时注释 mesu.apple.com / gdmf.apple.com / updates.cdn-apple.com / updates-http.cdn-apple.com；
# 3. 保留 swscan/swdist/swcdn 等 macOS 系统更新屏蔽规则不动；
# 4. 无论成功、失败或 Ctrl+C 中断，退出时自动还原 /etc/hosts 并刷新 DNS 缓存。

TMP_DIR="$(mktemp -d)"
chmod 700 "$TMP_DIR"
BACKUP_PATH=""
HOSTS_MODIFIED=0

restore_hosts() {
  if [[ "$HOSTS_MODIFIED" -eq 1 && -n "$BACKUP_PATH" && -f "$BACKUP_PATH" ]]; then
    printf '\n[还原] 正在从备份恢复 /etc/hosts ...\n'
    sudo cp "$BACKUP_PATH" /etc/hosts
    sudo dscacheutil -flushcache
    sudo killall -HUP mDNSResponder 2>/dev/null || true
    printf '[还原] 已恢复原 /etc/hosts（备份保留于：%s）\n' "$BACKUP_PATH"
    printf '[核验] 还原后 mesu.apple.com 解析结果：\n'
    dscacheutil -q host -a name mesu.apple.com || true
    HOSTS_MODIFIED=0
  fi
  rm -rf "$TMP_DIR"
}
trap restore_hosts EXIT INT TERM

# 1. 定位完整版 Xcode.app
XCODE_APP=""
if [[ -d "/Applications/Xcode.app" ]]; then
  XCODE_APP="/Applications/Xcode.app"
elif [[ -d "$HOME/Downloads/Xcode.app" ]]; then
  XCODE_APP="$HOME/Downloads/Xcode.app"
else
  printf '错误：未检测到 /Applications/Xcode.app 或 ~/Downloads/Xcode.app。\n'
  exit 1
fi
printf '\n=== 墨韵听书 · iOS 模拟器下载助手 ===\n'
printf '检测到 Xcode：%s\n' "$XCODE_APP"
printf '注意：脚本将使用 sudo 临时注释以下 4 个模拟器下载域名：\n'
printf '  • mesu.apple.com\n'
printf '  • gdmf.apple.com\n'
printf '  • updates.cdn-apple.com\n'
printf '  • updates-http.cdn-apple.com\n'
printf '（swscan/swdist/swcdn 等系统更新屏蔽保持不变；下载结束或按 Ctrl+C 会自动还原。）\n\n'

printf '按回车键继续（随后可能提示输入 Mac 开机密码），或按 Ctrl+C 取消：'
IFS= read -r _

# 2. 缓存 sudo 凭证并创建带时间戳备份
sudo -v
TIMESTAMP="$(date +%Y%m%d-%H%M%S)"
BACKUP_PATH="/etc/hosts.moyun-backup-${TIMESTAMP}"
sudo cp /etc/hosts "$BACKUP_PATH"
printf '[1/4] 已备份 /etc/hosts -> %s\n' "$BACKUP_PATH"

# 3. 在临时副本上精准注释 4 个域名并校验完整性后原子替换
STAGE_HOSTS="$TMP_DIR/hosts.stage"
python3 - /etc/hosts "$STAGE_HOSTS" <<'PY'
import re, sys

src, dst = sys.argv[1], sys.argv[2]
allow = {
    "mesu.apple.com",
    "gdmf.apple.com",
    "updates.cdn-apple.com",
    "updates-http.cdn-apple.com",
}
out = []
changed = 0
with open(src, "r", encoding="utf-8", errors="replace") as f:
    for line in f:
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            out.append(line)
            continue
        body = stripped.split("#", 1)[0]
        tokens = body.split()
        if len(tokens) >= 2 and any(tok.lower() in allow for tok in tokens[1:]):
            out.append(f"# [moyun-temp-allow] {line}")
            changed += 1
        else:
            out.append(line)

content = "".join(out)
if "localhost" not in content:
    raise SystemExit("安全校验失败：副本缺少 localhost 条目，已中止修改。")

with open(dst, "w", encoding="utf-8") as f:
    f.write(content)
print(f"临时放行行数：{changed}")
PY

chmod 600 "$STAGE_HOSTS"
sudo install -m 644 -o root -g wheel "$STAGE_HOSTS" /etc/hosts
HOSTS_MODIFIED=1
sudo dscacheutil -flushcache
sudo killall -HUP mDNSResponder 2>/dev/null || true
sudo killall mobileassetd 2>/dev/null || true
sleep 1
printf '[2/4] 已临时放行并刷新 DNS 与 mobileassetd 缓存。\n'

# 4. 校验 Apple 域名真实 TLS 连通性（非 000 即已穿透 /etc/hosts）
printf '\n[3/4] 正在核验 mesu.apple.com 与 gdmf.apple.com 连通性...\n'
dscacheutil -q host -a name mesu.apple.com || true
check_endpoint() {
  local label="$1"
  local url="$2"
  local code_file="$TMP_DIR/${label}.code"
  set +e
  curl -sS -I --max-time 15 -o /dev/null -w "%{http_code}" "$url" > "$code_file"
  local rc=$?
  set -e
  local code
  code="$(cat "$code_file" 2>/dev/null || echo '000')"
  printf '  • %s -> curl=%d HTTP=%s\n' "$label" "$rc" "$code"
  if [[ "$rc" -ne 0 || "$code" == "000" ]]; then
    return 1
  fi
  return 0
}
if ! check_endpoint "mesu" "https://mesu.apple.com/" || ! check_endpoint "gdmf" "https://gdmf.apple.com/v2/pmv"; then
  printf '警告：仍无法连接 Apple 模拟器服务器。\n'
  printf '请先确认代理软件（Shadowrocket / Clash Verge）已将 *.apple.com 设为直连或使用稳定节点后重试。\n'
  exit 1
fi
printf '连通性校验通过。\n'

# 5. 下载并安装 iOS Simulator Runtime（实时输出，并留存日志）
printf '\n[4/4] 正在下载并安装 iOS Simulator Runtime（约 8.86 GB，请等待进度条完成，勿提前按回车/Ctrl+C）...\n'
DL_LOG="/tmp/moyun-sim-download-last.log"
: > "$DL_LOG"
set +e
DEVELOPER_DIR="$XCODE_APP/Contents/Developer" xcodebuild -downloadPlatform iOS 2>&1 | tee "$DL_LOG"
DL_RC="${PIPESTATUS[0]}"
set -e
if [[ "$DL_RC" -ne 0 ]]; then
  printf '\n下载失败（退出码 %d），完整日志已保存至：%s\n' "$DL_RC" "$DL_LOG"
  exit "$DL_RC"
fi

printf '\n=== 已安装的 Simulator Runtimes ===\n'
DEVELOPER_DIR="$XCODE_APP/Contents/Developer" xcrun simctl list runtimes | tee -a "$DL_LOG"
printf '\n下载与安装完成！退出后将自动还原 /etc/hosts。\n'
