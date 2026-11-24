# Kết nối App 10 (tất cả: Chưa kết nối)

| Hệ thống | Chiều | Dữ liệu | Bản demo | Cần làm trước production |
|---|---|---|---|---|
| CRM | Hai chiều | Lead, khách, cơ hội, sales owner; LeadAccepted/LeadRejected/CustomerMerged | `crm_customers` mô phỏng để tra trùng; sự kiện LeadAccepted/LeadRejected xử lý qua inbox | Adapter tra trùng không lộ hồ sơ, ánh xạ sự kiện, xác thực producer |
| App 05 | Hai chiều | Đơn, dòng hàng, thu phân bổ, hoàn, trạng thái chi; nhận PayoutRequested | Sự kiện nguồn ký HMAC (`/api/v1/source-events`, sandbox `/api/v1/sandbox/source-events`), lệnh chi qua `callExternal("app05", "payout.request")` với external_ref, callback `/api/v1/webhooks/app05` | Hợp đồng payload theo hệ thống thật, chữ ký theo tài liệu App 05, contract test, sandbox chi trả |
| App 06 | Đọc vào | Nội dung, FAQ, SOP đã duyệt cho kho tài nguyên | Tài nguyên mẫu ghi nguồn "App 06 · bản thiết kế mẫu" | Adapter đọc phiên bản + thu hồi |
| Workspace | Gửi ra | Việc và thông báo | Thông báo trong app (`notifications`) | Adapter tạo việc theo external_ref |
| People / SSO | Đọc vào | Danh tính, vai trò, uỷ quyền, tài khoản cổng đối tác | Tài khoản minh hoạ, MFA mã demo | SSO nhân viên, định danh đối tác, MFA thật |

Quy tắc chung (`apps/api/src/lib/connectors.ts`): request_key/external_ref lưu ở bản ghi TRƯỚC khi gọi; phản hồi ok chỉ là "đã tiếp nhận"; timeout → Unknown, tra cứu trước khi gửi lại; mọi lời gọi ghi `connector_calls` (không chứa secret hay số tài khoản). Mô phỏng lỗi: `POST /api/v1/integrations/:kind/simulate {operation, mode: ok|timeout_after_commit|timeout_before_commit|error[_always]}` (admin kỹ thuật, chỉ demo). Cờ runbook: `connectors`, `payout_dispatch`, `ai_assistant`, `exports`, `traffic`.
