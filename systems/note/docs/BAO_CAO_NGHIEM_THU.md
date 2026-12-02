# Báo cáo nghiệm thu TAKI ONE NOTE

Ngày: 02/12/2026 · Phạm vi: bản web local-first + dịch vụ đồng bộ self-host trong `systems/note/`.

## Bằng chứng kiểm thử

| Bộ kiểm thử | Lệnh | Kết quả |
|---|---|---|
| Nghiệm thu tầng dữ liệu (AC01–AC17 + F01/F02/F11/F13) | `npm test` → `test/unit/acceptance.test.ts` | 38/38 đạt |
| Dịch vụ HTTP: đồng bộ 2 thiết bị, webhook HMAC + retry, API v1, kho tệp checksum, lưu đĩa | `test/unit/server.test.ts` | 5/5 đạt |
| Hiệu năng | `test/unit/perf.test.ts` | 2/2 đạt (số liệu bên dưới) |
| Mở 27 màn chính không lỗi JS, chụp ảnh màn hình | `npm run test:e2e` | 27/27 |
| Thao tác thật trên giao diện (Chromium) | `node test/e2e/flows.mjs` | 12/12 đạt, chạy ổn định 3 lần liên tiếp |
| Kiểu dữ liệu | `npm run typecheck` | sạch |

**Số đo hiệu năng** (Intel Xeon 2.30 GHz, 4 nhân, container Linux, Node 22; dữ liệu: workspace demo + 50 trang × 10.000 khối tiếng Việt; đo bằng `performance.now()` qua 30 truy vấn):

- Tìm kiếm local 10.000 khối: p95 **10–13 ms** (mục tiêu < 500 ms). Lần đầu kèm dựng chỉ mục: ~50 ms.
- Board 500 vật thể + 300 connector, tính lại hình học mỗi khung: p95 **0,3–0,8 ms** (ngân sách 16 ms).
- Mở trang cache: chưa đo tự động (cảm quan < 1 giây trên Chromium headless).

## Kịch bản nghiệm thu AC01–AC18

| Mã | Trạng thái | Bằng chứng | Ghi chú |
|---|---|---|---|
| AC01 | ✅ Đạt | unit `AC01` (3 ảnh đúng vị trí, đúng thứ tự, caption sửa được, còn sau khi nạp lại kho); e2e "Dán ảnh vào trình soạn thảo" | Luồng chọn vùng thật qua `getDisplayMedia` cần người bấm cấp quyền nên chưa tự động hóa |
| AC02 | ✅ Đạt | unit `AC02` (thu hồi quyền và trang vào thùng rác → Inbox, chuyển đích thủ công) | Màn D19-fallback có trong UI |
| AC03 | 🟡 Có UI, chưa kiểm tự động | `CaptureOverlay` trạng thái từ chối: hướng dẫn theo hệ, Hủy, dán ảnh; Cài đặt báo xung đột phím tắt | |
| AC04 | ✅ Đạt | unit `AC04`; e2e "Thẻ việc sống: đổi trạng thái ở trang phản ánh trên board" | Bản sao có ID mới, độc lập |
| AC05 | ✅ Đạt | unit `AC05` (indent đổi cha, giữ liên kết phụ, chặn kéo vào con, giữ thứ tự khi đổi bố cục); e2e Outline | |
| AC06 | ✅ Đạt | unit `AC06` (kéo, lưu, mở lại: hình học connector và nhãn giữ nguyên) | |
| AC07 | ✅ Đạt | unit `AC07` (Kanban → bảng, lịch đổi ngày, nhập lại lô lỗi không tạo trùng); e2e kéo Kanban | |
| AC08 | ✅ Đạt | unit `AC08` (thẻ, tìm kiếm, autocomplete, rollup, tệp sau thu hồi); e2e đổi sang Khách | |
| AC09 | ✅ Đạt (tầng dữ liệu) | unit `AC09` (raster che đặc, OCR vùng che bị loại, không ảnh gốc/metadata, kiểm gói) | Nút "Xuất bản đã che" trong UI gộp lớp bằng canvas; chưa có e2e cho nút này |
| AC10 | ✅ Đạt | unit `AC10` (offline, restart, đồng bộ, gửi lại không trùng); e2e tải lại giữ dữ liệu + chip "Đã đồng bộ" | |
| AC11 | ✅ Đạt | unit `AC11` (gộp thay đổi độc lập, xung đột giữ hai bản + hợp nhất, tombstone); server test 2 thiết bị qua HTTP | |
| AC12 | ✅ Đạt | unit `AC12` (snapshot không đổi khi bản nháp bị sửa, ban hành đúng revision, ngày rà soát, trả về cần lý do) | |
| AC13 | ✅ Đạt | unit `AC13`; e2e OCR thật bằng tesseract.js chạy offline nhận "Lịch khai giảng…", tìm "khai giang" ra kết quả OCR | Chất lượng OCR ảnh chụp màn hình thật phụ thuộc độ phân giải |
| AC14 | ✅ Đạt | unit `AC14` (sao lưu, phát hiện gói bị sửa, phục hồi workspace mới: trang, ảnh, thẻ việc, board/connector, map, bản ghi + công thức) | |
| AC15 | ✅ Đạt | unit `AC15` (đề xuất có bằng chứng; thiếu bằng chứng để trống; không duyệt không tạo; có nguồn; khách bị chặn; hỏi đáp không đủ dữ liệu) | AI là mô hình quy tắc local, không phải LLM |
| AC16 | 🟡 Đạt một phần | e2e Ctrl+K tạo trang, Tab thêm node, Outline Tab đổi cha; unit di chuyển node/khối bằng lệnh | IME tiếng Việt: Editable xử lý composition events; chưa kiểm bằng bộ gõ thật |
| AC17 | ✅ Đạt | unit `AC17` (biểu mẫu cùng mã thao tác, quy tắc idempotent + chặn vòng); server test webhook có chữ ký, event ID, retry, API idempotency-key | |
| AC18 | ❌ Chưa làm | — | Chưa có shell desktop (Tauri/Electron), chưa có bộ cài/nâng cấp/gỡ cài. Bản web build được (`npm run build`) |

