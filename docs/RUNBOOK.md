# Runbook vận hành App 10

Bản demo chạy trên PGlite với dữ liệu mô phỏng. Các bước dưới đây là quy trình đề xuất cho bản thật (đặc tả mục 13), cần diễn tập trên môi trường sandbox trước go-live.

## Dừng gửi chi khẩn cấp
1. Admin kỹ thuật tắt cờ `payout_dispatch` (`POST /api/v1/admin/flags/payout_dispatch`, kèm lý do). Lệnh chi mới không gửi sang App 05; các dòng đang gửi giữ nguyên trạng thái.
2. Đối chiếu các dòng `unknown`/`processing` bằng tra cứu theo `external_ref` (không gửi lại mù).
3. Xử lý ngoại lệ `reversal_on_reserved`, `refund_exceeds_basis` trước khi bật lại.

## Webhook sai chữ ký, Unknown tăng, số dư âm bất thường
- Webhook sai chữ ký bị ghi `webhook_inbox.status = rejected`; kiểm secret và nguồn gửi, không nới kiểm tra.
- Unknown tăng: tạm dừng cờ `connectors` hoặc `payout_dispatch`, tra cứu từng `external_ref`.
- Số dư âm không thể xảy ra ở projection (CHECK ở DB); nếu `GET /api/v1/ledger/verify` báo lệch projection với sổ: dừng gửi chi, dựng lại projection từ `commission_entries` (nguồn đúng), điều tra trigger/migration.

## Sự kiện nguồn chậm hoặc mất
- `waiting_predecessor` kéo dài: yêu cầu App 05 gửi lại phiên bản thiếu hoặc lấy snapshot nguồn; không tự bỏ qua.
- Giao diện giữ `as_of` cũ và nhãn nguồn chậm; không chạy release/maturity phụ thuộc dữ liệu mới.

## Sao lưu và khôi phục
Khôi phục phải gồm cùng lúc: `commission_entries`, `source_event_inbox`, `idempotency_keys`, `approvals`, `payout_lines` + `payment_attempts`. Sau khôi phục chạy `GET /api/v1/ledger/verify` và đối chiếu số dư trước khi mở lại traffic (`service_flags.traffic`).
