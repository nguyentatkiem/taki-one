# Hướng dẫn phát triển TAKI Đơn hàng · Hợp đồng · Thanh toán

Tài liệu cho người và agent viết module. Đọc hết trước khi code. Ghi chú bàn giao của từng nhóm (endpoint, quyết định, giới hạn, mục đã ghép): `docs/notes/g1.md` … `docs/notes/g6.md`.

- Nguồn nghiệp vụ: `docs/spec/TAKI_DON_HANG_HOP_DONG_THANH_TOAN_DAC_TA.md` (24 mục; mục 22 danh mục 40 màn, mục 23 nghiệm thu AC01-AC40). `docs/spec/MASTER_PROMPT_TRIEN_KHAI.txt` là quy tắc bắt buộc. `docs/spec/screens.json` có dữ liệu mẫu từng màn, `docs/spec/acceptance_tests.json`, `docs/spec/demo_fixture.json` (DEMO-A).
- Ảnh bố cục: `docs/spec/ui/Mxx.jpg` (M01-M32 máy tính 1440px, M33-M40 điện thoại 390px). Ảnh là định hướng bố cục, đặc tả là nguồn chính. Số liệu lấy từ API, KHÔNG viết cứng trong JSX.
- Danh mục màn + đường dẫn: `apps/web/lib/screens.ts` (trang `/screens`). Điện thoại M33-M40 là CÙNG route ở bề ngang < 768px.
- Quyết định kiến trúc: `docs/DECISIONS.md`. Giới hạn: `docs/KNOWN_LIMITATIONS.md`.

## Chạy

- `pnpm dev`: API `127.0.0.1:3891` (Fastify, PGlite `.data/pglite`, worker nhúng) + web `127.0.0.1:3890` (Next.js 16, rewrite `/api/v1` → API).
- `pnpm db:reset`: xoá PGlite demo, nạp lại fixtures. `pnpm test`: toàn bộ test. Một file: `npx vitest run apps/api/src/g3.test.ts`.
- Kiểu: `npx tsc --noEmit -p apps/api` và `npx tsc --noEmit -p apps/web`.
- Đăng nhập demo: `packages/fixtures/src/world.ts` (`PEOPLE`, mật khẩu chung `Taki@2026demo`, mã MFA/step-up `246810`). Đồng hồ demo neo **09:30 thứ Hai 23/11/2026 giờ VN** (`2026-11-23T02:30:00Z`); ngày chốt DEMO-A là 23/11/2026.

## Cấu trúc