## Ma trận F01–F18

Cột: **Màn hình** (ID trong `design/`), **Dữ liệu** (thực thể), **Quyền**, **Offline**, **Kiểm thử**, **Trạng thái**.

| Nhóm | Màn hình | Dữ liệu | Quyền | Offline | Kiểm thử | Trạng thái và phần thiếu |
|---|---|---|---|---|---|---|
| F01 Workspace & điều hướng | D01–D04, D07, D11 | workspace, member, item | Tạo mục gốc: thành viên trở lên; di chuyển: manage + xem trước người mất/được quyền | Có | unit F01, e2e | ✅ Cây trái, ghim, yêu thích, breadcrumb, Back/Forward, deep link, mở cạnh nhau, nhân bản cây có tùy chọn link, menu lệnh. **Thiếu:** tab nhiều tài liệu kiểu trình duyệt; nhớ tỉ lệ panel theo thiết bị |
| F02 Trình soạn thảo khối | D09–D14 | block, comment, version | edit/comment theo mục | Có | unit, e2e | ✅ 25 loại khối, "/", Markdown nhanh, dán HTML đã làm sạch, chọn nhiều, kéo thả + Alt+↑/↓, chuyển loại, cột, mục lục, tìm/thay, đếm từ, tập trung, đánh dấu vị trí đọc, in, bình luận theo đoạn, đề xuất sửa, mất mốc, undo/redo chỉ của mình, lịch sử + diff + phục hồi. **Thiếu:** định dạng inline (đậm/nghiêng/link trong dòng), bảng nâng cao |
| F03 Wiki, mẫu, vòng đời | D05, D15, D48 | item.docStatus, approval, version | Gửi: edit; ban hành: người duyệt/quản trị | Có | AC12 | ✅ `[[ ]]`, backlink, thẻ, hạn rà soát, 7 mẫu trang + 6 mẫu board + mẫu riêng, SOP Nháp→Chờ duyệt→Đã ban hành→Lưu trữ |
| F04 Chụp & nhập ảnh | D17–D21, M03–M04 | asset.capture | Chèn cần edit đích, nếu không → Inbox | Có | AC01, AC02 | ✅ Vùng/cửa sổ/màn hình/hẹn giờ qua trình duyệt, quy đổi tọa độ theo kích thước khung thật, chuỗi ảnh, đổi đích, dán/kéo thả/chọn tệp, scan nhiều trang → PDF. **Thiếu:** phím tắt toàn cục, chụp cuộn, phát hiện mép tự động, nhận ảnh từ TAKI Screen Studio qua kênh xác thực (đang là nhập thủ công) |
| F05 Chú thích, OCR, tệp | D16, D20, D22–D24 | asset (annotations, ocrWords), blobs | Tệp theo quyền mục sở hữu | Có (OCR offline) | AC09, AC13 | ✅ Ảnh gốc bất biến, 10 công cụ, undo/redo, alt text, caption, xuất bản đã che; OCR Việt/Anh có hàng đợi/sửa/copy/tạo khối/thử lại; kiểm định dạng theo nội dung, checksum, giới hạn dung lượng, nơi đang dùng. **Thiếu:** tải tiếp tệp lớn (resumable), phiên bản tệp |
| F06 Freeform | D25–D30 | boardObject, connector | edit board; bình chọn: comment | Có | AC06, e2e | ✅ Canvas vô hạn, pan/zoom, fit, minimap, frame + nhảy frame, chọn/marquee, nhóm, khóa, snap, căn/phân bố, sticky/text/hình/ảnh/link/nét bút áp lực/thẻ tham chiếu, connector neo + nhãn, gom sticky, outline từ sticky, → việc, 6 mẫu, trình chiếu + timer, bình chọn, bình luận gắn đối tượng, xuất PNG frame/toàn board, danh sách đối tượng cho bàn phím. **Thiếu:** lasso tự do, xuất PDF, chia trang board lớn, chế độ theo người trình bày đa thiết bị |
| F07 Mind Map | D31–D36 | mapNode, crossLink | edit map | Có | AC05, e2e | ✅ Đủ theo đặc tả (thêm/đổi cha/đảo thứ tự/nhân bản/thu gọn/phóng theo nhánh/lọc/4 bố cục/chỉnh tay/quan hệ chéo có nhãn/trình bày/→ trang, việc, bản ghi/outline chung một cây/nhập-xuất MD, OPML có xem trước và tóm tắt phần mất/PNG). **Thiếu:** xuất PDF, ghi chú nhóm |
| F08 Cơ sở dữ liệu | D37–D45 | property, view, item(record), formSubmission, importJob | edit database; rollup lọc theo quyền | Có | AC07, AC08, AC17 | ✅ 16 kiểu trường, bắt buộc/mặc định/kiểm kiểu, đổi kiểu/xóa có xem trước (giữ giá trị gốc), 6 layout, lọc AND/OR, sort nhiều cột, nhóm, ẩn cột, công thức theo ID + lỗi theo ô + chặn vòng, rollup, sửa hàng loạt có xem trước, CSV có ánh xạ/khóa/báo lỗi dòng/tệp kết quả/nhập lại không trùng, biểu mẫu, báo cáo. **Thiếu:** UI nhóm lọc lồng nhau (lõi hỗ trợ), kéo giãn timeline, xuất bảng tính .xlsx |
| F09 Inbox, tìm kiếm, tri thức | D06–D08, D15 | inbox, chỉ mục | Lọc quyền trước snippet | Có | AC08, AC13, e2e | ✅ Ghi nhanh text/link/ảnh/tệp/âm thanh, chọn nhiều, thẻ, chuyển tới trang/board/map/CSDL/việc, trạng thái đã xử lý; tìm có dấu/không dấu, lọc loại/nguồn/không gian/người/thời gian, autocomplete, trang tương tự, quá hạn rà soát. **Thiếu:** sơ đồ đồ thị liên kết tri thức dạng hình |
| F10 Việc, họp, thông báo | D46, D47, D50 | task, transcript, notification | Người xử lý/người tạo/quyền dự án | Có | AC04, unit nhắc việc | ✅ Việc từ checklist/sticky/node/biên bản, ưu tiên/hạn/nhắc theo múi giờ/việc con/phụ thuộc chặn vòng/lặp, nhắc không trùng, Việc của tôi + lịch, ghi âm + transcript + nhảy timestamp, thông báo có đã đọc/tần suất/tắt tiếng. **Thiếu:** gửi email/push thật |
| F11 Cộng tác & xuất bản | D13, D49 | comment, grant, shareLink | 5 mức quyền | Một phần | AC08, unit link | ✅ Bình luận/thread/mention/giải quyết, mời người/nhóm, link giới hạn người nhận + hạn + thu hồi, công khai có cảnh báo, xem thử như khách. **Thiếu:** presence/cursor thời gian thực, trang xuất bản công khai |
| F12 Offline, đồng bộ, xung đột | D53 | Op, conflict, tombstone | Token phạm vi `sync` | Lõi | AC10, AC11, server test | ✅ IndexedDB thực thể + hàng đợi cùng giao dịch, opId idempotency, baseRev, checkpoint, retry có giới hạn, gộp cấp trường, xung đột giữ hai bản + diff + hợp nhất, trạng thái UI từ dữ liệu thật. **Thiếu:** đồng bộ tệp tự động lên dịch vụ (API `/api/blobs` có, client chưa tự tải lên); luồng xung đột đổi schema riêng |
| F13 Thành viên, bảo mật, nhật ký | D56, D60 | member, group, grant, audit | owner/admin/member/guest | Có | unit F13 | ✅ Vai trò, nhóm, chuyển chủ sở hữu có xác nhận, nghỉ việc (khóa + chuyển tài liệu), nhật ký thao tác nhạy cảm không chứa nội dung. **Thiếu:** khóa ứng dụng, mã hóa lưu trữ, 2FA, quản lý phiên (cần hệ thống tài khoản) |
| F14 Nhập/xuất, sao lưu, thùng rác | D54, D55 | backup manifest | Sao lưu: quản trị | Có | AC14 | ✅ Nhập MD/TXT/HTML/CSV/OPML/tệp Notion đã giải nén, xuất MD/HTML/CSV/OPML/PNG/PDF(scan), ma trận định dạng, thùng rác khôi phục chỗ cũ/đích mới, sao lưu manifest + schema + checksum, phục hồi có kiểm tra + xem trước vào workspace mới. **Thiếu:** nhập DOCX/PDF thành khối, xuất DOCX, gói .zip |
| F15 AI có nguồn | D51, D52 | — | Theo quyền người hỏi | Có (local) | AC15 | ✅ Tóm tắt, checklist, trích việc, gợi ý thẻ, tài liệu → sơ đồ nháp, gợi ý nhóm sticky, hỏi đáp có trích dẫn, xem nháp + nguồn trước khi ghi, tắt AI theo workspace, hiện nơi xử lý. **Thiếu:** kết nối mô hình LLM thật (viết lại, dịch, hướng dẫn từ ảnh) |
| F16 Tự động hóa & kết nối | D57, D58 | rule, ruleRun | Tạo quy tắc: quản trị | Có | AC17 | ✅ 4 trigger, 3 hành động, chạy thử, nhật ký, idempotency, chặn vòng, tạm dừng; API v1 + webhook có chữ ký/retry; xuất SOP cho Knowledge OS, .ics cho lịch, bookmarklet lưu vào Inbox. **Thiếu:** kết nối thật TAKI Screen Studio/Office Việt/Knowledge OS, lịch/cloud OAuth, share target mobile |
| F17 Nền tảng & tiếp cận | D18, D59, M01–M08 | prefs | — | — | e2e bàn phím | 🟡 Tiếng Việt, phím tắt, focus ring, aria, sáng/tối, giảm chuyển động, cỡ chữ, mật độ, responsive mobile. **Thiếu:** đóng gói desktop/mobile native, i18n tiếng Anh (cấu trúc có, chuỗi chưa tách), kiểm screen reader thật |
| F18 Quản trị & vận hành | D60 | audit, importJob | Quản trị | Có | — | ✅ Dung lượng, tệp chờ tải, thành viên, thao tác chờ đồng bộ, xung đột, quá hạn rà soát, nhật ký, lịch sử nhập/sao lưu; seed demo đúng tên và ID cố định; chế độ cá nhân local-only + đội nhóm + self-host |

