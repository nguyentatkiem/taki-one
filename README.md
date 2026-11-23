# TAKI CRM & SALES OS

Mini app quản trị quan hệ khách hàng và bán hàng trong hệ điều hành doanh nghiệp TAKI: nối lead từ marketing với tư vấn, cơ hội, báo giá có phê duyệt, chốt bán, bàn giao và tái mua trên một hồ sơ khách hàng thống nhất. Mỗi lead có người xử lý; mỗi cơ hội có bước tiếp; mỗi quyết định có lịch sử; mỗi chỉ số truy về được dữ liệu nguồn.

Code từ bộ đặc tả và giao diện "TAKI CRM và Sales OS 1.0" (23 mục, 40 màn hình, 30 kịch bản nghiệm thu) ngày 23/11/2026; đặc tả gốc và ảnh giao diện ở `docs/spec/`. Dữ liệu trong ứng dụng là **dữ liệu mô phỏng**: tên khách, giá, thuế, hạn mức giảm giá, SLA đều là giả lập để thiết kế và kiểm thử, không phải khách hàng, bảng giá hay số liệu thật của TAKI.

## Chạy thử

```bash
pnpm install
pnpm dev
```

Mở http://127.0.0.1:3870 (API ở 3871). Trang đăng nhập có danh sách tài khoản mô phỏng và mật khẩu chung (chỉ hiện ở chế độ demo). Tài khoản gợi ý:

| Tài khoản | Vai trò | Dùng để xem |
|---|---|---|
| minhanh@taki.demo | Sales doanh nghiệp | Bàn làm việc, 3 lead chờ nhận, OPP-102 Công ty Minh An, soạn báo giá Q-102 |
| hung@taki.demo | Trưởng nhóm sales doanh nghiệp | Duyệt Q-102 v3 giảm 10%, chia lead trong đội, hiệu suất đội |
| trung@taki.demo | Giám đốc kinh doanh (có MFA) | Tổng quan toàn doanh nghiệp, cấu hình pipeline, quy tắc chia lead, dự báo |
| thao@taki.demo, hoa@taki.demo | Sales / trưởng nhóm khoá học (B2C) | Lead khoá học, hàng chờ khi người phụ trách nghỉ phép |
| nam@taki.demo | Marketing | Nguồn lead, attribution, chi phí (không đọc hội thoại khách) |
| my@taki.demo | Chăm sóc khách hàng | Hồ sơ đã bàn giao |
| linh@taki.demo | Tài chính | Đối soát thanh toán (không sửa tiền trong CRM) |
| huy@taki.demo | Quản trị kỹ thuật (có MFA) | Kết nối, webhook, sao lưu, phân quyền; không đọc nội dung khách |
| quang@group.demo | Chủ sở hữu hai doanh nghiệp | Chọn doanh nghiệp khi đăng nhập; số liệu không hợp nhất |

Đồng hồ demo neo 09:30 thứ Hai 23/11/2026. Nạp lại dữ liệu: `pnpm db:reset`. Danh mục 40 màn có đường dẫn mẫu ở trang `/screens`.

## 40 màn hình

| Nhóm | Màn |
|---|---|
| Đăng nhập | M01 (email doanh nghiệp, MFA, chọn doanh nghiệp, SSO theo cấu hình) |
| Tổng quan và bàn làm việc | M02 Tổng quan sales, M03 Bàn làm việc, M33 (điện thoại) |
| Lead | M04 Danh sách, M05 Chi tiết và chuyển đổi, M06 Nhập CSV và xử lý trùng, M07 Chia lead và SLA, M08 Chấm điểm, M34 (điện thoại) |
| Khách hàng | M09 Hồ sơ 360, M10 Doanh nghiệp và người liên hệ, M11 Phân khúc, M25 Tái mua và gia hạn, M35 (điện thoại) |
| Pipeline | M12 Pipeline, M13 Chi tiết cơ hội, M14 Cấu hình pipeline, M22 Chốt thắng/mất, M36 (điện thoại) |
| Hoạt động và hộp thư | M15 Lịch hẹn, M16 Cuộc gọi và ghi chú, M17 Hộp thư, M18 Chuỗi chăm sóc, M37, M38 (điện thoại) |
| Thương mại | M19 Sản phẩm và bảng giá, M20 Soạn báo giá, M21 Duyệt giảm giá, M23 Đơn hàng và bàn giao, M24 Thanh toán và công nợ, M39 (điện thoại) |
| Báo cáo | M26 Dự báo, M27 Hiệu suất đội, M28 Nguồn lead và đóng góp marketing |
| AI và quản trị | M29 Trợ lý AI Sales, M30 AI Agent và tự động hoá, M31 Vai trò và phân quyền, M32 Kết nối và nhật ký, M40 (điện thoại) |

