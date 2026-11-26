# Hướng dẫn phát triển TAKI ADS AI OS

Tài liệu cho người (và agent) viết thêm module. Đọc kỹ trước khi code. Nguồn nghiệp vụ chuẩn là `docs/spec/` (đặc tả), ảnh tham chiếu ở `docs/spec/ui/UI_XX.jpg`.

## Cấu trúc

```
apps/api            Fastify, API nội bộ /api/v1 (cổng 3561)
  src/routes/<module>.ts   mỗi module một file, export register(app, deps)
  src/lib/metrics.ts       truy vấn số liệu dùng chung (kỳ, platform, business, attribution, leads)
  src/lib/idempotency.ts   withIdempotency(req, reply, route, handler, { required })
  src/lib/audit.ts         audit(q, ctx, {...}), outbox(q, ctx, topic, id, payload)
  src/http.ts              sendOk, pageOf, pickSort, sortRows, iso, ymd, minor, num
  src/context.ts           req.ctx: tenant, user, perms, q(), tx(), require(), scopedAccountIds(), meta()
  src/testkit.ts           createTestApp(), login(email), drain() cho test
apps/web            Next.js 16 App Router (cổng 3560), rewrite /api/v1 → API
  app/(app)/<route>/page.tsx   màn trong AppShell
  components/page.tsx      PageHeader, ApiState, MetaBar
  lib/api.ts               useApi, useAction (Idempotency-Key + chống double-click), useUrlState, qs, api.*
  lib/session.tsx          useSession() → session, can(perm); useDenied()
  lib/format.ts            money, moneyFull, number, percent, ratio, dateTime, date, perDay, shortDate
packages/design-system     component chung (xem src/index.ts)
packages/domain            công thức thuần + test (money, goals, approval, budget, policy, rules, quality, attribution, experiments, alerts, saga)
packages/runtime           gateway thực thi lệnh (createActionPlan), worker sync/actions/outbox, scheduler
packages/db                migrations SQL, client PGlite/pg, seed
packages/test-fixtures     dữ liệu minh hoạ
```

## Quy tắc API (bắt buộc)

1. Mọi route nghiệp vụ dưới `/api/v1/...`, đọc tenant từ `req.ctx` (không bao giờ nhận tenant_id từ body/query).
2. Đầu handler: `ctx.require("perm.key")` (danh sách quyền ở `packages/contracts/src/permissions.ts`).
3. Truy vấn bằng `ctx.q(sql, params)` (đã đặt app.tenant_id, RLS chặn chéo tenant). Ghi nhiều bảng dùng `ctx.tx(async (q) => ...)`.
   Không cần `WHERE tenant_id = ...` cho SELECT (RLS lo), nhưng INSERT phải ghi `tenant_id = ctx.tenant.id`.
4. Phạm vi brand/tài khoản: `await ctx.scopedAccountIds()` (null = toàn tenant) và `ctx.assertAccountInScope(id)` cho detail (ngoài phạm vi trả 404).
5. Response: `return sendOk(reply, data, await ctx.meta(), { page })`. Danh sách: lọc trong SQL, sort bằng `pickSort` (allowlist) + `sortRows`, phân trang `pageOf(rows, cursor, limit)`.
6. Lỗi: `throw new DomainError("CODE", "thông điệp tiếng Việt", { fieldErrors, details })`. Validate body bằng zod (`.parse` tự thành 422).
7. Mutation có tiền/trạng thái/cấu hình: bọc `withIdempotency(req, reply, "METHOD /path", async () => ({ status, body: { data, meta } }), { required: true })`.
   Ghi `audit(q, ctx, {...})` trong cùng transaction. Optimistic concurrency: body có `version`, so với DB, lệch → `CONFLICT`.
8. Mọi thay đổi trên nền tảng quảng cáo (ngân sách, pause, tạo campaign) PHẢI đi qua `createActionPlan(q, {...})` của `@taki/runtime`
   (trả plan QUEUED; worker kiểm tra lại và thực thi). Không bao giờ UPDATE trực tiếp ad_entities để giả là đã áp dụng.
