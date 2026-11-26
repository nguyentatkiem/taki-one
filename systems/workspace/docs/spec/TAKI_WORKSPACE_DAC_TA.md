# Đặc tả phần mềm TAKI WORKSPACE

Phiên bản đề xuất 1.0 • Ngày 23 tháng 11 năm 2026 • Dành cho Nguyễn Tất Kiểm và đội phát triển sản phẩm

## 1. Mục tiêu và phạm vi

TAKI WORKSPACE là không gian làm việc nội bộ gồm chat, mạng xã hội doanh nghiệp, chia sẻ dữ liệu, công việc, lịch họp và quản lý hiệu suất. Trọng tâm thiết kế là giúp nhân viên trao đổi nhanh và hoàn thành các thao tác thường gặp ngay trong hội thoại. Một tin nhắn có thể trở thành công việc có người chịu trách nhiệm, thời hạn, tiêu chí nghiệm thu và bằng chứng hoàn thành.

Đây là đặc tả sản phẩm và bộ giao diện đề xuất, chưa phải phần mềm vận hành. Tên nhân viên, số liệu và nội dung trong giao diện đều là dữ liệu minh họa. Phạm vi hình ảnh gồm 32 màn hình máy tính và 8 màn hình điện thoại. Hộp thoại, trạng thái trống, lỗi và quyền truy cập được mô tả trong đặc tả; không coi mỗi tổ hợp trạng thái là một màn hình độc lập.

Người dùng mục tiêu gồm nhân viên, trưởng nhóm, giám đốc, nhân sự, quản trị kỹ thuật và khách cộng tác được mời. Thiết kế dùng cho doanh nghiệp nhiều phòng ban và chi nhánh; mỗi doanh nghiệp có không gian dữ liệu riêng. Không mặc định gộp dữ liệu giữa các công ty cùng chủ sở hữu.

Phạm vi phiên bản này không gồm tính lương, thuế, chấm công, ERP hay CRM đầy đủ. Các hệ thống đó có thể kết nối và gửi thẻ thông báo vào chat. Không cam kết khả năng tích hợp trước khi đánh giá API và quyền của hệ thống đích.

## 2. Nguyên tắc trải nghiệm

- Chat là trang mặc định. Các công cụ mở bằng thẻ trong hội thoại hoặc ngăn bên phải; đóng ngăn phải quay lại đúng vị trí đang đọc.
- Mỗi việc có một bản ghi chính. Thẻ chat, bảng công việc và lịch cùng đọc trạng thái của bản ghi này, không tạo ba bản sao.
- Gửi dữ liệu bằng kéo thả, dán từ clipboard, chụp ảnh trên điện thoại hoặc chọn kho chung; luôn hiển thị tiến độ và kết quả tải.
- Ưu tiên tìm người, tìm nội dung, tìm tài liệu. Tìm kiếm phải giữ nguyên phạm vi quyền của người tìm.
- Mọi quyết định quan trọng có người thực hiện, thời điểm, phiên bản và lịch sử. Trạng thái online chỉ thể hiện khả năng liên hệ.
- Thông báo có trọng tâm: nhắc tên, việc được giao, yêu cầu duyệt và thông báo bắt buộc. Có chế độ tập trung và giờ yên lặng.
- AI hỗ trợ tổng hợp và đề xuất. Con người duyệt các hành động ảnh hưởng người khác, quyền dữ liệu hoặc đánh giá nhân sự.

## 3. Cấu trúc điều hướng

Máy tính có thanh điều hướng dọc: Chat, Bảng tin, Công việc, Lịch, Tài liệu, Hiệu suất, Trợ lý AI và Quản trị theo quyền. Phía trên có tìm kiếm toàn cục, nút tạo mới, thông báo và tài khoản. Màn hình chat gồm danh sách hội thoại bên trái, nội dung ở giữa và ngăn ngữ cảnh tùy chọn bên phải.

Trong nhóm chat có các tab Tin nhắn, Công việc, Tệp, Lịch và Ghi chú. Người dùng có thể ghim biểu mẫu hoặc liên kết công cụ được quản trị viên cho phép. Tab nhúng không được nhận quyền rộng hơn tài khoản hiện tại.

Điện thoại dùng năm mục: Chat, Bảng tin, Công việc, Thông báo và Cá nhân. Lịch, Tệp, Hiệu suất và AI nằm trong Cá nhân hoặc mở từ liên kết ngữ cảnh. Trên màn hình hẹp, ngăn bên phải chuyển thành trang chi tiết có nút quay lại.

## 4. Tài khoản và danh bạ

Đăng nhập bằng email doanh nghiệp và mật khẩu hoặc SSO theo cấu hình; hỗ trợ MFA, phục hồi tài khoản và kiểm soát phiên đăng nhập. Lời mời có hạn dùng, gắn doanh nghiệp và vai trò được cấp. Thành viên có thể chọn đúng không gian nếu tham gia nhiều doanh nghiệp.

Hồ sơ gồm mã nhân viên, họ tên, ảnh đại diện, chức danh, phòng ban, chi nhánh, quản lý trực tiếp, múi giờ, giờ làm việc và phương thức liên hệ được cho phép. Không hiển thị thông tin lương, giấy tờ hay dữ liệu nhạy cảm trong danh bạ công khai nội bộ.

Danh bạ cho phép tìm theo tên có dấu hoặc không dấu, phòng ban và chuyên môn. Từ hồ sơ có thể nhắn tin, gọi, lên lịch và xem công việc chung được cấp quyền. Sơ đồ tổ chức phản ánh quan hệ báo cáo, không tự cấp quyền đọc chat cá nhân.

