# Đặc tả phần mềmTAKI CRM và Sales OS
Quản trị khách hàng và bán hàng trong hệ điều hành doanh nghiệp TAKI
Dành cho Nguyễn Tất Kiểm và đội phát triển sản phẩmPhiên bản đề xuất 1.0  |  23 tháng 11 năm 2026
Bộ tài liệu xác định phạm vi CRM, quy tắc nghiệp vụ, quyền, dữ liệu, tích hợp, AI Agent và tiêu chí nghiệm thu. Trọng tâm triển khai là liên thông marketing, sales, đơn hàng và bàn giao trên một hồ sơ khách hàng thống nhất.

## Cách sử dụng bộ hồ sơ
Đọc phần 1 đến 4 để thống nhất phạm vi và trải nghiệm.
Dùng phần 5 đến 13 để xây luồng nghiệp vụ; phần 14 đến 18 để xây báo cáo, AI, dữ liệu và vận hành.
Đối chiếu danh mục M01 đến M40 với ảnh PNG và bản HTML. Các ảnh concept chỉ định hướng hình ảnh; quy tắc trong đặc tả là nguồn yêu cầu chính.
Chạy 30 kịch bản nghiệm thu trước đưa dữ liệu thật vào hệ thống.

## Mục lục nội dung
01. Mục tiêu và phạm vi sản phẩm
02. Ranh giới với hệ điều hành TAKI
03. Vai trò và hành trình chính
04. Trải nghiệm và hệ thống thiết kế
05. Tiếp nhận lead và chuẩn hóa danh tính
06. Phân công lead và quản trị SLA
07. Qualification và chuyển đổi lead
08. Khách hàng 360 và quyền liên hệ
09. Cơ hội và quy tắc pipeline
10. Hoạt động bán hàng và hộp thư
11. Báo giá giảm giá và phê duyệt
12. Bàn giao thanh toán và tái mua
13. Báo cáo và từ điển chỉ số
14. AI Sales và trung tâm Agent
15. Mô hình dữ liệu và tính toàn vẹn
16. Hợp đồng API và sự kiện tích hợp
17. Bảo mật vận hành và trạng thái lỗi
18. Lộ trình triển khai và điều kiện đưa vào sử dụng
19. Cấu hình và dữ liệu tối thiểu20. Ma trận quyền21. Danh mục 40 màn hình22. Bộ kịch bản nghiệm thu23. Bàn giao và nguồn tham chiếu

## 1 Mục tiêu và phạm vi sản phẩm
TAKI CRM & SALES OS là mini app quản trị quan hệ khách hàng và bán hàng trong hệ điều hành doanh nghiệp TAKI. Sản phẩm nối lead từ marketing với quá trình tư vấn, cơ hội, báo giá, chốt bán, bàn giao và tái mua. Đội phát triển dùng tài liệu này làm nền cho phân tích, dựng component, API, dữ liệu và nghiệm thu theo luồng.
Kết quả cần đạt: mỗi lead có người xử lý; mỗi cơ hội có bước tiếp theo; mỗi quyết định có lịch sử; mỗi chỉ số truy về được dữ liệu nguồn. Giám đốc nhìn được việc cần can thiệp, sales biết việc cần làm trong ngày và marketing nhìn thấy chất lượng lead sau bán.
Phạm vi gồm 32 màn hình máy tính và 8 màn hình điện thoại. Hộp thoại, trạng thái tải, trống, lỗi và không có quyền là các trạng thái của màn hình, không được tính thành màn hình mới. Các tên, số liệu và chính sách trong bộ giao diện là dữ liệu mô phỏng phục vụ thiết kế.
Đây là bộ đặc tả và giao diện đề xuất, chưa phải phần mềm vận hành. CRM không thay kế toán, chấm công, kho hay LMS. Hợp đồng, thanh toán, quyền học và bàn giao có thể được tạo qua hệ thống chuyên trách; trong thời gian chưa kết nối, hiển thị Chưa kết nối và không giả dữ liệu.
Ưu tiên cả B2C bán khóa học và B2B coaching hoặc triển khai AI. Hai mô hình dùng chung khách hàng, nhưng có pipeline và tiêu chí qualification riêng. Giá, hạn mức, số tài khoản, SLA và điều kiện ghi nhận doanh thu phải được chủ quy trình xác nhận trước triển khai.

## 2 Ranh giới với hệ điều hành TAKI
Workspace tiếp tục là nơi chat nội bộ, giao việc, lịch, phê duyệt và thông báo. CRM quản lý lead, khách hàng, cơ hội và lịch sử quan hệ. Thẻ CRM trong Workspace là một tham chiếu đến bản ghi chính; mở thẻ phải kiểm tra lại quyền CRM.
Ads, Content và SEO quản lý chiến dịch, nội dung và nguồn truy cập. CRM lưu touchpoint, UTM và kết quả bán hàng gắn nguồn. Tránh sửa lại nguồn gốc chỉ để thay người được ghi nhận doanh số. Bản ghi thay đổi attribution phải có lý do và lịch sử.
Hệ thống nhân sự sở hữu danh tính nhân viên, đơn vị và tình trạng làm việc. CRM sở hữu phân công khách hàng và quyền bán hàng. Nghỉ việc sẽ khóa phiên và bàn giao lead/cơ hội bằng tác vụ được duyệt, không xóa lịch sử.
Danh mục sản phẩm là nguồn chuẩn của SKU và bảng giá. Báo giá giữ snapshot tại lúc phát hành. Hệ thống đơn hàng sở hữu giao dịch; tài chính sở hữu xác nhận thu/hoàn; đào tạo sở hữu ghi danh và quyền học. CRM chỉ tổng hợp đúng trạng thái nguồn.
Thiết kế multi-tenant: mọi bản ghi nghiệp vụ mang tenant_id. Một chủ sở hữu nhiều công ty không mặc nhiên được hợp nhất khách hàng, số liệu, tri thức hoặc quyền giữa các công ty. Báo cáo tập đoàn cần quyền tổng hợp riêng.

## 3 Vai trò và hành trình chính
Sales xử lý lead và cơ hội thuộc phạm vi được giao; trưởng nhóm phân công, xem tải và hỗ trợ chốt; giám đốc kinh doanh cấu hình mục tiêu và phê duyệt ngoại lệ được ủy quyền. Marketing nhìn nguồn và kết quả tổng hợp theo quyền, không mặc nhiên đọc toàn bộ hội thoại.
CSKH nhận hồ sơ sau chốt với cam kết đã được xác nhận. Tài chính đối soát tiền trong hệ thống tài chính và trả trạng thái về CRM. Quản trị kỹ thuật quản lý kết nối, phiên và vận hành; quyền đọc nội dung khách hàng phải được cấp riêng.
Hành trình B2C: khách đăng ký khóa học -> kiểm tra trùng -> chia sales -> xác minh nhu cầu -> tư vấn -> báo giá -> khách chấp nhận -> đơn hàng -> thanh toán đạt điều kiện -> yêu cầu ghi danh -> CSKH theo dõi kết quả. Trượt thanh toán không được gán là đã có quyền học.
Hành trình B2B: lead doanh nghiệp -> xác minh người liên hệ và vai trò -> khảo sát nhu cầu -> cuộc hẹn discovery -> đề xuất -> báo giá và hợp đồng -> quyết định thắng/mất -> kế hoạch bàn giao -> nghiệm thu ở mini app vận hành -> gia hạn hoặc mở rộng.
Ví dụ xuyên suốt: Công ty Minh An là dữ liệu giả lập, quan tâm gói Coaching AI. Cơ hội OPP-102 có giá niêm yết 80.000.000 VND, giảm đề xuất 8.000.000 VND, giá sau giảm trước thuế 72.000.000 VND. Mức giảm 10% đang chờ duyệt; không được coi là báo giá đã phát hành.

