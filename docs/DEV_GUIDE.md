# Hướng dẫn phát triển TAKI CRM & SALES OS

Tài liệu cho người và agent viết module. Đọc hết trước khi code.

- Nguồn nghiệp vụ chuẩn: `docs/spec/TAKI_CRM_DAC_TA.md` (23 mục; mục 21 là danh mục 40 màn, mục 22 là nghiệm thu AC01-AC30). `docs/spec/MASTER_PROMPT_TAKI_CRM.txt` là quy tắc bắt buộc khi triển khai.
- Ảnh bố cục: `docs/spec/ui/Mxx.jpg` (mỗi ảnh 1 màn, M01-M32 máy tính 1440px, M33-M40 điện thoại 390px). Ảnh chỉ là định hướng bố cục; chữ/số trong ảnh có thể lệch, đặc tả là nguồn chính. Số liệu lấy từ API/fixtures, KHÔNG viết cứng.
- Bản HTML mô phỏng: `docs/spec/TAKI_CRM_40_MAN_HINH.html` (không backend; xem để hiểu ý đồ từng màn).
- Danh mục màn + đường dẫn: `apps/web/lib/screens.ts` (trang `/screens`).

## Chạy

- `pnpm dev`: API `127.0.0.1:3871` (Fastify, PGlite nhúng `.data/pglite`, worker nhúng) + web `127.0.0.1:3870` (Next.js 16, rewrite `/api/v1` → API).
- `pnpm db:reset`: xoá PGlite demo và nạp lại fixtures. `pnpm test`: toàn bộ test. Một file: `npx vitest run apps/api/src/gN.test.ts`.
- Kiểu: `npx tsc --noEmit -p apps/api` và `npx tsc --noEmit -p apps/web` (lọc file nhóm mình: `| grep -E "gN|<route>"`).
- Tài khoản demo: `packages/fixtures/src/world.ts` (`DEMO_LOGINS`, mật khẩu chung `DEMO_PASSWORD = "Taki@2026demo"`, mã MFA `DEMO_MFA_CODE = "246810"`). Đồng hồ demo neo **09:30 thứ Hai 23/11/2026 giờ VN** (`2026-11-23T02:30:00Z`).

## Cấu trúc