```
packages/contracts   errors.ts (ERROR_CODES + DomainError), permissions.ts (PERMISSIONS, ROLES có scope, permissionsForRoles, scopeForRoles),
                     enums.ts (ORDER_STATUS, CONTRACT_STATUS, EFFECTIVE_STATUS, PAYMENT_STATUS, FULFILLMENT_STATUS, RECEIPT_STATUS, REFUND_STATUS,
                     APPROVAL_STATUS, INVOICE_STATUS, CONNECTOR_STATUS, AGING_BUCKETS, ALLOCATION_STATUS, DISPUTE_STATUS, PAYMENT_REQUEST_STATUS — mỗi mục {label, tone}),
                     schemas.ts (zMoney, zPositiveMoney, zReason, zDate, zExpectedVersion, zContentHash...), agent-output.ts (zAiOutput, AI_AGENTS)
packages/domain      money.ts (calculateOrder: dòng/giảm/thuế, allocateByLargestRemainder, roundMoney, totalsReconcile),
                     ledger.ts (orderLedger, receiptBalance, receiptOrderAvailable, checkAllocate, checkRefund, applyWaterfall, bucketOf, agingTotals,
                     validateSchedule, rebalanceSchedule, suggestInstallmentSplit, paymentStatusOf), contract.ts (missingVariables, contractIssues, diffClauses, diffFields, renderClause),
                     state.ts (MACHINES + assertTransition; isForwardState cho trạng thái nguồn), decimal.ts (D, dstr, dsum), temporal.ts, text.ts (fold, searchText), safety.ts (detectPromptInjection, redactPii, maskTail, toCsv)
                     server.ts — CHỈ máy chủ: contentHash, fileHash, signWebhook/verifyWebhook, statementFingerprint, newPortalToken/tokenHash, signUrl/verifySignedUrl
packages/db          migrations 001-006 + 090_rls (schema đầy đủ), client PGlite/pg, seed
packages/fixtures    world.ts (người, vai trò, chính sách duyệt, số chứng từ, kết nối, agent), demo.ts (DEMO-A + fixture tình huống RF-205/GATE-001 + Beta), ids.ts (mã cố định),
                     modules/index.ts (MODULES: dữ liệu bổ sung của nhóm), DEMO_A_EXPECTED
packages/runtime     writeAudit, writeOutbox, jobs (enqueueJob, registerJobHandler), outbox (registerConsumer, retry/backoff/dead-letter, replayOutboxEvent), loop
packages/design-system Button(variant primary|secondary|ghost|danger|warning|link, size, icon, loading, disabledReason), StatusBadge(tone), Card, Skeleton, LoadingBlock,
                     EmptyState, ErrorState, ForbiddenState, Notice, Tabs, KeyValue, ProgressBar, Modal, Drawer, ConfirmDialog, useToast, MetricCard, DataTable,
                     LineChart, RingProgress, HBarCompare, StackedBar, Field, Input, Select, Textarea, Checkbox, Toggle, SegmentedControl, AuditTimeline, AIResponse,
                     CheckList, EvidencePanel, ApprovalDiff, DataFreshness. ĐỌC chữ ký props trong packages/design-system/src/*.tsx trước khi dùng.
apps/api/src
  context.ts   req.ctx: tenant {id,name,timezone,settings}, member {id, display_name, team_id, legal_entity_ids…}, roles, perms, scope (own|team|handoff|legal_entity|none),
               legalEntityIds, teamIds, q(), tx(), has(), require(), requireAny(), requireStepUp() (trả thời điểm), inLegalEntity(le), audit(q,…), outbox(q,…),
               emit({to: memberIds | "tenant", type, data}), meta({...}), setting(k, fallback), now()/nowIso()/today() (ngày kinh doanh theo timezone doanh nghiệp)
  http.ts      sendOk, problem, pageOf, pickSort, sortRows, iso, ymd/dateStr, num, numOrNull, money (numeric → chuỗi decimal). Lỗi DB "TAKI_INVARIANT" tự ánh xạ 422/409.
  lib/access.ts    QUYỀN BẢN GHI (nguồn duy nhất): orderVisibilitySql(ctx, alias, params), visibleOrderIds, requireOrder(ctx, id|code, "read"|"edit"), canReadOrder,
                   receiptVisibilitySql, requireReceipt, financeScopeSql (bản ghi chỉ cho phạm vi pháp nhân: ngoại lệ, sao kê, payout, tài khoản nhận),
                   contractVisibilitySql, requireContract, maskAccount
  lib/ledger.ts    loadOrderMoney(q, orderIds, asOf) → sổ đơn + đợt (waterfall) + tuổi nợ; loadReceiptBalances; lockReceipt(q, id) (KHOÁ khoản thu trong tx, trả số dư mới nhất);
                   pairAvailable; refreshObligation(q, orderId) (cập nhật read model nghĩa vụ); loadBookTotals (tổng sổ dashboard); nextCode(q, tenant, le, docType, prefix);
                   nextChildCode(q, tenant, le, "PR"|"ADJ"|"PL", orderCode)
  lib/axes.ts      loadOrderAxes(q, orderIds, asOf) → bốn trục + hợp đồng hiện hành + cổng bàn giao (gates, eligible) + money
  lib/approvals.ts registerApprovalHandler(object_type, {label, snapshot, onApproved, onRejected?, link}); createApprovalRequest(q, ctx, {...}); expirePendingFor(q, ctx, type, id, reason);
                   policyFor; approversFor; actorCanDecide; decideApproval (dùng bởi POST /approvals/:id/decisions)
  lib/ingest.ts    ingestSourceTransaction(q, {...}) — ghi giao dịch nguồn một lần + bằng chứng + Receipt (webhook G3 và sao kê G4 PHẢI dùng hàm này)
  lib/connectors.ts callExternal / lookupExternal / setExternalState / assertCallable — adapter mô phỏng có chế độ timeout (integrations.simulate[op])
  lib/webhook.ts   POST /api/v1/webhooks/:provider (đã đăng ký); registerWebhookProcessor(provider, (q, inboxRow, deps) => outcome)
  lib/documents.ts registerDocumentAccess(object_type, fn) + registerDocumentRenderer(kind, fn); route POST /documents/:id/link, GET /documents/:id/download (có sẵn)
  lib/notify.ts    notify(q, {tenant_id, member_ids, category approval|money|contract|fulfillment|system, kind, title, link, object_type, object_id, actor_member_id, at, dedupe_key})
  lib/ai.ts        withAiRun(ctx, {agent_key, question, input_redacted, input_chars, idempotency_key}, async () => ({output, tool_calls}))
  lib/common.ts    assertVersion, acceptJob, isFrozen/assertNotFrozen, membersLite(ctx, ids) → Map, lite(map, id)
  lib/idempotency.ts withIdempotency(req, reply, "METHOD /path", handler, { required: true })
  routes/core.ts   /jobs/:id, /stream (SSE), /members/lookup, /members/picker?role=, /reference, /notifications, /notifications/read, /badges, /documents/*, /integrations/:kind/simulate, /webhooks/:provider
  routes/approvals.ts GET /approvals?box=to_me|mine|all&state=&type=&order_id=&dataset=, GET /approvals/:id (kèm current snapshot + stale), POST /approvals/:id/decisions, POST /approvals/:id/withdraw
  routes/modules/gN.ts  route của nhóm GN (có thể tách gN-*.ts)
  testkit.ts   createTestApp(), idem(), t.login(email, {stepUp?}), agent.get/post/patch/put/del, t.drain() (chạy job + outbox), t.clock.advance(phút), t.webhook(provider, event, {badSignature, ageSeconds}), t.db, t.config
apps/web
  app/(app)/<route>/page.tsx  màn trong AppShell; app/portal/* cổng khách (G5, KHÔNG dùng AppShell)
  components/shell.tsx  khung (không sửa; báo người ghép nếu cần); useChrome({mobileTopBar, mobileBottomTabs}); useBadges(); visibleNav
  components/page.tsx   PageHeader({code: "M05", title, subtitle, actions, breadcrumb, badges}), ApiState, MetaBar, SectionGrid
  components/common.tsx Avatar, PersonLabel, MemberPicker({value, onChange, role}), StatusPill, StateChip({map, value}), FourStatus({axes}), Money({value, short, strong}),
                        MoneyRows({rows}), SimpleTable({head, rows}), SourceRef, DatasetBadge, NotConnected, HashText, VersionConflict, MissingList, EmptyHint, NoteBox,
                        StepUpDialog/useStepUp (ensure(action)), RiskConfirm (xem trước người nhận/số tiền/bản tài liệu + lý do), useOfflineDraft, TimeText, SearchBox, StatTile
  lib/api.ts            useApi, useAction (Idempotency-Key tự sinh, chống double-click), useUrlState, qs, api.get/post/patch/put/del, ApiError (status, code, fieldErrors, details, currentVersion)
  lib/session.tsx       useSession() → {session.current {tenant, member, roles, role_labels, permissions, scope, legal_entities, step_up_valid_until}, can(p), canAny(...), me}; useDenied()
  lib/realtime.tsx      useRealtime(["order.updated", ...], handler) (+ "resync"), useRealtimeStatus(), useOnline()
  lib/format.ts         money("120000000") → "120.000.000 đ" (chuỗi, không qua số thực), moneyShort → "114 triệu", millions (chỉ để vẽ), dmy, dm, timeOf, dueHint, pct
```