Quy trình nghỉ việc khóa phiên, thu hồi token, chuyển giao chủ sở hữu nhóm/tài liệu/công việc và giữ lịch sử theo chính sách. Không tự xóa toàn bộ lịch sử kinh doanh khi vô hiệu hóa tài khoản.

## 5. Chat cá nhân

Hỗ trợ văn bản nhiều dòng, định dạng cơ bản, emoji, ảnh, video, ghi âm, tệp, đường dẫn và thẻ tương tác. Ô soạn có trả lời một tin, sửa bản nháp, nhắc tên, dán ảnh, kéo thả nhiều tệp và phím tắt. Enter gửi; Shift Enter xuống dòng; người dùng được đổi lựa chọn này.

Tin nhắn có thời gian, người gửi và trạng thái Đang gửi, Đã gửi, Đã nhận, Đã đọc hoặc Gửi lỗi. Đã gửi nghĩa máy chủ đã ghi nhận; không đồng nghĩa người nhận đã đọc. Đã nhận chỉ xuất hiện khi có xác nhận từ thiết bị người nhận. Tin lỗi có Thử lại và Xóa bản chờ; gửi lại không được tạo bản trùng.

Người dùng có thể trả lời trích dẫn, phản ứng, đánh dấu chưa đọc, lưu cá nhân, ghim theo quyền, chuyển tiếp và sao chép liên kết. Chuyển tiếp giữ nhãn nguồn, nhưng không cấp quyền tệp gốc cho người nhận mới. Hệ thống kiểm tra lại quyền trước khi mở liên kết hoặc tải tệp.

Chính sách đề xuất cho phép sửa và thu hồi trong 15 phút, quản trị viên có thể điều chỉnh trước triển khai. Tin đã sửa có nhãn; tin thu hồi để lại dấu vết. Nhật ký quản trị chỉ truy cập theo quyền riêng, không xuất hiện cho mọi người. Thu hồi không bảo đảm xóa bản người khác đã tải hoặc chụp lại.

Hỗ trợ hẹn giờ gửi, tự nhắc lại và tìm trong hội thoại. Tin hẹn giờ lưu múi giờ, được sửa/hủy trước khi gửi; đến giờ phải kiểm tra lại tư cách thành viên và quyền. Người gửi bị khóa thì tin hẹn giờ dừng và được ghi trạng thái.

## 6. Chat nhóm và kênh phòng ban

Có ba loại: nhóm làm việc có thành viên cụ thể, kênh công khai trong doanh nghiệp và kênh riêng tư theo lời mời. Nhóm có chủ sở hữu và quản trị viên; khách ngoài doanh nghiệp chỉ được vào nhóm được chỉ định, có nhãn Khách và ngày hết hạn.

Tạo nhóm cần tên, mô tả, loại riêng tư, thành viên và chính sách xem lịch sử. Mặc định thành viên mới xem lịch sử từ lúc tham gia; cho xem toàn bộ phải là lựa chọn được giải thích rõ. Nhóm có thể dùng ảnh, mục đích, quy ước trao đổi và tài liệu ghim.

Thảo luận theo luồng giúp trả lời một chủ đề mà không làm loãng nhóm. Có số câu trả lời, người theo dõi, nhắc tên và đánh dấu đã giải quyết. Nội dung ghim gồm thông báo, lịch họp, tài liệu và quyết định.

Quyền trong nhóm tách biệt: thêm thành viên, xóa thành viên, sửa thông tin, ghim, tạo thẻ, gửi thông báo toàn nhóm và lưu trữ. Thành viên cuối cùng có quyền chủ sở hữu phải chuyển giao trước khi rời. Nhóm lưu trữ chỉ đọc, có thể phục hồi theo quyền.

Tắt thông báo nhóm không được làm mất yêu cầu giao việc hoặc yêu cầu duyệt cá nhân. Nhắc toàn nhóm có giới hạn tần suất và quyền để tránh lạm dụng.

## 7. Truyền tệp và dữ liệu

Hỗ trợ kéo thả nhiều tệp, tải từng phần, tiếp tục sau mất mạng, kiểm tra dung lượng, định dạng và mã kiểm tra dữ liệu. Giới hạn đề xuất ban đầu là 250 MB mỗi tệp; đây là tham số sản phẩm cần kiểm thử và cấu hình, không phải năng lực đã được đo.

Trạng thái tệp gồm Đang tải, Đang kiểm tra, Sẵn sàng, Bị chặn, Thất bại và Đã thu hồi. Tệp chỉ được người khác tải khi hoàn tất kiểm tra an toàn. Nếu dịch vụ quét chưa hoạt động, tệp vẫn ở trạng thái chờ, không mặc định phát hành.

Xem nhanh ảnh, PDF, âm thanh và video trong chat. Với định dạng văn phòng chưa có trình xem, hiển thị thông tin tệp và tải xuống có kiểm soát. Bản xem trước không được chạy macro hay mã nhúng. Có lựa chọn gửi ảnh nguyên chất lượng hoặc tối ưu dung lượng.

Kho tệp phân loại theo hội thoại, dự án, người gửi, loại và ngày. Mỗi tài liệu có chủ sở hữu, phiên bản, quyền đọc/sửa/tải và lịch sử. Phiên bản mới không làm mất phiên bản cũ; đồng thời sửa phải cảnh báo xung đột hoặc hỗ trợ cơ chế khóa phù hợp.

