# TAKI SEO AGENT OS — PRO MAX

ĐẶC TẢ SẢN PHẨM VÀ KIẾN TRÚC TRIỂN KHAI • Phiên bản 1.0 • 22/11/2026

Chủ sản phẩm: Nguyễn Tất Kiểm — TAKI GROUP. Tài liệu thiết kế một nền tảng dùng được cho nhiều ngành; dữ liệu TAKI trong ảnh chỉ là bộ minh họa. Đây là đầu vào để phát triển phần mềm, không phải phần mềm đã kết nối website thật.

## 1. Định nghĩa sản phẩm

TAKI SEO AGENT OS quản trị toàn bộ chu trình tăng trưởng organic: hiểu doanh nghiệp → đo hiện trạng → nghiên cứu nhu cầu → xác định cơ hội → lập kế hoạch → sản xuất nội dung → kiểm duyệt → xuất bản → kiểm tra kỹ thuật → đo kết quả → thử nghiệm → cập nhật kiến thức và chính sách. Người quản lý điều hành nhiều website trên cùng một hệ thống, với quyền và dữ liệu tách biệt.

Mục tiêu kinh doanh là tạo nhu cầu phù hợp, lead đủ chuẩn, đơn hàng và giá trị kinh tế có thể đối soát. Clicks, impressions, thứ hạng, citation AI là chỉ số giải thích; không tự động thay thế kết quả kinh doanh. Hệ thống tối ưu trong quyền được giao, có bằng chứng, ngân sách, phiên bản và khả năng dừng.

Phạm vi bàn giao gồm đặc tả sản phẩm; hợp đồng dữ liệu và API nội bộ; 40 màn hình; 12 vai trò agent; playbook vận hành; bộ nghiệm thu; master prompt; design tokens và bộ ảnh. Phần hình ảnh mô tả bố cục. Công thức, trạng thái và hợp đồng trong tài liệu là nguồn chuẩn khi ảnh giản lược. Thông số hạ tầng là mục tiêu thiết kế cần đo khi triển khai.

## 2. Chân dung người dùng và trách nhiệm

| Vai trò | Công việc chính | Quyền mặc định |
|---|---|---|
| Owner / CEO | Mục tiêu, ngân sách, danh mục website, quyết định rủi ro | Đọc toàn tenant; duyệt mục tiêu/policy; không tự động có credential CMS |
| SEO Lead | Chiến lược, ưu tiên, mapping URL, nghiệm thu | Quản lý dự án được giao; duyệt thay đổi trong hạn mức |
| Technical SEO | Crawl, index, schema, migration | Phân tích và tạo changeset; ghi production theo policy |
| Content Strategist | Cụm chủ đề, brief, lịch biên tập | Tạo và duyệt brief theo phân quyền |
| Writer / Editor | Viết, sửa, kiểm tra chất lượng | Sửa draft; gửi duyệt; không tự cấp quyền xuất bản |
| Subject Expert | Xác minh nghiệp vụ, claim, kiến thức ngành | Duyệt chứng cứ và phần chuyên môn trong phạm vi |
| Publisher | Đặt lịch, xuất bản bản đã duyệt | Ghi CMS bằng action gateway, không sửa payload đã duyệt |
| Analyst | Attribution, cohort, thử nghiệm, báo cáo | Đọc dữ liệu đã cấp quyền; dữ liệu cá nhân được che |
| Developer | Sửa template, redirect, performance | Nhận change request và triển khai qua staging/PR |
| Tenant Admin | Thành viên, SSO, quyền, kết nối | Quản trị quyền; mọi thay đổi quyền có audit |
| Agency / Client Viewer | Xem dự án khách hàng được chỉ định | Read-only; không xem credential, chi phí và khách hàng tenant khác |
| AI service identity | Tác vụ cụ thể | Quyền tối thiểu theo tool và project; không dùng tài khoản Owner |

Người tạo changeset rủi ro cao không tự duyệt chính changeset đó. Tenant có thể quy định hai người duyệt độc lập cho thay domain, robots toàn site hoặc redirect diện rộng. Đây là chính sách của sản phẩm, không phải yêu cầu của mọi công cụ tìm kiếm.

## 3. Giá trị phải hoàn thành theo hành trình

