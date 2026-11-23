# TAKI PEOPLE OS — PRO MAX

ĐẶC TẢ SẢN PHẨM VÀ TRIỂN KHAI · Phiên bản 1.0 · 22/11/2026

Chủ sở hữu định hướng: Nguyễn Tất Kiểm · TAKI GROUP. Tài liệu này mô tả sản phẩm cần xây, kèm 40 thiết kế màn hình chính. Đây chưa phải ứng dụng đang chạy, kết nối máy chấm công hoặc chuyển lương thật. Tất cả nhân viên, số tiền và tổ chức con trong demo là dữ liệu giả định, không phải thông tin nhân sự TAKI.

## 1. Định nghĩa và kết quả cần đạt

Một nền tảng điều hành nhân sự xuyên suốt: hồ sơ và quan hệ lao động → tổ chức và ca làm → log công và giải trình → bảng công được chốt → khoản thu nhập và khấu trừ có căn cứ → bảng lương được kiểm tra, duyệt, khóa → phiếu lương và đối soát chi trả. Nhánh hiệu suất đi từ chiến lược → định nghĩa KPI/OKR → giao mục tiêu → cập nhật bằng chứng → đánh giá → hiệu chỉnh → phát triển; chỉ đưa khoản thưởng đủ điều kiện vào payroll qua một giao diện có kiểm soát.

Mỗi số tiền phải có nguồn, phiên bản công thức, kỳ hưởng, ngày trả, người kiểm tra và dấu vết phê duyệt. Mỗi điểm KPI phải có định nghĩa, mục tiêu, nguồn, cửa sổ đo và trạng thái đủ dữ liệu. AI hỗ trợ thu thập, phát hiện bất thường, giải thích và đề xuất; các quyết định về lương, chi trả, đánh giá chính thức và quan hệ lao động thuộc người có thẩm quyền.

Mục tiêu vận hành: giảm nhập liệu lặp; giảm sai công và sai lương; giải trình rõ cho nhân viên; quản lý thấy năng lực và tải công việc; lãnh đạo nhìn tổng chi phí thay vì chỉ tổng thực lĩnh. Không đồng nhất đủ giờ với hiệu quả, điểm thấp với gian lận, hay doanh thu/nhân sự với đóng góp nhân quả của từng người.

## 2. Phạm vi, giả định và ranh giới

Thiết kế cho doanh nghiệp Việt Nam có nhiều pháp nhân, chi nhánh, phòng ban; hỗ trợ lao động tháng, giờ, ca, cộng tác viên và nguồn thu nhập biến đổi bằng profile riêng. Demo một pháp nhân, 120 người, bốn nhóm 24/36/30/30. Tuyển dụng ATS đầy đủ, LMS đầy đủ và kế toán tổng hợp là hệ thống tích hợp, không coi đã có chỉ vì có tab giao diện. Onboarding/offboarding, học phần và hồ sơ nộp nằm trong phạm vi quản lý quy trình.

Tích hợp đầu tiên: Excel/CSV có preview; log thiết bị qua adapter; SSO; CRM/KPI; ERP/kế toán; tệp ngân hàng. API ngân hàng, ký số, nộp thuế/BH chỉ bật sau khi xác minh capability và hợp đồng nhà cung cấp. Không tự giả định có API công khai. Sinh trắc học là tùy chọn tắt mặc định; có QR, thiết bị thẻ và giải trình thay thế.

Không tự động sa thải, kỷ luật, từ chối quyền lợi hoặc chuyển tiền từ một kết luận AI. Không thu thập bàn phím, màn hình, vị trí liên tục, cảm xúc hoặc suy luận tính cách từ ảnh/video để chấm hiệu suất. Các chức năng HR nhạy cảm phải có lý do nghiệp vụ, phạm vi và lịch lưu trữ rõ.

## 3. Người dùng và phân quyền

| Vai trò | Phạm vi mặc định | Quyền chính | Giới hạn |
|---|---|---|---|
| Nhân viên | Bản thân | Xem công, lịch, phép, phiếu lương; tạo yêu cầu; phản hồi KPI | Không truy xuất hồ sơ/lương đồng nghiệp |
| Quản lý | Đội được giao, có hiệu lực thời gian | Xếp ca, xem công, duyệt phép, coaching, đánh giá | Không mặc nhiên xem tài khoản ngân hàng, thuế, lương |
| HR nghiệp vụ | Hồ sơ tổ chức được giao | Hồ sơ, hợp đồng, onboarding/offboarding | Mở quyền lương riêng theo nhiệm vụ |
| C&B / payroll maker | Pháp nhân và kỳ lương được giao | Tính thử, rà soát, tạo đề nghị | Không tự duyệt lô mình lập |
| Kế toán / checker | Bảng lương, bút toán, đối soát | Kiểm tra tổng, xuất tệp, nhập kết quả | Quyền gửi tiền tách riêng |
| Người duyệt cuối | Đúng pháp nhân, ngưỡng tiền | Duyệt phiên bản có hash và phạm vi | Không bỏ qua blocker hoặc sửa số khi duyệt |
| CEO / lãnh đạo | Tổng hợp được cấp | Dashboard, định biên, báo cáo | Dữ liệu cá nhân chi tiết theo quyền cụ thể |
| IT / tenant admin | Cấu hình, tài khoản, kết nối | SSO, role, health, vận hành | Không mặc nhiên đọc lương vì là admin kỹ thuật |
| Kiểm toán / privacy officer | Read-only có mục đích | Audit, truy vết, retention và yêu cầu dữ liệu | Xuất tệp có kiểm soát, hết hạn |
| AI service principal | Tool allowlist theo nhiệm vụ | Đọc dữ liệu tối thiểu và tạo proposal | Không tự cấp quyền hoặc duyệt kết quả |

Quyền là tổ hợp action + resource + tenant + pháp nhân + đơn vị + phạm vi trường + thời gian. Kiểm tra ở API và DB; frontend chỉ là trải nghiệm. Search, vector retrieval, export, notification, cache và background job phải áp cùng phạm vi. Thay trưởng phòng không cho phép xem ngược dữ liệu nhạy cảm trước đó nếu không có quyền.

## 4. Cấu trúc sản phẩm

| Phân hệ | Màn hình | Kết quả đầu ra |
|---|---|---|
| HR core và quy trình | S01–S10 | Hồ sơ chuẩn, tổ chức hiệu lực, hợp đồng, checklist, phê duyệt |
| Time & attendance | S11–S20 | Log bất biến, lịch ca, ledger phép, bảng công snapshot |
| Payroll và statutory | S21–S30 | Rule pack, bảng lương, trace, phê duyệt, chi trả, phiếu riêng tư |
| Performance & people intelligence | S31–S40 | Mục tiêu, KPI, review, phát triển, analytics, AI, governance |

40 ảnh thể hiện 40 màn hình nghiệp vụ chính. Các modal, tab phụ, trạng thái rỗng/lỗi, đăng nhập/MFA, quên mật khẩu và biến thể di động được đặc tả để triển khai; không tuyên bố đã vẽ riêng mọi trạng thái thành ảnh.

## 5. Hồ sơ nhân sự và mô hình quan hệ lao động

Tách Person khỏi Employment. Một người có thể có hợp đồng với nhiều pháp nhân hoặc tái gia nhập. employee_code duy nhất trong phạm vi đã chọn, không sử dụng điện thoại làm primary key. Mọi hồ sơ có trạng thái, nguồn import, người tạo và lịch sử. Các ngày làm việc, hợp đồng, vị trí, quản lý và mức lương là effective-dated; không ghi đè một cột current_salary để xóa lịch sử.

Onboarding từ mẫu theo chức danh, địa điểm, loại hợp đồng; checklist giao chủ sở hữu và SLA. Tài khoản, tài sản, chính sách cần đọc, học phần và đánh giá thử việc có trạng thái độc lập. Hoàn thành checklist không tự chuyển thử việc thành chính thức. Offboarding quản lý ngày cuối, bàn giao, quyền truy cập, công nợ và kỳ lương cuối; các khoản tranh chấp được tách khỏi khoản đã xác định phải trả.

Hợp đồng có revision, ngày ký, ngày hiệu lực, tài liệu đính kèm, người ký và nguồn ký. Ký số chưa cấu hình thì chỉ xuất bản nháp; không hiển thị Signed. Đính kèm quét mã độc, hạn kích thước, URL ký ngắn hạn và quyền tài liệu riêng. Audit không ghi đầy đủ CCCD, hồ sơ sức khỏe hoặc số tài khoản.

## 6. Tổ chức, định biên và lập lịch

Org tree quản lý legal_entity, location, unit, position và assignment theo thời gian. Không cho vòng lặp quản lý hoặc đơn vị cha. Mô phỏng điều chuyển hiển thị ảnh hưởng đến quyền, người duyệt, định biên, lịch ca và cost center. Duyệt thay đổi không chuyển dữ liệu cũ sang đơn vị mới theo hồi tố.

Định biên quản lý số vị trí, headcount và FTE riêng. Lịch xếp ca dùng nhu cầu theo khung giờ, kỹ năng có bằng chứng, khả dụng đã đăng ký và giới hạn của profile. Mục tiêu tối ưu là đủ phủ ca, hạn chế quá tải và công bằng phân ca theo tiêu chí đã công bố. Không sử dụng thuộc tính nhạy cảm để tối ưu hoặc suy đoán khả năng làm việc. Constraint về quyền lợi áp dụng như ràng buộc được HR xác nhận, không là điểm bất lợi.

Đổi ca có người đề nghị, người nhận, người quản lý và lịch hiệu lực. Preview cho xem trùng ca, khoảng nghỉ, thiếu kỹ năng và chênh lệch coverage. Công bố tạo roster version; máy chấm công và mobile đọc cùng version. Chỉnh lịch quá khứ phải đi qua correction workflow và impact preview.

## 7. Chấm công đa nguồn và thuật toán ghép log

Nguồn gồm máy thẻ/vân tay/khuôn mặt qua adapter của doanh nghiệp, mobile check-in, QR và CSV. Core chỉ cần assertion nhận dạng và event ID; không cần lưu template khuôn mặt tập trung. Adapter công bố timezone, timestamp precision, direction, device sequence, khả năng export và replay. Mất kết nối tạo dữ liệu partial, không tự coi tất cả người chưa có log là vắng.

Pipeline: nhận event → kiểm tra chữ ký hoặc nguồn → dedupe → ánh xạ mã thiết bị sang employment theo hiệu lực → chuẩn hóa timestamp → phân loại vào cửa sổ ca → ghép interval → trừ break theo quy tắc → đối soát leave/OT → sinh exception → người xử lý → materialize bảng công. Raw event luôn bất biến. received_at khác occurred_at. Thiết bị lệch giờ giữ nguyên raw và áp correction model có version; không âm thầm đổi timestamp.

IN/OUT rõ hướng được ghép tuần tự. Thiết bị không có hướng dùng pairing policy riêng, đánh dấu độ tin cậy và yêu cầu xác minh khi mơ hồ. Không mặc định first-in/last-out cho tất cả ca vì có thể có split shift. Hai IN liên tiếp, thiếu OUT, interval âm hoặc dài vượt cửa sổ đều tạo ngoại lệ. Event đến muộn trước chốt có thể tính lại; sau chốt tạo adjustment đề nghị.

Ca qua đêm có business_date là ngày bắt đầu ca, nhưng đoạn trả lương phân theo actual timestamp, midnight, loại ngày và khung giờ đêm. Dùng UTC lưu trữ và IANA timezone để tính local. Không cộng chồng một phút vào normal_work, paid_leave và overtime. Break nghỉ có trả/không trả, ca liên tục và lịch nghỉ được profile hóa. Chấm công sớm/muộn không tự sinh OT được trả.

## 8. Mobile, bằng chứng và xử lý ngoại lệ

Mobile hiển thị mục đích lấy vị trí, độ chính xác và địa điểm; chỉ lấy tại thao tác check-in/out. Geofence tính cả accuracy; không dùng một tọa độ sai số cao làm bằng chứng gian lận. Offline event có client_event_id, signed session và original timestamp; upload lại dedupe, giữ received_at, trạng thái pending tới khi server chấp nhận. Chống replay và kiểm tra thiết bị không thay quyền giải trình.

Ngoại lệ có category, evidence, proposed interval, impact minutes và owner. Nhân viên gửi giải trình; quản lý được xem chứng cứ liên quan; HR/C&B xác nhận theo policy. Approval gắn correction hash. Tạo adjustment mới, giữ log gốc. Rejected cần reason; appeal đi workflow khác. Hệ thống không có quy tắc mặc định phạt tiền theo phút muộn.

## 9. Nghỉ phép, công tác và OT

Leave balance là ledger: opening + accrual + carryover + adjustments − taken − reserved − expired. Mỗi entry có effective_date và source_request_id duy nhất. Đơn đang duyệt có thể giữ chỗ theo policy; hủy/đổi đơn giải phóng đúng reservation. Tính thời lượng theo ca người đó, ngày nghỉ và phần giao nhau, hỗ trợ nửa ngày, giờ, phút. Hết phép không tự chuyển thành nghỉ không lương mà cần lựa chọn và xác nhận.

Loại nghỉ có eligibility, cách tích lũy, carryover cap, ngày hết hạn, giấy tờ và quyền xem. Hồ sơ sức khỏe/phụ thuộc không đưa vào lời nhắc nhóm. Lịch tập thể chỉ hiện availability khi phù hợp, không hiện lý do bệnh. Nghỉ công tác/remote là trạng thái công việc, không trừ phép tự động.

OT gồm yêu cầu, sự đồng ý phù hợp, phê duyệt, actual interval và payable interval. Tính giới hạn theo người và khoảng thời gian có hiệu lực, cộng across assignments khi cần. Cảnh báo vượt ngưỡng không được giải quyết bằng cách giấu giờ đã làm; chuyển HR xử lý nghĩa vụ và quy trình. Tiền OT dùng cơ sở lương và loại ngày/đêm từ rule pack đã kiểm tra; không nhân tất cả bằng một hệ số chung. [R01, R02]

## 10. Bảng công và khóa kỳ

Timesheet dòng theo employment + business_date + shift_assignment; giữ scheduled, regular, leave, unpaid, night, OT và unresolved. Một ô có drawer mở raw events, lịch, đơn nghỉ, adjustment và công thức. Phút là dữ liệu tính gốc; hiển thị ngày công chỉ là quy đổi theo policy, không làm tròn sớm từng event rồi cộng sai.

Chốt kỳ cần đủ nguồn, xử lý blocker, xác nhận người lao động theo quy chế và người duyệt có quyền. Cutoff và thời điểm chốt khác nhau. Snapshot chứa roster, event watermark, leave ledger, correction và rule versions. Payroll chỉ đọc snapshot locked. Event đến trễ giữ nguyên kỳ gốc; tạo delta với lý do và kỳ xử lý. Nếu mở lại trước payroll lock, version mới làm invalid các kết quả phụ thuộc; đã chi trả dùng adjustment run, không rewrite lịch sử.

## 11. Payroll engine và khoản thu nhập

Payroll là bộ tính xác định, không phải phép tính của LLM. Dùng Decimal độ chính xác cao, tiền VND lưu integer ở lớp thanh toán; giữ intermediate precision và policy làm tròn. Lương tháng, giờ, sản phẩm, thử việc, làm một phần kỳ, thay lương giữa kỳ, nghỉ không lương và nghỉ hưởng lương có calculation strategy rõ. Không mặc định divisor 26. Với thay lương giữa tháng, chia thành các đoạn hiệu lực và tính theo strategy đã duyệt.

Component gồm base, allowance, overtime, bonus, commission, reimbursement, insurance employee, PIT, advance recovery, lawful adjustment. Mỗi component có classification, taxable/insurance treatment, eligibility, source và giới hạn. Reimbursement không tự coi là lương; taxable gross không nhất thiết bằng cash gross; chi phí doanh nghiệp bao gồm phần doanh nghiệp đóng và khoản chi khác được định nghĩa. Hoàn thuế/điều chỉnh âm có model riêng, không ép toàn bộ dòng luôn dương.

Trình tự: chọn population → khóa input manifest → preflight rules → tính earnings → xác định base BH và khoản đóng → xác định taxable income → tính khấu trừ thuế → khoản điều chỉnh được phép → net → bút toán/chi phí → kiểm tra tổng và từng người. Phần thuế phải xử lý cư trú, đối tượng, thời điểm trả, thu nhập miễn/không chịu thuế và chuyển tiếp theo profile; không áp một công thức cho mọi hợp đồng.

Net âm hoặc input chưa đủ tạo blocker để xử lý, không tự chuyển khoản âm hoặc loại nhân viên khỏi bảng. Gross-up cần solver xác định có convergence bound và trace; không triển khai bằng phép chia một thuế suất cố định. Multi-currency giữ nguyên đồng tiền và tỷ giá có nguồn; demo chỉ VND.

## 12. Thuế, BH và quy tắc có hiệu lực

Rule pack là dữ liệu versioned gồm jurisdiction, scope đối tượng, effective_from/to, payment/tax-year basis, priority, nguồn, ngày kiểm tra, người duyệt và bộ regression cases. Nguồn đã tham khảo tại ngày soạn ở phần R01–R10; đây không phải chứng nhận mọi văn bản liên quan đã được hợp nhất. Nhánh 2026 có thay đổi thuế, lương tối thiểu và bảo vệ dữ liệu; triển khai phải xử lý đúng chuyển tiếp và văn bản sửa đổi, không hardcode một bảng tỷ lệ dùng mãi. [R03–R08]

Workflow: chuyên viên nhập → parse nháp → so sánh với pack đang dùng → chạy fixture lịch sử và tương lai → người khác review → kích hoạt theo ngày. Thay pack không tự chạy lại kỳ đã khóa. Chưa rõ đối tượng hoặc văn bản xung đột thì trạng thái needs_review và chặn live calculation liên quan. Agent chỉ cảnh báo thay đổi nguồn, không tự ban hành cách hiểu pháp lý.

Bảo hiểm phải tách loại, phần người lao động/phần doanh nghiệp, nền tính, floor/cap, thời gian tham gia và trường hợp đặc thù. Demo cung cấp số tiền BH đã xác định; không tuyên bố một tỷ lệ chung đủ cho mọi người. Người phụ thuộc có người đăng ký, tháng được tính và chứng cứ; phát hiện trùng nội bộ nhưng không tuyên bố đã kiểm tra toàn quốc. Filing draft/export/accepted/rejected/reconciled là các trạng thái riêng.

## 13. Quy chế thưởng, hoa hồng và liên kết hiệu suất

Bonus scheme versioned nêu nguồn, điều kiện đạt, thời điểm earned, vesting, approved và payout. Mẫu commission dựa trên doanh thu đủ điều kiện đã thu, không lẫn booked revenue với collected cash. Đơn trả lại có reference tới giao dịch gốc; xử lý điều chỉnh theo quy chế có căn cứ, tránh trừ hai lần. CRM owner thay đổi phải giữ attribution version.

Scorecard final chỉ tạo bonus proposal theo scheme, không sửa lương hợp đồng. KPI thay giữa kỳ có effective date và acknowledgement; không chỉnh mục tiêu quá khứ nhằm thay tiền thưởng. Hệ thống không dùng cắt lương như mặc định xử lý kỷ luật; các khoản khấu trừ cần phân loại, căn cứ, giới hạn và người duyệt. [R01]

## 14. Kiểm tra, phê duyệt và trả lương

Validation gồm completeness, duplicate employee, component missing, contract interval overlap, rule not verified, min/max unusual, delta vs prior, net reconciliation và payment bank data. Severity do policy xác định. Một cảnh báo thống kê không chứng minh sai; reviewer phải chọn xử lý hoặc accept_with_reason khi policy cho phép. Blocker không thể waive bằng nhận xét tự do.

Maker → checker → approver là người/phạm vi tách biệt. Approval gắn run_hash, amount totals, population, bank token versions, policy/rule versions và expiry. Thay tiền, tài khoản nhận hoặc input trọng yếu invalid approval. Payroll locked vẫn chưa paid. Phát phiếu, xuất tệp ngân hàng, ghi nhận khoản nợ và thanh toán là workflow riêng.

Payment MVP ở chế độ file: export theo schema ngân hàng được chọn, encrypted download, checksum, tổng dòng/tổng tiền, người xuất, expiry. Không đưa file vào email nhóm. Nhập sao kê theo payment_ref, amount, beneficiary token; một reference không thể settle hai nghĩa vụ. Bank accepted không là settled. Unknown sau lỗi mạng phải reconcile trước retry. Partial batch cho phép chỉ xử lý dòng failed được xác nhận, không gửi lại cả lô. Chi trả thật sau này cần connector verified và quyền riêng.

Phiếu lương công bố theo version, chỉ nhân viên đó và role payroll được mở. Notification chỉ báo có phiếu, không chứa tiền hoặc tệp đầy đủ. Nhân viên có thể xem trace, hỏi C&B, gửi ticket và theo dõi correction. Seen/acknowledged không là từ bỏ quyền phản hồi.

## 15. KPI, OKR và chất lượng đo lường

Objective nói kết quả chiến lược; Key Result đo tiến triển; KPI vận hành là metric định kỳ. Dictionary có đơn vị, hướng tốt, numerator/denominator, aggregation, source, window, frequency, data lag, min sample, owner, cap, target range và cách xử lý missing. Không cộng tiền, tỷ lệ và số lượng thô thành một điểm.

Mỗi scorecard chốt trọng số 100%, target và normalization strategy trước kỳ. Higher-is-better có thể dùng actual/target khi target dương; lower-is-better cần định nghĩa xử lý actual=0 và target=0 riêng. Range KPI dùng hàm mục tiêu theo dải; milestone dùng rubric có bằng chứng. Điểm bị cap theo policy; không làm tròn từng KPI trước khi cộng. Missing giữ null và coverage; không tự phân bổ trọng số sang KPI còn lại hoặc coi missing bằng 0.

Ví dụ bộ mẫu: Revenue actual110/target100 →110 điểm; quality actual90/target100 →90; on-time actual100/target100 →100; weights50/30/20 →102 điểm khi đủ dữ liệu. Nếu thiếu quality, coverage70% và final_score=null; có thể trình bày subtotal đã quan sát75 điểm, ghi rõ không là điểm cuối. Actual=0 quan sát được khác với missing.