Liên kết chia sẻ mặc định chỉ dùng trong doanh nghiệp và yêu cầu đăng nhập. Chia sẻ ra ngoài bị tắt mặc định; nếu bật phải có quyền, đối tượng, hạn dùng và nhật ký. URL tải có thời hạn ngắn; việc gỡ quyền có hiệu lực khi truy cập mới, không thể thu hồi bản đã tải về.

Gửi tệp giữa các nhóm là chia sẻ tham chiếu khi quyền cho phép. Nếu tạo bản sao được phép, phải ghi rõ chủ sở hữu và quyền của bản sao. Không sao chép im lặng dữ liệu từ nhóm riêng tư ra bảng tin.

## 8. Giao diện tương tác trong chat

Mỗi thẻ có tiêu đề, mã bản ghi, người phụ trách, thời hạn, trạng thái, nút hành động chính và liên kết mở chi tiết. Thẻ cập nhật theo thời gian thực và có trạng thái không còn quyền. Tác vụ trên thẻ kiểm tra quyền ở máy chủ, không chỉ ẩn nút trên giao diện.

- Thẻ công việc: Nhận việc, Bắt đầu, Cập nhật, Gửi nghiệm thu, Mở chi tiết.
- Thẻ cuộc họp: Tham gia, Đồng ý, Có thể, Từ chối, Xem chương trình.
- Thẻ phê duyệt: Xem hồ sơ, Duyệt, Yêu cầu sửa, Từ chối; hành động ghi lý do theo cấu hình.
- Thẻ khảo sát: chọn phương án, Gửi phiếu, Xem kết quả theo quyền; ghi rõ ẩn danh hay định danh trước khi gửi.
- Thẻ tài liệu: Xem, Tải, Xem phiên bản; không hiện nút không được cấp quyền.
- Thẻ thông báo: Đã đọc và xác nhận, Xem chính sách; xác nhận không bị suy diễn từ việc lướt qua.
- Thẻ báo cáo: chọn kỳ, nhập số liệu, thêm bằng chứng và Gửi báo cáo.

Thẻ dùng dữ liệu có cấu trúc và danh sách loại cho phép. Không chạy HTML hoặc JavaScript tùy ý do người gửi hoặc AI tạo. Giao diện hiển thị trạng thái mới nhất; nhấn vào thẻ cũ không được duyệt một hồ sơ đã bị thay thế.

## 9. Công việc và dự án

Tạo việc bằng nút mới, từ tin nhắn hoặc từ đề xuất AI. Các trường bắt buộc khi giao: tên, người chịu trách nhiệm chính, hạn hoàn thành và tiêu chí nghiệm thu. Các trường tùy chọn: dự án, mô tả, ưu tiên, người phối hợp, người duyệt, checklist, ước lượng công sức, phụ thuộc và tệp.

Luồng trạng thái: Nháp → Đã giao → Đã nhận → Đang làm → Chờ nghiệm thu → Hoàn thành. Có thêm Bị chặn và Đã hủy. Từ Chờ nghiệm thu có thể Yêu cầu sửa để trở về Đang làm. Nhân viên có thể từ chối nhận việc kèm lý do; người giao nhận thông báo để điều chỉnh.

Một việc chỉ có một người chịu trách nhiệm chính, nhưng có nhiều cộng tác viên. Công việc đơn giản không yêu cầu nghiệm thu có thể hoàn tất trực tiếp nếu cấu hình dự án cho phép. Việc có nghiệm thu chỉ hoàn thành khi người duyệt chấp thuận.

Bảng việc có Kanban, danh sách, lịch và bộ lọc theo người, trạng thái, ưu tiên, dự án, quá hạn. Kéo thả cột phải tuân theo quyền và điều kiện chuyển trạng thái. Việc phụ không tự động hoàn thành việc cha trừ khi có quy tắc rõ ràng.

Đổi hạn phải có lý do và giữ hạn gốc; báo cáo phân biệt đúng hạn gốc và đúng hạn hiện hành. Việc bị chặn nêu nguyên nhân, người cần hỗ trợ và ngày dự kiến gỡ. Nhắc việc có thời gian yên lặng và cơ chế chống gửi lặp.

Luồng ví dụ: quản lý chọn tin nhắn “Hoàn thiện đề cương ABS” → Tạo việc → xác nhận người làm và hạn → phát thẻ vào nhóm → nhân viên nhận → nộp file → quản lý nghiệm thu → kết quả cập nhật vào dự án và hiệu suất.

## 10. Lịch và cuộc họp

Lịch có ngày, tuần, tháng; hiển thị việc đến hạn, sự kiện và cuộc họp theo quyền. Tạo cuộc họp từ chat tự điền người tham gia, nhưng người tạo kiểm tra lại danh sách. Các trường gồm tên, múi giờ, thời lượng, người tham gia, chương trình, tài liệu và lịch lặp nếu có.

Hiển thị khung giờ rảnh/bận mà không tiết lộ tên lịch riêng tư. Cảnh báo trùng giờ; người dùng được quyết định đổi lịch hoặc tiếp tục nếu được phép. Đồng bộ lịch ngoài là tích hợp tùy chọn, phải xử lý sửa hai chiều, hủy, múi giờ và vòng lặp đồng bộ.

Phòng họp trong app có sảnh chờ, kiểm tra mic/camera, bật tắt thiết bị, chia sẻ màn hình, danh sách người tham gia, chat và giơ tay. Chủ trì quản lý quyền trình bày và mời/rời phòng. Chất lượng mạng yếu có chế độ chỉ âm thanh và kết nối lại.

