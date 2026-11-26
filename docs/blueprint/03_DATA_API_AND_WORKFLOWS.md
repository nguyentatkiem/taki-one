# TAKI ONE — Dữ liệu, API và quy tắc nghiệp vụ

Đây là hợp đồng mục tiêu vNext, chưa phải API của 9 repo nguồn. `schema/openapi.yaml` hiện tại mô tả gateway nền; không thay ngầm schema hiện hành. Tất cả ví dụ dưới đây dùng định danh giả.

## 1. Quy ước chung

ID canonical là UUID do server cấp; source ID là opaque string, không ép kiểu số. `tenant_id` bắt buộc ở mọi thực thể nghiệp vụ, FK ghép tenant để ngăn tham chiếu chéo. Instants RFC3339 UTC; local dates dạng YYYY-MM-DD và timezone IANA khi lịch nghiệp vụ cần. Tiền dùng integer minor units dạng chuỗi trong JSON để tránh overflow JavaScript, ví dụ `{ "amountMinor":"12000000", "currency":"VND", "scale":0 }`; không dùng float cho ledger. Adapter phải biết currency exponent; không mặc định mọi currency có2chữ số. Số liệu khác dùng decimal string khi cần độ chính xác.

Nullable có nghĩa chưa biết/không áp dụng; không đồng nghĩa0. Enum nguồn chưa biết phải map `unknown` kèm raw status đã sanitize, không ép về succeeded. `version` tăng đơn điệu trên aggregate canonical; source version được lưu riêng. Text trim/normalize theo field, length caps và allowlist enum; email/phone không dùng làm primary key. URL nội dung kiểm tra scheme và quyền; file qua scanning/size/MIME policy, không tin extension.

## 2. Canonical entity dictionary

Các trường ngoài PK/FK chung cần constraints, indexes và migrations. Owner “projection” nghĩa bản sao đọc; mutation đi qua source owner.

