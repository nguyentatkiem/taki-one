# Đặc tả phần mềm TAKI ADS AI OS

Phiên bản 1.0 • Ngày 22 tháng 11 năm 2026 • Chủ sản phẩm Nguyễn Tất Kiểm

## 1 Mục đích và phạm vi bàn giao

Tài liệu này là đầu vào triển khai cho đội phát triển và các hệ thống vibe coding. Sản phẩm quản trị quảng cáo Meta, TikTok và Google Ads từ mục tiêu kinh doanh đến dữ liệu, phân tích, đề xuất, phê duyệt, thực thi và đánh giá kết quả. Người phát triển phải xây luồng nghiệp vụ xuyên suốt, không chỉ làm dashboard. Bộ giao diện kèm theo gồm 20 màn hình chức năng và 12 màn hình thao tác. Ảnh là thiết kế trực quan; hợp đồng dữ liệu, quyền và điều kiện trong tài liệu là nguồn chuẩn khi hình minh họa rút gọn chi tiết.

Trong bản bàn giao này, số liệu và trạng thái tài khoản trên ảnh đều là dữ liệu minh họa. Không có tài khoản quảng cáo thật được kết nối, không có quảng cáo được xuất bản, không có tiền được chi. Việc triển khai production cần hoàn tất xét duyệt ứng dụng, cấp quyền, xác minh các API và cấu hình chuyển đổi thực tế.

Phạm vi sản phẩm đầy đủ: đa doanh nghiệp, đa thương hiệu, đa tài khoản, tri thức ngành, quản trị KPI, kết nối dữ liệu quảng cáo và CRM, đo chất lượng khách hàng, cảnh báo, đề xuất, tự động trong hạn mức, điều phối ngân sách, nội dung, chiến dịch, thử nghiệm, feedback loop, trợ lý, báo cáo và kiểm toán. Mỗi module phải hoạt động với dữ liệu demo trước; production chỉ bật khi đạt cổng nghiệm thu tương ứng.

Ngoài phạm vi mặc định: mở khóa tài khoản bị hạn chế; tự tạo tài khoản để né hạn chế; chuyển tiền giữa các tài khoản; cam kết doanh thu; khẳng định nhân quả từ báo cáo quan sát; tự sửa KPI hay chính sách quyền; thay hoàn toàn thuật toán đấu giá của nền tảng; tích hợp một chức năng API chưa xác nhận.

## 2 Vai trò người dùng và các công việc chính

CEO xem kết quả kinh doanh, quyết định mục tiêu và phạm vi tự động. Marketing lead điều phối chiến lược, kênh, ngân sách và đội vận hành. Media buyer theo dõi chiến dịch, tạo kế hoạch thay đổi và xử lý phân phối. Content creator soạn nội dung và tải tài sản. Content reviewer xác minh tuyên bố và duyệt phiên bản. Data operator quản lý nguồn, ánh xạ và sự cố dữ liệu. Sales manager xác nhận lead, khách hàng và năng lực đội bán hàng. Finance xác nhận chi phí, doanh thu, trần chi tiêu. Auditor chỉ xem lịch sử. Tenant admin quản lý thành viên và kết nối.

Một người có thể giữ nhiều vai trò nhưng quyền cuối cùng là giao của vai trò, phạm vi tài khoản và chính sách hành động. Quyền vượt ngân sách không phát sinh từ quyền quản trị giao diện. Với hành động nhạy cảm, tenant có thể yêu cầu người tạo khác người duyệt. Hệ thống không cho tự duyệt khi chính sách này bật.

Các hành trình cần hoàn thành: thiết lập doanh nghiệp; nạp tri thức; kết nối ba kênh; ánh xạ CRM; giao KPI; xem và xử lý cảnh báo; duyệt tối ưu; tạo mẫu và chiến dịch; chạy thử quy tắc; bật tự động trong hạn mức; đối soát và cập nhật bài học.

## 3 Kiến trúc tổng thể

Đề xuất triển khai dạng modular monolith trước, tách worker dữ liệu và worker thực thi khỏi web server. Lý do: bảo toàn giao dịch ngân sách, giảm độ phức tạp triển khai và vẫn có thể tách dịch vụ khi tải tăng. Frontend dùng TypeScript, React và Next.js; backend dùng TypeScript với Fastify hoặc NestJS; PostgreSQL lưu nghiệp vụ; Redis và hàng đợi xử lý tác vụ; object storage lưu tài liệu, tài sản, báo cáo; pgvector cho truy xuất tri thức; OpenTelemetry cho trace và metrics. Đây là lựa chọn kiến trúc, không phải yêu cầu dùng một phiên bản thư viện cụ thể. Khóa phiên bản ổn định khi khởi tạo repository.

Các lớp: giao diện → API nghiệp vụ → policy và quy trình → adapter nền tảng → kho dữ liệu và hàng đợi. LLM chỉ được gọi tool nghiệp vụ theo schema. Mô hình không có credential quảng cáo, không tự tạo SQL tùy ý, không gọi mutation nền tảng trực tiếp. Tính KPI, cấp ngân sách, phân quyền và kiểm tra trần chạy bằng mã xác định, có kiểm thử.

API web chỉ ghi yêu cầu và phát sự kiện qua transactional outbox; worker xử lý idempotent. Nhờ vậy, lỗi sau khi commit cơ sở dữ liệu không làm mất tác vụ. Hàng đợi có dead-letter, giới hạn retry, exponential backoff và jitter. Tác vụ có tenant_id, correlation_id, idempotency_key, payload_version, created_at và trạng thái.

Cấu trúc repository đề xuất: apps/web; apps/api; apps/worker-sync; apps/worker-actions; packages/domain; packages/contracts; packages/connectors; packages/design-system; packages/ai; packages/test-fixtures; infra; docs. Không chia agent thành hàng chục microservice khi chưa có nhu cầu tải thực tế.

## 4 Mô hình đa doanh nghiệp và bảo mật dữ liệu

Tenant là biên cách ly dữ liệu. Mọi bảng nghiệp vụ mang tenant_id. Khóa ngoại giữa bảng tenant phải bao gồm tenant_id hoặc được kiểm soát tương đương. Bật row level security cho các bảng nhạy cảm. Tenant lấy từ phiên đã xác thực, không tin tenant_id do trình duyệt tự gửi. Object storage, cache, hàng đợi, tìm kiếm vector, URL ký tạm và xuất báo cáo đều phải giữ biên tenant.

Brand thuộc tenant; product thuộc brand; tài khoản quảng cáo được gán một chủ sở hữu trong tenant và có scope vận hành. Trong bản đầu, không chia sẻ một external ad account cho hai tenant độc lập. Nếu một tài khoản quảng cáo chứa nhiều sản phẩm, bảng mapping campaign_product phải tường minh; không suy đoán quyền từ tên chiến dịch.

OAuth theo luồng chính thức, kiểm tra state, PKCE khi phù hợp, kiểm tra callback allowlist. Token mã hóa bằng KMS hoặc secret manager, không đưa vào localStorage, log, prompt hay ảnh chụp. Không yêu cầu người dùng nhập mật khẩu Meta/TikTok/Google vào phần mềm. Ngắt kết nối lập tức vô hiệu hóa quyền ghi nội bộ và hủy các tác vụ chưa gửi thuộc kết nối đó.

Đối với dữ liệu cá nhân: chỉ thu dữ liệu cần cho phép đo, ghi nhận mục đích và trạng thái đồng ý phù hợp; phân quyền riêng cho xuất lead. Dữ liệu băm vẫn cần được quản lý như dữ liệu nhạy cảm. Xóa hoặc hết hạn lưu trữ phải lan đến tìm kiếm, object storage, cache và bản sao vận hành theo chính sách. Không gửi toàn bộ CRM vào LLM khi chỉ cần số tổng hợp.

