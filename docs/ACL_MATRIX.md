# Ma trận quyền và chính sách (đặc tả mục 2, 3, 20)

## Công thức quyền hiệu lực

`được phép = vai trò cho phép loại thao tác (ROLES) ∧ có grant allow khớp (tài liệu hoặc không gian chứa nó) ∧ không có deny khớp ∧ thoả chính sách mức phân loại`.

- Grant: chủ thể (`member` | `org` (gồm đơn vị con, cha là công ty) | `role` | `agent` | `everyone`) × tài nguyên (`space` | `document`) × hành động (`read`, `edit`, `submit`, `review`, `publish`, `revoke`, `export`, `manage`) × hiệu lực (`allow` | `deny`) × hạn.
- Deny "read" chặn mọi hành động; deny hành động X chặn X. Hành động khác "read" luôn cần kèm quyền đọc.
- Bộ sưu tập KHÔNG cấp quyền: thêm tài liệu vào bộ không mở rộng phạm vi đọc (AC05).
- Vai trò không có `doc.read` (Admin kỹ thuật) thì grant không có hiệu lực: không tự đọc nội dung.
- AI chạy thay người dùng: quyền người dùng ∩ quyền agent (service principal) ∩ nguồn trong gói (AC34).
- Mọi thay đổi grant/thu hồi tăng `acl_epochs.epoch`; cache câu trả lời khoá theo epoch.
- Nguồn: `packages/domain/src/knowledge.ts` (decideAcl), `apps/api/src/lib/access.ts`.

## Chính sách theo mức phân loại (classification_policies)

| Mức | AI dùng | Tải | Xuất cần grant | Grant trên tài liệu | Grant chỉ đích danh | Link tải | Cache offline |
|---|---|---|---|---|---|---|---|
| Công khai | Có | Có | Không | Không | Không | 600 giây | Có |
| Nội bộ | Có | Có | Có | Không | Không | 300 giây | Không |
| Hạn chế | Có | Có (gateway) | Có | Có | Không | 120 giây | Không |
| Mật | Không | Không | Có | Có | Có | 60 giây | Không |

Tên mức không tự tạo quyền. Bộ công khai chỉ phát hành sau kiểm tra thông tin và chủ sở hữu; bản thiết kế không công khai tài liệu hay mở quyền thật.

## Vai trò (packages/contracts/src/permissions.ts)

| Vai trò | Được làm (kèm grant bản ghi) | Không mặc định |
|---|---|---|
| Nhân viên | Đọc/tìm/hỏi AI theo ACL, góp tri thức (nháp), báo lỗi, chạy checklist, xác nhận đọc | Duyệt, phát hành, xuất |
| Biên tập / chủ sở hữu | Soạn, nạp nguồn, gửi duyệt đúng version, thiết kế SOP | Tự mở rộng quyền |
| Người duyệt | Duyệt đúng version/hash khi có grant review hoặc uỷ quyền có phạm vi + hạn | Tự duyệt bản mình soạn khi policy cấm |
| Người phát hành | Phát hành bản đã duyệt, thu hồi theo grant | Phát hành bản chưa duyệt |
| Quản trị tri thức | Taxonomy, nạp nguồn, đối chiếu trùng, giao đọc, khoảng trống, gói, bộ đánh giá, quản lý grant | Xem tài liệu mật khi không có grant |
| Chủ sở hữu DNA | Xác nhận DNA (xác thực lại), quyết định mâu thuẫn/ngoại lệ, kích hoạt gói | |
| Pháp chế | Lưu giữ, giữ pháp lý, yêu cầu xoá, nhật ký | |
| Kiểm soát nội bộ | Nhật ký, quyền hiệu lực theo phạm vi | Sửa nội dung |
| Admin kỹ thuật | Kết nối, job, khôi phục, cờ runbook | Đọc nội dung (grant riêng) |

## Ma trận hành động (đặc tả mục 20)

| Hành động | Nhân viên | Owner / Biên tập | Người duyệt / Admin |
|---|---|---|---|
| Đọc/tìm/hỏi AI | Theo record ACL | Theo record ACL | Theo record ACL, không bypass |
| Góp tri thức | Tạo nháp phạm vi mình | Biên soạn nguồn phụ trách | Không tự biến thành nguồn chuẩn |
| Gửi duyệt | Theo quyền được giao | Có, đúng version | Xem hàng chờ được uỷ quyền |
| Duyệt/phát hành | Không mặc định | Không tự duyệt nếu policy cấm | Reviewer/Publisher có grant riêng |
| Thu hồi nguồn | Báo lỗi | Đề nghị hoặc thu hồi theo grant | Tách kỹ thuật và thẩm quyền nội dung |
| Xuất/chia sẻ | Quyền riêng | Quyền riêng | Không mặc định cho tất cả admin |
| Kết nối nguồn | Không | Theo nguồn được giao | Admin cấu hình, secrets riêng |

## Chính sách duyệt (approval_policies, cấu hình minh hoạ)

| Loại | Tách tác giả | Vai trò duyệt | Xác thực lại | Kỳ rà soát |
|---|---|---|---|---|
| Chính sách | Có | reviewer | Không | 180 ngày |
| SOP | Có (+ đồ thị hợp lệ) | reviewer | Không | 90 ngày |
| DNA | Có | reviewer, dna_owner | Có | 180 ngày |
| Checklist | Có | reviewer | Không | 180 ngày |
| Tri thức tham khảo, FAQ | Không | reviewer | Không | 180 / 120 ngày |

Các con số kỳ rà soát là cấu hình minh hoạ, chờ doanh nghiệp chốt.
