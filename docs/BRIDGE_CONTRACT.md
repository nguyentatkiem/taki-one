# Hợp đồng cầu nối TAKI ONE ↔ 9 hệ thống (v1)

TAKI ONE là vỏ điều hành chạy ở `http://<host>:4100` (Node thuần, `shell/`). 9 hệ thống nằm ở `systems/<id>/`, mỗi hệ thống giữ nguyên API, web, database và đăng nhập riêng. Cầu nối gồm 3 phần, chỉ bật khi có biến môi trường; không có biến thì app chạy y như trước.

| id | thư mục | web | api |
|---|---|---|---|
| crm | systems/crm | 3870 | 3871 |
| orders | systems/orders | 3890 | 3891 |
| partners | systems/partners | 3930 | 3931 |
| people | systems/people | 3790 | 3791 |
| workspace | systems/workspace | 3850 | 3851 |
| knowledge | systems/knowledge | 3910 | 3911 |
| ads | systems/ads | 3560 | 3561 |
| seo | systems/seo | 3770 | 3771 |
| video | systems/video | 3995 | 8995 |

## Biến môi trường (launcher của TAKI ONE đặt)

- `TAKI_ONE_SECRET`: khoá HMAC chung, chuỗi hex ≥ 64 ký tự. Không có hoặc ngắn hơn 32 ký tự → mọi route `/api/taki/v1/*` trả 404.
- `TAKI_ONE_ORIGIN`: origin của vỏ, ví dụ `http://127.0.0.1:4100`. Có thể nhiều origin cách nhau dấu phẩy.

## 1. Đăng nhập một lần: `POST /api/taki/v1/sso`

Vỏ gọi thẳng từ máy chủ tới cổng API của app. Body JSON `{ "assertion": "<p>.<s>" }`.

- `p` = base64url(JSON payload), `s` = base64url(HMAC-SHA256(TAKI_ONE_SECRET, p)) — ký trên chuỗi `p` đã mã hoá.
- Payload: `{ "v": 1, "aud": "<id>", "email": "<email người dùng trong app>", "iat": <giây unix>, "exp": <giây unix>, "jti": "<chuỗi ngẫu nhiên>" }`.
- App phải kiểm: chữ ký bằng `timingSafeEqual`; `v === 1`; `aud` đúng id của app; `exp > now`, `exp - iat ≤ 120`; `jti` chưa dùng (bộ nhớ trong tiến trình, giữ tới khi hết hạn là đủ).
- Tìm user đang hoạt động theo email (không phân biệt hoa thường), không phải tài khoản dịch vụ. Không có → 403 `{ "error": "SSO_USER_NOT_FOUND" }`, không tiết lộ thêm.
- Tạo phiên đúng như đăng nhập mật khẩu thành công của chính app (cùng bảng sessions, cùng cookie, cùng thời hạn, cùng ghi audit nếu đăng nhập thường có ghi), nhưng bỏ bước mật khẩu/MFA; ghi rõ nguồn là TAKI ONE SSO trong audit/device label. Chọn doanh nghiệp như luồng thường: chỉ một không gian thì gắn luôn, nhiều thì để trống cho app tự hỏi.
- Trả 200 `{ "data": { "ok": true, "user": { "email", "name" }, "tenant_id": <string|null> } }` kèm `Set-Cookie` phiên của app (host-only, `path=/`). Vỏ chuyển nguyên `Set-Cookie` này về trình duyệt; vì cookie không phân biệt cổng nên phiên dùng được ở cổng web của app.
- Không đọc cookie hay header người dùng nào khác. Có giới hạn tốc độ đơn giản (ví dụ 30 lần/phút/IP).

## 2. Số liệu tóm tắt: `GET /api/taki/v1/summary`

