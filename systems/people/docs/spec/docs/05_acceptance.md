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