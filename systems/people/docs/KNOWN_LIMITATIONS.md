# Giới hạn đã biết và kế hoạch pilot

Bản này là demo/pilot chạy trên dữ liệu minh hoạ. KHÔNG dùng để trả lương thật. Danh sách dưới đây là những gì chưa làm, đang làm tạm, hoặc mới chỉ kiểm chứng trên dữ liệu demo. Cập nhật lần cuối: 23/11/2026.

## A. Pháp lý và quy tắc (điểm chặn trước khi chạy thật)

1. Rule pack thuế TNCN/BH (`rp_vn_2026_h1`, `rp_vn_2026_h2`) là bản minh hoạ, `verified = false`: biểu thuế 5 bậc từ 01/07/2026, giảm trừ 15,5 triệu/6,2 triệu, tỷ lệ BH 10,5%/21,5%, trần 46,8 triệu, hệ số OT 150/200/300% + 30% đêm đều CHƯA được chuyên viên xác minh theo văn bản hiện hành, đối tượng và chuyển tiếp. Chế độ live chặn tính lương cho tới khi xác minh.
2. Lịch nghỉ lễ 2026 là lịch minh hoạ (`verified=false`), cần đối chiếu văn bản công bố.
3. Chưa xử lý: nghỉ không lương từ 14 ngày không đóng BH, trần BHTN theo lương tối thiểu vùng, thuế với hợp đồng dưới 3 tháng, người không cư trú ngoài thuế suất phẳng, phần OT miễn thuế theo từng trường hợp đặc thù, quyết toán thuế năm.
4. Kỳ ngoài chu kỳ (hoa hồng quý III) dùng khấu trừ phẳng 10% và không đóng BH như một giả định minh hoạ; thực tế phải theo quy định áp dụng cho khoản đó và gộp thu nhập tháng.
5. Golden payroll fixtures chỉ kiểm số học (NV001: 20.000.000 / 1.890.000 / 130.500 / 17.979.500). C&B chưa ký xác nhận bộ ca vàng thật; chưa chạy song song 2 kỳ với hệ thống cũ trên dữ liệu doanh nghiệp (chức năng đối chiếu song song đã có, mới chạy trên dữ liệu demo).

## B. Tích hợp

6. Không có kết nối thật tới máy chấm công, ngân hàng (API), ký số, thuế, BH, SSO, ERP, LMS. Máy chấm công là adapter giả lập (webhook ký HMAC với secret demo); ngân hàng chỉ ở chế độ tệp CSV chung + nhập sao kê; ký số, thuế, BH ở trạng thái `not_configured` (chỉ xuất nháp, không hiển thị "đã ký"/"đã nộp").
7. Chưa có contract test với nhà cung cấp thật; capability registry mới là dữ liệu khai báo.
8. Nhập CSV hồ sơ nhân sự chạy đồng bộ (≤ 1 MB, 2.000 dòng); xuất/nhập sao kê ngân hàng chạy đồng bộ; nhập log CSV chưa làm (log nhận qua webhook thiết bị và ứng dụng di động).
9. Tệp (hợp đồng, bằng chứng, tệp ngân hàng, báo cáo xuất) lưu metadata trong DB, nội dung minh hoạ hoặc lưu trong bảng (`payment_exports`, `export_blobs`); chưa dùng object storage có mã hoá, chưa quét mã độc thật. Mỗi nhóm có route tải riêng (chưa có dịch vụ tải tệp chung).

## C. Bảo mật và vận hành

10. Đăng nhập demo bằng email (không mật khẩu) và mã xác thực lại cố định hiển thị trên màn hình; SSO/MFA thật chưa tích hợp.
11. Cấp quyền tạm thời (S40) đang thêm vai trò trực tiếp vào membership và scheduler thu hồi khi hết hạn; nên chuyển sang bảng grant được context đọc.
12. RLS tenant đã có; phạm vi pháp nhân/đơn vị/bản thân và che trường kiểm ở API. Chưa có RLS theo đơn vị/trường ở database (hai lớp phòng thủ cho dữ liệu lương).
13. Mục tiêu hiệu năng (10.000 nhân viên/tenant, 1 triệu event/ngày, tính 10.000 người trong 15 phút, p95 < 2 giây) CHƯA đo. Demo 122 người tính một kỳ trong vài giây trên PGlite.
14. Diễn tập sao lưu/khôi phục (S40) kiểm tra toàn vẹn trong bộ nhớ trên dữ liệu demo; RPO ≤ 1 giờ / RTO ≤ 4 giờ chưa được đo trên hạ tầng thật.
15. Hàng đợi chạy trên Postgres (không Redis); chưa đo backlog dưới tải.
16. Kiểm thử bảo mật (pentest, quét phụ thuộc định kỳ, rà secret) chưa làm.

