# API dịch vụ đồng bộ

Mọi yêu cầu gửi `Authorization: Bearer <token>`; token và phạm vi cấu hình bằng `TAKI_NOTE_TOKENS`.

## Đồng bộ (phạm vi `sync`)

| Phương thức | Đường dẫn | Thân | Kết quả |
|---|---|---|---|
| POST | `/api/sync/push` | `{ ops: Op[] }` | `[{ opId, status: applied\|merged\|duplicate\|conflict\|rejected, rev, conflictId? }]` |
| POST | `/api/sync/pull` | `{ since, workspaceId }` | `{ checkpoint, entities }` |

- `opId` là khóa idempotency: gửi lại cùng op trả `duplicate`, không áp lần hai.
- Gộp cấp trường: trường không bị thiết bị khác sửa kể từ `baseRev` được áp; mảng tập hợp (ghim, thẻ, bình chọn…) gộp 3 chiều; sửa cạnh tranh cùng trường tạo thực thể `conflict` giữ cả hai giá trị.
- Xóa là tombstone (`deletedAt`); op cũ không hồi sinh đối tượng đã xóa.

## Tệp

| PUT | `/api/blobs/:id` | nội dung nhị phân, header `x-checksum: <sha256>` | 422 nếu checksum sai |
| GET | `/api/blobs/:id` | | nội dung |

## API v1 (phạm vi `read` / `write`)

- `GET /api/v1/{items|tasks|blocks|boards|maps|records}?workspaceId=&limit=&cursor=` → `{ version: "v1", data, nextCursor }`
- `GET /api/v1/items/:id`, `GET /api/v1/items/:id/blocks`
- `POST /api/v1/tasks` (phạm vi `write`), header `Idempotency-Key` → tạo việc đúng một lần.

## Cầu nối TAKI ONE (`docs/BRIDGE_CONTRACT.md` ở gốc repo)

Bật khi có `TAKI_ONE_SECRET` (≥ 32 ký tự); không có thì mọi `/api/taki/v1/*` trả 404.

- `POST /api/taki/v1/sso` — assertion HMAC của vỏ (`aud: "note"`, hạn ≤ 120 giây, `jti` dùng một lần). Tìm thành viên đã đồng bộ theo email → cookie `taki_note_sid` (HttpOnly, 12 giờ). Email không có → 403 `SSO_USER_NOT_FOUND`.
- `GET /api/taki/v1/summary` — Bearer `hex(HMAC(secret, "summary:note"))`, header `X-Taki-One-Email` chọn workspace. 7 chỉ số đếm thật, `links`, `nav`, `access`.
- `GET /api/taki/v1/approvals` — Bearer `"approvals:note"`; yêu cầu duyệt đang chờ mà người dùng là người duyệt.
- `GET /api/taki/v1/me` — web NOTE đọc người dùng của phiên SSO (CORS có credentials, chỉ origin trong `TAKI_NOTE_WEB_ORIGIN`).

## Kết nối Knowledge OS

`POST /api/connectors/knowledge/sop` `{ itemId, email }` (phạm vi `sync`): dịch vụ ký assertion `aud: "knowledge"`, đăng nhập Knowledge OS, tạo tài liệu loại `sop` với `Idempotency-Key = taki-note-<itemId>-v<phiên bản>`. `GET /api/connectors/status` cho biết kết nối nào đã cấu hình.

## AI (Claude)

`POST /api/ai` (phạm vi `sync`, 20 yêu cầu/phút/IP) với `task` ∈ `summarize | rewrite | translate | checklist | extract_tasks | image_steps | ask`. Gọi `claude-opus-5-5` bằng SDK `@anthropic-ai/sdk`, đầu ra JSON theo schema, `fallbacks: "default"` khi bị từ chối. Trả bản nháp, không ghi vào dữ liệu. `GET /api/ai/status` cho biết đã bật chưa.

## Hiện diện và xuất bản

- `POST /api/presence`, `GET /api/presence/stream?workspaceId=&token=` (SSE): chỉ chuyển tiếp trường hiện diện (người, mục, khối, con trỏ, trình chiếu).
- `POST /api/publish` `{ itemId, workspaceId, html }` → `{ slug, path }`; `GET /p/<slug>` phục vụ HTML với CSP `default-src 'none'`; `DELETE /api/publish/<slug>` ngừng xuất bản (link trả 410).

## Tệp theo đoạn

- `GET /api/blobs/:id/status` → `{ complete, uploaded }`.
- `PUT /api/blobs/:id?offset=N` với header `x-total`, `x-checksum`: offset sai trả 409 kèm số byte đã nhận; đủ byte thì kiểm SHA-256 rồi hoàn tất.

## Webhook

Sự kiện: `task.status_changed`, `doc.published`. Header: `X-Taki-Event`, `X-Taki-Event-Id` (duy nhất, dùng để chống trùng phía nhận), `X-Taki-Signature: sha256=<HMAC-SHA256(secret, body)>`. Thử lại sau 1 phút, 5 phút, 30 phút, 2 giờ; nhật ký từng lần gửi ở `GET /api/webhooks/deliveries` (phạm vi `admin`).