```
apps/api/src
  context.ts        req.ctx: tenant {id,name,timezone,settings}, member {id, display_name, team_id, manager_id, timezone…}, roles, perms,
                    scope ("own"|"team"|"tenant"|"shared_only"|"none"), extraScopes (["handoff"] CSKH, ["finance"] tài chính), teamIds, ledTeamIds,
                    q(), tx(), has(), require(), requireAny(), requireStepUp(), audit(q,…), outbox(q,…), emit({to: memberIds, type, data}), meta(), setting(k, fallback), now()/nowIso()/today()
  http.ts           sendOk, problem, pageOf (cursor theo scope), pickSort, sortRows, iso, ymd/dateStr, num, numOrNull, money (numeric → chuỗi decimal)
  lib/idempotency.ts withIdempotency(req, reply, "METHOD /path", handler, { required: true })
  lib/common.ts     assertVersion, acceptJob/sendAccepted (202), isFrozen/assertNotFrozen, membersLite(ctx, ids) → Map, lite(map, id), actorOf(ctx)
  lib/access.ts     QUYỀN BẢN GHI (nguồn duy nhất): leadVisibilitySql / opportunityVisibilitySql / customerVisibilitySql / activityVisibilitySql / threadVisibilitySql (alias, params) → điều kiện SQL;
                    leadAccess / opportunityAccess / customerAccess (ctx, id) → {access: none|read|edit, row}; requireLead / requireOpportunity / requireCustomer / requireQuote (ctx, id, "read"|"edit");
                    canSeeContactDetails, maskContactFields(ctx, row) (tài chính/marketing thấy liên hệ đã che); reportMemberScope(ctx) → {level self|team|org, member_ids, team_ids}
  lib/crm.ts        nextCode(q, tenant, "LD"|"KH"|"OPP"|"Q"|…) → "OPP-206"; createOpportunity(q, actorOf(ctx), {...}) (tạo cơ hội + lịch sử giai đoạn + outbox; bắt buộc bước tiếp có hạn);
                    contactability(q, {customer_id, contact_id, lead_id, channel, purpose}) → {allowed, reason, consent_status, suppressed} (gọi NGAY TRƯỚC KHI GỬI/LẬP VIỆC);
                    opportunityFacts(q, oppRow, today) → OpportunityFacts cho missingCriteria; teamCalendar(q, teamId) → WorkCalendar; membersOnLeave(q, ids, date)
  lib/approvals.ts  registerApprovalHandler(object_type, {check, author?, apply, link}); approversFor; createApprovalRequest(q, actor, {...}); invalidatePendingApprovals
  lib/webhook.ts    receiveWebhook(req, deps, source) (chữ ký HMAC + timestamp ±5 phút + chống trùng event_id, ghi webhook_receipts); registerWebhookProcessor(source, fn); processReceipt(db, clock, source, receipt)
  lib/notify.ts     notify(q, {tenant_id, member_ids, kind, title, body, link, object_type, object_id, actor_member_id, priority, dedupe_key, at})
  lib/ai.ts         withAiRun(ctx, {kind, agent_key, title, scope, input_redacted, input_chars, idempotency_key, trigger}, fn) → {run_id, output, cost_vnd}
  routes/core.ts    /jobs/:id, /stream (SSE), /members/lookup, /members/picker?team=&assignable=1, /reference (đội, pipeline + giai đoạn, sản phẩm + giá hiện hành, lý do mất, chiến dịch), /notifications, /notifications/read, /saved-filters, /badges
  routes/auth.ts    /auth/session, /auth/mfa, /auth/recover, /auth/select-tenant, /auth/step-up, /auth/logout, /me, /me/workspaces
  routes/modules/gN.ts (+ gN-*.ts)  route của nhóm GN
  testkit.ts        createTestApp(), idem(), t.login(email, {tenantId?, stepUp?}), agent.get/post/patch/put/del, t.drain(), t.clock.advance(phút), t.webhook(source, body, {eventId, badSignature, ageSeconds}), t.config
apps/web
  app/(app)/<route>/page.tsx   màn trong AppShell
  components/shell.tsx  khung (không sửa); useChrome({fullBleed, mobileTopBar, mobileBottomTabs}); useBadges() → {leads_to_accept, lead_queue, approvals_pending, activities_overdue, inbox_unread, notifications}
  components/page.tsx   PageHeader({code: "M04", title, subtitle, actions, breadcrumb, badges}), ApiState, MetaBar, SectionGrid
  components/common.tsx Avatar, PersonLabel, AvatarStack, MemberPicker({team, assignable}), StatusPill(status,label), EmptyHint, Money({value, currency, short}), ScoreBadge(score), SlaBadge({state, due}),
                        SourceRef({href, code, label, asOf}), NotConnected({what, lastSync, reason}), VersionConflict({onReload}), MissingList(items), useStepUp, TimeText, SearchBox, StatTile
  lib/api.ts            useApi, useAction (Idempotency-Key tự sinh), useUrlState, qs, api.get/post/patch/put/del, ApiError (status, code, fieldErrors, details, currentVersion)
  lib/session.tsx       useSession() → { session.current {tenant, member, roles, permissions, scope, extra_scopes, led_team_ids}, can(p), canAny(...), me }
  lib/realtime.tsx      useRealtime(["lead.updated", ...], handler) (+ "resync"), useRealtimeStatus(), useOnline()
  lib/format.ts         money(amount, currency, {short}), moneyShort, timeOf, dmy, dm, dayLabel, dueHint, pct, weekdayName, localDateOf, dateTime, date, number, percent
packages/contracts    ERROR_CODES + DomainError, envelope (ResponseMeta, MetricValue), ROLES/PERMISSIONS/RecordScope (permissions.ts), *_LABELS (enums.ts), zMoney/zPercent/zReason…, zAiOutput (agent-output.ts)
packages/domain       state.ts (máy trạng thái: lead, opportunity, quote_version, approval_request, handoff, inbox_message, sequence, activity, ai_run, import_batch, data_request),
                      contact.ts (normalizePhone/normalizeEmail/maskPhone/maskEmail), quote.ts (calculateQuote, approvalTierFor, DEFAULT_DISCOUNT_TIERS), quote-hash.ts (quoteContentHash, chỉ máy chủ: import "@taki/domain/quote-hash"),
                      sla.ts (addBusinessMinutes, businessMinutesBetween, slaClockStart, slaState, DEFAULT_CALENDAR), score.ts (scoreLead, leadFacts, DEFAULT_SCORE_RULES, LEAD_FACT_LABELS, validateRuleSet),
                      stage.ts (STAGE_CRITERIA, missingCriteria, opportunityRisks), payment.ts (foldPaymentLedger, collectionLabel), routing.ts (routeLead, ineligibleReason, weightedPick),
                      metrics.ts (ratio, moneyRatio, median, periodBounds(kind, key, tz), weightedPipeline), decimal.ts (D, dstr, dsum…), text.ts (fold, matches, snippet, searchText), safety.ts (csvCell, toCsv, detectPromptInjection, redactPii, maskTail), tz.ts, temporal.ts
packages/ai           estimateCost, emptyOutput, AI_MODEL_DEMO (G7 mở rộng: AI tất định, không gọi mạng)
packages/db           migrations/001..006 (schema đầy đủ cho 40 màn) + 090_rls, client PGlite/pg, seed
packages/fixtures     world.ts (xương sống), ids.ts (mã cố định), modules/gN.ts (dữ liệu của nhóm)
packages/design-system Button(variant primary|secondary|ghost|danger|warning|link, size sm|md|lg, icon, loading, disabledReason), StatusBadge(tone), Card, Skeleton, LoadingBlock, EmptyState, ErrorState, ForbiddenState,
                      Notice, Tabs, KeyValue, ProgressBar, Modal(size sm|md|lg, footer), Drawer, ConfirmDialog(requireReason), useToast, MetricCard, DataTable, LineChart, RingProgress, HBarCompare, StackedBar,
                      Field, Input, Select, Textarea, Checkbox, Toggle, SegmentedControl, AuditTimeline, AIResponse, CheckList, EvidencePanel, ApprovalDiff, DataFreshness. Đọc chữ ký props trong packages/design-system/src/*.tsx trước khi dùng.
```

## Schema

Toàn bộ bảng đã có trong `packages/db/migrations/001..006*.sql` (ĐỌC KỸ trước khi viết SQL; tên cột phải đúng). Cột `search_text` lưu chuỗi đã bỏ dấu bằng `fold()`/`searchText()`; khi INSERT/UPDATE nội dung phải cập nhật `search_text`. Tiền là `numeric(18,2)`: đọc ra là chuỗi, trả API bằng `money(v)` của http.ts (chuỗi decimal, null giữ null); tính toán bằng `D()` của domain, KHÔNG dùng float. Cần cột/bảng mới: tạo `packages/db/migrations/05N_gN.sql` chỉ `ALTER TABLE … ADD COLUMN` nullable hoặc bảng mới (có `tenant_id`), kết thúc bằng `SELECT taki_enable_rls();`.

