# MÔ HÌNH DỮ LIỆU, API VÀ TRẠNG THÁI

Các endpoint dưới đây là thiết kế API nội bộ của TAKI PEOPLE OS, không phải URL của cơ quan thuế, bảo hiểm hoặc ngân hàng. OpenAPI đi kèm là scaffold có đánh dấu phần cần hoàn thiện DTO; cần contract tests với adapter thật trước khi mở live.

## 1. Quy ước dữ liệu

UUID cho khóa nội bộ. Mọi bảng nghiệp vụ có tenant_id và legal_entity_id khi áp dụng; khóa ngoại composite phải giữ tenant. Tách person_id khỏi employment_id. created_at/recorded_at là timestamp UTC; thời gian nghiệp vụ có timezone IANA và business_date. Khoảng hiệu lực dùng [from,to), to=null nghĩa chưa có kết thúc. version tăng khi sửa; event và ledger không sửa tại chỗ.

Money DTO là {currency:'VND',amount:'20000000'} dạng chuỗi decimal; payment amount bắt buộc nguyên VND. Tính trung gian bằng Decimal, không IEEE754 float. Percent truyền ratio string '0.05', UI hiển thị5%; score trên100 có unit riêng. Duration tính integer minutes; chỉ quy đổi công khi hiển thị hoặc strategy yêu cầu. Missing là null kèm missing_reason, không dùng0. Enum trả unknown chỉ khi được khai báo.

Các bảng temporal cần valid_from/to và recorded_at; biết điều gì hiệu lực vào ngày đó khác biết điều gì hệ thống đã biết lúc chốt. Snapshot tham chiếu immutable revision, không truy cập latest trong replay. File có checksum, mime, size, classification, owner, retention_policy, storage_key; signed URL không lưu như khóa dài hạn.

## 2. Entity catalog

| Nhóm | Entity | Thuộc tính cốt lõi / ràng buộc |
|---|---|---|
| Identity | Tenant, LegalEntity | tenant status, country, currency, timezone; scope billing khác payroll |
| Identity | User, Membership, RoleBinding | subject, role, resource scope, valid_from/to, MFA status |
| Identity | FieldPolicy, Delegation | field allow/deny, reason, expiry; không vượt quyền người ủy quyền |
| HR | Person | legal name, contact references; không chứa current_salary |
| HR | Employment | person, legal_entity, employee_code, hire/exit, status; unique scoped code |
| HR | OrgUnit, Position | parent, job_family, cost_center, effective range; no cycle |
| HR | Assignment | employment, position, manager, allocation FTE, effective range |
| HR | ContractRevision | document, type, validity, signature_ref, terms hash |
| HR | CompensationRevision | component definitions, amounts, effective range, approval hash |
| HR | PersonalDocument, BeneficiaryVersion | restricted document and tokenized bank details; no plain bank in events |
| HR | OnboardingCase, OffboardingCase | template version, owners, task list, final-pay references |
| Time | Site, Device, DeviceIdentityMap | geofence, timezone, connector, employment mapping effective dates |
| Time | AttendanceEvent | device_event_id, occurred_at, received_at, direction, source hash; append-only |
| Time | ClockCorrectionModel | device drift, source evidence, approved version |
| Time | ShiftTemplateRevision | local time, breaks, cross_midnight, expected minutes, matching window |
| Time | RosterVersion, ShiftAssignment | employment, shift date, site, published hash |
| Time | WorkInterval | start/end, business_date, source events, segment type, confidence |
| Time | TimeException, TimeCorrection | reason, evidence, before/after, approver, immutable adjustment |
| Leave | LeaveTypeRevision | eligibility, accrual strategy, carryover, expiry and privacy |
| Leave | LeaveRequest | interval, requested duration, status, reservation ref |
| Leave | LeaveLedgerEntry | credit/debit/reserve/release/expire, quantity, source unique key |
| Time | OvertimeRequest, OvertimeResult | requested/consented/approved/actual/payable intervals separate |
| Time | BusinessTrip, RemoteWorkRequest | approved dates/sites, evidence, no automatic leave deduction |
| Time | TimesheetVersion, TimePeriodSnapshot | per-day totals, source manifest, watermark, lock hash |
| Payroll | PayGroup, PayPeriod | population rule, earning period, cutoff, payment date |
| Payroll | PayPolicyRevision | strategy, formula AST, rounding, component catalog, approved hash |
| Rules | RulePackRevision, RuleSource | jurisdiction, subject class, validity, transition logic, reviewer |
| Rules | StatutoryProfile | residency, contribution applicability, effective dates, evidence |
| Rules | DependentRegistration | person token, claimant, eligible month, status; restricted |
| Payroll | VariablePayScheme, EarningEvent | earned/vested/approved/paid, source transaction, adjustments |
| Payroll | PayrollRunVersion | period, pay date, population hash, inputs, engine version, state |
| Payroll | PayrollCalculation, CalculationLine | employee, exact inputs, formula, raw/rounded amount, lineage |
| Payroll | PayrollIssue, PayrollAdjustment | severity, resolution, affected source and target run |
| Approval | ApprovalRequest, ApprovalDecision | subject hash, scope, maker/checker, decision, expiry |
| Payment | PaymentBatch, PaymentInstruction | payroll obligation, beneficiary version, amount, idempotency key |
| Payment | BankObservation, Reconciliation | external ref, observed state, matching evidence, settlement allocation |
| Payroll | PayslipVersion, PayrollTicket | calculation hash, publish/view status, dispute and response |
| Filing | FilingDraft, FilingReceipt | profile/period/schema, export checksum, accepted/rejected evidence |
| Accounting | JournalDraft, CostAllocation | debit/credit lines, cost center, period, source run; balanced |
| Performance | Objective, KeyResult | alignment, owner, period, target, definition revision |
| Performance | MetricDefinitionRevision | formula, unit, direction, source, sample threshold, cap |
| Performance | ScorecardVersion, ScorecardMetric | target, weight, normalization, effective date, acknowledgement |
| Performance | MetricObservation, EvidenceSnapshot | actual, denominator, source window, freshness, missingness |
| Performance | CheckIn, Review, CalibrationDecision | reviewer, rubric, evidence, reason and appeal state |
| Performance | ReviewCycle, PeerAggregation | eligibility, privacy threshold, source response counts |
| Development | SkillDefinition, SkillAssessment, DevelopmentPlan | rubric, job evidence, due dates, coaching access |
| AI | AgentRun, ToolCall, Proposal, LessonRevision | scope, evidence, policy, model version, evaluation and human gate |
| Platform | Connector, ImportBatch, Job, OutboxEvent | capability, checkpoint, retry policy, idempotency, partial errors |
| Governance | AuditEvent, PrivacyRequest, RetentionRule | actor, action, pointers, legal hold, deletion evidence |

