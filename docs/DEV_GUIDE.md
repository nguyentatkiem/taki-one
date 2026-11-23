# Hướng dẫn phát triển TAKI WORKSPACE

Tài liệu cho người và agent viết module. Đọc hết trước khi code.

- Nguồn nghiệp vụ chuẩn: `docs/spec/TAKI_WORKSPACE_DAC_TA.md` (22 mục; mục 19 là danh mục 40 màn, mục 21 là nghiệm thu AC01-AC16).
- Ảnh bố cục: `docs/spec/ui/TAKI_WORKSPACE_NN_Mxx_Myy.jpg` (mỗi ảnh 4 màn). Ảnh chỉ là bố cục; chữ/số trong ảnh có thể lệch, đặc tả là nguồn chính. Số liệu lấy từ API/fixtures, không viết cứng.
- Danh mục màn + đường dẫn mẫu: `apps/web/lib/screens.ts` (trang `/screens`).

## Chạy

- `pnpm dev`: API `127.0.0.1:3851` (Fastify, PGlite nhúng `.data/pglite`, worker nhúng) + web `127.0.0.1:3850` (Next.js 16, rewrite `/api/v1` → API).
- `pnpm db:reset`: xoá PGlite demo và nạp lại fixtures. `pnpm test`: toàn bộ test. Một file: `npx vitest run apps/api/src/gN.test.ts`.
- Kiểu: `npx tsc --noEmit -p apps/api` và `npx tsc --noEmit -p apps/web` (lọc file nhóm mình: `| grep -E "gN|<route>"`).
- Tài khoản demo: xem `packages/fixtures/src/world.ts` (`DEMO_LOGINS`, mật khẩu chung `DEMO_PASSWORD`, mã MFA `DEMO_MFA_CODE`). Đồng hồ demo neo **09:30 thứ Ba 24/11/2026 giờ VN** (`2026-11-24T02:30:00Z`).

## Cấu trúc

