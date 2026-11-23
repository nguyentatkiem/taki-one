# Vận hành TAKI CRM & SALES OS

## Chạy bản demo trên máy

```bash
pnpm install
pnpm dev
```

- Web: http://127.0.0.1:3870 · API: http://127.0.0.1:3871 (`/api/v1/health`).
- Lần đầu API tự tạo PGlite ở `.data/pglite` và nạp dữ liệu mô phỏng.
- Đăng nhập: trang `/login` có danh sách tài khoản mô phỏng và mật khẩu chung (chỉ hiện ở chế độ demo). Tài khoản có MFA dùng mã demo hiển thị cùng chỗ.
- Đồng hồ demo neo 09:30 thứ Hai 23/11/2026 giờ Việt Nam và chạy tiếp theo thời gian thực kể từ lúc khởi động API.

## Nạp lại dữ liệu mô phỏng

```bash
pnpm db:reset
```

Chỉ chạy với PGlite (từ chối khi có `DATABASE_URL`). Dừng `pnpm dev` trước khi reset để tránh hai tiến trình cùng mở thư mục dữ liệu, rồi chạy lại. Khi dừng dev server chỉ dừng tiến trình đang nghe cổng 3870/3871 (`lsof -t -iTCP:3871 -sTCP:LISTEN`), không dừng theo tên script vì nhiều dự án TAKI dùng cùng tên.

## Kiểm thử

```bash
pnpm test
```

```bash
pnpm smoke
```

`pnpm test` chạy toàn bộ test (PGlite trong bộ nhớ, không đụng `.data`), gồm bộ nghiệm thu AC01-AC30. `pnpm smoke` cần `pnpm dev` đang chạy: kiểm 40 màn trả 200, API đọc chính theo vai trò và các ca quyền (quản trị kỹ thuật không đọc nội dung khách, tài chính không sửa tiền, cách ly doanh nghiệp).

## Mô phỏng hệ thống ngoài (chỉ demo)

Webhook nhận vào dùng chữ ký HMAC theo hợp đồng nội bộ ở `apps/api/src/lib/webhook.ts`: header `x-taki-tenant`, `x-taki-event-id`, `x-taki-timestamp` (giây, lệch tối đa 5 phút), `x-taki-signature: sha256=<HMAC(khoá nguồn, "timestamp.raw_body")>`; khoá nguồn = HMAC(`WEBHOOK_SECRET`, "tenant_id:source"). Nguồn: `lead_form` (form website), `finance` (sự kiện thu/hoàn), `orders` (xác nhận đơn). Trong test dùng `t.webhook(source, body, { eventId })`.

## Chạy với PostgreSQL thật (pilot)

1. Tạo database, đặt `DATABASE_URL`, `APP_MODE=live`, `SESSION_SECRET`, `SIGNED_URL_SECRET`, `WEBHOOK_SECRET` (sinh bằng `openssl rand -hex 32`, lưu ở secret manager).
2. API tự chạy migration bằng role owner rồi hạ quyền về `taki_app` (RLS FORCE có hiệu lực mỗi transaction).
3. Chạy worker riêng: `pnpm worker` (hàng đợi notify, ai, report, maintenance, import, integration + outbox + việc định kỳ).
4. Live chưa có SSO/MFA thật và connector thật: phải khảo sát, ký điều khoản và kiểm thử ở môi trường thử nghiệm trước (xem KNOWN_LIMITATIONS).
5. Không đưa dữ liệu khách thật vào trước khi chốt chính sách lưu giữ, quyền liên hệ, hạn mức giảm giá, lịch làm việc và chạy đủ AC01-AC30.

## Sự cố thường gặp

- Màn trắng "Đang tải không gian CRM…": kiểm tra API có chạy (`/api/v1/health`), cookie phiên còn hạn (đăng nhập lại).
- Banner "Mất kết nối mạng": luồng sự kiện `/api/v1/stream` bị ngắt; trình duyệt tự nối lại. Bản nháp giữ trên thiết bị, chưa được coi là đã lưu/đã gửi.
- `AUTOMATION_FROZEN`: ai đó đã bấm Dừng ở M30; người có quyền `automation.stop` mở lại có ghi lý do.
- `BUDGET_EXCEEDED`: hết hạn mức chi phí AI của tháng hoặc của agent.
- `CONNECTOR_UNAVAILABLE`: kênh gửi (ví dụ Zalo OA) chưa kết nối; tin được giữ ở dạng nháp.
- `TAX_NOT_CONFIGURED`: sản phẩm chưa cấu hình thuế; kế toán cấu hình ở danh mục chuẩn rồi tạo phiên bản báo giá mới.
- Webhook bị từ chối: xem M32 (Kết nối và nhật ký) mục webhook; bản ghi lỗi xử lý được phát lại có kiểm soát.