Hành trình đầu tiên: tạo workspace → chọn website sở hữu → xác minh kết nối → nhập KPI và nguồn lực → nhập kiến thức ngành → chạy baseline có giới hạn → nhận danh sách cơ hội đã giải thích → duyệt sprint đầu tiên. Nếu chưa có credential, demo mode chạy đầy đủ trên fixtures và gắn nhãn rõ.

Hành trình nội dung: chọn intent → xác định URL đích hoặc tạo URL mới → tạo brief có giá trị riêng → lấy tư liệu chuyên gia → viết từng phần → kiểm tra claim/media/schema → duyệt phiên bản → kiểm tra CMS trước ghi → đăng hoặc đặt lịch → đọc lại bản remote → xác nhận nội dung/URL → đo theo cửa sổ phù hợp.

Hành trình kỹ thuật: phát hiện lỗi có chứng cứ → chấm severity và phạm vi → tạo diff và đề xuất khắc phục → mô phỏng trên staging → duyệt → triển khai canary → kiểm tra HTTP/render/indexability → mở rộng hoặc khôi phục. Không sửa hàng loạt trên production chỉ dựa vào một điểm audit.

Hành trình tăng trưởng: chọn giả thuyết → xác định URL/quần thể và baseline → chọn metric chính và guardrail → chạy thay đổi nhỏ → ghi nhận biến gây nhiễu → chờ đủ dữ liệu → phân tích → duyệt bài học → điều chỉnh kế hoạch hoặc policy có phiên bản. Hệ thống được phép kết luận “chưa đủ bằng chứng”.

## 4. Ranh giới chức năng và điều không được hứa

Sản phẩm có thể nghiên cứu, lập đề xuất, soạn nội dung, kiểm tra kỹ thuật, ghi CMS được cấp quyền, theo dõi kết quả và điều phối tác vụ. Không bảo đảm TOP 1, index tức thì, xuất hiện trong câu trả lời AI hoặc doanh thu tăng theo tỷ lệ cố định. Không có “điểm SEO của Google” do hệ thống tự tạo.

Không thiết kế chiến lược phát tán bài kém chất lượng hàng loạt, tạo review giả, mua backlink tự động, cloaking, nội dung ẩn để thao túng AI hoặc thu thập trái phép dữ liệu riêng tư. Chất lượng, nguồn gốc và giá trị riêng là điều kiện vận hành, không phải một con số mật độ từ khóa. Các chính sách spam và nội dung hữu ích chính thức là tham chiếu [R02, R15].

SEO địa phương, ecommerce, đa ngôn ngữ và programmatic SEO có module riêng; bật theo ngành và quyền nguồn dữ liệu. Không áp một cấu trúc bài cho mọi website. Tài khoản hoặc endpoint chưa hỗ trợ phải hiện “chưa hỗ trợ”, không thay bằng dữ liệu giả trong live mode.

## 5. Cấu trúc đa doanh nghiệp và đa website

Tenant → Workspace/Brand → Project → Site → Locale → URL là cấu trúc quản trị. Một tenant có thể có nhiều brand, mỗi project có nhiều site được xác minh. Một domain có thể có nhiều property nguồn; giữ mapping rõ, không cộng Domain property và URL-prefix property của cùng site thành hai website.

Mọi resource nghiệp vụ phải mang tenant_id; resource thuộc site mang project_id và site_id. Server xác thực quan hệ này từ phiên đăng nhập, không tin tenant_id do client tự gửi. Cache, object storage, vector index, export, webhooks, queue và signed URLs đều mang scope tenant. Composite foreign key hoặc validation tương đương ngăn liên kết document của tenant A với bài tenant B.

URL identity không đồng nhất với canonical. Lưu raw_url, normalized_url, fetched_url, declared_canonical và observed_google_canonical riêng. Quy tắc chuẩn hóa là phiên bản theo site: không tự bỏ query parameters có ý nghĩa, không tự chuyển path về lowercase, không gộp http/https hoặc slash khi chưa xác minh hành vi máy chủ.

## 6. Lớp kết nối và capability registry

Mỗi connector triển khai: discover(), authorize(), capabilities(), sync(), health(), revoke(); với connector ghi có prepare(), execute(), reconcile() và khả năng compensate() nếu thực sự hỗ trợ. Capability có trạng thái supported, unsupported, unknown, degraded; kèm account scope, API version, checked_at, documentation_ref và test result.

