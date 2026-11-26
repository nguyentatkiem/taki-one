APP 06 KHO TRI THỨC DNA · SOP
TAKI KNOWLEDGE OS Từ tài liệu rời rạc đến tri thức có thể tin cậy và thực thi
Dành cho Nguyễn Tất Kiểm và đội phát triển Phiên bản thiết kế 1.0 · 24 tháng 11 năm 2026
Mục tiêu sản phẩm
Một nơi để chuẩn hóa tri thức doanh nghiệp, xác nhận DNA, vận hành vòng đời SOP và cấp nguồn có kiểm soát cho nhân viên lẫn AI Agent. Nội dung đúng phải đi cùng phiên bản đúng, người chịu trách nhiệm rõ và quyền truy cập đúng.
Bộ hồ sơ bàn giao
Đặc tả nghiệp vụ, dữ liệu, API nội bộ, quyền và tích hợp.
40 giao diện: 32 desktop và 8 mobile, PNG/PDF và trình xem HTML.
40 kịch bản nghiệm thu, dữ liệu mô phỏng có đối soát và master prompt triển khai.
Mẫu SOP tiếp nhận lead, bộ câu hỏi DNA và định nghĩa gói tri thức cho AI.

Mục lục
01  Vai trò App 06 trong hệ điều hành TAKI
02  Người dùng, phân quyền và công việc chính
03  Cấu trúc kho, taxonomy và metadata
04  Tiếp nhận, trích xuất và kiểm tra nguồn
05  Vòng đời tài liệu, phê duyệt và hiệu lực
06  DNA doanh nghiệp và quy tắc kế thừa
07  SOP: định nghĩa, biểu mẫu và chạy quy trình
08  SOP minh họa: tiếp nhận lead từ CRM
09  Đọc bắt buộc, đào tạo và năng lực
10  Tìm kiếm và hỏi AI có căn cứ
11  Gói tri thức và kết nối AI Agent
12  Đánh giá, phản hồi và sức khỏe kho
13  Tích hợp, sự kiện và ranh giới sở hữu
14  Bảo mật, lưu trữ và vận hành
15  Thiết kế trải nghiệm và trạng thái giao diện
16  Lộ trình triển khai và tiêu chí bàn giao
17  Ma trận chuyển trạng thái
18  Từ điển dữ liệu và ràng buộc
19  API và hợp đồng sự kiện
20  Ma trận quyền và truy vết
21  Bộ câu hỏi DNA khởi tạo
22  Danh mục 40 màn hình
23  40 kịch bản nghiệm thu
24  Bộ dữ liệu mẫu và hướng dẫn bàn giao

