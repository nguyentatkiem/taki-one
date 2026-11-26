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

