# Báo cáo nghiệm thu TAKI ONE NOTE

Cập nhật: 02/12/2026 · Phạm vi: `systems/note/` — bản web local-first, dịch vụ đồng bộ self-host (`server/`), ứng dụng desktop (`desktop/`), và tích hợp với vỏ TAKI ONE.

## Bằng chứng kiểm thử

| Bộ kiểm thử | Lệnh | Kết quả |
|---|---|---|
| Tầng dữ liệu + dịch vụ (AC01–AC17, F01–F18, HTTP, cầu nối, AI, email/đẩy, CRDT, mã hóa, TOTP, ảnh, PDF, hiệu năng) | `npm test` | **91/91** đạt (20 tệp) |
| Thao tác thật trên giao diện (Chromium) | `node test/e2e/flows.mjs` | **30/30** đạt |
| Mở 28 màn chính không lỗi JS + chụp ảnh | `npm run test:e2e` | 28/28 |
| Ứng dụng desktop thật (Electron, Xvfb/X11) | `npm run desktop:test` | **5/5** đạt |
| AC18 trên Linux: cài sạch → chạy → nâng cấp → gỡ | `desktop/test-install.cjs` | đạt (0.1.0 → 0.1.1 giữ dữ liệu) |
| Toàn repo TAKI ONE (vỏ + 9 hệ + NOTE) | `npm run test:all` (có Postgres cho video) | **11/11** phần đạt; vỏ 17/17 |
| Tích hợp thật với vỏ TAKI ONE | chạy vỏ + dịch vụ + web NOTE cùng khóa | SSO vào NOTE thành công, summary/approvals "connected", NOTE mở trong khung với người dùng SSO |
| Tích hợp thật với Knowledge OS | dựng Knowledge OS bằng testkit của nó | Tạo tài liệu SOP **KB-013**; tài khoản thiếu quyền bị Knowledge OS từ chối; chống lặp 409 hoạt động |
| Email thật qua giao thức SMTP | `test/unit/notify.test.ts` (máy chủ SMTP cục bộ `smtp-server`) | Thư nhắc việc tới đúng người, có link mở đúng mục; không gửi trùng |
| Web Push đúng chuẩn | `test/unit/notify.test.ts` (điểm nhận HTTPS cục bộ) | Header VAPID hợp lệ, nội dung mã hóa aes128gcm giải mã được bằng khóa thiết bị; 410 → gỡ đăng ký |

**Hiệu năng** (Intel Xeon 2.30 GHz, 4 nhân, Node 22, 50 trang × 10.000 khối tiếng Việt, 30 truy vấn): tìm kiếm p95 **8–13 ms** (mục tiêu < 500 ms); board 500 vật thể + 300 connector p95 **< 1 ms**/khung (ngân sách 16 ms). Bài đo hiệu năng có thể chậm hơn khi chạy song song với máy chủ xem trước; chạy riêng luôn đạt.

## Kịch bản nghiệm thu AC01–AC18

