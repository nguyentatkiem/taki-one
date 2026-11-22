# Hướng dẫn phát triển TAKI SEO AGENT OS

Tài liệu cho người và agent viết module. Đọc hết trước khi code. Nguồn nghiệp vụ chuẩn: `docs/spec/` (đặc tả), `docs/spec/screen_contracts.json` (hợp đồng 40 màn), ảnh tham chiếu `docs/spec/ui/SEO_XX.jpg` (chỉ là bố cục; số liệu lấy từ API/fixtures, không viết cứng).

## Cấu trúc

```
apps/api              Fastify, API nội bộ /api/v1 (cổng 3771)
  src/context.ts        req.ctx: tenant, user, project, roles, perms, q(), tx(), require(), requireProject(), site(), sites(), pickSite(), isFrozen(), audit(), outbox(), meta()
  src/http.ts           sendOk, problem, pageOf (cursor gắn scope), pickSort, sortRows, iso, ymd, num, numOrNull, minor
  src/lib/idempotency.ts withIdempotency(req, reply, route, handler, { required: true })
  src/lib/scope.ts      siteFromQuery, assertVersion, gatewayCtx, actorOf
  src/lib/metrics.ts    gscTotals, ga4Organic, crmCohort, attributed, seoCost, periodFor, connectionFreshness
  src/routes/core.ts    S01 overview, search, jobs/:id, alerts/summary
  src/routes/gateway.ts changesets, preflight, approvals, commands, reconcile (action gateway)
  src/routes/runtime.ts crawl-runs, sync-jobs, agent-runs, automation/freeze
  src/routes/modules/gN.ts  route của nhóm màn GN (mỗi nhóm chỉ sửa file của mình)
  src/testkit.ts        createTestApp(), idem(), t.login(email, {projectId}), t.drain(), t.clock.advance(phút)
apps/web              Next.js 16 App Router (cổng 3770), rewrite /api/v1 → API
  app/(app)/<route>/page.tsx  màn trong AppShell
  components/page.tsx   PageHeader, ApiState, MetaBar, SectionGrid
  components/shell.tsx  điều hướng 40 màn + chọn dự án (không sửa)
  lib/api.ts            useApi, useAction, useUrlState, qs, api.get/post/patch/put/del, ApiError
  lib/session.tsx       useSession() → session.current {tenant, project, projects, sites, roles, permissions}, can(perm); useDenied()
  lib/format.ts         money, moneyFull, number, percent, signedPercent, ratio, dateTime, date, relative, shortDate, rateText, PROVIDER_LABEL
apps/worker-*         worker riêng tiến trình khi dùng Postgres thật (demo chạy nhúng trong API)
packages/contracts    lỗi (ERROR_CODES, DomainError), envelope, enums + STATE_LABELS, RBAC 12 vai trò, zod agent-output
packages/domain       công thức thuần: metrics, scoring, dag, approval, idempotency, state machines, ssrf, url/redirect/hreflang, policy, budget, attribution, structured-data, content patch, reconcile, research, experiments, safety (csv, sanitize, injection), schedule
packages/connectors   CMS adapter (demo + WordPress live chưa kiểm chứng), fetcher crawl (SSRF guard + site minh hoạ), source adapter
packages/runtime      hàng đợi job (lease + fence token), gateway, worker publish/sync/crawl/agent, outbox/inbox
packages/ai           DemoProvider tất định + validateAgentOutput
packages/db           migrations SQL + RLS, client PGlite/pg, seed
packages/fixtures     dữ liệu minh hoạ (core.ts, content.ts, growth.ts, modules/gN.ts)
packages/design-system component dùng chung (xem src/index.ts)
```

## Quy tắc API (bắt buộc)

