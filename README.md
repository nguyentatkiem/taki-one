# TAKI SEO AGENT OS · PRO MAX

Nền tảng SEO Agent cho nhiều doanh nghiệp, nhiều website: hiểu doanh nghiệp → đo hiện trạng → nghiên cứu → cơ hội → kế hoạch → sản xuất nội dung → kiểm duyệt → xuất bản có kiểm soát → kiểm tra kỹ thuật → đo kết quả → thử nghiệm → cập nhật tri thức và chính sách.

Triển khai từ bộ đặc tả `docs/spec/` (đặc tả 70 trang, 40 màn hình, 12 vai trò agent, 100 tình huống nghiệm thu). **Trạng thái: bản demo/pilot chạy trên dữ liệu minh hoạ.** Đủ 40 màn S01-S40 (cùng 3 trang danh sách Brief, Kiểm duyệt, Xuất bản), khoảng 200 endpoint `/api/v1`, 190 test tự động (đơn vị + tích hợp) đều đạt ở lần chạy gần nhất. Chưa kết nối Search Console, GA4 hay CMS thật; không được gọi là production ready cho tới khi hoàn tất các mục ở "Giới hạn đã biết" và kế hoạch pilot.

## Chạy nhanh (demo)

Yêu cầu: Node ≥ 22, pnpm 10.

```bash
pnpm install
```

```bash
pnpm dev
```

Mở http://127.0.0.1:3770, chọn người dùng minh hoạ ở trang đăng nhập (không cần mật khẩu). API chạy ở http://127.0.0.1:3771. Lần đầu API tự tạo PostgreSQL nhúng (PGlite) tại `.data/pglite`, chạy migration, nạp fixtures và chạy worker nhúng.

Nạp lại dữ liệu minh hoạ (chỉ PGlite, từ chối khi có `DATABASE_URL`):

```bash
pnpm db:reset
```

Kiểm thử:

```bash
pnpm test
```

```bash
pnpm typecheck
```

## Kiến trúc

Modular monolith TypeScript, worker tách tiến trình khi dùng Postgres thật.

| Thành phần | Công nghệ | Vai trò |
|---|---|---|
| `apps/web` | Next.js 16 App Router, React 19, Tailwind 4 | 40 màn hình + đăng nhập; gọi API cùng origin qua rewrite |
| `apps/api` | Fastify 5, zod 4 | API nội bộ `/api/v1`, Problem Details, idempotency, audit |
| `apps/worker-sync` `worker-crawl` `worker-publish` | tsx | Worker riêng khi `DATABASE_URL` trỏ Postgres thật |
| `packages/db` | PostgreSQL (pg) hoặc PGlite | Migrations SQL, RLS ENABLE + FORCE, runtime role `taki_app` không BYPASSRLS |
| `packages/domain` | TypeScript thuần | Công thức chỉ số, điểm ưu tiên, DAG, approval hash, state machine, SSRF guard, policy, ngân sách, attribution, schema, đối soát |
| `packages/runtime` | | Hàng đợi job trên Postgres (SKIP LOCKED + lease + fence token), action gateway, worker publish/sync/crawl/agent, outbox/inbox |
| `packages/connectors` | | CMS adapter (demo có tiêm lỗi + WordPress REST chưa kiểm chứng), fetcher crawl có SSRF guard, source adapter |
| `packages/ai` | | Provider tất định cho demo + validate output agent theo JSON Schema |
| `packages/contracts` | zod | Mã lỗi, envelope, RBAC 12 vai trò, state machine, hợp đồng đầu ra agent |
| `packages/fixtures` | | 2 tenant, 4 website, đủ các ca vàng của đặc tả |
| `packages/design-system` | React | Component dùng chung theo design tokens |

Luồng ghi website: `changeset` → `preflight` (capability, slug, claim, media, remote revision, policy, freeze) → duyệt gắn `payload_hash` (người tạo rủi ro cao không tự duyệt; critical cần hai người) → `command` với idempotency key cố định → worker gọi CMS ngoài transaction → `accepted` → đọc lại remote → `published_verified`. Timeout sau khi gửi là `unknown` → đối soát theo marker + hash, không gửi lại mù, không tạo bài trùng.