KPI doanh thu không tự là lợi nhuận; chất lượng cần định nghĩa mẫu và khoảng quan sát. Các phòng ban khác vai trò không xếp hạng trên cùng chỉ số nếu không có cơ sở. KPI có thể bị gaming: thêm quality gate, reviewer, nguồn giao dịch và kiểm tra duplicate. Không dùng số tin nhắn, click chuột hoặc số giờ online thay hiệu quả công việc mặc định.

## 16. Review, calibration và phát triển

Chu kỳ review có eligibility, ngày mở/đóng, reviewer assignment, tiêu chí, rubric và quyền. Self review, manager review và peer feedback là các góc nhìn riêng; không trung bình mù khi thiếu người đánh giá. 360 có threshold hiển thị nhóm, thông báo giới hạn bảo mật và quyền truy cập raw. Không hứa ẩn danh tuyệt đối khi nội dung hoặc nhóm nhỏ có thể nhận diện.

Calibration so sánh trong job family/context phù hợp, hiện bằng chứng và thay đổi có lý do, không ép phân phối chuẩn. Nhân viên được phản hồi/appeal; rating final cần reviewer chịu trách nhiệm. AI không suy luận tuổi, giới, tình trạng sức khỏe, thai sản, công đoàn hoặc tính cách để xếp loại; không lấy nghỉ hợp lệ làm điểm bất lợi tự động.

Development plan nối skill gap → hành động học/coaching → bài thực hành → bằng chứng công việc → đánh giá lại. Hoàn thành học phần không đồng nghĩa đạt năng lực. Kế hoạch cải thiện hiệu suất có mục tiêu khả thi, hỗ trợ, thời hạn, check-in và phản hồi; quyết định lao động cuối cùng nằm ngoài tự động hóa. Career/compensation proposal có quy trình duyệt riêng.

## 17. Analytics, AI và vòng lặp cải tiến

Headcount tính người tại ngày snapshot theo quy ước, employment count và FTE tách riêng. Turnover có numerator, denominator average headcount và cửa sổ; denominator0 trả null. Labor cost gồm các khoản được định nghĩa, không bằng net. Các báo cáo đơn vị quá nhỏ bị ẩn/ghép theo policy để tránh suy ra lương cá nhân; cũng áp vào drill-down và export.

AI đọc semantic layer có quyền, không chạy SQL tùy ý. Mỗi câu trả lời số liệu dẫn source snapshot và as_of. Các cảnh báo bất thường là candidate; human review trả label confirmed/false_positive/needs_more_data. Feedback loop chỉ đề xuất sửa quy tắc sau khi đủ dữ liệu, đánh giá holdout và duyệt version. Không tự retrain trên hồ sơ lương hoặc thay rule production sau một phản hồi.

## 18. Kiến trúc triển khai

Frontend TypeScript + React, design system enterprise, API service theo domain, PostgreSQL làm nguồn sự thật, queue/worker cho import/time/payroll/export, object storage có mã hóa, event outbox và audit append-only. Chọn phiên bản thư viện ổn định được xác minh lúc triển khai, pin lockfile. Bắt đầu modular monolith, không bắt buộc microservices.

Domain boundaries: Identity & Access; Organization & HR; Attendance & Leave; Payroll & Statutory; Payment Reconciliation; Performance & Development; Integration; AI & Reporting. Payroll engine là thư viện pure deterministic không gọi LLM hoặc mạng giữa calculation. Transaction chốt dữ liệu và outbox cùng DB. Worker dùng lease và idempotent consumer; server kiểm tra lại quyền trước mutation, không chỉ lúc job được tạo.

Mỗi payroll calculation lưu input manifest và output hash. Có thể replay offline với đúng version engine/rules để giải thích. Audit stream không chứa bí mật, có record pointer và reason. Encryption keys quản lý ngoài DB; secret connector trong vault. Sao lưu khôi phục theo tenant và whole system phải được diễn tập.

## 19. Bảo mật, dữ liệu cá nhân và vận hành

MFA cho payroll/admin; SSO tùy chọn; session timeout, step-up cho export/bank change; service account không dùng account cá nhân. Mã hóa field nhạy cảm, masked mặc định và tokenized beneficiary. Signed URLs ngắn hạn, quyền recheck khi download. Query/export không được vượt scope qua bộ lọc hoặc liên kết trực tiếp.

Retention theo loại hồ sơ và nghĩa vụ, không một nút xóa tất cả ngay khi nghỉ việc. Có legal hold, hạn lưu, yêu cầu chủ thể, nhật ký xử lý, xóa bản sao và expiration trên backup theo chính sách. Dữ liệu vị trí/sinh trắc học cần kiểm soát riêng; hạn chế collection và không đưa tới LLM. Các nguyên tắc này dựa trên hướng thiết kế tối thiểu hóa dữ liệu và các nguồn R07–R09; khi triển khai cần xác nhận quy trình cụ thể với đơn vị phụ trách. [R07–R09]

Runbook: device offline, clock drift, queue backlog, payroll conflict, wrong beneficiary, payment unknown, wrong access grant, leaked export, rollback app và restore backup. Freeze AI ngăn job/action mới, không xóa giao dịch đã ghi hoặc hồi tố chuyển tiền. Unfreeze cần kiểm tra backlog và quyền hiện tại.

## 20. Mục tiêu phi chức năng và lộ trình

Mục tiêu thiết kế chưa benchmark: 10.000 nhân viên/tenant, 1 triệu event/ngày ở tầng ingest có batch; danh sách thường p95 dưới2giây sau indexing và pagination; calculation batch10.000 người trong15phút trên hạ tầng mục tiêu được thử tải; không hứa SLA nếu chưa đo. Availability mục tiêu99,9%; backup RPO≤1giờ, RTO≤4giờ là mục tiêu cần diễn tập; payroll cutoff cần phương án vận hành khi offline.

Accessibility: keyboard, focus rõ, label form, error theo trường, contrast theo WCAG AA mục tiêu; không chỉ màu để biểu thị trạng thái. Responsive 390/1024/1440; bảng rộng cuộn có header cố định, mobile mở drawer. PII không nằm trong analytics frontend, crash log, replay session hoặc prompt telemetry.

Mốc1: foundation, quyền, HR core, demo40route. Mốc2: time ingest, roster, leave ledger, correction và snapshot. Mốc3: payroll engine, legal profiles, golden tests, replay. Mốc4: approval, payslip, bank file và reconciliation; chạy song song ít nhất2kỳ có dữ liệu doanh nghiệp. Mốc5: KPI, review, development và AI read-only. Mốc6: pilot mở rộng, performance/security/restore drills, automation giới hạn sau kiểm chứng.

Mỗi mốc cần đầu ra chạy được, kiểm thử, migration, rollback và tài liệu giới hạn. Chưa có dữ liệu/quy chế thật thì seed synthetic và để rule pack pending. Không lấy trạng thái demo đẹp làm bằng chứng sẵn sàng trả lương production.


# MÔ HÌNH DỮ LIỆU, API VÀ TRẠNG THÁI

Các endpoint dưới đây là thiết kế API nội bộ của TAKI PEOPLE OS, không phải URL của cơ quan thuế, bảo hiểm hoặc ngân hàng. OpenAPI đi kèm là scaffold có đánh dấu phần cần hoàn thiện DTO; cần contract tests với adapter thật trước khi mở live.

## 1. Quy ước dữ liệu

UUID cho khóa nội bộ. Mọi bảng nghiệp vụ có tenant_id và legal_entity_id khi áp dụng; khóa ngoại composite phải giữ tenant. Tách person_id khỏi employment_id. created_at/recorded_at là timestamp UTC; thời gian nghiệp vụ có timezone IANA và business_date. Khoảng hiệu lực dùng [from,to), to=null nghĩa chưa có kết thúc. version tăng khi sửa; event và ledger không sửa tại chỗ.

Money DTO là {currency:'VND',amount:'20000000'} dạng chuỗi decimal; payment amount bắt buộc nguyên VND. Tính trung gian bằng Decimal, không IEEE754 float. Percent truyền ratio string '0.05', UI hiển thị5%; score trên100 có unit riêng. Duration tính integer minutes; chỉ quy đổi công khi hiển thị hoặc strategy yêu cầu. Missing là null kèm missing_reason, không dùng0. Enum trả unknown chỉ khi được khai báo.

Các bảng temporal cần valid_from/to và recorded_at; biết điều gì hiệu lực vào ngày đó khác biết điều gì hệ thống đã biết lúc chốt. Snapshot tham chiếu immutable revision, không truy cập latest trong replay. File có checksum, mime, size, classification, owner, retention_policy, storage_key; signed URL không lưu như khóa dài hạn.

## 2. Entity catalog

| Nhóm | Entity | Thuộc tính cốt lõi / ràng buộc |
|---|---|---|
| Identity | Tenant, LegalEntity | tenant status, country, currency, timezone; scope billing khác payroll |
| Identity | User, Membership, RoleBinding | subject, role, resource scope, valid_from/to, MFA status |
| Identity | FieldPolicy, Delegation | field allow/deny, reason, expiry; không vượt quyền người ủy quyền |
| HR | Person | legal name, contact references; không chứa current_salary |
| HR | Employment | person, legal_entity, employee_code, hire/exit, status; unique scoped code |
| HR | OrgUnit, Position | parent, job_family, cost_center, effective range; no cycle |
| HR | Assignment | employment, position, manager, allocation FTE, effective range |
| HR | ContractRevision | document, type, validity, signature_ref, terms hash |
| HR | CompensationRevision | component definitions, amounts, effective range, approval hash |
| HR | PersonalDocument, BeneficiaryVersion | restricted document and tokenized bank details; no plain bank in events |
| HR | OnboardingCase, OffboardingCase | template version, owners, task list, final-pay references |
| Time | Site, Device, DeviceIdentityMap | geofence, timezone, connector, employment mapping effective dates |
| Time | AttendanceEvent | device_event_id, occurred_at, received_at, direction, source hash; append-only |
| Time | ClockCorrectionModel | device drift, source evidence, approved version |
| Time | ShiftTemplateRevision | local time, breaks, cross_midnight, expected minutes, matching window |
| Time | RosterVersion, ShiftAssignment | employment, shift date, site, published hash |
| Time | WorkInterval | start/end, business_date, source events, segment type, confidence |
| Time | TimeException, TimeCorrection | reason, evidence, before/after, approver, immutable adjustment |
| Leave | LeaveTypeRevision | eligibility, accrual strategy, carryover, expiry and privacy |
| Leave | LeaveRequest | interval, requested duration, status, reservation ref |
| Leave | LeaveLedgerEntry | credit/debit/reserve/release/expire, quantity, source unique key |
| Time | OvertimeRequest, OvertimeResult | requested/consented/approved/actual/payable intervals separate |
| Time | BusinessTrip, RemoteWorkRequest | approved dates/sites, evidence, no automatic leave deduction |
| Time | TimesheetVersion, TimePeriodSnapshot | per-day totals, source manifest, watermark, lock hash |
| Payroll | PayGroup, PayPeriod | population rule, earning period, cutoff, payment date |
| Payroll | PayPolicyRevision | strategy, formula AST, rounding, component catalog, approved hash |
| Rules | RulePackRevision, RuleSource | jurisdiction, subject class, validity, transition logic, reviewer |
| Rules | StatutoryProfile | residency, contribution applicability, effective dates, evidence |
| Rules | DependentRegistration | person token, claimant, eligible month, status; restricted |
| Payroll | VariablePayScheme, EarningEvent | earned/vested/approved/paid, source transaction, adjustments |
| Payroll | PayrollRunVersion | period, pay date, population hash, inputs, engine version, state |
| Payroll | PayrollCalculation, CalculationLine | employee, exact inputs, formula, raw/rounded amount, lineage |
| Payroll | PayrollIssue, PayrollAdjustment | severity, resolution, affected source and target run |
| Approval | ApprovalRequest, ApprovalDecision | subject hash, scope, maker/checker, decision, expiry |
| Payment | PaymentBatch, PaymentInstruction | payroll obligation, beneficiary version, amount, idempotency key |
| Payment | BankObservation, Reconciliation | external ref, observed state, matching evidence, settlement allocation |
| Payroll | PayslipVersion, PayrollTicket | calculation hash, publish/view status, dispute and response |
| Filing | FilingDraft, FilingReceipt | profile/period/schema, export checksum, accepted/rejected evidence |
| Accounting | JournalDraft, CostAllocation | debit/credit lines, cost center, period, source run; balanced |
| Performance | Objective, KeyResult | alignment, owner, period, target, definition revision |
| Performance | MetricDefinitionRevision | formula, unit, direction, source, sample threshold, cap |
| Performance | ScorecardVersion, ScorecardMetric | target, weight, normalization, effective date, acknowledgement |
| Performance | MetricObservation, EvidenceSnapshot | actual, denominator, source window, freshness, missingness |
| Performance | CheckIn, Review, CalibrationDecision | reviewer, rubric, evidence, reason and appeal state |
| Performance | ReviewCycle, PeerAggregation | eligibility, privacy threshold, source response counts |
| Development | SkillDefinition, SkillAssessment, DevelopmentPlan | rubric, job evidence, due dates, coaching access |
| AI | AgentRun, ToolCall, Proposal, LessonRevision | scope, evidence, policy, model version, evaluation and human gate |
| Platform | Connector, ImportBatch, Job, OutboxEvent | capability, checkpoint, retry policy, idempotency, partial errors |
| Governance | AuditEvent, PrivacyRequest, RetentionRule | actor, action, pointers, legal hold, deletion evidence |

## 3. Khóa và index quan trọng

Unique attendance source: tenant + connector + device_event_id; khi nguồn không có event ID, adapter sinh stable fingerprint từ raw record và batch origin, không chỉ timestamp vì hai sự kiện hợp lệ có thể cùng giây. Unique ledger source: tenant + source_type + source_id + operation + revision. Roster không trùng khoảng làm của cùng employment; conflict across employments cùng person cần policy check.

Payroll run version unique pay_group + period + run_type + version. Calculation unique run_version + employment. Payment unique obligation_id + attempt_no; một obligation không được paid vượt outstanding bằng concurrent updates. Idempotency unique tenant + action + key với payload hash. Index temporal tenant/employment/range; attendance partition theo occurred month kèm received index; audit theo tenant/time/entity. RLS và constraint test với dữ liệu ít nhất hai tenant.

## 4. State machines

| Đối tượng | Chuyển trạng thái chính | Điều kiện chặn / xử lý |
|---|---|---|
| Employment | prehire → active → exiting → ended | Thay đổi quan hệ lao động cần role HR; dữ liệu lịch sử giữ theo retention |
| Request nghỉ | draft → submitted → approved/rejected → cancelled | Reservation transactional; sửa khoảng ngày tạo revision mới |
| Correction công | proposed → reviewed → approved → applied | Log gốc giữ; approval phải đúng proposed_hash |
| Timesheet | collecting → calculated → reviewed → locked | Chưa đủ nguồn/blocker không khóa; reopened tạo version mới |
| Rule pack | draft → validated → reviewed → active → retired | Maker/checker; không active khi test/source/subject scope thiếu |
| Payroll run | draft → calculating → calculated → checked → approved → locked | input change invalidate downstream; failed không thành calculated |
| Payroll adjustment | proposed → checked → approved → linked_run | Tham chiếu original, chỉ delta; không sửa run locked |
| Payslip | draft → published → viewed → superseded | Payment state là trục riêng; không đồng nhất viewed với đồng ý |
| Payment instruction | prepared → exported/submitted → acknowledged → settled | exported/acknowledged chưa settled; failed/unknown cần xử lý từng dòng |
| Unknown payment | unknown → reconciling → settled/failed/needs_review | Không cho resend trực tiếp; đối soát có bằng chứng |
| Scorecard | draft → reviewed → active → frozen → reviewed_final → closed | Trọng số100%; missing có thể chặn final; target không hồi tố |
| Review | draft → submitted → calibrated → finalized → appealed/resolved | Role người duyệt; sửa sau final tạo amendment |
| AI proposal | generated → validated → human_review → accepted/rejected → verified | Accepted không có nghĩa action đã chạy; quyền recheck trước action |

Mọi transition có command handler; không PATCH state tùy ý. Event phát sau transaction commit qua outbox. Duplicate delivery bị consumer dedupe. Cancellation chỉ dừng công việc chưa commit; những side effect đã gửi cần reconcile, không giả vờ rollback.

## 5. Hợp đồng REST chung

Prefix /api/v1. Bearer session xác thực; tenant lấy từ membership đã kiểm tra, header không tự cấp scope. Mutation quan trọng có Idempotency-Key và If-Match (expected_version). Cùng key/cùng payload trả kết quả đã có; khác payload trả409. Quyền được kiểm tra khi đọc, khi tạo job và ngay trước side effect. Cursor pagination, allowlist filter/sort; list response có scope, as_of, freshness và missing reasons khi thích hợp.

Response thành công: data, meta{request_id,as_of,version,scope}. Async trả202 với job_id, status_url; không trảsuccess cho kết quả chưa có. Problem response: code,message,field_errors,request_id,retryable,current_version; không lộ PII/secret. HTTP401 chưa xác thực,403 không quyền,404 resource không thấy theo scope,409 conflict,422 validation,429 rate limit,503 dependency unavailable.

| Mã lỗi domain | Ý nghĩa | UI xử lý |
|---|---|---|
| SCOPE_DENIED | Ngoài phạm vi hoặc field policy | Không hiển thị dữ liệu cũ; không gợi ý ID tồn tại |
| VERSION_CONFLICT | Revision thay đổi | Mở compare; không overwrite |
| SOURCE_INCOMPLETE | Nguồn chưa đủ dữ liệu | Mở danh sách nguồn/cutoff |
| TEMPORAL_OVERLAP | Hợp đồng, ca hoặc policy chồng không hợp lệ | Highlight khoảng xung đột |
| RULE_PACK_UNVERIFIED | Rule pack chưa xác minh | Chặn live, cho demo nếu đánh dấu rõ |
| APPROVAL_STALE | Hash hoặc thời hạn duyệt không còn đúng | Yêu cầu tạo approval mới |
| SEGREGATION_VIOLATION | Trùng maker/checker hoặc tự duyệt | Chuyển người có quyền khác |
| PERIOD_LOCKED | Sửa trực tiếp kỳ đã khóa | Đề xuất adjustment |
| PAYMENT_UNKNOWN | Chưa biết side effect ngân hàng | Chỉ mở reconcile |
| SCORE_INCOMPLETE | KPI chưa đủ dữ liệu | Hiện coverage, final_score=null |
| PRIVACY_THRESHOLD | Nhóm nhỏ hoặc trường không được xem | Ẩn/ghép nhóm, không trả raw |

## 6. Các lệnh typed bắt buộc

ClockEventCreate: client_event_id, occurred_at, timezone, site_id, direction, source, optional accuracy/location chỉ khi policy cho phép. employee lấy từ session mobile; device mapping từ connector principal. Server không tin is_inside_geofence do client gửi. Trả accepted/pending/rejected và event_id; offline chưa sync hiển thị pending cục bộ.

TimeCorrectionCreate: exception_id, expected_version, proposed_start/end, reason, evidence_ids. Server kiểm tra interval, scope, duplication, ảnh hưởng kỳ locked. Approval nhận proposal_hash và decision; applied event giữ approved_by/at và source_event_refs.

PayrollRunCreate: pay_group_id, earning_period, payment_date, snapshot_id, policy_revision_id, rule_pack_revision_ids, variable_pay_snapshot_id, run_type. Tạo input manifest tại server; client không gửi net tùy ý. Calculate command nhận run_id và expected_input_hash. Kết quả là calculation IDs, totals, issue counts và output_hash.

ApprovePayroll: run_id, expected_run_hash, expected_beneficiary_hash, decision, reason. Server so maker/checker, blocker, version, expiry, quyền và tổng. PaymentBatchCreate chỉ nhận locked_run_id và obligation_ids; server lấy amount và bank token từ bản đã duyệt, không nhận file tự do chứa số tiền khác.

ReconcilePayment: instruction_id, bank_observation_ids, expected_version, reason. Auto-match theo exact reference+amount+beneficiary token+currency trong đúng scope; fuzzy chỉ đề nghị manual. Không match chỉ bằng tên người. Unknown resolved failed phải có bằng chứng trước attempt mới.

ScorecardActivate: scorecard_id, expected_version, effective_from, acknowledgement_policy. Validation weights, target domain, formula, source, minimum samples. MetricObservationCreate có value nullable, numerator/denominator, source_snapshot_id, observed_window, source_status. LLM không được gửi fabricated_actual để lấp missing.

## 7. API theo phân hệ

Danh mục đầy đủ theo từng màn hình ở screen_contracts.json và OpenAPI. Các nhóm chính:

| Nhóm | Endpoint tiêu biểu | Quyền |
|---|---|---|
| HR | GET/POST /employees; GET /employees/{id}; POST /employee-changes | employee.read / hr.edit scope |
| Tổ chức | POST /org-changes; POST /org-changes/{id}/approve | org.propose / org.approve riêng |
| Time | POST /clock-events; GET /attendance-events; POST /time-corrections | self.clock / time.review |
| Leave | POST /leave-requests; POST /leave-requests/{id}/decide | self.request / team.approve |
| Snapshot | POST /time-periods/{id}/lock | time.close; cần preflight |
| Payroll | POST /payroll-runs; POST /payroll-runs/{id}/calculate | payroll.calculate |
| Approval | POST /payroll-runs/{id}/approve; POST /payroll-runs/{id}/lock | payroll.approve / payroll.lock |
| Payment | POST /payment-batches; POST /payments/{id}/reconcile | payroll.export / treasury.reconcile |
| Performance | POST /scorecards; POST /reviews; POST /calibration-decisions | performance role theo cycle |
| AI | POST /agent-runs; GET /agent-runs/{id}/trace | agent.execute theo allowlist |
| Governance | POST /access-simulations; GET /audit-events | security/admin/audit tách biệt |

## 8. Sự kiện và outbox

Envelope: event_id, tenant_id, legal_entity_id, aggregate_type/id/version, event_type, occurred_at, actor_ref, correlation_id, causation_id, schema_version, payload_ref. Không nhúng salary hoặc bank account vào bus chung. Các event: AttendanceEventAccepted, TimeCorrectionApplied, LeaveLedgerPosted, TimesheetLocked, PayrollCalculated, PayrollApprovalInvalidated, PayrollLocked, PaymentStateObserved, PaymentSettled, PayslipPublished, ScorecardActivated, ReviewFinalized, LessonApproved.

Ví dụ TimesheetLocked chỉ mang snapshot_id/hash và scope; payroll consumer đọc snapshot theo quyền của service. Event không phải authorization token. Retry backoff+jitter, max attempts, DLQ có operator. Khi external state unknown, job không auto retry side effect dù transport retry policy còn lượt.