```
apps/api/src
  context.ts        req.ctx: tenant {id,name,settings}, member {id, display_name, department_id, manager_id, kind, timezone}, roles, perms, isGuest,
                    q(), tx(), has(), require(), requireAny(), requireStepUp(), audit(q,…), outbox(q,…), emit({to, type, data}), meta(), setting(k, fallback), now()/nowIso()/today()
  realtime.ts       bus SSE trong tiến trình; realtime.publish(tenant, memberIds, event)
  http.ts           sendOk, problem, pageOf (cursor theo scope), pickSort, sortRows, iso, dateStr, num, numOrNull
  lib/idempotency.ts withIdempotency(req, reply, "METHOD /path", handler, { required: true })
  lib/common.ts     assertVersion, acceptJob/sendAccepted (202), isFrozen/assertNotFrozen, membersLite(ctx, ids) → Map, lite(map, id)
  lib/access.ts     conversationAccess/requireConversationRead/requireConversationPost/groupCan/readableConversations,
                    readableProjectIds/taskVisibilitySql/canReadTask/isProjectManager, documentAccess, fileReadable, objectReadable,
                    postReadable/audienceIncludes, announcementReadable, meetingReadable, directReports
  lib/messages.ts   appendMessage(ctx, q, {...}) (cấp seq, chống trùng client_msg_id, cập nhật preview/con trỏ đọc, outbox message.created, emit),
                    postCard(ctx, q, conversationId, {type, object_id, version, body?}), emitCardUpdated(ctx, type, objectId, version)
  lib/cards.ts      registerCardResolver(type, async (ctx, ids) => Map<id, CardView|null>), resolveCards(ctx, refs)
  lib/notify.ts     notify(q, {tenant_id, member_ids, category, kind, title, body, link, object_type, object_id, actor_member_id, priority, dedupe_key, at})
  lib/ai.ts         withAiRun(ctx, {kind, agent_key, title, scope, input_redacted, input_chars, idempotency_key}, fn) → {run_id, output, cost_vnd}
  lib/storage.ts    kho byte tệp (demo .data/objects)
  routes/core.ts    /jobs/:id, /stream (SSE), /members/lookup, /members/picker, /reference, /presence, /badges
  routes/files.ts   /uploads (tải từng phần), /files, /files/:id, /files/:id/link, /files/raw/:token, /files/:id/revoke + job files:scan
  routes/auth.ts    /auth/session (mật khẩu), /auth/mfa, /auth/recover, /auth/select-tenant, /auth/step-up, /auth/logout, /me, /me/workspaces
  routes/modules/gN.ts (+ gN-*.ts)  route của nhóm GN
  testkit.ts        createTestApp(), idem(), t.login(email, {tenantId?, stepUp?}), agent.get/post/patch/put/del, t.drain(), t.clock.advance(phút)
apps/web
  app/(app)/<route>/page.tsx   màn trong AppShell (40 màn)
  components/shell.tsx  khung (không sửa); useChrome({fullBleed, mobileTopBar, mobileBottomTabs}) để trang chat/phòng họp tràn viền; useBadges()
  components/page.tsx   PageHeader, ApiState, MetaBar, SectionGrid
  components/common.tsx Avatar, PresenceDot, PersonLabel, AvatarStack, MemberPicker, StatusPill, EmptyHint, FileTypeIcon, FileChip, useFiles, openFile,
                        useUploader + UploadQueue + DropZone (tải từng phần, tạm dừng/tiếp tục), InteractiveCard (thẻ chat dùng chung), useStepUp, TimeText, SearchBox, StatTile
  lib/api.ts            useApi, useAction (Idempotency-Key tự sinh), useUrlState, qs, api.get/post/patch/put/del, ApiError
  lib/session.tsx       useSession() → { session.current {tenant, member, roles, permissions, is_guest, prefs}, can(p), canAny(...), me }
  lib/realtime.tsx      useRealtime(["message.created", ...], handler) (+ "resync" khi nối lại), useRealtimeStatus(), useOnline()
  lib/format.ts         timeOf, dmy, dm, chatTime, dayLabel, dueHint, fileSize, pct, duration, weekdayName, localDateOf
packages/contracts    ERROR_CODES + DomainError, envelope, ROLES/PERMISSIONS (permissions.ts), STATE_LABELS, zAiOutput
packages/domain       state.ts (máy trạng thái task, approval_request, meeting, minutes, review, goal, file, post...), text.ts (fold bỏ dấu, matches, snippet có highlight,
                      parseMentions @[Tên](mem_id), plainText, initials), kpi.ts (scoreMetric/scoreScorecard/validateWeights/onTimeRate/workload),
                      tasks.ts (taskCommandDenied, availableTaskCommands, effectiveReviewer, dueChangeDenied, checklistProgress), messages.ts (messageStatus, withinEditWindow, inQuietHours, mentionAllAllowed), tz.ts, temporal.ts, safety.ts (detectPromptInjection, csvCell)
packages/ai           summarizeMessages, extractTaskDraft, parseDue, answerFromDocuments, draftMinutes, performanceSuggestions, estimateCost (TẤT ĐỊNH, không gọi mạng)
packages/db           migrations/*.sql (schema đầy đủ cho 40 màn) + RLS, client PGlite/pg, seed
packages/fixtures     world.ts (xương sống), ids.ts (mã cố định của kịch bản), modules/gN.ts (dữ liệu của nhóm)
packages/design-system Button(variant primary|secondary|ghost|danger|warning|link, size sm|md|lg, icon, loading, disabledReason), StatusBadge(tone), Card, Skeleton, LoadingBlock, EmptyState,
                      ErrorState, ForbiddenState, Notice, Tabs, KeyValue, ProgressBar, Modal(size sm|md|lg, footer), Drawer, ConfirmDialog(requireReason), useToast, MetricCard,
                      DataTable, LineChart, RingProgress, HBarCompare, StackedBar, Field, Input, Select, Textarea, Checkbox, Toggle, SegmentedControl, AuditTimeline, AIResponse.
                      Đọc chữ ký props trong packages/design-system/src/*.tsx trước khi dùng.
```

## Schema

Toàn bộ bảng đã có trong `packages/db/migrations/001..005*.sql` (đọc trước khi viết SQL). Cột tìm kiếm `search_text` lưu chuỗi đã bỏ dấu bằng `fold()`/`searchText()`; khi INSERT/UPDATE nội dung phải cập nhật `search_text`. Cần cột mới: tạo `packages/db/migrations/05N_gN.sql` chỉ `ALTER TABLE … ADD COLUMN` nullable hoặc bảng mới (có `tenant_id`), kết thúc bằng `SELECT taki_enable_rls();`.

## Quy tắc API (bắt buộc)

