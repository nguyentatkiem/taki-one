# Đặc tả 32 màn hình và tương tác

Phần này ánh xạ trực tiếp tới 32 ảnh UI. Các route là route frontend; API có prefix /api/v1. Mọi dữ liệu minh họa phải lấy từ fixture khi code.

## Quy ước áp dụng cho mọi màn hình

Loading dùng skeleton đúng layout; empty có giải thích và CTA phù hợp; error có mã yêu cầu và retry; forbidden không lộ dữ liệu; stale có nhãn thời điểm và chặn hành động phụ thuộc. Filter lưu ở URL, selection bị xóa khi đổi scope. Mutation chống double-click và hiển thị trạng thái async. Drawer không làm mất bộ lọc trang gốc. Mọi thao tác có keyboard focus và label.

## S01 Tổng quan điều hành

**Route:** `/overview`. **Người dùng:** CEO. **Ảnh:** `UI_01.png`.

**Mục đích và bố cục:** KPI tổng hợp, xu hướng chi tiêu và doanh thu, tiến độ mục tiêu, bảng ba kênh, việc AI ưu tiên.

**Dữ liệu và binding:** `tenant_id, period, reporting_basis, currency, data_as_of`. Các ID chỉ lấy từ server; không dùng tên hiển thị làm khóa. Thành phần báo cáo nhận data_as_of, snapshot_id, reporting_basis và quyền hiện tại.

**Hành động:** Lọc phạm vi; mở nguồn chỉ số; xuất báo cáo; xem đề xuất.

**Luồng tương tác:** Đổi kỳ làm tải lại mọi card và giữ URL filter; bấm chỉ số mở công thức, nguồn và data_as_of.

**Validation và điều kiện:** Phạm vi, kỳ và cơ sở báo cáo bắt buộc; tổng tiền cùng currency; không cộng platform revenue thành doanh thu thuần.

**API nội bộ:** `GET /overview`. Mutation phải có idempotency và version nếu thay entity; request kiểm tra lại scope ở server.

**Trạng thái và lỗi:** Áp dụng loading, empty, error, forbidden và stale nêu ở đầu. Nếu phụ thuộc nền tảng chưa hỗ trợ, hiển thị lý do capability thay vì nút giả. Dữ liệu thiếu không thay bằng 0.

**Tiêu chí nghiệm thu riêng:** Với fixture 120 triệu ads, 600 triệu doanh thu, giao diện hiển thị đúng 100 khách và 120 triệu đóng góp sau ads.

**Liên kết điều hướng:** Đi từ sidebar hoặc tác vụ liên quan; quay lại giữ scope và bộ lọc. Các màn thao tác S21 đến S32 được mở từ module chính tương ứng; màn detail dùng breadcrumb.

## S02 Doanh nghiệp và thương hiệu

**Route:** `/organizations`. **Người dùng:** Chủ doanh nghiệp. **Ảnh:** `UI_02.png`.

**Mục đích và bố cục:** Cây TAKI GROUP → Taki Academy → AI Business Systems; bảng chi nhánh Hà Nội, TP HCM; thẻ người phụ trách; panel cấu hình thương hiệu.

**Dữ liệu và binding:** `name, legal_name, timezone, reporting_currency, owner_id, brand_ids`. Các ID chỉ lấy từ server; không dùng tên hiển thị làm khóa. Thành phần báo cáo nhận data_as_of, snapshot_id, reporting_basis và quyền hiện tại.

**Hành động:** Tạo thương hiệu; sửa thông tin; phân công chủ sở hữu; lưu phiên bản.

**Luồng tương tác:** Chọn node cây mở hồ sơ; sửa tạo version; chuyển owner yêu cầu quyền brand.manage.

**Validation và điều kiện:** Tên thương hiệu 2 đến 120 ký tự; owner là thành viên active; parent cùng tenant và không tạo chu trình.

**API nội bộ:** `GET,POST /organizations; PATCH /brands/{id}`. Mutation phải có idempotency và version nếu thay entity; request kiểm tra lại scope ở server.

**Trạng thái và lỗi:** Áp dụng loading, empty, error, forbidden và stale nêu ở đầu. Nếu phụ thuộc nền tảng chưa hỗ trợ, hiển thị lý do capability thay vì nút giả. Dữ liệu thiếu không thay bằng 0.

**Tiêu chí nghiệm thu riêng:** Người chỉ có quyền một brand không thấy doanh thu và tài khoản của brand khác.

**Liên kết điều hướng:** Đi từ sidebar hoặc tác vụ liên quan; quay lại giữ scope và bộ lọc. Các màn thao tác S21 đến S32 được mở từ module chính tương ứng; màn detail dùng breadcrumb.

## S03 Bộ não doanh nghiệp

**Route:** `/knowledge`. **Người dùng:** Quản lý tri thức. **Ảnh:** `UI_03.png`.

**Mục đích và bố cục:** Thư viện tài liệu, mức hoàn thiện tri thức, nguồn xác nhận, trạng thái mâu thuẫn, lịch sử cập nhật.

**Dữ liệu và binding:** `document_id, source_url, product_id, effective_from, expires_at, approval_status`. Các ID chỉ lấy từ server; không dùng tên hiển thị làm khóa. Thành phần báo cáo nhận data_as_of, snapshot_id, reporting_basis và quyền hiện tại.

**Hành động:** Nạp tài liệu; tìm kiến thức; xác minh; giải quyết mâu thuẫn; thu hồi nguồn.

**Luồng tương tác:** Nạp file tạo ingest job; trạng thái extracting/indexed không đồng nghĩa verified; conflict mở S24.

**Validation và điều kiện:** File tối đa theo policy nguồn; nguồn có quyền xem; claim cần ngày hiệu lực và trạng thái xác minh.

**API nội bộ:** `GET,POST /knowledge/documents; POST /knowledge/claims/{id}/verify`. Mutation phải có idempotency và version nếu thay entity; request kiểm tra lại scope ở server.

**Trạng thái và lỗi:** Áp dụng loading, empty, error, forbidden và stale nêu ở đầu. Nếu phụ thuộc nền tảng chưa hỗ trợ, hiển thị lý do capability thay vì nút giả. Dữ liệu thiếu không thay bằng 0.

**Tiêu chí nghiệm thu riêng:** Claim hết hạn bị loại khỏi retrieval tạo creative; tìm kiếm vẫn cho người có quyền xem lịch sử.

**Liên kết điều hướng:** Đi từ sidebar hoặc tác vụ liên quan; quay lại giữ scope và bộ lọc. Các màn thao tác S21 đến S32 được mở từ module chính tương ứng; màn detail dùng breadcrumb.

## S04 Sản phẩm và ưu đãi

**Route:** `/products`. **Người dùng:** Marketing. **Ảnh:** `UI_04.png`.

**Mục đích và bố cục:** Danh sách sản phẩm; giá bán; chi phí biến đổi; ưu đãi còn hiệu lực; năng lực phục vụ; chi tiết sản phẩm bên phải.

**Dữ liệu và binding:** `sku, name, price, variable_cost, capacity_daily, inventory, offer_expiry`. Các ID chỉ lấy từ server; không dùng tên hiển thị làm khóa. Thành phần báo cáo nhận data_as_of, snapshot_id, reporting_basis và quyền hiện tại.

**Hành động:** Thêm sản phẩm; sửa giá theo phiên bản; tạo ưu đãi; kiểm tra bằng chứng.

**Luồng tương tác:** Sửa giá tạo product version; ưu đãi mới là draft; chỉ publish khi claim và khoảng thời gian hợp lệ.

**Validation và điều kiện:** SKU duy nhất; tiền không âm; cùng currency; ngày hết ưu đãi sau ngày bắt đầu; capacity không âm.

