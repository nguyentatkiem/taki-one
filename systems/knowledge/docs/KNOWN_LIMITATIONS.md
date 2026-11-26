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

## Giới hạn theo nhóm màn (chi tiết ở docs/notes/gN.md)

- Nhập nguồn (G1): tải tệp gửi dạng JSON base64 (tối đa khoảng 30 MB), chưa có tải theo phần; ảnh và PDF scan được ghi THIẾU toàn trang để kiểm tra thủ công vì chưa có OCR thật; chưa có API tạo không gian; M38 chỉ lưu đồng ý thu thập và tham chiếu, không thực sự ghi âm.
- Vòng đời (G2): AI soạn/đề xuất nội dung ở M10 chưa làm (nút khoá kèm lý do); chưa có ngày kết thúc hiệu lực và nhiều phạm vi phát hành song song; quy trình chủ sở hữu xử lý yêu cầu sửa mới ở mức tạo việc rà soát.
- DNA (G3): "AI chuẩn hoá" chỉ dọn câu chữ theo luật cố định; xem trước ảnh hưởng dựa vào văn bản nhắc mã và tầng kế thừa, chưa phải đồ thị phụ thuộc đầy đủ.
- SOP và đọc (G4): SLA chỉ là tham chiếu policy, chưa đếm giờ và chưa có tạm dừng/tiếp tục SLA; chưa có màn soạn và duyệt bài kiểm tra; Workspace/CRM là adapter mô phỏng.
- AI (G5): engine chỉ dựa trên từ khoá cộng đồng nghĩa mô phỏng, không có embedding; tìm kiếm chỉ trên bản hiện hành đang phục vụ; chạy bộ eval trong request (chưa đưa sang job nền).
- Vận hành (G6): diễn tập khôi phục chạy trên chính DB demo, không khôi phục vào bản sao riêng; bảng chỉ ghi thêm và bảng không cho xoá dòng không lùi về bản sao lưu (dòng mới hơn được giữ và báo cáo). Job xoá vật lý xoá được bytes ở kho object, chunk, cache, bản xuất nhưng nội dung phiên bản trong DB vẫn để "chờ" vì cần quy trình purge có quyền riêng, không chạy bằng vai trò ứng dụng (đối soát ghi rõ phần còn lại).
- Sự kiện People `MembershipChanged` (tính lại đối tượng đọc và quyền khi chuyển bộ phận) chưa triển khai.
