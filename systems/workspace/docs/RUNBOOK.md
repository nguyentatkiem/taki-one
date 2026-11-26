# Vận hành TAKI WORKSPACE

## Chạy bản demo trên máy

```bash
pnpm install
pnpm dev
```

- Web: http://127.0.0.1:3850 · API: http://127.0.0.1:3851 (`/api/v1/health`).
- Lần đầu API tự tạo PGlite ở `.data/pglite` và nạp dữ liệu minh hoạ. Tệp tải lên nằm ở `.data/objects`.
- Đăng nhập: trang `/login` có danh sách tài khoản minh hoạ và mật khẩu chung (chỉ hiện ở chế độ demo).
- Đồng hồ demo neo 09:30 thứ Ba 24/11/2026 giờ Việt Nam và chạy tiếp theo thời gian thực kể từ lúc khởi động API.

## Nạp lại dữ liệu minh hoạ

```bash
pnpm db:reset
```

Chỉ chạy với PGlite (từ chối khi có `DATABASE_URL`). Dừng `pnpm dev` trước khi reset để tránh hai tiến trình cùng mở thư mục dữ liệu, rồi chạy lại.

## Kiểm thử

```bash
pnpm test
```

```bash
pnpm smoke
```

`pnpm test` chạy toàn bộ test (PGlite trong bộ nhớ, không đụng `.data`). `pnpm smoke` cần `pnpm dev` đang chạy: kiểm 40 màn trả 200, các API đọc chính và vài ca quyền (quản trị kỹ thuật không đọc chat riêng, khách không xem danh bạ/bảng tin).

## Chạy với PostgreSQL thật (pilot)

1. Tạo database, đặt `DATABASE_URL`, `APP_MODE=live`, `SESSION_SECRET`, `SIGNED_URL_SECRET` (sinh bằng `openssl rand -hex 32`).
2. API tự chạy migration bằng role owner rồi hạ quyền về `taki_app` (RLS FORCE có hiệu lực mỗi transaction).
3. Chạy worker riêng: `pnpm worker` (hàng đợi files, notify, ai, report, maintenance + outbox + việc định kỳ).
4. Cấu hình object storage có mã hoá khi lưu (`OBJECT_STORE_DIR` hiện chỉ hỗ trợ thư mục cục bộ: cần adapter S3 trước pilot).
5. Live chưa có đăng nhập email/mật khẩu và MFA thật: cần tích hợp SSO/MFA của doanh nghiệp trước (xem KNOWN_LIMITATIONS).

## Sự cố thường gặp

- Màn trắng "Đang tải không gian làm việc…": kiểm tra API có chạy (`/api/v1/health`), cookie phiên còn hạn (đăng nhập lại).
- Banner "Mất kết nối mạng": luồng sự kiện `/api/v1/stream` bị ngắt; trình duyệt tự nối lại sau 3 giây và đồng bộ lại tin nhắn theo cursor. Tin chưa gửi giữ ở hàng chờ cục bộ và gửi lại một lần.
- Tệp đứng ở "Đang kiểm tra": dịch vụ quét tắt (`tenants.settings.scanner_online = false`) hoặc worker không chạy. Tệp không được phát hành cho người khác cho tới khi kiểm tra xong.
- Lỗi `AUTOMATION_FROZEN`: ai đó đã bấm Dừng tự động hoá ở M30; người có quyền `automation.stop` mở lại có ghi lý do.
- Lỗi `BUDGET_EXCEEDED`: hết hạn mức chi phí AI của tháng (M30, tab Chi phí & hạn mức).
