# Runbook vận hành TAKI ADS AI OS

## 1. Môi trường

| Môi trường | Database | Worker | Adapter |
|---|---|---|---|
| Demo (mặc định) | PGlite nhúng `.data/pglite` | nhúng trong API | demo, không gọi mạng |
| Staging / production | PostgreSQL 15+ (`DATABASE_URL`) | `apps/worker-sync`, `apps/worker-actions` | live chỉ khi `APP_MODE=live` và cờ từng nền tảng bật, sau nghiệm thu |

Mỗi môi trường có credential riêng. `SESSION_SECRET` và `SIGNED_URL_SECRET` sinh bằng `openssl rand -hex 32`, xoay vòng định kỳ. Không ghi secret vào repo; `.env.example` chỉ có tên biến.

## 2. Khởi động với PostgreSQL thật

```bash
docker compose -f infra/docker-compose.yml up -d
```

```bash
export DATABASE_URL=postgres://taki:taki@127.0.0.1:5442/taki_ads
```

API tự chạy migration bằng quyền owner rồi hạ về role `taki_app`. Production nên dùng hai user: owner chạy migration, login role thuộc `taki_app` cho ứng dụng.

```bash
pnpm --filter @taki/api start
```

```bash
pnpm --filter @taki/worker-sync start
```

```bash
pnpm --filter @taki/worker-actions start
```

Có thể chạy nhiều worker-actions song song: job claim bằng SKIP LOCKED, mỗi thao tác có lease và fencing token.

## 3. Theo dõi

- `GET /api/v1/health`: trạng thái API, chế độ, loại DB.
- Màn `/operations`: hàng đợi lệnh, thao tác UNKNOWN/RECONCILING/MANUAL_REVIEW, trạng thái dừng khẩn cấp.
- Màn `/data-quality`: độ mới, đầy đủ, trùng lặp, đối soát từng nguồn và quyết định bị chặn.
- Bảng `jobs` (state `dead` là job hết lượt thử), `budget_reservations` state `held` quá `lease_until` (cần đối soát), `action_operations` state `UNKNOWN` lâu.

## 4. Sự cố thường gặp

**Lệnh timeout sau khi gửi:** thao tác chuyển `UNKNOWN`, worker tự đối soát bằng cách đọc trạng thái nền tảng; khớp thì `VERIFIED`, quá số lần thì `MANUAL_REVIEW`. Không gửi lại lệnh mù. Người trực kiểm tra trên nền tảng rồi xử lý ở `/operations`.

**Dừng khẩn cấp:** `/operations` → "Dừng tự động" đặt cờ và tăng generation; lệnh tự động đã xếp hàng không được gửi thêm, lệnh đã gửi vẫn được theo dõi. "Tạm dừng quảng cáo" là workflow riêng, phải chọn phạm vi tường minh. Mở lại cần quyền `emergency.resume` và kiểm tra dữ liệu, chính sách.

**Token nền tảng hết hạn:** tài khoản chuyển `expired`, capability `requires_access`, đề xuất phụ thuộc bị chặn. Quản trị viên uỷ quyền lại ở `/connections/new`.

**Nguồn dữ liệu trễ:** chỉ chặn quyết định phụ thuộc nguồn đó. Chạy lại phạm vi thiếu ở `/data-quality`.

## 5. Sao lưu và khôi phục

- PostgreSQL: backup hằng ngày + point-in-time recovery nếu hạ tầng hỗ trợ. Mục tiêu RPO 15 phút, RTO 4 giờ phải được diễn tập trước khi cam kết.
- Sau khôi phục: đối soát `outbox_events` chưa publish, `action_operations` ở QUEUED/SUBMITTED/UNKNOWN với trạng thái thật trên nền tảng, `budget_reservations` đang held.
- Demo PGlite: sao chép thư mục `.data/pglite` khi API dừng; `pnpm db:reset` để nạp lại dữ liệu minh hoạ.

## 6. Trước khi dùng tiền thật (cổng nghiệm thu)

1. Người phụ trách xác nhận capability matrix, API version đã test, quyền được cấp, giới hạn operations.
2. Xác nhận nguồn chuyển đổi, attribution basis, mô hình phân bổ.
3. Xác nhận chính sách tự động, trần chi, người duyệt, người trực sự cố.
4. Chạy shadow rồi canary trên tài khoản được giao, theo dõi đối soát.
5. Liệt kê rõ chức năng chưa hỗ trợ; không ghi hoàn thành bằng mock.
