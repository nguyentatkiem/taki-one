# Ma trận quyền App 10

Nguồn: `packages/contracts/src/permissions.ts` (vai trò → quyền) và `apps/api/src/lib/access.ts` (quyền bản ghi). Server kiểm mọi request; giao diện chỉ ẩn/khoá nút.

## Hai loại phiên

| Phiên | Cookie | Route | Danh tính | Quyền |
|---|---|---|---|---|
| Nhân viên | `taki_pos_sid` | `/api/v1/*` trừ `/api/v1/portal/*` | `members.kind = employee` | Theo vai trò bên dưới |
| Đối tác | `taki_pos_psid` | CHỈ `/api/v1/portal/*` | `members.kind = partner` + `partner_id` | Chỉ dữ liệu của `ctx.partner`; mọi tham số trỏ tới đối tác khác → 404 nhất quán + audit "access.denied" |

Token đối tác gọi endpoint quản trị → 401; phiên nhân viên gọi cổng → 401 (không giả danh đối tác).

## Vai trò

| Vai trò | Phạm vi đối tác | Được làm chính | Không được |
|---|---|---|---|
| Chủ doanh nghiệp (owner) | Toàn doanh nghiệp | Xem tổng thể, duyệt chính sách (step-up), duyệt điều chỉnh, duyệt lệnh chi | Tự gửi chi |
| Quản lý kênh đối tác (channel_manager) | Toàn doanh nghiệp | Hồ sơ, thẩm định, membership, thoả thuận, chương trình (đề xuất/mô phỏng chính sách), chiến dịch, tài nguyên, link, coupon, lead, tranh chấp lead (khi được giao độc lập), khiếu nại, rủi ro | Duyệt chính sách, duyệt chi, xem quyền hiệu lực |
| Sales | Đối tác có lead mình phụ trách | Xem lead/đơn liên quan | Xem tài khoản nhận tiền, tiền chi tiết ngoài phạm vi |
| Vận hành đối soát (reconciler) | Toàn doanh nghiệp | Kỳ, bảng kê, sự kiện nguồn sandbox, release, lập đợt chi (maker), đề xuất điều chỉnh | Tự duyệt đợt mình lập |
| Người duyệt chi (approver) | Toàn doanh nghiệp | Duyệt điều chỉnh và lệnh chi đúng hash (step-up), xác minh độc lập tài khoản nhận tiền | Duyệt bản tự lập |
| Tài chính (finance) | Toàn doanh nghiệp | Gửi lệnh chi đã duyệt sang App 05, đối chiếu trạng thái | Lập hoặc duyệt |
| Kiểm soát rủi ro (risk_officer) | Toàn doanh nghiệp | Hồ sơ rủi ro, tạm giữ có lý do và hạn | Kết luận chỉ từ AI/chung IP |
| Kiểm soát nội bộ (auditor) | Toàn doanh nghiệp | Đọc sổ, nhật ký, quyền hiệu lực | Sửa dữ liệu |
| Admin kỹ thuật (tech_admin) | Không có | Kết nối, inbox sự kiện, cờ runbook | Đọc tài khoản nhận tiền, đổi hoa hồng, xem số tiền đối tác (AC03) |

## Tách nhiệm vụ (approval_policies)

| Đối tượng | Vai trò duyệt | Tách người lập | Step-up |
|---|---|---|---|
| Hồ sơ đăng ký nhạy cảm | channel_manager | Có (chỉ hồ sơ nhạy cảm) | Không |
| Phiên bản chính sách | owner | Có | Có |
| Điều chỉnh hoa hồng | approver | Có | Không |
| Lệnh chi | approver | Có | Có |
| Tài khoản nhận tiền | approver | Có | Có |

Phê duyệt gắn `content_hash` + revision; nội dung trọng yếu đổi (net, tài khoản, dòng chi, revision hồ sơ) → approval cũ `stale`, phải duyệt lại.

## Ma trận hiển thị ở M31 (đặc tả mục 17)

| Hành động | Đối tác | Quản lý kênh | Vận hành và tài chính |
|---|---|---|---|
| Xem khách và đơn | Bản che, thuộc mình | Theo phạm vi CRM | Theo nhiệm vụ và quyền |
| Tạo link / referral | Membership hợp lệ | Theo uỷ quyền | Không mặc định |
| Đổi policy | Không | Đề xuất và mô phỏng | Người có thẩm quyền duyệt riêng |
| Điều chỉnh attribution | Khiếu nại | Đề nghị, có nguồn | Reviewer độc lập quyết định |
| Lập bảng kê và batch | Xem / phản hồi | Theo grant | Maker chuẩn bị, checker duyệt |
| Đổi tài khoản nhận tiền | Đề nghị và xác thực | Không mặc định | Xác minh độc lập, che dữ liệu |
| Gửi chi | Không | Không mặc định | Thẩm quyền riêng, App 05 thực thi |
| Xuất dữ liệu | Dữ liệu của mình | Grant export riêng | Dữ liệu tối thiểu, audit tải |
