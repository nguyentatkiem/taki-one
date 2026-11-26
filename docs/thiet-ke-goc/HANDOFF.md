# Bàn giao v0.2 — 25/11/2026

## Deliverables

- Repo `taki-enterprise-os`: mã nguồn shell, gateway, tests, schema và tài liệu.
- `dist/index.html`: bản giao diện độc lập có 6 màn hình, mở trực tiếp không cần server.
- Concept thiết kế ảnh được tạo riêng trong hội thoại. Ảnh là định hướng thẩm mỹ, không chứng minh kết nối hệ thống.

## Những việc đã hoàn thành

Đã kiểm tra quyền của 9 repo, ghi lại 404; dựng dashboard TAKI ONE và các màn hình ứng dụng/phê duyệt/báo cáo/kết nối/cài đặt; viết server và hợp đồng adapter; kiểm thử logic nền. Repo nguồn của 9 ứng dụng không bị sửa.

## Validation

- Kiểm tra cú pháp JavaScript bằng Node.
- 20 kiểm thử server/gateway pass tại lần kiểm tra cuối bằng `npm test`.
- Kiểm thử server gọi handler HTTP trực tiếp với request/response giả lập. Không mở socket nên không chứng minh TLS, network hoặc reverse proxy hoạt động.
- Đã build HTML độc lập. Kiểm tra cú pháp đoạn JavaScript đóng gói.
- Chưa chạy thử browser/end-to-end: server mở cổng bị EPERM; công cụ trình duyệt từ chối `file://` bởi URL policy. Không có kết quả kiểm chứng responsive/visual thực tế.
- Chưa thử mạng tới adapter thật; chưa đọc được code 9 repo; chưa có staging/production deployment.

## Các việc còn chặn

1. Cấp quyền kết nối GitHub cho đúng 9 repo hoặc cung cấp URL mới nếu đã đổi owner/name.
2. Cấp phiên GitHub CLI đúng tài khoản, hoặc một phương thức push được cho phép, để tạo/push repo tổng private.
3. Sau audit, xác định base URLs và hợp đồng thật, auth/tenant/roles rồi viết adapter.
4. Chạy trình duyệt thực tế, kiểm thử 375/768/1440 px, keyboard navigation và log-in/out trước bàn giao production.
5. Thay single-admin demo auth bằng IAM phù hợp nếu triển khai nhiều nhân viên; thêm database, audit, backups và monitoring.

## Checklist nghiệm thu sau khi hết chặn

- Mỗi repository có commit SHA, dependency inventory, auth và schema đã review.
- Không ghép số liệu mẫu vào bất kỳ báo cáo live nào.
- Token/tenant sai bị từ chối ở cả adapter và gateway.
- Các thao tác ghi có idempotency và quyền riêng.
- Giao diện chạy trên desktop/mobile, không tràn chữ hoặc cuộn ngang ngoài bảng dữ liệu.
- GitHub remote private có đúng commit đã kiểm tra, không chứa .env, .data, .audit.
- Người dùng được cấp quyền đúng vai trò; quy trình thu hồi quyền và sao lưu đã kiểm thử.

## Cập nhật thiết kế v0.2

- Gradient xanh–cyan, sidebar navy, hero điều hành mới và icon lớn.
- Nút chính 52 px, chữ 16 px; nút thông thường 48 px; điều hướng 52 px.
- Thẻ ứng dụng có vùng CTA lớn, KPI nổi bật, tăng độ tương phản chữ.
- Giữ chức năng tìm kiếm, lọc, phê duyệt minh họa, xuất báo cáo và chế độ dữ liệu thật.
- Đã kiểm tra cú pháp JS và build lại HTML. Không chạy lại test backend vì không thay đổi backend. Các giới hạn kiểm thử trình duyệt đã ghi ở trên vẫn áp dụng.