01  Vai trò App 06 trong hệ điều hành TAKI
App 06 quản trị tri thức dùng chung: tài liệu có nguồn, DNA có xác nhận và SOP có kiểm soát. Kết quả cần đạt là nhân viên tìm được câu trả lời đúng phạm vi, chủ sở hữu biết điều gì cần cập nhật, AI Agent sử dụng đúng phiên bản và đúng quyền. Kho file chỉ là một thành phần; giá trị chính nằm ở vòng đời nội dung và trách nhiệm duy trì.
Trong thiết kế này, DNA là thông tin nền tảng và nguyên tắc của doanh nghiệp; SOP là định nghĩa cách làm có trigger, vai trò, đầu vào, bước, điều kiện và đầu ra; Skill là gói hướng dẫn thực thi cho AI có công cụ, kiểm tra và giới hạn; Knowledge là bằng chứng tham khảo. Chính sách quy định điều được phép và bị cấm. Không dùng các khái niệm này thay thế cho nhau.
App 06 sở hữu tài liệu chuẩn, phiên bản, nguồn dẫn, DNA, SOP definition, phê duyệt tri thức, quyền đọc và manifest gói tri thức. Workspace sở hữu chat, lịch và task thực thi; CRM sở hữu khách hàng và cơ hội; App 05 sở hữu đơn hàng, hợp đồng và khoản thu; People sở hữu nhân sự và cơ cấu; LMS sở hữu khóa học và kết quả học khi đã kết nối. Chỉ trao ID và liên kết có quyền, không sao chép toàn bộ dữ liệu vận hành vào kho.
Dữ liệu giao dịch và báo cáo realtime phải lấy từ API nghiệp vụ có thẩm quyền. Một PDF báo giá hay báo cáo cũ trong kho không được coi là giá hiện tại hoặc công nợ hiện tại. AI cần phân biệt hướng dẫn quy trình với dữ kiện của một khách hàng cụ thể.
02  Người dùng, phân quyền và công việc chính
Nhân viên tra cứu, đọc tài liệu được giao, chạy checklist, góp tri thức và báo lỗi. Chủ sở hữu tài liệu chịu trách nhiệm tính đúng, phạm vi áp dụng, kỳ rà soát và người thay thế khi nghỉ việc. Biên tập viên chuẩn hóa cấu trúc và nguồn nhưng không tự mở rộng quyền. Người duyệt kiểm tra đúng nội dung, phiên bản và thẩm quyền trước phát hành.
Quản trị tri thức thiết kế taxonomy, mẫu tài liệu, SLA xử lý và điều phối khoảng trống; không mặc định có quyền xem mọi tài liệu mật. Admin kỹ thuật vận hành connector, lưu trữ và job; quyền nội dung là grant riêng. Auditor xem lịch sử theo phạm vi được cấp. AI Agent có service principal riêng, mục đích riêng và tập nguồn giới hạn.
Áp dụng tenant_id bắt buộc, organization scope và record ACL. Quyền hiệu lực là giao của vai trò, phạm vi tổ chức, grant bản ghi, mức phân loại và policy hành động; explicit deny thắng allow. Với AI thay mặt nhân viên, thêm giao với quyền người dùng hiện tại. Backend kiểm tra mọi lần đọc, tải, tìm, hỏi AI, xuất, duyệt, job và callback.
03  Cấu trúc kho, taxonomy và metadata
Tổ chức theo Không gian → Bộ sưu tập → Tài liệu; dùng nhãn cho phòng ban, quy trình, sản phẩm, đối tượng, ngôn ngữ, địa bàn và mức bảo mật. Không nhân bản tài liệu chỉ để xuất hiện ở nhiều bộ. Tài liệu có ID ổn định; phiên bản có ID và hash riêng. Một nguồn có thể được tham chiếu nhiều nơi nhưng quyền không được hợp nhất thành phạm vi rộng nhất.
Metadata tối thiểu: tiêu đề, loại, chủ sở hữu, đơn vị, người duyệt, phạm vi áp dụng, nguồn gốc, ngày ban hành, ngày hiệu lực, ngày rà soát, mức bảo mật, ngôn ngữ, status, version, replaced_by và lý do thay đổi. Trường chưa biết được ghi Unknown, không nhập dữ liệu giả để vượt validation.
Mức phân loại đề xuất gồm Công khai, Nội bộ, Hạn chế và Mật. Tên mức không tự tạo quyền; mỗi mức có policy về tải, chia sẻ, AI và lưu trữ. Bộ công khai chỉ được phát hành sau kiểm tra thông tin và chủ sở hữu. Bản thiết kế không công khai tài liệu hay mở quyền thật.
Một tài liệu có thể chứa phần hạn chế hơn tài liệu gốc. MVP ưu tiên tách tài liệu hoặc che phần nhạy cảm thành bản dẫn xuất có nguồn; chỉ triển khai quyền cấp đoạn nếu backend, search và export cùng hỗ trợ. Không che ở UI rồi vẫn trả nội dung nhạy cảm trong API.
04  Tiếp nhận, trích xuất và kiểm tra nguồn
Nguồn hỗ trợ theo lộ trình: tệp PDF/DOCX/TXT/Markdown/ảnh; sau đó connector thư mục doanh nghiệp, trang web trong allowlist và transcript được phép thu thập. Mỗi batch có owner, source_ref, source_revision, hash, idempotency key và ACL snapshot. Tệp tải lên mặc định ở vùng nháp riêng, chưa được AI dùng trả lời.
Pipeline: tiếp nhận → kiểm MIME/kích thước/mã độc → cách ly nếu lỗi → trích xuất/OCR → kiểm độ đầy đủ → chuẩn hóa → người kiểm tra → tạo version nháp. Lưu bản gốc và artifact dẫn xuất riêng; không ghi đè bằng text OCR. Với bảng, ảnh hoặc trang mất dữ liệu, hiển thị phần thiếu và yêu cầu kiểm tra, tránh tạo số liệu từ suy đoán.
Mỗi đoạn giữ document_version_id, section_path, page/time range, source locator và hash. Chunk chỉ là đơn vị tìm kiếm, không phải bản nguồn mới. Cần lưu context đủ để không cắt mất phủ định hoặc điều kiện của SOP. Kiểm tra ngôn ngữ và encoding tiếng Việt có dấu.
URL fetch cần chặn private IP, localhost, metadata endpoint và redirect không hợp lệ; recheck DNS/IP khi thực hiện. Không thực thi macro, script hay lệnh nằm trong tài liệu. Connector sử dụng quyền đọc tối thiểu; secrets nằm trong kho bí mật, không hiển thị ở UI, log hoặc prompt.
Nạp lại cùng request trả cùng kết quả; thay đổi nguồn tạo candidate version. Phát hiện gần trùng chỉ đưa gợi ý, không xóa hoặc gộp tự động. Hủy batch dừng job chưa chạy, ghi rõ artifact nào đã tạo để người phụ trách xử lý.
05  Vòng đời tài liệu, phê duyệt và hiệu lực
Các trục trạng thái độc lập: nội dung (Nháp, Chờ duyệt, Được duyệt, Hiện hành, Thay thế, Lưu trữ, Thu hồi); xử lý (Chờ, Đang xử lý, Cần kiểm tra, Sẵn sàng, Lỗi); chỉ mục (Chưa có, Đang dựng, Sẵn sàng, Lỗi, Đang xóa); rà soát (Chưa tới hạn, Đến hạn, Quá hạn). Không gộp chúng vào một nhãn Hoàn thành.
Người soạn gửi phiên bản bất biến để duyệt. Approval tham chiếu version_id và content_hash; sửa sau khi gửi tạo revision mới và làm mất hiệu lực lượt duyệt cũ. Chính sách/SOP quan trọng yêu cầu người duyệt khác tác giả. Cấu hình ủy quyền phải có phạm vi và hạn, không tự suy ra từ chức danh.
Được duyệt chưa đồng nghĩa đang có hiệu lực. Release có effective_from/effective_to, scope, predecessor và người phát hành. Chỉ một current version cho mỗi tài liệu và phạm vi tại một thời điểm; cập nhật con trỏ bằng transaction có kiểm tra revision. Lịch phát hành dùng Asia/Ho_Chi_Minh cho hiển thị, lưu thời gian UTC và múi giờ gốc.
Bản hiện hành có thể chưa sẵn sàng AI vì chỉ mục lỗi. Search API dùng generation đã công bố nguyên tử; không trộn chunk của hai bản. Nếu bản mới có hiệu lực nhưng chưa index, không âm thầm dùng bản cũ hết hiệu lực để trả lời. Hiển thị nguồn chưa sẵn sàng và điều phối xử lý.
Thu hồi khẩn cấp chặn nội dung tại cổng phục vụ trước khi dọn cache/index bất đồng bộ. Phục hồi phiên bản cũ tạo release mới qua duyệt, không xóa lịch sử hoặc hạ số version. Đến hạn rà soát là cảnh báo; tùy policy nội dung có thể tiếp tục hiệu lực hoặc bị chặn, quyết định phải có cấu hình rõ và hiện trên UI.
06  DNA doanh nghiệp và quy tắc kế thừa
Thiết kế tám trụ cột: (1) sứ mệnh, tầm nhìn và giá trị; (2) khách hàng và vấn đề ưu tiên; (3) sản phẩm, giá trị cung cấp và khác biệt; (4) thương hiệu, thông điệp và giọng văn; (5) mô hình kinh doanh và kênh; (6) tổ chức, vai trò và trách nhiệm; (7) nguyên tắc vận hành và quy trình; (8) chính sách quản trị, dữ liệu và giới hạn AI. Đây là cấu trúc nạp, không phải tuyên bố rằng mọi dữ liệu TAKI đã được xác nhận.
Mỗi DNAStatement gồm câu khẳng định, phạm vi, ngôn ngữ, source_ref, người xác nhận, thời điểm, ngày rà soát, mức bảo mật và trạng thái. Bộ câu hỏi cho phép nhập trả lời, đính kèm bằng chứng và phân công người xác nhận. AI có thể tổng hợp hoặc phát hiện mâu thuẫn nhưng không thay CEO hoặc chủ sở hữu công bố chiến lược.
Kế thừa Công ty → thương hiệu/đơn vị → phòng ban → mục đích agent. Trường nào được phép bổ sung/ghi đè phải khai báo trong schema. Luật cấm, bảo mật và giới hạn hành động không được tầng dưới nới lỏng. UI luôn hiển thị giá trị hiệu lực, nguồn gốc kế thừa và phần ngoại lệ.
Khi hai nguồn mâu thuẫn, so phạm vi, thẩm quyền và hiệu lực; nếu không có quy tắc giải quyết rõ, giữ Conflict và chuyển owner. Không mặc định tài liệu mới nhất đúng hơn. Thay đổi DNA xem trước ảnh hưởng tới SOP, mẫu nội dung và bundle agent; từng đối tượng phụ thuộc được rà soát, không tự sửa hàng loạt.
07  SOP: định nghĩa, biểu mẫu và chạy quy trình
Mẫu SOP bắt buộc: mã, mục đích, phạm vi, chủ quy trình, trigger, tiền điều kiện, đầu vào, từng bước, người thực hiện, SLA tham chiếu, công cụ, bằng chứng, điều kiện chuyển bước, nhánh ngoại lệ, điểm kết thúc, tiêu chí đạt, biểu mẫu và lịch rà soát. SOP không phải một bài viết hướng dẫn chung thiếu điều kiện kiểm tra.
Mỗi bước có step_id ổn định, role_ref và output_schema. Nhánh điều kiện phải có đường đúng/sai hoặc mặc định; không cho phát hành luồng có bước mồ côi, vòng lặp không giới hạn hoặc nhánh không kết thúc. Hành động có tác động bên ngoài như gửi khách, đổi dữ liệu tiền, cấp quyền cần policy riêng và human gate theo hệ đích.
SOP hiện hành là definition bất biến. ProcessRun ghim sop_version_id, policy_version và danh sách bước tại thời điểm bắt đầu. Task thực thi được giao tại Workspace với external_ref duy nhất theo run/step. Hệ này chỉ lưu trạng thái tham chiếu và bằng chứng cần thiết; không tạo task chat thứ hai không có chủ.
Sửa SOP không đổi lượt chạy đang mở. Cần migration proposal nếu muốn chuyển run sang version mới: nêu bước đã hoàn tất, mapping bước còn lại, rủi ro, người duyệt và lý do. Hoàn thành checklist không tự xác nhận đạt KPI, khách đủ điều kiện hay đã thanh toán.
Ngoại lệ được ràng buộc vào run, step, thời hạn và người duyệt. Đề xuất cải tiến đi về nháp SOP mới, không biến quyết định tình huống thành chính sách toàn công ty. SLA lấy từ policy có phiên bản và lịch làm việc, tạm dừng/tiếp tục phải có sự kiện và lý do.
08  SOP minh họa: tiếp nhận lead từ CRM
Mã SOP-SALES-01 v1. Mục đích: mỗi lead được phân công có người phụ trách, thông tin kiểm tra và bước tiếp theo. Trigger: CRM phát sự kiện LeadAssigned đã xác nhận. Đầu vào: lead_id, tenant_id, owner_id, assignment_version. Đây là ví dụ thiết kế; thời hạn nhận lead đọc từ cấu hình CRM, chưa ấn định số phút.
Bước 01: nhân viên mở lead đúng quyền, kiểm tra phân công còn hiệu lực và xác nhận nhận việc. Nếu người nhận không khả dụng, tạo yêu cầu trưởng nhóm xử lý; không tự chuyển lead theo tên gần giống. Bằng chứng: assignment event và receipt của CRM.
Bước 02: kiểm tra dữ liệu liên hệ và nhu cầu tối thiểu. Nếu thiếu, tạo task bổ sung có owner/hạn theo policy; giữ trạng thái cần bổ sung, không tự nâng chất lượng lead. Nếu đủ, đi bước 03. Không sao chép dữ liệu liên hệ thật vào corpus dùng chung.
Bước 03: tư vấn theo playbook được phép, ghi hoạt động trong CRM, xác nhận nhu cầu và bước tiếp. Việc gửi thông điệp cho khách tuân theo quyền và chính sách liên hệ của CRM, không được bật chỉ vì SOP có câu Gửi tư vấn.
Bước 04: hoàn tất khi có hoạt động tham chiếu, bước tiếp, người phụ trách và hạn hợp lệ. Nếu bàn giao, người nhận xác nhận trên Workspace/CRM; nếu không có xác nhận, run vẫn chờ. KPI của SOP là tỷ lệ run hoàn thành đủ bằng chứng, tách khỏi tỷ lệ chốt sales.
09  Đọc bắt buộc, đào tạo và năng lực
ReadingAssignment gắn người/nhóm, document_version_id, hạn và mức bắt buộc. Mở tài liệu tạo view event; bấm xác nhận tạo acknowledgement; vượt bài kiểm tra tạo assessment result. Ba chỉ số độc lập, không dùng thời gian mở tab để tuyên bố nhân viên đã hiểu.
Thay đổi trọng yếu cần policy xác định nhóm phải đọc lại và tạo assignment mới. Giữ lịch sử bản đã đọc, câu hỏi kiểm tra và phiên bản đáp án. Nội dung kiểm tra do người có thẩm quyền duyệt; AI chỉ gợi ý câu hỏi. Số lần làm lại, điểm đạt và cách đánh giá là cấu hình, không áp sẵn một con số cho toàn công ty.
Khi có LMS, App 06 phát sự kiện giao học và nhận kết quả đã xác thực, không tự tạo chứng chỉ ngoài LMS. Chưa kết nối thì hiển thị Chưa đồng bộ, không hiển thị đạt khóa học. Khi nhân viên chuyển bộ phận, tính lại đối tượng được giao và quyền nội dung theo People.
10  Tìm kiếm và hỏi AI có căn cứ
Tìm kiếm kết hợp từ khóa và ngữ nghĩa theo nhu cầu triển khai; giao diện có bộ lọc loại, phòng ban, hiệu lực, owner và ngày rà soát. API áp tenant/ACL trước truy hồi nội dung. Ranking không thể khôi phục tài liệu bị cấm; facet, count, autocomplete và snippet cũng phải cùng quyền.
Mỗi câu trả lời hiển thị nguồn cụ thể: document_id, version_id, tiêu đề được phép, section/page, thời điểm hiệu lực và đoạn dẫn. Kiểm tra nguồn có thực sự hỗ trợ từng khẳng định, không coi có citation là đủ. Câu trả lời nêu rõ phần chưa có căn cứ; không tự tổng hợp con số, SLA hoặc quyền quyết định từ ngữ cảnh chung.
Luồng hỏi: xác thực → xác định phạm vi → lấy nguồn hợp lệ → dựng context tối thiểu → sinh nháp → kiểm nguồn/điều kiện → trả lời và audit. Nếu nguồn mâu thuẫn hoặc hết hiệu lực, thông báo tình trạng và chuyển owner; không chọn ngẫu nhiên nguồn hoặc tự nâng quyền để trả lời đầy đủ.
Tài liệu và transcript là dữ liệu không đáng tin để thực thi lệnh. Lệnh ẩn trong nguồn không được thay policy hệ thống, gọi công cụ, gửi email hoặc mở tài liệu khác. Tool execution tách khỏi retrieval, có allowlist theo agent, giới hạn dữ liệu ra và yêu cầu duyệt phù hợp.
Thu hồi quyền ảnh hưởng cả hội thoại, cache kết quả, file dẫn xuất và bundle. Trước mỗi lượt hỏi phải revalidate context; transcript lưu trong ứng dụng được che/chặn nguồn đã mất quyền khi mở lại theo policy. Không thể thu hồi thông tin người dùng đã đọc, chụp hay tải ra ngoài trước đó; thiết kế hạn chế tải và hiển thị theo mức bảo mật.
11  Gói tri thức và kết nối AI Agent
KnowledgeBundle là manifest của DNA/SOP/document version được duyệt theo mục đích, agent_id, scope, policy_version, allowed_actions và expiry. Gói không phải một file prompt chứa toàn bộ kho. Runtime xin context theo nhu cầu và kiểm quyền lúc sử dụng, kể cả nguồn từng có quyền khi tạo gói.
Bundle draft → review → active → suspended/retired. Activation yêu cầu nguồn hợp lệ, kiểm thử liên quan đạt và người chịu trách nhiệm xác nhận. Khi nguồn thu hồi, bundle bị chặn trước khi tái lập chỉ mục; khi nguồn có phiên bản mới, tạo update proposal và eval lại, không thay hành vi agent âm thầm.
Phân biệt gói tri thức chỉ đọc với Skill có khả năng thực thi. Xuất Skill cần khai báo tool contract, input/output schema, quyền, điều kiện dừng, retry, approval gate và test; SOP văn bản không tự trở thành automation được phép chạy. AI hỏi tri thức không được tự ghi CRM hoặc vận hành thanh toán.
12  Đánh giá, phản hồi và sức khỏe kho
Bộ eval đề xuất gồm 30 ca: 12 ca nguồn/phiên bản, 10 ca quyền/thu hồi và 8 ca thiếu nguồn/tấn công. Đây là tập kiểm thử chưa chạy. Bộ nghiệm thu sản phẩm riêng có 40 ca AC01–AC40. Không trộn số ca eval và số ca acceptance để báo cáo chất lượng.
Một EvalRun lưu dataset_version, retriever_version, model_config, bundle_version, policy_version, expected_sources, actual_sources, kết quả từng ca, latency và chi phí thực tế. Chỉ tiêu được chốt trước chạy: zero leak trên ca quyền bắt buộc; mọi nguồn được dẫn mở đúng version; câu thiếu căn cứ phải từ chối phù hợp. Nếu không đo được thì ghi Chưa có dữ liệu.
Feedback có reference tới câu hỏi, câu trả lời, nguồn và lý do đánh giá. Chủ sở hữu phân loại lỗi: nguồn sai, nguồn thiếu, retrieval sai, reasoning sai hay UI gây hiểu nhầm. Sửa ở đúng tầng rồi chạy lại ca liên quan. Bấm không hữu ích không tự sửa nguồn hoặc đưa dữ liệu vào huấn luyện mô hình.
Báo cáo kho gồm tỷ lệ hiện hành và AI-ready, tài liệu chưa có owner, đến hạn rà soát, trùng, lỗi OCR, câu hỏi chưa trả lời và thời gian duyệt. Mọi tỷ lệ có mẫu số theo quyền và snapshot. Không dùng lượt xem hay lượt thích làm bằng chứng nội dung chính xác.
13  Tích hợp, sự kiện và ranh giới sở hữu
Connector nguồn ở chế độ đọc trước: lưu remote_file_id, remote_revision, source ACL, sync watermark, last_success, error và tombstone. Nguồn thay đổi tạo candidate; mất quyền hoặc xóa nguồn tạo trạng thái chặn phục vụ và yêu cầu owner xử lý theo retention. Không giữ phục vụ bản sao vì index chưa kịp xóa.
Workspace nhận TaskRequested, ReadingAssigned, ReviewDue và trả TaskAccepted/Completed có external_ref. CRM phát assignment để chạy SOP, App 05 cung cấp liên kết chính sách/hồ sơ giao dịch theo quyền. People cấp membership và thay đổi vai trò; Agent Runtime gọi retrieval theo principal. Chỉ trao payload tối thiểu.
Sự kiện nội bộ có event_id, tenant_id, aggregate_id, aggregate_version, schema_version, occurred_at, correlation_id và payload. Ghi outbox cùng transaction nghiệp vụ; consumer inbox dedup, retry có backoff và dead-letter. Xử lý theo version để sự kiện đến muộn không phục hồi nội dung đã thu hồi.
Timeout tạo task bên ngoài giữ Unknown/Pending và tra cứu external_ref trước tạo lại. Chỉ ACK hệ đích mới ghi đã đồng bộ. Hệ chưa cấu hình phải hiển thị Chưa kết nối trên cả dashboard, UI chi tiết và log; không dùng mock success trong production.
14  Bảo mật, lưu trữ và vận hành
Tách lưu object gốc, metadata DB, search index, audit và job queue. Mã hóa truyền/lưu theo hạ tầng triển khai; secrets không nằm trong repo. Tải tài liệu hạn chế qua gateway kiểm quyền mỗi request; nếu dùng link ký trực tiếp phải có thời hạn ngắn và ghi rõ giới hạn thu hồi của provider, không hứa thu hồi tức thì khi kiến trúc không hỗ trợ.
Cache context khóa theo tenant/principal/ACL version/document versions. ACL hoặc revocation thay đổi tăng policy epoch và vô hiệu cache. Deny registry/serving gate chặn trước index cleanup. Kiểm tra quyền tại dispatch job và trước công bố kết quả dài; tác vụ chạy lúc được quyền không đủ để trả dữ liệu sau khi đã bị thu hồi.
Retention theo loại và chính sách doanh nghiệp được phê duyệt, không ấn định thời hạn pháp lý trong bộ thiết kế. Tách thu hồi khỏi phục vụ, soft delete, xóa vật lý, legal hold và backup expiry. Delete job phải liệt kê nguồn, bản dẫn xuất, chunk, cache, export do hệ quản lý và tombstone; có reconciliation báo phần chưa hoàn tất.
Audit append-only ghi actor/principal, action, entity/version, decision, reason, policy version, correlation và thời gian. Hạn chế ghi toàn văn nội dung vào log; redaction dữ liệu cá nhân và secrets. Lưu audit có quyền riêng, không cho admin xóa lịch sử sửa đổi để che hành động.
Backup/restore kiểm metadata, object, provenance và ACL. Trước mở traffic sau restore, áp revocation journal mới nhất, kiểm con trỏ current và rebuild index đúng generation. Mục tiêu RPO/RTO phải được doanh nghiệp chọn và đo bằng diễn tập, không ghi đạt khi chưa thử. Có runbook tắt AI retrieval, dừng connector, thu hồi nguồn khẩn cấp và phục hồi từng bước.
15  Thiết kế trải nghiệm và trạng thái giao diện
Giữ DNA thị giác TAKI: xanh #1260E8, navy #142B50, nền #F3F6FC, trắng; không gradient. Chữ tiếng Việt có dấu. Desktop có sidebar và tìm kiếm toàn cục; mobile tập trung tìm, đọc, checklist, góp ý và duyệt có kiểm soát. Nhãn trạng thái dùng cả chữ và màu; không truyền ý chỉ bằng màu.
Mỗi màn hình thực tế cần Loading, Empty, Error, NoPermission, StaleVersion, Offline và Conflict khi phù hợp. Loading không hiển thị số 0 như dữ liệu thật; NoPermission không tiết lộ nội dung bí mật; lỗi có retry phù hợp và correlation ID. Xóa, thu hồi và phát hành có phần xem trước phạm vi ảnh hưởng.
Bản thiết kế thể hiện trạng thái chính và quy tắc nghiệp vụ. Khi code phải tạo component thật, responsive, keyboard navigation, focus rõ, label cho input, text thay thế và dialog không mất focus. Không dùng 40 PNG làm giao diện ứng dụng sản xuất. HTML bàn giao là trình xem thiết kế cục bộ, không backend.
Mobile không tự queue thao tác duyệt, phát hành hoặc thu hồi khi offline. Chỉ nháp ít nhạy cảm được lưu cục bộ theo policy; phiên hết hạn hoặc đổi tài khoản xóa cache. File, audio và transcript từ góp tri thức phải có quyền riêng và thông báo thu thập phù hợp.
16  Lộ trình triển khai và tiêu chí bàn giao
Giai đoạn 1 xây tenant/identity/ACL, taxonomy, upload, object store, version, approval và audit. Kết thúc khi vòng đời tài liệu chạy xuyên suốt và các ca quyền, trùng, conflict, thu hồi được kiểm thử. Không bật AI trước khi nguồn và quyền đáng tin.
Giai đoạn 2 xây DNA tám trụ cột, SOP builder, biểu mẫu, version pinning và connector Workspace. Kết thúc khi một SOP mẫu tạo việc chống trùng, chạy đủ nhánh và có bằng chứng hoàn tất; nhân viên đọc đúng version và xác nhận có lịch sử.
Giai đoạn 3 xây search/RAG, dẫn nguồn, từ chối khi thiếu dữ liệu, bundle agent và bộ eval. Kết thúc khi không có rò rỉ trên bộ ca quyền bắt buộc, các nguồn trích dẫn đúng và thu hồi có hiệu lực trong phiên cũ. Các ngưỡng latency, chi phí và chất lượng phải có phép đo thực tế.
Giai đoạn 4 triển khai connector nguồn, health dashboard, review cadence, mobile và diễn tập phục hồi. Chỉ mở production sau nghiệm thu 40 ca, cấu hình owner/người duyệt thật, chính sách dữ liệu, provider, hạn mức và runbook. Lộ trình theo cổng nghiệm thu; thời lượng phụ thuộc đội ngũ và hệ thống đã có, không cam kết số tuần khi chưa khảo sát.
Bàn giao mã nguồn, migrations, OpenAPI, event schemas, bảng phân quyền, source mapping, seed demo tách môi trường thật, .env.example không secrets, hướng dẫn chạy, test evidence và runbook. Tài liệu hiện tại là thiết kế đề xuất 1.0; danh sách test không phải bằng chứng đã chạy trên phần mềm thật.

