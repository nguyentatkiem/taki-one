# Mô hình dữ liệu và hợp đồng triển khai

## 1 Quy ước dữ liệu

Mọi entity nghiệp vụ có id opaque, tenant_id, created_at, updated_at và version. Các entity bất biến như audit event có occurred_at thay cho cập nhật. Timestamps là timestamptz UTC; money là bigint minor units và currency ISO. Numeric ratios là decimal, không lưu chuỗi phần trăm. Enum được version hóa. Mọi khóa ngoại phải bảo toàn tenant. Ví dụ schema là thiết kế nội bộ, không sao chép trực tiếp payload nền tảng.

## 2 Danh mục entity

| Entity | Trường riêng bắt buộc | Quan hệ và ràng buộc |
|---|---|---|
| tenants | name, timezone, currency, status | Một biên dữ liệu; status active/suspended/closed |
| memberships | user_id, role_id, scope_json, status | Unique tenant và user; thu hồi làm session quyền hết hiệu lực |
| brands | name, owner_id, parent_brand_id | Không cho cây có chu trình |
| products | brand_id, sku, name, price_minor, currency, capacity | Unique tenant và sku; price không âm |
| product_versions | product_id, effective_at, values, verified_by | Version giá và claim bất biến sau duyệt |
| offers | product_id, start_at, end_at, conditions, status | end_at lớn hơn start_at; không phát hành ưu đãi hết hạn |
| documents | storage_key, mime, checksum, state, source_uri | Checksum để phát hiện trùng; quyền theo tenant |
| knowledge_claims | document_id, source_span, subject, value, valid_from, valid_until, verification | Mỗi claim phải có provenance |
| knowledge_conflicts | claim_ids, impact_scope, state, resolution | Resolution lưu người, nguồn và lý do |
| goal_plans | name, period_start, period_end, state, approved_version | Không có hai plan active xung đột cùng scope mà không có ưu tiên |
| goal_metrics | plan_id, metric_key, target, source_id, basis, priority | Metric định nghĩa trước; source bắt buộc cho active |
| connections | provider, secret_ref, status, granted_scopes, revoked_at | Secret chỉ là reference; không trả ra frontend |
| ad_accounts | connection_id, external_id, provider, currency, timezone | Unique provider và external_id theo quy tắc ownership |
| capability_snapshots | account_id, api_version, capabilities, checked_at, expires_at | Capability unknown không được ghi |
| ad_entities | account_id, external_id, parent_id, entity_type, config, config_hash | Unique account và external_id và type |
| metric_facts | entity_id, metric_key, date, value, dimensions, attribution, time_basis, snapshot_id | Unique natural key đã chuẩn hóa; dùng upsert |
| sync_jobs | source_id, window, cursor, watermark, state, accepted, rejected | Mỗi checkpoint có thể retry độc lập |
| quality_findings | source_id, check_type, severity, evidence, state | Liên kết các decision bị chặn |
| leads | crm_id, source_event_id, status, qualified_at, source_metadata | Dedup theo nguồn; không theo tên |
| customers | crm_id, first_valid_order_at, identity_ref | PII lưu vùng riêng theo quyền |
| orders | external_id, customer_id, gross, discount, refunded, net, currency, state | Unique nguồn và external_id; doanh thu net không tính trùng |
| attribution_assignments | order_id, touchpoint_id, model_version, weight, amount | Tổng weight mỗi order/model không quá 1 |
| conversion_outbox | event_id, target, payload_hash, consent_ref, state, receipt | Unique event_id và target; retry không nhân đôi |
| alerts | fingerprint, severity, entity_id, state, assignee, first_seen, last_seen | Gộp theo fingerprint và window |
| recommendations | kind, target_id, before, after, evidence_snapshot, policy_version, expires_at, state | Cần hash before và payload approval |
| approvals | proposal_id, payload_hash, actor_id, decision, reason, expires_at | Không reuse sau payload thay đổi |
| action_plans | proposal_id, actor_id, policy_id, idempotency_key, state | Unique tenant và idempotency_key |
| action_operations | plan_id, target_id, request_hash, provider_receipt, state, verified_at | Không mark verified chỉ từ HTTP 200 |
| budget_envelopes | scope, period, ceiling, reserved, committed_forecast, safety_buffer | Đồng bộ bằng lock và transaction; mọi số cùng currency |
| budget_reservations | envelope_id, action_id, amount, lease_until, state | Unique action; release hoặc reconcile theo kết quả |
| automation_policies | version, scope, allowed_actions, autonomy, limits, approved_by | Không tự sửa bởi agent |
| automation_rules | policy_id, condition_dsl, action_template, cooldown, state | DSL typed, allowlist operators |
| allocation_scenarios | plan_id, vector, constraints, assumptions, forecast_interval, state | Tổng phân bổ trong envelope; từng kênh min/max |
| creatives | product_id, current_version, status, tags | Mỗi version có quyền tài sản và claim refs |
| creative_versions | creative_id, content, asset_ids, claims, approval_hash | Duyệt phiên bản, không duyệt entity vô thời hạn |
| assets | storage_key, mime, dimensions, duration, checksum, license_scope, expires_at | Không publish khi quyền hết hạn |
| campaign_drafts | account_id, goal_id, step, config, validation, status | Publish qua action plan, không ghi trực tiếp |
| experiments | hypothesis, primary_metric, guardrails, design, stopping_rule, state | Lock scope để tránh optimizer can thiệp |
| learning_records | action_id, before_snapshot, after_snapshot, outcome, confounders, evaluation_at | Bài học giữ phạm vi và maturity |
| lessons | record_ids, statement, scope, state, reviewer | Candidate trước khi active |
| ai_runs | task_type, model_id, prompt_version, tool_calls, source_refs, cost, state | Không lưu chain of thought hay token bí mật |
| report_jobs | scope, format, snapshot_id, requester_id, state, storage_key | URL tải có thời hạn và kiểm tra quyền |
| audit_events | actor, action, object, before_hash, after_hash, correlation_id, occurred_at | Append-only; chống sửa từ UI |
| outbox_events | topic, aggregate_id, payload_version, payload, published_at | Ghi cùng transaction với nghiệp vụ |

