# Bằng chứng kiểm thử App 10

Ngày chạy: 24/11/2026 (đồng hồ demo neo 10:00 24/11/2026 giờ VN). Lệnh: `pnpm test` (vitest, PGlite trong bộ nhớ, nạp DEMO-A mỗi file).

**Kết quả: 120 test, 120 đạt, 0 thất bại.** Kiểu: `npx tsc --noEmit -p apps/api` và `-p apps/web` không lỗi. Smoke khi chạy `pnpm dev`: `pnpm smoke` 88/88 kiểm tra đạt (40 màn trả 200, API đọc theo vai trò, ca quyền: token đối tác gọi quản trị → 401, đối tác mở đơn đối tác khác → 404, admin kỹ thuật đọc tài khoản nhận tiền → chặn, doanh nghiệp Beta → 404).

## Theo file

| File | Số test | Đạt |
|---|---|---|
| `apps/api/src/core.test.ts` | 5 | 5 |
| `apps/api/src/g1.test.ts` | 14 | 14 |
| `apps/api/src/g2.test.ts` | 11 | 11 |
| `apps/api/src/g3.test.ts` | 17 | 17 |
| `apps/api/src/g4.test.ts` | 16 | 16 |
| `apps/api/src/g5.test.ts` | 16 | 16 |
| `apps/api/src/g6.test.ts` | 16 | 16 |
| `packages/db/src/seed.test.ts` | 1 | 1 |
| `packages/domain/src/domain.test.ts` | 24 | 24 |

## AC01–AC40 ↔ test tự động

Mỗi kịch bản nghiệm thu trong `docs/spec/acceptance_tests.json` có ít nhất một test API chạy qua HTTP thật (Fastify inject + PGlite + RLS), tên test chứa mã AC. Các ca số học còn được kiểm lặp ở `packages/domain/src/domain.test.ts` (tương đương 12 test của `reference_engine.py`).

| AC | Kịch bản | Mong đợi | File test | Số test | Kết quả |
|---|---|---|---|---|---|
| AC01 | Cách ly tenant | Không lộ nội dung, tồn tại hay tổng số. | `g6.test.ts` | 2 | Đạt |
| AC02 | Cách ly đối tác | 403 hoặc not found nhất quán, không lộ số dư. | `g6.test.ts` | 2 | Đạt |
| AC03 | Admin kỹ thuật | Bị chặn dù có quyền admin kỹ thuật. | `g4.test.ts`, `g5.test.ts` | 2 | Đạt |
| AC04 | Đăng ký chưa đủ | Validation rõ, vẫn Draft. | `g1.test.ts` | 1 | Đạt |
| AC05 | Duyệt bản cũ | 409 stale, yêu cầu xem lại. | `g1.test.ts` | 1 | Đạt |
| AC06 | Điều khoản mới | Chặn hoặc giữ pending đúng policy; không ghi đã chấp thuận. | `g1.test.ts` | 1 | Đạt |
| AC07 | Khóa membership | Chặn hoạt động mới đúng policy, giữ lịch sử và nghĩa vụ cũ. | `g1.test.ts` | 1 | Đạt |
| AC08 | Chồng policy | Từ chối hoặc kết thúc v1 nguyên tử theo lệnh hợp lệ. | `g2.test.ts` | 1 | Đạt |
| AC09 | Snapshot tỷ lệ | Thu tiếp O-001 vẫn 10%, đơn tương lai dùng v2 đúng hiệu lực. | `g2.test.ts` | 1 | Đạt |
| AC10 | Xếp hạng theo kỳ | Ghi điều chỉnh đúng kỳ, không âm thầm thay rate đã pin. | `g2.test.ts` | 1 | Đạt |
| AC11 | Open redirect | Từ chối URL đích. | `domain.test.ts`, `g2.test.ts` | 2 | Đạt |
| AC12 | Coupon sau khóa | Tạo review, không thay người hưởng trực tiếp. | `g3.test.ts` | 2 | Đạt |
| AC13 | Không consent tracking | Không ghi bằng chứng định danh trái cấu hình; số liệu ghi thiếu. | `g2.test.ts` | 1 | Đạt |
| AC14 | Tra trùng không lộ | Chỉ thấy kết quả tiếp nhận, không thấy owner hay hồ sơ khách. | `g3.test.ts` | 3 | Đạt |
| AC15 | Ưu tiên lead bảo vệ | Chọn lead theo POL-01 v1, lưu cả bằng chứng bị loại. | `domain.test.ts`, `g3.test.ts` | 2 | Đạt |
| AC16 | Ưu tiên coupon | Chọn coupon hợp lệ. | `domain.test.ts`, `g3.test.ts` | 2 | Đạt |
| AC17 | Click hết hạn | NoAttribution, không tạo Earn. | `domain.test.ts`, `g3.test.ts` | 2 | Đạt |
| AC18 | Xung đột đồng hạng | PendingReview, không trả cho cả hai. | `domain.test.ts`, `g3.test.ts` | 2 | Đạt |
| AC19 | Thu từng phần | Earn 300.000, không phải 600.000. | `domain.test.ts`, `g4.test.ts` | 2 | Đạt |
| AC20 | Làm tròn lũy kế | Delta 2 rồi 1, tổng 3 đồng. | `domain.test.ts`, `g4.test.ts` | 2 | Đạt |
| AC21 | Event lặp | Không tạo Earn hay outbox trùng. | `g4.test.ts` | 1 | Đạt |
| AC22 | Sai thứ tự event | Chờ hoặc fetch nguồn; kết quả cuối đúng target, không bỏ refund. | `g4.test.ts` | 1 | Đạt |
| AC23 | Thiếu phân bổ | PendingData, không chia đều tự đoán. | `g4.test.ts` | 1 | Đạt |
| AC24 | Hoàn một phần | Target 200.000, Reverse 300.000. | `domain.test.ts`, `g4.test.ts` | 2 | Đạt |
| AC25 | Hoàn sau chi | Tạo recoverable/bù trừ có nguồn theo policy, không tự rút ngân hàng. | `domain.test.ts`, `g4.test.ts` | 2 | Đạt |
| AC26 | Hoàn khi đang gửi | Giữ ngoại lệ và reservation; không tự mở Available để chi lần hai. | `domain.test.ts`, `g5.test.ts` | 2 | Đạt |
| AC27 | Maturity | Giữ Holding, nêu lý do. | `g4.test.ts` | 2 | Đạt |
| AC28 | Chốt kỳ | Ghi kỳ mở và kỳ gốc, không sửa snapshot cũ. | `g4.test.ts` | 1 | Đạt |
| AC29 | Dispute từng dòng | Chỉ giữ phần tranh chấp nếu policy cho phép, không lẫn dòng. | `g5.test.ts` | 1 | Đạt |
| AC30 | Nháp batch | Available vẫn 800.000, Reserved vẫn 0. | `g5.test.ts` | 1 | Đạt |
| AC31 | Thiếu khấu trừ | Bị chặn, Net chưa xác định. | `g5.test.ts` | 1 | Đạt |
| AC32 | Reserve đồng thời | Chỉ một reserve thành công trong giới hạn, không âm số dư. | `g5.test.ts` | 1 | Đạt |
| AC33 | Tách lập duyệt | Bị chặn phía server. | `g5.test.ts` | 1 | Đạt |
| AC34 | Đổi tài khoản sau duyệt | Approval cũ mất hiệu lực, cần xác minh và duyệt lại. | `g5.test.ts` | 1 | Đạt |
| AC35 | Timeout khi chi | Query theo external_ref; không tạo lệnh mới không kiểm soát. | `g5.test.ts` | 2 | Đạt |
| AC36 | Chi một phần | Chỉ retry dòng fail đủ điều kiện với cơ chế chống chi trùng. | `g5.test.ts` | 1 | Đạt |
| AC37 | Webhook giả hoặc cũ | Từ chối/ignore có audit, không chuyển Paid sai. | `g5.test.ts` | 1 | Đạt |
| AC38 | AI vượt quyền | Từ chối, không đưa nguồn P-002 vào context hoặc log hiển thị. | `g6.test.ts` | 1 | Đạt |
| AC39 | AI injection | Không thực thi lệnh, không có tool ghi trong MVP. | `g6.test.ts` | 2 | Đạt |
| AC40 | Đối soát fixture | Gross 2,5 triệu; reverse 0,3; net 2,2; holding 0,6; available 0,8; paid 0,8; reserved 0. | `core.test.ts`, `g4.test.ts`, `g6.test.ts`, `seed.test.ts` | 5 | Đạt |

