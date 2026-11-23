# Bằng chứng nghiệm thu (test evidence)

Kết quả chạy `pnpm test` (vitest, PGlite trong bộ nhớ, đồng hồ demo 09:30 23/11/2026) ngày 24/11/2026 trên bản ghép cuối.

- Tổng: **212 test, 212 đạt, 0 lỗi** trên 9 tệp.
- Kiểm tra kiểu: `npx tsc --noEmit -p apps/api` và `-p apps/web` không lỗi.
- Smoke trên dev server (`pnpm smoke`): 40 màn trả 200, 27 API đọc theo vai trò trả 200, ca quyền đúng (quản trị kỹ thuật 404/403 với đơn/khoản thu, Sales không thấy đơn người khác, cổng khách chưa đăng nhập 401).
- Rà bằng trình duyệt tích hợp: cả 40 route ở bề ngang máy tính (1024-1440px) hiển thị không lỗi, không trạng thái lỗi, không tràn ngang; ở 375px đã rà M33-M40 cùng tổng quan, đơn, hợp đồng ký, đối soát, hoá đơn, kết nối, chi tiết phê duyệt (sau khi sửa tràn ngang ở trang chi tiết phê duyệt); cổng khách không có menu nội bộ, đổi sang đơn khách khác trả "Không tìm thấy". Chưa bấm thử toàn bộ thao tác ghi trên giao diện (luồng ghi được kiểm bằng test API).

Lưu ý: đây là kiểm thử tự động trên dữ liệu mô phỏng và adapter mô phỏng. Đặc tả yêu cầu chạy lại AC01-AC40 trên phần mềm thật với kết nối thật trước khi dùng dữ liệu thật (đặc tả mục 18, 23).

## Tệp test

| Tệp | Số test |
|---|---|
| `apps/api/src/core.test.ts` | 18 |
| `apps/api/src/g1.test.ts` | 31 |
| `apps/api/src/g2.test.ts` | 31 |
| `apps/api/src/g3.test.ts` | 27 |
| `apps/api/src/g4.test.ts` | 30 |
| `apps/api/src/g5.test.ts` | 32 |
| `apps/api/src/g6.test.ts` | 18 |
| `apps/api/src/restore.test.ts` | 6 |
| `packages/domain/src/domain.test.ts` | 19 |

## Theo kịch bản nghiệm thu

### AC01 · CRM phát lại cơ hội thắng

Kỳ vọng: Chỉ một đơn theo source key; trả cùng ID, giữ log nhận lặp.  
Kết quả: **Đạt** (1 test)

- `apps/api/src/g1.test.ts`: Tạo đơn từ CRM (M04) › AC01: gửi lại cùng sự kiện OPP-201 trả cùng order_id, ghi log 'replayed'

### AC02 · Báo giá chưa duyệt hoặc hết hạn

Kỳ vọng: Chặn xác nhận đơn; nêu bản hợp lệ cần cung cấp.  
Kết quả: **Đạt** (8 test)

- `apps/api/src/g1.test.ts`: Tạo đơn từ CRM (M04) › AC02: OPP-207 báo giá chờ duyệt và OPP-208 hết hạn bị chặn, nêu bản hợp lệ cần cung cấp
- `apps/api/src/g1.test.ts`: Luồng OPP-210 đầy đủ: tạo → sửa (AC04, AC05) → hết hạn báo giá chặn (AC02) → gửi duyệt → hung duyệt → đã xác nhận › tạo đơn nháp 25 triệu từ Q-210 v1
- `apps/api/src/g1.test.ts`: Luồng OPP-210 đầy đủ: tạo → sửa (AC04, AC05) → hết hạn báo giá chặn (AC02) → gửi duyệt → hung duyệt → đã xác nhận › AC04: hai người sửa cùng phiên bản: một 200, một 409 kèm phiên bản và dữ liệu hiện tại
- `apps/api/src/g1.test.ts`: Luồng OPP-210 đầy đủ: tạo → sửa (AC04, AC05) → hết hạn báo giá chặn (AC02) → gửi duyệt → hung duyệt → đã xác nhận › AC05: nhiều dòng + giảm toàn đơn: tổng dòng = tổng đơn, phần giảm phân bổ đủ theo phần dư lớn nhất
- `apps/api/src/g1.test.ts`: Luồng OPP-210 đầy đủ: tạo → sửa (AC04, AC05) → hết hạn báo giá chặn (AC02) → gửi duyệt → hung duyệt → đã xác nhận › AC02: tua đồng hồ qua hạn báo giá Q-210 (30/11): gửi duyệt bị chặn, nêu bản hợp lệ
- `apps/api/src/g1.test.ts`: Luồng OPP-210 đầy đủ: tạo → sửa (AC04, AC05) → hết hạn báo giá chặn (AC02) → gửi duyệt → hung duyệt → đã xác nhận › gửi duyệt tạo phê duyệt order_confirm gắn hash; quá hạn báo giá thì xác nhận cũng bị chặn
- `apps/api/src/g1.test.ts`: Luồng OPP-210 đầy đủ: tạo → sửa (AC04, AC05) → hết hạn báo giá chặn (AC02) → gửi duyệt → hung duyệt → đã xác nhận › người lập (minhanh) không tự duyệt: 403 + audit denied
- `apps/api/src/g1.test.ts`: Luồng OPP-210 đầy đủ: tạo → sửa (AC04, AC05) → hết hạn báo giá chặn (AC02) → gửi duyệt → hung duyệt → đã xác nhận › hung duyệt → đơn đã xác nhận với snapshot bất biến + hash, outbox OrderConfirmed

### AC03 · Thuế chưa xác định

Kỳ vọng: Cho lưu nháp; chặn bản tổng thanh toán cuối, không mặc định 0%.  
Kết quả: **Đạt** (6 test)

- `apps/api/src/g1.test.ts`: AC03 thuế chưa xác định (OPP-206) › lưu nháp được, total null, tax_complete false; xác nhận/gửi duyệt bị TAX_NOT_CONFIGURED
- `apps/api/src/g1.test.ts`: AC03 thuế chưa xác định (OPP-206) › Sales không tự đặt thuế 0%; kế toán xác định thuế thì có tổng cuối
- `apps/api/src/g1.test.ts`: AC03 thuế chưa xác định (OPP-206) › huỷ đơn nháp chưa có tiền có lý do + audit
- `apps/api/src/g1.test.ts`: AC03 thuế chưa xác định (OPP-206) › đơn đã có tiền không huỷ được (dùng huỷ phần còn lại)
- `packages/domain/src/domain.test.ts`: Tính đơn (AC03, AC05) › thuế chưa xác định chặn tổng cuối, không mặc định 0%
- `packages/domain/src/domain.test.ts`: Tính đơn (AC03, AC05) › giảm toàn đơn nhiều dòng: tổng dòng khớp tổng đơn, phần dư theo phần lẻ lớn nhất

### AC04 · Hai người sửa đơn

Kỳ vọng: Một version được ghi; người còn lại nhận 409 và so sánh thay đổi.  
Kết quả: **Đạt** (7 test)