| Entity | Trường quan trọng | Ràng buộc / owner |
|---|---|---|
| tenant | id, slug, display_name, timezone, base_currency, status | slug unique; không cho đổi timezone làm viết lại lịch sử |
| user | id, identity_issuer, identity_subject, display_name | unique issuer+subject; không lưu password nếu IdP quản lý |
| membership | tenant_id, user_id, status, policy_version | unique tenant+user; revoked → deny ngay |
| role_binding | tenant_id, user_id/group_id, role_id, scope_type, scope_id, expires_at | grants có expiry; không tự cấp scope vượt admin |
| organization_unit | tenant_id, id, parent_id, name, manager_employee_id | cây không cycle; FK cùng tenant |
| external_identity | tenant_id, source, entity_type, external_id, canonical_id, mapping_version, reviewed_by | unique tenant+source+type+external_id; audit merge/unmerge |
| source_connection | tenant_id, source, environment, secret_ref, base_url, capabilities, status, last_verified_at | không trả secret_ref/value cho browser; trạng thái xác minh có bằng chứng |
| customer | tenant_id, id, display_name, owner_id, team_id, lifecycle, pii_policy | CRM projection; tax/email/phone field ACL riêng |
| opportunity | tenant_id, id, customer_id, stage, amount, probability, close_date, owner_id, version | stage enum theo source; probability0..1; closed reason required |
| order | tenant_id, id, customer_id, status, subtotal, discounts, tax, total, currency, source_version | Order OS; amount conservation theo accounting policy |
| contract | tenant_id, id, order_id, document_version, status, effective_date, approver_policy_id | signature status lấy từ hệ thống có thẩm quyền |
| receivable | tenant_id, id, order_id, invoice_ref, due_date, due_amount, settled_amount, currency | settled không bao gồm pending; aging theo local business date |
| payment | tenant_id, id, provider, provider_tx_id, state, amount, currency, settled_at | unique tenant+provider+tx_id; chỉ settled mới tính thu tiền |
| payment_allocation | tenant_id, id, payment_id, receivable_id, amount, state, version | tổng allocation không vượt phần khả dụng; transaction lock khi ghi |
| reconciliation | tenant_id, id, payment_id, proposed_allocations, discrepancy, evidence, state, version | reviewer tách creator; không phải lệnh bank transfer |
| partner | tenant_id, id, partner_type, status, tax_profile_ref, owner_id | Affiliate projection; payment destination là sensitive ref |
| attribution | tenant_id, id, customer/order_id, partner_id, channel, window, rule_version, evidence_ref | rule version bất biến theo settlement, dispute có workflow |
| commission_entry | tenant_id, id, partner_id, order_id, event_ref, rule_version, signed_amount, currency, entry_type, reversal_of | append-only; unique event+rule+beneficiary; reversal không sửa entry cũ |
| employee | tenant_id, id, unit_id, manager_id, user_id, employment_status, joined_on | People projection; salary/identity docs tách scope |
| attendance | tenant_id, employee_id, work_date, policy_version, scheduled_minutes, approved_minutes | không suy ra năng suất từ số tin nhắn; correction audited |
| leave_request | tenant_id, id, employee_id, from_date, to_date, type, state, version | range hợp lệ; policy ngày nghỉ và overlap kiểm tra nguồn |
| payroll_review | tenant_id, id, period, payroll_source_version, checksum, state, reviewer_id | chỉ review; không tự tính tuân thủ khi chưa có payroll spec |
| task | tenant_id, id, project_id, title, assignee_id, due_at, status, priority, entity_refs, version | Workspace source; task ACL không tự cấp quyền entity được link |
| conversation/message | tenant_id, channel_id, id, author_id, body, created_at, attachment_refs | channel ACL kiểm tra khi đọc/search/quote; retention policy |
| document | tenant_id, id, title, classification, owner_id, acl_version, active_version_id | Knowledge source; draft không public tự động |
| document_version | tenant_id, document_id, id, content_hash, state, reviewed_by, published_at, citations | immutable sau publish; sửa → version mới; ACL áp dụng mọi version |
| campaign_metric | tenant_id, source_account, campaign_id, period_start/end, timezone, currency, spend, leads, attributed_revenue, attribution_model | key gồm window/model; không cộng chéo attribution không tương thích |
| keyword_snapshot | tenant_id, keyword_id, provider, country, device, observed_at, volume, rank, landing_url | volume estimate có provider/date; rank missing khác0 |
| content_item | tenant_id, id, cluster_id, brief_version, state, reviewer_id, publish_ref | publish confirmed bằng provider/source event |
| video_project | tenant_id, id, script_version, asset_versions, aspect_ratio, render_job_id, state | approval gắn asset hash; thay asset → review lại |
| publishing_job | tenant_id, id, provider, channel_ref, content_version, scheduled_at, timezone, state, provider_post_id | scheduled≠published; unknown cần reconcile |
| approval_request | tenant_id, id, resource_type/id, proposed_change_hash, policy_version, requester_id, state, version, expires_at | immutable payload sau submit; sửa tạo version/request mới |
| approval_decision | tenant_id, id, request_id, actor_id, decision, reason, expected_version, decided_at | unique theo policy bước; không self-approval nếu policy cấm |
| command | tenant_id, id, actor_id, type, payload_hash, idempotency_key, state, source_result_ref | unique tenant+actor+operation+key; same key different payload→409 |
| event_inbox/outbox | tenant_id, event_id, source, aggregate_id, aggregate_version, payload_hash, status, attempts, next_attempt_at | unique source+event_id; scope replay; delivery at-least-once |
| sync_cursor | tenant_id, source, entity_type, cursor, watermark, mapping_version, checkpoint_at | không advance checkpoint trước transaction commit |
| agent_run | tenant_id, id, actor_id, agent_version, status, budget_reservation_id, trace_id, started/ended_at | tool scopes pinned + recheck before mutation |
| agent_step | tenant_id, run_id, id, tool_name/version, input_hash, redacted_result, status, latency, usage, citations | không lưu hidden reasoning, tokens/secret; content retention |
| ai_budget_ledger | tenant_id, id, period, currency, reserved, actual, limit, version | atomic reserve; ledger adjustments append-only |
| audit_event | tenant_id, id, actor/service, action, resource_ref, before_hash, after_hash, reason, trace_id, occurred_at | append-only access, retention/admin deletion policy tách |
| notification | tenant_id, id, recipient_id, event_id, category, read_at, delivery_state | unique recipient+event+channel; no sensitive body in push |

### Quan hệ có ảnh hưởng tính đúng đắn

Customer1–n opportunities/orders; order1–n receivables; paymentn–n receivables qua allocations; partner1–n commission entries; usern–n tenants qua membership; employee và user liên kết tùy chọn; document1–n immutable versions; approval1–n decisions; command1–n execution attempts nhưng chỉ một logical effect. Tất cả FK nghiệp vụ cùng tenant. Không cascade-delete ledger/audit khi xóa hồ sơ; dùng tombstone/redaction theo policy retention được duyệt.

## 3. Từ điển chỉ số

Mỗi metric cần `metricId`, definitionVersion, value, unit, period, timezone, currency, dimensions, sourceRefs, generatedAt, sourceAsOf, completeness, reconciliationStatus. Dashboard không tổng hợp metric khác definitionVersion/currency khi chưa có conversion policy.

