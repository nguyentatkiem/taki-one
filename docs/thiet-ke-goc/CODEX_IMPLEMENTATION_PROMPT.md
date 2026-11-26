# Lệnh Codex xây hệ thống hợp nhất

Mục tiêu: **một phần mềm quản trị thống nhất, có toàn bộ source chín hệ thống**, chạy thử trên máy và push vào nguyentatkiem/taki-enterprise-os. Không kết thúc bằng mock dashboard hoặc danh sách link.

Đọc README, AGENTS.md, SOURCE_IMPORT, LOCAL_TRIAL, docs/blueprint/01_PRODUCT_AND_ARCHITECTURE.md, docs/blueprint/03_DATA_API_AND_WORKFLOWS.md và design/screen-registry.json. Atlas có 60 màn với actions, acceptance và states. Hình concept không phải bằng chứng chức năng đã có.

## Trạng thái bàn giao

v0.4 có SQLite độc lập customer/task/order/payment/audit, 6 view trial, dashboard cũ, gateway và importer. Source chín repo chưa nhập. Mới đọc README/cây CRM qua browser; chưa kiểm chứng API. Môi trường trợ lý chặn bind cổng EPERM; chưa browser E2E. Không bỏ qua giới hạn khi báo cáo.

Owner: nguyentatkiem. Repos: taki-crm, taki-order-contract-payment-os, taki-partner-affiliate-os, taki-people-os, taki-workspace, taki-knowledge-os, taki-ads-ai-os, taki-seo-agent-os, taki-video-agent. Import tracked files vào systems/ và pin SHA. Nếu truy cập lỗi, yêu cầu khôi phục quyền; không viết adapter tưởng tượng.

## P00 — Audit

Đọc AGENTS, manifest/lockfile, routes, auth, migration, tests, runbook. Lập bảng đường dẫn bằng chứng cho framework, port, database, tenant, permissions, API, events, tên biến secret. Review lifecycle trước chạy, chạy baseline từng source, phân biệt mock và live. Không ghi test pass khi chưa chạy.

## P01 — Monorepo

Giữ source nguyên lúc nhập, rồi di chuyển bằng commit nhỏ. Bảo toàn lockfile/license và package manager. Lệnh dev tổng kiểm tra env, port, dependency, health, log, shutdown; đủ chín module và shell khởi động bằng một lệnh. Không đoán scripts hoặc nâng major chỉ để đồng nhất.

## P02 — Identity

SSO/OIDC phù hợp auth nguồn, tenant mapping, RBAC + row scope, MFA và session revoke. Tenant do server lấy từ phiên hợp lệ, không tin browser. Test cross-tenant, non-member, quyền thu hồi và session hết hạn. Không dùng ADMIN_PASSWORD chung làm IAM doanh nghiệp.

## P03 — Dữ liệu chung

Chốt owner từng entity: customer, employee, partner, order, payment, task, document, campaign, video. Canonical ID + external mapping, migration có rollback, dry-run import và báo cáo xung đột. Không trộn DB theo tên bảng. Có chiến lược riêng cho dữ liệu SQLite trial; không đưa dữ liệu thử thành thật tự động.

## P04 — BFF / adapter

API versioned theo contract, adapter dùng endpoint đã kiểm chứng, permission, timeout/retry an toàn, circuit breaker, rate limit, trace ID. Secret ở server. Hiện nguồn, kỳ và thời điểm sync. Mất kết nối hiện unavailable/stale; không giả số 0. Bổ sung contract tests từng source.

## P05 — Sự kiện

Outbox cùng transaction domain, inbox dedupe theo tenant/source/eventId, retry hữu hạn, DLQ và replay có audit. Event có schemaVersion, aggregateId, version, correlationId, occurredAt. Không hứa exactly-once; bảo đảm hiệu ứng idempotent. Test replay và thứ tự event đảo.

## P06 — Bán hàng và đối tác

Lead/opportunity → quote duyệt → order/contract → payment allocation → công nợ → commission eligible → đối soát. Hoa hồng theo chính sách nguồn và khoản đủ điều kiện, có reversal khi refund. Test approval separation, rounding, partial/overpayment, duplicated webhook, canceled contract và clawback.

## P07 — Nhân sự / công việc / tri thức

Mapping member/team/manager theo People; offboarding thu hồi quyền. Task liên kết customer/order/project. Knowledge có version, owner, classification, published state và search ACL. Search/AI retrieval chỉ trả dữ liệu được phép đọc.

## P08 — Marketing và AI

Ads/SEO/Video dùng campaign/content/project mapping, ngân sách, job status, chi phí, attribution có giới hạn rõ. AI job queue, budget cap, timeout/cancel, provider abstraction, redaction, tool allowlist. Tạo draft có review trước gửi/publish/chi tiền. Không bịa số liệu hoặc kết quả AI khi chưa có provider.

## P09 — 60 màn hình

Mỗi màn đạt acceptance trong screen-registry: API thật, loading/empty/error/permission/stale, filter/sort/pagination, validation, toast, undo phù hợp. Desktop 1440, laptop 1280, mobile 390; sidebar navy, nền sáng, CTA gradient xanh/cyan cao >=52px, body dễ đọc, keyboard/focus, contrast và reduced-motion. Không phủ gradient toàn trang. Số liệu tài chính nhất quán nguồn và kỳ.

## P10 — Kiểm thử / vận hành

Unit domain, contract adapter, integration DB, browser E2E; seed fixture riêng, reset có guard. Bắt buộc test cross-tenant, retry dedupe, approval race, concurrent payment, outbox recovery, DLQ replay, source down, backup/restore, revoked user, AI budget exhausted. Log redacted, readiness/liveness, migration job, staged rollback, secret/dependency scan.

## P11 — Bàn giao / GitHub

Chạy trial thực trên máy và xác minh browser end-to-end. Launcher, env.example sạch, README có install/run/test/reset/backup/restore. Commit theo giai đoạn, push private đúng owner, không force-push. Trả URL + SHA đã kiểm tra trên remote, địa chỉ local đang chạy, phần hoàn tất/blocker. Auth/mạng/port bị chặn thì nói rõ chưa push/chưa chạy; script tồn tại không có nghĩa đã thực hiện.

## Definition of done

Đủ chín source với SHA; một lệnh khởi động; một đăng nhập/quyền nhất quán; luồng xuyên module kiểm chứng; 60 màn được phân loại theo acceptance; tests/browser smoke pass; backup/restore thử thành công; remote chứa commit bàn giao. Phần thiếu phải hiện rõ trong release notes và màn kết nối.