**API nội bộ:** `GET,POST /products; POST /products/{id}/offers`. Mutation phải có idempotency và version nếu thay entity; request kiểm tra lại scope ở server.

**Trạng thái và lỗi:** Áp dụng loading, empty, error, forbidden và stale nêu ở đầu. Nếu phụ thuộc nền tảng chưa hỗ trợ, hiển thị lý do capability thay vì nút giả. Dữ liệu thiếu không thay bằng 0.

**Tiêu chí nghiệm thu riêng:** Creative dùng offer hết hạn bị chặn tại preflight dù thư viện vẫn giữ ảnh cũ.

**Liên kết điều hướng:** Đi từ sidebar hoặc tác vụ liên quan; quay lại giữ scope và bộ lọc. Các màn thao tác S21 đến S32 được mở từ module chính tương ứng; màn detail dùng breadcrumb.

## S05 KPI và ngân sách

**Route:** `/goals`. **Người dùng:** CEO và tài chính. **Ảnh:** `UI_05.png`.

**Mục đích và bố cục:** Thẻ doanh thu mục tiêu 720 triệu; khách mới 120; ngân sách 144 triệu; cây phân rã KPI; độ khả thi và thứ tự ưu tiên.

**Dữ liệu và binding:** `metric_key, source_id, target, period, scope, ceiling, priority, owner_id`. Các ID chỉ lấy từ server; không dùng tên hiển thị làm khóa. Thành phần báo cáo nhận data_as_of, snapshot_id, reporting_basis và quyền hiện tại.

**Hành động:** Tạo KPI; phân rã mục tiêu; kiểm tra khả thi; duyệt phiên bản.

**Luồng tương tác:** Tạo mục tiêu mở S25; đổi giả định tính lại feasibility; active plan chỉ đổi qua version được duyệt.

**Validation và điều kiện:** Mỗi KPI có metric, kỳ, target, source, basis và priority; close rate lớn hơn 0 và không quá 1.

**API nội bộ:** `GET,POST /goal-plans; POST /goal-plans/{id}/validate`. Mutation phải có idempotency và version nếu thay entity; request kiểm tra lại scope ở server.

**Trạng thái và lỗi:** Áp dụng loading, empty, error, forbidden và stale nêu ở đầu. Nếu phụ thuộc nền tảng chưa hỗ trợ, hiển thị lý do capability thay vì nút giả. Dữ liệu thiếu không thay bằng 0.

**Tiêu chí nghiệm thu riêng:** 720 triệu / 6 triệu = 120 khách; close rate 10% cần 1200 lead đạt; 144 triệu / 1200 = 120000 đồng.

**Liên kết điều hướng:** Đi từ sidebar hoặc tác vụ liên quan; quay lại giữ scope và bộ lọc. Các màn thao tác S21 đến S32 được mở từ module chính tương ứng; màn detail dùng breadcrumb.

## S06 Tài khoản quảng cáo

**Route:** `/ad-accounts`. **Người dùng:** Admin và vận hành. **Ảnh:** `UI_06.png`.

**Mục đích và bố cục:** Danh sách 9 tài khoản Meta TikTok Google; kết nối; quyền đọc ghi; mức tự động; đồng bộ; bộ lọc nền tảng.

**Dữ liệu và binding:** `platform, external_id, currency, timezone, connection_state, capability_snapshot`. Các ID chỉ lấy từ server; không dùng tên hiển thị làm khóa. Thành phần báo cáo nhận data_as_of, snapshot_id, reporting_basis và quyền hiện tại.

**Hành động:** Kết nối; kiểm tra quyền; mở chi tiết; thu hồi quyền ghi; ngắt kết nối.

**Luồng tương tác:** Kết nối mở S23; revoke ghi ngăn job chưa gửi; read-only vẫn xem dữ liệu trong quyền.

**Validation và điều kiện:** Account phải thuộc quyền OAuth đã cấp; không nhập tay quyền ghi; capability unknown không được bật action.

**API nội bộ:** `GET /ad-accounts; POST /connections/start; POST /ad-accounts/{id}/probe`. Mutation phải có idempotency và version nếu thay entity; request kiểm tra lại scope ở server.

**Trạng thái và lỗi:** Áp dụng loading, empty, error, forbidden và stale nêu ở đầu. Nếu phụ thuộc nền tảng chưa hỗ trợ, hiển thị lý do capability thay vì nút giả. Dữ liệu thiếu không thay bằng 0.

**Tiêu chí nghiệm thu riêng:** Tài khoản read-only không có nút ghi hoạt động; API trực tiếp từ người đó cũng bị chặn.

**Liên kết điều hướng:** Đi từ sidebar hoặc tác vụ liên quan; quay lại giữ scope và bộ lọc. Các màn thao tác S21 đến S32 được mở từ module chính tương ứng; màn detail dùng breadcrumb.

## S07 Nguồn dữ liệu

**Route:** `/data-sources`. **Người dùng:** Kỹ thuật dữ liệu. **Ảnh:** `UI_07.png`.

**Mục đích và bố cục:** Lưới kết nối Meta TikTok Google GA4 CRM đơn hàng; trạng thái; watermark; thiết lập lịch đồng bộ; sơ đồ nguồn vào kho.

**Dữ liệu và binding:** `connector_type, mapping_version, cadence, watermark, status`. Các ID chỉ lấy từ server; không dùng tên hiển thị làm khóa. Thành phần báo cáo nhận data_as_of, snapshot_id, reporting_basis và quyền hiện tại.

**Hành động:** Thêm kết nối; ánh xạ trường; đồng bộ lại; kiểm tra webhook.

**Luồng tương tác:** Đồng bộ lại tạo job có checkpoint; webhook test ghi receipt; không hiển thị secret.

**Validation và điều kiện:** Mapping trường nguồn có kiểu tương thích; currency và timezone bắt buộc; event ID ổn định.

**API nội bộ:** `GET,POST /data-sources; POST /sync-jobs`. Mutation phải có idempotency và version nếu thay entity; request kiểm tra lại scope ở server.

**Trạng thái và lỗi:** Áp dụng loading, empty, error, forbidden và stale nêu ở đầu. Nếu phụ thuộc nền tảng chưa hỗ trợ, hiển thị lý do capability thay vì nút giả. Dữ liệu thiếu không thay bằng 0.

**Tiêu chí nghiệm thu riêng:** Một event gửi hai lần chỉ tạo một record nghiệp vụ; job partial hiển thị số accepted và rejected.

**Liên kết điều hướng:** Đi từ sidebar hoặc tác vụ liên quan; quay lại giữ scope và bộ lọc. Các màn thao tác S21 đến S32 được mở từ module chính tương ứng; màn detail dùng breadcrumb.

## S08 Chất lượng dữ liệu

**Route:** `/data-quality`. **Người dùng:** Kỹ thuật và marketing. **Ảnh:** `UI_08.png`.

**Mục đích và bố cục:** Điểm chất lượng, dữ liệu trễ, lỗi trùng, đối soát chi tiêu, danh sách sự cố có người xử lý.

**Dữ liệu và binding:** `dataset_id, freshness, completeness, dedup_rate, reconciliation_delta`. Các ID chỉ lấy từ server; không dùng tên hiển thị làm khóa. Thành phần báo cáo nhận data_as_of, snapshot_id, reporting_basis và quyền hiện tại.

**Hành động:** Kiểm tra nguồn; chạy lại đồng bộ; phân công lỗi; xem ảnh hưởng quyết định.

**Luồng tương tác:** Bấm nguồn trễ mở sync history; rerun chỉ chạy phạm vi thiếu; xem các proposal đang bị chặn.

**Validation và điều kiện:** Điểm chất lượng phải có định nghĩa và drilldown; tolerance có đơn vị và policy version.

