# TAKI PEOPLE OS · PRO MAX

Nền tảng chấm công, tính lương và hiệu suất nhân sự cho doanh nghiệp nhiều pháp nhân: hồ sơ và quan hệ lao động → tổ chức và ca làm → log công và giải trình → bảng công được chốt → khoản thu nhập và khấu trừ có căn cứ → bảng lương được kiểm tra, duyệt, khoá → phiếu lương và đối soát chi trả; nhánh hiệu suất từ chiến lược → KPI/OKR → check-in → đánh giá → hiệu chỉnh → phát triển. AI chỉ thu thập, phát hiện bất thường, giải thích và đề xuất; quyết định lương, chi trả, đánh giá chính thức thuộc người có thẩm quyền.

Triển khai từ bộ đặc tả `docs/spec/` (đặc tả, 40 màn hình, 8 vai trò agent, 12 playbook, 120 tình huống nghiệm thu, OpenAPI thiết kế). **Trạng thái: bản demo/pilot chạy trên dữ liệu minh hoạ, chưa phải phần mềm production.** Đủ 40 màn S01-S40 với API thật, 332 test tự động đạt ở lần chạy gần nhất (tên test phủ đủ 120 mã ca T001-T120, có test xuyên nhóm từ khoá bảng công tới phiếu lương), giao diện đã soát ở 1440px và 375px. Chưa kết nối máy chấm công, ngân hàng, thuế, BH hay ký số thật; rule pack thuế/BH là bản minh hoạ CHƯA được chuyên viên xác minh nên chế độ live bị chặn tính lương. Xem `docs/KNOWN_LIMITATIONS.md` trước khi dùng cho bất kỳ việc gì ngoài trình diễn.

## Chạy nhanh (demo)

Yêu cầu: Node ≥ 22, pnpm 10.

```bash
pnpm install
```

```bash
pnpm dev
```

Mở http://127.0.0.1:3790, chọn người dùng minh hoạ ở trang đăng nhập (không cần mật khẩu). API ở http://127.0.0.1:3791. Lần đầu API tự tạo PostgreSQL nhúng (PGlite) tại `.data/pglite`, chạy migration, nạp dữ liệu minh hoạ và chạy worker nhúng. Mã xác thực lại (step-up) của bản demo hiển thị ngay trên hộp xác thực.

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

Smoke test khi dev server đang chạy:

```bash
pnpm smoke
```

## Người dùng minh hoạ

| Email | Vai trò | Phạm vi |
|---|---|---|
| bao@example.com | CEO / lãnh đạo | Tổng hợp, không xem lương cá nhân |
| lan@example.com | HR nghiệp vụ | Toàn pháp nhân, không xem lương |
| trang@example.com | C&B người lập bảng lương | Chỉ pháp nhân TAKI DEMO |
| minh@example.com | Kế toán / người kiểm tra | Kiểm tra, xuất tệp, đối soát |
| hung@example.com | Người duyệt cuối | Duyệt và khoá bảng lương |
| nam@example.com | Quản lý Kinh doanh Hà Nội | 18 người trong nhóm |
| my@example.com | Trưởng khối Marketing | 24 người |
| linh@example.com | Nhân viên (NV001) | Chỉ hồ sơ của mình |
| huy@example.com | IT / quản trị hệ thống | Cấu hình, không xem lương |
| hoa@example.com | Kiểm toán / bảo vệ dữ liệu | Chỉ đọc có mục đích |
| thanh@example.com | Chủ tenant Beta | Kiểm thử cách ly dữ liệu |

Dữ liệu minh hoạ, không phải nhân sự hay số tiền thật của TAKI hay bất kỳ ai: 120 người đang làm (24/36/30/30, FTE 114), mốc đồng hồ 09:30 ngày 02/12/2026. Fixture vàng: NV001 tháng 10 gross 20.000.000, BH người lao động 1.890.000, thuế TNCN 130.500, thực lĩnh 17.979.500; công 10.080 + 480 phút phép = 10.560 phút; phép 4 + 10 − 6 − 2 = 6 ngày; KPI 110/90/100 trọng số 50/30/20 = 102, thiếu KPI 30% → độ phủ 70% và điểm cuối để trống; lô chi 100 triệu = 80 đã chi + 10 thất bại + 10 chưa rõ, còn phải chi 20 triệu.

## Kiến trúc

Modular monolith TypeScript, PostgreSQL là nguồn sự thật, worker tách tiến trình khi dùng Postgres thật.