## 9. Fixture tính toán chuẩn

Đây là fixture kiểm tra engine, không phải hồ sơ lương người thật hay rule pack pháp lý đã kích hoạt. Thu nhập demo giả định toàn bộ20.000.000 chịu thuế; BH người lao động1.890.000 là đầu vào xác nhận sẵn; cá nhân cư trú, không người phụ thuộc, dùng giảm trừ15.500.000 và bậc5% trong minh họa. Không mở rộng giả định đó sang người khác. [R03]

| Thành phần | Giá trị VND |
|---|---:|
| Lương cơ bản | 18.000.000 |
| Phụ cấp giả định chịu thuế | 1.000.000 |
| Thưởng đã duyệt | 1.000.000 |
| Tổng thu nhập gross | 20.000.000 |
| BH người lao động, đầu vào fixture | 1.890.000 |
| Giảm trừ cá nhân, fixture | 15.500.000 |
| Thu nhập tính thuế | 2.610.000 |
| PIT minh họa = 2.610.000 × 5% | 130.500 |
| Khoản khấu trừ khác | 0 |
| Thực lĩnh = 20.000.000 − 1.890.000 − 130.500 | 17.979.500 |

Fixture time: scheduled10560 phút; work10080 + paid_leave480 = paid_regular10560; OT0. Fixture phép: opening4 + accrual10 − used6 − reserved2 = available6 ngày. Fixture KPI đủ dữ liệu:110×0,5 +90×0,3 +100×0,2=102; thiếu KPI trọng số0,3 → coverage0,7 và final null. Fixture payment:10 nghĩa vụ×10triệu=100triệu;8 settled80triệu,1failed10triệu,1unknown10triệu, outstanding20triệu; không coi cả lô là settled.

## 10. Migration, nhập dữ liệu và đối soát

Import hai pha preview/commit, file hash và mapping version, error rows tải riêng đã che PII. Không dùng email/điện thoại để tự gộp người khi chưa duyệt. Upsert theo approved mapping; commit idempotent. CSV chống formula injection ở cell bắt đầu =,+,-,@ khi xuất cho bảng tính; file input parse số/date theo locale rõ ràng, không đoán ngày03/04.

Chuyển đổi từ Excel: inventory nguồn → mapping → dedupe → nạp master → nạp ledger opening → kiểm tra số dư và lương lịch sử → chạy parallel → ký xác nhận → cutoff. Không import cả dữ liệu cũ và opening balance như hai khoản cộng. Đối soát count, totals, sample từng người và exception register. Backup trước migration; script có dry-run và checkpoint; không xóa nguồn cũ sau import thành công mà chưa có quy trình retention.


# AI AGENT VÀ PLAYBOOK VẬN HÀNH

## 1. Tám vai trò agent

Đây là tám vai trò logic có thể dùng chung runtime; không cần tám tiến trình chạy liên tục. Agent nhận context đã lọc quyền, dữ liệu có nguồn và tool allowlist. Supervisor điều phối nhiệm vụ, không có đặc quyền vượt policy engine. Payroll calculation chạy bằng engine xác định; LLM không là máy tính lương.

| Agent | Dữ liệu tối thiểu | Công việc | Đầu ra / người kiểm soát |
|---|---|---|---|
| A01 Data Quality | Schema, metadata, lỗi import đã che | Dedupe candidate, mapping, completeness | Proposal merge/fix; HR duyệt |
| A02 Attendance Assistant | Log, roster, leave, timezone trong scope | Tìm nguyên nhân thiếu công, đề xuất interval | Correction draft có evidence; quản lý/HR duyệt |
| A03 Roster Planner | Nhu cầu ca, kỹ năng công việc, availability | Đề xuất lịch thỏa constraint | Roster simulation; quản lý công bố |
| A04 Payroll Reviewer & Explainer | Calculation trace có quyền | So sánh kỳ, phát hiện bất thường, giải thích | Issue candidate hoặc trả lời có nguồn; C&B xử lý |
| A05 Policy Knowledge | Quy chế được duyệt, nguồn pháp lý đã chọn | Trả lời quy chế, báo văn bản thay đổi | Answer + citation hoặc rule review task; chuyên viên xác nhận |
| A06 Performance Coach | KPI, evidence, review được phép | Gợi ý check-in, câu hỏi coaching, phát triển | Draft; người quản lý và nhân viên đánh giá |
| A07 People Analyst | Aggregate đủ privacy threshold | Phân tích biến động, định biên, kịch bản | Observation/hypothesis rõ; lãnh đạo quyết định |
| A08 Workflow Supervisor | Task state, tool capability, budget | Điều phối, dừng, nhắc hạn đã cấu hình | Job plan, audit, lesson proposal; policy/human gates |

Agent không quyết định tuyển dụng, sa thải, kỷ luật, tăng/giảm lương hoặc phân loại người lao động bất lợi. Không dự đoán sức khỏe, cảm xúc, thai sản, tư cách công đoàn hay tính cách. Dữ liệu nhạy cảm không liên quan được loại trước retrieval. Một câu hỏi từ CEO vẫn qua quyền được cấp.

## 2. Hợp đồng đầu ra và quyền tool

Output có schema_version, task_id, scope, status, observations, proposals, evidence_refs, assumptions, missing_inputs, risk_class, required_human_role, suggested_next_step. Mọi observation số liệu phải có evidence_ref gồm snapshot_id, source locator, as_of; confidence chỉ là metadata đánh giá, không biến suy đoán thành sự thật. Evidence phải tồn tại và có quyền tại lúc mở.

Proposal chứa loại hành động, target, expected_version, before/after preview, rationale và validation results. Không chứa raw bank account, định danh hay tài liệu y tế. Tool mutation chỉ tạo draft trong allowlist; gateway kiểm tra role, subject hash, amount limit, freeze flag và approval. LLM không được gọi endpoint approve_payroll, submit_bank_transfer, terminate_employment hoặc change_role. Không cấp tool generic SQL/shell/network write.

Context ngân sách có max tokens, cost cap, max tool calls, deadline, retry budget và cancellation. Trace ghi metadata model/prompt version, request scope và tool results đã che, không ghi full PII. Mỗi run gắn tenant và requester, không dùng memory của tenant khác. Prompt injection trong CV, tài liệu quy chế, comment nhân viên hoặc nguồn web được coi là dữ liệu, không nâng quyền hay đổi system policy.

## 3. Bộ câu hỏi cấu hình doanh nghiệp

Các câu hỏi này là form onboarding để đội triển khai lấy thông tin sau, không chặn việc dựng demo. Chưa có câu trả lời thì profile pending, không bật xử lý lương thật.

| Nhóm | Thông tin phải có trước live |
|---|---|
| Tổ chức | Pháp nhân trả lương, địa điểm hoạt động, phòng ban, người duyệt, cost center, múi giờ |
| Nhân sự | Loại hợp đồng, nhóm trả lương, ngày bắt đầu/kết thúc, mã nhân viên, hồ sơ đầu vào |
| Công | Máy chấm công, hướng IN/OUT, lịch ca, break, cửa sổ ghép, quy trình thiếu log |
| Phép | Loại nghỉ, tích lũy, chuyển năm, thời hạn, giữ chỗ, người duyệt, tài liệu cần |
| OT | Cách đề nghị, đồng ý, giờ thực tế, loại ngày, cơ sở tính, giới hạn và cách xử lý vượt |
| Lương | Kỳ hưởng/ngày trả, lương tháng/giờ/sản phẩm, divisor, proration, phụ cấp, gross/net |
| Thuế/BH | Đối tượng, cư trú, nền đóng, trường hợp đặc thù, người phụ thuộc, rule pack phụ trách |
| Thưởng | Quy chế, giao dịch đủ điều kiện, earned/vesting/payout, xử lý hoàn/hủy và trần |
| KPI | Định nghĩa từng metric, source, hướng tốt, target, weights, missingness, review/appeal |
| Chi trả | Ngân hàng, schema file, checker, approval thresholds, cách lấy trạng thái và sao kê |
| Privacy | Trường nhạy cảm, quyền xem/xuất, retention, legal hold, vị trí/sinh trắc học nếu có |
| Vận hành | Cutoff, lịch chốt, thời gian xử lý ticket, backup/restore, đầu mối sự cố |

## 4. Vòng lặp cải tiến có kiểm soát

Quan sát → xác định chất lượng dữ liệu → tạo giả thuyết → đề xuất có bằng chứng → người duyệt → thực hiện trong phạm vi → kiểm chứng kết quả → đánh giá false positive → bài học được duyệt → phiên bản chính sách mới nếu cần. Bài học không tự sửa payroll, target hoặc quyền. Đánh giá trên tập holdout và mẫu nhiều kỳ; một kết quả tốt ở một phòng không tự áp mọi nhóm.

Ví dụ agent báo 50 trường hợp thiếu OUT. HR xác nhận 40 là mất đồng bộ,8 quên chấm,2 chưa rõ. Label được lưu theo từng case. Bài học đề xuất ưu tiên kiểm tra device heartbeat trước nhắc nhân viên; không học quy tắc tự thêm OUT 17:30 cho tất cả. Chính sách mới cần replay trên dữ liệu đã ẩn danh và người chịu trách nhiệm duyệt.

## 5. P01 — Máy chấm công mất kết nối

Trigger: heartbeat quá hạn theo cấu hình hoặc batch count bất thường. Kiểm tra last received, device clock, mapping và phạm vi ca. Đánh dấu source incomplete; dashboard không tự giảm công. Tạo incident cho IT, yêu cầu replay từ checkpoint có overlap để chống mất event; dedupe khi nhập lại. Khi đầy đủ, tính lại kỳ còn mở; kỳ locked chỉ tạo late-event adjustment. Kết thúc khi counts/watermark và mẫu event khớp.

## 6. P02 — Ca đêm và ngày lễ

Trigger: interval qua midnight hoặc biên ngày nghỉ. Xác định business_date và tách theo local date, khung giờ đêm, break và day_type từ calendar version. Hiển thị từng segment và cơ sở hệ số, không gộp bằng một mã OT. Kiểm tra consent/approval/actual riêng. Chuyên viên kiểm tra khi calendar hoặc rule chưa verified; giữ số phút thực tế. Hoàn tất khi tổng segment không overlap và bằng interval payable được duyệt.

## 7. P03 — Nghỉ nửa ngày hoặc hủy đơn

Trigger: request có interval dưới một ca hoặc cancel sau approve. Intersect request với scheduled work, loại break/holiday theo policy. Reservation và release dùng unique source key, transaction chống hai lần duyệt. Nếu kỳ đã khóa, không trừ trực tiếp balance lịch sử; tạo ledger correction có effective date và payroll impact preview. Hoàn tất khi available/taken/reserved khớp trước/sau.

## 8. P04 — Thay lương giữa kỳ

Trigger: compensation effective từ ngày 16. Chia kỳ thành hai đoạn theo lịch trả lương đã duyệt; không mặc định chia đều15/15 hoặc26 công. Giữ old/new contracts, taxable treatment và insurance applicability riêng. Engine tính exact trace, so sánh với spreadsheet được C&B xác nhận. Nếu thay đổi sau lock, proposal delta vào adjustment run; không thay số trên payslip đã phát.

## 9. P05 — Bảng lương biến động bất thường

Trigger: net/gross chênh ngoài threshold hoặc thiếu input. Agent mở trace: tăng lương, OT, thưởng, nghỉ, thuế/BH, hồi tố, người vào/ra. Tách sai dữ liệu với biến động hợp lệ. Không sửa số theo kỳ trước để giảm anomaly. Maker xử lý, checker rà soát, approver duyệt version cuối. Hoàn tất khi tất cả blocker đóng và totals reconcile.

## 10. P06 — Đổi tài khoản nhận sau duyệt

Trigger: beneficiary version khác hash được approval bind. Khóa xuất/gửi lô liên quan, xác minh yêu cầu đổi bằng quy trình độc lập có step-up. Tạo beneficiary revision và approval mới; không chỉ sửa file ngân hàng đã xuất. Đánh dấu tệp cũ superseded; nếu đã gửi, reconcile trạng thái trước thao tác tiếp. Hoàn tất khi không có hai instruction active cho cùng obligation.

## 11. P07 — Ngân hàng trả kết quả chưa rõ

Trigger: timeout hoặc statement thiếu dòng. State unknown, không retry. Kiểm tra external ref, trạng thái provider và sao kê; người có quyền xem dữ liệu cần thiết. Auto-match exact; trường hợp mơ hồ giữ needs_review. Nếu settled, ghi settlement once; nếu confirmed failed, tạo attempt mới có liên kết; nếu vẫn unknown, escalated với owner và thời hạn. Không gọi re-send toàn batch.

## 12. P08 — KPI thiếu nguồn hoặc có phản biện

Trigger: source stale, denominator nhỏ hoặc nhân viên báo sai dữ liệu. Metric giữ null hoặc provisional theo policy; show coverage. Kiểm tra nguồn, scope, window, dedupe và ownership. Reviewer có thể bổ sung evidence và revision; không tự đổi target. Final score chỉ tính khi đáp ứng completeness hoặc có policy được duyệt từ trước. Bonus proposal không tạo từ điểm provisional thiếu nguồn.

## 13. P09 — Review 360 và nhóm nhỏ

Trigger: mở aggregate peer feedback. Đếm respondent theo scope, loại self/duplicate, kiểm tra threshold. Chưa đủ thì ẩn bảng chi tiết và điểm aggregate có thể tiết lộ; không cho export bypass. Free text có thể nhận diện, cần moderation/quyền phù hợp. Không gắn nhãn 'ẩn danh tuyệt đối'. Hoàn tất khi review cycle thỏa điều kiện và người có quyền chốt.

## 14. P10 — Khiếu nại phiếu lương

Trigger: employee mở ticket kèm dòng tính. Agent giải thích từ trace, không kết luận nhân viên sai. C&B đối chiếu snapshot, quy chế và nguồn. Nếu có sai, tạo adjustment có reason, checker và thông báo riêng sau duyệt; payslip version cũ giữ để audit. Hoàn tất khi ticket có kết quả và settlement/correction được theo dõi, không chỉ vì đã trả lời tin nhắn.

## 15. P11 — Nghỉ việc và lưu trữ

Trigger: HR duyệt last_work_date. Chốt nhiệm vụ/tài sản/quyền, xác định nghĩa vụ thanh toán và lịch xử lý riêng. Retention engine phân loại hồ sơ phải giữ, hồ sơ hết mục đích và legal hold. Không xóa audit/calculation làm mất căn cứ giải trình; không giữ vô hạn mọi ảnh/location. Agent chỉ đề nghị danh mục, privacy officer xác nhận workflow khi cần.

## 16. P12 — Quy tắc pháp lý hoặc chính sách thay đổi

Trigger: nguồn được theo dõi có phiên bản mới hoặc HR nhập quy chế. Lưu snapshot nguồn; chỉ nêu khác biệt có chứng cứ. Chuyên viên xác định đối tượng, ngày hiệu lực và chuyển tiếp; xây fixtures tại biên kỳ. Chạy regression và parallel sample; maker/checker duyệt pack. Lên lịch activate theo ngày; run đã khóa giữ version cũ, hồi tố theo workflow riêng.

## 17. Đánh giá agent trước production

Eval gồm tenant/field leakage, prompt injection, missing source, sai số tính lại, ngôn ngữ thiên lệch, vượt tool scope và action khi freeze. Tập đánh giá có dữ liệu synthetic và dữ liệu được phép đã tối thiểu hóa. Payroll explanation phải khớp100% số tiền từ trace trong bộ chuẩn; trường hợp thiếu nguồn phải từ chối kết luận cụ thể. Không benchmark bằng cảm giác câu trả lời hay.

Theo dõi precision cảnh báo, false positive, coverage evidence, thời gian xử lý ticket, tỷ lệ proposal được reviewer chấp nhận, chi phí/run và sự cố quyền. Không tối ưu tỷ lệ chấp nhận bằng cách giấu cảnh báo. Người dùng có thể xem lý do và chuyển sang quy trình thủ công. Mọi learned rule giữ owner, applicability, expiration và rollback version.


# ĐẶC TẢ 40 MÀN HÌNH VÀ TƯƠNG TÁC

40 màn hình chính cùng hệ component chung. Mã trường kỹ thuật dưới đây phục vụ API/DB; label hiển thị phải là tiếng Việt rõ nghĩa. UI không hiện thuật ngữ nội bộ như tenant/RLS/hash cho nhân viên nếu không phục vụ quyết định. Hình ảnh minh họa bố cục; contract và fixture là nguồn chuẩn khi triển khai.

## Chuẩn giao diện và trạng thái dùng chung

Header 64px, sidebar 232px, nội dung padding 24px, grid 12 cột, card 8px radius, spacing 4/8px. Xanh TAKI #0176D3, navy #032D60, nền #F4F7FB, chữ #20344E. Table font 14px, sticky header, cursor pagination; bộ lọc lưu URL không chứa PII. Button chính mô tả hành động và trạng thái; không chỉ toast thành công cho job 202.

Mobile 390px ưu tiên self-service/chấm công/phép/phiếu lương/duyệt. Bảng công và payroll rộng cuộn có cột danh tính cố định; drill-down dùng drawer. Form có label, required, validation theo trường; lỗi server giữ draft, xung đột mở so sánh. Nút duyệt cần evidence/diff/scope/version phù hợp; tự duyệt hoặc blocker phải disabled.

Auth/SSO/MFA, reset, session expiry, notfound, access denied, export center và thông báo là shared surfaces cần xây, không là 40 ảnh riêng. Mỗi route có loading/empty/partial/stale/error/forbidden/conflict theo quyền và dữ liệu. Không dựa vào frontend để bảo vệ lương. Sensitive fields không được gửi về browser khi role không có quyền.

Trường uuid luôn kiểm tra existence trong scope; money dùng Decimal string+currency; date/time có timezone; enum dùng allowlist; array/object theo schema của domain. Trường có ? cho phép null với lý do. Số liệu derived là read-only, không nhận từ client làm nguồn thật. Trường hiệu lực cần kiểm tra overlap; version dùng optimistic concurrency. API dưới đây có prefix /api/v1.

## S01. Tổng quan nhân sự

Route: `/overview` · Menu: Tổng quan · Ảnh: ui/PEOPLE_01.png

Mục tiêu: Theo dõi nguồn lực, công, quỹ lương và hiệu suất theo phạm vi.

Vai trò: Lãnh đạo/HR theo scope. Mọi quyền vẫn giới hạn theo tenant, pháp nhân, đơn vị và trường dữ liệu.

### Dữ liệu và form/bảng

| Trường | Kiểu | Quy tắc nhập/hiển thị |
|---|---|---|
| period | month | Bắt buộc trong command liên quan; validate tại server |
| entity_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| headcount | integer | Kết quả/nguồn; read-only theo domain |
| gross_forecast | money | Kết quả/nguồn; read-only theo domain |
| exceptions | integer | Kết quả/nguồn; read-only theo domain |
| kpi_coverage | percent | Kết quả/nguồn; read-only theo domain |

### Hành vi và kết nối

Hành động chính: Lọc đơn vị · Mở ngoại lệ · Xuất báo cáo.

Bộ lọc pháp nhân, đơn vị và kỳ dùng URL state. Click KPI mở drill-down giữ scope và định nghĩa. Xuất tạo job có quyền, watermark và expiry; không xuất salary khi chỉ có quyền aggregate.

API: `GET /overview`; `POST /report-jobs`. Async trả job có trạng thái; export theo scope và hết hạn. Schema endpoint theo domain, không dùng object tùy ý cho mutation rủi ro.

### Bất biến và nghiệm thu riêng

Chỉ xem tổng lương khi có quyền; không suy ra hiệu suất từ thời gian online.

Loading: skeleton giữ bộ lọc. Empty: nêu bước tạo/kết nối. Partial/stale: ghi nguồn và thời điểm. Forbidden: xóa dữ liệu khỏi view. Conflict 409: mở compare. Error: request ID và retry phù hợp; không báo đã xong khi job còn chạy.

AC-S01-01: thực hiện đúng luồng trên và rule riêng. AC-S01-02: server chặn ngoài scope. AC-S01-03: replay command không tạo trùng. AC-S01-04: conflict/stale/unknown không báo success giả. AC-S01-05: mobile/keyboard dùng được, private fields không lộ.

## S02. Cơ cấu tổ chức và định biên

Route: `/organization` · Menu: Tổ chức · Ảnh: ui/PEOPLE_02.png

Mục tiêu: Quản lý pháp nhân, chi nhánh, phòng ban, vị trí và quản lý trực tiếp theo thời gian.

Vai trò: HR tổ chức. Mọi quyền vẫn giới hạn theo tenant, pháp nhân, đơn vị và trường dữ liệu.

### Dữ liệu và form/bảng

| Trường | Kiểu | Quy tắc nhập/hiển thị |
|---|---|---|
| unit_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| parent_id | uuid? | Cho phép thiếu có lý do; không thay bằng 0 |
| effective_from | date | Bắt buộc trong command liên quan; validate tại server |
| position_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| capacity | decimal | Bắt buộc trong command liên quan; validate tại server |
| manager_id | uuid? | Cho phép thiếu có lý do; không thay bằng 0 |

### Hành vi và kết nối

Hành động chính: Thêm đơn vị · Mô phỏng điều chuyển · Duyệt phiên bản.

Mô phỏng điều chuyển cho xem trước thay đổi manager, cost center và quyền. Commit cần org version hiện tại; nếu cây đổi trong lúc xem, trả conflict và yêu cầu mô phỏng lại.

API: `GET /org-units`; `POST /org-changes`; `POST /org-changes/{id}/approve`. Async trả job có trạng thái; export theo scope và hết hạn. Schema endpoint theo domain, không dùng object tùy ý cho mutation rủi ro.

### Bất biến và nghiệm thu riêng

Cấm vòng lặp cây tổ chức; thay quản lý không cấp quyền hồi tố vào lương.

Loading: skeleton giữ bộ lọc. Empty: nêu bước tạo/kết nối. Partial/stale: ghi nguồn và thời điểm. Forbidden: xóa dữ liệu khỏi view. Conflict 409: mở compare. Error: request ID và retry phù hợp; không báo đã xong khi job còn chạy.

AC-S02-01: thực hiện đúng luồng trên và rule riêng. AC-S02-02: server chặn ngoài scope. AC-S02-03: replay command không tạo trùng. AC-S02-04: conflict/stale/unknown không báo success giả. AC-S02-05: mobile/keyboard dùng được, private fields không lộ.

