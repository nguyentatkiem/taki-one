# Hướng dẫn phát triển TAKI Đối tác · CTV · Affiliate (App 10 · Partner OS)

Tài liệu cho người và agent viết module. Đọc hết trước khi code. Ghi chú bàn giao của từng nhóm: `docs/notes/g1.md` … `docs/notes/g6.md`.

- Nguồn nghiệp vụ: `docs/spec/TAKI_10_DOI_TAC_CTV_AFFILIATE_DAC_TA.md` (20 mục: 15 chuyển trạng thái, 16 mô hình dữ liệu + API, 17 quyền, 18 danh mục 40 màn, 19 AC01–AC40, 20 dữ liệu mẫu). `docs/spec/MASTER_PROMPT_TRIEN_KHAI.txt` là quy tắc BẮT BUỘC. `docs/spec/screens.json`, `acceptance_tests.json`, `demo_fixture.json` (DEMO-A), `policy_demo.json`, `api_contract.yaml` (OpenAPI đề xuất, 16 path), `reference_engine.py`.
- **Dữ liệu mẫu từng màn đã chép ra chữ: `docs/spec/SCREENS_CATALOG.md`** (bố cục, nhãn, số, mã của 40 ảnh). Ảnh gốc: `docs/spec/ui/Mxx.jpg` (M01–M32 máy tính 1440px, M33–M40 điện thoại 390px). Ảnh là định hướng bố cục; đặc tả là nguồn chính. Số liệu lấy từ API, KHÔNG viết cứng trong JSX.
- Danh mục màn + đường dẫn: `apps/web/lib/screens.ts` (trang `/screens`).

## Chạy

- `pnpm dev`: API `127.0.0.1:3931` (Fastify, PGlite `.data/pglite`, worker nhúng) + web `127.0.0.1:3930` (Next.js 16, rewrite `/api/v1` → API). **Agent nhóm KHÔNG chạy `pnpm dev` hay `pnpm db:reset`** (người ghép làm); chỉ chạy test và tsc.
- `pnpm test`: toàn bộ test. Một file: `npx vitest run apps/api/src/g3.test.ts`. Kiểu: `npx tsc --noEmit -p apps/api` và `npx tsc --noEmit -p apps/web`.
- Đăng nhập demo (`packages/fixtures/src/world.ts`): nhân viên `<key>@taki.demo`, đối tác `minhan|anphat|thuha|hoangnam@doitac.demo`, mật khẩu chung `Taki@2026demo`, MFA/step-up `246810` (thao@, trung@, huy@ bật MFA). Đồng hồ demo neo **10:00 thứ Ba 24/11/2026 giờ VN** (`2026-11-24T03:00:00Z`, = `as_of` của DEMO-A).

## Hai loại phiên (BẮT BUỘC hiểu)

- **Nhân viên**: cookie `taki_pos_sid`, mọi route `/api/v1/...` TRỪ `/api/v1/portal/*`. `ctx.actorKind = "staff"`, `ctx.partner = null`, quyền theo vai trò (`packages/contracts/src/permissions.ts`).
- **Đối tác**: cookie `taki_pos_psid`, CHỈ route `/api/v1/portal/*`. `ctx.actorKind = "partner"`, `ctx.partner = {id, code, name, kind, status}` lấy từ phiên; `ctx.perms` RỖNG. Route cổng KHÔNG nhận partner_id từ URL/body; luôn lọc `partner_id = ctx.partner.id` (dùng `portalPartner(ctx)`). Đối tượng không thuộc đối tác → 404 NOT_FOUND nhất quán (AC02) + `auditDenied`.
- Server (`apps/api/src/server.ts`) đã chặn chéo cookie: token đối tác gọi endpoint quản trị → 401; phiên nhân viên gọi `/api/v1/portal/*` → 401.
- Web: nhân viên ở `app/(app)/...` (khung `components/shell.tsx`, `useSession()`), đối tác ở `app/(portal)/p/...` (khung `components/portal-shell.tsx`, `usePortal()`; KHÔNG dùng `useSession`/`PageHeader` trong cổng, dùng `PortalHeader`, `PortalCard`, `PortalPrimary`, `usePortalStepUp`).

## Cấu trúc

