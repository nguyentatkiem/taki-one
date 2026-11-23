# Hướng dẫn phát triển TAKI PEOPLE OS

Tài liệu cho người và agent viết module. Đọc hết trước khi code. Nguồn nghiệp vụ chuẩn: `docs/spec/` (đặc tả `TAKI_PEOPLE_OS_DAC_TA.md`, `docs/spec/docs/01..07`), hợp đồng 40 màn `docs/spec/screen_contracts.json`, ảnh tham chiếu `docs/spec/ui/PEOPLE_XX.jpg` (chỉ là bố cục; số liệu lấy từ API/fixtures, không viết cứng). Khi ảnh và công thức/fixture khác nhau: theo công thức, fixture, domain rule.

## Cấu trúc

```
apps/api              Fastify, API nội bộ /api/v1 (cổng 3791)
  src/context.ts        req.ctx: tenant, user, entity (pháp nhân đang chọn), roles, perms, scope {mode entity|units|self, unit_ids, employment_id},
                        q(), tx(), has(), require(), requireAny(), requireEntity(), requireStepUp(), canSeeField('comp'|'pii'|'bank'),
                        visibleEmploymentIds(), assertEmploymentVisible(id), empFilter(col, params), today(), now(), nowIso(), isFrozen(), audit(), outbox(), meta()
  src/http.ts           sendOk, problem, pageOf (cursor gắn scope), pickSort, sortRows, iso, ymd, dateStr, num, numOrNull, money (numeric → chuỗi decimal)
  src/lib/idempotency.ts withIdempotency(req, reply, "METHOD /path", handler, { required: true })
  src/lib/scope.ts      assertVersion, redactFields, employeeDirectory (danh bạ trong phạm vi, không trường nhạy cảm), acceptJob (202), assertNotFrozen, privacyThreshold
  src/lib/approvals.ts  registerApprovalHandler(kind, …), createApproval, decideApproval, invalidateApprovals, canDecide, loadApproval
  src/routes/core.ts    /jobs/:id, /search, /reference, /directory, /notifications
  src/routes/modules/gN*.ts  route của nhóm GN (mỗi nhóm chỉ sửa file của mình)
  src/testkit.ts        createTestApp(), idem(), t.login(email, { entityId, stepUp }), agent.stepUp(), t.drain(), t.clock.advance(phút)
apps/web              Next.js 16 App Router (cổng 3790), rewrite /api/v1 → API
  app/(app)/<route>/page.tsx  40 màn trong AppShell
  components/page.tsx   PageHeader, ApiState, MetaBar, SectionGrid
  components/common.tsx Money (che theo quyền), Minutes, EmployeeLabel, PeriodSelect, ApprovalDialog, useStepUp, StatTile, Blockers
  components/shell.tsx  điều hướng 40 màn + chọn pháp nhân + StepUpDialog (không sửa)
  lib/api.ts            useApi, useAction, useUrlState, qs, api.get/post/patch/put/del, ApiError (status, code, requestId, fieldErrors, currentVersion)
  lib/session.tsx       useSession() → session.current {tenant, entity, entities, roles, permissions, scope, self, step_up_valid_until}, can(p), canAny(...p); useDenied()
  lib/format.ts         money, moneyFull, number, percent, dateTime, date, minutes, workDays, ratioPct, periodLabel, timeOf, guardedMoney
apps/worker           worker riêng tiến trình khi dùng Postgres thật (demo chạy nhúng trong API)
packages/contracts    ERROR_CODES + DomainError, envelope (meta.as_of, scope, redacted_fields), STATE_LABELS, RBAC 9 vai trò (permissions.ts), zAgentOutput, AGENT_ROLES, schema dùng chung
packages/domain       engine thuần (không mạng, không LLM): decimal, temporal, tz, attendance (ghép log, tính phút), leave (ledger), payroll (+ payroll-input),
                      approval (hash, segregation), payment (đối soát), kpi, people (cây tổ chức, riêng tư, turnover, labor cost), state (máy trạng thái), safety (CSV, PII, injection)
packages/runtime      hàng đợi job (lease + fence token), registerJobHandler, outbox + registerConsumer, scheduler tick
packages/ai           DemoProvider tất định cho 8 agent + validateAgentOutput
packages/db           migrations SQL + RLS, client PGlite/pg, seed
packages/fixtures     dữ liệu minh hoạ: world.ts (tổ chức, người, lương, hợp đồng), time.ts (log, ca, phép, bảng công), payroll.ts (rule pack, kỳ lương, chi trả, phiếu), modules/gN.ts
packages/design-system component dùng chung
```

