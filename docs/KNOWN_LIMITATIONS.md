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
10. **Một số tác vụ 202 đang tính ngay trong request.** Nghiên cứu từ khoá/SERP, đo lab hiệu suất, chạy mẫu AI visibility, chạy lại attribution, đánh giá thí nghiệm và dựng báo cáo vẫn trả 202 + job theo hợp đồng API nhưng kết quả được tính tất định ngay (chỉ SQL và hàm thuần, không gọi mạng). Trước khi bật provider live phải chuyển sang worker (hàng đợi `report`, `evaluator`, `agent`) để HTTP không chờ upstream. Crawl, đồng bộ nguồn, agent run và xuất bản đã chạy bằng worker thật.
11. **Quyền vận hành dùng tạm quyền có sẵn.** Xác nhận cảnh báo, giao sự cố, phát lại dead letter dùng quyền `automation.freeze`; duyệt người nhận báo cáo dùng Owner hoặc `member.manage`. Nên tách quyền `operations.manage` riêng.
12. **Không vai trò nào có `pii.read` mặc định.** Mã khách/lead luôn bị che; cấp quyền này là quyết định của Owner theo chính sách dữ liệu.
13. **Quota minh hoạ cố định trong code**: URL Inspection 10 lần/ngày, IndexNow 200 URL/ngày, giới hạn link mỗi trang 3 (trần 5), WIP theo vai trò. Cần đưa vào policy cấu hình được.
14. **Chưa render JavaScript khi crawl**: so sánh HTML gốc/rendered và kiểm tra staging tự động đang khoá kèm lý do.
15. **Template ecommerce chỉ ghi quyết định canary/rollout**, việc triển khai template thật đi qua staging/PR của Developer.

## Kế hoạch pilot (đề xuất, cần người có quyền xác nhận)

1. Chọn 1 website, scope URL nhỏ, có staging.
2. Read-only baseline: cấp quyền GSC + GA4 (read), chạy contract test, đồng bộ 16 tháng nếu nguồn cho phép, so khớp số với giao diện gốc.
3. Crawl site đã xác minh với `LIVE_CRAWL_ENABLED=true`, giới hạn URL/byte/thời gian.
4. Draft: bật WordPress với quyền tạo bản nháp, chạy contract test (create draft, read, marker, update có kiểm revision).
5. Reviewed publish: bật quyền đăng cho changeset đã duyệt, canary 1-3 bài, xác minh `published_verified`.
6. Chỉ sau khi đủ 4 bước trên mới cân nhắc bounded autonomy cho loại thay đổi rủi ro thấp, có hạn mức và freeze.
7. Diễn tập sao lưu/khôi phục và đối soát trước khi mở rộng thêm website.