- Header `Authorization: Bearer <t>`, `t` = hex(HMAC-SHA256(TAKI_ONE_SECRET, "summary:" + id)). So bằng `timingSafeEqual`. Sai → 401.
- Header tuỳ chọn `X-Taki-One-Email`: chọn doanh nghiệp là membership đang hoạt động đầu tiên (sắp theo tenant id) của user đó; không có → doanh nghiệp đang hoạt động đầu tiên.
- Truy vấn bằng đường truy vấn theo tenant có sẵn của app (RLS/forTenant), chỉ đọc, đếm/tổng hợp số THẬT trong database. Không bịa, không hằng số.
- Trả đúng hợp đồng (mở rộng thêm `tenantName` và `links`):

```json
{
  "schemaVersion": "1.0",
  "moduleId": "crm",
  "tenantId": "ten_...",
  "tenantName": "TAKI GROUP (minh hoạ)",
  "updatedAt": "2026-11-26T00:00:00.000Z",
  "metrics": [ { "key": "open_leads", "label": "Lead đang mở", "value": 42, "unit": "count" } ],
  "links": [ { "label": "Pipeline", "path": "/pipeline" } ]
}
```

- 4–8 chỉ số quan trọng nhất của miền, key snake_case không trùng, label tiếng Việt ≤ 120 ký tự, value số hữu hạn, unit ∈ `VND` | `count` | `percent` (87.6 nghĩa là 87,6%). Tiền là số nguyên VND.
- Không trả dữ liệu cá nhân chi tiết: không lương từng người, không nội dung chat, không số tài khoản, không tên khách.
- `links`: 3–8 trang chính của web app (đường dẫn web thật đang tồn tại, bắt đầu bằng `/`), vỏ dùng để mở trang con trong khung.

## 3. Cho phép nhúng khung

Web app hiện chặn nhúng (`X-Frame-Options` + `frame-ancestors 'self'`). Khi có `TAKI_ONE_ORIGIN`: bỏ `X-Frame-Options`, đặt `Content-Security-Policy: frame-ancestors 'self' <các origin trong TAKI_ONE_ORIGIN>`. Không có biến → giữ nguyên như cũ. Với Next.js, `headers()` được tính lúc build, launcher build với biến đã đặt.

## Kiểm thử bắt buộc trong mỗi app

Test tự động (vitest có sẵn của app): SSO hợp lệ tạo phiên và cookie dùng gọi `/api/v1/me` (hoặc route tương đương) được; chữ ký sai, sai aud, hết hạn, jti dùng lại, email không tồn tại đều bị từ chối; summary sai token 401, đúng token trả đúng schema; không có `TAKI_ONE_SECRET` → 404.

## 4. Chế độ nhúng (v1.1)

Mục tiêu: khi app nằm trong khung TAKI ONE thì chỉ còn MỘT lớp giao diện là của TAKI ONE. App chỉ vẽ phần nội dung trang.

**Nhận biết:** app đang ở chế độ nhúng khi `window.self !== window.top` (frame-ancestors ở mục 3 đã đảm bảo chỉ TAKI ONE nhúng được). Phải đặt cờ TRƯỚC lần vẽ đầu tiên để không nháy khung: một script nội tuyến chặn (blocking) đặt sớm nhất trong `<head>` của layout gốc (Next.js: `app/layout.tsx`; Vite: `index.html`):

```html
<script>try{if(window.self!==window.top)document.documentElement.setAttribute("data-taki-embed","1")}catch(e){document.documentElement.setAttribute("data-taki-embed","1")}</script>
```

React cũng phải đọc được cờ này (hook `useTakiEmbed()` đọc `document.documentElement.dataset.takiEmbed === "1"`) để không render khung khi cần, nhưng ưu tiên ẩn bằng CSS `html[data-taki-embed="1"] …{display:none!important}` để tránh lệch SSR/hydration.