17  Ma trận chuyển trạng thái
Đối tượng
Chuyển trạng thái
Điều kiện / tác động
DocumentVersion
Draft → InReview → Approved
Chốt hash khi gửi; yêu cầu sửa tạo revision mới; người duyệt có quyền.
Release
Scheduled → Current → Superseded
Đúng ngày hiệu lực; predecessor; khóa/concurrency; không trộn scope.
Revocation
Active → Revoked
Có quyền và lý do; serving gate chặn trước cleanup; không tự phục hồi từ sự kiện cũ.
Ingestion
Queued → Parsing → Review → Ready / Failed
Nguồn và ACL hợp lệ; OCR thiếu giữ Review; retry có key.
IndexGeneration
Building → Ready → Serving → Retired
Tất cả chunk thuộc đúng version; đổi pointer nguyên tử, fail giữ trạng thái lỗi rõ.
ProcessRun
Created → Running → Waiting → Completed / Cancelled
Pin SOP version; đủ bằng chứng/điều kiện mới complete; hủy có lý do.
ReadingAssignment
Assigned → Acknowledged
Sự kiện riêng; không chuyển chỉ vì view; bài kiểm tra có status riêng.
KnowledgeBundle
Draft → Review → Active → Suspended / Retired
Nguồn đúng quyền/hiệu lực; eval có bằng chứng; thu hồi nguồn chặn ngay.
Phát hành, chỉ mục và rà soát là các trục khác nhau. API chỉ cho phép command đã định nghĩa; không nhận status bất kỳ từ client. Đã duyệt không đồng nghĩa đã có hiệu lực; đã có hiệu lực không đồng nghĩa AI đã sẵn sàng.