## Schema

Toàn bộ bảng ở `packages/db/migrations/001..006*.sql` (ĐỌC KỸ, tên cột phải đúng). Tiền `numeric(18,2)`: đọc ra là chuỗi, trả API bằng `money(v)`, tính bằng `D()` — KHÔNG dùng float. Cần cột/bảng mới: tạo `packages/db/migrations/05N_gN.sql` chỉ `ALTER TABLE … ADD COLUMN` nullable hoặc bảng mới (có `tenant_id`), kết thúc bằng `SELECT taki_enable_rls();`. Bảng append-only (REVOKE UPDATE/DELETE): audit_events, approval_decisions, order_versions, order_source_receipts, signature_events, transaction_evidence. allocations/receipts/refund_requests không DELETE.

**Bất biến ở DB (constraint trigger hoãn tới commit, migration 005)**: phân bổ (đã ghi + đề xuất) + hoàn đã xong + hoàn đang giữ chỗ không gắn đơn ≤ số đã xác nhận của khoản thu; hoàn đã xong + đang xử lý ≤ số đã xác nhận; cặp (khoản thu, đơn) không âm và đủ cho hoàn đang giữ chỗ của cặp; không sửa số tiền bút toán/khoản thu đã xác nhận; tổng đợt của lịch đang hiệu lực = `orders.current_obligation`. Domain service vẫn PHẢI kiểm tra trước (lỗi rõ ràng tiếng Việt), DB là chốt chặn cuối.