| Nguồn | Vai trò | Giới hạn thiết kế |
|---|---|---|
| Google Search Console | Clicks, impressions, vị trí trung bình, query/page/country/device | Không đồng nhất tổng property với tổng query; phân trang không bảo đảm có mọi hàng [R03] |
| Search Console URL Inspection | Quan sát trạng thái bản URL trong index | Không là live test hoặc API yêu cầu index đại trà [R04] |
| GSC BigQuery export | Lưu dữ liệu dài hạn và truy vấn lớn | Không tự có lịch sử trước lúc bật export; có chi phí Cloud [R05] |
| GA4 Data API / BigQuery | Session, event, key event và hành vi onsite | Ghi metadata về ngưỡng, sampling hoặc giới hạn nếu nguồn trả; không suy identity từng người từ aggregate [R06] |
| CRM / Đơn hàng / ERP | Lead, đơn, hủy, hoàn tiền, doanh thu và chi phí | Dedupe và attribution theo mô hình đã chọn; không đồng nhất lead với khách hàng |
| WordPress | Draft, content, media, status và publish | Trường SEO plugin/metadata phải xác minh, không mặc định core REST API ghi được mọi plugin [R07] |
| Headless CMS / Shopify / Webflow | Nội dung theo capability cụ thể | Adapter bổ sung cần contract test và quyền tương ứng trước live |
| SERP / Keyword / Backlink provider | Dữ liệu nghiên cứu theo license | Volume, difficulty, authority là metric của nhà cung cấp, có phạm vi và thời điểm |
| CrUX / Lighthouse | Field experience và lab diagnostics | Giữ nguồn, device, cửa sổ và fallback; thiếu mẫu không là điểm 0 [R08] |
| IndexNow | Thông báo URL thay đổi cho engine tham gia | Nhận thông báo không có nghĩa đã crawl/index [R09] |
| Bing / Google AI reporting | Báo cáo hiện diện AI có sẵn cho property | Kiểm tra surface, quyền và API thực tế; UI có báo cáo không đồng nghĩa API đã có [R10, R11] |

OAuth dùng state, PKCE khi phù hợp, callback allowlist và secret vault. Token không vào prompt, browser storage hoặc audit text. Quyền ghi CMS chỉ cấp cho gateway. Thay đổi connector capability phải làm mất hiệu lực những kế hoạch ghi phụ thuộc chưa thực thi.

## 7. Dữ liệu, độ mới và đối soát

Pipeline gồm raw immutable → normalized → semantic metrics → evidence snapshot → recommendation. Raw giữ response hash và request metadata, không giữ secret. Sync job có watermark theo nguồn, backfill window cấu hình, checkpoint, partition và reconciliation. Re-run cùng partition phải idempotent.

Phân biệt ingestion_time với event_time và data_through_date. Một sync vừa thành công không có nghĩa số liệu của hôm nay đầy đủ. Metrics phải có freshness_state, completeness_state, scope_hash và definition_version. So sánh kỳ chỉ khi có cùng số ngày hoàn chỉnh hoặc gắn nhãn chưa hoàn chỉnh. Ngày của nguồn giữ timezone gốc; việc quy đổi tổng hợp phải rõ quy tắc.

Khi nguồn thay đổi dữ liệu quá khứ, tạo revision và tái tính aggregate bị ảnh hưởng. Không ghi đè snapshot đã dùng để phê duyệt; recommendation mới có thể tham chiếu snapshot mới và vô hiệu bản cũ. Quality checks: duplicate key, missing partition, impossible negative count, property mismatch, zero spike, missing currency, unrecognized source và schema drift.

GSC aggregate không thể join trực tiếp query-level với từng khách hàng. Query ẩn/anonymized và hàng không trả về phải được giữ như hạn chế nguồn, không điền từ khóa suy đoán. Các số liệu GSC và GA4 có định nghĩa khác nhau; dashboard đặt cạnh nhau được nhưng không giả là cùng tập người.

## 8. Từ điển chỉ số và công thức

