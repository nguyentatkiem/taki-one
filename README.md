# TAKI VIDEO AGENT

Hệ thống điều hành video AI dùng chung cho các agent video TikTok và Facebook: radar đối thủ → cơ hội viral → skill và phong cách có phiên bản → agent → xưởng sản xuất → duyệt theo phiên bản → lịch đăng → đo lường và học cải tiến.

Triển khai theo đặc tả "Hệ thống điều hành video AI" phiên bản đề xuất 1.0 (16/11/2026) của Nguyễn Tất Kiểm, TAKI (`docs/DAC-TA.txt`) và bộ 24 ảnh mẫu S01–S24 (`docs/mau/`).

> Đây là repo chạy được ở máy phát triển, chưa phải bản production. Các kết nối TikTok, Facebook chưa được xác minh; xem mục Giới hạn.

## Chạy nhanh
```bash
pnpm install
cp .env.example .env      # điền mật khẩu, khoá bí mật
pnpm db:up && pnpm db:migrate && pnpm db:seed
pnpm dev                  # API http://127.0.0.1:8995, web http://127.0.0.1:3995
pnpm test                 # kiểm thử, gồm ca nghiệm thu AT01 đến AT14
```
Chi tiết: `docs/VAN-HANH.md`.

## Cấu trúc
```
apps/web          React 19 + Vite + React Router + TanStack Query + Tailwind (24 màn S01–S24)
apps/api          Fastify + zod, REST /api/v1, phiên cookie, RBAC, audit
apps/worker       hàng đợi Postgres có lease/heartbeat, ticker đăng bài, thu thập, đo lường
packages/contracts kiểu, trạng thái, nhãn tiếng Việt, ma trận quyền
packages/domain   điểm cơ hội, máy trạng thái, kế thừa cấu hình, hash duyệt, QA, sổ chi phí, dịch vụ DB
packages/adapters hợp đồng capability, mock (demo/test), thủ công, TikTok/Facebook chưa xác minh, Claude CLI, dựng video tại máy
packages/workflows đồ thị bước có phiên bản, 5 preset agent, engine run, chụp cấu hình
packages/ui       UI kit dùng chung
database          migration SQL
fixtures          seed workspace thật + workspace Demo có nhãn
tests             vitest, mỗi file một database riêng
docs              đặc tả, ảnh mẫu, quy ước, vận hành, adapter, API, báo cáo nghiệm thu
```

## Tài liệu
- `docs/CONVENTIONS.md`: quy ước mã nguồn
- `docs/VAN-HANH.md`: cài đặt, dừng khẩn, sao lưu, khôi phục, xử lý sự cố
- `docs/ADAPTERS.md`: hợp đồng adapter và cách thêm nền tảng
- `docs/API.md`: danh sách endpoint
- `docs/NGHIEM-THU.md`: báo cáo nghiệm thu theo từng yêu cầu

## Trạng thái (23/11/2026)
- 24 màn S01–S24, 187 endpoint, 51 bảng, khoảng 32.000 dòng TypeScript và SQL.
- 130 test tự động đạt, gồm 14/14 ca nghiệm thu AT01–AT14 (`docs/NGHIEM-THU.md`).
- Pipeline thật tại máy: dựng MP4 1080x1920 có tiếng bằng ffmpeg và giọng tiếng Việt của macOS; kiểm tra chất lượng bằng ffprobe.
- Workspace "TAKI" (thật, khởi tạo sẵn) và "TAKI (Demo)" (dữ liệu mô phỏng có nhãn Demo).

## Giới hạn chính
- TikTok, Facebook chưa xác minh kết nối: chỉ đăng bằng gói thủ công rồi nhập URL. Đăng tự động mặc định tắt.
- Chưa có nhà cung cấp tạo ảnh, video AI thật; sinh kịch bản AI bật bằng `LLM_PROVIDER=claude_cli`.
- Chưa đo tải ở staging. Danh sách đầy đủ ở `docs/NGHIEM-THU.md`.