**API nội bộ:** `GET /data-quality; POST /incidents/{id}/assign`. Mutation phải có idempotency và version nếu thay entity; request kiểm tra lại scope ở server.

**Trạng thái và lỗi:** Áp dụng loading, empty, error, forbidden và stale nêu ở đầu. Nếu phụ thuộc nền tảng chưa hỗ trợ, hiển thị lý do capability thay vì nút giả. Dữ liệu thiếu không thay bằng 0.

**Tiêu chí nghiệm thu riêng:** Nguồn conversion trễ chặn scale phụ thuộc nguồn đó, nhưng không ngừng đọc trạng thái các tài khoản khác.

**Liên kết điều hướng:** Đi từ sidebar hoặc tác vụ liên quan; quay lại giữ scope và bộ lọc. Các màn thao tác S21 đến S32 được mở từ module chính tương ứng; màn detail dùng breadcrumb.

## S09 Quản lý chiến dịch

**Route:** `/campaigns`. **Người dùng:** Người chạy quảng cáo. **Ảnh:** `UI_09.png`.

**Mục đích và bố cục:** Bảng campaign đa nền tảng với chi tiêu, lead đạt, khách mới, CPA, quyền tự động và trạng thái phân phối.

**Dữ liệu và binding:** `campaign_id, objective, status, budget, qualified_leads, new_customers, spend`. Các ID chỉ lấy từ server; không dùng tên hiển thị làm khóa. Thành phần báo cáo nhận data_as_of, snapshot_id, reporting_basis và quyền hiện tại.

**Hành động:** Lọc; tùy chỉnh cột; xem chi tiết; tạo chiến dịch; chuẩn bị tạm dừng.

**Luồng tương tác:** Chọn hàng mở S10; bulk action tạo kế hoạch với danh sách target rõ ràng; chưa mutate từ checkbox.

**Validation và điều kiện:** Filter qua allowlist; mỗi campaign có hierarchy đúng kênh; metric không hỗ trợ là N/A.

**API nội bộ:** `GET /campaigns; POST /action-plans`. Mutation phải có idempotency và version nếu thay entity; request kiểm tra lại scope ở server.

**Trạng thái và lỗi:** Áp dụng loading, empty, error, forbidden và stale nêu ở đầu. Nếu phụ thuộc nền tảng chưa hỗ trợ, hiển thị lý do capability thay vì nút giả. Dữ liệu thiếu không thay bằng 0.

**Tiêu chí nghiệm thu riêng:** Bộ lọc nền tảng không thay đổi tổng hàng ngoài scope; bulk pause cần quyền từng target.

**Liên kết điều hướng:** Đi từ sidebar hoặc tác vụ liên quan; quay lại giữ scope và bộ lọc. Các màn thao tác S21 đến S32 được mở từ module chính tương ứng; màn detail dùng breadcrumb.

## S10 Chi tiết hiệu quả

**Route:** `/campaigns/:id`. **Người dùng:** Marketing analyst. **Ảnh:** `UI_10.png`.

**Mục đích và bố cục:** Trang hồ sơ campaign, tabs Tổng quan/Nhóm quảng cáo/Mẫu/Lịch sử; biểu đồ; bảng mẫu; panel chẩn đoán AI.

**Dữ liệu và binding:** `campaign_id, segment, attribution_window, cohort, metrics, change_events`. Các ID chỉ lấy từ server; không dùng tên hiển thị làm khóa. Thành phần báo cáo nhận data_as_of, snapshot_id, reporting_basis và quyền hiện tại.

**Hành động:** Drill down; so sánh giai đoạn; xem mẫu; mở đề xuất; kiểm tra cấu hình.

**Luồng tương tác:** Tab mẫu đọc cấp ad; lịch sử thể hiện human/native/system changes; xem đề xuất mở S26.

**Validation và điều kiện:** So sánh cùng metric definition và attribution; khoảng ngày hợp lệ; data maturity hiển thị.

**API nội bộ:** `GET /campaigns/{id}; GET /campaigns/{id}/performance`. Mutation phải có idempotency và version nếu thay entity; request kiểm tra lại scope ở server.

**Trạng thái và lỗi:** Áp dụng loading, empty, error, forbidden và stale nêu ở đầu. Nếu phụ thuộc nền tảng chưa hỗ trợ, hiển thị lý do capability thay vì nút giả. Dữ liệu thiếu không thay bằng 0.

**Tiêu chí nghiệm thu riêng:** Một human edit thay budget làm proposal trước đó stale và không thể áp dụng.

**Liên kết điều hướng:** Đi từ sidebar hoặc tác vụ liên quan; quay lại giữ scope và bộ lọc. Các màn thao tác S21 đến S32 được mở từ module chính tương ứng; màn detail dùng breadcrumb.

## S11 Phễu và doanh thu

**Route:** `/revenue`. **Người dùng:** CEO và sales. **Ảnh:** `UI_11.png`.

**Mục đích và bố cục:** Phễu 1000 lead đạt → 100 khách mới; doanh thu thuần 600 triệu; bảng đối soát; tabs Nền tảng/CRM/Phân bổ nội bộ.

**Dữ liệu và binding:** `lead_id, order_id, net_revenue, attribution_model, unmatched_amount`. Các ID chỉ lấy từ server; không dùng tên hiển thị làm khóa. Thành phần báo cáo nhận data_as_of, snapshot_id, reporting_basis và quyền hiện tại.

**Hành động:** Đổi cơ sở báo cáo; xem giao dịch; xử lý chưa gán; kiểm tra hoàn hủy.

**Luồng tương tác:** Đổi tab nền tảng/CRM/nội bộ đổi basis có nhãn; unmatched dẫn tới queue xử lý.

**Validation và điều kiện:** Đơn hàng unique theo source; refund khấu trừ đúng kỳ/cách ghi nhận; sum attribution weight không vượt 1.

**API nội bộ:** `GET /revenue/funnel; GET /revenue/reconciliation`. Mutation phải có idempotency và version nếu thay entity; request kiểm tra lại scope ở server.

**Trạng thái và lỗi:** Áp dụng loading, empty, error, forbidden và stale nêu ở đầu. Nếu phụ thuộc nền tảng chưa hỗ trợ, hiển thị lý do capability thay vì nút giả. Dữ liệu thiếu không thay bằng 0.

**Tiêu chí nghiệm thu riêng:** Một order hai platform tự nhận vẫn chỉ tạo một order và một giá trị net trong business view.

**Liên kết điều hướng:** Đi từ sidebar hoặc tác vụ liên quan; quay lại giữ scope và bộ lọc. Các màn thao tác S21 đến S32 được mở từ module chính tương ứng; màn detail dùng breadcrumb.

## S12 Trung tâm cảnh báo

**Route:** `/alerts`. **Người dùng:** Marketing và vận hành. **Ảnh:** `UI_12.png`.

**Mục đích và bố cục:** Danh sách cảnh báo theo mức độ, chủ sở hữu, thời gian; panel chi tiết lỗi tracking với bằng chứng và đề xuất xử lý.

**Dữ liệu và binding:** `severity, entity_id, rule_id, dedupe_key, assignee_id, state`. Các ID chỉ lấy từ server; không dùng tên hiển thị làm khóa. Thành phần báo cáo nhận data_as_of, snapshot_id, reporting_basis và quyền hiện tại.

**Hành động:** Nhận xử lý; phân công; tạm ẩn theo thời hạn; xử lý; mở nguồn.

**Luồng tương tác:** Chọn cảnh báo hiện evidence và timeline; nhận xử lý cập nhật trạng thái, không tự chạy đề xuất.

