# Giới hạn đã biết và việc cần chốt trước production

Bản 1.0 chạy đủ 40 màn trên dữ liệu mô phỏng DEMO-A, API thật, quyền kiểm tra ở máy chủ, bất biến tiền ở cả domain service và DB, 212 test tự động (AC01-AC40). Đây vẫn là phần mềm chạy với **adapter mô phỏng**: chưa kết nối ngân hàng, cổng thu, ký, hoá đơn, kế toán, LMS, CRM, Workspace hay People OS thật. Không dùng cho tiền thật hoặc hợp đồng thật cho tới khi xử lý các mục dưới.

## Phải chốt bởi chủ quy trình (đặc tả mục 18, "Điều kiện dùng dữ liệu thật")

1. Mẫu hợp đồng, điều khoản khoá, phương thức ký hợp lệ cho từng loại giao dịch (đối chiếu Luật Giao dịch điện tử hiện hành; app không kết luận tính hợp lệ của OTP/ảnh chữ ký).
2. Thuế suất từng sản phẩm, thời điểm lập hoá đơn, cách điều chỉnh/thay thế hoá đơn (thuế 10% trong demo là MINH HOẠ, D12).
3. Hạn mức và vai trò duyệt (bảng `approval_policies`, M31); có thêm Giám đốc vào chính sách xác nhận đơn hay không (hiện chỉ trưởng nhóm Sales/trưởng tài chính).
4. Quy tắc phân bổ phần dư giảm giá (D04), quy tắc thác nước đợt thu (D06), ngưỡng thu để bàn giao từng loại đơn.
5. Tài khoản nhận thật và quy trình xác minh độc lập (kênh, người); thời hạn hiệu lực yêu cầu thu.
6. Chính sách nhắc thu (kênh, tần suất, giờ yên lặng, điều kiện dừng, bật tự động), chính sách tạm dừng nhắc/bàn giao khi tranh chấp.
7. Thời hạn lưu trữ và legal hold chứng từ (không hardcode số năm).
8. Ba mâu thuẫn trong bộ thiết kế (D11): trạng thái điều chỉnh DH-201, DH-203 sẵn sàng hay đã tiếp nhận, thẩm quyền người ký Bình Minh.
9. Xác minh người thụ hưởng hoàn tiền: bản dựng coi hoàn về đúng tài khoản đã chuyển là đã xác minh; xác minh không tăng version hồ sơ hoàn để không làm mất phê duyệt đang chờ.

## Kết nối (D09, docs/CONNECTORS.md)

- Mọi kết nối là mô phỏng trong app (`sandbox_external`); integrations giữ "Chưa kết nối". Adapter thật cần nhà cung cấp được chọn, tài liệu chính thức hiện hành, môi trường sandbox, ma trận trạng thái và test nguồn.
- Webhook dùng chữ ký HMAC mô phỏng; adapter thật theo cơ chế của nhà cung cấp.
- Nhập sao kê nhận CSV/JSON đơn giản; chưa có định dạng sao kê ngân hàng cụ thể, chưa có báo cáo payout của cổng thu (payout demo là dữ liệu sẵn).
- Gửi nhắc thu, magic link cổng khách, thông báo chỉ ghi trong app (không email/Zalo/SMS thật).
- Doanh thu kế toán luôn "Chưa kết nối" cho tới khi có adapter đọc sổ cái.
- CRM: đọc bảng cơ hội/báo giá mô phỏng trong app; snapshot thanh toán gửi CRM ghi vào bảng nội bộ `crm_payment_snapshots`.

## Chức năng chưa có hoặc ở mức tối thiểu

- Ký số và tải bản ký ngoài hệ thống báo "chưa hỗ trợ"; khách chưa ký trực tiếp trong cổng khách.
- Đặt hiệu lực hợp đồng luôn là thao tác tay của pháp chế (kể cả quy tắc "hiệu lực khi ký đủ").
- Chưa có tải tệp thật cho phiếu tiền mặt, bằng chứng tranh chấp, ảnh chuyển khoản (tạo bản ghi tài liệu mô phỏng); chưa quét mã độc thật; tài liệu tải về là bản kết xuất văn bản có dấu MÔ PHỎNG.
- Chưa có lệnh huỷ yêu cầu hoá đơn, huỷ yêu cầu bàn giao; đóng/mở lại đơn (quyền `order.close` chưa gán vai trò).
- Hoàn kèm giảm nghĩa vụ chưa tự nối sang điều chỉnh đơn (hai nghiệp vụ riêng, người dùng lập điều chỉnh ở M07); đảo khoản thu bị chặn khi đã có hoàn trên khoản đó.
- Mở lại phiên đối soát đã chốt tạo phiên điều chỉnh kỳ mới (máy trạng thái không cho "đã chốt → mở lại" trực tiếp).
- Trợ lý AI là bộ quy tắc tất định (không gọi mô hình thật); so sánh hợp đồng theo văn bản điều khoản, không phân tích ngữ nghĩa.
- Báo cáo "hợp đồng đang hiệu lực" theo trạng thái hiện tại + ngày hiệu lực (chưa có lịch sử trạng thái theo thời điểm).
- Bàn phím và trình đọc màn hình đã có nhãn, focus; chưa kiểm thử với công cụ hỗ trợ tiếp cận chuyên dụng.

## Hạ tầng

- Demo: PGlite một kết nối (tuần tự hoá ghi), worker nhúng, realtime SSE trong một tiến trình. Nhiều tiến trình API cần Postgres LISTEN/NOTIFY hoặc hàng đợi sự kiện.
- Chưa có SSO/MFA thật (mã demo 246810); chưa có secret manager (biến môi trường).
- Mục tiêu hiệu năng (100 người đồng thời, 100.000 đơn, p95 < 800 ms) và RPO 15 phút/RTO 4 giờ là MỤC TIÊU, chưa đo. Kiểm thử phục hồi tự động (`restore.test.ts`) chạy trên PGlite, chưa diễn tập trên hạ tầng thật.
- Nội dung CSV xuất lưu trong bảng `exports` (demo); production nên dùng object storage có mã hoá.