```
packages/contracts   errors.ts (ERROR_CODES + DomainError: VALIDATION_FAILED, CONSENT_REQUIRED, TERMS_NOT_ACCEPTED, MEMBERSHIP_INACTIVE, URL_BLOCKED, POLICY_OVERLAP,
                     ATTRIBUTION_LOCKED, PENDING_DATA, REFUND_EXCEEDS_BASIS, INSUFFICIENT_BALANCE, PAYOUT_BLOCKED, PROFILE_UNVERIFIED, PERIOD_LOCKED, VERSION_CONFLICT,
                     APPROVAL_STALE, SEGREGATION_VIOLATION, IDEMPOTENCY_CONFLICT, OUTCOME_UNKNOWN, REVOKED, FILE_REJECTED, TOOL_DENIED, CAPABILITY_UNAVAILABLE...),
                     permissions.ts (PERMISSIONS, ROLES: owner, channel_manager, sales, reconciler, approver, finance, risk_officer, auditor, tech_admin; PERMISSION_MATRIX; AI_FORBIDDEN_ACTIONS),
                     enums.ts (nhãn {label,tone}: PARTNER_KIND, PARTNER_STATUS, APPLICATION_STATE, MEMBERSHIP_STATE, POLICY_STATE, PROGRAM_STATE, ATTRIBUTION_STATE, ATTRIBUTION_RULE,
                     COMMISSION_STATE, LEDGER_TYPE, BUCKET, LEAD_STATE, LEAD_PUBLIC_RESULT, PERIOD_STATE, STATEMENT_STATE, DISPUTE_STATE, DISPUTE_CATEGORY, ADJUSTMENT_STATE,
                     BATCH_STATE, PAYOUT_LINE_STATE, PROFILE_STATE, RISK_STATE, ASSET_STATE, LINK_STATE, SOURCE_EVENT_STATUS, CONNECTOR_STATUS, APPROVAL_STATE; labelOf),
                     schemas.ts (zReason, zDate, zIsoTime, zPeriod, zMinor (tiền nguyên), zBps, zCurrency, zEvidenceRefs, zListQuery)
packages/domain      commission.ts: toMinor, commissionTarget({eligible, collected, refunded, rateBps}) → {basis, target}, cumulativeDelta, divRoundHalfUp,
                     LEDGER_RULES, validateEntry, projectBalances(entries) (bất biến net = H + A + R + P − Recoverable), planReversal, allocateLargestRemainder,
                     decideAttribution(candidates, confirmedAt, policy) → {state locked|none|pending_review, rule, winner, considered[]}, checkLandingUrl, containsPii,
                     maskPhone, maskEmail, maskAccount, vnd("800000") → "800.000 đ", vndShort → "2,2 triệu". state.ts (MACHINES + assertTransition: application,
                     membership, policy, attribution, statement, period, batch, payout_line, dispute, risk, adjustment, profile, approval). safety.ts (detectPromptInjection,
                     redactPii, toCsv chống công thức CSV, scrubTelemetry). server.ts (contentHash(obj) "sha256:…", signWebhook/verifyWebhook, newToken/tokenHash).
packages/db          migrations 001 (định danh, phiên kind staff|partner, job, outbox, audit), 002 (org, members kind employee|partner + partner_id, approval_policies,
                     service_flags, integrations, webhook_inbox), 003_partner.sql (TOÀN BỘ nghiệp vụ, đọc kỹ tên cột), 090 RLS.
packages/fixtures    world.ts (người, vai trò, tài khoản đối tác, kết nối), demo.ts (DEMO-A: sổ dựng bằng hàm lõi), ids.ts, modules/gN.ts (bổ sung của nhóm)
packages/runtime     writeAudit, writeOutbox, jobs (enqueueJob, registerJobHandler), outbox consumer, scheduler
packages/design-system Button(variant primary|secondary|ghost|danger|warning|link, size, icon, loading, disabledReason), StatusBadge(tone), Card, Skeleton, LoadingBlock,
                     EmptyState, ErrorState, ForbiddenState, Notice, Tabs, KeyValue, ProgressBar, Modal, Drawer, ConfirmDialog, useToast, MetricCard, DataTable,
                     DataFreshness, HBarCompare, StackedBar, Field, Input, Select, Textarea, Checkbox, Toggle, SegmentedControl, AuditTimeline, AIResponse, CheckList,
                     EvidencePanel, ApprovalDiff. ĐỌC chữ ký props trong packages/design-system/src/*.tsx trước khi dùng.
apps/api/src
  context.ts   req.ctx: tenant, member {id, kind, partner_id…}, roles, perms, actorKind, partner, requirePartnerSession(), q(), tx(), has(), require(), requireAny(),
               requireStepUp(), audit(q,…), outbox(q,…), emit({to, type, data}), meta({...}), setting(k, fb), now()/nowIso()/today()
  http.ts      sendOk, problem, pageOf, pickSort, sortRows, iso, ymd/dateStr, num, numOrNull. Lỗi DB "TAKI_INVARIANT" → 409; vi phạm CHECK 23514 → 422.
  lib/access.ts     QUYỀN BẢN GHI (nguồn duy nhất): visiblePartnerIds(ctx) "all"|ids, partnerFilter(ctx, col), canSeePartner, requirePartner(ctx, idOrCode) (404 ngoài phạm vi),
                    portalPartner(ctx), requireLine(ctx, lineOrOrder) (cổng: chỉ dòng ghi nhận cho mình), requirePayoutProfileRead(ctx) (admin kỹ thuật bị chặn, AC03),
                    auditDenied(ctx, type, id, summary), maskCustomerForPartner(row)
  lib/ledger.ts     SỔ (nguồn duy nhất ghi bút toán): postEntry(q, tenant, {partner_id, order_line_id, type, amount, from_bucket, to_bucket, source_key, …}) idempotent theo
                    source_key (cùng key khác nội dung → IDEMPOTENCY_CONFLICT); periodFor(q, at) (kỳ chốt → kỳ mở + period_of_origin); lineBalances; lineSources;
                    blockingReason(q, line); maturityOf(line, at); recomputeLine(q, tenant, lineId, {sourceKey, sourceRef, actorId, at, originAt}) (target lũy kế, delta,
                    đảo Holding → Available → Reserved: ngoại lệ reversal_on_reserved → Paid: Recover + recoverables); releaseDue(q, tenant, at, actor, lineIds?) (AC27);
                    partnerBalances(q, ids?); verifyProjection(q) (dựng lại từ sổ so với projection). Projection partner_balances/line_balances do TRIGGER DB cập nhật,
                    CHECK không âm (reserve vượt số dư → lỗi 23514 → bắt và ném INSUFFICIENT_BALANCE). KHÔNG UPDATE/DELETE commission_entries.
  lib/engine.ts     Bộ xử lý sự kiện nguồn: OrderConfirmed (snapshot dòng, ghim policy tại order_confirmed_at, gatherEvidence + decideAttribution, writeAttribution),
                    ReceiptReconciled (phân bổ theo dòng; thiếu phân bổ → pending_data AC23), LineAllocationChanged, RefundConfirmed. policyAt(q, programId, at),
                    attributionPolicyOf(rule), gatherEvidence(q, customerRef, confirmedAt, couponCode?), writeAttribution(q, tenant, lineId, {...}) (revision mới bất biến).
  lib/source-events.ts  inbox sự kiện nguồn: acceptSourceEvent, processInbox (chuỗi chờ predecessor), registerSourceHandler(type, fn). POST /api/v1/source-events (ký HMAC
                    producer), POST /api/v1/sandbox/source-events {event_id, aggregate_id, aggregate_version, occurred_at, schema_version, correlation_id, event_type,
                    payload, process_now?} (demo, quyền source.ingest/admin.integrations) — dùng trong test để mô phỏng App 05.
  lib/membership.ts loadMembership, membershipBlocker, assertMembershipUsable(q, membershipIdOrCode, at, partnerId?) (AC06, AC07: Active + đã chấp thuận đúng phiên bản)
  lib/approvals.ts  registerApprovalHandler(object_type, {label, current(q,a) → {hash, revision}, onApproved, onRejected?, link}), createApproval(q, ctx, {...}),
                    markStale(q, ctx, type, id, reason), decideApproval(ctx, id, {decision, expected_hash, reason}) (maker ≠ checker SEGREGATION_VIOLATION, vai trò từ
                    approval_policies, step-up khi policy yêu cầu, hash lệch → APPROVAL_STALE). approval_policies object_type: application, policy_version, adjustment,
                    payout_batch, payout_profile.
  lib/connectors.ts callExternal / lookupExternal / setExternalState / assertCallable — adapter MÔ PHỎNG cho crm|app05|app06|workspace|people. Chế độ timeout
                    (integrations.simulate[op] qua POST /integrations/:kind/simulate): timeout → Unknown, tra cứu external_ref TRƯỚC khi gửi lại.
  lib/webhook.ts    POST /api/v1/webhooks/:provider (crm, app05): chữ ký HMAC + timestamp ±5 phút, inbox trước ACK; registerWebhookProcessor(provider, fn)
  lib/codes.ts      nextCode(q, tenant, "PB") → "PB-002" (prefix đã seed: P, AP, MB, RF, LNK, LED, ST, PB, CASE, RISK, ADJ, LD, AR, EXC, RCV, APR, PAY, AS, CP, PRG, QA, PBL)
  lib/secure.ts     encryptAccount(secret, number), decryptAccount, accountFingerprint (khoá: ctx.config.payoutProfileKey). UI chỉ đuôi 4 số.
  lib/notify.ts     notify(q, {tenant_id, member_ids, category, kind, title, link, object_type, object_id, actor_member_id, at, dedupe_key}) — dùng cho cả thành viên đối tác
  lib/idempotency.ts withIdempotency(req, reply, "METHOD /path", handler, { required: true })
  lib/common.ts     assertVersion(current, expected, what), membersLite(ctx, ids) → Map, lite(map, id)
  routes/core.ts    /jobs/:id, /stream + /portal/stream (SSE), /members/picker?role=, /reference (mọi nhãn), /notifications (+/portal/notifications), /badges,
                    /source-events (+/inbox, /:id/replay), /sandbox/source-events, /integrations/:kind/simulate
  routes/modules/gN.ts  route của nhóm GN (có thể tách gN-*.ts, import trong gN.ts)
  testkit.ts   createTestApp(), idem(), t.login(email, {stepUp?}), t.loginPartner(email, {stepUp?}), agent.get/post/patch/put/del, t.drain() (chạy job + outbox),
               t.clock.advance(phút), t.sourceEvent(env, {badSignature, ageSeconds, account}), t.webhook(provider, event, {badSignature, ageSeconds}), t.db, t.config
apps/web
  app/(app)/<route>/page.tsx   màn nhân viên trong AppShell
  app/(portal)/p/<route>/page.tsx  màn cổng đối tác trong PortalShell
  components/page.tsx   PageHeader({code: "M05", title, subtitle, actions, breadcrumb, badges}), ApiState, MetaBar, SectionGrid
  components/common.tsx Avatar, PersonLabel, MemberPicker({value, onChange, role}), StatusPill, StateChip({map, value}), Money({minor}) (null → "Chưa xác định"),
                        MoneyShort, BucketRows({balances}), MaskedAccount, SimpleTable({head, rows}), SourceRef, DemoDataBadge, NotConnected, HashText, VersionConflict,
                        MissingList, EmptyHint, NoteBox({tone info|warning}), StepUpDialog/useStepUp (nhân viên), RiskConfirm, useOfflineDraft, TimeText, SearchBox, StatTile
  components/portal-shell.tsx PortalHeader({code, title}), PortalCard, PortalPrimary (nút chính full width), usePortalStepUp, PORTAL_TABS
  lib/api.ts            useApi<T>(path), useAction (Idempotency-Key tự sinh, chống double-click), useUrlState, qs, api.get/post/patch/put/del, apiFetch, ApiError
  lib/session.tsx       useSession() → {session.current {tenant, member, roles, role_labels, permissions, step_up_valid_until}, can(p), canAny(...)} (CHỈ nhân viên)
  lib/portal-session.tsx usePortal() → {me {partner, member, programs, step_up_valid_until, now}} (CHỈ cổng)
  lib/realtime.tsx      useRealtime(["payout.updated", ...], handler), useOnline()
  lib/format.ts         dmy, dm, timeOf, dueHint, pct, fileSize
```