1. Route dưới `/api/v1/...`. Doanh nghiệp và thành viên lấy từ `req.ctx`; KHÔNG nhận tenant_id, member_id "của tôi" hay phòng ban từ body/query.
2. Kiểm quyền vai trò bằng `ctx.require("perm")`, quyền đối tượng bằng helper ở `lib/access.ts`. Ngoài quyền → 404 `NOT_FOUND` (không lộ tồn tại). Áp cả cho danh sách, đếm, tìm kiếm, AI, URL tải.
3. KHÔNG gọi `ctx.q`, helper access, `membersLite`… bên trong `ctx.tx(async (q) => …)`: PGlite một kết nối sẽ treo (client ném lỗi). Đọc trước, rồi mở transaction chỉ dùng `q`. `appendMessage/postCard/notify/ctx.audit/ctx.outbox` nhận `q` nên gọi được trong transaction. `emitCardUpdated` đọc DB nên gọi SAU transaction.
4. INSERT phải ghi `tenant_id = ctx.tenant.id`. SELECT không cần lọc tenant (RLS lo).
5. Response: `return sendOk(reply, data, ctx.meta({ as_of, warnings, missing_reasons }))`. Danh sách dài dùng `pageOf(rows, cursor, limit, scopeKey)`.
6. Lỗi: `throw new DomainError("CODE", "thông điệp tiếng Việt", { fieldErrors, context, currentVersion })`. Mã ở `packages/contracts/src/errors.ts` (NOT_MEMBER, EDIT_WINDOW_EXPIRED, OWNER_TRANSFER_REQUIRED, FILE_NOT_READY, FILE_BLOCKED, CARD_STALE, APPROVAL_STALE, ALREADY_DECIDED, SEGREGATION_VIOLATION, MEMBER_INACTIVE, SCOPE_CHECK_REQUIRED, SCORE_INCOMPLETE, AUTOMATION_FROZEN, BUDGET_EXCEEDED, TOOL_DENIED, CAPABILITY_UNAVAILABLE, RATE_LIMITED, VERSION_CONFLICT…). Body validate bằng zod `z.strictObject` (lỗi tự thành 422).
7. Mọi mutation bọc `withIdempotency(req, reply, "METHOD /path", async () => ({ status, body: { data, meta: ctx.meta() } }), { required: true })`, ghi `ctx.audit(q, …)` cho hành động quan trọng (có `reason` khi có), sự kiện domain `ctx.outbox(q, …)` chỉ mang id/phiên bản/phạm vi.
8. Optimistic concurrency: body có `expected_version`; `assertVersion(row.version, body.expected_version)`; UPDATE `version = version + 1` + `WHERE version = $x` (0 dòng → VERSION_CONFLICT). Không ghi đè mù.
9. Chuyển trạng thái chỉ qua command (`POST /x/:id/accept|start|submit|approve…`) + `assertTransition(machine, from, to)` hoặc luật ở `domain/tasks.ts`. Không PATCH state tuỳ ý.
10. Thời gian nghiệp vụ dùng `ctx.now()/ctx.nowIso()/ctx.today()` (đồng hồ demo), không `new Date()` trong logic.
11. Thiếu dữ liệu là `null` + lý do, KHÔNG thay bằng 0. Tỷ lệ mẫu số 0 → null. KPI theo `domain/kpi.ts`.
12. Nội dung chat/tài liệu/bình luận là dữ liệu không đáng tin: render như văn bản thuần (không HTML), `detectPromptInjection` để gắn cờ cho AI, không thực thi (AC14).
13. Realtime: sau thay đổi, `ctx.emit({ to: memberIds | { conversation: id }, type, data: { id… } })` (chỉ phát khi response thành công). Thẻ đổi trạng thái → `await emitCardUpdated(ctx, type, id, version)` sau transaction. Thông báo cho người khác → `notify(q, …)` (trong transaction hoặc consumer outbox).
14. Tác vụ AI qua `withAiRun` (ghi ai_runs, chi phí, kiểm hạn mức và nút Dừng). Đầu ra AI là đề xuất nháp; hành động ảnh hưởng người khác cần người dùng xác nhận.
15. Job nền: `registerJobHandler(queue, kind, handler)` (queue: files, notify, ai, report, maintenance) ở file route của nhóm; việc định kỳ `registerSchedulerTick(async (deps) => …)` (chạy mỗi ~30 giây trong demo, test gọi trực tiếp). Handler kiểm tra lại quyền/trạng thái trước side effect.

## Quy tắc giao diện (bắt buộc)