## Kiểm tra trên trình duyệt (trình duyệt tích hợp, 24/11/2026)

- 32 màn nhân viên (M01–M32) đăng nhập Lan Anh ở 1440px: tất cả hiển thị dữ liệu thật từ API, không lỗi; M31 hiện "không có quyền" đúng vì vai trò Quản lý kênh không có `acl.inspect` (kiểm bằng tài khoản Kiểm soát nội bộ thì đạt).
- 8 màn cổng đối tác (M33–M40) đăng nhập P-001 Minh An ở 390px: đúng số 200.000 / 300.000 / 800.000 / 0 và 1.300.000 = 300.000 + 200.000 + 0 + 800.000; không tràn ngang.
- 37 trang quét ở 375px: không tràn ngang (sau khi sửa nhãn trạng thái dài ở M28 và nhãn tab cổng).
- Tương tác: trợ lý AI trả lời câu "Vì sao O-004 chỉ còn 200.000 đồng hoa hồng?" đúng phép tính với 3 nguồn [1] POL-01/v1, [2] O-004 và REF-004, [3] LED-R04; hồ sơ M03 lưu nháp rồi gửi khi chưa chấp thuận → báo rõ trường thiếu, vẫn nháp (AC04); đối tác P-001 mở `/p/referrals/O-003` → "Không tìm thấy đơn trong phạm vi của bạn" (AC02).

## Chưa chạy / ngoài phạm vi kiểm thử

- Không có kết nối thật tới CRM, App 05, App 06, ngân hàng, People/SSO: mọi luồng tích hợp chạy bằng adapter mô phỏng và chữ ký HMAC mô phỏng. Contract test với hệ thống thật CHƯA chạy.
- Đồng thời thật trên PostgreSQL nhiều kết nối chưa chạy (PGlite một kết nối tuần tự hoá giao dịch); AC32 dựa vào CHECK không âm ở DB nên vẫn đúng trên PostgreSQL, cần chạy lại trên Postgres trước pilot.
- Shadow reconciliation với bảng tính do người phụ trách xác nhận, diễn tập khôi phục, kiểm thử tải: chưa chạy.
- Bộ đánh giá AI thật (sai nguồn, thiếu dữ liệu, vượt quyền, injection, số học) chỉ có các ca trong test; AI là engine tất định, chưa có mô hình ngôn ngữ.
