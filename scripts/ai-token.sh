#!/bin/zsh
# Cấp token gói sub Claude (hạn 1 năm) cho Trợ lý TAKI ONE, ghi thẳng vào .env — không cần dán token ở đâu.
# Chạy trong Terminal: zsh scripts/ai-token.sh   (trình duyệt sẽ mở để Sếp bấm cho phép)
set -e
cd "$(dirname "$0")/.."
TMP=$(mktemp)
trap 'rm -f "$TMP"' EXIT
echo "Đang mở trình duyệt để cấp token gói sub Claude…"
claude setup-token 2>&1 | tee "$TMP"
TOKEN=$(grep -oE 'sk-ant-oat01-[A-Za-z0-9_-]+' "$TMP" | tail -1)
if [ -z "$TOKEN" ] || [ ${#TOKEN} -lt 90 ]; then echo "Không lấy được token đầy đủ (độ dài ${#TOKEN}). Chạy lại script."; exit 1; fi
touch .env
grep -v '^CLAUDE_CODE_OAUTH_TOKEN=' .env > .env.tmp || true
echo "CLAUDE_CODE_OAUTH_TOKEN=$TOKEN" >> .env.tmp
mv .env.tmp .env && chmod 600 .env
echo "Đã ghi token (${#TOKEN} ký tự) vào .env. Báo lại để khởi động lại vỏ TAKI ONE (hoặc tự chạy: npm run down && npm run up)."