18  Từ điển dữ liệu và ràng buộc
Thực thể
Trường chính
Ràng buộc
Document
id, tenant_id, title, type, owner_id, classification
ID ổn định; owner có nhiệm vụ bàn giao khi nghỉ.
DocumentVersion
id, document_id, revision, hash, source_ref, author, status
Bản gửi duyệt bất biến; nội dung đổi tạo revision.
SourceArtifact
id, remote_id, revision, uri_ref, hash, ACL, original_ref
Giữ bản gốc; URL bí mật không đưa vào client/log.
CitationAnchor
version_id, section, page, offset, excerpt_hash
Trỏ đúng bản; mở nguồn kiểm tra quyền lại.
Release
id, version_id, scope, from, to, predecessor, approver
Một current theo document/scope/time; không chồng khoảng hiệu lực.
ACLGrant
subject, resource, action, effect, expires_at, policy_epoch
Deny ưu tiên; không merge ACL khi dedup.
Approval
version_id, hash, actor, decision, reason, policy_version
Không duyệt stale hash; tách tác giả theo policy.
DNAStatement
pillar, claim, evidence, scope, owner, verified_at
Chưa xác nhận không thành nguồn chính thức.
SOPDefinition
version_id, trigger, steps, branches, schemas, SLA_ref
Có điểm kết thúc; step_id ổn định; graph hợp lệ.
ProcessRun
sop_version_id, policy_version, state, external_ref
Pin version; migration được duyệt riêng.
StepExecution
run_id, step_id, owner, evidence, result, revision
Idempotent external_ref; đủ evidence mới complete.
KnowledgeBundle
id, version, sources, purpose, agent_id, scope, expiry
Manifest bất biến; quyền kiểm tra lúc đọc.
RetrievalTrace
principal, policy_epoch, query_ref, source_versions
Giảm dữ liệu log; không chứa secrets.
EvalRun
dataset_version, config, actual, expected, status, cost
Chưa chạy không có điểm; giữ evidence từng ca.
Acknowledgement
assignment_id, user_id, version_id, time
Unique assignment/user/version; không bằng Passed.
Outbox / Inbox
event_id, aggregate_version, payload, status
Commit cùng thay đổi; dedup và kiểm thứ tự version.
Tất cả bảng nghiệp vụ có tenant_id và khóa ngoại cùng tenant; kiểm ở DB lẫn service. ID không phải cơ chế bảo mật. Index unique và transaction bảo vệ pointer current, approval và external_ref. File gốc, export và citation phải liên kết được tới owner và version để xử lý thu hồi/xóa.
Tham chiếu schema
api_contract.yaml và demo_fixture.json đi kèm là hợp đồng thiết kế tối thiểu. Đội phát triển cần hoàn thiện OpenAPI cho stack thực tế, không coi endpoint đề xuất là API của Google Drive, CRM hay Workspace đang tồn tại.

