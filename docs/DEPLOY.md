# Đưa TAKI ONE lên máy chủ (cho cả đội dùng từ xa)

Hiện TAKI ONE chạy trên máy Mac của Sếp, chỉ mở được ở 127.0.0.1. Phần này là danh sách việc khi Sếp chốt máy chủ.

## Cần Sếp chốt
1. Máy chủ: VPS Linux (tối thiểu 4 vCPU, 8 GB RAM, 80 GB SSD cho 9 hệ + Postgres) hoặc máy chủ tại văn phòng.
2. Tên miền: ví dụ `one.taki.vn` (TAKI ONE) và một tên miền con cho mỗi hệ, hoặc chung một tên miền chia đường dẫn.
3. Ai được truy cập: chỉ mạng văn phòng/VPN, hay mở Internet có xác thực 2 lớp.

## Các bước
1. Cài Node 22+, pnpm, Docker; `git clone` repo `nguyentatkiem/taki-one` (private).
2. `npm run setup` để tạo `.env` mới (mật khẩu quản trị mới, khác máy Mac). Thêm vào `.env`:
   - `TAKI_ONE_DEMO_LOGIN=0` (tắt đăng nhập một chạm)
   - `TAKI_ONE_SECURE_COOKIE=1` (cookie chỉ gửi qua HTTPS)
   - `TAKI_ONE_ORIGIN=https://one.taki.vn` (cho phép nhúng 9 hệ), rồi `node scripts/up.mjs --rebuild`
   - `CLAUDE_CODE_OAUTH_TOKEN` (trợ lý AI) bằng `zsh scripts/ai-token.sh`, hoặc `ANTHROPIC_API_KEY` nếu dùng API
   - `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` (bản tin, cảnh báo)
3. Proxy HTTPS (Caddy tự cấp chứng chỉ): TAKI ONE `:4100` và web của 9 hệ, giữ API của 9 hệ chỉ nghe 127.0.0.1.
4. Bật xác thực 2 lớp cho mọi tài khoản quản trị (trang Tài khoản của tôi).
5. Tự chạy: dùng systemd thay LaunchAgent (`scripts/up.mjs` chạy định kỳ 2 phút; `scripts/backup.mjs` lúc 02:00), sao lưu đẩy thêm ra nơi khác (Google Drive qua rclone đã có remote `taki-edit`).
6. Chuyển dữ liệu: tắt hệ trên Mac (`npm run down`), chép `systems/<hệ>/.data`, `.data` và bản `video.pgdump` mới nhất sang máy chủ.

## Giới hạn hiện tại cần biết
- Các hệ dùng PGlite (cơ sở dữ liệu nhúng). Dùng thật nhiều người nên chuyển sang Postgres (mỗi hệ đã có đường chạy Postgres theo tài liệu riêng của hệ).
- Phiên TAKI ONE lưu file `.data/sessions.json` (băm), đủ cho một máy chủ; chạy nhiều máy chủ cần kho phiên dùng chung.