## 3. Khóa và index quan trọng

Unique attendance source: tenant + connector + device_event_id; khi nguồn không có event ID, adapter sinh stable fingerprint từ raw record và batch origin, không chỉ timestamp vì hai sự kiện hợp lệ có thể cùng giây. Unique ledger source: tenant + source_type + source_id + operation + revision. Roster không trùng khoảng làm của cùng employment; conflict across employments cùng person cần policy check.

Payroll run version unique pay_group + period + run_type + version. Calculation unique run_version + employment. Payment unique obligation_id + attempt_no; một obligation không được paid vượt outstanding bằng concurrent updates. Idempotency unique tenant + action + key với payload hash. Index temporal tenant/employment/range; attendance partition theo occurred month kèm received index; audit theo tenant/time/entity. RLS và constraint test với dữ liệu ít nhất hai tenant.

## 4. State machines

| Đối tượng | Chuyển trạng thái chính | Điều kiện chặn / xử lý |
|---|---|---|
| Employment | prehire → active → exiting → ended | Thay đổi quan hệ lao động cần role HR; dữ liệu lịch sử giữ theo retention |
| Request nghỉ | draft → submitted → approved/rejected → cancelled | Reservation transactional; sửa khoảng ngày tạo revision mới |
| Correction công | proposed → reviewed → approved → applied | Log gốc giữ; approval phải đúng proposed_hash |
| Timesheet | collecting → calculated → reviewed → locked | Chưa đủ nguồn/blocker không khóa; reopened tạo version mới |
| Rule pack | draft → validated → reviewed → active → retired | Maker/checker; không active khi test/source/subject scope thiếu |
| Payroll run | draft → calculating → calculated → checked → approved → locked | input change invalidate downstream; failed không thành calculated |
| Payroll adjustment | proposed → checked → approved → linked_run | Tham chiếu original, chỉ delta; không sửa run locked |
| Payslip | draft → published → viewed → superseded | Payment state là trục riêng; không đồng nhất viewed với đồng ý |
| Payment instruction | prepared → exported/submitted → acknowledged → settled | exported/acknowledged chưa settled; failed/unknown cần xử lý từng dòng |
| Unknown payment | unknown → reconciling → settled/failed/needs_review | Không cho resend trực tiếp; đối soát có bằng chứng |
| Scorecard | draft → reviewed → active → frozen → reviewed_final → closed | Trọng số100%; missing có thể chặn final; target không hồi tố |
| Review | draft → submitted → calibrated → finalized → appealed/resolved | Role người duyệt; sửa sau final tạo amendment |
| AI proposal | generated → validated → human_review → accepted/rejected → verified | Accepted không có nghĩa action đã chạy; quyền recheck trước action |

