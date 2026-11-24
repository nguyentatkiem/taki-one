# Giới hạn đã biết và việc chờ chốt

Bản này là phần mềm chạy được trên dữ liệu MINH HOẠ (DEMO-K), không phải hệ thống vận hành production. Không có dữ liệu nội bộ thật, connector thật hay AI provider thật.

## Chưa kết nối (ghi "Chưa kết nối" trên UI)

- Google Drive / SharePoint, trang web, Workspace, CRM / App 05, People, LMS, Agent Runtime bên ngoài: chỉ có adapter mô phỏng trong app (xem `docs/CONNECTORS.md`). LMS không có mô phỏng: kết quả học hiển thị "Chưa đồng bộ".
- SSO/MFA thật: bản demo dùng mật khẩu chung và mã MFA cố định `246810`.
- Máy quét mã độc thật: bản demo nhận diện kiểu tệp theo byte, chuỗi kiểm thử EICAR và dấu hiệu macro. Production phải dùng dịch vụ quét của hạ tầng.
- OCR thật: nội dung scan demo dùng văn bản trích xuất sẵn có đánh dấu chỗ thiếu `[[THIẾU: …]]`.
- Object storage có mã hoá khi lưu, WORM cho nhật ký thu hồi: bản demo dùng thư mục `.data/objects`.

## AI

- Engine trả lời là TẤT ĐỊNH trong app (truy hồi từ khoá + đồng nghĩa mô phỏng, trích câu nguồn, kiểm hỗ trợ bằng độ phủ từ). Chất lượng ngôn ngữ thấp hơn LLM; đổi provider cần chạy lại bộ eval và chốt ngưỡng trước.
- Kết quả bộ eval 30 ca chỉ là số đo trên engine demo và dữ liệu demo, không phải tỷ lệ chất lượng của hệ thống production. Bộ eval và 40 ca nghiệm thu là hai tập khác nhau.
- Phản hồi người dùng không được dùng để huấn luyện (CHECK `training_use = false`).

## Nghiệp vụ chờ Sếp/doanh nghiệp chốt

- Owner, người duyệt thật, chính sách phân loại, kỳ rà soát (90/120/180 ngày đang là cấu hình minh hoạ), số lần làm lại và điểm đạt bài kiểm tra (AS-001 đang 80 điểm, 2 lần là minh hoạ), giới hạn lặp nhánh SOP (`max_attempts = 3` là minh hoạ theo sop_example).
- Thời hạn nhận lead: đọc từ cấu hình CRM, chưa ấn định số phút (GAP-001).
- Chính sách lưu giữ, thời hạn pháp lý, mục tiêu RPO/RTO: chưa ấn định; diễn tập chỉ ghi số đo được.
- Nội dung 8 trụ cột DNA của TAKI: chưa nạp dữ liệu thật; các trụ cột chưa có tuyên bố hiển thị "Chưa xác nhận". Ba mâu thuẫn trong bộ thiết kế ghi ở `docs/DECISIONS.md` D16.

## Kỹ thuật

- Phạm vi phát hành: mỗi tài liệu một phạm vi `default` (D9).
- Quyền cấp đoạn (một phần tài liệu hạn chế hơn) chưa triển khai: theo đặc tả, MVP tách tài liệu hoặc tạo bản dẫn xuất đã che.
- Không thu hồi được nội dung người dùng đã đọc, chụp hay tải ra ngoài trước khi thu hồi.
- Realtime dùng SSE trong một tiến trình API; nhiều instance cần pub/sub chung.
