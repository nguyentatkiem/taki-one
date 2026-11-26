# Lộ trình TAKI ONE

Theo 4 mức trong `docs/thiet-ke-goc/ARCHITECTURE.md`.

| Mức | Nội dung | Trạng thái 26/11/2026 |
|---|---|---|
| 1 | Một cổng, mở được 9 giao diện | Xong: vỏ 4100, 9 app nhúng khung |
| 2 | Adapter trả số liệu thật đúng hợp đồng | Xong ở 9 app: `/api/taki/v1/summary` |
| 3 | Đăng nhập chung, quyền kiểm ở từng dịch vụ | Một phần: SSO bằng assertion HMAC tới 9 app. Chưa có IdP OIDC, chưa đồng bộ người dùng giữa app |
| 4 | Luồng nghiệp vụ xuyên app có retry, idempotency, audit | Chưa |

## Việc tiếp theo, theo thứ tự

1. **Danh tính chung**: một bảng người dùng gốc (People là nguồn nhân sự) và đồng bộ sang 8 app, thay cho `config/sso-map.json`.
2. **Hộp phê duyệt gộp (B05)**: mỗi app thêm `GET /api/taki/v1/approvals` (chỉ đọc), vỏ gộp và mở chi tiết trong app gốc.
3. **Luồng CRM → Đơn hàng → Thanh toán → Hoa hồng**: outbox ở app nguồn, webhook ký HMAC tới app đích (Orders và Partners đã có `WEBHOOK_SECRET_CRM`), inbox chống trùng theo event_id.
4. **Tìm kiếm toàn hệ thống (B03)**: `GET /api/taki/v1/search?q=` ở từng app, vỏ gộp kết quả theo quyền.
5. **Một Postgres chung**: 8 app đã chạy được trên Postgres thật qua `DATABASE_URL` (mỗi app một schema hoặc database riêng), Video đã dùng Postgres. Gộp về một cụm để sao lưu một lần.
6. **Triển khai**: reverse proxy với tên miền con (crm.taki.vn…) dùng chung cookie domain, TLS, `APP_MODE=live`.

## Ghi chú kỹ thuật

- Cookie trình duyệt không phân biệt cổng, nên chạy tất cả trên cùng host (127.0.0.1) là điều kiện để đăng nhập một lần hoạt động. Mở vỏ bằng `localhost` thì cũng phải mở app bằng `localhost` (vỏ tự dùng đúng host đang mở).
- `headers()` của Next.js tính lúc build: đổi cổng vỏ thì phải `node scripts/up.mjs --rebuild`.
- jti và giới hạn tốc độ SSO nằm trong bộ nhớ từng app, mất khi app khởi động lại (assertion chỉ sống 60 giây nên chấp nhận được).
