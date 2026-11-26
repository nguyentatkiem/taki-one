# Runbook vận hành và sự cố

Áp dụng cho bản demo (PGlite nhúng) và pilot với PostgreSQL thật. Mục tiêu phục hồi đề xuất (đặc tả mục 17): RPO 15 phút, RTO 4 giờ, tuỳ hạ tầng được duyệt. Đây là mục tiêu, chưa phải kết quả đo.

## Khởi động, dừng, nạp lại dữ liệu

- Demo: `pnpm dev` (API 3891 + web 3890). Dừng: Ctrl C, hoặc dừng đúng tiến trình theo cổng: `lsof -ti tcp:3891 -sTCP:LISTEN | xargs kill` (không grep theo tên script vì nhiều dự án TAKI dùng chung tên `scripts/dev.mjs`).
- Nạp lại dữ liệu minh hoạ: dừng API rồi `pnpm db:reset` (chỉ chạy với PGlite; từ chối khi có `DATABASE_URL`).
- Pilot: `APP_MODE=live`, `DATABASE_URL`, `SESSION_SECRET`, `SIGNED_URL_SECRET`, secret webhook theo nguồn trong secret manager; API và `pnpm worker` chạy riêng; migrations tự chạy bằng role owner khi API khởi động, runtime hạ về role `taki_app` (RLS luôn hiệu lực).

## Kiểm tra sức khoẻ

- `GET /api/v1/health` (không cần phiên).
- Màn M32 Kết nối và nhật ký: trạng thái từng kết nối, lần đồng bộ/lỗi cuối, webhook inbox gần đây, outbox chưa phát và dead-letter (có owner), lời gọi ra ngoài (connector_calls).
- Bàn làm việc M02: việc Unknown (ký, hoàn, hoá đơn, bàn giao), khoản thu chờ kiểm tra, ngoại lệ đối soát quá hạn.

## Sự cố thường gặp

| Tình huống | Dấu hiệu | Xử lý |
|---|---|---|
| Hoàn tiền Unknown kéo dài | refund_requests.status = unknown | Mở hồ sơ hoàn (M25/M40) → "Tra soát" (tra cứu theo provider_request_key). Tìm thấy → ghi kết quả; không thấy → thử lại với CÙNG key. Tuyệt đối không tạo yêu cầu hoàn mới hay chuyển tiền thủ công khi chưa tra soát. |
| Tạo envelope ký timeout | signature_envelopes.status = unknown | M14 "Kiểm tra trạng thái" (tra cứu request key) trước khi tạo lại; không gửi hai bộ ký song song. |
| Phát hành hoá đơn timeout | invoice_requests.status = unknown | M26 "Tra soát" theo request key; không gửi lại khi chưa tra cứu. |
| LMS nhận nhưng mất phản hồi | fulfillment_requests.status = unknown | M27 tra cứu theo key; không cấp quyền trùng, không đánh dấu đã cấp khi chưa có external_id + accepted_at. |
| Webhook sai chữ ký / backlog | webhook_inbox status rejected/failed/dead | Kiểm tra secret (đã xoay chưa), merchant account trong provider_accounts, đồng hồ máy chủ (±5 phút). Event lỗi xử lý tự retry có backoff, quá 5 lần vào dead-letter; phát lại thủ công ở M32 (consumer idempotent). |
| Outbox dead-letter | outbox_events.dead_at khác null | Xem last_error ở M32, sửa nguyên nhân, "Phát lại" (inbox_receipts đảm bảo không lặp tác dụng). |
| Số tiền lệch | Đối soát M21 có chênh lệch; DB từ chối với TAKI_INVARIANT | Không sửa số tiền trực tiếp. Tìm nguồn lệch (phí cổng, hoàn, giao dịch trùng nghi vấn), xử lý bằng ngoại lệ M22, bút toán đảo hoặc điều chỉnh có duyệt. Lỗi TAKI_INVARIANT nghĩa là thao tác vượt số khả dụng/lịch lệch nghĩa vụ: dữ liệu KHÔNG bị ghi. |
| Khách báo đã chuyển nhưng chưa thấy tiền | Receipt chờ kiểm tra (TX-006) + ngoại lệ pending_source | Đối chiếu sao kê/tra cứu ngân hàng (M38 "Mở đối chiếu"). Ảnh chuyển khoản không phải bằng chứng xác nhận. |
| Tranh chấp / chargeback | disputes | Tạm dừng nhắc thu (và bàn giao nếu chính sách yêu cầu); không tự giảm nợ; chargeback xác nhận tạo bút toán đảo và việc đánh giá lại quyền lợi. |
| Thu hồi quyền khẩn cấp | Người nghỉ việc/rò rỉ | Đổi vai trò hoặc khoá membership (M31): request tiếp theo áp quyền mới ở API, tìm kiếm, xuất, AI, job; thu hồi uỷ quyền có hiệu lực ngay. |
| Dừng AI/tự động hoá | Agent đề xuất sai, nghi chỉ dẫn lạ | M30 "Dừng AI" (kill switch, có audit). Không ảnh hưởng dữ liệu nghiệp vụ. |
| Thay tài khoản nhận | Ngân hàng đổi tài khoản | Đề nghị phiên bản mới → xác minh độc lập (người khác, kênh khác) → giám đốc duyệt có MFA → yêu cầu thu cũ tự bị thay thế/thu hồi. Không nhập tài khoản tuỳ ý vào link thu. |

## Sao lưu và phục hồi

Phục hồi không chỉ là bản sao DB: phải giữ dữ liệu, version, file ký + hash, ACL/RLS, inbox/outbox, rồi đối soát với nguồn sau phục hồi.

1. Sao lưu: PostgreSQL thật dùng sao lưu liên tục (WAL/PITR) theo RPO; kho tệp object storage có versioning. Demo: sao chép thư mục `.data/` khi API dừng.
2. Phục hồi vào môi trường cách ly, chạy migrations, khởi động API với worker tắt (`EMBEDDED_WORKERS=false`).
3. Kiểm tra sau phục hồi: tổng sổ DEMO-A/LIVE khớp báo cáo chốt kỳ gần nhất (period_closes), hash tài liệu/phiên bản hợp đồng khớp, RLS còn hiệu lực (tenant khác không thấy dữ liệu), số inbox_receipts và outbox chưa phát hợp lý.
4. Đối soát với nguồn: nhập lại sao kê từ thời điểm sao lưu (giao dịch đã có chỉ thêm bằng chứng, không nhân đôi), tra cứu các yêu cầu Unknown theo request key.
5. Bật worker: outbox chưa phát được phát lại; consumer idempotent theo inbox_receipts nên không lặp tác dụng.
Kiểm thử tự động: `apps/api/src/restore.test.ts` (AC40).

## Xoay secret

SESSION_SECRET (đăng xuất mọi phiên), SIGNED_URL_SECRET (link tải cũ hết hiệu lực), secret webhook theo nguồn (phối hợp với nhà cung cấp, chấp nhận song song hai secret trong thời gian chuyển nếu adapter hỗ trợ). Không ghi secret vào log, prompt, file xuất hay giao diện.