9. Tiền: cột bigint minor units; trả JSON dạng chuỗi (`minor(v)`), không dùng float. Tỷ lệ tổng = tổng tử / tổng mẫu. Mẫu số 0 → null (N/A), không thay bằng 0.
10. Ngày: `iso(v)` cho timestamptz, `ymd(v)` hoặc `col::text` cho date. Báo cáo theo timezone tenant (`ctx.tenant.timezone`).
11. Đồng hồ: dùng `ctx.now()` / `ctx.nowIso()` (demo clock), không dùng `new Date()` cho nghiệp vụ.

## Quy tắc giao diện (bắt buộc)

1. File `page.tsx` chỉ `export default`. Kiểu/hàm dùng chung đặt trong `components/<module>.tsx`.
2. `"use client"` ở đầu trang. Lấy dữ liệu bằng `useApi`, hiển thị qua `<ApiState state={...}>` (loading, error có mã yêu cầu + thử lại, forbidden, 404).
   Thêm `<MetaBar meta={state.meta} onRefresh={state.reload} />` để hiện data_as_of, một phần, dữ liệu cũ.
3. `<PageHeader title breadcrumb? actions?>` tự thêm badge "Dữ liệu minh hoạ". Màn chi tiết có breadcrumb.
4. Bộ lọc lưu URL bằng `useUrlState`. Đổi bộ lọc xoá selection.
5. Mutation dùng `useAction(async (key, ...args) => api.post(url, body, key))`: tự sinh Idempotency-Key, khoá nút khi đang gửi.
   Hiện kết quả bằng `useToast()`. QUEUED/SUBMITTED không bao giờ hiển thị là "đã áp dụng"; chỉ VERIFIED.
6. Mọi nút có hành vi thật hoặc `disabledReason="lý do"`. Không có nút giả. Kiểm quyền UI bằng `useSession().can(perm)` (server vẫn kiểm).
7. Thao tác nguy hiểm dùng `ConfirmDialog` (tone danger, requireReason/requireText khi cần). Drawer/Modal có sẵn focus trap.
8. Bảng dùng `DataTable` (sort, selection, chọn cột, footer nguồn + thời điểm, `mobileCard` cho màn nhỏ). Nhãn trạng thái dùng `StatusBadge` (có chữ + icon).
9. Màu: dùng token Tailwind `text-navy`, `text-primary`, `bg-primary-soft`, `text-muted`, `border-border`, `bg-subtle`, `text-success|warning|danger`, `bg-*-soft`, `text-ai`. Không gradient, không neon. AI chỉ dùng màu tím ở nhãn/icon nhỏ.
10. Tiếng Việt có dấu đầy đủ. Không gạch ngang dài (em dash). Số liệu minh hoạ lấy từ API, không viết cứng trên giao diện.
11. Responsive: lưới `grid-cols-1 ... xl:grid-cols-N`; không tràn ngang ở 390px; bảng tự cuộn trong vùng của nó.

## Kiểm thử

- Test API: tạo `apps/api/src/<module>.test.ts` dùng `createTestApp()` (PGlite bộ nhớ, dữ liệu minh hoạ), `const a = await t.login("minhanh@example.com")`, `a.get/post/patch`, header `{ "idempotency-key": "..." }`, `t.drain()` để chạy worker.
- Chạy: `pnpm test` (toàn bộ) hoặc `npx vitest run apps/api/src/<file>`; kiểu: `cd apps/api && npx tsc --noEmit -p .`, `cd apps/web && npx tsc --noEmit -p .`.
- Tài khoản minh hoạ: nguyenkhanh@example.com (CEO + quản trị, 2 doanh nghiệp), minhanh@example.com (marketing lead), hoang@example.com (media buyer), quang@example.com (kiểm duyệt nội dung), lan@example.com (dữ liệu), tuan@example.com (kiểm toán), mai@example.com (media buyer chỉ brand AI Business Systems), lythanh@example.com (CEO tenant B).

## Dữ liệu minh hoạ chính

Tenant `tn_taki_demo` (TAKI GROUP), kỳ tháng 11/2026 (đồng hồ demo neo 29/11/2026 09:55 giờ VN). 9 tài khoản `acc_meta_hn|hcm|rmk`, `acc_tt_main|video|lead`, `acc_gg_search|yt|academy`.
Tổng: chi 120 triệu, doanh thu thuần 600 triệu, 100 khách mới, 1000 lead đạt. Xem `packages/test-fixtures/src/index.ts` để biết id các bản ghi.
