# Hợp đồng cầu nối TAKI ONE ↔ 9 hệ thống (v1)

TAKI ONE là vỏ điều hành chạy ở `http://<host>:4100` (Node thuần, `shell/`). 9 hệ thống nằm ở `systems/<id>/`, mỗi hệ thống giữ nguyên API, web, database và đăng nhập riêng. Cầu nối gồm 3 phần, chỉ bật khi có biến môi trường; không có biến thì app chạy y như trước.

| id | thư mục | web | api |
|---|---|---|---|
| crm | systems/crm | 3870 | 3871 |
| orders | systems/orders | 3890 | 3891 |
| partners | systems/partners | 3930 | 3931 |
| people | systems/people | 3790 | 3791 |
| workspace | systems/workspace | 3850 | 3851 |
| knowledge | systems/knowledge | 3910 | 3911 |
| ads | systems/ads | 3560 | 3561 |
| seo | systems/seo | 3770 | 3771 |
| video | systems/video | 3995 | 8995 |

## Biến môi trường (launcher của TAKI ONE đặt)

- `TAKI_ONE_SECRET`: khoá HMAC chung, chuỗi hex ≥ 64 ký tự. Không có hoặc ngắn hơn 32 ký tự → mọi route `/api/taki/v1/*` trả 404.
- `TAKI_ONE_ORIGIN`: origin của vỏ, ví dụ `http://127.0.0.1:4100`. Có thể nhiều origin cách nhau dấu phẩy.

## 1. Đăng nhập một lần: `POST /api/taki/v1/sso`

Vỏ gọi thẳng từ máy chủ tới cổng API của app. Body JSON `{ "assertion": "<p>.<s>" }`.

- `p` = base64url(JSON payload), `s` = base64url(HMAC-SHA256(TAKI_ONE_SECRET, p)) — ký trên chuỗi `p` đã mã hoá.
- Payload: `{ "v": 1, "aud": "<id>", "email": "<email người dùng trong app>", "iat": <giây unix>, "exp": <giây unix>, "jti": "<chuỗi ngẫu nhiên>" }`.
- App phải kiểm: chữ ký bằng `timingSafeEqual`; `v === 1`; `aud` đúng id của app; `exp > now`, `exp - iat ≤ 120`; `jti` chưa dùng (bộ nhớ trong tiến trình, giữ tới khi hết hạn là đủ).
- Tìm user đang hoạt động theo email (không phân biệt hoa thường), không phải tài khoản dịch vụ. Không có → 403 `{ "error": "SSO_USER_NOT_FOUND" }`, không tiết lộ thêm.
- Tạo phiên đúng như đăng nhập mật khẩu thành công của chính app (cùng bảng sessions, cùng cookie, cùng thời hạn, cùng ghi audit nếu đăng nhập thường có ghi), nhưng bỏ bước mật khẩu/MFA; ghi rõ nguồn là TAKI ONE SSO trong audit/device label. Chọn doanh nghiệp như luồng thường: chỉ một không gian thì gắn luôn, nhiều thì để trống cho app tự hỏi.
- Trả 200 `{ "data": { "ok": true, "user": { "email", "name" }, "tenant_id": <string|null> } }` kèm `Set-Cookie` phiên của app (host-only, `path=/`). Vỏ chuyển nguyên `Set-Cookie` này về trình duyệt; vì cookie không phân biệt cổng nên phiên dùng được ở cổng web của app.
- Không đọc cookie hay header người dùng nào khác. Có giới hạn tốc độ đơn giản (ví dụ 30 lần/phút/IP).

## 2. Số liệu tóm tắt: `GET /api/taki/v1/summary`

- Header `Authorization: Bearer <t>`, `t` = hex(HMAC-SHA256(TAKI_ONE_SECRET, "summary:" + id)). So bằng `timingSafeEqual`. Sai → 401.
- Header tuỳ chọn `X-Taki-One-Email`: chọn doanh nghiệp là membership đang hoạt động đầu tiên (sắp theo tenant id) của user đó; không có → doanh nghiệp đang hoạt động đầu tiên.
- Truy vấn bằng đường truy vấn theo tenant có sẵn của app (RLS/forTenant), chỉ đọc, đếm/tổng hợp số THẬT trong database. Không bịa, không hằng số.
- Trả đúng hợp đồng (mở rộng thêm `tenantName` và `links`):

```json
{
  "schemaVersion": "1.0",
  "moduleId": "crm",
  "tenantId": "ten_...",
  "tenantName": "TAKI GROUP (minh hoạ)",
  "updatedAt": "2026-11-26T00:00:00.000Z",
  "metrics": [ { "key": "open_leads", "label": "Lead đang mở", "value": 42, "unit": "count" } ],
  "links": [ { "label": "Pipeline", "path": "/pipeline" } ]
}
```

- 4–8 chỉ số quan trọng nhất của miền, key snake_case không trùng, label tiếng Việt ≤ 120 ký tự, value số hữu hạn, unit ∈ `VND` | `count` | `percent` (87.6 nghĩa là 87,6%). Tiền là số nguyên VND.
- Không trả dữ liệu cá nhân chi tiết: không lương từng người, không nội dung chat, không số tài khoản, không tên khách.
- `links`: 3–8 trang chính của web app (đường dẫn web thật đang tồn tại, bắt đầu bằng `/`), vỏ dùng để mở trang con trong khung.

## 3. Cho phép nhúng khung

Web app hiện chặn nhúng (`X-Frame-Options` + `frame-ancestors 'self'`). Khi có `TAKI_ONE_ORIGIN`: bỏ `X-Frame-Options`, đặt `Content-Security-Policy: frame-ancestors 'self' <các origin trong TAKI_ONE_ORIGIN>`. Không có biến → giữ nguyên như cũ. Với Next.js, `headers()` được tính lúc build, launcher build với biến đã đặt.

## Kiểm thử bắt buộc trong mỗi app

Test tự động (vitest có sẵn của app): SSO hợp lệ tạo phiên và cookie dùng gọi `/api/v1/me` (hoặc route tương đương) được; chữ ký sai, sai aud, hết hạn, jti dùng lại, email không tồn tại đều bị từ chối; summary sai token 401, đúng token trả đúng schema; không có `TAKI_ONE_SECRET` → 404.