## Engine nghiệp vụ (`@taki/domain`) phải dùng, không tự viết lại

- Tiền: `D()`, `dstr`, `dsum`, `roundTo` (Decimal 40 chữ số). Không dùng `Number` để cộng tiền. API trả tiền là chuỗi decimal ('20000000').
- Hiệu lực: `overlaps`, `findOverlaps`, `activeOn`, `segmentPeriod`, `monthRange`, `dateList`, `addDays`, `dayOfWeek`.
- Giờ: `localToUtc(date, "HH:MM", tz)`, `localParts(ms|iso, tz)`.
- Chấm công: `materializeShift`, `pairEvents`, `computeDay`, `detectShiftMismatch`, `leaveDurationMinutes`, `shiftsOverlap`, `restBetween`, `intersect/subtract/minutesOf`.
- Phép: `balanceOf`, `reserveEntries`, `approveEntries`, `cancelEntries`, `requestPosition`, `checkSufficient`, `toDays`, `ledgerKey`.
- Lương: `assemblePayrollInput` (từ bản ghi DB) → `calculatePayroll` → `aggregateRun` → `runHash`; `selectRulePack`, `progressivePit`, `solveGrossUp`, `RulePackUnverifiedError`.
- Duyệt: `checkBoundApproval`, `segregationViolation`, `beneficiaryHash`, `totalsHash`, `proposalHash`.
- Chi trả: `matchObservation`, `summarizeBatch`, `canRetry`, `settlementDecision`, `INSTRUCTION_TRANSITIONS`.
- KPI: `normalizeMetric`, `scoreScorecard`, `validateWeights`, `targetChangeAllowed`.
- Khác: `findParentCycle`, `findManagerCycle`, `privacyGate`, `suppressSmallGroups`, `turnoverRate`, `fteTotal`, `laborCost`, `usesProtectedAttribute`, `skillLevelAfter`,
  `assertTransition(machine, from, to)` (máy trạng thái ở `state.ts`), `csvCell/toCsv`, `redactPii`, `scrubTelemetry`, `detectPromptInjection`, `maskTail`.

## Quy tắc API (bắt buộc)

