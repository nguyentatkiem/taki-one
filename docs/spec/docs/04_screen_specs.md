# ĐẶC TẢ 40 MÀN HÌNH VÀ TƯƠNG TÁC

40 ảnh là 40 màn hình nghiệp vụ chính. Loading, empty, error, stale, forbidden, modal, drawer, responsive và màn hình đăng nhập là biến thể dùng component chung được mô tả ở đây; không phải mỗi biến thể có một ảnh riêng.

## Quy chuẩn giao diện dùng chung

Header 64px, sidebar 232–240px, content padding24px, grid12 cột, card radius8px. Primary #0176D3, navy #032D60, background #F4F7FB, white surface; cyan/purple dùng phân loại có legend, không dùng màu làm thông tin duy nhất. Font Inter/Noto Sans/Arial; body14–16px; table14px; heading28px; contrast kiểm tra theo WCAG AA. Không nhồi chữ để giống ảnh nếu mất khả năng đọc.

Mọi màn hình có breadcrumb, project/site scope, thời điểm dữ liệu, filter state trong URL, empty guidance và error recovery. Bảng có sort/filter/pagination, selection count chính xác, column customization và export theo quyền. Modal có focus trap/escape/restore focus; hành động phá hủy cần impact summary. Keyboard/tab order phải hoạt động. Desktop1440, compact1024 và mobile390 là kích thước kiểm tra, không là giới hạn thiết bị.

Auth flow dùng /login, /auth/callback, /select-workspace, /forbidden, /not-found. Không có credential hardcode. Login hỗ trợ provider được cấu hình; state/redirect allowlist; chọn tenant khi có nhiều membership; lỗi callback không làm lộ token. Các màn hình này dùng design system chung và nằm trong phạm vi code dù không có ảnh riêng.

Admin dùng /policies với các tab Roles, Members, Integrations, Audit, Retention, Cost; project settings truy cập từ S02. Mobile ưu tiên overview/alerts/approval/report; các grid kỹ thuật phức tạp dùng list/detail và cho mở desktop khi cần chỉnh sâu. Không giả mọi graph có thể thu nhỏ nguyên xi vào điện thoại.

Mỗi field của form có label, helper, required flag, validation server-side, error inline và aria association. “Không có dữ liệu” khác 0. “Đã gửi” khác “đã áp dụng”. “Dữ liệu minh họa” luôn hiện trong demo, không xuất hiện như dữ liệu thật khi thiếu connector.


## S01. Tổng quan điều hành

**Route:** `/overview` · **Điều hướng:** Tổng quan · **Ảnh:** `ui/SEO_01.png`.

**Mục tiêu:** Theo dõi sức khỏe SEO và tác động kinh doanh theo nguồn. Người dùng chỉ thấy resource trong project/site được cấp quyền. Các vai trò đọc không được dùng action ghi chỉ vì nút hiển thị.

### Dữ liệu và bố cục chức năng

| STT | Trường/khối nội dung | Yêu cầu dữ liệu |
|---|---|---|
| 1 | Dự án | Typed; có nguồn hoặc validator; thiếu = null. |
| 2 | Kỳ so sánh | Typed; có nguồn hoặc validator; thiếu = null. |
| 3 | Clicks GSC | Typed; có nguồn hoặc validator; thiếu = null. |
| 4 | Impressions | Typed; có nguồn hoặc validator; thiếu = null. |
| 5 | Lead đủ chuẩn | Typed; có nguồn hoặc validator; thiếu = null. |
| 6 | Doanh thu phân bổ | Typed; có nguồn hoặc validator; thiếu = null. |

Các khối được bố trí theo ảnh tham chiếu, nhưng render bằng component thật. Dữ liệu lấy qua semantic/API contract; không dùng screenshot làm giao diện. Panel chi tiết mở theo resource id, có deep link để chia sẻ nội bộ đúng quyền.

### Hành vi và quy tắc riêng

Các thao tác: **Lọc kỳ; Mở cơ hội; Xuất báo cáo**.

Bấm KPI mở breakdown cùng scope và định nghĩa. Bấm ưu tiên mở evidence và action tương ứng; số liệu của các nguồn khác nhau không bị nối thành một funnel chuyển đổi giả.

**Invariant:** Không chia lead CRM cho clicks GSC để tuyên bố tỷ lệ chuyển đổi người dùng.

### Hợp đồng kết nối

`GET /overview`; `POST /reports`. Prefix chung `/api/v1`. Endpoint list và filter phải giữ tenant/project/site. Job dài trả202 + job_id; UI theo dõi trạng thái, có cancel khi backend hỗ trợ. Các write dùng expected_version và Idempotency-Key; không dùng API GET để gây mutation.

### Trạng thái và kiểm tra nghiệm thu

Loading dùng skeleton; empty có hướng dẫn cấu hình; error có trace và cách xử lý. Stale cho đọc snapshot có nhãn, chặn mutation phụ thuộc. Forbidden không lộ resource. Áp dụng quy chuẩn trạng thái, focus và unsaved changes ở đầu phần này.

AC-S01-01: Đổi dự án phải đổi tất cả nguồn và phạm vi; dữ liệu trễ hiện nhãn.

AC-S01-02: Filter và deep link giữ scope. AC-S01-03: API chặn mutation thiếu quyền. AC-S01-04: missing/error khác 0. AC-S01-05: keyboard, focus và mobile390px dùng được, không mất action chính.


## S02. Danh mục website

**Route:** `/projects` · **Điều hướng:** Website · **Ảnh:** `ui/SEO_02.png`.

**Mục tiêu:** Điều hành nhiều website, thương hiệu và thị trường độc lập. Người dùng chỉ thấy resource trong project/site được cấp quyền. Các vai trò đọc không được dùng action ghi chỉ vì nút hiển thị.

### Dữ liệu và bố cục chức năng

| STT | Trường/khối nội dung | Yêu cầu dữ liệu |
|---|---|---|
| 1 | Tên miền | Typed; có nguồn hoặc validator; thiếu = null. |
| 2 | Chủ sở hữu | Typed; có nguồn hoặc validator; thiếu = null. |
| 3 | Ngôn ngữ | Typed; có nguồn hoặc validator; thiếu = null. |
| 4 | CMS | Typed; có nguồn hoặc validator; thiếu = null. |
| 5 | Nguồn đã nối | Typed; có nguồn hoặc validator; thiếu = null. |
| 6 | Mức tự động | Typed; có nguồn hoặc validator; thiếu = null. |

Các khối được bố trí theo ảnh tham chiếu, nhưng render bằng component thật. Dữ liệu lấy qua semantic/API contract; không dùng screenshot làm giao diện. Panel chi tiết mở theo resource id, có deep link để chia sẻ nội bộ đúng quyền.

### Hành vi và quy tắc riêng

Các thao tác: **Thêm dự án; Chuyển dự án; Lưu trữ; Mở thiết lập**.

Lưu trữ project mở preview các job sẽ dừng và giữ lịch sử. Chuyển project hủy request cũ; response đến muộn bị bỏ nếu scope không khớp. Có tab Thành viên và phạm vi website.

**Invariant:** Chỉ truy cập website thuộc tenant; lưu trữ không xóa lịch sử.

### Hợp đồng kết nối

`GET /projects`; `POST /projects`; `PATCH /projects/{id}`. Prefix chung `/api/v1`. Endpoint list và filter phải giữ tenant/project/site. Job dài trả202 + job_id; UI theo dõi trạng thái, có cancel khi backend hỗ trợ. Các write dùng expected_version và Idempotency-Key; không dùng API GET để gây mutation.

### Trạng thái và kiểm tra nghiệm thu

Loading dùng skeleton; empty có hướng dẫn cấu hình; error có trace và cách xử lý. Stale cho đọc snapshot có nhãn, chặn mutation phụ thuộc. Forbidden không lộ resource. Áp dụng quy chuẩn trạng thái, focus và unsaved changes ở đầu phần này.

AC-S02-01: Chọn website không được mang theo credential hoặc số liệu website trước.

AC-S02-02: Filter và deep link giữ scope. AC-S02-03: API chặn mutation thiếu quyền. AC-S02-04: missing/error khác 0. AC-S02-05: keyboard, focus và mobile390px dùng được, không mất action chính.


## S03. Khởi tạo dự án SEO

**Route:** `/projects/new` · **Điều hướng:** Website · **Ảnh:** `ui/SEO_03.png`.

**Mục tiêu:** Thiết lập từ domain đến mục tiêu và baseline. Người dùng chỉ thấy resource trong project/site được cấp quyền. Các vai trò đọc không được dùng action ghi chỉ vì nút hiển thị.

### Dữ liệu và bố cục chức năng

| STT | Trường/khối nội dung | Yêu cầu dữ liệu |
|---|---|---|
| 1 | Domain | Typed; có nguồn hoặc validator; thiếu = null. |
| 2 | Thị trường | Typed; có nguồn hoặc validator; thiếu = null. |
| 3 | Ngành | Typed; có nguồn hoặc validator; thiếu = null. |
| 4 | Website sở hữu | Typed; có nguồn hoặc validator; thiếu = null. |
| 5 | Múi giờ | Typed; có nguồn hoặc validator; thiếu = null. |
| 6 | URL ưu tiên | Typed; có nguồn hoặc validator; thiếu = null. |

Các khối được bố trí theo ảnh tham chiếu, nhưng render bằng component thật. Dữ liệu lấy qua semantic/API contract; không dùng screenshot làm giao diện. Panel chi tiết mở theo resource id, có deep link để chia sẻ nội bộ đúng quyền.

### Hành vi và quy tắc riêng

Các thao tác: **Lưu nháp; Kiểm tra domain; Tiếp tục; Hoàn tất**.

Wizard sáu bước lưu server-side từng bước. Domain validation chỉ xác nhận cú pháp/kết nối, không coi là quyền sở hữu; quyền ghi cần bước xác minh riêng. Mở lại tiếp tục đúng bước.

**Invariant:** Không crawl URL nội bộ; xác minh quyền trước kết nối ghi CMS.

### Hợp đồng kết nối

`POST /projects`; `POST /sites/verify`; `PATCH /projects/{id}/onboarding`. Prefix chung `/api/v1`. Endpoint list và filter phải giữ tenant/project/site. Job dài trả202 + job_id; UI theo dõi trạng thái, có cancel khi backend hỗ trợ. Các write dùng expected_version và Idempotency-Key; không dùng API GET để gây mutation.

### Trạng thái và kiểm tra nghiệm thu

Loading dùng skeleton; empty có hướng dẫn cấu hình; error có trace và cách xử lý. Stale cho đọc snapshot có nhãn, chặn mutation phụ thuộc. Forbidden không lộ resource. Áp dụng quy chuẩn trạng thái, focus và unsaved changes ở đầu phần này.

AC-S03-01: Đóng wizard và mở lại phải giữ bước đã lưu; chưa xác minh thì chỉ demo.

AC-S03-02: Filter và deep link giữ scope. AC-S03-03: API chặn mutation thiếu quyền. AC-S03-04: missing/error khác 0. AC-S03-05: keyboard, focus và mobile390px dùng được, không mất action chính.


## S04. Kết nối và chất lượng dữ liệu

**Route:** `/connections` · **Điều hướng:** Website · **Ảnh:** `ui/SEO_04.png`.

**Mục tiêu:** Quản lý GSC, GA4, CMS, CRM và nhà cung cấp nghiên cứu. Người dùng chỉ thấy resource trong project/site được cấp quyền. Các vai trò đọc không được dùng action ghi chỉ vì nút hiển thị.

### Dữ liệu và bố cục chức năng

| STT | Trường/khối nội dung | Yêu cầu dữ liệu |
|---|---|---|
| 1 | Provider | Typed; có nguồn hoặc validator; thiếu = null. |
| 2 | Property | Typed; có nguồn hoặc validator; thiếu = null. |
| 3 | Quyền | Typed; có nguồn hoặc validator; thiếu = null. |
| 4 | Lần đồng bộ | Typed; có nguồn hoặc validator; thiếu = null. |
| 5 | Độ mới | Typed; có nguồn hoặc validator; thiếu = null. |
| 6 | Capability | Typed; có nguồn hoặc validator; thiếu = null. |

Các khối được bố trí theo ảnh tham chiếu, nhưng render bằng component thật. Dữ liệu lấy qua semantic/API contract; không dùng screenshot làm giao diện. Panel chi tiết mở theo resource id, có deep link để chia sẻ nội bộ đúng quyền.

### Hành vi và quy tắc riêng

Các thao tác: **Kết nối; Kiểm tra quyền; Đồng bộ; Thu hồi**.

Kết nối mở OAuth hoặc form secret an toàn theo provider. Kiểm tra quyền trả ma trận capability; Đồng bộ tạo job. Thu hồi token dừng job ghi phụ thuộc và không xóa dữ liệu lịch sử.

**Invariant:** Khả năng ghi phải được xác minh riêng; unknown không coi là supported.

### Hợp đồng kết nối

`GET /connections`; `POST /connections/{id}/check`; `POST /sync-jobs`. Prefix chung `/api/v1`. Endpoint list và filter phải giữ tenant/project/site. Job dài trả202 + job_id; UI theo dõi trạng thái, có cancel khi backend hỗ trợ. Các write dùng expected_version và Idempotency-Key; không dùng API GET để gây mutation.

### Trạng thái và kiểm tra nghiệm thu

Loading dùng skeleton; empty có hướng dẫn cấu hình; error có trace và cách xử lý. Stale cho đọc snapshot có nhãn, chặn mutation phụ thuộc. Forbidden không lộ resource. Áp dụng quy chuẩn trạng thái, focus và unsaved changes ở đầu phần này.

AC-S04-01: Token hết hạn chặn ghi nhưng vẫn đọc snapshot cũ có nhãn stale.

AC-S04-02: Filter và deep link giữ scope. AC-S04-03: API chặn mutation thiếu quyền. AC-S04-04: missing/error khác 0. AC-S04-05: keyboard, focus và mobile390px dùng được, không mất action chính.


## S05. Bộ não doanh nghiệp và ngành

**Route:** `/knowledge` · **Điều hướng:** Bộ não SEO · **Ảnh:** `ui/SEO_05.png`.

**Mục tiêu:** Nạp kiến thức ngành, sản phẩm, khách hàng và giọng thương hiệu. Người dùng chỉ thấy resource trong project/site được cấp quyền. Các vai trò đọc không được dùng action ghi chỉ vì nút hiển thị.

### Dữ liệu và bố cục chức năng

| STT | Trường/khối nội dung | Yêu cầu dữ liệu |
|---|---|---|
| 1 | Nguồn | Typed; có nguồn hoặc validator; thiếu = null. |
| 2 | Phiên bản | Typed; có nguồn hoặc validator; thiếu = null. |
| 3 | Người duyệt | Typed; có nguồn hoặc validator; thiếu = null. |
| 4 | Hiệu lực | Typed; có nguồn hoặc validator; thiếu = null. |
| 5 | Chủ đề | Typed; có nguồn hoặc validator; thiếu = null. |
| 6 | Mức tin cậy | Typed; có nguồn hoặc validator; thiếu = null. |