## 3 Index và lưu trữ

Index chính theo tenant_id + scope + ngày cho báo cáo; tenant_id + state + created_at cho hàng đợi UI; unique constraint cho idempotency và natural keys. Metric facts partition theo tháng khi quy mô cần; không partition mọi bảng từ đầu. Raw data có retention riêng, không để dữ liệu khách hàng vô thời hạn vì tiện debug. Các trường lookup bí mật dùng reference hoặc hash phù hợp, không index plaintext nhạy cảm không cần thiết.

## 4 Ví dụ request tạo đề xuất

```json
{
  "kind": "UPDATE_DAILY_BUDGET",
  "target_id": "demo_account_01_campaign_01",
  "before": {"daily_budget_minor": 2000000, "currency": "VND"},
  "after": {"daily_budget_minor": 2200000, "currency": "VND"},
  "expected_config_version": 17,
  "evidence_snapshot_id": "demo_snapshot_2211",
  "policy_version": 4,
  "reason": "Chi phí lead đạt dưới ngưỡng kế hoạch trong kỳ dữ liệu đã trưởng thành",
  "evaluation_after_hours": 72
}
```

ID ở ví dụ chỉ là fixture, production dùng ID opaque từ backend. Server tính lại delta và validate, không tin expected impact từ frontend. 72 giờ là cấu hình minh họa, phải đổi theo conversion lag thực tế.

## 5 Ví dụ response tác vụ

```json
{
  "data": {
    "operation_id": "demo_operation_001",
    "state": "QUEUED",
    "approval_required": false,
    "next_step": "REVALIDATE_AND_EXECUTE"
  },
  "meta": {
    "request_id": "demo_request_001",
    "snapshot_id": "demo_snapshot_2211",
    "partial": false
  }
}
```

QUEUED không được render thành Đã áp dụng. Frontend subscribe operation progress, chỉ hiện thành công cuối cùng khi state VERIFIED. Nếu provider review đang chờ, ghi Đã tạo và đang chờ nền tảng xét duyệt.

## 6 Mã lỗi nội bộ

| Code | HTTP | UI và xử lý |
|---|---|---|
| TENANT_FORBIDDEN | 403 | Không đủ quyền; không lộ dữ liệu tenant khác |
| CAPABILITY_UNAVAILABLE | 422 | Hiện khả năng thiếu và đường dẫn kiểm tra quyền |
| STALE_CONFIGURATION | 409 | Nạp lại before/after và yêu cầu duyệt mới |
| APPROVAL_EXPIRED | 409 | Tạo quyết định mới; không tự gia hạn |
| BUDGET_GUARD_REJECTED | 422 | Hiện giới hạn và phần ngân sách khả dụng |
| DATA_NOT_READY | 422 | Chỉ rõ nguồn trễ và quyết định bị chặn |
| EXPERIMENT_LOCKED | 409 | Mở experiment; emergency override cần lý do |
| IDEMPOTENCY_CONFLICT | 409 | Cùng key khác body; không gửi lại mù |
| PROVIDER_RATE_LIMITED | 503 | Retry theo lịch; UI không spam nút |
| PROVIDER_OUTCOME_UNKNOWN | 202 | Đang đối soát, tạm khóa thao tác trùng |
| PARTIAL_EXECUTION | 202 | Hiện từng thao tác thành công và thất bại |
| EMERGENCY_FREEZE | 409 | Automation đang dừng, chỉ người có quyền được mở lại |

## 7 Sự kiện hệ thống

Các event domain gồm connection.revoked; sync.completed; data_quality.failed; goal_plan.activated; recommendation.created; approval.granted; action.queued; action.submitted; action.verified; action.unknown; budget.reserved; budget.released; experiment.completed; lesson.validated; emergency.freeze_enabled. Event envelope có tenant_id, event_id, occurred_at, schema_version, aggregate_id, correlation_id và payload. Consumer lưu processed event_id để chống xử lý lặp.

## 8 Bộ dữ liệu kiểm thử tối thiểu

Tạo hai tenant cách ly; mỗi tenant có hai brand; tenant demo có chín account, ba mỗi nền tảng. Có account read-only, token expired, campaign unsupported và conversion delayed. Tạo campaign đang học, creative chưa duyệt, offer hết hạn, một đơn bị hai nền tảng tự nhận công, một refund đến muộn, một action timeout nhưng đã thành công upstream, một batch partial và hai lệnh tranh cùng budget envelope.

Tất cả tên, tài khoản, số điện thoại và email fixture là giả; email dùng example.com. Demo adapter trả sự kiện có thể tái tạo, không gọi mạng. Live adapter phải được chọn tường minh bằng cấu hình môi trường và capability gate, không tự bật sau khi thêm một token.