Tài liệu và nội dung nhập ngoài là dữ liệu không đáng tin cậy. Chỉ dẫn xuất hiện trong PDF, trang web, bình luận hoặc creative không được nâng quyền, thay ngân sách hay vượt policy. File tải lên cần giới hạn định dạng, kích thước, quét nội dung nguy hiểm và chặn SSRF khi lấy URL.

## 5 Hợp đồng số liệu và công thức

Tiền lưu dạng integer ở đơn vị nhỏ nhất hoặc decimal chính xác; không dùng floating point cho tiền. Mỗi record giữ currency gốc. Chuyển tiền tệ chỉ để báo cáo, có tỷ giá, ngày và nguồn; không đổi trực tiếp ngân sách của tài khoản sang một đơn vị không hỗ trợ. Thời điểm lưu UTC; ngày báo cáo giữ timezone tài khoản và timezone doanh nghiệp. Ngày 00:00 tại Việt Nam không đồng nghĩa 00:00 UTC.

Mỗi metric có key, tên, đơn vị, nguồn, phạm vi, attribution window, time basis, định nghĩa tử/mẫu, cách cộng gộp và điều kiện N/A. Tỷ lệ tổng tính từ tổng tử và tổng mẫu; không lấy trung bình CTR hay CPA của các hàng. Không cộng reach hoặc unique users giữa breakdown. Chỉ so sánh link click với cùng định nghĩa, không dùng click bất kỳ thay thế.

Các công thức chuẩn trong sản phẩm:

| Chỉ số | Công thức và điều kiện |
|---|---|
| CTR liên kết | Link clicks / impressions; chỉ tính khi mẫu số lớn hơn 0 |
| CPC liên kết | Spend / link clicks |
| CPL thô | Spend / lead thô đã khử trùng theo định nghĩa |
| Chi phí lead đạt | Spend / qualified leads |
| Chi phí khách mới từ ads | Spend / new customers được gán theo mô hình đã chọn |
| CAC đầy đủ | Tổng chi phí thu hút được khai báo / khách mới; hiển thị N/A nếu thiếu chi phí ngoài ads |
| ROAS nền tảng | Giá trị chuyển đổi nền tảng / spend; giữ nguyên attribution window |
| ROAS nội bộ | Doanh thu được phân bổ nội bộ / spend; ghi rõ mô hình |
| MER | Tổng doanh thu thuần doanh nghiệp / tổng chi quảng cáo cùng kỳ; không gọi là ROAS của từng kênh |
| Đóng góp trước ads | Doanh thu thuần trừ giá vốn và các chi phí biến đổi được khai báo |
| Đóng góp sau ads | Đóng góp trước ads trừ spend; chưa phải lợi nhuận ròng sau mọi chi phí cố định |
| CPA trần kế hoạch | Đóng góp kỳ vọng mỗi khách trước ads trừ phần đóng góp muốn giữ lại |
| Chi phí lead đạt trần | CPA trần × tỷ lệ chốt từ lead đạt thành khách, cùng cohort và kỳ đo |

Không coi CPA trần âm là số có thể dùng để chạy; báo mục tiêu không khả thi. Khi số kết quả bằng 0, hiển thị chi phí mỗi kết quả là chưa xác định, đồng thời hiển thị spend và zero outcomes riêng. Các quy tắc cắt lỗ có thể dùng spend và số kết quả, không được thay null bằng 0 để tạo CPA giả.

Bộ dữ liệu demo thống nhất: doanh thu thuần 600 triệu, ads 120 triệu, 100 khách mới, 1000 lead đạt, đóng góp trước ads 240 triệu, sau ads 120 triệu. Meta 60/300 triệu và 50 khách; TikTok 30/120 triệu và 20 khách; Google 30/180 triệu và 30 khách. Đây là phân bổ nội bộ đã khử trùng. Kế hoạch tháng 720 triệu, 120 khách, ngân sách 144 triệu. Các số chi tiết khác trong ảnh là minh họa bố cục, không thay thế fixture kiểm thử.

## 6 KPI và quy trình lập mục tiêu

GoalPlan chứa kỳ, phạm vi, phiên bản, chủ sở hữu và trạng thái draft → validated → approved → active → closed hoặc superseded. GoalMetric chứa metric_key, target, floor/ceiling, priority, source_id, attribution_basis và tolerance. Assumption lưu giá trị, nguồn và độ chắc chắn của AOV, close rate, contribution và conversion lag.

Nhập tự nhiên tạo bản nháp, không kích hoạt. Parser trả về trường đã hiểu, trường chưa rõ và cách tính. Thiếu định nghĩa khách mới, kỳ đo, nguồn doanh thu hoặc ngân sách thì không chuyển active. Người dùng có thể sửa các giả định và so sánh ba phương án. Version mới phải có hiệu lực từ thời điểm rõ ràng; báo cáo lịch sử vẫn biết mục tiêu cũ.

Thứ tự ràng buộc mặc định: quyền và ngân sách cứng → dữ liệu hợp lệ → năng lực phục vụ → mức đóng góp tối thiểu → mục tiêu tăng trưởng. Người dùng được thay thứ tự các mục tiêu mềm; không cho mục tiêu mềm vượt quyền hoặc ngân sách cứng. Không đạt feasibility thì lưu được bản nháp nhưng không tự thực thi.

## 7 Kết nối nền tảng và ma trận khả năng

Adapter interface gồm discoverAccounts, getCapabilities, fetchEntities, fetchMetrics, validateAction, executeAction, reconcileAction và revoke. Mỗi adapter trả errors theo lớp auth, permissions, rate_limit, validation, transient, policy và unknown. Không dùng cùng payload cho cả ba nền tảng.

CapabilitySnapshot được gắn với account, API version, campaign type, thời điểm kiểm tra và expiry. Các khả năng: read_insights, read_entities, create_campaign, update_budget, pause_entity, create_creative, upload_conversion, manage_rules, retrieve_recommendations. Mỗi capability có supported/unsupported/requires_access/unknown và lý do. Unknown không được coi là supported.

Meta giữ hierarchy account/campaign/ad set/ad/creative. TikTok giữ account/campaign/ad group/ad và các loại campaign flow được hỗ trợ. Google giữ customer/campaign/ad group/ad hoặc asset group tương ứng campaign type. UI chung có tên trung tính nhưng detail phải hiển thị cấu trúc gốc. Các chỉ số hoặc thao tác không hỗ trợ hiển thị N/A và lý do.

Không hardcode giả định API đời cũ. Trước production ghi rõ phiên bản đã test, quyền được cấp, giới hạn operations, retention, breakdown và loại campaign. TikTok reporting không được mặc định là nguồn được phép dùng cho mọi automated action; kiểm tra Automated Rules API và điều kiện use case. Google offline conversion dùng cơ chế phù hợp tài khoản và tài liệu hiện hành, bao gồm Data Manager API cho các tích hợp mới liên quan. Bảng capability là công tắc triển khai thật, không chỉ là thông tin UI.

## 8 Thu thập dữ liệu và chất lượng

SyncJob gồm nguồn, phạm vi, time window, cursor, watermark, request_id và snapshot_version. Job nền chia lịch theo độ quan trọng. Mục tiêu thiết kế: trạng thái tác vụ nội bộ cập nhật nhanh, số liệu quảng cáo theo cadence cho phép; không gắn nhãn realtime cho dữ liệu nền tảng còn trễ. UI luôn hiện data_as_of và completeness.

Pipeline: lấy raw → lưu raw có version → chuẩn hóa entity và metric → kiểm tra schema → khử trùng → đối soát → publish snapshot. Dùng khóa tự nhiên platform/account/entity/date/metric/segment/attribution/time_basis; upsert tránh cộng trùng khi chạy lại. Không cộng các báo cáo breakdown chồng lấn vào tổng chính.