**Validation và điều kiện:** Assignee thuộc scope; snooze phải có hết hạn; resolve cần lý do hoặc bằng chứng tự xác minh.

**API nội bộ:** `GET /alerts; PATCH /alerts/{id}`. Mutation phải có idempotency và version nếu thay entity; request kiểm tra lại scope ở server.

**Trạng thái và lỗi:** Áp dụng loading, empty, error, forbidden và stale nêu ở đầu. Nếu phụ thuộc nền tảng chưa hỗ trợ, hiển thị lý do capability thay vì nút giả. Dữ liệu thiếu không thay bằng 0.

**Tiêu chí nghiệm thu riêng:** Cùng fingerprint lặp ba lần tăng count thay vì gửi ba thông báo độc lập.

**Liên kết điều hướng:** Đi từ sidebar hoặc tác vụ liên quan; quay lại giữ scope và bộ lọc. Các màn thao tác S21 đến S32 được mở từ module chính tương ứng; màn detail dùng breadcrumb.

## S13 Đề xuất và phê duyệt

**Route:** `/recommendations`. **Người dùng:** Người duyệt. **Ảnh:** `UI_13.png`.

**Mục đích và bố cục:** Danh sách đề xuất với ưu tiên, căn cứ, tác động ngân sách, độ tin cậy; bảng thay đổi trước/sau; trạng thái chờ duyệt.

**Dữ liệu và binding:** `proposal_id, evidence_snapshot, diff, estimated_impact, expires_at, approval_policy`. Các ID chỉ lấy từ server; không dùng tên hiển thị làm khóa. Thành phần báo cáo nhận data_as_of, snapshot_id, reporting_basis và quyền hiện tại.

**Hành động:** Xem bằng chứng; duyệt; từ chối có lý do; yêu cầu sửa; mô phỏng.

**Luồng tương tác:** Bấm hàng mở S26; duyệt theo item; từ chối ghi lý do; bulk duyệt tính tổng budget delta.

**Validation và điều kiện:** Proposal còn hạn; payload hash và config version khớp; approver đúng policy.

**API nội bộ:** `GET /recommendations; POST /approvals`. Mutation phải có idempotency và version nếu thay entity; request kiểm tra lại scope ở server.

**Trạng thái và lỗi:** Áp dụng loading, empty, error, forbidden và stale nêu ở đầu. Nếu phụ thuộc nền tảng chưa hỗ trợ, hiển thị lý do capability thay vì nút giả. Dữ liệu thiếu không thay bằng 0.

**Tiêu chí nghiệm thu riêng:** Đổi after sau khi duyệt làm approval mất hiệu lực; không có action được gửi với hash khác.

**Liên kết điều hướng:** Đi từ sidebar hoặc tác vụ liên quan; quay lại giữ scope và bộ lọc. Các màn thao tác S21 đến S32 được mở từ module chính tương ứng; màn detail dùng breadcrumb.

## S14 Quy tắc tự động

**Route:** `/automation`. **Người dùng:** Admin và người vận hành. **Ảnh:** `UI_14.png`.

**Mục đích và bố cục:** Danh sách quy tắc; chế độ quan sát/đề xuất/tự động; visual rule builder; giới hạn tăng và thời gian chờ.

**Dữ liệu và binding:** `condition_dsl, action_template, scope, cooldown, max_delta, budget_guard`. Các ID chỉ lấy từ server; không dùng tên hiển thị làm khóa. Thành phần báo cáo nhận data_as_of, snapshot_id, reporting_basis và quyền hiện tại.

**Hành động:** Tạo quy tắc; kiểm tra xung đột; chạy thử; bật theo quyền; tắt quy tắc.

**Luồng tương tác:** Quy tắc mới mặc định shadow; simulate đưa evidence; bật active qua quyền được giao.

**Validation và điều kiện:** DSL typed; không script tùy ý; cooldown dương; action nằm trong policy; không hai controller cùng target.

**API nội bộ:** `GET,POST /automation-rules; POST /automation-rules/{id}/simulate`. Mutation phải có idempotency và version nếu thay entity; request kiểm tra lại scope ở server.

**Trạng thái và lỗi:** Áp dụng loading, empty, error, forbidden và stale nêu ở đầu. Nếu phụ thuộc nền tảng chưa hỗ trợ, hiển thị lý do capability thay vì nút giả. Dữ liệu thiếu không thay bằng 0.

**Tiêu chí nghiệm thu riêng:** Điều kiện true nhưng data gate failed thì rule bị blocked, không gửi mutation.

**Liên kết điều hướng:** Đi từ sidebar hoặc tác vụ liên quan; quay lại giữ scope và bộ lọc. Các màn thao tác S21 đến S32 được mở từ module chính tương ứng; màn detail dùng breadcrumb.

## S15 Điều phối ngân sách

**Route:** `/allocation`. **Người dùng:** CEO và marketing lead. **Ảnh:** `UI_15.png`.

**Mục đích và bố cục:** Ngân sách kế hoạch 144 triệu; đã chi 120 triệu; ba kênh; phân bổ hiện tại/đề xuất; phần thử nghiệm; dự báo theo khoảng.

**Dữ liệu và binding:** `portfolio_id, envelope, channel_min, channel_max, reserved_amount, scenario_id`. Các ID chỉ lấy từ server; không dùng tên hiển thị làm khóa. Thành phần báo cáo nhận data_as_of, snapshot_id, reporting_basis và quyền hiện tại.

**Hành động:** Tạo phương án; khóa một kênh; so sánh kịch bản; gửi duyệt; xem tiến độ.

**Luồng tương tác:** Kéo tỷ lệ tạo scenario chưa áp dụng; simulate mở S28; gửi duyệt sinh saga plan.

**Validation và điều kiện:** Tổng allocation trong envelope; từng kênh min/max; giữ thử nghiệm và commitments.

**API nội bộ:** `GET /allocations; POST /allocation-scenarios`. Mutation phải có idempotency và version nếu thay entity; request kiểm tra lại scope ở server.

**Trạng thái và lỗi:** Áp dụng loading, empty, error, forbidden và stale nêu ở đầu. Nếu phụ thuộc nền tảng chưa hỗ trợ, hiển thị lý do capability thay vì nút giả. Dữ liệu thiếu không thay bằng 0.

**Tiêu chí nghiệm thu riêng:** Giảm kênh A thành công và tăng B thất bại phải hiện partial với từng operation.

**Liên kết điều hướng:** Đi từ sidebar hoặc tác vụ liên quan; quay lại giữ scope và bộ lọc. Các màn thao tác S21 đến S32 được mở từ module chính tương ứng; màn detail dùng breadcrumb.

## S16 Xưởng nội dung

**Route:** `/creatives`. **Người dùng:** Content và thiết kế. **Ảnh:** `UI_16.png`.

**Mục đích và bố cục:** Thư viện ảnh video, bộ lọc hook/thông điệp/sản phẩm; trạng thái bản nháp/đã duyệt; panel AI brief.

**Dữ liệu và binding:** `creative_id, product_id, hook_tag, claims, asset_rights, version, status`. Các ID chỉ lấy từ server; không dùng tên hiển thị làm khóa. Thành phần báo cáo nhận data_as_of, snapshot_id, reporting_basis và quyền hiện tại.

**Hành động:** Tạo ý tưởng; tạo brief; tải tài sản; so sánh biến thể; gửi duyệt.

**Luồng tương tác:** Bấm mẫu mở S29; tạo ý tưởng thành brief; upload không tự duyệt; lọc hook và product giữ scope.

**Validation và điều kiện:** Tài sản có quyền; claim có nguồn; format theo capability; file scan trước preview.

**API nội bộ:** `GET,POST /creatives; POST /creative-briefs`. Mutation phải có idempotency và version nếu thay entity; request kiểm tra lại scope ở server.

