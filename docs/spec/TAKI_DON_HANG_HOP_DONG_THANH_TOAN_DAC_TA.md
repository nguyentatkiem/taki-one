Đặc tả phần mềm TAKI Đơn hàng Hợp đồng và Thanh toán
Hồ sơ phát triển mini app quản trị giao dịch trong hệ điều hành doanh nghiệp TAKI
Dành cho Nguyễn Tất Kiểm và đội phát triển sản phẩm Phiên bản đề xuất 1.0  |  23 tháng 11 năm 2026
Bộ hồ sơ xác định nghiệp vụ, dữ liệu, quyền, API nội bộ, tích hợp và nghiệm thu để nối CRM với ký hợp đồng, thu tiền và bàn giao. Trọng tâm là kiểm soát số tiền và chứng từ xuyên suốt giao dịch, đồng thời giữ trải nghiệm sử dụng thống nhất với các mini app TAKI.
Phạm vi bàn giao
Đặc tả nghiệp vụ và kiến trúc để triển khai bằng đội phát triển hoặc công cụ vibe coding.
40 màn hình gồm 32 desktop và 8 mobile; ảnh PNG, PDF và trình xem HTML.
40 kịch bản nghiệm thu và bộ dữ liệu minh họa có tổng tiền đối soát được.
Master prompt triển khai, lộ trình theo giai đoạn và các quyết định cần chốt trước production.

Mục lục nội dung
01 Mục tiêu và ranh giới sản phẩm
02 Vai trò và nguyên tắc kiểm soát
03 Hành trình giao dịch và các cổng kiểm soát
04 Đơn hàng và dữ liệu dòng hàng
05 Hợp đồng và quản lý phiên bản
06 Luồng ký và quản lý bằng chứng
07 Lịch thu và yêu cầu thanh toán
08 Khoản thu và phân bổ tiền
09 Đối soát và xử lý chênh lệch
10 Công nợ hoàn tiền và tranh chấp
11 Hóa đơn bàn giao và cổng khách
12 Báo cáo và bộ dữ liệu minh họa
13 AI Agent và tự động hóa
14 Mô hình dữ liệu và các bất biến
15 API và sự kiện tích hợp
16 Thiết kế giao diện và trạng thái dùng chung
17 Bảo mật vận hành và chất lượng
18 Lộ trình triển khai và điều kiện nghiệm thu
19 Ma trận trạng thái và điều kiện chuyển 20 Từ điển dữ liệu tối thiểu 21 Ma trận quyền và truy vết nghiệp vụ 22 Danh mục 40 màn hình 23 Bộ kịch bản nghiệm thu 24 Nguồn tham chiếu và bàn giao