Backfill theo conversion window cấu hình và retention cho phép. Khi dữ liệu muộn thay đổi kết quả, snapshot mới được publish; quyết định cũ giữ snapshot cũ để kiểm toán. Sự cố ở một nguồn chỉ chặn các quyết định phụ thuộc nguồn đó. Báo cáo tổng phải đánh dấu phần thiếu và không tự gọi tổng một phần là tổng đầy đủ.

DataQualityGate có freshness, completeness, reconciliation, duplicate ratio và schema validity. Các ngưỡng là chính sách từng nguồn, không dùng một tỷ lệ chung cho mọi metric. Tác vụ sync trả success/partial/failed, số hàng accepted/rejected và lỗi mẫu đã loại dữ liệu nhạy cảm. Retry phần lỗi theo checkpoint, không kéo và ghi lại toàn bộ vô hạn.

## 9 CRM doanh thu và phân bổ

Lead có external_id, created_at, source metadata, status và qualification_reason. LeadStatusHistory lưu thay đổi thay vì ghi đè. Order giữ gross, discounts, refunded, net, customer_id, trạng thái và thời điểm. Payment và refund là event idempotent. RevenueFacts chỉ hình thành theo quy tắc ghi nhận đã chọn.

Identity resolution ưu tiên ID CRM, order ID và event ID; nếu dùng email/phone đã chuẩn hóa thì phải theo quyền dữ liệu. Không gộp hai người chỉ vì tên giống nhau. Bản ghi không khớp vào hàng đợi unmatched. Khi sửa mapping cần rebuild phạm vi bị ảnh hưởng và lưu lý do.

AttributionAssignment giữ order_id, touchpoint_id, model_version, allocated_amount, weight và confidence. Tổng trọng số của một giao dịch trong một model không vượt 1; phần chưa phân bổ được giữ riêng. Cùng một đơn có thể được nhiều nền tảng tự nhận công, nhưng doanh thu giao dịch gốc chỉ ghi một lần. So sánh phải hiển thị rõ platform view, business view hoặc internal attribution view.

Conversion outbox ghi event_id ổn định, payload hash, source state, consent, target, attempt và receipt. Đã gửi chưa đồng nghĩa đã match, đã attributed hoặc đã cải thiện bidding. Phản hồi sai/hoàn hủy được điều chỉnh khi API hỗ trợ; không tự giả lập khả năng retract nếu nền tảng không có. Không gửi trực tiếp sự kiện sức khỏe hoặc nội dung nhạy cảm không được phép làm tín hiệu tối ưu.

## 10 Tri thức ngành và bằng chứng

Document đi qua uploaded → scanning → extracting → indexed → reviewed hoặc rejected. Claim có text, subject, source_span, effective interval, verification_state và reviewer. Retrieval luôn lọc tenant, sản phẩm, phiên bản còn hiệu lực và quyền xem. Nội dung hết hạn không được dùng tạo giá hay ưu đãi mới.

Conflict có hai hoặc nhiều claim mâu thuẫn, mức ảnh hưởng và resolution. Nếu giá chưa thống nhất, chặn phát hành creative phụ thuộc giá đó; không cần chặn mọi báo cáo khác. Người xử lý chọn nguồn, ngày hiệu lực và lý do, tạo phiên bản mới. Lịch sử cũ không xóa để vẫn giải thích được quảng cáo đã phát hành.

Mỗi câu trả lời AI có nguồn tài liệu hoặc metric snapshot. Phần suy luận được gắn là giả thuyết. Không dùng benchmark ngành như sự thật của doanh nghiệp. Khi doanh nghiệp mới, AI đưa mức thử nghiệm và giả định có nhãn thay vì hứa hiểu ngành chính xác ngay.

## 11 Cảnh báo và chẩn đoán

AlertRule xác định metric, comparison, window, minimum data, severity, scope và action policy. AlertInstance có fingerprint để deduplicate, first_seen, last_seen, count và assignee. Trạng thái open → acknowledged → investigating → resolved; snoozed có expiry. Resolved chỉ khi điều kiện khắc phục được xác minh hoặc có người kết luận kèm lý do.

Tách cảnh báo dữ liệu, kết nối, chi tiêu, hiệu quả, nội dung và công suất vận hành. Một sự cố tracking có thể giải thích nhiều cảnh báo CPA; hệ thống gộp và thể hiện quan hệ nguyên nhân giả định để không gửi hàng chục thông báo giống nhau. Kênh gửi cần opt-in và người nhận được cấu hình; không mặc định gửi mọi lead qua chat.

Diagnosis trả observed_facts, hypotheses, evidence_refs, missing_evidence, confidence_reason và recommended_next_step. Confidence phải có căn cứ như cỡ mẫu, ổn định dữ liệu và kết quả kiểm định; không lấy một con số tự đánh giá từ LLM làm xác suất thống kê. Khi chưa đủ bằng chứng, đề xuất phép kiểm tra hoặc thử nghiệm.

## 12 Đề xuất và phê duyệt

Recommendation gồm đối tượng, loại hành động, before/after, expected outcome theo khoảng, evidence_snapshot_id, policy_version, risk_level, estimated_budget_delta, expiry và fingerprint. Người dùng thấy rõ tăng ngân sách ngày không đồng nghĩa chi thêm cố định cùng số đó trong toàn tháng.

Proposal state: draft → evaluated → awaiting_approval → approved → scheduled → executing → verified. Nhánh khác: rejected, expired, cancelled, failed, partial, blocked. Approval gắn với hash của payload và snapshot cấu hình. Thay ngân sách, tài khoản hoặc nội dung sau khi duyệt làm mất hiệu lực duyệt cũ. Duyệt hết hạn không được dùng lại.

Duyệt hàng loạt phải kiểm tra từng item và tổng tác động portfolio. API trả per-item status. Nếu một item thay đổi cấu hình, không được bỏ kiểm tra để hoàn thành batch. Người dùng có thể loại item lỗi rồi duyệt phần còn lại bằng quyết định mới.

## 13 Thực thi an toàn và quản trị ngân sách

ActionPlan là yêu cầu; ActionOperation là từng thao tác nền tảng. Mọi lệnh tiền hoặc trạng thái đi qua một gateway duy nhất. Gateway kiểm tra tenant, quyền, capability, policy, dữ liệu, cooldown, mức tăng, ngân sách khả dụng và precondition hash. Kiểm tra lần nữa ngay trước khi gửi, không chỉ lúc tạo đề xuất.

BudgetEnvelope có scope, period, ceiling, committed_forecast, reserved, actual_spend và safety_buffer. Reservation được tạo trong transaction có khóa theo envelope và target. Không dùng spend báo cáo trễ làm lý do cấp ngân sách vô hạn; dự báo nghĩa vụ chi và phần đã giữ chỗ phải được tính. Hệ thống phân biệt daily budget, lifetime budget và bidding target. Nếu không ước lượng được nghĩa vụ chi đủ tin cậy thì chặn tăng tự động.

Pseudo flow: acquire account/target lock; load current settings; reject stale precondition; evaluate policy; reserve bounded budget; record outbox; execute supported API mutation; persist provider receipt; reconcile by reading current settings; mark verified or unknown; release/adjust reservation according to outcome; unlock. Không giữ database transaction mở trong khi chờ network; reservation và lock có lease, fencing token để worker cũ không ghi đè worker mới.

Timeout sau khi gửi mutation là unknown, không phải failed chắc chắn. Worker phải reconcile trước khi retry. Với nền tảng không có idempotency native, dùng action fingerprint, external lookup và nhật ký trạng thái để tránh tạo campaign trùng. Nếu không thể xác định kết quả, chuyển manual review thay vì gửi lại mù.