- `apps/api/src/g1.test.ts`: Luồng OPP-210 đầy đủ: tạo → sửa (AC04, AC05) → hết hạn báo giá chặn (AC02) → gửi duyệt → hung duyệt → đã xác nhận › tạo đơn nháp 25 triệu từ Q-210 v1
- `apps/api/src/g1.test.ts`: Luồng OPP-210 đầy đủ: tạo → sửa (AC04, AC05) → hết hạn báo giá chặn (AC02) → gửi duyệt → hung duyệt → đã xác nhận › AC04: hai người sửa cùng phiên bản: một 200, một 409 kèm phiên bản và dữ liệu hiện tại
- `apps/api/src/g1.test.ts`: Luồng OPP-210 đầy đủ: tạo → sửa (AC04, AC05) → hết hạn báo giá chặn (AC02) → gửi duyệt → hung duyệt → đã xác nhận › AC05: nhiều dòng + giảm toàn đơn: tổng dòng = tổng đơn, phần giảm phân bổ đủ theo phần dư lớn nhất
- `apps/api/src/g1.test.ts`: Luồng OPP-210 đầy đủ: tạo → sửa (AC04, AC05) → hết hạn báo giá chặn (AC02) → gửi duyệt → hung duyệt → đã xác nhận › AC02: tua đồng hồ qua hạn báo giá Q-210 (30/11): gửi duyệt bị chặn, nêu bản hợp lệ
- `apps/api/src/g1.test.ts`: Luồng OPP-210 đầy đủ: tạo → sửa (AC04, AC05) → hết hạn báo giá chặn (AC02) → gửi duyệt → hung duyệt → đã xác nhận › gửi duyệt tạo phê duyệt order_confirm gắn hash; quá hạn báo giá thì xác nhận cũng bị chặn
- `apps/api/src/g1.test.ts`: Luồng OPP-210 đầy đủ: tạo → sửa (AC04, AC05) → hết hạn báo giá chặn (AC02) → gửi duyệt → hung duyệt → đã xác nhận › người lập (minhanh) không tự duyệt: 403 + audit denied
- `apps/api/src/g1.test.ts`: Luồng OPP-210 đầy đủ: tạo → sửa (AC04, AC05) → hết hạn báo giá chặn (AC02) → gửi duyệt → hung duyệt → đã xác nhận › hung duyệt → đơn đã xác nhận với snapshot bất biến + hash, outbox OrderConfirmed

### AC05 · Làm tròn giảm giá nhiều dòng

Kỳ vọng: Tổng dòng khớp tổng đơn, phần dư phân bổ theo quy tắc đã duyệt.  
Kết quả: **Đạt** (9 test)

- `apps/api/src/g1.test.ts`: Luồng OPP-210 đầy đủ: tạo → sửa (AC04, AC05) → hết hạn báo giá chặn (AC02) → gửi duyệt → hung duyệt → đã xác nhận › tạo đơn nháp 25 triệu từ Q-210 v1
- `apps/api/src/g1.test.ts`: Luồng OPP-210 đầy đủ: tạo → sửa (AC04, AC05) → hết hạn báo giá chặn (AC02) → gửi duyệt → hung duyệt → đã xác nhận › AC04: hai người sửa cùng phiên bản: một 200, một 409 kèm phiên bản và dữ liệu hiện tại
- `apps/api/src/g1.test.ts`: Luồng OPP-210 đầy đủ: tạo → sửa (AC04, AC05) → hết hạn báo giá chặn (AC02) → gửi duyệt → hung duyệt → đã xác nhận › AC05: nhiều dòng + giảm toàn đơn: tổng dòng = tổng đơn, phần giảm phân bổ đủ theo phần dư lớn nhất
- `apps/api/src/g1.test.ts`: Luồng OPP-210 đầy đủ: tạo → sửa (AC04, AC05) → hết hạn báo giá chặn (AC02) → gửi duyệt → hung duyệt → đã xác nhận › AC02: tua đồng hồ qua hạn báo giá Q-210 (30/11): gửi duyệt bị chặn, nêu bản hợp lệ
- `apps/api/src/g1.test.ts`: Luồng OPP-210 đầy đủ: tạo → sửa (AC04, AC05) → hết hạn báo giá chặn (AC02) → gửi duyệt → hung duyệt → đã xác nhận › gửi duyệt tạo phê duyệt order_confirm gắn hash; quá hạn báo giá thì xác nhận cũng bị chặn
- `apps/api/src/g1.test.ts`: Luồng OPP-210 đầy đủ: tạo → sửa (AC04, AC05) → hết hạn báo giá chặn (AC02) → gửi duyệt → hung duyệt → đã xác nhận › người lập (minhanh) không tự duyệt: 403 + audit denied
- `apps/api/src/g1.test.ts`: Luồng OPP-210 đầy đủ: tạo → sửa (AC04, AC05) → hết hạn báo giá chặn (AC02) → gửi duyệt → hung duyệt → đã xác nhận › hung duyệt → đơn đã xác nhận với snapshot bất biến + hash, outbox OrderConfirmed
- `packages/domain/src/domain.test.ts`: Tính đơn (AC03, AC05) › thuế chưa xác định chặn tổng cuối, không mặc định 0%
- … và 1 test khác

### AC06 · Người lập tự duyệt ngoại lệ

Kỳ vọng: API từ chối dù gọi trực tiếp; có audit.  
Kết quả: **Đạt** (21 test)

- `apps/api/src/g1.test.ts`: Điều chỉnh DH-201 (AC06, AC13 phía đơn) › xem trước: giảm 4 triệu → lịch đợt 3 từ 24 xuống 20; giảm vượt số đã thu bị chặn
- `apps/api/src/g1.test.ts`: Điều chỉnh DH-201 (AC06, AC13 phía đơn) › Sales lập điều chỉnh chờ duyệt (ADJ-201-02) gắn phê duyệt theo hạn mức
- `apps/api/src/g1.test.ts`: Điều chỉnh DH-201 (AC06, AC13 phía đơn) › AC06: người lập không tự duyệt điều chỉnh, có audit denied
- `apps/api/src/g1.test.ts`: Điều chỉnh DH-201 (AC06, AC13 phía đơn) › AC13: trưởng tài chính duyệt → nghĩa vụ, phiên bản đơn, lịch mới đúng tổng, read model cập nhật cùng transaction
- `apps/api/src/g2.test.ts`: M10 soạn, kiểm tra, gửi duyệt (AC06, AC07, AC08) › soạn hợp đồng từ đơn chưa có hợp đồng, điền sẵn từ đơn/khách/lịch thu/mẫu đã duyệt
- `apps/api/src/g2.test.ts`: M10 soạn, kiểm tra, gửi duyệt (AC06, AC07, AC08) › AC08: biến trống chặn gửi duyệt, trả đúng danh sách biến thiếu
- `apps/api/src/g2.test.ts`: M10 soạn, kiểm tra, gửi duyệt (AC06, AC07, AC08) › lưu nháp có optimistic locking; điều khoản khoá không sửa được
- `apps/api/src/g2.test.ts`: M10 soạn, kiểm tra, gửi duyệt (AC06, AC07, AC08) › gửi duyệt tạo phê duyệt gắn hash; AC06: người soạn tự duyệt bị 403 + audit denied
- … và 13 test khác

### AC07 · Sửa hợp đồng sau duyệt

Kỳ vọng: Tạo version/hash mới, không dùng duyệt cũ để gửi ký.  
Kết quả: **Đạt** (17 test)

