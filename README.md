# TAKI Đối tác · Cộng tác viên · Affiliate (App 10 · Partner OS)

Mini app quản lý mạng lưới hợp tác của hệ TAKI: tuyển và kích hoạt đối tác → membership có điều khoản theo phiên bản → link, coupon, đăng ký lead → xác định người được ghi nhận (attribution) có bằng chứng → hoa hồng tính từ tiền thu đã đối soát → sổ hoa hồng bất biến → bảng kê, khiếu nại → lệnh chi gửi App 05 → theo dõi kết quả. Có cổng đối tác trên điện thoại và trợ lý AI chỉ đọc. Xây theo bộ thiết kế 1.0 (24/11/2026) trong `docs/spec/` (đặc tả 20 mục, 40 màn hình, AC01–AC40).

> Toàn bộ dữ liệu là MÔ PHỎNG (DEMO-A). Tỷ lệ 10%, cửa sổ 14/30 ngày là VÍ DỤ chưa phê duyệt. CRM, App 05, App 06, Workspace, People/SSO **Chưa kết nối** (adapter mô phỏng trong ứng dụng). AI là engine tất định, không gọi mô hình bên ngoài. Bản này **chưa production ready**: xem `docs/KNOWN_LIMITATIONS.md`.

## Chạy

```bash
pnpm install
pnpm dev          # web http://127.0.0.1:3930 · API http://127.0.0.1:3931 (PGlite nhúng, tự nạp DEMO-A, worker nhúng)
pnpm db:reset     # xoá dữ liệu demo và nạp lại
pnpm test         # 120 test (lõi tiền, DB, API theo nhóm, đủ AC01-AC40)
pnpm smoke        # khi dev đang chạy: 40 màn + API theo vai trò + ca quyền (88 kiểm tra)
pnpm --filter @taki/api openapi   # sinh docs/openapi.yaml từ route thật (173 đường dẫn)
```

Đăng nhập demo tại `/login`, mật khẩu chung `Taki@2026demo`, mã MFA/xác thực lại `246810`. Đồng hồ demo neo 10:00 thứ Ba 24/11/2026 giờ Việt Nam (= as_of của DEMO-A).

| Tab đăng nhập | Tài khoản | Vai trò | Dùng để xem |
|---|---|---|---|
| Nhân viên | lananh@taki.demo | Quản lý đối tác + vận hành đối soát (nhân vật chính) | M01–M30, M32; người lập PB-001 |
| Nhân viên | thao@taki.demo (MFA) | Kế toán trưởng · người duyệt chi | Duyệt lệnh chi/điều chỉnh, xác minh tài khoản nhận tiền |
| Nhân viên | trung@taki.demo (MFA) | Chủ doanh nghiệp | Duyệt chính sách hoa hồng |
| Nhân viên | quang@taki.demo | Tài chính | Gửi lệnh chi đã duyệt sang App 05 (mô phỏng) |
| Nhân viên | hung@, mai@, minhanh@, khoa@, hoa@ | Quản lý kênh thứ hai, đối soát, sales, rủi ro, kiểm soát nội bộ (M31) | Xem `packages/fixtures/src/world.ts` |
| Nhân viên | huy@taki.demo (MFA) | Admin kỹ thuật | Kết nối, inbox sự kiện; KHÔNG xem tài khoản nhận tiền hay tiền đối tác |
| Nhân viên | thanh@beta.demo | Doanh nghiệp khác | Kiểm cách ly (đơn O-001 trùng mã) |
| Đối tác | minhan@doitac.demo | P-001 Minh An · CTV | Cổng M33–M40: khả dụng 200.000, đang giữ 300.000, đã chi 800.000 |
| Đối tác | anphat@, thuha@, hoangnam@doitac.demo | P-002, P-003, P-004 | Kiểm cách ly giữa đối tác |

## Số liệu DEMO-A (khớp `docs/spec/demo_fixture.json`)

Earn 2.500.000 · Reverse 300.000 · ròng 2.200.000 = Đang giữ 600.000 + Khả dụng 800.000 + Đã giữ cho lệnh chi 0 + Đã chi 800.000. Cơ sở thu trước hoàn 25 triệu, hoàn 3 triệu. PB-001 nháp gross 800.000, net chưa xác định, chưa reserve. O-008 (rủi ro) và O-010 (tranh chấp) không có Earn.

## Cấu trúc

```
apps/api        Fastify API /api/v1 (lib/ledger: sổ hoa hồng · lib/engine: sự kiện nguồn → attribution, thu, hoàn · lib/access: quyền bản ghi ·
                lib/approvals: duyệt gắn hash · lib/source-events: inbox có thứ tự · routes/modules/g1..g6)
apps/web        Next.js 16: 32 màn nhân viên (app/(app)) + 8 màn cổng đối tác (app/(portal)/p), danh mục ở /screens
apps/worker     worker riêng khi dùng PostgreSQL thật
packages/db     migrations (RLS, sổ append-only + projection bằng trigger, chặn chồng chính sách, chặn ghi kỳ đã chốt), PGlite/pg client, seed
packages/domain lõi thuần: tiền bigint, target lũy kế, bucket sổ, kế hoạch đảo, attribution, link an toàn, che dữ liệu
packages/contracts mã lỗi, vai trò/quyền, nhãn trạng thái, schema zod
packages/fixtures  bộ DEMO-A (sổ dựng bằng chính hàm lõi)
docs/           DEV_GUIDE, DECISIONS, ACL_MATRIX, EVENTS, CONNECTORS, RUNBOOK, KNOWN_LIMITATIONS, TEST_EVIDENCE, openapi.yaml, notes/, spec/
```

## Tài liệu bàn giao

- `docs/DEV_GUIDE.md`: quy tắc API/giao diện, cấu trúc, phân nhóm 40 màn.
- `docs/DECISIONS.md`: quyết định thiết kế và mục chờ chốt.
- `docs/ACL_MATRIX.md`: hai loại phiên, vai trò, tách nhiệm vụ.
- `docs/EVENTS.md`: sự kiện nhận/phát, inbox, thứ tự.
- `docs/CONNECTORS.md`: CRM, App 05, App 06, Workspace, People/SSO (chưa kết nối).
- `docs/RUNBOOK.md`: dừng gửi chi, xử lý Unknown, khôi phục.
- `docs/TEST_EVIDENCE.md`: AC01–AC40 ↔ test, kết quả chạy, kiểm tra trình duyệt.
- `docs/KNOWN_LIMITATIONS.md`: phần chưa kết nối, việc chờ chốt, việc còn thiếu.
- `docs/spec/SCREENS_CATALOG.md`: dữ liệu mẫu 40 màn chép từ ảnh thiết kế.
- `.env.example`: biến môi trường, không chứa secret.