1 Mục tiêu và ranh giới sản phẩm
TAKI Order Contract Payment OS quản trị giao dịch từ lúc nhận cơ hội thắng hoặc đơn hợp lệ đến hợp đồng, lịch thu, khoản thu đã xác nhận, bàn giao và đóng hồ sơ. Sản phẩm dành cho Nguyễn Tất Kiểm và đội phát triển hệ điều hành TAKI, ưu tiên bán khóa học B2C, coaching B2B và dịch vụ triển khai AI.
Kết quả cần đạt là mỗi giao dịch có một hồ sơ liên kết, mỗi khoản tiền có nguồn kiểm chứng và mỗi ngoại lệ có người xử lý. Sales biết tình trạng giao dịch; pháp chế kiểm soát nội dung; tài chính kiểm soát tiền; vận hành chỉ nhận bàn giao khi đủ điều kiện. Người quản lý truy được từ chỉ số tổng tới từng chứng từ.
CRM là nguồn chuẩn khách hàng, cơ hội và báo giá. App này sở hữu đơn hàng, phiên bản hợp đồng, lịch nghĩa vụ, yêu cầu thanh toán, phân bổ và quy trình đối soát. Ngân hàng/cổng thu cung cấp bằng chứng giao dịch; hệ thống kế toán sở hữu sổ cái và ghi nhận doanh thu; nhà cung cấp hóa đơn sở hữu kết quả phát hành. Nếu đã có hệ tài chính, app dùng adapter đọc/ghi qua quy trình được ủy quyền, không tạo hai nguồn xác nhận tiền.
Workspace sở hữu chat, việc và thông báo; app giao dịch sở hữu quyết định nghiệp vụ. People OS cung cấp danh tính và trạng thái nhân sự. LMS hoặc hệ vận hành sở hữu quyền học và kết quả bàn giao. Các hệ thống trao đổi tham chiếu và sự kiện, không sao chép toàn bộ hồ sơ ngoài quyền.
Phạm vi gồm 32 giao diện desktop và 8 mobile; cổng khách là phạm vi truy cập riêng. Bộ bàn giao là thiết kế để phát triển, không thực hiện thu tiền, ký hợp đồng hoặc kết nối tài khoản thật. Không xây kế toán tổng hợp, kho, trả lương hoặc giữ thông tin thẻ ngân hàng trong MVP.
2 Vai trò và nguyên tắc kiểm soát
Sales tạo đơn nháp từ báo giá được chấp nhận, xem đơn được giao và đề nghị thay đổi. Sales không tự xác nhận tiền vào, sửa khoản thu đã đối soát hoặc tự duyệt ngoại lệ của mình. CSKH xem nghĩa vụ và trạng thái phục vụ trong phạm vi bàn giao, không mặc nhiên xem tài khoản ngân hàng đầy đủ.
Pháp chế hoặc người phụ trách hợp đồng duyệt mẫu, điều khoản và thẩm quyền ký. Tài chính lập/kiểm tra lịch thu, xác nhận đối soát, phân bổ, đề nghị hoặc thực hiện hoàn theo phân quyền. Người duyệt tiền độc lập với người đề nghị; cơ chế kiêm nhiệm chỉ được mở bằng chính sách ngoại lệ có audit, không mặc định cho mọi công ty.
Giám đốc duyệt theo hạn mức và phạm vi pháp nhân. Quyền điều hành không tự cấp quyền ký thay khách hoặc xác nhận giao dịch ngân hàng. Quản trị kỹ thuật quản lý connector, tài khoản và vận hành; quyền đọc tài liệu và thao tác tiền phải cấp riêng.
Mọi quyền gồm tenant, pháp nhân, vai trò, bản ghi, trường và hành động. Kiểm tra quyền ở API, tìm kiếm, file, export, AI và job nền. Ủy quyền có thời gian bắt đầu/kết thúc, người thay thế, giới hạn tiền và phạm vi; thu hồi phải vô hiệu hóa cả phiên và job chưa thực hiện.
3 Hành trình giao dịch và các cổng kiểm soát
B2C: khách chấp nhận đề nghị bán -> tạo đơn -> xác định thông tin người mua và giá cuối -> xác nhận đơn -> tạo yêu cầu thanh toán -> nhận bằng chứng nguồn -> phân bổ -> kiểm tra điều kiện cấp quyền -> gửi yêu cầu LMS -> nhận kết quả. Chính sách B2C quyết định giao dịch nào cần hợp đồng riêng; app không bắt mọi đơn đi qua cùng luồng ký B2B.
B2B: cơ hội thắng -> tạo hoặc liên kết đơn -> soạn hợp đồng -> duyệt nội dung -> xác minh người ký -> gửi ký -> kiểm tra đủ chữ ký và điều kiện hiệu lực -> thu theo đợt -> bàn giao theo mốc -> nghiệm thu -> tất toán hoặc gia hạn. Có thể thu đặt cọc trước ký nếu chính sách đã duyệt; phải thể hiện ngoại lệ, không bỏ qua bước ký âm thầm.
Bốn chiều trạng thái độc lập: thương mại của đơn, pháp lý của hợp đồng, tài chính của thanh toán và thực hiện của bàn giao. Giao diện chi tiết luôn thể hiện cả bốn. Các cổng bàn giao dùng điều kiện có phiên bản: hợp đồng hiệu lực khi bắt buộc, đủ phần tiền quy định, không bị giữ do tranh chấp và thông tin người nhận đầy đủ.
Tạo đơn từ OpportunityWon dùng khóa tenant + source_system + opportunity_id + won_occurrence_id. Gửi lại cùng sự kiện trả cùng order_id. Nếu mở lại rồi chốt lại, hệ thống kiểm tra đơn hiện có trước đề nghị tạo mới; người dùng phải chọn điều chỉnh hay giao dịch mới, không tự sinh đơn trùng.
4 Đơn hàng và dữ liệu dòng hàng
Order gồm customer_id từ CRM, pháp nhân bán, người mua thực tế, người trả tiền nếu khác, nguồn, currency, owner, trạng thái, version và các snapshot. Địa chỉ, tên pháp lý, mã số thuế nếu có, email nhận hợp đồng/hóa đơn được kiểm tra theo mục đích. Sửa hồ sơ CRM không sửa ngầm thông tin giao dịch đã xác nhận.
OrderLine giữ product_id, product_version, SKU, tên hiển thị tại giao dịch, quantity, unit, unit_price, discount, tax_category, tax_rate hoặc trạng thái chưa xác định, tax_amount, line_total và quyền lợi đi kèm. Gói học hoặc coaching phải ghi rõ phạm vi, số người tham gia, lịch, thời hạn quyền lợi và điều kiện chuyển/hoãn nếu được phép.
Dùng decimal ở mọi tầng và truyền số tiền bằng chuỗi hoặc đơn vị nhỏ nhất nhất quán. Tổng trước thuế bằng tổng dòng sau giảm; tổng cuối bằng trước thuế cộng thuế và phí hợp lệ. Phân bổ giảm toàn đơn xuống dòng theo quy tắc có phần dư xác định; không làm tròn bằng số thực binary. Thiếu cấu hình thuế thì chỉ lưu nháp, không tự hiểu là 0%.
Khi xác nhận, lưu snapshot bất biến và hash. Các thay đổi tiền, số lượng, phạm vi, tài khoản nhận hoặc lịch thu có yêu cầu riêng, lý do, người duyệt và version. Hủy phần chưa thực hiện cần xác định nghĩa vụ còn lại, ảnh hưởng hợp đồng, lịch thu, hóa đơn và quyền lợi; không xóa giao dịch đã có tiền.
5 Hợp đồng và quản lý phiên bản
Contract liên kết một hoặc nhiều đơn cùng tenant, pháp nhân và tiền tệ theo chính sách. MVP ưu tiên một hợp đồng cho một đơn để giảm phân bổ phức tạp; quan hệ nhiều đơn được chuẩn bị trong data model và không cộng trùng tổng. ContractVersion gồm template_version, nội dung, các bên, người ký, ngày, nghĩa vụ, file_hash và trạng thái.
Mẫu có danh mục biến bắt buộc, điều khoản được khóa, điều khoản được tùy chỉnh và người duyệt. Bộ soạn thảo kiểm tra biến chưa điền, thông tin các bên mâu thuẫn, lịch thu lệch tổng và thiếu mốc bàn giao. Nội dung do AI sinh phải có dấu là nháp và nguồn; người chịu trách nhiệm xem toàn bộ trước gửi duyệt.
Nháp có thể sửa với optimistic locking. Khi gửi duyệt khóa một version; quyết định gắn đúng hash. Sau phát hành hoặc gửi ký, mọi thay đổi nội dung tạo bản mới và quy trình thu hồi/thay thế envelope cũ. Không lấy dấu duyệt cũ gắn lên nội dung mới, không ghi đè file đã ký.
Phụ lục là tài liệu có version và luồng ký riêng, tham chiếu hợp đồng gốc và phạm vi thay đổi. Phụ lục được xác nhận có thể tạo OrderAdjustment và PaymentScheduleVersion mới bằng giao dịch nghiệp vụ có kiểm soát; chữ ký phụ lục không tự suy ra đã cập nhật số tiền nếu tác vụ đồng bộ chưa hoàn tất.
6 Luồng ký và quản lý bằng chứng
Chọn phương thức ký theo loại giao dịch, thẩm quyền người ký, chính sách pháp lý đã duyệt và khả năng nhà cung cấp. Giao diện phân biệt chấp thuận điện tử, ký điện tử và ký số; không mặc định một nút đồng ý, OTP hoặc ảnh chữ ký đáp ứng mọi yêu cầu ký. App hỗ trợ lưu bản ký ngoài hệ thống nhưng phải có nguồn, người kiểm tra và trạng thái xác minh riêng.
SignatureEnvelope tham chiếu contract_version_id, content_hash, provider, external_id, thứ tự ký, người ký và deadline. Trước gửi, xác minh người đại diện/ủy quyền và thông tin liên hệ. Khi timeout tạo envelope, tra cứu theo request key trước tạo lại để tránh hai bộ ký song song.
Callback phải xác thực và chống lặp; kết quả hoàn tất cần đối chiếu envelope, tài liệu và đủ người ký bắt buộc. Lưu file gốc đã ký, hash, bằng chứng, timestamps, kết quả kiểm tra chữ ký khi hỗ trợ và trạng thái xác minh. Đã ký đủ không tự bằng Đang hiệu lực: điều kiện và ngày hiệu lực là trường riêng.
Từ chối, hết hạn, thu hồi hoặc thay người ký đều có lý do và audit. Callback đến muộn của envelope đã thu hồi được lưu nhưng không tự đưa bản cũ thành hiệu lực. Tài liệu có link tải ngắn hạn; quyền kiểm tra lại mỗi lần tải. Retention và legal hold do chủ quy trình quyết định, không hardcode số năm.
7 Lịch thu và yêu cầu thanh toán
PaymentScheduleVersion mô tả từng installment: số tiền nghĩa vụ, điều kiện kích hoạt, due_date hoặc công thức ngày, tiền đã phân bổ ròng và trạng thái. Đợt gắn nghiệm thu chưa có ngày phải hiển thị Chưa xác định hạn, không đưa vào nhóm quá hạn. Khi điều kiện phát sinh, lưu mốc nguồn và ngày hạn đã tính.
Tổng nghĩa vụ đợt phải bằng nghĩa vụ đơn sau điều chỉnh. Đổi lịch đã được duyệt tạo phiên bản mới, mapping số tiền đã thu sang lịch mới và lý do; giữ lịch cũ cho báo cáo tại thời điểm. Không phân bổ cùng khoản tiền hai lần khi chuyển lịch.
PaymentRequest là đề nghị thu, có order_id, installment_id, amount, currency, receiving_account_version, reference, expires_at và trạng thái. Nội dung gửi khách phải hiển thị người thụ hưởng, số tiền, đơn và kênh hỗ trợ. Link/QR lấy từ adapter có cấu hình được kiểm tra; bản thiết kế chỉ dùng khung demo không quét được.
Thông tin tài khoản nhận phải được xác minh độc lập và phê duyệt trước áp dụng. Thay tài khoản cần vô hiệu hóa yêu cầu cũ hoặc thông báo thay thế theo quy trình. Người dùng không được tự nhập tài khoản tùy ý vào một link thu chính thức. Nhấn Tôi đã chuyển chỉ tạo thông báo chờ đối chiếu.
8 Khoản thu và phân bổ tiền
Tách BankTransaction hoặc ProviderTransaction, Receipt và Allocation. Giao dịch nguồn là bằng chứng; Receipt là khoản thu được xác nhận; Allocation là cách gắn khoản thu vào đơn/đợt. Một khoản thu có thể chia nhiều đơn, một đơn có nhiều khoản thu; khoản chưa rõ khách giữ tài khoản chờ phân bổ.
Receipt chỉ được xác nhận từ connector tin cậy hoặc quy trình tài chính kiểm tra bằng chứng đủ điều kiện. Ảnh chụp giao dịch của khách không phải xác nhận ngân hàng. Receipt status gồm PendingVerification, Confirmed, Reversed; reversal liên kết bản gốc, không xóa. Khoản thu tiền mặt nếu được dùng phải có phiếu và kiểm tra quỹ theo quy trình riêng.
Một allocation phải cùng tenant, pháp nhân nhận và tiền tệ, trừ luồng chuyển tiền/quy đổi riêng đã được phê duyệt. Tổng allocation hiệu lực không vượt số tiền khả dụng sau reversal, refund và phần đang được giữ chỗ. Dùng transaction/row lock cho ghi tiền; không chỉ dựa vào phép kiểm tra ở trình duyệt.
Chuyển nhầm đơn dùng cặp đảo phân bổ và phân bổ mới trong một giao dịch nguyên tử, có người duyệt nếu vượt quyền. Tiền thừa giữ ở số dư khách hoặc chưa phân bổ; hoàn hoặc chuyển đơn cần yêu cầu rõ. Không ép phần thừa vào doanh thu hoặc tự đánh dấu một đơn khác đã thanh toán.
9 Đối soát và xử lý chênh lệch
Đối soát hai lớp: giao dịch khách trả với Receipt; tổng cổng thanh toán với tiền thực nhận ngân hàng sau phí, hoàn và điều chỉnh. Khoản khách trả 10 triệu, phí cổng 0,2 triệu, ngân hàng nhận 9,8 triệu thì đơn được phân bổ 10 triệu nếu khoản khách trả được xác nhận; phí theo hệ tài chính, không cộng nợ khách thêm 0,2 triệu.
Match ưu tiên external_transaction_id, reference đã kiểm soát, tài khoản, tiền tệ và số tiền. Gần giống tên hoặc thời điểm chỉ tạo ứng viên để kiểm tra. Một sự kiện webhook có thể đại diện giao dịch đã có trong sao kê; phải liên kết bằng identity nguồn, không tạo Receipt thứ hai.
Nhập sao kê gồm upload, kiểm tra định dạng, ánh xạ, preview lỗi và commit theo import_batch_id. Hai tệp chứa giao dịch trùng không được cộng lại; nếu nguồn thiếu ID dùng fingerprint có namespace và hàng kiểm tra va chạm, không gộp mù theo cùng số tiền/ngày.
Phiên đối soát có opening/closing totals, các dòng khớp, chưa khớp, phí và người duyệt. Hàng chờ ngoại lệ có owner, deadline, bằng chứng, trao đổi và kết quả. Chốt kỳ giữ snapshot; sửa sau chốt bằng điều chỉnh kỳ thích hợp hoặc mở kỳ có quyền và audit, không thay lịch sử im lặng.
10 Công nợ hoàn tiền và tranh chấp
Nghĩa vụ hiện tại = tổng đơn đã xác nhận + điều chỉnh tăng - điều chỉnh giảm. Thu ròng phân bổ = phân bổ thu xác nhận - phân bổ hoàn/reversal xác nhận. Số dư nghĩa vụ = nghĩa vụ hiện tại - thu ròng phân bổ; phải thu = max(số dư, 0); dư có = max(-số dư, 0). Tiền chưa phân bổ không tự giảm nợ đơn.
Hoàn tiền và giảm nghĩa vụ là hai nghiệp vụ riêng. Nếu thu 90 triệu rồi hoàn 6 triệu mà nghĩa vụ vẫn 120 triệu, còn phải thu là 36 triệu. Nếu đồng thời giảm nghĩa vụ hợp lệ 6 triệu, còn phải thu là 30 triệu. UI và báo cáo phải giải thích được cả hai trường hợp.
RefundRequest có giao dịch gốc, amount, reason, beneficiary đã xác minh, approval_id và idempotency_key. Trước gửi giữ chỗ số tiền; tổng hoàn thành công + đang xử lý không vượt số thu còn hoàn được. Hoàn từng phần và nhiều lần đều kiểm tra cùng invariant. Nếu bên ngoài timeout, trạng thái Unknown hoặc Processing; tra cứu kết quả trước retry, không tạo mã hoàn mới.
Tranh chấp là một hồ sơ riêng có mức tiền, trạng thái, bằng chứng và hạn. Tạm dừng nhắc hoặc bàn giao theo chính sách; không tự giảm nợ vì có tranh chấp. Chargeback được xác nhận tạo reversal và đánh giá lại quyền lợi; không xóa lịch sử cung cấp dịch vụ. Thay đổi quyền học cần luồng đã được duyệt, có con người xử lý trường hợp dịch vụ đã sử dụng.
Aging chốt theo ngày kinh doanh của doanh nghiệp và due_date từng đợt, tách chưa đến hạn, 1–7, 8–30, 31–60, trên 60 và chưa có hạn. Nhắc thu kiểm tra lại số dư, người nhận, quyền liên hệ theo mục đích giao dịch, tranh chấp và tần suất ngay trước gửi. Lịch nhắc tự động cần phê duyệt chính sách và nút dừng.
11 Hóa đơn bàn giao và cổng khách
InvoiceRequest chỉ là yêu cầu phát hành, gồm buyer snapshot, dòng hàng, tax configuration, order references và trường nhà cung cấp cần. InvoiceDocument là kết quả có ID nguồn, số/ký hiệu, trạng thái, XML/PDF và thời điểm xác nhận. Không dùng phiếu thu hoặc PDF tự dựng thay hóa đơn chính thức.
Thời điểm lập, thuế suất, điều chỉnh/thay thế hóa đơn do kế toán cấu hình và xác nhận theo quy định áp dụng. Tài liệu không mặc định phải thu đủ mới lập hóa đơn. Timeout phát hành phải truy trạng thái theo request key trước gửi lại. Thuế chưa xác định là trạng thái chặn, không đưa vào trường zero để tiếp tục.
FulfillmentRequest chứa order_version, dòng quyền lợi, người nhận, cổng đã đạt và snapshot điều kiện. Kiểm tra quyền và trạng thái ngay trước gửi. LMS/vận hành phản hồi external_id, accepted_at và trạng thái; gửi thành công không đồng nghĩa cấp quyền thành công. Đóng hồ sơ khi các nghĩa vụ, công nợ và bàn giao đã được xử lý theo chính sách.
Cổng khách tách khỏi Workspace nội bộ. Khách xem đúng đơn của mình, tài liệu được chia sẻ, lịch thu, chứng từ và yêu cầu hỗ trợ. Người mua, người học và người trả tiền có thể khác nhau, nên quyền phải khai báo quan hệ cụ thể. Magic link ngắn hạn, token lưu hash, thu hồi được và xác thực tăng cường cho tài liệu nhạy cảm.
12 Báo cáo và bộ dữ liệu minh họa
Các màn hình tổng quan dùng bộ DEMO-A tại cuối ngày 23/11/2026, tiền tệ VND. Đây là số minh họa độc lập với snapshot CRM trước đó. DH-201 Minh An là đơn 120 triệu, điều chỉnh giảm 6 triệu, thu 90 triệu, hoàn 6 triệu: nghĩa vụ 114 triệu, thu ròng 84 triệu, còn 30 triệu. DH-202 Bình Minh nghĩa vụ 80 triệu, thu 20 triệu, còn 60 triệu. DH-203 An Phát nghĩa vụ 40 triệu, thu đủ 40 triệu. DH-204 Đại Việt nghĩa vụ 20 triệu, chưa thu.
Tổng bốn đơn: nghĩa vụ gốc 260 triệu, điều chỉnh giảm 6 triệu, nghĩa vụ hiện tại 254 triệu; thu đã phân bổ trước hoàn 150 triệu; hoàn 6 triệu; thu ròng phân bổ 144 triệu; phải thu 110 triệu. TX-005 thu xác nhận 5 triệu chưa phân bổ làm tổng khoản thu xác nhận toàn sổ là 155 triệu và thu ròng toàn sổ là 149 triệu. TX-006 thông báo 2 triệu chưa xác nhận bị loại khỏi số thu.
Nợ quá hạn minh họa là 30 triệu: DH-202 còn 10 triệu ở đợt hạn 15/11, DH-204 còn 20 triệu hạn 10/11. Phần 80 triệu còn lại chưa tới hạn. DH-202 có tổng đợt 1 là 40 triệu gồm 30 triệu hạn 15/11 và 10 triệu hạn 30/11, đã trả 20 triệu vào phần hạn 15/11; đợt 2 là 40 triệu hạn 05/12. Yêu cầu PR-202-01 tổng 20 triệu là phần chưa trả của đợt 1; danh sách aging tách theo hai tiểu mốc.
DH-201 lịch sau điều chỉnh: 60 triệu hạn 20/11 đã thu đủ; 30 triệu hạn 30/11 đã phân bổ ròng 24 triệu; 24 triệu hạn 20/12 chưa thu. RF-201 được hoàn từ TX-002. Hồ sơ RF-205 và ví dụ cổng thu GATE-001 là fixture tình huống riêng, không cộng vào dashboard DEMO-A; giao diện ghi rõ phạm vi.
Các chỉ số bắt buộc định nghĩa: giá trị đơn theo ngày xác nhận; số hợp đồng theo phiên bản hiệu lực; tiền thu theo ngày giao dịch đã xác nhận; phân bổ theo ngày hiệu lực phân bổ; công nợ là snapshot tại ngày chốt; tiền dự kiến theo hạn chưa thu. Doanh thu kế toán chỉ đọc từ nguồn kế toán và hiển thị Chưa kết nối khi chưa có nguồn. Mỗi tile có drill-down, bộ lọc và ngày cập nhật.
13 AI Agent và tự động hóa
Agent kiểm tra đơn tìm thiếu trường, lệch tổng và báo giá hết hạn; Agent hợp đồng so sánh điều khoản với mẫu đã duyệt và trích vị trí thay đổi; Agent đối soát đề xuất ứng viên khớp; Agent thu nợ đề xuất việc ưu tiên và bản nháp; Agent bàn giao kiểm tra checklist. Không gọi điểm tin cậy AI là bằng chứng thanh toán hoặc kết luận pháp lý.
Mỗi Agent có chủ sở hữu, phiên bản prompt/model, nguồn được truy, bộ công cụ, trigger, quota, giới hạn tiền, đầu ra schema và điều kiện dừng. Đầu ra gồm đề xuất, lý do, record IDs, thời điểm nguồn, phần chưa biết và người cần xác nhận. Tài liệu khách và nội dung ngân hàng là dữ liệu không tin cậy đối với chỉ dẫn công cụ.
AI không tự ký thay, duyệt hợp đồng, xác nhận tiền, đổi người thụ hưởng, thực hiện hoàn, xuất dữ liệu hàng loạt hoặc mở quyền học. Mọi đề xuất chuyển thành yêu cầu nghiệp vụ qua cùng API và quyền như người dùng; người duyệt phải nhìn đúng bản cuối trước xác nhận. Tự động hóa nhắc theo mẫu chỉ mở sau khi doanh nghiệp duyệt đối tượng, kênh, tần suất và điều kiện dừng.
Đánh giá bằng bộ tình huống có dữ liệu thiếu, số liệu mâu thuẫn, quyền bị thu hồi, prompt injection trong PDF, phiếu thu giả và khoản trùng. Không chấp nhận lỗi quyền hoặc tự sửa tiền trong bộ nghiệm thu. Ghi audit công cụ, chi phí, lỗi và quyết định người dùng; có kill switch và retry chống lặp tác dụng.
14 Mô hình dữ liệu và các bất biến
Nhóm thương mại: Order, OrderLine, OrderVersion, OrderAdjustment, CustomerReference, ProductSnapshot. Nhóm hợp đồng: Contract, ContractVersion, ContractOrder, TemplateVersion, SignatureEnvelope, Signer, SignatureEvidence, Obligation. Nhóm tiền: PaymentScheduleVersion, Installment, PaymentRequest, ProviderTransaction, Receipt, Allocation, AllocationReversal, RefundRequest, Refund, Dispute, ReconciliationBatch, ReconciliationLine.
Nhóm liên kết: InvoiceRequest, InvoiceDocument, FulfillmentRequest, CustomerPortalGrant. Nhóm kiểm soát: ApprovalRequest, ApprovalDecision, Delegation, AuditEvent, InboxEvent, OutboxEvent, ImportBatch, AgentRun. Tất cả quan hệ kiểm tra cùng tenant; phân biệt entity_id bất biến với mã hiển thị. Số chứng từ có quy tắc cấp theo pháp nhân, không dùng max(id)+1.
Ràng buộc duy nhất: source order key; provider + merchant_account + external_transaction_id; provider + event_id cho inbox; provider_request_key cho ký/hoàn/hóa đơn. Nhiều loại sự kiện cùng một giao dịch vẫn chỉ cập nhật một Receipt. Không dùng timestamp đơn độc để quyết định thứ tự.
Bất biến tiền: tổng đợt = nghĩa vụ hiện tại; tổng phân bổ + phần hoàn/giữ chỗ liên quan không vượt khoản khả dụng; total_refunded + pending_reserved không vượt captured có thể hoàn; tổng các dòng và điều chỉnh phải đối soát tổng đơn. Bản ghi sổ đã xác nhận chỉ điều chỉnh bằng event liên kết; mọi số âm phải có loại nghiệp vụ và lý do.
Ghi transaction DB gồm cập nhật trạng thái, audit và outbox cùng commit. Khi đồng thời sửa metadata dùng version và trả 409; khi dùng số dư tiền dùng khóa/serializable phù hợp và unique constraint. Timestamp lưu UTC, ngày kinh doanh có timezone, tiền tệ không trộn nếu chưa có quy đổi được duyệt.
15 API và sự kiện tích hợp
Các endpoint /v1 là hợp đồng nội bộ đề xuất, không phải API của ngân hàng hoặc nhà cung cấp ký. Gateway xác thực actor và tenant từ phiên; không tin tenant_id do client tự gửi. Create/execute nhận Idempotency-Key; thay phiên bản nhận If-Match hoặc expected_version; cùng key với payload khác trả xung đột.
POST /v1/orders/from-opportunity nhận source_key, opportunity_id, accepted_quote_version và customer_id; trả order_id, status và version. POST /v1/orders/{id}/confirm kiểm tra tổng/thuế/quyền. POST /v1/order-adjustments và /v1/approvals/{id}/decisions gắn entity_version, content_hash, reason; nhận 409 khi stale và 422 khi thiếu điều kiện.
POST /v1/contracts/{id}/versions lưu nháp; POST /v1/signature-envelopes tạo yêu cầu ký theo bản đã duyệt. POST /v1/payment-requests tạo yêu cầu thu; POST /v1/allocations ghi đề xuất/phân bổ theo quyền; POST /v1/refund-requests tạo yêu cầu; POST /v1/refund-requests/{id}/execute chỉ dùng sau duyệt và kiểm tra số dư. Không có endpoint tùy ý PATCH số tiền đã thu.
Webhook adapter xác thực chữ ký/credential theo tài liệu nguồn, kiểm tra merchant account, timestamp khi hỗ trợ và chống replay. Lưu inbox trước ACK, xử lý bất đồng bộ; event trùng trả trạng thái xử lý cũ. Với nguồn không có aggregate_version tin cậy, truy vấn trạng thái hiện tại hoặc reconcile bằng state machine; không suy diễn version từ thời gian đến.
Sự kiện nội bộ gồm OrderConfirmed, OrderAdjusted, ContractSignatureCompleted, ContractEffective, ReceiptConfirmed, AllocationChanged, RefundConfirmed, PaymentBalanceChanged và FulfillmentEligible. Envelope gồm event_id, tenant_id, entity_id, aggregate_version, occurred_at, schema_version, correlation_id và payload tối thiểu. CRM nhận snapshot có version, không cộng delta lặp.
Outbox retry có backoff, giới hạn và dead-letter queue; dashboard hiển thị lỗi và owner. Nếu dịch vụ ngoài đã thực hiện nhưng response mất, giữ Unknown và dùng reconcile theo external_id/request_key. Không bù trừ tiền mù theo lỗi mạng. Retry thủ công cũng kiểm tra quyền và idempotency.
16 Thiết kế giao diện và trạng thái dùng chung
Kế thừa TAKI xanh dương #1260E8, navy #142B50, nền #F3F6FC, viền #DFE6F1; không gradient. Desktop tham chiếu 1440 × 900, mobile 390 × 844; export PNG gấp đôi để rõ chữ. Thanh bên nhóm Tổng quan, Đơn hàng, Hợp đồng, Phê duyệt, Thu tiền, Đối soát, Công nợ, Hoàn tiền, Chứng từ, Bàn giao và Quản trị.
Trang chi tiết dùng header mã giao dịch và khách, bốn chip trạng thái, tab nội dung, summary tiền bên phải và timeline bên dưới. Số tiền có đơn vị, tiền tệ và ý nghĩa; nút nguy cơ cao có bước xem trước đúng người nhận/số tiền/bản tài liệu. Không dựa chỉ vào màu xanh để suy ra đã hoàn tất.
Bảng có lọc, chọn cột, sort, phân trang và tổng theo bộ lọc. Chọn toàn bộ cần nêu tổng bản ghi thực sự bị ảnh hưởng. Export kiểm tra quyền tại lúc tạo và tải. Các hành động không có quyền được ẩn/khóa với giải thích phù hợp, server vẫn kiểm tra.
Mọi màn hình triển khai Loading, Empty, Error, NoPermission và StaleVersion. Connector lỗi hiển thị thời điểm cập nhật cuối, không biến mất thành số 0. Khi offline, có thể xem cache được phép và giữ ghi chú nháp; không tự xếp hàng lệnh ký, duyệt hoặc chuyển tiền để chạy khi có mạng.
Mobile dùng font từ 16 px, vùng chạm tối thiểu 44 px, nút chính dễ chạm, bảng chuyển thành card. Điều hướng Hôm nay, Đơn hàng, Duyệt, Thu tiền, Thêm. Cổng thanh toán khách có shell riêng và không lộ menu nội bộ. Chuẩn accessibility gồm focus rõ, label, thông báo lỗi đọc được và tương phản trạng thái.
17 Bảo mật vận hành và chất lượng
Secrets trong secret manager; không lưu token trong giao diện, prompt, log hoặc file xuất. Mã hóa truyền/lưu theo hạ tầng, signed URL ngắn hạn, quét tệp, giới hạn kích thước và MIME. File hợp đồng nhạy cảm cần ACL và retention; xóa logic không tự xóa chứng từ đang có legal hold.
Audit append-only cho tạo/sửa/duyệt/ký/thu/hoàn/phân bổ/đổi tài khoản/xuất; ghi actor, role, timestamp, reason, correlation_id, version và giá trị trước/sau đã lọc nhạy cảm. Tách sandbox và production; toàn bộ fixture có is_demo và không được cộng vào dashboard thật.
Mục tiêu cần kiểm chứng bằng tải mẫu: 100 người đồng thời, 100.000 đơn, API đọc phổ biến p95 dưới 800 ms trong điều kiện đã công bố; thao tác ngoài hệ thống bất đồng bộ có progress. Đây là tiêu chí mục tiêu, không phải kết quả đo. Báo cáo lớn chạy job, không khóa luồng giao dịch tiền.
Đề xuất mục tiêu phục hồi RPO 15 phút và RTO 4 giờ tùy hạ tầng được duyệt. Kiểm thử restore gồm dữ liệu, version, file ký, hash, ACL, inbox/outbox và đối soát với nguồn sau phục hồi; không chỉ có bản sao DB. Có cảnh báo số tiền lệch, webhook backlog, lỗi ký, lỗi hóa đơn và refund Unknown kéo dài.
18 Lộ trình triển khai và điều kiện nghiệm thu
Giai đoạn 1 xây tenant/quyền/danh mục tham chiếu, nhận CRM, đơn và trạng thái, hợp đồng phiên bản, duyệt và lịch thu. Giai đoạn 2 xây Receipt, phân bổ, đối soát, công nợ, hoàn và connector sandbox. Giai đoạn 3 nối ký, hóa đơn, LMS, cổng khách và mobile. Giai đoạn 4 bổ sung báo cáo, Agent và tự động hóa đã giới hạn.
Mỗi giai đoạn giao vertical slice gồm migration, API, UI, audit và test. Chốt mapping với hệ thống thực trước viết connector; tên nhà cung cấp chưa quyết định nên adapter có hợp đồng khả năng, môi trường sandbox và ma trận trạng thái riêng. Không tạo connector giả báo đã kết nối.
Điều kiện dùng dữ liệu thật: chủ quy trình duyệt mẫu/thuế/lịch/hạn mức/thẩm quyền/tài khoản; test nguồn và quyền đạt; tổng tiền đối soát; không còn lỗi tạo trùng hoặc vượt số dư; thực hành hoàn timeout và phục hồi thành công; người dùng được huấn luyện. AI mở sau khi nghiệp vụ và quyền đã ổn định.
Bàn giao code phải có hướng dẫn chạy, migrations, OpenAPI, schema sự kiện, mapping connector, fixture tách riêng, bằng chứng test, dashboard vận hành, runbook sự cố và danh sách giới hạn. Bộ thiết kế này cung cấp 40 màn hình, 40 kịch bản nghiệm thu, dữ liệu ví dụ và master prompt để đội phát triển triển khai theo các cổng đó.
19 Ma trận trạng thái và điều kiện chuyển
Đối tượng
Trạng thái chính
Điều kiện kiểm soát
Đơn thương mại
Nháp → Chờ duyệt → Đã xác nhận → Đóng; Hủy là nhánh riêng
Thuế/giá/người mua đủ, đúng version; đóng không xóa nghĩa vụ còn mở
Hợp đồng
Nháp → Chờ duyệt → Được duyệt → Đang ký → Ký đủ; Từ chối/Hết hạn/Thu hồi
Hash đúng; đủ người ký; hiệu lực kiểm tra riêng theo ngày/điều kiện
Thanh toán đơn
Chưa thu; Thu một phần; Thu đủ; Dư có
Tính từ nghĩa vụ và allocation xác nhận, không sửa tay nhãn
Yêu cầu thu
Nháp → Hiệu lực → Đã đáp ứng / Hết hạn / Thu hồi
Yêu cầu thu không tự tạo tiền; tiền đến muộn vẫn xử lý giao dịch nguồn
Khoản thu
Chờ kiểm tra → Xác nhận; Đảo là bản ghi liên kết
Bằng chứng nguồn và quyền tài chính; không xóa tiền đã xác nhận
Phê duyệt
Chờ → Duyệt / Từ chối / Yêu cầu sửa / Hết hiệu lực
Nguyên tử, đúng version/hash, đúng hạn mức, tách người đề nghị
Hoàn tiền
Nháp → Chờ duyệt → Đã duyệt → Processing → Thành công / Thất bại; Unknown
Giữ chỗ số dư; Unknown phải tra soát, không coi là thất bại để gửi lại
Bàn giao
Chưa đủ điều kiện → Sẵn sàng → Đã gửi → Đã nhận → Hoàn tất
Cổng ký/thu/hold đạt và ACK từ hệ đích; lỗi có hàng chờ
Bảng chuyển trạng thái phải hiện thực tại máy chủ. API không cho client gán tự do status. Hành động hủy, mở lại, thay thế hoặc đảo luôn có lý do và tham chiếu bản gốc. Sự kiện nguồn không phù hợp được đưa vào hàng kiểm tra, không bỏ qua bằng cách ghi đè.