| Chỉ số | Công thức mục tiêu | Phạm vi và nguồn |
|---|---|---|
| Doanh thu thuần | recognized gross − discounts − recognized returns, VAT theo policy | Order/accounting source; recognition date, không ngày tạo đơn |
| Tiền đã thu | Σ settled payments − settled refunds trong kỳ | Payment settlement; không cộng pending/failed |
| Công nợ còn lại | Σ due amount − settled allocations − approved credits tại as-of | Receivable snapshot; không lấy doanh thu trừ tiền thu khác kỳ |
| Công nợ quá hạn | outstanding >0 và due_date < as-of local date | Chia bucket không chồng lấn1–30,31–60,61–90,>90 |
| Biên lợi nhuận đóng góp | (net revenue − eligible variable costs) / net revenue | Cần đủ cost; thiếu→unavailable, không dùng ROAS thay thế |
| Lead hợp lệ | Count distinct canonical lead theo qualification rule | CRM; loại duplicate/spam, version rule |
| Conversion rate | qualified converted leads / eligible qualified leads trong cohort | Cùng cohort/window; denominator0→null, không0% |
| Pipeline weighted | Σ opportunity amount × probability | CRM active stages; loại closed lost; currency riêng |
| CPL | Ad spend / attributed eligible leads | Cùng platform window; zero leads→null + explanation |
| ROAS | Attributed revenue / ad spend | Không phải lợi nhuận; nguồn/model/window rõ; spend0→null |
| CAC | Eligible acquisition costs / acquired customers trong cohort | Cost policy approved; không dùng toàn bộ lead làm customer |
| Hoa hồng khả dụng | Σ eligible accrual + reversal adjustments − locked payouts | Rule version, refund/hold/dispute; không sửa lịch sử |
| Công việc đúng hạn | completed_on_time / eligible completed tasks | Workspace; policy reopened task; không trung bình % nhóm không trọng số |
| Workload | Assigned capacity units / available capacity theo kỳ | Đơn vị giờ/point nhất quán; không suy ra từ chat activity |
| Attendance rate | approved attendance minutes / scheduled minutes | People policy, nghỉ phép và lễ theo quy định nguồn |
| SEO Top10 | Count keyword snapshots rank1..10 trong country/device/time | Missing rank excluded và coverage hiển thị |
| Video publish success | confirmed published jobs / eligible attempted publish jobs | Exclude draft; report pending/unknown separately |
| AI success | runs đạt rubric / completed evaluated runs | Tách kỹ thuật thành công và chất lượng nghiệp vụ |
| AI cost | Σ finalized provider usage cost + tool cost theo price snapshot | Reserved/estimated riêng, không coi pending bằng0 |
| Integration coverage | verified compatible connections / expected connections | Ban đầu0/9; không dựa repo có tên hoặc HTTP200 duy nhất |

Mỗi KPI click mở bảng bằng chứng, bao gồm rows counted/excluded và link nguồn được phép. Export ghi filter, timezone, currency, definitionVersion, as-of và nhãn stale/partial nếu có. Dòng dữ liệu nhạy cảm vẫn field-redacted. CSV chống formula injection với giá trị bắt đầu =,+,-,@ theo xuất dữ liệu an toàn đã chọn.

## 4. View API và query contract

Đề xuất base `/api/v1`; route prototype không là API có sẵn. Dùng OpenAPI/schema generated types trước implement.

| Method / path | Quyền / mục đích | Kết quả |
|---|---|---|
| GET /session | authenticated | actor, memberships, selected tenant, coarse UI capabilities |
| POST /session/tenant | valid membership + CSRF | rotate tenant context, invalidate tenant caches |
| GET /apps | apps.read | registry + launch URL allowlisted + source states |
| GET /views/{screenId} | screen capability + scope | typed view model + data/source metadata |
| GET /entities/{type}/{id} | record + field policy | canonical entity with source links/versions |
| GET /search | search.read + per-result ACL | cursor hits, safe snippets, category counts scoped |
| GET /approvals | approvals.read scope | pending/decided/expired paginated |
| POST /approval-requests | resource command permission | 201 draft/submitted request, ETag |
| POST /approvals/{id}/decisions | approve policy + If-Match + idempotency | 202 or200 decision result; execution status separate |
| POST /commands | typed command permission | 202 command ID, status URL |
| GET /commands/{id} | actor/resource policy | pending/running/succeeded/failed/unknown |
| POST /connections/{source}/verify | integrations.verify | 202 verification job, no secret returned |
| GET /sync/jobs | integrations.observe | cursor jobs + watermark + failures |
| POST /sync/jobs/{id}/replay | integrations.replay + reason + dry-run | scoped replay job, audit ref |
| POST /agent-runs | agent.run + knowledge/tool policy | 202 run ID + budget reservation |
| POST /agent-runs/{id}/cancel | run owner/authorized operator | cancel requested, final state async |
| GET /audit | audit.read scope | redacted immutable entries with cursor |
| POST /exports | resource.export | async export job, expiring authorized download |