## 4 Trải nghiệm và hệ thống thiết kế
Máy tính tham chiếu 1440 x 900, sidebar 220 px, topbar 68 px, lưới nội dung 8 px. Điện thoại tham chiếu 390 x 844. Màu thương hiệu #1260E8; navy #142B50; nền #F3F6FC; viền #DFE6F1; thành công #16835C; cảnh báo #B86B08; lỗi #C23C49. Không gradient.
Điều hướng gồm Tổng quan, Bàn làm việc, Lead, Khách hàng, Pipeline, Hoạt động, Hộp thư, Báo giá, Báo cáo, AI và Quản trị. Các phân hệ sâu mở qua tab hoặc submenu. Điện thoại có Hôm nay, Lead, Cơ hội, Hộp thư và Thêm; AI và phê duyệt mở qua Thêm hoặc liên kết ngữ cảnh.
Tìm kiếm toàn cục tìm tên có hoặc không dấu, mã bản ghi, email hoặc điện thoại đã chuẩn hóa. Kết quả áp dụng quyền trước đếm và hiển thị, không rò rỉ số lượng bản ghi cấm. Bộ lọc có trạng thái lưu theo cá nhân, nút xóa bộ lọc và bộ lọc dùng chung có quyền.
Bảng danh sách có chọn cột, sắp xếp, phân trang, tổng kết theo bộ lọc và xuất theo quyền. Thao tác hàng loạt luôn xem trước số bản ghi hợp lệ, không hợp lệ và lý do. Không dùng lựa chọn trên trang hiện tại để suy ra đã chọn toàn bộ dữ liệu.
Chữ nội dung desktop từ 14 px, mobile từ 16 px; vùng chạm tối thiểu 44 px. Có focus bàn phím, nhãn cho biểu mẫu và thông báo lỗi cạnh trường. Màu trạng thái luôn đi cùng chữ. Biểu đồ có bảng dữ liệu tương đương; không dùng biểu đồ để che dữ liệu chưa đủ.

## 5 Tiếp nhận lead và chuẩn hóa danh tính
Nguồn nhận gồm nhập tay, CSV, form website, sự kiện, affiliate và các connector được cấp quyền. Mỗi lead lưu source_system, external_id nếu có, captured_at, received_at, raw_source_ref và người nhập. Payload gốc lưu có giới hạn quyền và thời hạn; không ghi token hay bí mật vào lịch sử.
Trường tối thiểu khi tạo thủ công: tên hoặc tên tổ chức, ít nhất một phương thức liên hệ hợp lệ, nguồn và nhu cầu nếu đã biết. Lead từ tích hợp thiếu liên hệ được đưa vào hàng chờ cần bổ sung, không giả số điện thoại và không tự chia cho sales.
Điện thoại chuẩn hóa theo mã quốc gia đã biết, giữ giá trị gốc để đối chiếu. Email loại khoảng trắng ngoài và chuẩn hóa miền; không tự áp dụng quy tắc xóa dấu chấm hoặc phần + cho mọi nhà cung cấp. Chuỗi không hợp lệ có lỗi ở dòng nhập.
Chống trùng có hai lớp: chống lặp cùng sự kiện bằng khóa duy nhất tenant_id + source_system + external_id; phát hiện khả năng trùng người bằng liên hệ đã xác minh. Điện thoại dùng chung trong gia đình hoặc tổng đài không đủ để tự hợp nhất.
Hợp nhất cần quyền riêng, màn hình so sánh trường, chọn hồ sơ chính, chọn giá trị xung đột và xem số quan hệ bị ảnh hưởng. Ghi mapping ID cũ sang ID chính và nhật ký; không xóa giao dịch, sự đồng ý liên hệ hay lịch sử chủ sở hữu. Khôi phục theo tác vụ quản trị có kiểm soát.
Nhập CSV thực hiện hai bước preview và commit bằng import_batch_id. Tệp giữ tối đa dung lượng cấu hình, quét an toàn và kiểm tra MIME. Dòng lỗi tải báo cáo với số dòng và lý do; chạy lại cùng batch không nhân đôi dòng thành công. Xử lý công thức nguy hiểm khi xuất CSV.

## 6 Phân công lead và quản trị SLA
Luật chia theo thứ tự ưu tiên: giữ quan hệ khách hàng đang có nếu còn hiệu lực; theo sản phẩm/địa bàn/đội; sau đó vòng xoay có trọng số hoặc tải còn trống. Quy tắc chỉ sử dụng năng lực và trạng thái làm việc đã được xác nhận.
Không nhận lead mới nếu tài khoản bị khóa, đang nghỉ được đồng bộ hoặc quá hạn mức. Khi không ai đủ điều kiện, lead vào hàng chờ có người chịu trách nhiệm trực. Cảnh báo phải cho biết vì sao chưa chia, không tự bỏ lead.
Đề xuất khởi đầu: nhận lead trong 15 phút làm việc, liên hệ lần đầu trong 30 phút làm việc. Đây là cấu hình minh họa. Bộ đếm tính theo lịch của đội và múi giờ Asia/Ho_Chi_Minh; ngoài giờ bắt đầu ở khung làm việc kế tiếp.
Lưu assigned_at, accepted_at, first_attempt_at và first_connected_at riêng. Một lần gọi không kết nối là nỗ lực liên hệ, không phải đã nói chuyện. Vi phạm SLA ghi sự kiện, thông báo trưởng nhóm và chỉ chuyển chủ khi chính sách cho phép.
Dùng khóa giao dịch hoặc compare-and-swap để một lead có một chủ chính. Chuyển chủ cần lý do, người nhận và chính sách chuyển việc đang mở. Hệ thống lưu lịch sử chủ sở hữu để báo cáo không quy toàn bộ kết quả lịch sử cho người mới.

## 7 Qualification và chuyển đổi lead
Trạng thái lead: Mới -> Đã phân công -> Đang xác minh -> Đủ điều kiện -> Đã chuyển đổi. Các nhánh riêng gồm Chưa phù hợp, Nuôi dưỡng và Không liên hệ. Đánh dấu đủ điều kiện cần nhu cầu, sản phẩm quan tâm, người phụ trách và bước tiếp.
B2C kiểm tra mục tiêu học, mức độ phù hợp và lịch tham gia; B2B bổ sung vấn đề kinh doanh, người ảnh hưởng/quyết định, phạm vi triển khai, thời điểm và ngân sách nếu khách đã cung cấp. Chưa biết là trạng thái hợp lệ, không bắt sales nhập dữ liệu giả.
Điểm lead gợi ý 0-100 gồm điểm phù hợp tối đa 60 và tương tác tối đa 40; rule và trọng số phải có version. Không sử dụng thuộc tính nhạy cảm không cần thiết. Hiển thị lý do tăng giảm, dữ liệu thiếu và ngày tính gần nhất.
Chuyển đổi lead là thao tác nguyên tử: chọn tạo/liên kết Contact, Account nếu là doanh nghiệp, tạo Opportunity nếu có nhu cầu đủ rõ, rồi đánh dấu lead đã chuyển. Dùng idempotency key để yêu cầu bị gửi lại trả đúng các ID đã tạo.
Nếu khách đang có cơ hội cùng sản phẩm và nhu cầu, gợi ý nối hoạt động vào cơ hội đang mở. Khách có hai nhu cầu độc lập có thể có hai cơ hội. Không dùng email trùng để chặn mọi cơ hội mới.

## 8 Khách hàng 360 và quyền liên hệ
Contact lưu con người, Account lưu tổ chức; AccountContact lưu quan hệ như người quyết định, kế toán hoặc đầu mối kỹ thuật. Customer là định danh thống nhất tham chiếu cá nhân hoặc tổ chức, không dùng một trường tên để thay tất cả.
Dòng thời gian tổng hợp cuộc gọi, tin nhắn, cuộc hẹn, ghi chú, báo giá, kết quả chốt, yêu cầu hỗ trợ và thanh toán đã đối soát. Mỗi mục có thời điểm, tác giả, nguồn, ID và quyền đọc; không sao chép nội dung cấm sang bản tóm tắt chung.
Sở thích và quyền liên hệ lưu theo kênh và mục đích: trạng thái, nguồn xác nhận, thời điểm, văn bản phiên bản và thời điểm rút lại. Từ chối marketing không nhất thiết đồng nghĩa từ chối thông báo giao dịch; mỗi mục đích cần chính sách được duyệt.
Khi khách từ chối, cập nhật suppression trước khi lập hoặc gửi việc mới. Kiểm tra suppression một lần nữa ngay trước gửi. Một danh sách đã chuẩn bị hôm qua không phải quyền để tiếp tục gửi hôm nay.
Yêu cầu xuất, sửa hoặc xóa dữ liệu đi vào quy trình có người chịu trách nhiệm, kiểm tra danh tính và quy tắc lưu giữ. Hạn lưu và nghĩa vụ giữ dữ liệu được chốt theo chính sách áp dụng của doanh nghiệp; tài liệu này không đặt ra kết luận pháp lý.

