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