## Quy tắc API (bắt buộc, theo MASTER_PROMPT)

1. Route dưới `/api/v1/...` (hợp đồng nội bộ đề xuất, không phải API bên thứ ba). Tenant/actor/pháp nhân lấy từ `req.ctx`; KHÔNG nhận tenant_id hay vai trò từ body/query.
2. Quyền vai trò: `ctx.require("perm")`. Quyền bản ghi: CHỈ qua `lib/access.ts`. Ngoài phạm vi → 404 NOT_FOUND. Áp cho danh sách, đếm, tổng tiền, tìm kiếm, export, AI, link tải, job.
3. KHÔNG gọi `ctx.q`, helper access, `membersLite`… bên trong `ctx.tx(async (q) => …)`: PGlite một kết nối sẽ treo (client ném lỗi). Đọc trước, rồi mở transaction chỉ dùng `q`. Các hàm nhận `q` (ledger, axes, approvals, ingest, connectors, notify, ctx.audit, ctx.outbox) gọi được trong transaction.
4. INSERT ghi `tenant_id = ctx.tenant.id`. SELECT không cần lọc tenant (RLS lo) nhưng phải lọc quyền bản ghi + pháp nhân.
5. Response: `sendOk(reply, data, ctx.meta({ as_of, freshness, completeness, warnings, missing_reasons, version }))`. Danh sách dài dùng `pageOf`.
6. Lỗi: `throw new DomainError("CODE", "thông điệp tiếng Việt", { fieldErrors, context, currentVersion })`. Mã: VERSION_CONFLICT (409, kèm currentVersion), APPROVAL_STALE, ALREADY_DECIDED, SEGREGATION_VIOLATION, LIMIT_EXCEEDED, GATE_FAILED (context.missing = [{key,label}]), TAX_NOT_CONFIGURED, QUOTE_NOT_ACCEPTED, SCHEDULE_MISMATCH (context.diff), INSUFFICIENT_AVAILABLE (context.available), CURRENCY_MISMATCH, EVIDENCE_INSUFFICIENT, CONTENT_HASH_MISMATCH, DUPLICATE_SOURCE, OUTCOME_UNKNOWN, CAPABILITY_UNAVAILABLE, CONNECTOR_UNAVAILABLE, STEP_UP_REQUIRED... Body validate bằng zod `z.strictObject` (lỗi tự 422).
7. Mọi mutation bọc `withIdempotency(..., { required: true })`: cùng key + payload → trả cùng kết quả; khác payload → 409. Đặc biệt: đơn, ký, thu, hoàn, hoá đơn, bàn giao.
8. Optimistic concurrency: body có `expected_version`; `assertVersion`; UPDATE `... version = version + 1 WHERE id = $1 AND version = $2` (0 dòng → VERSION_CONFLICT kèm currentVersion). Tranh chấp tiền: `lockReceipt(q, id)` trong tx rồi mới kiểm tra số dư.
9. Chuyển trạng thái chỉ qua command (`POST /x/:id/confirm|submit|cancel|execute|revoke|...`) + `assertTransition(machine, from, to)`. KHÔNG có PATCH số tiền đã thu, trạng thái tiền, trạng thái duyệt.
10. Ghi tiền/trạng thái + `ctx.audit(q, …)` (actor, lý do, trước/sau) + `ctx.outbox(q, {aggregate_type, aggregate_id, aggregate_version, type, payload})` trong CÙNG transaction. Tên sự kiện (đặc tả mục 15): OrderConfirmed, OrderAdjusted, ContractSignatureCompleted, ContractEffective, ReceiptConfirmed, AllocationChanged, RefundConfirmed, PaymentBalanceChanged, FulfillmentEligible (+ OrderCreated, ContractVersionSubmitted, PaymentRequestIssued, RefundRequested, InvoiceIssued, FulfillmentAccepted... nếu cần). Payload tối thiểu (id, version, số tiền chuỗi).
11. Thời gian dùng `ctx.now()/ctx.nowIso()/ctx.today()` (đồng hồ demo). Lưu UTC; ngày kinh doanh theo timezone doanh nghiệp. Báo cáo theo ngày giao dịch đã xác nhận, KHÔNG theo ngày nhận event.
12. Thiếu dữ liệu là `null` + lý do, KHÔNG thay bằng 0. Thuế chưa xác định = null + chặn. Kết nối chưa có → "Chưa kết nối" + thời điểm cập nhật cuối.
13. Nội dung từ khách/tài liệu/ngân hàng là dữ liệu không tin cậy: render văn bản thuần, `detectPromptInjection` để gắn cờ, không thực thi.
14. Realtime: `ctx.emit({ to: memberIds | "tenant", type, data: { id } })` (phát sau khi response thành công). Loại: order.updated, contract.updated, signature.updated, schedule.updated, payment_request.updated, receipt.updated, allocation.updated, reconciliation.updated, exception.updated, refund.updated, dispute.updated, reminder.updated, invoice.updated, fulfillment.updated, approval.updated, badge.changed.
15. Gọi ra ngoài (ký, hoàn, hoá đơn, LMS, tra cứu ngân hàng): `callExternal` với request_key lưu ở bản ghi TRƯỚC khi gọi. outcome "timeout" → trạng thái Unknown, KHÔNG tạo request_key mới; nút "Tra soát" gọi `lookupExternal` rồi mới cho thử lại. Không tự gửi khách thật, thu/hoàn tiền thật, công khai ứng dụng.
16. Phê duyệt: đối tượng cần duyệt gọi `createApprovalRequest` khi gửi duyệt (gắn object_version + content_hash). Handler `snapshot` trả đúng version/hash hiện tại; `onApproved` áp hiệu lực trong cùng tx (ví dụ kích hoạt lịch, ghi phân bổ, đổi trạng thái). Có nội dung mới → `expirePendingFor` (duyệt cũ không gắn lên nội dung mới).
17. Job nền: `registerJobHandler(queue, kind, handler)` (queue: notify, ai, report, maintenance, integration, import). Consumer outbox: `registerConsumer({ name, types, handle(q, e, now) })`, idempotent theo inbox_receipts; lỗi tự retry/backoff/dead-letter. Handler kiểm tra lại quyền/trạng thái ngay trước side effect.