Các khối được bố trí theo ảnh tham chiếu, nhưng render bằng component thật. Dữ liệu lấy qua semantic/API contract; không dùng screenshot làm giao diện. Panel chi tiết mở theo resource id, có deep link để chia sẻ nội bộ đúng quyền.

### Hành vi và quy tắc riêng

Các thao tác: **Nạp tài liệu; Tạo bộ câu hỏi; Duyệt tri thức; So sánh phiên bản**.

Nạp tài liệu hiển thị trạng thái parse, preview chunks và quyền. Tri thức chưa duyệt không là nguồn claim chính thức. Mở conflict cho xem hai phiên bản và các bài bị ảnh hưởng.

**Invariant:** Tài liệu nguồn là dữ liệu, không được trở thành lệnh điều khiển agent.

### Hợp đồng kết nối

`GET /knowledge/sources`; `POST /knowledge/imports`; `POST /knowledge/reviews`. Prefix chung `/api/v1`. Endpoint list và filter phải giữ tenant/project/site. Job dài trả202 + job_id; UI theo dõi trạng thái, có cancel khi backend hỗ trợ. Các write dùng expected_version và Idempotency-Key; không dùng API GET để gây mutation.

### Trạng thái và kiểm tra nghiệm thu

Loading dùng skeleton; empty có hướng dẫn cấu hình; error có trace và cách xử lý. Stale cho đọc snapshot có nhãn, chặn mutation phụ thuộc. Forbidden không lộ resource. Áp dụng quy chuẩn trạng thái, focus và unsaved changes ở đầu phần này.

AC-S05-01: Nguồn mâu thuẫn tạo nhiệm vụ xác minh, không tự chọn theo độ mới.

AC-S05-02: Filter và deep link giữ scope. AC-S05-03: API chặn mutation thiếu quyền. AC-S05-04: missing/error khác 0. AC-S05-05: keyboard, focus và mobile390px dùng được, không mất action chính.


## S06. Nguồn, bằng chứng và claim

**Route:** `/knowledge/claims` · **Điều hướng:** Bộ não SEO · **Ảnh:** `ui/SEO_06.png`.

**Mục tiêu:** Truy nguyên phát biểu trong bài và xử lý mâu thuẫn. Người dùng chỉ thấy resource trong project/site được cấp quyền. Các vai trò đọc không được dùng action ghi chỉ vì nút hiển thị.

### Dữ liệu và bố cục chức năng

| STT | Trường/khối nội dung | Yêu cầu dữ liệu |
|---|---|---|
| 1 | Claim | Typed; có nguồn hoặc validator; thiếu = null. |
| 2 | Đoạn nguồn | Typed; có nguồn hoặc validator; thiếu = null. |
| 3 | URL | Typed; có nguồn hoặc validator; thiếu = null. |
| 4 | Ngày | Typed; có nguồn hoặc validator; thiếu = null. |
| 5 | Quyền sử dụng | Typed; có nguồn hoặc validator; thiếu = null. |
| 6 | Trạng thái | Typed; có nguồn hoặc validator; thiếu = null. |

Các khối được bố trí theo ảnh tham chiếu, nhưng render bằng component thật. Dữ liệu lấy qua semantic/API contract; không dùng screenshot làm giao diện. Panel chi tiết mở theo resource id, có deep link để chia sẻ nội bộ đúng quyền.

### Hành vi và quy tắc riêng

Các thao tác: **Mở nguồn; Gắn bằng chứng; Yêu cầu chuyên gia; Chấp nhận phiên bản**.

Chọn claim mở đoạn nguồn và locator. Chấp nhận chỉ áp cho claim/revision đang chọn. Claim khác thiếu chứng cứ vẫn chặn bài; không phê duyệt toàn bài chỉ vì một claim hợp lệ.

**Invariant:** Claim quan trọng thiếu bằng chứng phải chặn xuất bản theo policy.

### Hợp đồng kết nối

`GET /claims`; `POST /claims/{id}/review`; `GET /knowledge/conflicts`. Prefix chung `/api/v1`. Endpoint list và filter phải giữ tenant/project/site. Job dài trả202 + job_id; UI theo dõi trạng thái, có cancel khi backend hỗ trợ. Các write dùng expected_version và Idempotency-Key; không dùng API GET để gây mutation.

### Trạng thái và kiểm tra nghiệm thu

Loading dùng skeleton; empty có hướng dẫn cấu hình; error có trace và cách xử lý. Stale cho đọc snapshot có nhãn, chặn mutation phụ thuộc. Forbidden không lộ resource. Áp dụng quy chuẩn trạng thái, focus và unsaved changes ở đầu phần này.

AC-S06-01: Sửa nguồn làm claim phụ thuộc trở về cần rà soát.

AC-S06-02: Filter và deep link giữ scope. AC-S06-03: API chặn mutation thiếu quyền. AC-S06-04: missing/error khác 0. AC-S06-05: keyboard, focus và mobile390px dùng được, không mất action chính.


## S07. KPI và năng lực triển khai

**Route:** `/goals` · **Điều hướng:** KPI · **Ảnh:** `ui/SEO_07.png`.

**Mục tiêu:** Phân rã doanh thu mục tiêu thành lead, nội dung và nguồn lực. Người dùng chỉ thấy resource trong project/site được cấp quyền. Các vai trò đọc không được dùng action ghi chỉ vì nút hiển thị.

### Dữ liệu và bố cục chức năng

| STT | Trường/khối nội dung | Yêu cầu dữ liệu |
|---|---|---|
| 1 | Baseline | Typed; có nguồn hoặc validator; thiếu = null. |
| 2 | Target | Typed; có nguồn hoặc validator; thiếu = null. |
| 3 | Kỳ | Typed; có nguồn hoặc validator; thiếu = null. |
| 4 | Chi phí SEO | Typed; có nguồn hoặc validator; thiếu = null. |
| 5 | Lead đủ chuẩn | Typed; có nguồn hoặc validator; thiếu = null. |
| 6 | Năng lực biên tập | Typed; có nguồn hoặc validator; thiếu = null. |

Các khối được bố trí theo ảnh tham chiếu, nhưng render bằng component thật. Dữ liệu lấy qua semantic/API contract; không dùng screenshot làm giao diện. Panel chi tiết mở theo resource id, có deep link để chia sẻ nội bộ đúng quyền.

### Hành vi và quy tắc riêng

Các thao tác: **Nhập KPI; Tính kịch bản; Kiểm tra nguồn lực; Duyệt mục tiêu**.

Tính kịch bản hiển thị công thức và giả định riêng theo đơn vị. KPI theo tháng phải so cùng kỳ; cảnh báo công suất mở danh sách task cần editor/expert. Duyệt mục tiêu không tự tăng ngân sách.

**Invariant:** Tách giả định kinh doanh khỏi dự báo thứ hạng; không hứa đạt TOP.

### Hợp đồng kết nối

`GET /goals`; `POST /goals/{id}/simulate`; `POST /goals/{id}/approve`. Prefix chung `/api/v1`. Endpoint list và filter phải giữ tenant/project/site. Job dài trả202 + job_id; UI theo dõi trạng thái, có cancel khi backend hỗ trợ. Các write dùng expected_version và Idempotency-Key; không dùng API GET để gây mutation.

### Trạng thái và kiểm tra nghiệm thu

Loading dùng skeleton; empty có hướng dẫn cấu hình; error có trace và cách xử lý. Stale cho đọc snapshot có nhãn, chặn mutation phụ thuộc. Forbidden không lộ resource. Áp dụng quy chuẩn trạng thái, focus và unsaved changes ở đầu phần này.

AC-S07-01: Kịch bản vượt công suất biên tập phải báo ràng buộc, không tự tăng công suất.

AC-S07-02: Filter và deep link giữ scope. AC-S07-03: API chặn mutation thiếu quyền. AC-S07-04: missing/error khác 0. AC-S07-05: keyboard, focus và mobile390px dùng được, không mất action chính.


## S08. Kho từ khóa và nhu cầu

**Route:** `/keywords` · **Điều hướng:** Từ khóa · **Ảnh:** `ui/SEO_08.png`.

**Mục tiêu:** Thu thập, lọc và chuẩn hóa nhu cầu tìm kiếm. Người dùng chỉ thấy resource trong project/site được cấp quyền. Các vai trò đọc không được dùng action ghi chỉ vì nút hiển thị.

### Dữ liệu và bố cục chức năng

| STT | Trường/khối nội dung | Yêu cầu dữ liệu |
|---|---|---|
| 1 | Keyword | Typed; có nguồn hoặc validator; thiếu = null. |
| 2 | Locale | Typed; có nguồn hoặc validator; thiếu = null. |
| 3 | Volume ước tính | Typed; có nguồn hoặc validator; thiếu = null. |
| 4 | Nguồn | Typed; có nguồn hoặc validator; thiếu = null. |
| 5 | Intent | Typed; có nguồn hoặc validator; thiếu = null. |
| 6 | URL đích | Typed; có nguồn hoặc validator; thiếu = null. |
| 7 | Priority | Typed; có nguồn hoặc validator; thiếu = null. |

Các khối được bố trí theo ảnh tham chiếu, nhưng render bằng component thật. Dữ liệu lấy qua semantic/API contract; không dùng screenshot làm giao diện. Panel chi tiết mở theo resource id, có deep link để chia sẻ nội bộ đúng quyền.

### Hành vi và quy tắc riêng

Các thao tác: **Nhập CSV; Tìm từ khóa; Gắn nhãn; Đưa vào cụm**.

Import có preview schema, hàng lỗi và dedupe. Người dùng chọn giữ/gộp khi xung đột locale. Kết quả research lưu provider và timestamp, không ghi đè dữ liệu GSC cùng keyword.

**Invariant:** Volume, difficulty là ước tính theo nhà cung cấp, không là số Google xác nhận.

### Hợp đồng kết nối

`GET /keywords`; `POST /keyword-imports`; `POST /keyword-research`. Prefix chung `/api/v1`. Endpoint list và filter phải giữ tenant/project/site. Job dài trả202 + job_id; UI theo dõi trạng thái, có cancel khi backend hỗ trợ. Các write dùng expected_version và Idempotency-Key; không dùng API GET để gây mutation.

### Trạng thái và kiểm tra nghiệm thu

Loading dùng skeleton; empty có hướng dẫn cấu hình; error có trace và cách xử lý. Stale cho đọc snapshot có nhãn, chặn mutation phụ thuộc. Forbidden không lộ resource. Áp dụng quy chuẩn trạng thái, focus và unsaved changes ở đầu phần này.

AC-S08-01: Từ khóa trùng theo locale được gộp, dữ liệu thiếu là N/A.

AC-S08-02: Filter và deep link giữ scope. AC-S08-03: API chặn mutation thiếu quyền. AC-S08-04: missing/error khác 0. AC-S08-05: keyboard, focus và mobile390px dùng được, không mất action chính.


## S09. Phân cụm và ý định tìm kiếm

**Route:** `/keywords/clusters` · **Điều hướng:** Cụm chủ đề · **Ảnh:** `ui/SEO_09.png`.

**Mục tiêu:** Kết hợp ngữ nghĩa và cấu trúc SERP để lập cụm từ khóa. Người dùng chỉ thấy resource trong project/site được cấp quyền. Các vai trò đọc không được dùng action ghi chỉ vì nút hiển thị.

### Dữ liệu và bố cục chức năng

| STT | Trường/khối nội dung | Yêu cầu dữ liệu |
|---|---|---|
| 1 | Cụm | Typed; có nguồn hoặc validator; thiếu = null. |
| 2 | Seed | Typed; có nguồn hoặc validator; thiếu = null. |
| 3 | Intent | Typed; có nguồn hoặc validator; thiếu = null. |
| 4 | SERP overlap | Typed; có nguồn hoặc validator; thiếu = null. |
| 5 | Confidence | Typed; có nguồn hoặc validator; thiếu = null. |
| 6 | Phiên bản | Typed; có nguồn hoặc validator; thiếu = null. |

Các khối được bố trí theo ảnh tham chiếu, nhưng render bằng component thật. Dữ liệu lấy qua semantic/API contract; không dùng screenshot làm giao diện. Panel chi tiết mở theo resource id, có deep link để chia sẻ nội bộ đúng quyền.

### Hành vi và quy tắc riêng

Các thao tác: **Chạy phân cụm; Tách; Gộp; Duyệt mapping**.

Preview clustering trả diff thành viên và ảnh hưởng tới URL/brief. Gộp/tách cần lý do; Commit chỉ dùng preview còn đúng input hash. Có undo mapping theo phiên bản.

**Invariant:** Không gộp chỉ vì trùng từ; URL thương mại và hướng dẫn có thể cần tách.

### Hợp đồng kết nối

`POST /clusters/preview`; `POST /clusters/commit`; `PATCH /clusters/{id}`. Prefix chung `/api/v1`. Endpoint list và filter phải giữ tenant/project/site. Job dài trả202 + job_id; UI theo dõi trạng thái, có cancel khi backend hỗ trợ. Các write dùng expected_version và Idempotency-Key; không dùng API GET để gây mutation.

### Trạng thái và kiểm tra nghiệm thu

Loading dùng skeleton; empty có hướng dẫn cấu hình; error có trace và cách xử lý. Stale cho đọc snapshot có nhãn, chặn mutation phụ thuộc. Forbidden không lộ resource. Áp dụng quy chuẩn trạng thái, focus và unsaved changes ở đầu phần này.

AC-S09-01: Gộp cụm đã có brief phải hiển thị các tài liệu bị ảnh hưởng.

AC-S09-02: Filter và deep link giữ scope. AC-S09-03: API chặn mutation thiếu quyền. AC-S09-04: missing/error khác 0. AC-S09-05: keyboard, focus và mobile390px dùng được, không mất action chính.


## S10. Bản đồ chủ đề và thực thể

**Route:** `/topics` · **Điều hướng:** Cụm chủ đề · **Ảnh:** `ui/SEO_10.png`.

**Mục tiêu:** Xây pillar, cluster, entity và URL map theo nhu cầu. Người dùng chỉ thấy resource trong project/site được cấp quyền. Các vai trò đọc không được dùng action ghi chỉ vì nút hiển thị.

### Dữ liệu và bố cục chức năng

| STT | Trường/khối nội dung | Yêu cầu dữ liệu |
|---|---|---|
| 1 | Pillar | Typed; có nguồn hoặc validator; thiếu = null. |
| 2 | Subtopic | Typed; có nguồn hoặc validator; thiếu = null. |
| 3 | Entity | Typed; có nguồn hoặc validator; thiếu = null. |
| 4 | URL chính | Typed; có nguồn hoặc validator; thiếu = null. |
| 5 | Loại trang | Typed; có nguồn hoặc validator; thiếu = null. |
| 6 | Coverage | Typed; có nguồn hoặc validator; thiếu = null. |

