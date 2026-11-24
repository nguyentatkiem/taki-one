# TAKI Đơn hàng · Hợp đồng · Thanh toán

Mini app quản trị giao dịch trong hệ điều hành doanh nghiệp TAKI: từ cơ hội thắng trên CRM đến đơn hàng, hợp đồng có phiên bản và ký, lịch thu, khoản thu đã xác nhận, phân bổ, đối soát, công nợ, hoàn tiền, hoá đơn, bàn giao, cổng khách hàng và trợ lý AI có nguồn. Trọng tâm: mỗi giao dịch một hồ sơ liên kết, mỗi khoản tiền một nguồn kiểm chứng, mỗi ngoại lệ một người xử lý.

> **Dữ liệu mô phỏng.** Bản này chạy ở chế độ demo với bộ DEMO-A (đặc tả mục 12). Không có QR, tài khoản nhận, hợp đồng hay kết nối thanh toán thật; mọi kết nối bên ngoài là adapter mô phỏng có nhãn rõ ràng. Không tự gửi hợp đồng, thu/hoàn tiền thật hay công khai ứng dụng.

## Chạy

Yêu cầu: Node ≥ 22, pnpm 10.

```bash
pnpm install
```

```bash
pnpm dev
```

- Web: http://127.0.0.1:3890 · API: http://127.0.0.1:3891 (PGlite nhúng ở `.data/pglite`, tự nạp dữ liệu minh hoạ lần đầu, worker chạy nhúng).
- Đăng nhập nhân viên: chọn tài khoản minh hoạ ở trang đăng nhập (mật khẩu chung `Taki@2026demo`, mã MFA/xác thực lại `246810`). Nhân vật chính: `lananh@taki.demo` (Trưởng tài chính).
- Cổng khách hàng: http://127.0.0.1:3890/portal/login (khách minh hoạ `binh@binhminh.demo`, `viet@daiviet.demo`, `hocvien@khach.demo`; bản demo hiển thị magic link trên màn hình, không gửi email).
- Đồng hồ demo neo 09:30 thứ Hai 23/11/2026 (giờ Việt Nam) để số liệu tái tạo được.

Lệnh khác:

```bash
pnpm db:reset
```

```bash
pnpm test
```

```bash
pnpm smoke
```

(`pnpm smoke` cần dev server đang chạy: kiểm tra 40 màn, API đọc theo vai trò và các ca quyền.)

Chạy với PostgreSQL thật: đặt `DATABASE_URL`, `APP_MODE=live`, `SESSION_SECRET`, `SIGNED_URL_SECRET` (xem `.env.example`), chạy worker riêng bằng `pnpm worker`. Chế độ live chưa có adapter thật (xem `docs/CONNECTORS.md`, `docs/KNOWN_LIMITATIONS.md`).

## Kiến trúc

```
apps/api        Fastify API /api/v1 (hợp đồng nội bộ đề xuất), phiên + quyền mỗi request, webhook có chữ ký, cổng khách riêng
apps/web        Next.js 16: 40 màn (32 máy tính + 8 điện thoại cùng route), cổng khách /portal (shell riêng)
apps/worker     Worker riêng cho Postgres thật (demo chạy nhúng trong API)
packages/domain Lõi thuần: tính đơn decimal, sổ nghĩa vụ/thu ròng/phải thu, số dư khoản thu + giữ chỗ hoàn, tuổi nợ, lịch thu, máy trạng thái, hợp đồng
packages/db     Migrations (schema + RLS + bất biến tiền bằng constraint trigger), client PGlite/pg, seed
packages/fixtures Bộ DEMO-A + fixture tình huống riêng (RF-205, GATE-001) + doanh nghiệp Beta kiểm thử cách ly
packages/runtime Audit append-only, transactional outbox (retry/backoff/dead-letter), hàng đợi job trên Postgres
packages/contracts Mã lỗi, quyền/vai trò/phạm vi, nhãn trạng thái, schema đầu ra AI
packages/design-system Component giao diện dùng chung (xanh #1260E8, navy #142B50, nền #F3F6FC, không gradient)
packages/ai     Agent tất định (không gọi mạng) với đầu ra có nguồn
```

Nguyên tắc chính (master prompt): bốn trục trạng thái độc lập (đơn, hợp đồng, thanh toán, bàn giao); decimal ở mọi tầng; phân bổ không vượt số khả dụng (khoá khoản thu + trigger DB); hoàn đang xử lý giữ chỗ; Receipt/Allocation/Refund/Adjustment/BankTransaction tách riêng; idempotency cho đơn, ký, thu, hoàn, hoá đơn, bàn giao; outbox + inbox dedup; Unknown khi timeout và tra soát trước khi thử lại; RBAC + quyền bản ghi + pháp nhân ở API, tìm kiếm, tệp, xuất, job và AI; tách người đề nghị, duyệt, thực hiện; audit append-only.

## Tài liệu

- Đặc tả và thiết kế gốc: `docs/spec/` (đặc tả, master prompt, 40 ảnh giao diện, screens.json, acceptance_tests.json, demo_fixture.json)
- `docs/DEV_GUIDE.md` hướng dẫn phát triển và phân nhóm · `docs/DECISIONS.md` quyết định kiến trúc và mâu thuẫn trong bộ thiết kế
- `docs/openapi.yaml` API · `docs/EVENTS.md` sự kiện · `docs/CONNECTORS.md` ánh xạ kết nối
- `docs/RUNBOOK.md` vận hành và sự cố · `docs/TEST_EVIDENCE.md` bằng chứng nghiệm thu AC01-AC40 · `docs/KNOWN_LIMITATIONS.md` giới hạn và việc cần chốt trước production