| Metric | Định nghĩa triển khai | Lưu ý |
|---|---|---|
| CTR GSC | Tổng clicks / tổng impressions trong cùng scope | Mẫu số 0 trả null; không lấy trung bình CTR của các hàng |
| GSC average position | Dùng aggregate nguồn hoặc trọng số đúng với grain tương thích | Không so trực tiếp với một SERP rank ở Hà Nội |
| Organic sessions | Session trong GA4 theo channel definition có version | Session source, first user source và event attribution là các nghĩa khác nhau |
| Qualified lead rate | Lead đủ chuẩn / lead hợp lệ của cùng cohort CRM | Có eligibility và ngày định nghĩa cohort |
| Close rate | Khách mua hoặc đơn theo định nghĩa / qualified leads cùng cohort | Chọn rõ đơn hay khách; không trộn hai loại |
| Net revenue | Doanh thu theo chính sách tài chính đã chọn trừ hủy/hoàn/chiết khấu tương ứng | Thuế, doanh thu ghi nhận và tiền thu phải có định nghĩa riêng |
| Revenue attributed to SEO | Tổng net revenue × credit của organic theo mô hình attribution | Credit theo order/model cộng không quá 1; không phải incremental revenue |
| Cost per qualified lead | Chi phí SEO được phân bổ / lead đủ chuẩn được phân bổ | Chi phí gồm nội dung, nhân sự, công cụ theo policy; không gọi là CAC |
| SEO CAC | Chi phí thu hút phân bổ / số khách hàng mới phân bổ | Không dùng toàn bộ đơn mua lại làm khách mới |
| Contribution after SEO | Contribution trước chi phí SEO phân bổ − chi phí SEO phân bổ | Chỉ hiển thị khi có cost of goods/variable cost đủ dữ liệu |
| Sample citation rate | Số response hợp lệ có citation site / số response hợp lệ trong bộ mẫu | Error, skipped và unsupported không vào mẫu số; hiện cả số lượng |
| Internal coverage | Hạng mục đã đáp ứng / hạng mục kế hoạch đủ điều kiện | Chỉ số nội bộ, không là market share hoặc thẩm quyền Google |

Demo fixture dùng 48.000 clicks, 1.200.000 impressions nên CTR 4%; 42.000 organic sessions từ GA4; 400 lead CRM, 320 qualified, 80 đơn xác nhận; net revenue phân bổ 480 triệu; chi phí SEO phân bổ 90 triệu. Các tập nguồn này không mặc định nối identity toàn phần. Không trình bày 480/90 là lợi nhuận ROI; chỉ là revenue-to-cost nếu cần và được đặt đúng tên.

## 9. Bộ não doanh nghiệp, ngành và bằng chứng

Onboarding knowledge cần sản phẩm, nhóm khách hàng, vùng địa lý, quy trình mua, lợi thế có chứng cứ, giới hạn claim, chuyên gia, tài liệu kỹ thuật, tone of voice, điều kiện giá, FAQ, quy trình sales, objection, khả năng phục vụ và nội dung cấm. Dùng bộ câu hỏi ở playbook để bổ sung phần thiếu.

Mỗi nguồn có owner, quyền sử dụng, ngày hiệu lực, ngày rà soát, locale, scope, checksum và mức tin cậy. Chunk giữ trang/đoạn gốc. Retrieval lọc quyền trước semantic search, không chỉ lọc sau khi LLM đã nhìn dữ liệu. Claim registry liên kết phát biểu → bằng chứng → người duyệt → thời hạn. Một nguồn bị thu hồi phải đánh dấu mọi bài và brief phụ thuộc cần kiểm tra.

Hiểu ngành được kiểm chứng bằng tập câu hỏi có đáp án do chuyên gia phê duyệt: phân biệt sản phẩm, mô tả khách hàng, giải thích quy trình, nhận biết claim không được phép và trích nguồn chính xác. Đánh giá theo độ đúng dữ kiện, mức đầy đủ nguồn, khả năng nói chưa biết và khả năng nhận biết mâu thuẫn. Không dùng số tài liệu đã nạp làm bằng chứng AI đã hiểu chính xác.

## 10. Nghiên cứu từ khóa và SERP

Nguồn gồm dữ liệu site, seed từ sản phẩm/khách hàng, hỗ trợ khách hàng, tìm kiếm nội bộ, provider nghiên cứu và SERP snapshot được phép. Quy trình: normalize theo locale → giữ provenance → phân loại brand/non-brand → intent/job-to-be-done → cluster → map URL → chấm business fit → chuyên gia rà soát.