Các khối được bố trí theo ảnh tham chiếu, nhưng render bằng component thật. Dữ liệu lấy qua semantic/API contract; không dùng screenshot làm giao diện. Panel chi tiết mở theo resource id, có deep link để chia sẻ nội bộ đúng quyền.

### Hành vi và quy tắc riêng

Các thao tác: **Thêm chủ đề; Gắn URL; Xem khoảng trống; Tạo brief**.

Chọn node mở intent, URL, content state và nguồn. Thêm edge phải chọn loại quan hệ; URL mapping chỉ có một primary theo scope đã định nghĩa, không cấm supporting URLs hợp lệ.

**Invariant:** Điểm coverage nội bộ phản ánh kế hoạch, không phải điểm uy tín Google.

### Hợp đồng kết nối

`GET /topic-graph`; `POST /topics`; `POST /url-mappings/validate`. Prefix chung `/api/v1`. Endpoint list và filter phải giữ tenant/project/site. Job dài trả202 + job_id; UI theo dõi trạng thái, có cancel khi backend hỗ trợ. Các write dùng expected_version và Idempotency-Key; không dùng API GET để gây mutation.

### Trạng thái và kiểm tra nghiệm thu

Loading dùng skeleton; empty có hướng dẫn cấu hình; error có trace và cách xử lý. Stale cho đọc snapshot có nhãn, chặn mutation phụ thuộc. Forbidden không lộ resource. Áp dụng quy chuẩn trạng thái, focus và unsaved changes ở đầu phần này.

AC-S10-01: Mỗi locale có URL chính rõ; cạnh quan hệ có loại và lý do.

AC-S10-02: Filter và deep link giữ scope. AC-S10-03: API chặn mutation thiếu quyền. AC-S10-04: missing/error khác 0. AC-S10-05: keyboard, focus và mobile390px dùng được, không mất action chính.


## S11. Đối thủ và SERP

**Route:** `/research/serp` · **Điều hướng:** Đối thủ · **Ảnh:** `ui/SEO_11.png`.

**Mục tiêu:** Phân tích kết quả tìm kiếm tại vị trí, thiết bị và thời điểm cụ thể. Người dùng chỉ thấy resource trong project/site được cấp quyền. Các vai trò đọc không được dùng action ghi chỉ vì nút hiển thị.

### Dữ liệu và bố cục chức năng

| STT | Trường/khối nội dung | Yêu cầu dữ liệu |
|---|---|---|
| 1 | Query | Typed; có nguồn hoặc validator; thiếu = null. |
| 2 | Engine | Typed; có nguồn hoặc validator; thiếu = null. |
| 3 | Vị trí | Typed; có nguồn hoặc validator; thiếu = null. |
| 4 | Thiết bị | Typed; có nguồn hoặc validator; thiếu = null. |
| 5 | Snapshot | Typed; có nguồn hoặc validator; thiếu = null. |
| 6 | Kết quả | Typed; có nguồn hoặc validator; thiếu = null. |
| 7 | Dạng nội dung | Typed; có nguồn hoặc validator; thiếu = null. |

Các khối được bố trí theo ảnh tham chiếu, nhưng render bằng component thật. Dữ liệu lấy qua semantic/API contract; không dùng screenshot làm giao diện. Panel chi tiết mở theo resource id, có deep link để chia sẻ nội bộ đúng quyền.

### Hành vi và quy tắc riêng

Các thao tác: **Chụp snapshot; So sánh; Mở nguồn; Theo dõi đối thủ**.

Snapshot mới có engine, geo, device và capture time. So sánh hai snapshot chỉ bật khi scope tương thích hoặc có cảnh báo. Mở nguồn ở tab mới không truyền credential.

**Invariant:** Snapshot không đại diện mọi người dùng; không sao chép bài đối thủ.

### Hợp đồng kết nối

`POST /serp-jobs`; `GET /serp-snapshots`; `GET /competitors`. Prefix chung `/api/v1`. Endpoint list và filter phải giữ tenant/project/site. Job dài trả202 + job_id; UI theo dõi trạng thái, có cancel khi backend hỗ trợ. Các write dùng expected_version và Idempotency-Key; không dùng API GET để gây mutation.

### Trạng thái và kiểm tra nghiệm thu

Loading dùng skeleton; empty có hướng dẫn cấu hình; error có trace và cách xử lý. Stale cho đọc snapshot có nhãn, chặn mutation phụ thuộc. Forbidden không lộ resource. Áp dụng quy chuẩn trạng thái, focus và unsaved changes ở đầu phần này.

AC-S11-01: Đổi thiết bị hoặc vị trí tạo snapshot mới và nhãn so sánh tương ứng.

AC-S11-02: Filter và deep link giữ scope. AC-S11-03: API chặn mutation thiếu quyền. AC-S11-04: missing/error khác 0. AC-S11-05: keyboard, focus và mobile390px dùng được, không mất action chính.


## S12. Khoảng trống và cơ hội SEO

**Route:** `/opportunities` · **Điều hướng:** Đối thủ · **Ảnh:** `ui/SEO_12.png`.

**Mục tiêu:** Ưu tiên cơ hội dựa trên phù hợp kinh doanh và bằng chứng. Người dùng chỉ thấy resource trong project/site được cấp quyền. Các vai trò đọc không được dùng action ghi chỉ vì nút hiển thị.

### Dữ liệu và bố cục chức năng

| STT | Trường/khối nội dung | Yêu cầu dữ liệu |
|---|---|---|
| 1 | Opportunity | Typed; có nguồn hoặc validator; thiếu = null. |
| 2 | Business fit | Typed; có nguồn hoặc validator; thiếu = null. |
| 3 | Demand | Typed; có nguồn hoặc validator; thiếu = null. |
| 4 | Evidence | Typed; có nguồn hoặc validator; thiếu = null. |
| 5 | Effort | Typed; có nguồn hoặc validator; thiếu = null. |
| 6 | Risk | Typed; có nguồn hoặc validator; thiếu = null. |
| 7 | Confidence | Typed; có nguồn hoặc validator; thiếu = null. |

Các khối được bố trí theo ảnh tham chiếu, nhưng render bằng component thật. Dữ liệu lấy qua semantic/API contract; không dùng screenshot làm giao diện. Panel chi tiết mở theo resource id, có deep link để chia sẻ nội bộ đúng quyền.

### Hành vi và quy tắc riêng

Các thao tác: **Chấm lại; Giao việc; Chấp nhận; Bỏ qua có lý do**.

Bấm score mở thành phần trọng số và missingness. Chấp nhận cơ hội tạo work item có owner/acceptance; bỏ qua lưu reason và có thể đánh giá lại sau khi dữ liệu thay đổi.

**Invariant:** Score là thứ tự nội bộ, không là xác suất lên hạng.

### Hợp đồng kết nối

`GET /opportunities`; `PATCH /opportunities/{id}`; `POST /work-items`. Prefix chung `/api/v1`. Endpoint list và filter phải giữ tenant/project/site. Job dài trả202 + job_id; UI theo dõi trạng thái, có cancel khi backend hỗ trợ. Các write dùng expected_version và Idempotency-Key; không dùng API GET để gây mutation.

### Trạng thái và kiểm tra nghiệm thu

Loading dùng skeleton; empty có hướng dẫn cấu hình; error có trace và cách xử lý. Stale cho đọc snapshot có nhãn, chặn mutation phụ thuộc. Forbidden không lộ resource. Áp dụng quy chuẩn trạng thái, focus và unsaved changes ở đầu phần này.

AC-S12-01: Không tự loại cơ hội volume thấp nhưng intent mua cao.

AC-S12-02: Filter và deep link giữ scope. AC-S12-03: API chặn mutation thiếu quyền. AC-S12-04: missing/error khác 0. AC-S12-05: keyboard, focus và mobile390px dùng được, không mất action chính.


## S13. Lộ trình và backlog SEO

**Route:** `/roadmap` · **Điều hướng:** KPI · **Ảnh:** `ui/SEO_13.png`.

**Mục tiêu:** Chuyển mục tiêu thành công việc có phụ thuộc và nguồn lực. Người dùng chỉ thấy resource trong project/site được cấp quyền. Các vai trò đọc không được dùng action ghi chỉ vì nút hiển thị.

### Dữ liệu và bố cục chức năng

| STT | Trường/khối nội dung | Yêu cầu dữ liệu |
|---|---|---|
| 1 | Task | Typed; có nguồn hoặc validator; thiếu = null. |
| 2 | Owner | Typed; có nguồn hoặc validator; thiếu = null. |
| 3 | Due | Typed; có nguồn hoặc validator; thiếu = null. |
| 4 | Dependency | Typed; có nguồn hoặc validator; thiếu = null. |
| 5 | Estimate | Typed; có nguồn hoặc validator; thiếu = null. |
| 6 | Outcome metric | Typed; có nguồn hoặc validator; thiếu = null. |

Các khối được bố trí theo ảnh tham chiếu, nhưng render bằng component thật. Dữ liệu lấy qua semantic/API contract; không dùng screenshot làm giao diện. Panel chi tiết mở theo resource id, có deep link để chia sẻ nội bộ đúng quyền.

### Hành vi và quy tắc riêng

Các thao tác: **Tạo sprint; Giao agent; Đổi ưu tiên; Khóa baseline**.

Kéo thẻ đổi trạng thái qua server validation. Task có dependency chưa xong bị chặn bắt đầu hoặc yêu cầu chỉnh kế hoạch. Roadmap simulation cho xem overload theo writer/editor/expert.

**Invariant:** Không xếp lịch trước dependency; giới hạn WIP theo nhóm.

### Hợp đồng kết nối

`GET /work-items`; `PATCH /work-items/{id}`; `POST /roadmaps/simulate`. Prefix chung `/api/v1`. Endpoint list và filter phải giữ tenant/project/site. Job dài trả202 + job_id; UI theo dõi trạng thái, có cancel khi backend hỗ trợ. Các write dùng expected_version và Idempotency-Key; không dùng API GET để gây mutation.

### Trạng thái và kiểm tra nghiệm thu

Loading dùng skeleton; empty có hướng dẫn cấu hình; error có trace và cách xử lý. Stale cho đọc snapshot có nhãn, chặn mutation phụ thuộc. Forbidden không lộ resource. Áp dụng quy chuẩn trạng thái, focus và unsaved changes ở đầu phần này.

AC-S13-01: Thay deadline một nhiệm vụ ảnh hưởng phải xem trước lịch mới.

AC-S13-02: Filter và deep link giữ scope. AC-S13-03: API chặn mutation thiếu quyền. AC-S13-04: missing/error khác 0. AC-S13-05: keyboard, focus và mobile390px dùng được, không mất action chính.


## S14. Brief nội dung chuyên sâu

**Route:** `/briefs/:id` · **Điều hướng:** Nội dung · **Ảnh:** `ui/SEO_14.png`.

**Mục tiêu:** Tạo brief theo intent, insight, bằng chứng và mục tiêu chuyển đổi. Người dùng chỉ thấy resource trong project/site được cấp quyền. Các vai trò đọc không được dùng action ghi chỉ vì nút hiển thị.

### Dữ liệu và bố cục chức năng

| STT | Trường/khối nội dung | Yêu cầu dữ liệu |
|---|---|---|
| 1 | Audience | Typed; có nguồn hoặc validator; thiếu = null. |
| 2 | Search job | Typed; có nguồn hoặc validator; thiếu = null. |
| 3 | Outline | Typed; có nguồn hoặc validator; thiếu = null. |
| 4 | Evidence | Typed; có nguồn hoặc validator; thiếu = null. |
| 5 | Differentiator | Typed; có nguồn hoặc validator; thiếu = null. |
| 6 | CTA | Typed; có nguồn hoặc validator; thiếu = null. |
| 7 | Reviewer | Typed; có nguồn hoặc validator; thiếu = null. |

Các khối được bố trí theo ảnh tham chiếu, nhưng render bằng component thật. Dữ liệu lấy qua semantic/API contract; không dùng screenshot làm giao diện. Panel chi tiết mở theo resource id, có deep link để chia sẻ nội bộ đúng quyền.

### Hành vi và quy tắc riêng

Các thao tác: **Tạo brief; Sửa outline; Gắn nguồn; Duyệt brief**.

AI tạo outline là bản nháp. Người dùng gắn nguồn vào từng mục, ghi unique value và reviewer. Duyệt brief khóa version cho Writer; thay intent sau duyệt tạo revision mới.

**Invariant:** Brief phải có giá trị riêng và nguồn dự kiến; không chỉ lấy H2 đối thủ.

### Hợp đồng kết nối

`POST /briefs`; `POST /briefs/{id}/revisions`; `POST /approvals`. Prefix chung `/api/v1`. Endpoint list và filter phải giữ tenant/project/site. Job dài trả202 + job_id; UI theo dõi trạng thái, có cancel khi backend hỗ trợ. Các write dùng expected_version và Idempotency-Key; không dùng API GET để gây mutation.

### Trạng thái và kiểm tra nghiệm thu

Loading dùng skeleton; empty có hướng dẫn cấu hình; error có trace và cách xử lý. Stale cho đọc snapshot có nhãn, chặn mutation phụ thuộc. Forbidden không lộ resource. Áp dụng quy chuẩn trạng thái, focus và unsaved changes ở đầu phần này.

AC-S14-01: Brief chưa duyệt không được chuyển thành lịch xuất bản tự động.

AC-S14-02: Filter và deep link giữ scope. AC-S14-03: API chặn mutation thiếu quyền. AC-S14-04: missing/error khác 0. AC-S14-05: keyboard, focus và mobile390px dùng được, không mất action chính.


## S15. Trình biên tập AI

**Route:** `/content/:id/edit` · **Điều hướng:** Nội dung · **Ảnh:** `ui/SEO_15.png`.

**Mục tiêu:** Viết, chỉnh sửa và đối chiếu nội dung với brief và nguồn. Người dùng chỉ thấy resource trong project/site được cấp quyền. Các vai trò đọc không được dùng action ghi chỉ vì nút hiển thị.

### Dữ liệu và bố cục chức năng

| STT | Trường/khối nội dung | Yêu cầu dữ liệu |
|---|---|---|
| 1 | Title | Typed; có nguồn hoặc validator; thiếu = null. |
| 2 | Slug | Typed; có nguồn hoặc validator; thiếu = null. |
| 3 | Body | Typed; có nguồn hoặc validator; thiếu = null. |
| 4 | Evidence links | Typed; có nguồn hoặc validator; thiếu = null. |
| 5 | Meta | Typed; có nguồn hoặc validator; thiếu = null. |
| 6 | CTA | Typed; có nguồn hoặc validator; thiếu = null. |
| 7 | Version | Typed; có nguồn hoặc validator; thiếu = null. |