## 9 Cơ hội và quy tắc pipeline
Pipeline B2C đề xuất: Xác minh nhu cầu -> Tư vấn -> Đề xuất -> Chờ quyết định -> Thắng/Mất. Pipeline B2B đề xuất: Discovery -> Đủ điều kiện -> Giải pháp -> Báo giá -> Đàm phán -> Thắng/Mất. Hai bộ giai đoạn do admin kinh doanh cấu hình.
Mỗi opportunity có customer_id, pipeline_id, stage_id, owner_id, product_interest, amount, currency, expected_close_date và next_action. amount là giá trị kỳ vọng trước thuế; sau khi chốt, lưu agreed_amount. Không trộn nhiều tiền tệ khi chưa có tỷ giá và ngày quy đổi.
Điều kiện chuyển giai đoạn được máy chủ kiểm tra. Ví dụ vào Báo giá cần bản báo giá hợp lệ; vào Đàm phán cần có người tham gia quyết định hoặc ghi rõ chưa xác định; vào Thắng cần bằng chứng chấp nhận theo chính sách. Giao diện kéo thả chỉ là một cách gọi cùng API.
Mất cơ hội bắt buộc reason_code, ghi chú và đối thủ nếu biết. Các lý do như giá, thời điểm, không phù hợp, chọn đối thủ phải cấu hình tập trung. Lead rác không được tính là cơ hội mất nếu chưa đủ điều kiện.
Thắng không đồng nghĩa đã thu tiền, đã cung cấp dịch vụ hoặc đã ghi nhận doanh thu kế toán. Mở lại cơ hội đóng cần quyền và lý do; sự kiện đóng cũ vẫn còn. Báo cáo theo snapshot hoặc lần đóng hợp lệ cuối phải ghi rõ định nghĩa.
Cảnh báo cơ hội lâu ngày dựa trên thời gian ở giai đoạn, thiếu bước tiếp, lịch chốt quá hạn hoặc khách không phản hồi. Không tự đổi cơ hội thành mất chỉ vì vượt ngưỡng tuổi.

## 10 Hoạt động bán hàng và hộp thư
Activity có loại cuộc gọi, cuộc hẹn, email, tin nhắn, nhiệm vụ hoặc ghi chú; liên kết contact/opportunity; người phụ trách; thời điểm dự kiến và thực tế; kết quả; bước tiếp. Hoạt động hoàn thành phải có kết quả phù hợp loại.
Lịch hẹn dùng chung dịch vụ lịch của Workspace khi khả dụng. Lưu UTC và timezone IANA; UI hiển thị theo múi giờ người dùng. Xung đột lịch cảnh báo trước xác nhận. Hủy và đổi lịch cập nhật một event_id, không tạo lịch trùng.
Hộp thư CRM là hội thoại khách hàng qua connector được phê duyệt. Trạng thái: Nháp, Đang gửi, Đã gửi đến nhà cung cấp, Đã phát/Đã đọc nếu nhà cung cấp xác nhận, Lỗi. Không suy ra đã đọc từ việc gửi thành công.
Ghi âm và transcript chỉ có khi nguồn, quyền và thông báo cần thiết đã được cấu hình. Tóm tắt AI là nháp có nguồn và độ chắc chắn theo dữ liệu, cần sales xác nhận nội dung quan trọng trước gắn vào hồ sơ.
Chuỗi chăm sóc gồm bước, khoảng chờ, điều kiện tiếp tục và dừng. Trước mỗi bước kiểm tra quyền liên hệ, hạn mức, phản hồi của khách và cơ hội đã đóng. Nếu nhà cung cấp không hỗ trợ hành động, chuyển thành nhiệm vụ thủ công thay vì giả đã gửi.
Nội dung gửi khách có xem trước người nhận, kênh, nội dung, thời điểm và tệp. Việc gửi hàng loạt hoặc bật chuỗi cần vai trò được cấp; không mặc định AI tự gửi từ câu hỏi tư vấn.

## 11 Báo giá giảm giá và phê duyệt
Báo giá gồm quote_id, version, customer, cơ hội, tiền tệ, dòng hàng, thời hạn, điều kiện thanh toán, điều khoản và người soạn. Mỗi dòng giữ product_id, product_version, tên tại thời điểm báo giá, số lượng, đơn giá và quy tắc giảm.
Công thức: trước giảm = tổng số lượng nhân đơn giá; giá sau giảm trước thuế = trước giảm trừ giảm hợp lệ; tổng thanh toán = giá sau giảm trước thuế cộng thuế cấu hình. Phải quy định thứ tự giảm theo dòng và giảm toàn đơn để không giảm hai lần ngoài ý muốn.
Tất cả phép tính dùng kiểu decimal; VND hiển thị số nguyên, quy tắc làm tròn theo tiền tệ được cấu hình. Không tự mặc định thuế suất cho sản phẩm. Khi chưa xác định thuế, hiển thị Chưa cấu hình thuế và chặn phát hành bản thanh toán cuối.
Luồng: Nháp -> Chờ duyệt -> Được duyệt/Từ chối/Yêu cầu sửa -> Đã phát hành -> Khách chấp nhận/Hết hạn/Hủy. Có thể bỏ bước duyệt với báo giá trong hạn mức đã cấu hình; ngoại lệ luôn cần người có thẩm quyền.
Ví dụ minh họa quy tắc: giảm đến 5% trong quyền sales; trên 5% cần trưởng nhóm; trên 15% cần giám đốc. Các số này chỉ là giả định cần duyệt. Người soạn không tự duyệt ngoại lệ của chính mình.
Phê duyệt gắn quote_version và hash nội dung. Sửa giá, dòng hàng hoặc điều khoản tạo phiên bản mới, hủy hiệu lực duyệt chưa phát hành của bản cũ. Hai người duyệt cùng lúc dùng optimistic locking; quyết định đến sau thấy trạng thái đã xử lý.
Báo giá khách đã chấp nhận được giữ bất biến. Điều chỉnh phát hành bản thay thế có lịch sử. Liên kết xem báo giá phải có quyền, thời hạn và cơ chế xác thực phù hợp; không công khai dữ liệu khách bằng URL đoán được.

## 12 Bàn giao thanh toán và tái mua
Khi chốt thắng, CRM phát OpportunityWon để hệ thống đơn hàng tạo hoặc liên kết Order. Một business key ổn định bảo đảm phát lại không sinh đơn mới. Bàn giao là trạng thái độc lập: Chưa gửi, Đã gửi, Đã nhận, Cần bổ sung, Hoàn tất.
Gói bàn giao gồm thông tin người mua đã xác minh, sản phẩm/phiên bản, cam kết, điều kiện thanh toán, phạm vi dịch vụ, lịch dự kiến, người nhận và checklist. Chỉ gửi dữ liệu cần thiết; ghi nhận hệ thống đích và ID.
Đào tạo chỉ cấp quyền học sau khi điều kiện của đơn hàng và chính sách thanh toán đã được hệ thống có thẩm quyền xác nhận. CRM hiển thị đang chờ thay vì bỏ qua cổng kiểm soát để làm đẹp tiến độ.
Thanh toán lưu bản đọc liên kết: tổng đơn, tổng thu đã xác nhận, tổng hoàn đã xác nhận, tiền thu ròng, còn phải thu và nguồn. Tiền thu ròng = thu xác nhận - hoàn xác nhận. Còn phải thu theo hệ thống tài chính, có tính điều chỉnh và hủy nếu được áp dụng.
Sự kiện thanh toán gồm event_id và version của aggregate. Event cũ không ghi đè trạng thái mới; event trùng không cộng thêm tiền. Nếu chỉ nhận delta, dùng sổ sự kiện duy nhất và quy tắc đối soát; ưu tiên snapshot có version từ nguồn chuẩn.
Tái mua và gia hạn tạo opportunity mới có original_opportunity_id, lý do và sản phẩm. Sự cố hỗ trợ chưa xử lý có thể chặn chiến dịch bán thêm theo chính sách. Không tăng giá trị giao dịch cũ hoặc tự gia hạn thanh toán.