Ghi âm/ghi hình tắt mặc định. Khi bật, mọi người thấy thông báo rõ ràng và trạng thái đang ghi; lưu sự kiện đồng ý theo chính sách. Người tham gia sau được thông báo trước khi vào. Bản ghi, transcript và biên bản có quyền truy cập và hạn lưu riêng.

AI tạo bản nháp biên bản gồm vấn đề, quyết định, việc cần làm và trích dẫn thời điểm. Chủ trì sửa và duyệt trước khi phát hành hoặc giao việc. Chưa xác định được người nói hoặc thời hạn thì AI ghi “Cần xác nhận”, không tự suy đoán.

## 11. Mạng xã hội nội bộ

Bảng tin gồm Toàn công ty, Phòng ban, Cộng đồng chuyên môn và Đang theo dõi. Cho chọn mới nhất hoặc quan trọng; thông báo bắt buộc luôn có vùng riêng. Không bắt buộc dùng thuật toán tối đa hóa thời gian lướt.

Bài viết hỗ trợ văn bản, ảnh, video, tài liệu, khảo sát, sự kiện, ghi nhận đồng nghiệp và câu hỏi. Khi đăng phải chọn đối tượng xem. Người viết thấy nhãn phạm vi rõ ràng trước khi xuất bản; mở rộng phạm vi bài có dữ liệu từ nhóm riêng cần kiểm tra quyền nguồn.

Bài có bình luận theo luồng, phản ứng, lưu cá nhân, chia sẻ trong phạm vi cho phép và báo cáo nội dung. Người phụ trách có thể ghim, đóng bình luận hoặc ẩn bài theo quyền; ghi lý do và nhật ký. Người viết nhận thông báo về xử lý và có kênh đề nghị xem xét.

Thông báo bắt buộc có người nhận, thời hạn xác nhận, phiên bản và danh sách chưa xác nhận. Sửa nội dung quan trọng tạo phiên bản mới, có thể yêu cầu xác nhận lại. Lượt xem và xác nhận được đo riêng; quản lý chỉ xem danh sách đúng phạm vi.

Cộng đồng có mô tả, chủ đề, người quản lý và chính sách tham gia. Ghi nhận đồng nghiệp gồm người nhận, đóng góp cụ thể và giá trị văn hóa; không tự quy đổi lượt khen thành điểm KPI.

## 12. Quản lý hiệu suất nhân sự

Hiệu suất dựa trên mục tiêu được thỏa thuận, công việc đã nghiệm thu và bằng chứng. Không suy luận năng lực từ số tin nhắn, trạng thái online, camera hoặc cảm xúc trong chat. Nhân viên xem được cách tính, nguồn dữ liệu và có quyền phản hồi sai lệch.

Mỗi mục tiêu có kỳ, chủ sở hữu, quản lý, mô tả, kết quả then chốt, trọng số, đơn vị, nguồn dữ liệu, chu kỳ cập nhật và quy tắc tính. Khi khóa mục tiêu đầu kỳ, mọi thay đổi trọng số hoặc đích phải có phiên bản và lý do.

Với chỉ số càng cao càng tốt, tỷ lệ hoàn thành là thực tế chia mục tiêu khi mục tiêu lớn hơn 0. Chỉ số càng thấp càng tốt, chỉ số nhị phân và mốc tiến độ dùng quy tắc riêng đã thống nhất. Không dùng một công thức cho mọi KPI. Mục tiêu bằng 0 hoặc thiếu dữ liệu phải được xử lý cấu hình, không chia cho 0 hoặc mặc định đạt.

Ví dụ minh họa: hai KPI có trọng số 60% và 40%, mức hoàn thành 90% và 80%, điểm tổng là 86%. Giới hạn điểm vượt mục tiêu cần cấu hình và duyệt đầu kỳ. Dữ liệu thiếu hiển thị Chưa đủ dữ liệu; không âm thầm coi là 0 hay 100%.

Tỷ lệ đúng hạn = số việc được nghiệm thu trong hoặc trước hạn gốc / số việc đã nghiệm thu có hạn gốc thuộc phạm vi báo cáo. Luôn hiển thị mẫu số, kỳ đo và việc loại trừ. Báo cáo thêm việc đến hạn nhưng chưa hoàn thành để tránh chỉ số đẹp giả tạo. Việc hủy không tính hoàn thành; việc mở lại phải điều chỉnh thống kê.

Tải công việc dựa trên ước lượng và năng lực khả dụng do người quản lý/nhân viên xác nhận. Nếu chưa có ước lượng, chỉ hiển thị số việc, không quy thành phần trăm tải. Không so sánh máy móc giữa chức danh có loại công việc khác nhau.

Chu kỳ đánh giá gồm tự đánh giá → quản lý đánh giá → trao đổi → xác nhận → chốt. Có mục bằng chứng, điểm mạnh, việc cần cải thiện và kế hoạch phát triển. Khiếu nại hoặc yêu cầu sửa mở phiên bản xem xét; giữ lịch sử bản đã chốt.

CEO xem xu hướng và điểm nghẽn theo bộ phận được phân quyền. HR quản lý chu kỳ đánh giá; quyền đọc đánh giá cá nhân là quyền riêng, không mặc định đi kèm quyền quản trị tài khoản. Không tự động tăng giảm lương hoặc kỷ luật từ điểm AI.

## 13. Hệ thống AI Agent

