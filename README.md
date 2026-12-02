# TAKI ONE · Enterprise OS

Một phần mềm quản trị doanh nghiệp gom 9 hệ thống TAKI vào một repo, một cổng, một lần đăng nhập.

```
taki-one/
├── shell/            Vỏ điều hành (Node thuần, không dependency): đăng nhập một lần, gateway số liệu, giao diện
├── public/           Giao diện vỏ: Tổng quan CEO, Hệ sinh thái, 9 ứng dụng nhúng, Trung tâm kết nối, ⌘K
├── systems/          9 hệ thống, nhập bằng git subtree (giữ lịch sử commit gốc)
│   ├── crm/          taki-crm                         web 3870 · api 3871
│   ├── orders/       taki-order-contract-payment-os   web 3890 · api 3891
│   ├── partners/     taki-partner-affiliate-os        web 3930 · api 3931
│   ├── people/       taki-people-os                   web 3790 · api 3791
│   ├── workspace/    taki-workspace                   web 3850 · api 3851
│   ├── knowledge/    taki-knowledge-os                web 3910 · api 3911
│   ├── ads/          taki-ads-ai-os                   web 3560 · api 3561
│   ├── seo/          taki-seo-agent-os                web 3770 · api 3771
│   └── video/        taki-video-agent                 web 3995 · api 8995 · Postgres Docker 5495
│   └── note/         TAKI ONE NOTE                    web 3960 · api 3961 (dịch vụ đồng bộ + cầu nối) — systems/note/README.md
├── config/sso-map.json   Tài khoản dùng trong từng hệ thống khi đăng nhập một lần
├── design/           Atlas 60 màn hình + 16 ảnh concept (thiết kế mục tiêu)
├── docs/             BRIDGE_CONTRACT.md (hợp đồng cầu nối), ROADMAP.md, blueprint/, thiet-ke-goc/
└── scripts/          setup, up, down, test-all
```

## Chạy

Cần Node ≥ 22.13, pnpm 10, Docker Desktop (cho Video).

```bash
npm run setup     # tạo .env: khoá cầu nối + tài khoản quản trị (mở .env để xem mật khẩu)
npm run up        # bật 9 hệ thống + vỏ; lần đầu build web Next.js mất vài phút
npm run down      # tắt mọi tiến trình do up bật
```

Mở http://127.0.0.1:4100, đăng nhập bằng tài khoản trong `.env`. Vỏ tự xin phiên ở cả 9 hệ thống.

Chỉ bật một vài hệ thống: `node scripts/up.mjs crm orders`. Build lại web: `node scripts/up.mjs --rebuild`.

Nếu một cổng đang bị bản cũ của app giữ (ví dụ chạy từ `~/projects/taki-crm`), launcher bỏ qua hệ thống đó và báo. Tắt bản cũ rồi chạy lại.

## Cách ghép

Mỗi hệ thống giữ nguyên API, web, database, phân quyền, test của nó. TAKI ONE nối chúng bằng 3 phần trong `docs/BRIDGE_CONTRACT.md`:

1. **Đăng nhập một lần** `POST /api/taki/v1/sso`: vỏ ký assertion HMAC (hạn 60 giây, dùng một lần) gửi thẳng tới API từng app; app tạo phiên bằng chính hàm đăng nhập của nó và trả cookie; vỏ chuyển cookie về trình duyệt. Cookie không phân biệt cổng nên phiên dùng được ở cổng web của app. Phân quyền vẫn do từng app kiểm.
2. **Số liệu thật** `GET /api/taki/v1/summary`: mỗi app tự đếm từ database của nó theo tenant, trả 4 đến 8 chỉ số. Vỏ gom song song, cache 15 giây, kiểm hợp đồng; nguồn lỗi hiện lỗi, không thay bằng số giả.
3. **Nhúng khung**: khi có `TAKI_ONE_ORIGIN`, web app cho phép vỏ nhúng (`frame-ancestors`); không có biến thì giữ chặn như cũ.

Không có biến `TAKI_ONE_SECRET` thì cầu nối trả 404 và app chạy độc lập như trước.

## Tài khoản

- Tài khoản TAKI ONE lưu ở `.data/users.json` (mật khẩu scrypt), tạo lần đầu từ `.env`.
- Tài khoản dùng trong từng hệ thống lấy từ `config/sso-map.json` (hiện là tài khoản DEMO quyền cao nhất của dữ liệu seed), hoặc gán riêng mỗi người qua trường `map` trong `.data/users.json`.

## Kiểm thử

```bash
npm test            # test vỏ (6 test, app giả lập đúng hợp đồng)
npm run test:all    # test vỏ + test của 9 hệ thống
```

## Cập nhật từ repo gốc

Repo gốc vẫn còn trên GitHub. Lấy thay đổi mới về:

```bash
git subtree pull --prefix=systems/crm https://github.com/nguyentatkiem/taki-crm.git main
```

Từ nay nên sửa trực tiếp trong `systems/` của repo này; repo gốc coi như lưu trữ.

## Chưa có

Xem `docs/ROADMAP.md`. Tóm tắt: chưa có luồng ghi xuyên hệ thống (CRM → Đơn hàng → Hoa hồng bằng sự kiện), hộp phê duyệt gộp, IdP OIDC thật, một database chung. Số liệu hiện là dữ liệu demo seed của từng app.

## Trợ lý AI, Nạp DNA, Vòng cải tiến

- **Trợ lý TAKI ONE** (nút tròn góc phải dưới, có trên mọi trang): trả lời chỉ từ DNA đã xác nhận (hệ Tri thức), danh mục sản phẩm và giá (CRM), tài liệu nạp tay, bài học đã duyệt và số liệu sống 9 hệ; có trích nguồn, chỉ đọc.
  - Động cơ: có `ANTHROPIC_API_KEY` trong `.env` thì gọi API; không có thì mượn gói sub Claude trên máy qua `claude -p` chạy cách ly (không nạp CLAUDE.md, không công cụ). Gói sub hết phiên: mở Terminal, chạy `claude` rồi `/login`.
- **Nạp DNA & sản phẩm** (`#/brain`): đồng bộ qua cầu nối mục 8, hoặc dán/tải file .txt .md .csv.
- **Vòng cải tiến** (`#/improve`): nút "Góp ý trang này" ở cạnh phải mọi trang con gửi góp ý kèm hệ + đường dẫn; xử lý Mới → Đang xử lý → Đã xử lý → Đã kiểm. Câu trả lời trợ lý bị 👎 thành bài học chờ duyệt; duyệt xong trợ lý dùng ngay.
- Dữ liệu lưu ở `.data/brain.json`, `.data/feedback.json`, `.data/ai-log.json` (không commit).