Màn điện thoại dùng cùng đường dẫn, hiển thị bố cục điện thoại khi mở ở khung dưới 768px (thanh dưới: Hôm nay, Lead, Cơ hội, Hộp thư, Thêm).

## Nguyên tắc đã triển khai (theo MASTER_PROMPT)

- Cách ly doanh nghiệp bằng RLS; quyền vai trò + quyền bản ghi kiểm tra ở máy chủ cho API, đếm, tìm kiếm, xuất dữ liệu và AI; thu hồi chia sẻ có hiệu lực ngay.
- Optimistic locking (409 kèm phiên bản mới nhất); idempotency ở chuyển đổi lead, tạo đơn, gửi tin, webhook; transactional outbox.
- Tiền là decimal; thắng không đồng nghĩa đã thu; báo giá bất biến sau phát hành; người soạn không tự duyệt ngoại lệ; thiếu thuế chặn phát hành.
- Thiếu dữ liệu hiển thị "Chưa có dữ liệu"/"Chưa đủ dữ liệu", không thay bằng 0; kết nối chưa có hiển thị "Chưa kết nối", không giả số.
- AI có nguồn (mã bản ghi + thời điểm), chỉ soạn nháp; không tự gửi khách, đổi giá, duyệt, chốt thắng, sửa tiền hay cấp quyền.

## Kiến trúc

pnpm monorepo, cùng stack với TAKI WORKSPACE, TAKI PEOPLE OS, TAKI SEO AGENT OS:

- `apps/web`: Next.js 16 (App Router), Tailwind 4, giao diện tiếng Việt theo hệ màu đặc tả mục 4 (#1260E8, #142B50, #F3F6FC, không gradient).
- `apps/api`: Fastify 5, API `/api/v1` (hợp đồng nội bộ đề xuất), SSE thời gian thực, hàng đợi và outbox trên Postgres, webhook có chữ ký.
- `packages/db`: migration SQL (khoảng 60 bảng theo đặc tả mục 15), RLS, PGlite nhúng (demo) hoặc Postgres thật.
- `packages/domain`: luật nghiệp vụ thuần (báo giá decimal, SLA theo lịch làm việc, điểm lead, chia lead, điều kiện giai đoạn, sổ thanh toán, chỉ số).
- `packages/ai`: AI Sales tất định có nguồn (không gọi mạng trong bản demo).
- `packages/fixtures`: dữ liệu mô phỏng (ví dụ xuyên suốt: Công ty Minh An, OPP-102, Q-102 v3 giảm 10% chờ duyệt).

## Kiểm thử

```bash
pnpm test
```

```bash
pnpm smoke
```

`pnpm test` chạy bộ test lõi + 7 nhóm màn, gồm 30 kịch bản nghiệm thu AC01-AC30 của đặc tả mục 22. `pnpm smoke` (cần `pnpm dev`) kiểm 40 màn, API đọc chính và các ca quyền.

## Tài liệu

- `docs/DEV_GUIDE.md`: cấu trúc, quy tắc API/UI, hợp đồng giữa các nhóm, cách viết test.
- `docs/DECISIONS.md`: quyết định kiến trúc.
- `docs/KNOWN_LIMITATIONS.md`: phần chưa có và việc cần chốt trước khi dùng thật.
- `docs/RUNBOOK.md`: vận hành, reset dữ liệu, chạy với Postgres thật, sự cố thường gặp.
- `docs/spec/`: đặc tả gốc (DOCX + bản Markdown), 40 ảnh giao diện, bản HTML mô phỏng, `screens.json`, master prompt.