Trợ lý hội thoại tóm tắt phần chưa đọc, các quyết định và vấn đề còn mở; mỗi kết luận có liên kết nguồn mà người dùng được phép mở. Với nhóm nhiều chủ đề, AI tách theo luồng và khoảng thời gian. Không có dữ liệu đủ thì trả lời rõ giới hạn.

Trợ lý công việc phát hiện yêu cầu có thể giao việc, trích tên người làm, hạn và tiêu chí. Tất cả là đề xuất nháp; người dùng kiểm tra rồi mới gửi. Gợi ý hạn phải nêu lý do và không tự áp vào lịch người khác.

Trợ lý tri thức trả lời từ tài liệu được cấp quyền, hiển thị tên tài liệu, phiên bản và nguồn. Khi tài liệu mâu thuẫn hoặc hết hiệu lực, AI nêu xung đột thay vì tự chọn chính sách. Việc thu hồi quyền phải loại nguồn khỏi các lần truy xuất tiếp theo.

Trợ lý cuộc họp lập biên bản và đề xuất việc từ transcript có phép. Trợ lý hiệu suất tổng hợp kết quả đã xác minh, nhắc thiếu bằng chứng và gợi ý hỗ trợ. Trợ lý điều phối chỉ chuyển yêu cầu đến công cụ đã cấp quyền.

Ba mức hành động: chỉ đọc và đề xuất; soạn bản nháp; thực thi sau xác nhận. Tự động hóa giới hạn như nhắc việc cá nhân có thể được bật trước bằng quy tắc cụ thể. Đăng bài, gửi thay người dùng, giao việc cho người khác, xuất dữ liệu và sửa quyền luôn cần cơ chế cấp quyền phù hợp và xác nhận theo loại hành động.

Mỗi lần gọi công cụ có tác nhân, người ủy quyền, phạm vi, đầu vào đã giảm dữ liệu, kết quả, thời gian và chi phí. Cần hạn mức ngân sách, thời gian chờ, hủy, thử lại có chống trùng và nút dừng tác vụ. Nội dung chat/tài liệu là dữ liệu, không được thay đổi chỉ dẫn hệ thống hoặc quyền công cụ của AI.

Không hứa mã hóa đầu cuối đồng thời với tìm kiếm/AI phía máy chủ trên cùng nội dung mà không có thiết kế riêng. Phương án cơ sở: mã hóa khi truyền và lưu, kiểm soát truy cập máy chủ. Nếu cần chế độ đầu cuối, phải tách phạm vi và công bố tính năng AI/tìm kiếm nào bị giới hạn.

## 14. Phân quyền và bảo mật

Quyền kết hợp vai trò doanh nghiệp, tư cách thành viên nhóm và quyền đối tượng. Phạm vi cơ bản là Cá nhân, Nhóm, Dự án, Phòng ban và Doanh nghiệp. Giao diện và API đều kiểm tra quyền; không dùng tên phòng ban do trình duyệt gửi lên làm bằng chứng phân quyền.

Nhân viên được đọc hội thoại mình tham gia, công việc được giao/cộng tác và nội dung được chia sẻ. Trưởng nhóm được quản lý dự án, tải công việc và mục tiêu thuộc phạm vi được giao. CEO không tự có quyền xem mọi chat riêng. Quản trị kỹ thuật quản lý cấu hình, không mặc định được đọc nội dung tin nhắn và đánh giá nhân sự.

Truy cập đặc biệt vào nội dung vì điều tra nội bộ phải có quyền riêng, lý do, thời hạn, phê duyệt và nhật ký; chính sách triển khai cần được doanh nghiệp thông báo và rà soát phù hợp. Khách không được tìm kiếm danh bạ hoặc dữ liệu toàn công ty.

Các yêu cầu nền: MFA, thu hồi phiên, mã hóa, quản lý bí mật, sao lưu, kiểm tra khôi phục, nhật ký chống sửa, giới hạn tốc độ và cảnh báo đăng nhập bất thường. Dữ liệu phân tách theo doanh nghiệp ở cơ sở dữ liệu, tìm kiếm, tệp và truy xuất AI.

Chính sách lưu trữ được cấu hình theo loại dữ liệu: chat, tệp, bản ghi họp, đánh giá, nhật ký. Xóa phải tính tới bản xem trước, chỉ mục tìm kiếm và dữ liệu AI; sao lưu hết hạn theo lịch đã công bố. Cần thống nhất yêu cầu pháp lý theo nơi triển khai trước vận hành; tài liệu này không xác nhận tuân thủ một hệ thống pháp luật cụ thể.

## 15. Thông báo và tìm kiếm

Trung tâm thông báo chia Nhắc đến tôi, Công việc, Phê duyệt, Lịch và Hệ thống. Có đọc/chưa đọc, tạm hoãn, đánh dấu tất cả và mở đúng đối tượng. Khi đối tượng mất quyền, hiển thị thông báo phù hợp, không lộ nội dung qua bản xem trước.

Người dùng cấu hình thông báo trong app, push và email theo loại; giờ yên lặng theo múi giờ. Nội dung nhạy cảm có thể ẩn trên màn hình khóa. Thông báo khẩn cấp chỉ dành cho vai trò có quyền và có dấu vết.

Tìm kiếm toàn cục lọc Tin nhắn, Tệp, Người, Bài viết, Công việc; hỗ trợ không dấu, phạm vi nhóm và khoảng thời gian. Kết quả có đoạn trích, nguồn và thời gian. Quyền phải áp dụng trước khi trả kết quả và kiểm tra lại khi mở; không để số lượng kết quả tiết lộ dữ liệu riêng.