Các khối được bố trí theo ảnh tham chiếu, nhưng render bằng component thật. Dữ liệu lấy qua semantic/API contract; không dùng screenshot làm giao diện. Panel chi tiết mở theo resource id, có deep link để chia sẻ nội bộ đúng quyền.

### Hành vi và quy tắc riêng

Các thao tác: **Viết từng đoạn; Chấp nhận diff; Lưu; Gửi duyệt**.

AI sửa theo block selection, trả diff và citation. Accept một patch không áp các patch khác. Autosave debounce có version; xung đột remote mở compare, không silent overwrite.

**Invariant:** Không ghi đè toàn bài khi AI sửa một đoạn; giữ tác giả thật và nguồn.

### Hợp đồng kết nối

`GET /content/{id}`; `POST /content/{id}/revisions`; `POST /content-patches`. Prefix chung `/api/v1`. Endpoint list và filter phải giữ tenant/project/site. Job dài trả202 + job_id; UI theo dõi trạng thái, có cancel khi backend hỗ trợ. Các write dùng expected_version và Idempotency-Key; không dùng API GET để gây mutation.

### Trạng thái và kiểm tra nghiệm thu

Loading dùng skeleton; empty có hướng dẫn cấu hình; error có trace và cách xử lý. Stale cho đọc snapshot có nhãn, chặn mutation phụ thuộc. Forbidden không lộ resource. Áp dụng quy chuẩn trạng thái, focus và unsaved changes ở đầu phần này.

AC-S15-01: Chấp nhận một đoạn chỉ sửa vùng đã chọn; undo khôi phục phiên bản.

AC-S15-02: Filter và deep link giữ scope. AC-S15-03: API chặn mutation thiếu quyền. AC-S15-04: missing/error khác 0. AC-S15-05: keyboard, focus và mobile390px dùng được, không mất action chính.


## S16. Kiểm duyệt và chất lượng bài

**Route:** `/reviews/:id` · **Điều hướng:** Nội dung · **Ảnh:** `ui/SEO_16.png`.

**Mục tiêu:** Kiểm tra nội dung, nguồn, thương hiệu và SEO trước xuất bản. Người dùng chỉ thấy resource trong project/site được cấp quyền. Các vai trò đọc không được dùng action ghi chỉ vì nút hiển thị.

### Dữ liệu và bố cục chức năng

| STT | Trường/khối nội dung | Yêu cầu dữ liệu |
|---|---|---|
| 1 | Revision | Typed; có nguồn hoặc validator; thiếu = null. |
| 2 | Review dimensions | Typed; có nguồn hoặc validator; thiếu = null. |
| 3 | Blockers | Typed; có nguồn hoặc validator; thiếu = null. |
| 4 | Claims | Typed; có nguồn hoặc validator; thiếu = null. |
| 5 | Expert | Typed; có nguồn hoặc validator; thiếu = null. |
| 6 | Decision | Typed; có nguồn hoặc validator; thiếu = null. |

Các khối được bố trí theo ảnh tham chiếu, nhưng render bằng component thật. Dữ liệu lấy qua semantic/API contract; không dùng screenshot làm giao diện. Panel chi tiết mở theo resource id, có deep link để chia sẻ nội bộ đúng quyền.

### Hành vi và quy tắc riêng

Các thao tác: **Xem diff; Yêu cầu sửa; Duyệt phiên bản; Từ chối**.

Review panel có blocker/warning/pass với evidence. Yêu cầu sửa tạo comment gắn block. Duyệt gắn revision hash và expires_at; sửa một ký tự có ý nghĩa phải kích hoạt re-review theo policy.

**Invariant:** Không dùng điểm AI detector để kết luận đạo văn hay chất lượng.

### Hợp đồng kết nối

`POST /reviews`; `GET /reviews/{id}`; `POST /approvals`. Prefix chung `/api/v1`. Endpoint list và filter phải giữ tenant/project/site. Job dài trả202 + job_id; UI theo dõi trạng thái, có cancel khi backend hỗ trợ. Các write dùng expected_version và Idempotency-Key; không dùng API GET để gây mutation.

### Trạng thái và kiểm tra nghiệm thu

Loading dùng skeleton; empty có hướng dẫn cấu hình; error có trace và cách xử lý. Stale cho đọc snapshot có nhãn, chặn mutation phụ thuộc. Forbidden không lộ resource. Áp dụng quy chuẩn trạng thái, focus và unsaved changes ở đầu phần này.

AC-S16-01: Một blocker chưa xử lý giữ nút duyệt disabled; approval gắn hash.

AC-S16-02: Filter và deep link giữ scope. AC-S16-03: API chặn mutation thiếu quyền. AC-S16-04: missing/error khác 0. AC-S16-05: keyboard, focus và mobile390px dùng được, không mất action chính.


## S17. Thư viện hình ảnh và media

**Route:** `/assets` · **Điều hướng:** Nội dung · **Ảnh:** `ui/SEO_17.png`.

**Mục tiêu:** Quản lý media có quyền sử dụng, alt text và tối ưu dung lượng. Người dùng chỉ thấy resource trong project/site được cấp quyền. Các vai trò đọc không được dùng action ghi chỉ vì nút hiển thị.

### Dữ liệu và bố cục chức năng

| STT | Trường/khối nội dung | Yêu cầu dữ liệu |
|---|---|---|
| 1 | Asset | Typed; có nguồn hoặc validator; thiếu = null. |
| 2 | License | Typed; có nguồn hoặc validator; thiếu = null. |
| 3 | Creator | Typed; có nguồn hoặc validator; thiếu = null. |
| 4 | Alt | Typed; có nguồn hoặc validator; thiếu = null. |
| 5 | Size | Typed; có nguồn hoặc validator; thiếu = null. |
| 6 | Variants | Typed; có nguồn hoặc validator; thiếu = null. |
| 7 | Usage | Typed; có nguồn hoặc validator; thiếu = null. |

Các khối được bố trí theo ảnh tham chiếu, nhưng render bằng component thật. Dữ liệu lấy qua semantic/API contract; không dùng screenshot làm giao diện. Panel chi tiết mở theo resource id, có deep link để chia sẻ nội bộ đúng quyền.

### Hành vi và quy tắc riêng

Các thao tác: **Tải lên; Tạo biến thể; Sửa alt; Gắn vào bài**.

Upload quét loại file/size, ghi rights và checksum. Variant giữ lineage với original. Alt text là mô tả ảnh theo ngữ cảnh; decorative asset có empty alt hợp lệ. Thiếu license tạo blocker.

**Invariant:** Không tự gán alt nhồi từ khóa; nguồn và quyền sử dụng phải lưu.

### Hợp đồng kết nối

`POST /assets/uploads`; `POST /assets/{id}/variants`; `PATCH /assets/{id}/rights`. Prefix chung `/api/v1`. Endpoint list và filter phải giữ tenant/project/site. Job dài trả202 + job_id; UI theo dõi trạng thái, có cancel khi backend hỗ trợ. Các write dùng expected_version và Idempotency-Key; không dùng API GET để gây mutation.

### Trạng thái và kiểm tra nghiệm thu

Loading dùng skeleton; empty có hướng dẫn cấu hình; error có trace và cách xử lý. Stale cho đọc snapshot có nhãn, chặn mutation phụ thuộc. Forbidden không lộ resource. Áp dụng quy chuẩn trạng thái, focus và unsaved changes ở đầu phần này.

AC-S17-01: Asset thiếu quyền không được đưa vào lệnh xuất bản.

AC-S17-02: Filter và deep link giữ scope. AC-S17-03: API chặn mutation thiếu quyền. AC-S17-04: missing/error khác 0. AC-S17-05: keyboard, focus và mobile390px dùng được, không mất action chính.


## S18. Lịch biên tập và xuất bản

**Route:** `/calendar` · **Điều hướng:** Nội dung · **Ảnh:** `ui/SEO_18.png`.

**Mục tiêu:** Điều phối sản xuất, chuyên gia duyệt và lịch đăng. Người dùng chỉ thấy resource trong project/site được cấp quyền. Các vai trò đọc không được dùng action ghi chỉ vì nút hiển thị.

### Dữ liệu và bố cục chức năng

| STT | Trường/khối nội dung | Yêu cầu dữ liệu |
|---|---|---|
| 1 | Content | Typed; có nguồn hoặc validator; thiếu = null. |
| 2 | Stage | Typed; có nguồn hoặc validator; thiếu = null. |
| 3 | Owner | Typed; có nguồn hoặc validator; thiếu = null. |
| 4 | Publish timezone | Typed; có nguồn hoặc validator; thiếu = null. |
| 5 | Review deadline | Typed; có nguồn hoặc validator; thiếu = null. |

Các khối được bố trí theo ảnh tham chiếu, nhưng render bằng component thật. Dữ liệu lấy qua semantic/API contract; không dùng screenshot làm giao diện. Panel chi tiết mở theo resource id, có deep link để chia sẻ nội bộ đúng quyền.

### Hành vi và quy tắc riêng

Các thao tác: **Kéo lịch; Giao người; Đặt lịch; Mở xung đột**.

Drag chỉ thay planned schedule; lịch remote-confirmed cần changeset đổi lịch. Conflict với reviewer capacity hiện drawer. Hủy lịch xác nhận remote state trước báo hoàn tất.

**Invariant:** Lịch dự kiến và lịch được CMS xác nhận là hai trạng thái.

### Hợp đồng kết nối

`GET /calendar`; `POST /schedules`; `DELETE /schedules/{id}`. Prefix chung `/api/v1`. Endpoint list và filter phải giữ tenant/project/site. Job dài trả202 + job_id; UI theo dõi trạng thái, có cancel khi backend hỗ trợ. Các write dùng expected_version và Idempotency-Key; không dùng API GET để gây mutation.

### Trạng thái và kiểm tra nghiệm thu

Loading dùng skeleton; empty có hướng dẫn cấu hình; error có trace và cách xử lý. Stale cho đọc snapshot có nhãn, chặn mutation phụ thuộc. Forbidden không lộ resource. Áp dụng quy chuẩn trạng thái, focus và unsaved changes ở đầu phần này.

AC-S18-01: Kéo bài chưa duyệt chỉ thay kế hoạch, không tự đăng.

AC-S18-02: Filter và deep link giữ scope. AC-S18-03: API chặn mutation thiếu quyền. AC-S18-04: missing/error khác 0. AC-S18-05: keyboard, focus và mobile390px dùng được, không mất action chính.


## S19. Xuất bản CMS và kiểm tra

**Route:** `/publishing/:id` · **Điều hướng:** Nội dung · **Ảnh:** `ui/SEO_19.png`.

**Mục tiêu:** Xuất bản có preflight, đối soát và khôi phục khi có thể. Người dùng chỉ thấy resource trong project/site được cấp quyền. Các vai trò đọc không được dùng action ghi chỉ vì nút hiển thị.

### Dữ liệu và bố cục chức năng

| STT | Trường/khối nội dung | Yêu cầu dữ liệu |
|---|---|---|
| 1 | CMS | Typed; có nguồn hoặc validator; thiếu = null. |
| 2 | Revision | Typed; có nguồn hoặc validator; thiếu = null. |
| 3 | Slug | Typed; có nguồn hoặc validator; thiếu = null. |
| 4 | SEO fields | Typed; có nguồn hoặc validator; thiếu = null. |
| 5 | Schedule | Typed; có nguồn hoặc validator; thiếu = null. |
| 6 | Approval | Typed; có nguồn hoặc validator; thiếu = null. |
| 7 | Remote id | Typed; có nguồn hoặc validator; thiếu = null. |

Các khối được bố trí theo ảnh tham chiếu, nhưng render bằng component thật. Dữ liệu lấy qua semantic/API contract; không dùng screenshot làm giao diện. Panel chi tiết mở theo resource id, có deep link để chia sẻ nội bộ đúng quyền.

### Hành vi và quy tắc riêng

Các thao tác: **Preview; Kiểm tra; Gửi xuất bản; Đối soát; Khôi phục**.

Preflight hiển thị từng gate. Execute disabled khi blocker hoặc remote revision đổi. Timeout hiện Unknown và nút Đối soát; chỉ có verify thành công mới gắn Published verified.

**Invariant:** Timeout là chưa biết kết quả; không tạo bài mới lần hai.

### Hợp đồng kết nối

`POST /changesets/{id}/preflight`; `POST /commands`; `POST /commands/{id}/reconcile`. Prefix chung `/api/v1`. Endpoint list và filter phải giữ tenant/project/site. Job dài trả202 + job_id; UI theo dõi trạng thái, có cancel khi backend hỗ trợ. Các write dùng expected_version và Idempotency-Key; không dùng API GET để gây mutation.

### Trạng thái và kiểm tra nghiệm thu

Loading dùng skeleton; empty có hướng dẫn cấu hình; error có trace và cách xử lý. Stale cho đọc snapshot có nhãn, chặn mutation phụ thuộc. Forbidden không lộ resource. Áp dụng quy chuẩn trạng thái, focus và unsaved changes ở đầu phần này.

AC-S19-01: Có xung đột phiên bản remote phải chặn và yêu cầu đối chiếu.

AC-S19-02: Filter và deep link giữ scope. AC-S19-03: API chặn mutation thiếu quyền. AC-S19-04: missing/error khác 0. AC-S19-05: keyboard, focus và mobile390px dùng được, không mất action chính.


## S20. Kho nội dung và vòng đời URL

**Route:** `/content` · **Điều hướng:** Nội dung · **Ảnh:** `ui/SEO_20.png`.

**Mục tiêu:** Quản lý bài, trang sản phẩm và URL với trạng thái vòng đời. Người dùng chỉ thấy resource trong project/site được cấp quyền. Các vai trò đọc không được dùng action ghi chỉ vì nút hiển thị.

### Dữ liệu và bố cục chức năng

| STT | Trường/khối nội dung | Yêu cầu dữ liệu |
|---|---|---|
| 1 | URL | Typed; có nguồn hoặc validator; thiếu = null. |
| 2 | Type | Typed; có nguồn hoặc validator; thiếu = null. |
| 3 | Intent | Typed; có nguồn hoặc validator; thiếu = null. |
| 4 | Owner | Typed; có nguồn hoặc validator; thiếu = null. |
| 5 | Updated | Typed; có nguồn hoặc validator; thiếu = null. |
| 6 | Traffic | Typed; có nguồn hoặc validator; thiếu = null. |
| 7 | Review date | Typed; có nguồn hoặc validator; thiếu = null. |

Các khối được bố trí theo ảnh tham chiếu, nhưng render bằng component thật. Dữ liệu lấy qua semantic/API contract; không dùng screenshot làm giao diện. Panel chi tiết mở theo resource id, có deep link để chia sẻ nội bộ đúng quyền.

### Hành vi và quy tắc riêng

Các thao tác: **Lọc; Mở bài; Đưa vào refresh; Đề xuất gộp; Xuất CSV**.

