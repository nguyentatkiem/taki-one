# MÔ HÌNH DỮ LIỆU, API VÀ TRẠNG THÁI

Các endpoint dưới đây là API NỘI BỘ cần xây, không phải khẳng định API của Google/CMS. Production adapter phải tra tài liệu chính thức, xác minh scope và chạy contract tests. Bản OpenAPI đi kèm là hợp đồng khởi đầu, không đại diện backend đã triển khai.

## 1. Quy ước dữ liệu và tính nhất quán

ID dùng UUID/ULID opaque; mọi entity nghiệp vụ có tenant_id, id, created_at, updated_at, version. Dùng UTC timestamp, giữ thêm timezone/period của nguồn. Money dùng số nguyên đơn vị nhỏ nhất hoặc decimal có currency; không float để tính tiền. Count là số nguyên không âm, rate có mẫu số và null khi chưa xác định. JSONB chỉ dành cho payload biến thiên, không thay thế các cột scope, trạng thái, khóa và chỉ số thường truy vấn.

Tenant context đặt trong transaction từ session đã xác thực; bật PostgreSQL RLS và FORCE RLS cho bảng nghiệp vụ phù hợp. Runtime database role không BYPASSRLS, không dùng owner role để phục vụ HTTP. Worker cần scope tenant rõ cho từng transaction. Foreign keys liên quan dùng cặp tenant_id/id hoặc kiểm tra tương đương. Các export, search index và object storage cũng phải enforce scope.

Write dùng optimistic concurrency qua expected_version/If-Match. Không hỗ trợ last-write-wins cho brief, content, knowledge hoặc policy. Request ghi có Idempotency-Key; cùng key khác payload trả conflict. Idempotency scope gồm tenant, actor/service, operation và target. Thời hạn lưu phải dài hơn cửa sổ retry; action đã gửi upstream có lịch sử riêng để tránh gửi trùng sau khi key hết hạn.

## 2. Danh mục entity cốt lõi

| Nhóm | Entity | Trường/quan hệ quan trọng |
|---|---|---|
| Identity | tenant, user, membership | role, status, session_version; membership scope theo project |
| Project | project, site, site_locale | verified_domain, CMS, timezone, locale, industry, URL policy version |
| Permissions | role_binding, automation_policy | action allowlist, path allowlist, approvers, limits, expiry |
| Connections | connection, capability_check | provider, secret_ref, scope, account/property, checked_at, status |
| Ingestion | sync_job, source_partition, raw_object | watermark, request_hash, row_count, checksum, completeness |
| Metrics | metric_definition, metric_fact, metric_snapshot | grain, dimensions, source, period, definition_version, evidence hash |
| Business | goal, goal_revision, capacity_plan | baseline, target, assumptions, dependencies, reviewed_by |
| Knowledge | source_document, source_revision, source_chunk | provenance, rights, effective_dates, tenant ACL, page locator |
| Evidence | claim, claim_evidence, knowledge_conflict | assertion, status, evidence_ref, reviewer, valid_until |
| Search | keyword, keyword_observation | normalized_text, locale, provider, volume_range, observed_at |
| Intent | keyword_cluster, cluster_member | cluster_version, intent, reason, confidence, decision_owner |
| Topics | topic, entity_node, topic_edge | type, relation, source, primary_url, coverage_state |
| Research | serp_snapshot, serp_result, competitor | query, engine, geo, device, rank_type, captured_at, license |
| Opportunity | opportunity, prioritization_model | factor values, missingness, score, weights_version, effort |
| Planning | work_item, dependency, sprint | owner, agent, due, estimate, acceptance, state |
| Content | brief, brief_revision, content_item | intent, unique_value, URL target, primary query, author |
| Revision | content_revision, content_patch | immutable body hash, base_revision, editor, rationale |
| Review | review_check, approval, approval_decision | scope_hash, reviewer_role, blocker, expires_at, payload_hash |
| Media | asset, asset_variant, asset_usage | license, checksum, storage_ref, alt, width/height, target revision |
| Publish | changeset, change_item, action_command | before/after, remote_version, capability, policy, idempotency |
| Remote | cms_resource, publish_attempt | remote_id, marker, current hash, request trace, reconcile status |
| Crawl | crawl_run, crawl_url, crawl_observation | scope, budgets, status, redirect chain, raw/rendered object |
| Issues | technical_issue, issue_evidence | category, severity, fingerprint, observed_at, resolution proof |
| Links | link_observation, link_proposal | source URL, anchor/context, target, location, approval |
| Index | index_observation, sitemap, submission | observed state, inspected_at, method, received vs indexed |
| Performance | performance_run, field_metric | lab/field, URL/origin, device, window, p75, sample available |
| Structured data | schema_draft, schema_validation | type, visible-field mapping, syntax/semantic/eligibility |
| Migration | migration_plan, redirect_rule | source/target, conflict/loop, deployment version, backup ref |
| Localization | locale_pair, localization_review | hreflang, reciprocal, canonical, term glossary, approval |
| Commerce | product_snapshot, template_version | source feed, price, stock, facet policy, uniqueness checks |
| Local | branch, local_profile, local_snapshot | NAP, hours, source version, permission, geo coordinates |
| Authority | backlink_observation, pr_opportunity | provider, source URL, destination, first/last seen, draft |
| Rankings | rank_track, rank_observation | engine, locale, geo, device, top_n, absent/error distinction |
| AI visibility | prompt_set, visibility_run, ai_response | surface, method, exact prompt, provider/model, status |
| Citation | citation_observation, mention_observation | exact URL/name, response position if available, evidence |
| CRM | lead, customer, order_snapshot, refund | external ids, consent/scope, status, currency, cohort |
| Attribution | identity_link, attribution_model, attribution_credit | match_method, confidence, model_version, per order credit |
| Experiments | experiment, experiment_unit, experiment_result | assignment, metric, window, confounders, uncertainty |
| Learning | lesson, lesson_review, policy_revision | evidence, scope, version, expiry, activation approvals |
| Agents | agent_definition, agent_run, tool_call | prompt/model version, input hash, outputs, costs, status |
| Queue | job, job_attempt, lease | dedupe key, fence token, heartbeat, cancellation, retry class |
| Finance | budget, reservation, usage_event | unit/currency, estimated, reserved, settled, release reason |
| Ops | alert, incident, audit_event | dedupe, severity, owner, trace, redacted before/after |
| Events | outbox_event, inbox_receipt | aggregate version, event type, published_at, consumer dedupe |
| Reporting | report_definition, report_run, delivery_config | metric scope, recipients approved, schedule timezone |