**Ẩn khi nhúng** (chỉ khi nhúng; mở app độc lập ở cổng gốc phải giữ nguyên 100% như cũ):
- Menu trái/sidebar, nút mở menu và thanh điều hướng điện thoại (bottom bar, drawer).
- Thanh trên toàn cục của app: logo/tên sản phẩm, ô tìm kiếm toàn cục, chuông thông báo, avatar/menu tài khoản, nút đăng xuất, bộ chọn doanh nghiệp/không gian, nhãn "demo" chung.
- Phần đệm/lề do sidebar và topbar tạo ra: nội dung phải chiếm trọn chiều ngang khung, không còn khoảng trống bên trái hay bên trên.
- GIỮ: tiêu đề trang, breadcrumb trong trang, bộ lọc, tab trong trang, nút hành động, hộp thoại, toast của app.
- Trang đăng nhập của app: giữ nguyên (khi phiên hết hạn vỏ còn nút "Đăng nhập lại").

**Báo đường dẫn cho vỏ:** mỗi lần route đổi (kể cả lần đầu), app gửi:

```js
window.parent.postMessage({ type: "taki-one:route", app: "<id>", path: location.pathname + location.search, title: document.title }, "*");
```

Chỉ gửi khi ở chế độ nhúng. Payload không chứa dữ liệu nghiệp vụ hay dữ liệu cá nhân (chỉ đường dẫn và tiêu đề tab), nên dùng `"*"` được; vỏ tự kiểm `event.origin`.

**Menu đầy đủ cho vỏ:** thêm trường `nav` vào payload `GET /api/taki/v1/summary`:

```json
"nav": [ { "group": "Bán hàng", "items": [ { "label": "Lead", "path": "/leads" }, { "label": "Pipeline", "path": "/pipeline" } ] } ]
```

- Phản ánh đúng menu trái hiện có của app (cùng nhóm, cùng nhãn tiếng Việt, cùng thứ tự). Lấy từ chính cấu hình menu của app nếu có (import cấu hình dùng chung giữa web và api, hoặc chép thành hằng số cạnh route và ghi chú phải sửa cùng lúc). Tối đa 60 mục, nhãn ≤ 60 ký tự, path là trang web thật bắt đầu bằng `/`.
- Nếu menu của app lọc theo quyền: trả các mục mà tài khoản trong `X-Taki-One-Email` được thấy, nếu làm được bằng logic quyền sẵn có; không thì trả đầy đủ (app vẫn chặn khi mở trang).
- `links` giữ nguyên (vỏ dùng làm lối tắt).

## 5. Yêu cầu chờ duyệt (v1.2): `GET /api/taki/v1/approvals`

Vỏ gộp yêu cầu chờ duyệt của 9 app vào Trung tâm phê duyệt (B05) và Tổng quan CEO. Chỉ đọc; duyệt/từ chối vẫn làm trong app (vỏ mở `path` trong khung).

- Header `Authorization: Bearer <t>`, `t` = hex(HMAC-SHA256(TAKI_ONE_SECRET, "approvals:" + id)). Sai → 401. Không có secret → 404.
- Header `X-Taki-One-Email`: chọn tenant như summary; trả các yêu cầu đang chờ mà người dùng đó có quyền xem trong app (dùng logic quyền sẵn có; nếu app chỉ có hàng chờ chung theo vai trò thì lọc theo vai trò). Không có email → hàng chờ của tenant.
- Payload:

```json
{
  "schemaVersion": "1.0",
  "moduleId": "orders",
  "tenantId": "tn_taki",
  "total": 3,
  "items": [
    {
      "id": "apr_123",
      "title": "Duyệt giảm giá đơn DH-0012",
      "kind": "Giảm giá",
      "amountVnd": 12000000,
      "status": "pending",
      "priority": "high",
      "requester": "Nguyễn Minh Anh",
      "createdAt": "2026-11-20T03:00:00.000Z",
      "dueAt": "2026-11-27T10:00:00.000Z",
      "path": "/approvals/apr_123"
    }
  ]
}
```