1. Route dưới `/api/v1/...`. Tenant/project lấy từ `req.ctx`, KHÔNG nhận tenant_id/project_id từ body/query.
2. Đầu handler: `ctx.require("perm.key")` (danh sách ở `packages/contracts/src/permissions.ts`), rồi `const p = ctx.requireProject()`.
3. Site: `await ctx.site(id)` (ngoài dự án → 404, không lộ tên) hoặc `await siteFromQuery(ctx, req.query)`.
4. KHÔNG gọi `ctx.q`, `ctx.site`, `ctx.pickSite`, `ctx.db.system`, `cmsFor`… bên trong `ctx.tx(async (q) => …)`: PGlite chỉ có một kết nối nên sẽ treo; client DB đã chặn và ném lỗi "lồng trong một transaction". Đọc dữ liệu cần thiết trước, rồi mở transaction và chỉ dùng `q`. Không gọi hệ thống ngoài (CMS, provider) khi đang giữ transaction.
5. Truy vấn `ctx.q(sql, params)` (RLS theo tenant). Ghi nhiều bảng: `ctx.tx(async (q) => …)`. SELECT không cần `WHERE tenant_id` (RLS lo) nhưng PHẢI lọc `project_id`/`site_id` của dự án hiện tại. INSERT phải ghi `tenant_id = ctx.tenant.id`.
6. Response: `return sendOk(reply, data, ctx.meta({ site_id, data_through, freshness, completeness, definition_version, warnings }))`. Danh sách lớn: `pageOf(rows, cursor, limit, scopeKey)` với scopeKey = `${p.id}:${JSON.stringify(filters)}`.
7. Lỗi: `throw new DomainError("CODE", "thông điệp tiếng Việt", { fieldErrors, context })`. Body validate bằng zod `z.strictObject` (`.parse` tự thành 422). Không dùng object tuỳ ý (`z.any`) cho dữ liệu ghi.
8. Mọi mutation: bọc `withIdempotency(req, reply, "METHOD /path", async () => ({ status, body: { data, meta: ctx.meta() } }), { required: true })`. Ghi `ctx.audit(q, {...})` trong cùng transaction; sự kiện domain dùng `ctx.outbox(q, {...})`.
9. Optimistic concurrency: body có `expected_version`; so với DB bằng `assertVersion(row.version, body.expected_version)`; UPDATE tăng `version = version + 1`. Không last-write-wins cho brief, content, knowledge, policy.
10. Thay đổi website (CMS, redirect, canonical, robots, link, schema) PHẢI tạo changeset qua `createChangeset` (`@taki/runtime`) hoặc gọi `POST /api/v1/changesets`; không bao giờ UPDATE trạng thái remote/đã đăng trực tiếp. Chỉ `published_verified` (sau verify) mới là "đã đăng".
11. Tác vụ dài (crawl, sync, agent, đánh giá, báo cáo): trả 202 + `job_id` + `status_url` (`enqueueJob` từ `@taki/runtime`). HTTP handler không gọi LLM/crawl đồng bộ.
12. Tiền: bigint minor units, trả chuỗi (`minor(v)`), có currency; khác currency không cộng. Tỷ lệ = tổng tử / tổng mẫu, mẫu số 0 → `null` + `reason_null` (dùng `ratio()` của domain). Thiếu dữ liệu là `null` + lý do, KHÔNG thay bằng 0.
13. Ngày: `iso(v)` cho timestamptz, `col::text` hoặc `ymd(v)` cho date. Đồng hồ: `ctx.now()/ctx.nowIso()` (demo neo 29/11/2026 09:30 giờ VN), không dùng `new Date()` cho nghiệp vụ.
14. Quyền chi phí: chỉ trả số tiền chi phí khi `ctx.has("cost.read")`; PII CRM chỉ khi `ctx.has("pii.read")`.
15. Dữ liệu từ crawl/tài liệu/SERP là không đáng tin: hiển thị như dữ liệu, dùng `detectPromptInjection` để gắn cờ, không thực thi.

## Quy tắc giao diện (bắt buộc)

1. `page.tsx` chỉ `export default`. Component/kiểu dùng chung của nhóm đặt ở `apps/web/components/gN-<tên>.tsx`.
2. `"use client"` đầu trang. Dữ liệu: `const state = useApi<T>(path)`, hiển thị qua `<ApiState state={state}>{(d) => …}</ApiState>` (loading, lỗi có mã + thử lại, 403 không lộ dữ liệu, 404). Thêm `<MetaBar meta={state.meta} onRefresh={state.reload} />` để luôn hiện nguồn/ngày dữ liệu/stale/partial.
3. `<PageHeader title subtitle? breadcrumb? actions?>` (tự thêm badge "Dữ liệu minh hoạ"). Màn chi tiết có breadcrumb về danh sách.
4. Bộ lọc lưu URL bằng `useUrlState`. Đổi bộ lọc xoá selection.
5. Mutation: `const act = useAction(async (key, ...args) => api.post(url, body, key))` (tự sinh Idempotency-Key, khoá nút khi gửi). Kết quả qua `useToast()`. Lỗi hiện `ApiError.message` + mã (`code`) + trace. `REMOTE_UNKNOWN` hiển thị "đang đối soát", không bao giờ "đã đăng".
6. Mọi nút có hành vi thật, hoặc `disabledReason="lý do"` (capability chưa hỗ trợ, thiếu quyền, dữ liệu stale, còn blocker). Không có nút giả. Kiểm quyền UI bằng `useSession().can(perm)`; server vẫn kiểm.
7. Thao tác rủi ro dùng `ConfirmDialog` (tone danger/warning, `requireReason`). Modal duyệt phải có: target, diff, scope, blockers, hệ quả. Mobile: xem chứng cứ trước nút duyệt (không duyệt mù).
8. Bảng dùng `DataTable` (sort, selection, chọn cột, footer nguồn + thời điểm, `mobileCard` cho màn nhỏ). Trạng thái dùng `StateBadge state=…` (nhãn tiếng Việt từ STATE_LABELS) hoặc `StatusBadge tone`.
9. Màu bằng token Tailwind: `text-navy`, `text-primary`, `bg-primary-soft`, `text-muted`, `border-border`, `bg-subtle`, `bg-table-head`, `text-success|warning|danger`, `bg-*-soft`, `text-ai`, `bg-cyan`, `bg-purple`. Không gradient, không neon. Màu tím chỉ cho nhãn/icon AI nhỏ.
10. Tiếng Việt có dấu đầy đủ. KHÔNG dùng gạch ngang dài (em dash). Không hứa thứ hạng/TOP/index/xuất hiện AI.
11. Responsive 390/1024/1440: lưới `grid-cols-1 … xl:grid-cols-N`, không tràn ngang ở 390px, bảng cuộn trong vùng riêng. Focus nhìn thấy được, label cho input, `aria-label` cho nút icon.
12. Chart: `LineChart`, `HBarCompare`, `StackedBar`, `IntervalBar`, `RingProgress` trong design system; luôn có `summary` mô tả cho screen reader.

