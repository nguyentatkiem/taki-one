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

## Webhook

Sự kiện: `task.status_changed`, `doc.published`. Header: `X-Taki-Event`, `X-Taki-Event-Id` (duy nhất, dùng để chống trùng phía nhận), `X-Taki-Signature: sha256=<HMAC-SHA256(secret, body)>`. Thử lại sau 1 phút, 5 phút, 30 phút, 2 giờ; nhật ký từng lần gửi ở `GET /api/webhooks/deliveries` (phạm vi `admin`).