- `apps/api/src/g2.test.ts`: M10 soạn, kiểm tra, gửi duyệt (AC06, AC07, AC08) › soạn hợp đồng từ đơn chưa có hợp đồng, điền sẵn từ đơn/khách/lịch thu/mẫu đã duyệt
- `apps/api/src/g2.test.ts`: M10 soạn, kiểm tra, gửi duyệt (AC06, AC07, AC08) › AC08: biến trống chặn gửi duyệt, trả đúng danh sách biến thiếu
- `apps/api/src/g2.test.ts`: M10 soạn, kiểm tra, gửi duyệt (AC06, AC07, AC08) › lưu nháp có optimistic locking; điều khoản khoá không sửa được
- `apps/api/src/g2.test.ts`: M10 soạn, kiểm tra, gửi duyệt (AC06, AC07, AC08) › gửi duyệt tạo phê duyệt gắn hash; AC06: người soạn tự duyệt bị 403 + audit denied
- `apps/api/src/g2.test.ts`: M10 soạn, kiểm tra, gửi duyệt (AC06, AC07, AC08) › AC06: người đề nghị HD-204 (tuấn) gọi API duyệt trực tiếp bị từ chối, có audit
- `apps/api/src/g2.test.ts`: M10 soạn, kiểm tra, gửi duyệt (AC06, AC07, AC08) › AC07: sửa sau duyệt → phiên bản/hash mới; gửi ký bằng bản cũ bị chặn; duyệt cũ không áp cho bản mới
- `apps/api/src/g2.test.ts`: M10 soạn, kiểm tra, gửi duyệt (AC06, AC07, AC08) › AC07 khi còn chờ duyệt: sửa HD-204 làm phê duyệt AP-302 hết hiệu lực; pháp chế tự gửi thì không tự duyệt
- `apps/api/src/g2.test.ts`: M10 soạn, kiểm tra, gửi duyệt (AC06, AC07, AC08) › bản đã ký không sửa được (thay đổi bằng phụ lục)
- … và 9 test khác

### AC08 · Biến hợp đồng còn trống

Kỳ vọng: Chặn gửi duyệt/ký, chỉ rõ biến thiếu.  
Kết quả: **Đạt** (15 test)

- `apps/api/src/g2.test.ts`: M10 soạn, kiểm tra, gửi duyệt (AC06, AC07, AC08) › soạn hợp đồng từ đơn chưa có hợp đồng, điền sẵn từ đơn/khách/lịch thu/mẫu đã duyệt
- `apps/api/src/g2.test.ts`: M10 soạn, kiểm tra, gửi duyệt (AC06, AC07, AC08) › AC08: biến trống chặn gửi duyệt, trả đúng danh sách biến thiếu
- `apps/api/src/g2.test.ts`: M10 soạn, kiểm tra, gửi duyệt (AC06, AC07, AC08) › lưu nháp có optimistic locking; điều khoản khoá không sửa được
- `apps/api/src/g2.test.ts`: M10 soạn, kiểm tra, gửi duyệt (AC06, AC07, AC08) › gửi duyệt tạo phê duyệt gắn hash; AC06: người soạn tự duyệt bị 403 + audit denied
- `apps/api/src/g2.test.ts`: M10 soạn, kiểm tra, gửi duyệt (AC06, AC07, AC08) › AC06: người đề nghị HD-204 (tuấn) gọi API duyệt trực tiếp bị từ chối, có audit
- `apps/api/src/g2.test.ts`: M10 soạn, kiểm tra, gửi duyệt (AC06, AC07, AC08) › AC07: sửa sau duyệt → phiên bản/hash mới; gửi ký bằng bản cũ bị chặn; duyệt cũ không áp cho bản mới
- `apps/api/src/g2.test.ts`: M10 soạn, kiểm tra, gửi duyệt (AC06, AC07, AC08) › AC07 khi còn chờ duyệt: sửa HD-204 làm phê duyệt AP-302 hết hiệu lực; pháp chế tự gửi thì không tự duyệt
- `apps/api/src/g2.test.ts`: M10 soạn, kiểm tra, gửi duyệt (AC06, AC07, AC08) › bản đã ký không sửa được (thay đổi bằng phụ lục)
- … và 7 test khác

### AC09 · Tạo envelope timeout

Kỳ vọng: Tra cứu request key; không gửi hai bộ ký.  
Kết quả: **Đạt** (10 test)

- `apps/api/src/g2.test.ts`: M10 soạn, kiểm tra, gửi duyệt (AC06, AC07, AC08) › ký (AC09, AC10) và hiệu lực › người ký chưa xác minh thẩm quyền chặn gửi ký; pháp chế xác minh
- `apps/api/src/g2.test.ts`: M10 soạn, kiểm tra, gửi duyệt (AC06, AC07, AC08) › ký (AC09, AC10) và hiệu lực › AC09: timeout sau khi bên ngoài đã tạo → Chưa rõ; tra cứu thấy, không tạo envelope thứ hai
- `apps/api/src/g2.test.ts`: M10 soạn, kiểm tra, gửi duyệt (AC06, AC07, AC08) › ký (AC09, AC10) và hiệu lực › AC10: callback hoàn tất khi thiếu người ký → chưa ký đủ, cổng hợp đồng chưa đạt
- `apps/api/src/g2.test.ts`: M10 soạn, kiểm tra, gửi duyệt (AC06, AC07, AC08) › ký (AC09, AC10) và hiệu lực › webhook sai chữ ký bị từ chối, không đổi trạng thái
- `apps/api/src/g2.test.ts`: M10 soạn, kiểm tra, gửi duyệt (AC06, AC07, AC08) › ký (AC09, AC10) và hiệu lực › mô phỏng ký (demo) đi qua webhook thật; đủ người ký + hash khớp → Đã ký đủ nhưng CHƯA hiệu lực
- `apps/api/src/g2.test.ts`: M10 soạn, kiểm tra, gửi duyệt (AC06, AC07, AC08) › ký (AC09, AC10) và hiệu lực › đặt hiệu lực là bước riêng (pháp chế), mở cổng hợp đồng
- `apps/api/src/g2.test.ts`: AC09 (timeout trước khi bên ngoài nhận) và AC11 (callback muộn của envelope đã thu hồi) › chuẩn bị hợp đồng đã duyệt
- `apps/api/src/g2.test.ts`: AC09 (timeout trước khi bên ngoài nhận) và AC11 (callback muộn của envelope đã thu hồi) › timeout_before_commit → tra cứu không thấy → gửi lại CÙNG request key
- … và 2 test khác

### AC10 · Callback ký thiếu người

Kỳ vọng: Giữ chưa ký đủ; không mở cổng hợp đồng hiệu lực.  
Kết quả: **Đạt** (6 test)