## Quy tắc API (bắt buộc, theo MASTER_PROMPT)

1. Route dưới `/api/v1/...` (hợp đồng nội bộ đề xuất). Doanh nghiệp và thành viên lấy từ `req.ctx`; KHÔNG nhận tenant_id, member "của tôi" hay đội từ body/query làm bằng chứng quyền.
2. Quyền vai trò: `ctx.require("perm")`. Quyền bản ghi: CHỈ qua `lib/access.ts` (danh sách dùng `…VisibilitySql`, chi tiết dùng `require…`). Ngoài phạm vi → 404 `NOT_FOUND` (không lộ tồn tại). Áp cho danh sách, đếm, tổng tiền, tìm kiếm, export, AI, link tải. Đếm/tổng chỉ tính trên bản ghi đã lọc quyền.
3. KHÔNG gọi `ctx.q`, helper access, `membersLite`… bên trong `ctx.tx(async (q) => …)`: PGlite một kết nối sẽ treo (client ném lỗi). Đọc trước, rồi mở transaction chỉ dùng `q`. Hàm `lib/crm.ts`, `lib/approvals.ts`, `notify`, `ctx.audit`, `ctx.outbox` nhận `q` nên gọi được trong transaction.
4. INSERT phải ghi `tenant_id = ctx.tenant.id`. SELECT không cần lọc tenant (RLS lo), nhưng vẫn phải lọc quyền bản ghi.
5. Response: `return sendOk(reply, data, ctx.meta({ as_of, freshness, completeness, definition_version, warnings, missing_reasons }))`. Danh sách dài dùng `pageOf(rows, cursor, limit, scopeKey)` (50 dòng/trang mặc định cho bảng).
6. Lỗi: `throw new DomainError("CODE", "thông điệp tiếng Việt", { fieldErrors, context, currentVersion })`. Mã ở `packages/contracts/src/errors.ts` (VERSION_CONFLICT, APPROVAL_STALE, ALREADY_DECIDED, SEGREGATION_VIOLATION, MEMBER_INACTIVE, DUPLICATE_SUSPECTED, CONTACT_REQUIRED, STAGE_GATE_FAILED (context.missing = [{key,label}]), QUOTE_NOT_ISSUABLE, QUOTE_IMMUTABLE, TAX_NOT_CONFIGURED, WON_EVIDENCE_REQUIRED, CONTACT_SUPPRESSED, CONNECTOR_UNAVAILABLE, IMPORT_REJECTED, WEBHOOK_SIGNATURE_INVALID, AUTOMATION_FROZEN, BUDGET_EXCEEDED, TOOL_DENIED, CAPABILITY_UNAVAILABLE, RATE_LIMITED…). Body validate bằng zod `z.strictObject` (lỗi tự thành 422).
7. Mọi mutation bọc `withIdempotency(req, reply, "METHOD /path", async () => ({ status, body: { data, meta: ctx.meta() } }), { required: true })`: cùng key + payload → trả cùng kết quả; khác payload → 409. Ghi `ctx.audit(q, …)` cho hành động quan trọng (kèm `reason`), sự kiện domain `ctx.outbox(q, {aggregate_type, aggregate_id, aggregate_version, type, payload})` chỉ mang id/phiên bản. Tên sự kiện theo đặc tả mục 16: LeadCaptured, LeadAssigned, LeadConverted, OpportunityStageChanged, OpportunityWon, QuoteApproved, PaymentUpdated, HandoffAccepted, ConsentRevoked (+ OpportunityLost, OpportunityReopened, QuoteIssued, MessageSent… nếu cần).
8. Optimistic concurrency: body có `expected_version`; `assertVersion(row.version, body.expected_version)`; UPDATE `version = version + 1 … WHERE id = $1 AND version = $2` (0 dòng → VERSION_CONFLICT kèm currentVersion). Không ghi đè mù. Tranh chấp một chủ (nhận lead, quyết định duyệt) dùng UPDATE có điều kiện (compare-and-swap).
9. Chuyển trạng thái chỉ qua command (`POST /x/:id/accept|assign|convert|transition|close|reopen|submit|issue|accept…`) + `assertTransition(machine, from, to)`. Không PATCH trạng thái/tiền thu/trạng thái duyệt.
10. Thời gian nghiệp vụ dùng `ctx.now()/ctx.nowIso()/ctx.today()` (đồng hồ demo), không `new Date()` trong logic. Lưu UTC; ngày kinh doanh theo timezone (đội/người dùng/tham số `tz` của báo cáo).
11. Thiếu dữ liệu là `null` + lý do (missing_reasons), KHÔNG thay bằng 0. Tỷ lệ mẫu số 0 → null ("Chưa có dữ liệu"). Connector chưa kết nối → trạng thái "Chưa kết nối" + thời điểm đồng bộ cuối, không số giả.
12. Nội dung khách (email, ghi chú, tin nhắn, tệp, website) là dữ liệu không tin cậy: render văn bản thuần (không HTML), `detectPromptInjection` để gắn cờ, không thực thi.
13. Realtime: sau thay đổi, `ctx.emit({ to: memberIds, type, data: { id… } })` (chỉ phát khi response thành công). Loại sự kiện: lead.updated, lead.assigned, customer.updated, opportunity.updated, activity.updated, inbox.updated, quote.updated, approval.updated, handoff.updated, payment.updated, import.updated, export.updated, ai.run_updated, integration.updated, badge.changed. Thông báo người khác → `notify(q, …)`.
14. AI qua `withAiRun` (ghi ai_runs, chi phí, kiểm hạn mức, nút Dừng). Đầu ra AI là BẢN NHÁP có nguồn; gửi khách, đổi giá, duyệt, chốt thắng, sửa tiền, đổi chủ sở hữu, cấp quyền KHÔNG thực thi từ hội thoại.
15. Job nền: `registerJobHandler(queue, kind, handler)` (queue: notify, ai, report, maintenance, import, integration) ở file route của nhóm; việc định kỳ `registerSchedulerTick(async (deps) => …)` (chạy ~30 giây trong demo, test gọi `tickScheduler(t.deps)` của @taki/runtime hoặc gọi trực tiếp hàm). Consumer outbox: `registerConsumer({ name, types, handle(q, e, now) })` (idempotent theo inbox_receipts). Handler kiểm tra lại quyền/trạng thái trước side effect.
16. Không tự gửi tin khách thật, thu tiền, công khai website hay gọi API bên ngoài: connector là mô phỏng có trạng thái rõ ("sandbox", "mô phỏng"). Không tự dựng tên endpoint của bên thứ ba.

