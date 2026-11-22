#!/usr/bin/env bash
# API (8995) kèm worker nền trong cùng một lệnh, dùng cho khung xem trước.
set -euo pipefail
cd "$(dirname "$0")/.."
trap 'kill 0' EXIT
pnpm --filter @tva/worker dev &
pnpm --filter @tva/api dev
