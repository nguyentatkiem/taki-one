# TAKI ONE NOTE

Ghi chú dạng khối, Cơ sở dữ liệu nhiều góc nhìn, Freeform và Mind Map dùng chung một thư viện tài liệu và một hệ quyền. Luồng chính: **chụp ảnh → đưa vào đúng chỗ đang viết → đưa ý lên Freeform/Mind Map → giao việc → truy lại nguồn**.

Ứng dụng chạy **local-first** trong trình duyệt (dữ liệu ở IndexedDB, không cần đăng nhập ở chế độ cá nhân). Chế độ đội nhóm đồng bộ qua dịch vụ self-host trong `server/`.

Bộ thiết kế 86 màn hình nằm ở `design/` và được đối chiếu từng ID với ứng dụng thật trong [docs/MAN_HINH.md](docs/MAN_HINH.md).

## Chạy

Cần Node ≥ 20 (đã kiểm trên Node 22).

```bash
npm install          # tự chép worker, lõi WASM và dữ liệu OCR Việt/Anh vào public/ocr
npm run dev          # http://127.0.0.1:3960 — có sẵn workspace demo "TAKI Academy"
```

Bản build tĩnh:

```bash
npm run build && npm run preview
```

Ứng dụng desktop (Electron — phím tắt chụp toàn cục, chụp qua hệ điều hành):

```bash
cd desktop && npm install && cd ..
npm run desktop          # chạy
npm run desktop:dist     # bộ cài Linux AppImage + .deb (macOS: cd desktop && npm run dist:mac; Windows: npm run dist:win)
```

Chạy trong vỏ TAKI ONE (đăng nhập một lần, số liệu tổng quan, mở trong khung): từ gốc repo `node scripts/up.mjs note`.

Dịch vụ đồng bộ đội nhóm (tùy chọn):

```bash
TAKI_NOTE_TOKENS="token-cua-ban:sync+read" npm run sync-server   # http://127.0.0.1:3961
```

Email và thông báo đẩy: đặt `TAKI_NOTE_SMTP_*` (xem `.env.example`); khóa Web Push (VAPID) tự tạo trong thư mục dữ liệu dịch vụ.

Sau đó vào **Cài đặt → Chế độ: Đội nhóm**, rồi **Đồng bộ → URL dịch vụ** nhập `http://127.0.0.1:3961`. Khi chưa cấu hình dịch vụ, workspace đội nhóm đồng bộ với máy chủ demo chạy ngay trong tab (để xem trạng thái đồng bộ/xung đột).

## Kiểm thử

```bash
npm test             # 91 kiểm thử: AC01–AC17, dịch vụ HTTP, cầu nối TAKI ONE, AI, email/đẩy, CRDT, mã hóa, TOTP, ảnh, PDF, hiệu năng
npm run build && npm run preview &   # rồi:
npm run test:e2e     # 28 màn mở không lỗi + chụp ảnh màn hình (Chromium/Playwright)
node test/e2e/flows.mjs              # 30 luồng thao tác thật trên giao diện (kể cả IME, 2 tab cùng sửa, mã hóa + 2FA)
npm run desktop:test                 # ứng dụng desktop thật trong Xvfb (Linux)
```

## Luồng demo (dữ liệu giả, ID cố định trong `src/core/seed.ts`)

| Bước | Ở đâu |
|---|---|
| Mở trang **SOP onboarding học viên**, đặt con trỏ sau "Gửi email chào mừng…", bấm **Chụp** (hoặc dán ảnh) | `#/item/it_page_sop_onboarding` |
| Xem trước chuỗi ảnh, đổi thứ tự, chú thích/che thông tin, **Chèn** | `#/capture` |
| Đổi trạng thái thẻ việc **Kiểm tra email chào mừng** trên trang → thấy đổi trên board và map | `#/item/it_board_landing`, `#/item/it_map_agent` |
| Mind Map: chọn node, Tab thêm nhánh, **Outline** để thụt/lùi đổi cha | `#/item/it_map_agent` |
| CSDL **Kho SOP TAKI**: Bảng/Kanban/Lịch/Timeline/Gallery, công thức, nhập CSV, biểu mẫu, báo cáo | `#/item/it_db_kho_sop` |
| Biên bản họp → **AI → Trích việc** → duyệt → việc có link nguồn | `#/item/it_page_hop_tuan` |
| **Duyệt** SOP: gửi duyệt → đổi người dùng (menu ⋯ ở góc dưới trái) sang Lan Phương → ban hành | Trang → Duyệt |
| Đổi sang **Khách Thu**: xem board nhưng thẻ việc riêng tư hiện 🔒 | `#/item/it_board_landing` |
| Sao lưu → phục hồi sang workspace mới | `#/import` |

Người dùng demo: Minh Anh (chủ sở hữu), Hoàng Nam, Lan Phương (thành viên), Khách Thu (khách).

## Cấu trúc