## Quy tắc giao diện (bắt buộc)

1. `page.tsx` có `"use client"`, chỉ `export default`. Component riêng của nhóm đặt ở `apps/web/components/gN-<tên>.tsx`. Mỗi trang dùng `PageHeader code="Mxx"` (mã màn hình như ảnh).
2. Dữ liệu: `useApi<T>(path)` + `<ApiState state={…}>{(d) => …}</ApiState>` (Loading, Error có mã + thử lại, NoPermission/404 không lộ dữ liệu). Có `MetaBar`/nhãn thời điểm cho số liệu (StaleData). Cập nhật thời gian thực bằng `useRealtime([...], () => state.reload())`.
3. Mutation: `useAction(async (key, ...args) => api.post(url, body, key))`; kết quả qua `useToast()`. 409 VERSION_CONFLICT: hiện `VersionConflict` + tải bản mới nhất, không ghi đè. 422 STAGE_GATE_FAILED/VALIDATION_FAILED: lỗi cạnh trường (`Field error`) hoặc `MissingList`.
4. Mọi nút có hành vi thật hoặc `disabledReason="lý do"` (ví dụ "Kết nối Zalo OA chưa được xác minh"). Không nút giả, không dữ liệu viết cứng trong JSX (trừ nhãn).
5. Bố cục bám ảnh: nền `bg-bg`, thẻ trắng `bg-surface border-border rounded-xl shadow-card`, `text-navy`, `text-primary`, `bg-primary-soft`, `text-muted`, `text-success|warning|danger`, `bg-*-soft`, `text-ai`/`bg-ai-soft` cho nhãn AI. Không gradient. Màu trạng thái luôn kèm chữ (`StatusPill`, `SlaBadge`, `ScoreBadge`). Bảng có chọn cột/sắp xếp/phân trang/tổng kết theo bộ lọc khi đặc tả yêu cầu; thao tác hàng loạt luôn xem trước số hợp lệ/không hợp lệ + lý do.
6. Responsive 390/768/1024/1440: không tràn ngang ở 390px (bảng dùng `mobileCard` của DataTable hoặc danh sách thẻ). Điện thoại (<768px) là màn M33-M40 của cùng route: thao tác một tay, vùng chạm ≥ 44px, chữ ≥ 16px; thanh 5 mục dưới đáy do shell lo. Mất mạng: giữ nháp (localStorage khoá `taki_crm_draft:<...>`), nhãn "chưa lưu", không giả đã gửi.
7. Truy cập: label cho input, `aria-label` cho nút icon, focus thấy được, chữ nội dung ≥ 14px trên máy tính. Biểu đồ kèm bảng dữ liệu tương đương. Tiếng Việt có dấu đầy đủ. KHÔNG dùng gạch ngang dài (em dash "—"). Không hứa thu nhập, không đánh giá nhân sự chỉ bằng số cuộc gọi/tin nhắn.

## Kịch bản dữ liệu mô phỏng (xương sống)

Doanh nghiệp `tn_taki` "TAKI Academy (dữ liệu mô phỏng)"; `tn_beta` để kiểm thử cách ly (Beta có lead/khách cùng số điện thoại với Phạm Văn An bên TAKI: KHÔNG được gợi ý trùng chéo doanh nghiệp). Đội (`ids.ts` TEAM): `team_bgd`, `team_b2b` (trưởng Đức Hùng), `team_b2c` (trưởng Thanh Hoa), `team_mkt`, `team_cskh`, `team_tc`, `team_kt`.

Người (`mem_<key>`): `trung` GĐ kinh doanh (sales_director, MFA, phạm vi toàn doanh nghiệp); `hung` trưởng nhóm B2B (team_lead); `minhanh` Sales doanh nghiệp (sales, NHÂN VẬT CHÍNH); `tuan` Sales doanh nghiệp; `khanh` đã nghỉ việc 15/11 (status left, membership revoked, vẫn còn LD-114 và OPP-107 cần bàn giao); `hoa` trưởng nhóm B2C; `thao`, `duc` Sales khoá học; `lan` Sales khoá học + cộng đồng, ĐANG NGHỈ PHÉP 23-27/11 (member_leaves); `nam` Marketing (shared_only); `my` CSKH (handoff); `linh` Tài chính (finance); `huy` Quản trị kỹ thuật (none, MFA); `quang` chủ sở hữu thuộc cả TAKI và Beta (sales_director ở cả hai, phải chọn doanh nghiệp).

