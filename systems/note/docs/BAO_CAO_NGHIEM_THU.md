# Báo cáo nghiệm thu TAKI ONE NOTE

Cập nhật: 02/12/2026 · Phạm vi: `systems/note/` — bản web local-first, dịch vụ đồng bộ self-host (`server/`), ứng dụng desktop (`desktop/`), và tích hợp với vỏ TAKI ONE.

## Bằng chứng kiểm thử

| Bộ kiểm thử | Lệnh | Kết quả |
|---|---|---|
| Tầng dữ liệu + dịch vụ (AC01–AC17, F01–F18, HTTP, cầu nối, AI, ZIP/DOCX, hiệu năng) | `npm test` | **70/70** đạt (12 tệp) |
| Thao tác thật trên giao diện (Chromium) | `node test/e2e/flows.mjs` | **22/22** đạt, ổn định qua nhiều lần chạy |
| Mở 28 màn chính không lỗi JS + chụp ảnh | `npm run test:e2e` | 28/28 |
| Ứng dụng desktop thật (Electron, Xvfb/X11) | `npm run desktop:test` | **5/5** đạt |
| AC18 trên Linux: cài sạch → chạy → nâng cấp → gỡ | `desktop/test-install.cjs` | đạt (0.1.0 → 0.1.1 giữ dữ liệu) |
| Toàn repo TAKI ONE (vỏ + 9 hệ + NOTE) | `npm run test:all` (có Postgres cho video) | **11/11** phần đạt; vỏ 17/17 với 10 hệ |
| Tích hợp thật với vỏ TAKI ONE | chạy vỏ + dịch vụ + web NOTE cùng khóa | SSO vào NOTE thành công, summary/approvals "connected", NOTE mở trong khung với người dùng SSO |
| Tích hợp thật với Knowledge OS | dựng Knowledge OS bằng testkit của nó | Tạo tài liệu SOP **KB-013**; tài khoản thiếu quyền bị Knowledge OS từ chối; chống lặp 409 hoạt động |

**Hiệu năng** (Intel Xeon 2.30 GHz, 4 nhân, Node 22, 50 trang × 10.000 khối tiếng Việt, 30 truy vấn): tìm kiếm p95 **8–13 ms** (mục tiêu < 500 ms); board 500 vật thể + 300 connector p95 **< 1 ms**/khung (ngân sách 16 ms).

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
| AC10 | ✅ | unit AC10 + đồng bộ tệp đứt giữa chừng rồi tải tiếp; e2e chip "Đã đồng bộ" |
| AC11 | ✅ | unit AC11; 2 thiết bị qua HTTP |
| AC12 | ✅ | unit AC12 |
| AC13 | ✅ | unit AC13; e2e OCR tesseract.js offline nhận chữ tiếng Việt, tìm không dấu |
| AC14 | ✅ | unit AC14; thêm ZIP workspace và DOCX nhập lại |
| AC15 | ✅ | unit AC15 (quy tắc local); unit dịch vụ AI Claude (giả lập API); e2e duyệt trước khi ghi |
| AC16 | 🟡 | e2e bàn phím (Ctrl+K, Tab, Outline, Ctrl+B); IME: xử lý composition events nhưng chưa kiểm bằng bộ gõ thật |
| AC17 | ✅ | unit biểu mẫu, quy tắc, webhook HMAC + retry, API idempotency |
| AC18 | 🟡 Linux ✅ / macOS, Windows chưa kiểm | Linux: cài sạch .deb bằng apt, chạy, nâng cấp giữ dữ liệu, gỡ giữ dữ liệu người dùng. Cấu hình bộ cài dmg/nsis có sẵn nhưng cần máy macOS/Windows để build, ký và kiểm |

## Ma trận F01–F18