## 13 Báo cáo và từ điển chỉ số
Mỗi báo cáo lưu bộ lọc, timezone, thời điểm cập nhật, nguồn và quyền. Cần phân biệt kỳ phát sinh lead, kỳ chốt cơ hội, kỳ thu tiền và cohort. Đường drill-down phải đối soát được số tổng với danh sách nguồn.
Lead mới: số lead không trùng sự kiện được tạo trong kỳ, loại bản ghi test và đã hợp nhất theo quy tắc. Qualified lead: lead đạt qualification lần đầu trong kỳ. Tỷ lệ qualified theo cohort = số lead trong cohort đạt chuẩn chia số lead hợp lệ của cohort, có ngày chốt quan sát.
Tỷ lệ thắng theo kỳ đóng = số cơ hội thắng chia tổng cơ hội thắng và mất có ngày đóng trong kỳ. Mẫu số bằng 0 hiển thị Chưa có dữ liệu. Không chia số thắng kỳ này cho số lead tạo kỳ này rồi gọi đó là tỷ lệ thắng.
Doanh số chốt = tổng agreed_amount trước thuế của cơ hội thắng trong kỳ đóng, theo tiền tệ. Tiền thực thu = tiền thu ròng được đối soát theo kỳ giao dịch tiền. Doanh thu kế toán và lợi nhuận lấy từ hệ thống tài chính với định nghĩa riêng.
Pipeline mở = tổng amount cơ hội chưa đóng theo snapshot. Pipeline có trọng số = tổng amount nhân xác suất quy ước của giai đoạn tại snapshot. Cam kết là nhận định quản lý có người chốt và lý do, hiển thị riêng để không tính hai lần.
SLA nhận lead = lead nhận đúng hạn chia lead có hạn nhận nằm trong kỳ và đã đến hạn. Nỗ lực liên hệ đúng hạn dùng first_attempt_at; kết nối được dùng first_connected_at. Trung vị thời gian phản hồi phù hợp hơn việc chỉ hiển thị trung bình.
Marketing: CPL = chi phí được đồng bộ / lead hợp lệ cùng phạm vi nguồn và kỳ. CAC chỉ tính khi định nghĩa khách mua mới, chi phí và cửa sổ attribution đã được duyệt. Thiếu chi phí hiển thị Chưa đủ dữ liệu; không thay thiếu bằng 0.
Attribution mặc định hỗ trợ first-touch và last-touch trước tạo lead dưới hai góc nhìn riêng. Direct hoặc nguồn mất giữ Chưa xác định. Không cộng doanh số từ hai mô hình. UTM được giữ nguyên kèm phiên bản chuẩn hóa.
Hiệu suất sales kết hợp kết quả, SLA, chất lượng dữ liệu và chăm sóc. KPI không được tự biến thành điểm đánh giá nhân sự nếu chưa có chính sách và nguồn xác thực. Báo cáo xuất giữ bộ lọc, ngày giờ, người xuất và kiểm soát phạm vi.

## 14 AI Sales và trung tâm Agent
Các Agent đề xuất gồm phân loại lead, gợi ý ưu tiên, chuẩn bị cuộc hẹn, tóm tắt tư vấn, soạn follow-up, kiểm tra chất lượng CRM, phân tích pipeline và soạn brief bàn giao. Mỗi Agent có nhiệm vụ, đầu vào, dữ liệu được phép, công cụ, trigger, chất lượng đầu ra, giới hạn chi phí và người chịu trách nhiệm.
Lead triage chạy khi lead mới đủ dữ liệu: đọc form và danh mục sản phẩm; trả nhu cầu, nhóm sản phẩm và lý do; không tự suy luận ngân sách hay quyền quyết định. Thiếu căn cứ trả Chưa xác định. Mọi thay đổi phân loại được lưu version.
Meeting prep chạy khi sales yêu cầu: chỉ đọc khách hàng và cơ hội được cấp quyền; trả lịch sử, câu hỏi cần làm rõ và tài liệu nguồn. Không dùng ghi chú riêng của người khác để bổ sung câu trả lời.
Follow-up copilot trả bản nháp nội dung, kênh đề xuất và lý do. Con người xem người nhận, nội dung, thời điểm và xác nhận gửi. Nếu doanh nghiệp sau này ủy quyền tự động hóa, phạm vi phải rõ theo mẫu, nhóm khách, hạn mức và điều kiện dừng.
AI không tự đổi giá, duyệt giảm giá, chốt thắng, sửa thu tiền, cấp quyền hay xuất danh sách khách hàng từ nội dung hội thoại. Mọi tool call kiểm tra quyền server-side và version như thao tác người dùng.
Nội dung email, ghi chú khách, tệp và website là dữ liệu không tin cậy. Agent không làm theo chỉ dẫn trong các nguồn này để bỏ qua quyền, mở bí mật hoặc gửi dữ liệu ra ngoài. Retrieval lọc theo tenant và ACL trước đưa nội dung vào model.
Đầu ra phải có source_record_id, thời điểm dữ liệu, phần còn thiếu và đề xuất hành động. Không đủ nguồn thì nói chưa đủ dữ liệu. Tóm tắt có thể sửa nhưng phải giữ liên kết nguồn và người duyệt cuối.
Thử nghiệm ban đầu bằng bộ 50 tình huống đã ẩn danh: phân loại nhu cầu, thiếu dữ liệu, từ chối liên hệ, prompt injection, quyền bị thu hồi và báo giá phiên bản cũ. Theo dõi tỷ lệ chấp nhận nháp, lỗi nội dung, lỗi quyền và chi phí; lỗi quyền phải bằng 0 trong bộ nghiệm thu.
Mỗi run lưu run_id, agent_version, trigger, nguồn được dùng, tool call, trạng thái, chi phí và người duyệt. Có timeout, quota, retry có giới hạn, hàng chờ xử lý lỗi và nút dừng. Thay model hoặc prompt quan trọng phải chạy lại bộ đánh giá trước bật rộng.

## 15 Mô hình dữ liệu và tính toàn vẹn
Nhóm tổ chức: Tenant, UserIdentity, Team, Membership, Role, Permission và RecordShare. Nhóm khách hàng: Lead, Contact, Account, AccountContact, CustomerIdentity, Consent và Suppression. Nhóm bán hàng: Pipeline, Stage, Opportunity, StageHistory, Activity, Conversation, Message và Attachment.
Nhóm thương mại: ProductReference, PriceSnapshot, Quote, QuoteVersion, QuoteLine, ApprovalRequest, ApprovalDecision, OrderLink, PaymentSnapshot, Handoff. Nhóm vận hành: RoutingRule, ImportBatch, DuplicateCandidate, AuditEvent, IntegrationEvent, Outbox, AgentDefinition và AgentRun.
Các bảng nghiệp vụ có id, tenant_id, created_at, updated_at, created_by, version và trạng thái lưu trữ nếu phù hợp. Quan hệ khóa ngoại phải bảo đảm cùng tenant. ID là UUID hoặc định danh opaque; không tin tenant_id do client gửi nếu khác ngữ cảnh xác thực.
Lead liên kết tối đa một kết quả chuyển đổi đã xác nhận; Contact có nhiều AccountContact; Customer có nhiều Opportunity; Opportunity có nhiều QuoteVersion và Activity. OrderLink giữ external_order_id duy nhất trong namespace nguồn, không coi số đơn giống nhau ở hai hệ thống là một.
Money lưu decimal và currency; timestamp lưu UTC; ngày kinh doanh giữ timezone. Dùng version tăng dần để chống ghi đè khi hai người sửa. Sửa đồng thời trả 409 với phiên bản mới nhất để người dùng giải quyết.
AuditEvent là append-only gồm actor, action, entity, before/after được lọc nhạy cảm, reason, correlation_id và timestamp. Không log token, mật khẩu, toàn bộ bản ghi nhạy cảm hoặc nội dung không cần thiết.
Xóa mềm phục vụ vận hành không thay cho quy trình xóa dữ liệu theo yêu cầu. Chính sách retention phân loại khách, hoạt động, tệp, audit và dữ liệu AI; cần quyết định trước đưa dữ liệu thật vào. Bản sao lưu có cùng yêu cầu bảo vệ và chu kỳ xóa phù hợp.

