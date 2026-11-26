#!/usr/bin/env bash
# Sao lưu cơ sở dữ liệu (pg_dump nén) và thư mục media vào storage/backups.
# Dùng: bash scripts/backup.sh   (nên đặt lịch hằng ngày)
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; . ./.env; set +a
STAMP=$(date +%Y%m%d-%H%M%S)
DIR=storage/backups
mkdir -p "$DIR"
docker exec taki-video-agent-db pg_dump -U tva -d tva --format=custom > "$DIR/tva-$STAMP.dump"
tar --exclude='./backups' --exclude='./test' --exclude='*.log' -czf "$DIR/media-$STAMP.tgz" -C storage .
# giữ 14 bản gần nhất
ls -1t "$DIR"/tva-*.dump 2>/dev/null | tail -n +15 | xargs -r rm -f
ls -1t "$DIR"/media-*.tgz 2>/dev/null | tail -n +15 | xargs -r rm -f
echo "Đã sao lưu: $DIR/tva-$STAMP.dump và $DIR/media-$STAMP.tgz"