| Nhóm | Trạng thái | Đã có | Còn thiếu (lý do) |
|---|---|---|---|
| F01 Điều hướng | ✅ | Cây, ghim, yêu thích, breadcrumb, Back/Forward, deep link, **tab tài liệu**, mở cạnh nhau, di chuyển có xem trước quyền, nhân bản cây, menu lệnh, **nhớ thu gọn thanh bên theo thiết bị** | Kéo đổi tỉ lệ panel |
| F02 Soạn thảo | ✅ | 25 loại khối, "/", Markdown nhanh, **định dạng trong dòng (đậm, nghiêng, gạch, code, link)**, dán làm sạch, chọn nhiều, kéo thả + bàn phím, mục lục, tìm/thay, bình luận/đề xuất/mất mốc, undo/redo theo người, lịch sử + diff | Bảng nâng cao (gộp ô) |
| F03 Wiki & vòng đời | ✅ | `[[ ]]`, backlink, mẫu, SOP Nháp → Chờ duyệt → Ban hành → Lưu trữ | — |
| F04 Chụp | ✅ | Web: vùng/cửa sổ/màn hình/hẹn giờ; **desktop: phím toàn cục, chụp qua hệ điều hành, nhiều màn hình theo DPI**; chuỗi ảnh, đổi đích, Inbox dự phòng, scan → PDF | Chụp cuộn; phát hiện mép tự động; nhận ảnh trực tiếp từ Screen Studio (đang nhập thủ công) |
| F05 Chú thích, OCR, tệp | ✅ | Lớp chú thích bất biến, che đặc khi xuất, OCR Việt/Anh offline, **tải lên tiếp tục được, checksum** | Phiên bản tệp |
| F06 Freeform | ✅ | Đủ công cụ + **lasso**, **xuất PDF theo frame/chia trang/vùng chọn**, trình chiếu, **theo dõi người trình bày**, bình chọn, con trỏ người khác | — |
| F07 Mind Map | ✅ | Đủ đặc tả + **xuất PDF** | Ghi chú nhóm |
| F08 CSDL | ✅ | 16 kiểu trường, 6 bố cục, **nhóm lọc lồng AND/OR**, **kéo đổi ngày/độ dài timeline**, công thức, rollup theo quyền, CSV, **Excel**, biểu mẫu, báo cáo | — |
| F09 Tri thức | ✅ | Inbox, tìm kiếm có dấu/không dấu, OCR theo dòng, **đồ thị tri thức theo quyền** | — |
| F10 Việc & họp | 🟡 | Việc, nhắc không trùng, ghi âm + transcript | Gửi email/push (cần dịch vụ gửi thư) |
| F11 Cộng tác | ✅ | Bình luận, chia sẻ, link giới hạn, **hiện diện + con trỏ thời gian thực (BroadcastChannel + SSE)**, **trang xuất bản công khai có CSP và chọn nội dung công khai** | Cùng sửa một khối theo thời gian thực từng ký tự (hiện gộp cấp khối qua đồng bộ) |
| F12 Đồng bộ | ✅ | Op idempotent, gộp cấp trường, xung đột hai bản, tombstone, **đồng bộ tệp theo đoạn** | Luồng xung đột đổi schema riêng |
| F13 Bảo mật | 🟡 | Vai trò, nhóm, nghỉ việc, nhật ký, **khóa ứng dụng PIN (PBKDF2, chậm dần khi sai)** | 2FA/quản lý phiên tài khoản (NOTE chưa có hệ tài khoản riêng; vỏ TAKI ONE có 2FA), mã hóa dữ liệu trên máy |
| F14 Nhập/xuất | ✅ | MD/TXT/HTML/CSV/OPML/**DOCX**/**gói Notion .zip**; xuất MD/HTML/CSV/OPML/PNG/PDF/**DOCX**/**Excel**/**workspace .zip**; sao lưu/phục hồi có checksum | Nhập nội dung PDF thành khối |
| F15 AI | ✅ | Quy tắc local offline + **Claude qua dịch vụ** (`claude-opus-5-5`, đầu ra JSON có cấu trúc, fallback khi bị từ chối, khóa chỉ ở máy chủ): tóm tắt, viết lại, dịch, checklist, trích việc, hướng dẫn từ ảnh, hỏi đáp có trích dẫn; luôn duyệt trước khi ghi | Chưa gọi API thật trong môi trường này (không có khóa) — đã kiểm bằng giả lập API |
| F16 Kết nối | ✅ | Quy tắc tự động, API v1, webhook, **thành hệ thứ 10 của vỏ TAKI ONE (SSO, summary, approvals, access, nav, nhúng khung)**, **gửi SOP sang Knowledge OS bằng SSO** | Screen Studio, Office Việt (xuất/nhập thủ công); lịch/cloud OAuth |
| F17 Nền tảng | 🟡 | Tiếp cận, sáng/tối, responsive, **desktop Electron + bộ cài AppImage/deb**, **tiếng Anh cho khung giao diện** | Dịch tiếng Anh toàn bộ màn nội dung; macOS/Windows chưa build/kiểm |
| F18 Vận hành | ✅ | Quản trị, seed demo, local-only + đội nhóm + self-host, **launcher TAKI ONE** | — |

## Điều kiện để làm nốt phần còn thiếu

1. **macOS/Windows (AC18, F17):** chạy `npm run dist:mac` / `dist:win` trong `desktop/` trên máy tương ứng, ký ứng dụng, cấp quyền Ghi màn hình (macOS) rồi chạy `desktop/test-electron.cjs`.
2. **Claude thật (F15):** đặt `ANTHROPIC_API_KEY` cho dịch vụ đồng bộ, chọn "Claude qua dịch vụ đồng bộ" trong Cài đặt.
3. **Email/push (F10), 2FA (F13):** cần dịch vụ gửi thư và hệ tài khoản/IdP (đang có ở vỏ TAKI ONE).
4. **Screen Studio, Office Việt (F16):** cần hợp đồng cầu nối của từng hệ.
5. **Chụp cuộn, phát hiện mép scan, nhập nội dung PDF, phiên bản tệp, cùng sửa từng ký tự:** chưa làm.