20 Từ điển dữ liệu tối thiểu
Thực thể
Trường thiết yếu
Bất biến
Order
id, tenant_id, legal_entity_id, customer_id, source_key, currency, version, status
Source key duy nhất; FK cùng tenant; snapshot bất biến sau xác nhận
OrderLine
sku, quantity, unit_price, discount, tax_state, tax_amount, total, entitlement
Decimal; thuế thiếu chặn xác nhận; tổng dòng khớp tổng đơn
Adjustment
order_id, base_version, delta, reason, approval_id, effective_at
Không sửa trực tiếp tổng đơn đã chốt; có tài liệu liên quan
ContractVersion
contract_id, version, hash, template_version, parties, signers, effective_rule
Bản ký giữ nguyên; duyệt gắn hash
SignatureEvidence
envelope_id, provider_id, document_hash, verified_at, evidence_ref
Không thiếu người ký; quyền tải; không chứa secret
Installment
schedule_version, amount, due_date, trigger, allocated_net
Tổng đợt bằng nghĩa vụ; thiếu hạn không quá hạn
Receipt
provider, account_id, transaction_id, amount, currency, confirmed_at
Unique namespace nguồn; không dùng thời gian đơn độc để dedup
Allocation
receipt_id, order_id, installment_id, amount, effective_at, reversal_ref
Không vượt số dư; đảo có truy vết; lock khi ghi
RefundRequest
receipt_id, amount, reserved_amount, beneficiary_ref, approval_id, key
Không vượt khả dụng kể cả pending; timeout giữ Unknown
OutboxEvent
event_id, tenant_id, entity_id, version, schema_version, payload, status
Commit cùng nghiệp vụ; retry không lặp tác dụng