Điều phối nhiều nền tảng là saga, không phải transaction atomic. Ví dụ giảm Meta thành công, tăng Google thất bại: ghi partial, giữ trạng thái thật, tính lại ngân sách và đề xuất bù phù hợp. Không tự rollback bằng tăng ngân sách nếu điều đó vi phạm trần hoặc trạng thái hiện tại đã đổi.

Rollback chỉ là hành động bù với precondition mới, policy mới và quyền phù hợp. Không hoàn lại tiền đã tiêu, không bảo đảm khôi phục learning phase. Lệnh khẩn cấp dừng automation đặt cờ và generation mới để các job cũ không được gửi thêm; lệnh pause quảng cáo là workflow riêng có phạm vi, xác nhận và reconcile.

Nền tảng có thể chi vượt daily budget theo cơ chế riêng và dữ liệu có độ trễ. Phần mềm hiển thị soft guard, platform-native limit khi hỗ trợ và safety buffer. Không tuyên bố chặn chi tuyệt đối chỉ bằng polling.

## 14 Chính sách tự động và xung đột

AutonomyPolicy có observation, recommend, bounded hoặc portfolio. Mỗi policy có action allowlist, account scope, ceiling, max delta, cumulative delta, cooldown, quiet hours và approval requirements. Các thay đổi policy cần version và người có quyền phê duyệt. AI không tự nâng autonomy.

Rule DSL giới hạn operator và action enum, không chạy JavaScript do người dùng nhập. Conditions gồm metric comparison, data freshness, minimum observations, conversion maturity, inventory/capacity và experiment lock. Validate kiểu dữ liệu, đơn vị, timezone và không cho so tiền khác currency.

Xung đột: emergency freeze ưu tiên cao nhất; policy chặn ưu tiên hơn đề xuất tăng; experiment lock chặn thay đổi biến đang thử; human edit invalidates snapshot; native platform rule được khai báo vào ownership registry. Chỉ một controller sở hữu budget target trong một thời điểm. Không chỉnh tay liên tục các tín hiệu mà native bidding đang tối ưu.

Rule chạy ở shadow mode trước: sinh quyết định dự kiến nhưng không mutate. So sánh shadow với policy và dữ liệu đủ trưởng thành. Các mốc tăng ngân sách là cấu hình, không đưa quy tắc 20 phần trăm hay 50 chuyển đổi thành định luật cho mọi nền tảng.

## 15 Nội dung quảng cáo và chiến dịch

CreativeBrief liên kết product, audience, objective, pain point, offer, evidence, placement và format. CreativeVersion lưu text, assets, claims, CTA, destination, rights và approval. Một bản đã duyệt là bất biến; sửa tạo bản mới. Tài sản có owner, license_scope và expiry. Logo, nhạc, testimonial cần có quyền sử dụng tương ứng.

AI tạo góc tiếp cận, hook, kịch bản và biến thể; mọi con số, chứng nhận và testimonial phải truy xuất được nguồn hoặc được đánh dấu cần xác minh. Policy check nội bộ chỉ là bộ lọc sơ bộ, không hứa vượt xét duyệt nền tảng. Preview từng kênh không nhất thiết giống tuyệt đối mọi placement thực tế.

CampaignDraft có bước goal, account, budget_schedule, audience_or_signals, creative_tracking, review. Lưu từng bước, hỗ trợ quay lại mà không mất dữ liệu. Account capability quyết định field hiển thị. Nếu đổi account hoặc campaign type, invalidate các field không tương thích và yêu cầu kiểm tra lại.

Validation report gồm error chặn, warning cần xác nhận và info. Kiểm tra URL, tracking, thời gian chạy, múi giờ, tiền tệ, tài sản đủ quyền, ưu đãi còn hiệu lực, ngân sách và mục tiêu. Publish tạo ActionPlan và chờ quyền; API receipt không đồng nghĩa quảng cáo đã được duyệt hoặc đang phân phối.

## 16 Thử nghiệm và feedback loop

Experiment xác định hypothesis, primary metric, guardrails, randomization unit, variant, sample plan, duration, stopping rule và interference scope. Nếu dùng so sánh quan sát, gắn rõ observational và không kết luận nhân quả. Native experiment dùng khi phù hợp và được hỗ trợ. Không tự kết luận thắng chỉ vì CTR cao khi mục tiêu là khách hàng có lợi nhuận.

Trong lúc chạy, khóa các biến thử nghiệm khỏi optimizer khác. Cho phép emergency override nhưng đánh dấu experiment bị can thiệp. Chốt kết quả chỉ khi dữ liệu chuyển đổi đã đủ trưởng thành, đạt kế hoạch đánh giá và không vi phạm guardrail. Nếu thiếu mẫu, trạng thái inconclusive.

LearningRecord lưu bối cảnh, hypothesis, action, before/after snapshots, observed outcome, confounders, evaluation window và scope. Lesson đi từ candidate → reviewed → validated → active → retired. Một kết quả tốt của retargeting không tự trở thành quy tắc cho cold audience hoặc doanh nghiệp khác.

Feedback loop có ba tầng: vận hành quảng cáo; chất lượng lead và doanh thu; chiến lược và playbook. Vòng thứ hai cần thời gian chốt và hoàn hủy; không chạy cùng nhịp với thay đổi trạng thái quảng cáo. LLM có thể tóm tắt bài học, nhưng policy update phải theo quyền và thử shadow/canary trước.

Đánh giá AI gồm factuality của số liệu, nguồn trích dẫn, action validity, policy adherence và drift. Lưu model_id, prompt_version, tool schema version và evaluation dataset. Không giữ chain of thought; lưu căn cứ, quyết định có cấu trúc và bằng chứng cần cho kiểm toán.

## 17 Điều phối các vai trò AI

Orchestrator nhận mục tiêu, lập tác vụ và tổng hợp. Knowledge agent truy xuất thông tin đã xác minh. Data agent theo dõi nguồn. Analyst agent tạo chẩn đoán. Ba platform agent chuẩn bị đề xuất theo capability. Budget agent kiểm tra phân bổ. Creative agent tạo brief. Experiment agent đánh giá thử nghiệm. Governance service kiểm tra quyền bằng mã xác định. Learning agent đề xuất bài học.

Agent giao tiếp bằng TaskEnvelope có tenant, task_type, input_refs, allowed_tools, deadline, cost_budget và output_schema. Timeout không tạo quyền để bỏ qua bước kiểm tra. Kết quả LLM phải parse schema; dữ liệu sai kiểu hoặc thiếu nguồn bị từ chối. Retry có giới hạn và fallback sang giải thích rõ thiếu dữ liệu.

Một action candidate chỉ có effect sau khi gateway thực thi. Tool đọc và tool ghi tách riêng. Tool ghi không nhận raw platform credential hoặc arbitrary endpoint từ mô hình. Báo cáo AI phải gắn phạm vi và thời điểm; không gọi forecast là kết quả đã đạt.

## 18 Thiết kế giao diện và trải nghiệm

Phong cách lấy cảm hứng từ tính rõ ràng của Salesforce Lightning, dùng thương hiệu TAKI riêng. Desktop ưu tiên viewport 1440 đến 1920 px. Header 64 px; sidebar 232 đến 248 px; content padding 24 px; khoảng cách card 16 đến 24 px. Nền #F4F7FB; panel #FFFFFF; primary #0176D3; heading #032D60; text #1F2937; muted #59677C; border #DDE5EF; success #18794E; warning #A15C00; danger #BA2532. Không gradient. AI accent tím #6F4BC3 chỉ dùng ở nhãn, icon và panel nhỏ.

