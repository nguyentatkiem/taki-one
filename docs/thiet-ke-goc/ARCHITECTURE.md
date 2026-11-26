# Kiến trúc TAKI ONE

## Quyết định hiện tại

Giữ 9 ứng dụng làm các miền nghiệp vụ độc lập. Repo tổng sở hữu giao diện điều hành, registry và gateway; chưa ghép mã nguồn, không chép database và không đổi auth của các repo con. Đây là lựa chọn nền tảng trong lúc chưa có quyền đọc code, cần đánh giá lại sau audit.

Frontend hiện dùng HTML/CSS/ES modules, server dùng Node built-in để chạy không cần tải dependency. Không có bằng chứng các repo con dùng cùng framework. Có thể thay frontend bằng React sau khi thống nhất stack mà vẫn giữ hợp đồng gateway.

```mermaid
flowchart TD
  CEO["CEO / Người dùng"] --> Shell["TAKI ONE · Giao diện chung"]
  Shell --> Gateway["Gateway · Session · Registry"]
  Gateway -. "Adapter cần triển khai" .-> Business["Kinh doanh: CRM, Đơn hàng, Đối tác"]
  Gateway -. "Adapter cần triển khai" .-> Operations["Vận hành: People, Workspace, Knowledge"]
  Gateway -. "Adapter cần triển khai" .-> Marketing["Marketing: Ads, SEO, Video"]
```

Đường nét đứt thể hiện phần **chưa kết nối thật**. Không có dữ liệu từ 9 hệ thống đang chảy vào dashboard.

## Các lớp thống nhất cần triển khai

| Lớp | Hiện có | Phần tiếp theo |
|---|---|---|
| Giao diện | Shell, registry, launcher, tìm kiếm ứng dụng | Điều hướng sâu theo route thật; đồng nhất trải nghiệm |
| Danh tính | Một tài khoản admin của repo tổng | IdP OIDC, login redirect, đổi authorization code, logout chung |
| Phân quyền | Admin shell | Tenant, membership, role, permission và policy trong từng API |
| Dữ liệu đọc | Generic summary contract, validation, cache 15 giây | Adapter thực tế và semantic layer |
| Dữ liệu ghi | Chỉ các quyết định DEMO | API nghiệp vụ có authorization, idempotency, audit và giới hạn hành động |
| Đồng bộ | Chưa có | Outbox, event bus, inbox dedup, retries và dead-letter queue |
| AI | Card concept có nhãn | Dịch vụ AI có quyền dữ liệu, provenance, duyệt hành động |
| Vận hành | Node process, local JSON demo, kiểm thử | TLS, secret manager, DB bền vững, monitoring, backup và migration |

## Đề xuất chủ sở hữu dữ liệu — chưa xác minh mã nguồn

| Đối tượng | Nguồn chủ đề xuất | Quy tắc |
|---|---|---|
| Khách hàng / Lead | CRM | Dùng customer_id chuẩn, không tạo bản sao tùy ý ở 9 app |
| Đơn hàng / Hợp đồng / Thanh toán | Order–Contract–Payment | Tách doanh thu ghi nhận, tiền thu và khoản phải thu |
| Nhân sự | People | employee_id chuẩn liên kết với subject từ IdP |
| Công việc / Hội thoại | Workspace | Các app tham chiếu task_id; dữ liệu chat cần quyền theo cuộc hội thoại |
| Tài liệu / SOP / DNA | Knowledge | Version, chủ sở hữu và quyền tài liệu đi cùng trích dẫn |
| Đối tác / Referral / Hoa hồng | Partner–Affiliate | Hoa hồng tính từ giao dịch được xác nhận, không tính hai lần |
| Chi phí quảng cáo | Ads | Phân biệt nguồn nền tảng và số tiền quyết toán |
| Nội dung SEO | SEO | site_id, canonical URL và content_id |
| Video / Lịch xuất bản | Video | channel_id, video_id, publication_id |

## Luồng mục tiêu sau tích hợp

Ví dụ CRM → Đơn hàng → Thanh toán → Hoa hồng:

- CRM tạo cơ hội, liên kết `customer_id`.
- Order OS tạo đơn gắn cơ hội và khách hàng; tiến trình chịu quyền của người dùng.
- Payment xác nhận giao dịch từ nguồn đáng tin cậy và phát sự kiện qua outbox.
- Affiliate tiêu thụ sự kiện, chống trùng theo event_id và tính hoa hồng theo rule đã version.
- Gateway đọc số liệu đã chuẩn hóa; không cộng cả order value và payment amount thành hai khoản doanh thu.

Đây là thiết kế mục tiêu, **không phải luồng đã viết hoặc chạy** trong v0.1.

## Tiêu chí để được gọi là “đã kết nối”

Mức 1: Có URL giao diện — chỉ là launcher.

Mức 2: Adapter trả đúng summary, module và tenant — đọc số liệu đã xác minh.

Mức 3: Người dùng đăng nhập chung, quyền được kiểm tra ở các dịch vụ.

Mức 4: Workflow xuyên ứng dụng chạy trên staging, retry/idempotency/audit được kiểm chứng.

Bản hiện tại có nền để cấu hình mức 1 và gọi adapter mức 2, chưa có ứng dụng nào đạt mức 2. Không quảng bá trạng thái này là hoàn thành ERP hay hợp nhất 9 phần mềm.
