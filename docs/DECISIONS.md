# Decision log

Các giả định kỹ thuật đảo ngược được, theo yêu cầu "Khi thiếu thông tin" của master prompt. Mỗi quyết định ghi lý do và cách đảo ngược.

| # | Ngày | Quyết định | Lý do | Cách đảo ngược |
|---|---|---|---|---|
| D01 | 22/11/2026 | Stack giống dự án TAKI ADS AI OS: Next.js 16.4.6, React 19.3.1, Tailwind 4.3.5, Fastify 5.12.8, zod 4.6.7, pg 8.23.1, PGlite 0.5.17, vitest 5.1.1, TypeScript 5.9.3 | Thống nhất stack giữa các sản phẩm TAKI; phiên bản đã cài và chạy ổn định trên máy | Đổi phiên bản trong package.json, chạy lại test |
| D02 | 22/11/2026 | Demo dùng PostgreSQL nhúng (PGlite) + worker nhúng; production dùng Postgres thật + worker riêng | Demo chạy không cần Docker; cùng SQL, cùng RLS | Đặt `DATABASE_URL` |
| D03 | 22/11/2026 | Hàng đợi job trên Postgres (SKIP LOCKED, lease, fence token) thay vì Redis | Quy mô pilot (20 tenant, 100 site) không cần Redis; giữ transaction nhất quán với outbox | Thêm adapter queue Redis cho `claimJobs/enqueueJob` khi đo được nhu cầu |
| D04 | 22/11/2026 | Object storage là thư mục cục bộ theo tenant (`OBJECT_STORE_DIR/<tenant>/...`), URL tải tạm ký HMAC có hạn | Pilot một máy; giữ hợp đồng storage_ref | Adapter S3 tương thích cùng giao diện |
| D05 | 22/11/2026 | Project hiện hành lưu trong phiên server; đổi project tải lại trang | Server không tin project_id client gửi; bỏ response cũ của project trước (T006) | Chuyển sang project trong URL kèm kiểm tra server |
| D06 | 22/11/2026 | Vai trò theo project qua `memberships.project_roles` ghi đè `roles` | Đặc tả yêu cầu một người nhiều project khác quyền | Bảng role_binding riêng nếu cần quyền theo site |
| D07 | 22/11/2026 | Retrieval tri thức theo từ khoá + lọc quyền SQL, chưa dùng vector index | Lọc quyền trước khi tìm là bất biến; không thêm vector DB chỉ để có tên công nghệ | Thêm pgvector có cột tenant_id/project_id, lọc trước rồi mới tìm |
| D08 | 22/11/2026 | Agent dùng DemoProvider tất định; provider live chỉ bật khi được chấp thuận | Không gửi dữ liệu doanh nghiệp ra provider chưa duyệt; test tất định | Thêm provider live (ví dụ Claude qua Agent SDK, gói đăng ký) sau khi Owner duyệt phạm vi dữ liệu |
| D09 | 22/11/2026 | CMS demo là bảng `demo_remote_posts` có tiêm lỗi (timeout trước/sau commit, rate limit, draft only) | Kiểm thử đối soát và chống trùng không cần website thật | WordPress REST adapter đã viết, bật khi có application password + contract test |
| D10 | 22/11/2026 | Crawl demo dùng site minh hoạ trong bộ nhớ (vẫn qua `checkUrl`); crawl HTTP thật dùng `GuardedHttpFetcher` (lookup kiểm IP lúc kết nối) | Không crawl website thật khi chưa có quyền | `LIVE_CRAWL_ENABLED=true` cho site đã xác minh |
| D11 | 22/11/2026 | Kỳ báo cáo demo cố định 01-28/11/2026 (28 ngày hoàn chỉnh), đồng hồ demo neo 29/11/2026 09:30 giờ VN | Fixtures tái lập được, hạn duyệt vẫn chạy theo thời gian thực đã trôi | Production dùng `systemClock` và kỳ theo data_through |
| D12 | 22/11/2026 | Mô hình attribution demo `demo_last_non_direct_v1`; đơn có tổng credit > 1 bị loại khỏi tổng và báo | Credit theo đơn không vượt 1 (T024) | Cấu hình mô hình khác có version |
| D13 | 22/11/2026 | Live adapter GSC/GA4 trả "chưa hỗ trợ" thay vì gọi API khi chưa cấu hình | Không bịa endpoint/quota; capability unknown không thành supported | Hiện thực adapter theo R03/R06 + contract test |