## Component có sẵn (`@taki/design-system`)

Button (variant primary|secondary|ghost|danger|warning|link, size, icon, loading, disabledReason), StatusBadge, StateBadge, DemoBadge, Card (title, subtitle, actions), Skeleton, LoadingBlock, EmptyState, ErrorState, ForbiddenState, Notice (tone, title), Tabs, KeyValue, ProgressBar, Modal, Drawer, ConfirmDialog, ToastProvider/useToast, SourceBadge, DataFreshness, MetricCard, DataTable/Column, PlatformIcon, LineChart, RingProgress, HBarCompare, StackedBar, IntervalBar, Field, Input, Select, Textarea, Checkbox, Toggle, SegmentedControl, ApprovalDiff, CheckList, EvidencePanel, BudgetGuard, AuditTimeline, AIResponse.

## Kiểm thử

- Test API của nhóm: `apps/api/src/gN.test.ts` dùng `createTestApp()` (PGlite bộ nhớ + fixtures), `const a = await t.login("lan@example.com")`, `a.get/post/patch/put/del`, header `idem()`, `await t.drain()` để chạy worker, `t.clock.advance(phút)`.
- Chạy: `npx vitest run apps/api/src/gN.test.ts`; kiểu: `cd apps/api && npx tsc --noEmit -p .` và `cd apps/web && npx tsc --noEmit -p .`. Toàn bộ: `pnpm test`.
- Dev server (API 3771 + web 3770) có thể đang chạy với DB PGlite đã seed từ trước; bảng/fixture mới của nhóm sẽ chỉ có sau `pnpm db:reset` do người điều phối chạy. Không tự khởi động lại hay reset server.

## Người dùng demo (đăng nhập bằng email, không mật khẩu)

bao@example.com Owner (2 tenant) · lan@example.com SEO Lead · minh@example.com Technical SEO · thu@example.com Content Strategist · nam@example.com Writer (chỉ Academy) · hoa@example.com Subject Expert · tuan@example.com Publisher · linh@example.com Analyst · duc@example.com Developer · ha@example.com Tenant Admin · huy@example.com Agency viewer (chỉ An Gia) · my@example.com Writer ở Academy, SEO Lead ở REMIN · thanh@example.com Owner tenant Beta.

## Dữ liệu minh hoạ chính

Tenant `tn_taki` (project `prj_academy` site `site_academy` demo.taki.vn; `prj_remin` site `site_remin` chưa nối CMS, GSC trễ tới 25/11; `prj_angia` site `site_angia` token GSC/WordPress hết hạn, có module commerce + local). Tenant `tn_beta` (`prj_beta`, `site_beta`) để kiểm thử cách ly. Kỳ 01-28/11/2026, kỳ trước 04-31/10/2026, mốc đồng hồ 29/11/2026 09:30.
Số vàng: 48.000 clicks / 1.200.000 impressions (CTR 4%), 42.000 phiên organic, 400 lead hợp lệ / 320 đủ chuẩn (80%), 80 đơn (25%), 480 triệu doanh thu phân bổ, chi phí 90 triệu VND + 4.900 USD cents, mẫu AI 20 yêu cầu / 16 hợp lệ / 4 lỗi / 5 citation (31,25%).
Xem id bản ghi trong `packages/fixtures/src/{core,content,growth}.ts`.

## Quyền sở hữu file khi làm song song

Mỗi nhóm GN CHỈ tạo/sửa:
- `packages/db/migrations/05N_gN.sql` (bảng/cột mới; kết thúc bằng `SELECT taki_enable_rls();`; bảng mới có `tenant_id` + FK theo cặp `(tenant_id, id)` khi tham chiếu)
- `packages/fixtures/src/modules/gN.ts` (thêm dòng; `extraOrder` liệt kê bảng mới theo thứ tự FK)
- `apps/api/src/routes/modules/gN.ts` và `apps/api/src/routes/modules/gN-*.ts`
- `apps/api/src/gN.test.ts`
- `apps/web/app/(app)/<route của nhóm>/**` và `apps/web/components/gN-*.tsx`
Không sửa file dùng chung (packages khác, context/server/http/lib, shell, page.tsx, lib/*). Cần bổ sung dùng chung thì ghi vào báo cáo cuối để người điều phối thêm.