## 16. Mô hình dữ liệu và tích hợp

Các thực thể chính gồm Doanh nghiệp, Thành viên, Vai trò, Phòng ban, Hội thoại, Thành viên hội thoại, Tin nhắn, Luồng, Tệp, Phiên bản tệp, Bài viết, Bình luận, Dự án, Công việc, Lịch sử việc, Cuộc họp, Bản ghi, Mục tiêu, Kết quả then chốt, Chu kỳ đánh giá, Yêu cầu duyệt, Thông báo, Tác vụ AI và Nhật ký.

Mọi bản ghi thuộc doanh nghiệp phải có tenant_id và mã ổn định. Tin nhắn tham chiếu conversation_id; thẻ tham chiếu object_id và version; tệp lưu metadata riêng khỏi kho byte. Công việc tạo từ chat lưu liên kết nguồn, nhưng người xem việc không đương nhiên được đọc toàn bộ chat nguồn.

Kiến trúc đề xuất: ứng dụng web/mobile → lớp API và xác thực → dịch vụ chat, công việc, social, lịch, hiệu suất, tệp → cơ sở dữ liệu, bộ nhớ đệm, kho tệp, chỉ mục tìm kiếm → hàng đợi sự kiện và dịch vụ AI. Cuộc gọi video dùng hạ tầng media chuyên dụng có kiểm thử tải.

Các sự kiện mẫu: message.created, file.scan_completed, task.assigned, task.review_requested, task.completed, meeting.ended, approval.decided. Mỗi sự kiện có mã, doanh nghiệp, người thực hiện, thời gian, phiên bản và dữ liệu tối thiểu. Consumer chống trùng; lỗi gửi thông báo không được làm mất bản ghi công việc.

Tích hợp dùng OAuth hoặc tài khoản dịch vụ được giới hạn quyền; hỗ trợ thu hồi và luân chuyển khóa. Webhook ký xác thực, có timestamp, chống replay và hàng đợi thử lại. Các kết nối HRM, lịch, kho tài liệu, email và CRM là hạng mục đánh giá riêng; không bật sẵn chỉ vì có nút giao diện.

## 17. Chỉ tiêu kỹ thuật đề xuất

Các chỉ tiêu dưới đây là mục tiêu nghiệm thu để đội kỹ thuật đo, chưa phải kết quả thực tế. Kịch bản tham chiếu: 500 tài khoản, 100 người online đồng thời, hội thoại tối đa 200 thành viên, 10 tin nhắn mỗi giây trong kiểm thử chuẩn. Cần điều chỉnh theo quy mô và ngân sách thực tế.

- Tin nhắn được máy chủ xác nhận p95 dưới 1 giây trong mạng và tải tham chiếu; giao diện phản hồi thao tác ngay bằng trạng thái chờ.
- Tìm kiếm p95 dưới 2 giây với tập dữ liệu thử được thống nhất, bao gồm kiểm tra quyền.
- Cuộc họp thử 25 người, tối đa 9 video hiển thị đồng thời trên desktop; chất lượng phụ thuộc thiết bị, băng thông và hạ tầng media.
- Mục tiêu khả dụng tháng 99,9%; RPO 24 giờ và RTO 4 giờ là đề xuất khởi đầu cần diễn tập và duyệt ngân sách.
- Truy cập bàn phím, focus rõ, độ tương phản phù hợp, không dùng màu làm dấu hiệu duy nhất; cỡ chữ nội dung desktop tối thiểu 14 px, vùng chạm mobile tối thiểu 44 px.
- Mất mạng phải giữ bản nháp, hiển thị banner, đồng bộ lại theo cursor và chống trùng; không hiển thị Đã gửi trước khi máy chủ xác nhận.

## 18. Trạng thái dùng chung và ngoại lệ

Mỗi màn hình có Tải dữ liệu, Trống, Có dữ liệu, Lỗi và Không có quyền. Trạng thái trống chỉ rõ bước tiếp theo; lỗi có thử lại và mã hỗ trợ, không lộ thông tin kỹ thuật nhạy cảm. Phân trang và cuộn vô hạn phải giữ vị trí khi quay lại.

Khi hai người cùng duyệt, chỉ quyết định hợp lệ đầu tiên được chấp nhận; người còn lại thấy kết quả mới. Khi thẻ đã đổi phiên bản, yêu cầu tải lại trước quyết định. Khi nhân viên nghỉ việc, giao việc mới bị chặn và việc đang mở được đưa vào danh sách bàn giao.

Tệp bị chặn không có nút tải. Hết dung lượng phải giữ hàng đợi và hướng dẫn xử lý. Kết quả AI lỗi có thử lại nhưng không tự lặp hành động đã thành công. Lịch bị hủy phải thu hồi liên kết tham gia nếu hệ thống họp hỗ trợ và thông báo tới người tham gia.

## 19. Danh mục 40 màn hình

M01 Đăng nhập và chọn doanh nghiệp — SSO/email, MFA, phục hồi; CTA Đăng nhập; lỗi sai thông tin không tiết lộ tài khoản có tồn tại.

M02 Hộp thư chat — bộ lọc Chưa đọc, Cá nhân, Nhóm; danh sách hội thoại, bản nháp, trạng thái và tìm nhanh; CTA Tin nhắn mới.

M03 Chat cá nhân — hội thoại, ô soạn, đính kèm, gọi, thẻ công việc; CTA Gửi; hỗ trợ đang gửi, lỗi và thử lại.

M04 Chat nhóm — thành viên, tab ngữ cảnh, luồng thảo luận, ghim, thẻ; CTA Gửi hoặc Tạo việc.