- `items` tối đa 50, mới nhất trước; `total` là tổng số đang chờ (có thể > 50). `status` ∈ `pending` | `overdue` (quá hạn khi `dueAt` < giờ thật). `priority` ∈ `high` | `medium` | `low` | null. `amountVnd` số nguyên hoặc null. `kind` nhãn tiếng Việt ngắn (≤ 40 ký tự). `requester` tên hiển thị người tạo (nhân viên nội bộ), có thể null. `path` là trang web thật trong app mở đúng yêu cầu đó (hoặc trang danh sách duyệt nếu không có trang chi tiết).
- Dữ liệu thật từ database theo tenant, chỉ đọc. Không đưa nội dung hợp đồng, lương cá nhân, số tài khoản, nội dung chat.
- App không có khái niệm duyệt: trả `{ ..., "total": 0, "items": [] }`.

## 6. Quyền truy cập của tài khoản (v1.3): trường `access` trong summary

Vỏ dựng Ma trận phân quyền (N02) từ quyền THẬT của tài khoản SSO trong từng app. Chỉ đọc; đổi quyền vẫn làm trong trang quản trị của app.

Thêm vào payload `GET /api/taki/v1/summary` (cùng user/tenant như summary):

```json
"access": {
  "account": "lananh@taki.demo",
  "roles": [ { "key": "finance_lead", "label": "Trưởng phòng Tài chính" } ],
  "can": { "read": true, "create": true, "approve": true, "export": true, "admin": false },
  "mfa": false,
  "sensitive": ["Doanh thu và thanh toán", "Công nợ khách hàng"],
  "adminPath": "/admin/roles"
}
```

- `can.*` là boolean, suy ra bằng hàm kiểm quyền sẵn có của app (không tự đoán):
  - `read`: xem được dữ liệu nghiệp vụ chính.
  - `create`: tạo/sửa bản ghi nghiệp vụ chính.
  - `approve`: duyệt yêu cầu trong app.
  - `export`: xuất dữ liệu.
  - `admin`: quản trị người dùng/vai trò/cấu hình của tenant.
  Mỗi app ghi rõ trong code quyền nào ánh xạ sang ô nào.
- `roles`: vai trò thật của membership (label tiếng Việt). `mfa`: true/false nếu app có MFA, null nếu không có khái niệm.
- `sensitive`: nhãn nhóm dữ liệu nhạy cảm mà tài khoản đọc được (tối đa 6, ≤ 60 ký tự), không đưa dữ liệu thật.
- `adminPath`: trang quản trị vai trò thật trong app, hoặc null.
- Không có user/tenant → bỏ `access`.

## 7. Tài chính (v1.4, chỉ hệ Đơn hàng): `GET /api/taki/v1/finance`

- Header `Authorization: Bearer <t>`, `t` = hex(HMAC-SHA256(TAKI_ONE_SECRET, "finance:" + id)). Sai → 401. Không có secret → 404. `X-Taki-One-Email` chọn tenant như summary; tài khoản không có quyền xem công nợ → 403.
- Payload (số nguyên VND, chỉ dữ liệu thật theo tenant, bộ dữ liệu mặc định của app):

```json
{
  "schemaVersion": "1.0", "moduleId": "orders", "tenantId": "tn_taki", "asOf": "2026-11-23", "dataset": "DEMO-A",
  "totals": { "obligationVnd": 254000000, "collectedVnd": 144000000, "receivableVnd": 110000000, "overdueVnd": 30000000, "unallocatedVnd": 5000000 },
  "months": [ { "month": "2026-11", "obligationVnd": 254000000, "collectedVnd": 144000000 } ],
  "aging": [ { "key": "not_due", "label": "Chưa đến hạn", "amountVnd": 80000000, "count": 4 } ],
  "receivables": [ { "orderCode": "DH-204", "customer": "Công ty Đại Việt", "installment": "Đợt 1", "dueDate": "2026-11-10",
      "amountVnd": 20000000, "paidVnd": 0, "remainingVnd": 20000000, "bucket": "Quá hạn 8–30 ngày", "owner": "Quốc Tuấn",
      "status": "Quá hạn 13 ngày", "tone": "danger", "path": "/orders/ord_204" } ]
}
```