**Trạng thái và lỗi:** Áp dụng loading, empty, error, forbidden và stale nêu ở đầu. Nếu phụ thuộc nền tảng chưa hỗ trợ, hiển thị lý do capability thay vì nút giả. Dữ liệu thiếu không thay bằng 0.

**Tiêu chí nghiệm thu riêng:** Version được duyệt vẫn bất biến; sửa một chữ tạo version draft mới.

**Liên kết điều hướng:** Đi từ sidebar hoặc tác vụ liên quan; quay lại giữ scope và bộ lọc. Các màn thao tác S21 đến S32 được mở từ module chính tương ứng; màn detail dùng breadcrumb.

## S17 Tạo chiến dịch

**Route:** `/campaign-builder`. **Người dùng:** Người vận hành. **Ảnh:** `UI_17.png`.

**Mục đích và bố cục:** Wizard Mục tiêu → Tài khoản → Ngân sách → Nội dung → Kiểm tra; form mục tiêu và sản phẩm; summary cố định.

**Dữ liệu và binding:** `goal_plan_id, account_id, objective, schedule, budget, creative_ids, tracking`. Các ID chỉ lấy từ server; không dùng tên hiển thị làm khóa. Thành phần báo cáo nhận data_as_of, snapshot_id, reporting_basis và quyền hiện tại.

**Hành động:** Lưu nháp; kiểm tra khả năng API; tiếp tục; xem trước; tạo kế hoạch xuất bản.

**Luồng tương tác:** Lưu từng bước; đổi account invalidates fields; bước review mở S30.

**Validation và điều kiện:** Goal active; account compatible; budget đúng currency; lịch chạy timezone rõ; không quá envelope.

**API nội bộ:** `POST /campaign-drafts; POST /campaign-drafts/{id}/validate`. Mutation phải có idempotency và version nếu thay entity; request kiểm tra lại scope ở server.

**Trạng thái và lỗi:** Áp dụng loading, empty, error, forbidden và stale nêu ở đầu. Nếu phụ thuộc nền tảng chưa hỗ trợ, hiển thị lý do capability thay vì nút giả. Dữ liệu thiếu không thay bằng 0.

**Tiêu chí nghiệm thu riêng:** Reload sau bước ba giữ draft; publish không xảy ra khi người dùng chỉ nhấn Tiếp tục.

**Liên kết điều hướng:** Đi từ sidebar hoặc tác vụ liên quan; quay lại giữ scope và bộ lọc. Các màn thao tác S21 đến S32 được mở từ module chính tương ứng; màn detail dùng breadcrumb.

## S18 Thử nghiệm và học tập

**Route:** `/experiments`. **Người dùng:** Analyst và marketing. **Ảnh:** `UI_18.png`.

**Mục đích và bố cục:** Thử nghiệm hook A/B; mức đủ dữ liệu; kết quả; kho bài học theo trạng thái ứng viên/đã xác nhận.

**Dữ liệu và binding:** `hypothesis, primary_metric, guardrail, allocation, sample_plan, result_state`. Các ID chỉ lấy từ server; không dùng tên hiển thị làm khóa. Thành phần báo cáo nhận data_as_of, snapshot_id, reporting_basis và quyền hiện tại.

**Hành động:** Tạo thử nghiệm; theo dõi; kết luận; đề xuất cập nhật playbook.

**Luồng tương tác:** Bấm experiment xem variants; can thiệp đánh dấu contaminated; kết luận có evidence.

**Validation và điều kiện:** Primary metric và stopping rule trước khi chạy; kiểu thử nghiệm rõ; minimum data riêng theo design.

**API nội bộ:** `GET,POST /experiments; POST /lessons/{id}/promote`. Mutation phải có idempotency và version nếu thay entity; request kiểm tra lại scope ở server.

**Trạng thái và lỗi:** Áp dụng loading, empty, error, forbidden và stale nêu ở đầu. Nếu phụ thuộc nền tảng chưa hỗ trợ, hiển thị lý do capability thay vì nút giả. Dữ liệu thiếu không thay bằng 0.

**Tiêu chí nghiệm thu riêng:** Mẫu B có hai conversion tốt hơn không tự gắn thắng khi sample plan chưa đạt.

**Liên kết điều hướng:** Đi từ sidebar hoặc tác vụ liên quan; quay lại giữ scope và bộ lọc. Các màn thao tác S21 đến S32 được mở từ module chính tương ứng; màn detail dùng breadcrumb.

## S19 Trợ lý AI và báo cáo

**Route:** `/assistant`. **Người dùng:** CEO. **Ảnh:** `UI_19.png`.

**Mục đích và bố cục:** Hội thoại tiếng Việt; câu hỏi tại sao CPA tăng; trả lời có nguồn; thẻ hành động cần duyệt; danh sách báo cáo định kỳ.

**Dữ liệu và binding:** `thread_id, scope, query, citations, action_draft, report_schedule`. Các ID chỉ lấy từ server; không dùng tên hiển thị làm khóa. Thành phần báo cáo nhận data_as_of, snapshot_id, reporting_basis và quyền hiện tại.

**Hành động:** Hỏi dữ liệu; mở nguồn; tạo báo cáo; chuẩn bị hành động; xuất tài liệu.

**Luồng tương tác:** Chat stream có trạng thái; action card chỉ chuẩn bị đề xuất; report tải theo quyền.

**Validation và điều kiện:** Truy vấn giữ scope người hỏi; câu trả lời có source refs; câu mơ hồ không biến thành lệnh tiền.

**API nội bộ:** `POST /assistant/messages; POST /reports`. Mutation phải có idempotency và version nếu thay entity; request kiểm tra lại scope ở server.

**Trạng thái và lỗi:** Áp dụng loading, empty, error, forbidden và stale nêu ở đầu. Nếu phụ thuộc nền tảng chưa hỗ trợ, hiển thị lý do capability thay vì nút giả. Dữ liệu thiếu không thay bằng 0.

**Tiêu chí nghiệm thu riêng:** Hỏi tăng mạnh ngân sách dẫn tới làm rõ giá trị, không gửi mutation trực tiếp.

**Liên kết điều hướng:** Đi từ sidebar hoặc tác vụ liên quan; quay lại giữ scope và bộ lọc. Các màn thao tác S21 đến S32 được mở từ module chính tương ứng; màn detail dùng breadcrumb.

## S20 Quản trị và nhật ký

**Route:** `/settings`. **Người dùng:** Admin và kiểm toán. **Ảnh:** `UI_20.png`.

**Mục đích và bố cục:** Tabs Thành viên/Phân quyền/Nhật ký/Bảo mật; ma trận quyền và activity timeline; tìm theo request ID.

**Dữ liệu và binding:** `membership_id, role, scope, policy_version, audit_event_id, retention`. Các ID chỉ lấy từ server; không dùng tên hiển thị làm khóa. Thành phần báo cáo nhận data_as_of, snapshot_id, reporting_basis và quyền hiện tại.

**Hành động:** Mời người dùng; gán quyền; thu hồi quyền; xuất nhật ký; cấu hình lưu trữ.

**Luồng tương tác:** Mời qua email example trong demo; role change cập nhật permission cache; audit xuất theo quyền.

**Validation và điều kiện:** Role và account scope độc lập; không tự nâng quyền; nhật ký append-only.

**API nội bộ:** `GET /memberships; PATCH /memberships/{id}; GET /audit-events`. Mutation phải có idempotency và version nếu thay entity; request kiểm tra lại scope ở server.

**Trạng thái và lỗi:** Áp dụng loading, empty, error, forbidden và stale nêu ở đầu. Nếu phụ thuộc nền tảng chưa hỗ trợ, hiển thị lý do capability thay vì nút giả. Dữ liệu thiếu không thay bằng 0.