Sản phẩm (PRD, giá MÔ PHỎNG): Khoá Ứng dụng AI cho chủ doanh nghiệp 12tr, Khoá 10X Sales 9tr, Coaching AI doanh nghiệp 80tr (giá v1 75tr hết hiệu lực 01/10, v2 80tr), Triển khai AI Agent 150tr (CHƯA CẤU HÌNH THUẾ → chặn phát hành), Gia hạn cộng đồng 6tr, Workshop AI 25tr. Thuế 10% các sản phẩm còn lại là cấu hình minh hoạ. Chính sách giảm `dp_taki_v1`: ≤5% sales tự quyết; ≤15% trưởng nhóm; >15% giám đốc.

Pipeline: `pl_b2c` (Xác minh nhu cầu 10% → Tư vấn 30% → Đề xuất 50% → Chờ quyết định 70% → Thắng/Mất), `pl_b2b` (Discovery 10% → Đủ điều kiện 25% → Giải pháp 40% → Báo giá 60% → Đàm phán 80% → Thắng/Mất); tiêu chí vào giai đoạn trong `pipeline_stages.entry_criteria` (key của STAGE_CRITERIA).

Ví dụ xuyên suốt: khách `cus_minhan` "Công ty Minh An" (account `acc_minhan` + chi nhánh `acc_minhan_hcm`; liên hệ `con_an` Phạm Văn An Giám đốc/người quyết định, `con_trang` Lê Thu Trang champion, `con_ke` kế toán), lead gốc `lead_101` (LD-101, đã chuyển đổi), cơ hội `opp_102` OPP-102 Coaching AI 80.000.000 ở giai đoạn Báo giá, bước tiếp "Duyệt báo giá Q-102 / v3" hạn 11:00 23/11; báo giá `quo_102` Q-102: v1 superseded, v2 đã phát hành giảm 5% (76tr), v3 CHỜ DUYỆT giảm 10% = 72.000.000 trước thuế, yêu cầu `apr_q102_v3` chờ Đức Hùng (hoặc GĐ) duyệt. Minh An có nhu cầu độc lập thứ hai `opp_108` (AC24). `cus_beta_1`, `lead_beta_1`, `opp_beta_1` thuộc Beta.

Khác: OPP-101 Hải Đăng THẮNG 10/11 (75tr, Q-101 giá v1), OPP-103 Thành Công THẮNG 18/11 (25tr), OPP-104 An Phát (bước tiếp quá hạn 20/11), OPP-105 Bình Minh (discovery 14:00 hôm nay), OPP-106 Sao Việt MẤT (giá), OPP-107 Đông Á (chủ Minh Khánh đã nghỉ), OPP-109 Việt Long (đàm phán, Q-109 giảm 18% GĐ đã duyệt nhưng CHƯA CẤU HÌNH THUẾ), OPP-090 Minh Châu thắng 12/2025 (cộng đồng, sắp hết hạn → tái mua; khách đã RÚT ĐỒNG Ý tiếp thị email + suppression marketing), OPP-201 Hoàng Yến THẮNG (đã thu rồi hoàn một phần), OPP-202 Quốc Bảo THẮNG 20/11 nhưng CHƯA THU (AC13), OPP-203/204 B2C mở, OPP-205 MẤT (thời điểm). Lead: LD-103/110/111 vừa chia cho Minh Anh, chưa nhận (hạn 09:35/09:37/09:40); LD-107 & LD-108 dùng chung số điện thoại (gợi ý trùng `dup_107_108`, KHÔNG tự hợp nhất); LD-109 đến ngoài giờ (Chủ nhật 21:15); LD-112 thiếu liên hệ (needs_info, không chia); LD-113 hàng chờ vì Ngọc Lan nghỉ phép (người trực Thanh Hoa); LD-114 của Minh Khánh đã nghỉ; LD-116 bản ghi test (is_test, loại khỏi báo cáo).

Kết nối (`integrations`): Workspace not_connected; Ads/Tài chính/Đơn hàng/HR/Form website "connected" MÔ PHỎNG; LMS evaluating; Email sandbox connected (gửi mô phỏng, có xác nhận phát, không có xác nhận đọc); Zalo OA not_connected.

## Phân nhóm và quyền sở hữu

| Nhóm | Màn | Route web | Sở hữu bảng (fixtures + API) |
|---|---|---|---|
| G1 Lead | M04, M05, M06, M07, M08, M34 | `/leads`, `/leads/[id]`, `/leads/import`, `/leads/routing`, `/leads/scoring` | leads, lead_events, lead_owner_history, routing_rules, import_batches, import_rows, duplicate_candidates (object_type lead), merge_records (lead), scoring_rule_sets, touchpoints (khi nhận lead), attribution_changes |
| G2 Khách hàng | M09, M10, M11, M25, M35 + danh sách `/customers` + tìm kiếm toàn cục | `/customers`, `/customers/[id]`, `/accounts/[id]`, `/segments`, `/renewals`, `/search` | customers, contacts, accounts, account_contacts, consents, suppressions, customer_segments, segment_members, data_requests, customer_entitlements, support_cases, duplicate_candidates/merge_records (contact, customer) |
| G3 Pipeline | M12, M13, M14, M22, M36 | `/pipeline`, `/opportunities/[id]`, `/opportunities/[id]/close`, `/pipeline/settings` | opportunities (trừ hàm tạo dùng chung), opportunity_stage_history, opportunity_closures, pipelines, pipeline_stages, pipeline_config_versions, loss_reasons |
| G4 Hoạt động & hộp thư | M15, M16, M17, M18, M37, M38 | `/activities`, `/calls`, `/inbox`, `/sequences` | activities, inbox_threads, inbox_messages, message_templates, care_sequences, sequence_enrollments, sequence_step_runs |
| G5 Thương mại | M19, M20, M21, M23, M24, M39 + danh sách `/quotes` | `/products`, `/quotes`, `/quotes/[id]`, `/quotes/new`, `/approvals`, `/approvals/[id]`, `/orders`, `/payments` | products, product_prices, price_change_requests, discount_policies, quotes, quote_versions, quote_lines, quote_share_links, approval_requests, approval_decisions, order_links, payment_events, payment_snapshots, handoffs |
| G6 Báo cáo | M02, M03, M26, M27, M28, M33 + trang `/reports` | `/dashboard`, `/workspace`, `/forecast`, `/reports`, `/reports/team`, `/reports/marketing` | sales_targets, forecast_snapshots, forecast_commits, marketing_costs (campaigns có sẵn) |
| G7 AI & quản trị | M29, M30, M31, M32, M40 + trang `/admin` | `/assistant`, `/agents`, `/admin`, `/admin/roles`, `/admin/integrations` | ai_agents, ai_runs, ai_budgets, ai_drafts, assistant_threads, assistant_messages, ai_evaluations, integrations, webhook_receipts, backups, restore_tests, ops_alerts, automation_freezes, record_shares, export_jobs, memberships (vai trò), members (khoá/nghỉ việc) |