1. `page.tsx` có `"use client"`, chỉ `export default`. Component riêng của nhóm đặt ở `apps/web/components/gN-<tên>.tsx`.
2. Dữ liệu: `useApi<T>(path)` + `<ApiState state={…}>{(d) => …}</ApiState>` (loading, lỗi có mã + thử lại, 403/404 không lộ dữ liệu). Cập nhật thời gian thực bằng `useRealtime([...], () => state.reload())`.
3. Mutation: `useAction(async (key, ...args) => api.post(url, body, key))`; kết quả qua `useToast()`. 409 VERSION_CONFLICT/CARD_STALE: tải lại và báo, không ghi đè.
4. Mọi nút có hành vi thật hoặc `disabledReason="lý do"`. Không nút giả, không dữ liệu viết cứng trong JSX (trừ nhãn).
5. Bố cục bám ảnh: nền `bg-bg`, thẻ trắng `bg-surface border-border rounded-lg shadow-card`, màu `text-navy`, `text-primary`, `bg-primary-soft`, `text-muted`, `text-success|warning|danger`, `bg-*-soft`, `text-ai`/`bg-ai-soft` cho nhãn AI. Không gradient. Màu trạng thái luôn kèm nhãn/icon.
6. Responsive 390/768/1024/1440: không tràn ngang ở 390px. Điện thoại (<768px) là màn M33-M40: ngăn phải thành trang chi tiết có nút quay lại; vùng chạm ≥ 44px; thanh 5 mục dưới đáy do shell lo (ẩn được bằng `useChrome`).
7. Truy cập: label cho input, `aria-label` cho nút icon, focus thấy được, chữ nội dung ≥ 14px trên máy tính. Tiếng Việt có dấu đầy đủ. KHÔNG dùng gạch ngang dài (em dash). Không hứa thu nhập, không suy diễn hiệu suất từ tin nhắn/giờ online/camera.
8. Thẻ tương tác trong chat dùng `InteractiveCard` (dữ liệu từ resolver của nhóm sở hữu). Tệp dùng `FileChip`/`useFiles`/`useUploader`.

## Kịch bản dữ liệu minh hoạ (xương sống)

Doanh nghiệp `tn_taki` "TAKI Academy (dữ liệu minh hoạ)", 8 phòng (`dep_bgd|mkt|kd|dt|sp|cn|ns|tc`), 47 thành viên (`mem_<key>`, xem `PEOPLE` trong world.ts) + khách `mem_khoa` (đối tác TVC, hết hạn 31/01/2027) + `mem_cuong` đã nghỉ việc. Doanh nghiệp `tn_beta` để kiểm thử cách ly (anh Khoa thuộc cả hai → chọn không gian khi đăng nhập).

Nhân vật: Hoàng Nam `mem_nam` (Trưởng phòng Marketing, team_lead) quản lý Minh Anh `mem_minhanh` (Trưởng nhóm Nội dung), Thu Hà `mem_thuha`, Khánh Linh `mem_khanhlinh`, Quang Vũ `mem_quocvu`, Minh Tuấn `mem_tuan`…; Đức Trung `mem_trung` (Giám đốc, director, MFA); Ngọc Linh `mem_ngoclinh` (hr + hr_reviewer); Mai Phương `mem_maiphuong` (hr, KHÔNG đọc đánh giá cá nhân); Bảo Ngọc `mem_baongoc` (comms); Quang Huy `mem_huy` (it_admin, MFA, KHÔNG đọc nội dung tin nhắn/đánh giá); Lan Anh `mem_lananh` (Trưởng phòng Đào tạo).

Hội thoại (`ids.ts` C): `cv_marketing` (nhóm 12 người phòng Marketing, Nam owner, Minh Anh admin), `cv_dm_nam_minhanh`, `cv_dm_nam_thuha`, `cv_dm_nam_trung`, `cv_dm_minhanh_thuha`, `cv_tet2027` (nhóm dự án), `cv_abs`, `cv_kinh_doanh` (kênh công khai), `cv_tai_lieu` (kênh công khai toàn công ty), `cv_toan_cong_ty` (kênh công khai, lịch sử full), `cv_ban_lanh_dao` (kênh riêng tư, Nam KHÔNG là thành viên), `cv_tvc_tet` (có khách), `cv_dao_tao_ai`. Dự án (P): `prj_tet2027` (tiền tố CT), `prj_abs` (ABS, KHÔNG cho hoàn tất trực tiếp), `prj_mkt_q4` (MK), `prj_dao_tao_ai` (DT). Kỳ mục tiêu `per_2026_10|11|12`; chu kỳ đánh giá `rc_2026_10` (đã chốt), `rc_2026_11` (đang chạy).

