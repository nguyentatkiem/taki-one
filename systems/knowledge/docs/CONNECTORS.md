# Ánh xạ kết nối (đặc tả mục 13) — trạng thái: TẤT CẢ CHƯA KẾT NỐI

Ranh giới sở hữu: App 06 sở hữu tài liệu chuẩn, phiên bản, nguồn dẫn, DNA, SOP definition, phê duyệt tri thức, quyền đọc và manifest gói tri thức. Workspace sở hữu chat, lịch, task thực thi; CRM sở hữu khách hàng và cơ hội; App 05 sở hữu đơn hàng, hợp đồng, khoản thu; People sở hữu nhân sự và cơ cấu; LMS sở hữu khoá học và kết quả học. Chỉ trao ID và liên kết có quyền, payload tối thiểu.

| Kết nối | Chiều | App 06 cần | Trạng thái | Bản demo |
|---|---|---|---|---|
| Google Drive / SharePoint | Đọc vào, chỉ đọc | remote_file_id, remote_revision, ACL nguồn, watermark, last_success, lỗi, tombstone; đổi nội dung → candidate version; mất quyền → chặn phục vụ | Chưa kết nối | `connector_sources` + mô phỏng đổi revision/mất quyền (G1) |
| Trang web (allowlist) | Đọc vào | Fetch URL trong allowlist, chặn IP nội bộ/metadata/chuyển hướng, kiểm lại IP lúc kết nối | Chưa kết nối | Trang và DNS mô phỏng trong app, không gọi mạng |
| Workspace | Hai chiều | Gửi TaskRequested/ReadingAssigned/ReviewDue với external_ref; nhận TaskAccepted/Completed | Chưa kết nối | `sandbox_external` idempotent theo external_ref, chế độ timeout |
| CRM / App 05 | Đọc vào + liên kết | Sự kiện LeadAssigned để chạy SOP; liên kết hồ sơ nghiệp vụ theo quyền; KHÔNG đọc giá/công nợ từ kho tài liệu | Chưa kết nối | Webhook `crm` mô phỏng có chữ ký |
| People | Đọc vào | Membership, đơn vị, thay đổi vai trò → tính lại quyền và đối tượng đọc | Chưa kết nối | Bảng `members`/`org_units` minh hoạ |
| LMS | Hai chiều | Phát sự kiện giao học, nhận kết quả đã xác thực; không tự tạo chứng chỉ | Chưa kết nối, không có mô phỏng | Hiển thị "Chưa đồng bộ" |
| Agent Runtime | Cung cấp | Gọi retrieval theo principal (người dùng ∩ agent ∩ gói), kiểm quyền mỗi lần dùng | Chưa kết nối | `POST /api/v1/agent-runtime/retrieve` nội bộ |

Khi triển khai adapter thật: đọc tài liệu chính thức HIỆN HÀNH của nhà cung cấp được chọn (cơ chế xác thực, quyền tối thiểu, giới hạn, webhook), secret chỉ ở secret manager (`integrations.secret_ref`), không hiển thị ở UI/log/prompt. Chưa có quyết định chọn nhà cung cấp cụ thể.