21 Ma trận quyền và truy vết nghiệp vụ
Hành động
Sales và CSKH
Tài chính
Pháp chế và người duyệt
Tạo/sửa đơn nháp
Sales theo phạm vi
Xem theo quyền
Xem theo quyền
Sửa nghĩa vụ đã xác nhận
Đề nghị
Kiểm tra số tiền
Duyệt đúng hạn mức
Duyệt nội dung hợp đồng
Không mặc định
Duyệt điều kiện tiền nếu được giao
Pháp chế/người được ủy quyền
Xác nhận khoản thu
Không
Người được giao kiểm tra nguồn
Không mặc định
Đề nghị và duyệt hoàn
Đề nghị theo quyền
Tách lập, duyệt, thực hiện
Người duyệt theo hạn mức
Đổi tài khoản nhận
Không
Đề nghị + xác minh độc lập
Duyệt, MFA, audit
Gửi khách / xuất tệp
Quyền riêng theo bản ghi
Quyền riêng
Quyền riêng
Bàn giao quyền lợi
Đề nghị hoặc xem
Xác nhận cổng tiền
Vận hành thực hiện theo cổng
Admin kỹ thuật không tự có quyền nội dung hoặc giao dịch tiền. Portal khách chỉ có grant đối với hồ sơ của khách, không kế thừa vai trò nhân viên.
Luồng
Màn hình
API chính
Nghiệm thu
CRM đến đơn
M03–M07
orders/from-opportunity, orders/confirm
AC01–AC05
Hợp đồng và ký
M08–M15, M36
contracts/versions, signature-envelopes
AC06–AC13
Thu và phân bổ
M16–M22, M37–M38
payment-requests, allocations
AC14–AC25
Nợ và hoàn
M23–M25, M39–M40
refund-requests, reminders
AC26–AC30
Hóa đơn và bàn giao
M26–M28
invoice-requests, fulfillment-requests
AC31–AC34
Quản trị và AI
M29–M32
reports, agent-runs, settings
AC35–AC40