Volume có source, quốc gia, ngôn ngữ, kỳ đo và range nếu có. “Không có volume” khác “không có nhu cầu”. Priority score khởi đầu có thể là tổng trọng số của business fit, evidence, demand, opportunity và effort; mỗi thành phần 0–1, trọng số có version và tổng 1. Giá trị thiếu không tự thành 0: trả confidence thấp hoặc cần review. Không biến score thành xác suất lên TOP.

Clustering kết hợp embedding, SERP overlap và intent. Các tín hiệu phụ thuộc quota/provider phải được cache theo snapshot. Có preview, thao tác tách/gộp, lý do và rollback mapping. Cannibalization chỉ là ứng viên khi nhiều URL cùng phục vụ intent và cạnh tranh dữ liệu quan sát; nhiều URL xuất hiện cho cùng query chưa đủ để kết luận gây hại.

## 11. Topical map, thực thể và chiến lược nội dung

Topic graph gồm pillar, supporting topic, product, persona, entity, question, URL và evidence. Edge có loại supports, compares, solves, prerequisite hoặc links_to. Mọi node có mục tiêu người đọc và mục tiêu kinh doanh, tránh chỉ là danh sách từ khóa.

Mỗi locale/intent xác định primary URL và vai trò URL khác. Coverage có bốn trạng thái missing, planned, drafted, published; chất lượng và performance là chiều riêng. Không tính bài đã đăng nhưng sai intent là đã bao phủ đủ. Ưu tiên nội dung có kinh nghiệm thật, dữ liệu riêng, công cụ hữu ích, case study đã xác minh, so sánh minh bạch hoặc hướng dẫn có thể thực hiện.

Một roadmap phải chứa dependency, owner, effort, due date và outcome metric. Việc fix indexability của landing page có thể đi trước viết thêm supporting content. Công suất writer, editor và expert được tính riêng; AI tăng tốc draft không đồng nghĩa bỏ bottleneck chuyên gia duyệt.

## 12. Content factory có chất lượng và phiên bản

Content state: idea → brief_draft → brief_approved → drafting → factual_review → editorial_review → changes_requested hoặc approved → scheduled/publishing → published_verified → monitoring → refresh_candidate → archived. Archived là trạng thái nội bộ; không mặc định xóa remote page.

Brief phải có audience, intent, câu hỏi cần giải đáp, outline có lý do, unique value, nguồn, người chịu trách nhiệm, CTA, URL đích, liên kết cần thiết và tiêu chí hoàn thành. Nội dung thiếu trải nghiệm cần chuyên gia bổ sung, không giả mạo trải nghiệm sản phẩm hoặc tác giả.

Editor lưu revisions bất biến, từng patch có before/after và nguồn đề xuất. Người dùng chấp nhận từng đoạn; auto-save dùng optimistic version. Các cổng chất lượng gồm intent, factuality, originality/value, source rights, brand, accessibility, metadata và technical correctness. Điểm tổng chỉ hỗ trợ ưu tiên; blocker không được che bởi điểm trung bình cao.

Chức năng similarity giúp tìm trùng nội bộ và đoạn cần review. Không tuyên bố “AI detector xác nhận bài do người viết” hoặc “đạt X từ là chuẩn SEO”. Độ dài, format, density và headings theo nhiệm vụ người dùng, không quota cứng để lên hạng. Có template theo ngành nhưng schema template cũng phải có version.

## 13. Publish gateway và bảo vệ website

Changeset là đơn vị ghi có scope, URL list, expected remote revision, before snapshot, after payload, evidence, risk, approvals, expiry và policy_version. Action gateway kiểm tra auth, capability, policy, blocklist URL, budget, content revision, CMS precondition rồi mới gọi adapter.

Preflight phải kiểm tra slug collision; title/body/media; author; claim; internal links; canonical/indexability; SEO fields thực sự hỗ trợ; schema; lịch theo timezone; quyền xuất bản. Approval gắn payload_hash. Bất kỳ sửa đổi nội dung hoặc target nào làm approval hết hiệu lực.

Worker dùng idempotency key và distributed lease. Với CMS không có idempotency native, dùng remote marker/plugin đã cấp quyền, resource mapping và reconcile theo content hash; không blind retry create khi timeout. Create thành công chỉ là remote accepted. Published_verified cần đọc lại remote id/URL/content/state, kiểm tra URL response và ghi bằng chứng. Cache/CDN stale có trạng thái riêng.