**Tiêu chí nghiệm thu riêng:** Auditor không sửa log bằng UI hay API; user bị revoke không tiếp tục approve qua tab cũ.

**Liên kết điều hướng:** Đi từ sidebar hoặc tác vụ liên quan; quay lại giữ scope và bộ lọc. Các màn thao tác S21 đến S32 được mở từ module chính tương ứng; màn detail dùng breadcrumb.

## S21 Đăng nhập và chọn doanh nghiệp

**Route:** `/login`. **Người dùng:** Tất cả người dùng. **Ảnh:** `UI_21.png`.

**Mục đích và bố cục:** Màn hình đăng nhập sạch, thương hiệu TAKI, đăng nhập SSO hoặc email, lựa chọn doanh nghiệp sau xác thực.

**Dữ liệu và binding:** `email, auth_method, tenant_id, session`. Các ID chỉ lấy từ server; không dùng tên hiển thị làm khóa. Thành phần báo cáo nhận data_as_of, snapshot_id, reporting_basis và quyền hiện tại.

**Hành động:** Đăng nhập; SSO; quên mật khẩu; chọn workspace.

**Luồng tương tác:** SSO theo provider; lỗi login không tiết lộ tài khoản tồn tại; quay lại URL an toàn sau login.

**Validation và điều kiện:** Email đúng định dạng; login rate limit; session cookie secure; chọn tenant từ membership active.

**API nội bộ:** `POST /auth/session; GET /me/workspaces`. Mutation phải có idempotency và version nếu thay entity; request kiểm tra lại scope ở server.

**Trạng thái và lỗi:** Áp dụng loading, empty, error, forbidden và stale nêu ở đầu. Nếu phụ thuộc nền tảng chưa hỗ trợ, hiển thị lý do capability thay vì nút giả. Dữ liệu thiếu không thay bằng 0.

**Tiêu chí nghiệm thu riêng:** User thuộc hai tenant chọn workspace rõ, không vô tình ghép dữ liệu cả hai.

**Liên kết điều hướng:** Đi từ sidebar hoặc tác vụ liên quan; quay lại giữ scope và bộ lọc. Các màn thao tác S21 đến S32 được mở từ module chính tương ứng; màn detail dùng breadcrumb.

## S22 Thiết lập doanh nghiệp lần đầu

**Route:** `/onboarding`. **Người dùng:** Chủ doanh nghiệp. **Ảnh:** `UI_22.png`.

**Mục đích và bố cục:** Checklist sáu bước, biểu mẫu doanh nghiệp, múi giờ Asia/Ho_Chi_Minh, tiền tệ VND, progress 2/6.

**Dữ liệu và binding:** `organization_name, sector, timezone, currency, owner`. Các ID chỉ lấy từ server; không dùng tên hiển thị làm khóa. Thành phần báo cáo nhận data_as_of, snapshot_id, reporting_basis và quyền hiện tại.

**Hành động:** Lưu và tiếp tục; bỏ qua bước tùy chọn; xem việc còn thiếu.

**Luồng tương tác:** Stepper lưu tiến độ; skip giữ checklist còn thiếu; hoàn tất chỉ bật observation mặc định.

**Validation và điều kiện:** Tên, ngành, timezone, currency bắt buộc; không coi skip kết nối là đã hoàn thành dữ liệu.

**API nội bộ:** `POST /onboarding; PATCH /onboarding/{id}`. Mutation phải có idempotency và version nếu thay entity; request kiểm tra lại scope ở server.

**Trạng thái và lỗi:** Áp dụng loading, empty, error, forbidden và stale nêu ở đầu. Nếu phụ thuộc nền tảng chưa hỗ trợ, hiển thị lý do capability thay vì nút giả. Dữ liệu thiếu không thay bằng 0.

**Tiêu chí nghiệm thu riêng:** Doanh nghiệp chưa có CRM vẫn vào được app nhưng profitability và quality optimization ghi chưa đủ dữ liệu.

**Liên kết điều hướng:** Đi từ sidebar hoặc tác vụ liên quan; quay lại giữ scope và bộ lọc. Các màn thao tác S21 đến S32 được mở từ module chính tương ứng; màn detail dùng breadcrumb.

## S23 Kết nối tài khoản và kiểm tra quyền

**Route:** `/connections/new`. **Người dùng:** Admin. **Ảnh:** `UI_23.png`.

**Mục đích và bố cục:** Modal hoặc workspace kết nối ba nền tảng; chọn tài khoản; quyền đọc/ghi; kết quả kiểm tra quyền; CTA chỉ đọc.

**Dữ liệu và binding:** `provider, state, account_ids, requested_capabilities, probe_result`. Các ID chỉ lấy từ server; không dùng tên hiển thị làm khóa. Thành phần báo cáo nhận data_as_of, snapshot_id, reporting_basis và quyền hiện tại.

**Hành động:** Ủy quyền chính thức; chọn tài khoản; kiểm tra; xác nhận.

**Luồng tương tác:** Callback nối tiếp probe; chọn scope; xác nhận quyền; failure giữ trạng thái chưa kết nối.

**Validation và điều kiện:** OAuth state hợp lệ; scope đọc/ghi tách; account list lấy từ provider; token không ra client.

**API nội bộ:** `POST /connections/start; POST /connections/{id}/probe`. Mutation phải có idempotency và version nếu thay entity; request kiểm tra lại scope ở server.

**Trạng thái và lỗi:** Áp dụng loading, empty, error, forbidden và stale nêu ở đầu. Nếu phụ thuộc nền tảng chưa hỗ trợ, hiển thị lý do capability thay vì nút giả. Dữ liệu thiếu không thay bằng 0.

**Tiêu chí nghiệm thu riêng:** Từ chối quyền ghi vẫn có thể kết nối đọc nếu provider hỗ trợ và policy cho phép.

**Liên kết điều hướng:** Đi từ sidebar hoặc tác vụ liên quan; quay lại giữ scope và bộ lọc. Các màn thao tác S21 đến S32 được mở từ module chính tương ứng; màn detail dùng breadcrumb.

## S24 Giải quyết mâu thuẫn tri thức

**Route:** `/knowledge/conflicts/:id`. **Người dùng:** Người xác minh. **Ảnh:** `UI_24.png`.

**Mục đích và bố cục:** So sánh hai nguồn giá 5,9 triệu và 6 triệu, ngày hiệu lực và file gốc; chọn thông tin đúng; ghi lý do.

**Dữ liệu và binding:** `claim_id, source_a, source_b, resolution, effective_at, reviewer`. Các ID chỉ lấy từ server; không dùng tên hiển thị làm khóa. Thành phần báo cáo nhận data_as_of, snapshot_id, reporting_basis và quyền hiện tại.

**Hành động:** Mở nguồn; xác nhận nguồn; yêu cầu bổ sung; lưu phiên bản.

**Luồng tương tác:** Chọn claim đúng và lý do; lưu resolution tạo version; thông báo creative phụ thuộc cần kiểm tra lại.

**Validation và điều kiện:** Nguồn A/B có provenance; effective date hợp lệ; reviewer có quyền xác minh.

**API nội bộ:** `POST /knowledge/conflicts/{id}/resolve`. Mutation phải có idempotency và version nếu thay entity; request kiểm tra lại scope ở server.

**Trạng thái và lỗi:** Áp dụng loading, empty, error, forbidden và stale nêu ở đầu. Nếu phụ thuộc nền tảng chưa hỗ trợ, hiển thị lý do capability thay vì nút giả. Dữ liệu thiếu không thay bằng 0.