```
src/core/     Lõi nghiệp vụ thuần TypeScript (không phụ thuộc UI) — kiểm thử bằng vitest
  store.ts        Kho thực thể + Op (idempotency, baseRev) + undo/redo theo phiên + tombstone
  permissions.ts  Quyền hiệu lực workspace → nhóm → mục → đích chia sẻ (có bộ đệm theo phiên bản)
  workspace.ts    Cây điều hướng, di chuyển có xem trước quyền, nhân bản cây, thùng rác, chia sẻ, thành viên
  pages.ts        Khối, dán, Markdown, wiki/backlink, insertCapturedAssets, bình luận/đề xuất, phiên bản, mẫu, Inbox
  tasks.ts        Việc, phụ thuộc (chặn vòng), lặp, nhắc idempotent, createReference (một nguồn – nhiều bề mặt)
  board.ts        Freeform: vật thể, connector bám neo, frame, căn/phân bố, gom sticky, mẫu
  mindmap.ts      Cây có thứ tự, moveMapNode chặn vòng, outline, 4 bố cục, quan hệ chéo, nhập/xuất MD/OPML
  database.ts     Thuộc tính, công thức (formula.ts), rollup theo quyền, view/lọc/sort/nhóm, Kanban/lịch, CSV, biểu mẫu
  approvals.ts    Gửi duyệt = snapshot chỉ đọc, ban hành đúng revision, trả về có lý do, hạn rà soát
  search.ts       Chỉ mục local, có dấu/không dấu, OCR theo dòng + vùng, lọc quyền trước khi tạo snippet
  assets.ts       Tệp (kiểm định dạng theo nội dung, checksum), chú thích, OCR queue, xuất bản đã che
  sync.ts         Máy chủ/khách đồng bộ: gộp cấp trường, xung đột giữ hai bản, checkpoint, retry
  backup.ts       Gói sao lưu có manifest, schema version, checksum; phục hồi vào workspace mới
  ai.ts           AI quy tắc local: tóm tắt, checklist, trích việc có bằng chứng, hỏi đáp có trích dẫn
  automation.ts   Quy tắc trigger → hành động, idempotent theo sự kiện, chặn vòng lặp
  io.ts, pdf.ts   Nhập/xuất Markdown/HTML/CSV/OPML, ma trận định dạng, tạo PDF từ ảnh quét
  pdfimport.ts    Nhập nội dung PDF thành khối (pdf.js)
  imaging.ts      Phát hiện mép giấy, nắn phối cảnh, ghép ảnh chụp cuộn
  coedit.ts       CRDT văn bản (RGA) cho cùng sửa từng ký tự
  table.ts        Bảng gộp ô
  vault.ts, totp.ts  Mã hóa dữ liệu trên máy (AES-GCM, khóa theo PIN), mã 2 lớp TOTP
src/ui/       React: App (khung), runtime (kho + IndexedDB + định tuyến), views/* theo từng nhóm màn
server/       Dịch vụ self-host: đồng bộ, /api/v1, tệp theo đoạn, webhook, cầu nối TAKI ONE + phiên đăng nhập, Knowledge OS, AI (Claude), hiện diện + cùng sửa (SSE), trang công khai, email/Web Push
desktop/      Ứng dụng Electron: phím tắt toàn cục, chụp qua hệ điều hành, thư mục dữ liệu, bộ cài
design/       Bộ 86 ảnh giao diện + manifest + 87 bản xem trước HTML (nguồn token màu/giao diện)
docs/         Báo cáo nghiệm thu, đối chiếu màn hình, ma trận nền tảng, API
```

## Cấu hình dịch vụ đồng bộ

Xem `.env.example`. Dữ liệu dịch vụ lưu ở `TAKI_NOTE_DATA` (mặc định `.data/sync`): `sync.json` (thực thể, nhật ký, op đã áp), `webhooks.json` (lịch gửi), `blobs/` (tệp). Ghi tệp nguyên tử (ghi tạm rồi đổi tên). Sao lưu = sao chép thư mục này khi dịch vụ dừng; hoặc dùng **Sao lưu đầy đủ** trong ứng dụng (gói JSON có checksum).

**Migration:** thực thể và gói sao lưu mang `schemaVersion` (`src/core/backup.ts`, `Property.schemaVersion`). Gói có schema mới hơn ứng dụng bị từ chối khi phục hồi.

## Báo cáo

- [docs/BAO_CAO_NGHIEM_THU.md](docs/BAO_CAO_NGHIEM_THU.md) — F01–F18, AC01–AC18, bằng chứng kiểm thử, phần chưa xong.
- [docs/MAN_HINH.md](docs/MAN_HINH.md) — 86 ID màn hình → route/panel/trạng thái.
- [docs/NANG_LUC_NEN_TANG.md](docs/NANG_LUC_NEN_TANG.md) — ma trận khả năng theo hệ điều hành.
- [docs/API.md](docs/API.md) — đồng bộ, API v1, webhook.