Các entity là logical model. Đội triển khai có thể hợp nhất bảng khi không mất invariant; phải cập nhật ERD, migrations và contracts. Không tạo 100 microservice tương ứng từng entity.

## 3. Grain của bảng chỉ số

GSC fact key: tenant/site/property/source/date/search_type/aggregation_type/dimension_set/dimension_values/source_revision. Một partition không đồng thời trộn property aggregate với query-page aggregate. Lưu clicks và impressions, giữ position numerator/denominator nếu nguồn hỗ trợ và grain cho phép. Tránh tính lại overall position bằng trung bình đơn giản của query rows không đầy đủ.

GA4 fact có property, report_spec_hash, date, dimensions, metric_definition và response metadata. CRM fact theo external order/lead id và source revision. Attribution credit theo order/model_version/touch_id. AI response và rank snapshot là observation, không là event mua hàng. Tất cả dashboard phải khai báo semantic query và nguồn aggregate được dùng.

URL join: dùng mapping theo observed URL, normalized URL và hiệu lực canonical. Không rewrite dữ liệu lịch sử theo canonical hiện tại mà không giữ mapping version. Một URL đổi slug cần identity lineage old → new, không đánh mất baseline. Aggregate theo URL group phải công bố bao gồm URL đã redirect hay không.

## 4. Hợp đồng REST chung

Prefix /api/v1. GET list hỗ trợ cursor, limit tối đa theo endpoint, sort allowlist và filter typed. Response gồm data, page.next_cursor, meta.trace_id, meta.data_through, meta.freshness và meta.definition_version khi có metric. Cursor opaque, gắn scope/hash filters; dùng cursor của tenant khác trả lỗi.

POST tạo resource trả 201; tác vụ dài trả 202 với job_id và status_url. PATCH dùng expected_version. Lỗi theo Problem Details: type, title, status, code, detail, trace_id, retryable, field_errors và safe_context. Không trả token, raw stack hoặc nội dung tenant khác. SSE có event_id và resume cursor; polling là fallback.