**Tiêu chí nghiệm thu riêng:** Không được chọn đồng thời hai mức giá cùng khoảng hiệu lực cho cùng SKU mà không có điều kiện phân biệt.

**Liên kết điều hướng:** Đi từ sidebar hoặc tác vụ liên quan; quay lại giữ scope và bộ lọc. Các màn thao tác S21 đến S32 được mở từ module chính tương ứng; màn detail dùng breadcrumb.

## S25 Nhập và phân rã KPI

**Route:** `/goals/new`. **Người dùng:** CEO và tài chính. **Ảnh:** `UI_25.png`.

**Mục đích và bố cục:** Form mục tiêu 720 triệu, 120 khách mới, ngân sách 144 triệu; giả định AOV6 triệu, chốt10%; phân rã 1200 lead đạt.

**Dữ liệu và binding:** `targets, assumptions, attribution_basis, source_ids, priorities`. Các ID chỉ lấy từ server; không dùng tên hiển thị làm khóa. Thành phần báo cáo nhận data_as_of, snapshot_id, reporting_basis và quyền hiện tại.

**Hành động:** Nhập yêu cầu tự nhiên; tính ngược; sửa giả định; kiểm tra; lưu bản nháp.

**Luồng tương tác:** Parse tự nhiên tạo nháp; chỉnh giả định tính lại; lưu sau validation; activate cần duyệt.

**Validation và điều kiện:** Số tiền dương; close rate trong (0,1]; source/basis không trống; phân biệt lead thô và lead đạt.

**API nội bộ:** `POST /goal-plans/parse; POST /goal-plans/{id}/validate`. Mutation phải có idempotency và version nếu thay entity; request kiểm tra lại scope ở server.

**Trạng thái và lỗi:** Áp dụng loading, empty, error, forbidden và stale nêu ở đầu. Nếu phụ thuộc nền tảng chưa hỗ trợ, hiển thị lý do capability thay vì nút giả. Dữ liệu thiếu không thay bằng 0.

**Tiêu chí nghiệm thu riêng:** KPI không khả thi có thể lưu draft nhưng không được kích hoạt điều phối portfolio.

**Liên kết điều hướng:** Đi từ sidebar hoặc tác vụ liên quan; quay lại giữ scope và bộ lọc. Các màn thao tác S21 đến S32 được mở từ module chính tương ứng; màn detail dùng breadcrumb.

## S26 Chi tiết quyết định tối ưu

**Route:** `/recommendations/:id`. **Người dùng:** Người duyệt. **Ảnh:** `UI_26.png`.

**Mục đích và bố cục:** Đề xuất ngân sách Meta 2 triệu/ngày → 2,2 triệu/ngày; căn cứ; kiểm tra dữ liệu; giới hạn; nút duyệt.

**Dữ liệu và binding:** `before, after, snapshot_hash, budget_delta, confidence, expires_at`. Các ID chỉ lấy từ server; không dùng tên hiển thị làm khóa. Thành phần báo cáo nhận data_as_of, snapshot_id, reporting_basis và quyền hiện tại.

**Hành động:** Kiểm tra snapshot; duyệt; từ chối; xem chính sách; theo dõi lệnh.

**Luồng tương tác:** Duyệt gửi approval gắn payload; theo dõi operation; từ chối không làm đổi cấu hình.

**Validation và điều kiện:** Before/after hash; expiry; approval role; evidence maturity; reservation khả dụng.

**API nội bộ:** `POST /approvals; GET /action-plans/{id}`. Mutation phải có idempotency và version nếu thay entity; request kiểm tra lại scope ở server.

**Trạng thái và lỗi:** Áp dụng loading, empty, error, forbidden và stale nêu ở đầu. Nếu phụ thuộc nền tảng chưa hỗ trợ, hiển thị lý do capability thay vì nút giả. Dữ liệu thiếu không thay bằng 0.

**Tiêu chí nghiệm thu riêng:** Budget 2 triệu lên 2,2 triệu là tăng 10%; hiển thị 200000/ngày, không khẳng định đó là tổng chi thêm tháng.

**Liên kết điều hướng:** Đi từ sidebar hoặc tác vụ liên quan; quay lại giữ scope và bộ lọc. Các màn thao tác S21 đến S32 được mở từ module chính tương ứng; màn detail dùng breadcrumb.

## S27 Thiết lập quyền tự động của AI

**Route:** `/automation/policies/new`. **Người dùng:** Admin và CEO. **Ảnh:** `UI_27.png`.

**Mục đích và bố cục:** Bốn chế độ; matrix hành động; trần chi tiêu; mức tăng tối đa; cooldown; phạm vi tài khoản; nút lưu.

**Dữ liệu và binding:** `autonomy_level, allowed_actions, max_daily_spend, max_delta, cooldown, scope`. Các ID chỉ lấy từ server; không dùng tên hiển thị làm khóa. Thành phần báo cáo nhận data_as_of, snapshot_id, reporting_basis và quyền hiện tại.

**Hành động:** Chọn quyền; mô phỏng; kiểm tra xung đột; phê duyệt policy.

**Luồng tương tác:** Chọn cấp rồi chọn hành động; chạy shadow; duyệt version; không bật portfolio chỉ từ một toggle mơ hồ.

**Validation và điều kiện:** Allowed actions subset capabilities; các limit có đơn vị; policy scope không vượt quyền người tạo.

**API nội bộ:** `POST /automation-policies`. Mutation phải có idempotency và version nếu thay entity; request kiểm tra lại scope ở server.

**Trạng thái và lỗi:** Áp dụng loading, empty, error, forbidden và stale nêu ở đầu. Nếu phụ thuộc nền tảng chưa hỗ trợ, hiển thị lý do capability thay vì nút giả. Dữ liệu thiếu không thay bằng 0.

**Tiêu chí nghiệm thu riêng:** Không policy nào cho phép agent tự sửa max_daily_spend hoặc tự cấp quyền.

**Liên kết điều hướng:** Đi từ sidebar hoặc tác vụ liên quan; quay lại giữ scope và bộ lọc. Các màn thao tác S21 đến S32 được mở từ module chính tương ứng; màn detail dùng breadcrumb.

## S28 Mô phỏng phân bổ ngân sách

**Route:** `/allocation/scenarios/:id`. **Người dùng:** Marketing lead. **Ảnh:** `UI_28.png`.

**Mục đích và bố cục:** So sánh hiện tại và phương án A/B; ngân sách không đổi; range dự báo; kiểm tra năng lực sales; gửi duyệt.

**Dữ liệu và binding:** `baseline, allocation_vector, assumptions, forecast_range, constraints`. Các ID chỉ lấy từ server; không dùng tên hiển thị làm khóa. Thành phần báo cáo nhận data_as_of, snapshot_id, reporting_basis và quyền hiện tại.

**Hành động:** Đổi phân bổ; khóa kênh; kiểm tra; chọn phương án; gửi duyệt.

**Luồng tương tác:** Sliders tạo scenario mới; khóa kênh giữ giá trị; gửi duyệt giữ scenario version.

**Validation và điều kiện:** Forecast ghi interval và giả định; không vượt tổng budget; capacity sales và inventory được xét.

**API nội bộ:** `POST /allocation-scenarios/{id}/simulate`. Mutation phải có idempotency và version nếu thay entity; request kiểm tra lại scope ở server.

**Trạng thái và lỗi:** Áp dụng loading, empty, error, forbidden và stale nêu ở đầu. Nếu phụ thuộc nền tảng chưa hỗ trợ, hiển thị lý do capability thay vì nút giả. Dữ liệu thiếu không thay bằng 0.

**Tiêu chí nghiệm thu riêng:** Sửa allocation sau khi duyệt invalidates approval, cần evaluate lại.

