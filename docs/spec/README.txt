TAKI APP 10 — ĐỐI TÁC / CỘNG TÁC VIÊN / AFFILIATE
Phiên bản thiết kế 1.0 · 24/11/2026

1. Giải nén toàn bộ ZIP.
2. Đọc đặc tả Word hoặc PDF.
3. Mở TAKI_10_40_MAN_HINH.html; giữ 40_MAN_HINH bên cạnh HTML.
4. Dùng master prompt và JSON/API với đội phát triển.

40 màn hình: 32 desktop 2880x1800, 8 mobile 780x1688. PDF giao diện có 40 trang.
HTML chỉ là trình xem ảnh, có tìm kiếm/lọc/chuyển màn hình/phóng to. Các CTA trong ảnh không hoạt động như phần mềm thật.
Chưa có backend, ngân hàng, CRM, tracking hay AI vận hành. Tất cả tên và số tiền là dữ liệu mô phỏng. Tỷ lệ 10% và cửa sổ 14/30 ngày là ví dụ cần phê duyệt.

MÃ THAM CHIẾU
Python 3, chỉ thư viện chuẩn:
python3 reference_engine.py
python3 -m unittest test_reference_engine.py -v
12 test xác minh số học và fixture; không thay thế 40 kịch bản nghiệm thu sản phẩm trong acceptance_tests.json. Mã không triển khai payout, thu hồi sau chi, database transaction hoặc hệ thống production.

KIỂM TRA BỘ BÀN GIAO
Kiểm tra bố cục DOCX/PDF và ảnh; kiểm tra số lượng, liên kết ảnh và logic điều hướng HTML. Thông tin kiểm tra thực tế nằm trong verification_report.json. Các kịch bản nghiệp vụ toàn hệ thống chưa chạy vì chưa có ứng dụng thật.
