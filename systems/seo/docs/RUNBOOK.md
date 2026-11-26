# Runbook vận hành

Áp dụng cho pilot. Các đích RPO 24 giờ, RTO 4 giờ là mục tiêu thiết kế; chưa được đo cho tới khi chạy restore drill trên staging.

## 1. Khởi động

Demo (PGlite + worker nhúng):

```bash
pnpm dev
```

Postgres thật: chạy API và 3 worker riêng, cùng `DATABASE_URL`, `APP_MODE`, `SESSION_SECRET`, `SIGNED_URL_SECRET`.

```bash
pnpm dev:api
```

```bash
pnpm worker:sync
```

```bash
pnpm worker:crawl
```

```bash
pnpm worker:publish
```

Kiểm tra sức khoẻ: `GET /api/v1/health` trả mode, loại DB, giờ hệ thống, provider AI.

## 2. Sao lưu

Postgres thật: `pg_dump` định kỳ tối thiểu mỗi 24 giờ, giữ theo chính sách lưu trữ đã duyệt. Sao lưu cả thư mục object storage (`OBJECT_STORE_DIR`). Không sao lưu `.env`; secret nằm ở secret manager.

```bash
pg_dump --format=custom --file=taki_seo_$(date +%Y%m%d).dump "$DATABASE_URL"
```

PGlite demo: dừng API rồi sao chép thư mục `.data/pglite`.

## 3. Khôi phục và diễn tập

```bash
pg_restore --clean --if-exists --dbname="$DATABASE_URL" taki_seo_YYYYMMDD.dump
```

Sau khi khôi phục:
1. Khởi động API ở `APP_MODE` hiện hành nhưng dừng tự động hoá toàn tenant trước (Vận hành → Dừng khẩn cấp) để không ghi remote khi dữ liệu còn đang kiểm.
2. Đối soát lệnh `unknown`/`reconciling`/`executing`: scheduler tự chuyển lệnh `executing` hết lease sang `unknown` và xếp job đối soát. Kiểm tra màn Xuất bản cho tới khi không còn lệnh chưa rõ.
3. So khớp `cms_resources` với CMS: lệnh đối soát theo marker + hash, không gửi lại mù.
4. Mở lại tự động hoá có lý do (audit).
5. Ghi kết quả diễn tập: thời gian khôi phục thực tế, dữ liệu mất (nếu có).

## 4. Lệnh xuất bản chưa rõ kết quả (P11)

Triệu chứng: cảnh báo "Lệnh xuất bản chưa rõ kết quả". Không bấm thực thi lại (API trả `REMOTE_UNKNOWN`). Mở `/publishing/<changeset>` → "Đối soát ngay". Kết quả:
- Thấy bài có marker + hash khớp → `succeeded` → xác minh → `published_verified`.
- Chắc chắn chưa tạo và adapter cho phép retry an toàn → gửi lại cùng lệnh logic (cùng idempotency key).
- Có nhiều bài cùng marker, hash khác, hoặc không đọc được remote → `manual_review`: người có quyền xử lý trên CMS rồi ghi nhận.

## 5. Bản CMS bị sửa ngoài hệ thống

Preflight báo `REMOTE_VERSION_CHANGED`. Đọc lại bản remote, gộp vào bản nháp mới, chạy lại duyệt. Không ghi đè.

## 6. Sự cố credential

Thu hồi kết nối ở màn Kết nối (vô hiệu kế hoạch ghi phụ thuộc), dừng tự động hoá phạm vi liên quan, xoay secret ở secret manager, cấp quyền lại. Bằng chứng giữ nguyên ở dạng đã redact.

## 7. Dữ liệu nguồn trễ hoặc lỗi

- `needs_reauth`: cấp quyền lại; snapshot cũ đã gắn stale.
- `rate_limited`: hệ thống backoff theo Retry-After, giữ checkpoint; không đổi tài khoản để né quota.
- `quarantined` (schema drift): cập nhật mapping metric, chạy lại partition; không dùng partition bị cách ly cho quyết định.

## 8. Dead letter

Màn Vận hành → Dead letters: chạy replay dry-run trước, chỉ replay ghi khi dry-run sạch và có quyền.