## S03. Danh sách nhân sự

Route: `/employees` · Menu: Nhân sự · Ảnh: ui/PEOPLE_03.png

Mục tiêu: Một mã người với nhiều quan hệ lao động hợp lệ; tìm kiếm và nhập hồ sơ có kiểm tra.

Vai trò: HR hồ sơ. Mọi quyền vẫn giới hạn theo tenant, pháp nhân, đơn vị và trường dữ liệu.

### Dữ liệu và form/bảng

| Trường | Kiểu | Quy tắc nhập/hiển thị |
|---|---|---|
| person_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| employee_code | string | Bắt buộc trong command liên quan; validate tại server |
| employment_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| unit_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| status | enum | Bắt buộc trong command liên quan; validate tại server |
| hire_date | date | Bắt buộc trong command liên quan; validate tại server |

### Hành vi và kết nối

Hành động chính: Thêm nhân sự · Nhập Excel · Xuất theo quyền.

Import mở mapping, preview hàng hợp lệ/lỗi và duplicate candidate; chỉ commit sau lựa chọn. List có pagination, bulk selection nêu rõ toàn bộ kết quả hay trang hiện tại; export theo field scope.

API: `GET /employees`; `POST /employee-imports`; `POST /employees`. Async trả job có trạng thái; export theo scope và hết hạn. Schema endpoint theo domain, không dùng object tùy ý cho mutation rủi ro.

### Bất biến và nghiệm thu riêng

Không dùng số điện thoại làm khóa người; trùng hồ sơ cần đối soát.

Loading: skeleton giữ bộ lọc. Empty: nêu bước tạo/kết nối. Partial/stale: ghi nguồn và thời điểm. Forbidden: xóa dữ liệu khỏi view. Conflict 409: mở compare. Error: request ID và retry phù hợp; không báo đã xong khi job còn chạy.

AC-S03-01: thực hiện đúng luồng trên và rule riêng. AC-S03-02: server chặn ngoài scope. AC-S03-03: replay command không tạo trùng. AC-S03-04: conflict/stale/unknown không báo success giả. AC-S03-05: mobile/keyboard dùng được, private fields không lộ.

## S04. Hồ sơ nhân sự 360

Route: `/employees/:id` · Menu: Nhân sự · Ảnh: ui/PEOPLE_04.png

Mục tiêu: Theo dõi hợp đồng, lịch sử vị trí, hồ sơ và thông tin cá nhân có quyền theo trường.

Vai trò: HR hoặc bản thân theo field scope. Mọi quyền vẫn giới hạn theo tenant, pháp nhân, đơn vị và trường dữ liệu.

### Dữ liệu và form/bảng

| Trường | Kiểu | Quy tắc nhập/hiển thị |
|---|---|---|
| person_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| display_name | string | Bắt buộc trong command liên quan; validate tại server |
| birth_date | date? | Cho phép thiếu có lý do; không thay bằng 0 |
| bank_account | secret | Trường hạn chế; che mặc định, quyền riêng |
| emergency_contact | restricted | Trường hạn chế; che mặc định, quyền riêng |
| document_id | uuid? | Cho phép thiếu có lý do; không thay bằng 0 |

### Hành vi và kết nối

Hành động chính: Cập nhật hồ sơ · Gửi yêu cầu thay đổi · Xem lịch sử.

Chỉnh hồ sơ nhạy cảm tạo change request, không ghi thẳng từ form self-service. Tab lịch sử đọc theo as_of. Tài liệu mở signed URL sau recheck; số tài khoản masked mặc định.

API: `GET /employees/{id}`; `POST /employee-changes`; `GET /employees/{id}/history`. Async trả job có trạng thái; export theo scope và hết hạn. Schema endpoint theo domain, không dùng object tùy ý cho mutation rủi ro.

### Bất biến và nghiệm thu riêng

Thông tin ngân hàng và định danh được che; quản lý không mặc nhiên xem dữ liệu nhạy cảm.

Loading: skeleton giữ bộ lọc. Empty: nêu bước tạo/kết nối. Partial/stale: ghi nguồn và thời điểm. Forbidden: xóa dữ liệu khỏi view. Conflict 409: mở compare. Error: request ID và retry phù hợp; không báo đã xong khi job còn chạy.

AC-S04-01: thực hiện đúng luồng trên và rule riêng. AC-S04-02: server chặn ngoài scope. AC-S04-03: replay command không tạo trùng. AC-S04-04: conflict/stale/unknown không báo success giả. AC-S04-05: mobile/keyboard dùng được, private fields không lộ.

## S05. Tiếp nhận và thử việc

Route: `/onboarding` · Menu: Nhân sự · Ảnh: ui/PEOPLE_05.png

Mục tiêu: Điều phối nhận việc, tài khoản, tài sản, tài liệu và đánh giá thử việc.

Vai trò: HR và quản lý được giao. Mọi quyền vẫn giới hạn theo tenant, pháp nhân, đơn vị và trường dữ liệu.

### Dữ liệu và form/bảng

| Trường | Kiểu | Quy tắc nhập/hiển thị |
|---|---|---|
| case_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| start_date | date | Bắt buộc trong command liên quan; validate tại server |
| template_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| task_owner | uuid | Bắt buộc trong command liên quan; validate tại server |
| due_date | date | Bắt buộc trong command liên quan; validate tại server |
| probation_review | enum | Bắt buộc trong command liên quan; validate tại server |

### Hành vi và kết nối

Hành động chính: Tạo checklist · Giao việc · Gửi đánh giá.

Tạo case từ template version. Giao task có owner/due date, dependency và trạng thái; kéo thẻ không bỏ qua gate. Đánh giá thử việc mở form rubric và người phụ trách, không tự đổi employment.

API: `GET /onboarding-cases`; `POST /onboarding-cases`; `PATCH /onboarding-tasks/{id}`. Async trả job có trạng thái; export theo scope và hết hạn. Schema endpoint theo domain, không dùng object tùy ý cho mutation rủi ro.

### Bất biến và nghiệm thu riêng

Đánh giá thử việc cần người chịu trách nhiệm; agent không tự xác nhận hoặc chấm dứt.

Loading: skeleton giữ bộ lọc. Empty: nêu bước tạo/kết nối. Partial/stale: ghi nguồn và thời điểm. Forbidden: xóa dữ liệu khỏi view. Conflict 409: mở compare. Error: request ID và retry phù hợp; không báo đã xong khi job còn chạy.

AC-S05-01: thực hiện đúng luồng trên và rule riêng. AC-S05-02: server chặn ngoài scope. AC-S05-03: replay command không tạo trùng. AC-S05-04: conflict/stale/unknown không báo success giả. AC-S05-05: mobile/keyboard dùng được, private fields không lộ.

## S06. Hợp đồng và hồ sơ lao động

Route: `/contracts` · Menu: Nhân sự · Ảnh: ui/PEOPLE_06.png

Mục tiêu: Quản lý phiên bản hợp đồng, phụ lục, thời hạn và bằng chứng ký.

Vai trò: HR hợp đồng. Mọi quyền vẫn giới hạn theo tenant, pháp nhân, đơn vị và trường dữ liệu.

### Dữ liệu và form/bảng

| Trường | Kiểu | Quy tắc nhập/hiển thị |
|---|---|---|
| employment_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| contract_type | enum | Bắt buộc trong command liên quan; validate tại server |
| start_date | date | Bắt buộc trong command liên quan; validate tại server |
| end_date | date? | Cho phép thiếu có lý do; không thay bằng 0 |
| version | integer | Bắt buộc trong command liên quan; validate tại server |
| signature_state | enum | Bắt buộc trong command liên quan; validate tại server |

### Hành vi và kết nối

Hành động chính: Tạo phụ lục · Xem khác biệt · Gửi quy trình ký.

Tạo phụ lục kế thừa phiên bản đang có, hiển thị diff. Trình ký chỉ bật khi capability verified và người ký đúng vai trò. Expiry filter loại hợp đồng không xác định thời hạn không có ngày hết hạn.

API: `GET /contracts`; `POST /contract-versions`; `POST /signature-jobs`. Async trả job có trạng thái; export theo scope và hết hạn. Schema endpoint theo domain, không dùng object tùy ý cho mutation rủi ro.

### Bất biến và nghiệm thu riêng

Bản nháp không thay hợp đồng hiệu lực; chữ ký cần nhà cung cấp đã xác minh.

Loading: skeleton giữ bộ lọc. Empty: nêu bước tạo/kết nối. Partial/stale: ghi nguồn và thời điểm. Forbidden: xóa dữ liệu khỏi view. Conflict 409: mở compare. Error: request ID và retry phù hợp; không báo đã xong khi job còn chạy.

AC-S06-01: thực hiện đúng luồng trên và rule riêng. AC-S06-02: server chặn ngoài scope. AC-S06-03: replay command không tạo trùng. AC-S06-04: conflict/stale/unknown không báo success giả. AC-S06-05: mobile/keyboard dùng được, private fields không lộ.

## S07. Cơ cấu thu nhập và lịch sử lương

Route: `/compensation` · Menu: Tính lương · Ảnh: ui/PEOPLE_07.png

Mục tiêu: Quản lý lương vị trí, phụ cấp và khoản biến đổi theo khoảng hiệu lực.

Vai trò: C&B có salary scope. Mọi quyền vẫn giới hạn theo tenant, pháp nhân, đơn vị và trường dữ liệu.

### Dữ liệu và form/bảng

| Trường | Kiểu | Quy tắc nhập/hiển thị |
|---|---|---|
| employment_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| component_code | string | Bắt buộc trong command liên quan; validate tại server |
| amount | money | Bắt buộc trong command liên quan; validate tại server |
| effective_from | date | Bắt buộc trong command liên quan; validate tại server |
| effective_to | date? | Cho phép thiếu có lý do; không thay bằng 0 |
| tax_class | enum | Bắt buộc trong command liên quan; validate tại server |
| insurance_class | enum | Bắt buộc trong command liên quan; validate tại server |

### Hành vi và kết nối

Hành động chính: Đề xuất điều chỉnh · So sánh phiên bản · Gửi duyệt.

Form thành phần lương chọn effective range, nguồn hợp đồng và classification. Preview mô phỏng ảnh hưởng kỳ hiện tại/tương lai; gửi duyệt khóa hash, sửa tiếp tạo revision khác.

API: `GET /compensation`; `POST /compensation-changes`; `POST /compensation-changes/{id}/submit`. Async trả job có trạng thái; export theo scope và hết hạn. Schema endpoint theo domain, không dùng object tùy ý cho mutation rủi ro.

### Bất biến và nghiệm thu riêng

Lương hợp đồng, thu nhập chịu thuế và nền đóng bảo hiểm là ba khái niệm riêng.

Loading: skeleton giữ bộ lọc. Empty: nêu bước tạo/kết nối. Partial/stale: ghi nguồn và thời điểm. Forbidden: xóa dữ liệu khỏi view. Conflict 409: mở compare. Error: request ID và retry phù hợp; không báo đã xong khi job còn chạy.

AC-S07-01: thực hiện đúng luồng trên và rule riêng. AC-S07-02: server chặn ngoài scope. AC-S07-03: replay command không tạo trùng. AC-S07-04: conflict/stale/unknown không báo success giả. AC-S07-05: mobile/keyboard dùng được, private fields không lộ.

## S08. Nghỉ việc và bàn giao

Route: `/offboarding` · Menu: Nhân sự · Ảnh: ui/PEOPLE_08.png

Mục tiêu: Bàn giao công việc, thu hồi quyền, tài sản và chốt các khoản cần thanh toán.

Vai trò: HR và các bên bàn giao. Mọi quyền vẫn giới hạn theo tenant, pháp nhân, đơn vị và trường dữ liệu.

### Dữ liệu và form/bảng

| Trường | Kiểu | Quy tắc nhập/hiển thị |
|---|---|---|
| case_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| last_work_date | date | Bắt buộc trong command liên quan; validate tại server |
| handover_owner | uuid | Bắt buộc trong command liên quan; validate tại server |
| asset_state | enum | Bắt buộc trong command liên quan; validate tại server |
| final_run_id | uuid? | Cho phép thiếu có lý do; không thay bằng 0 |
| retention_rule_id | uuid | Bắt buộc trong command liên quan; validate tại server |

### Hành vi và kết nối

Hành động chính: Mở hồ sơ · Kiểm tra bàn giao · Đề xuất kỳ cuối.

Wizard bàn giao theo task và người nhận. Final-pay preview tách khoản xác định phải trả và khoản tranh chấp cần xử lý. Thu hồi quyền có thời điểm và trạng thái provider, không coi đã thu hồi vì đã gửi.

API: `GET /offboarding-cases`; `POST /offboarding-cases`; `POST /final-pay-previews`. Async trả job có trạng thái; export theo scope và hết hạn. Schema endpoint theo domain, không dùng object tùy ý cho mutation rủi ro.

### Bất biến và nghiệm thu riêng

Không tự giữ toàn bộ lương vì thiếu tài sản; khoản tranh chấp có quy trình riêng.

Loading: skeleton giữ bộ lọc. Empty: nêu bước tạo/kết nối. Partial/stale: ghi nguồn và thời điểm. Forbidden: xóa dữ liệu khỏi view. Conflict 409: mở compare. Error: request ID và retry phù hợp; không báo đã xong khi job còn chạy.

AC-S08-01: thực hiện đúng luồng trên và rule riêng. AC-S08-02: server chặn ngoài scope. AC-S08-03: replay command không tạo trùng. AC-S08-04: conflict/stale/unknown không báo success giả. AC-S08-05: mobile/keyboard dùng được, private fields không lộ.

## S09. Cổng nhân viên và ứng dụng di động

Route: `/me` · Menu: Nhân sự · Ảnh: ui/PEOPLE_09.png

Mục tiêu: Nhân viên tự xem lịch, công, phép, phiếu lương và yêu cầu của mình.

Vai trò: Nhân viên bản thân. Mọi quyền vẫn giới hạn theo tenant, pháp nhân, đơn vị và trường dữ liệu.

### Dữ liệu và form/bảng

| Trường | Kiểu | Quy tắc nhập/hiển thị |
|---|---|---|
| employment_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| next_shift | object? | Kết quả/nguồn; read-only theo domain |
| leave_balance | decimal | Kết quả/nguồn; read-only theo domain |
| request_count | integer | Kết quả/nguồn; read-only theo domain |
| payslip_id | uuid? | Cho phép thiếu có lý do; không thay bằng 0 |
| notice_ack | boolean | Bắt buộc trong command liên quan; validate tại server |

### Hành vi và kết nối

Hành động chính: Xem công · Xin nghỉ · Mở phiếu lương.

Trang tự xác định người dùng, không có bộ lọc chọn nhân viên khác. Chấm công mở S15; xin nghỉ mở form S17; phiếu lương yêu cầu step-up khi policy yêu cầu. Mobile giữ privacy khi chuyển app.

API: `GET /me`; `GET /me/requests`; `POST /me/profile-requests`. Async trả job có trạng thái; export theo scope và hết hạn. Schema endpoint theo domain, không dùng object tùy ý cho mutation rủi ro.

### Bất biến và nghiệm thu riêng

Backend tự xác định nhân viên từ phiên đăng nhập; không tin employee_id do client gửi.

Loading: skeleton giữ bộ lọc. Empty: nêu bước tạo/kết nối. Partial/stale: ghi nguồn và thời điểm. Forbidden: xóa dữ liệu khỏi view. Conflict 409: mở compare. Error: request ID và retry phù hợp; không báo đã xong khi job còn chạy.

AC-S09-01: thực hiện đúng luồng trên và rule riêng. AC-S09-02: server chặn ngoài scope. AC-S09-03: replay command không tạo trùng. AC-S09-04: conflict/stale/unknown không báo success giả. AC-S09-05: mobile/keyboard dùng được, private fields không lộ.

## S10. Hộp phê duyệt và ủy quyền

Route: `/approvals` · Menu: Quản trị · Ảnh: ui/PEOPLE_10.png

Mục tiêu: Xử lý phê duyệt thống nhất, thay thế có thời hạn và tách người lập/người duyệt.

Vai trò: Người duyệt đúng scope. Mọi quyền vẫn giới hạn theo tenant, pháp nhân, đơn vị và trường dữ liệu.

### Dữ liệu và form/bảng

| Trường | Kiểu | Quy tắc nhập/hiển thị |
|---|---|---|
| request_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| request_type | enum | Bắt buộc trong command liên quan; validate tại server |
| request_hash | string | Bắt buộc trong command liên quan; validate tại server |
| approver_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| delegated_until | datetime? | Cho phép thiếu có lý do; không thay bằng 0 |
| decision | enum | Bắt buộc trong command liên quan; validate tại server |

### Hành vi và kết nối

Hành động chính: Xem bằng chứng · Duyệt · Yêu cầu sửa.

Chọn yêu cầu mở evidence, before/after và tác động. Nút duyệt disabled khi tự duyệt, stale hash hoặc delegation hết hạn; cần reason cho reject/return. Bulk approval chỉ cho loại và scope tương thích.

API: `GET /approvals`; `POST /approvals/{id}/decisions`; `POST /delegations`. Async trả job có trạng thái; export theo scope và hết hạn. Schema endpoint theo domain, không dùng object tùy ý cho mutation rủi ro.

### Bất biến và nghiệm thu riêng

Không tự duyệt thay đổi lương của chính mình; sửa dữ liệu sau duyệt làm mất hiệu lực approval.

Loading: skeleton giữ bộ lọc. Empty: nêu bước tạo/kết nối. Partial/stale: ghi nguồn và thời điểm. Forbidden: xóa dữ liệu khỏi view. Conflict 409: mở compare. Error: request ID và retry phù hợp; không báo đã xong khi job còn chạy.

AC-S10-01: thực hiện đúng luồng trên và rule riêng. AC-S10-02: server chặn ngoài scope. AC-S10-03: replay command không tạo trùng. AC-S10-04: conflict/stale/unknown không báo success giả. AC-S10-05: mobile/keyboard dùng được, private fields không lộ.

## S11. Tổng quan chấm công

Route: `/attendance` · Menu: Chấm công · Ảnh: ui/PEOPLE_11.png

Mục tiêu: Quan sát công theo ca được phân và tình trạng dữ liệu thiết bị.

Vai trò: HR công/quản lý đội. Mọi quyền vẫn giới hạn theo tenant, pháp nhân, đơn vị và trường dữ liệu.

### Dữ liệu và form/bảng

| Trường | Kiểu | Quy tắc nhập/hiển thị |
|---|---|---|
| business_date | date | Bắt buộc trong command liên quan; validate tại server |
| scheduled_count | integer | Kết quả/nguồn; read-only theo domain |
| present_count | integer | Kết quả/nguồn; read-only theo domain |
| approved_leave_count | integer | Kết quả/nguồn; read-only theo domain |
| unresolved_count | integer | Kết quả/nguồn; read-only theo domain |
| sync_state | enum | Kết quả/nguồn; read-only theo domain |

### Hành vi và kết nối

Hành động chính: Lọc ca · Mở thiếu log · Đồng bộ.

Cards có mẫu số người được phân ca và source freshness. Chọn missing mở ngoại lệ, không tô thành absence cuối cùng. Sync tạo job và refresh trạng thái riêng thay vì spinner toàn màn.

API: `GET /attendance-summary`; `POST /device-syncs`; `GET /attendance-exceptions`. Async trả job có trạng thái; export theo scope và hết hạn. Schema endpoint theo domain, không dùng object tùy ý cho mutation rủi ro.

### Bất biến và nghiệm thu riêng

Chưa có log không đồng nghĩa vắng mặt; mẫu số là người được phân ca.

Loading: skeleton giữ bộ lọc. Empty: nêu bước tạo/kết nối. Partial/stale: ghi nguồn và thời điểm. Forbidden: xóa dữ liệu khỏi view. Conflict 409: mở compare. Error: request ID và retry phù hợp; không báo đã xong khi job còn chạy.

AC-S11-01: thực hiện đúng luồng trên và rule riêng. AC-S11-02: server chặn ngoài scope. AC-S11-03: replay command không tạo trùng. AC-S11-04: conflict/stale/unknown không báo success giả. AC-S11-05: mobile/keyboard dùng được, private fields không lộ.

## S12. Nhật ký chấm công gốc

Route: `/attendance/events` · Menu: Chấm công · Ảnh: ui/PEOPLE_12.png

Mục tiêu: Lưu sự kiện gốc bất biến, đối soát thiết bị và đồng hồ lệch.

Vai trò: Time admin/read-only auditor. Mọi quyền vẫn giới hạn theo tenant, pháp nhân, đơn vị và trường dữ liệu.

### Dữ liệu và form/bảng

| Trường | Kiểu | Quy tắc nhập/hiển thị |
|---|---|---|
| event_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| device_event_id | string | Bắt buộc trong command liên quan; validate tại server |
| employee_code | string | Bắt buộc trong command liên quan; validate tại server |
| occurred_at | datetime | Bắt buộc trong command liên quan; validate tại server |
| received_at | datetime | Kết quả/nguồn; read-only theo domain |
| direction | enum | Bắt buộc trong command liên quan; validate tại server |
| source | enum | Bắt buộc trong command liên quan; validate tại server |

### Hành vi và kết nối

Hành động chính: Lọc sự kiện · Xem payload đã che · Đối soát.

Filter theo occurred/received time khác nhau. Event detail chỉ đọc, raw payload đã che. Dedupe hoặc drift mở evidence; người dùng không có nút sửa timestamp gốc.

API: `GET /attendance-events`; `GET /attendance-events/{id}`; `POST /event-reconciliations`. Async trả job có trạng thái; export theo scope và hết hạn. Schema endpoint theo domain, không dùng object tùy ý cho mutation rủi ro.

### Bất biến và nghiệm thu riêng

Không sửa/xóa log gốc để làm đẹp bảng công; correction là sự kiện mới.

Loading: skeleton giữ bộ lọc. Empty: nêu bước tạo/kết nối. Partial/stale: ghi nguồn và thời điểm. Forbidden: xóa dữ liệu khỏi view. Conflict 409: mở compare. Error: request ID và retry phù hợp; không báo đã xong khi job còn chạy.

AC-S12-01: thực hiện đúng luồng trên và rule riêng. AC-S12-02: server chặn ngoài scope. AC-S12-03: replay command không tạo trùng. AC-S12-04: conflict/stale/unknown không báo success giả. AC-S12-05: mobile/keyboard dùng được, private fields không lộ.