1. Route dưới `/api/v1/...`. Tenant/pháp nhân/phạm vi lấy từ `req.ctx`; KHÔNG nhận tenant_id, legal_entity_id hay employment_id của "chính tôi" từ body/query (T004). Màn tự phục vụ dùng `ctx.scope.employment_id`.
2. Đầu handler: `ctx.require("perm")` hoặc `ctx.requireAny(...)`, rồi `const e = ctx.requireEntity()`.
3. Phạm vi nhân sự: mọi danh sách theo người phải nối `await ctx.empFilter("x.employment_id", params)` hoặc lọc bằng `visibleEmploymentIds()`. Truy cập một người: `await ctx.assertEmploymentVisible(id)` (ngoài phạm vi → 404, không lộ tồn tại). Áp cả cho search, export, job, AI.
4. Trường nhạy cảm che ở SERVER, không chỉ CSS: tiền lương cá nhân chỉ khi `ctx.canSeeField("comp")`, CCCD/địa chỉ/giấy tờ khi `canSeeField("pii")`, ngân hàng (chỉ token/4 số cuối) khi `canSeeField("bank")`. Dùng `redactFields(ctx, row, { comp: [...], pii: [...], bank: [...] }, redactedSet)` và trả `meta.redacted_fields`. Số tài khoản thô không tồn tại trong hệ thống. Tổng hợp quỹ lương chỉ khi `overview.payroll_aggregate` hoặc `analytics.cost`.
5. KHÔNG gọi `ctx.q`, `ctx.visibleEmploymentIds`, `employeeDirectory`, `ctx.db.system`… bên trong `ctx.tx(async (q) => …)`: PGlite một kết nối sẽ treo (client đã chặn và ném lỗi). Đọc trước, rồi mở transaction và chỉ dùng `q`. `decideApproval/createApproval/invalidateApprovals/ctx.audit/ctx.outbox` nhận `q` nên gọi được trong transaction (lưu ý `canDecide` bên trong decideApproval gọi `ctx.visibleEmploymentIds()` → hãy gọi `await ctx.visibleEmploymentIds()` TRƯỚC khi mở tx để cache sẵn).
6. SELECT không cần `WHERE tenant_id` (RLS lo) nhưng PHẢI lọc `legal_entity_id` (hoặc qua employments của pháp nhân đang chọn). INSERT phải ghi `tenant_id = ctx.tenant.id`.
7. Response: `return sendOk(reply, data, ctx.meta({ as_of, freshness, completeness, definition_version, warnings, redacted_fields, missing_reasons }))`. Danh sách lớn: `pageOf(rows, cursor, limit, scopeKey)` với scopeKey = `${entity.id}:${JSON.stringify(filters)}`.
8. Lỗi: `throw new DomainError("CODE", "thông điệp tiếng Việt", { fieldErrors, context, currentVersion })`. Mã theo đặc tả: SCOPE_DENIED, VERSION_CONFLICT, SOURCE_INCOMPLETE, TEMPORAL_OVERLAP, RULE_PACK_UNVERIFIED, APPROVAL_STALE, SEGREGATION_VIOLATION, PERIOD_LOCKED, PAYMENT_UNKNOWN, SCORE_INCOMPLETE, PRIVACY_THRESHOLD, BLOCKERS_OPEN, AUTOMATION_FROZEN, STEP_UP_REQUIRED, CAPABILITY_UNAVAILABLE, TOOL_DENIED, BUDGET_EXCEEDED (xem `packages/contracts/src/errors.ts`). Body validate bằng zod `z.strictObject` (`.parse` tự thành 422). Không dùng `z.any`/object tuỳ ý cho mutation.
9. Mọi mutation: `withIdempotency(req, reply, "METHOD /path", async () => ({ status, body: { data, meta: ctx.meta() } }), { required: true })`. Ghi `ctx.audit(q, {...})` trong cùng transaction (có `reason` khi có); sự kiện domain `ctx.outbox(q, {...})` chỉ mang id/hash/scope, không mang lương hay tài khoản.
10. Optimistic concurrency: body có `expected_version`; `assertVersion(row.version, body.expected_version)`; UPDATE tăng `version = version + 1`. Không last-write-wins.
11. Chuyển trạng thái chỉ qua command (`POST /x/:id/submit|approve|lock...`) + `assertTransition(machine, from, to)`. Không PATCH state tuỳ ý.
12. Tác vụ dài (tính lương cả kỳ, xuất báo cáo, nhập file lớn, agent run, khôi phục thử): trả 202 bằng `acceptJob(...)` + `registerJobHandler(queue, kind, handler)` (ở file route của nhóm, chạy khi import). Handler kiểm tra lại scope/quyền/freeze trước side effect và dùng `stillOwns(deps, job)` trước khi commit kết quả. Trong test gọi `await t.drain()`.
13. Phê duyệt: tạo bằng `createApproval(ctx, q, {...})` (subject_hash = hash phiên bản người duyệt thấy); đăng ký `registerApprovalHandler(kind, { permission, currentHash?, validate?, apply })` để S10 Hộp phê duyệt gọi chung `POST /approvals/:id/decisions`. Module có thể có endpoint riêng nhưng phải gọi `decideApproval` (một quyết định/yêu cầu, người gửi không tự duyệt, hash lệch → APPROVAL_STALE, hết hạn → APPROVAL_STALE). Dữ liệu trọng yếu đổi → `invalidateApprovals`.
14. Thao tác nhạy cảm (xuất tệp lương/ngân hàng, đổi tài khoản nhận, duyệt/khoá bảng lương, xuất dữ liệu cá nhân): `ctx.requireStepUp()` (UI dùng `useStepUp().ensure(action)`).
15. Ngày: `dateStr(v)` cho cột date, `iso(v)` cho timestamptz. Đồng hồ nghiệp vụ: `ctx.now()/ctx.nowIso()/ctx.today()` (demo neo 09:30 02/12/2026 giờ VN), không dùng `new Date()`.
16. Thiếu dữ liệu là `null` + lý do (`missing_reasons`), KHÔNG thay bằng 0. Tỷ lệ mẫu số 0 → null. Không cộng tiền, tỷ lệ, số lượng thành một điểm.
17. Dữ liệu từ tài liệu, CV, bình luận, nguồn ngoài là không đáng tin: hiển thị như dữ liệu, `detectPromptInjection` để gắn cờ, không thực thi.
18. Payroll chỉ tính bằng engine xác định (`calculatePayroll`); không lấy số do AI/LLM tính. Rule pack `verified=false` → chặn chế độ live, demo chạy được với nhãn.

