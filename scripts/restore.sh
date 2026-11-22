#!/usr/bin/env bash
# Khôi phục một bản sao lưu.
# Mặc định khôi phục vào database kiểm tra "tva_restore_check" để thử restore mà không đụng dữ liệu đang chạy.
# Dùng: bash scripts/restore.sh storage/backups/tva-YYYYMMDD-HHMMSS.dump [--into-main]
set -euo pipefail
cd "$(dirname "$0")/.."
DUMP=${1:?Chỉ định file .dump}
TARGET=tva_restore_check
if [ "${2:-}" = "--into-main" ]; then
  read -r -p "Ghi đè database chính 'tva'? Hãy dừng API và worker trước. Gõ YES để tiếp tục: " ok
  [ "$ok" = "YES" ] || { echo "Đã huỷ"; exit 1; }
  TARGET=tva
fi
docker exec taki-video-agent-db psql -U tva -d postgres -c "drop database if exists $TARGET with (force)" >/dev/null
docker exec taki-video-agent-db psql -U tva -d postgres -c "create database $TARGET" >/dev/null
docker exec -i taki-video-agent-db pg_restore -U tva -d "$TARGET" --no-owner < "$DUMP"
docker exec taki-video-agent-db psql -U tva -d "$TARGET" -t -c "select 'workspaces=' || count(*) from workspaces" 
echo "Khôi phục xong vào database $TARGET"