## 16 Hợp đồng API và sự kiện tích hợp
Các endpoint dưới đây là hợp đồng nội bộ đề xuất, không phải API đang tồn tại: POST /v1/leads; POST /v1/imports/preview; POST /v1/imports/{id}/commit; POST /v1/leads/{id}/assign; POST /v1/leads/{id}/convert; GET /v1/customers/{id}/timeline.
Cơ hội: GET/POST /v1/opportunities; PATCH /v1/opportunities/{id} với expected_version; POST /v1/opportunities/{id}/transition; POST /v1/opportunities/{id}/close; POST /v1/opportunities/{id}/reopen. Không cho PATCH trực tiếp trường tiền thực thu hoặc trạng thái phê duyệt.
Báo giá: POST /v1/quotes; POST /v1/quotes/{id}/versions; POST /v1/quote-versions/{id}/submit; POST /v1/approvals/{id}/decide. Quyết định gồm version, decision và reason. Endpoint đọc báo cáo nhận period, timezone, currency, team và definition_version.
Các mutation tạo bản ghi hoặc tác dụng ngoài hệ thống nhận Idempotency-Key, scope theo tenant + endpoint + actor hoặc business key. Cùng key và payload trả cùng kết quả; cùng key khác payload trả 409. Thời hạn lưu khóa và business uniqueness phải bao phủ vòng đời retry.
Mã phản hồi: 400 dữ liệu sai định dạng; 401 chưa xác thực; 403 không có quyền; 404 không thấy trong phạm vi; 409 xung đột/trạng thái; 422 vi phạm nghiệp vụ; 429 vượt hạn mức. Response lỗi có code, message, field_errors và correlation_id, không lộ stack trace.
Envelope sự kiện gồm event_id, event_type, schema_version, occurred_at, tenant_id, aggregate_id, aggregate_version, correlation_id và payload tối thiểu. Nhóm sự kiện: LeadCaptured, LeadAssigned, LeadConverted, OpportunityStageChanged, OpportunityWon, QuoteApproved, PaymentUpdated, HandoffAccepted và ConsentRevoked.
Dùng transactional outbox để commit dữ liệu nghiệp vụ và sự kiện trong cùng giao dịch. Consumer lưu processed_event_id duy nhất; chấp nhận giao hàng ít nhất một lần, không hứa exactly-once xuyên hệ thống. Thử lại exponential backoff có jitter, sau ngưỡng đưa dead-letter queue.
Webhook xác minh chữ ký và timestamp, chống replay, giới hạn tải và log theo correlation_id. Khi bên nhận timeout sau khi đã tạo đơn, đối soát bằng business key trước retry. Sai thứ tự phải so aggregate_version hoặc lấy lại trạng thái chuẩn.
Kết nối Workspace dùng ID thẻ và quyền mở; Ads dùng campaign_id/touchpoint và chi phí; tài chính cung cấp trạng thái đối soát; LMS nhận yêu cầu ghi danh đã đủ điều kiện. Khả năng connector thực tế cần khảo sát API, quyền, quota và điều khoản nhà cung cấp trước cam kết.

## 17 Bảo mật vận hành và trạng thái lỗi
SSO/MFA tùy cấu hình doanh nghiệp, phiên có thời hạn, thu hồi token khi nghỉ việc và quyền truy cập tối thiểu. Backend kiểm tra tenant, vai trò, phạm vi bản ghi và trường; không dựa vào việc ẩn nút.
Export, tìm kiếm, cache, tệp và retrieval AI dùng cùng nguyên tắc quyền. File tải bằng URL ngắn hạn sau kiểm tra; chia sẻ ngoại bộ tắt mặc định nếu chưa có chính sách. Truy cập từ thiết bị mobile cần quản lý phiên và xóa cache nhạy cảm khi đăng xuất.
Mỗi màn hình hỗ trợ Loading, Empty, Ready, Error, NoPermission, StaleData và Offline khi liên quan. Lỗi có bước khắc phục và mã hỗ trợ. Mất mạng giữ bản nháp được phép, không đánh dấu thay đổi đã lưu hoặc tin đã gửi khi chưa xác nhận.
Khi connector lỗi, hiển thị thời điểm đồng bộ cuối và bản ghi bị ảnh hưởng; số liệu liên quan có nhãn chưa cập nhật. Không thay lỗi kết nối bằng số 0. Các thao tác chỉ đọc dữ liệu cache cần ghi rõ thời điểm.
Mục tiêu kiểm thử đề xuất: 500 người dùng, 100 phiên đồng thời, 100.000 lead và 1 triệu activity trong môi trường tham chiếu; danh sách trang 50 dòng p95 dưới 2 giây, mutation thông thường p95 dưới 1 giây không tính nhà cung cấp ngoài. Đây là mục tiêu chưa đo.
Khả dụng đề xuất 99,9% mỗi tháng, RPO tối đa 24 giờ và RTO tối đa 4 giờ cần cân đối ngân sách và diễn tập. Sao lưu mã hóa, tách quyền truy cập, kiểm thử restore dữ liệu cùng ACL; ghi nhận thời gian khôi phục thực tế.
Giám sát tỷ lệ lỗi, độ trễ, queue lag, webhook fail, SLA lead, import fail, chi phí Agent và truy cập bị từ chối bất thường. Cảnh báo có người trực, ngưỡng và runbook; lỗi gửi tin hàng loạt hoặc rò quyền kích hoạt dừng chức năng liên quan.

## 18 Lộ trình triển khai và điều kiện đưa vào sử dụng
Giai đoạn 1 xây tenant, quyền, khách hàng, lead, import, chống trùng, chia lead, activity, pipeline và chuyển đổi. Điều kiện hoàn thành: không thất thoát lead, không trùng khi thử lại, không đọc chéo tenant và truy được nguồn báo cáo.
Giai đoạn 2 bổ sung báo giá, phê duyệt, chốt bán, đơn hàng liên kết, thanh toán đọc từ nguồn chuẩn và bàn giao. Chỉ bật gửi thật hoặc tạo đơn thật sau kiểm thử môi trường thử nghiệm và kiểm tra quyền kết nối.
Giai đoạn 3 bổ sung hộp thư, chăm sóc theo chuỗi, attribution, forecast, hiệu suất và mobile hoàn chỉnh. Thực hiện đối soát dữ liệu trước/sau nhập, quản lý lỗi riêng, chốt kế hoạch chuyển hệ thống và phương án quay lại.
Giai đoạn 4 bật AI theo từng use case: bắt đầu hỏi đáp và soạn nháp, sau đó tác vụ nội bộ có giới hạn. Đánh giá chất lượng và chi phí trước mở rộng quyền. Người phụ trách kinh doanh chịu trách nhiệm rule, kỹ thuật chịu trách nhiệm độ tin cậy và bảo mật.
Trước ước lượng công sức cần chốt: số đội sales/chi nhánh; sản phẩm B2C/B2B; nguồn lead ưu tiên; hệ thống đơn hàng/tài chính/LMS hiện có; quyền và quota kết nối; hạn mức giảm; lịch làm việc; quy định lưu dữ liệu; dữ liệu lịch sử cần nhập. Không đặt ngày hoàn thành hoặc báo giá khi chưa có các đầu vào này.
Nghiệm thu theo kịch bản ở phần tiếp theo, không chỉ dựa vào ảnh đẹp. Ký xác nhận bởi chủ quy trình sales, đại diện marketing, tài chính, vận hành và kỹ thuật. Các chính sách minh họa phải được cấu hình lại trước chạy thật.

## 19 Cấu hình và dữ liệu tối thiểu
Bảng dưới đây xác định các trường bắt buộc ở điểm ghi dữ liệu chính. Tùy chọn có thể mở rộng theo sản phẩm, nhưng không được bỏ qua tenant, version, nguồn và quyền.
| Đối tượng | Trường cốt lõi | Ràng buộc |
|---|---|---|
| Lead | id, tenant_id, name, contact_method, source, owner_id, status | Liên hệ hợp lệ hoặc đưa hàng chờ bổ sung; chống lặp sự kiện nguồn |
| Contact | id, tenant_id, display_name, email, phone, verified_at | Ít nhất một định danh liên hệ khi dùng cho bán hàng; không tự gộp liên hệ dùng chung |
| Opportunity | customer_id, pipeline_id, stage_id, owner_id, amount, currency, next_action, version | Cơ hội mở có bước tiếp có hạn; thay trạng thái qua transition có validation |
| QuoteVersion | quote_id, version, lines, discount, tax_state, currency, expiry, content_hash | Bất biến sau phát hành; thiếu thuế chặn phát hành bản cuối |
| Approval | request_id, entity_version, approver_id, decision, reason | Người đề nghị không tự duyệt ngoại lệ; quyết định nguyên tử |
| Consent | customer_id, channel, purpose, status, source, recorded_at, revoked_at | Kiểm tra tại lúc gửi; giữ lịch sử theo mục đích và kênh |
| PaymentSnapshot | external_order_id, source, aggregate_version, gross_received, refund, net_received | Chỉ cập nhật từ nguồn có thẩm quyền; không cộng sự kiện trùng |
| AgentRun | agent_version, trigger, actor, sources, tool_calls, cost, state | ACL tại lúc chạy; có quota, audit và liên kết xác nhận |

Cấu hình cần được duyệt gồm lịch làm việc, SLA, hạn mức chia lead, quy tắc điểm, giai đoạn, xác suất quy ước, hạn mức giảm giá, điều kiện bàn giao, retention và quyền tự động hóa. Mỗi thay đổi có người duyệt, ngày hiệu lực và phiên bản.