| Mã | Trạng thái | Bằng chứng |
|---|---|---|
| AC01 | ✅ | unit AC01; e2e dán ảnh; desktop: chụp màn hình qua hệ điều hành → chèn vào trang |
| AC02 | ✅ | unit AC02 (thu hồi quyền, trang vào thùng rác → Inbox) |
| AC03 | ✅ | desktop: tổ hợp phím bị ứng dụng khác giữ → báo xung đột, giữ phím cũ; web/desktop: màn từ chối quyền có hướng dẫn theo hệ, hủy, dán ảnh |
| AC04 | ✅ | unit AC04; e2e thẻ việc sống đổi ở trang → board |
| AC05 | ✅ | unit AC05; e2e Outline thụt lề đổi cha |
| AC06 | ✅ | unit AC06 |
| AC07 | ✅ | unit AC07; e2e Kanban, timeline kéo đổi ngày |
| AC08 | ✅ | unit AC08 (thẻ, tìm kiếm, rollup, tệp, đồ thị tri thức, trang công khai); e2e khách |
| AC09 | ✅ (tầng dữ liệu) | unit AC09; nút xuất bản đã che trong UI chưa có e2e riêng |
| AC10 | ✅ | unit AC10 + đồng bộ tệp đứt giữa chừng rồi tải tiếp, phiên bản tệp đồng bộ sang máy khác; e2e chip "Đã đồng bộ" |
| AC11 | ✅ | unit AC11; 2 thiết bị qua HTTP; e2e hai tab cùng sửa một khối từng ký tự |
| AC12 | ✅ | unit AC12 |
| AC13 | ✅ | unit AC13; e2e OCR tesseract.js offline nhận chữ tiếng Việt, tìm không dấu |
| AC14 | ✅ | unit AC14; ZIP workspace, DOCX (kể cả bảng gộp ô) và PDF nhập thành khối |
| AC15 | ✅ (giả lập API) | unit AC15 (quy tắc local); unit dịch vụ AI Claude (giả lập API); e2e duyệt trước khi ghi |
| AC16 | ✅ | e2e bàn phím (Ctrl+K, Tab, Outline, Ctrl+B, kéo panel bằng phím); **IME: composition thật của Chromium** — không lưu chữ đang ghép dở, Enter khi đang ghép không tách khối |
| AC17 | ✅ | unit biểu mẫu, quy tắc, webhook HMAC + retry, API idempotency |
| AC18 | 🟡 Linux ✅ / macOS, Windows chưa kiểm | Linux: cài sạch .deb bằng apt, chạy, nâng cấp giữ dữ liệu, gỡ giữ dữ liệu người dùng. Cấu hình bộ cài dmg/nsis có sẵn nhưng cần máy macOS/Windows để build, ký và kiểm |

## Ma trận F01–F18