## Quy tắc giao diện (bắt buộc)

1. `page.tsx` chỉ `export default`, `"use client"` đầu trang. Component/kiểu dùng chung của nhóm đặt ở `apps/web/components/gN-<tên>.tsx`.
2. Dữ liệu: `const state = useApi<T>(path)`; hiển thị qua `<ApiState state={state}>{(d) => …}</ApiState>` (loading skeleton, lỗi có mã + request ID + thử lại, 403 không lộ dữ liệu, 404). Thêm `<MetaBar meta={state.meta} onRefresh={state.reload} />` để luôn hiện thời điểm dữ liệu, một phần/cũ, trường bị ẩn.
3. `<PageHeader title subtitle? breadcrumb? actions?>` (tự thêm badge "Dữ liệu minh hoạ"). Màn chi tiết có breadcrumb về danh sách.
4. Bộ lọc lưu URL bằng `useUrlState` (không đưa PII lên URL). Đổi bộ lọc xoá selection.
5. Mutation: `const act = useAction(async (key, ...args) => api.post(url, body, key))` (tự sinh Idempotency-Key, khoá nút khi gửi). Kết quả qua `useToast()`. Job 202: hiển thị "đang xử lý", poll `/jobs/:id`, không báo thành công giả. 409 VERSION_CONFLICT: mở so sánh, không ghi đè. PAYMENT_UNKNOWN: "đang đối soát", không bao giờ "đã chi".
6. Mọi nút có hành vi thật, hoặc `disabledReason="lý do"` (thiếu quyền, capability chưa xác minh, còn blocker, kỳ đã khoá). Không có nút giả. Quyền UI bằng `useSession().can()/canAny()`; server vẫn kiểm.
7. Thao tác rủi ro dùng `ConfirmDialog` (tone danger/warning, `requireReason`) hoặc `ApprovalDialog` (đối tượng, phiên bản/hash, trước/sau, tổng, blocker, bằng chứng; blocker → không duyệt được). Mobile: xem bằng chứng trước nút duyệt.
8. Bảng dùng `DataTable` (sort, selection, chọn cột, footer nguồn + thời điểm, `mobileCard` cho màn nhỏ; cột danh tính cố định với bảng rộng). Trạng thái dùng `StateBadge state=…` hoặc `StatusBadge tone`.
9. Tiền: `<Money value redacted />` (đã ẩn theo quyền / N/A / số đầy đủ). Phút: `<Minutes />`, ngày công chỉ là quy đổi hiển thị (`workDays`).
10. Màu bằng token Tailwind: `text-navy`, `text-primary`, `bg-primary-soft`, `text-muted`, `border-border`, `bg-subtle`, `bg-table-head`, `text-success|warning|danger`, `bg-*-soft`, `text-ai`, `bg-cyan`, `bg-purple`. Không gradient, không neon. Tím chỉ cho nhãn/icon AI nhỏ.
11. Tiếng Việt có dấu đầy đủ. KHÔNG dùng gạch ngang dài (em dash). Không hứa thu nhập, không suy diễn hiệu suất từ giờ online, không gắn "ẩn danh tuyệt đối".
12. Responsive 390/1024/1440: lưới `grid-cols-1 … xl:grid-cols-N`, không tràn ngang ở 390px, bảng cuộn trong vùng riêng. Focus nhìn thấy, label cho input, `aria-label` cho nút icon, lỗi theo trường.
13. Chart: `LineChart`, `HBarCompare`, `StackedBar`, `IntervalBar`, `RingProgress` trong design system; luôn có `summary` mô tả cho screen reader.