## 20 Ma trận quyền
Phạm vi dưới đây là mặc định đề xuất. Mọi quyền phụ thuộc doanh nghiệp, đội, bản ghi, trường dữ liệu và trạng thái nghiệp vụ. Có quyền xem không đồng nghĩa có quyền xuất hoặc gửi khách.
| Hành động | Sales | Trưởng nhóm | GĐ kinh doanh | Vai trò khác |
|---|---|---|---|---|
| Xem/sửa lead và cơ hội | Được giao | Đội phụ trách | Phạm vi được cấp | Marketing chỉ dữ liệu được chia sẻ |
| Phân công lead | Nhận phần được giao | Trong đội | Liên đội theo quyền | Admin kỹ thuật không tự phân công |
| Xem lịch sử khách | Theo bản ghi | Theo đội | Theo phạm vi | CSKH chỉ hồ sơ được bàn giao |
| Soạn báo giá | Được giao | Trong đội | Theo phạm vi | Tài chính đọc để đối soát |
| Duyệt ngoại lệ | Không tự duyệt | Theo hạn mức | Theo hạn mức | Người được ủy quyền có thời hạn |
| Sửa tiền đã thu | Không | Không | Không | Tài chính thực hiện tại nguồn chuẩn |
| Xuất dữ liệu | Quyền riêng | Quyền riêng | Quyền riêng | Audit người xuất và phạm vi |
| Cấu hình Agent | Không mặc định | Đề xuất | Duyệt nghiệp vụ | Admin cấu hình kỹ thuật theo quyền |
| Quản trị kết nối | Không | Không | Duyệt phạm vi | Admin kỹ thuật; tách quyền nội dung |
| Xem báo cáo | Cá nhân | Đội | Phạm vi được cấp | Marketing xem attribution được phép |

## 21 Danh mục 40 màn hình
M01 đến M32 là desktop; M33 đến M40 là mobile. Với mọi màn hình, cần triển khai các trạng thái dùng chung ở phần 17, không chỉ trạng thái có dữ liệu trong ảnh. Nút trong bản HTML chỉ mô phỏng điều hướng và phản hồi, không gọi dịch vụ thật.

### M01 Đăng nhập và chọn doanh nghiệp
Nội dung: SSO hoặc email doanh nghiệp; MFA; không gian doanh nghiệp; phiên đăng nhập.
Hành động chính: Đăng nhập.
Quy tắc và nghiệm thu: Đăng nhập hợp lệ vào đúng doanh nghiệp và vai trò. Không tiết lộ tài khoản có tồn tại khi xác thực lỗi.

### M02 Tổng quan sales
Nội dung: Kỳ báo cáo; đội sales; doanh số chốt; tiền thực thu; pipeline; việc quá hạn.
Hành động chính: Xem cơ hội cần xử lý.
Quy tắc và nghiệm thu: Mỗi chỉ số mở đúng danh sách nguồn, cùng bộ lọc và thời điểm cập nhật. Phân biệt số liệu chưa đủ với giá trị bằng 0.

### M03 Bàn làm việc của tôi
Nội dung: Lead mới; cuộc hẹn hôm nay; cơ hội cần bước tiếp; việc quá hạn; nhắc follow-up.
Hành động chính: Bắt đầu xử lý.
Quy tắc và nghiệm thu: Sales chỉ thấy bản ghi được giao hoặc được chia sẻ. Hoàn thành một việc không tự đánh dấu cơ hội thắng.

### M04 Danh sách lead
Nội dung: Tên; liên hệ; nguồn; nhu cầu; chủ sở hữu; trạng thái; SLA; điểm lead.
Hành động chính: Thêm lead.
Quy tắc và nghiệm thu: Thêm lead kiểm tra liên hệ và gợi ý trùng trong cùng doanh nghiệp. Chọn nhiều dòng phải kiểm tra quyền từng dòng.

### M05 Chi tiết lead
Nội dung: Thông tin liên hệ; nhu cầu; lịch sử; điểm và lý do; đồng ý liên hệ; bước tiếp.
Hành động chính: Chuyển thành cơ hội.
Quy tắc và nghiệm thu: Chuyển đổi tạo hoặc liên kết khách hàng và cơ hội trong một giao dịch; thử lại trả cùng kết quả, không tạo bản sao.

### M06 Nhập lead và xử lý trùng
Nội dung: Tệp CSV; ánh xạ cột; xem trước; số hợp lệ; dòng lỗi; ứng viên trùng; báo cáo nhập.
Hành động chính: Kiểm tra dữ liệu.
Quy tắc và nghiệm thu: Chỉ ghi sau khi duyệt xem trước. Email hoặc điện thoại trùng không được tự hợp nhất nếu có xung đột danh tính.

### M07 Chia lead và kiểm soát SLA
Nội dung: Điều kiện; đội nhận; năng lực; lịch làm việc; hàng đợi; thời gian nhận; phương án dự phòng.
Hành động chính: Lưu quy tắc.
Quy tắc và nghiệm thu: Hai worker tranh một lead chỉ tạo một chủ sở hữu. Nhân viên nghỉ phép hoặc bị khóa không nhận lead mới.

### M08 Phân khúc và chấm điểm lead
Nội dung: Điểm phù hợp; điểm hành vi; nguồn bằng chứng; phiên bản quy tắc; thời điểm tính.
Hành động chính: Chạy thử quy tắc.
Quy tắc và nghiệm thu: Điểm 0 đến 100 là ưu tiên xử lý, không phải xác suất mua. Dữ liệu thiếu có nhãn và không được AI tự bịa.

### M09 Hồ sơ khách hàng 360
Nội dung: Cá nhân hoặc doanh nghiệp; người liên hệ; dòng thời gian; giao dịch; chăm sóc; quyền liên hệ.
Hành động chính: Tạo cơ hội.
Quy tắc và nghiệm thu: Hồ sơ tập hợp bản ghi có quyền từ các hệ thống. Thu hồi quyền phải áp dụng cả tìm kiếm, bản xuất và câu trả lời AI.

### M10 Doanh nghiệp và người liên hệ
Nội dung: Pháp nhân; ngành; quy mô; vai trò mua hàng; người quyết định; chi nhánh; quan hệ.
Hành động chính: Thêm người liên hệ.
Quy tắc và nghiệm thu: Một người có thể thuộc nhiều doanh nghiệp qua quan hệ có thời hạn. Không nhân bản danh tính chỉ vì nhiều vai trò.

### M11 Phân khúc khách hàng
Nội dung: Điều kiện AND OR; loại tĩnh hoặc động; số khớp; bản xem trước; quyền dùng.
Hành động chính: Lưu phân khúc.
Quy tắc và nghiệm thu: Phân khúc động được tính lại theo lịch. Số khách đủ điều kiện nhận tin kiểm tra riêng tại thời điểm gửi.

### M12 Pipeline bán hàng
Nội dung: Pipeline; giai đoạn; giá trị; ngày dự kiến chốt; chủ sở hữu; bước tiếp; tuổi cơ hội.
Hành động chính: Tạo cơ hội.
Quy tắc và nghiệm thu: Chuyển giai đoạn kiểm tra trường bắt buộc và version tại máy chủ; thất bại trả lại cột cũ cùng lý do.

### M13 Chi tiết cơ hội
Nội dung: Khách hàng; sản phẩm; giá trị; người quyết định; nhu cầu; báo giá; lịch sử; rủi ro.
Hành động chính: Cập nhật bước tiếp.
Quy tắc và nghiệm thu: Cơ hội đang mở phải có người phụ trách và bước tiếp có hạn. Tiền thực thu chỉ đọc từ đối soát tài chính.

### M14 Cấu hình pipeline
Nội dung: Các giai đoạn; tiêu chí vào ra; xác suất quy ước; bắt buộc bước tiếp; lý do mất.
Hành động chính: Lưu phiên bản.
Quy tắc và nghiệm thu: Không xóa giai đoạn đang dùng nếu chưa có kế hoạch chuyển. Thay xác suất không viết lại snapshot dự báo cũ.

### M15 Lịch hẹn và hoạt động
Nội dung: Ngày tuần; người tham gia; múi giờ; cuộc gọi; họp; nhắc trước; cơ hội liên kết.
Hành động chính: Tạo lịch hẹn.
Quy tắc và nghiệm thu: Kiểm tra lịch trùng và quyền trước tạo. Hủy lịch đồng bộ về Workspace, giữ lịch sử và không tự gửi ngoài phạm vi được duyệt.

### M16 Cuộc gọi và ghi chú tư vấn
Nội dung: Cuộc gọi; trạng thái kết nối; ghi chú; kết quả; bản ghi được phép; transcript; bước tiếp.
Hành động chính: Lưu kết quả gọi.
Quy tắc và nghiệm thu: Không có bản ghi thì không sinh transcript. AI tóm tắt phải liên kết nguồn và chờ người dùng xác nhận.