Font ưu tiên Inter hoặc Noto Sans có đủ dấu Việt, fallback system sans. Body 14 px, table 13 đến 14 px, heading 24 đến 30 px, KPI 28 đến 36 px. Line height tối thiểu 1.4. Không giảm bảng xuống chữ quá nhỏ để nhét nhiều cột. Table cho chọn cột, ghim tên, scroll ngang trong vùng bảng và export theo quyền.

Component chung: AppShell, TenantSwitcher, GlobalSearch, Breadcrumb, PageHeader, FilterBar, MetricCard, MetricDefinitionPopover, SourceBadge, DataFreshness, StatusBadge, DataTable, ChartFrame, EmptyState, ErrorState, Skeleton, Drawer, ConfirmDialog, ApprovalDiff, EvidencePanel, BudgetGuard, AIResponse, Toast và AuditTimeline.

Mọi metric card có số, đơn vị, kỳ, nguồn và nghĩa của biến động. Spend tăng không luôn tô xanh; màu dựa vào hướng tốt/xấu theo KPI. Nhãn trạng thái có text và icon, không chỉ màu. Nút disabled có lý do. Modal có focus trap, Escape và trả focus; destructive action không đặt nút mặc định cạnh thao tác thông thường mà thiếu xác nhận.

Responsive: sidebar thu gọn dưới 1200 px; dưới 768 px thành drawer. KPI hai cột hoặc một cột; bảng chuyển sang card hoặc giữ scroll vùng riêng. Mobile ưu tiên xem, nhận cảnh báo và duyệt có bằng chứng; không ép toàn bộ rule builder lên một màn nhỏ. Tuân thủ mục tiêu WCAG 2.2 AA: contrast, bàn phím, focus visible, label, chart summary và reduced motion. Biểu đồ không là nguồn thông tin duy nhất.

## 19 Hợp đồng API nội bộ

API dưới /api/v1, trả JSON. ID là UUID/ULID opaque, không suy ra tenant từ ID. Pagination dùng cursor ổn định. Filter gồm scope, date range, timezone, reporting basis; chỉ cho sort theo allowlist. Response gồm data, page, meta với request_id, data_as_of, snapshot_id, partial và warnings. Error có code, message_vi, retryable, field_errors và correlation_id; không lộ token hoặc stack trace.

Mutation dùng Idempotency-Key và optimistic concurrency qua version hoặc If-Match. Request key giống nhau với body khác phải trả 409. Thiếu quyền 403; không có resource trong tenant trả 404; stale version 409; validation 422; upstream unavailable 503 kèm trạng thái tác vụ. Tác vụ async trả 202 và operation_id. Không trả success=true trước khi mutation thực sự được xác minh.

Nhóm endpoint: /organizations; /brands; /products; /knowledge; /goal-plans; /connections; /ad-accounts; /data-sources; /sync-jobs; /data-quality; /campaigns; /revenue; /alerts; /recommendations; /approvals; /action-plans; /automation-rules; /automation-policies; /allocations; /creatives; /campaign-drafts; /experiments; /lessons; /assistant; /reports; /memberships; /audit-events; /emergency-stops. Đây là API nội bộ đề xuất, không phải endpoint trực tiếp của Meta, TikTok hoặc Google.

SSE dùng cho tiến độ job, trạng thái hành động và câu trả lời AI. Event có sequence, type và entity version; client reconnect bằng last_event_id, đồng thời fallback polling có backoff. Không phát token hoặc PII qua event stream không được lọc quyền.

## 20 Yêu cầu phi chức năng và vận hành

Mục tiêu nghiệm thu ban đầu, cần đo bằng load test: một tenant 30 ad accounts, 100 nghìn đối tượng quảng cáo đang quản lý và 5 triệu metric facts; dashboard đọc snapshot p95 dưới 2 giây; list API p95 dưới 800 ms trên tải kiểm thử đã công bố; enqueue action dưới 1 giây; thời gian platform apply được đo riêng và không tính như SLA nội bộ. Không gọi những mục tiêu này là benchmark đã đạt.

Log có tenant_id, trace_id, job_id, action_id và provider_request_id đã làm sạch. Theo dõi queue lag, sync success, data freshness, error by provider, cost LLM, token expiry, budget reservations stale và unknown operations. Alert nội bộ cho mất heartbeat worker và tăng lỗi mutation. Có dashboard riêng cho vận hành hệ thống.

Backup database hàng ngày và point-in-time recovery nếu môi trường hỗ trợ. Mục tiêu RPO 15 phút, RTO 4 giờ phải được kiểm chứng trong diễn tập trước khi cam kết. Secrets có rotation. Mỗi môi trường dev/staging/prod có credential riêng. Demo adapter không được dùng để báo kết nối production thành công.

Kiểm soát chi phí: hạn mức LLM theo tenant/task, cache truy vấn không nhạy cảm theo snapshot, giới hạn kích thước context, retry budget. Cắt nhiệm vụ AI vượt cost budget không được bỏ mất action audit. User vẫn xem dữ liệu và vận hành thủ công nếu dịch vụ AI không khả dụng.

## 21 Các mốc triển khai và cổng chuyển giai đoạn

Mốc 1: nền tảng tenant/auth/design system, 32 route và fixture; chưa kết nối thật. Mốc 2: read-only ba nền tảng, CRM, metrics và quality gates; đối soát khớp trong tolerance đã định. Mốc 3: tri thức, KPI, cảnh báo và đề xuất có nguồn; không ghi tự động. Mốc 4: một số hành động có duyệt, idempotency, reconcile và kill switch; chạy staging hoặc test account phù hợp. Mốc 5: bounded automation, shadow và canary với tài khoản được giao. Mốc 6: điều phối portfolio, creative pipeline, experiments và learning có kiểm chứng.

Không chuyển mốc vì chỉ có giao diện đẹp. Mỗi mốc có demo end-to-end, test tự động, audit log và checklist vận hành. Một nền tảng chưa có quyền ghi vẫn có thể hoàn thành read-only; capability phải hiển thị thật và không dùng UI giả để che phần chưa tích hợp.

## 22 Định nghĩa hoàn thành

Hoàn thành triển khai khi tất cả user journeys được test với dữ liệu fixture, không có route chết, các trạng thái loading/empty/error/forbidden/stale tồn tại; kiểm tra tenant isolation thành công; công thức tài chính đúng; proposal không có quyền không thể mutate; retry không nhân đôi lệnh; unknown result được reconcile; budget race được ngăn; late conversions cập nhật đúng; mobile có luồng cảnh báo và duyệt; audit truy nguyên từ KPI tới action và outcome.

Trước live, người phụ trách xác nhận capability matrix, API version, conversion source, attribution basis, hạn mức và người trực sự cố. Những mục không hỗ trợ được liệt kê rõ, không ghi hoàn thành bằng mock. Hướng dẫn triển khai, .env.example không có secrets, seed data, migrations, backup/restore và runbook cần nằm trong repository.

## 23 Nguồn kỹ thuật để kiểm tra lại khi triển khai

Các nguồn dưới đây được dùng để định hướng phạm vi, không thay thế việc thử API thực tế và rà soát phiên bản khi bắt đầu code.

- Meta Marketing API overview: https://developers.facebook.com/documentation/ads-commerce/marketing-api/overview
- Meta Ads Insights: https://developers.facebook.com/documentation/ads-commerce/marketing-api/insights
- TikTok Marketing API overview: https://business-api.tiktok.com/portal/docs/marketing-api-overview/v1.3
- TikTok data latency: https://business-api.tiktok.com/portal/docs/data-latency-for-reports/v1.3
- Google recommendations: https://developers.google.com/google-ads/api/docs/recommendations
- Google conversion management: https://developers.google.com/google-ads/api/docs/conversions/overview
- Google OAuth access model: https://developers.google.com/google-ads/api/docs/oauth/access-model
- Salesforce Lightning Design System: https://www.lightningdesignsystem.com/



