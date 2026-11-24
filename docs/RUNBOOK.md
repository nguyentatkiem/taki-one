# Runbook vận hành TAKI Kho tri thức · DNA · SOP

Áp dụng cho bản demo (PGlite) và pilot (PostgreSQL thật). Mọi thao tác dưới đây có nút trong M31 Quyền, bảo mật và nhật ký (Admin kỹ thuật `huy@taki.demo`, cần xác thực lại) hoặc API tương ứng. Không có bước nào tự tuyên bố đạt RPO/RTO: chỉ ghi số đo được trong diễn tập.

## 1. Tắt AI retrieval khẩn cấp

Khi nghi rò rỉ qua câu trả lời AI hoặc chỉ mục sai thế hệ.

1. M31 → Runbook → "Tắt AI retrieval" (lý do bắt buộc). API: `POST /api/v1/admin/flags/ai_retrieval` `{ enabled: false, reason }`.
2. Hiệu lực ngay ở request tiếp theo: `servingChunks(purpose: answer|agent|eval)` trả `AUTOMATION_FROZEN`; tìm kiếm từ khoá vẫn chạy theo ACL.
3. Kiểm tra: hỏi AI ở M26 phải báo "AI retrieval đang tắt theo runbook".
4. Mở lại sau khi điều tra xong, ghi lý do.

## 2. Dừng connector

1. M32 → chọn kết nối → "Tạm dừng" hoặc M31 → Runbook → "Dừng connector" (`service_flags.connectors = false`).
2. Lệnh gọi ra ngoài trả `CAPABILITY_UNAVAILABLE` (đang tạm dừng), trạng thái nghiệp vụ được giữ; không mất dữ liệu đã nhận.
3. Khi chạy lại: tra cứu `external_ref` đang `unknown` trước khi tạo lại (không tạo việc trùng).

## 3. Thu hồi nguồn khẩn cấp

1. Người có grant `revoke` trên tài liệu: M09/M13 → "Thu hồi" (xem trước phạm vi ảnh hưởng: phiên bản, gói agent, đợt đọc, câu trả lời đã dẫn). API `POST /api/v1/documents/:id/revoke`.
2. Trong CÙNG transaction: ghi `revocations` (deny registry), nhật ký ngoài DB (`.data/objects/journal/<tenant>.jsonl`), chặn con trỏ hiện hành, tăng epoch quyền (cache câu trả lời theo epoch cũ vô hiệu), outbox `DocumentRevoked`.
3. Bất đồng bộ: job `maintenance:cleanup.revocation` xoá chunk, vô hiệu link tải, thu hồi bản xuất, đánh dấu gói agent bị chặn; ghi `cleanup_jobs.reconciliation.remaining_chunks`. Kiểm tra: phải bằng 0.
4. Giới hạn: không thu hồi được nội dung người dùng đã đọc, chụp hay tải ra ngoài trước đó.

## 4. Mất quyền ở nguồn (Drive/SharePoint)

Connector báo `access_state = lost|deleted` → `recordRevocation(kind: source_access_lost)` chặn phục vụ trước khi dọn chỉ mục; owner xử lý theo chính sách lưu giữ. Không giữ phục vụ bản sao vì chỉ mục chưa kịp xoá.

## 5. Yêu cầu xoá và giữ pháp lý

1. `POST /documents/:id/delete-request` (retention.manage): ẩn khỏi phục vụ ngay (thu hồi kind `delete_request`).
2. Nếu tài liệu đang có `legal_holds.active`: `bytes_state = held`, KHÔNG xoá byte; hiển thị hai trạng thái tách biệt (phục vụ: ẩn; dữ liệu: giữ pháp lý).
3. Không bị giữ: lên lịch purge; job purge liệt kê nguồn, bản dẫn xuất, chunk, cache, export và tombstone; đối soát phần chưa hoàn tất.
4. Bản sao lưu cũ vẫn chứa dữ liệu đến khi hết hạn backup theo chính sách được duyệt; khôi phục phải áp nhật ký thu hồi (mục 6).

## 6. Sao lưu và khôi phục (diễn tập)

1. M31 → "Tạo bản sao lưu" (`POST /admin/backups`): chụp bảng nghiệp vụ của tenant ra kho byte, ghi `journal_seq` tại thời điểm chụp.
2. M31 → "Diễn tập khôi phục" (`POST /admin/restore-drills`) theo thứ tự bắt buộc:
   1. Đóng traffic (`service_flags.traffic = false`; API trả `MAINTENANCE` cho mọi người trừ admin kỹ thuật).
   2. Khôi phục bảng từ bản sao lưu.
   3. Áp nhật ký thu hồi MỚI NHẤT từ kho ngoài DB (mọi thu hồi sau thời điểm backup được áp lại).
   4. Kiểm con trỏ hiện hành (mỗi tài liệu tối đa một release current; con trỏ không trỏ bản bị thu hồi).
   5. Dựng lại chỉ mục đúng thế hệ cho bản hiện hành.
   6. Mở traffic.
3. Ghi từng bước, thời gian đo được (`rto_measured_seconds`), khoảng dữ liệu mất đo được (`rpo_measured_minutes`). Doanh nghiệp tự chọn mục tiêu RPO/RTO; hệ thống không ghi "đạt" khi chưa đo.

## 7. Khởi động, nạp lại dữ liệu demo

- `pnpm dev` (web 3910, API 3911). `pnpm db:reset` xoá PGlite demo và nạp lại DEMO-K (từ chối chạy khi DATABASE_URL trỏ Postgres thật).
- Khi dừng dev server: chỉ kill PID theo cổng (`lsof -ti tcp:3910 -sTCP:LISTEN`, `lsof -ti tcp:3911 -sTCP:LISTEN`), không grep theo tên script vì nhiều dự án TAKI dùng cùng tên.
- Production: `DATABASE_URL` Postgres, `SESSION_SECRET`/`SIGNED_URL_SECRET` từ secret manager, chạy worker riêng `pnpm worker`.