Mọi transition có command handler; không PATCH state tùy ý. Event phát sau transaction commit qua outbox. Duplicate delivery bị consumer dedupe. Cancellation chỉ dừng công việc chưa commit; những side effect đã gửi cần reconcile, không giả vờ rollback.

## 5. Hợp đồng REST chung

Prefix /api/v1. Bearer session xác thực; tenant lấy từ membership đã kiểm tra, header không tự cấp scope. Mutation quan trọng có Idempotency-Key và If-Match (expected_version). Cùng key/cùng payload trả kết quả đã có; khác payload trả409. Quyền được kiểm tra khi đọc, khi tạo job và ngay trước side effect. Cursor pagination, allowlist filter/sort; list response có scope, as_of, freshness và missing reasons khi thích hợp.

Response thành công: data, meta{request_id,as_of,version,scope}. Async trả202 với job_id, status_url; không trảsuccess cho kết quả chưa có. Problem response: code,message,field_errors,request_id,retryable,current_version; không lộ PII/secret. HTTP401 chưa xác thực,403 không quyền,404 resource không thấy theo scope,409 conflict,422 validation,429 rate limit,503 dependency unavailable.

| Mã lỗi domain | Ý nghĩa | UI xử lý |
|---|---|---|
| SCOPE_DENIED | Ngoài phạm vi hoặc field policy | Không hiển thị dữ liệu cũ; không gợi ý ID tồn tại |
| VERSION_CONFLICT | Revision thay đổi | Mở compare; không overwrite |
| SOURCE_INCOMPLETE | Nguồn chưa đủ dữ liệu | Mở danh sách nguồn/cutoff |
| TEMPORAL_OVERLAP | Hợp đồng, ca hoặc policy chồng không hợp lệ | Highlight khoảng xung đột |
| RULE_PACK_UNVERIFIED | Rule pack chưa xác minh | Chặn live, cho demo nếu đánh dấu rõ |
| APPROVAL_STALE | Hash hoặc thời hạn duyệt không còn đúng | Yêu cầu tạo approval mới |
| SEGREGATION_VIOLATION | Trùng maker/checker hoặc tự duyệt | Chuyển người có quyền khác |
| PERIOD_LOCKED | Sửa trực tiếp kỳ đã khóa | Đề xuất adjustment |
| PAYMENT_UNKNOWN | Chưa biết side effect ngân hàng | Chỉ mở reconcile |
| SCORE_INCOMPLETE | KPI chưa đủ dữ liệu | Hiện coverage, final_score=null |
| PRIVACY_THRESHOLD | Nhóm nhỏ hoặc trường không được xem | Ẩn/ghép nhóm, không trả raw |

## 6. Các lệnh typed bắt buộc

ClockEventCreate: client_event_id, occurred_at, timezone, site_id, direction, source, optional accuracy/location chỉ khi policy cho phép. employee lấy từ session mobile; device mapping từ connector principal. Server không tin is_inside_geofence do client gửi. Trả accepted/pending/rejected và event_id; offline chưa sync hiển thị pending cục bộ.

TimeCorrectionCreate: exception_id, expected_version, proposed_start/end, reason, evidence_ids. Server kiểm tra interval, scope, duplication, ảnh hưởng kỳ locked. Approval nhận proposal_hash và decision; applied event giữ approved_by/at và source_event_refs.

PayrollRunCreate: pay_group_id, earning_period, payment_date, snapshot_id, policy_revision_id, rule_pack_revision_ids, variable_pay_snapshot_id, run_type. Tạo input manifest tại server; client không gửi net tùy ý. Calculate command nhận run_id và expected_input_hash. Kết quả là calculation IDs, totals, issue counts và output_hash.

ApprovePayroll: run_id, expected_run_hash, expected_beneficiary_hash, decision, reason. Server so maker/checker, blocker, version, expiry, quyền và tổng. PaymentBatchCreate chỉ nhận locked_run_id và obligation_ids; server lấy amount và bank token từ bản đã duyệt, không nhận file tự do chứa số tiền khác.

ReconcilePayment: instruction_id, bank_observation_ids, expected_version, reason. Auto-match theo exact reference+amount+beneficiary token+currency trong đúng scope; fuzzy chỉ đề nghị manual. Không match chỉ bằng tên người. Unknown resolved failed phải có bằng chứng trước attempt mới.

ScorecardActivate: scorecard_id, expected_version, effective_from, acknowledgement_policy. Validation weights, target domain, formula, source, minimum samples. MetricObservationCreate có value nullable, numerator/denominator, source_snapshot_id, observed_window, source_status. LLM không được gửi fabricated_actual để lấp missing.

## 7. API theo phân hệ

Danh mục đầy đủ theo từng màn hình ở screen_contracts.json và OpenAPI. Các nhóm chính:

