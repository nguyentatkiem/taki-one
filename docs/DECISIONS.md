# Nhật ký quyết định kỹ thuật

Mỗi quyết định ghi bối cảnh, lựa chọn, lý do và hệ quả. Quyết định nghiệp vụ pháp lý (thuế, BH, OT) KHÔNG nằm ở đây: chúng là dữ liệu rule pack cần chuyên viên xác minh.

## D1. Modular monolith TypeScript, PostgreSQL là nguồn sự thật
Bối cảnh: đặc tả yêu cầu modular monolith trước, không dựng hạ tầng thừa. Lựa chọn: pnpm monorepo, `apps/api` (Fastify 5) + `apps/web` (Next.js 16) + `apps/worker`, các package domain thuần. Lý do: cùng stack với TAKI SEO AGENT OS và TAKI ADS AI OS đã chạy, một ngôn ngữ cho engine và UI. Hệ quả: ranh giới domain là thư mục/package, chưa tách dịch vụ.

## D2. PGlite cho demo, Postgres thật cho pilot; RLS ENABLE + FORCE
Demo chạy không cần Docker (PGlite nhúng `.data/pglite`). Mọi bảng nghiệp vụ có `tenant_id`, policy `tenant_isolation`, runtime role `taki_app` không BYPASSRLS; transaction đặt `app.tenant_id`. Bảng append-only (log chấm công, sổ phép, dòng tính lương, quan sát ngân hàng, dòng snapshot công, audit) bị REVOKE UPDATE/DELETE ở runtime role. PGlite một kết nối: client chặn truy vấn lồng trong transaction (ném lỗi rõ thay vì treo).

## D3. Hàng đợi job trên Postgres thay Redis
`jobs` với SKIP LOCKED + lease + fence token; `stillOwns()` trước khi commit kết quả; outbox + inbox_receipts cho consumer idempotent. Lý do: tải pilot (≤ 10.000 nhân viên/tenant) không cần broker riêng; giao dịch nghiệp vụ và outbox cùng DB. Khi đo tải vượt ngưỡng sẽ cân nhắc broker (chưa benchmark).

## D4. Engine lương thuần, Decimal 40 chữ số, làm tròn theo dòng
`packages/domain/src/payroll.ts` không gọi mạng/LLM/đồng hồ hệ thống; input manifest + engine version → output hash (replay được). Decimal (decimal.js 10.6.0) cho mọi phép tiền; làm tròn ở stage "line" theo policy, tổng cộng từ dòng đã làm tròn nên luôn khớp. Mẫu số lương tháng là phút chuẩn theo lịch kỳ của người đó (không hằng số 26); thay lương giữa kỳ tách đoạn hiệu lực. Hàm `assemblePayrollInput` dùng chung cho fixtures và API để không lệch nhau.

## D5. Rule pack là dữ liệu có phiên bản, chưa xác minh thì chặn live
Biểu thuế, giảm trừ, tỷ lệ/trần BH, hệ số OT nằm trong `rule_packs.data` kèm nguồn, đối tượng, hiệu lực, basis (ngày trả hay kỳ hưởng), regression cases. Bản minh hoạ 2026 có `verified=false`: engine ném `RulePackUnverifiedError` ở chế độ live, chế độ demo chạy với nhãn. Không có hằng số thuế/BH trong code.

## D6. Phút là đơn vị công gốc; ghép log tuần tự, không first-in/last-out
`attendance.ts` ghép IN/OUT theo thứ tự, thiết bị không hướng dùng luân phiên + độ tin cậy thấp, hai IN liên tiếp/thiếu OUT/khoảng bất thường tạo ngoại lệ, không tự đặt giờ ra. Ca qua đêm: business_date là ngày bắt đầu ca, phút tách theo nửa đêm địa phương và khung đêm. Một phút chỉ thuộc một loại (làm, nghỉ có lương, OT); nghỉ trùng giờ làm tạo ngoại lệ.

## D7. Sổ phép dạng ledger với khoá nguồn duy nhất
`leave_ledger` unique (tenant, source_type, source_id, operation, revision): duyệt hai lần, huỷ hai lần, replay không ghi trùng. Số dư luôn tính từ ledger.

## D8. Phạm vi truy cập ở server: pháp nhân × đơn vị (theo hiệu lực hôm nay) × bản thân × trường nhạy cảm
`ctx.visibleEmploymentIds()/empFilter/assertEmploymentVisible` áp cho mọi danh sách, tìm kiếm, xuất, job, AI. Trường lương/định danh/ngân hàng bị đặt null ở server và báo `meta.redacted_fields`. IT admin và CEO không mặc nhiên xem lương cá nhân. Hồ sơ ngoài phạm vi trả 404 (không lộ tồn tại).

## D9. Phê duyệt chung có hash và registry handler
`approval_requests` + `approval_decisions` (unique theo request), `decideApproval` kiểm tra người gửi không tự duyệt, vai trò/phạm vi/uỷ quyền tại thời điểm quyết định, hash phiên bản, hạn; module đăng ký side effect theo kind. Bảng lương: maker → checker → người duyệt cuối tách biệt; approval gắn run_hash + beneficiary_hash + totals_hash; tính lại hoặc đổi người nhận làm approval cũ mất hiệu lực.

## D10. Chi trả chế độ tệp, đối soát chính xác, unknown không retry
Chỉ có adapter tệp ngân hàng (verified) trong bản này; API ngân hàng chưa có hợp đồng nên `not_configured`. exported/acknowledged ≠ settled; auto-match chỉ khi khớp ref + số tiền + token người nhận + loại tiền; unknown chỉ được đối soát; failed đã xác nhận mới tạo attempt mới liên kết.

## D11. AI chỉ đề xuất, provider demo tất định
Agent nhận context đã lọc quyền và evidence có snapshot/locator/as_of; output parse bằng zod strict + kiểm tra evidence thuộc tập được cấp + số tiền phải có trong trace xác định. Danh sách tool cấm cố định (duyệt lương, chuyển tiền, chấm dứt HĐ, đổi quyền, SQL/shell). Provider live chưa bật cho tới khi có chấp thuận gửi dữ liệu đã tối thiểu hoá và bộ đánh giá agent đạt.

## D12. Đồng hồ demo neo 09:30 02/12/2026 (giờ VN)
Fixtures dựng quanh mốc này để bộ số liệu tái tạo được: tháng 11 vừa kết thúc, bảng công 11 đang rà soát (8 ngoại lệ), lương 11 đã tính thử chờ kiểm tra. `ctx.now()/today()` dùng đồng hồ neo; không dùng `new Date()` cho nghiệp vụ.

## D13. Đăng nhập demo bằng email, step-up bằng mã demo
SSO/MFA thật cần nhà cung cấp được chọn và xác minh; bản demo cho đăng nhập email minh hoạ (chỉ `APP_MODE=demo`) và mã xác thực lại cố định hiển thị trên màn hình. Thao tác nhạy cảm (duyệt/khoá lương, xuất tệp, đổi tài khoản nhận) bắt buộc step-up trong 15 phút gần nhất.