- `apps/api/src/g2.test.ts`: M10 soạn, kiểm tra, gửi duyệt (AC06, AC07, AC08) › ký (AC09, AC10) và hiệu lực › người ký chưa xác minh thẩm quyền chặn gửi ký; pháp chế xác minh
- `apps/api/src/g2.test.ts`: M10 soạn, kiểm tra, gửi duyệt (AC06, AC07, AC08) › ký (AC09, AC10) và hiệu lực › AC09: timeout sau khi bên ngoài đã tạo → Chưa rõ; tra cứu thấy, không tạo envelope thứ hai
- `apps/api/src/g2.test.ts`: M10 soạn, kiểm tra, gửi duyệt (AC06, AC07, AC08) › ký (AC09, AC10) và hiệu lực › AC10: callback hoàn tất khi thiếu người ký → chưa ký đủ, cổng hợp đồng chưa đạt
- `apps/api/src/g2.test.ts`: M10 soạn, kiểm tra, gửi duyệt (AC06, AC07, AC08) › ký (AC09, AC10) và hiệu lực › webhook sai chữ ký bị từ chối, không đổi trạng thái
- `apps/api/src/g2.test.ts`: M10 soạn, kiểm tra, gửi duyệt (AC06, AC07, AC08) › ký (AC09, AC10) và hiệu lực › mô phỏng ký (demo) đi qua webhook thật; đủ người ký + hash khớp → Đã ký đủ nhưng CHƯA hiệu lực
- `apps/api/src/g2.test.ts`: M10 soạn, kiểm tra, gửi duyệt (AC06, AC07, AC08) › ký (AC09, AC10) và hiệu lực › đặt hiệu lực là bước riêng (pháp chế), mở cổng hợp đồng

### AC11 · Callback bản ký đã thu hồi

Kỳ vọng: Lưu sự kiện nhưng không khôi phục bản cũ.  
Kết quả: **Đạt** (4 test)

- `apps/api/src/g2.test.ts`: AC09 (timeout trước khi bên ngoài nhận) và AC11 (callback muộn của envelope đã thu hồi) › chuẩn bị hợp đồng đã duyệt
- `apps/api/src/g2.test.ts`: AC09 (timeout trước khi bên ngoài nhận) và AC11 (callback muộn của envelope đã thu hồi) › timeout_before_commit → tra cứu không thấy → gửi lại CÙNG request key
- `apps/api/src/g2.test.ts`: AC09 (timeout trước khi bên ngoài nhận) và AC11 (callback muộn của envelope đã thu hồi) › AC11: thu hồi envelope; callback ký/hoàn tất đến muộn được lưu ignored_revoked, không khôi phục bản cũ
- `apps/api/src/g2.test.ts`: AC09 (timeout trước khi bên ngoài nhận) và AC11 (callback muộn của envelope đã thu hồi) › rút yêu cầu duyệt đưa phiên bản về nháp; gửi lại tạo yêu cầu mới gắn đúng hash

### AC12 · File ký không khớp hash

Kỳ vọng: Cách ly và báo kiểm tra; không ghi bằng chứng hợp lệ.  
Kết quả: **Đạt** (2 test)

- `apps/api/src/g2.test.ts`: AC12 hash không khớp và AC07 khi đang ký (HD-202) › bên mua ký; hoàn tất với hash khác bản đã duyệt → cách ly, không ghi bằng chứng hợp lệ, việc cho pháp chế
- `apps/api/src/g2.test.ts`: AC12 hash không khớp và AC07 khi đang ký (HD-202) › sửa nội dung khi đang ký → phiên bản mới, envelope cũ thu hồi có lý do

### AC13 · Phụ lục giảm nghĩa vụ

Kỳ vọng: Đơn, lịch và read model cập nhật đúng version; file gốc giữ nguyên.  
Kết quả: **Đạt** (9 test)

- `apps/api/src/g1.test.ts`: Điều chỉnh DH-201 (AC06, AC13 phía đơn) › xem trước: giảm 4 triệu → lịch đợt 3 từ 24 xuống 20; giảm vượt số đã thu bị chặn
- `apps/api/src/g1.test.ts`: Điều chỉnh DH-201 (AC06, AC13 phía đơn) › Sales lập điều chỉnh chờ duyệt (ADJ-201-02) gắn phê duyệt theo hạn mức
- `apps/api/src/g1.test.ts`: Điều chỉnh DH-201 (AC06, AC13 phía đơn) › AC06: người lập không tự duyệt điều chỉnh, có audit denied
- `apps/api/src/g1.test.ts`: Điều chỉnh DH-201 (AC06, AC13 phía đơn) › AC13: trưởng tài chính duyệt → nghĩa vụ, phiên bản đơn, lịch mới đúng tổng, read model cập nhật cùng transaction
- `apps/api/src/g2.test.ts`: AC13 phía hợp đồng: phụ lục và nghĩa vụ (M15) › phụ lục có mã PL, phiên bản và luồng duyệt/ký riêng; file bản gốc đã ký giữ nguyên hash
- `apps/api/src/g2.test.ts`: AC13 phía hợp đồng: phụ lục và nghĩa vụ (M15) › nghĩa vụ: hạn, chủ trì, trạng thái, bằng chứng; optimistic locking; vận hành chỉ cập nhật trạng thái
- `packages/domain/src/domain.test.ts`: Lịch thu (AC13, AC14, AC15) › tổng lịch lệch đơn bị từ chối, chỉ rõ phần lệch
- `packages/domain/src/domain.test.ts`: Lịch thu (AC13, AC14, AC15) › đợt chưa có hạn không vào quá hạn
- … và 1 test khác

### AC14 · Tổng lịch thu lệch đơn

Kỳ vọng: Từ chối lưu phiên bản có hiệu lực, chỉ rõ phần lệch.  
Kết quả: **Đạt** (15 test)

- `apps/api/src/core.test.ts`: Bất biến tiền ở tầng DB › lịch thu lệch nghĩa vụ không lưu được (AC14)
- `apps/api/src/g3.test.ts`: 1 · Chỉ đọc, lịch thu, duyệt AP-305 (M16, M17, M19, M38, AC14) › DEMO-A không đổi sau các thao tác chỉ đọc
- `apps/api/src/g3.test.ts`: 1 · Chỉ đọc, lịch thu, duyệt AP-305 (M16, M17, M19, M38, AC14) › M16 DH-201: v2 hiệu lực 60/30/24, phân bổ ròng 60/24/0, tổng = nghĩa vụ 114 triệu, v3 chờ duyệt AP-305
- `apps/api/src/g3.test.ts`: 1 · Chỉ đọc, lịch thu, duyệt AP-305 (M16, M17, M19, M38, AC14) › M17: PR-201-02 đang hiệu lực 6 triệu, PR-204-01 quá hạn, PR-202-01 có tranh chấp (không gắn nhãn quá hạn)
- `apps/api/src/g3.test.ts`: 1 · Chỉ đọc, lịch thu, duyệt AP-305 (M16, M17, M19, M38, AC14) › M19: TX-001..TX-005 đã xác nhận 155 triệu, TX-005 chưa phân bổ 5 triệu, TX-006 chờ kiểm tra không tính
- `apps/api/src/g3.test.ts`: 1 · Chỉ đọc, lịch thu, duyệt AP-305 (M16, M17, M19, M38, AC14) › M38: TX-006 chờ xác nhận nguồn, chỉ có ảnh do khách cung cấp, kết luận chưa xác nhận đã thu
- `apps/api/src/g3.test.ts`: 1 · Chỉ đọc, lịch thu, duyệt AP-305 (M16, M17, M19, M38, AC14) › xác nhận TX-006 chỉ với ảnh chuyển khoản bị 422 EVIDENCE_INSUFFICIENT
- `apps/api/src/g3.test.ts`: 1 · Chỉ đọc, lịch thu, duyệt AP-305 (M16, M17, M19, M38, AC14) › Sales không xác nhận được tiền (403) và không thấy khoản thu ngoài đơn của mình
- … và 7 test khác

### AC15 · Đợt thu chưa có ngày hạn

Kỳ vọng: Hiển thị chưa xác định hạn; không đưa vào quá hạn.  
Kết quả: **Đạt** (5 test)

