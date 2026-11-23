# TAKI WORKSPACE

Không gian làm việc nội bộ cho doanh nghiệp: chat, bảng tin, tệp và tài liệu, công việc và dự án, lịch họp, hiệu suất, phê duyệt, trợ lý AI có nguồn và quản trị quyền. Một tin nhắn có thể trở thành công việc có người chịu trách nhiệm, thời hạn, tiêu chí nghiệm thu và bằng chứng hoàn thành.

Code từ bộ đặc tả và giao diện "TAKI WORKSPACE 1.0" (22 mục, 40 màn hình) ngày 23/11/2026; đặc tả gốc và ảnh giao diện ở `docs/spec/`. Dữ liệu trong ứng dụng là **dữ liệu minh hoạ**, không phải nhân sự hay số liệu thật của TAKI.

## Chạy thử

```bash
pnpm install
pnpm dev
```

Mở http://127.0.0.1:3850 (API ở 3851). Trang đăng nhập có danh sách tài khoản minh hoạ và mật khẩu chung (chỉ hiện ở chế độ demo). Tài khoản gợi ý:

| Tài khoản | Vai trò | Dùng để xem |
|---|---|---|
| nam@taki.demo | Trưởng phòng Marketing | Chat nhóm, giao việc, Kanban, duyệt, lịch, biên bản họp |
| minhanh@taki.demo | Trưởng nhóm Nội dung | Công việc của tôi, KPI 86%, đánh giá, thẻ nhận việc |
| trung@taki.demo | Giám đốc (có MFA) | Phê duyệt kế hoạch, xu hướng các phòng |
| ngoclinh@taki.demo | Nhân sự + đọc đánh giá | Chu kỳ đánh giá, thông báo bắt buộc |
| huy@taki.demo | Quản trị kỹ thuật (có MFA) | Thành viên, quyền, bảo mật, AI; không đọc được chat riêng |
| khoa@partner.demo | Khách của TAKI, nhân viên của Beta | Chọn doanh nghiệp khi đăng nhập, quyền khách |

Đồng hồ demo neo 09:30 thứ Ba 24/11/2026. Nạp lại dữ liệu: `pnpm db:reset`. Danh mục 40 màn có đường dẫn mẫu ở trang `/screens`.

## 40 màn hình

| Nhóm | Màn |
|---|---|
| Chat | M02 Hộp thư, M03 Chat cá nhân, M04 Chat nhóm, M05 Luồng và tóm tắt AI, M06 Quản lý nhóm, M07 Tệp trong hội thoại, M20 Giao việc từ tin nhắn |
| Tài liệu, tìm kiếm, thông báo, danh bạ | M08, M09, M10, M16 |
| Bảng tin | M11 Bảng tin, M12 Soạn bài, M13 Chi tiết bài, M14 Cộng đồng và ghi nhận, M15 Thông báo bắt buộc |
| Công việc | M17 Công việc của tôi, M18 Bảng dự án, M19 Chi tiết công việc, M28 Trung tâm phê duyệt |
| Lịch và họp | M21 Lịch, M22 Tạo họp và sảnh chờ, M23 Phòng họp, M24 Biên bản |
| Hiệu suất | M25 Mục tiêu và KPI, M26 Hiệu suất đội nhóm, M27 Đánh giá định kỳ |
| AI và quản trị | M29 Trợ lý AI, M30 AI và tự động hoá, M31 Thành viên và quyền, M32 Bảo mật và tích hợp |
| Điện thoại | M33-M40 (cùng đường dẫn, bố cục 390px, 5 mục dưới đáy; M39 `/me/performance`, M40 `/me`) |
| Đăng nhập | M01 (mật khẩu, MFA, chọn doanh nghiệp, phục hồi) |

## Kiến trúc

pnpm monorepo, cùng stack với TAKI ADS AI OS, TAKI SEO AGENT OS, TAKI PEOPLE OS:

- `apps/web`: Next.js 16 (App Router), Tailwind 4, giao diện tiếng Việt theo bảng màu đặc tả mục 20.
- `apps/api`: Fastify 5, API `/api/v1`, SSE thời gian thực, tải tệp từng phần, thẻ tương tác, hàng đợi và outbox trên Postgres.
- `packages/db`: migration SQL, RLS cách ly từng doanh nghiệp, PGlite nhúng (demo) hoặc Postgres thật.
- `packages/domain`: luật nghiệp vụ thuần (máy trạng thái, KPI, tỷ lệ đúng hạn, tìm kiếm không dấu, trạng thái tin).
- `packages/ai`: trợ lý tất định có nguồn (tóm tắt, trích việc, trả lời từ tài liệu, biên bản).
- `packages/fixtures`: dữ liệu minh hoạ (47 nhân sự, 13 hội thoại, 146 tin, việc, họp, bài viết, KPI, đánh giá, AI).

## Kiểm thử

```bash
pnpm test
```

```bash
pnpm smoke
```

165 test (lõi, nghiệp vụ, 7 nhóm màn) bao các ca nghiệm thu AC01-AC16 của đặc tả mục 21. `pnpm smoke` (cần `pnpm dev`) kiểm 40 màn, API đọc chính và các ca quyền.

## Tài liệu

- `docs/DEV_GUIDE.md`: cấu trúc, quy tắc API/UI, hợp đồng giữa các nhóm, cách viết test.
- `docs/DECISIONS.md`: quyết định kiến trúc.
- `docs/KNOWN_LIMITATIONS.md`: phần chưa có và việc cần chốt trước khi thí điểm.
- `docs/RUNBOOK.md`: vận hành, reset dữ liệu, chạy với Postgres thật, sự cố thường gặp.