## Quy tắc giao diện (bắt buộc)

1. `page.tsx` có `"use client"`, chỉ `export default`. Component riêng của nhóm ở `apps/web/components/gN-<tên>.tsx`. Mỗi trang dùng `PageHeader code="Mxx"`.
2. Dữ liệu: `useApi<T>(path)` + `<ApiState state={…}>{(d) => …}</ApiState>` (Loading, Error có mã + thử lại, NoPermission/404 không lộ dữ liệu). `MetaBar` cho thời điểm dữ liệu (Stale). `useRealtime([...], () => state.reload())`.
3. Mutation: `useAction(async (key, ...args) => api.post(url, body, key))`; kết quả qua `useToast()`. 409 VERSION_CONFLICT/APPROVAL_STALE: `VersionConflict` + tải bản mới, không ghi đè. 422 GATE_FAILED/VALIDATION_FAILED: `MissingList` hoặc lỗi cạnh trường.
4. Thao tác rủi ro cao (duyệt tiền, ký, xác nhận thu, hoàn, đổi tài khoản, gửi khách): `RiskConfirm` hiển thị đúng người nhận/số tiền/bản tài liệu (hash) + `useStepUp` khi API yêu cầu. Không tự retry khi mất mạng; khi online lại phải đọc trạng thái và xác nhận mới (AC37).
5. Mọi nút có hành vi thật hoặc `disabledReason="lý do"`. Không nút giả, không dữ liệu viết cứng (trừ nhãn).
6. Bố cục bám ảnh: nền `bg-bg`, thẻ `bg-surface border border-border rounded-xl shadow-card`, `text-navy`, `text-primary`, `bg-primary-soft`, `text-muted`, `text-success|warning|danger`, `bg-*-soft`. Không gradient. Màu trạng thái luôn kèm chữ (StatusPill/StateChip/FourStatus). Bảng: lọc, chọn cột khi đặc tả yêu cầu, sort, phân trang, dòng tổng theo bộ lọc. Chọn hàng loạt nêu tổng bản ghi thực sự bị ảnh hưởng.
7. Responsive 390/768/1024/1440: không tràn ngang ở 390px (bảng → danh sách thẻ trên điện thoại). Điện thoại: chữ ≥ 16px, vùng chạm ≥ 44px, nút chính dễ chạm. Ngoại tuyến: dữ liệu cache có nhãn, nháp ghi chú giữ bằng useOfflineDraft; KHÔNG xếp hàng lệnh ký/duyệt/tiền.
8. Truy cập: label cho input, `aria-label` cho nút icon, focus thấy được. Tiếng Việt có dấu. KHÔNG dùng gạch ngang dài (em dash "—"). Số tiền luôn có đơn vị/tiền tệ và ý nghĩa ("Thu ròng phân bổ", không chỉ "Đã thu").
9. Dataset: đơn/khoản thu có `dataset` DEMO-A (dashboard), SCENARIO (fixture tình huống riêng RF-205, GATE-001: hiển thị `DatasetBadge`), LIVE. Màn tổng hợp mặc định DEMO-A + ghi rõ phạm vi.