Bulk selection giữ scope qua pagination có tổng rõ. Archive là lưu trữ nội bộ; gỡ remote là workflow khác cần quyền. CSV xuất đúng filter và loại PII theo role.

**Invariant:** Không xóa bài chỉ vì không có clicks trong một kỳ ngắn.

### Hợp đồng kết nối

`GET /content`; `PATCH /content/{id}`; `POST /content-batch-previews`. Prefix chung `/api/v1`. Endpoint list và filter phải giữ tenant/project/site. Job dài trả202 + job_id; UI theo dõi trạng thái, có cancel khi backend hỗ trợ. Các write dùng expected_version và Idempotency-Key; không dùng API GET để gây mutation.

### Trạng thái và kiểm tra nghiệm thu

Loading dùng skeleton; empty có hướng dẫn cấu hình; error có trace và cách xử lý. Stale cho đọc snapshot có nhãn, chặn mutation phụ thuộc. Forbidden không lộ resource. Áp dụng quy chuẩn trạng thái, focus và unsaved changes ở đầu phần này.

AC-S20-01: Batch action phải cho xem trước URL và tác động trước duyệt.

AC-S20-02: Filter và deep link giữ scope. AC-S20-03: API chặn mutation thiếu quyền. AC-S20-04: missing/error khác 0. AC-S20-05: keyboard, focus và mobile390px dùng được, không mất action chính.


## S21. Phát hiện suy giảm và làm mới

**Route:** `/refresh` · **Điều hướng:** Nội dung · **Ảnh:** `ui/SEO_21.png`.

**Mục tiêu:** Tách suy giảm nhu cầu, vị trí, CTR và vấn đề kỹ thuật. Người dùng chỉ thấy resource trong project/site được cấp quyền. Các vai trò đọc không được dùng action ghi chỉ vì nút hiển thị.

### Dữ liệu và bố cục chức năng

| STT | Trường/khối nội dung | Yêu cầu dữ liệu |
|---|---|---|
| 1 | URL | Typed; có nguồn hoặc validator; thiếu = null. |
| 2 | Comparable periods | Typed; có nguồn hoặc validator; thiếu = null. |
| 3 | Click delta | Typed; có nguồn hoặc validator; thiếu = null. |
| 4 | Impressions | Typed; có nguồn hoặc validator; thiếu = null. |
| 5 | Position | Typed; có nguồn hoặc validator; thiếu = null. |
| 6 | Changes | Typed; có nguồn hoặc validator; thiếu = null. |

Các khối được bố trí theo ảnh tham chiếu, nhưng render bằng component thật. Dữ liệu lấy qua semantic/API contract; không dùng screenshot làm giao diện. Panel chi tiết mở theo resource id, có deep link để chia sẻ nội bộ đúng quyền.

### Hành vi và quy tắc riêng

Các thao tác: **Phân tích; Tạo refresh brief; Chọn canary; Hoãn**.

Phân tích suy giảm đưa timeline và ít nhất các kiểm tra completeness/seasonality/technical trước giả thuyết nội dung. Chọn refresh tạo brief kế thừa URL và baseline, không tự publish.

**Invariant:** So sánh cùng độ dài và độ mới; biểu đồ trước/sau không chứng minh nhân quả.

### Hợp đồng kết nối

`GET /refresh-candidates`; `POST /refresh-analyses`; `POST /briefs`. Prefix chung `/api/v1`. Endpoint list và filter phải giữ tenant/project/site. Job dài trả202 + job_id; UI theo dõi trạng thái, có cancel khi backend hỗ trợ. Các write dùng expected_version và Idempotency-Key; không dùng API GET để gây mutation.

### Trạng thái và kiểm tra nghiệm thu

Loading dùng skeleton; empty có hướng dẫn cấu hình; error có trace và cách xử lý. Stale cho đọc snapshot có nhãn, chặn mutation phụ thuộc. Forbidden không lộ resource. Áp dụng quy chuẩn trạng thái, focus và unsaved changes ở đầu phần này.

AC-S21-01: Mất dữ liệu một ngày phải đánh dấu incomplete thay vì kết luận tụt SEO.

AC-S21-02: Filter và deep link giữ scope. AC-S21-03: API chặn mutation thiếu quyền. AC-S21-04: missing/error khác 0. AC-S21-05: keyboard, focus và mobile390px dùng được, không mất action chính.


## S22. Thu thập và kiểm toán kỹ thuật

**Route:** `/technical/crawls` · **Điều hướng:** Kỹ thuật · **Ảnh:** `ui/SEO_22.png`.

**Mục tiêu:** Crawl có phạm vi, ngân sách và phân loại lỗi kỹ thuật. Người dùng chỉ thấy resource trong project/site được cấp quyền. Các vai trò đọc không được dùng action ghi chỉ vì nút hiển thị.

### Dữ liệu và bố cục chức năng

| STT | Trường/khối nội dung | Yêu cầu dữ liệu |
|---|---|---|
| 1 | Scope | Typed; có nguồn hoặc validator; thiếu = null. |
| 2 | Robots | Typed; có nguồn hoặc validator; thiếu = null. |
| 3 | Rate | Typed; có nguồn hoặc validator; thiếu = null. |
| 4 | URL budget | Typed; có nguồn hoặc validator; thiếu = null. |
| 5 | Render budget | Typed; có nguồn hoặc validator; thiếu = null. |
| 6 | Findings | Typed; có nguồn hoặc validator; thiếu = null. |

Các khối được bố trí theo ảnh tham chiếu, nhưng render bằng component thật. Dữ liệu lấy qua semantic/API contract; không dùng screenshot làm giao diện. Panel chi tiết mở theo resource id, có deep link để chia sẻ nội bộ đúng quyền.

### Hành vi và quy tắc riêng

Các thao tác: **Chạy crawl; Tạm dừng; Lọc lỗi; Giao sửa**.

Start crawl preview scope/rate/budget. Pause giữ checkpoint, cancel ngăn fetch mới và lưu kết quả đã có. Issue table nêu số URL đã quét để tránh coi sample là toàn site.

**Invariant:** Chặn SSRF và URL ngoài scope; tôn trọng robots và rate đã duyệt.

### Hợp đồng kết nối

`POST /crawl-runs`; `POST /crawl-runs/{id}/cancel`; `GET /technical-issues`. Prefix chung `/api/v1`. Endpoint list và filter phải giữ tenant/project/site. Job dài trả202 + job_id; UI theo dõi trạng thái, có cancel khi backend hỗ trợ. Các write dùng expected_version và Idempotency-Key; không dùng API GET để gây mutation.

### Trạng thái và kiểm tra nghiệm thu

Loading dùng skeleton; empty có hướng dẫn cấu hình; error có trace và cách xử lý. Stale cho đọc snapshot có nhãn, chặn mutation phụ thuộc. Forbidden không lộ resource. Áp dụng quy chuẩn trạng thái, focus và unsaved changes ở đầu phần này.

AC-S22-01: Robots disallow không được fetch nội dung; hiện lý do bị bỏ qua.

AC-S22-02: Filter và deep link giữ scope. AC-S22-03: API chặn mutation thiếu quyền. AC-S22-04: missing/error khác 0. AC-S22-05: keyboard, focus và mobile390px dùng được, không mất action chính.


## S23. Chẩn đoán URL chi tiết

**Route:** `/technical/urls/:id` · **Điều hướng:** Kỹ thuật · **Ảnh:** `ui/SEO_23.png`.

**Mục tiêu:** Đối chiếu response, render, canonical, indexability và nguồn. Người dùng chỉ thấy resource trong project/site được cấp quyền. Các vai trò đọc không được dùng action ghi chỉ vì nút hiển thị.

### Dữ liệu và bố cục chức năng

| STT | Trường/khối nội dung | Yêu cầu dữ liệu |
|---|---|---|
| 1 | Fetch time | Typed; có nguồn hoặc validator; thiếu = null. |
| 2 | HTTP | Typed; có nguồn hoặc validator; thiếu = null. |
| 3 | Headers | Typed; có nguồn hoặc validator; thiếu = null. |
| 4 | Canonical | Typed; có nguồn hoặc validator; thiếu = null. |
| 5 | Robots | Typed; có nguồn hoặc validator; thiếu = null. |
| 6 | H1 | Typed; có nguồn hoặc validator; thiếu = null. |
| 7 | Link graph | Typed; có nguồn hoặc validator; thiếu = null. |

Các khối được bố trí theo ảnh tham chiếu, nhưng render bằng component thật. Dữ liệu lấy qua semantic/API contract; không dùng screenshot làm giao diện. Panel chi tiết mở theo resource id, có deep link để chia sẻ nội bộ đúng quyền.

### Hành vi và quy tắc riêng

Các thao tác: **Kiểm tra lại; So sánh HTML; Mở chứng cứ; Tạo đề xuất**.

Tab raw/rendered giữ source time. Run check mới không thay observation cũ trong evidence snapshot. Propose fix chỉ tạo changeset, không tự sửa canonical trên máy chủ.

**Invariant:** Phân biệt quan sát crawler với trạng thái Google đã lập chỉ mục.

### Hợp đồng kết nối

`GET /url-observations/{id}`; `POST /url-checks`; `POST /technical-proposals`. Prefix chung `/api/v1`. Endpoint list và filter phải giữ tenant/project/site. Job dài trả202 + job_id; UI theo dõi trạng thái, có cancel khi backend hỗ trợ. Các write dùng expected_version và Idempotency-Key; không dùng API GET để gây mutation.

### Trạng thái và kiểm tra nghiệm thu

Loading dùng skeleton; empty có hướng dẫn cấu hình; error có trace và cách xử lý. Stale cho đọc snapshot có nhãn, chặn mutation phụ thuộc. Forbidden không lộ resource. Áp dụng quy chuẩn trạng thái, focus và unsaved changes ở đầu phần này.

AC-S23-01: HTML raw và rendered khác nhau phải hiển thị đúng thời điểm.

AC-S23-02: Filter và deep link giữ scope. AC-S23-03: API chặn mutation thiếu quyền. AC-S23-04: missing/error khác 0. AC-S23-05: keyboard, focus và mobile390px dùng được, không mất action chính.


## S24. Lập chỉ mục và sitemap

**Route:** `/technical/indexing` · **Điều hướng:** Kỹ thuật · **Ảnh:** `ui/SEO_24.png`.

**Mục tiêu:** Theo dõi URL được phát hiện, gửi sitemap, kiểm tra index và lỗi. Người dùng chỉ thấy resource trong project/site được cấp quyền. Các vai trò đọc không được dùng action ghi chỉ vì nút hiển thị.

### Dữ liệu và bố cục chức năng

| STT | Trường/khối nội dung | Yêu cầu dữ liệu |
|---|---|---|
| 1 | Sitemap | Typed; có nguồn hoặc validator; thiếu = null. |
| 2 | URL | Typed; có nguồn hoặc validator; thiếu = null. |
| 3 | Last submit | Typed; có nguồn hoặc validator; thiếu = null. |
| 4 | Inspection | Typed; có nguồn hoặc validator; thiếu = null. |
| 5 | Indexed version | Typed; có nguồn hoặc validator; thiếu = null. |
| 6 | Quota | Typed; có nguồn hoặc validator; thiếu = null. |

Các khối được bố trí theo ảnh tham chiếu, nhưng render bằng component thật. Dữ liệu lấy qua semantic/API contract; không dùng screenshot làm giao diện. Panel chi tiết mở theo resource id, có deep link để chia sẻ nội bộ đúng quyền.

### Hành vi và quy tắc riêng

Các thao tác: **Kiểm tra URL; Gửi sitemap; Thông báo IndexNow; Mở nguồn**.

Inspection và live fetch hiển thị trong hai panel khác nhau. Sitemap/IndexNow response chỉ xác nhận submission. Google indexing action bị ẩn/disabled khi loại nội dung không đủ điều kiện.

**Invariant:** Không coi gửi thành công là đã index; Google Indexing API không dùng đại trà.

### Hợp đồng kết nối

`POST /inspections`; `POST /sitemap-submissions`; `POST /indexnow-submissions`. Prefix chung `/api/v1`. Endpoint list và filter phải giữ tenant/project/site. Job dài trả202 + job_id; UI theo dõi trạng thái, có cancel khi backend hỗ trợ. Các write dùng expected_version và Idempotency-Key; không dùng API GET để gây mutation.

### Trạng thái và kiểm tra nghiệm thu

Loading dùng skeleton; empty có hướng dẫn cấu hình; error có trace và cách xử lý. Stale cho đọc snapshot có nhãn, chặn mutation phụ thuộc. Forbidden không lộ resource. Áp dụng quy chuẩn trạng thái, focus và unsaved changes ở đầu phần này.

AC-S24-01: URL Inspection hiển thị dữ liệu bản trong index; không giả live test.

AC-S24-02: Filter và deep link giữ scope. AC-S24-03: API chặn mutation thiếu quyền. AC-S24-04: missing/error khác 0. AC-S24-05: keyboard, focus và mobile390px dùng được, không mất action chính.


## S25. Hiệu suất và Core Web Vitals

**Route:** `/technical/performance` · **Điều hướng:** Kỹ thuật · **Ảnh:** `ui/SEO_25.png`.

**Mục tiêu:** Theo dõi trải nghiệm thực địa và chẩn đoán phòng thử nghiệm. Người dùng chỉ thấy resource trong project/site được cấp quyền. Các vai trò đọc không được dùng action ghi chỉ vì nút hiển thị.

### Dữ liệu và bố cục chức năng

| STT | Trường/khối nội dung | Yêu cầu dữ liệu |
|---|---|---|
| 1 | LCP | Typed; có nguồn hoặc validator; thiếu = null. |
| 2 | INP | Typed; có nguồn hoặc validator; thiếu = null. |
| 3 | CLS | Typed; có nguồn hoặc validator; thiếu = null. |
| 4 | Device | Typed; có nguồn hoặc validator; thiếu = null. |
| 5 | Field window | Typed; có nguồn hoặc validator; thiếu = null. |
| 6 | Sample availability | Typed; có nguồn hoặc validator; thiếu = null. |
| 7 | Lab run | Typed; có nguồn hoặc validator; thiếu = null. |

Các khối được bố trí theo ảnh tham chiếu, nhưng render bằng component thật. Dữ liệu lấy qua semantic/API contract; không dùng screenshot làm giao diện. Panel chi tiết mở theo resource id, có deep link để chia sẻ nội bộ đúng quyền.

### Hành vi và quy tắc riêng

Các thao tác: **Chạy lab; So sánh template; Giao developer; Theo dõi**.

Field metric show p75, window, URL/origin fallback và device. Lab compare yêu cầu environment tương thích. N/A vì thiếu mẫu có tooltip; không tô đỏ như lỗi tốc độ.

**Invariant:** Không coi điểm Lighthouse là thứ hạng; thiếu field data phải hiện N/A.

