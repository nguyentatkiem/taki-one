# Hợp đồng sự kiện (đặc tả mục 13, 19)

Envelope ghi ở `outbox_events` CÙNG transaction với thay đổi nghiệp vụ:

| Trường | Ý nghĩa |
|---|---|
| `id` (event_id) | Duy nhất, consumer dedup qua `inbox_receipts (event_id, consumer)` |
| `tenant_id` | Doanh nghiệp (consumer chạy trong tenantTx, RLS có hiệu lực) |
| `aggregate_type`, `aggregate_id`, `aggregate_version` | Đối tượng và phiên bản; consumer so phiên bản để sự kiện đến muộn không khôi phục nội dung đã thu hồi |
| `type`, `schema_version` | Tên sự kiện, phiên bản schema payload |
| `occurred_at`, `correlation_id`, `actor_ref` | Thời điểm (UTC), mã truy vết (trace_id của request), người/hệ thực hiện |
| `payload` | Tối thiểu: id, version, hash; KHÔNG nội dung tài liệu, KHÔNG dữ liệu liên hệ, KHÔNG secret |

Dispatch: `packages/runtime/src/outbox.ts` (retry backoff, dead-letter sau 6 lần, phát lại thủ công có audit).

## Sự kiện phát ra

| Sự kiện | Phát khi | Payload |
|---|---|---|
| `DocumentSubmitted` | Gửi phiên bản đi duyệt (G2) | document_id, version_id, content_hash, approval_id |
| `VersionApproved` | Duyệt đúng hash (lib/approvals) | version_id, content_hash, approval_id |
| `ReleaseActivated` | Con trỏ hiện hành đổi (lib/serving.switchPointer) | document_id, version_id, release_id, previous_version_id, ai_ready |
| `IndexReady` | Thế hệ chỉ mục được nâng lên phục vụ (lib/serving.buildGeneration) | document_id, version_id, generation_id |
| `DocumentRevoked` | Thu hồi (lib/serving.recordRevocation) | document_id, version_id, revocation_id, epoch (aggregate_version = journal_seq) |
| `ACLChanged` | Cấp/thu hồi grant (G6) | grant_id, resource, action, effect, epoch |
| `ReviewDue` | Đến hạn rà soát (G6) | document_id, review_due_at |
| `ProcessRunStarted`, `StepCompleted` | Lượt chạy SOP (G4) | run_id, sop_definition_id, step_id, attempt, external_ref |
| `ReadingAssigned`, `ReadingAcknowledged` | Đợt đọc (G4) | assignment_id, version_id, member_id |
| `BundleDrafted`, `BundleSubmitted`, `BundleApproved`, `BundleActivated`, `BundleSuspended`, `BundleUpdateProposed` | Vòng đời gói tri thức (G5) | bundle_id, version_no, manifest_hash, reason |
| `FeedbackSubmitted`, `KnowledgeGapCreated` | Phản hồi / khoảng trống (G5) | feedback_id hoặc gap_id, answer_id (không câu hỏi toàn văn) |
| `EvalRunCompleted` | Chạy xong bộ đánh giá (G5) | eval_run_id, totals (đếm), gate_passed |
| `DocumentCreated`, `CollectionCreated`, `CollectionItemAdded`, `ImportReceived`, `ImportQuarantined`, `ImportNeedsReview`, `ImportReady`, `ImportFailed`, `ImportCancelled`, `DuplicateResolved`, `SourceCandidateCreated`, `SourceAccessLost`, `ContributionSubmitted` | Kho và tiếp nhận nguồn (G1) | document_id / import_id / duplicate_id / collection_id, version_id, mã lý do |
| `ReleaseScheduled`, `ReleaseCancelled`, `ChangeRequested` | Phát hành hẹn giờ, huỷ, yêu cầu sửa (G2) | release_id / change_request_id, document_id, version_id |
| `DnaAnswerSaved`, `DnaStatementProposed`, `DnaStatementVerified`, `DnaStatementRejected`, `DnaStatementConflicted`, `DnaStatementRetired`, `DnaEvidenceAdded`, `DnaChangeRequested`, `DnaChangeRequestDecided`, `DnaOverrideApplied`, `DnaExceptionProposed`, `DnaExceptionDecided`, `KnowledgeConflictResolved` | DNA (G3) | statement_id / answer_id / override_id / conflict_id, field_key, layer_id |
| `SopDraftCreated`, `SopDefinitionSaved`, `ProcessRunResumed`, `ProcessRunCancelled`, `TaskRequested`, `RunMigrationProposed`, `RunMigrated`, `SopExceptionRaised`, `SopExceptionDecided`, `SopImprovementProposed`, `AssessmentSubmitted` | SOP, lượt chạy, đào tạo (G4) | run_id, step_id, external_ref, definition_id, exception_id, assessment_id |
| `ServiceFlagChanged`, `LegalHoldPlaced`, `LegalHoldReleased`, `DeletionRequested`, `BackupCreated` | Runbook, lưu giữ, sao lưu (G6) | key / document_id / backup_id, trạng thái |

## Consumer

| Consumer | Nghe | Việc |
|---|---|---|
| G4 SOP | `ReleaseActivated` (tài liệu SOP) | Đổi trạng thái định nghĩa current/superseded; lượt chạy đang mở GIỮ version đã ghim |
| G4 Đọc | `ReleaseActivated` (material_change) | Tạo đợt đọc MỚI cho version mới, giữ xác nhận cũ trong lịch sử |
| G5 Gói | `DocumentRevoked`, `ReleaseActivated` | Gói bị chặn phần nguồn bị thu hồi; nguồn có version mới → đề xuất cập nhật + eval lại, không thay âm thầm |

## Sự kiện đến (webhook mô phỏng, `POST /api/v1/webhooks/:provider`)

Header `x-taki-signature: t=<unix>,v1=<hmac_sha256(secret, "<t>.<raw body>")>`, lệch thời gian tối đa 5 phút, inbox lưu trước ACK, `(provider, event_id)` duy nhất.

| Provider | Sự kiện | Xử lý |
|---|---|---|
| `crm` | `LeadAssigned` (lead_id, owner_id, assignment_version) | G4 tạo lượt chạy SOP-SALES-01 hiện hành, khoá idempotent theo lead + assignment_version |
| `workspace` | `TaskAccepted`, `TaskCompleted` (external_ref) | G4 cập nhật external_state của bước; chỉ ACK của hệ đích mới ghi đã đồng bộ |
| `drive` | `FileChanged`, `AccessLost` (remote_file_id, revision) | G1 tạo candidate version / chặn phục vụ |
| `people` | `MembershipChanged` | Dự kiến: tính lại đối tượng đọc và quyền theo People (chưa triển khai, xem KNOWN_LIMITATIONS) |

Đây là hợp đồng nội bộ đề xuất. Adapter thật phải theo tài liệu chính thức hiện hành của hệ được chọn (cơ chế xác thực, retry, định dạng).