Bảng có dòng xương sống trong world.ts: nhóm được thêm dòng, không sửa dòng xương sống. M01, khung, `/more`, `/notifications`, `/screens` do người điều phối làm.

### Hợp đồng API giữa nhóm (bên cung cấp làm đúng chữ ký; bên dùng gọi đúng)

- **G7 → chia sẻ bản ghi (AC20)**: `GET /api/v1/shares?object_type=&object_id=`, `POST /api/v1/shares { object_type: "lead"|"customer"|"opportunity", object_id, member_id?, team_id?, access: "read"|"edit", reason, expires_at? }` (người cấp phải có quyền sửa bản ghi), `POST /api/v1/shares/:id/revoke { reason }`. Thu hồi có hiệu lực ngay ở API, tìm kiếm, export, AI (access.ts đọc record_shares mỗi request). G2 đặt nút "Chia sẻ" ở M09 gọi API này.
- **G7 → xuất dữ liệu (AC29)**: `POST /api/v1/exports { kind: "leads"|"customers"|"opportunities", filters }` (cần `data.export` + xác thực lại) → 202 job; job chạy dùng `…VisibilitySql` TẠI LÚC CHẠY, CSV qua `toCsv` (chống công thức); `GET /api/v1/exports/:id` trạng thái; `GET /api/v1/exports/:id/download?token=` kiểm tra lại quyền + hạn link. G1/G2/G3 đặt nút "Xuất" ở danh sách (ẩn nếu thiếu `data.export`).
- **G7 → nghỉ việc/khoá (AC06)**: `POST /api/v1/admin/members/:id/offboard { mode: "left"|"locked", handover_to_member_id, reason }` khoá member + membership, thu hồi sessions, chuyển lead mở (lead_owner_history kind "handover") và cơ hội mở sang người nhận, ghi audit. Cập nhật bảng của nhóm khác bằng SQL là được phép cho thao tác này.
- **G1 → chuyển đổi lead**: `POST /api/v1/leads/:id/convert { contact: {mode: "create"|"link", contact_id?}, account?: {mode: "create"|"link"|"none", account_id?}, opportunity?: { create: boolean, pipeline_id, name, amount?, expected_close_date?, next_action, next_action_due_at, link_opportunity_id? } }` + Idempotency-Key → `{ customer_id, contact_id, account_id, opportunity_id }` (gửi lại trả CÙNG id; dùng `createOpportunity` của lib/crm.ts; nguyên tử trong một transaction). Gợi ý nối vào cơ hội đang mở cùng sản phẩm.
- **G1 → nhận lead/chia lead**: `POST /api/v1/leads/:id/accept { expected_version }` (compare-and-swap: hai người cùng nhận chỉ một thành công, người sau nhận 409 kèm chủ mới), `POST /api/v1/leads/:id/assign { owner_id, reason, expected_version }`. G6 (bàn làm việc M03/M33) gọi accept.
- **G1 → nhận lead từ form (AC01)**: `POST /api/v1/webhooks/lead_form` (đã ký, `receiveWebhook` + `registerWebhookProcessor("lead_form", …)`): chống lặp bằng (tenant, source_system, external_id) → form gửi lại 3 lần chỉ một lead, một lịch sử nhận "created" + các lần "duplicate_event", trả cùng lead_id. Thiếu liên hệ → needs_info, không chia.
- **G2 → khách hàng**: `GET /api/v1/customers/:id` (360: hồ sơ, liên hệ (che theo quyền), doanh nghiệp, cơ hội đọc được, quyền liên hệ, phân khúc), `GET /api/v1/customers/:id/timeline` (gộp activities, inbox_messages, quote_versions, opportunity_closures, payment_snapshots, handoffs, support_cases; MỖI mục lọc quyền; ghi chú riêng của người khác không xuất hiện), `POST /api/v1/customers/:id/consents { contact_id?, channel, purpose, status, source, text_version? }` (rút lại → thêm suppression TRƯỚC, outbox ConsentRevoked). G3/G4/G5 mở hồ sơ bằng link `/customers/<id>`.
- **G2 → tạo cơ hội từ hồ sơ / tái mua**: dùng `POST /api/v1/opportunities` của G3 (tạo mới) và `POST /api/v1/renewals { original_opportunity_id, product_id, reason, amount?, next_action, next_action_due_at }` (G2, dùng createOpportunity với original_opportunity_id; kiểm tra suppression + sự cố hỗ trợ chặn bán thêm; KHÔNG sửa cơ hội cũ).
- **G3 → cơ hội**: `GET /api/v1/opportunities?pipeline_id=&owner=&stage=&status=&q=&view=board|list`, `POST /api/v1/opportunities { customer_id, pipeline_id, name, product_interest, amount, expected_close_date, next_action, next_action_due_at, contact_id?, account_id?, owner_id? }`, `GET /api/v1/opportunities/:id` (kèm stage, tiêu chí, rủi ro, báo giá tóm tắt, thanh toán đọc từ payment_snapshots, hoạt động gần đây), `PATCH /api/v1/opportunities/:id { expected_version, … }` (KHÔNG cho stage/status/agreed_amount/tiền thu), `POST /api/v1/opportunities/:id/transition { to_stage_id, expected_version }` (máy chủ kiểm missingCriteria → 422 STAGE_GATE_FAILED context.missing), `POST /api/v1/opportunities/:id/close { outcome: "won"|"lost", expected_version, agreed_amount?, quote_version_id?, evidence_note?, reason_code?, note, competitor? }` (won cần báo giá accepted HOẶC won_evidence đã được duyệt; ghi opportunity_closures; outbox `OpportunityWon` payload { opportunity_id, closure_id, opportunity_version, agreed_amount, currency, customer_id } hoặc `OpportunityLost`), `POST /api/v1/opportunities/:id/reopen { reason, expected_version }` (quyền opportunity.reopen; giữ lần đóng cũ; ghi closure "reopened"). Activity của G4 dùng `opportunity_id` để gắn.
- **G4 → hoạt động**: `POST /api/v1/activities { kind, subject, body?, customer_id?, contact_id?, opportunity_id?, lead_id?, owner_id?, start_at?, end_at?, due_at?, timezone?, participant_ids?, reminder_minutes?, is_private? }` (kiểm trùng lịch → 409 CONFLICT context.conflicts trừ khi `confirm_conflict: true`), `POST /api/v1/activities/:id/complete { outcome, outcome_note?, next_step?, next_step_due_at?, expected_version }` (cuộc gọi cập nhật leads.first_attempt_at/first_connected_at nếu có lead_id; KHÔNG tự đổi trạng thái cơ hội), `POST /api/v1/activities/:id/reschedule`, `/cancel`. G3/G2/G1 có nút "Tạo lịch hẹn/Ghi cuộc gọi" mở `/activities?new=meeting&opportunity=<id>` hoặc `/calls?new=1&lead=<id>`.
- **G4 → gửi tin**: `POST /api/v1/inbox/threads/:id/messages { client_msg_id, body, template_id?, purpose }` (contactability ngay trước gửi; connector chưa kết nối → giữ nháp + 503 CONNECTOR_UNAVAILABLE; nhà cung cấp từ chối → status failed, không ghi đã nhận; thử lại cùng client_msg_id không tạo bản sao), `POST /api/v1/inbox/threads { customer_id|lead_id, contact_id?, channel, subject? }`. G7 (xác nhận bản nháp follow-up của AI) chỉ tạo tin NHÁP (status draft) bằng SQL vào inbox_messages; người dùng bấm gửi ở M17.
- **G5 → báo giá/duyệt**: `POST /api/v1/quotes { opportunity_id }` → quote + v1 draft; `POST /api/v1/quotes/:id/versions { lines: [{product_id, quantity, line_discount_pct?, line_discount_amount?}], order_discount_pct?, order_discount_amount?, valid_until, payment_terms, terms, discount_reason? }` (đơn giá + tên + phiên bản giá snapshot từ product_prices đang hiệu lực; tạo phiên bản mới, invalidate duyệt chờ của bản cũ chưa phát hành); `POST /api/v1/quote-versions/:id/submit { expected_version }` (cấp ≤ hạn mức → approved ngay; vượt → approval_request); `POST /api/v1/approvals/:id/decide { decision: "approved"|"rejected"|"changes_requested", reason?, expected_version }` (registry handler theo object_type; SoD; chỉ quyết định đầu tiên hợp lệ; bản cũ → APPROVAL_STALE); `POST /api/v1/quote-versions/:id/issue` (thuế chưa cấu hình → 422 TAX_NOT_CONFIGURED), `POST /api/v1/quote-versions/:id/accept { evidence_note, expected_version }`. G3 đọc quote_versions để kiểm tiêu chí; G3 trang M13 có nút "Soạn báo giá" → `/quotes/new?opportunity=<id>`.
- **G5 → sau khi thắng**: consumer `OpportunityWon` tạo order_links (business_key = `won:<closure_id>`, connector đơn hàng mô phỏng; timeout → needs_reconcile, retry/đối soát theo business key chỉ một đơn) + handoffs (not_sent; enrollment_state waiting_payment cho khoá học). Webhook `POST /api/v1/webhooks/finance` (sự kiện thanh toán có chữ ký; foldPaymentLedger; event cũ/trùng không ghi đè/không cộng) cập nhật payment_snapshots + outbox PaymentUpdated; điều kiện thanh toán đạt → handoffs.enrollment_state = "requested" (LMS đang đánh giá nên dừng ở "requested", không tự cấp quyền học). `POST /api/v1/handoffs/:id/send|receive|needs-info|complete`.
- **G6 → báo cáo** chỉ đọc mọi bảng qua access.ts + reportMemberScope; drill-down trả danh sách id + link nguồn khớp tổng.
- **G7 → AI**: `POST /api/v1/assistant/ask { question, thread_id?, context?: {type, id} }` → `{ thread_id, message: { output: AiOutput } }` chỉ dùng bản ghi người hỏi đọc được (access.ts), đánh dấu chỉ dẫn độc; `POST /api/v1/ai/drafts/:id/confirm|discard`. G2/G3/G4 có thể đặt nút "Hỏi AI về khách này" mở `/assistant?context=customer:<id>`.
- **Webhook dùng chung**: nguồn `lead_form` (G1), `finance` và `orders` (G5). G7 hiển thị webhook_receipts + phát lại bản ghi failed bằng `processReceipt`.

