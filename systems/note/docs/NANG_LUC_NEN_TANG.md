# Ma trận năng lực theo nền tảng

Trạng thái ghi đúng những gì đã kiểm trong môi trường hiện tại (Linux container, Chromium headless qua Playwright). "Chưa kiểm" = có mã nhưng chưa chạy trên thiết bị/runner tương ứng.

| Năng lực | Web (Chromium desktop) | Web (Firefox/Safari) | Mobile web (iOS/Android) | Desktop Electron |
|---|---|---|---|---|
| Soạn thảo, Freeform, Mind Map, CSDL, tìm kiếm | ✅ Đã kiểm (e2e) | Chưa kiểm | Chưa kiểm (bố cục responsive có sẵn) | ✅ Linux X11 đã kiểm (Xvfb); macOS/Windows chưa kiểm |
| Lưu offline (IndexedDB, thực thể + hàng đợi cùng giao dịch) | ✅ Đã kiểm (tải lại giữ dữ liệu) | Chưa kiểm | Chưa kiểm | ✅ giữ qua đóng/mở và nâng cấp bản cài |
| Chụp vùng/cửa sổ/màn hình (`getDisplayMedia`) | Có mã; cần người dùng cấp quyền nên chưa tự động hóa | Chưa kiểm | ❌ Trình duyệt mobile không hỗ trợ | ✅ Linux: desktopCapturer, nhiều màn hình theo DPI, chọn cửa sổ; macOS cần quyền Ghi màn hình (có hướng dẫn); Wayland cần xdg-desktop-portal (chưa kiểm) |
| Phím tắt chụp toàn cục | ❌ Chỉ khi tab đang mở (giới hạn trình duyệt) | ❌ | ❌ | ✅ Linux X11 đã kiểm, kể cả phát hiện xung đột với ứng dụng khác |
| Chụp cuộn (chọn vùng rồi cuộn, ghép khung, giữ thanh dính một lần) | ✅ Đã kiểm (e2e với nguồn chụp giả lập) | Chưa kiểm | ❌ | Có mã (getDisplayMedia qua desktopCapturer); chưa kiểm trên máy thật |
| Dán ảnh / kéo thả / chọn tệp | ✅ Đã kiểm (dán) | Chưa kiểm | Chưa kiểm | — |
| Camera scan → PDF, phát hiện mép + nắn phối cảnh | ✅ Đã kiểm (ảnh giấy nghiêng → phát hiện 4 góc → PDF); camera thật chưa kiểm | Chưa kiểm | Chưa kiểm | — |
| OCR Việt + Anh (tesseract.js, offline) | ✅ Đã kiểm (nhận "Lịch khai giảng…") | Chưa kiểm | Chưa kiểm | — |
| Ghi âm + transcript | Có mã (MediaRecorder; Web Speech nếu có) | Chưa kiểm | Chưa kiểm | — |
| Cùng sửa từng ký tự (CRDT) | ✅ Đã kiểm (2 tab, gõ đồng thời hội tụ) | Chưa kiểm | Chưa kiểm | — |
| Thông báo đẩy (Web Push) / thông báo hệ điều hành | Có mã + service worker; máy chủ đã kiểm (VAPID, mã hóa aes128gcm); đẩy thật qua dịch vụ trình duyệt chưa kiểm (cần mạng tới FCM/Mozilla) | Chưa kiểm | Chưa kiểm (iOS cần cài PWA) | Thông báo hệ điều hành khi chạy nền |
| Mã hóa dữ liệu trên máy + 2FA khi mở khóa | ✅ Đã kiểm (IndexedDB không còn chữ rõ, mở cần PIN + TOTP) | Chưa kiểm | Chưa kiểm | Dùng chung mã web |
| Bộ gõ tiếng Việt (IME) | ✅ Đã kiểm bằng composition thật của Chromium (CDP) | Chưa kiểm | Chưa kiểm | — |
| Đồng bộ HTTP | ✅ Đã kiểm (vitest, 2 thiết bị qua HTTP) | — | — | — |
| Linux Wayland/X11 | Chụp qua portal của trình duyệt; chưa kiểm | | | |

## Bộ cài desktop (AC18)

| Hệ | Bộ cài | Cài sạch | Nâng cấp giữ dữ liệu | Gỡ cài | Ghi chú |
|---|---|---|---|---|---|
| Linux (Debian/Ubuntu) | `.deb`, `.AppImage` | ✅ `apt-get install ./…deb` (kéo phụ thuộc libnotify4, xdg-utils, libsecret) | ✅ 0.1.0 → 0.1.1 | ✅ xóa ứng dụng, giữ dữ liệu người dùng | `desktop/test-install.cjs` |
| macOS | `.dmg` (cấu hình có sẵn, khai báo quyền Ghi màn hình) | Chưa kiểm | Chưa kiểm | Chưa kiểm | Cần máy Mac để build và ký |
| Windows | NSIS (cho chọn thư mục cài, không xóa dữ liệu khi gỡ) | Chưa kiểm | Chưa kiểm | Chưa kiểm | Cần máy Windows/runner |

Chọn thư mục dữ liệu mới: chỉ nhận thư mục trống hoặc thư mục dữ liệu TAKI ONE NOTE cũ, từ chối thư mục có tệp khác để không ghi đè.