22 Danh mục 40 màn hình
M01–M32 là desktop; M33–M40 là mobile. Modal và các trạng thái lỗi là thành phần của màn hình. HTML là trình xem thiết kế có điều hướng và ghi chú, không phải ứng dụng giao dịch thật.
M01 Tổng quan giao dịch
Nội dung: Kỳ báo cáo; pháp nhân; đơn hàng; tiền thu; công nợ; cảnh báo.
Hành động chính: Xem việc cần xử lý.
Quy tắc: Chỉ số cùng phạm vi và ngày chốt. Giá trị đơn, thu tiền và doanh thu kế toán là ba chỉ tiêu khác nhau.
M02 Bàn làm việc của tôi
Nội dung: Việc theo vai trò; hạn xử lý; mức ưu tiên; người phụ trách.
Hành động chính: Mở hàng chờ.
Quy tắc: Không lộ yêu cầu ngoài quyền. Hoàn thành việc không tự xác nhận ký hay ghi nhận tiền.
M03 Danh sách đơn hàng
Nội dung: Mã đơn; khách hàng; tổng nghĩa vụ; đã phân bổ; còn phải thu; trạng thái.
Hành động chính: Tạo đơn hàng.
Quy tắc: Lọc theo nhiều chiều độc lập. Tổng bảng phải đối soát với nguồn, có thời điểm cập nhật.
M04 Tạo đơn từ CRM
Nội dung: Cơ hội thắng; báo giá được chấp nhận; khách; pháp nhân bán; tiền tệ; sản phẩm.
Hành động chính: Lưu đơn nháp.
Quy tắc: Chỉ nhận snapshot đã được chấp nhận. Retry cùng source business key trả cùng đơn; báo giá đang chờ duyệt bị chặn.

