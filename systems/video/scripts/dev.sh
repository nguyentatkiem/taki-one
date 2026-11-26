#!/usr/bin/env bash
# Chạy API (8995), worker và web (3995) cùng lúc. Ctrl+C để dừng tất cả.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f .env ] || { echo "Thiếu .env (sao chép từ .env.example)"; exit 1; }
docker compose up -d db >/dev/null
pnpm db:migrate >/dev/null
trap 'kill 0' EXIT
pnpm --filter @tva/api dev &
pnpm --filter @tva/worker dev &
pnpm --filter @tva/web dev &
wait