## Component có sẵn (`@taki/design-system`)

Button (variant primary|secondary|ghost|danger|warning|link, size, icon, loading, disabledReason), StatusBadge, StateBadge, DemoBadge, Card (title, subtitle, actions), Skeleton, LoadingBlock, EmptyState, ErrorState, ForbiddenState, Notice (tone, title), Tabs, KeyValue, ProgressBar, Modal (size sm|md|lg, footer), Drawer, ConfirmDialog, ToastProvider/useToast, SourceBadge, DataFreshness, MetricCard, DataTable/Column, LineChart, RingProgress, HBarCompare, StackedBar, IntervalBar, Field, Input, Select, Textarea, Checkbox, Toggle, SegmentedControl, ApprovalDiff, CheckList, EvidencePanel, AuditTimeline, AIResponse. Đọc chữ ký props trong `packages/design-system/src/*.tsx` trước khi dùng.

## Dữ liệu minh hoạ (xương sống, `packages/fixtures/src/{world,time,payroll}.ts`)

Mốc đồng hồ demo: 09:30 ngày 02/12/2026 giờ VN (`2026-12-02T02:30:00Z`). Tháng 11 vừa kết thúc.

- Tenant `tn_taki` "TAKI GROUP (dữ liệu minh hoạ)": pháp nhân `le_taki` (TAKI DEMO, 120 người đang làm) và `le_lab` (TAKI LAB, 4 người `emp_lab01..04`). Tenant `tn_beta` (pháp nhân `le_beta`, 3 người `emp_bt01..03`) để kiểm thử cách ly.
- Đơn vị (`org_units` + `org_unit_revisions`): `u_root`; `u_mkt` Marketing 24; `u_sales` Kinh doanh 36 = `u_sales_hn` 18 + `u_sales_hcm` 17 + giám đốc KD 1; `u_edu` Đào tạo 30; `u_ops` Vận hành 30. FTE 114 (12 người bán thời gian 0,5). Vị trí `pos_*` trong world.ts.
- Hồ sơ: employment `emp_nv001`..`emp_nv122` (mã NV001..NV122), person `per_nv001`...; NV121 nghỉ 15/11, NV122 nghỉ 29/11 (status ended); NV119 vào 03/11, NV120 vào 16/11 (thử việc); NV087 đang báo trước nghỉ (exiting, ngày làm cuối 15/12); NV123 sắp vào 07/12 (prehire); `emp_nv045_old` là employment cũ đã kết thúc của cùng person NV045 (tái tuyển, T013); NV014 và NV052 trùng số điện thoại (T014).
- Lương: `compensation_revisions` (comp_<employment>_1; NV045 thay 18tr → 20tr từ 16/11; `comp_emp_nv037_2` chờ duyệt từ 01/01/2027), `contract_revisions`, `beneficiary_versions` (token `tok_acct_<employment>`, 4 số cuối), `statutory_profiles` (NV001 BH xác nhận 1.890.000).
- Người dùng demo (đăng nhập bằng email, không mật khẩu; mã xác thực lại demo `246810`):
  bao@ CEO (không gắn hồ sơ, không xem lương cá nhân) · lan@ HR nghiệp vụ (NV092) · trang@ C&B maker (NV095, chỉ le_taki) · minh@ checker/kế toán (NV097) · hung@ người duyệt cuối (NV091) · nam@ quản lý `u_sales_hn` (NV002) · my@ quản lý `u_mkt` (NV037) · linh@ nhân viên NV001 (chỉ của mình) · huy@ IT admin (NV100, không xem lương) · hoa@ kiểm toán/bảo vệ dữ liệu (NV104) · thanh@ chủ tenant Beta.
