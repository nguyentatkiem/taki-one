# Giới hạn đã biết và việc chờ chốt (App 10)

Bản này là phần mềm chạy được với dữ liệu MÔ PHỎNG (DEMO-A). **Chưa production ready**: chưa có kết nối thật, chưa chạy shadow reconciliation, chưa có xác nhận nghiệp vụ và cấu hình tài chính (master prompt mục "TRÌNH TỰ THỰC HIỆN" bước 6).

## 1. Quyết định chờ chủ doanh nghiệp chốt (đặc tả mục 17)

Hệ thống KHÔNG tự điền; cấu hình thiếu → trạng thái "chưa sẵn sàng" cho đúng hành động.

| Hạng mục | Trạng thái trong bản demo | Ảnh hưởng |
|---|---|---|
| Tỷ lệ hoa hồng, cơ sở, trần | POL-01 v1 10% là VÍ DỤ (`demo_only`) | Thay bằng chính sách đã duyệt qua luồng gửi duyệt → owner duyệt + step-up → phát hành có ngày hiệu lực |
| Ưu tiên lead/coupon/click, 14 ngày / 30 ngày | Ví dụ trong rule_json | Như trên |
| Thời gian giữ (`hold_days`), điều kiện maturity | NULL | Dòng mới giữ ở "Đang giữ" kèm lý do "Thời gian giữ chưa được cấu hình" |
| Khấu trừ thuế, chứng từ, phí, ngưỡng chi | `payout_settings` NULL / false | Net "Chưa xác định", submit/dispatch bị chặn `PAYOUT_BLOCKED` (AC31) |
| Xử lý hoàn sau chi | `recoverables.treatment = pending_decision` | Chỉ ghi nhận nghĩa vụ phải thu hồi, không tự bù trừ/rút tiền |
| Ngưỡng cấp bậc, thưởng mốc | NULL ("Ngưỡng chưa cấu hình") | Không chốt cấp được; tỷ lệ theo cấp chỉ áp khi cấp đã chốt CÓ tỷ lệ |
| Cửa sổ phản hồi bảng kê, hạn phản hồi khiếu nại, thời gian chờ đổi tài khoản | Chưa cấu hình | Không coi im lặng là đồng ý; hiển thị "Chưa cấu hình" |
| Loại đối tác, sản phẩm, kênh được phép, khách mới/tái mua, thời hạn lưu dữ liệu, hạn mức duyệt | Mô phỏng theo bộ thiết kế | Cần chốt trước go-live |

## 2. Tích hợp (xem `docs/CONNECTORS.md`)

- CRM, App 05, App 06, Workspace, People/SSO: **Chưa kết nối**. Adapter mô phỏng trong app (`sandbox_external`); sự kiện nguồn được ký HMAC mô phỏng. Contract test với hệ thống thật chưa chạy.
- Tra trùng lead dùng bảng `crm_customers` mô phỏng; tiếp nhận lead bởi nhân viên là "ghi thay CRM (mô phỏng)".
- Gửi chi và tra cứu trạng thái App 05 chạy trong request (chưa đưa ra hàng đợi job); timeout → Unknown, tra cứu theo external_ref trước khi gửi lại.
- CRM `CustomerMerged` chưa có bộ xử lý (inbox ghi "chưa ánh xạ").
- Tài liệu ký thoả thuận ở App 05 chưa kết nối: chấp thuận trong cổng là bằng chứng mô phỏng (phiên, thời điểm, hash, phiên bản).
- Đối tác mới (từ lời mời/duyệt hồ sơ) chưa có tài khoản cổng vì People/SSO chưa kết nối, nên membership dừng ở "Chờ điều kiện" cho tới khi có tài khoản để tự chấp thuận.
- Link `.test`, QR và tracking là minh hoạ: chưa có tên miền link thật, chưa tạo ảnh QR (nút khoá kèm lý do). Đường dẫn công khai `/api/v1/r/:token` tra token qua từng doanh nghiệp; bản thật cần bảng tra token → tenant hoặc token ký.

## 3. AI

Engine tất định trong app, CHỈ ĐỌC, không gọi mô hình ngôn ngữ. Nhận diện câu hỏi theo mẫu (đơn, đối tác, bút toán, bảng kê, khiếu nại); ngoài mẫu → nói thiếu dữ liệu. Cổng đối tác có API `POST /api/v1/portal/ai/ask` nhưng chưa có màn riêng (40 màn thiết kế không có). Bộ đánh giá AI thật chưa chạy.

## 4. Chức năng còn thiếu so với đặc tả đầy đủ

- Quyết định xử lý khoản phải thu hồi (bù trừ kỳ sau, thu theo thoả thuận, miễn) và maker/checker cho quyết định đó.
- Export bảng kê bản che; xuất CSV danh sách đơn và lead (xuất đối tác đã có).
- Tạm dừng/kết thúc chương trình, chiến dịch, coupon qua API (đang có tạo, mở).
- Job tự chuyển membership sang "Đã chấm dứt" khi tới ngày lên lịch (blocker đã chặn hoạt động mới từ ngày đó).
- Route công khai để ứng viên gửi bổ sung hồ sơ (AP-001 từ trang công khai chỉ còn từ chối được).
- Bằng chứng giới thiệu là mã tham chiếu, chưa tải tệp; tệp hỗ trợ tối đa 1,4 MB (base64 trong JSON), quét mã độc là kiểm mẫu demo.
- Đổi người hưởng khi phần hoa hồng đang giữ cho lệnh chi bị chặn (409) cho tới khi xử lý xong lệnh chi.
- Bảng kê khiếu nại chỉ ghi phản hồi + trạng thái; hồ sơ khiếu nại đầy đủ tạo qua M40.
- Đồng thời thật trên PostgreSQL nhiều kết nối chưa chạy (PGlite tuần tự hoá); chốt chặn CHECK không âm ở DB vẫn áp dụng.

## 5. Vận hành

Chưa diễn tập khôi phục, chưa có giám sát/incident thật, chưa có MFA/OTP thật (mã demo 246810), chưa có secret manager (demo sinh khoá ngẫu nhiên vào `.data/`). Xem `docs/RUNBOOK.md`.