- `months`: tối đa 12 tháng gần nhất có dữ liệu, `obligationVnd` = giá trị đơn đã xác nhận trong tháng, `collectedVnd` = tiền thu ròng đã xác nhận trong tháng. Tháng không có dữ liệu thì không trả.
- `receivables` tối đa 50 dòng, `tone` ∈ success|info|warning|danger|neutral. Tên khách là tên doanh nghiệp đã hiển thị trong app cho đúng tài khoản này.

## 8. Tri thức cho trợ lý AI (v1.5): `GET /api/taki/v1/brain`

Vỏ nạp tri thức có kiểm soát vào trợ lý AI của TAKI ONE. Chỉ hệ Tri thức (DNA) và CRM (danh mục sản phẩm) bật endpoint này; hệ khác trả 404.

- Header `Authorization: Bearer <t>`, `t` = hex(HMAC-SHA256(TAKI_ONE_SECRET, "brain:" + id)). Sai → 401. Không có secret → 404. `X-Taki-One-Email` chọn tenant như summary; chỉ trả mục mà tài khoản đó được đọc (dùng kiểm quyền sẵn có); thiếu quyền → 403.
- Payload:

```json
{
  "schemaVersion": "1.0", "moduleId": "knowledge", "tenantId": "t", "updatedAt": "2026-11-26T00:00:00.000Z",
  "items": [
    { "id": "dna_003", "kind": "dna", "title": "Giá trị cung cấp · Câu 9", "text": "Nội dung tuyên bố đã xác nhận…",
      "status": "verified", "source": "DNA-003 · xác nhận bởi Trung 03/11/2026", "path": "/dna?pillar=value", "demo": true }
  ]
}
```

- `kind` ∈ `dna` | `product`. `status` ∈ `verified` (đã xác nhận/hiện hành) | `pending` (chờ xác minh) | `active` (sản phẩm đang bán). Chỉ trả `verified`/`active`; mục `pending` chỉ được trả nếu đánh dấu rõ `status: "pending"`.
- `text` ≤ 2000 ký tự, văn bản thuần. Sản phẩm: tên, SKU, loại, phân khúc, đơn vị, thời hạn, quyền lợi, điều kiện bán, giá niêm yết hiện hành (nếu có, ghi rõ đơn vị và có VAT hay không).
- `demo`: true nếu là dữ liệu mô phỏng/seed. Trợ lý phải nói rõ khi trích dữ liệu demo.
- Tối đa 300 mục. Không đưa dữ liệu cá nhân, lương, số tài khoản, nội dung chat.

## 9. Tìm kiếm xuyên hệ (v1.6): `GET /api/taki/v1/search?q=<từ khoá>&limit=8`

- Header `Authorization: Bearer hex(HMAC-SHA256(secret, "search:" + id))`. Sai → 401. Không có secret → 404. `X-Taki-One-Email` chọn người xem như summary; không xác định được → 403.
- `q` ≥ 2 ký tự (ngắn hơn → `items: []`). So khớp không phân biệt hoa thường/dấu trên các trường định danh chính (mã, tên, email/điện thoại đã che, tiêu đề). Chỉ trả bản ghi người xem được phép đọc (dùng đúng bộ lọc phạm vi của trang danh sách tương ứng).
- Payload: `{ "schemaVersion": "1.0", "moduleId": "crm", "items": [ { "type": "Khách hàng", "title": "Công ty Thành Công Logistics", "subtitle": "KH-005 · Hà Nội", "path": "/customers/cus_thanhcong" } ] }`
- Tối đa `limit` (≤ 20) mục, xếp liên quan nhất trước. `type` nhãn tiếng Việt ngắn. `path` là trang web thật. Không trả lương, số tài khoản, nội dung chat, nội dung tài liệu.