- Công: ca `st_hc_1` (08:30-17:30 nghỉ 12-13 không trả), `st_sang_1`, `st_chieu_1`, `st_dem_1` (22:00-06:00), `st_gay_1` (ca gãy 08-12 và 17-21), `st_half_1`; máy `dev_hn_01` (vân tay), `dev_hn_02` (lệch 180 giây, có mô hình hiệu chỉnh chờ duyệt), `dev_hcm_01` (không hướng, mất kết nối từ 05:58 hôm nay), `dev_mobile`. Roster `rv_<unit>_<yyyymm>_1` đã công bố + `rv_u_ops_202612_2` nháp. Log gốc `attendance_events` (~11.000, append-only), `work_intervals` (tháng 11), `timesheet_days` (10, 11, 01/12), `time_exceptions` (tháng 11 còn 8 mở: 3 thiếu giờ ra NV010/NV058/NV070, 2 không log NV015/NV072 — 5 cái này có đề nghị sửa công `tc_*` chờ duyệt; 2 sai ca NV110/NV111; 1 trùng chấm NV040), `time_corrections`, kỳ `tp_2026_10` (locked, snapshot `tss_2026_10_locked`), `tp_2026_11` (reviewed, snapshot xem trước `tss_2026_11_preview`), `tp_2026_12` (collecting); `time_snapshot_rows.days` = [{d, std, paid, unpaid, night, ot[]}] là input lương; `time_adjustments` `tadj_nv050_1030` (log về sau khoá kỳ). Phép: `leave_types` lt_al/lt_ul/lt_sick/lt_wed, `leave_requests`, `leave_ledger` (NV001: 4 + 10 − 6 − 2 = 6 ngày, 480 phút/ngày), 3 đơn chờ duyệt (NV001 21-22/12, NV005 chiều 10/12, NV044 14-15/12). OT `overtime_requests` (NV101 duyệt 120 phút, thực tế 90; NV098 vượt trần 40 giờ → escalated; `ot_nv110_1205` chờ duyệt). Công tác `bt_nv005_1110`.
- Lương: chính sách `pol_monthly_1` (active), `pol_monthly_2` (nháp chia 26); rule pack `rp_vn_2026_h1` (retired), `rp_vn_2026_h2` (reviewed, verified=false), `rp_vn_2027_draft` (needs_review). Kỳ `run_2026_10_reg_1` (locked, 120 người, NV001 gross 20.000.000 / BH 1.890.000 / PIT 130.500 / net 17.979.500), `run_2026_11_q3_1` (off_cycle hoa hồng quý III, locked, 10 người × net 10.000.000), `run_2026_11_reg_1` (calculated trên bảng công chưa khoá, 122 người, blocker NET_NEGATIVE của NV122, cảnh báo VARIANCE_HIGH). Bảng `payroll_calculations` (pc_<run>_<mã thường>), `payroll_calc_lines`, `payroll_issues`, `earning_events` (hoa hồng tháng 11 đã duyệt; thưởng KPI Marketing tháng 11 'earned' chưa duyệt), `variable_pay_schemes`.
- Phê duyệt chờ: `apr_run_11_check` (payroll_check cho checker), 5 time_correction, 3 leave, 1 overtime, 1 compensation; lịch sử đã duyệt của kỳ 10 và quý III. Uỷ quyền `dlg_nam_to_lan` (20-27/12).
- Chi trả: lô `pb_2026_10_main` (settled toàn bộ), `pb_2026_11_q3` (8 settled 80tr, 1 failed, 1 unknown; outstanding 20tr); `payment_obligations`, `payment_instructions`, `bank_observations`, `reconciliations`; người có giao dịch thất bại (NV016) có `ben_emp_nv016_2` chờ xác minh. Phiếu lương `payslips` kỳ 10 + quý III đã phát; `payroll_tickets`; `filing_drafts`.
- Kết nối `connectors` (máy chấm công mock, ngân hàng dạng tệp verified, API ngân hàng/ký số/thuế/BH not_configured).
- Bảng lõi hiệu suất `metric_definitions/scorecards/scorecard_metrics/metric_observations` chưa có dữ liệu: nhóm G6 nạp.