**Liên kết điều hướng:** Đi từ sidebar hoặc tác vụ liên quan; quay lại giữ scope và bộ lọc. Các màn thao tác S21 đến S32 được mở từ module chính tương ứng; màn detail dùng breadcrumb.

## S29 Soạn và duyệt mẫu quảng cáo

**Route:** `/creatives/:id`. **Người dùng:** Content reviewer. **Ảnh:** `UI_29.png`.

**Mục đích và bố cục:** Editor nội dung trái, preview quảng cáo phải, tabs Meta/TikTok/Google; kiểm tra claim; lịch sử version.

**Dữ liệu và binding:** `headline, body, cta, asset_id, claims, rights, landing_url`. Các ID chỉ lấy từ server; không dùng tên hiển thị làm khóa. Thành phần báo cáo nhận data_as_of, snapshot_id, reporting_basis và quyền hiện tại.

**Hành động:** Sửa; tạo biến thể; xem preview; kiểm tra; duyệt phiên bản.

**Luồng tương tác:** Preview theo kênh; sửa tạo draft; duyệt đúng content hash; upload rejected asset báo lỗi rõ.

**Validation và điều kiện:** Headline và body theo giới hạn loại quảng cáo; URL hợp lệ; claim và asset rights đủ hiệu lực.

**API nội bộ:** `PATCH /creatives/{id}; POST /creatives/{id}/approve`. Mutation phải có idempotency và version nếu thay entity; request kiểm tra lại scope ở server.

**Trạng thái và lỗi:** Áp dụng loading, empty, error, forbidden và stale nêu ở đầu. Nếu phụ thuộc nền tảng chưa hỗ trợ, hiển thị lý do capability thay vì nút giả. Dữ liệu thiếu không thay bằng 0.

**Tiêu chí nghiệm thu riêng:** Mẫu đã duyệt bị sửa CTA không được dùng approval cũ để publish.

**Liên kết điều hướng:** Đi từ sidebar hoặc tác vụ liên quan; quay lại giữ scope và bộ lọc. Các màn thao tác S21 đến S32 được mở từ module chính tương ứng; màn detail dùng breadcrumb.

## S30 Kiểm tra trước khi xuất bản

**Route:** `/campaign-builder/review`. **Người dùng:** Người vận hành. **Ảnh:** `UI_30.png`.

**Mục đích và bố cục:** Bước cuối wizard; tài khoản, ngân sách30 triệu/14 ngày, lịch chạy, nội dung; checks tracking URL permission; lỗi cần sửa.

**Dữ liệu và binding:** `draft_id, validation_report, publish_plan, budget_reservation, approval`. Các ID chỉ lấy từ server; không dùng tên hiển thị làm khóa. Thành phần báo cáo nhận data_as_of, snapshot_id, reporting_basis và quyền hiện tại.

**Hành động:** Xem trước; sửa lỗi; lưu nháp; gửi duyệt; xuất bản theo quyền.

**Luồng tương tác:** Danh sách checks liên kết về bước sửa; gửi duyệt khác với xuất bản; show per-item result.

**Validation và điều kiện:** Không còn blocking errors; approval và budget reservation hợp lệ; timezone lịch chạy rõ.

**API nội bộ:** `POST /campaign-drafts/{id}/publish-plan`. Mutation phải có idempotency và version nếu thay entity; request kiểm tra lại scope ở server.

**Trạng thái và lỗi:** Áp dụng loading, empty, error, forbidden và stale nêu ở đầu. Nếu phụ thuộc nền tảng chưa hỗ trợ, hiển thị lý do capability thay vì nút giả. Dữ liệu thiếu không thay bằng 0.

**Tiêu chí nghiệm thu riêng:** API accepted nhưng ad đang review phải hiện Chờ xét duyệt, không hiện Đang chạy.

**Liên kết điều hướng:** Đi từ sidebar hoặc tác vụ liên quan; quay lại giữ scope và bộ lọc. Các màn thao tác S21 đến S32 được mở từ module chính tương ứng; màn detail dùng breadcrumb.

## S31 Theo dõi thực thi và dừng khẩn cấp

**Route:** `/operations`. **Người dùng:** Admin và người trực. **Ảnh:** `UI_31.png`.

**Mục đích và bố cục:** Timeline lệnh, hàng đợi, thành công một phần; hai nút Dừng tự động và Tạm dừng quảng cáo; modal xác nhận phạm vi.

**Dữ liệu và binding:** `action_id, operation_state, target_scope, emergency_mode, confirmation`. Các ID chỉ lấy từ server; không dùng tên hiển thị làm khóa. Thành phần báo cáo nhận data_as_of, snapshot_id, reporting_basis và quyền hiện tại.

**Hành động:** Đọc trạng thái; retry an toàn; dừng lệnh mới; chuẩn bị pause theo phạm vi.

**Luồng tương tác:** Dừng automation chặn lệnh mới; pause ads gửi workflow riêng; resume cần quyền và kiểm tra dữ liệu.

**Validation và điều kiện:** Phạm vi dừng rõ; confirmation không chọn tất cả mặc định; unknown operations cần reconcile.

**API nội bộ:** `GET /operations; POST /emergency-stops`. Mutation phải có idempotency và version nếu thay entity; request kiểm tra lại scope ở server.

**Trạng thái và lỗi:** Áp dụng loading, empty, error, forbidden và stale nêu ở đầu. Nếu phụ thuộc nền tảng chưa hỗ trợ, hiển thị lý do capability thay vì nút giả. Dữ liệu thiếu không thay bằng 0.

**Tiêu chí nghiệm thu riêng:** Job cũ không gửi thêm sau freeze generation mới; lệnh đã gửi vẫn phải theo dõi kết quả.

**Liên kết điều hướng:** Đi từ sidebar hoặc tác vụ liên quan; quay lại giữ scope và bộ lọc. Các màn thao tác S21 đến S32 được mở từ module chính tương ứng; màn detail dùng breadcrumb.

## S32 Báo cáo điều hành trên di động

**Route:** `/mobile/overview`. **Người dùng:** CEO. **Ảnh:** `UI_32.png`.

**Mục đích và bố cục:** Giao diện mobile responsive KPI, cảnh báo, đề xuất và duyệt; hiển thị một màn điện thoại lớn rõ không khung thiết bị.

**Dữ liệu và binding:** `tenant_id, date_range, alerts, pending_approvals`. Các ID chỉ lấy từ server; không dùng tên hiển thị làm khóa. Thành phần báo cáo nhận data_as_of, snapshot_id, reporting_basis và quyền hiện tại.

**Hành động:** Lọc; mở cảnh báo; xem bằng chứng; duyệt theo quyền.

**Luồng tương tác:** Bottom nav Tổng quan/Cảnh báo/Duyệt/AI; drawer nguồn; thao tác touch ít nhất 44px.

**Validation và điều kiện:** Mobile giữ cùng permission và data basis; evidence phải xem trước approve; không che nút hủy.

**API nội bộ:** `GET /overview; GET /recommendations`. Mutation phải có idempotency và version nếu thay entity; request kiểm tra lại scope ở server.

**Trạng thái và lỗi:** Áp dụng loading, empty, error, forbidden và stale nêu ở đầu. Nếu phụ thuộc nền tảng chưa hỗ trợ, hiển thị lý do capability thay vì nút giả. Dữ liệu thiếu không thay bằng 0.

**Tiêu chí nghiệm thu riêng:** Ở viewport 390px không tràn ngang trang và vẫn đọc được before/after trước khi duyệt.

**Liên kết điều hướng:** Đi từ sidebar hoặc tác vụ liên quan; quay lại giữ scope và bộ lọc. Các màn thao tác S21 đến S32 được mở từ module chính tương ứng; màn detail dùng breadcrumb.