# Mô hình dữ liệu và hợp đồng triển khai

## 1 Quy ước dữ liệu

Mọi entity nghiệp vụ có id opaque, tenant_id, created_at, updated_at và version. Các entity bất biến như audit event có occurred_at thay cho cập nhật. Timestamps là timestamptz UTC; money là bigint minor units và currency ISO. Numeric ratios là decimal, không lưu chuỗi phần trăm. Enum được version hóa. Mọi khóa ngoại phải bảo toàn tenant. Ví dụ schema là thiết kế nội bộ, không sao chép trực tiếp payload nền tảng.

## 2 Danh mục entity

| Entity | Trường riêng bắt buộc | Quan hệ và ràng buộc |
|---|---|---|
| tenants | name, timezone, currency, status | Một biên dữ liệu; status active/suspended/closed |
| memberships | user_id, role_id, scope_json, status | Unique tenant và user; thu hồi làm session quyền hết hiệu lực |
| brands | name, owner_id, parent_brand_id | Không cho cây có chu trình |
| products | brand_id, sku, name, price_minor, currency, capacity | Unique tenant và sku; price không âm |
| product_versions | product_id, effective_at, values, verified_by | Version giá và claim bất biến sau duyệt |
| offers | product_id, start_at, end_at, conditions, status | end_at lớn hơn start_at; không phát hành ưu đãi hết hạn |
| documents | storage_key, mime, checksum, state, source_uri | Checksum để phát hiện trùng; quyền theo tenant |
| knowledge_claims | document_id, source_span, subject, value, valid_from, valid_until, verification | Mỗi claim phải có provenance |
| knowledge_conflicts | claim_ids, impact_scope, state, resolution | Resolution lưu người, nguồn và lý do |
| goal_plans | name, period_start, period_end, state, approved_version | Không có hai plan active xung đột cùng scope mà không có ưu tiên |
| goal_metrics | plan_id, metric_key, target, source_id, basis, priority | Metric định nghĩa trước; source bắt buộc cho active |
| connections | provider, secret_ref, status, granted_scopes, revoked_at | Secret chỉ là reference; không trả ra frontend |
| ad_accounts | connection_id, external_id, provider, currency, timezone | Unique provider và external_id theo quy tắc ownership |
| capability_snapshots | account_id, api_version, capabilities, checked_at, expires_at | Capability unknown không được ghi |
| ad_entities | account_id, external_id, parent_id, entity_type, config, config_hash | Unique account và external_id và type |
| metric_facts | entity_id, metric_key, date, value, dimensions, attribution, time_basis, snapshot_id | Unique natural key đã chuẩn hóa; dùng upsert |
| sync_jobs | source_id, window, cursor, watermark, state, accepted, rejected | Mỗi checkpoint có thể retry độc lập |
| quality_findings | source_id, check_type, severity, evidence, state | Liên kết các decision bị chặn |
| leads | crm_id, source_event_id, status, qualified_at, source_metadata | Dedup theo nguồn; không theo tên |
| customers | crm_id, first_valid_order_at, identity_ref | PII lưu vùng riêng theo quyền |
| orders | external_id, customer_id, gross, discount, refunded, net, currency, state | Unique nguồn và external_id; doanh thu net không tính trùng |
| attribution_assignments | order_id, touchpoint_id, model_version, weight, amount | Tổng weight mỗi order/model không quá 1 |
| conversion_outbox | event_id, target, payload_hash, consent_ref, state, receipt | Unique event_id và target; retry không nhân đôi |
| alerts | fingerprint, severity, entity_id, state, assignee, first_seen, last_seen | Gộp theo fingerprint và window |
| recommendations | kind, target_id, before, after, evidence_snapshot, policy_version, expires_at, state | Cần hash before và payload approval |
| approvals | proposal_id, payload_hash, actor_id, decision, reason, expires_at | Không reuse sau payload thay đổi |
| action_plans | proposal_id, actor_id, policy_id, idempotency_key, state | Unique tenant và idempotency_key |
| action_operations | plan_id, target_id, request_hash, provider_receipt, state, verified_at | Không mark verified chỉ từ HTTP 200 |
| budget_envelopes | scope, period, ceiling, reserved, committed_forecast, safety_buffer | Đồng bộ bằng lock và transaction; mọi số cùng currency |
| budget_reservations | envelope_id, action_id, amount, lease_until, state | Unique action; release hoặc reconcile theo kết quả |
| automation_policies | version, scope, allowed_actions, autonomy, limits, approved_by | Không tự sửa bởi agent |
| automation_rules | policy_id, condition_dsl, action_template, cooldown, state | DSL typed, allowlist operators |
| allocation_scenarios | plan_id, vector, constraints, assumptions, forecast_interval, state | Tổng phân bổ trong envelope; từng kênh min/max |
| creatives | product_id, current_version, status, tags | Mỗi version có quyền tài sản và claim refs |
| creative_versions | creative_id, content, asset_ids, claims, approval_hash | Duyệt phiên bản, không duyệt entity vô thời hạn |
| assets | storage_key, mime, dimensions, duration, checksum, license_scope, expires_at | Không publish khi quyền hết hạn |
| campaign_drafts | account_id, goal_id, step, config, validation, status | Publish qua action plan, không ghi trực tiếp |
| experiments | hypothesis, primary_metric, guardrails, design, stopping_rule, state | Lock scope để tránh optimizer can thiệp |
| learning_records | action_id, before_snapshot, after_snapshot, outcome, confounders, evaluation_at | Bài học giữ phạm vi và maturity |
| lessons | record_ids, statement, scope, state, reviewer | Candidate trước khi active |
| ai_runs | task_type, model_id, prompt_version, tool_calls, source_refs, cost, state | Không lưu chain of thought hay token bí mật |
| report_jobs | scope, format, snapshot_id, requester_id, state, storage_key | URL tải có thời hạn và kiểm tra quyền |
| audit_events | actor, action, object, before_hash, after_hash, correlation_id, occurred_at | Append-only; chống sửa từ UI |
| outbox_events | topic, aggregate_id, payload_version, payload, published_at | Ghi cùng transaction với nghiệp vụ |

## 3 Index và lưu trữ

Index chính theo tenant_id + scope + ngày cho báo cáo; tenant_id + state + created_at cho hàng đợi UI; unique constraint cho idempotency và natural keys. Metric facts partition theo tháng khi quy mô cần; không partition mọi bảng từ đầu. Raw data có retention riêng, không để dữ liệu khách hàng vô thời hạn vì tiện debug. Các trường lookup bí mật dùng reference hoặc hash phù hợp, không index plaintext nhạy cảm không cần thiết.

## 4 Ví dụ request tạo đề xuất

```json
{
  "kind": "UPDATE_DAILY_BUDGET",
  "target_id": "demo_account_01_campaign_01",
  "before": {"daily_budget_minor": 2000000, "currency": "VND"},
  "after": {"daily_budget_minor": 2200000, "currency": "VND"},
  "expected_config_version": 17,
  "evidence_snapshot_id": "demo_snapshot_2211",
  "policy_version": 4,
  "reason": "Chi phí lead đạt dưới ngưỡng kế hoạch trong kỳ dữ liệu đã trưởng thành",
  "evaluation_after_hours": 72
}
```

ID ở ví dụ chỉ là fixture, production dùng ID opaque từ backend. Server tính lại delta và validate, không tin expected impact từ frontend. 72 giờ là cấu hình minh họa, phải đổi theo conversion lag thực tế.

## 5 Ví dụ response tác vụ

```json
{
  "data": {
    "operation_id": "demo_operation_001",
    "state": "QUEUED",
    "approval_required": false,
    "next_step": "REVALIDATE_AND_EXECUTE"
  },
  "meta": {
    "request_id": "demo_request_001",
    "snapshot_id": "demo_snapshot_2211",
    "partial": false
  }
}
```