## Schema (đọc kỹ `packages/db/migrations/003_partner.sql`, tên cột phải đúng)

programs, policy_versions (scope_key, rule_json, content_hash, state, effective_from/to; trigger chặn chồng hiệu lực + chặn sửa nội dung bản đã phát hành), tier_rules,
partner_tiers, agreements, partners, partner_applications (+ application_revisions bất biến), partner_memberships (+ membership_events), agreement_acceptances, landings,
campaigns, assets (+ asset_usages), referral_links, coupons, touchpoints (click/coupon_applied/utm, consent), tracking_gaps, referrals (lead), crm_customers (CHỈ máy chủ dùng tra
trùng, KHÔNG trả ra cổng), lead_cases, periods, order_lines (snapshot + ghim policy/attribution/membership; maturity: service_eligible, hold_until), receipt_allocations,
refund_allocations, source_event_inbox, source_aggregates, attribution_decisions (bất biến theo revision), attribution_reviews, commission_entries (APPEND-ONLY, CHECK
loại/bucket, unique source_key; trigger cập nhật partner_balances, line_balances; trigger chặn ghi vào kỳ đã chốt), commission_exceptions, recoverables, statements
(+ statement_responses), disputes, attachments, adjustments, risk_cases, payout_profiles (account_cipher, account_last4, fingerprint, profile_version), payout_settings
(NULL/false = chưa xác nhận → chặn gửi), payout_batches, payout_lines (items jsonb [{order_line_id, amount_minor}], external_ref unique), payment_attempts,
payout_status_events, approvals (+ approval_decisions), ai_conversations, code_sequences.
- Cần cột/bảng mới: tạo `packages/db/migrations/05N_gN.sql` (N = số nhóm, ví dụ `051_g1.sql`) chỉ `ALTER TABLE … ADD COLUMN` nullable hoặc bảng mới có `tenant_id`, kết thúc `SELECT taki_enable_rls();`.
- Tiền là `bigint` (đọc ra bằng `::text` rồi `BigInt()`/`toMinor()`; trả JSON dạng CHUỖI số nguyên, ví dụ `"800000"`). KHÔNG dùng float, KHÔNG `Number()` để cộng tiền.

