# Ánh xạ kết nối (connector mapping)

Đặc tả mục 1, 15, 18: CRM là nguồn chuẩn khách hàng/cơ hội/báo giá; ngân hàng/cổng thu cung cấp bằng chứng giao dịch; kế toán sở hữu sổ cái và doanh thu; nhà cung cấp hoá đơn sở hữu kết quả phát hành; LMS/vận hành sở hữu quyền học và kết quả bàn giao; Workspace sở hữu chat/việc/thông báo; People OS cung cấp danh tính.

Bản này CHƯA kết nối hệ thống thật nào. Mọi `integrations.status = not_connected`; adapter MÔ PHỎNG chạy trong app (`apps/api/src/lib/connectors.ts`, bảng `sandbox_external`) để luồng nghiệp vụ và kiểm thử chạy được. Tên nhà cung cấp chưa quyết định: mỗi adapter thật phải đọc tài liệu chính thức hiện hành, có môi trường sandbox và ma trận trạng thái riêng trước khi bật. Không tạo connector giả báo đã kết nối.

## Hợp đồng khả năng chung

| Khả năng | Bắt buộc | Ghi chú |
|---|---|---|
| request_key ổn định | Có | Lưu ở bản ghi nghiệp vụ TRƯỚC khi gọi; cùng key → nhà cung cấp trả cùng kết quả |
| Tra cứu theo request_key / external_id | Có | Bắt buộc trước khi gửi lại sau timeout (Unknown) |
| Webhook có xác thực | Nên có | Xác thực chữ ký + timestamp + merchant account; inbox trước ACK; chống trùng event_id |
| Trạng thái chỉ tiến | Có | Sự kiện đến muộn/sai thứ tự không làm lùi trạng thái; khi nguồn không có aggregate_version tin cậy → truy vấn trạng thái hiện tại |
| Secret | Có | Chỉ lưu tên tham chiếu kho bí mật (`integrations.secret_ref`); không log, không đưa vào prompt/client |

## Từng kết nối

| kind | Hướng | Đối tượng app | Thao tác (mô phỏng) | Trạng thái nguồn → trạng thái app |
|---|---|---|---|---|
| crm | vào | crm_opportunities (snapshot báo giá có version, hash) → orders | OpportunityWon → `POST /orders/from-opportunity` (khoá tenant + source_system + opportunity_id + won_occurrence_id) | quote accepted → cho tạo đơn; pending_approval/expired → chặn |
| crm | ra | crm_payment_snapshots | Snapshot có aggregate_version (OrderConfirmed, OrderAdjusted, PaymentBalanceChanged, RefundConfirmed); KHÔNG cộng delta lặp | — |
| bank (`bank_demo`) | vào | provider_transactions → receipts (`lib/ingest.ts`) | webhook `transaction.succeeded|pending|failed`; nhập sao kê CSV; `query_transaction` | pending → Receipt chờ kiểm tra; succeeded + bằng chứng tin cậy → Receipt đã xác nhận |
| bank | ra | refund_requests | `refund` (request_key = provider_request_key) | ok → succeeded; timeout → unknown (tra cứu trước khi thử lại); error → failed |
| gateway (`gateway_demo`) | vào | provider_transactions (fee), payouts | webhook giao dịch; báo cáo payout | khách trả gross → Receipt gross; phí ghi riêng; payout net đối soát lớp 2 |
| esign (`esign_sandbox`) | ra/vào | signature_envelopes, envelope_signers, signature_evidence, signature_events | `create_envelope`, tra cứu; webhook `signer.signed|signer.declined|envelope.completed|envelope.expired` | completed + đủ người ký + hash khớp → Ký đủ; thiếu người ký → giữ; hash lệch → cách ly; envelope đã thu hồi → lưu, không khôi phục |
| invoice (`invoice_sandbox`) | ra/vào | invoice_requests → invoice_documents | `issue`, tra cứu; webhook `invoice.issued|invoice.failed` | ok → issued (chỉ trạng thái từ nguồn mới là chính thức); timeout → unknown |
| lms / operations (`lms_sandbox`) | ra/vào | fulfillment_requests | `fulfill`, tra cứu; webhook `fulfillment.accepted|completed|failed` | gửi thành công ≠ cấp quyền thành công; accepted cần external_id + accepted_at |
| accounting | vào | (chưa có bảng) | — | Doanh thu kế toán hiển thị "Chưa kết nối" |
| workspace, people | vào/ra | notifications, members | — | Hiện dùng thông báo và danh sách thành viên trong app |

## Merchant account → doanh nghiệp

Bảng hệ thống `provider_accounts (provider, merchant_account) → tenant_id, legal_entity_id, receiving_account_id`. Webhook không khớp merchant account → từ chối (422), ghi inbox `rejected`.

## Chế độ mô phỏng để kiểm thử

`POST /api/v1/integrations/:kind/simulate {operation, mode}` (quản trị kết nối, chỉ demo): `timeout_after_commit` (bên ngoài đã làm nhưng mất phản hồi), `timeout_before_commit` (bên ngoài chưa làm), `error`; thêm hậu tố `_always` để giữ chế độ. Dùng cho AC09, AC29, AC31, AC33.

## Định dạng webhook mô phỏng

```
POST /api/v1/webhooks/{bank_demo|gateway_demo|esign_sandbox|invoice_sandbox|lms_sandbox|crm}
x-taki-signature: t=<unix giây>,v1=<hex HMAC-SHA256 của "<t>.<raw body>">
{ "id": "evt_...", "type": "transaction.succeeded", "merchant_account": "BANK-DEMO-TAKI", "data": { ... } }
```
Đây không phải định dạng của bất kỳ nhà cung cấp thật nào. Tham chiếu thiết kế (không phải lựa chọn nhà cung cấp): tài liệu webhook của Stripe nêu khả năng giao sự kiện trùng và không theo thứ tự (đặc tả mục 24).