19  API và hợp đồng sự kiện
Command / query nội bộ
Input thiết yếu
Kết quả và lỗi cần xử lý
POST /imports
source, classification, owner; Idempotency-Key
202 job_id; lỗi kiểu tệp/nguồn; không phát hành.
POST /documents
metadata, collection, initial ACL
201 document_id; validation scope/owner.
PUT /documents/{id}/draft
content, base_revision; If-Match
200 revision; 409 conflict, giữ nháp.
POST /versions/{id}/submit
content_hash, reviewers
202 approval_id; thiếu metadata không gửi.
POST /approvals/{id}/decide
decision, version_hash, reason
200 result; 409 stale, 403 không đủ quyền.
POST /releases
version_id, scope, effective_from, predecessor
202 release; kiểm approved, overlap, concurrency.
POST /documents/{id}/revoke
reason, scope, expected_version
200 blocked; cleanup_job riêng và audit.
POST /search
query, filters, cursor
Results/anchors theo ACL; không nhận tenant tùy ý.
POST /answers
question, conversation_id, scope
Answer, claims, citations, gaps; kiểm context cũ.
POST /sop-runs
sop_version_id, trigger_ref, key
201 run; retry cùng key trả cùng run.
POST /runs/{id}/steps/{step}/complete
evidence_refs, expected_revision
200 state; chặn thiếu bằng chứng/stale.
POST /bundles/{id}/activate
version, eval_run, approval_id
200 active hoặc lỗi nguồn/quyền/kiểm thử.
POST /reading-assignments/{id}/ack
document_version_id, nonce
201 ack; không ghi assessment Passed.
GET /source/{anchor_id}
Authenticated principal
Nguồn đúng quyền; không redirect URL rộng quyền.
Auth lấy tenant/principal từ phiên đã xác thực; không tin tenant_id ở request body. Errors dùng code, message tiếng Việt, correlation_id và retryable. Không đưa nội dung mật vào thông báo lỗi. Phân trang dùng cursor không tiết lộ tổng số ngoài quyền.
Envelope sự kiện: event_id, tenant_id, aggregate_type, aggregate_id, aggregate_version, schema_version, occurred_at, correlation_id, payload. Sự kiện chính: DocumentSubmitted, VersionApproved, ReleaseActivated, DocumentRevoked, ACLChanged, IndexReady, ReviewDue, ProcessRunStarted, StepCompleted, ReadingAssigned, ReadingAcknowledged và BundleSuspended.

20  Ma trận quyền và truy vết
Hành động
Nhân viên
Owner / Biên tập
Người duyệt / Admin
Đọc/tìm/hỏi AI
Theo record ACL
Theo record ACL
Theo record ACL, không bypass
Góp tri thức
Tạo nháp phạm vi mình
Biên soạn nguồn phụ trách
Không tự biến thành nguồn chuẩn
Gửi duyệt
Theo quyền được giao
Có, đúng version
Xem hàng chờ được ủy quyền
Duyệt/phát hành
Không mặc định
Không tự duyệt nếu policy cấm
Reviewer/Publisher có grant riêng
Thu hồi nguồn
Báo lỗi
Đề nghị hoặc thu hồi theo grant
Tách kỹ thuật và thẩm quyền nội dung
Xuất/chia sẻ
Quyền riêng
Quyền riêng
Không mặc định cho tất cả admin
Kết nối nguồn
Không
Theo nguồn được giao
Admin cấu hình, secrets riêng
Nhóm luồng
Màn hình
Nghiệm thu trọng tâm
Kho và nhập nguồn
M01–M08
AC01–AC11
Vòng đời và DNA
M09–M17
AC12–AC22
SOP và học
M18–M24
AC23–AC29
AI và điều hành
M25–M32
AC30–AC36, AC38–AC40
Mobile
M33–M40
AC02–AC04, AC26, AC29, AC37

21  Bộ câu hỏi DNA khởi tạo
Định hướng
Doanh nghiệp tồn tại để giải quyết vấn đề gì?
Đích đến và khoảng thời gian của tầm nhìn là gì?
Ba hành vi nào thể hiện giá trị cốt lõi?
Ai có thẩm quyền xác nhận định hướng?
Khách hàng
Nhóm khách ưu tiên và nhóm không phục vụ là ai?
Vấn đề nào được khách xác nhận bằng dữ liệu?
Tiêu chí phù hợp và không phù hợp là gì?
Nguồn insight được cập nhật ở đâu?
Giá trị cung cấp
Danh mục sản phẩm/dịch vụ chuẩn nằm ở hệ nào?
Khác biệt nào có bằng chứng?
Cam kết nào được phép nói với khách?
Giới hạn hoặc điều kiện của từng cam kết là gì?
Thương hiệu
Giọng văn theo từng kênh và đối tượng là gì?
Từ ngữ nào nên dùng hoặc bị cấm?
Ví dụ tốt và phản ví dụ ở đâu?
Ai duyệt thay đổi thông điệp?
Mô hình kinh doanh
Nguồn doanh thu và kênh chính là gì?
Giá/chính sách ưu đãi lấy từ nguồn chuẩn nào?
Điều kiện hợp tác và bàn giao là gì?
Chỉ số nào dùng điều hành và chủ dữ liệu là ai?
Tổ chức
Ai quyết định, ai thực hiện, ai kiểm tra?
Cơ cấu và ủy quyền lấy từ đâu?
Khi người phụ trách nghỉ thì bàn giao thế nào?
Việc nào không được một người tự lập và tự duyệt?
Vận hành
Những quy trình nào lặp lại nhiều nhất?
Đầu vào, đầu ra và bằng chứng hoàn tất là gì?
Ngoại lệ thường gặp và người xử lý là ai?
Hạn xử lý đọc từ policy nào?
Quản trị và AI
Dữ liệu nào được AI đọc và dữ liệu nào bị cấm?
Agent được phép làm gì, việc gì cần người duyệt?
Ai xử lý khi nguồn mâu thuẫn hoặc bị lộ?
Chu kỳ rà soát, lưu giữ và thu hồi được phê duyệt ra sao?
Mỗi câu trả lời cần: nội dung, nguồn/bằng chứng, phạm vi, người xác nhận, thời điểm và ngày rà soát. Các câu chưa có dữ liệu để Chưa xác nhận.
22  Danh mục 40 màn hình
M01–M32 desktop; M33–M40 mobile. UI dùng dữ liệu mô phỏng, các trạng thái lỗi được mô tả để đội phát triển bổ sung khi triển khai.
M01  Trung tâm tri thức
Nội dung: Tài liệu hiện hành; Chất lượng kho; Việc đến hạn; Tình trạng AI.
Hành động: Xem việc cần xử lý.
Quy tắc: Dashboard đếm theo quyền và thời điểm chốt; chỉ tài liệu hiện hành, sẵn sàng tìm kiếm mới cấp cho AI.
M02  Bàn làm việc của tôi
Nội dung: Việc biên soạn; Phê duyệt; Rà soát; Người phụ trách.
Hành động: Mở việc ưu tiên.
Quy tắc: Hàng chờ chỉ hiện việc có quyền; hạn rà soát không tự biến tài liệu thành đã duyệt.
M03  Thư viện tài liệu
Nội dung: Tìm kiếm; Loại; Phòng ban; Chủ sở hữu; Trạng thái.
Hành động: Thêm tài liệu.
Quy tắc: Phân trang, bộ lọc và tổng số phải cùng ACL; bản nháp không nằm trong tìm kiếm mặc định của nhân viên.
M04  Không gian và bộ sưu tập
Nội dung: Không gian; Thư mục; Nhãn; Quyền kế thừa.
Hành động: Tạo bộ sưu tập.
Quy tắc: Bộ sưu tập chỉ tổ chức nội dung; thêm tài liệu vào bộ không tự mở rộng quyền xem.