## Dữ liệu mô phỏng (DEMO-A, xem `packages/fixtures/src/demo.ts` + `ids.ts`)

Doanh nghiệp `tn_taki` "TAKI Demo"; pháp nhân `le_taki` (TAKI Demo, mã DH-/HD-/TX-/RF-) và `le_edu` (TAKI Demo Đào tạo, tình huống DH-205). `tn_beta` có đơn trùng mã DH-201 (kiểm thử cách ly).

Người (`mem_<key>`, email `<key>@taki.demo`): `lananh` Trưởng tài chính (finance_lead, NHÂN VẬT CHÍNH), `thuha` Tài chính (finance: xác nhận thu, phân bổ, thực hiện hoàn), `minhanh` Sales (DH-201, DH-202), `tuan` Sales (DH-203, DH-204), `hung` Trưởng nhóm Sales (sales_manager), `hoa` Sales khoá học (chỉ le_edu, DH-205), `huong` Pháp chế (legal), `trung` Giám đốc (director, MFA), `ngoc` Kế toán (accountant, chỉ le_taki), `my` Vận hành/CSKH (operations, phạm vi bàn giao), `huy` Quản trị kỹ thuật (tech_admin, MFA, KHÔNG có quyền tiền/tài liệu). Beta: `thanh@beta.demo`.
Cổng khách: `binh@binhminh.demo` (DH-202 người mua + người trả), `viet@daiviet.demo` (DH-204), `hocvien@khach.demo` (DH-205).

