# Runbook vận hành TAKI PEOPLE OS

Áp dụng cho bản pilot. Mọi thao tác ghi audit. Không có bước nào "xoá cho xong": dữ liệu gốc (log công, sổ phép, dòng tính lương, quan sát ngân hàng, audit) là append-only.

## Khởi động và kiểm tra nhanh
```bash
pnpm dev
```
```bash
curl -s http://127.0.0.1:3791/api/v1/health
```
```bash
pnpm smoke
```
Postgres thật: đặt `DATABASE_URL`, chạy API và worker riêng (`pnpm worker`). Migration chạy tự động khi API khởi động (role owner), runtime hạ về `taki_app`.

## Máy chấm công mất kết nối (P01)
1. Màn Tổng quan chấm công hiển thị thiết bị offline + dữ liệu một phần; không đổi người chưa có log thành vắng.
2. IT kiểm tra heartbeat, giờ thiết bị, mapping mã nhân viên.
3. Khi có lại kết nối: chạy đồng bộ lại từ checkpoint có khoảng chồng (màn S11 "Đồng bộ thiết bị"); event trùng tự bỏ theo khoá nguồn.
4. Kỳ còn mở: tính lại ngày bị ảnh hưởng. Kỳ đã khoá: chỉ tạo điều chỉnh đề xuất (time_adjustments), không sửa snapshot.
5. Kết thúc khi số event, watermark và mẫu kiểm tra khớp.

## Lệch giờ thiết bị
Giữ raw timestamp. Lập mô hình hiệu chỉnh có version + bằng chứng (so sánh với thiết bị chuẩn), người có quyền duyệt; chỉ áp cho tính toán từ ngày hiệu lực.

## Hàng đợi tồn đọng / job lỗi
- Xem trạng thái ở màn Quản trị (hàng đợi, outbox chưa phát, dead letter).
- Job hết lease được worker khác nhận lại; fence token chặn worker cũ ghi kết quả.
- Dead letter: đọc lỗi đã che, sửa nguyên nhân, tạo lại job bằng thao tác nghiệp vụ (không sửa trực tiếp bảng jobs).

## Xung đột bảng lương / tính lại
- Dữ liệu đầu vào đổi sau khi tính → tính lại tạo phiên bản/hash mới, approval cũ tự mất hiệu lực.
- Không sửa kỳ đã khoá; tạo yêu cầu điều chỉnh (delta, tham chiếu kỳ gốc) và gắn vào kỳ sau.

## Đổi tài khoản nhận lương sau khi duyệt (P06)
1. Khoá xuất/gửi lô có người liên quan.
2. Xác minh yêu cầu bằng kênh độc lập + step-up; tạo beneficiary version mới.
3. Approval mới cho dòng chi; tệp cũ đánh dấu superseded; nếu đã gửi thì đối soát trước.
4. Hoàn tất khi không còn hai lệnh chi đang hiệu lực cho cùng một nghĩa vụ.

## Ngân hàng trả kết quả chưa rõ (P07)
Trạng thái unknown: KHÔNG gửi lại. Nhập sao kê/kiểm tra trạng thái theo mã tham chiếu; khớp chính xác thì settle một lần; mơ hồ thì needs_review; xác nhận failed mới tạo lần chi mới liên kết; vẫn unknown thì escalate có người phụ trách và hạn.

## Cấp quyền nhầm
1. Thu hồi membership/vai trò (có hiệu lực ngay ở request tiếp theo vì membership đọc lại mỗi request).
2. Thu hồi phiên đang mở của người đó (sessions.revoked_at).
3. Tra audit theo actor và khoảng thời gian; lập danh sách dữ liệu đã xem/xuất; quy trình xử lý sự cố dữ liệu cá nhân theo quy chế.

## Lộ tệp xuất
Tệp xuất có hạn và URL ký ngắn hạn; thu hồi signed URL, đánh dấu file hết hạn, kiểm tra audit tải về, thông báo theo quy trình bảo vệ dữ liệu.

## Freeze AI / tự động hoá
Freeze (màn AI Agent hoặc Quản trị) chặn job/action mới của agent; không xoá giao dịch đã ghi, không hồi tố chuyển tiền; side effect đã gửi phải đối soát. Unfreeze cần kiểm tra backlog và quyền hiện tại, ghi lý do.

## Sao lưu và khôi phục
- PGlite demo: sao chép thư mục `.data/pglite` khi API dừng. `pnpm db:reset` chỉ dùng cho demo (từ chối khi có DATABASE_URL).
- Postgres: `pg_dump`/PITR theo hạ tầng; diễn tập khôi phục định kỳ, đối chiếu toàn vẹn snapshot công, sổ phép, chi trả (màn Quản trị có job diễn tập kiểm tra số dòng + hash theo tenant và ghi RPO/RTO đo được).
- Mục tiêu thiết kế RPO ≤ 1 giờ, RTO ≤ 4 giờ CHƯA được đo trên hạ tầng thật.

## Rollback ứng dụng
Triển khai theo phiên bản; migration chỉ thêm (không xoá cột đang dùng). Rollback code về phiên bản trước vẫn đọc được schema mới. Không rollback dữ liệu nghiệp vụ bằng cách xoá: dùng điều chỉnh có audit.