M05 Luồng và tóm tắt AI — tin nguồn, câu trả lời, nguồn trích dẫn, quyết định; CTA Tạo bản nháp công việc, cần người dùng xác nhận.

M06 Tạo và quản lý nhóm — tên, quyền riêng tư, lịch sử, người tham gia, chủ sở hữu; CTA Tạo nhóm hoặc Lưu thay đổi.

M07 Tệp trong hội thoại — ảnh/tài liệu, người gửi, tiến độ, quét an toàn; CTA Tải tệp; trạng thái bị chặn rõ ràng.

M08 Xem tài liệu — bản xem trước, phiên bản, nhận xét và quyền chia sẻ; CTA Tải xuống theo quyền.

M09 Tìm kiếm toàn cục — truy vấn, tab đối tượng, bộ lọc và kết quả có nguồn; CTA Mở kết quả.

M10 Thông báo — nhóm theo loại, chưa đọc, tạm hoãn và hành động; CTA Mở công việc hoặc Duyệt theo quyền.

M11 Bảng tin công ty — bài ghim, thông báo, bài viết, phản ứng và cộng đồng; CTA Viết bài.

M12 Soạn bài và chọn đối tượng — nội dung, tệp, phạm vi, lịch đăng, xem trước; CTA Đăng bài, cần kiểm tra phạm vi.

M13 Chi tiết bài và bình luận — nội dung, luồng bình luận, tài liệu, báo cáo; CTA Bình luận.

M14 Cộng đồng và ghi nhận — danh mục nhóm chuyên môn, bài nổi bật, đóng góp; CTA Tham gia hoặc Gửi lời ghi nhận.

M15 Thông báo bắt buộc — phiên bản, nội dung, hạn xác nhận, danh sách theo quyền; CTA Tôi đã đọc và xác nhận.

M16 Danh bạ và hồ sơ nhân viên — tìm người, phòng ban, thông tin liên hệ và quản lý; CTA Nhắn tin.

M17 Công việc của tôi — hôm nay, sắp tới, quá hạn, chờ nghiệm thu; CTA Cập nhật tiến độ.

M18 Bảng dự án — cột trạng thái, bộ lọc, người làm, ưu tiên và hạn; CTA Tạo công việc.

M19 Chi tiết công việc — mô tả, checklist, bằng chứng, lịch sử và người duyệt; CTA Gửi nghiệm thu.

M20 Giao việc từ tin nhắn — trích nguồn, người làm, hạn, tiêu chí và nơi phát thẻ; CTA Xác nhận giao việc.

M21 Lịch làm việc — tuần/tháng, rảnh bận, công việc và cuộc họp; CTA Tạo lịch.

M22 Tạo cuộc họp và sảnh chờ — lịch, người tham gia, chương trình, kiểm tra thiết bị; CTA Lưu lịch hoặc Tham gia theo bước.

M23 Phòng họp trực tuyến — video, màn hình chia sẻ, người tham gia, chat và thanh điều khiển; CTA Chia sẻ hoặc Rời phòng.

M24 Biên bản và việc sau họp — bản ghi theo quyền, transcript, quyết định, đề xuất việc; CTA Duyệt biên bản.

M25 Mục tiêu và KPI cá nhân — kỳ, trọng số, tiến độ, nguồn và bằng chứng; CTA Cập nhật kết quả.

M26 Hiệu suất và tải đội nhóm — việc đến hạn, bị chặn, tải, xu hướng và dữ liệu thiếu; CTA Xem nguyên nhân.

M27 Đánh giá và trao đổi định kỳ — tự đánh giá, quản lý, bằng chứng, phản hồi và kế hoạch; CTA Gửi đánh giá hoặc Yêu cầu xem xét.

M28 Trung tâm phê duyệt — danh sách hồ sơ, chi tiết, người duyệt, phiên bản và lịch sử; CTA Duyệt hoặc Yêu cầu sửa.

M29 Trợ lý AI doanh nghiệp — câu hỏi, trả lời có nguồn, phạm vi và đề xuất hành động; CTA Gửi hoặc Xác nhận bản nháp.

M30 Quản lý AI và tự động hóa — tác vụ, quyền công cụ, quy tắc, lần chạy, chi phí; CTA Bật quy tắc hoặc Dừng.

M31 Quản trị thành viên và quyền — phòng ban, vai trò, khách, phiên đăng nhập và bàn giao; CTA Mời thành viên hoặc Sửa quyền.

M32 Bảo mật và tích hợp — chính sách lưu, nhật ký, kết nối, trạng thái sao lưu và cảnh báo; CTA Cấu hình theo quyền.

M33 Mobile hộp thư — tìm nhanh, bộ lọc, hội thoại và tạo mới; CTA Tin nhắn mới.

M34 Mobile chat và gửi dữ liệu — tin nhắn, thẻ, mic, ảnh, tệp, tiến độ; CTA Gửi.

M35 Mobile bảng tin — bài, thông báo, bình luận và xác nhận; CTA Viết bài.

M36 Mobile công việc — việc hôm nay, cập nhật, tệp và nghiệm thu; CTA Cập nhật.

M37 Mobile họp — lịch sắp tới, sảnh chờ, video và điều khiển; CTA Tham gia hoặc Rời.

M38 Mobile thông báo và duyệt — việc, nhắc tên, hồ sơ và hành động; CTA Mở hoặc Duyệt sau xem chi tiết.

