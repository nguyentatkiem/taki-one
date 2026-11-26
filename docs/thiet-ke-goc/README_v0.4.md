# TAKI ONE — Enterprise OS

**v0.4 · Bản thử nghiệm lõi trên máy + dashboard + thiết kế 60 màn hình + công cụ nhập 9 repo.**

Mục tiêu: một phần mềm thống nhất cho CRM, đơn hàng/thanh toán, đối tác, nhân sự, công việc, tri thức, quảng cáo, SEO và video. **Chưa hoàn thành hợp nhất chín hệ thống; chưa push lên GitHub.**

## Chạy thử

Mở `START_TAKI.command` trên macOS, hoặc chạy `npm start` tại thư mục dự án. Mở http://127.0.0.1:4173 khi xuất hiện dòng `TAKI ONE ready`. Cần Node.js >=22.13; không cần cài dependency cho lõi. Dữ liệu thử khởi đầu rỗng và lưu trong SQLite tại `.data/trial.sqlite`.

Luồng đã code: **tạo khách hàng → tạo đơn → duyệt đơn → ghi nhận thu tiền từng phần/đủ → nhật ký**. Có công việc với người phụ trách và trạng thái; kiểm tra số tiền, mã chứng từ, xung đột cập nhật và chống gửi trùng. Thu tiền là ghi nhận nội bộ, không chuyển tiền qua ngân hàng. Xem [docs/LOCAL_TRIAL.md](docs/LOCAL_TRIAL.md).

| Đường dẫn / tệp | Mục đích | Trạng thái |
|---|---|---|
| `/` | Tổng quan, khách hàng, đơn hàng/thu tiền, công việc, nhật ký, bản đồ nguồn | Hoạt động với database local |
| `/dashboard` | Dashboard, ứng dụng, phê duyệt mẫu, analytics, kết nối, cài đặt | Demo và gateway summary; 0/9 kết nối thật |
| `dist/index.html` | Dashboard ngoại tuyến một tệp | Dữ liệu minh họa |
| `design/TAKI_ONE_60_MAN_HINH.html` | Atlas 60 màn hình chi tiết | Thiết kế tương tác, chưa phải 60 backend |
| `design/concepts/` | 16 concept hình ảnh | Định hướng thiết kế |

Sidebar navy, nền sáng, CTA gradient xanh/cyan, nút chính cao 52px, responsive. Không dùng số liệu minh họa thay số liệu live khi mất kết nối.

## Gom source và push

`npm run import:sources` nhập đủ chín snapshot vào systems/, pin SHA, giữ license/lockfile và không chạy repo con. Chưa thực hiện thành công do CLI chưa xác thực đúng tài khoản và mạng Git hạn chế. Trình duyệt mới đọc được README/cây thư mục CRM private; **0/9 source đã nhập**. Xem [docs/SOURCE_IMPORT.md](docs/SOURCE_IMPORT.md).

Nhập source chỉ là bước đầu. Cần đọc auth/schema/API thực tế rồi triển khai SSO, phân quyền, adapter, sự kiện, đối soát và kiểm thử xuyên hệ thống. Repo đích đề xuất private nguyentatkiem/taki-enterprise-os. Sau khi có quyền đúng tài khoản, review và commit, chạy `npm run publish:github`. Script từ chối ghi đè repo có sẵn hoặc dùng tài khoản khác. `.env`, `.data`, database không vào Git.

## Cấu trúc

- server/index.mjs: HTTP, session, origin/host guards, API, static allowlist.
- server/local-store.mjs: SQLite, customer/task/order/payment, audit, version, idempotency.
- server/catalog.mjs và gateway.mjs: registry chín nguồn, summary contract, HTTP transport.
- public/trial.*: giao diện dùng thử có persistence; public/app.js/styles.css: dashboard.
- design/: atlas 60 màn và concept; docs/blueprint/: kiến trúc và đặc tả mục tiêu.
- docs/CODEX_IMPLEMENTATION_PROMPT.md: lệnh triển khai tiếp dựa trên source thực tế.

Lõi local có một doanh nghiệp/một quyền quản trị chung; chưa có multi-tenant, RBAC, thuế, hoàn tiền, kế toán, AI provider hay đồng bộ nguồn. Không triển khai production từ bản thử nghiệm này.

## Kiểm chứng

```sh
npm run check
npm test
npm run build:preview
npm run build:atlas
```

28 test backend/handler pass trên Node 26.8.2. Chưa browser E2E: môi trường thực thi từ chối mở cổng bằng EPERM. Không có máy chủ chạy sẵn; dùng launcher trên máy. Chi tiết: [docs/RELEASE_0_4.md](docs/RELEASE_0_4.md).