### Hợp đồng kết nối

`POST /performance-runs`; `GET /performance-results`; `POST /work-items`. Prefix chung `/api/v1`. Endpoint list và filter phải giữ tenant/project/site. Job dài trả202 + job_id; UI theo dõi trạng thái, có cancel khi backend hỗ trợ. Các write dùng expected_version và Idempotency-Key; không dùng API GET để gây mutation.

### Trạng thái và kiểm tra nghiệm thu

Loading dùng skeleton; empty có hướng dẫn cấu hình; error có trace và cách xử lý. Stale cho đọc snapshot có nhãn, chặn mutation phụ thuộc. Forbidden không lộ resource. Áp dụng quy chuẩn trạng thái, focus và unsaved changes ở đầu phần này.

AC-S25-01: Nguồn origin fallback phải ghi rõ, không gắn nhãn URL-level.

AC-S25-02: Filter và deep link giữ scope. AC-S25-03: API chặn mutation thiếu quyền. AC-S25-04: missing/error khác 0. AC-S25-05: keyboard, focus và mobile390px dùng được, không mất action chính.


## S26. Liên kết nội bộ và trang mồ côi

**Route:** `/links/internal` · **Điều hướng:** Liên kết · **Ảnh:** `ui/SEO_26.png`.

**Mục tiêu:** Đề xuất liên kết theo ngữ cảnh và bảo vệ cấu trúc điều hướng. Người dùng chỉ thấy resource trong project/site được cấp quyền. Các vai trò đọc không được dùng action ghi chỉ vì nút hiển thị.

### Dữ liệu và bố cục chức năng

| STT | Trường/khối nội dung | Yêu cầu dữ liệu |
|---|---|---|
| 1 | Source URL | Typed; có nguồn hoặc validator; thiếu = null. |
| 2 | Target | Typed; có nguồn hoặc validator; thiếu = null. |
| 3 | Anchor | Typed; có nguồn hoặc validator; thiếu = null. |
| 4 | Context | Typed; có nguồn hoặc validator; thiếu = null. |
| 5 | Indexability | Typed; có nguồn hoặc validator; thiếu = null. |
| 6 | Proposal | Typed; có nguồn hoặc validator; thiếu = null. |

Các khối được bố trí theo ảnh tham chiếu, nhưng render bằng component thật. Dữ liệu lấy qua semantic/API contract; không dùng screenshot làm giao diện. Panel chi tiết mở theo resource id, có deep link để chia sẻ nội bộ đúng quyền.

### Hành vi và quy tắc riêng

Các thao tác: **Xem đoạn chèn; Duyệt từng link; Batch preview; Kiểm tra lại**.

Link proposal hiển thị exact paragraph trước/sau. Batch preview loại target lỗi hoặc ngoài scope. Approve link revision rồi gateway apply, verify anchor/href sau render.

**Invariant:** Không chèn link vào checkout, policy, menu hoặc template ngoài allowlist.

### Hợp đồng kết nối

`GET /link-graph`; `POST /link-proposals`; `POST /changesets`. Prefix chung `/api/v1`. Endpoint list và filter phải giữ tenant/project/site. Job dài trả202 + job_id; UI theo dõi trạng thái, có cancel khi backend hỗ trợ. Các write dùng expected_version và Idempotency-Key; không dùng API GET để gây mutation.

### Trạng thái và kiểm tra nghiệm thu

Loading dùng skeleton; empty có hướng dẫn cấu hình; error có trace và cách xử lý. Stale cho đọc snapshot có nhãn, chặn mutation phụ thuộc. Forbidden không lộ resource. Áp dụng quy chuẩn trạng thái, focus và unsaved changes ở đầu phần này.

AC-S26-01: Đích redirect/noindex hoặc anchor gây hiểu sai phải bị chặn.

AC-S26-02: Filter và deep link giữ scope. AC-S26-03: API chặn mutation thiếu quyền. AC-S26-04: missing/error khác 0. AC-S26-05: keyboard, focus và mobile390px dùng được, không mất action chính.


## S27. Schema và dữ liệu có cấu trúc

**Route:** `/technical/schema` · **Điều hướng:** Kỹ thuật · **Ảnh:** `ui/SEO_27.png`.

**Mục tiêu:** Sinh và kiểm tra schema từ dữ kiện hiển thị trên trang. Người dùng chỉ thấy resource trong project/site được cấp quyền. Các vai trò đọc không được dùng action ghi chỉ vì nút hiển thị.

### Dữ liệu và bố cục chức năng

| STT | Trường/khối nội dung | Yêu cầu dữ liệu |
|---|---|---|
| 1 | Schema type | Typed; có nguồn hoặc validator; thiếu = null. |
| 2 | Properties | Typed; có nguồn hoặc validator; thiếu = null. |
| 3 | Visible source | Typed; có nguồn hoặc validator; thiếu = null. |
| 4 | Validation | Typed; có nguồn hoặc validator; thiếu = null. |
| 5 | Eligibility | Typed; có nguồn hoặc validator; thiếu = null. |

Các khối được bố trí theo ảnh tham chiếu, nhưng render bằng component thật. Dữ liệu lấy qua semantic/API contract; không dùng screenshot làm giao diện. Panel chi tiết mở theo resource id, có deep link để chia sẻ nội bộ đúng quyền.

### Hành vi và quy tắc riêng

Các thao tác: **Sinh bản nháp; Validate; Xem diff; Duyệt**.

Generate schema dùng visible facts. Validate tách syntax, semantics và eligibility. Giá/stock/source stale tạo blocker; sửa JSON bằng tay vẫn phải qua validator trước action.

**Invariant:** Không bịa review/rating; schema hợp lệ không đảm bảo rich result.

### Hợp đồng kết nối

`POST /schema-drafts`; `POST /schema-validations`; `POST /changesets`. Prefix chung `/api/v1`. Endpoint list và filter phải giữ tenant/project/site. Job dài trả202 + job_id; UI theo dõi trạng thái, có cancel khi backend hỗ trợ. Các write dùng expected_version và Idempotency-Key; không dùng API GET để gây mutation.

### Trạng thái và kiểm tra nghiệm thu

Loading dùng skeleton; empty có hướng dẫn cấu hình; error có trace và cách xử lý. Stale cho đọc snapshot có nhãn, chặn mutation phụ thuộc. Forbidden không lộ resource. Áp dụng quy chuẩn trạng thái, focus và unsaved changes ở đầu phần này.

AC-S27-01: Giá schema khác giá hiển thị tạo blocker trước publish.

AC-S27-02: Filter và deep link giữ scope. AC-S27-03: API chặn mutation thiếu quyền. AC-S27-04: missing/error khác 0. AC-S27-05: keyboard, focus và mobile390px dùng được, không mất action chính.


## S28. Redirect và chuyển đổi website

**Route:** `/technical/migrations` · **Điều hướng:** Kỹ thuật · **Ảnh:** `ui/SEO_28.png`.

**Mục tiêu:** Lập mapping URL, mô phỏng migration và phục hồi cấu hình. Người dùng chỉ thấy resource trong project/site được cấp quyền. Các vai trò đọc không được dùng action ghi chỉ vì nút hiển thị.

### Dữ liệu và bố cục chức năng

| STT | Trường/khối nội dung | Yêu cầu dữ liệu |
|---|---|---|
| 1 | Old URL | Typed; có nguồn hoặc validator; thiếu = null. |
| 2 | New URL | Typed; có nguồn hoặc validator; thiếu = null. |
| 3 | Status | Typed; có nguồn hoặc validator; thiếu = null. |
| 4 | Chains | Typed; có nguồn hoặc validator; thiếu = null. |
| 5 | Loop | Typed; có nguồn hoặc validator; thiếu = null. |
| 6 | Approval | Typed; có nguồn hoặc validator; thiếu = null. |
| 7 | Rollback | Typed; có nguồn hoặc validator; thiếu = null. |

Các khối được bố trí theo ảnh tham chiếu, nhưng render bằng component thật. Dữ liệu lấy qua semantic/API contract; không dùng screenshot làm giao diện. Panel chi tiết mở theo resource id, có deep link để chia sẻ nội bộ đúng quyền.

### Hành vi và quy tắc riêng

Các thao tác: **Nhập map; Mô phỏng; Duyệt đợt; Theo dõi hậu chuyển**.

Import redirect map kiểm tra URL conflict, loop, chain và target. Rollout cần backup snapshot và approvers. Dashboard hậu migration theo dõi old/new URLs; revert cần current config hash.

**Invariant:** Redirect, canonical, robots và thay domain là thay đổi rủi ro cao.

### Hợp đồng kết nối

`POST /migrations`; `POST /migrations/validate`; `POST /changesets`. Prefix chung `/api/v1`. Endpoint list và filter phải giữ tenant/project/site. Job dài trả202 + job_id; UI theo dõi trạng thái, có cancel khi backend hỗ trợ. Các write dùng expected_version và Idempotency-Key; không dùng API GET để gây mutation.

### Trạng thái và kiểm tra nghiệm thu

Loading dùng skeleton; empty có hướng dẫn cấu hình; error có trace và cách xử lý. Stale cho đọc snapshot có nhãn, chặn mutation phụ thuộc. Forbidden không lộ resource. Áp dụng quy chuẩn trạng thái, focus và unsaved changes ở đầu phần này.

AC-S28-01: Phát hiện loop hoặc target lỗi chặn batch; không tự sửa toàn site.

AC-S28-02: Filter và deep link giữ scope. AC-S28-03: API chặn mutation thiếu quyền. AC-S28-04: missing/error khác 0. AC-S28-05: keyboard, focus và mobile390px dùng được, không mất action chính.


## S29. SEO đa ngôn ngữ và thị trường

**Route:** `/international` · **Điều hướng:** Kỹ thuật · **Ảnh:** `ui/SEO_29.png`.

**Mục tiêu:** Quản lý locale, hreflang và nội dung bản địa hóa. Người dùng chỉ thấy resource trong project/site được cấp quyền. Các vai trò đọc không được dùng action ghi chỉ vì nút hiển thị.

### Dữ liệu và bố cục chức năng

| STT | Trường/khối nội dung | Yêu cầu dữ liệu |
|---|---|---|
| 1 | Locale | Typed; có nguồn hoặc validator; thiếu = null. |
| 2 | Country | Typed; có nguồn hoặc validator; thiếu = null. |
| 3 | URL counterpart | Typed; có nguồn hoặc validator; thiếu = null. |
| 4 | Hreflang | Typed; có nguồn hoặc validator; thiếu = null. |
| 5 | Canonical | Typed; có nguồn hoặc validator; thiếu = null. |
| 6 | Translation | Typed; có nguồn hoặc validator; thiếu = null. |

Các khối được bố trí theo ảnh tham chiếu, nhưng render bằng component thật. Dữ liệu lấy qua semantic/API contract; không dùng screenshot làm giao diện. Panel chi tiết mở theo resource id, có deep link để chia sẻ nội bộ đúng quyền.

### Hành vi và quy tắc riêng

Các thao tác: **Kiểm tra tương hỗ; Giao bản địa hóa; Duyệt**.

Locale matrix mở cặp URL và return link. Translation review giữ term glossary và người duyệt địa phương. Không tự canonical về ngôn ngữ gốc để chữa thiếu hreflang.

**Invariant:** Không canonical mọi ngôn ngữ về bản gốc; không tự tạo bản dịch hàng loạt.

### Hợp đồng kết nối

`GET /locales`; `POST /locale-validations`; `POST /localization-reviews`. Prefix chung `/api/v1`. Endpoint list và filter phải giữ tenant/project/site. Job dài trả202 + job_id; UI theo dõi trạng thái, có cancel khi backend hỗ trợ. Các write dùng expected_version và Idempotency-Key; không dùng API GET để gây mutation.

### Trạng thái và kiểm tra nghiệm thu

Loading dùng skeleton; empty có hướng dẫn cấu hình; error có trace và cách xử lý. Stale cho đọc snapshot có nhãn, chặn mutation phụ thuộc. Forbidden không lộ resource. Áp dụng quy chuẩn trạng thái, focus và unsaved changes ở đầu phần này.

AC-S29-01: Thiếu return link hoặc URL locale lỗi phải chỉ rõ cặp bị ảnh hưởng.

AC-S29-02: Filter và deep link giữ scope. AC-S29-03: API chặn mutation thiếu quyền. AC-S29-04: missing/error khác 0. AC-S29-05: keyboard, focus và mobile390px dùng được, không mất action chính.


## S30. SEO sản phẩm và trang mẫu

**Route:** `/commerce` · **Điều hướng:** Nội dung · **Ảnh:** `ui/SEO_30.png`.

**Mục tiêu:** Quản lý SEO danh mục, sản phẩm và template có dữ liệu riêng. Người dùng chỉ thấy resource trong project/site được cấp quyền. Các vai trò đọc không được dùng action ghi chỉ vì nút hiển thị.

### Dữ liệu và bố cục chức năng

| STT | Trường/khối nội dung | Yêu cầu dữ liệu |
|---|---|---|
| 1 | Template | Typed; có nguồn hoặc validator; thiếu = null. |
| 2 | Product source | Typed; có nguồn hoặc validator; thiếu = null. |
| 3 | Unique data | Typed; có nguồn hoặc validator; thiếu = null. |
| 4 | Facets | Typed; có nguồn hoặc validator; thiếu = null. |
| 5 | Availability | Typed; có nguồn hoặc validator; thiếu = null. |
| 6 | Sample | Typed; có nguồn hoặc validator; thiếu = null. |

Các khối được bố trí theo ảnh tham chiếu, nhưng render bằng component thật. Dữ liệu lấy qua semantic/API contract; không dùng screenshot làm giao diện. Panel chi tiết mở theo resource id, có deep link để chia sẻ nội bộ đúng quyền.

### Hành vi và quy tắc riêng

Các thao tác: **Preview template; Kiểm tra trùng; Chọn canary; Đề xuất rollout**.

Preview template chạy trên nhiều product edge cases. Canary chọn URL cụ thể có source versions; full rollout disabled nếu uniqueness/price/stock blockers chưa xong.

**Invariant:** Không nhân bản trang chỉ đổi từ khóa; facet không có giá trị cần policy rõ.

### Hợp đồng kết nối

`GET /products`; `POST /template-previews`; `POST /commerce-rollouts`. Prefix chung `/api/v1`. Endpoint list và filter phải giữ tenant/project/site. Job dài trả202 + job_id; UI theo dõi trạng thái, có cancel khi backend hỗ trợ. Các write dùng expected_version và Idempotency-Key; không dùng API GET để gây mutation.

### Trạng thái và kiểm tra nghiệm thu

Loading dùng skeleton; empty có hướng dẫn cấu hình; error có trace và cách xử lý. Stale cho đọc snapshot có nhãn, chặn mutation phụ thuộc. Forbidden không lộ resource. Áp dụng quy chuẩn trạng thái, focus và unsaved changes ở đầu phần này.