| Code | Ý nghĩa | Hành vi UI |
|---|---|---|
| AUTH_REQUIRED | Hết phiên/không đăng nhập | Chuyển đăng nhập, giữ redirect nội bộ an toàn |
| FORBIDDEN_SCOPE | Thiếu project/site/action permission | Khóa hành động, không render dữ liệu nhạy cảm |
| VERSION_CONFLICT | Resource thay đổi sau khi mở | Cho xem diff, không ghi đè |
| APPROVAL_INVALID | Hash/scope/version/expiry không hợp lệ | Yêu cầu review phiên bản hiện tại |
| CAPABILITY_UNAVAILABLE | API/credential không hỗ trợ | Nêu nhánh thủ công hoặc setup |
| DATA_STALE | Snapshot quá cũ cho quyết định | Tải lại hoặc giữ ở đề xuất |
| HARD_BLOCKER | Claim, kỹ thuật hoặc policy còn blocker | Link tới từng lỗi, disable execute |
| BUDGET_EXCEEDED | Vượt cap hoặc reservation | Chờ bổ sung/giảm scope, không tự nâng cap |
| REMOTE_UNKNOWN | Upstream timeout sau gửi | Hiện đang đối soát, disable blind retry |
| REMOTE_VERSION_CHANGED | CMS bị sửa ngoài hệ thống | Re-read, merge draft, duyệt lại |
| RATE_LIMITED | Hết quota hoặc provider throttle | Retry-After/jitter, giữ checkpoint |
| SCOPE_UNSAFE | URL/DNS/redirect ngoài phạm vi | Chặn fetch và tạo audit |

## 5. API theo phân hệ

| Nhóm | Endpoint chính | Kết quả cần bảo đảm |
|---|---|---|
| Auth/scope | GET /me; GET /projects; POST /projects; GET /sites | Membership server-side; project switch clear cache |
| Connections | POST /connections/auth/start; GET /connections; POST /connections/{id}/check; POST /sync-jobs | OAuth state, capability evidence, job checkpoint |
| Knowledge | POST /knowledge/imports; GET /knowledge/sources; GET /claims; POST /claims/{id}/review | Quyền nguồn, claim links, conflict state |
| Goals | GET/POST /goals; POST /goals/{id}/simulate; POST /goals/{id}/approve | Assumptions versioned, capacity warnings |
| Keywords | GET /keywords; POST /keyword-imports; POST /keyword-research; POST /clusters/preview; POST /clusters/commit | Dedupe theo locale, preview hash |
| Topics | GET /topic-graph; POST /topics; PATCH /topics/{id}; POST /url-mappings/validate | Typed edges, intent/locale uniqueness |
| SERP | POST /serp-jobs; GET /serp-snapshots; GET /opportunities | Engine/location/device provenance |
| Work | GET/POST /work-items; PATCH /work-items/{id}; POST /roadmaps/simulate | Dependency acyclic, WIP constraints |
| Content | POST /briefs; POST /briefs/{id}/revisions; POST /content; POST /content/{id}/revisions | Immutable revisions, expected base hash |
| Review | POST /reviews; GET /reviews/{id}; POST /approvals | Blockers gate approval, reviewer scope |
| Assets | POST /assets/uploads; POST /assets/{id}/variants; PATCH /assets/{id}/rights | Signed uploads, rights, malware/type checks |
| Calendar | GET /calendar; POST /schedules; DELETE /schedules/{id} | Local timezone + UTC, cancellation audited |
| Publish | POST /changesets; POST /changesets/{id}/preflight; POST /commands; POST /commands/{id}/reconcile | Approval hash, idempotency, remote state |
| Crawl | POST /crawl-runs; POST /crawl-runs/{id}/cancel; GET /technical-issues | SSRF protection, quotas, evidence |
| Index | POST /inspections; POST /sitemap-submissions; POST /indexnow-submissions | Method-specific capability, separate received/indexed |
| Technical | POST /performance-runs; POST /link-proposals; POST /schema-validations; POST /migrations/validate | Typed validators and risk-specific approval |
| Specialties | GET /locales; GET /products; GET /branches; GET /backlinks | Source licenses/capabilities visible |
| Rankings | POST /rank-tracks; GET /rank-observations | Null/error vs outside_top_n |
| AI visibility | POST /prompt-sets; POST /visibility-runs; GET /visibility-results | Sample denominator and method version |
| Revenue | GET /revenue; POST /attribution-runs; GET /attribution-reconciliation | Versioned identity/cohort/currency |
| Experiments | POST /experiments; POST /experiments/{id}/evaluate; POST /lessons/{id}/review | Analysis plan and uncertainty |
| Agents | GET /agents; POST /agent-runs; GET /agent-runs/{id}/trace | Tool allowlist, scope, budget |
| Policies | GET/POST /policies; POST /policies/{id}/simulate; POST /policies/{id}/activate | Two-stage review/activation; no self-escalation |
| Operations | GET /alerts; GET /jobs; POST /automation/freeze; GET /audit-events | Kill switch durable, redacted audit |
| Reports | POST /assistant/queries; POST /reports; POST /report-schedules | Evidence citations, approved recipients |