## Quy tắc API (bắt buộc, theo MASTER_PROMPT)

1. Route dưới `/api/v1/...` (hợp đồng nội bộ đề xuất theo api_contract.yaml, giữ đúng tên field của contract khi có). Tenant/principal lấy từ `req.ctx`; KHÔNG nhận tenant_id, partner_id của phiên cổng hay vai trò từ body/query.
2. Quyền vai trò: `ctx.require("perm")`. Quyền bản ghi: CHỈ qua `lib/access.ts`. Ngoài phạm vi đọc → 404 NOT_FOUND (không lộ tên, số lượng, tổng). Áp cho danh sách, đếm, tổng, tìm kiếm, export, AI, job.
3. KHÔNG gọi `ctx.q`, helper access, `membersLite`… bên trong `ctx.tx(async (q) => …)`: PGlite một kết nối sẽ treo (client ném lỗi). Đọc trước, rồi mở transaction chỉ dùng `q`. Hàm nhận `q` (ledger.*, engine.*, approvals.createApproval/markStale, connectors, notify, ctx.audit, ctx.outbox, nextCode) gọi được trong transaction.
4. INSERT ghi `tenant_id = ctx.tenant.id`. SELECT không cần lọc tenant (RLS lo) nhưng phải lọc quyền bản ghi.
5. Response: `sendOk(reply, data, ctx.meta({ as_of, freshness, completeness, warnings, missing_reasons }))`. Danh sách dài dùng `pageOf` (tổng là tổng TRONG quyền). Số liệu tổng hợp luôn có `as_of`, kỳ, currency, mẫu số.
6. Lỗi: `throw new DomainError("CODE", "thông điệp tiếng Việt", { fieldErrors, context, currentVersion })`. Body validate bằng zod `z.strictObject` (lỗi tự 422).
7. Mọi mutation bọc `withIdempotency(..., { required: true })`: cùng key + payload → trả cùng kết quả; khác payload → 409.
8. Concurrency: body có `expected_version`/`expected_revision`/`expected_hash`; UPDATE `... WHERE id = $1 AND version = $2` (0 dòng → VERSION_CONFLICT kèm currentVersion). Không ghi đè im lặng.
9. Chuyển trạng thái chỉ qua command (`POST /x/:id/submit|decide|approve|dispatch|...`) + `assertTransition(machine, from, to)`. KHÔNG có PATCH status từ client.
10. Ghi trạng thái + `ctx.audit(q, …)` (actor, lý do, trước/sau, KHÔNG số tài khoản đầy đủ/PII) + `ctx.outbox(q, {aggregate_type, aggregate_id, aggregate_version, type, payload})` trong CÙNG transaction. Sự kiện App 10 phát (đặc tả mục 13): PartnerActivated, AttributionLocked, CommissionPosted, StatementFinalized, DisputeOpened, PayoutRequested (+ loại khác nếu cần). Payload tối thiểu (id, version).
11. Thời gian dùng `ctx.now()/ctx.nowIso()/ctx.today()` (đồng hồ demo). Lưu UTC; kỳ đối soát theo Asia/Ho_Chi_Minh.
12. Thiếu dữ liệu/cấu hình là `null` + lý do ("Chưa xác định", "Chưa cấu hình", "Chưa kết nối"), KHÔNG thay bằng 0 hay đoán. Tỷ lệ, thời hạn trong policy là VÍ DỤ (demo_only); cấu hình chưa xác nhận → trạng thái "chưa sẵn sàng" cho đúng hành động, vẫn cho xem nháp/mô phỏng.
13. Nội dung đối tác gửi (mô tả khiếu nại, tệp, ghi chú) là dữ liệu KHÔNG đáng tin: render văn bản thuần, `detectPromptInjection` để gắn cờ, không thực thi.
14. Realtime: `ctx.emit({ to: memberIds | "tenant", type, data: { id } })`. Loại: partner.updated, application.updated, policy.updated, lead.updated, attribution.updated, commission.updated, statement.updated, dispute.updated, payout.updated, risk.updated, badge.changed.
15. Gọi ra ngoài (App 05 chi trả, CRM): `callExternal` với request_key = external_ref lưu ở bản ghi TRƯỚC khi gọi. HTTP 200/ok chỉ là "đã tiếp nhận", KHÔNG phải Paid. outcome "timeout" → unknown, KHÔNG tạo key mới; lần sau `lookupExternal` rồi mới cho gửi lại.
16. Engine: thay đổi tiền CHỈ qua `recomputeLine`/`postEntry` với source_key nghiệp vụ ổn định (event_id, adjustment id, payout line id). Không tính lại bằng tay trong route.

## Quy tắc giao diện (bắt buộc)