## 10. Sự kiện liên thông (v1.7): kéo `GET /api/taki/v1/events`, đẩy `POST /api/taki/v1/inbox`

Vỏ TAKI ONE là trạm trung chuyển: cứ 30 giây kéo sự kiện mới từ app nguồn, chuyển cho app đích, ghi nhật ký, thử lại khi lỗi. App không cần bảng outbox: sự kiện suy ra từ dữ liệu đã có.

- Kéo: `GET /api/taki/v1/events?after=<cursor>&limit=50`, Bearer HMAC("events:" + id), `X-Taki-One-Email` như summary. Trả `{ "schemaVersion": "1.0", "moduleId", "events": [ { "id": "crm:opportunity.won:opp_103", "type": "opportunity.won", "occurredAt": "ISO", "data": {…} } ], "cursor": "<chuỗi mờ>" }`. `id` ổn định, duy nhất; `cursor` để lần sau chỉ lấy cái mới (lần đầu không có `after` → chỉ trả cursor hiện tại và `events: []`, KHÔNG phát lại lịch sử).
- Đẩy: `POST /api/taki/v1/inbox`, Bearer HMAC("inbox:" + id), `X-Taki-One-Email` = tài khoản của app đích, body `{ "event": {…như trên…, "source": "crm"} }`. Xử lý **idempotent theo event.id** (nhận lại cùng id → trả kết quả cũ, không tạo trùng). Trả `{ "ok": true, "result": "created" | "updated" | "skipped", "message": "…", "path": "/orders/ord_x" }`; lỗi nghiệp vụ → 422 `{ "ok": false, "message": "…" }`.
- Sự kiện chuẩn:
  - `opportunity.won` (CRM → Đơn hàng: tạo **đơn nháp**, không tự xác nhận): `{ opportunityId, code, title, customer: { name, kind, taxCode, email, phone }, amountVnd, items: [ { sku, name, qty, unitPriceVnd } ], ownerEmail, closedAt, path }`.
  - `payment.confirmed` (Đơn hàng → CRM: ghi nhận khoản thu vào hoạt động/thanh toán của khách): `{ receiptId, code, amountVnd, orderCode, customer: {…}, crmRef, confirmedAt, path }`.
  - `order.confirmed` (Đơn hàng → Đối tác: nếu có mã giới thiệu thì ghi nhận đơn được gán, hoa hồng chạy theo chính sách của hệ Đối tác): `{ orderId, code, customer: {…}, netAmountVnd, partnerRef, items, confirmedAt, path }`.
- **Khoá khách hàng chung**: ghép khách theo thứ tự mã số thuế → email → điện thoại (chuẩn hoá) → tên chuẩn hoá. Không ghép được → tạo mới và ghi `external_ref` nguồn. Không tự gộp khách đã có.

## 11. Thao tác có người duyệt (v1.8): `POST /api/taki/v1/actions/task` (Workspace)

- Bearer HMAC("actions:workspace"), `X-Taki-One-Email` = tài khoản Workspace của người bấm, header `Idempotency-Key`. Body `{ "title", "description", "dueDate": "YYYY-MM-DD"|null, "assigneeEmail": null|"…", "source": "TAKI ONE · Trợ lý" }`. Kiểm quyền tạo việc như giao diện; tạo trong dự án/khu cá nhân mặc định của người đó. Trả `{ "ok": true, "id", "path" }`.
- Vỏ chỉ gọi khi người dùng đã bấm duyệt bản nháp do trợ lý soạn.

## 12. Bổ sung mục 8: `kind: "sop"`

Hệ Tri thức có thể trả thêm quy trình/chính sách đã xuất bản dạng tóm tắt (≤ 2000 ký tự, không chép nguyên tài liệu mật), `kind: "sop"`, `status: "published"`.