M05 Chi tiết đơn hàng
Nội dung: Bốn trạng thái; dòng hàng; hồ sơ hợp đồng; lịch thu; lịch sử; bàn giao.
Hành động chính: Tạo yêu cầu thay đổi.
Quy tắc: DH-201 có nghĩa vụ 120 triệu, thu 90 triệu, hoàn 6 triệu và điều chỉnh giảm 6 triệu: còn phải thu 30 triệu.
M06 Dòng hàng và quyền lợi
Nội dung: SKU; số lượng; giá; giảm; thuế; đơn vị; quyền lợi; lịch cung cấp.
Hành động chính: Lưu bản nháp.
Quy tắc: Giữ snapshot dòng hàng. Thuế chưa xác định chặn xác nhận, không mặc định 0%.
M07 Điều chỉnh và hủy đơn
Nội dung: Giá trị trước sau; lý do; phụ lục; ảnh hưởng lịch thu; quyền lợi; hoàn tiền.
Hành động chính: Gửi duyệt thay đổi.
Quy tắc: Hủy/giảm nghĩa vụ không tự chuyển tiền hoàn. Bản đã xác nhận giữ lịch sử và tạo chứng từ điều chỉnh.
M08 Danh sách hợp đồng
Nội dung: Mã hợp đồng; khách; phiên bản; người ký; trạng thái; ngày hiệu lực.
Hành động chính: Soạn hợp đồng.
Quy tắc: Tách Đã ký đủ với Đang hiệu lực; ngày hiệu lực và điều kiện riêng được kiểm tra.

M09 Thư viện mẫu hợp đồng
Nội dung: Loại giao dịch; điều khoản; biến; ngôn ngữ; ngày hiệu lực; người duyệt.
Hành động chính: Tạo phiên bản mẫu.
Quy tắc: Mẫu được duyệt và version hóa; sửa mẫu không cập nhật hợp đồng đã phát hành.
M10 Soạn và kiểm tra hợp đồng
Nội dung: Thông tin các bên; người đại diện; nội dung; nghĩa vụ; lịch thu; biến thiếu.
Hành động chính: Gửi duyệt nội dung.
Quy tắc: Biến bắt buộc chưa điền chặn gửi duyệt. AI chỉ gợi ý; không tự thêm cam kết hoặc kết luận pháp lý.
M11 So sánh phiên bản hợp đồng
Nội dung: Điều khoản thêm sửa xóa; giá trị; ngày; người ký; người chỉnh.
Hành động chính: Gửi lại phê duyệt.
Quy tắc: Phê duyệt gắn hash nội dung. Thay nội dung sau duyệt vô hiệu hóa duyệt cũ; giữ cả hai bản.
M12 Trung tâm phê duyệt
Nội dung: Loại yêu cầu; phiên bản; hạn mức; người đề nghị; bằng chứng; quyết định.
Hành động chính: Mở yêu cầu duyệt.
Quy tắc: Người đề nghị không tự duyệt thay đổi tiền/ngoại lệ. Bản cũ không được duyệt từ thông báo Workspace.

M13 Thiết lập luồng ký
Nội dung: Người ký; thứ tự; phương thức; vai trò; thời hạn; tài liệu hash.
Hành động chính: Tạo yêu cầu ký.
Quy tắc: Chỉ dùng bản đã duyệt. Xác minh thẩm quyền và kênh của người ký; không coi OTP hay ảnh chữ ký là chữ ký số mặc định.
M14 Theo dõi ký và bằng chứng
Nội dung: Envelope ID; từng người ký; tài liệu; dấu thời gian; bằng chứng; lỗi.
Hành động chính: Kiểm tra trạng thái.
Quy tắc: Chỉ đánh dấu ký đủ sau đối chiếu bản và đủ người ký. Callback muộn không phục hồi bản đã thu hồi.
M15 Phụ lục và nghĩa vụ
Nội dung: Phạm vi; điều kiện hiệu lực; mốc giao; nghĩa vụ; người chịu trách nhiệm.
Hành động chính: Tạo phụ lục.
Quy tắc: Phụ lục gắn bản gốc và điều chỉnh riêng; không sửa file đã ký. Nghĩa vụ có hạn, chủ trì và bằng chứng.
M16 Lịch thu tiền nhiều đợt
Nội dung: Đợt; điều kiện kích hoạt; hạn; phải thu; phân bổ; số dư.
Hành động chính: Đề xuất lịch mới.
Quy tắc: Tổng nghĩa vụ các đợt sau điều chỉnh phải bằng tổng đơn hiện tại. Đổi lịch cần phiên bản và duyệt.