1. `page.tsx` có `"use client"`, chỉ `export default`. Component riêng của nhóm ở `apps/web/components/gN-<tên>.tsx`. Mỗi trang nhân viên dùng `PageHeader code="Mxx"`; trang cổng dùng `PortalHeader code="Mxx"`.
2. Dữ liệu: `useApi<T>(path)` + `<ApiState state={…}>{(d) => …}</ApiState>`. Trạng thái: Loading, Empty, Error (mã + thử lại), NoPermission/404 (không lộ dữ liệu), PendingData, Conflict (409 → `VersionConflict`/tải lại), Offline (`useOnline`), StaleSource (as_of cũ, kết nối "Chưa kết nối"), lỗi retry.
3. Mutation: `useAction(async (key, ...args) => api.post(url, body, key))`; kết quả qua `useToast()`. 422 → `MissingList`/lỗi cạnh trường, GIỮ bản nháp (không báo thành công giả).
4. Duyệt, gửi chi, xác nhận bảng kê, đổi tài khoản: `RiskConfirm`/`ConfirmDialog` hiển thị phạm vi (số tiền, hash, người nhận, phiên bản). Không tự retry khi mất mạng; quyết định cần online + đúng hash.
5. Mọi nút có hành vi thật hoặc `disabledReason="lý do"`. Không nút giả, không dữ liệu viết cứng (trừ nhãn). Tiền hiển thị bằng `Money`/`MoneyShort` (chuỗi số nguyên).
6. Bố cục bám ảnh + SCREENS_CATALOG: nền `bg-bg` (#F3F6FC), thẻ `bg-surface border border-border rounded-xl shadow-card`, `text-navy` (#142B50), `text-primary` (#1260E8), `bg-primary-soft`, `text-muted`, `text-success|warning|danger`, `bg-*-soft`. KHÔNG gradient. Màu trạng thái luôn kèm chữ. Bảng: lọc, sort, tổng trong quyền.
7. Responsive 390/768/1024/1440: không tràn ngang ở 390px (bảng → danh sách thẻ trên điện thoại hoặc `overflow-x-auto` trong thẻ). Cổng `/p/...`: cột `max-w-md`, chữ ≥ 16px, vùng chạm ≥ 44px, nút chính `PortalPrimary` full width ở đáy nội dung, hộp ghi chú (vàng/xanh) như ảnh.
8. Truy cập: label cho input, `aria-label` cho nút icon, focus thấy được. Tiếng Việt có dấu. KHÔNG dùng gạch ngang dài "—" trong nội dung hiển thị. Không dùng `dangerouslySetInnerHTML`.
9. Nhãn "Dữ liệu mô phỏng" ở nơi số liệu demo; kết nối chưa có → `NotConnected` ("Chưa kết nối"), không hiển thị thành công giả. Link `.test` là minh hoạ, "Tracking: Chưa triển khai".

## Dữ liệu mô phỏng DEMO-A (`packages/fixtures/src/demo.ts`, `world.ts`)

Doanh nghiệp `tn_taki` "TAKI Demo" (thẻ "Kênh đối tác"); `tn_beta` có đơn trùng mã O-001 (`BETA-O-001-L1`, cách ly AC01).
Nhân viên (`mem_<key>`): **lananh** Quản lý đối tác (channel_manager + reconciler, NHÂN VẬT CHÍNH, reviewer AP-001, người lập PB-001), hung Trưởng kinh doanh (channel_manager: thẩm định độc lập, quyết định tranh chấp lead), mai Vận hành đối soát (reconciler, maker thứ hai, lập ST-001/ST-002), thao Kế toán trưởng (approver, MFA: duyệt lệnh chi/điều chỉnh, xác minh tài khoản), quang Tài chính (finance: gửi App 05), minhanh Sales (sales owner các lead), khoa Kiểm soát rủi ro (RISK-008), trung Giám đốc (owner, MFA: duyệt chính sách), hoa Kiểm soát nội bộ (auditor), huy Admin kỹ thuật (tech_admin, MFA, KHÔNG đọc tài khoản nhận tiền). Beta: thanh@beta.demo.
Đối tác (`ptn_00n`, mã P-00n; thành viên cổng `mem_p00n`; membership `mb_00n` MB-00n PRG-01 active, đã chấp thuận AGR-001 v1): P-001 Minh An CTV, P-002 An Phát doanh nghiệp, P-003 Thu Hà affiliate, P-004 Hoàng Nam affiliate.
Chương trình PRG-01 "Đào tạo AI" (prg_01, active, landing host learn.example.test), PRG-02 "Coaching" (draft). POL-01 v1 (`pol_01_v1`, active từ 01/10/2026, rate 1000 bps, lead 14 ngày, click 30 ngày, hold_days null, demo_only). AGR-001 v1. CP-001 (landing LDG-01 https://learn.example.test/ai), AS-001..004, LNK-001 (P-001, https://go.example.test/r/demo-p001), LNK-003 (P-003), coupon MA-DEMO/AP-DEMO/HA-DEMO. Tier BRONZE/SILVER/GOLD ngưỡng chưa cấu hình.

| Đơn (dòng `O-00n-L1`) | Đối tác | E | Thu | Hoàn | Attribution | Sổ |
|---|---|---|---|---|---|---|
| O-001 | P-001 | 10tr | 10tr | 0 | locked (lead RF-001) | LED-E01 Earn 1.000.000 → LED-L01 Release → LED-V01 Reserve 800.000 (PB-000) → LED-S01 Settle 800.000 (PAY-001); Available 200.000 |
| O-002 | P-001 | 6tr | 3tr | 0 | locked (lead RF-002) | LED-E02 Earn 300.000 Holding (dịch vụ chưa đạt) |
| O-003 | P-002 | 4tr | 4tr | 0 | locked (coupon AP-DEMO) | LED-E03 400.000 → LED-L03 Release |
| O-004 | P-002 | 5tr | 5tr | 3tr (REF-004) | locked (coupon AP-DEMO) | LED-E04 500.000 → LED-L04 Release → LED-R04 Reverse 300.000 |
| O-005 | P-003 | 3tr | 3tr | 0 | locked (click LNK-003) | LED-E05 300.000 Holding |
| O-006 | P-003 | 2tr | 0 | 0 | locked (click) | không Earn (chưa thu) |
| O-007 | (không) | 2tr | 2tr | 0 | none (chỉ UTM) | không Earn |
| O-008 | P-004 | 1tr | 1tr | 0 | risk_review (RISK-008) | không Earn |
| O-009 | P-001 | 2tr | 0 | 0 | locked, đơn huỷ | không Earn |
| O-010 | (chưa) | 1,5tr | 1,5tr | 0 | pending_review (RF-010 P-004 vs RF-011 P-003, LD-010, CASE-010) | không Earn |

Tổng: Earn 2.500.000 · Reverse 300.000 · ròng 2.200.000 = Holding 600.000 + Available 800.000 (P-001 200.000, P-002 600.000) + Reserved 0 + Paid 800.000. Cơ sở thu trước hoàn 25tr, hoàn 3tr, ròng 22tr.
Kỳ 2026-10 đã chốt (không có bút toán), 2026-11 đang mở. ST-001 (P-001) và ST-002 (P-002) nháp. PB-000 lịch sử (closed). PB-001 nháp gross 800.000 (P-001 200.000 từ O-001; P-002 400.000 O-003 + 200.000 O-004), net null, blocking tax_not_configured + payout_eligibility_not_confirmed; payout_settings chưa xác nhận. Tài khoản nhận tiền P-001 v1 •••• 4821 và P-002 v1 •••• 7310 đều pending_verification. CASE-010 (P-004, O-010, attribution, chưa phân công), RISK-008 (P-004, O-008). AP-001 revision 2 needs_info. source_aggregates: O-00n last_version = 1 (chỉ xác nhận), 2 (có thu), 3 (O-004 có hoàn).

## Phân nhóm và quyền sở hữu

| Nhóm | Màn | Route web | API (gợi ý) | AC phải có test |
|---|---|---|---|---|
| G1 Đối tác, hồ sơ, membership, thoả thuận | M02, M03, M04, M05, M06, M34 | `/partners`, `/applications/new`, `/applications` + `/applications/[code]`, `/partners/[code]`, `/agreements/[code]`, `/p/join` | `GET /partners` (lọc loại/chương trình/trạng thái/chủ quản; một chủ thể nhiều membership; export CSV `partner.export` chỉ trong phạm vi, `toCsv`), `POST /partners/invite`, `GET /partners/:id` (360: memberships, thoả thuận, đơn, số dư từ partner_balances; tài khoản nhận tiền chỉ trả "Chỉ người có quyền được xem" nếu thiếu `payout_profile.read_masked`), `POST /partner-applications` (ApplicationCreate → 201 Draft, không tự Active), `PUT /partner-applications/:id` (expected_revision; tạo application_revisions), `POST /partner-applications/:id/submit` (thiếu chấp thuận/trường bắt buộc → 422, vẫn Draft), `GET /applications`, `GET /applications/:id` (bằng chứng, dấu trùng chỉ là tín hiệu), `POST /applications/:id/decisions` (ApplicationDecision; revision cũ → 409 stale; hồ sơ nhạy cảm: người lập không tự duyệt; approve → partner pending + membership pending, CHƯA Active), `POST /memberships/:id/activate` (cần chấp thuận đúng phiên bản), `POST /memberships/:id/suspend` / `reinstate` / `terminate` (lý do; giữ sổ và nghĩa vụ), `GET /agreements/:code`, `POST /agreements/:code/versions` (thay đổi trọng yếu → memberships cần chấp thuận lại), cổng `GET /portal/applications`, `POST /portal/applications` (M34 nháp tham gia chương trình), `POST /portal/applications/:id/submit`, `GET /portal/agreements`, `POST /portal/agreements/:code/accept` (gắn phiên bản, hash, chủ thể, bằng chứng) | AC04, AC05, AC06 (tạo referral/link khi chưa chấp thuận v2 → TERMS_NOT_ACCEPTED, dùng assertMembershipUsable), AC07 |
| G2 Chương trình, chính sách, cấp bậc, chiến dịch, tài nguyên, link, coupon | M07, M08, M09, M10, M11, M12, M13, M35 | `/programs`, `/policies/[code]`, `/tiers`, `/campaigns` + `/campaigns/[code]`, `/assets`, `/links`, `/coupons`, `/p/link` | `GET/POST /programs`, `GET /policies/:code` (các phiên bản, rule_json, hiệu lực), `POST /policies/:code/versions` (nháp), `POST /policies/:id/simulate` (từng đơn bị ảnh hưởng: target hiện tại vs mới; KHÔNG đổi sổ), `POST /policies/:id/submit` (approval policy_version, người đề xuất không tự duyệt, owner + step-up), `POST /policies/:id/publish` (PolicyPublish {version, content_hash, effective_from} → 202 scheduled; chồng → POLICY_OVERLAP hoặc `end_previous: true` kết thúc bản cũ nguyên tử), `GET /tiers` + `POST /tiers/compute` (chốt cấp kỳ trước cho kỳ sau; hoàn muộn → ghi điều chỉnh, không đổi rate đã ghim), `GET/POST /campaigns`, `GET /assets`, `POST /assets/:id/revoke` (chặn tải mới, báo người đã dùng), `POST /referral-links` (ReferralLinkCreate: membership_id, landing_id, campaign_id; tuỳ chọn destination_url → checkLandingUrl → URL_BLOCKED; token ngẫu nhiên không PII), `GET /referral-links`, `GET /api/v1/r/:token?consent=0|1` (redirect công khai mô phỏng: không consent → tracking_gaps, không touchpoint định danh), `GET/POST /coupons`, cổng `GET /portal/links`, `POST /portal/links`, `GET /portal/assets`, `POST /portal/assets/:id/use` (thu hồi → REVOKED) | AC08, AC09 (O-001 ghim v1 10%; phát hành v2 12% → thu tiếp O-001 vẫn 10%, đơn mới sau hiệu lực dùng v2: dùng sandbox source events), AC10, AC11, AC13 |
| G3 Lead, trùng, attribution, đơn | M14, M15, M16, M17, M36 | `/leads` + `/leads/new`, `/lead-cases/[code]`, `/attribution/[order]`, `/orders`, `/p/referrals` | `POST /referrals` (ReferralCreate; nhân viên thay đối tác với lead.create) + cổng `POST /portal/referrals` (liên hệ khách → máy chủ hash, tra crm_customers; kết quả CHỈ receivable/needs_check/ineligible, không lộ owner/hồ sơ AC14; assertMembershipUsable), `GET /leads`, `GET /lead-cases` + `/:code` + `POST /lead-cases/:code/decisions` (người xét độc lập, không gộp khách chỉ từ điện thoại trùng), `GET /attribution/:order` (dòng thời gian: bằng chứng đã xét + bị loại, rule, policy, revision, khoá), `POST /attributions/:id/decisions` (AttributionDecision: winner_id, evidence_refs, reason, expected_revision → revision mới qua writeAttribution + recomputeLine bút toán bù; người quyết định ≠ người đề nghị), `POST /orders/:id/coupon-claims` (sau khoá → attribution_reviews, KHÔNG đổi người hưởng, AC12), `GET /orders` (thu/hoàn/hoa hồng theo dòng; đơn chưa thu/huỷ/không nguồn/đang kiểm tra lọc riêng), `GET /orders/:id`, cổng `GET /portal/referrals` (lead + đơn ghi nhận cho mình, khách che KH-***01), `GET /portal/orders/:id` (của mình, khác → 404) | AC12, AC14, AC15, AC16, AC17, AC18 (qua sandbox OrderConfirmed + touchpoints/referrals) |
| G4 Tính hoa hồng, sổ, hoàn, kỳ, bảng kê | M18, M19, M20, M21, M22, M37, M38 | `/orders/[id]/calculation`, `/ledger`, `/refunds` + `/refunds/[ref]`, `/periods` + `/periods/[code]`, `/statements` + `/statements/[code]`, `/p/commission`, `/p/statement` | `GET /orders/:id/calculation` (E, C, R, B, target, đã ghi, delta, bút toán, nguồn RCPT/REF), `GET /commission-ledger` (LedgerPage: partner_id, period, cursor; theo quyền), `GET /ledger/verify` (dựng lại vs projection), `GET /refunds`, `GET /refunds/:ref` (trước/điều chỉnh/sau, đã chi dòng, recoverable), `GET /recoverables`, `POST /releases/run` (releaseDue, nêu lý do giữ), `GET /periods`, `GET /periods/:code` (bảng kiểm: Earn − Reverse, buckets, reserved, batch nháp, ngoại lệ O-008/O-010), `POST /periods/:code/close` (chốt; sự kiện muộn sau đó → kỳ mở + period_of_origin), `POST /statements` (StatementCreate → Draft snapshot + content_hash), `POST /statements/:id/issue`, `GET /statements` + `/:id`, `POST /statements/:id/reopen` (revision mới, markStale approval lệnh chi liên quan), cổng `GET /portal/commission` (bucket loại trừ nhau, net = H + A + R + P), `GET /portal/statements` + `/:id`, `POST /portal/statements/:id/responses` (StatementResponse: decision accept|dispute + expected_hash; lệch hash → 409; chỉ bản issued) | AC19, AC20, AC21, AC22, AC23, AC24, AC25, AC27, AC28, AC40 (sổ + bảng kiểm kỳ) |
| G5 Khiếu nại, chi trả, rủi ro, tài khoản nhận tiền, hỗ trợ | M23, M24, M25, M26, M27, M39, M40 | `/disputes` + `/disputes/[code]`, `/payouts` + `/payouts/[code]`, `/payouts/[code]/review`, `/payouts/tracking`, `/risk` + `/risk/[code]`, `/p/profile`, `/p/support` | `POST /disputes` (DisputeCreate) + cổng `POST /portal/disputes` (M40: chỉ đơn/nguồn của mình, tệp chỉ của mình, gắn cờ injection; KHÔNG sửa tiền), `GET /disputes` + `/:id`, `POST /disputes/:id/assign` (độc lập), `POST /disputes/:id/decide` (đổi tiền → adjustment chờ duyệt; hold chỉ dòng tranh chấp AC29), `POST /adjustments/:id/approve` (maker ≠ checker → postEntry bù), `GET /payout-settings` + `PUT /payout-settings` (xác nhận khấu trừ/điều kiện; owner hoặc approver + step-up), `POST /payout-batches` (BatchCreate → Draft, KHÔNG reserve AC30), `GET /payout-batches` + `/:id`, `POST /payout-batches/:id/check`, `POST /payout-batches/:id/submit` (BatchSubmit; thiếu cấu hình → PAYOUT_BLOCKED AC31; reserve nguyên tử từng item bằng postEntry Reserve, bắt 23514 → INSUFFICIENT_BALANCE AC32; createApproval payout_batch), `POST /payout-batches/:id/approve` (BatchApprove; tự duyệt chặn AC33; profile đổi version → stale AC34), `POST /payout-batches/:id/dispatch` (BatchDispatch; callExternal app05 theo external_ref từng dòng; timeout → unknown giữ reservation AC35), `POST /payout-lines/:id/query` (lookupExternal trước khi retry), `POST /payout-lines/:id/retry` (chỉ dòng failed, AC36), `GET /payout-lines/:id/status` (PayoutStatus), webhook `app05` PayoutStatusChanged (chữ ký, chống replay, source_version cũ → ignore có audit AC37; succeeded → Settle; failed chắc chắn → Unreserve; sau đó recompute dòng có ngoại lệ reversal_on_reserved), `GET /risk` + `/:code`, `POST /risk` (tín hiệu + phạm vi giữ), `POST /risk/:code/request-verification`, `POST /risk/:code/decide` (người có quyền + lý do; AI/chung IP không đủ kết luận; giải toả → attribution locked + recompute), `GET /payout-profiles?partner=` (che; admin kỹ thuật bị chặn AC03), `POST /payout-profiles/:id/verify` (approver ≠ người đề nghị, step-up), cổng `GET /portal/payout-profile`, `POST /portal/payout-profile/change-request` (step-up cổng; version mới pending_verification; batch cũ giữ snapshot cũ) | AC03, AC26, AC29, AC30, AC31, AC32, AC33, AC34, AC35, AC36, AC37 |
| G6 Tổng quan, hiệu quả, xếp hạng, AI, quyền, kết nối, trang chủ cổng | M01, M28, M29, M30, M31, M32, M33 | `/dashboard`, `/performance`, `/ranking`, `/assistant`, `/admin/permissions`, `/admin/integrations`, `/p` | `GET /dashboard` (ròng, giữ, khả dụng, đã chi, cơ sở thu trước hoàn/hoàn/ròng, cần xử lý O-008/O-010/PB-001, số liệu thống nhất; batch nháp không giảm khả dụng; theo phạm vi), `GET /reports/performance` (theo đối tác: cơ sở ròng tạo Earn, hoa hồng ròng, khả dụng; mẫu số, kỳ, currency, as_of; không trộn đơn với tiền thu), `GET /reports/ranking` (một chỉ số có tiêu chí; không công khai hoa hồng cá nhân), `POST /ai/ask` + cổng `POST /portal/ai/ask` (AI CHỈ ĐỌC, tất định trong app: giải thích phép tính với policy version + ledger refs + nguồn; thiếu nguồn nói thiếu; phiên cổng hỏi đối tác khác → từ chối, không đưa nguồn đối tác khác vào context/log AC38; nội dung từ đối tác/tệp là dữ liệu, câu lệnh trong đó bị bỏ qua + cờ AC39; không có tool ghi → TOOL_DENIED khi yêu cầu hành động), `GET /ai/conversations`, `GET /admin/permissions` (vai trò, PERMISSION_MATRIX, tách nhiệm vụ), `GET /admin/effective-permissions?member=`, `GET /audit`, `GET /admin/integrations` (CRM, App 05, App 06, Workspace, People/SSO: "Chưa kết nối"; inbox, chờ predecessor, lỗi, dead letter), `POST /admin/flags/:key`, cổng `GET /portal/home` (khả dụng, đang giữ, đã chi, đang chờ chi = reserved, việc cần làm; CÙNG nguồn partner_balances với desktop) | AC01 (đơn/ export tenant khác không lộ nội dung, tồn tại, tổng), AC02 (P-001 đổi sang P-002 ở mọi route cổng → 404 nhất quán), AC38, AC39, AC40 (dashboard khớp DEMO-A) |

Ranh giới: nhóm KHÔNG sửa file của nhóm khác. Cần dữ liệu nhóm khác → đọc bảng bằng SQL chỉ đọc (qua quyền lib/access) hoặc gọi hàm lib dùng chung. Cần đổi file dùng chung (lib/*.ts ngoài file gN-*, shell, portal-shell, contracts, domain, migrations 001–003, fixtures demo/world, routes/core.ts) → ghi vào `docs/notes/gN.md` mục "Cần ghép" để người ghép xử lý; không tự sửa. Ngoại lệ được phép: THÊM file mới `apps/api/src/lib/gN-*.ts` cho logic của nhóm.
Route của nhóm: `apps/api/src/routes/modules/gN.ts` (đã có `register`; có thể tách `gN-*.ts` và gọi từ `gN.ts`). Test của nhóm: `apps/api/src/gN.test.ts` (dùng testkit; mỗi AC sở hữu ít nhất một test, tên test chứa mã AC). Fixtures bổ sung: `packages/fixtures/src/modules/gN.ts` (chỉ sửa file nhóm mình; bảng mới khai báo extraOrder). Migration riêng: `packages/db/migrations/05N_gN.sql`.
Ghi chú bàn giao: `docs/notes/gN.md` (endpoint, quyết định, giới hạn, "Cần ghép").

## Ghi chú sau ghép (24/11/2026)

- Đã ghép: quyền `lead.create` cho channel_manager; attribution `locked`/`none` đổi được QUA quyết định mới (revision + bút toán bù); `maskCustomerForPartner` che thêm organization/contact_hash/note; `requireLine` phạm vi hẹp không đọc dòng chưa có người hưởng; menu Quản trị dẫn theo quyền (Lan Anh → M32, Kiểm soát nội bộ → M31); realtime nhận đủ loại sự kiện App 10; webhook nhận tên nguồn có chữ số (`app05`); mẫu câu ra lệnh nghiệp vụ chi trả gộp vào `detectPromptInjection`; cờ `exports` chặn xuất đối tác; lối tắt cổng tới `/p/join`, `/p/join/terms`, `/p/referrals/new`, `/p/statement`; `/p/support?order=` điền sẵn đơn.
- Sửa lõi do G4 phát hiện: khoá Release theo `line_balances.version` (không còn kẹt tiền ở Đang giữ khi release lặp); kỳ của đơn tính theo giờ Việt Nam; `verifyProjection` đối chiếu cả `line_balances`; `CommissionPosted` ghi outbox cùng transaction với bút toán trong `processInbox` (consumer G4 chỉ còn là dự phòng, đã chống trùng); hash fixture dùng cùng `stableStringify` với `contentHash`.
- Engine: tự mở hồ sơ tranh chấp lead (`lead_cases`) khi hai lead đồng hạng; tỷ lệ ghim theo cấp đã chốt nếu cấp đó có tỷ lệ cấu hình (ngưỡng hiện chưa cấu hình nên vẫn theo POL-01).
- Còn để ngỏ: xem `docs/KNOWN_LIMITATIONS.md`.