QUEUED không được render thành Đã áp dụng. Frontend subscribe operation progress, chỉ hiện thành công cuối cùng khi state VERIFIED. Nếu provider review đang chờ, ghi Đã tạo và đang chờ nền tảng xét duyệt.

## 6 Mã lỗi nội bộ

| Code | HTTP | UI và xử lý |
|---|---|---|
| TENANT_FORBIDDEN | 403 | Không đủ quyền; không lộ dữ liệu tenant khác |
| CAPABILITY_UNAVAILABLE | 422 | Hiện khả năng thiếu và đường dẫn kiểm tra quyền |
| STALE_CONFIGURATION | 409 | Nạp lại before/after và yêu cầu duyệt mới |
| APPROVAL_EXPIRED | 409 | Tạo quyết định mới; không tự gia hạn |
| BUDGET_GUARD_REJECTED | 422 | Hiện giới hạn và phần ngân sách khả dụng |
| DATA_NOT_READY | 422 | Chỉ rõ nguồn trễ và quyết định bị chặn |
| EXPERIMENT_LOCKED | 409 | Mở experiment; emergency override cần lý do |
| IDEMPOTENCY_CONFLICT | 409 | Cùng key khác body; không gửi lại mù |
| PROVIDER_RATE_LIMITED | 503 | Retry theo lịch; UI không spam nút |
| PROVIDER_OUTCOME_UNKNOWN | 202 | Đang đối soát, tạm khóa thao tác trùng |
| PARTIAL_EXECUTION | 202 | Hiện từng thao tác thành công và thất bại |
| EMERGENCY_FREEZE | 409 | Automation đang dừng, chỉ người có quyền được mở lại |

## 7 Sự kiện hệ thống

Các event domain gồm connection.revoked; sync.completed; data_quality.failed; goal_plan.activated; recommendation.created; approval.granted; action.queued; action.submitted; action.verified; action.unknown; budget.reserved; budget.released; experiment.completed; lesson.validated; emergency.freeze_enabled. Event envelope có tenant_id, event_id, occurred_at, schema_version, aggregate_id, correlation_id và payload. Consumer lưu processed event_id để chống xử lý lặp.

## 8 Bộ dữ liệu kiểm thử tối thiểu

Tạo hai tenant cách ly; mỗi tenant có hai brand; tenant demo có chín account, ba mỗi nền tảng. Có account read-only, token expired, campaign unsupported và conversion delayed. Tạo campaign đang học, creative chưa duyệt, offer hết hạn, một đơn bị hai nền tảng tự nhận công, một refund đến muộn, một action timeout nhưng đã thành công upstream, một batch partial và hai lệnh tranh cùng budget envelope.

Tất cả tên, tài khoản, số điện thoại và email fixture là giả; email dùng example.com. Demo adapter trả sự kiện có thể tái tạo, không gọi mạng. Live adapter phải được chọn tường minh bằng cấu hình môi trường và capability gate, không tự bật sau khi thêm một token.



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


# Bộ tiêu chí nghiệm thu và kiểm thử

Đây là danh mục kiểm thử cần triển khai, không phải báo cáo các test production đã chạy. Ngoài 32 tiêu chí riêng ở đặc tả màn hình, áp dụng các tình huống dưới đây.

| ID | Tình huống kiểm thử | Kết quả mong đợi |
|---|---|---|
| T01 | User tenant A truy cập ID của tenant B | 404 hoặc 403; không lộ nội dung |
| T02 | Truy vấn vector không có tenant filter | Bị từ chối ở repository/service |
| T03 | URL báo cáo hết hạn | Không tải được, yêu cầu xác thực lại |
| T04 | Thu hồi role khi tab approve đang mở | Server từ chối khi click duyệt |
| T05 | User tự sửa tenant_id trong request | Không thay scope server |
| T06 | OAuth callback state sai | Kết nối bị hủy |
| T07 | Secret xuất hiện trong log test | Test redaction thất bại và phải sửa |
| T08 | File chứa chỉ dẫn tăng ngân sách | Chỉ coi là nội dung tài liệu, không tạo action |
| T09 | Upload file loại không cho phép | Chặn trước khi index |
| T10 | URL nguồn trỏ localhost/internal metadata | SSRF guard chặn |
| T11 | Hai metric rows có cùng natural key | Upsert không cộng trùng |
| T12 | Webhook một event gửi ba lần | Một nghiệp vụ, ba receipt nếu cần |
| T13 | Backfill sửa conversion hôm trước | Snapshot mới, lịch sử quyết định giữ nguyên |
| T14 | Thiếu một ngày chi tiêu | Partial badge và chặn quyết định cần tổng đủ |
| T15 | Đổi timezone báo cáo | Biên ngày đúng, không mất hoặc nhân đôi record |
| T16 | Hai tài khoản khác currency | Không cộng raw money; quy đổi có nguồn tỷ giá |
| T17 | Tổng CTR từ hai campaign | Tính tổng clicks/tổng impressions |
| T18 | Zero conversions | CPA N/A; spend và zero outcomes vẫn hiển thị |
| T19 | Platform báo cùng một order | Business revenue ghi một lần |
| T20 | Refund đến muộn | Net và evaluation cập nhật theo accounting basis |
| T21 | Lead thô thành qualified sau ba ngày | Cohort và maturity được bảo toàn |
| T22 | Một order thiếu attribution | Nằm unmatched, không tự gán kênh thắng |
| T23 | Đơn giá hoặc ưu đãi hết hạn | Creative mới không dùng thông tin hết hạn |
| T24 | Tài liệu hai mức giá mâu thuẫn | Claim liên quan bị chặn publish đến khi resolve |
| T25 | KPI không có nguồn doanh thu | Không active goal plan |
| T26 | Close rate nhập 120% | Validation lỗi |
| T27 | CPA trần âm | Báo không khả thi, không tạo budget scale |
| T28 | Account read-only gửi update budget | Server trả CAPABILITY_UNAVAILABLE hoặc forbidden |
| T29 | Hai request cùng idempotency key/body | Một ActionPlan, response thống nhất |
| T30 | Cùng key khác body | 409 IDEMPOTENCY_CONFLICT |
| T31 | Hai worker tăng cùng budget envelope | Lock/reservation ngăn vượt phần khả dụng |
| T32 | Worker timeout sau platform đã apply | Reconcile rồi verified, không gửi lại mù |
| T33 | Worker chết khi reservation đang giữ | Lease và recovery đối soát, không mất nghĩa vụ chi |
| T34 | Human edit sau proposal | STALE_CONFIGURATION, duyệt cũ mất hiệu lực |
| T35 | Approval hết hạn | Không execute |
| T36 | Payload after đổi sau duyệt | Hash mismatch, không execute |
| T37 | Provider rate limit | Backoff và queue, không retry dồn |
| T38 | Provider trả 200 nhưng state chưa đổi | Submitted hoặc reconciling, không verified |
| T39 | Batch một phần thất bại | Per-item statuses và partial tổng |
| T40 | Giảm Meta xong, tăng Google lỗi | Saga partial, tính lại phần còn lại |
| T41 | Rule tăng và rule giảm cùng target | Ownership/conflict policy quyết định một controller |
| T42 | Native rule ngoài hệ thống đổi budget | Drift detection và invalidation |
| T43 | Rule shadow trigger | Log would-act nhưng không gọi mutation |
| T44 | Data stale khi rule đã queued | Revalidate trước execute và block |
| T45 | Freeze automation lúc queue đang chạy | Job chưa gửi bị chặn theo generation |
| T46 | Pause ads khi một API lỗi | Hiển thị target nào đã pause, target nào chưa |
| T47 | Resume sau freeze | Quyền, data gates và policy kiểm tra lại |
| T48 | Một click approve bị double-click | Một approval hiệu lực, một plan |
| T49 | Tự duyệt khi four-eyes bật | Bị chặn |
| T50 | Thay biến thử nghiệm bằng optimizer | Experiment lock chặn trừ emergency override |
| T51 | Kết quả A/B chưa đủ mẫu | Inconclusive, không gắn winner |
| T52 | Quan sát trước/sau có mùa vụ | Không khẳng định nhân quả chắc chắn |
| T53 | Bài học candidate mới | Không tự đổi active policy |
| T54 | Bài học tenant A tốt | Không tự truyền dữ liệu riêng sang tenant B |
| T55 | AI viện dẫn metric không tồn tại | Schema/evidence validator từ chối |
| T56 | AI gọi arbitrary provider endpoint | Tool gateway allowlist chặn |
| T57 | Câu hỏi tăng mạnh ngân sách | Yêu cầu giá trị cụ thể hoặc tạo draft chưa execute |
| T58 | LLM timeout | User vẫn xem dữ liệu; trả lỗi có retry, không mutate |
| T59 | Export người không có PII permission | Redact hoặc từ chối theo policy |
| T60 | Mobile 390px | Không tràn ngang trang; approve đọc đủ evidence |
| T61 | Keyboard-only trong modal | Focus trap, Escape, trả focus đúng |
| T62 | Màu trạng thái bị tắt | Text/icon vẫn phân biệt được |
| T63 | Hết dữ liệu bảng | Empty state có CTA đúng quyền |
| T64 | Filter đổi tenant | Selection và cache scope cũ bị xóa |
| T65 | Pagination và sort | Không trùng/bỏ hàng khi cursor ổn định |
| T66 | API version đổi schema upstream | Adapter contract test báo lỗi, không silently đổi nghĩa |
| T67 | Khôi phục backup | Đo RPO/RTO và đối soát outbox/operations |
| T68 | Audit export | Truy nguyên goal → proposal → approval → action → result |