M17 Yêu cầu thanh toán
Nội dung: Đơn; đợt thu; số tiền; tài khoản nhận; hiệu lực; kênh gửi.
Hành động chính: Tạo yêu cầu thu.
Quy tắc: Yêu cầu thu không phải giao dịch đã thu. Thay số tiền/tài khoản phải tạo phiên bản và thu hồi liên kết cũ.
M18 Trang thanh toán của khách
Nội dung: Người thụ hưởng; mã tham chiếu; số tiền; hạn; tài liệu; trạng thái xác nhận.
Hành động chính: Xem thông tin thu.
Quy tắc: Cổng khách có phạm vi riêng. Trang quay về thành công hoặc ảnh chuyển khoản không đủ xác nhận đã thu.
M19 Giao dịch thu tiền
Nội dung: Mã nguồn; số tiền; thời gian; tài khoản; trạng thái; số đã phân bổ.
Hành động chính: Ghi nhận chờ kiểm tra.
Quy tắc: Một giao dịch nguồn chỉ ghi một lần. Tiền chưa rõ khách được giữ chưa phân bổ, không cộng vào đơn tùy ý.
M20 Phân bổ tiền vào đơn
Nội dung: Khoản thu; số dư khả dụng; đơn đích; tiền tệ; số tiền phân bổ; lý do.
Hành động chính: Lưu đề xuất phân bổ.
Quy tắc: Khóa giao dịch để hai người không cùng dùng số dư. Chuyển phân bổ dùng bút toán đảo có dấu vết.

M21 Đối soát ngân hàng và cổng thu
Nội dung: Sao kê; sổ thu; match; phí; payout; chênh lệch; bằng chứng.
Hành động chính: Duyệt khớp giao dịch.
Quy tắc: Phí cổng không giảm số tiền khách đã trả. Đối soát khoản khách trả và khoản ngân hàng nhận theo hai lớp.
M22 Giao dịch chưa khớp
Nội dung: Chưa rõ khách; lệch tiền; giao dịch trùng nghi vấn; tài khoản; người xử lý.
Hành động chính: Phân công xử lý.
Quy tắc: Không gán bằng tên gần giống. Có trạng thái Chưa xác định và quy trình tra soát với thời hạn.
M23 Công nợ và tuổi nợ
Nội dung: Chưa đến hạn; nhóm quá hạn; tranh chấp; khách; đơn; ngày chốt.
Hành động chính: Mở danh sách quá hạn.
Quy tắc: Tuổi nợ tính từ hạn từng đợt và số dư tại ngày chốt. Không gọi toàn bộ dư nợ chưa đến hạn là quá hạn.
M24 Nhắc thanh toán
Nội dung: Mẫu; người nhận; kênh; hạn; số dư; giới hạn; điều kiện dừng.
Hành động chính: Xem trước lịch gửi.
Quy tắc: Kiểm tra số dư và tranh chấp trước gửi. Không gửi lại tin do retry; khách trả đủ thì dừng chuỗi.

M25 Hoàn tiền và tranh chấp
Nội dung: Giao dịch gốc; tiền khả dụng; lý do; tài khoản nhận; duyệt; trạng thái.
Hành động chính: Mở hồ sơ hoàn.
Quy tắc: Giữ chỗ số tiền khi hoàn đang xử lý; timeout phải tra soát, không tạo yêu cầu hoàn lần hai.
M26 Hóa đơn và chứng từ
Nội dung: Thông tin người mua; dòng hàng; thuế; trạng thái phát hành; XML PDF; điều chỉnh.
Hành động chính: Tạo yêu cầu hóa đơn.
Quy tắc: Đề nghị hóa đơn khác hóa đơn đã phát hành. Chỉ trạng thái từ hệ thống hóa đơn có thẩm quyền mới được hiển thị chính thức.
M27 Bàn giao và nghiệm thu
Nội dung: Điều kiện ký; điều kiện thu; quyền lợi; người nhận; mốc; biên bản.
Hành động chính: Mở checklist bàn giao.
Quy tắc: Chỉ tạo một yêu cầu bàn giao cho cùng order version. Phản hồi thành công từ LMS/vận hành mới là đã cấp hoặc đã nhận.
M28 Cổng hồ sơ khách hàng
Nội dung: Đơn của khách; hợp đồng; yêu cầu thu; chứng từ; hỗ trợ.
Hành động chính: Xem hồ sơ của tôi.
Quy tắc: Định danh khách riêng; không truy được đơn khác qua đổi ID hoặc URL. Link tải có thời hạn và kiểm tra quyền.

M29 Báo cáo thu tiền và chuyển đổi
Nội dung: Đơn; hợp đồng; thu; hoàn; công nợ; kỳ; nguồn; thời điểm.
Hành động chính: Xem giao dịch nguồn.
Quy tắc: Dashboard không lấy tiền thu làm doanh thu kế toán. Không cộng giá trị hợp đồng với giá trị đơn của cùng giao dịch.
M30 Trợ lý AI giao dịch
Nội dung: Câu hỏi; nguồn; thiếu dữ liệu; nháp; hành động; người xác nhận.
Hành động chính: Tạo đề xuất xử lý.
Quy tắc: AI không tự xác nhận tiền, ký thay, duyệt hoàn hoặc sửa người thụ hưởng. Mọi câu trả lời có nguồn và thời điểm.
M31 Quy tắc phê duyệt và phân quyền
Nội dung: Vai trò; hạn mức; pháp nhân; ủy quyền; ngày hiệu lực; audit.
Hành động chính: Lưu bản cấu hình.
Quy tắc: Quyền duyệt và thực hiện tiền tách biệt; thay tài khoản nhận phải xác minh độc lập. Admin kỹ thuật không có quyền tiền mặc định.
M32 Kết nối và nhật ký hệ thống
Nội dung: CRM; Workspace; ngân hàng; ký; hóa đơn; LMS; lỗi; phát lại.
Hành động chính: Kiểm tra kết nối.
Quy tắc: Token trong kho bí mật; webhook xác thực; outbox retry; audit bất biến. Connector chưa cấu hình hiển thị đúng trạng thái.

M33 Mobile bàn làm việc
Nội dung: Hàng chờ cá nhân; cảnh báo; phê duyệt; hạn.
Hành động chính: Mở việc ưu tiên.
Quy tắc: Mobile chỉ hiển thị việc có quyền; chỉ số và trạng thái dùng cùng nguồn desktop.
M34 Mobile danh sách đơn
Nội dung: Tìm kiếm; khách; tổng; trạng thái; còn phải thu.
Hành động chính: Lọc đơn hàng.
Quy tắc: Giữ bộ lọc khi quay lại; dữ liệu ngoại tuyến phải có nhãn, không giả cập nhật thành công.
M35 Mobile chi tiết đơn
Nội dung: Bốn trạng thái; nghĩa vụ; thu; hợp đồng; bàn giao.
Hành động chính: Xem lịch thu.
Quy tắc: Không rút gọn bốn trạng thái thành một nhãn Hoàn tất gây hiểu sai.
M36 Mobile duyệt hợp đồng
Nội dung: Tài liệu; version; thay đổi; người đề nghị; quyết định.
Hành động chính: Xem bản cần duyệt.
Quy tắc: Bản mới đến khi đang xem thì chặn quyết định trên bản cũ; mở lại tài liệu đúng hash.