Chi tiết quy ước code: `docs/DEV_GUIDE.md`. Đặc tả gốc và ảnh 40 màn: `docs/spec/` (`docs/spec/ui/SEO_01.jpg` … `SEO_40.jpg`). Quyết định kỹ thuật: `docs/DECISIONS.md`. Vận hành: `docs/RUNBOOK.md`.

## Cấu hình

Sao chép `.env.example` thành `.env` và điền theo hướng dẫn trong file. Không commit `.env`. Secret thật để ở secret manager; biến `*_SECRET_REF` chỉ là tham chiếu.

| Biến | Ý nghĩa |
|---|---|
| `APP_MODE` | `demo` (mặc định) hoặc `live` |
| `DATABASE_URL` | Trống = PGlite nhúng; có = Postgres thật (chạy thêm worker riêng) |
| `SESSION_SECRET`, `SIGNED_URL_SECRET` | Khoá ký phiên và URL tải tạm (sinh bằng `openssl rand -hex 32`) |
| `AI_PROVIDER` | `demo` (tất định). Provider live chỉ bật khi người có quyền chấp thuận gửi dữ liệu ra ngoài |
| `LIVE_*_ENABLED` | Bật adapter live từng nguồn; thêm token không tự bật live |

Postgres thật:

```bash
DATABASE_URL=postgres://user:pass@127.0.0.1:5432/taki_seo pnpm dev:api
```

```bash
DATABASE_URL=postgres://user:pass@127.0.0.1:5432/taki_seo pnpm worker:publish
```

## Người dùng minh hoạ

| Email | Vai trò |
|---|---|
| bao@example.com | Owner / CEO, thuộc 2 doanh nghiệp |
| lan@example.com | SEO Lead |
| minh@example.com | Technical SEO |
| thu@example.com | Content Strategist |
| nam@example.com | Writer (chỉ dự án TAKI Academy) |
| hoa@example.com | Subject Expert |
| tuan@example.com | Publisher |
| linh@example.com | Analyst |
| duc@example.com | Developer |
| ha@example.com | Tenant Admin |
| huy@example.com | Agency viewer (chỉ dự án Nội thất An Gia) |
| my@example.com | Writer ở Academy, SEO Lead ở REMIN |
| thanh@example.com | Owner tenant Beta (kiểm thử cách ly) |

Dữ liệu minh hoạ, không phải số liệu thật của doanh nghiệp nào: 48.000 clicks / 1.200.000 impressions (CTR 4%), 42.000 phiên organic, 400 lead hợp lệ / 320 đủ chuẩn (80%), 80 đơn (25%), 480 triệu doanh thu phân bổ, chi phí 90 triệu; mẫu AI 20 yêu cầu, 16 hợp lệ, 4 lỗi, 5 citation (31,25%).

## Bất biến được kiểm thử

- Cách ly tenant: RLS ở database, scope ở server, cursor gắn scope, job kiểm tra scope trước khi chạy.
- Không xuất bản bản chưa duyệt; sửa nội dung/target làm approval cũ mất hiệu lực; người tạo rủi ro cao không tự duyệt.
- Timeout sau khi gửi → `unknown` → đối soát; không tạo bài trùng; bấm thực thi hai lần không tạo hai lệnh.
- Bản CMS bị sửa ngoài hệ thống → chặn, không ghi đè.
- SSRF: chặn private/loopback/link-local/metadata IP, userinfo, scheme/port lạ, host ngoài allowlist, kiểm tra lại DNS khi kết nối và sau mỗi redirect.
- Freeze chặn điểm ghi tiếp theo, không gỡ bài đã đăng.
- Ngân sách reserve → settle → release; reserved không gộp actual; vượt cap bị chặn.
- Thiếu dữ liệu là `null` có lý do, không phải 0; tỷ lệ = tổng tử / tổng mẫu; khác currency không cộng.

## Giới hạn đã biết

Xem `docs/KNOWN_LIMITATIONS.md`. Tóm tắt: adapter live (GSC, GA4, WordPress, SERP/keyword provider, CrUX, IndexNow, Bing) chưa chạy contract test với tài khoản thật; agent dùng provider tất định; Redis chưa dùng (hàng đợi trên Postgres); object storage là thư mục cục bộ; SSO/MFA chưa tích hợp nhà cung cấp; chỉ số hiệu năng mục tiêu chưa được đo trên staging.
