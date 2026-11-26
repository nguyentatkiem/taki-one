# Chạy thử TAKI ONE v0.4 trên máy

Ngày bàn giao: 25/11/2026. Đây là bản dùng thử lõi độc lập; chưa phải chín hệ thống đã hợp nhất.

## Khởi động trên macOS

Mở `START_TAKI.command` trong thư mục dự án. Nếu macOS chưa cho chạy file tải xuống, mở Terminal tại thư mục dự án và chạy:

```sh
bash START_TAKI.command
```

Hoặc chạy `npm start`. Cần Node.js >=22.13, không cần `npm install` cho phần lõi này. Đã kiểm tra logic bằng Node 26.8.2 trên máy hiện tại; chưa kiểm tra mọi phiên bản Node được khai báo.

Khi Terminal hiện `TAKI ONE ready`, mở http://127.0.0.1:4173. Giữ cửa sổ Terminal trong khi dùng. Dừng bằng Ctrl+C. Nếu cổng đã dùng, đặt `PORT=4174 npm start` rồi mở cổng tương ứng.

Không sửa `.env` nếu chỉ thử mặc định trên máy. Có thể sao chép `.env.example` sang `.env` và đặt ADMIN_PASSWORD để yêu cầu mật khẩu. Bản này chỉ có một quyền quản trị chung; chưa có người dùng/vai trò doanh nghiệp. Các kiểm tra ở production mode của máy chủ không đồng nghĩa bản thử nghiệm đã sẵn sàng production.

## Kịch bản thử 5 phút

1. Khách hàng → Thêm khách hàng → nhập tên và email.
2. Đơn hàng & thu tiền → Tạo đơn → chọn khách vừa tạo, nhập giá trị 1.000.000 VND.
3. Bấm Duyệt đơn và xác nhận. Giá trị đơn đã duyệt tăng 1.000.000 VND.
4. Ghi nhận thu tiền 400.000 VND, mã chứng từ THU-001. Công nợ còn 600.000 VND.
5. Ghi nhận 600.000 VND, mã THU-002. Đơn chuyển Đã thu đủ, công nợ về 0.
6. Công việc → tạo việc → Bắt đầu → Hoàn thành → Mở lại nếu cần.
7. Mở Nhật ký thay đổi; tải lại trang; dừng và khởi động lại máy chủ. Dữ liệu vẫn còn.

Thu tiền ở đây là ghi nhận nội bộ; không kết nối ngân hàng, không chuyển tiền và không phải hóa đơn/chứng từ kế toán pháp lý. Đơn hàng chưa có thuế, hoàn tiền, đa tiền tệ, hủy đơn, hàng hóa hay hạn mức tín dụng. Không dùng làm sổ kế toán chính thức.

## Dữ liệu và giới hạn

- SQLite ở `.data/trial.sqlite`; journal WAL có thể ở tệp kèm theo khi máy chủ đang chạy. Không đưa `.data` lên Git.
- Sao lưu: dừng máy chủ bằng Ctrl+C, sao chép cả `.data` sang nơi riêng. Khôi phục khi máy chủ đã dừng. Bản sao lưu chứa dữ liệu khách hàng.
- Không có nút xóa hoặc sửa số tiền sau khi ghi nhận trong phiên bản này; cần quy trình điều chỉnh có nhật ký trước khi vận hành thật.
- `/` là bản lõi có SQLite; `/dashboard` là dashboard kết nối và dữ liệu minh họa đã có; `design/TAKI_ONE_60_MAN_HINH.html` là bản thiết kế 60 màn hình, không phải 60 module nghiệp vụ đã code xong.
- Không có ứng dụng nguồn nào được khởi chạy tự động. Không có SSO, multi-tenant, phân quyền nhân sự, AI provider hoặc đồng bộ hai chiều.

## Kiểm chứng

`npm test` kiểm tra giao dịch, công nợ, chống trùng, khóa phiên bản, persistence, bảo vệ API và gateway. Handler được gọi trực tiếp trong test, không mở cổng TCP. Môi trường thực thi của trợ lý từ chối mở cổng với EPERM, vì vậy chưa xác nhận chạy trình duyệt end-to-end hoặc rendering. Anh cần chạy launcher trên máy để mở phiên dùng thử; không có máy chủ nào đang chạy sẵn từ phiên bàn giao này.
