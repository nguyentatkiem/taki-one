# Quy ước triển khai TAKI VIDEO AGENT

Tài liệu cho mọi người (và agent) viết mã trong repo. Nguồn yêu cầu: `docs/DAC-TA.txt` (đặc tả 1.0, 16/11/2026) và 24 ảnh mẫu `docs/mau/`.

## 1. Kiến trúc

| Thư mục | Vai trò |
|---|---|
| `apps/web` | React 19 + Vite + React Router 8 + TanStack Query 5 + Tailwind 4. Giao diện 24 màn S01–S24 |
| `apps/api` | Fastify 5 + zod. REST `/api/v1`, phiên cookie, RBAC, audit |
| `apps/worker` | Vòng job Postgres (lease, heartbeat, `FOR UPDATE SKIP LOCKED`), ticker định kỳ |
| `packages/contracts` | Kiểu, enum trạng thái, nhãn tiếng Việt, ma trận quyền, zod schema dùng chung web và API |
| `packages/domain` | Logic thuần (điểm cơ hội, máy trạng thái, kế thừa cấu hình, hash duyệt, QA, múi giờ) + dịch vụ DB (`services/`) |
| `packages/adapters` | Hợp đồng capability, adapter mock (chỉ demo/test), thủ công, TikTok/Facebook chưa xác minh, Claude CLI, adapter tại máy |
| `packages/workflows` | Đồ thị bước có phiên bản, 5 preset agent, engine chạy run, bộ chụp cấu hình run |
| `packages/ui` | UI kit dùng chung (DataTable, MetricCard, StatusBadge, VideoPlayer, ApprovalPanel, AgentRunTimeline...) |
| `database/migrations` | SQL migration tuần tự |
| `fixtures` | Seed workspace thật "TAKI" + workspace "TAKI (Demo)" có nhãn Demo |
| `tests` | Vitest; mỗi file một database riêng |

## 2. Quy tắc bất biến (đặc tả mục 01, 16)
- Mọi dữ liệu nghiệp vụ thuộc workspace. Server lấy workspace từ phiên (`requireCtx`), không tin `workspace_id` trình duyệt gửi.
- Thiếu dữ liệu trả `null` kèm lý do; không dùng 0 thay cho chưa thu thập. UI hiển thị "Chưa có dữ liệu".
- Tiền: `amount_minor` (số nguyên) + `currency`; không cộng hai loại tiền.
- Thời gian lưu UTC (`timestamptz`); lịch hiển thị theo múi giờ kênh (`localToUtc`, `utcToLocal`).
- Trạng thái sản xuất, duyệt, gửi đăng, xuất bản tách riêng; chuyển trạng thái qua `assertTransition`.
- Bản ghi sửa đồng thời có `revision`; form gửi `expected_revision`, server trả 409 khi lệch (`assertRevision`).
- Xoá dữ liệu có lịch sử bằng `archived_at`; phiên bản đang được tham chiếu không xoá cứng.
- Mutation quan trọng ghi `audit()` trong cùng giao dịch; sự kiện nghiệp vụ qua `emit()` (outbox).
- Mock chỉ ở workspace demo hoặc `APP_ENV=test`, luôn gắn nhãn. Không có nút giả thành công: chưa làm thì `<NotImplemented reason>` hoặc `Button disabledReason`.
- Không đăng thật, không quét thật khi chưa có kết nối đã xác minh. Đăng tự động mặc định tắt.

## 3. API
- Phản hồi: `ok(req, reply, data, meta)` → `{data, meta:{request_id, next_cursor}}`. Lỗi: ném `DomainError(code, message, {fieldErrors})`; handler chuẩn hoá thành `{error:{code,message,field_errors,retryable}, request_id}`.
- Mã lỗi: 400 sai input, 401, 403 mất quyền, 404 ngoài phạm vi, 409 xung đột phiên bản, 422 vi phạm nghiệp vụ, 429, 503.
- Validate: `parse(zodSchema, req.body)`.
- Quyền: `requirePermission(ctx, 'content.review')`... theo `PERMISSION_MATRIX` (contracts/permissions.ts). Kênh: `scopeSql`, `assertChannelScope` (ngoài phạm vi trả 404).
- Danh sách: `?limit` (mặc định 25, tối đa 100) + `cursor`, dùng `keyset()` trong `http.ts`.
- Idempotency: thao tác tạo việc dùng header `Idempotency-Key` + `withIdempotency()`.
- Mutation từ trình duyệt bắt buộc header `x-tva-client: web` (chống CSRF; `lib/api.ts` tự gửi).
- Không trả secret, token, stack trace. Dùng `redact()` khi log.

## 4. Worker và workflow
- API chỉ tạo job (`enqueue`), worker thực thi. Handler đăng ký bằng `registerHandler(kind, fn)`; việc định kỳ `registerTicker`.
- Engine (`packages/workflows/src/engine.ts`): `createRun` chụp cấu hình (`buildRunSnapshot`), `executeRun`, `retryStep`, `cancelRun`. Bước trả phí reserve ngân sách trước khi gọi provider; vượt ngân sách thì không gọi.
- Executor của action đăng ký bằng `registerExecutor(action, {estimateInput?, run})`.

## 5. Web
- Dữ liệu: `useApi`, `useApiList` + `flatPages`, `useApiMutation`, `api.post(..., body, idempotencyKey)`; lỗi hiển thị bằng `errorText` hoặc `QueryState`.
- Bộ lọc trên URL: `useUrlState({...})`. Bộ lọc toàn cục (brand, channel, period) qua `useGlobalFilters().qs` ghép vào query API (`brand_id`, `channel_id`, `period`). Link nội bộ bọc `useKeepGlobal()` để giữ bộ lọc.
- Quyền (chỉ UX): `useCan()`, `useDenyReason()(action)` cho `disabledReason`.
- Form: lỗi tại trường từ `ApiError.field_errors`, `useUnsavedChanges(dirty)`, khoá nút khi đang gửi (chống gửi lặp), lỗi mạng giữ nguyên nội dung đã nhập.
- Mỗi trang: `PageHeader` có mã màn (S01...), breadcrumb, mô tả, thao tác chính. Mọi danh sách có loading, rỗng, lỗi, mất quyền, dữ liệu cũ.
- Responsive: desktop ≥1280 sidebar đầy đủ; điện thoại bảng thành thẻ (`DataTable` tự làm), thao tác quan trọng đặt trong `MobileActionBar`. Video dọc giữ 9:16.
- Văn phong tiếng Việt có dấu; không dùng gạch ngang dài trong nội dung.

## 6. Kiểm thử
- `tests/<nhóm>/*.test.ts`, mỗi file gọi `setupTestDb('<tên_duy_nhất>')` (database riêng), `makeApp`, `login(app, email, ws)`, `drainJobs(pool)`.
- Tài khoản test: owner `owner@test.local`, người dùng demo trong `fixtures/demo/ids.ts` (USERS), cùng mật khẩu `PASSWORD` của helpers.
- Chạy: `pnpm test`, kiểm kiểu `pnpm typecheck`.
