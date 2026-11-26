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