## 6. Changeset payload mẫu

```json
{
  "site_id": "site_demo",
  "operation": "content.update",
  "target": {"content_id": "content_demo", "remote_id": "123"},
  "base_remote_hash": "sha256:before",
  "content_revision_id": "rev_4",
  "after_payload_hash": "sha256:after",
  "evidence_snapshot_ids": ["snapshot_demo"],
  "policy_version_id": "policy_v3",
  "risk": "medium",
  "approval_ids": ["approval_demo"],
  "requested_mode": "execute",
  "expected_version": 4
}
```

Server tính lại hash từ canonical serialization, không tin chuỗi hash do client cung cấp. Policy engine tính lại risk theo operation/scope; client không được hạ risk bằng field. Approval_ids phải tham chiếu đúng tenant, changeset, hash, reviewer và thời hạn. Hệ thống chỉ trả 202 sau khi ghi command/outbox/reservation nhất quán.

## 7. State machines và xử lý lỗi

Command: proposed → validated → awaiting_approval → approved → queued → executing → succeeded/failed/unknown/partial. Unknown → reconciling → succeeded/failed/manual_review. Không có cạnh unknown → executing nếu chưa có bằng chứng an toàn. Compensation tạo command mới, không sửa lịch sử command đã thành công.

Crawl: planned → running → pausing → paused → running/completed/cancelled/failed. Cancelled không xóa observations đã thu được. Status partial thể hiện đã quét một phần; không coi issue count là tổng site.

Approval: pending → approved/rejected/expired/revoked. Payload đổi tạo invalidated, không tái sử dụng approval cũ. Lesson: candidate → reviewed → approved → active → expired/revoked. Source: imported → parsed → reviewed → active → superseded/revoked.

Publish scheduling: planned → approved → scheduled_local → accepted_remote → published_verified. Trường hợp CMS tự lên lịch, phải lưu remote schedule id và đối soát. DST/timezone conflict cần preview; không dùng giờ browser làm nguồn duy nhất.

## 8. Sự kiện và outbox

Event envelope: event_id, tenant_id, project_id, aggregate_type, aggregate_id, aggregate_version, type, occurred_at, schema_version, correlation_id và payload. Ví dụ: SourceSynced, ClaimRevoked, BriefApproved, ContentRevisionCreated, ChangesetApproved, PublishUnknown, PublishVerified, CrawlCompleted, IssueReopened, ExperimentEvaluated, LessonActivated, PolicyRevoked.

Transaction ghi resource + outbox cùng lúc. Consumer insert inbox_receipt unique(event_id, consumer) trước xử lý idempotent. Event đến sai thứ tự phải đọc aggregate version hoặc chờ event thiếu, không đẩy trạng thái lùi. Dead-letter queue có error class, redacted payload, replay permission và dry-run trước replay ghi.

## 9. Hiệu năng và lưu trữ

B-tree theo tenant/project/status/updated_at; unique theo natural key của nguồn; partition metric/crawl/trace theo thời gian khi cần; GIN JSONB chỉ khi có query đã đo. Không index mọi trường. Media/raw payload nằm object storage, database giữ metadata/hash. TTL ngắn cho render artifacts, dài hơn cho approval evidence theo retention policy đã duyệt.

Xóa tenant thực hiện workflow kiểm tra retention/legal hold phù hợp, thu hồi kết nối, dừng jobs, xóa object/index/cache và tạo deletion receipt; audit chỉ giữ phần được phép. Không dùng hard delete cascade vô điều kiện khi người dùng bấm lưu trữ website.

## 10. Fixtures và hợp đồng kiểm thử

Fixture gồm ít nhất hai tenant, một user có nhiều project nhưng khác quyền, một site chưa nối CMS, một site token hết hạn, một publish timeout thực ra đã thành công, một claim revoked, một source stale, một query không có volume, một URL ngoài top N, một rank provider error, một prompt-run 16 thành công/4 lỗi/5 citation và một order refund.

Golden metrics phải có expected values tính độc lập: CTR 48.000/1.200.000=4%; qualified rate320/400=80%; close rate80/320=25%; citation5/16=31,25%. Không dùng các tỷ lệ này như tỷ lệ xuyên nguồn khi fixture không có identity linkage. Kiểm thử reconciliation phải chứng minh không double count và không tạo remote post trùng.
