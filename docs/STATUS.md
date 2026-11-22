# Trạng thái TAKI ADS AI OS

Cập nhật: 23/11/2026. Phiên bản 0.1.0 (bản demo hoàn chỉnh trên dữ liệu minh hoạ).

## Đã chạy được

| Mốc đặc tả | Nội dung | Trạng thái |
|---|---|---|
| Mốc 1 | App shell, đăng nhập demo, đa doanh nghiệp, design system, 32 route, dữ liệu minh hoạ | Xong |
| Mốc 2 | Hợp đồng dữ liệu, schema + RLS, adapter đọc (demo), chất lượng dữ liệu | Xong ở chế độ demo; adapter thật chưa có |
| Mốc 3 | Tri thức, KPI, doanh thu, cảnh báo, đề xuất có nguồn | Xong |
| Mốc 4 | Phê duyệt, action gateway, giữ chỗ ngân sách, idempotency, đối soát, dừng khẩn cấp | Xong (demo adapter) |
| Mốc 5 | Quy tắc shadow/canary, tự động trong hạn mức | Xong (chạy thủ công/khi gọi, chưa có bộ lịch đánh giá định kỳ) |
| Mốc 6 | Điều phối danh mục (saga), xưởng nội dung, tạo chiến dịch, thử nghiệm, bài học, trợ lý AI | Xong (trợ lý chạy bộ quy tắc demo) |

32 màn hình S01 đến S32 đều có API thật, giao diện thật, đủ trạng thái loading / rỗng / lỗi có mã yêu cầu / không có quyền / dữ liệu cũ. Đã soát trên trình duyệt ở 1440px, 1280px và 390px: không màn nào tràn ngang.

## Kiểm thử đã chạy (23/11/2026)

- `pnpm test`: 13 file, 286 test đạt. Gồm công thức tiền và KPI theo fixture 04_NGHIEM_THU, RLS và cách ly tenant, gateway (timeout rồi đối soát, idempotency, tranh envelope, freeze, saga partial, rate limit), adapter, và test API theo tiêu chí riêng của 32 màn cùng phần lớn T01 đến T68.
- `tsc --noEmit`: 0 lỗi ở apps/api, apps/web và 8 package.
- `pnpm smoke`: 32 route web và 29 API chính trả 200.
- `pnpm build`: build production web thành công.
- Luồng thật trên giao diện: duyệt đề xuất Meta 2 triệu → 2,2 triệu/ngày, lệnh qua hàng đợi, worker gửi demo adapter, đối soát và hiện "Đã xác minh trên nền tảng".

Tình huống kiểm thử chưa tự động hoá: T60 đến T62 (đã kiểm tay 390px, focus trap, nhãn có chữ + icon; chưa có test E2E bằng trình duyệt), T66 (contract test API version cần adapter thật), T67 (diễn tập backup/restore).

## Giới hạn đã biết

- **Chưa có adapter nền tảng thật.** `LiveAdapterNotVerified` luôn từ chối. Cần xét duyệt ứng dụng, cấp quyền, tra tài liệu API hiện hành và contract test trước khi viết.
- **Trợ lý AI** là bộ quy tắc xác định, không gọi LLM thật.
- **Đánh giá quy tắc tự động** chạy khi người dùng bấm chạy thử/chạy; chưa có lịch đánh giá định kỳ trong worker.
- **Trích văn bản tài liệu** ở mức cơ bản; PDF ảnh quét chỉ nhận cảnh báo. Claim giá bắt bằng mẫu chữ đơn giản.
- **Tải tệp** tối đa khoảng 1 MB (body JSON 2 MB); production nên dùng object storage + upload trực tiếp có URL ký.
- **Kiểm SSRF** trên chuỗi URL, chưa kiểm phân giải DNS; hệ thống không tự tải URL nguồn.
- **Dự báo phân bổ** là ước tính tuyến tính ±15% từ chi phí khách mới hiện tại, ghi rõ không phải cam kết.
- **Tần suất (frequency)** luôn N/A vì dữ liệu minh hoạ không có reach.
- **Chưa có lead tháng 10** trong dữ liệu minh hoạ nên so sánh lead với kỳ trước là N/A.
- **Thời hạn phiên** cố định 12 giờ; dọn dữ liệu theo thời hạn lưu trữ chưa có job tự động.
- **Hàng đợi** dùng PostgreSQL (xem decisions.md D1).

## Cần chủ sản phẩm quyết định

1. **Quyền cấp vai trò cho người khác.** Hiện người quản trị chỉ cấp được vai trò có tập quyền nằm trong quyền của chính mình (đúng chữ "không tự nâng quyền" nhưng chặt): tài khoản CEO + quản trị chưa cấp được Marketing lead, Media buyer, Kiểm toán. Phương án: thêm quyền riêng `member.grant_any` cho quản trị doanh nghiệp, có ghi nhật ký.
2. **Quyền xuất dữ liệu cá nhân (`pii.export`)** hiện chỉ gán mặc định cho Sales manager.
3. Các giá trị cấu hình minh hoạ trong decisions.md D7 cần xác nhận trước khi dùng tiền thật.

## Bước tiếp theo đề xuất

1. Chốt 2 quyết định quyền ở trên.
2. Viết adapter đọc Meta trước (read_insights, read_entities) theo tài liệu chính thức, contract test, chạy song song demo.
3. Thêm test E2E trình duyệt cho luồng duyệt, dừng khẩn cấp, di động.
4. Thêm lịch đánh giá quy tắc định kỳ trong worker và job dọn dữ liệu theo thời hạn lưu trữ.
5. Gắn LLM thật cho trợ lý qua provider interface (không cấp token nền tảng cho LLM).
