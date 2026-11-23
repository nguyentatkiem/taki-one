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