Khôi phục là một changeset mới dựa trên snapshot, kiểm tra remote revision hiện tại. Không ghi đè thay đổi của người khác sau lần xuất bản. Revert content không bảo đảm khôi phục thứ hạng hay traffic. Nội dung đã được người đọc/crawler nhìn thấy không thể “chưa từng tồn tại”.

## 14. Crawler, render và kiểm toán kỹ thuật

Crawler có seed sitemap/URL, allowlist host/path, exclude patterns, robots handling, rate per host, concurrency, max depth, URL budget, byte budget, time budget và render budget. Mặc định HTTP fetch; JS rendering chỉ cho template/URL được chọn, sandbox browser không giữ phiên người dùng. Giữ response, redirect chain, headers, timing, links và content hash.

Fetcher chặn localhost/private/link-local/metadata IP, userinfo URL, scheme lạ, DNS rebinding, redirect ra host ngoài scope và file quá lớn. Xác thực lại DNS/IP sau mỗi redirect. Không crawl admin/logout/cart/account hoặc URL ký số khi chưa có policy chuyên biệt. Dùng user-agent nhận diện đúng, không giả Googlebot.

Nhóm lỗi: status, redirect, canonical, robots/noindex, title/heading, content duplicate, internal links/orphans, structured data, image, hreflang, render và performance. Severity tính theo impact, scope và confidence; mỗi issue có evidence và cách kiểm chứng. Audit score là chỉ số nội bộ có công thức versioned. Robots kiểm soát crawl, không phải công cụ đảm bảo xóa URL khỏi index [R12].

## 15. Indexing, sitemap, canonical và migration

Quản lý URL discovery, sitemap membership, submitted notification, inspection result và observed index state độc lập. Scheduler ưu tiên kiểm tra URL quan trọng, lỗi và URL mới trong quota; cache result theo inspected_at. Google Indexing API chỉ dùng cho loại nội dung đủ điều kiện theo tài liệu, không dùng làm “ép index mọi bài” [R16].

Canonical là tín hiệu và cần quan sát quyết định engine; không giả đổi canonical thì Google lập tức chọn theo. Mapping canonical phải tính ngôn ngữ, parameter, pagination, product variant và site policy [R13]. Migration yêu cầu inventory, mapping, staging, loop/chain checks, backup, rollout và theo dõi lỗi/traffic. Mass noindex, redirect, domain move và robots toàn site luôn cần duyệt cấp cao.

## 16. Hiệu suất, schema, internal links và đa ngôn ngữ

Performance lưu URL/origin scope, mobile/desktop, lab environment, field window và sample availability. Các chỉ số thực địa và một lần chạy lab không thay thế nhau; mức đánh giá phải theo nguồn và phiên bản threshold. Không suy performance score trực tiếp thành thứ hạng [R08].

Internal link proposal phải có source paragraph, target relevance, anchor tự nhiên, target indexability và page revision. Loại trừ template nhạy cảm; giới hạn số thay đổi theo trang và batch. Chèn liên kết cần preview và kiểm tra sau khi CMS render.

Schema dùng dữ kiện hiện trên trang, xác minh loại và required properties. Tách syntax validation, semantic alignment và eligibility. Không bịa rating hoặc thêm thông tin không có trên trang; valid markup không đảm bảo rich result [R14].

Hreflang mapping theo locale pair, tính reciprocal, self reference, x-default khi phù hợp, canonical và HTTP status. Bản địa hóa có người duyệt thuật ngữ, tiền tệ, ví dụ và CTA, không chỉ dịch máy. Hướng dẫn chính thức là tham chiếu [R17].

## 17. Ecommerce, local và authority

Ecommerce kết nối catalog chính thức; giữ price, availability, variants và source freshness. Template phải có dữ liệu riêng hữu ích, kiểm tra duplicate, chọn canary và đánh giá trước rollout. Facet indexing là quyết định theo nhu cầu, inventory và crawl impact. Không tạo hàng nghìn URL giống nhau chỉ đổi địa danh/từ khóa.

Local SEO quản lý branch identity, NAP, hours, service area, category, location page và profile capability. Review reply là draft cho người có quyền; không tạo review giả hay suy API có mọi tính năng. Rank grid là dữ liệu mẫu theo tọa độ, không là vị trí chung cho toàn thành phố.