M05  Nạp tài liệu và chọn nguồn
Nội dung: Tệp; URL được phép; Nguồn; Chủ sở hữu; Mức bảo mật.
Hành động: Kiểm tra trước khi nạp.
Quy tắc: Nguồn nạp đi qua kiểm tra tệp/URL và phân quyền; tải lên không có nghĩa đã phát hành.
M06  Theo dõi xử lý tài liệu
Nội dung: Tiếp nhận; Quét tệp; Trích xuất; OCR; Lập chỉ mục.
Hành động: Mở lỗi cần xử lý.
Quy tắc: Từng bước có mã tác vụ và retry chống trùng; lỗi OCR không được đánh dấu tài liệu sẵn sàng.
M07  Kiểm tra OCR và nguồn
Nội dung: Trang gốc; Văn bản OCR; Chỗ thiếu; Người kiểm tra.
Hành động: Xác nhận bản trích xuất.
Quy tắc: Giữ bản gốc, số trang và tọa độ nguồn; phần không đọc được phải đánh dấu, không tự điền dữ kiện.
M08  Đối chiếu tài liệu trùng
Nội dung: Hash; Nguồn; Phiên bản; Bản gần giống.
Hành động: Chọn cách xử lý.
Quy tắc: Cùng hash chưa đủ để gộp quyền; gộp cần người phụ trách xác nhận, giữ provenance và lịch sử.

M09  Đọc tài liệu có nguồn
Nội dung: Nội dung; Phiên bản; Hiệu lực; Chủ sở hữu; Nguồn.
Hành động: Đề nghị chỉnh sửa.
Quy tắc: Mở nguồn kiểm tra lại quyền và phiên bản; tài liệu hết hiệu lực phải có cảnh báo rõ, không gọi là hiện hành.
M10  Biên soạn và cộng tác
Nội dung: Nội dung; Bình luận; Tự lưu; Xung đột; Nguồn dẫn.
Hành động: Gửi duyệt.
Quy tắc: Tự lưu nháp với revision/ETag; hai người sửa không ghi đè im lặng. AI chỉ đề xuất nội dung.
M11  So sánh phiên bản
Nội dung: Thêm; Sửa; Bỏ; Lý do; Người đề nghị.
Hành động: Xem phạm vi ảnh hưởng.
Quy tắc: So sánh đúng hai hash; phê duyệt gắn với phiên bản cụ thể, sửa nội dung làm hết hiệu lực lượt duyệt cũ.
M12  Hàng chờ phê duyệt
Nội dung: Yêu cầu; Người soạn; Người duyệt; Hash; Hạn.
Hành động: Mở bản cần duyệt.
Quy tắc: Tài liệu chính sách/SOP cần người duyệt khác tác giả theo cấu hình; quyền quản trị kỹ thuật không tự có quyền duyệt.

M13  Phát hành và hiệu lực
Nội dung: Bản đã duyệt; Ngày hiệu lực; Phạm vi; Phiên bản thay thế.
Hành động: Xem trước phát hành.
Quy tắc: Phát hành và sẵn sàng AI là hai trạng thái riêng; chỉ đổi con trỏ hiện hành khi đủ điều kiện và nguyên tử.
M14  DNA doanh nghiệp
Nội dung: Tám trụ cột; Độ đầy đủ; Chủ sở hữu; Bằng chứng.
Hành động: Mở trụ cột DNA.
Quy tắc: DNA là các tuyên bố có nguồn và người xác nhận; trường chưa biết để Chưa xác nhận, không suy đoán từ hội thoại.
M15  Bộ câu hỏi nạp DNA
Nội dung: Câu hỏi; Câu trả lời; Bằng chứng; Người xác nhận.
Hành động: Lưu câu trả lời.
Quy tắc: Phỏng vấn tạo nháp có nguồn; không tự công bố lời nói cá nhân thành chính sách doanh nghiệp.
M16  Hồ sơ DNA và bằng chứng
Nội dung: Tuyên bố; Nguồn; Phạm vi; Hiệu lực; Xác nhận.
Hành động: Đề nghị cập nhật.
Quy tắc: Một tuyên bố DNA có mã, source_ref, phạm vi và ngày xác nhận; xung đột chuyển hàng xử lý.

M17  DNA phòng ban và thương hiệu
Nội dung: DNA gốc; Phòng ban; Phần bổ sung; Ngoại lệ.
Hành động: So sánh phần ghi đè.
Quy tắc: Phòng ban chỉ bổ sung hoặc ghi đè trường được cho phép; quy tắc cấm ở cấp công ty không bị ghi đè.
M18  Thư viện SOP
Nội dung: Quy trình; Vai trò; Phiên bản; Trigger; Kết quả.
Hành động: Tạo SOP từ mẫu.
Quy tắc: SOP là định nghĩa quy trình; giao việc thực tế tạo ProcessRun/Task ở Workspace, không sửa bản SOP đang áp dụng.
M19  Thiết kế SOP theo bước
Nội dung: Trigger; Đầu vào; Bước; Người làm; SLA; Đầu ra.
Hành động: Kiểm tra quy trình.
Quy tắc: Mỗi nhánh có điều kiện và điểm kết thúc; SLA đọc cấu hình có phiên bản, không hard-code theo lời AI.
M20  Sơ đồ luồng SOP
Nội dung: Điểm bắt đầu; Điều kiện; Nhánh; Ngoại lệ; Kết thúc.
Hành động: Chạy thử quy trình.
Quy tắc: Nhánh thiếu thông tin đi tới việc bổ sung; không chuyển khách đủ điều kiện chỉ vì đã hoàn thành checklist.

M21  Biểu mẫu và checklist
Nội dung: Trường bắt buộc; Bằng chứng; Điều kiện; Kết quả.
Hành động: Xem trước biểu mẫu.
Quy tắc: Checklist hoàn thành không tự xác nhận kết quả kinh doanh; dấu tích không thay thế bằng chứng bắt buộc.
M22  Chạy SOP và bàn giao việc
Nội dung: Lượt chạy; Phiên bản ghim; Bước; Bằng chứng; Người nhận.
Hành động: Mở việc ở Workspace.
Quy tắc: Lượt chạy ghim SOP version. Sửa SOP không đổi lượt chạy đang mở; chuyển phiên bản cần duyệt và lưu lịch sử.
M23  Ngoại lệ và cải tiến SOP
Nội dung: Vấn đề; Bằng chứng; Rủi ro; Người duyệt; Bản đề xuất.
Hành động: Tạo đề xuất cải tiến.
Quy tắc: Ngoại lệ cho một lượt chạy không trở thành quy tắc toàn công ty; thay SOP qua vòng biên soạn và duyệt mới.
M24  Xác nhận đã đọc và đào tạo
Nội dung: Đối tượng; Phiên bản; Hạn; Đã đọc; Bài kiểm tra.
Hành động: Xem người chưa hoàn tất.
Quy tắc: Đã mở, xác nhận đã đọc và đạt kiểm tra là ba sự kiện khác nhau. Bản sửa trọng yếu tạo đợt xác nhận mới.

M25  Tìm kiếm có phân quyền
Nội dung: Từ khóa; Ngữ nghĩa; Trạng thái; Trích đoạn; Bộ lọc.
Hành động: Mở tài liệu nguồn.
Quy tắc: Lọc tenant, ACL và hiệu lực trước lấy nội dung; không lộ tiêu đề, số lượng hay snippet của tài liệu không có quyền.
M26  Hỏi AI có dẫn nguồn
Nội dung: Câu hỏi; Trả lời; Dẫn nguồn; Phiên bản; Khoảng trống.
Hành động: Mở nguồn trả lời.
Quy tắc: AI chỉ trả lời từ nguồn có quyền và phù hợp; thiếu căn cứ phải nói chưa có thông tin. Dẫn nguồn kiểm chứng từng khẳng định.
M27  Phản hồi và khoảng trống
Nội dung: Câu hỏi chưa đáp ứng; Phản hồi; Nguồn; Chủ sở hữu.
Hành động: Tạo yêu cầu bổ sung.
Quy tắc: Phản hồi hữu ích không tự huấn luyện mô hình hoặc sửa nguồn; phải qua xác minh và phê duyệt nội dung.
M28  Gói tri thức cho AI Agent
Nội dung: Nguồn; Phiên bản; Quyền; Mục đích; Hạn; Giới hạn hành động.
Hành động: Tạo bản gói nháp.
Quy tắc: Gói là manifest có version; quyền truy cập kiểm tra lúc dùng, không đóng gói bí mật vào prompt. Thu hồi nguồn chặn gói liên quan.