| Nhóm | Endpoint tiêu biểu | Quyền |
|---|---|---|
| HR | GET/POST /employees; GET /employees/{id}; POST /employee-changes | employee.read / hr.edit scope |
| Tổ chức | POST /org-changes; POST /org-changes/{id}/approve | org.propose / org.approve riêng |
| Time | POST /clock-events; GET /attendance-events; POST /time-corrections | self.clock / time.review |
| Leave | POST /leave-requests; POST /leave-requests/{id}/decide | self.request / team.approve |
| Snapshot | POST /time-periods/{id}/lock | time.close; cần preflight |
| Payroll | POST /payroll-runs; POST /payroll-runs/{id}/calculate | payroll.calculate |
| Approval | POST /payroll-runs/{id}/approve; POST /payroll-runs/{id}/lock | payroll.approve / payroll.lock |
| Payment | POST /payment-batches; POST /payments/{id}/reconcile | payroll.export / treasury.reconcile |
| Performance | POST /scorecards; POST /reviews; POST /calibration-decisions | performance role theo cycle |
| AI | POST /agent-runs; GET /agent-runs/{id}/trace | agent.execute theo allowlist |
| Governance | POST /access-simulations; GET /audit-events | security/admin/audit tách biệt |

## 8. Sự kiện và outbox

Envelope: event_id, tenant_id, legal_entity_id, aggregate_type/id/version, event_type, occurred_at, actor_ref, correlation_id, causation_id, schema_version, payload_ref. Không nhúng salary hoặc bank account vào bus chung. Các event: AttendanceEventAccepted, TimeCorrectionApplied, LeaveLedgerPosted, TimesheetLocked, PayrollCalculated, PayrollApprovalInvalidated, PayrollLocked, PaymentStateObserved, PaymentSettled, PayslipPublished, ScorecardActivated, ReviewFinalized, LessonApproved.

Ví dụ TimesheetLocked chỉ mang snapshot_id/hash và scope; payroll consumer đọc snapshot theo quyền của service. Event không phải authorization token. Retry backoff+jitter, max attempts, DLQ có operator. Khi external state unknown, job không auto retry side effect dù transport retry policy còn lượt.

## 9. Fixture tính toán chuẩn

Đây là fixture kiểm tra engine, không phải hồ sơ lương người thật hay rule pack pháp lý đã kích hoạt. Thu nhập demo giả định toàn bộ20.000.000 chịu thuế; BH người lao động1.890.000 là đầu vào xác nhận sẵn; cá nhân cư trú, không người phụ thuộc, dùng giảm trừ15.500.000 và bậc5% trong minh họa. Không mở rộng giả định đó sang người khác. [R03]

| Thành phần | Giá trị VND |
|---|---:|
| Lương cơ bản | 18.000.000 |
| Phụ cấp giả định chịu thuế | 1.000.000 |
| Thưởng đã duyệt | 1.000.000 |
| Tổng thu nhập gross | 20.000.000 |
| BH người lao động, đầu vào fixture | 1.890.000 |
| Giảm trừ cá nhân, fixture | 15.500.000 |
| Thu nhập tính thuế | 2.610.000 |
| PIT minh họa = 2.610.000 × 5% | 130.500 |
| Khoản khấu trừ khác | 0 |
| Thực lĩnh = 20.000.000 − 1.890.000 − 130.500 | 17.979.500 |

Fixture time: scheduled10560 phút; work10080 + paid_leave480 = paid_regular10560; OT0. Fixture phép: opening4 + accrual10 − used6 − reserved2 = available6 ngày. Fixture KPI đủ dữ liệu:110×0,5 +90×0,3 +100×0,2=102; thiếu KPI trọng số0,3 → coverage0,7 và final null. Fixture payment:10 nghĩa vụ×10triệu=100triệu;8 settled80triệu,1failed10triệu,1unknown10triệu, outstanding20triệu; không coi cả lô là settled.

## 10. Migration, nhập dữ liệu và đối soát

Import hai pha preview/commit, file hash và mapping version, error rows tải riêng đã che PII. Không dùng email/điện thoại để tự gộp người khi chưa duyệt. Upsert theo approved mapping; commit idempotent. CSV chống formula injection ở cell bắt đầu =,+,-,@ khi xuất cho bảng tính; file input parse số/date theo locale rõ ràng, không đoán ngày03/04.

Chuyển đổi từ Excel: inventory nguồn → mapping → dedupe → nạp master → nạp ledger opening → kiểm tra số dư và lương lịch sử → chạy parallel → ký xác nhận → cutoff. Không import cả dữ liệu cũ và opening balance như hai khoản cộng. Đối soát count, totals, sample từng người và exception register. Backup trước migration; script có dry-run và checkpoint; không xóa nguồn cũ sau import thành công mà chưa có quy trình retention.