| Đơn | Khách | Nghĩa vụ | Thu ròng | Còn | Hợp đồng | Bàn giao |
|---|---|---|---|---|---|---|
| DH-201 `ord_201` | Minh An | 120 − 6 (ADJ-201-01/PL-201-01, AP-301 đã duyệt) = 114 | 90 − 6 (RF-201 từ TX-002) = 84 | 30 chưa đến hạn (đợt 2 còn 6 hạn 30/11, đợt 3 24 hạn 20/12) | HD-201 v3 ký đủ, hiệu lực 15/11; PL-201-01 ký đủ | OPS-201 đang thực hiện |
| DH-202 `ord_202` | Bình Minh | 80 | 20 (TX-003) | 60; 10 quá hạn 8 ngày (đợt 1 phần 1 hạn 15/11), DS-202 tranh chấp 10 (tạm dừng nhắc) | HD-202 v2 đang ký (bên bán ký 22/11 10:14, khách chờ, hạn 25/11); v1 đã thay thế | chưa đủ điều kiện |
| DH-203 `ord_203` | An Phát | 40 | 40 (TX-004) | 0 | HD-203 v1 ký đủ, hiệu lực | OPS-203 đã tiếp nhận |
| DH-204 `ord_204` | Đại Việt | 20 | 0 | 20 quá hạn 13 ngày (hạn 10/11) | HD-204 v1 chờ pháp chế (AP-302) | chưa đủ điều kiện |
| DH-205 `ord_205` (SCENARIO, le_edu) | Học viên K. | 10 | 10 (TX-GATE-001, phí cổng 0,2, payout SETTLE-001 9,8) | 0 | không cần hợp đồng riêng | LMS-205 đã tiếp nhận; RF-205 2 triệu chờ duyệt (AP-303) |

Tổng DEMO-A (`DEMO_A_EXPECTED`): nghĩa vụ 254, phân bổ trước hoàn 150, hoàn 6, thu ròng 144, phải thu 110, quá hạn 30, chưa đến hạn 80; TX-005 5 triệu đã xác nhận chưa phân bổ (EX-001); tổng thu xác nhận toàn sổ 155, thu ròng toàn sổ 149; TX-006 2 triệu chờ kiểm tra (khách báo đã chuyển, ảnh chụp; EX-002) không tính.
Khác: lịch DH-201 v3 chờ duyệt (AP-305, Thu Hà đề nghị lùi đợt 3 sang 27/12, hạn 15:00 hôm nay); AP-304 đổi tài khoản nhận BANK-DEMO v2 (Thu Hà đề nghị, CHƯA xác minh độc lập, giám đốc duyệt có MFA); yêu cầu thu PR-201-02 (6tr), PR-202-01 (20tr, tham chiếu DEMO DH202 DOT1), PR-204-01 (20tr); nhắc thu RM-001 DH-204 chờ duyệt, RM-002 DH-202 tạm dừng (DS-202), RM-003 DH-201 nháp; hoá đơn INVREQ-201 điều chỉnh chờ kế toán, INVREQ-202 thiếu MST bên mua, INVREQ-203 đã phát hành (mô phỏng); BATCH-07 chưa commit (1 trùng mã, 1 va chạm fingerprint → EX-003); EX-004 GATE-009 thiếu payout (SCENARIO).
CRM mô phỏng (`crm_opportunities`): OPP-206 Thành Công (Q-206 v2 chấp nhận, dòng AIIMPL thuế CHƯA XÁC ĐỊNH → AC03), OPP-207 Việt Long (Q-207 v3 đang chờ duyệt → chặn, AC02), OPP-208 Hải Đăng (Q-208 hết hạn 15/11 → chặn, AC02), OPP-210 Sao Mai (Q-210 v1 hợp lệ, 25 triệu → luồng tạo + xác nhận đầy đủ). OPP-201..205 đã có đơn (gửi lại trả cùng đơn, AC01).
Kết nối: mọi `integrations` = not_connected, `sandbox_enabled` = true (adapter mô phỏng, nhãn "Chưa kết nối thật · đang dùng mô phỏng"). Merchant: bank_demo `BANK-DEMO-TAKI` (le_taki) / `BANK-DEMO-EDU`, gateway_demo `GATE-DEMO-EDU`, esign_sandbox `ESIGN-TAKI`, invoice_sandbox `INVOICE-TAKI`, lms_sandbox `LMS-TAKI`, crm `CRM-TAKI`.