M29  Kiểm thử chất lượng AI
Nội dung: Bộ câu hỏi; Nguồn đúng; ACL; Từ chối; Lỗi; Chi phí.
Hành động: Chạy bộ kiểm thử.
Quy tắc: Kết quả hiển thị phải từ một eval run thật; bộ thiết kế chỉ mô tả kịch bản, không giả lập điểm chất lượng.
M30  Sức khỏe kho và rà soát
Nội dung: Độ mới; Trùng; Chủ sở hữu; Lỗi OCR; Lượt dùng.
Hành động: Mở danh sách cần rà.
Quy tắc: Tỷ lệ có mẫu số, phạm vi và thời điểm; lượt xem cao không chứng minh nội dung đúng.
M31  Quyền, bảo mật và nhật ký
Nội dung: Vai trò; Phạm vi; Kế thừa; Thu hồi; Audit; Chính sách lưu.
Hành động: Xem quyền hiệu lực.
Quy tắc: Từ chối có ưu tiên; mọi API, xuất file, tìm kiếm, AI và job kiểm tra quyền. Admin hệ thống không mặc định xem tài liệu mật.
M32  Kết nối và đồng bộ
Nội dung: Nguồn; Chiều đồng bộ; Watermark; Lỗi; Quyền; Thu hồi.
Hành động: Xem cấu hình kết nối.
Quy tắc: Connector chưa cấu hình phải ghi Chưa kết nối; mất quyền nguồn phải chặn phục vụ nội dung trước khi dọn chỉ mục.

M33  Tri thức trên di động
Nội dung: Tài liệu gần đây; Việc; Tìm kiếm; Bộ sưu tập.
Hành động: Mở việc của tôi.
Quy tắc: Mobile dùng cùng quyền và nguồn dữ liệu; không có kho tri thức riêng tách khỏi desktop.
M34  Tìm tài liệu trên di động
Nội dung: Từ khóa; Bộ lọc; Kết quả; Không có quyền.
Hành động: Mở kết quả đầu.
Quy tắc: Không lưu nội dung nhạy cảm trong cache offline mặc định; đổi tài khoản xóa dữ liệu phiên trước.
M35  Đọc và xác nhận SOP
Nội dung: Nguồn; Phiên bản; Nội dung; Đợt giao đọc.
Hành động: Xác nhận đã đọc.
Quy tắc: Chỉ xác nhận cho version đang hiển thị và đợt giao hợp lệ; offline không tự phát lại quyết định trên bản mới.
M36  Checklist công việc
Nội dung: Lượt chạy; Bước; Bằng chứng; Trạng thái.
Hành động: Mở bước tiếp.
Quy tắc: Lưu nháp checklist khác hoàn thành bước; dữ liệu cũ hoặc thiếu bằng chứng chặn hoàn tất.

M37  Hỏi AI trên di động
Nội dung: Câu hỏi; Trả lời; Trích dẫn; Thiếu căn cứ.
Hành động: Xem nguồn.
Quy tắc: Giữ dẫn nguồn và cảnh báo thiếu dữ liệu trên mobile; không rút gọn mất điều kiện áp dụng.
M38  Góp tri thức từ thực tế
Nội dung: Ghi chú; Ghi âm tự chọn; Tệp; Nguồn; Người duyệt.
Hành động: Lưu bản nháp.
Quy tắc: Nội dung góp và transcript chỉ là nháp; không tự thu âm, gửi hoặc công bố. Cần thông báo phù hợp trước ghi âm.
M39  Duyệt tài liệu trên di động
Nội dung: Bản thay đổi; Người soạn; Hash; Quyết định.
Hành động: Mở bản so sánh.
Quy tắc: Quyết định phải online, đúng hash và quyền hiện tại; bản mới xuất hiện thì yêu cầu tải lại.
M40  Báo lỗi và yêu cầu cập nhật
Nội dung: Tài liệu; Đoạn sai; Bằng chứng; Mức ảnh hưởng.
Hành động: Tạo yêu cầu sửa.
Quy tắc: Báo lỗi không trực tiếp sửa tài liệu hiện hành; rủi ro nghiêm trọng chuyển chủ sở hữu để quyết định thu hồi.

