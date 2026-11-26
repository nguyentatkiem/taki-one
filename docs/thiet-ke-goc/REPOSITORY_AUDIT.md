# Báo cáo kiểm tra truy cập repository

Ngày kiểm tra: **25/11/2026**, tài khoản connector: **nguyentatkiem**.

## Kết quả có bằng chứng

Đã yêu cầu metadata của cả 9 repository bằng kết nối GitHub được người dùng cung cấp. Cả 9 phản hồi `HTTP 404 / NOT_FOUND`. Danh sách repository truy cập được khi lọc owner `nguyentatkiem` là rỗng. Kiểm tra lại `taki-crm` sau khi bắt đầu dựng giao diện vẫn trả về 404.

404 có thể là repo private chưa cấp quyền, đường dẫn sai, repo được chuyển/đổi tên hoặc repo không tồn tại. **Không đủ bằng chứng để kết luận repo không tồn tại.** Tài khoản đã xác thực không đồng nghĩa GitHub App đã được cài trên đúng tài khoản và được quyền đọc các repo đó.

| Repository | Kết quả truy cập | Đã đọc code | Stack / DB / Auth / API |
|---|---|---|---|
| `nguyentatkiem/taki-partner-affiliate-os` | 404 | Chưa | Chưa xác minh |
| `nguyentatkiem/taki-knowledge-os` | 404 | Chưa | Chưa xác minh |
| `nguyentatkiem/taki-order-contract-payment-os` | 404 | Chưa | Chưa xác minh |
| `nguyentatkiem/taki-crm` | 404 | Chưa | Chưa xác minh |
| `nguyentatkiem/taki-workspace` | 404 | Chưa | Chưa xác minh |
| `nguyentatkiem/taki-people-os` | 404 | Chưa | Chưa xác minh |
| `nguyentatkiem/taki-ads-ai-os` | 404 | Chưa | Chưa xác minh |
| `nguyentatkiem/taki-seo-agent-os` | 404 | Chưa | Chưa xác minh |
| `nguyentatkiem/taki-video-agent` | 404 | Chưa | Chưa xác minh |

GitHub CLI trên máy chưa có phiên xác thực sử dụng được. Môi trường shell cũng không phân giải được github.com. Không clone, không push, không tạo remote repository.

## Cần mở quyền

Vào `https://github.com/settings/installations`, kiểm tra GitHub App của kết nối đang dùng đã được cài cho tài khoản sở hữu các repo. Nếu ứng dụng chưa nằm trong tài khoản này, quay lại bước cấu hình kết nối GitHub để cài đúng tài khoản. Cấp quyền đọc đủ 9 repo, hoặc gửi lại đường dẫn nếu chúng nằm ở tổ chức khác. Không cần chuyển repo sang public, không gửi token vào hội thoại.

## Phạm vi phải quét sau khi truy cập được

1. Pin default branch và commit SHA để có snapshot có thể tái lập.
2. Đọc `AGENTS.md`, README, dependency manifests, lockfiles và scripts; không thực thi script không tin cậy trước khi review.
3. Xác định framework frontend/backend, routing, build/deploy, runtime và URL triển khai.
4. Đọc auth middleware, session/cookie/JWT, tenant model, roles/policies và quyền truy cập bản ghi.
5. Kiểm kê schema/migrations, khóa chính và chủ sở hữu customer/employee/order/payment/partner.
6. Đọc endpoint/OpenAPI, webhooks, jobs, queue, storage và CORS/CSP.
7. Kiểm tra API nào thật, API nào dùng mock; trạng thái test và hạ tầng.
8. Xác định dữ liệu nguồn duy nhất cho từng chỉ số, đơn vị, kỳ, timezone và soft-delete.
9. Lập thay đổi adapter nhỏ cho từng repo, thêm contract tests, chạy staging trước production.

`npm run audit:repos` cung cấp inventory sơ bộ có SHA và các file trọng điểm trong `.audit/`. Script này **không thay thế việc đọc code chuyên sâu**, và chưa được chạy thành công với 9 repo. Không đưa `.audit` chứa nội dung repo private lên nơi công khai.