## Kiểm thử

- Test API của nhóm: `apps/api/src/gN.test.ts` dùng `createTestApp()` (PGlite bộ nhớ + fixtures); tên test ghi mã nghiệm thu (AC01…AC30) khi liên quan. Ví dụ: `const ma = await t.login("minhanh@taki.demo")`; mutation dùng header `idem()`; job/outbox: `await t.drain()`; webhook: `await t.webhook("finance", body, { eventId })`.
- Test phải chạy độc lập (mỗi file một app). Không phụ thuộc thứ tự chạy giữa file. Thời gian chạy mỗi file < 60 giây.
- Bộ nghiệm thu AC01-AC30 phân cho nhóm: G1 AC01, AC02, AC03, AC04 (lead), AC05, AC06 (chia lead bỏ qua người nghỉ), AC07, AC26; G2 AC04 (liên hệ dùng chung), AC20 (thu hồi chia sẻ ở tìm kiếm khách), AC24; G3 AC08, AC09, AC13 (phần thắng), AC27; G4 AC17, AC18, AC25 (máy chủ: version khi lưu kết quả gọi); G5 AC10, AC11, AC12, AC13 (chưa thu), AC14, AC15, AC16; G6 AC21, AC22, AC23; G7 AC06 (nghỉ việc), AC19, AC20 (AI + export), AC28, AC29, AC30.