Authority module nhập backlink/mention có license và thời điểm, xác minh new/lost với recrawl. Có quản lý cơ hội PR, asset có giá trị và bản nháp outreach. Việc gửi email, mua dịch vụ hoặc disavow không tự thực hiện trong quyền SEO thông thường. Provider authority score được gắn tên nhà cung cấp, không gọi là Google authority.

## 18. AI search visibility và cách đo có giới hạn

Ba lớp đo tách biệt: báo cáo first-party của nền tảng; bộ prompt/query mẫu có phương pháp; referral/on-site/CRM. Từng lớp có mẫu số, nguồn, kỳ và phạm vi. Google đã công bố thêm insights/controls cho AI Search; thiết kế hỗ trợ khi capability thực tế có sẵn nhưng không tự suy API đã cung cấp mọi field [R10]. Bing AI Performance có báo cáo citation theo surface hỗ trợ; tách khỏi rank và traffic [R11].

Bộ mẫu lưu prompt_set_version, exact_prompt, locale, geography, surface, model/version nếu biết, time, run_id, repetitions, response, citations, errors và collection_method. Model API, browser consumer UI, SERP provider và báo cáo first-party là các surface khác nhau. Không tổng hợp chúng thành “độ phủ AI toàn cầu”.

Mention là có tên thương hiệu; citation là URL được dẫn; retrieval không nhìn thấy không tự được suy là citation. Tỷ lệ chỉ tính trên response hợp lệ, hiện số lỗi và interval/variability nếu đủ mẫu. Có thể so hai kỳ chỉ khi phương pháp và bộ mẫu tương thích. Các bản trả lời khác nhau không phải lỗi phần mềm nếu engine có biến động.

Tối ưu tập trung nội dung đúng, độc đáo, dễ hiểu, crawlable và có chứng cứ. Không bán llms.txt, schema đặc biệt hoặc thủ thuật nhồi câu như điều kiện bắt buộc để xuất hiện trên AI Search [R01]. Đề xuất có thể thử nghiệm nhưng phải ghi là giả thuyết của sản phẩm.

## 19. Feedback loop và thí nghiệm

Metric monitoring chạy theo cadence nguồn; quyết định hiệu quả SEO không dùng vòng lặp mỗi vài phút để sửa bài. Cửa sổ đánh giá phụ thuộc crawl/index lag, lượng traffic, seasonality và loại thay đổi. Cấu hình minimum observation period, sample requirements, cooldown và no-overlap window theo policy; không mặc định mọi thử nghiệm là 7 ngày.

Experiment registry lưu primary metric, unit, assignment, exclusion, baseline, control/comparison, planned analysis, stopping criteria và confounders. Với SEO không thể ngẫu nhiên ở user như ads, có thể dùng page/template cohorts hoặc phased rollout; ghi rõ giả định và hạn chế. Nhóm nhỏ hoặc trend không tương đồng có thể chỉ cho kết luận quan sát.

Lesson state: candidate → reviewed → approved → active → expired/revoked. Bài học có site/industry/locale scope, evidence, confidence và applicability. Không đem thành công của một website tự áp lên mọi tenant. Policy thay đổi cần duyệt mới, không để LLM tự viết lại quyền hệ thống.

## 20. Kiến trúc triển khai đề xuất

Frontend TypeScript/React/Next.js; API TypeScript modular monolith; PostgreSQL cho transaction và RLS; object storage cho raw evidence/media; Redis cho queue/cache/locks; worker sync, crawler, render, content, publisher và evaluator tách process. Vector retrieval dùng index có tenant scope; warehouse dùng khi dữ liệu lớn và workload đã chứng minh nhu cầu. Khóa phiên bản ổn định tại lúc triển khai, không dùng version bịa.

Repo: apps/web, apps/api, apps/worker-sync, apps/worker-crawl, apps/worker-publish; packages/domain, contracts, connectors, ai, design-system, fixtures, observability. HTTP API không gọi LLM hoặc crawl dài đồng bộ. Request trả job_id, trạng thái qua polling/SSE có reconnect. Dùng outbox cho event sau transaction; inbox dedupe cho webhook.

Một task có DAG dependencies, deadline, priority, cost reservation, policy context và input snapshot. Supervisor lập kế hoạch; workers thực hiện theo công cụ được cấp. Tool result là dữ liệu chưa đáng tin. Policy engine quyết định quyền bằng code, không bằng nội dung tự đánh giá của model.