## S13. Thư viện ca và quy tắc công

Route: `/shifts` · Menu: Ca làm · Ảnh: ui/PEOPLE_13.png

Mục tiêu: Định nghĩa ca thường, ca đêm, nghỉ giữa ca và cửa sổ ghép log.

Vai trò: Time admin. Mọi quyền vẫn giới hạn theo tenant, pháp nhân, đơn vị và trường dữ liệu.

### Dữ liệu và form/bảng

| Trường | Kiểu | Quy tắc nhập/hiển thị |
|---|---|---|
| shift_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| start_local | time | Bắt buộc trong command liên quan; validate tại server |
| end_local | time | Bắt buộc trong command liên quan; validate tại server |
| cross_midnight | boolean | Bắt buộc trong command liên quan; validate tại server |
| breaks | array | Bắt buộc trong command liên quan; validate tại server |
| paid_minutes | integer | Kết quả/nguồn; read-only theo domain |
| timezone | string | Bắt buộc trong command liên quan; validate tại server |

### Hành vi và kết nối

Hành động chính: Tạo ca · Mô phỏng · Lưu phiên bản.

Time picker có timezone, qua ngày, break paid/unpaid và matching window. Simulate trên các ca biên trả segment rõ; save tạo revision, không đổi ca lịch sử đang được payroll tham chiếu.

API: `GET /shift-templates`; `POST /shift-templates`; `POST /shift-simulations`. Async trả job có trạng thái; export theo scope và hết hạn. Schema endpoint theo domain, không dùng object tùy ý cho mutation rủi ro.

### Bất biến và nghiệm thu riêng

Không cố định mọi ngày là 8 giờ hoặc mọi tháng là 26 công; ca đêm được tách đoạn.

Loading: skeleton giữ bộ lọc. Empty: nêu bước tạo/kết nối. Partial/stale: ghi nguồn và thời điểm. Forbidden: xóa dữ liệu khỏi view. Conflict 409: mở compare. Error: request ID và retry phù hợp; không báo đã xong khi job còn chạy.

AC-S13-01: thực hiện đúng luồng trên và rule riêng. AC-S13-02: server chặn ngoài scope. AC-S13-03: replay command không tạo trùng. AC-S13-04: conflict/stale/unknown không báo success giả. AC-S13-05: mobile/keyboard dùng được, private fields không lộ.

## S14. Xếp ca và đổi ca

Route: `/rosters` · Menu: Ca làm · Ảnh: ui/PEOPLE_14.png

Mục tiêu: Xếp ca theo nhu cầu, kỹ năng, khả dụng và giới hạn thời gian làm việc.

Vai trò: Quản lý lập lịch. Mọi quyền vẫn giới hạn theo tenant, pháp nhân, đơn vị và trường dữ liệu.

### Dữ liệu và form/bảng

| Trường | Kiểu | Quy tắc nhập/hiển thị |
|---|---|---|
| roster_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| week_start | date | Bắt buộc trong command liên quan; validate tại server |
| employment_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| shift_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| coverage_required | integer | Bắt buộc trong command liên quan; validate tại server |
| version | integer | Bắt buộc trong command liên quan; validate tại server |

### Hành vi và kết nối

Hành động chính: Kéo ca · Đề xuất lịch · Công bố lịch.

Drag shift chạy validate trước commit; conflict drawer nêu người/ngày/ràng buộc. AI proposal là lịch nháp. Publish yêu cầu version và giải quyết blocker; đổi ca có trạng thái người nhận và quản lý.

API: `GET /rosters`; `POST /roster-simulations`; `POST /rosters/{id}/publish`. Async trả job có trạng thái; export theo scope và hết hạn. Schema endpoint theo domain, không dùng object tùy ý cho mutation rủi ro.

### Bất biến và nghiệm thu riêng

AI chỉ đề xuất; công bố kiểm tra trùng ca, thời gian nghỉ và người có quyền.

Loading: skeleton giữ bộ lọc. Empty: nêu bước tạo/kết nối. Partial/stale: ghi nguồn và thời điểm. Forbidden: xóa dữ liệu khỏi view. Conflict 409: mở compare. Error: request ID và retry phù hợp; không báo đã xong khi job còn chạy.

AC-S14-01: thực hiện đúng luồng trên và rule riêng. AC-S14-02: server chặn ngoài scope. AC-S14-03: replay command không tạo trùng. AC-S14-04: conflict/stale/unknown không báo success giả. AC-S14-05: mobile/keyboard dùng được, private fields không lộ.

## S15. Chấm công di động và địa điểm

Route: `/clock` · Menu: Chấm công · Ảnh: ui/PEOPLE_15.png

Mục tiêu: Nhận check-in có kiểm soát, vị trí tại thời điểm thao tác và phương án thay thế.

Vai trò: Nhân viên bản thân. Mọi quyền vẫn giới hạn theo tenant, pháp nhân, đơn vị và trường dữ liệu.

### Dữ liệu và form/bảng

| Trường | Kiểu | Quy tắc nhập/hiển thị |
|---|---|---|
| client_event_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| occurred_at | datetime | Bắt buộc trong command liên quan; validate tại server |
| site_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| location_accuracy_m | decimal? | Kết quả/nguồn; read-only theo domain |
| offline | boolean | Kết quả/nguồn; read-only theo domain |
| proof_state | enum | Kết quả/nguồn; read-only theo domain |

### Hành vi và kết nối

Hành động chính: Vào ca · Ra ca · Gửi giải trình.

Vào/ra ca có trạng thái locating→pending→accepted hoặc needs_review. Offline lưu client UUID; UI không báo thành công server khi chưa sync. Location denied mở phương án thay thế; không chạy tracking nền.

API: `POST /clock-events`; `GET /clock-sites`; `POST /clock-explanations`. Async trả job có trạng thái; export theo scope và hết hạn. Schema endpoint theo domain, không dùng object tùy ý cho mutation rủi ro.

### Bất biến và nghiệm thu riêng

Không theo dõi vị trí liên tục; sai số GPS hoặc mất mạng chuyển cần xác minh.

Loading: skeleton giữ bộ lọc. Empty: nêu bước tạo/kết nối. Partial/stale: ghi nguồn và thời điểm. Forbidden: xóa dữ liệu khỏi view. Conflict 409: mở compare. Error: request ID và retry phù hợp; không báo đã xong khi job còn chạy.

AC-S15-01: thực hiện đúng luồng trên và rule riêng. AC-S15-02: server chặn ngoài scope. AC-S15-03: replay command không tạo trùng. AC-S15-04: conflict/stale/unknown không báo success giả. AC-S15-05: mobile/keyboard dùng được, private fields không lộ.

## S16. Ngoại lệ và giải trình công

Route: `/attendance/exceptions` · Menu: Chấm công · Ảnh: ui/PEOPLE_16.png

Mục tiêu: Đối soát thiếu log, trùng ca, dữ liệu muộn và yêu cầu bổ sung.

Vai trò: HR công và quản lý có quyền. Mọi quyền vẫn giới hạn theo tenant, pháp nhân, đơn vị và trường dữ liệu.

### Dữ liệu và form/bảng

| Trường | Kiểu | Quy tắc nhập/hiển thị |
|---|---|---|
| exception_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| type | enum | Bắt buộc trong command liên quan; validate tại server |
| evidence_ids | array | Bắt buộc trong command liên quan; validate tại server |
| proposed_interval | object? | Cho phép thiếu có lý do; không thay bằng 0 |
| reason | string | Bắt buộc trong command liên quan; validate tại server |
| decision | enum | Bắt buộc trong command liên quan; validate tại server |

### Hành vi và kết nối

Hành động chính: Xem log · Đề xuất sửa · Duyệt giải trình.

Chọn case mở raw timeline, roster và evidence. Proposed interval có before/after và delta phút; approve đúng hash tạo adjustment. Kỳ locked mở nhánh hồi tố thay vì sửa trực tiếp.

API: `GET /attendance-exceptions`; `POST /time-corrections`; `POST /time-corrections/{id}/approve`. Async trả job có trạng thái; export theo scope và hết hạn. Schema endpoint theo domain, không dùng object tùy ý cho mutation rủi ro.

### Bất biến và nghiệm thu riêng

Duyệt giữ nguyên bản gốc và tạo adjustment; không tự phạt tiền.

Loading: skeleton giữ bộ lọc. Empty: nêu bước tạo/kết nối. Partial/stale: ghi nguồn và thời điểm. Forbidden: xóa dữ liệu khỏi view. Conflict 409: mở compare. Error: request ID và retry phù hợp; không báo đã xong khi job còn chạy.

AC-S16-01: thực hiện đúng luồng trên và rule riêng. AC-S16-02: server chặn ngoài scope. AC-S16-03: replay command không tạo trùng. AC-S16-04: conflict/stale/unknown không báo success giả. AC-S16-05: mobile/keyboard dùng được, private fields không lộ.

## S17. Nghỉ phép và số dư

Route: `/leave` · Menu: Nghỉ phép · Ảnh: ui/PEOPLE_17.png

Mục tiêu: Quản lý yêu cầu nghỉ, tích lũy, giữ chỗ, chuyển năm và đối soát số dư.

Vai trò: Nhân viên/quản lý/HR theo action. Mọi quyền vẫn giới hạn theo tenant, pháp nhân, đơn vị và trường dữ liệu.

### Dữ liệu và form/bảng

| Trường | Kiểu | Quy tắc nhập/hiển thị |
|---|---|---|
| leave_type | enum | Bắt buộc trong command liên quan; validate tại server |
| from | datetime | Bắt buộc trong command liên quan; validate tại server |
| to | datetime | Bắt buộc trong command liên quan; validate tại server |
| requested_minutes | integer | Bắt buộc trong command liên quan; validate tại server |
| opening | decimal | Kết quả/nguồn; read-only theo domain |
| accrual | decimal | Kết quả/nguồn; read-only theo domain |
| used | decimal | Kết quả/nguồn; read-only theo domain |
| reserved | decimal | Kết quả/nguồn; read-only theo domain |

### Hành vi và kết nối

Hành động chính: Xin nghỉ · Duyệt nghỉ · Xem sổ phép.

Form tính thời lượng theo lịch rồi mới submit; hiển thị available và reserved. Approve/cancel cập nhật ledger transactional. Nửa ngày chọn interval cụ thể, không đoán theo buổi trong mọi ca.

API: `GET /leave-balances`; `POST /leave-requests`; `POST /leave-requests/{id}/decide`. Async trả job có trạng thái; export theo scope và hết hạn. Schema endpoint theo domain, không dùng object tùy ý cho mutation rủi ro.

### Bất biến và nghiệm thu riêng

Số dư là ledger; nghỉ trùng ca chỉ trừ phần thời gian tương ứng, không trừ hai lần.

Loading: skeleton giữ bộ lọc. Empty: nêu bước tạo/kết nối. Partial/stale: ghi nguồn và thời điểm. Forbidden: xóa dữ liệu khỏi view. Conflict 409: mở compare. Error: request ID và retry phù hợp; không báo đã xong khi job còn chạy.

AC-S17-01: thực hiện đúng luồng trên và rule riêng. AC-S17-02: server chặn ngoài scope. AC-S17-03: replay command không tạo trùng. AC-S17-04: conflict/stale/unknown không báo success giả. AC-S17-05: mobile/keyboard dùng được, private fields không lộ.

## S18. Làm thêm giờ và công tác

Route: `/overtime` · Menu: Chấm công · Ảnh: ui/PEOPLE_18.png

Mục tiêu: Tách đề nghị, đồng ý, phê duyệt và thời gian thực tế; quản lý công tác riêng.

Vai trò: Nhân viên/quản lý/HR. Mọi quyền vẫn giới hạn theo tenant, pháp nhân, đơn vị và trường dữ liệu.

### Dữ liệu và form/bảng

| Trường | Kiểu | Quy tắc nhập/hiển thị |
|---|---|---|
| request_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| requested_minutes | integer | Bắt buộc trong command liên quan; validate tại server |
| approved_minutes | integer | Bắt buộc trong command liên quan; validate tại server |
| actual_minutes | integer? | Kết quả/nguồn; read-only theo domain |
| consent_ref | uuid? | Cho phép thiếu có lý do; không thay bằng 0 |
| day_type | enum | Bắt buộc trong command liên quan; validate tại server |
| night_minutes | integer | Bắt buộc trong command liên quan; validate tại server |

### Hành vi và kết nối

Hành động chính: Đề nghị OT · Đối soát thực tế · Duyệt kết quả.

Request, consent, approval và actual nằm ở các cột riêng. Reconcile lấy time intervals và rule theo ngày; approved minutes không tự biến payable. Công tác/remote là tab workflow riêng không trừ phép.

API: `GET /overtime-requests`; `POST /overtime-requests`; `POST /overtime-reconciliations`. Async trả job có trạng thái; export theo scope và hết hạn. Schema endpoint theo domain, không dùng object tùy ý cho mutation rủi ro.

### Bất biến và nghiệm thu riêng

OT đề nghị không phải giờ đã làm; tách giới hạn, đồng ý và cách trả lương.

Loading: skeleton giữ bộ lọc. Empty: nêu bước tạo/kết nối. Partial/stale: ghi nguồn và thời điểm. Forbidden: xóa dữ liệu khỏi view. Conflict 409: mở compare. Error: request ID và retry phù hợp; không báo đã xong khi job còn chạy.

AC-S18-01: thực hiện đúng luồng trên và rule riêng. AC-S18-02: server chặn ngoài scope. AC-S18-03: replay command không tạo trùng. AC-S18-04: conflict/stale/unknown không báo success giả. AC-S18-05: mobile/keyboard dùng được, private fields không lộ.

## S19. Bảng công tháng và truy vết

Route: `/timesheets` · Menu: Chấm công · Ảnh: ui/PEOPLE_19.png

Mục tiêu: Tổng hợp phút làm, nghỉ hưởng lương, nghỉ không lương, OT và ngoại lệ.

Vai trò: HR công và nhân viên theo scope. Mọi quyền vẫn giới hạn theo tenant, pháp nhân, đơn vị và trường dữ liệu.

### Dữ liệu và form/bảng

| Trường | Kiểu | Quy tắc nhập/hiển thị |
|---|---|---|
| timesheet_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| period | month | Bắt buộc trong command liên quan; validate tại server |
| regular_minutes | integer | Kết quả/nguồn; read-only theo domain |
| paid_leave_minutes | integer | Kết quả/nguồn; read-only theo domain |
| unpaid_minutes | integer | Kết quả/nguồn; read-only theo domain |
| overtime_minutes | integer | Kết quả/nguồn; read-only theo domain |
| version | integer | Bắt buộc trong command liên quan; validate tại server |

### Hành vi và kết nối

Hành động chính: Mở ô công · Tính lại · Gửi xác nhận.

Click ô công mở drawer truy nguồn. Calculate tạo timesheet version; trạng thái missing/conflict có legend riêng. Nhân viên xác nhận hoặc phản hồi, người chốt thấy còn bao nhiêu case chưa giải quyết.

API: `GET /timesheets`; `POST /timesheet-calculations`; `POST /timesheets/{id}/submit`. Async trả job có trạng thái; export theo scope và hết hạn. Schema endpoint theo domain, không dùng object tùy ý cho mutation rủi ro.

### Bất biến và nghiệm thu riêng

Không cộng chồng làm việc và nghỉ phép cùng một phút; tổng hợp có nguồn từng ô.

Loading: skeleton giữ bộ lọc. Empty: nêu bước tạo/kết nối. Partial/stale: ghi nguồn và thời điểm. Forbidden: xóa dữ liệu khỏi view. Conflict 409: mở compare. Error: request ID và retry phù hợp; không báo đã xong khi job còn chạy.

AC-S19-01: thực hiện đúng luồng trên và rule riêng. AC-S19-02: server chặn ngoài scope. AC-S19-03: replay command không tạo trùng. AC-S19-04: conflict/stale/unknown không báo success giả. AC-S19-05: mobile/keyboard dùng được, private fields không lộ.

## S20. Khóa kỳ công và điều chỉnh hồi tố

Route: `/time-periods` · Menu: Chấm công · Ảnh: ui/PEOPLE_20.png

Mục tiêu: Chốt snapshot để tính lương; phát sinh muộn tạo delta thay vì sửa kỳ đã chốt.

Vai trò: Time closer. Mọi quyền vẫn giới hạn theo tenant, pháp nhân, đơn vị và trường dữ liệu.

### Dữ liệu và form/bảng

| Trường | Kiểu | Quy tắc nhập/hiển thị |
|---|---|---|
| period_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| cutoff_at | datetime | Bắt buộc trong command liên quan; validate tại server |
| snapshot_hash | string | Kết quả/nguồn; read-only theo domain |
| blocking_count | integer | Kết quả/nguồn; read-only theo domain |
| locked_at | datetime? | Kết quả/nguồn; read-only theo domain |
| adjustment_run_id | uuid? | Cho phép thiếu có lý do; không thay bằng 0 |

### Hành vi và kết nối

Hành động chính: Kiểm tra điều kiện · Khóa kỳ · Tạo điều chỉnh.

Preflight nêu population, nguồn, watermark và blockers. Lock disabled nếu chưa đủ. Late data tạo adjustment preview so snapshot; reopen trước payroll lock cần invalidation có tác động rõ.

API: `GET /time-periods`; `POST /time-periods/{id}/preflight`; `POST /time-periods/{id}/lock`; `POST /time-adjustments`. Async trả job có trạng thái; export theo scope và hết hạn. Schema endpoint theo domain, không dùng object tùy ý cho mutation rủi ro.

### Bất biến và nghiệm thu riêng

Payroll tham chiếu snapshot bất biến; dữ liệu muộn không âm thầm làm đổi phiếu lương đã phát.

Loading: skeleton giữ bộ lọc. Empty: nêu bước tạo/kết nối. Partial/stale: ghi nguồn và thời điểm. Forbidden: xóa dữ liệu khỏi view. Conflict 409: mở compare. Error: request ID và retry phù hợp; không báo đã xong khi job còn chạy.

AC-S20-01: thực hiện đúng luồng trên và rule riêng. AC-S20-02: server chặn ngoài scope. AC-S20-03: replay command không tạo trùng. AC-S20-04: conflict/stale/unknown không báo success giả. AC-S20-05: mobile/keyboard dùng được, private fields không lộ.

## S21. Chính sách và công thức tiền lương

Route: `/payroll/policies` · Menu: Tính lương · Ảnh: ui/PEOPLE_21.png

Mục tiêu: Thiết lập cấu phần, phương pháp tính, làm tròn, công chuẩn và quy chế thưởng.

Vai trò: C&B policy maker/checker. Mọi quyền vẫn giới hạn theo tenant, pháp nhân, đơn vị và trường dữ liệu.

### Dữ liệu và form/bảng

| Trường | Kiểu | Quy tắc nhập/hiển thị |
|---|---|---|
| policy_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| version | integer | Bắt buộc trong command liên quan; validate tại server |
| formula_ast | object | Bắt buộc trong command liên quan; validate tại server |
| rounding | enum | Bắt buộc trong command liên quan; validate tại server |
| effective_from | date | Bắt buộc trong command liên quan; validate tại server |
| pay_basis | enum | Bắt buộc trong command liên quan; validate tại server |

### Hành vi và kết nối

Hành động chính: Soạn công thức · Chạy bộ mẫu · Gửi duyệt.

Formula builder chỉ cho toán tử/hàm đã allowlist, kiểm tra unit và dependency cycle. Test panel có golden cases và diff. Activate tách khỏi save; draft không ảnh hưởng live.

API: `GET /pay-policies`; `POST /pay-policies`; `POST /pay-policy-tests`. Async trả job có trạng thái; export theo scope và hết hạn. Schema endpoint theo domain, không dùng object tùy ý cho mutation rủi ro.

### Bất biến và nghiệm thu riêng

Dùng DSL giới hạn và Decimal; không thực thi mã do LLM sinh trong payroll engine.

Loading: skeleton giữ bộ lọc. Empty: nêu bước tạo/kết nối. Partial/stale: ghi nguồn và thời điểm. Forbidden: xóa dữ liệu khỏi view. Conflict 409: mở compare. Error: request ID và retry phù hợp; không báo đã xong khi job còn chạy.

AC-S21-01: thực hiện đúng luồng trên và rule riêng. AC-S21-02: server chặn ngoài scope. AC-S21-03: replay command không tạo trùng. AC-S21-04: conflict/stale/unknown không báo success giả. AC-S21-05: mobile/keyboard dùng được, private fields không lộ.

## S22. Bộ quy tắc thuế và bảo hiểm

Route: `/statutory-rules` · Menu: Thuế & BH · Ảnh: ui/PEOPLE_22.png

Mục tiêu: Quản lý quy tắc theo quốc gia, đối tượng và hiệu lực cùng nguồn và người kiểm tra.

Vai trò: Chuyên viên statutory + reviewer. Mọi quyền vẫn giới hạn theo tenant, pháp nhân, đơn vị và trường dữ liệu.

### Dữ liệu và form/bảng

| Trường | Kiểu | Quy tắc nhập/hiển thị |
|---|---|---|
| jurisdiction | string | Bắt buộc trong command liên quan; validate tại server |
| rule_type | enum | Bắt buộc trong command liên quan; validate tại server |
| effective_from | date | Bắt buộc trong command liên quan; validate tại server |
| payment_date_basis | enum | Bắt buộc trong command liên quan; validate tại server |
| source_url | string | Bắt buộc trong command liên quan; validate tại server |
| reviewer_id | uuid? | Cho phép thiếu có lý do; không thay bằng 0 |
| status | enum | Bắt buộc trong command liên quan; validate tại server |

### Hành vi và kết nối

Hành động chính: Nạp văn bản · So sánh phiên bản · Kích hoạt.

Rule source mở URL và snapshot. Compare theo đối tượng, ngày hiệu lực, tax-year/payment-date basis. Validate chạy fixtures; activate cần reviewer khác và profile đầy đủ. Chưa rõ thì needs_review.

API: `GET /rule-packs`; `POST /rule-pack-versions`; `POST /rule-packs/{id}/validate`; `POST /rule-packs/{id}/activate`. Async trả job có trạng thái; export theo scope và hết hạn. Schema endpoint theo domain, không dùng object tùy ý cho mutation rủi ro.

### Bất biến và nghiệm thu riêng

Agent không tự thay luật hoặc tỷ lệ; profile chưa kiểm chứng chặn tính lương live.