## Quyền sở hữu file khi làm song song

Mỗi nhóm GN CHỈ tạo/sửa:
- `packages/fixtures/src/modules/gN.ts` (thêm `extraOrder` nếu thêm bảng mới; id bản ghi nhóm tự tạo có tiền tố riêng, ví dụ `act_g4_*`)
- `packages/db/migrations/05N_gN.sql` (nếu thật cần)
- `apps/api/src/routes/modules/gN.ts`, `apps/api/src/routes/modules/gN-*.ts`, `apps/api/src/gN.test.ts`
- `apps/web/app/(app)/<route của nhóm>/**`, `apps/web/components/gN-*.tsx`
- G7 thêm: `packages/ai/src/**` (AI tất định)

Không sửa file dùng chung (context, server, http, lib/*, routes/core|auth|integration|index, shell, page.tsx, common.tsx, lib/* web, packages contracts/domain/db/runtime/design-system, world.ts, ids.ts). Cần bổ sung dùng chung thì ghi vào báo cáo cuối để người điều phối thêm. Không khởi động/dừng dev server, không reset DB đang chạy, không điều khiển trình duyệt, không git commit.

## Ghi chú sau khi ghép 7 nhóm (23/11/2026)

- Migration bổ sung: `057_g7.sql` (cột nullable cho quy trình duyệt/cấu hình Agent, sao lưu mã hoá + manifest). Thêm nội dung vào migration đã áp thì DB dev không tự cập nhật: chạy `pnpm db:reset`.
- `lib/access.ts`: thêm `recordShareSql` (lọc "của tôi + được chia sẻ"); `customerVisibilitySql` trả FALSE khi thiếu `customer.read` (khớp `customerAccess`); `activityVisibilitySql` cho người tham gia (participant_ids) xem hoạt động không riêng tư.
- `server.ts`: chỉ lỗi INTERNAL mới ghi stack; không ghi body request (có thể chứa nội dung khách). Lỗi nghiệp vụ dự kiến (503 CONNECTOR_UNAVAILABLE, 429) chỉ ghi mã + route.
- Tỷ lệ thắng (G6) loại cơ hội mất với lý do `not_qualified` (lead rác), cả ở con số và drill-down (`countsInWinRate`).
- Dòng thời gian khách (G2) chỉ hiện tóm tắt AI đã xác nhận (`ai_summary_confirmed_at`), không hiện bản nháp.
- Trang công khai `/q/[token]` (ngoài khung ứng dụng) hiển thị phiên bản báo giá đã phát hành qua `GET /api/v1/public/quotes/:token`; link tạo ở M20 trỏ tới `/q/<token>`.
- `/badges` đếm yêu cầu duyệt cho người có `quote.approve`, `price.approve` hoặc `sequence.approve`. Mục Quản trị hiện cho thêm `data.export`, `member.offboard`, `webhook.replay`, `admin.backup`, `admin.security`.
- Design system thêm `ColumnChart` (cột dọc, M02). Web gửi `X-Frame-Options: SAMEORIGIN` + `frame-ancestors 'self'` (chống nhúng từ nơi khác; cho phép quét màn hình nội bộ bằng iframe).
- Sự kiện outbox nhóm phát thêm ngoài danh mục đặc tả: LeadAccepted, LeadQualified, LeadMerged, LeadSlaBreached, CustomerCreated, CustomerMerged, OpportunityLost, OpportunityReopened, OpportunityOwnerChanged, OpportunityWonEvidenceApproved, PipelineConfigChanged, ApprovalRequested, QuoteIssued, QuoteExpired.
- Agent `call_summary` để ở trạng thái nháp v0.9 trong dữ liệu mô phỏng (minh hoạ quy trình đề xuất → duyệt nghiệp vụ → cấu hình kỹ thuật → bật ở M30); khi chưa bật, nút tóm tắt AI ở M16 khoá kèm lý do.
- Kiểm thử trên trình duyệt: `pnpm smoke` chỉ chứng minh trang trả 200; lỗi render chỉ lộ khi mở thật. Quét 40 màn ở 1440px và 390px sau mỗi đợt thay đổi lớn (không sửa file web trong lúc quét vì Fast Refresh tải lại trang).
