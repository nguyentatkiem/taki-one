# Quyết định kỹ thuật và giả định

Theo master prompt: lựa chọn kỹ thuật đảo ngược được thì chọn và ghi rõ; thông tin ảnh hưởng chi tiêu, quyền, nguồn chuyển đổi, attribution, claim quảng cáo thì để cấu hình cần xác nhận và giữ chế độ quan sát.

## D1. Hàng đợi trên PostgreSQL thay Redis (đảo ngược được)

Đặc tả gợi ý Redis và hàng đợi. Bản đầu dùng bảng `jobs` (claim bằng `FOR UPDATE SKIP LOCKED`, lease, retry có backoff, dead-letter qua state `dead`) và transactional outbox `outbox_events` trên chính PostgreSQL. Lý do: giữ giao dịch ngân sách và việc xếp lệnh trong cùng một transaction, giảm hạ tầng khi chưa có tải thật, máy phát triển chưa có Redis. Khi tải tăng có thể thay bằng BullMQ mà không đổi interface `enqueueJob/claimJobs`.

## D2. PostgreSQL nhúng (PGlite) cho demo (đảo ngược được)

Demo chạy không cần Docker: PGlite là PostgreSQL thật biên dịch WASM, chạy cùng migration, RLS, trigger. Hạn chế: một tiến trình, nên worker chạy nhúng trong API. Production đặt `DATABASE_URL` và chạy worker riêng.

## D3. Cách ly tenant bằng RLS + role không phải owner

Ứng dụng hạ quyền về role `taki_app` sau migration; mọi transaction nghiệp vụ đặt `app.tenant_id`. Bảng hệ thống (tenants, users, sessions, jobs, outbox) không có RLS và chỉ truy cập qua code hệ thống. Production cần một login role là thành viên của `taki_app`.

## D4. Đồng hồ demo neo cố định

Bộ dữ liệu minh hoạ dựng quanh mốc 29/11/2026 09:55 giờ Việt Nam (`DEMO_NOW_ANCHOR`). Đồng hồ demo = mốc + thời gian thực đã trôi từ lúc khởi động, để hạn duyệt, cooldown, freshness vẫn chạy đúng mà dữ liệu tái tạo được. Production dùng đồng hồ hệ thống.

## D5. Live adapter khoá mặc định, không invent endpoint

`LiveAdapterNotVerified` luôn trả CAPABILITY_UNAVAILABLE. Chỉ được chọn khi `APP_MODE=live` và `LIVE_<PROVIDER>_ENABLED=true`; thấy token trong môi trường không tự bật live. Trước khi viết adapter thật phải tra tài liệu chính thức hiện hành (Meta Marketing API, TikTok Marketing API v1.3, Google Ads API), ghi API version, quyền đã cấp, giới hạn và viết contract test.

## D6. Trợ lý AI demo xác định

Trợ lý chạy bộ quy tắc xác định với tool gateway allowlist và validator nguồn; không gọi LLM thật trong bản demo. Interface provider cho phép gắn LLM sau, LLM không bao giờ có token nền tảng hay gọi mutation trực tiếp.

## D7. Giả định cấu hình cần xác nhận trước khi dùng tiền thật

- Ngưỡng chất lượng dữ liệu từng nguồn (`data_sources.quality_policy`) là giá trị minh hoạ.
- Chính sách tự động v4 (trần 5 triệu/ngày, tăng tối đa 30%/lần, cooldown 24 giờ, giờ yên lặng 23:00 đến 06:00) là cấu hình minh hoạ, không phải chuẩn nền tảng.
- Cửa sổ đánh giá 72 giờ của đề xuất là cấu hình minh hoạ, cần đổi theo độ trễ chốt đơn thực tế.
- Mô hình phân bổ nội bộ `internal_v1` gán toàn bộ đơn cho một touchpoint; cần chọn mô hình thật.
- Giới hạn ký tự quảng cáo ở màn soạn mẫu là giới hạn minh hoạ, cần kiểm theo tài liệu nền tảng hiện hành.

## D8. Phiên bản thư viện

Khoá phiên bản chính xác trong package.json và pnpm-lock.yaml: Next.js 16.4.6, React 19.3.1, Fastify 5.12.8, Tailwind CSS 4.3.5, TypeScript 5.9.3 (chưa dùng TypeScript 7 bản biên dịch native vì hệ sinh thái Next chưa xác nhận tương thích), PGlite 0.5.17, pg 8.23.1, zod 4.6.7, vitest 5.1.1.

## D9. Quản trị cấp được mọi vai trò cho người khác (chủ sản phẩm chốt 23/11/2026)

- Thêm quyền `member.grant_any` ("Cấp mọi vai trò cho người khác"), gán mặc định cho vai trò Quản trị (`tenant_admin`).
- Vai trò nằm trong quyền người cấp: cấp bình thường như trước.
- Vai trò vượt quyền người cấp: chỉ cấp được khi có `member.grant_any`, bắt buộc lý do từ 5 ký tự (thiếu thì 422 `VALIDATION_FAILED`, lỗi ở ô `reason`). Ngoài dòng nhật ký mời hoặc gán quyền thông thường, hệ thống ghi thêm dòng riêng `membership.grant_beyond_self` ("Cấp vai trò vượt quyền người cấp") nêu số quyền vượt, quyền ngân sách nếu có và lý do. Kiểm toán lọc được theo hành động này.
- Áp dụng cho mời mới, thêm vai trò khi sửa, và kích hoạt lại thành viên đã thu hồi (kích hoạt lại tính là cấp lại toàn bộ vai trò).
- Giữ nguyên: không ai tự sửa quyền hoặc phạm vi của chính mình; người không có `member.grant_any` vẫn bị 403 khi cấp vai trò vượt quyền.
- Rủi ro còn lại: một quản trị viên có thể cấp vai trò có quyền ngân sách cho một tài khoản khác do chính họ kiểm soát. Cơ chế hiện tại là phát hiện sau (nhật ký riêng), không chặn trước. Nếu cần chặn trước, phương án là bắt duyệt bốn mắt cho việc cấp vai trò có quyền ngân sách.
- Logic ở `checkGrant` trong `apps/api/src/routes/settings.ts`; test ở `apps/api/src/groupG.test.ts`.