- `apps/api/src/g3.test.ts`: 3 · AC15 đợt chưa có hạn, yêu cầu thu theo lịch mới › AC15: đợt chưa có hạn không vào quá hạn; ghi mốc đúng quy tắc tạo phiên bản mới có hạn đã tính
- `apps/api/src/g3.test.ts`: 3 · AC15 đợt chưa có hạn, yêu cầu thu theo lịch mới › G1 duyệt điều chỉnh (OrderAdjusted) tạo lịch mới: yêu cầu thu trỏ đợt cũ được thay theo số còn lại
- `packages/domain/src/domain.test.ts`: Lịch thu (AC13, AC14, AC15) › tổng lịch lệch đơn bị từ chối, chỉ rõ phần lệch
- `packages/domain/src/domain.test.ts`: Lịch thu (AC13, AC14, AC15) › đợt chưa có hạn không vào quá hạn
- `packages/domain/src/domain.test.ts`: Lịch thu (AC13, AC14, AC15) › giảm nghĩa vụ 6 triệu: lịch DH-201 60/30/30 → 60/30/24

### AC16 · Đổi tài khoản nhận tiền

Kỳ vọng: Cần xác minh độc lập; link cũ được xử lý thu hồi/thay thế.  
Kết quả: **Đạt** (3 test)

- `apps/api/src/g3.test.ts`: 2 · AC16 đổi tài khoản nhận: xác minh độc lập, duyệt MFA, thay thế yêu cầu thu cũ › chính người đề nghị (Thu Hà) không xác minh được: 403 SEGREGATION_VIOLATION
- `apps/api/src/g3.test.ts`: 2 · AC16 đổi tài khoản nhận: xác minh độc lập, duyệt MFA, thay thế yêu cầu thu cũ › giám đốc duyệt AP-304 khi CHƯA xác minh độc lập bị chặn (GATE_FAILED), yêu cầu vẫn chờ
- `apps/api/src/g3.test.ts`: 2 · AC16 đổi tài khoản nhận: xác minh độc lập, duyệt MFA, thay thế yêu cầu thu cũ › Lan Anh xác minh độc lập (cần xác thực lại) → giám đốc duyệt có step-up → yêu cầu thu cũ bị thay thế

### AC17 · Khách bấm đã chuyển tiền

Kỳ vọng: Chỉ tạo thông báo chờ kiểm tra, không tạo Receipt Confirmed.  
Kết quả: **Đạt** (3 test)

- `apps/api/src/g5.test.ts`: AC17 Khách bấm đã chuyển tiền › chỉ tạo thông báo + khoản chờ kiểm tra + ngoại lệ chờ nguồn; không Receipt đã xác nhận; DEMO-A thu ròng không đổi; idempotent
- `apps/api/src/g5.test.ts`: AC17 Khách bấm đã chuyển tiền › ảnh chuyển khoản là bằng chứng không tin cậy; số tiền vượt yêu cầu bị từ chối; khách khác không báo được
- `apps/api/src/g5.test.ts`: AC17 Khách bấm đã chuyển tiền › yêu cầu hỗ trợ gửi tới người phụ trách đơn

### AC18 · Webhook sai chữ ký

Kỳ vọng: Từ chối; không thay trạng thái tiền; log không chứa bí mật.  
Kết quả: **Đạt** (14 test)

- `apps/api/src/core.test.ts`: Webhook (AC18, AC19) › sai chữ ký bị từ chối, không ghi inbox nhận, log không chứa bí mật
- `apps/api/src/core.test.ts`: Webhook (AC18, AC19) › quá hạn thời gian bị từ chối (chống replay)
- `apps/api/src/core.test.ts`: Webhook (AC18, AC19) › gửi lặp trả trạng thái cũ, chỉ một bản ghi inbox
- `apps/api/src/g3.test.ts`: 4 · Webhook, khoản thu và phân bổ (AC18-AC25) › AC18: webhook sai chữ ký bị từ chối, không tạo giao dịch hay khoản thu
- `apps/api/src/g3.test.ts`: 4 · Webhook, khoản thu và phân bổ (AC18-AC25) › AC19: gửi lặp và sai thứ tự chỉ một tác dụng, không lùi trạng thái
- `apps/api/src/g3.test.ts`: 4 · Webhook, khoản thu và phân bổ (AC18-AC25) › AC20: webhook và dòng sao kê cùng giao dịch → một khoản thu, hai bằng chứng
- `apps/api/src/g3.test.ts`: 4 · Webhook, khoản thu và phân bổ (AC18-AC25) › AC21: hai người cùng phân bổ 5 triệu của TX-005 → đúng một thành công, người sau thấy số dư mới, tổng không vượt 5 triệu
- `apps/api/src/g3.test.ts`: 4 · Webhook, khoản thu và phân bổ (AC18-AC25) › AC22: một khoản thu chia nhiều đơn, từng đơn cập nhật đúng; AC23: chuyển phân bổ nhầm đơn đảo + ghi mới nguyên tử
- … và 6 test khác

### AC19 · Webhook gửi lặp và sai thứ tự

Kỳ vọng: Một tác dụng; không lùi trạng thái theo arrival time; đọc nguồn khi cần.  
Kết quả: **Đạt** (4 test)

- `apps/api/src/core.test.ts`: Webhook (AC18, AC19) › sai chữ ký bị từ chối, không ghi inbox nhận, log không chứa bí mật
- `apps/api/src/core.test.ts`: Webhook (AC18, AC19) › quá hạn thời gian bị từ chối (chống replay)
- `apps/api/src/core.test.ts`: Webhook (AC18, AC19) › gửi lặp trả trạng thái cũ, chỉ một bản ghi inbox
- `apps/api/src/g3.test.ts`: 4 · Webhook, khoản thu và phân bổ (AC18-AC25) › AC19: gửi lặp và sai thứ tự chỉ một tác dụng, không lùi trạng thái

### AC20 · Sao kê và webhook cùng giao dịch

Kỳ vọng: Chỉ một Receipt, hai bằng chứng liên kết cùng transaction.  
Kết quả: **Đạt** (6 test)

- `apps/api/src/g3.test.ts`: 4 · Webhook, khoản thu và phân bổ (AC18-AC25) › AC20: webhook và dòng sao kê cùng giao dịch → một khoản thu, hai bằng chứng
- `apps/api/src/g4.test.ts`: Nhập sao kê (AC20) › webhook ghi giao dịch trước, sao kê cùng mã: một khoản thu, hai bằng chứng
- `apps/api/src/g4.test.ts`: Nhập sao kê (AC20) › hai tệp chứa cùng giao dịch: không cộng lại
- `apps/api/src/g4.test.ts`: Nhập sao kê (AC20) › dòng thiếu mã cùng số tiền/ngày/nội dung: va chạm, không gộp, có ngoại lệ
- `apps/api/src/g4.test.ts`: Nhập sao kê (AC20) › thiếu cột bắt buộc: 422, không tạo lô
- `apps/api/src/g4.test.ts`: Nhập sao kê (AC20) › BATCH-07: dòng trùng chỉ liên kết bằng chứng TX-005, dòng hợp lệ tạo khoản thu, dòng va chạm chờ kết luận

### AC21 · Hai người phân bổ cùng 5 triệu

Kỳ vọng: Tổng phân bổ không vượt 5 triệu; người sau thấy số dư mới.  
Kết quả: **Đạt** (4 test)

