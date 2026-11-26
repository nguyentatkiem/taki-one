# Giới hạn đã biết của TAKI CRM & SALES OS 1.0 (bản demo)

Bản này chạy đủ 40 màn trên dữ liệu mô phỏng, API thật, quyền kiểm tra ở máy chủ, bộ test tự động phủ AC01-AC30. Các mục dưới đây là phần CHƯA có hoặc chỉ ở mức mô phỏng; cần xử lý trước khi đưa dữ liệu khách thật vào (đặc tả mục 18).

## Hạ tầng

1. **Thời gian thực trong một tiến trình**: SSE dùng bộ phát sự kiện trong bộ nhớ của API. Chạy nhiều tiến trình API cần Postgres LISTEN/NOTIFY hoặc hàng đợi sự kiện dùng chung.
2. **Tìm kiếm dùng so khớp chuỗi đã bỏ dấu** (LIKE trên `search_text`), chưa có chỉ mục toàn văn. Chỉ tiêu 100.000 lead, 1 triệu hoạt động, p95 dưới 2 giây (đặc tả mục 17) CHƯA đo; cần chỉ mục tìm kiếm riêng và đo tải.
3. **Sao lưu và kiểm thử khôi phục là mô phỏng**: chép dữ liệu doanh nghiệp vào bản sao, so số dòng, quyền chia sẻ, mapping hợp nhất, audit và đo RPO/RTO. Production cần sao lưu thật có mã hoá (pg_dump/PITR), tách quyền truy cập và diễn tập định kỳ.
4. **Nhập CSV chạy đồng bộ** trong một transaction (tối đa 5.000 dòng/lần theo cấu hình), chưa qua job nền; chưa có dịch vụ quét mã độc thật cho tệp (hiện chặn theo MIME, nội dung nhị phân, script và công thức nguy hiểm).
5. **Hệ thống đơn hàng mô phỏng chạy trong bộ nhớ** của tiến trình API (mất trạng thái khi khởi động lại; bản ghi liên kết trong CSDL vẫn giữ).

## Đăng nhập và kết nối

6. **Mật khẩu chung và mã MFA cố định chỉ ở chế độ demo.** Chưa có SSO/MFA của nhà cung cấp; phục hồi mật khẩu không gửi email.
7. **Kết nối Ads, tài chính, đơn hàng, nhân sự, form website, email là MÔ PHỎNG** (gắn nhãn). Workspace và Zalo OA chưa kết nối; LMS đang đánh giá (yêu cầu ghi danh dừng ở trạng thái chờ, không tự cấp quyền học). Trước khi nối thật phải khảo sát API, quyền, quota, webhook, điều khoản nhà cung cấp và lập mapping trường (đặc tả mục 16, 23).
8. **Hợp đồng webhook là nội bộ đề xuất** (HMAC + timestamp + event_id); khi nối hệ thống thật dùng đúng cơ chế ký của bên đó.
9. **Lịch hẹn chỉ lưu trong CRM** (Workspace chưa kết nối: nhãn "Chưa đồng bộ"); chưa gửi lời mời lịch ra ngoài.

## AI

10. **AI là bộ quy tắc tất định** (không gọi mô hình ngôn ngữ): trả lời có nguồn, gắn cờ chỉ dẫn độc, soạn nháp; chất lượng ngôn ngữ hạn chế. Chi phí là ước tính để minh hoạ hạn mức. Bộ đánh giá 50 tình huống là mô phỏng; bật nhà cung cấp thật cần chính sách gửi dữ liệu, bộ đánh giá trên tình huống đã ẩn danh của doanh nghiệp và người chịu trách nhiệm.
11. **Ghi âm/transcript**: chỉ có transcript mẫu trong dữ liệu mô phỏng; chưa có nguồn ghi âm thật.

## Nghiệp vụ

12. **Hợp nhất**: chưa có thao tác khôi phục sau hợp nhất (đặc tả cho phép khôi phục theo tác vụ quản trị có kiểm soát); quyền chia sẻ của hồ sơ bị hợp nhất không tự chuyển sang hồ sơ chính (cố ý, tránh mở rộng quyền).
13. **Yêu cầu dữ liệu cá nhân (xuất/sửa/xoá)** mới có quy trình tiếp nhận và xử lý trạng thái; chưa tự xuất gói dữ liệu hay xoá theo chính sách lưu giữ.
14. **Cấu hình pipeline** lưu phiên bản ngay bởi người có quyền `pipeline.configure`, chưa qua luồng duyệt riêng.
15. **Doanh số theo người** ghi cho người phụ trách hiện tại của cơ hội (chưa có lịch sử đổi chủ cơ hội để chia theo thời gian phụ trách; lead đã có lịch sử chủ sở hữu).
16. **CAC** luôn hiển thị "Chưa đủ dữ liệu" cho tới khi chốt định nghĩa khách mua mới, chi phí và cửa sổ attribution.
17. **Đính kèm trong hộp thư** chưa hỗ trợ (nút khoá kèm lý do).
18. **Trang xem báo giá cho khách** (`/q/<token>`) là bản tối giản, chưa có xác nhận chấp nhận trực tuyến của khách (sales ghi nhận bằng chứng chấp nhận trong CRM).
19. **Bản điện thoại là web responsive** (390px), chưa có ứng dụng iOS/Android; dữ liệu nháp trên thiết bị lưu ở trình duyệt và bị xoá khi đăng xuất.

## Cần anh Kiểm chốt trước khi dùng thật

- Giá sản phẩm, thuế suất 10%, hạn mức giảm giá (≤5% sales, ≤15% trưởng nhóm, trên 15% giám đốc), SLA nhận lead 15 phút và liên hệ đầu 30 phút làm việc, lịch làm việc 08:30-17:30 Thứ Hai đến Thứ Bảy: đều là cấu hình MINH HOẠ.
- Điều kiện ghi danh khoá học: đang đặt thu ròng đạt 100% tổng đơn.
- Đề xuất đổi giá được duyệt đang ghi phiên bản giá mới vào bảng giá trong CRM; cần chốt danh mục chuẩn nằm ở hệ thống nào và ai cập nhật.
- Báo cáo marketing tổng hợp toàn doanh nghiệp theo quyền `report.marketing` (chi tiết từng khách vẫn lọc quyền).
- Chính sách lưu giữ dữ liệu khách, hoạt động, tệp, audit, dữ liệu AI; thời hạn lưu payload gốc của lead (đang đặt 30 ngày).
- Số đội sales/chi nhánh, sản phẩm B2C/B2B thật, nguồn lead ưu tiên, hệ thống đơn hàng/tài chính/LMS đang dùng, dữ liệu lịch sử cần nhập (đặc tả mục 18).
- Tên doanh nghiệp mô phỏng đang để "TAKI Academy (dữ liệu mô phỏng)" vì cấu trúc pháp nhân TAKI Group chưa chốt.
