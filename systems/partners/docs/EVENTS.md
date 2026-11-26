# Sự kiện App 10

Envelope (api_contract `SourceEvent`, đặc tả mục 13): `event_id, tenant_id, aggregate_id, aggregate_version, occurred_at, schema_version, correlation_id, event_type, payload`. Tên sự kiện là hợp đồng ĐỀ XUẤT, cần ánh xạ với hệ thống thực tế trước production.

## Nhận vào

| Nguồn | Sự kiện | Đường vào | Xử lý |
|---|---|---|---|
| App 05 | OrderConfirmed | `POST /api/v1/source-events` (chữ ký producer) | `lib/engine.ts`: snapshot dòng, ghim policy hiệu lực tại order_confirmed_at, gom bằng chứng, `decideAttribution`, ghi `attribution_decisions` revision 1 |
| App 05 | ReceiptReconciled | như trên | phân bổ thu theo dòng (unique event + dòng); thiếu phân bổ → `pending_data`; `recomputeLine` ghi delta |
| App 05 | LineAllocationChanged | như trên | bổ sung phân bổ cho dòng chờ dữ liệu, đóng ngoại lệ `pending_allocation`, tính lại |
| App 05 | RefundConfirmed | như trên | phân bổ hoàn theo dòng; đảo theo target mới; chạm khoản đã giữ cho lệnh chi → ngoại lệ; đã chi → Recover |
| App 05 | PayoutStatusChanged | `POST /api/v1/webhooks/app05` (chữ ký + timestamp ±5 phút) | nhóm G5: kiểm source_version, Succeeded → Settle, Failed chắc chắn → Unreserve, cũ → bỏ qua có ghi nhận |
| CRM | LeadAccepted, LeadRejected, CustomerMerged | `POST /api/v1/source-events` (producer `crm`) | chưa có bộ xử lý trong bản này (inbox ghi `rejected: chưa ánh xạ`); demo cập nhật lead qua API nội bộ |

Bảo đảm: inbox unique `(tenant, event_id)` lưu TRƯỚC khi xử lý; cùng event_id khác nội dung → 409; sự kiện đơn có thứ tự theo `aggregate_version` (đến sớm → `waiting_predecessor`, xử lý chuỗi khi predecessor tới; version cũ → `duplicate`); mọi bút toán dùng event_id làm business key nên replay không tạo tiền trùng. Xem/xử lý lại: `GET /api/v1/source-events/inbox`, `POST /api/v1/source-events/:id/replay` (quyền admin.ops/source.ingest). Demo: `POST /api/v1/sandbox/source-events`.

## Phát ra (outbox cùng transaction nghiệp vụ)

PartnerActivated, AttributionLocked, CommissionPosted, StatementFinalized, DisputeOpened, PayoutRequested (+ SourceEventProcessed và các loại nhóm bổ sung, xem `docs/notes/gN.md`). Payload tối thiểu: id, version, không số tài khoản, không PII.
