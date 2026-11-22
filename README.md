# TAKI ADS AI OS

Phần mềm quản trị quảng cáo Meta, TikTok và Google Ads từ mục tiêu kinh doanh đến dữ liệu, phân tích, đề xuất, phê duyệt, thực thi có kiểm soát và đánh giá kết quả. Triển khai theo bộ đặc tả `docs/spec/` (32 màn hình, 41 thực thể dữ liệu, 68 tình huống kiểm thử).

> **Trạng thái:** bản demo hoàn chỉnh chạy bằng dữ liệu minh hoạ. Chưa kết nối tài khoản quảng cáo thật, không xuất bản quảng cáo thật, không chi tiền thật. Adapter live là module riêng, chỉ bật bằng cấu hình tường minh và hiện chưa triển khai endpoint nền tảng (xem `docs/STATUS.md`).

## Chạy nhanh (demo, không cần Docker)

Yêu cầu: Node 22 trở lên, pnpm 10.

```bash
pnpm install
```

```bash
pnpm dev
```

- Web: http://127.0.0.1:3560 (đăng nhập bằng một người dùng minh hoạ ở màn đăng nhập)
- API: http://127.0.0.1:3561/api/v1/health

Lần chạy đầu tự tạo PostgreSQL nhúng (PGlite) ở `.data/pglite`, chạy migration và nạp dữ liệu minh hoạ. Worker đồng bộ và thực thi chạy ngay trong tiến trình API. Đặt lại dữ liệu:

```bash
pnpm db:reset
```

## Kiểm thử

```bash
pnpm test
```

```bash
pnpm typecheck
```

```bash
pnpm smoke
```

`pnpm smoke` gọi toàn bộ 32 route web và các API chính trên server đang chạy.

## Kiến trúc

Modular monolith, tách worker khỏi web server (đặc tả mục 3):

```
apps/web             Next.js 16 (App Router), giao diện 32 màn, tiếng Việt
apps/api             Fastify, API nội bộ /api/v1, phiên httpOnly, tenant từ phiên
apps/worker-sync     worker đồng bộ dữ liệu + outbox + lịch (Postgres thật)
apps/worker-actions  worker action gateway (Postgres thật)
packages/contracts   mã lỗi, quyền và vai trò, enum, schema zod
packages/domain      công thức tiền, KPI, phê duyệt, ngân sách, chính sách, rule DSL, chất lượng dữ liệu, phân bổ, thử nghiệm, saga (có test)
packages/runtime     action gateway, worker sync/actions/outbox, lịch đồng bộ
packages/connectors  interface adapter, demo adapter có fault injection, live adapter khoá
packages/db          migration SQL (RLS), client PGlite/pg, seed
packages/design-system  component dùng chung theo design tokens
packages/ai          trợ lý demo xác định, tool gateway allowlist, validator
packages/test-fixtures  dữ liệu minh hoạ 2 tenant, 9 tài khoản
docs/spec            bộ đặc tả gốc và ảnh thiết kế
```

Các bảo đảm chính:

- **Cách ly tenant** ở database bằng row level security (app chạy bằng role `taki_app`), tenant lấy từ phiên, phạm vi brand/tài khoản kiểm ở server.
- **Tiền** lưu bigint đơn vị nhỏ nhất + currency; không cộng giá trị nền tảng tự nhận vào doanh thu thuần.
- **Mọi lệnh tiền/trạng thái** đi qua một gateway: idempotency key, kiểm tra lại ngay trước khi gửi (freeze generation, capability, phiên bản cấu hình, payload hash phê duyệt, độ mới dữ liệu, khoá thử nghiệm, chính sách, ngân sách khả dụng), giữ chỗ ngân sách trong transaction có khoá, timeout là UNKNOWN và đối soát trước khi retry, saga nhiều nền tảng có trạng thái một phần.
- **Phê duyệt** gắn payload hash; sửa sau duyệt làm duyệt cũ mất hiệu lực; bốn mắt.
- **Nhật ký** append-only (trigger chặn sửa xoá), truy nguyên theo correlation id.

## Chạy với PostgreSQL thật

Xem `docs/RUNBOOK.md`. Tóm tắt: đặt `DATABASE_URL`, chạy `apps/api`, `apps/worker-sync`, `apps/worker-actions` thành ba tiến trình. Tài liệu kỹ thuật cho người phát triển: `docs/DEV_GUIDE.md`. Quyết định kỹ thuật và giả định: `docs/decisions.md`.
