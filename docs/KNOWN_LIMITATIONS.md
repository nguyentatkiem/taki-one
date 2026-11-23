# Giới hạn đã biết của TAKI WORKSPACE 1.0 (bản demo)

Bản này chạy được đủ 40 màn trên dữ liệu minh hoạ, API thật, quyền kiểm tra ở máy chủ, 165 test tự động. Các mục dưới đây là phần CHƯA có hoặc chỉ ở mức minh hoạ; cần xử lý trước khi thí điểm với người dùng thật.

## Hạ tầng

1. **Thời gian thực trong một tiến trình**: SSE dùng bộ phát sự kiện trong bộ nhớ của API. Chạy nhiều tiến trình/máy chủ API cần Postgres LISTEN/NOTIFY hoặc hàng đợi sự kiện dùng chung.
2. **Kho tệp là thư mục cục bộ** (`.data/objects`): chưa có adapter object storage (S3 tương thích) và mã hoá khi lưu. Tuỳ chọn "ảnh tối ưu dung lượng" mới ghi nhận lựa chọn, chưa nén ảnh.
3. **Kiểm tra an toàn tệp là quy tắc demo** (đuôi thực thi, tài liệu có macro, mẫu EICAR). Production cần dịch vụ quét mã độc thật. Tệp minh hoạ được sinh khi mở (PDF chữ không dấu, ảnh SVG); tin thoại/video mẫu không có dữ liệu âm thanh/hình thật.
4. **Tìm kiếm dùng so khớp chuỗi đã bỏ dấu** (LIKE), chưa có chỉ mục toàn văn. Đủ cho dữ liệu demo; chỉ tiêu p95 < 2 giây ở quy mô thật cần chỉ mục tìm kiếm riêng và đo tải.
5. **Chỉ tiêu kỹ thuật mục 17 chưa đo** (500 tài khoản, 100 người đồng thời, p95 tin nhắn < 1 giây, khả dụng 99,9%).
6. **Sao lưu và kiểm thử khôi phục là bản mô phỏng**: chép dữ liệu doanh nghiệp vào PGlite trong bộ nhớ, so số dòng, vai trò, RLS và đo RPO/RTO. Production cần sao lưu thật (pg_dump/PITR) và diễn tập định kỳ.

## Đăng nhập và tích hợp

7. **Mật khẩu chung và mã MFA cố định chỉ ở chế độ demo.** Chưa có SSO/MFA của nhà cung cấp; phục hồi mật khẩu không gửi email. Chế độ live tắt đăng nhập email cho tới khi tích hợp SSO.
8. **Tích hợp Microsoft 365, Google Workspace, Jira, HRM chưa kết nối**: nút Kết nối trả "chưa hỗ trợ" kèm giải thích, chỉ chuyển trạng thái "đang đánh giá". Đồng bộ lịch ngoài chưa làm.
9. **Liên kết chia sẻ ra ngoài** tắt mặc định; nếu bật, chưa có trang công khai `/share/:token` để người ngoài mở.
10. **Kênh thông báo push/email**: tuỳ chọn được lưu và tôn trọng giờ yên lặng, nhưng mới gửi trong ứng dụng.

## Họp và AI

11. **Phòng họp chưa có hạ tầng media (SFU)**: camera, micro, chia sẻ màn hình chạy trên máy của chính mình; người khác hiển thị ô ảnh đại diện kèm trạng thái mic/cam theo thời gian thực. Bật ghi hình có thông báo và đồng ý, nhưng chưa ghi lại âm thanh/hình.
12. **Chưa có dịch vụ bóc băng**: chỉ cuộc họp mẫu 23/11 có transcript để AI lập biên bản. Họp lặp lại chỉ được trải trên lịch, chưa tách từng buổi.
13. **AI là bộ quy tắc tất định** (không gọi mô hình ngôn ngữ): tóm tắt, trích việc, trả lời từ tài liệu, biên bản đều có nguồn và cờ chỉ dẫn lừa AI, nhưng chất lượng ngôn ngữ hạn chế. Chi phí là ước tính để minh hoạ hạn mức. Bật nhà cung cấp thật cần chính sách gửi dữ liệu đã giảm và bộ đánh giá.
14. **Quy tắc tự động**: chạy được quy tắc "#todo" (tạo việc nháp) và nhắc việc quá hạn 24 giờ; các loại tóm tắt chưa đọc, biên bản tự động, báo cáo theo lịch chưa chạy nên không bật được. "Chạy ngay" chỉ có cho tác tử báo cáo tuần. Hạn mức riêng từng tác tử đã chặn khi vượt; hạn mức chung theo tháng cũng chặn.
15. **Truy cập điều tra** chỉ cấp theo từng hội thoại cụ thể, chưa có phạm vi "toàn bộ tin của một người".

## Sản phẩm

16. **Bản điện thoại là web responsive** (390px), chưa có ứng dụng iOS/Android; chụp ảnh dùng camera qua trình duyệt.
17. **Tài liệu văn phòng** (docx/xlsx) chưa có trình xem; chỉ xem nội dung trích (tài liệu mẫu) hoặc tải có kiểm soát.
18. **Không có mã hoá đầu cuối** (đúng đặc tả mục 13: mã hoá khi truyền và lưu, kiểm soát truy cập máy chủ để tìm kiếm và AI hoạt động).

## Cần anh Kiểm chốt

- Tên doanh nghiệp minh hoạ đang để "TAKI Academy (dữ liệu minh hoạ)" thay cho "Công ty Cổ phần TAKI Việt Nam" trong ảnh, vì cấu trúc pháp nhân TAKI chưa chốt.
- Bộ giá trị văn hoá dùng cho Ghi nhận đồng nghiệp đang là giả định ("Tỉnh trước, tiền sau", "Chủ động", "Hợp tác", "Tận tâm với học viên", "Học hỏi mỗi ngày").
- Bài ghi nhận đồng nghiệp đang hiện toàn công ty mà không cần quyền đăng bài toàn công ty.
- Cửa sổ sửa/thu hồi tin nhắn 15 phút, dung lượng tệp 250 MB, giới hạn @all 2 lần/giờ là tham số đề xuất của đặc tả, chưa đo với người dùng thật.