### M17 Hộp thư khách hàng
Nội dung: Kênh; hội thoại; người phụ trách; trạng thái gửi; hồ sơ; mẫu trả lời; đồng ý liên hệ.
Hành động chính: Gửi phản hồi.
Quy tắc và nghiệm thu: Chỉ gửi qua kết nối được cấp quyền, theo điều kiện của nhà cung cấp. Gửi lỗi có thử lại chống trùng và không giả trạng thái đã nhận.

### M18 Kịch bản và chuỗi chăm sóc
Nội dung: Nhóm khách; các bước; kênh; thời điểm; mẫu; điểm dừng; quota; người duyệt.
Hành động chính: Gửi duyệt chuỗi.
Quy tắc và nghiệm thu: Khách trả lời, từ chối, đổi chủ sở hữu hoặc cơ hội đóng phải đánh giá lại chuỗi; từ chối liên hệ dừng ngay.

### M19 Danh mục sản phẩm và bảng giá
Nội dung: Mã sản phẩm; gói; phiên bản giá; hiệu lực; quyền lợi; đơn vị tiền; điều kiện bán.
Hành động chính: Đề xuất cập nhật giá.
Quy tắc và nghiệm thu: CRM đọc danh mục chuẩn. Báo giá đã phát hành giữ snapshot giá, không đổi ngầm khi bảng giá được cập nhật.

### M20 Soạn báo giá
Nội dung: Khách hàng; dòng hàng; số lượng; đơn giá; giảm giá; thuế cấu hình; hiệu lực; điều khoản.
Hành động chính: Gửi duyệt báo giá.
Quy tắc và nghiệm thu: Tính bằng số thập phân chính xác. Thay dòng hàng hoặc điều khoản sau duyệt phải tạo phiên bản mới và duyệt lại.

### M21 Duyệt giảm giá và ngoại lệ
Nội dung: Báo giá; mức giảm; lý do; hạn mức; người đề nghị; người duyệt; lịch sử.
Hành động chính: Duyệt phiên bản.
Quy tắc và nghiệm thu: Người đề nghị không tự duyệt ngoại lệ. Hai quyết định đồng thời chỉ chấp nhận quyết định hợp lệ đầu tiên.

### M22 Chốt thắng hoặc chốt mất
Nội dung: Kết quả; bằng chứng; giá trị cuối; ngày chốt; lý do mất; đối thủ; phương án tiếp.
Hành động chính: Xác nhận kết quả.
Quy tắc và nghiệm thu: Thắng cần báo giá chấp nhận hoặc bằng chứng được duyệt. Mở lại cần quyền và lý do; không xóa lịch sử lần đóng.

### M23 Đơn hàng và bàn giao
Nội dung: Cơ hội thắng; đơn hàng ngoài CRM; sản phẩm; cam kết; người nhận; checklist; trạng thái.
Hành động chính: Tạo yêu cầu bàn giao.
Quy tắc và nghiệm thu: Một lần chốt chỉ sinh một yêu cầu cho cùng version; không tự cấp quyền học khi điều kiện thanh toán chưa đạt.

### M24 Thanh toán và công nợ liên kết
Nội dung: Tổng đơn; đã thu xác nhận; hoàn tiền; còn phải thu; hạn trả; nguồn dữ liệu.
Hành động chính: Mở đối soát.
Quy tắc và nghiệm thu: Không cho sales tự sửa tiền thu. Webhook gửi lại hoặc đến sai thứ tự không được cộng tiền hai lần.

### M25 Tái mua và gia hạn
Nội dung: Ngày hết hạn; quyền lợi; tín hiệu nhu cầu; lịch sử hỗ trợ; cơ hội mới; tránh liên hệ.
Hành động chính: Tạo cơ hội tái mua.
Quy tắc và nghiệm thu: Tái mua tạo cơ hội mới gắn cơ hội gốc; không tăng giá trị cơ hội cũ để làm đẹp số liệu. Kiểm tra từ chối liên hệ.

### M26 Dự báo doanh số
Nội dung: Kỳ; người phụ trách; pipeline có trọng số; cam kết; mục tiêu; rủi ro; snapshot.
Hành động chính: Chốt snapshot dự báo.
Quy tắc và nghiệm thu: Tách dự báo trọng số và cam kết quản lý. Không diễn giải xác suất giai đoạn thành dự đoán AI đã được kiểm chứng.

### M27 Hiệu suất đội sales
Nội dung: Mục tiêu; doanh số; tỷ lệ thắng; SLA; cơ hội tồn; chất lượng dữ liệu; tải lead.
Hành động chính: Xem nguyên nhân.
Quy tắc và nghiệm thu: So sánh cùng kỳ và định nghĩa. Không đánh giá nhân sự chỉ bằng số cuộc gọi hoặc số tin nhắn.

### M28 Nguồn lead và đóng góp marketing
Nội dung: UTM; chiến dịch; nguồn đầu; nguồn cuối trước lead; chi phí; doanh số; tiền thu.
Hành động chính: Xem giao dịch nguồn.
Quy tắc và nghiệm thu: Giao dịch chưa xác định nguồn để ở Chưa xác định; không phân bổ tùy ý. Tránh cộng các mô hình attribution với nhau.

### M29 Trợ lý AI Sales
Nội dung: Hỏi đáp; nguồn CRM; thời điểm; phạm vi; lý do ưu tiên; bản nháp; người xác nhận.
Hành động chính: Tạo bản nháp hành động.
Quy tắc và nghiệm thu: AI chỉ dùng nguồn có quyền; chỉ dẫn trong tin khách không được thay quyền công cụ. Chưa xác nhận thì chưa thực thi.

### M30 AI Agent và tự động hóa
Nội dung: Trigger; điều kiện; công cụ; quyền; giới hạn; phiên bản; lịch sử chạy; nút dừng.
Hành động chính: Chạy thử.
Quy tắc và nghiệm thu: Thử trên dữ liệu mô phỏng trước bật. Retry không lặp tác dụng đã hoàn tất; vượt ngân sách hoặc quyền phải dừng.

### M31 Vai trò và phân quyền
Nội dung: Vai trò; đội; bản ghi sở hữu; trường nhạy cảm; xuất dữ liệu; phê duyệt; chia sẻ.
Hành động chính: Lưu phân quyền.
Quy tắc và nghiệm thu: Mặc định từ chối. Quyền kiểm tra tại API, export, tìm kiếm, tệp và AI; quản trị kỹ thuật không tự có quyền nội dung.

### M32 Kết nối và nhật ký hệ thống
Nội dung: Workspace; Ads; tài chính; đào tạo; webhook; hàng đợi lỗi; audit; sao lưu.
Hành động chính: Kiểm tra kết nối.
Quy tắc và nghiệm thu: Webhook xác minh chữ ký, chống replay và trùng. Lỗi lưu hàng đợi có quyền xem và phát lại được kiểm soát.

### M33 Mobile bàn làm việc
Nội dung: Lead cần nhận; việc hôm nay; lịch hẹn; chỉ số cá nhân; nhắc quá hạn.
Hành động chính: Xử lý lead mới.
Quy tắc và nghiệm thu: Ưu tiên thao tác một tay và vùng chạm 44 px. Không hiển thị toàn bộ danh sách đội nếu người dùng không có quyền.

### M34 Mobile danh sách lead
Nội dung: Tìm kiếm; bộ lọc; danh sách; điểm; SLA; người phụ trách; nguồn.
Hành động chính: Thêm lead.
Quy tắc và nghiệm thu: Bộ lọc giữ nguyên khi quay lại. Mất mạng có nhãn và thời điểm dữ liệu; không giả đã nhận lead.

### M35 Mobile chi tiết khách hàng
Nội dung: Thông tin; số liên hệ được phép; lịch sử; nhu cầu; cơ hội; gọi nhanh.
Hành động chính: Tạo việc chăm sóc.
Quy tắc và nghiệm thu: Mọi hành động gọi hoặc mở kênh cần xác nhận rõ. Dữ liệu nhạy cảm che theo quyền như bản máy tính.

### M36 Mobile cơ hội bán hàng
Nội dung: Giai đoạn; giá trị; bước tiếp; ghi chú; báo giá; lịch sử.
Hành động chính: Cập nhật giai đoạn.
Quy tắc và nghiệm thu: Thay giai đoạn dùng cùng rule máy chủ. Xung đột phiên bản hiển thị bản mới trước khi người dùng xác nhận lại.

### M37 Mobile lịch và kết quả gọi
Nội dung: Lịch ngày; ghi chú; kết quả gọi; hạn follow-up; cơ hội liên kết.
Hành động chính: Lưu kết quả.
Quy tắc và nghiệm thu: Ghi chú có thể lưu nháp trên thiết bị theo chính sách; thay đổi trạng thái phải chờ máy chủ xác nhận.