## Điều kiện để mở phần còn thiếu

1. **Desktop (F04 phím toàn cục, chụp cuộn, F17 đóng gói, AC18):** bọc `dist/` bằng Tauri; adapter năng lực đã tách ở `CaptureOverlay`/`ocr.ts`. Cần máy macOS/Windows để ký và kiểm quyền Ghi màn hình.
2. **Tài khoản & bảo mật (F13 2FA/phiên, F10 email):** cần dịch vụ định danh (IdP OIDC của TAKI ONE — xem `docs/ROADMAP.md` gốc) và dịch vụ gửi thư.
3. **Realtime (presence, cursor, trình chiếu theo người trình bày):** thêm kênh WebSocket vào `server/app.ts`.
4. **AI LLM:** cắm adapter vào `src/core/ai.ts` (giữ nguyên bước duyệt và trích nguồn); cần khóa API cấu hình phía dịch vụ.
5. **Kết nối TAKI khác:** cần hợp đồng cầu nối của từng hệ (`docs/BRIDGE_CONTRACT.md` ở gốc repo).
6. **Tích hợp vào vỏ TAKI ONE:** thêm một dòng vào `shell/registry.mjs` và cài `/api/taki/v1/sso`, `/api/taki/v1/summary` cho dịch vụ này — chưa làm để không ảnh hưởng 9 hệ hiện có.