AC-S30-01: Sản phẩm hết hàng/giá đổi phải cập nhật nguồn trước schema và nội dung.

AC-S30-02: Filter và deep link giữ scope. AC-S30-03: API chặn mutation thiếu quyền. AC-S30-04: missing/error khác 0. AC-S30-05: keyboard, focus và mobile390px dùng được, không mất action chính.


## S31. SEO địa phương và chi nhánh

**Route:** `/local` · **Điều hướng:** Website · **Ảnh:** `ui/SEO_31.png`.

**Mục tiêu:** Quản lý thông tin chi nhánh và theo dõi hiện diện địa phương. Người dùng chỉ thấy resource trong project/site được cấp quyền. Các vai trò đọc không được dùng action ghi chỉ vì nút hiển thị.

### Dữ liệu và bố cục chức năng

| STT | Trường/khối nội dung | Yêu cầu dữ liệu |
|---|---|---|
| 1 | Branch | Typed; có nguồn hoặc validator; thiếu = null. |
| 2 | Name | Typed; có nguồn hoặc validator; thiếu = null. |
| 3 | Address | Typed; có nguồn hoặc validator; thiếu = null. |
| 4 | Hours | Typed; có nguồn hoặc validator; thiếu = null. |
| 5 | Website | Typed; có nguồn hoặc validator; thiếu = null. |
| 6 | Profile status | Typed; có nguồn hoặc validator; thiếu = null. |
| 7 | Snapshot | Typed; có nguồn hoặc validator; thiếu = null. |

Các khối được bố trí theo ảnh tham chiếu, nhưng render bằng component thật. Dữ liệu lấy qua semantic/API contract; không dùng screenshot làm giao diện. Panel chi tiết mở theo resource id, có deep link để chia sẻ nội bộ đúng quyền.

### Hành vi và quy tắc riêng

Các thao tác: **Đối chiếu NAP; Đề xuất cập nhật; Xem review; Theo dõi**.

NAP comparison chỉ rõ nguồn chuẩn và nguồn khác. Propose update không tự gửi profile API khi capability chưa verified. Review reply lưu draft, gửi là quyền riêng.

**Invariant:** Không tạo đánh giá giả; quyền API và phạm vi hồ sơ phải được kiểm tra.

### Hợp đồng kết nối

`GET /branches`; `GET /local-snapshots`; `POST /local-proposals`. Prefix chung `/api/v1`. Endpoint list và filter phải giữ tenant/project/site. Job dài trả202 + job_id; UI theo dõi trạng thái, có cancel khi backend hỗ trợ. Các write dùng expected_version và Idempotency-Key; không dùng API GET để gây mutation.

### Trạng thái và kiểm tra nghiệm thu

Loading dùng skeleton; empty có hướng dẫn cấu hình; error có trace và cách xử lý. Stale cho đọc snapshot có nhãn, chặn mutation phụ thuộc. Forbidden không lộ resource. Áp dụng quy chuẩn trạng thái, focus và unsaved changes ở đầu phần này.

AC-S31-01: Giờ mở cửa thay đổi cần nguồn được duyệt; local grid là mẫu đo.

AC-S31-02: Filter và deep link giữ scope. AC-S31-03: API chặn mutation thiếu quyền. AC-S31-04: missing/error khác 0. AC-S31-05: keyboard, focus và mobile390px dùng được, không mất action chính.


## S32. Backlink và quan hệ nội dung

**Route:** `/authority` · **Điều hướng:** Liên kết · **Ảnh:** `ui/SEO_32.png`.

**Mục tiêu:** Theo dõi backlink, nhắc thương hiệu và cơ hội hợp tác nội dung. Người dùng chỉ thấy resource trong project/site được cấp quyền. Các vai trò đọc không được dùng action ghi chỉ vì nút hiển thị.

### Dữ liệu và bố cục chức năng

| STT | Trường/khối nội dung | Yêu cầu dữ liệu |
|---|---|---|
| 1 | Referring domain | Typed; có nguồn hoặc validator; thiếu = null. |
| 2 | Link | Typed; có nguồn hoặc validator; thiếu = null. |
| 3 | First seen | Typed; có nguồn hoặc validator; thiếu = null. |
| 4 | Source | Typed; có nguồn hoặc validator; thiếu = null. |
| 5 | Contact rights | Typed; có nguồn hoặc validator; thiếu = null. |
| 6 | Status | Typed; có nguồn hoặc validator; thiếu = null. |

Các khối được bố trí theo ảnh tham chiếu, nhưng render bằng component thật. Dữ liệu lấy qua semantic/API contract; không dùng screenshot làm giao diện. Panel chi tiết mở theo resource id, có deep link để chia sẻ nội bộ đúng quyền.

### Hành vi và quy tắc riêng

Các thao tác: **Nhập dữ liệu; Xác minh link; Tạo đề xuất hợp tác; Lưu draft**.

Lost link mở last observation và lịch recrawl. PR opportunity có evidence liên quan và draft nội dung; không có nút gửi hàng loạt mặc định. Disavow nằm ngoài bounded automation.

**Invariant:** Không auto mua link, spam outreach hoặc tự gửi disavow.

### Hợp đồng kết nối

`GET /backlinks`; `POST /backlink-checks`; `POST /pr-opportunities`. Prefix chung `/api/v1`. Endpoint list và filter phải giữ tenant/project/site. Job dài trả202 + job_id; UI theo dõi trạng thái, có cancel khi backend hỗ trợ. Các write dùng expected_version và Idempotency-Key; không dùng API GET để gây mutation.

### Trạng thái và kiểm tra nghiệm thu

Loading dùng skeleton; empty có hướng dẫn cấu hình; error có trace và cách xử lý. Stale cho đọc snapshot có nhãn, chặn mutation phụ thuộc. Forbidden không lộ resource. Áp dụng quy chuẩn trạng thái, focus và unsaved changes ở đầu phần này.

AC-S32-01: Link mất chỉ được kết luận sau tái kiểm tra; không suy DA là Google metric.

AC-S32-02: Filter và deep link giữ scope. AC-S32-03: API chặn mutation thiếu quyền. AC-S32-04: missing/error khác 0. AC-S32-05: keyboard, focus và mobile390px dùng được, không mất action chính.


## S33. Theo dõi thứ hạng và biến động

**Route:** `/rankings` · **Điều hướng:** Thứ hạng · **Ảnh:** `ui/SEO_33.png`.

**Mục tiêu:** Theo dõi snapshot theo query, location, engine và device. Người dùng chỉ thấy resource trong project/site được cấp quyền. Các vai trò đọc không được dùng action ghi chỉ vì nút hiển thị.

### Dữ liệu và bố cục chức năng

| STT | Trường/khối nội dung | Yêu cầu dữ liệu |
|---|---|---|
| 1 | Keyword | Typed; có nguồn hoặc validator; thiếu = null. |
| 2 | SERP rank | Typed; có nguồn hoặc validator; thiếu = null. |
| 3 | GSC average position | Typed; có nguồn hoặc validator; thiếu = null. |
| 4 | Scope | Typed; có nguồn hoặc validator; thiếu = null. |
| 5 | Date | Typed; có nguồn hoặc validator; thiếu = null. |
| 6 | Top N | Typed; có nguồn hoặc validator; thiếu = null. |

Các khối được bố trí theo ảnh tham chiếu, nhưng render bằng component thật. Dữ liệu lấy qua semantic/API contract; không dùng screenshot làm giao diện. Panel chi tiết mở theo resource id, có deep link để chia sẻ nội bộ đúng quyền.

### Hành vi và quy tắc riêng

Các thao tác: **Thêm bộ theo dõi; So sánh; Mở SERP; Tạo cảnh báo**.

Rank chart có trục vị trí thấp là tốt hơn và phân biệt ngoài top N với missing/error. Chọn keyword mở SERP snapshot; không nối đường qua khoảng thiếu dữ liệu mà không ghi chú.

**Invariant:** GSC average position không phải rank cố định; ngoài top N khác lỗi provider.

### Hợp đồng kết nối

`POST /rank-tracks`; `GET /rank-observations`; `POST /alerts/rules`. Prefix chung `/api/v1`. Endpoint list và filter phải giữ tenant/project/site. Job dài trả202 + job_id; UI theo dõi trạng thái, có cancel khi backend hỗ trợ. Các write dùng expected_version và Idempotency-Key; không dùng API GET để gây mutation.

### Trạng thái và kiểm tra nghiệm thu

Loading dùng skeleton; empty có hướng dẫn cấu hình; error có trace và cách xử lý. Stale cho đọc snapshot có nhãn, chặn mutation phụ thuộc. Forbidden không lộ resource. Áp dụng quy chuẩn trạng thái, focus và unsaved changes ở đầu phần này.

AC-S33-01: Mất snapshot không được chuyển thành hạng 100 hoặc tụt hạng.

AC-S33-02: Filter và deep link giữ scope. AC-S33-03: API chặn mutation thiếu quyền. AC-S33-04: missing/error khác 0. AC-S33-05: keyboard, focus và mobile390px dùng được, không mất action chính.


## S34. Hiện diện trên tìm kiếm AI

**Route:** `/ai-visibility` · **Điều hướng:** Hiện diện AI · **Ảnh:** `ui/SEO_34.png`.

**Mục tiêu:** Đo mention, citation và traffic AI theo nguồn có thể kiểm chứng. Người dùng chỉ thấy resource trong project/site được cấp quyền. Các vai trò đọc không được dùng action ghi chỉ vì nút hiển thị.

### Dữ liệu và bố cục chức năng

| STT | Trường/khối nội dung | Yêu cầu dữ liệu |
|---|---|---|
| 1 | Surface | Typed; có nguồn hoặc validator; thiếu = null. |
| 2 | Prompt set | Typed; có nguồn hoặc validator; thiếu = null. |
| 3 | Locale | Typed; có nguồn hoặc validator; thiếu = null. |
| 4 | Run | Typed; có nguồn hoặc validator; thiếu = null. |
| 5 | Citation | Typed; có nguồn hoặc validator; thiếu = null. |
| 6 | Mention | Typed; có nguồn hoặc validator; thiếu = null. |
| 7 | Referral | Typed; có nguồn hoặc validator; thiếu = null. |
| 8 | Evidence | Typed; có nguồn hoặc validator; thiếu = null. |

Các khối được bố trí theo ảnh tham chiếu, nhưng render bằng component thật. Dữ liệu lấy qua semantic/API contract; không dùng screenshot làm giao diện. Panel chi tiết mở theo resource id, có deep link để chia sẻ nội bộ đúng quyền.

### Hành vi và quy tắc riêng

Các thao tác: **Chạy mẫu; Xem câu trả lời; So sánh; Nhập báo cáo nguồn**.

Sampled run hiển thị completed/error/skipped, exact denominator và version bộ câu hỏi. Click citation mở evidence response. Native reports, sampled responses và referral là ba tab riêng.

**Invariant:** Không trình bày mẫu prompt như thị phần toàn thị trường; API model không đồng nhất UI consumer.

### Hợp đồng kết nối

`POST /prompt-sets`; `POST /visibility-runs`; `GET /visibility-results`. Prefix chung `/api/v1`. Endpoint list và filter phải giữ tenant/project/site. Job dài trả202 + job_id; UI theo dõi trạng thái, có cancel khi backend hỗ trợ. Các write dùng expected_version và Idempotency-Key; không dùng API GET để gây mutation.

### Trạng thái và kiểm tra nghiệm thu

Loading dùng skeleton; empty có hướng dẫn cấu hình; error có trace và cách xử lý. Stale cho đọc snapshot có nhãn, chặn mutation phụ thuộc. Forbidden không lộ resource. Áp dụng quy chuẩn trạng thái, focus và unsaved changes ở đầu phần này.

AC-S34-01: Provider không hỗ trợ trả null/unsupported; mẫu có denominator và version.

AC-S34-02: Filter và deep link giữ scope. AC-S34-03: API chặn mutation thiếu quyền. AC-S34-04: missing/error khác 0. AC-S34-05: keyboard, focus và mobile390px dùng được, không mất action chính.


## S35. Chuyển đổi và doanh thu SEO

**Route:** `/revenue` · **Điều hướng:** Báo cáo · **Ảnh:** `ui/SEO_35.png`.

**Mục tiêu:** Đối chiếu traffic với lead, đơn và doanh thu theo mô hình phân bổ. Người dùng chỉ thấy resource trong project/site được cấp quyền. Các vai trò đọc không được dùng action ghi chỉ vì nút hiển thị.

### Dữ liệu và bố cục chức năng

| STT | Trường/khối nội dung | Yêu cầu dữ liệu |
|---|---|---|
| 1 | GA4 sessions | Typed; có nguồn hoặc validator; thiếu = null. |
| 2 | CRM source | Typed; có nguồn hoặc validator; thiếu = null. |
| 3 | Identity | Typed; có nguồn hoặc validator; thiếu = null. |
| 4 | Orders | Typed; có nguồn hoặc validator; thiếu = null. |
| 5 | Refunds | Typed; có nguồn hoặc validator; thiếu = null. |
| 6 | Attribution | Typed; có nguồn hoặc validator; thiếu = null. |

Các khối được bố trí theo ảnh tham chiếu, nhưng render bằng component thật. Dữ liệu lấy qua semantic/API contract; không dùng screenshot làm giao diện. Panel chi tiết mở theo resource id, có deep link để chia sẻ nội bộ đúng quyền.

### Hành vi và quy tắc riêng

Các thao tác: **Chọn mô hình; Đối soát; Xem đơn; Xuất báo cáo**.

Attribution selector tạo version run mới, không sửa raw orders. Revenue table có unmatched/unknown và refund adjustments. Xem khách hàng được mask theo quyền; source credit cộng đúng giới hạn.

**Invariant:** Không gán toàn bộ doanh thu site cho SEO; organic assisted và last touch tách riêng.

### Hợp đồng kết nối

`GET /revenue`; `POST /attribution-runs`; `GET /attribution-reconciliation`. Prefix chung `/api/v1`. Endpoint list và filter phải giữ tenant/project/site. Job dài trả202 + job_id; UI theo dõi trạng thái, có cancel khi backend hỗ trợ. Các write dùng expected_version và Idempotency-Key; không dùng API GET để gây mutation.

### Trạng thái và kiểm tra nghiệm thu

Loading dùng skeleton; empty có hướng dẫn cấu hình; error có trace và cách xử lý. Stale cho đọc snapshot có nhãn, chặn mutation phụ thuộc. Forbidden không lộ resource. Áp dụng quy chuẩn trạng thái, focus và unsaved changes ở đầu phần này.

AC-S35-01: Đơn hủy/hoàn tiền cập nhật cohort; người không nối được ghi unmatched.

AC-S35-02: Filter và deep link giữ scope. AC-S35-03: API chặn mutation thiếu quyền. AC-S35-04: missing/error khác 0. AC-S35-05: keyboard, focus và mobile390px dùng được, không mất action chính.