## D. Nghiệp vụ còn đơn giản hoá

17. Duyệt OT luôn duyệt bằng số phút đề nghị (chưa duyệt một phần); ngoại lệ sai ca chỉ xác nhận/bỏ qua có lý do, chưa có quy trình sửa lịch ngày đã qua.
18. Đổi mục tiêu KPI giữa kỳ chưa chia tỷ lệ theo ngày (điểm dùng mục tiêu hiệu lực cuối kỳ); chưa có API sửa scorecard nháp; bằng chứng hiệu suất chỉ lưu mô tả; "đồng bộ nguồn" KPI đọc CRM giả lập.
19. Thưởng KPI chưa có bảng bậc theo quy chế thật (số tiền minh hoạ theo bậc điểm 90/100/110); hoa hồng dùng dữ liệu CRM giả lập.
20. Phiếu lương hiển thị HTML, chưa xuất PDF ký số.
21. Hợp đồng chỉ tới trạng thái "chờ ký" (chưa ghi nhận ký tay có bản quét); chưa có API sửa định biên vị trí.
22. Quyết toán nghỉ việc xem trước giả định đủ công tới ngày làm cuối (có nhãn giả định).
23. Agent AI dùng provider tất định (DemoProvider); A03 lập lịch ca luôn báo thiếu dữ liệu vì chưa có nguồn nhu cầu ca; provider chưa tự xin gọi công cụ (cổng chặn công cụ đã có, mới test ở bước giao nhiệm vụ).
24. Doanh thu chưa có nguồn: tỷ lệ chi phí nhân sự/doanh thu để trống kèm lý do. Chi phí nhân sự 06-09/2026 là số tổng hợp minh hoạ ghi rõ nguồn "nhập từ hệ thống cũ".
25. Số trên màn Tổng quan lấy từ dữ liệu tính thật nên lệch nhẹ so với ảnh thiết kế (gross tháng 11 ≈ 2,37 tỷ so với 2,40 tỷ trên ảnh).

## E. Kiểm thử

- 332 test tự động (đơn vị engine + tích hợp API + test xuyên nhóm) đạt ở lần chạy gần nhất; tên test có đủ 120 mã ca nghiệm thu T001-T120. Một số ca chỉ kiểm được một phần trên demo: T117 (diễn tập khôi phục trên dữ liệu demo), T118 (kiểm cấu trúc form/label bằng test, kiểm 375px bằng trình duyệt thủ công), T120 (đối chiếu song song trên dữ liệu demo).
- Giao diện đã soát trên trình duyệt ở 1440px và 375px cho 40 màn (không tràn ngang); chưa có test E2E giao diện tự động (Playwright).

## Kế hoạch pilot (đề xuất)

1. Chuyên viên thuế/BH xác minh rule pack 2026 và ký bộ golden payroll cases; chuyển `verified = true` qua quy trình maker/checker.
2. Nạp dữ liệu thật đã tối thiểu hoá của một pháp nhân (sơ đồ tổ chức, hợp đồng, quy chế lương, lịch ca, export chấm công mẫu, sao kê mẫu đã che).
3. Chạy song song ít nhất 2 kỳ với hệ thống cũ bằng màn đối chiếu song song; đóng mọi chênh lệch có giải trình và chữ ký.
4. Tích hợp SSO/MFA, object storage có mã hoá, một adapter máy chấm công thật (contract test), tệp ngân hàng theo schema ngân hàng được chọn.
5. Đo tải và diễn tập khôi phục trên hạ tầng mục tiêu; pentest.
6. Chỉ mở chức năng live theo capability đã xác minh và phê duyệt của doanh nghiệp.