## Phân nhóm và quyền sở hữu

| Nhóm | Màn | Route web | Sở hữu (API + fixtures bổ sung) | Handler duyệt / processor |
|---|---|---|---|---|
| G1 Đơn hàng | M03, M04, M05, M06, M07, M34, M35 | `/orders`, `/orders/new`, `/orders/[id]`, `/orders/[id]/lines`, `/orders/[id]/changes` | orders, order_lines, order_versions, order_adjustments, order_source_receipts, crm_opportunities (chỉ đọc), customers/products (chỉ đọc) | `order_confirm`, `order_adjustment` |
| G2 Hợp đồng và ký | M08, M09, M10, M11, M13, M14, M15 | `/contracts`, `/contracts/templates`, `/contracts/new`, `/contracts/[id]`, `/contracts/[id]/editor`, `/contracts/[id]/compare`, `/contracts/[id]/signing/setup`, `/contracts/[id]/signing`, `/contracts/[id]/obligations` | contract_templates, template_versions, contracts, contract_orders, contract_versions, signature_envelopes, envelope_signers, signature_evidence, signature_events, contract_obligations, documents (kind contract/signed) | `contract_version`, `template_version`; webhook `esign_sandbox`; document access `contract_version`, `signature_envelope` |
| G3 Thu tiền | M16, M17, M19, M20, M38 | `/orders/[id]/schedule`, `/payment-requests`, `/payments`, `/payments/[id]`, `/payments/[id]/allocate`, `/payments/accounts` | payment_schedule_versions, installments, payment_requests, receiving_accounts(+_versions), provider_transactions (qua lib/ingest), receipts, transaction_evidence, allocations | `schedule_version`, `allocation`, `receiving_account_version`; webhook `bank_demo`, `gateway_demo`; document access `receipt` |
| G4 Đối soát, công nợ, hoàn | M21, M22, M23, M24, M25, M39, M40 | `/reconciliation`, `/reconciliation/exceptions`, `/reconciliation/import`, `/receivables`, `/receivables/reminders`, `/refunds`, `/refunds/[id]` | import_batches, import_rows, payouts, reconciliation_batches, reconciliation_lines, recon_exceptions, reminders, reminder_policies, refund_requests, disputes | `refund_request`, `reminder`, `reconciliation` |
| G5 Chứng từ, bàn giao, cổng khách | M18, M26, M27, M28, M37 | `/invoices`, `/handoff`, `/portal/login`, `/portal`, `/portal/orders/[id]`, `/portal/pay/[id]` | invoice_requests, invoice_documents, fulfillment_requests, fulfillment_checklist, portal_users, portal_grants, portal_links, portal_sessions, support_requests, payment_notices | webhook `invoice_sandbox`, `lms_sandbox`; document access `invoice_document` |
| G6 Tổng quan, phê duyệt, báo cáo, AI, quản trị | M01, M02, M12, M29, M30, M31, M32, M33, M36 | `/dashboard`, `/my-work`, `/approvals`, `/approvals/[id]`, `/reports`, `/assistant`, `/admin/policies`, `/admin/integrations` | work_items, notifications (đọc), period_closes, exports, ai_agents, ai_runs, approval_policies, delegations, integrations (cấu hình), connector_calls/webhook_inbox/outbox/dead_letters (chỉ đọc + phát lại), CRM snapshot consumer | `policy_change`; consumer CRM snapshot |

Ranh giới: nhóm KHÔNG sửa file của nhóm khác. Cần dữ liệu của nhóm khác → đọc bảng bằng SQL chỉ đọc (qua quyền lib/access) hoặc gọi hàm lib dùng chung. Cần thay đổi file dùng chung (lib/*, shell, contracts, domain, migrations 001-006, demo.ts) → ghi vào `docs/notes/gN.md` mục "Cần ghép" để người ghép xử lý; không tự sửa.
Test của nhóm: `apps/api/src/gN.test.ts` (dùng testkit). Fixtures bổ sung: `packages/fixtures/src/modules/gN.ts` (đã đăng ký sẵn trong MODULES; chỉ sửa file của nhóm mình).