## Hợp đồng giữa các nhóm

- Approval kind và nhóm đăng ký handler: G1 `org_change`, `compensation`, `contract`, `offboarding`, `onboarding_confirm`; G2 `profile_change`, `beneficiary_change`; G3 `time_correction`, `leave`, `overtime`, `roster_publish`, `time_adjustment`, `time_period_lock`; G4 `payroll_check`, `rule_pack`, `pay_policy`, `payroll_adjustment`; G5 `payroll_approve`, `variable_pay`, `payment_retry`; G6 `scorecard`, `calibration`, `target_change`; G7 `lesson`, `privacy_request`, `access_grant`.
- Luồng lương: G3 khoá kỳ công → tạo `time_snapshots` kind locked + `time_snapshot_rows` (cùng cấu trúc days như fixture) + outbox `TimesheetLocked`. G4 tạo/tính kỳ (`payroll_runs`, `payroll_calculations`, `payroll_calc_lines`, `payroll_issues`, `run_hash`, `beneficiary_hash`), checker duyệt `payroll_check` → run `checked` + tạo approval `payroll_approve` (assignee_role final_approver, subject_hash = run_hash, beneficiary_hash, totals_hash, expires_at +7 ngày). Tính lại → version/hash mới + `invalidateApprovals`. G5 duyệt cuối + khoá (kiểm tra `checkBoundApproval`, segregation, snapshot locked, không blocker), tạo lô chi, xuất tệp, nhập sao kê, đối soát, phát phiếu lương, điều chỉnh.
- Log chấm công: G2 nhận log (thiết bị, di động, CSV) và ghi outbox `AttendanceEventAccepted` {employment_id, business_date, event_id}. G3 đăng ký consumer: kỳ chưa khoá → tính lại ngày đó (phiên bản mới); kỳ đã khoá → tạo `time_adjustments` đề xuất, không sửa snapshot (T032, T033).
- API cổng nhân viên dùng tiền tố `/api/v1/me/...` (ví dụ `/me/portal`, `/me/requests`); `GET /api/v1/me` đã dùng cho phiên đăng nhập, không ghi đè.
- G2 /me và cổng nhân viên chỉ đọc bảng của nhóm khác (ca, phép, phiếu lương đã công bố) theo `ctx.scope.employment_id`.
- G7 Tổng quan/Phân tích đọc bảng lõi (employments, assignments, payroll_runs, time_exceptions, approval_requests, scorecards); thiếu dữ liệu thì trả null + lý do.

## Kiểm thử

