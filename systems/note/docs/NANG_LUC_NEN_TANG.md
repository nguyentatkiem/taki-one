# Ma trận năng lực theo nền tảng

Trạng thái ghi đúng những gì đã kiểm trong môi trường hiện tại (Linux container, Chromium headless qua Playwright). "Chưa kiểm" = có mã nhưng chưa chạy trên thiết bị/runner tương ứng.

| Năng lực | Web (Chromium desktop) | Web (Firefox/Safari) | Mobile web (iOS/Android) | Desktop shell (macOS/Windows/Linux) |
|---|---|---|---|---|
| Soạn thảo, Freeform, Mind Map, CSDL, tìm kiếm | ✅ Đã kiểm (e2e) | Chưa kiểm | Chưa kiểm (bố cục responsive có sẵn) | ❌ Chưa đóng gói |
| Lưu offline (IndexedDB, thực thể + hàng đợi cùng giao dịch) | ✅ Đã kiểm (tải lại giữ dữ liệu) | Chưa kiểm | Chưa kiểm | — |
| Chụp vùng/cửa sổ/màn hình (`getDisplayMedia`) | Có mã; cần người dùng cấp quyền nên chưa tự động hóa | Chưa kiểm | ❌ Trình duyệt mobile không hỗ trợ | ❌ |
| Phím tắt chụp toàn cục | ❌ Chỉ khi tab đang mở (giới hạn trình duyệt) | ❌ | ❌ | ❌ Cần shell desktop |
| Chụp cuộn | ❌ Cờ năng lực tắt | ❌ | ❌ | ❌ |
| Dán ảnh / kéo thả / chọn tệp | ✅ Đã kiểm (dán) | Chưa kiểm | Chưa kiểm | — |
| Camera scan → PDF | Có mã (chọn ảnh); camera thật chưa kiểm | Chưa kiểm | Chưa kiểm | — |
| OCR Việt + Anh (tesseract.js, offline) | ✅ Đã kiểm (nhận "Lịch khai giảng…") | Chưa kiểm | Chưa kiểm | — |
| Ghi âm + transcript | Có mã (MediaRecorder; Web Speech nếu có) | Chưa kiểm | Chưa kiểm | — |
| Đồng bộ HTTP | ✅ Đã kiểm (vitest, 2 thiết bị qua HTTP) | — | — | — |
| Linux Wayland/X11 | Chụp qua portal của trình duyệt; chưa kiểm | | | |

Đóng gói Tauri/Electron, cài đặt sạch, nâng cấp giữ dữ liệu, gỡ cài (F17, AC18) **chưa làm**: repo này hiện chỉ có bản web + dịch vụ đồng bộ.
