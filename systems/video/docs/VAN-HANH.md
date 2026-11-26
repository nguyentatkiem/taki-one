# Hướng dẫn vận hành TAKI VIDEO AGENT

## 1. Cài đặt lần đầu (máy Mac)
Yêu cầu: Node 22 trở lên, pnpm 10, Docker (colima), ffmpeg và ffprobe (cho dựng video tại máy).

```bash
cd ~/projects/taki-video-agent
pnpm install
cp .env.example .env        # rồi điền DB_PASSWORD, DATABASE_URL, APP_SECRET, DEV_OWNER_PASSWORD
colima start                # nếu Docker đang tắt
pnpm db:up                  # Postgres 17 ở cổng 5495
pnpm db:migrate             # chạy migration trên database sạch
pnpm db:seed                # workspace thật "TAKI" + workspace "TAKI (Demo)"
pnpm dev                    # API 8995 + worker + web 3995
```

Mở http://127.0.0.1:3995 và đăng nhập bằng `DEV_OWNER_EMAIL` / `DEV_OWNER_PASSWORD` trong `.env`.
Người dùng demo (Quản lý, Vận hành, Người duyệt, Người xem) có email trong `fixtures/demo/ids.ts`, dùng chung mật khẩu dev để thử phân quyền. Chỉ dùng ở máy phát triển.

## 2. Môi trường
| Biến | Ý nghĩa |
|---|---|
| `APP_ENV` | development, staging hoặc production. Mock adapter chỉ chạy ở workspace demo hoặc `APP_ENV=test` |
| `DATABASE_URL` | Postgres; mỗi môi trường một database riêng, dữ liệu demo không dùng credential production |
| `APP_SECRET` | ký cookie phiên và URL media có thời hạn |
| `STORAGE_DIR` | nơi lưu media (thay được bằng object storage) |
| `UPLOAD_MAX_MB` | giới hạn tải lên kiểm ở server |
| `LLM_PROVIDER` | `none` hoặc `claude_cli` (dùng gói Claude đã đăng nhập trên máy, không cần API key) |
| `TIKTOK_CLIENT_KEY`, `META_APP_ID`... | để trống = chưa kết nối; adapter nền tảng vẫn ở trạng thái chưa xác minh |

## 3. Tiến trình
- **API** (`apps/api`): chỉ nhận lệnh, kiểm quyền, tạo job. Không chạy việc dài.
- **Worker** (`apps/worker`): nhận job bằng lease, gửi heartbeat 20 giây một lần. Worker chết thì lease hết hạn và job được đưa lại hàng đợi (ticker `lease-recovery` 15 giây). Khởi động lại worker không mất nhiệm vụ.
- Có thể chạy nhiều worker song song: job nhận bằng `FOR UPDATE SKIP LOCKED`, run khoá bằng advisory lock, bản đăng khoá theo dòng và idempotency key nên không gửi trùng.

## 4. Dừng khẩn
Cài đặt → Vận hành → **Dừng khẩn toàn hệ thống** (chủ sở hữu). Khi bật:
- chặn mọi xuất bản và lịch chạy mới, chặn bước trả phí;
- bước đang chạy được kết thúc, không tạo bước mới;
- không giả định video đã đăng ngoài nền tảng đã được gỡ.
Tắt dừng khẩn ở cùng màn hình; mọi lần bật/tắt ghi nhật ký audit.

Dừng một agent: Quản lý agent → Tạm dừng (không nhận việc mới) hoặc Dừng (yêu cầu huỷ các run đang chạy; nhà cung cấp không huỷ được thì run ở `cancel_requested` và mọi bước tiếp theo bị chặn).

## 5. Sao lưu và khôi phục
```bash
bash scripts/backup.sh                                  # pg_dump + nén media vào storage/backups (giữ 14 bản)
bash scripts/restore.sh storage/backups/tva-<thời điểm>.dump               # khôi phục thử vào tva_restore_check
bash scripts/restore.sh storage/backups/tva-<thời điểm>.dump --into-main   # ghi đè database chính (dừng API, worker trước)
```
Đặt lịch sao lưu hằng ngày (ví dụ launchd hoặc cron `0 2 * * *`). Thử khôi phục định kỳ vào `tva_restore_check` trước khi nghiệm thu production.

## 6. Dữ liệu demo
- Workspace "TAKI (Demo)": mọi bản ghi `is_demo = true`, giao diện có nhãn Demo. Không phải số liệu thật, không phải tài khoản đã kết nối.
- Dựng lại demo: `pnpm db:seed:reset-demo` (xoá workspace demo rồi seed lại; không đụng workspace thật).

## 7. Kiểm thử
```bash
pnpm test          # vitest: unit + ca nghiệm thu AT01 đến AT14, mỗi file một database riêng tva_test_*
pnpm typecheck
```

## 8. Sự cố thường gặp
| Hiện tượng | Xử lý |
|---|---|
| API báo không kết nối database | `colima start` rồi `pnpm db:up`; Colima chết sau khi máy ngủ thì `colima stop --force && colima start` |
| Kết nối báo "Cần kết nối lại" | token hết hạn hoặc bị thu hồi: Cài đặt → Kết nối → Kiểm tra lại; lịch đăng dùng kết nối đó chuyển "Bị chặn" kèm lý do |
| Bản đăng ở "Chưa rõ, cần đối soát" | không gửi lại ngay; bấm Đối soát để hỏi nền tảng theo idempotency key; chỉ khi nền tảng xác nhận không có bài mới lên lịch lại |
| Bước ở "Lỗi: timeout_unknown" | nhà cung cấp có thể đã tạo media; khoản dự trù được giữ để đối soát; kiểm tra theo provider request id trước khi thử lại |
| Vượt ngân sách | bước trả phí bị từ chối, không gọi nhà cung cấp; tăng ngân sách ở Cài đặt → Ngân sách hoặc chờ kỳ mới |