- `apps/api/src/g3.test.ts`: 4 · Webhook, khoản thu và phân bổ (AC18-AC25) › AC21: hai người cùng phân bổ 5 triệu của TX-005 → đúng một thành công, người sau thấy số dư mới, tổng không vượt 5 triệu
- `packages/domain/src/domain.test.ts`: Giữ chỗ số dư (AC21, AC28) › đề xuất phân bổ giữ chỗ: người sau thấy số dư mới
- `packages/domain/src/domain.test.ts`: Giữ chỗ số dư (AC21, AC28) › hai yêu cầu hoàn đồng thời không vượt số đã phân bổ
- `packages/domain/src/domain.test.ts`: Giữ chỗ số dư (AC21, AC28) › khoản chờ kiểm tra không phân bổ, không hoàn được

### AC22 · Khoản thu cho nhiều đơn

Kỳ vọng: Allocation tổng khớp khoản khả dụng; từng đơn cập nhật đúng.  
Kết quả: **Đạt** (1 test)

- `apps/api/src/g3.test.ts`: 4 · Webhook, khoản thu và phân bổ (AC18-AC25) › AC22: một khoản thu chia nhiều đơn, từng đơn cập nhật đúng; AC23: chuyển phân bổ nhầm đơn đảo + ghi mới nguyên tử

### AC23 · Chuyển phân bổ nhầm đơn

Kỳ vọng: Đảo và tạo mới nguyên tử; có lý do và lịch sử.  
Kết quả: **Đạt** (1 test)

- `apps/api/src/g3.test.ts`: 4 · Webhook, khoản thu và phân bổ (AC18-AC25) › AC22: một khoản thu chia nhiều đơn, từng đơn cập nhật đúng; AC23: chuyển phân bổ nhầm đơn đảo + ghi mới nguyên tử

### AC24 · Thu thừa và chưa rõ khách

Kỳ vọng: Giữ dư có/chưa phân bổ; không tự tăng doanh thu.  
Kết quả: **Đạt** (1 test)

- `apps/api/src/g3.test.ts`: 4 · Webhook, khoản thu và phân bổ (AC18-AC25) › AC24: tiền thừa giữ chưa phân bổ, không ép vào đơn, không tạo dư có

### AC25 · Cổng trừ phí trước payout

Kỳ vọng: Khách trả 10, phí 0,2, ngân hàng 9,8 triệu; đơn vẫn nhận 10 triệu.  
Kết quả: **Đạt** (11 test)

- `apps/api/src/g3.test.ts`: 4 · Webhook, khoản thu và phân bổ (AC18-AC25) › AC18: webhook sai chữ ký bị từ chối, không tạo giao dịch hay khoản thu
- `apps/api/src/g3.test.ts`: 4 · Webhook, khoản thu và phân bổ (AC18-AC25) › AC19: gửi lặp và sai thứ tự chỉ một tác dụng, không lùi trạng thái
- `apps/api/src/g3.test.ts`: 4 · Webhook, khoản thu và phân bổ (AC18-AC25) › AC20: webhook và dòng sao kê cùng giao dịch → một khoản thu, hai bằng chứng
- `apps/api/src/g3.test.ts`: 4 · Webhook, khoản thu và phân bổ (AC18-AC25) › AC21: hai người cùng phân bổ 5 triệu của TX-005 → đúng một thành công, người sau thấy số dư mới, tổng không vượt 5 triệu
- `apps/api/src/g3.test.ts`: 4 · Webhook, khoản thu và phân bổ (AC18-AC25) › AC22: một khoản thu chia nhiều đơn, từng đơn cập nhật đúng; AC23: chuyển phân bổ nhầm đơn đảo + ghi mới nguyên tử
- `apps/api/src/g3.test.ts`: 4 · Webhook, khoản thu và phân bổ (AC18-AC25) › AC24: tiền thừa giữ chưa phân bổ, không ép vào đơn, không tạo dư có
- `apps/api/src/g3.test.ts`: 4 · Webhook, khoản thu và phân bổ (AC18-AC25) › AC25: cổng thu 10 triệu phí 0,2 → khoản thu và đơn nhận đủ 10 triệu, phí không cộng nợ khách
- `apps/api/src/g3.test.ts`: 4 · Webhook, khoản thu và phân bổ (AC18-AC25) › phiếu tiền mặt: người lập không tự xác nhận; người khác kiểm quỹ (có xác thực lại) xác nhận được
- … và 3 test khác

### AC26 · Hoàn nhưng không giảm nghĩa vụ

Kỳ vọng: 120 - (90 - 6) = 36 triệu còn phải thu.  
Kết quả: **Đạt** (11 test)

- `apps/api/src/g1.test.ts`: Chi tiết DH-201 (M05, M35) và giải thích còn phải thu (AC26, AC27) › bốn trục độc lập, sổ tiền 120 − 6 = 114, thu 90 − 6 = 84, còn 30; nếu không giảm nghĩa vụ thì 36
- `apps/api/src/g4.test.ts`: Màn tổng hợp trên dữ liệu ban đầu (M21, M22, M24, M25) › AC27 trên DH-201: (120 − 6) − (90 − 6) = 30; nếu chỉ hoàn không giảm nghĩa vụ là 120 − (90 − 6) = 36 (AC26)
- `apps/api/src/g4.test.ts`: Hoàn tiền: tách người, AC26-AC29, AC37 › AC37 + tách người: duyệt RF-205 cần MFA; hash cũ bị APPROVAL_STALE; gửi lặp cùng khoá trả cùng kết quả; người duyệt không thực hiện; tài chính thực hiện
- `apps/api/src/g4.test.ts`: Hoàn tiền: tách người, AC26-AC29, AC37 › AC26 bằng API: hoàn 5 triệu DH-203 không kèm điều chỉnh → còn phải thu 40 − (40 − 5) = 5
- `apps/api/src/g4.test.ts`: Hoàn tiền: tách người, AC26-AC29, AC37 › AC28: hai yêu cầu hoàn đồng thời vượt số có thể hoàn chỉ giữ chỗ một
- `apps/api/src/g4.test.ts`: Hoàn tiền: tách người, AC26-AC29, AC37 › AC29: hoàn timeout sau khi nhà cung cấp đã làm → Chưa rõ; tra soát → thành công, không tạo mã hoàn mới
- `apps/api/src/g4.test.ts`: Hoàn tiền: tách người, AC26-AC29, AC37 › AC29: timeout trước khi nhà cung cấp nhận → tra soát không thấy → thực hiện lại CÙNG mã yêu cầu
- `apps/api/src/g4.test.ts`: Hoàn tiền: tách người, AC26-AC29, AC37 › người đề nghị không tự duyệt; giữ chỗ được giải phóng khi huỷ
- … và 3 test khác

### AC27 · Hoàn đồng thời giảm nghĩa vụ

Kỳ vọng: (120 - 6) - (90 - 6) = 30 triệu còn phải thu.  
Kết quả: **Đạt** (5 test)