Mã cố định xuyên nhóm ở `packages/fixtures/src/ids.ts`: TASK, MEETING, APPROVAL, DOC, ANNOUNCEMENT, POST, MSG, POLL. Nhóm sở hữu bảng PHẢI tạo bản ghi đúng mã; nhóm khác chỉ tham chiếu.

## Phân nhóm và hợp đồng giữa các nhóm

| Nhóm | Màn | Route web | Sở hữu bảng (fixtures + API) |
|---|---|---|---|
| G1 Chat | M02, M03, M04, M05, M06, M07, M20, M33, M34 | `/chat/**` | conversations*, conversation_members*, messages, message_edits, message_reactions, thread_follows, pinned_items, scheduled_messages, conversation_tabs, saved_items(message) + files của chat |
| G2 Tệp/tìm kiếm/thông báo/danh bạ | M08, M09, M10, M16, M38 | `/documents/**`, `/search`, `/notifications`, `/directory/**` | documents, document_versions, document_permissions, document_comments, share_links, notifications (+ seed), notification_prefs (đọc), members (sửa hồ sơ danh bạ) |
| G3 Công việc/dự án/phê duyệt | M17, M18, M19, M28, M36 | `/tasks/**`, `/projects/**`, `/approvals` | tasks, task_events, task_due_changes, task_evidence, task_comments, task_source_keys, projects*, project_members*, approval_requests, approval_versions, approval_decisions |
| G4 Lịch/họp | M21, M22, M23, M24, M37 | `/calendar`, `/meetings/**` | meetings, meeting_attendees, calendar_events, recording_consents, meeting_recordings, transcript_segments, meeting_minutes |
| G5 Bảng tin/cộng đồng | M11, M12, M13, M14, M15, M35 | `/feed/**`, `/communities`, `/announcements/**` | posts, post_reactions, post_comments, comment_likes, content_reports, moderation_actions, communities*, community_members*, announcements*, recognitions*, polls* |
| G6 Hiệu suất | M25, M26, M27, M39 | `/performance/**`, `/me/performance` | goals, kpis, kpi_updates, goal_changes, performance_feedback, member_capacity, blockers, reviews, review_versions (goal_periods, review_cycles có sẵn) |
| G7 AI/quản trị/cá nhân | M29, M30, M31, M32, M40 | `/assistant`, `/automation`, `/admin/**`, `/me` (trừ `/me/performance`) | ai_agents, ai_rules, ai_runs, assistant_*, invitations, offboarding_cases, handover_items, access_grants, retention_policies*, integrations*, backups, restore_tests, security_alerts, automation_freezes, sessions (thiết bị), notification_prefs (sửa), memberships (vai trò) |

(*) đã có dòng xương sống trong world.ts; nhóm được thêm dòng, không sửa dòng xương sống. M01 và khung do người điều phối làm.

### Hợp đồng API giữa nhóm (bên cung cấp phải làm đúng chữ ký; bên dùng gọi đúng)