Query common: `from`, `to` half-open [from,to), timezone, unitId, ownerId, status, search, cursor, limit(default25,max100), stable sort with tie-break ID. Invalid filters422 with field errors; unsupported sort422. Cursor opaque, bound tenant+query hash, signed/validated, no raw SQL. No unauthenticated arbitrary query JSON. Async export dataset can be snapshot token to keep consistency; file expires and requires auth at download.

```json
{
  "data": {"metrics": [], "rows": []},
  "meta": {
    "tenantId": "00000000-0000-4000-8000-000000000001",
    "dataMode": "live",
    "period": {"from":"2026-11-01T00:00:00+07:00","to":"2026-12-01T00:00:00+07:00"},
    "timezone": "Asia/Ho_Chi_Minh",
    "sources": [{"source":"crm","status":"not_configured","asOf":null,"completeness":"unknown"}],
    "generatedAt": "2026-11-25T08:00:00Z",
    "nextCursor": null,
    "requestId": "req-example"
  }
}
```

`dataMode:live` mô tả request vào môi trường thật nhưng nguồn có thể unavailable; UI không được hiểu là dữ liệu đã sẵn. Metric unavailable trả value null và reasonCode. Endpoint high-level có thể200partial nếu từng phần state rõ; core entity không có trả404 hoặc quyền404/403 theo policy chống enumeration, nhất quán. API lỗi dùng application/problem+json với type,title,status,code,requestId,fieldErrors; không trả stack/raw provider secrets.

### Mutation và concurrency

Client gửi `Idempotency-Key` đủ entropy và `If-Match` ETag/version. Lưu key scope tenant+actor+operation và payload hash; same key+same payload trả kết quả cũ, same key+different payload409. Key retention phải dài hơn retry window và nguồn financial uniqueness là lớp bảo vệ lâu dài. Missing precondition428; stale version412; business conflict409; validation422; throttled429; upstream unavailable503. Không dùng retry frontend để chữa validation/conflict.

```json
{
  "decision": "approve",
  "reason": "Đã đối chiếu chứng từ mẫu",
  "proposalHash": "sha256:example-only",
  "evidenceRefs": ["evidence-example-1"]
}
```

Server kiểm tra proposal hash, request expiry, policy version, actor eligible, separation-of-duties và resource current version. Transaction ghi decision + command + outbox cùng lúc; concurrent decisions phải chỉ có một outcome hợp lệ theo policy. Không dùng frontend disabled button làm chống trùng duy nhất.

## 5. Event contract và đồng bộ

Envelope đề xuất; chấp nhận theo schemaVersion và allowlist event types. Signature xác minh trên raw bytes trước parse, timestamp tolerance và replay detection; rotate keys có overlap được kiểm soát. Không log signature hoặc secret. Polling là fallback khi source không có webhooks; không ép nguồn hỗ trợ sự kiện chưa có.

```json
{
  "eventId":"evt-example-001",
  "schemaVersion":"1.0",
  "type":"payment.settled",
  "tenantId":"00000000-0000-4000-8000-000000000001",
  "source":"order-contract-payment",
  "aggregate":{"type":"payment","id":"source-payment-42","version":7},
  "occurredAt":"2026-11-25T08:00:00Z",
  "correlationId":"flow-example-42",
  "causationId":"cmd-example-41",
  "data":{"amountMinor":"12000000","currency":"VND","scale":0,"state":"settled"}
}
```

Ingest: verify auth/signature → validate source/tenant binding → schema → persist inbox(unique source+eventId) → ACK → worker transaction maps+updates projection+checkpoint+outbox. Delivery at-least-once; effects idempotent. Claim “exactly once” chỉ khi có proof phạm vi rõ, không mặc định message broker giải quyết tất cả. Event cũ không giảm aggregate version; gap version → reconcile source. Schema incompatible/tenant mismatch vào quarantine với alert; không tự mutate tenant để sửa.

