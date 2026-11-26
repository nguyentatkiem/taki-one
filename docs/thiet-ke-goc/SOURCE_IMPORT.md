# Nhập chín kho mã nguồn vào repo tổng

Mục đích là có toàn bộ tệp source có phiên bản dưới một repo `taki-enterprise-os`, giữ nguồn gốc SHA. Import không tự tạo tích hợp dữ liệu.

## Tình trạng 25/11/2026

- GitHub connector nhận tài khoản nguyentatkiem nhưng trả 404 với cả chín repository, danh sách repo trả rỗng.
- Trình duyệt đăng nhập đọc được **repo private taki-crm**, cây thư mục và README, commit `2be49ace775e0aea3c7bdb9f642a62c943c2bbf4`. Chưa tải được archive; thao tác tải bị timeout. Không có source CRM nào đã nhập.
- README CRM mô tả pnpm monorepo, Next.js 16, Fastify 5, PostgreSQL/PGlite, 40 màn hình, cổng 3870/3871. Đây là thông tin từ README; chưa kiểm chứng implementation hoặc test của source.
- GitHub CLI hiện không xác thực được tài khoản nguyentatkiem. Shell không phân giải github.com. Do đó chưa clone hoặc push thành công.
- Các ZIP TAKI tìm thấy trên máy là bộ thiết kế, không có package.json hoặc mã TS/TSX/MJS của ứng dụng.

## Khi quyền Git hoạt động

Đăng nhập GitHub CLI với nguyentatkiem trên máy của anh; không gửi token vào chat. Kiểm tra `gh api user --jq .login` trả đúng tài khoản, `gh repo view nguyentatkiem/taki-crm` đọc được repo.

```sh
npm run import:sources
```

Nếu đã có clone sạch của đủ chín repo trong một thư mục cha:

```sh
node scripts/import-sources.mjs --from /absolute/path/to/parent
```

Script đọc các tệp đang được Git theo dõi tại HEAD, chặn cây làm việc có thay đổi, symlink/submodule và một số mẫu bí mật phổ biến; chỉ hoàn tất khi cả chín repo nhập thành công. Không cài dependencies hay chạy script nguồn. Cần quét secret đầy đủ và review source trước push; bộ phát hiện trong importer không phải công cụ DLP hoàn chỉnh.

Kết quả: `systems/<repository>/...` và `systems/SOURCE_MANIFEST.json` gồm SHA, URL, số tệp, trạng thái integration unverified. Từ chối ghi đè systems/ có sẵn. Lần cập nhật sau cần review diff có kiểm soát, không xóa snapshot cũ tự động. Không nhập lịch sử Git của repo con; lịch sử vẫn ở URL nguồn và SHA được ghi nhận.

## Hợp nhất thực sự sau nhập

1. Đọc AGENTS/README, manifest, migration, auth, entrypoint và API của từng hệ thống.
2. Giữ lockfile, license và package manager của từng source trong lần nhập đầu. Không trộn database hoặc migrations khi chưa lập bản đồ sở hữu dữ liệu.
3. Viết runner theo scripts thực tế, đặt cổng không trùng, health check, biến môi trường, giới hạn process và shutdown theo nhóm. Không suy đoán lệnh chạy từ tên repo.
4. Chọn identity dùng chung, account/tenant mapping, API adapter, outbox/inbox và hợp đồng dữ liệu versioned theo blueprint.
5. Kiểm chứng ít nhất luồng CRM → đơn hàng → thu tiền → hoa hồng và nhân sự → quyền → task; kiểm tra tenant isolation, duplicate event, mất kết nối và retry.
6. Chỉ chuyển module sang integrated sau smoke test và đối chiếu số liệu nguồn.

## Push repo tổng

User đã yêu cầu push. Repo đề xuất private nguyentatkiem/taki-enterprise-os. Script `bash scripts/publish-github.sh` kiểm tra đúng tài khoản và cây Git sạch, từ chối ghi đè repo có sẵn. Không cần thêm xác nhận cho push được yêu cầu, nhưng bắt buộc có kết nối và quyền Git hợp lệ.

Nếu mở từ ZIP không có .git: chạy `git init -b main`, review tệp, `git add .` và `git commit -m "Add TAKI ONE local trial"` trước publish. ZIP không mang dữ liệu khách hàng hoặc lịch sử Git của máy.
