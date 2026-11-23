# Sự kiện tích hợp (schema event)

Đặc tả mục 15. Sự kiện ghi vào `outbox_events` trong CÙNG transaction với thay đổi nghiệp vụ và audit (transactional outbox), rồi bộ phát (`packages/runtime/src/outbox.ts`) gửi tới consumer.

## Envelope

| Trường | Ý nghĩa |
|---|---|
| `id` (event_id) | Định danh duy nhất của sự kiện (dedup ở inbox) |
| `tenant_id` | Doanh nghiệp (RLS) |
| `legal_entity_id` | Pháp nhân (có thể null với đối tượng cấp doanh nghiệp) |
| `aggregate_type`, `aggregate_id` | Thực thể (entity_id bất biến, không phải mã hiển thị) |
| `aggregate_version` | Phiên bản thực thể sau thay đổi. Consumer nhận snapshot so sánh version, KHÔNG cộng delta lặp |
| `type` | Tên sự kiện (bảng dưới) |
| `schema_version` | Phiên bản cấu trúc payload (hiện 1) |
| `occurred_at` | Thời điểm UTC ghi sự kiện (không dùng đơn độc để quyết định thứ tự) |
| `correlation_id` | trace_id của request gây ra |
| `actor_ref` | Thành viên hoặc `system:*` |
| `payload` | Tối thiểu: id, phiên bản, số tiền dạng chuỗi decimal; KHÔNG chứa số tài khoản, token, nội dung hợp đồng |

Giao nhận: consumer ghi `inbox_receipts (event_id, consumer)` trong cùng transaction xử lý → cùng sự kiện đến hai lần chỉ một tác dụng. Lỗi consumer → retry có backoff (15 giây × 2^n, tối đa 1 giờ), quá 6 lần → `dead_at` + `dead_letters`, hiển thị ở M32 có nút phát lại (kiểm tra quyền + idempotency).

## Sự kiện cốt lõi theo đặc tả

| Sự kiện | Phát khi | Payload chính |
|---|---|---|
| `OrderConfirmed` | Đơn được xác nhận (snapshot bất biến + hash) | order_id, code, version, total, currency, content_hash |
| `OrderAdjusted` | Điều chỉnh nghĩa vụ được duyệt (kèm lịch thu mới) | order_id, version, adjustment_id, delta, obligation, schedule_version_id, content_hash |
| `ContractSignatureCompleted` | Đủ người ký bắt buộc + hash tài liệu khớp | contract_id, version_id, version, content_hash, document_hash, envelope_id |
| `ContractEffective` | Pháp chế đặt hiệu lực (tách khỏi ký đủ) | contract_id, signed_version_id, effective_from |
| `ReceiptConfirmed` | Khoản thu xác nhận theo bằng chứng tin cậy | receipt_id, amount, currency, order_hint_id |
| `AllocationChanged` | Ghi/đảo/chuyển/hoàn phân bổ | allocation_id, receipt_id, order_id, entry_type, amount |
| `RefundConfirmed` | Nhà cung cấp xác nhận hoàn thành công | refund_id, code, amount, receipt_id, order_id, external_refund_id |
| `PaymentBalanceChanged` | Số dư nghĩa vụ của đơn thay đổi | order_id, version, obligation, net_allocated, receivable, credit, payment_status |
| `FulfillmentEligible` | Đơn vừa đạt đủ cổng bàn giao | order_id, gates |

## Sự kiện khác đang phát

Đơn: OrderCreated, OrderDraftUpdated, OrderSubmitted, OrderReturnedToDraft, OrderCancelled, OrderAdjustmentRequested.
Hợp đồng: ContractCreated, ContractVersionCreated, ContractVersionSubmitted, ContractVersionApproved, ContractAmendmentCreated, SignatureEnvelopeSent, SignatureEnvelopeVoided, TemplateVersionSubmitted, TemplateVersionApproved.
Thu tiền: PaymentScheduleProposed, PaymentScheduleActivated, PaymentRequestIssued, PaymentRequestRevoked, PaymentRequestSuperseded, PaymentRequestFulfilled, ReceiptRecorded, ReceiptRejected, ReceiptReversed, ReceivingAccountProposed, ReceivingAccountVerified, ReceivingAccountChanged, PaymentNoticeReceived.
Đối soát, công nợ, hoàn: StatementImported, ReconciliationBatchCreated, ReconciliationApproved, ReconciliationClosed, ReconciliationReopened, PaymentReminderApproved, PaymentReminderSent, RefundRequested, RefundApproved, RefundCancelled, DisputeOpened, DisputeStatusChanged, DisputeHoldsChanged.
Chứng từ, bàn giao: InvoiceRequested, InvoiceIssued, FulfillmentCompleted, FulfillmentFailed.
Kiểm soát: ApprovalRequested, ApprovalDecided, PolicySetActivated, PeriodClosed, PeriodReopened.

## Consumer nội bộ

| Consumer | Nghe | Tác dụng |
|---|---|---|
| `g3.payment_requests_on_order_adjusted` | OrderAdjusted | Đối chiếu yêu cầu thu đang hiệu lực với lịch mới: đã trả → Đã thanh toán; hết nợ → thu hồi; nợ ít hơn → thay bằng yêu cầu phần còn lại; đúng số → giữ nguyên tham chiếu |
| `g5.fulfillment_ready` | PaymentBalanceChanged, AllocationChanged, ContractSignatureCompleted, ContractEffective | Khi đơn vừa đủ cổng: tạo việc "Sẵn sàng bàn giao" cho vận hành (dedupe) + FulfillmentEligible |
| `g6.crm_payment_snapshot` | OrderConfirmed, OrderAdjusted, PaymentBalanceChanged, RefundConfirmed | Ghi `crm_payment_snapshots` CHỈ khi aggregate_version mới hơn (CRM nhận snapshot, không cộng delta lặp) |

Webhook vào (ngân hàng, cổng thu, ký, hoá đơn, LMS) đi qua `webhook_inbox` (lưu trước ACK, chống trùng `provider + event_id`), xử lý bằng job `integration:webhook`; xem `docs/CONNECTORS.md`.