Retry schedule có bounded attempts và jitter, tôn trọng rate limit. DLQ xem được sanitized error, attempt history, payload hash, mapping version. Replay phải có dry-run, tenant/source/entity/time bound, authorized actor, reason và idempotency; không replay toàn bộ system khi người dùng chọn một job. Replay không làm double payment/commission/email. Backfill kiểm tra high watermark trước live cutover; kiểm soát late events sau backfill.

## 6. State machines bắt buộc

| Aggregate | Luồng thông thường | Luồng lỗi / điều kiện |
|---|---|---|
| Approval | draft→submitted→pending→approved/rejected/expired/cancelled | submitted payload immutable; thay đổi phải resubmit; approved không là executed |
| Command | accepted→queued→running→succeeded | failed/unknown/cancel_requested; unknown phải reconcile trước retry |
| Payment | initiated→pending→settled | failed/cancelled; settled→refund_requested→partially_refunded/refunded theo source |
| Reconciliation | proposed→reviewing→approved→applied | rejected/conflict/unknown; applied chỉ khi source xác nhận allocation |
| Commission | accrual_pending→eligible→reviewed→locked→payout_pending→paid | hold/dispute/reversal; paid refund tạo adjustment, không rewind ledger |
| Document | draft→in_review→approved→published→archived | rejected→new draft; sửa published tạo version mới |
| Content/video | idea→script→production→review→approved→scheduled→published | failed/rejected/unknown; asset change invalidates approval |
| Agent run | queued→running→waiting_approval→running→completed | failed/cancelled/budget_exceeded; recheck scopes when resumed |
| Connection | not_configured→configured→verifying→connected | degraded/auth_failed/schema_failed/tenant_mismatch; expiry makes reverify |
| Sync job | queued→running→succeeded | retry_wait/failed/quarantined/cancelled; checkpoint atomic |

Allowed transitions nằm trong code domain/schema với tests; không cho client PATCH status tùy ý. Mỗi transition có actor, reason, expected version, timestamp và source result. Domain owner là authority khi shell/source bất đồng.

## 7. Ví dụ acceptance nghiệp vụ có số cụ thể

1. Payment settled12.000.000VND, receivable A còn7.000.000 và B còn6.000.000: đề xuất7m+6m phải bị từ chối vì vượt payment1m;5m+7m cũng bị từ chối vì vượt B1m.7m+5m được review rồi apply atomically. Hai reviewer concurrent không allocate gấp đôi.
2. Order100m eligible, rule10%, commission10m; refund20m theo cùng rule tạo reversal−2m nếu policy áp dụng proportional. Không sửa dòng10m. Tổng ledger8m trước payout; mọi amount có currency và event source.
3. Lead customer cùng email nhưng source IDs khác không merge auto. Nếu analyst merge, lưu evidence và mapping version, chạy dedup downstream có report, hỗ trợ unmerge kiểm soát.
4. Dashboard requests tenantA với entity ID của tenantB: trả deny/no enumeration; không lộ record, totals, filenames, snippets, caches, audit hay timing details có thể tránh được.
5. Ads source thiếu response một kênh: metric tổng incomplete, hiển thị các nguồn còn có với coverage, không thay missing bằng0 rồi báo ROAS toàn công ty.
6. Document published v3 được agent trích dẫn; sau khi ACL thu hồi, run resume phải deny nội dung/tool truy cập lại, cache/search không lộ đoạn trích. Lịch sử trace quyền hạn chế theo retention policy.
7. Approver mở request version4; source thay đổi thành5 trước click approve: trả412/conflict, hiển thị diff và bắt review lại; không tự giữ approval cũ áp vào payload mới.
8. Model call có reservation5.000 units, hai runs đồng thời budget còn7.000: chỉ một run reserve5.000 thành công; run còn lại chờ/deny theo policy. Không vượt hard cap do đọc số dư trước transaction.

## 8. Uploads, export, search và dữ liệu nhạy cảm

Uploads dùng signed URL ngắn hạn gắn tenant và object key server-generated, content length/type cap, scan state. File chưa scan không xuất bản/đưa vào AI. Download kiểm tra quyền tại thời điểm truy cập, không chỉ khi tạo link. Search index chứa tenant và ACL version, query prefilter; cập nhật ACL/xóa tài liệu phải invalidate có deadline. Export chạy dưới actor snapshot và recheck quyền trước download; không dùng service role rộng để xuất tất cả rồi lọc browser.

Secret chỉ ở secret store/environment phía server, .env không commit, không trả về UI kể cả trang IT. Logs/trace/evidence redact token, card, tài khoản nhận tiền, salary và PII tùy classification. Session token không đưa vào localStorage. Prototype hiện tại lưu nháp synthetic cục bộ, không dùng làm cách lưu dữ liệu production.
