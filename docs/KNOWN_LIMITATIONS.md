# Giới hạn đã biết và kế hoạch pilot

## Giới hạn đã biết (trung thực, cập nhật theo bản hiện tại)

1. **Nguồn dữ liệu live chưa kết nối.** GSC, GA4, CRM, SERP/keyword/backlink provider, CrUX, IndexNow, Bing chạy bằng adapter demo hoặc trả "chưa hỗ trợ". Capability để `unknown` cho tới khi chạy contract test với tài khoản được cấp quyền.
2. **WordPress live adapter chưa kiểm chứng.** Mã gọi REST (R07) có sẵn nhưng cần application password, meta `taki_marker` được đăng ký và contract test trên site staging trước khi bật.
3. **Agent dùng provider tất định.** Đầu ra có cấu trúc, được validate và lưu trace, nhưng không phải văn bản do LLM thật viết. Provider live cần Owner duyệt phạm vi dữ liệu gửi đi.
4. **Không có Redis, object storage là thư mục cục bộ.** Đủ cho pilot một máy; cần adapter S3 và (khi đo được nhu cầu) queue Redis trước khi mở rộng.
5. **SSO/MFA chưa tích hợp.** Đăng nhập email chỉ có ở chế độ demo; chế độ live từ chối đăng nhập email.
6. **Hiệu năng và availability chưa đo.** p95 dashboard < 2 giây, API read < 500 ms, 99,9%/tháng là mục tiêu thiết kế; chưa có số đo trên staging.
7. **Retrieval tri thức theo từ khoá.** Lọc quyền trước khi tìm đã có; chưa có semantic search.
8. **Crawl JS rendering chưa có.** Crawl HTTP + phân tích HTML; render budget được ghi nhận nhưng chưa có trình duyệt sandbox.
9. **Accessibility WCAG 2.2 AA là mục tiêu kiểm tra**, chưa có báo cáo audit đầy đủ bằng công cụ.

## Kế hoạch pilot (đề xuất, cần người có quyền xác nhận)

1. Chọn 1 website, scope URL nhỏ, có staging.
2. Read-only baseline: cấp quyền GSC + GA4 (read), chạy contract test, đồng bộ 16 tháng nếu nguồn cho phép, so khớp số với giao diện gốc.
3. Crawl site đã xác minh với `LIVE_CRAWL_ENABLED=true`, giới hạn URL/byte/thời gian.
4. Draft: bật WordPress với quyền tạo bản nháp, chạy contract test (create draft, read, marker, update có kiểm revision).
5. Reviewed publish: bật quyền đăng cho changeset đã duyệt, canary 1-3 bài, xác minh `published_verified`.
6. Chỉ sau khi đủ 4 bước trên mới cân nhắc bounded autonomy cho loại thay đổi rủi ro thấp, có hạn mức và freeze.
7. Diễn tập sao lưu/khôi phục và đối soát trước khi mở rộng thêm website.