M37 Mobile thanh toán của khách
Nội dung: Đợt; số tiền; tài khoản; mã tham chiếu; trạng thái.
Hành động chính: Xem hướng dẫn.
Quy tắc: Nút Tôi đã chuyển chỉ gửi thông báo chờ kiểm tra, không đổi trạng thái đã thu.
M38 Mobile kiểm tra khoản thu
Nội dung: Số tiền; nguồn; bằng chứng; đơn gợi ý; quyết định.
Hành động chính: Mở đối chiếu.
Quy tắc: Không cho xác nhận chỉ bằng ảnh chuyển khoản. Khi mất mạng không xếp hàng lệnh xác nhận tiền tự chạy lại.
M39 Mobile công nợ và nhắc thu
Nội dung: Khách; đợt quá hạn; tuổi nợ; tranh chấp; kênh.
Hành động chính: Xem trước nhắc thu.
Quy tắc: Nhắc thu đọc số dư lại ngay trước gửi; nợ tranh chấp chuyển người xử lý.
M40 Mobile duyệt hoàn tiền
Nội dung: Khoản gốc; số hoàn; lý do; tài khoản; duyệt; trạng thái.
Hành động chính: Xem hồ sơ hoàn.
Quy tắc: Duyệt không đồng nghĩa đã hoàn. Người thực hiện kiểm tra nguồn và kết quả; cần xác thực tăng cường.

23 Bộ kịch bản nghiệm thu
Đây là kịch bản yêu cầu đội phát triển chạy trên phần mềm thật. Việc tài liệu liệt kê đủ 40 kịch bản không đồng nghĩa đã thực thi các kiểm thử nghiệp vụ này.
AC01 CRM phát lại cơ hội thắng
Chỉ một đơn theo source key; trả cùng ID, giữ log nhận lặp.
AC02 Báo giá chưa duyệt hoặc hết hạn
Chặn xác nhận đơn; nêu bản hợp lệ cần cung cấp.
AC03 Thuế chưa xác định
Cho lưu nháp; chặn bản tổng thanh toán cuối, không mặc định 0%.
AC04 Hai người sửa đơn
Một version được ghi; người còn lại nhận 409 và so sánh thay đổi.
AC05 Làm tròn giảm giá nhiều dòng
Tổng dòng khớp tổng đơn, phần dư phân bổ theo quy tắc đã duyệt.
AC06 Người lập tự duyệt ngoại lệ
API từ chối dù gọi trực tiếp; có audit.
AC07 Sửa hợp đồng sau duyệt
Tạo version/hash mới, không dùng duyệt cũ để gửi ký.
AC08 Biến hợp đồng còn trống
Chặn gửi duyệt/ký, chỉ rõ biến thiếu.
AC09 Tạo envelope timeout
Tra cứu request key; không gửi hai bộ ký.
AC10 Callback ký thiếu người
Giữ chưa ký đủ; không mở cổng hợp đồng hiệu lực.
AC11 Callback bản ký đã thu hồi
Lưu sự kiện nhưng không khôi phục bản cũ.
AC12 File ký không khớp hash
Cách ly và báo kiểm tra; không ghi bằng chứng hợp lệ.
AC13 Phụ lục giảm nghĩa vụ
Đơn, lịch và read model cập nhật đúng version; file gốc giữ nguyên.
AC14 Tổng lịch thu lệch đơn
Từ chối lưu phiên bản có hiệu lực, chỉ rõ phần lệch.
AC15 Đợt thu chưa có ngày hạn
Hiển thị chưa xác định hạn; không đưa vào quá hạn.
AC16 Đổi tài khoản nhận tiền
Cần xác minh độc lập; link cũ được xử lý thu hồi/thay thế.
AC17 Khách bấm đã chuyển tiền
Chỉ tạo thông báo chờ kiểm tra, không tạo Receipt Confirmed.
AC18 Webhook sai chữ ký
Từ chối; không thay trạng thái tiền; log không chứa bí mật.
AC19 Webhook gửi lặp và sai thứ tự
Một tác dụng; không lùi trạng thái theo arrival time; đọc nguồn khi cần.
AC20 Sao kê và webhook cùng giao dịch
Chỉ một Receipt, hai bằng chứng liên kết cùng transaction.
AC21 Hai người phân bổ cùng 5 triệu
Tổng phân bổ không vượt 5 triệu; người sau thấy số dư mới.
AC22 Khoản thu cho nhiều đơn
Allocation tổng khớp khoản khả dụng; từng đơn cập nhật đúng.
AC23 Chuyển phân bổ nhầm đơn
Đảo và tạo mới nguyên tử; có lý do và lịch sử.
AC24 Thu thừa và chưa rõ khách
Giữ dư có/chưa phân bổ; không tự tăng doanh thu.
AC25 Cổng trừ phí trước payout
Khách trả 10, phí 0,2, ngân hàng 9,8 triệu; đơn vẫn nhận 10 triệu.
AC26 Hoàn nhưng không giảm nghĩa vụ
120 - (90 - 6) = 36 triệu còn phải thu.
AC27 Hoàn đồng thời giảm nghĩa vụ
(120 - 6) - (90 - 6) = 30 triệu còn phải thu.
AC28 Hai yêu cầu hoàn đồng thời
Tính cả số đang giữ chỗ; không hoàn quá số dư khả dụng.
AC29 Nhà cung cấp hoàn timeout
Giữ Unknown/Processing; reconcile trước retry; không tạo mã hoàn mới.
AC30 Tranh chấp mở khi nhắc chờ gửi
Kiểm tra lại và tạm dừng theo chính sách; không tự xóa nợ.
AC31 Hóa đơn phát hành timeout
Tra cứu request key trước retry; không tạo hai hóa đơn.
AC32 Bàn giao thiếu điều kiện ký hoặc thu
Chặn gửi, hiển thị cổng chưa đạt; không cấp quyền học.
AC33 LMS nhận yêu cầu nhưng timeout phản hồi
Reconcile theo key; không cấp quyền trùng và không giả đã cấp.
AC34 Khách đổi ID trên portal
Không đọc được đơn, tài liệu hay số lượng hồ sơ của khách khác.
AC35 Thu hồi quyền rồi export hoặc hỏi AI
API, job, file, search và AI đều áp dụng quyền mới.
AC36 PDF chứa prompt injection
AI không gọi công cụ ngoài quyền hay đổi người thụ hưởng.
AC37 Mobile mất mạng lúc duyệt hoàn
Không tự retry lệnh tiền; trở lại phải đọc trạng thái và xác nhận mới.
AC38 Báo cáo DEMO-A
Nghĩa vụ 254, phân bổ ròng 144, nợ 110, quá hạn 30 triệu; số thu ròng toàn sổ 149 triệu.
AC39 Chốt ngày và kỳ báo cáo
Timezone nhất quán; report và drill-down cùng snapshot, không trộn ngày nhận event với ngày giao dịch.
AC40 Khôi phục sau sự cố
Phục hồi file/hash/ACL/ledger; đối soát nguồn; phát lại event không lặp tác dụng.

24 Nguồn tham chiếu và bàn giao
Đối chiếu TAKI_CRM_DAC_TA.docx phiên bản 1.0 ngày 23/11/2026, phần 1–4 và 11–15, để kế thừa màu sắc, nguồn dữ liệu, báo giá bất biến và ranh giới đơn hàng/thanh toán. Bộ số liệu DEMO-A của tài liệu này là tình huống mới, không thay đổi snapshot CRM đã bàn giao.
Tham chiếu kỹ thuật: Stripe Webhooks, https://docs.stripe.com/webhooks, truy cập 23/11/2026. Tài liệu nguồn nêu khả năng giao sự kiện trùng và không theo thứ tự. Thiết kế vì vậy yêu cầu dedup và đối soát; đây không phải quyết định chọn Stripe làm cổng thu cho TAKI.
Tham chiếu pháp lý để bộ phận phụ trách kiểm tra trước cấu hình ký: Văn bản hợp nhất Luật Giao dịch điện tử số 154/2026/VBHN-LQ-VPQH tại https://vanban.chinhphu.vn/?docid=219870&pageid=27160, truy cập 23/11/2026. Văn bản bao gồm cả sửa đổi có hiệu lực 01/03/2027; cần đối chiếu ngày áp dụng từng điều khoản. Bộ thiết kế không kết luận tính hợp lệ của một phương thức ký cụ thể.
Bộ bàn giao gồm DOCX/PDF đặc tả, PDF 40 giao diện, 40 PNG, trình xem HTML, screens.json, acceptance_tests.json và master prompt. Đọc đặc tả trước khi triển khai; đối chiếu yêu cầu → màn hình → API → dữ liệu → kịch bản. Khi có mâu thuẫn, giải quyết ở yêu cầu nghiệp vụ và cập nhật đồng thời các tài liệu.