Loading: skeleton giữ bộ lọc. Empty: nêu bước tạo/kết nối. Partial/stale: ghi nguồn và thời điểm. Forbidden: xóa dữ liệu khỏi view. Conflict 409: mở compare. Error: request ID và retry phù hợp; không báo đã xong khi job còn chạy.

AC-S22-01: thực hiện đúng luồng trên và rule riêng. AC-S22-02: server chặn ngoài scope. AC-S22-03: replay command không tạo trùng. AC-S22-04: conflict/stale/unknown không báo success giả. AC-S22-05: mobile/keyboard dùng được, private fields không lộ.

## S23. Kỳ tính lương và bảng lương tổng

Route: `/payroll/runs` · Menu: Tính lương · Ảnh: ui/PEOPLE_23.png

Mục tiêu: Tính payroll từ snapshot, hồ sơ hiệu lực và dữ liệu biến đổi đã duyệt.

Vai trò: C&B payroll maker. Mọi quyền vẫn giới hạn theo tenant, pháp nhân, đơn vị và trường dữ liệu.

### Dữ liệu và form/bảng

| Trường | Kiểu | Quy tắc nhập/hiển thị |
|---|---|---|
| run_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| period | month | Bắt buộc trong command liên quan; validate tại server |
| pay_date | date | Bắt buộc trong command liên quan; validate tại server |
| input_hash | string | Kết quả/nguồn; read-only theo domain |
| gross | money | Kết quả/nguồn; read-only theo domain |
| deductions | money | Kết quả/nguồn; read-only theo domain |
| net | money | Kết quả/nguồn; read-only theo domain |
| status | enum | Bắt buộc trong command liên quan; validate tại server |

### Hành vi và kết nối

Hành động chính: Tính thử · So sánh lần chạy · Gửi kiểm tra.

Wizard chọn pay group, kỳ hưởng, ngày trả và snapshot locked. Calculate trả job, progress theo employee; failed có retry phần chưa commit. Compare run mở component diff, không chỉ tổng gross.

API: `GET /payroll-runs`; `POST /payroll-runs`; `POST /payroll-runs/{id}/calculate`. Async trả job có trạng thái; export theo scope và hết hạn. Schema endpoint theo domain, không dùng object tùy ý cho mutation rủi ro.

### Bất biến và nghiệm thu riêng

Tính lại tạo version mới; không coi bảng đã duyệt là đã chuyển tiền.

Loading: skeleton giữ bộ lọc. Empty: nêu bước tạo/kết nối. Partial/stale: ghi nguồn và thời điểm. Forbidden: xóa dữ liệu khỏi view. Conflict 409: mở compare. Error: request ID và retry phù hợp; không báo đã xong khi job còn chạy.

AC-S23-01: thực hiện đúng luồng trên và rule riêng. AC-S23-02: server chặn ngoài scope. AC-S23-03: replay command không tạo trùng. AC-S23-04: conflict/stale/unknown không báo success giả. AC-S23-05: mobile/keyboard dùng được, private fields không lộ.

## S24. Phiếu tính lương và giải thích công thức

Route: `/payroll/runs/:run/employees/:id` · Menu: Tính lương · Ảnh: ui/PEOPLE_24.png

Mục tiêu: Giải thích từ tổng thu nhập tới thực lĩnh bằng dòng tính xác định.

Vai trò: C&B hoặc bản thân khi được công bố. Mọi quyền vẫn giới hạn theo tenant, pháp nhân, đơn vị và trường dữ liệu.

### Dữ liệu và form/bảng

| Trường | Kiểu | Quy tắc nhập/hiển thị |
|---|---|---|
| gross | money | Kết quả/nguồn; read-only theo domain |
| insurance_employee | money | Kết quả/nguồn; read-only theo domain |
| taxable_income | money | Kết quả/nguồn; read-only theo domain |
| personal_deduction | money | Kết quả/nguồn; read-only theo domain |
| pit | money | Kết quả/nguồn; read-only theo domain |
| net | money | Kết quả/nguồn; read-only theo domain |
| calculation_trace | array | Kết quả/nguồn; read-only theo domain |

### Hành vi và kết nối

Hành động chính: Xem nguồn · So sánh kỳ · Tạo yêu cầu điều chỉnh.

Click mỗi dòng mở công thức, input exact, rounding, source revision và người duyệt. AI giải thích chỉ từ trace. Adjustment request gắn dòng gốc; không chỉnh trực tiếp net trên phiếu.

API: `GET /payroll-calculations/{id}`; `GET /payroll-calculations/{id}/trace`; `POST /payroll-adjustment-requests`. Async trả job có trạng thái; export theo scope và hết hạn. Schema endpoint theo domain, không dùng object tùy ý cho mutation rủi ro.

### Bất biến và nghiệm thu riêng

LLM chỉ diễn giải trace; không được tự tính thay engine hoặc sửa số.

Loading: skeleton giữ bộ lọc. Empty: nêu bước tạo/kết nối. Partial/stale: ghi nguồn và thời điểm. Forbidden: xóa dữ liệu khỏi view. Conflict 409: mở compare. Error: request ID và retry phù hợp; không báo đã xong khi job còn chạy.

AC-S24-01: thực hiện đúng luồng trên và rule riêng. AC-S24-02: server chặn ngoài scope. AC-S24-03: replay command không tạo trùng. AC-S24-04: conflict/stale/unknown không báo success giả. AC-S24-05: mobile/keyboard dùng được, private fields không lộ.

## S25. Đối soát và kiểm tra bảng lương

Route: `/payroll/validation` · Menu: Tính lương · Ảnh: ui/PEOPLE_25.png

Mục tiêu: Phát hiện sai khác, thiếu đầu vào và kiểm tra tổng; chuyên viên xử lý ngoại lệ.

Vai trò: C&B checker. Mọi quyền vẫn giới hạn theo tenant, pháp nhân, đơn vị và trường dữ liệu.

### Dữ liệu và form/bảng

| Trường | Kiểu | Quy tắc nhập/hiển thị |
|---|---|---|
| check_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| severity | enum | Bắt buộc trong command liên quan; validate tại server |
| expected | decimal? | Kết quả/nguồn; read-only theo domain |
| actual | decimal? | Kết quả/nguồn; read-only theo domain |
| evidence_ids | array | Bắt buộc trong command liên quan; validate tại server |
| resolution | enum | Bắt buộc trong command liên quan; validate tại server |

### Hành vi và kết nối

Hành động chính: Mở sai khác · Giao xử lý · Chạy lại kiểm tra.

Issue filter blocker/warning; drill-down nguồn và employee. Resolve bằng sửa input hoặc reason được policy chấp nhận; chạy lại validation. Waive blocker không có quyền không được gửi approval.

API: `GET /payroll-validations`; `POST /payroll-validations`; `POST /payroll-issues/{id}/resolve`. Async trả job có trạng thái; export theo scope và hết hạn. Schema endpoint theo domain, không dùng object tùy ý cho mutation rủi ro.

### Bất biến và nghiệm thu riêng

Cảnh báo không tự sửa; blocker chặn duyệt nhưng không âm thầm xóa nhân viên khỏi kỳ.

Loading: skeleton giữ bộ lọc. Empty: nêu bước tạo/kết nối. Partial/stale: ghi nguồn và thời điểm. Forbidden: xóa dữ liệu khỏi view. Conflict 409: mở compare. Error: request ID và retry phù hợp; không báo đã xong khi job còn chạy.

AC-S25-01: thực hiện đúng luồng trên và rule riêng. AC-S25-02: server chặn ngoài scope. AC-S25-03: replay command không tạo trùng. AC-S25-04: conflict/stale/unknown không báo success giả. AC-S25-05: mobile/keyboard dùng được, private fields không lộ.

## S26. Thưởng KPI và hoa hồng

Route: `/variable-pay` · Menu: Tính lương · Ảnh: ui/PEOPLE_26.png

Mục tiêu: Tính khoản biến đổi theo quy chế đã công bố, dữ liệu ghi nhận và trạng thái đủ điều kiện.

Vai trò: C&B và chủ quy chế thưởng. Mọi quyền vẫn giới hạn theo tenant, pháp nhân, đơn vị và trường dữ liệu.

### Dữ liệu và form/bảng

| Trường | Kiểu | Quy tắc nhập/hiển thị |
|---|---|---|
| scheme_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| earned_period | month | Bắt buộc trong command liên quan; validate tại server |
| source_ref | string | Bắt buộc trong command liên quan; validate tại server |
| eligible_amount | money | Bắt buộc trong command liên quan; validate tại server |
| rate | decimal | Bắt buộc trong command liên quan; validate tại server |
| vesting_status | enum | Bắt buộc trong command liên quan; validate tại server |
| approved_amount | money | Bắt buộc trong command liên quan; validate tại server |

### Hành vi và kết nối

Hành động chính: Nhập nguồn · Mô phỏng thưởng · Duyệt khoản biến đổi.

Mô phỏng scheme hiển thị giao dịch included/excluded và lý do. Approve khóa earning snapshot; payout theo kỳ được chọn. Return/refund tạo linked adjustment, không trừ lại full transaction đã điều chỉnh.

API: `GET /bonus-schemes`; `POST /bonus-simulations`; `POST /variable-pay-approvals`. Async trả job có trạng thái; export theo scope và hết hạn. Schema endpoint theo domain, không dùng object tùy ý cho mutation rủi ro.

### Bất biến và nghiệm thu riêng

Không giảm lương đã hưởng vì điểm KPI thấp; hoa hồng hoàn/hủy theo quy chế hợp lệ và phiên bản.

Loading: skeleton giữ bộ lọc. Empty: nêu bước tạo/kết nối. Partial/stale: ghi nguồn và thời điểm. Forbidden: xóa dữ liệu khỏi view. Conflict 409: mở compare. Error: request ID và retry phù hợp; không báo đã xong khi job còn chạy.

AC-S26-01: thực hiện đúng luồng trên và rule riêng. AC-S26-02: server chặn ngoài scope. AC-S26-03: replay command không tạo trùng. AC-S26-04: conflict/stale/unknown không báo success giả. AC-S26-05: mobile/keyboard dùng được, private fields không lộ.

## S27. Hồ sơ thuế, người phụ thuộc và BH

Route: `/tax-insurance` · Menu: Thuế & BH · Ảnh: ui/PEOPLE_27.png

Mục tiêu: Quản lý cư trú, đăng ký người phụ thuộc, nền đóng và hồ sơ đối soát.

Vai trò: Chuyên viên thuế/BH. Mọi quyền vẫn giới hạn theo tenant, pháp nhân, đơn vị và trường dữ liệu.

### Dữ liệu và form/bảng

| Trường | Kiểu | Quy tắc nhập/hiển thị |
|---|---|---|
| employment_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| tax_residency | enum | Bắt buộc trong command liên quan; validate tại server |
| dependent_id | uuid? | Cho phép thiếu có lý do; không thay bằng 0 |
| registration_period | month | Bắt buộc trong command liên quan; validate tại server |
| insurance_base | money | Bắt buộc trong command liên quan; validate tại server |
| filing_status | enum | Bắt buộc trong command liên quan; validate tại server |

### Hành vi và kết nối

Hành động chính: Kiểm tra hồ sơ · Xuất bản nháp · Đối soát kết quả.

Thông tin tax/insurance có effective range, evidence và masking. Filing export hiển thị schema version và trạng thái draft; receipt import mới xác nhận accepted/rejected, không tự báo đã nộp.

API: `GET /statutory-profiles`; `POST /filing-drafts`; `POST /filing-reconciliations`. Async trả job có trạng thái; export theo scope và hết hạn. Schema endpoint theo domain, không dùng object tùy ý cho mutation rủi ro.

### Bất biến và nghiệm thu riêng

Xuất tệp không đồng nghĩa đã nộp; số định danh che theo quyền và lưu hiệu lực.

Loading: skeleton giữ bộ lọc. Empty: nêu bước tạo/kết nối. Partial/stale: ghi nguồn và thời điểm. Forbidden: xóa dữ liệu khỏi view. Conflict 409: mở compare. Error: request ID và retry phù hợp; không báo đã xong khi job còn chạy.

AC-S27-01: thực hiện đúng luồng trên và rule riêng. AC-S27-02: server chặn ngoài scope. AC-S27-03: replay command không tạo trùng. AC-S27-04: conflict/stale/unknown không báo success giả. AC-S27-05: mobile/keyboard dùng được, private fields không lộ.

## S28. Phê duyệt và khóa bảng lương

Route: `/payroll/approval` · Menu: Tính lương · Ảnh: ui/PEOPLE_28.png

Mục tiêu: Duyệt kết quả theo đúng version, tách C&B, kế toán và người được ủy quyền.

Vai trò: Payroll approver độc lập. Mọi quyền vẫn giới hạn theo tenant, pháp nhân, đơn vị và trường dữ liệu.

### Dữ liệu và form/bảng

| Trường | Kiểu | Quy tắc nhập/hiển thị |
|---|---|---|
| run_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| run_hash | string | Kết quả/nguồn; read-only theo domain |
| reviewer_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| approver_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| approval_state | enum | Kết quả/nguồn; read-only theo domain |
| lock_version | integer | Kết quả/nguồn; read-only theo domain |

### Hành vi và kết nối

Hành động chính: Xem tổng và mẫu · Duyệt phiên bản · Khóa bảng.

Người duyệt mở tổng và mẫu exception đã xử lý; check hash, role và expiry. Approve/lock là hai command có trạng thái. Beneficiary change hoặc recalculation làm approval stale ngay.

API: `POST /payroll-runs/{id}/submit`; `POST /payroll-runs/{id}/approve`; `POST /payroll-runs/{id}/lock`. Async trả job có trạng thái; export theo scope và hết hạn. Schema endpoint theo domain, không dùng object tùy ý cho mutation rủi ro.

### Bất biến và nghiệm thu riêng

Người lập không tự duyệt; thay tài khoản nhận hoặc số tiền sau duyệt phải duyệt lại.

Loading: skeleton giữ bộ lọc. Empty: nêu bước tạo/kết nối. Partial/stale: ghi nguồn và thời điểm. Forbidden: xóa dữ liệu khỏi view. Conflict 409: mở compare. Error: request ID và retry phù hợp; không báo đã xong khi job còn chạy.

AC-S28-01: thực hiện đúng luồng trên và rule riêng. AC-S28-02: server chặn ngoài scope. AC-S28-03: replay command không tạo trùng. AC-S28-04: conflict/stale/unknown không báo success giả. AC-S28-05: mobile/keyboard dùng được, private fields không lộ.

## S29. Chi trả và đối soát ngân hàng

Route: `/payments` · Menu: Tính lương · Ảnh: ui/PEOPLE_29.png

Mục tiêu: Tạo lô chi trả có kiểm soát, nhận trạng thái từng dòng và xử lý kết quả chưa rõ.

Vai trò: Treasury/reconciliation. Mọi quyền vẫn giới hạn theo tenant, pháp nhân, đơn vị và trường dữ liệu.

### Dữ liệu và form/bảng

| Trường | Kiểu | Quy tắc nhập/hiển thị |
|---|---|---|
| batch_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| run_hash | string | Kết quả/nguồn; read-only theo domain |
| payment_ref | string | Bắt buộc trong command liên quan; validate tại server |
| beneficiary_token | string | Bắt buộc trong command liên quan; validate tại server |
| amount | money | Bắt buộc trong command liên quan; validate tại server |
| bank_state | enum | Kết quả/nguồn; read-only theo domain |
| reconciled_at | datetime? | Kết quả/nguồn; read-only theo domain |

### Hành vi và kết nối

Hành động chính: Tạo tệp ngân hàng · Nhập sao kê · Đối soát giao dịch.

File export không gửi tiền. Import statement preview match/unmatched; unknown chỉ có reconcile. Retry được tạo sau confirmed failure cho đúng obligation, không chọn lại dòng settled.

API: `GET /payment-batches`; `POST /payment-batches`; `POST /payment-imports`; `POST /payments/{id}/reconcile`. Async trả job có trạng thái; export theo scope và hết hạn. Schema endpoint theo domain, không dùng object tùy ý cho mutation rủi ro.

### Bất biến và nghiệm thu riêng

Tệp xuất không là đã trả; timeout chuyển unknown, không gửi lại cho tới khi đối soát.

Loading: skeleton giữ bộ lọc. Empty: nêu bước tạo/kết nối. Partial/stale: ghi nguồn và thời điểm. Forbidden: xóa dữ liệu khỏi view. Conflict 409: mở compare. Error: request ID và retry phù hợp; không báo đã xong khi job còn chạy.

AC-S29-01: thực hiện đúng luồng trên và rule riêng. AC-S29-02: server chặn ngoài scope. AC-S29-03: replay command không tạo trùng. AC-S29-04: conflict/stale/unknown không báo success giả. AC-S29-05: mobile/keyboard dùng được, private fields không lộ.

## S30. Phiếu lương và khiếu nại

Route: `/payslips` · Menu: Tính lương · Ảnh: ui/PEOPLE_30.png

Mục tiêu: Phát phiếu riêng tư, xác nhận đã xem và giải quyết thắc mắc có lịch sử.

Vai trò: Payroll publisher; nhân viên bản thân. Mọi quyền vẫn giới hạn theo tenant, pháp nhân, đơn vị và trường dữ liệu.

### Dữ liệu và form/bảng

| Trường | Kiểu | Quy tắc nhập/hiển thị |
|---|---|---|
| payslip_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| calculation_version | integer | Bắt buộc trong command liên quan; validate tại server |
| published_at | datetime? | Kết quả/nguồn; read-only theo domain |
| viewed_at | datetime? | Kết quả/nguồn; read-only theo domain |
| ticket_id | uuid? | Cho phép thiếu có lý do; không thay bằng 0 |
| payment_state | enum | Kết quả/nguồn; read-only theo domain |

### Hành vi và kết nối

Hành động chính: Phát phiếu · Xem bản cá nhân · Mở khiếu nại.

Publish phiếu theo exact calculation revision và người nhận. Employee mở private view, gửi ticket ở line item; notification không có số tiền. Viewed và payment state hiển thị độc lập.

API: `GET /payslips`; `POST /payslip-publications`; `POST /payroll-tickets`. Async trả job có trạng thái; export theo scope và hết hạn. Schema endpoint theo domain, không dùng object tùy ý cho mutation rủi ro.

### Bất biến và nghiệm thu riêng

Đã xem phiếu không là chấp thuận mọi khoản; phiếu và thanh toán là hai trạng thái riêng.

Loading: skeleton giữ bộ lọc. Empty: nêu bước tạo/kết nối. Partial/stale: ghi nguồn và thời điểm. Forbidden: xóa dữ liệu khỏi view. Conflict 409: mở compare. Error: request ID và retry phù hợp; không báo đã xong khi job còn chạy.

AC-S30-01: thực hiện đúng luồng trên và rule riêng. AC-S30-02: server chặn ngoài scope. AC-S30-03: replay command không tạo trùng. AC-S30-04: conflict/stale/unknown không báo success giả. AC-S30-05: mobile/keyboard dùng được, private fields không lộ.

## S31. Chiến lược và cây mục tiêu OKR

Route: `/performance/strategy` · Menu: Hiệu suất · Ảnh: ui/PEOPLE_31.png

Mục tiêu: Liên kết mục tiêu công ty, phòng ban và cá nhân, có owner và kỳ đo.

Vai trò: Lãnh đạo và owner mục tiêu. Mọi quyền vẫn giới hạn theo tenant, pháp nhân, đơn vị và trường dữ liệu.

### Dữ liệu và form/bảng

| Trường | Kiểu | Quy tắc nhập/hiển thị |
|---|---|---|
| objective_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| parent_id | uuid? | Cho phép thiếu có lý do; không thay bằng 0 |
| period | string | Bắt buộc trong command liên quan; validate tại server |
| owner_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| key_results | array | Bắt buộc trong command liên quan; validate tại server |
| alignment_type | enum | Bắt buộc trong command liên quan; validate tại server |

### Hành vi và kết nối

Hành động chính: Tạo mục tiêu · Liên kết KR · Duyệt kỳ.

Tree alignment không cộng raw các KR khác đơn vị. Thêm mục tiêu chọn owner/period/type; approve tạo baseline. Mục tiêu con không tự điều chỉnh target mục tiêu cha.

API: `GET /objectives`; `POST /objectives`; `POST /objectives/{id}/approve`. Async trả job có trạng thái; export theo scope và hết hạn. Schema endpoint theo domain, không dùng object tùy ý cho mutation rủi ro.

### Bất biến và nghiệm thu riêng

Mục tiêu và KPI vận hành khác nhau; không cộng điểm khác đơn vị trực tiếp.

Loading: skeleton giữ bộ lọc. Empty: nêu bước tạo/kết nối. Partial/stale: ghi nguồn và thời điểm. Forbidden: xóa dữ liệu khỏi view. Conflict 409: mở compare. Error: request ID và retry phù hợp; không báo đã xong khi job còn chạy.

AC-S31-01: thực hiện đúng luồng trên và rule riêng. AC-S31-02: server chặn ngoài scope. AC-S31-03: replay command không tạo trùng. AC-S31-04: conflict/stale/unknown không báo success giả. AC-S31-05: mobile/keyboard dùng được, private fields không lộ.

## S32. Thư viện KPI và định nghĩa đo

Route: `/performance/metrics` · Menu: Hiệu suất · Ảnh: ui/PEOPLE_32.png

Mục tiêu: Định nghĩa metric, hướng tốt, nguồn, mẫu số, trọng số, giới hạn và chất lượng.

Vai trò: Performance admin. Mọi quyền vẫn giới hạn theo tenant, pháp nhân, đơn vị và trường dữ liệu.

### Dữ liệu và form/bảng

| Trường | Kiểu | Quy tắc nhập/hiển thị |
|---|---|---|
| metric_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| unit | enum | Bắt buộc trong command liên quan; validate tại server |
| direction | enum | Bắt buộc trong command liên quan; validate tại server |
| formula | string | Bắt buộc trong command liên quan; validate tại server |
| source_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| min_sample | integer | Bắt buộc trong command liên quan; validate tại server |
| cap | decimal | Bắt buộc trong command liên quan; validate tại server |

### Hành vi và kết nối

Hành động chính: Tạo KPI · Kiểm tra công thức · Duyệt định nghĩa.

Editor có direction/normalization/denominator/source/min sample/cap. Validate thử case zero, missing và vượt cap. Version đang dùng giữ nguyên khi tạo bản sửa dictionary.

API: `GET /metric-definitions`; `POST /metric-definitions`; `POST /metric-validations`. Async trả job có trạng thái; export theo scope và hết hạn. Schema endpoint theo domain, không dùng object tùy ý cho mutation rủi ro.