- **Thẻ** (`lib/cards.ts`): G3 đăng ký `task` và `approval`; G4 `meeting`; G5 `poll` và `announcement`; G2 `document`; G6 `report`. Resolver trả `CardView` theo người xem (trạng thái mới nhất, nút hành động hợp lệ; `endpoint` là API của nhóm sở hữu; UI gửi `{...body, expected_version: card.version}`; hành động chỉ mở trang thì dùng `href`). Không có quyền → `null`. G1 hiển thị thẻ trong tin nhắn bằng `resolveCards` (server) + `InteractiveCard` (web) và tải lại thẻ khi nhận `card.updated`.
- **G3 → tạo việc**: `POST /api/v1/tasks` body `{ title, description?, project_id?, assignee_member_id, reviewer_member_id?, collaborator_ids?, due_at (ISO), acceptance_criteria: string[] (≥1 khi giao), priority?, requires_review?, checklist?: string[], estimate_hours?, tags?, source_message_id?, post_to_conversation_id?, status?: "draft"|"assigned" }` → 201 `{ data: task }`. Có `source_message_id` thì kiểm tra người tạo đọc được tin nguồn; Idempotency-Key + `task_source_keys` đảm bảo chỉ tạo MỘT việc (AC05). Có `post_to_conversation_id` thì `postCard` thẻ task vào hội thoại đó (người tạo phải gửi được tin ở đó). Người làm đã nghỉ/khoá → `MEMBER_INACTIVE`.
- **G1 → nháp việc từ tin nhắn (M20, M05)**: G1 làm `GET /api/v1/messages/:id/task-draft` (dùng `extractTaskDraft` + `withAiRun`), UI M20 cho người dùng sửa rồi gọi API G3 ở trên với `source_message_id` và `post_to_conversation_id`.
- **G4 → tạo cuộc họp**: `POST /api/v1/meetings` body `{ title, start_at, end_at, timezone, attendee_member_ids, agenda: string[], location?, recurrence?, lobby_enabled?, document_ids?, file_ids?, source_conversation_id? }` → 201; có `source_conversation_id` thì phát thẻ meeting vào hội thoại. G1 nút "Tạo lịch họp" mở `/meetings/new?conversation=<id>` (G4 đọc query để tự điền người tham gia từ `GET /api/v1/conversations/:id/members` của G1).
- **G3 → phê duyệt**: `POST /api/v1/approvals` `{ kind, title, description, approver_member_ids, file_ids?, due_at?, source_conversation_id? }`; quyết định `POST /api/v1/approvals/:id/decide { decision: "approved"|"changes_requested"|"rejected", reason?, expected_version }` (cũng là endpoint của thẻ; AC12 chỉ một quyết định hợp lệ; phiên bản lệch → APPROVAL_STALE). G2 trang thông báo M10/M38 nút Duyệt gọi endpoint này sau khi người dùng xem chi tiết `GET /api/v1/approvals/:id`.
- **G5 → khảo sát trong chat**: `POST /api/v1/polls { question, options: string[], anonymous, multiple?, results_visibility?, closes_at?, context_type: "conversation"|"post", context_id }` → thẻ poll; bỏ phiếu `POST /api/v1/polls/:id/vote { option_ids, expected_version }`.
- **G5 → thông báo bắt buộc**: có thể phát thẻ `announcement` vào `cv_toan_cong_ty` khi phát hành; nút trên thẻ "Đã đọc và xác nhận" mở trang `/announcements/:id` (xác nhận không suy diễn từ việc lướt qua).
- **G2 → tài liệu**: `POST /api/v1/documents/:id/share-to-conversation { conversation_id }` phát thẻ document. Thông báo: G2 làm `GET /api/v1/notifications?category=&state=`, `POST /notifications/:id/read|snooze|act`, `POST /notifications/read-all`; `/api/v1/badges` (lõi) đã đếm chưa đọc.
- **G2 → tìm kiếm**: `GET /api/v1/search?q=&type=all|messages|files|people|posts|tasks&from=&to=&conversation_id=` dùng `readableConversations`, `taskVisibilitySql`, `postReadable`, `fileReadable`; đếm từng tab CHỈ trên kết quả đã lọc quyền; khách không tìm người/bài viết toàn công ty.
- **G7 → trợ lý**: `POST /api/v1/assistant/ask { question, thread_id? }` → `{ thread_id, message: { output: AiOutput, … } }` (chỉ dùng tài liệu người hỏi đọc được, qua `documentAccess`). G6 tab "Trợ lý AI" ở M39 gọi endpoint này.
- **G7 → cài đặt cá nhân** (M40) sửa `notification_prefs` qua `PUT /api/v1/me/preferences`; G2 nút "Cài đặt" ở M10 dẫn tới `/me#thong-bao`.
- **G7 → nghỉ việc (AC15)**: `POST /api/v1/admin/members/:id/offboard` khoá membership + member, thu hồi sessions, dừng `scheduled_messages` (status 'stopped', stop_reason), tạo handover_items cho task đang mở (G3), nhóm sở hữu (G1), tài liệu sở hữu (G2), dự án; cập nhật trực tiếp bảng của nhóm khác bằng SQL là được phép cho thao tác này.
- **G1 → tin nhắn dùng lại** (phòng họp M23 dùng chat của hội thoại kind `meeting`): `GET /api/v1/conversations/:id/messages?before_seq=&after_seq=&limit=` → `{ items: Message[], has_more }` (Message: id, seq, sender (MemberLite), body, created_at, files, card, reactions, status…), `POST /api/v1/conversations/:id/messages { client_msg_id, body, reply_to_id?, thread_root_id?, file_ids? }`, `GET /api/v1/conversations/:id/members`, `POST /api/v1/conversations/dm { member_id }` → `{ id }` (nút Nhắn tin ở danh bạ M16). G4 được tạo hội thoại `kind = 'meeting'` (thành viên = người tham dự) bằng SQL trong route của mình.
- **AI agent key** cho `withAiRun`: `conversation` (tóm tắt/nháp việc trong chat), `task`, `knowledge` (trợ lý tri thức), `meeting` (biên bản), `performance`, `report`, `hr`, `marketing`, `it`. G7 seed bảng ai_agents với đúng các key này.
- **Sự kiện realtime** (type): `message.created|updated|deleted`, `receipt.updated`, `card.updated`, `conversation.updated`, `typing`, `file.updated`, `notification.created|updated`, `task.updated`, `meeting.updated`, `post.updated`, `approval.updated`, `ai.run_updated`, `presence.changed`, `badge.changed`.