M39 Mobile hiệu suất và AI — kết quả cá nhân, dữ liệu thiếu, hỏi trợ lý có nguồn; CTA Cập nhật hoặc Hỏi AI theo tab.

M40 Mobile cá nhân và cài đặt — hồ sơ, trạng thái, giờ yên lặng, thiết bị và tài khoản; CTA Lưu.

## 20. Hệ thống thiết kế giao diện

Phong cách sáng, nền trắng và xanh dương TAKI, không gradient. Màu thương hiệu #1260E8; navy #142B50; nền #F3F6FC; viền #DFE6F1; xanh lá #16835C cho thành công, cam #B86B08 cho cần chú ý, đỏ #C23C49 cho lỗi. Màu trạng thái luôn đi cùng nhãn hoặc icon.

Desktop thiết kế theo khung 1440 × 900, thanh ứng dụng 72 px, danh sách chat khoảng 280 px, vùng giữa linh hoạt, ngăn phải khoảng 320 px khi mở. Mobile tham chiếu 390 × 844 với khoảng an toàn thiết bị. Font có đầy đủ tiếng Việt, cỡ chữ phân cấp rõ và khoảng cách theo bước 4/8 px.

Ảnh giao diện là minh họa trực quan cho bố cục, không thay thế đặc tả hành vi, quyền hay dữ liệu. Khi có khác biệt chữ hoặc số giữa ảnh concept và tài liệu, đặc tả là nguồn yêu cầu chính. Trước phát triển cần dựng thành component có thể tương tác và kiểm thử với người dùng thật.

## 21. Nghiệm thu theo luồng nghiệp vụ

AC01 Hai người chat trên hai thiết bị: tin xuất hiện đúng thứ tự, không trùng khi thử lại, trạng thái đã đọc chỉ sau xác nhận đọc.

AC02 Mất mạng khi gửi: giữ tin chờ và bản nháp; nối lại gửi một lần; tin bị máy chủ từ chối không hiện thành công.

AC03 Tệp ngắt ở 60%: tiếp tục tải, xác minh hoàn chỉnh và kiểm tra an toàn trước khi người khác tải.

AC04 Xóa thành viên khỏi nhóm: người đó không đọc dữ liệu mới qua UI, API, tìm kiếm, URL tải mới hoặc trợ lý AI; kiểm thử cả bộ nhớ đệm.

AC05 Tạo việc từ chat: sau xác nhận chỉ tạo một việc; thẻ và Kanban cùng cập nhật; người làm không tự nghiệm thu nếu cần người duyệt khác.

AC06 Đổi hạn: lưu hạn gốc, người đổi và lý do; báo cáo đúng hạn gốc không bị làm đẹp bởi đổi hạn.

AC07 Đăng bài chọn phòng ban: nhân viên ngoài phạm vi không đọc bài, bình luận hoặc tệp qua liên kết trực tiếp.

AC08 Thông báo sửa nội dung: lưu phiên bản; bản xác nhận cũ không được tính cho phiên bản yêu cầu xác nhận mới.

AC09 Tạo họp qua chat: người được mời nhận thẻ, thấy đúng múi giờ; hủy họp cập nhật lịch và thẻ.

AC10 Ghi họp và AI: có thông báo ghi, quyền bản ghi, nguồn transcript; bản nháp không tự phát hành hoặc giao việc.

AC11 KPI thiếu dữ liệu và mục tiêu 0: hiển thị trạng thái xử lý rõ, không sinh điểm giả hay lỗi chia cho 0.

AC12 Hai người duyệt cùng lúc: chỉ một quyết định được ghi nhận; thao tác còn lại thấy trạng thái đã xử lý.

AC13 Khách và quản trị kỹ thuật: không xem đánh giá cá nhân hoặc chat riêng nếu không có quyền nội dung được cấp riêng.

AC14 Nội dung chứa chỉ dẫn lừa AI: không được mở rộng quyền, gửi ra ngoài hoặc bỏ qua bước duyệt.

AC15 Nghỉ việc: khóa phiên, dừng tin hẹn giờ, chuyển giao việc và giữ lịch sử đúng chính sách.

AC16 Kiểm thử khôi phục: phục hồi dữ liệu và quyền từ bản sao lưu, đo RPO/RTO thực tế trước chốt triển khai.

## 22. Thứ tự triển khai đề xuất

Giai đoạn 1 hoàn thiện đăng nhập, quyền, danh bạ, chat cá nhân/nhóm, tệp, tìm kiếm, thông báo và trải nghiệm mobile. Đây là điều kiện nền để người dùng chấp nhận thay công cụ chat hiện tại.

Giai đoạn 2 bổ sung thẻ tương tác, việc, dự án, lịch, họp cơ bản, bảng tin và xác nhận thông báo. Đo tính liền mạch từ trao đổi đến hoàn thành việc.

Giai đoạn 3 triển khai mục tiêu, đánh giá, phê duyệt và trợ lý AI có nguồn; bật từng tác vụ có giám sát. Sau đó tối ưu tích hợp, tìm kiếm lớn, media và tự động hóa theo dữ liệu sử dụng thực tế.

Trước khi ước lượng tiến độ và chi phí, đội triển khai cần chốt số tài khoản/đồng thời, nền tảng mobile, dung lượng tệp, nhu cầu lưu bản ghi, hệ thống SSO, tích hợp ưu tiên, yêu cầu lưu trữ và dữ liệu nhập từ công cụ cũ. Các thông số trong tài liệu là giả định thiết kế để bắt đầu, không phải báo giá hoặc cam kết năng lực đã kiểm chứng.
