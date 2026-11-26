# TAKI Kho tri thức · DNA · SOP (App 06 · Knowledge OS)

Phần mềm quản trị tri thức dùng chung: tài liệu có nguồn và phiên bản, DNA doanh nghiệp có người xác nhận, SOP chạy được và có bằng chứng, đọc bắt buộc tách ba sự kiện (mở / xác nhận / đạt), tìm kiếm và hỏi AI có dẫn nguồn theo đúng quyền, gói tri thức cho AI Agent. Xây theo bộ thiết kế 1.0 (24/11/2026) trong `docs/spec/` (đặc tả 24 mục, 40 màn hình, AC01–AC40).

> Toàn bộ dữ liệu là MINH HOẠ (DEMO-K), không phải chính sách TAKI đã ban hành. Mọi kết nối (Drive/SharePoint, Workspace, CRM/App 05, People, LMS, Agent Runtime) đang **Chưa kết nối** và chỉ có adapter mô phỏng trong ứng dụng. AI là engine tất định trong ứng dụng, không gọi mô hình bên ngoài.

## Chạy

```bash
pnpm install
pnpm dev          # web http://127.0.0.1:3910 · API http://127.0.0.1:3911 (PGlite nhúng, tự nạp DEMO-K, worker nhúng)
pnpm db:reset     # xoá dữ liệu demo và nạp lại
pnpm test         # toàn bộ test (domain, DB, API theo nhóm)
pnpm smoke        # khi dev đang chạy: 40 màn + API theo vai trò + ca quyền
pnpm --filter @taki/api openapi   # sinh docs/openapi.yaml từ route thật
```

Đăng nhập demo: email `<tên>@taki.demo`, mật khẩu chung `Taki@2026demo`, mã MFA/xác thực lại `246810` (trung@, huy@). Đồng hồ demo neo 09:30 thứ Ba 24/11/2026 giờ Việt Nam.

| Tài khoản | Vai trò | Dùng để xem |
|---|---|---|
| lananh@ | Quản trị tri thức · Vận hành (nhân vật chính) | Bàn làm việc, nạp nguồn, OCR, SOP lead v2 đang chờ duyệt |
| hung@ | Trưởng Sales (duyệt, phát hành) | Duyệt KB-002 v2, phát hành, thu hồi |
| minhanh@ | Nhân viên Sales | RUN-001, đọc và xác nhận LR-001, hỏi AI; KHÔNG đọc tài liệu Nhân sự |
| trung@ | Giám đốc, chủ sở hữu DNA (MFA) | Xác nhận DNA, quyết định mâu thuẫn/ngoại lệ, kích hoạt gói agent |
| huy@ | Admin kỹ thuật (MFA) | Kết nối, runbook, sao lưu/khôi phục; KHÔNG đọc nội dung |
| huong@, hoa@, thao@, mai@, trang@, nam@, tuan@, linh@, khoa@ | Pháp chế, kiểm soát nội bộ, CSKH, Nhân sự, Marketing, Sales | Xem `packages/fixtures/src/world.ts` |
| thanh@beta.demo | Doanh nghiệp khác (trùng mã KB-001) | Kiểm thử cách ly |

## Cấu trúc

```
apps/api        Fastify API /api/v1 (lib/access: quyền bản ghi · lib/serving: cổng phục vụ · lib/approvals: duyệt gắn hash · routes/modules/g1..g6)
apps/web        Next.js 16: 32 màn máy tính + 8 màn điện thoại (/m/...), danh mục ở /screens
apps/worker     worker riêng khi dùng PostgreSQL thật
packages/db     migrations (RLS, khoá ngoại cùng tenant, trigger khoá nội dung phiên bản), PGlite/pg client, seed
packages/domain lõi thuần: ACL, vòng đời, SOP graph, tiếp nhận an toàn (MIME, EICAR, SSRF), trích dẫn và kiểm hỗ trợ
packages/contracts mã lỗi, quyền, nhãn trạng thái, schema zod
packages/fixtures  bộ DEMO-K: 12 phiên bản thuộc 11 tài liệu, DNA 8 trụ cột, SOP-SALES-01, RUN-001, LR-001, 30 ca eval
docs/           DEV_GUIDE, DECISIONS, ACL_MATRIX, EVENTS, CONNECTORS, RUNBOOK, KNOWN_LIMITATIONS, TEST_EVIDENCE, openapi.yaml, spec/
```

## Tài liệu bàn giao

- `docs/DEV_GUIDE.md`: quy tắc API/giao diện, cấu trúc, phân nhóm 40 màn.
- `docs/ACL_MATRIX.md`: công thức quyền, chính sách phân loại, ma trận vai trò.
- `docs/EVENTS.md`: envelope sự kiện, sự kiện phát/nhận, consumer.
- `docs/CONNECTORS.md`: ánh xạ kết nối và trạng thái (tất cả chưa kết nối).
- `docs/RUNBOOK.md`: tắt AI retrieval, dừng connector, thu hồi khẩn cấp, xoá/giữ pháp lý, sao lưu và diễn tập khôi phục.
- `docs/TEST_EVIDENCE.md`: AC01–AC40 ↔ test, kết quả chạy, bộ eval 30 ca (tách khỏi nghiệm thu).
- `docs/KNOWN_LIMITATIONS.md`: phần chưa kết nối, giới hạn AI, việc chờ chốt.
- `docs/openapi.yaml`: sinh từ route đã đăng ký.
- `.env.example`: biến môi trường, không chứa secret.