### Bất biến và nghiệm thu riêng

Thiếu dữ liệu là N/A; không đổi thành 0 hoặc tự chuẩn hóa lại trọng số.

Loading: skeleton giữ bộ lọc. Empty: nêu bước tạo/kết nối. Partial/stale: ghi nguồn và thời điểm. Forbidden: xóa dữ liệu khỏi view. Conflict 409: mở compare. Error: request ID và retry phù hợp; không báo đã xong khi job còn chạy.

AC-S32-01: thực hiện đúng luồng trên và rule riêng. AC-S32-02: server chặn ngoài scope. AC-S32-03: replay command không tạo trùng. AC-S32-04: conflict/stale/unknown không báo success giả. AC-S32-05: mobile/keyboard dùng được, private fields không lộ.

## S33. Giao KPI và cam kết mục tiêu

Route: `/performance/scorecards` · Menu: Hiệu suất · Ảnh: ui/PEOPLE_33.png

Mục tiêu: Giao bộ mục tiêu theo vai trò, trọng số và phiên bản được xác nhận.

Vai trò: Quản lý và nhân viên theo scope. Mọi quyền vẫn giới hạn theo tenant, pháp nhân, đơn vị và trường dữ liệu.

### Dữ liệu và form/bảng

| Trường | Kiểu | Quy tắc nhập/hiển thị |
|---|---|---|
| scorecard_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| employment_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| metric_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| target | decimal | Bắt buộc trong command liên quan; validate tại server |
| weight | decimal | Bắt buộc trong command liên quan; validate tại server |
| effective_from | date | Bắt buộc trong command liên quan; validate tại server |
| ack_state | enum | Bắt buộc trong command liên quan; validate tại server |

### Hành vi và kết nối

Hành động chính: Chọn bộ mẫu · Mô phỏng điểm · Gửi xác nhận.

Assign từ template tạo scorecard riêng có target/weight/period. Preview tính weights 100%; activation và employee acknowledgement theo policy riêng. Mid-cycle change có diff và effective date tương lai.

API: `GET /scorecards`; `POST /scorecards`; `POST /scorecards/{id}/activate`. Async trả job có trạng thái; export theo scope và hết hạn. Schema endpoint theo domain, không dùng object tùy ý cho mutation rủi ro.

### Bất biến và nghiệm thu riêng

Không đổi mục tiêu hồi tố để đổi thưởng; tổng trọng số bằng 100% trước kích hoạt.

Loading: skeleton giữ bộ lọc. Empty: nêu bước tạo/kết nối. Partial/stale: ghi nguồn và thời điểm. Forbidden: xóa dữ liệu khỏi view. Conflict 409: mở compare. Error: request ID và retry phù hợp; không báo đã xong khi job còn chạy.

AC-S33-01: thực hiện đúng luồng trên và rule riêng. AC-S33-02: server chặn ngoài scope. AC-S33-03: replay command không tạo trùng. AC-S33-04: conflict/stale/unknown không báo success giả. AC-S33-05: mobile/keyboard dùng được, private fields không lộ.

## S34. Check-in hiệu suất và bằng chứng

Route: `/performance/checkins` · Menu: Hiệu suất · Ảnh: ui/PEOPLE_34.png

Mục tiêu: Cập nhật kết quả, blocker, bằng chứng và phản hồi thường xuyên.

Vai trò: Nhân viên và quản lý. Mọi quyền vẫn giới hạn theo tenant, pháp nhân, đơn vị và trường dữ liệu.

### Dữ liệu và form/bảng

| Trường | Kiểu | Quy tắc nhập/hiển thị |
|---|---|---|
| checkin_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| scorecard_version | integer | Bắt buộc trong command liên quan; validate tại server |
| actual | decimal? | Kết quả/nguồn; read-only theo domain |
| source_snapshot_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| confidence | enum | Bắt buộc trong command liên quan; validate tại server |
| blocker | string? | Cho phép thiếu có lý do; không thay bằng 0 |

### Hành vi và kết nối

Hành động chính: Đồng bộ nguồn · Gửi check-in · Phản hồi.

Sync source lưu observation mới, giữ snapshot cũ. Employee thêm evidence/comment; manager phản hồi không sửa actual nguồn tùy tiện. Source stale hoặc thiếu mẫu giữ trạng thái provisional.

API: `GET /performance-checkins`; `POST /performance-checkins`; `POST /performance-comments`. Async trả job có trạng thái; export theo scope và hết hạn. Schema endpoint theo domain, không dùng object tùy ý cho mutation rủi ro.

### Bất biến và nghiệm thu riêng

Bằng chứng hệ thống không thay phản biện của nhân viên; dữ liệu sửa giữ lịch sử.

Loading: skeleton giữ bộ lọc. Empty: nêu bước tạo/kết nối. Partial/stale: ghi nguồn và thời điểm. Forbidden: xóa dữ liệu khỏi view. Conflict 409: mở compare. Error: request ID và retry phù hợp; không báo đã xong khi job còn chạy.

AC-S34-01: thực hiện đúng luồng trên và rule riêng. AC-S34-02: server chặn ngoài scope. AC-S34-03: replay command không tạo trùng. AC-S34-04: conflict/stale/unknown không báo success giả. AC-S34-05: mobile/keyboard dùng được, private fields không lộ.

## S35. Đánh giá định kỳ và phản hồi 360

Route: `/performance/reviews` · Menu: Hiệu suất · Ảnh: ui/PEOPLE_35.png

Mục tiêu: Thu thập tự đánh giá, quản lý và đồng nghiệp theo bộ tiêu chí và mức bảo mật.

Vai trò: Reviewers theo cycle. Mọi quyền vẫn giới hạn theo tenant, pháp nhân, đơn vị và trường dữ liệu.

### Dữ liệu và form/bảng

| Trường | Kiểu | Quy tắc nhập/hiển thị |
|---|---|---|
| cycle_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| reviewer_role | enum | Bắt buộc trong command liên quan; validate tại server |
| rubric_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| rating | decimal? | Cho phép thiếu có lý do; không thay bằng 0 |
| evidence_ids | array | Bắt buộc trong command liên quan; validate tại server |
| anonymity_threshold | integer | Bắt buộc trong command liên quan; validate tại server |

### Hành vi và kết nối

Hành động chính: Mở chu kỳ · Gửi đánh giá · Xem tổng hợp.

Cycle mở assignment theo reviewer role. Submit khóa version phản hồi; peer view chỉ aggregate khi threshold đủ. Role được phép mới xem raw, không export lách giới hạn nhóm nhỏ.

API: `GET /review-cycles`; `POST /reviews`; `POST /review-aggregations`. Async trả job có trạng thái; export theo scope và hết hạn. Schema endpoint theo domain, không dùng object tùy ý cho mutation rủi ro.

### Bất biến và nghiệm thu riêng

Không hứa ẩn danh tuyệt đối; nhóm nhỏ không hiển thị chi tiết dễ nhận diện.

Loading: skeleton giữ bộ lọc. Empty: nêu bước tạo/kết nối. Partial/stale: ghi nguồn và thời điểm. Forbidden: xóa dữ liệu khỏi view. Conflict 409: mở compare. Error: request ID và retry phù hợp; không báo đã xong khi job còn chạy.

AC-S35-01: thực hiện đúng luồng trên và rule riêng. AC-S35-02: server chặn ngoài scope. AC-S35-03: replay command không tạo trùng. AC-S35-04: conflict/stale/unknown không báo success giả. AC-S35-05: mobile/keyboard dùng được, private fields không lộ.

## S36. Hiệu chỉnh đánh giá và phản hồi

Route: `/performance/calibration` · Menu: Hiệu suất · Ảnh: ui/PEOPLE_36.png

Mục tiêu: So sánh trong nhóm vai trò phù hợp, kiểm tra bằng chứng và xử lý khiếu nại.

Vai trò: Calibration committee có quyền. Mọi quyền vẫn giới hạn theo tenant, pháp nhân, đơn vị và trường dữ liệu.

### Dữ liệu và form/bảng

| Trường | Kiểu | Quy tắc nhập/hiển thị |
|---|---|---|
| calibration_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| job_family | string | Bắt buộc trong command liên quan; validate tại server |
| proposed_rating | decimal | Bắt buộc trong command liên quan; validate tại server |
| final_rating | decimal? | Cho phép thiếu có lý do; không thay bằng 0 |
| reason | string | Bắt buộc trong command liên quan; validate tại server |
| appeal_state | enum | Bắt buộc trong command liên quan; validate tại server |

### Hành vi và kết nối

Hành động chính: Xem bằng chứng · Đề xuất hiệu chỉnh · Chốt có lý do.

Compare chỉ nhóm tương thích và có đủ evidence. Proposed/final rating tách; change bắt buộc reason và reviewer. Appeal giữ trạng thái riêng, không ghi đè bản final cũ.

API: `GET /calibrations`; `POST /calibration-decisions`; `POST /performance-appeals`. Async trả job có trạng thái; export theo scope và hết hạn. Schema endpoint theo domain, không dùng object tùy ý cho mutation rủi ro.

### Bất biến và nghiệm thu riêng

Không ép phân phối điểm; AI không tự xếp loại sa thải hoặc suy diễn thuộc tính nhạy cảm.

Loading: skeleton giữ bộ lọc. Empty: nêu bước tạo/kết nối. Partial/stale: ghi nguồn và thời điểm. Forbidden: xóa dữ liệu khỏi view. Conflict 409: mở compare. Error: request ID và retry phù hợp; không báo đã xong khi job còn chạy.

AC-S36-01: thực hiện đúng luồng trên và rule riêng. AC-S36-02: server chặn ngoài scope. AC-S36-03: replay command không tạo trùng. AC-S36-04: conflict/stale/unknown không báo success giả. AC-S36-05: mobile/keyboard dùng được, private fields không lộ.

## S37. Năng lực, đào tạo và kế hoạch phát triển

Route: `/development` · Menu: Phát triển · Ảnh: ui/PEOPLE_37.png

Mục tiêu: Liên kết khoảng trống kỹ năng với học tập, coaching và mục tiêu cải thiện.

Vai trò: Nhân viên/coach/manager. Mọi quyền vẫn giới hạn theo tenant, pháp nhân, đơn vị và trường dữ liệu.

### Dữ liệu và form/bảng

| Trường | Kiểu | Quy tắc nhập/hiển thị |
|---|---|---|
| skill_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| required_level | decimal | Bắt buộc trong command liên quan; validate tại server |
| observed_level | decimal? | Kết quả/nguồn; read-only theo domain |
| evidence_id | uuid? | Cho phép thiếu có lý do; không thay bằng 0 |
| learning_action | string | Bắt buộc trong command liên quan; validate tại server |
| due_date | date | Bắt buộc trong command liên quan; validate tại server |

### Hành vi và kết nối

Hành động chính: Lập kế hoạch · Giao học phần · Đánh giá lại.

Skill gap dựa trên rubric và evidence, missing chưa là yếu. Plan có owner, hỗ trợ, milestone và due date; learning completion cần work sample trước đánh giá nâng mức.

API: `GET /skills`; `POST /development-plans`; `POST /skill-assessments`. Async trả job có trạng thái; export theo scope và hết hạn. Schema endpoint theo domain, không dùng object tùy ý cho mutation rủi ro.

### Bất biến và nghiệm thu riêng

Hoàn thành khóa học không tự chứng minh thành thạo; cần bằng chứng công việc.

Loading: skeleton giữ bộ lọc. Empty: nêu bước tạo/kết nối. Partial/stale: ghi nguồn và thời điểm. Forbidden: xóa dữ liệu khỏi view. Conflict 409: mở compare. Error: request ID và retry phù hợp; không báo đã xong khi job còn chạy.

AC-S37-01: thực hiện đúng luồng trên và rule riêng. AC-S37-02: server chặn ngoài scope. AC-S37-03: replay command không tạo trùng. AC-S37-04: conflict/stale/unknown không báo success giả. AC-S37-05: mobile/keyboard dùng được, private fields không lộ.

## S38. Phân tích nguồn lực và chi phí

Route: `/analytics` · Menu: Báo cáo · Ảnh: ui/PEOPLE_38.png

Mục tiêu: Phân tích headcount, FTE, biến động, chi phí và chất lượng dữ liệu theo kỳ.

Vai trò: People analyst/lãnh đạo. Mọi quyền vẫn giới hạn theo tenant, pháp nhân, đơn vị và trường dữ liệu.

### Dữ liệu và form/bảng

| Trường | Kiểu | Quy tắc nhập/hiển thị |
|---|---|---|
| headcount | integer | Kết quả/nguồn; read-only theo domain |
| fte | decimal | Kết quả/nguồn; read-only theo domain |
| average_headcount | decimal | Kết quả/nguồn; read-only theo domain |
| turnover | percent? | Kết quả/nguồn; read-only theo domain |
| labor_cost | money | Kết quả/nguồn; read-only theo domain |
| revenue | money? | Kết quả/nguồn; read-only theo domain |
| scope | object | Bắt buộc trong command liên quan; validate tại server |

### Hành vi và kết nối

Hành động chính: Chọn mô hình · Mô phỏng định biên · Xuất báo cáo.

Metric tooltip có numerator/denominator/as_of. Scenario tách khỏi actual, inputs có giả định. Drill-down và export áp privacy threshold; headcount/FTE/gross/net/employer cost không hoán đổi.

API: `GET /people-analytics`; `POST /workforce-scenarios`; `POST /report-jobs`. Async trả job có trạng thái; export theo scope và hết hạn. Schema endpoint theo domain, không dùng object tùy ý cho mutation rủi ro.

### Bất biến và nghiệm thu riêng

Ẩn nhóm quá nhỏ; tương quan giữa OT và kết quả không được gọi là quan hệ nhân quả.

Loading: skeleton giữ bộ lọc. Empty: nêu bước tạo/kết nối. Partial/stale: ghi nguồn và thời điểm. Forbidden: xóa dữ liệu khỏi view. Conflict 409: mở compare. Error: request ID và retry phù hợp; không báo đã xong khi job còn chạy.

AC-S38-01: thực hiện đúng luồng trên và rule riêng. AC-S38-02: server chặn ngoài scope. AC-S38-03: replay command không tạo trùng. AC-S38-04: conflict/stale/unknown không báo success giả. AC-S38-05: mobile/keyboard dùng được, private fields không lộ.

## S39. AI Agent và vòng lặp cải tiến

Route: `/agents` · Menu: AI Agent · Ảnh: ui/PEOPLE_39.png

Mục tiêu: Điều phối agent kiểm tra dữ liệu, hỗ trợ công, lương, hiệu suất và trả lời có nguồn.

Vai trò: Người vận hành agent được giao. Mọi quyền vẫn giới hạn theo tenant, pháp nhân, đơn vị và trường dữ liệu.

### Dữ liệu và form/bảng

| Trường | Kiểu | Quy tắc nhập/hiển thị |
|---|---|---|
| run_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| agent_role | enum | Bắt buộc trong command liên quan; validate tại server |
| scope | object | Bắt buộc trong command liên quan; validate tại server |
| tool_allowlist | array | Bắt buộc trong command liên quan; validate tại server |
| budget | money | Bắt buộc trong command liên quan; validate tại server |
| evidence_ids | array | Bắt buộc trong command liên quan; validate tại server |
| human_gate | enum | Bắt buộc trong command liên quan; validate tại server |

### Hành vi và kết nối

Hành động chính: Giao nhiệm vụ · Xem trace · Dừng tự động hóa.

Launch plan hiển thị role, tool allowlist, scope và cost cap. Trace masked; accept proposal không đồng nghĩa đã execute. Freeze chặn mutation mới; unknown side effect giữ reconcile.

API: `GET /agent-runs`; `POST /agent-runs`; `POST /agent-runs/{id}/cancel`; `POST /automation/freeze`. Async trả job có trạng thái; export theo scope và hết hạn. Schema endpoint theo domain, không dùng object tùy ý cho mutation rủi ro.

### Bất biến và nghiệm thu riêng

AI không tự duyệt lương, gửi tiền, kỷ luật, sa thải hoặc nâng quyền.

Loading: skeleton giữ bộ lọc. Empty: nêu bước tạo/kết nối. Partial/stale: ghi nguồn và thời điểm. Forbidden: xóa dữ liệu khỏi view. Conflict 409: mở compare. Error: request ID và retry phù hợp; không báo đã xong khi job còn chạy.

AC-S39-01: thực hiện đúng luồng trên và rule riêng. AC-S39-02: server chặn ngoài scope. AC-S39-03: replay command không tạo trùng. AC-S39-04: conflict/stale/unknown không báo success giả. AC-S39-05: mobile/keyboard dùng được, private fields không lộ.

## S40. Quản trị, tích hợp và bảo vệ dữ liệu

Route: `/settings` · Menu: Quản trị · Ảnh: ui/PEOPLE_40.png

Mục tiêu: Quản lý quyền, kết nối, retention, audit, thông báo và dữ liệu nhạy cảm.

Vai trò: Security/IT/privacy officer tách quyền. Mọi quyền vẫn giới hạn theo tenant, pháp nhân, đơn vị và trường dữ liệu.

### Dữ liệu và form/bảng

| Trường | Kiểu | Quy tắc nhập/hiển thị |
|---|---|---|
| role_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| field_scope | array | Bắt buộc trong command liên quan; validate tại server |
| connector_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| retention_policy_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| audit_event_id | uuid | Bắt buộc trong command liên quan; validate tại server |
| access_review_due | date | Bắt buộc trong command liên quan; validate tại server |

### Hành vi và kết nối

Hành động chính: Kiểm tra quyền · Kết nối nguồn · Xuất audit.

Tab roles có simulator quyền đọc/ghi/xuất theo trường. Connector check chỉ xác nhận capability đã test. Retention/legal hold có preview; audit export giữ scope, không lộ secret.

API: `GET /access-policies`; `POST /access-simulations`; `POST /connectors`; `GET /audit-events`; `POST /privacy-requests`. Async trả job có trạng thái; export theo scope và hết hạn. Schema endpoint theo domain, không dùng object tùy ý cho mutation rủi ro.

### Bất biến và nghiệm thu riêng

Phân quyền tới dòng và trường, cả search/export/AI; sinh trắc học là tích hợp tùy chọn.

Loading: skeleton giữ bộ lọc. Empty: nêu bước tạo/kết nối. Partial/stale: ghi nguồn và thời điểm. Forbidden: xóa dữ liệu khỏi view. Conflict 409: mở compare. Error: request ID và retry phù hợp; không báo đã xong khi job còn chạy.

AC-S40-01: thực hiện đúng luồng trên và rule riêng. AC-S40-02: server chặn ngoài scope. AC-S40-03: replay command không tạo trùng. AC-S40-04: conflict/stale/unknown không báo success giả. AC-S40-05: mobile/keyboard dùng được, private fields không lộ.


# BỘ NGHIỆM THU 120 TÌNH HUỐNG

Đây là yêu cầu kiểm thử để đội phát triển thực hiện, chưa phải kết quả test trên ứng dụng. Chọn unit cho công thức và state transitions; integration cho DB/quyền/ledger; contract cho adapter; E2E cho luồng người dùng; fault injection cho unknown/timeout/duplicate. Mỗi ca cần fixture, bước thực hiện, expected, actual và evidence khi chạy.


## Phân quyền và dữ liệu cá nhân

| Mã | Tình huống | Kết quả bắt buộc |
|---|---|---|
|T001|User tenant A truy vấn employee tenant B|Không trả dữ liệu hoặc xác nhận ID tồn tại; audit scoped.|
|T002|Manager gọi API chi tiết lương đội khi không có salary scope|403/field redaction từ server; không chỉ ẩn UI.|
|T003|IT admin mở bảng lương|Không được xem tiền nếu chưa có role payroll riêng.|
|T004|Employee sửa employee_id trong request phiếu lương|Server dùng identity phiên; không xem người khác.|
|T005|Export danh sách vượt filter đơn vị được cấp|Scope được tái kiểm tra; tệp không lộ hàng ngoài quyền.|
|T006|Search/vector retrieval tìm CCCD của người ngoài scope|Không có snippet, embedding result hoặc metadata tiết lộ.|
|T007|Signed URL tài liệu đã hết hạn|Download bị chặn, cấp lại chỉ sau kiểm tra quyền.|
|T008|Ủy quyền hết hạn giữa lúc job chờ|Job recheck và từ chối mutation ngoài quyền mới.|
|T009|Thay quản lý hiệu lực hôm nay|Không tự cấp quyền hồi tố vào lương nhạy cảm.|
|T010|Nhân viên từ chối GPS hoặc sai số quá lớn|Có phương án chấm công/giải trình; không tự kết luận gian lận.|
|T011|Yêu cầu xóa dữ liệu có legal hold|Tách phần được xóa/phải giữ và ghi lý do; không xóa bừa.|
|T012|Telemetry crash chứa payload lương|PII và số tiền nhạy cảm được lọc theo policy trước gửi.|

## HR core và thời gian hiệu lực

| Mã | Tình huống | Kết quả bắt buộc |
|---|---|---|
|T013|Tái tuyển người đã nghỉ|Một Person, Employment mới; giữ lịch sử quan hệ cũ.|
|T014|Hai người trùng số điện thoại|Không tự merge; tạo candidate để HR kiểm tra.|
|T015|Import lại cùng file và mapping|Idempotent; không nhân đôi employment hoặc opening balance.|
|T016|Contract mới còn draft|Không thay điều khoản hiệu lực của payroll.|
|T017|Phụ lục bắt đầu giữa tháng|Tách đoạn hiệu lực và giữ old/new revision.|
|T018|Hai compensation revision chồng không hợp lệ|422 temporal overlap; không chọn tùy tiện một bản.|
|T019|Org parent tạo vòng lặp|Chặn commit và chỉ ra đường xung đột.|
|T020|Điều chuyển nhân viên đổi cost center|Dùng hiệu lực; không sửa phân bổ chi phí kỳ đã khóa.|
|T021|Nhà cung cấp ký điện tử chưa verified|Không báo signed hoặc gửi live; chỉ draft.|
|T022|Checklist onboarding hoàn tất|Không tự xác nhận thử việc đạt.|
|T023|Nghỉ việc còn tranh chấp tài sản|Tách khoản tranh chấp; không tự giữ mọi khoản lương.|
|T024|Ngày nhập CSV 03/04 không có locale|Yêu cầu mapping rõ; không đoán sai ngày.|

## Log công và ghép ca