| Nhóm | Trạng thái | Đã có | Còn thiếu (lý do) |
|---|---|---|---|
| F01 Điều hướng | ✅ | Cây, ghim, yêu thích, breadcrumb, Back/Forward, deep link, tab tài liệu, mở cạnh nhau, di chuyển có xem trước quyền, nhân bản cây, menu lệnh, nhớ thu gọn thanh bên, **kéo đổi độ rộng thanh bên và bảng bên (chuột + bàn phím, nhớ theo thiết bị)** | — |
| F02 Soạn thảo | ✅ | 25 loại khối, "/", Markdown nhanh, định dạng trong dòng, dán làm sạch, chọn nhiều, kéo thả + bàn phím, mục lục, tìm/thay, bình luận/đề xuất, undo/redo theo người, lịch sử + diff, **bảng gộp/tách ô, thêm/xóa hàng cột giữ vùng gộp** | — |
| F03 Wiki & vòng đời | ✅ | `[[ ]]`, backlink, mẫu, SOP Nháp → Chờ duyệt → Ban hành → Lưu trữ | — |
| F04 Chụp | ✅ | Web: vùng/cửa sổ/màn hình/hẹn giờ; desktop: phím toàn cục, chụp qua hệ điều hành theo DPI; **chụp cuộn (chọn vùng, cuộn, ghép khung, giữ thanh dính)**; **quét: tự phát hiện mép giấy + nắn phối cảnh, chỉnh 4 góc**; chuỗi ảnh, đổi đích, Inbox dự phòng, scan → PDF | Nhận ảnh trực tiếp từ Screen Studio (đang nhập thủ công) |
| F05 Chú thích, OCR, tệp | ✅ | Lớp chú thích bất biến, che đặc khi xuất, OCR Việt/Anh offline, tải lên tiếp tục được, checksum, **phiên bản tệp (thay, xem, tải, khôi phục — tối đa 20 bản, đồng bộ cả phiên bản)** | — |
| F06 Freeform | ✅ | Đủ công cụ + lasso, xuất PDF theo frame/chia trang/vùng chọn, trình chiếu, theo dõi người trình bày, bình chọn, con trỏ người khác | — |
| F07 Mind Map | ✅ | Đủ đặc tả + xuất PDF + **ghi chú nhóm (khung bao nhánh con kèm nhãn, giữ khi xuất/nhập Markdown/OPML)** | — |
| F08 CSDL | ✅ | 16 kiểu trường, 6 bố cục, nhóm lọc lồng AND/OR, kéo đổi ngày/độ dài timeline, công thức, rollup theo quyền, CSV, Excel, biểu mẫu, báo cáo | — |
| F09 Tri thức | ✅ | Inbox, tìm kiếm có dấu/không dấu, OCR theo dòng, đồ thị tri thức theo quyền | — |
| F10 Việc & họp | ✅ | Việc, nhắc không trùng (chạy nền mỗi phút), ghi âm + transcript, **email qua SMTP, thông báo đẩy Web Push (VAPID, mã hóa), thông báo hệ điều hành khi ứng dụng chạy nền; người dùng chọn kênh và loại** | Đẩy thật qua dịch vụ đẩy của trình duyệt (FCM/Mozilla) chưa kiểm trong môi trường này (không có mạng tới đó) |
| F11 Cộng tác | ✅ | Bình luận, chia sẻ, link giới hạn, hiện diện + con trỏ thời gian thực, trang xuất bản công khai, **cùng sửa một khối từng ký tự (CRDT RGA qua BroadcastChannel/SSE, giữ con trỏ, một người ghi xuống kho)** | — |
| F12 Đồng bộ | ✅ | Op idempotent, gộp cấp trường, xung đột hai bản, tombstone, đồng bộ tệp theo đoạn, **luồng xung đột đổi kiểu thuộc tính riêng (xem trước hai kiểu, chuyển lại toàn bộ giá trị theo kiểu chọn, không mất giá trị)** | — |
| F13 Bảo mật | ✅ | Vai trò, nhóm, nghỉ việc, nhật ký, khóa ứng dụng PIN, **mã hóa dữ liệu trên máy (AES-256-GCM: thực thể, hàng đợi đồng bộ, tệp; khóa bọc theo PIN)**, **xác thực 2 lớp TOTP khi mở khóa (chống dùng lại mã)**, **quản lý phiên đăng nhập SSO: xem thiết bị, thu hồi, đăng xuất mọi nơi, tự thu hồi khi nghỉ việc** | — |
| F14 Nhập/xuất | ✅ | MD/TXT/HTML/CSV/OPML/DOCX/gói Notion .zip/**PDF (chữ thành khối, bản gốc đính kèm)**; xuất MD/HTML/CSV/OPML/PNG/PDF/DOCX/Excel/workspace .zip; sao lưu/phục hồi có checksum | PDF quét (không có lớp chữ) cần đi qua Quét + OCR |
| F15 AI | ✅ (giả lập API) | Quy tắc local offline + Claude qua dịch vụ (`claude-opus-5-5`, đầu ra JSON có cấu trúc, fallback khi bị từ chối, khóa chỉ ở máy chủ); luôn duyệt trước khi ghi | Chưa gọi API thật trong môi trường này (không có khóa) |
| F16 Kết nối | ✅ | Quy tắc tự động, API v1, webhook, hệ thứ 10 của vỏ TAKI ONE, gửi SOP sang Knowledge OS bằng SSO | Screen Studio, Office Việt (xuất/nhập thủ công — chưa có hợp đồng cầu nối); lịch/cloud OAuth |
| F17 Nền tảng | 🟡 | Tiếp cận, sáng/tối, responsive, desktop Electron + bộ cài AppImage/deb, **tiếng Anh cho mọi màn (khung + nội dung giao diện; nội dung người dùng giữ nguyên)** | macOS/Windows chưa build/kiểm |
| F18 Vận hành | ✅ | Quản trị, seed demo, local-only + đội nhóm + self-host, launcher TAKI ONE | — |

## Điều kiện để làm nốt phần còn thiếu

1. **macOS/Windows (AC18, F17):** chạy `npm run dist:mac` / `dist:win` trong `desktop/` trên máy tương ứng, ký ứng dụng, cấp quyền Ghi màn hình (macOS) rồi chạy `desktop/test-electron.cjs`.
2. **Claude thật (F15):** đặt `ANTHROPIC_API_KEY` cho dịch vụ đồng bộ, chọn "Claude qua dịch vụ đồng bộ" trong Cài đặt.
3. **Đẩy thật (F10):** chạy dịch vụ ở nơi trình duyệt tới được dịch vụ đẩy (FCM/Mozilla), bật trong Cài đặt → Thông báo; email cần `TAKI_NOTE_SMTP_*`.
4. **Screen Studio, Office Việt (F16):** cần hợp đồng cầu nối của từng hệ (hai hệ này chưa có trong repo).