## 21. Chi phí và giới hạn tài nguyên

Tách chi phí công cụ SEO, SERP queries, crawl/render, LLM token, storage, publish workload và nhân sự. Mỗi job ước tính chi phí, reserve budget, settle actual, release phần chưa dùng. Rate limit là per provider/account/tenant/host; không dùng thêm tài khoản để né quota.

Chính sách degradation: giảm tần suất từ khóa ưu tiên thấp; dùng cache còn hợp lệ; giảm render; chuyển workflow sang draft; dừng khi chạm cap. Không tự thay provider gửi dữ liệu doanh nghiệp ra ngoài nếu provider chưa được chấp thuận. Dashboard chi phí có actual, reserved, forecast và confidence, không gộp thành actual.

## 22. Bảo mật, dữ liệu riêng tư và vận hành

RBAC kết hợp resource scope; MFA/SSO theo enterprise; audit bất biến; secrets vault; encryption at rest/in transit; signed URL thời hạn ngắn; export theo quyền; retention theo loại dữ liệu. PII từ CRM tối thiểu hóa trước analytics/LLM. Nội dung bài, HTML và source doc phải sanitize để tránh stored XSS và prompt injection.

Crawl/import file có size/type giới hạn và sandbox. CSV export chống formula injection. Job không nhận lệnh shell tự do từ model. Webhook kiểm tra chữ ký, timestamp và replay. Sự cố credential thu hồi scope liên quan, dừng action và vẫn giữ bằng chứng đã redacted.

Incident cần severity, owner, timeline và affected scope. Dừng automation ngăn job mới/điểm ghi tiếp theo nhưng không tự gỡ bài đã đăng. Lệnh đang unknown phải reconcile. Rollback chỉ khôi phục resource được chọn khi preconditions còn đúng; không hứa khôi phục traffic.

## 23. Yêu cầu phi chức năng và đích nghiệm thu

Đích tải giai đoạn đầu: 20 tenant, 100 site, 100.000 URL/site trong kho; active crawl một site giới hạn theo cấu hình riêng. Đây là giả định để thiết kế test, chưa là benchmark. Dashboard cached p95 dưới 2 giây, API read p95 dưới 500 ms ở workload đã công bố; tác vụ dài trả 202 trong 1 giây mục tiêu. Measure ở môi trường staging có cấu hình và dataset ghi rõ.

Đích availability API 99,9%/tháng không bao gồm upstream nhưng phải báo tổng end-to-end availability riêng. Backup theo RPO tối đa 24 giờ, RTO mục tiêu 4 giờ cho pilot; trước production nâng theo hợp đồng và chạy restore drill. Không ghi “đã đạt” khi chưa đo. Accessibility WCAG 2.2 AA là mục tiêu kiểm tra; keyboard, focus, contrast, table semantics và screen-reader labels phải được nghiệm thu.

## 24. Lộ trình triển khai và tiêu chí ra mắt

M1 Foundation: auth, tenant, 40 routes, design system, fixtures, connectors read-only, data quality. M2 Research: knowledge, keyword/SERP, topical map, KPI và roadmap. M3 Content: brief, editor, review, assets, calendar và publish sandbox. M4 Technical: crawler, URL audit, index, schema, links, performance, migrations dry-run. M5 Controlled automation: gateway, policies, budgets, canary, reconciliation, alerts. M6 Growth: attribution, AI visibility, experiments, lessons, enterprise hardening.

Mỗi mốc phải có demo chạy được, migrations, seed, tests, runbook, changelog và giới hạn đã biết. Có thể làm song song những module độc lập trong đội triển khai nhưng không bỏ dependency của gateway trước live publish. Live pilot khởi đầu 1 website, scope URL nhỏ, read-only baseline, draft, reviewed publish, canary, rồi mới bounded autonomy.

Điều kiện ra mắt: không rò dữ liệu tenant; không xuất bản bản chưa duyệt; không tạo trùng sau timeout; không bỏ qua hard blocker; có dừng automation; restore/reconcile được kiểm chứng; không giả báo cáo missing thành 0; mọi màn hình có trạng thái lỗi và quyền. Các tình huống cụ thể nằm trong bộ nghiệm thu.