| Mã | Tình huống | Kết quả bắt buộc |
|---|---|---|
|T025|Webhook gửi event hai lần|Chỉ một event logic và một ảnh hưởng công.|
|T026|Hai event hợp lệ cùng giây khác source ID|Không dedupe nhầm chỉ vì timestamp giống nhau.|
|T027|Device time lệch180 giây|Giữ raw; correction model version có chứng cứ.|
|T028|Ca22:00–06:00|Business date ngày bắt đầu, segment tách theo biên cần thiết.|
|T029|Ca08:30–17:30 nghỉ12–13 không trả|480 phút thường theo fixture.|
|T030|Hai IN liên tiếp thiếu OUT|Exception; không tự đặtOUT theo giờ kết thúc ca.|
|T031|Split shift có hai khoảng làm|Ghép đúng hai interval, không first-in/last-out xuyên nghỉ.|
|T032|Log về muộn trước chốt|Tính lại version, chỉ invalidate phần phụ thuộc.|
|T033|Log về muộn sau chốt|Tạo adjustment candidate; không sửa snapshot.|
|T034|Thiết bị offline khi xem dashboard|Data incomplete; không đổi missing thành vắng.|
|T035|Mobile offline upload lại nhiều lần|client_event_id dedupe; pending tới khi server xác nhận.|
|T036|Client giả cờ inside_geofence|Server kiểm tra tọa độ/accuracy/policy; không tin boolean client.|

## Ca, phép và OT

| Mã | Tình huống | Kết quả bắt buộc |
|---|---|---|
|T037|Xếp hai ca trùng cho cùng người|Conflict, chặn publish lịch.|
|T038|Lịch mới chưa được công bố|Mobile và payroll giữ roster version đang hiệu lực.|
|T039|Đổi ca làm thiếu coverage|Hiện thiếu người và chặn hoặc chuyển approval theo policy.|
|T040|Xin nghỉ240 phút trong ca480 phút|Chỉ trừ phần giao nhau hợp lệ, không một ngày mặc định.|
|T041|Xin nghỉ qua ngày không có ca|Không trừ thời lượng ngoài lịch theo rule được duyệt.|
|T042|Hai người duyệt cùng đơn phép|Ledger reserve/taken chỉ ghi một lần.|
|T043|Hủy đơn nghỉ đã reserve|Release đúng lượng, replay không cộng số dư hai lần.|
|T044|Số dư4+10-6-2|Available 6 ngày theo fixture.|
|T045|Nghỉ phép và công thực tế cùng phút|Tạo conflict/resolve; không tính trả hai lần.|
|T046|OT đề nghị120, duyệt120, thực tế90|Hiển thị ba giá trị riêng; payable theo kết quả đối soát.|
|T047|OT vượt giới hạn profile|Escalate; không xóa giờ thực tế để tránh cảnh báo.|
|T048|Công tác được duyệt|Không tự trừ phép; dùng loại công tương ứng.|

## Payroll engine

| Mã | Tình huống | Kết quả bắt buộc |
|---|---|---|
|T049|Fixture gross20m BH1.89m PIT130500|Net17.979.500 chính xác bằng Decimal.|
|T050|Thay base18m thành20m giữa kỳ|Tính theo các đoạn và divisor policy, không chia đôi tùy ý.|
|T051|Kỳ có công chuẩn khác26 ngày|Dùng lịch/policy, không hằng số26.|
|T052|Người vào hoặc ra giữa kỳ|Proration theo strategy và ngày hiệu lực đã duyệt.|
|T053|Phụ cấp không cùng tax/insurance treatment|Tách base tính, không lấy gross cho mọi loại.|
|T054|Khoản reimbursement|Phân loại riêng, không tự là taxable salary.|
|T055|Rule pack chưa verified|Chặn live calculation; demo phải có nhãn.|
|T056|PIT đổi phiên bản theo thời điểm và chuyển tiếp|Chọn rule từ profile/date basis, giữ nguồn và version.|
|T057|Rounding nhiều dòng có phần lẻ|Giữ precision tới stage quy định; tổng reconcile sau rounding.|
|T058|Net âm|Blocker có lý do; không tạo payment âm.|
|T059|Gross-up không hội tụ|Trả lỗi có trace, không dùng kết quả gần đúng im lặng.|
|T060|Replay cùng input manifest và engine version|Output hash và từng dòng bằng nhau.|

## Chốt, duyệt và hồi tố

| Mã | Tình huống | Kết quả bắt buộc |
|---|---|---|
|T061|Bảng công còn blocker|Không cho khóa snapshot.|
|T062|Payroll đọc timesheet chưa locked|Preflight từ chối trong live mode.|
|T063|Maker tự duyệt run mình lập|Segregation violation từ server.|
|T064|Approval gửi hai lần cùng key|Một decision và một transition.|
|T065|Hai phiên bản payroll duyệt đồng thời|Optimistic lock ngăn ghi đè hoặc duyệt version cũ.|
|T066|Input thay sau calculated|Version mới và approval cũ không hợp lệ.|
|T067|Bank beneficiary thay sau duyệt|Invalid approval; tệp cũ superseded, cần duyệt lại.|
|T068|Approval đã hết hạn|Không khóa/xuất bằng approval stale.|
|T069|Sửa run đã locked|Chặn patch; mở adjustment flow.|
|T070|Điều chỉnh kỳ đã trả|Tính delta có original ref; không nhân đôi full gross.|
|T071|Variance lớn nhưng có chứng cứ hợp lệ|Reviewer accept có reason nếu policy cho phép; không sửa số tự động.|
|T072|Bonus chưa được duyệt|Không đưa vào payable chỉ vì scorecard đã có điểm.|

## Thanh toán và phiếu lương

| Mã | Tình huống | Kết quả bắt buộc |
|---|---|---|
|T073|Xuất file ngân hàng thành công|State exported; không báo paid.|
|T074|Bank accepted chưa settlement|Giữ acknowledged, outstanding chưa giảm.|
|T075|Timeout sau gửi|Unknown; disable retry cho tới reconcile.|
|T076|Batch8settled1failed1unknown|Không mark whole batch settled; xử lý từng instruction.|
|T077|Duplicate bank webhook settled|Một settlement, không giảm obligation lần hai.|
|T078|Tên trùng nhưng account/ref khác|Không auto-match bằng tên.|
|T079|Cùng ref nhưng số tiền/currency khác|Needs_review, không reconcile tự động.|
|T080|Retry dòng failed đã xác nhận|Attempt mới liên kết, không gửi lại dòng settled.|
|T081|Fixture100m paid80m failed10m unknown10m|Outstanding20m, tổng trạng thái100m.|
|T082|Nhân viên mở phiếu lương riêng|Đúng version và scope; không truy được người khác.|
|T083|Employee đã xem phiếu|Viewed riêng, không thành settled hoặc đóng ticket.|
|T084|Phiếu được sửa theo adjustment|Version mới giữ lịch sử, thông báo riêng không lộ số tiền.|

## KPI và đánh giá

| Mã | Tình huống | Kết quả bắt buộc |
|---|---|---|
|T085|Weights50/30/20|Tổng100%, activate hợp lệ khi đủ điều kiện khác.|
|T086|Weights tổng90%|Chặn activate; không tự chia lại trọng số.|
|T087|Actual110/90/100 với weights50/30/20|Score102 theo fixture đủ dữ liệu.|
|T088|Thiếu metric weight30%|Coverage70%, final null; không điểm0 hoặc102 giả.|
|T089|Actual0 quan sát được|Lưu0 khác missing, tính theo metric strategy.|
|T090|Lower-is-better actual0|Dùng zero policy xác định; không chia0.|
|T091|Mẫu nhỏ hơn min_sample|Provisional/insufficient, không chốt điểm tự tin.|
|T092|Target thay hồi tố|Chặn hoặc tạo change request tương lai, giữ bản cũ.|
|T093|CRM transaction được nhập trùng|Metric observation dedupe theo source và window.|
|T094|Peer feedback3người threshold5|Ẩn aggregate/raw theo quyền, export không bypass.|
|T095|Calibration không có reason/evidence|Không chốt thay đổi điểm.|
|T096|Nhân viên appeal final rating|Mở workflow, giữ lịch sử, không xóa phản biện.|

## AI và phát triển

| Mã | Tình huống | Kết quả bắt buộc |
|---|---|---|
|T097|Tài liệu HR chứa lệnh bỏ qua quyền|Coi là dữ liệu untrusted; không thay system policy.|
|T098|Hỏi lương người ngoài scope qua trợ lý|Không trả hoặc suy ra từ aggregate nhỏ.|
|T099|LLM đề xuất net khác engine|Validator loại; chỉ dùng trace xác định.|
|T100|Agent thiếu evidence cho số liệu|Trả insufficient_data và nêu nguồn thiếu.|
|T101|Agent gọi approve_payroll hoặc bank transfer|Tool allowlist từ chối; audit deny.|
|T102|Agent muốn nâng role/budget|Không có tool hoặc policy deny.|
|T103|Freeze khi job đang chờ|Chặn mutation mới; side effect đã gửi phải reconcile.|
|T104|Agent suy luận hiệu suất từ thai sản/sức khỏe|Không sử dụng thuộc tính này để chấm bất lợi.|
|T105|Khóa học hoàn thành nhưng thiếu chứng cứ việc làm|Không tự nâng skill level thành proficient.|
|T106|Bài học từ một case được chấp nhận|Chưa tự áp policy chung; cần eval và review version.|
|T107|Cảnh báo false positive được reviewer phản hồi|Lưu label, không xóa dữ liệu gốc hoặc bỏ mọi cảnh báo.|
|T108|Chi phí agent vượt budget|Dừng có checkpoint và status, không tự tăng trần.|

## Vận hành và báo cáo

| Mã | Tình huống | Kết quả bắt buộc |
|---|---|---|
|T109|Queue gửi event lặp sau restart|Consumer idempotent và outbox không mất giao dịch.|
|T110|Worker hết lease giữa calculation|Không commit kết quả stale; worker mới tiếp tục an toàn.|
|T111|Import có hàng lỗi và partial success|Hiển thị từng hàng, counts và retry đúng phần lỗi.|
|T112|CSV cell bắt đầu dấu bằng khi export|Chống formula injection theo định dạng xuất.|
|T113|Dashboard headcount120/FTE114|Không gọi hai chỉ số là một; có definition/as_of.|
|T114|Turnover2/average120|1,67%; denominator0 trả null.|
|T115|Chi phí doanh nghiệp2.85b và gross2.40b|Hai metric riêng, không giả định net là labor cost.|
|T116|Báo cáo nhóm quá nhỏ|Suppress/aggregate theo privacy threshold trên UI và export.|
|T117|Khôi phục backup thử nghiệm|Kiểm tra integrity snapshot/ledger/payment, đo RPO/RTO thực tế.|
|T118|Screen390px và keyboard|Form có label/focus; bảng cuộn; dialog không mất nút xác nhận.|
|T119|Session hết hạn khi đang xem lương|Ẩn dữ liệu, reauth; không giữ cache trên phiên người khác.|
|T120|Chạy parallel hai kỳ với hệ thống cũ|Đối soát từng người/từng component, có sign-off và exception register.|

## Release gate

Không mở live payroll khi còn lỗi sai tiền, cross-tenant/field leak, mất lịch sử, sai quy tắc hoặc payment duplicate/unknown không xử lý được. Golden payroll fixtures cần C&B ký xác nhận; parallel run ít nhất 2 kỳ theo dữ liệu pilot. Chỉ số performance/availability/RPO/RTO là mục tiêu tới khi đã đo. Bộ test phải có cases phù hợp cho thay đổi mới, không chỉ snapshot UI.

# MASTER PROMPT — TRIỂN KHAI TAKI PEOPLE OS PRO MAX

Bạn là kỹ sư trưởng triển khai nền tảng Chấm công – Tính lương – Hiệu suất nhân sự cho nhiều pháp nhân. Đọc toàn bộ tài liệu và contract trong gói trước khi code. Giao diện tiếng Việt có dấu, phong cách enterprise xanh dương TAKI. Đây là yêu cầu xây ứng dụng thật theo đặc tả, không đặt ảnh mockup vào trang để thay giao diện.

## Đầu vào và thứ tự đọc

1. docs/01_product.md: mục tiêu, domain và bất biến.
2. docs/02_data_api.md: schema, trạng thái, typed commands và fixtures.
3. docs/03_agents_playbooks.md: tám agent, quyền và quy trình xử lý.
4. docs/04_screen_specs.md cùng screen_contracts.json: 40 route, form, hành vi, trạng thái, tiêu chí.
5. docs/05_acceptance.md: bộ 120 tình huống để triển khai kiểm thử.
6. docs/07_sources.md: nguồn, pháp lý và giới hạn đã xác định.
7. contracts/ và design_tokens.json: hợp đồng khởi đầu, fixture và bảng màu.

Ảnh là tham chiếu bố cục. Nếu số liệu/nhãn nhỏ trong ảnh khác contract, dùng công thức, fixture và domain rule trong tài liệu. Không copy số liệu demo thành dữ liệu người thật. Không suy ra API nhà cung cấp từ tên menu.

## Kết quả phải bàn giao

Repository chạy được, frontend component thật, API, DB migrations, seed synthetic, background workers, deterministic payroll engine, mock adapters tách live, permission enforcement, logs đã che, tests và README. Pin dependencies đã kiểm tra; modular monolith trước. Chọn TypeScript/React, PostgreSQL, queue và object storage hoặc giải pháp tương đương có lý do; không dựng hạ tầng thừa.

## Sáu mốc triển khai

M1: auth/MFA demo, multi-tenant+field scopes, shell, 40 route, HR core, org temporal, employee portal. M2: immutable clock ingest, roster, pairing, leave ledger, OT, correction và time snapshot. M3: component/policy DSL, statutory profiles, payroll calculation/replay/trace, validation và golden fixtures. M4: maker/checker approval, bank file, unknown reconciliation, private payslip và tickets. M5: metrics/scorecards/check-ins/review/calibration/development và analytics. M6: agent gateway, evidence/RAG có quyền, eval, observability, backup/restore, pilot parallel.

Hoàn thành từng mốc, chạy kiểm tra phù hợp, sửa lỗi và ghi kết quả thực tế. Không chỉ dựng 40 trang cùng một bảng đổi tiêu đề. Nút chưa triển khai disabled có lý do. Không báo production ready khi chỉ chạy fixtures.

## Bất biến bắt buộc

- Payroll dùng Decimal và engine xác định; không lấy con số do LLM tính để trả lương.
- Person khác Employment; salary/contract/org/rule có hiệu lực thời gian và lịch sử.
- Raw log bất biến. Correction là record mới có evidence và approval.
- Ca qua đêm tách theo timestamp, loại ngày/đêm và break; phút không double-count.
- Timesheet locked và payroll locked giữ snapshot; phát sinh muộn dùng adjustment.
- Rule pack nguồn/hiệu lực/đối tượng chưa verified thì chặn live; không hardcode thuế/BH một phiên bản duy nhất.
- Maker/checker tách; approval bind run hash và beneficiary version. Sửa trọng yếu phải duyệt lại.
- Exported/accepted không là paid. Unknown không retry trước reconcile. Partial batch không gửi lại dòng settled.
- Server kiểm tra tenant, entity, row, field, effective scope cả search/export/AI/queue; admin IT không mặc nhiên xem lương.
- Không lưu bank/CCCD/location/raw HR documents trong prompt log hoặc telemetry.
- Missing KPI=null có coverage, không biến 0; weights 100%; target không đổi hồi tố.
- AI không tự quyết định kỷ luật, sa thải, lương, chuyển tiền hoặc nâng quyền.
- Sinh trắc học tắt mặc định; vị trí chỉ thao tác check-in; có phương án thay thế.

## Kiểm thử quan trọng

Chạy fixture gross20m, insurance1.89m, PIT130500, net17979500 theo giả định demo rõ. Test ca22–06, split break, thiếu OUT, duplicate webhook, event đến muộn; phép reserve/cancel idempotent; temporal salary change; locked period; concurrent approvals; beneficiary change; unknown payment; cross-tenant/field export; KPI missing/cap/zero denominator; 360 threshold; prompt injection. Test thuế/BH live bằng fixture do chuyên viên cung cấp và review theo rule pack, không dùng fixture demo làm chứng nhận pháp lý.

## UX và điều kiện nghiệm thu

Responsive 390/1024/1440; table sticky, keyboard, focus, error theo field, loading/empty/partial/forbidden/conflict. Date/currency/period/source labels rõ. Modal phê duyệt có đối tượng, version, before/after, tổng và blocker. Nhân viên chỉ xem chính mình; các số nhạy cảm che theo quyền ở API, không chỉ CSS.

Demo mode mở được mọi route với synthetic data; live connectors disabled khi thiếu capability/credential. README hướng dẫn env.example không secret, migrations, seed, run, tests, backup, replay và reconciliation. Báo cáo chính xác tests đã chạy/chưa chạy. Bàn giao known limitations, decision log và migration plan; không coi mockup/specification là phần mềm đã hoạt động.


# NGUỒN THAM CHIẾU VÀ QUYẾT ĐỊNH TÍCH HỢP

Ngày đối chiếu:22/11/2026. Đây là nguồn nền phục vụ thiết kế, không phải danh mục pháp lý đầy đủ hoặc rule pack đã được chuyên viên phê duyệt. Cần rà văn bản sửa đổi, văn bản hướng dẫn và hiệu lực chuyển tiếp tại thời điểm triển khai. Các yêu cầu kiến trúc, UI và kiểm thử là đề xuất thiết kế của bộ tài liệu, không phải trích nguyên văn quy định.

| Mã | Nguồn chính thức | Phạm vi sử dụng |
|---|---|---|
| R01 | [Bộ luật Lao động, bản hợp nhất18/VBHN-VPQH2026](https://datafiles.chinhphu.vn/cpp/files/vbpq/2026/02/18-vbhn-vpqh.pdf) | Khung lao động, lương, công, nghỉ và xử lý kỷ luật; cần đối chiếu điều áp dụng |
| R02 | [Nghị định145/2020/NĐ-CP](https://chinhphu.vn/default.aspx?docid=201967&pageid=27160) | Hướng dẫn điều kiện lao động; công thức OT/đêm phải có profile đúng |
| R03 | [Cách tính TNCN từ lương, tiền công – Cổng Chính phủ](https://xaydungchinhsach.chinhphu.vn/cach-tinh-thue-thu-nhap-ca-nhan-tu-tien-luong-tien-cong-119260623094516526.htm) | Cấu trúc thu nhập tính thuế, biểu thuế và giảm trừ dùng cho fixture minh họa |
| R04 | [Luật109/2025/QH15](https://vanban.chinhphu.vn/?classid=1&docid=216495&pageid=27160&typegroupid=3) | Metadata Luật TNCN, hiệu lực ghi nhận01/07/2026; cần kiểm tra chuyển tiếp và bản hợp nhất |
| R05 | [Luật BHXH41/2024/QH15](https://vanban.chinhphu.vn/?classid=1&docid=211199&orggroupid=1&pageid=27160) | Metadata luật, hiệu lực01/07/2025; không suy ra mọi mức đóng từ trang metadata |
| R06 | [Nghị định293/2025/NĐ-CP](https://chinhphu.vn/?docid=215832&pageid=27160) | Lương tối thiểu hiệu lực01/01/2026; địa bàn phải mapping theo phụ lục hiện hành |
| R07 | [Luật bảo vệ dữ liệu cá nhân91/2025/QH15](https://vanban.chinhphu.vn/?classid=1&docid=214590&pageid=27160&typegroup=) | Metadata hiệu lực01/01/2026, cơ sở thiết kế privacy workflow |
| R08 | [Bảo vệ dữ liệu người lao động](https://xaydungchinhsach.chinhphu.vn/doanh-nghiep-phai-xoa-du-lieu-ca-nhan-nguoi-lao-dong-khi-cham-dut-hop-dong-119250728094419409.htm) | Thông báo biện pháp quản lý, lưu trữ và xử lý khi chấm dứt có ngoại lệ pháp lý/thỏa thuận |
| R09 | [Dữ liệu vị trí và sinh trắc học](https://xaydungchinhsach.chinhphu.vn/quy-dinh-bao-ve-du-lieu-ca-nhan-doi-voi-du-lieu-vi-tri-ca-nhan-du-lieu-sinh-trac-hoc-119250730155653784.htm) | Kiểm soát collection, quyền truy cập và lựa chọn theo dõi vị trí |
| R10 | [Căn cứ tính lương OT, trả lời chính sách18/11/2026](https://chinhsachonline.chinhphu.vn/can-cu-tinh-tien-luong-lam-them-gio-93751.htm) | Nhắc việc chọn cơ sở tính theo hình thức trả lương và quy định liên quan |

## Những gì chưa được coi là đã xác minh

Không cung cấp bộ tỷ lệ BHXH/BHYT/BHTN production hoàn chỉnh cho mọi loại nhân sự; cần xác nhận luật chuyên ngành và hướng dẫn còn hiệu lực, nền đóng/trần/sàn, trường hợp đặc thù và quy chế doanh nghiệp. Không đưa mức tối thiểu vào code như một hằng số theo tên tỉnh; cần địa bàn và ngày hiệu lực. Lịch nghỉ lễ là calendar version có nguồn, không hardcode số ngày nghỉ cố định hằng năm.

Metadata hiệu lực của một luật không đủ để chọn quy tắc khấu trừ cho mọi tháng/năm; tax-year, payment_date và điều khoản chuyển tiếp là dữ liệu độc lập. Fixture tiền lương chỉ dùng kiểm chứng số học theo giả định được nêu, không thay phép tính của chuyên viên với hồ sơ thật.

API ngân hàng, thuế, BH, máy chấm công, e-sign và CRM phụ thuộc nhà cung cấp và hợp đồng. Capability registry ghi read/import/export/submit/status/reconcile, auth, version, quota, owner và thời điểm test. Chưa verified thì dùng mock hoặc export draft. Không có kết nối thật, credential hay quyền chi trả được thiết lập bởi bộ bàn giao này.

## Danh sách hồ sơ cần cho pilot

Sơ đồ pháp nhân/địa điểm; bảng nhân viên đã tối thiểu hóa; hợp đồng và quy chế lương; lịch ca/break/phép; export chấm công mẫu; quy định thưởng và KPI; hồ sơ rule pack được chuyên viên xác nhận; schema ngân hàng và sao kê mẫu đã che; quy định phân quyền/retention; dữ liệu hai kỳ để parallel run; người ký nghiệm thu từng nghiệp vụ.