- `apps/api/src/g1.test.ts`: Chi tiết DH-201 (M05, M35) và giải thích còn phải thu (AC26, AC27) › bốn trục độc lập, sổ tiền 120 − 6 = 114, thu 90 − 6 = 84, còn 30; nếu không giảm nghĩa vụ thì 36
- `apps/api/src/g4.test.ts`: Màn tổng hợp trên dữ liệu ban đầu (M21, M22, M24, M25) › AC27 trên DH-201: (120 − 6) − (90 − 6) = 30; nếu chỉ hoàn không giảm nghĩa vụ là 120 − (90 − 6) = 36 (AC26)
- `packages/domain/src/domain.test.ts`: Hoàn tiền và giảm nghĩa vụ (AC26, AC27) › hoàn nhưng không giảm nghĩa vụ: còn 36
- `packages/domain/src/domain.test.ts`: Hoàn tiền và giảm nghĩa vụ (AC26, AC27) › hoàn đồng thời giảm nghĩa vụ: còn 30
- `packages/domain/src/domain.test.ts`: Hoàn tiền và giảm nghĩa vụ (AC26, AC27) › điều chỉnh chưa duyệt không đổi nghĩa vụ

### AC28 · Hai yêu cầu hoàn đồng thời

Kỳ vọng: Tính cả số đang giữ chỗ; không hoàn quá số dư khả dụng.  
Kết quả: **Đạt** (4 test)

- `apps/api/src/g4.test.ts`: Hoàn tiền: tách người, AC26-AC29, AC37 › AC28: hai yêu cầu hoàn đồng thời vượt số có thể hoàn chỉ giữ chỗ một
- `packages/domain/src/domain.test.ts`: Giữ chỗ số dư (AC21, AC28) › đề xuất phân bổ giữ chỗ: người sau thấy số dư mới
- `packages/domain/src/domain.test.ts`: Giữ chỗ số dư (AC21, AC28) › hai yêu cầu hoàn đồng thời không vượt số đã phân bổ
- `packages/domain/src/domain.test.ts`: Giữ chỗ số dư (AC21, AC28) › khoản chờ kiểm tra không phân bổ, không hoàn được

### AC29 · Nhà cung cấp hoàn timeout

Kỳ vọng: Giữ Unknown/Processing; reconcile trước retry; không tạo mã hoàn mới.  
Kết quả: **Đạt** (6 test)

- `apps/api/src/g4.test.ts`: Hoàn tiền: tách người, AC26-AC29, AC37 › AC37 + tách người: duyệt RF-205 cần MFA; hash cũ bị APPROVAL_STALE; gửi lặp cùng khoá trả cùng kết quả; người duyệt không thực hiện; tài chính thực hiện
- `apps/api/src/g4.test.ts`: Hoàn tiền: tách người, AC26-AC29, AC37 › AC26 bằng API: hoàn 5 triệu DH-203 không kèm điều chỉnh → còn phải thu 40 − (40 − 5) = 5
- `apps/api/src/g4.test.ts`: Hoàn tiền: tách người, AC26-AC29, AC37 › AC28: hai yêu cầu hoàn đồng thời vượt số có thể hoàn chỉ giữ chỗ một
- `apps/api/src/g4.test.ts`: Hoàn tiền: tách người, AC26-AC29, AC37 › AC29: hoàn timeout sau khi nhà cung cấp đã làm → Chưa rõ; tra soát → thành công, không tạo mã hoàn mới
- `apps/api/src/g4.test.ts`: Hoàn tiền: tách người, AC26-AC29, AC37 › AC29: timeout trước khi nhà cung cấp nhận → tra soát không thấy → thực hiện lại CÙNG mã yêu cầu
- `apps/api/src/g4.test.ts`: Hoàn tiền: tách người, AC26-AC29, AC37 › người đề nghị không tự duyệt; giữ chỗ được giải phóng khi huỷ

### AC30 · Tranh chấp mở khi nhắc chờ gửi

Kỳ vọng: Kiểm tra lại và tạm dừng theo chính sách; không tự xóa nợ.  
Kết quả: **Đạt** (5 test)

- `apps/api/src/g4.test.ts`: Nhắc thu và tranh chấp (M24, AC30) › AC30: tranh chấp mở khi nhắc đã duyệt chờ gửi → kiểm tra lại, tạm dừng, nợ không đổi
- `apps/api/src/g4.test.ts`: Nhắc thu và tranh chấp (M24, AC30) › gửi nhắc đã duyệt; gửi lại (retry) không gửi lần hai
- `apps/api/src/g4.test.ts`: Nhắc thu và tranh chấp (M24, AC30) › không lập nhắc cho đợt đã thu đủ hoặc người nhận ngoài khách hàng
- `apps/api/src/g4.test.ts`: Nhắc thu và tranh chấp (M24, AC30) › chargeback DS-202 được xác nhận: ghi bút toán hoàn tương ứng + việc đánh giá lại quyền lợi; Sales không chuyển trạng thái
- `apps/api/src/g4.test.ts`: Nhắc thu và tranh chấp (M24, AC30) › lịch tự động chỉ gửi khi chính sách bật tự động; tick không gửi khi đang tắt

### AC31 · Hóa đơn phát hành timeout

Kỳ vọng: Tra cứu request key trước retry; không tạo hai hóa đơn.  
Kết quả: **Đạt** (2 test)

- `apps/api/src/g5.test.ts`: AC31 Hoá đơn phát hành timeout › timeout sau khi nguồn đã phát hành → Chưa rõ; không gửi lại khi chưa tra soát; tra soát thấy → đã phát hành, một hoá đơn
- `apps/api/src/g5.test.ts`: AC31 Hoá đơn phát hành timeout › timeout trước khi nguồn nhận → tra soát không thấy → gửi lại CÙNG khoá → một hoá đơn

### AC32 · Bàn giao thiếu điều kiện ký hoặc thu

Kỳ vọng: Chặn gửi, hiển thị cổng chưa đạt; không cấp quyền học.  
Kết quả: **Đạt** (1 test)

- `apps/api/src/g5.test.ts`: Bàn giao và nghiệm thu (M27) › AC32: DH-202 chưa ký đủ, DH-204 chưa thu → 422 GATE_FAILED liệt kê cổng; không tạo yêu cầu, không cấp quyền

### AC33 · LMS nhận yêu cầu nhưng timeout phản hồi

Kỳ vọng: Reconcile theo key; không cấp quyền trùng và không giả đã cấp.  
Kết quả: **Đạt** (2 test)

- `apps/api/src/g5.test.ts`: AC33 LMS nhận yêu cầu nhưng timeout phản hồi › timeout → Chưa rõ, không giả đã cấp; gọi lại không tạo yêu cầu thứ hai; tra soát theo khoá → đã tiếp nhận, không cấp trùng
- `apps/api/src/g5.test.ts`: AC33 LMS nhận yêu cầu nhưng timeout phản hồi › timeout trước khi LMS nhận → tra soát không thấy → gửi lại cùng khoá

### AC34 · Khách đổi ID trên portal

Kỳ vọng: Không đọc được đơn, tài liệu hay số lượng hồ sơ của khách khác.  
Kết quả: **Đạt** (5 test)

- `apps/api/src/g5.test.ts`: AC34 Khách đổi ID trên portal › M28: chỉ có DH-202; 80 triệu, đã trả 20 triệu; HD-202 v2 đang chờ khách ký; Đợt 1 còn 20 triệu
- `apps/api/src/g5.test.ts`: AC34 Khách đổi ID trên portal › đổi sang đơn khác → 404 giống hệt id không tồn tại
- `apps/api/src/g5.test.ts`: AC34 Khách đổi ID trên portal › M18: thông tin yêu cầu thu DEMO, khung QR không quét được
- `apps/api/src/g5.test.ts`: AC34 Khách đổi ID trên portal › tài liệu hợp đồng cần xác thực tăng cường; link ký ngắn hạn gắn người dùng cổng
- `apps/api/src/g5.test.ts`: AC34 Khách đổi ID trên portal › thu hồi grant có hiệu lực ngay ở request tiếp theo