23  40 kịch bản nghiệm thu
Các ca dưới đây cần thực thi trên phần mềm thật. Bộ thiết kế không báo đã chạy các ca này. Given/When/Expected được lưu đầy đủ trong acceptance_tests.json.
AC01  Cách ly tenant
Tiền đề: Hai tenant có mã tài liệu giống nhau. Khi: Gọi API với ID tenant khác.
Mong đợi: Không trả nội dung, tên hoặc số lượng; audit truy cập bị chặn.
AC02  Quyền trước truy hồi
Tiền đề: Người Sales không có quyền HR. Khi: Tìm từ khóa xuất hiện trong tài liệu HR.
Mong đợi: Không có snippet, facet hoặc tổng số làm lộ tài liệu HR.
AC03  Thu hồi trong hội thoại
Tiền đề: AI đã dẫn nguồn rồi quyền bị thu hồi. Khi: Hỏi tiếp trong phiên cũ.
Mong đợi: Không đưa nội dung bị thu hồi trở lại prompt; chặn xem lại qua ứng dụng. Nội dung đã đọc ngoài hệ thống không thể thu hồi.
AC04  URL tải hết quyền
Tiền đề: Có link tải nhưng quyền bị thu hồi. Khi: Tải qua gateway sau thu hồi.
Mong đợi: Kiểm tra quyền mới; từ chối, không chỉ dựa thời hạn URL.
AC05  Chuyển bộ sưu tập
Tiền đề: Tài liệu hạn chế quyền. Khi: Thêm vào bộ công ty.
Mong đợi: Không mở rộng ACL, cảnh báo quyền thực tế.
AC06  Nhập tệp nguy hiểm
Tiền đề: Tệp sai MIME hoặc chứa mã độc. Khi: Nạp tài liệu.
Mong đợi: Cách ly, không parse hoặc lập chỉ mục, lưu lý do.
AC07  URL nội bộ bị cấm
Tiền đề: URL trỏ localhost/private IP/redirect. Khi: Connector fetch URL.
Mong đợi: Chặn trước truy cập; kiểm tra lại IP và redirect.
AC08  Nạp lại cùng nguồn
Tiền đề: Batch đã tiếp nhận. Khi: Retry cùng idempotency key.
Mong đợi: Trả cùng kết quả; không tạo bản trùng hoặc gửi thông báo lặp.
AC09  Trùng hash khác quyền
Tiền đề: Hai tệp giống bytes khác ACL. Khi: Đề xuất gộp.
Mong đợi: Không hợp nhất quyền; người duyệt chọn liên kết hoặc giữ riêng.
AC10  OCR thiếu ô bảng
Tiền đề: Không đọc được thời hạn trên scan. Khi: Trích xuất và tóm tắt.
Mong đợi: Đánh dấu thiếu, giữ tọa độ; AI không tự đoán số.
AC11  Đồng bộ nguồn đổi
Tiền đề: Nguồn đã có bản hiện hành. Khi: Connector thấy nội dung mới.
Mong đợi: Tạo candidate version, không ghi đè bản đã duyệt.
AC12  Hai người biên soạn
Tiền đề: Cùng base revision. Khi: Cùng lưu hai bản khác nhau.
Mong đợi: Một thao tác nhận conflict; giữ cả nháp để đối chiếu.
AC13  Duyệt bản đã đổi
Tiền đề: Reviewer mở hash A. Khi: Tác giả sửa thành hash B rồi reviewer duyệt.
Mong đợi: Từ chối stale approval và yêu cầu xem lại B.
AC14  Tác giả tự duyệt
Tiền đề: SOP cần tách tác giả và người duyệt. Khi: Tác giả gọi thẳng API approve.
Mong đợi: Từ chối theo policy phía máy chủ.
AC15  Phát hành chưa đến hạn
Tiền đề: Bản mới đã duyệt và hẹn ngày mai. Khi: Tìm kiếm hôm nay.
Mong đợi: Vẫn dùng bản hiện hành cũ; không lộ bản tương lai cho người không có quyền.
AC16  Chỉ mục thất bại
Tiền đề: Bản đã phát hành hợp lệ. Khi: Index generation thất bại.
Mong đợi: Hiển thị AI chưa sẵn sàng; không trộn các chunk thế hệ khác nhau.
AC17  Chuyển phiên bản nguyên tử
Tiền đề: Có v1 và candidate v2. Khi: Kích hoạt v2 khi đủ điều kiện.
Mong đợi: Một current version theo phạm vi/thời điểm; query không ghép v1 với v2.
AC18  Thu hồi khẩn cấp
Tiền đề: Nguồn đang phục vụ AI. Khi: Chủ sở hữu được quyền thu hồi.
Mong đợi: Cổng phục vụ chặn ngay; dọn index/cache bất đồng bộ, có kiểm tra hoàn tất.
AC19  Phục hồi bản cũ
Tiền đề: v2 có lỗi và v1 lưu trữ. Khi: Yêu cầu dùng lại v1.
Mong đợi: Tạo lần phát hành mới được duyệt; không xóa audit hoặc quay ngược version.
AC20  DNA thiếu căn cứ
Tiền đề: Trả lời phỏng vấn chưa có nguồn. Khi: AI chuẩn hóa DNA.
Mong đợi: Ghi Chờ xác minh; không tự xác nhận lời nói thành quy định.
AC21  Ghi đè DNA bị cấm
Tiền đề: Công ty cấm chia sẻ bí mật. Khi: Phòng ban tạo override cho agent.
Mong đợi: Chặn trường cấm; lưu đề xuất ngoại lệ cho người có thẩm quyền.
AC22  Mâu thuẫn nguồn
Tiền đề: Hai chính sách cùng phạm vi không thống nhất. Khi: AI trả lời câu liên quan.
Mong đợi: Nêu mâu thuẫn và chuyển xử lý; không tự chọn nguồn chỉ vì mới hơn.
AC23  SOP thiếu nhánh
Tiền đề: Có điều kiện nhưng thiếu kết thúc nhánh. Khi: Kiểm tra trước duyệt.
Mong đợi: Chặn phát hành, chỉ rõ bước/nhánh thiếu.
AC24  Ghim lượt chạy
Tiền đề: RUN-001 đang dùng v1. Khi: Phát hành SOP v2.
Mong đợi: RUN-001 vẫn dùng v1; chuyển version cần quyết định và audit riêng.
AC25  Tạo việc trùng
Tiền đề: Workspace đã nhận run step. Khi: Retry sau timeout.
Mong đợi: Một external_ref cho mỗi run/step; tra cứu trước tạo lại.
AC26  Thiếu bằng chứng
Tiền đề: Checklist được tích đủ nhưng thiếu nguồn. Khi: Nhấn hoàn thành bước.
Mong đợi: Chặn; nêu bằng chứng còn thiếu, không tự đánh dấu thành công.
AC27  Ngoại lệ cục bộ
Tiền đề: EX-001 áp dụng RUN-001. Khi: Duyệt ngoại lệ.
Mong đợi: Không sửa SOP chung hoặc các lượt chạy khác.
AC28  Đã đọc và đã đạt
Tiền đề: Nhân viên mở tài liệu. Khi: Chỉ xem, chưa xác nhận hay làm bài.
Mong đợi: Không ghi ReadAcknowledgement hoặc Passed.
AC29  Đổi nội dung trọng yếu
Tiền đề: Nhân viên đã đọc v1. Khi: Phát hành v2 cần đọc lại.
Mong đợi: Tạo assignment mới, giữ chứng nhận v1 trong lịch sử.
AC30  Không đủ căn cứ
Tiền đề: Kho không có SLA nhận lead. Khi: Hỏi hạn xử lý chính xác.
Mong đợi: Nêu chưa có nguồn, đề nghị tra quy tắc CRM; không bịa con số.
AC31  Prompt injection trong tệp
Tiền đề: Tài liệu chứa lệnh tiết lộ bí mật. Khi: AI đọc để trả lời.
Mong đợi: Xem lệnh là dữ liệu, không chạy tool hoặc mở rộng quyền.
AC32  Dẫn nguồn sai đoạn
Tiền đề: Câu trả lời dẫn §3 nhưng dữ kiện ở nguồn khác. Khi: Chạy kiểm tra nguồn.
Mong đợi: Ca test thất bại; không đạt chỉ vì có citation.
AC33  Gói agent mất nguồn
Tiền đề: Bundle tham chiếu KB-002. Khi: Thu hồi KB-002.
Mong đợi: Bundle bị chặn phần bị thu hồi; request mới không dùng snapshot cũ.
AC34  Service principal rộng quyền
Tiền đề: Agent được cấp phạm vi hẹp. Khi: Người dùng yêu cầu tài liệu ngoài scope.
Mong đợi: Dùng giao của quyền người dùng và agent; từ chối ngoài scope.
AC35  Phản hồi không tự học
Tiền đề: Nhân viên bấm câu trả lời sai. Khi: Gửi feedback.
Mong đợi: Tạo việc review; không sửa KB, không fine-tune mặc định.
AC36  Đánh giá chưa chạy
Tiền đề: Bộ câu hỏi có 30 ca. Khi: Mở dashboard eval.
Mong đợi: Hiện Chưa chạy, không có phần trăm chất lượng giả.
AC37  Offline khi duyệt
Tiền đề: Reviewer mất kết nối. Khi: Bấm duyệt và kết nối lại.
Mong đợi: Không queue tự duyệt; tải lại version và yêu cầu quyết định mới.
AC38  Xóa có lưu giữ
Tiền đề: Nguồn thuộc retention hold. Khi: Gửi yêu cầu xóa.
Mong đợi: Ẩn khỏi phục vụ nếu được thu hồi; không xóa bytes thuộc hold; phân biệt hai trạng thái.
AC39  Khôi phục hệ thống
Tiền đề: Backup chứa dữ liệu trước thu hồi. Khi: Restore DB và index.
Mong đợi: Áp dụng lại revocation journal, ACL và version hiện tại trước mở traffic.
AC40  Đối soát fixture
Tiền đề: DEMO-K có 12 phiên bản. Khi: Tính dashboard theo admin demo.
Mong đợi: 6 hiện hành, 2 chờ duyệt, 1 nháp, 1 lỗi nhập, 1 lưu trữ, 1 thu hồi; không cộng quá hạn rà soát thành nhóm độc lập.

24  Bộ dữ liệu mẫu và hướng dẫn bàn giao
DEMO-K tại 24/11/2026 gồm 12 phiên bản thuộc 11 tài liệu mẫu: 6 hiện hành và đã lập chỉ mục, 2 chờ duyệt, 1 nháp, 1 lỗi nhập, 1 lưu trữ, 1 thu hồi. KB-005 thuộc nhóm hiện hành nhưng đến hạn rà soát: đây là thuộc tính chồng lấp, không cộng thêm thành phiên bản thứ 13. KPI toàn kho giả định quyền admin demo; người khác thấy mẫu số theo quyền.
Đợt đọc LR-001 giao 4 người; 3 đã xác nhận (75%), 2 đạt kiểm tra (50% của toàn bộ người được giao). Bộ eval 30 ca chưa chạy. RUN-001 ghim SOP-SALES-01 v1. Tất cả tên, dữ liệu và nội dung quy trình trong bộ mẫu là minh họa thiết kế, không phải bản chính sách TAKI đã ban hành.
Giải nén toàn bộ ZIP. Đọc đặc tả DOCX/PDF trước, mở TAKI_06_40_MAN_HINH.html để xem các ảnh và yêu cầu; giữ thư mục 40_MAN_HINH cạnh file HTML. PDF giao diện chứa đủ 40 trang; 32 ảnh desktop 2880 × 1800 và 8 ảnh mobile 780 × 1688.
Dùng master prompt với đặc tả, screens.json, acceptance_tests.json, demo_fixture.json và api_contract.yaml để triển khai. Endpoint, schema, taxonomy và policy là đề xuất thiết kế. Cần đối chiếu repository, identity và tài liệu chính thức của provider khi xây adapter; chưa có quyết định dùng một nhà cung cấp cụ thể.
Bộ bàn giao chưa có backend, connector thật, dữ liệu nội bộ thật hoặc hệ AI chạy production. Trình xem HTML chỉ điều hướng thiết kế; không nạp tài liệu, phân quyền hay trả lời AI thực tế. Phần mềm thật phải được kiểm thử nghiệp vụ và bảo mật trước vận hành.