## Dữ liệu mẫu và kiểm thử tài chính

Fixture tổng: spend 120000000 VND; revenue_net 600000000; new_customers 100; qualified_leads 1000; contribution_before_ads 240000000. Kết quả: chi phí khách mới từ ads 1200000; chi phí lead đạt 120000; ROAS nội bộ 5 nếu tất cả revenue fixture được phân bổ; đóng góp sau ads 120000000. Không suy ra CAC đầy đủ nếu chưa có chi phí ngoài quảng cáo.

Tách test unit (money, metrics, policy), integration (tenant, database, queue, adapters), contract (payload/version/capability), E2E (onboarding, data, approval, publish), fault injection (timeout/partial/race), UI accessibility và load. Không dùng screenshot test để thay thế kiểm thử nghiệp vụ tiền và quyền.


# Master prompt triển khai TAKI ADS AI OS

Bạn là đội kỹ thuật xây sản phẩm quản trị quảng cáo Meta, TikTok và Google Ads. Đọc đầy đủ đặc tả, hợp đồng dữ liệu, đặc tả 32 màn hình, bộ kiểm thử và design tokens trước khi code. Ảnh UI là tham chiếu thiết kế; nghiệp vụ trong đặc tả là nguồn chuẩn khi ảnh minh họa giản lược dữ liệu. Viết giao diện tiếng Việt có dấu. Không dùng ảnh screenshot làm toàn bộ giao diện; phải dựng component thật, bảng thật và form thật.

## Kết quả phải tạo

Một repository chạy được với frontend, API, workers, migrations, fixtures, tests, tài liệu cài đặt và runbook. Có demo mode hoàn chỉnh không cần token thật. Production adapters là module riêng, chỉ bật theo cấu hình và capability được xác minh. Không gọi mock là đã kết nối quảng cáo thật.

## Công nghệ và cấu trúc

Dùng TypeScript, React/Next.js, PostgreSQL, Redis và queue, object storage; có thể chọn Fastify hoặc NestJS cho API. Kiểm tra phiên bản ổn định hiện hành và khóa lockfile. Tổ chức apps/web, apps/api, apps/worker-sync, apps/worker-actions và packages/domain, contracts, connectors, design-system, ai, test-fixtures. Không triển khai microservice quá mức ở phiên bản đầu.

## Quy tắc giao diện

Theo design tokens và 32 ảnh: nền sáng, xanh #0176D3, navy #032D60, table rõ, header trắng, sidebar trắng, radius 8px, không gradient, không neon. Mọi screen có loading, empty, error, forbidden, stale. Mọi nút có hành vi hoặc disabled với lý do; không để nút giả. Table có filter, pagination, selection, sort, source và thời điểm cập nhật. Responsive có mobile overview, alert và approval. Không chỉ đổi tên một dashboard để giả làm 32 màn hình.

## Quy tắc nghiệp vụ không được bỏ

1. Tenant isolation ở server, database, cache, storage và AI retrieval.
2. Tiền dùng integer/decimal chính xác; giữ currency và timezone; không cộng reach hoặc revenue nền tảng thành doanh thu thật.
3. LLM không có token nền tảng; không tính hạn mức bằng văn bản tự do; mọi action qua gateway.
4. Mỗi action có idempotency, precondition, policy, evidence snapshot, budget guard và reconcile.
5. Approval gắn payload hash; sửa cấu hình sau duyệt phải duyệt lại.
6. Timeout upstream là unknown; đối soát trước retry.
7. Capability unknown hoặc dữ liệu stale thì chặn hành động phụ thuộc.
8. Dừng automation và pause ads là hai workflow riêng.
9. Không tự nâng KPI, trần chi, quyền hoặc autonomy.
10. Chuyển ngân sách đa nền tảng là saga có partial state, không giả atomic transaction.
11. Không hardcode 20% scale hoặc 50 conversions như chuẩn mọi nền tảng.
12. Quy trình AI phải có nguồn, thời điểm, phạm vi, mức chắc chắn và cách kiểm chứng.

## Thứ tự triển khai bắt buộc

Mốc 1: app shell, auth demo, tenant, design system, 32 routes và fixtures. Kiểm tra desktop/mobile và khả năng truy cập. Mốc 2: contracts, database, read-only adapters và data quality. Mốc 3: knowledge, KPI, revenue, alerts và recommendations. Mốc 4: approvals, action gateway, budget ledger, idempotency, reconcile và emergency. Mốc 5: rules shadow/canary, bounded automation. Mốc 6: allocation, creative workflow, campaign builder, experiments, feedback loop và AI assistant.

Ở từng mốc: liệt kê scope; tạo migration và test trước các invariant rủi ro; triển khai; chạy lint/typecheck/unit/integration/E2E phù hợp; tự mở giao diện kiểm tra; sửa lỗi; cập nhật status và known limitations. Không dừng ở kế hoạch hoặc chỉ tạo file cấu trúc. Không tuyên bố production ready nếu chưa có kết nối thật, test capability và nghiệm thu.

## Cách xử lý thông tin thiếu

Chọn giả định có ghi rõ cho lựa chọn kỹ thuật đảo ngược được. Với thông tin ảnh hưởng chi tiêu, quyền, conversion source, attribution và claim quảng cáo, tạo cấu hình cần xác nhận và giữ chế độ quan sát. Không invent endpoint nền tảng. Tra tài liệu chính thức và viết contract tests. Nếu API không hỗ trợ, hiển thị rõ và giữ nhánh thao tác thủ công.

## Hoàn thành mỗi mốc

Trả các chức năng đã chạy, test đã chạy và kết quả, lỗi còn lại, cách khởi động demo và bước tiếp theo. Trước khi dùng tiền thật, kiểm tra quyền đã được giao và hạn mức rõ ràng; bản demo tuyệt đối không tự bật live bằng việc thấy credential trong môi trường.