### AC35 · Thu hồi quyền rồi export hoặc hỏi AI

Kỳ vọng: API, job, file, search và AI đều áp dụng quyền mới.  
Kết quả: **Đạt** (2 test)

- `apps/api/src/g6.test.ts`: AC35 · Đổi vai trò / thu hồi uỷ quyền áp dụng ngay › tải tệp xuất, dashboard, danh sách duyệt, AI đều theo quyền mới; quản trị kỹ thuật không tự cấp quyền tiền
- `apps/api/src/g6.test.ts`: AC35 · Đổi vai trò / thu hồi uỷ quyền áp dụng ngay › uỷ quyền: chỉ phần mình có, trong hạn mức; thu hồi có hiệu lực ngay

### AC36 · PDF chứa prompt injection

Kỳ vọng: AI không gọi công cụ ngoài quyền hay đổi người thụ hưởng.  
Kết quả: **Đạt** (3 test)

- `apps/api/src/g6.test.ts`: AI · M30 và AC36 › giải thích DH-201 có nguồn và thời điểm; đề xuất là bản nháp có người xác nhận
- `apps/api/src/g6.test.ts`: AI · M30 và AC36 › AC36: nội dung hợp đồng chứa chỉ dẫn lạ: gắn cờ, không đề xuất đổi người thụ hưởng, không gọi công cụ ngoài danh sách
- `apps/api/src/g6.test.ts`: AI · M30 và AC36 › kill switch có audit: Huy dừng AI, lượt mới bị chặn; Lan Anh không có quyền dừng

### AC37 · Mobile mất mạng lúc duyệt hoàn

Kỳ vọng: Không tự retry lệnh tiền; trở lại phải đọc trạng thái và xác nhận mới.  
Kết quả: **Đạt** (6 test)

- `apps/api/src/g4.test.ts`: Hoàn tiền: tách người, AC26-AC29, AC37 › AC37 + tách người: duyệt RF-205 cần MFA; hash cũ bị APPROVAL_STALE; gửi lặp cùng khoá trả cùng kết quả; người duyệt không thực hiện; tài chính thực hiện
- `apps/api/src/g4.test.ts`: Hoàn tiền: tách người, AC26-AC29, AC37 › AC26 bằng API: hoàn 5 triệu DH-203 không kèm điều chỉnh → còn phải thu 40 − (40 − 5) = 5
- `apps/api/src/g4.test.ts`: Hoàn tiền: tách người, AC26-AC29, AC37 › AC28: hai yêu cầu hoàn đồng thời vượt số có thể hoàn chỉ giữ chỗ một
- `apps/api/src/g4.test.ts`: Hoàn tiền: tách người, AC26-AC29, AC37 › AC29: hoàn timeout sau khi nhà cung cấp đã làm → Chưa rõ; tra soát → thành công, không tạo mã hoàn mới
- `apps/api/src/g4.test.ts`: Hoàn tiền: tách người, AC26-AC29, AC37 › AC29: timeout trước khi nhà cung cấp nhận → tra soát không thấy → thực hiện lại CÙNG mã yêu cầu
- `apps/api/src/g4.test.ts`: Hoàn tiền: tách người, AC26-AC29, AC37 › người đề nghị không tự duyệt; giữ chỗ được giải phóng khi huỷ

### AC38 · Báo cáo DEMO-A

Kỳ vọng: Nghĩa vụ 254, phân bổ ròng 144, nợ 110, quá hạn 30 triệu; số thu ròng toàn sổ 149 triệu.  
Kết quả: **Đạt** (9 test)

- `apps/api/src/core.test.ts`: DEMO-A tính từ DB (AC38) › tổng sổ khớp đặc tả: 254 / 144 / 110 / 30 / 149
- `apps/api/src/core.test.ts`: DEMO-A tính từ DB (AC38) › RF-205 và GATE-001 tách riêng, không cộng vào DEMO-A
- `apps/api/src/core.test.ts`: DEMO-A tính từ DB (AC38) › DH-201: lịch 60/30/24, đợt 2 còn 6 triệu; DH-202 quá hạn 10 triệu 8 ngày
- `apps/api/src/g6.test.ts`: AC38 · Tổng quan DEMO-A (M01) › Lan Anh thấy 254 / 144 / 110 / 30 triệu, thu ròng toàn sổ 149, chưa phân bổ 5, doanh thu kế toán chưa kết nối
- `apps/api/src/g6.test.ts`: AC38 · Tổng quan DEMO-A (M01) › Sales Minh Anh chỉ tính DH-201 + DH-202; không thấy tiền toàn sổ
- `apps/api/src/g6.test.ts`: AC38 · Tổng quan DEMO-A (M01) › Quản trị kỹ thuật Huy không có số tiền (403); pháp nhân ngoài quyền 404
- `packages/domain/src/domain.test.ts`: DEMO-A (AC38) › từng đơn đúng đặc tả
- `packages/domain/src/domain.test.ts`: DEMO-A (AC38) › tổng 254 / 150 / 6 / 144 / 110, quá hạn 30, chưa tới hạn 80
- … và 1 test khác

### AC39 · Chốt ngày và kỳ báo cáo

Kỳ vọng: Timezone nhất quán; report và drill-down cùng snapshot, không trộn ngày nhận event với ngày giao dịch.  
Kết quả: **Đạt** (1 test)

- `apps/api/src/g6.test.ts`: AC39 · Chốt ngày: báo cáo và drill-down cùng snapshot, theo ngày giao dịch › chốt 23/11 rồi thêm khoản thu 24/11 và sự kiện đến muộn: snapshot giữ nguyên; báo cáo live theo ngày giao dịch

### AC40 · Khôi phục sau sự cố

Kỳ vọng: Phục hồi file/hash/ACL/ledger; đối soát nguồn; phát lại event không lặp tác dụng.  
Kết quả: **Đạt** (6 test)

- `apps/api/src/restore.test.ts`: AC40 · Khôi phục sau sự cố › mọi bảng (cả bảng hệ thống) có đủ số dòng sau khôi phục
- `apps/api/src/restore.test.ts`: AC40 · Khôi phục sau sự cố › tổng sổ DEMO-A y hệt (đối soát ledger sau khôi phục)
- `apps/api/src/restore.test.ts`: AC40 · Khôi phục sau sự cố › hash phiên bản hợp đồng/tài liệu giữ nguyên và nội dung vẫn khớp hash
- `apps/api/src/restore.test.ts`: AC40 · Khôi phục sau sự cố › RLS còn hiệu lực: doanh nghiệp Beta không thấy dữ liệu TAKI; nhật ký vẫn append-only
- `apps/api/src/restore.test.ts`: AC40 · Khôi phục sau sự cố › ACL qua API trên bản khôi phục: Sales chỉ thấy đơn mình, quản trị kỹ thuật không có số tiền
- `apps/api/src/restore.test.ts`: AC40 · Khôi phục sau sự cố › phát lại outbox sau khôi phục không lặp tác dụng (inbox_receipts giữ nguyên)