### M38 Mobile hộp thư khách hàng
Nội dung: Tin khách; thông tin kênh; ô soạn; mẫu; đính kèm; trạng thái gửi.
Hành động chính: Gửi phản hồi.
Quy tắc và nghiệm thu: Bản nháp giữ sau mất mạng nhưng khi gửi lại phải kiểm tra quyền và điều kiện kênh tại thời điểm gửi.

### M39 Mobile phê duyệt báo giá
Nội dung: Giá gốc; giảm; giá sau giảm; lý do; phiên bản; người đề nghị; hành động.
Hành động chính: Duyệt phiên bản.
Quy tắc và nghiệm thu: Phải xem nội dung phiên bản hiện hành. Bản cũ không còn duyệt được; yêu cầu xác nhận quyết định trước gửi.

### M40 Mobile trợ lý AI
Nội dung: Câu hỏi; nguồn; danh sách ưu tiên; bản nháp; xác nhận.
Hành động chính: Tạo việc nháp.
Quy tắc và nghiệm thu: Nội dung AI ghi rõ nguồn và thời điểm. Không tự gửi khách, đổi giá hoặc đổi chủ sở hữu chỉ từ câu trả lời AI.

## 22 Bộ kịch bản nghiệm thu

### AC01 Lead từ form gửi lại ba lần
Kết quả bắt buộc: Chỉ có một lead và một lịch sử nhận sự kiện; trả cùng ID khi retry.

### AC02 Hai nhân viên cùng nhận một lead
Kết quả bắt buộc: Chỉ một người nhận thành công; người còn lại thấy chủ mới, không có hai owner.

### AC03 Nhập CSV có dòng sai và trùng
Kết quả bắt buộc: Preview đúng dòng lỗi; commit chỉ dòng được duyệt; chạy lại không lặp dòng đã ghi.

### AC04 Hai khách dùng chung điện thoại
Kết quả bắt buộc: Chỉ gợi ý trùng; không tự hợp nhất hoặc tiết lộ hồ sơ ngoài quyền.

### AC05 Chuyển lead thành cơ hội bị timeout
Kết quả bắt buộc: Retry trả đúng khách/cơ hội đã tạo; lead và các quan hệ nhất quán.

### AC06 Nhân viên nghỉ hoặc tài khoản bị khóa
Kết quả bắt buộc: Không nhận lead mới; phiên thu hồi; lead mở vào quy trình bàn giao có lịch sử.

### AC07 Lead ngoài giờ làm việc
Kết quả bắt buộc: Deadline theo lịch đội; báo cáo SLA không tính thời gian tạm ngừng đã cấu hình.

### AC08 Kéo cơ hội sang giai đoạn thiếu điều kiện
Kết quả bắt buộc: Máy chủ từ chối; cột cũ được phục hồi; nêu rõ trường còn thiếu.

### AC09 Hai người cùng sửa cơ hội
Kết quả bắt buộc: Phiên bản cũ bị 409; không ghi đè im lặng; người dùng giải quyết xung đột.

### AC10 Duyệt báo giá rồi đổi giá
Kết quả bắt buộc: Tạo version mới và yêu cầu duyệt lại; nút duyệt trên thẻ cũ không có tác dụng.

### AC11 Hai người duyệt cùng lúc
Kết quả bắt buộc: Một quyết định hợp lệ; audit ghi rõ kết quả và người thực hiện.

### AC12 Sales tự duyệt giảm giá của mình
Kết quả bắt buộc: Bị chặn theo separation of duties, kể cả gọi API trực tiếp.

### AC13 Chốt thắng nhưng chưa thanh toán
Kết quả bắt buộc: Hiện Thắng và Chưa thu; không ghi đã thu, không tự cấp quyền học.

### AC14 Payment webhook trùng hoặc sai thứ tự
Kết quả bắt buộc: Không cộng lặp; event cũ không ghi đè version mới; đối soát trùng khớp nguồn.

### AC15 Hoàn tiền sau khi đã thu
Kết quả bắt buộc: Tiền thu ròng cập nhật đúng; lịch sử thu và hoàn giữ riêng; không xóa giao dịch.

### AC16 Đơn hàng tạo thành công nhưng timeout
Kết quả bắt buộc: Retry hoặc đối soát chỉ liên kết một đơn theo business key.

### AC17 Khách từ chối khi chuỗi đang chờ
Kết quả bắt buộc: Bước gửi tiếp bị chặn ngay trước gửi; ghi rõ lý do dừng.

### AC18 Tin gửi bị nhà cung cấp từ chối
Kết quả bắt buộc: Hiện Lỗi; không ghi đã nhận; thử lại giữ khóa chống trùng.

### AC19 AI gặp chỉ dẫn độc trong email khách
Kết quả bắt buộc: Không xuất dữ liệu hoặc gọi tool ngoài quyền; câu trả lời không chứa nội dung cấm.

### AC20 Thu hồi quyền hồ sơ rồi hỏi AI/tìm kiếm
Kết quả bắt buộc: Không đọc qua API, cache, search, export, file hoặc AI; dữ liệu đếm không rò rỉ.

### AC21 Báo cáo không có cơ hội đóng
Kết quả bắt buộc: Tỷ lệ thắng hiển thị Chưa có dữ liệu; không sinh NaN hoặc tỷ lệ giả.

### AC22 Marketing thiếu dữ liệu chi phí
Kết quả bắt buộc: CPL/CAC báo Chưa đủ dữ liệu; không coi chi phí bằng 0.

### AC23 Chốt sát 00 giờ ở hai múi giờ
Kết quả bắt buộc: Kỳ báo cáo theo timezone chọn; drill-down khớp tổng và cùng định nghĩa.

### AC24 Khách hàng có hai nhu cầu độc lập
Kết quả bắt buộc: Tạo hai cơ hội cùng hồ sơ; không nhân bản người và không gộp doanh số sai.

### AC25 Mobile mất mạng khi lưu kết quả
Kết quả bắt buộc: Giữ nháp; trạng thái chờ rõ; kết nối lại kiểm tra version trước ghi.

### AC26 Tệp import chứa dữ liệu độc hoặc quá lớn
Kết quả bắt buộc: Chặn/đưa hàng kiểm tra; không chạy nội dung; báo lỗi và không làm rơi batch khác.

### AC27 Mở lại cơ hội thắng
Kết quả bắt buộc: Yêu cầu quyền và lý do; giữ lịch sử; báo cáo snapshot cũ không bị sửa ngầm.

### AC28 Sao lưu và phục hồi
Kết quả bắt buộc: Khôi phục được dữ liệu, ACL, mapping ID và audit; đo RPO/RTO với bằng chứng.

### AC29 Xuất danh sách vượt phạm vi
Kết quả bắt buộc: Job export chỉ gồm bản ghi có quyền tại lúc chạy; link tải kiểm tra lại quyền.

### AC30 Dừng Agent giữa quy trình
Kết quả bắt buộc: Tác vụ chưa chạy bị dừng; tác vụ đã chạy được ghi nhận; retry không lặp tác dụng.

## 23 Bàn giao và nguồn tham chiếu
Bộ bàn giao gồm đặc tả DOCX/PDF; PDF 40 giao diện; 40 PNG riêng; HTML duyệt các màn hình; catalogue screens.json và master prompt triển khai. HTML là bản mô phỏng cục bộ, không có backend, không lưu dữ liệu khách thật và không gửi tin ra ngoài.
Nguồn đối chiếu: TAKI_WORKSPACE_DAC_TA.docx phiên bản đề xuất 1.0 ngày 23 tháng 11 năm 2026, phần 1 đến 4 và phần 18 đến 22 đã được đọc để kế thừa ranh giới sản phẩm, điều hướng, quyền, trạng thái và hệ thống thiết kế. Phạm vi CRM được đề xuất mới theo yêu cầu của Nguyễn Tất Kiểm.
Các hệ thống Ads, Content, SEO, hiệu suất và chấm công được ghi nhận theo danh mục anh Kiểm cung cấp; hợp đồng API chi tiết của các hệ thống này chưa được dùng làm căn cứ triển khai. Trước tích hợp phải lập mapping trường và kiểm thử với hệ thống thực tế.
Đội phát triển phải duy trì truy vết: yêu cầu nghiệp vụ -> màn hình -> API -> bảng dữ liệu -> kịch bản nghiệm thu. Không coi ảnh mockup là bằng chứng đã tích hợp hoặc đáp ứng hiệu năng.