| Thành phần | Công nghệ | Vai trò |
|---|---|---|
| `apps/web` | Next.js 16 App Router, React 19, Tailwind 4 | 40 màn hình + đăng nhập; gọi API cùng origin qua rewrite |
| `apps/api` | Fastify 5, zod 4 | API nội bộ `/api/v1`, Problem Details, idempotency, phạm vi + che trường ở server, audit, outbox |
| `apps/worker` | tsx | Worker riêng khi `DATABASE_URL` trỏ Postgres thật (hàng đợi time, payroll, export, import, agent, report, notify) |
| `packages/db` | PostgreSQL (pg) hoặc PGlite | Migrations SQL, RLS ENABLE + FORCE, runtime role `taki_app`, bảng append-only |
| `packages/domain` | TypeScript thuần, decimal.js | Engine lương xác định, ghép log công, sổ phép, KPI, đối soát chi trả, hiệu lực thời gian, máy trạng thái, an toàn dữ liệu |
| `packages/runtime` | | Hàng đợi job trên Postgres (SKIP LOCKED + lease + fence token), outbox/inbox, scheduler |
| `packages/ai` | | Provider tất định cho 8 vai trò agent + kiểm tra đầu ra (schema strict, evidence, số tiền khớp trace) |
| `packages/contracts` | zod | Mã lỗi, envelope, 9 vai trò + quyền, hợp đồng đầu ra agent |
| `packages/fixtures` | | Dữ liệu minh hoạ tất định dựng bằng chính engine (log → bảng công → bảng lương) |
| `packages/design-system` | React | Component dùng chung theo design tokens TAKI PEOPLE |

Luồng lương: log gốc bất biến → ghép interval + ngoại lệ → giải trình/sửa công có duyệt theo hash → bảng công ngày (phút) → khoá kỳ tạo snapshot bất biến → tạo kỳ lương với input manifest ở server → engine Decimal tính từng người (trace, output hash, replay) → kiểm tra (blocker không bỏ qua được) → người kiểm tra → người duyệt cuối (gắn run_hash + beneficiary_hash, step-up) → khoá → nghĩa vụ chi → tệp ngân hàng (exported ≠ paid) → nhập sao kê, đối soát chính xác → phiếu lương theo phiên bản.

Chi tiết: `docs/DEV_GUIDE.md` (quy ước code), `docs/DECISIONS.md` (quyết định kỹ thuật), `docs/RUNBOOK.md` (vận hành, sự cố, sao lưu), `docs/KNOWN_LIMITATIONS.md` (giới hạn và kế hoạch pilot). Đặc tả gốc và ảnh 40 màn: `docs/spec/`.

## Cấu hình

Sao chép `.env.example` thành `.env` và điền theo hướng dẫn trong file. Không commit `.env`. Secret thật để ở secret manager; biến `*_SECRET_REF` chỉ là tham chiếu.

| Biến | Ý nghĩa |
|---|---|
| `APP_MODE` | `demo` (mặc định) hoặc `live` (bắt buộc SESSION_SECRET, SIGNED_URL_SECRET; rule pack chưa xác minh bị chặn) |
| `DATABASE_URL` | Trống = PGlite nhúng; có = Postgres thật (chạy thêm `pnpm worker`) |
| `SESSION_SECRET`, `SIGNED_URL_SECRET` | Khoá ký phiên và URL tải tạm (sinh bằng `openssl rand -hex 32`) |
| `SESSION_IDLE_MINUTES` | Phiên không hoạt động quá ngưỡng phải đăng nhập lại |
| `AI_PROVIDER` | `demo` (tất định). Provider live chỉ bật khi có chấp thuận gửi dữ liệu đã tối thiểu hoá |
| `LIVE_*_ENABLED` | Bật adapter live từng nguồn sau khi xác minh; thêm secret không tự bật live |

Postgres thật:

```bash
DATABASE_URL=postgres://user:pass@127.0.0.1:5432/taki_people pnpm dev:api
```

```bash
DATABASE_URL=postgres://user:pass@127.0.0.1:5432/taki_people pnpm worker
```

## Bất biến được kiểm thử

- Payroll bằng Decimal và engine xác định; replay cùng input + engine version cho cùng output hash; không lấy số do AI tính.
- Person tách Employment; lương, hợp đồng, tổ chức, quy tắc có hiệu lực thời gian; chồng hiệu lực bị từ chối.
- Log công gốc bất biến; sửa công là bản ghi mới có bằng chứng và duyệt theo hash; ca qua đêm tách theo nửa đêm; một phút không tính hai lần.
- Bảng công và bảng lương đã khoá giữ snapshot; phát sinh muộn đi đường điều chỉnh.
- Rule pack chưa xác minh chặn live; không hardcode thuế/BH.
- Người lập, người kiểm tra, người duyệt tách biệt; approval gắn hash phiên bản và người nhận; sửa trọng yếu phải duyệt lại.
- Exported/accepted không là paid; unknown không retry trước đối soát; lô từng phần không gửi lại dòng đã chi.
- Server kiểm tra tenant, pháp nhân, đơn vị, bản thân, trường nhạy cảm cho đọc, tìm kiếm, xuất, AI và job; IT admin không mặc nhiên xem lương.
- KPI thiếu dữ liệu là null kèm độ phủ, không là 0; trọng số 100%; mục tiêu không đổi hồi tố.
- AI không tự quyết định kỷ luật, lương, chuyển tiền hay nâng quyền; tài liệu chứa lệnh nhắm vào agent được coi là dữ liệu.