- Test API của nhóm: `apps/api/src/gN.test.ts` dùng `createTestApp()` (PGlite bộ nhớ + fixtures), `const a = await t.login("lan@example.com")`, `a.get/post/patch/put/del`, header `idem()`, `await a.stepUp()`, `await t.drain()`, `t.clock.advance(phút)`. Ghi mã ca nghiệm thu (T0xx) trong tên test.
- Chạy: `npx vitest run apps/api/src/gN.test.ts`; kiểu: `npx tsc --noEmit -p apps/api 2>&1 | grep -E "gN|lib/"` và `npx tsc --noEmit -p apps/web 2>&1 | grep -E "gN-|<route nhóm>"` (bỏ qua lỗi tạm thời ở file của nhóm khác). Toàn bộ: `pnpm test`.
- Dev server (API 3791 + web 3790) có thể đang chạy với DB đã seed từ trước; bảng/fixture mới chỉ có sau `pnpm db:reset` do người điều phối chạy. Không tự khởi động lại, reset server hay điều khiển trình duyệt.

## Quyền sở hữu file khi làm song song

Mỗi nhóm GN CHỈ tạo/sửa:
- `packages/db/migrations/05N_gN.sql` (bảng/cột mới; có thể `ALTER TABLE` bảng lõi để THÊM cột nullable; kết thúc bằng `SELECT taki_enable_rls();`; bảng mới có `tenant_id` + FK cặp `(tenant_id, id)` khi tham chiếu)
- `packages/fixtures/src/modules/gN.ts` (thêm dòng; `extraOrder` liệt kê bảng mới theo thứ tự FK; dòng của bảng lõi được phép thêm, không sửa dòng xương sống)
- `apps/api/src/routes/modules/gN.ts` và `apps/api/src/routes/modules/gN-*.ts`
- `apps/api/src/gN.test.ts`
- `apps/web/app/(app)/<route của nhóm>/**` và `apps/web/components/gN-*.tsx`
Không sửa file dùng chung (packages khác, context/server/http/lib, shell, page.tsx, common.tsx, lib/*). Cần bổ sung dùng chung thì ghi vào báo cáo cuối để người điều phối thêm.

## Ghi chú sau khi ghép 7 nhóm (23/11/2026)

- Bảng công hiện hành đọc qua view `timesheet_days_current` (tính lại chỉ ghi dòng mới cho ngày thay đổi, tăng `timesheet_version`). Đọc thẳng `timesheet_days` sẽ trùng dòng sau khi tính lại.
- Snapshot công đã khoá: `time_periods.snapshot_id` (bản đầu `tss_<yyyy>_<mm>_locked`, khoá lại sau mở kỳ có hậu tố `_r2`; bản bị thay có `superseded_at`). Lịch chỉ đọc roster `status = 'published'` và `shift_assignments.status = 'planned'`.
- Kỳ lương: mỗi dòng `payroll_runs` là một phiên bản; tính lại tạo dòng mới (version + 1), bản cũ `cancelled` + `superseded_by`. Đọc kỳ hiện hành với `superseded_by IS NULL`. Hash người nhận dùng chung `currentBeneficiaryHash` (apps/api/src/routes/modules/g4-calc.ts).
- Rule pack chưa xác minh là nhãn ở demo (không chặn duyệt), là điều kiện chặn ở live (G4 + G5 thống nhất).
- Consumer ghép nối ở `apps/api/src/routes/integration.ts`: `PayslipOpened` → phiếu "đã xem"; `BeneficiaryVersionChanged` → approval bảng lương chưa khoá mất hiệu lực, kỳ về "đã tính". G3 nhận `AttendanceEventAccepted`.
- Lỗi từ chối quyết định duyệt: `decideApproval` ném lỗi kèm `context.denied`; route gọi `auditDenied(ctx, id, reason)` NGOÀI transaction để audit không bị rollback.
- KPI "đủ dữ liệu" trên Tổng quan = scorecard kỳ có `score_status = 'final'` / tổng scorecard trong phạm vi (fixture 43/50 = 86%).
- Bảng trong vùng cuộn ngang: CSS chung đặt `position: relative` cho `.overflow-x-auto` (lớp base) để phần tử `sr-only` không làm tràn trang; Card và Tabs có `min-w-0`.
- Test xuyên nhóm: `apps/api/src/e2e.test.ts`.
