# Phạm vi kiểm tra bộ bàn giao

## Đã kiểm tra trên tài liệu và dữ liệu mẫu

- Mô hình nghiệp vụ, công thức và trạng thái công/lương/chi trả/hiệu suất.
- Fixture số học bằng Decimal: gross, khấu trừ, thuế và net; số dư phép; điểm KPI và độ phủ; tổng đối soát thanh toán.
- Tham chiếu nội bộ trong OpenAPI và ánh xạ 40 route với đặc tả màn hình.
- Bố cục PDF, cấu trúc Word, số lượng ảnh và đường dẫn xem offline.

## Chưa phải kiểm thử hệ thống vận hành

120 tình huống nghiệm thu là danh sách yêu cầu cho đội phát triển. Chưa có backend/frontend production để thực thi các ca này. Chưa xác minh tích hợp máy chấm công, ERP/CRM, chữ ký điện tử, thuế/BH hoặc ngân hàng thật. Chưa đo tải, độ sẵn sàng, RPO/RTO hoặc kiểm thử bảo mật trên ứng dụng.

Các API dùng GenericModuleCommand/GenericModuleResult được đánh dấu requires-module-dto: cần hoàn thiện DTO, validation và response theo module khi triển khai. Các typed command có sẵn là khung khởi đầu, không thay việc review bảo mật và nghiệp vụ.

## Nguồn chuẩn khi triển khai

Ưu tiên domain rule, công thức, fixture, quyền và state machine trong đặc tả. Ảnh phục vụ bố cục và tương tác chính; các số nhỏ, ngày, tên và biểu đồ là minh họa. Lịch ca/nghỉ và quy tắc thuế/BH phải được cấu hình, kiểm chứng theo hồ sơ doanh nghiệp trước khi chạy thật. Không lấy nhãn trên ảnh làm căn cứ pháp lý hoặc phép tính trả lương.

## Điểm chặn trước pilot

Chuyên viên xác nhận rule pack và golden payroll cases; triển khai kiểm soát scope/quyền trên server; nghiệm thu tính bất biến và chống xử lý trùng; đối soát ít nhất hai kỳ song song; kiểm thử phục hồi và các trạng thái thanh toán chưa rõ. Chỉ mở chức năng live theo capability đã xác minh và phê duyệt của doanh nghiệp.