## Kiểm thử

- Test API của nhóm: `apps/api/src/gN.test.ts` dùng `createTestApp()` (PGlite bộ nhớ + fixtures); tên test ghi mã nghiệm thu (AC01…AC16) khi liên quan. Ví dụ đăng nhập: `const nam = await t.login("nam@taki.demo")`; mutation dùng header `idem()`; job: `await t.drain()`.
- Test phải chạy độc lập (mỗi file một app). Không phụ thuộc thứ tự chạy giữa file.

## Quyền sở hữu file khi làm song song

Mỗi nhóm GN CHỈ tạo/sửa:
- `packages/fixtures/src/modules/gN.ts` (thêm `extraOrder` nếu thêm bảng; tệp của nhóm dùng id `fil_gN_*`)
- `packages/db/migrations/05N_gN.sql` (nếu thật cần)
- `apps/api/src/routes/modules/gN.ts`, `apps/api/src/routes/modules/gN-*.ts`, `apps/api/src/gN.test.ts`
- `apps/web/app/(app)/<route của nhóm>/**`, `apps/web/components/gN-*.tsx`

Không sửa file dùng chung (context, server, http, lib/*, routes/core|files|auth|integration, shell, page.tsx, common.tsx, lib/* web, packages khác). Cần bổ sung dùng chung thì ghi vào báo cáo cuối để người điều phối thêm. Không khởi động/dừng dev server, không reset DB đang chạy, không điều khiển trình duyệt, không git commit.

## Ghi chú sau khi ghép 7 nhóm (23/11/2026)

- Migration bổ sung: `052_g2.sql` (quyền `can_manage` của tài liệu), `055_g5.sql` (đăng ký sự kiện), `056_g6.sql` (cột kpi_updates, `reviews.appeal`, bảng `report_requests`), `057_g7.sql` (cột nullable cho AI/quản trị). Thêm nội dung vào migration đã áp thì DB dev không tự cập nhật: chạy `pnpm db:reset`.
- `seed.insertRows` dùng `DEFAULT` cho cột mà dòng fixture không khai báo (nhiều nhóm cùng thêm dòng vào bảng `files`).
- Tải lại MỘT thẻ: `GET /api/v1/tasks/:id/card`, `/approvals/:id/card`, `/meetings/:id/card`.
- Quyền tải tệp tách khỏi quyền xem: tệp là phiên bản tài liệu cần quyền tải của tài liệu (`fileDownloadAllowed` trong `lib/access.ts`). `objectReadable` có thêm loại `message`.
- Sự kiện realtime thêm `performance.updated`. `apiFetch` chỉ chuyển về đăng nhập khi `AUTH_REQUIRED` (không khi `STEP_UP_REQUIRED`/`MFA_REQUIRED`). `useStepUp` so hạn theo giờ máy chủ.
- `useUrlState` ghi URL ngoài hàm cập nhật state (gọi `history.replaceState` trong lúc render làm Next.js báo lỗi). Bộ hiển thị văn bản ký hiệu nhẹ (`g5-shared.tsx` RichText) phải luôn tiến dòng: một dòng mở đầu bằng `**đậm**` từng gây vòng lặp vô hạn làm sập tab.
- Kiểm thử trên trình duyệt: smoke chỉ chứng minh trang trả 200; lỗi render chỉ lộ khi mở thật. Quét 40 màn ở 1440px và 390px sau mỗi đợt thay đổi lớn.