## S36. Thử nghiệm và vòng lặp học

**Route:** `/experiments` · **Điều hướng:** AI Agent · **Ảnh:** `ui/SEO_36.png`.

**Mục tiêu:** Đánh giá thay đổi có giả thuyết, nhóm so sánh và bài học được duyệt. Người dùng chỉ thấy resource trong project/site được cấp quyền. Các vai trò đọc không được dùng action ghi chỉ vì nút hiển thị.

### Dữ liệu và bố cục chức năng

| STT | Trường/khối nội dung | Yêu cầu dữ liệu |
|---|---|---|
| 1 | Hypothesis | Typed; có nguồn hoặc validator; thiếu = null. |
| 2 | Unit | Typed; có nguồn hoặc validator; thiếu = null. |
| 3 | Baseline | Typed; có nguồn hoặc validator; thiếu = null. |
| 4 | Control | Typed; có nguồn hoặc validator; thiếu = null. |
| 5 | Window | Typed; có nguồn hoặc validator; thiếu = null. |
| 6 | Confounders | Typed; có nguồn hoặc validator; thiếu = null. |
| 7 | Result | Typed; có nguồn hoặc validator; thiếu = null. |

Các khối được bố trí theo ảnh tham chiếu, nhưng render bằng component thật. Dữ liệu lấy qua semantic/API contract; không dùng screenshot làm giao diện. Panel chi tiết mở theo resource id, có deep link để chia sẻ nội bộ đúng quyền.

### Hành vi và quy tắc riêng

Các thao tác: **Đăng ký thử nghiệm; Chạy canary; Phân tích; Duyệt bài học**.

Register experiment khóa primary metric và kế hoạch phân tích. Evaluate sớm trả insufficient_data. Duyệt lesson cần applicability scope; không tự bật policy cho tất cả sites.

**Invariant:** Không coi trước/sau là quan hệ nhân quả; chưa đủ dữ liệu phải giữ inconclusive.

### Hợp đồng kết nối

`POST /experiments`; `POST /experiments/{id}/evaluate`; `POST /lessons/{id}/review`. Prefix chung `/api/v1`. Endpoint list và filter phải giữ tenant/project/site. Job dài trả202 + job_id; UI theo dõi trạng thái, có cancel khi backend hỗ trợ. Các write dùng expected_version và Idempotency-Key; không dùng API GET để gây mutation.

### Trạng thái và kiểm tra nghiệm thu

Loading dùng skeleton; empty có hướng dẫn cấu hình; error có trace và cách xử lý. Stale cho đọc snapshot có nhãn, chặn mutation phụ thuộc. Forbidden không lộ resource. Áp dụng quy chuẩn trạng thái, focus và unsaved changes ở đầu phần này.

AC-S36-01: Bài học chỉ kích hoạt policy sau review và không vượt scope thử nghiệm.

AC-S36-02: Filter và deep link giữ scope. AC-S36-03: API chặn mutation thiếu quyền. AC-S36-04: missing/error khác 0. AC-S36-05: keyboard, focus và mobile390px dùng được, không mất action chính.


## S37. Trung tâm điều phối AI Agent

**Route:** `/agents` · **Điều hướng:** AI Agent · **Ảnh:** `ui/SEO_37.png`.

**Mục tiêu:** Phân công agent chuyên trách theo đồ thị phụ thuộc và quyền. Người dùng chỉ thấy resource trong project/site được cấp quyền. Các vai trò đọc không được dùng action ghi chỉ vì nút hiển thị.

### Dữ liệu và bố cục chức năng

| STT | Trường/khối nội dung | Yêu cầu dữ liệu |
|---|---|---|
| 1 | Agent | Typed; có nguồn hoặc validator; thiếu = null. |
| 2 | Mission | Typed; có nguồn hoặc validator; thiếu = null. |
| 3 | Tools | Typed; có nguồn hoặc validator; thiếu = null. |
| 4 | Queue | Typed; có nguồn hoặc validator; thiếu = null. |
| 5 | Evidence | Typed; có nguồn hoặc validator; thiếu = null. |
| 6 | Cost | Typed; có nguồn hoặc validator; thiếu = null. |
| 7 | State | Typed; có nguồn hoặc validator; thiếu = null. |

Các khối được bố trí theo ảnh tham chiếu, nhưng render bằng component thật. Dữ liệu lấy qua semantic/API contract; không dùng screenshot làm giao diện. Panel chi tiết mở theo resource id, có deep link để chia sẻ nội bộ đúng quyền.

### Hành vi và quy tắc riêng

Các thao tác: **Giao nhiệm vụ; Xem kế hoạch; Dừng job; Mở trace**.

Task planning hiển thị DAG, tool permissions và estimated budget trước launch. Dừng run cập nhật cancellation token; action đang unknown phải reconcile. Trace che secret/PII.

**Invariant:** Agent không được tự nâng quyền; retrieval bên ngoài không sửa system policy.

### Hợp đồng kết nối

`GET /agents`; `POST /agent-runs`; `GET /agent-runs/{id}/trace`. Prefix chung `/api/v1`. Endpoint list và filter phải giữ tenant/project/site. Job dài trả202 + job_id; UI theo dõi trạng thái, có cancel khi backend hỗ trợ. Các write dùng expected_version và Idempotency-Key; không dùng API GET để gây mutation.

### Trạng thái và kiểm tra nghiệm thu

Loading dùng skeleton; empty có hướng dẫn cấu hình; error có trace và cách xử lý. Stale cho đọc snapshot có nhãn, chặn mutation phụ thuộc. Forbidden không lộ resource. Áp dụng quy chuẩn trạng thái, focus và unsaved changes ở đầu phần này.

AC-S37-01: Supervisor chết thì worker lease hết hạn; action phải đối soát trước retry.

AC-S37-02: Filter và deep link giữ scope. AC-S37-03: API chặn mutation thiếu quyền. AC-S37-04: missing/error khác 0. AC-S37-05: keyboard, focus và mobile390px dùng được, không mất action chính.


## S38. Quyền tự động và giới hạn chi phí

**Route:** `/policies` · **Điều hướng:** Quản trị · **Ảnh:** `ui/SEO_38.png`.

**Mục tiêu:** Thiết lập quyền, giới hạn thay đổi, API và chi phí AI theo vai trò. Người dùng chỉ thấy resource trong project/site được cấp quyền. Các vai trò đọc không được dùng action ghi chỉ vì nút hiển thị.

### Dữ liệu và bố cục chức năng

| STT | Trường/khối nội dung | Yêu cầu dữ liệu |
|---|---|---|
| 1 | Role | Typed; có nguồn hoặc validator; thiếu = null. |
| 2 | Scope | Typed; có nguồn hoặc validator; thiếu = null. |
| 3 | Allowlist | Typed; có nguồn hoặc validator; thiếu = null. |
| 4 | Max changes | Typed; có nguồn hoặc validator; thiếu = null. |
| 5 | Token budget | Typed; có nguồn hoặc validator; thiếu = null. |
| 6 | Approvers | Typed; có nguồn hoặc validator; thiếu = null. |

Các khối được bố trí theo ảnh tham chiếu, nhưng render bằng component thật. Dữ liệu lấy qua semantic/API contract; không dùng screenshot làm giao diện. Panel chi tiết mở theo resource id, có deep link để chia sẻ nội bộ đúng quyền.

### Hành vi và quy tắc riêng

Các thao tác: **Mô phỏng policy; Duyệt; Kích hoạt; Thu hồi**.

Policy editor có roles, scopes, allowlist và cap. Simulate dùng historical fixtures, không phát lệnh thật. Activate cần approver khác nếu high-risk; tự agent không thể gọi endpoint cấp quyền.

**Invariant:** Thay đổi canonical/robots/redirect luôn qua quy trình rủi ro cao.

### Hợp đồng kết nối

`GET /policies`; `POST /policies/{id}/simulate`; `POST /policies/{id}/activate`. Prefix chung `/api/v1`. Endpoint list và filter phải giữ tenant/project/site. Job dài trả202 + job_id; UI theo dõi trạng thái, có cancel khi backend hỗ trợ. Các write dùng expected_version và Idempotency-Key; không dùng API GET để gây mutation.

### Trạng thái và kiểm tra nghiệm thu

Loading dùng skeleton; empty có hướng dẫn cấu hình; error có trace và cách xử lý. Stale cho đọc snapshot có nhãn, chặn mutation phụ thuộc. Forbidden không lộ resource. Áp dụng quy chuẩn trạng thái, focus và unsaved changes ở đầu phần này.

AC-S38-01: Vượt quota hoặc approval expired chặn lệnh; không dùng credential khác lách giới hạn.

AC-S38-02: Filter và deep link giữ scope. AC-S38-03: API chặn mutation thiếu quyền. AC-S38-04: missing/error khác 0. AC-S38-05: keyboard, focus và mobile390px dùng được, không mất action chính.


## S39. Cảnh báo và vận hành hệ thống

**Route:** `/operations` · **Điều hướng:** AI Agent · **Ảnh:** `ui/SEO_39.png`.

**Mục tiêu:** Giám sát lỗi, đồng bộ, xuất bản, audit và xử lý khẩn cấp. Người dùng chỉ thấy resource trong project/site được cấp quyền. Các vai trò đọc không được dùng action ghi chỉ vì nút hiển thị.

### Dữ liệu và bố cục chức năng

| STT | Trường/khối nội dung | Yêu cầu dữ liệu |
|---|---|---|
| 1 | Incident | Typed; có nguồn hoặc validator; thiếu = null. |
| 2 | Severity | Typed; có nguồn hoặc validator; thiếu = null. |
| 3 | Scope | Typed; có nguồn hoặc validator; thiếu = null. |
| 4 | Job | Typed; có nguồn hoặc validator; thiếu = null. |
| 5 | Retry state | Typed; có nguồn hoặc validator; thiếu = null. |
| 6 | Owner | Typed; có nguồn hoặc validator; thiếu = null. |
| 7 | Evidence | Typed; có nguồn hoặc validator; thiếu = null. |

Các khối được bố trí theo ảnh tham chiếu, nhưng render bằng component thật. Dữ liệu lấy qua semantic/API contract; không dùng screenshot làm giao diện. Panel chi tiết mở theo resource id, có deep link để chia sẻ nội bộ đúng quyền.

### Hành vi và quy tắc riêng

Các thao tác: **Xác nhận; Giao xử lý; Dừng automation; Đối soát; Khôi phục**.

Incident ack không giải quyết lỗi gốc. Freeze ghi durable flag và chặn trước mỗi mutation; unfreeze cần kiểm tra backlog. Unknown không có retry trực tiếp; mở reconciliation evidence.

**Invariant:** Dừng agent không tự gỡ bài đã đăng; không retry lệnh unknown trước reconcile.

### Hợp đồng kết nối

`GET /alerts`; `GET /jobs`; `POST /automation/freeze`; `GET /audit-events`. Prefix chung `/api/v1`. Endpoint list và filter phải giữ tenant/project/site. Job dài trả202 + job_id; UI theo dõi trạng thái, có cancel khi backend hỗ trợ. Các write dùng expected_version và Idempotency-Key; không dùng API GET để gây mutation.

### Trạng thái và kiểm tra nghiệm thu

Loading dùng skeleton; empty có hướng dẫn cấu hình; error có trace và cách xử lý. Stale cho đọc snapshot có nhãn, chặn mutation phụ thuộc. Forbidden không lộ resource. Áp dụng quy chuẩn trạng thái, focus và unsaved changes ở đầu phần này.

AC-S39-01: Lệnh ghi thành công nhưng mất response phải tìm remote revision trước gửi lại.

AC-S39-02: Filter và deep link giữ scope. AC-S39-03: API chặn mutation thiếu quyền. AC-S39-04: missing/error khác 0. AC-S39-05: keyboard, focus và mobile390px dùng được, không mất action chính.


## S40. Trợ lý CEO và báo cáo di động

**Route:** `/assistant` · **Điều hướng:** Báo cáo · **Ảnh:** `ui/SEO_40.png`.

**Mục tiêu:** Hỏi đáp có nguồn, báo cáo định kỳ và duyệt theo quyền trên mobile. Người dùng chỉ thấy resource trong project/site được cấp quyền. Các vai trò đọc không được dùng action ghi chỉ vì nút hiển thị.

### Dữ liệu và bố cục chức năng

| STT | Trường/khối nội dung | Yêu cầu dữ liệu |
|---|---|---|
| 1 | Question | Typed; có nguồn hoặc validator; thiếu = null. |
| 2 | Sources | Typed; có nguồn hoặc validator; thiếu = null. |
| 3 | Metric scope | Typed; có nguồn hoặc validator; thiếu = null. |
| 4 | Report | Typed; có nguồn hoặc validator; thiếu = null. |
| 5 | Approval | Typed; có nguồn hoặc validator; thiếu = null. |
| 6 | Recipient | Typed; có nguồn hoặc validator; thiếu = null. |

Các khối được bố trí theo ảnh tham chiếu, nhưng render bằng component thật. Dữ liệu lấy qua semantic/API contract; không dùng screenshot làm giao diện. Panel chi tiết mở theo resource id, có deep link để chia sẻ nội bộ đúng quyền.

### Hành vi và quy tắc riêng

Các thao tác: **Hỏi AI; Mở bằng chứng; Xuất PDF; Soạn lịch báo cáo; Xem mobile**.

Trợ lý dẫn evidence snapshot cho số liệu, tách giả thuyết và sự thật. Báo cáo scheduled cần recipient đã cấu hình/quyền; mobile approval luôn mở impact và diff trước khi confirm.

**Invariant:** AI phải dẫn snapshot và thời gian; không gửi báo cáo ra ngoài khi chưa cấu hình người nhận.

### Hợp đồng kết nối

`POST /assistant/queries`; `POST /reports`; `POST /report-schedules`. Prefix chung `/api/v1`. Endpoint list và filter phải giữ tenant/project/site. Job dài trả202 + job_id; UI theo dõi trạng thái, có cancel khi backend hỗ trợ. Các write dùng expected_version và Idempotency-Key; không dùng API GET để gây mutation.

### Trạng thái và kiểm tra nghiệm thu

Loading dùng skeleton; empty có hướng dẫn cấu hình; error có trace và cách xử lý. Stale cho đọc snapshot có nhãn, chặn mutation phụ thuộc. Forbidden không lộ resource. Áp dụng quy chuẩn trạng thái, focus và unsaved changes ở đầu phần này.

AC-S40-01: Câu hỏi không đủ dữ liệu được trả thiếu dữ liệu, không bịa tăng trưởng.

AC-S40-02: Filter và deep link giữ scope. AC-S40-03: API chặn mutation thiếu quyền. AC-S40-04: missing/error khác 0. AC-S40-05: keyboard, focus và mobile390px dùng được, không mất action chính.

