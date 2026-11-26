# TAKI ONE v0.4 — 25/11/2026

Đã code lõi SQLite customer/task/order/payment, audit, idempotency; UI 6 view có persistence; chống thu quá tiền/chứng từ trùng và optimistic concurrency; importer chín source theo SHA; launcher macOS, hướng dẫn trial/import/publish, prompt P00–P11, atlas 60 màn và 16 concept thiết kế.

Node 26.8.2: check cú pháp và 28 test backend/handler pass. Preview/atlas có build riêng. Không có dependency bên ngoài cho lõi. Chưa có browser E2E, visual QA, source integration test hoặc server đang chạy: bind cổng bị EPERM.

Importer đã thử bằng chín Git repo fixture cục bộ: nhập đủ SHA, từ chối overwrite, chặn tệp .env tracked và dọn staging khi lỗi. Đây không phải chín repo TAKI thật.

**Chưa hoàn thành:** 0/9 source nhập, 0/9 tích hợp kiểm chứng; mới đọc README/cây CRM private. Importer remote chưa chạy thành công do auth/mạng. Chưa push GitHub, chưa SSO/RBAC multi-tenant, đồng bộ hai chiều, AI provider, kế toán/thuế, refund/commission hoặc production.

Không gọi release này là chín dự án đã hợp nhất. HANDOFF/REPOSITORY_AUDIT cũ ghi v0.2; SOURCE_IMPORT và release này là thông tin mới nhất.
