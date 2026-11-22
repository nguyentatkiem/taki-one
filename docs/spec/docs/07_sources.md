# NGUỒN THAM CHIẾU VÀ QUYẾT ĐỊNH TÍCH HỢP

Đối chiếu ngày 22/11/2026. Các khả năng cụ thể vẫn phải được kiểm tra lại theo phiên bản API và tài khoản triển khai. Đây là tài liệu thiết kế sản phẩm; các workflow, kiến trúc, score nội bộ và giới hạn tự động là đề xuất của dự án, không phải chứng nhận hay cam kết của công cụ tìm kiếm.

| Mã | Nguồn chính thức | Dùng để xác định |
|---|---|---|
| R01 | [Google AI features and your website](https://developers.google.com/search/docs/appearance/ai-features) | Nền tảng SEO và giới hạn khẳng định tối ưu AI Search |
| R02 | [Google spam policies](https://developers.google.com/search/docs/essentials/spam-policies) | Tránh scaled abuse, cloaking, link/content manipulation |
| R03 | [Search Analytics query](https://developers.google.com/webmaster-tools/v1/searchanalytics/query) và [data limits](https://developers.google.com/webmaster-tools/v1/how-tos/all-your-data) | Grain, grouping, pagination và giới hạn hàng dữ liệu |
| R04 | [URL Inspection API](https://developers.google.com/webmaster-tools/v1/urlInspection.index/inspect) | Trạng thái bản trong index; không phải live test |
| R05 | [GSC bulk export](https://support.google.com/webmasters/answer/12917675) | BigQuery setup, ngày bắt đầu và lịch sử |
| R06 | [GA4 Data API reports](https://developers.google.com/analytics/devguides/reporting/data/v1/basics) và [quotas](https://developers.google.com/analytics/devguides/reporting/data/v1/quotas) | Báo cáo, dimensions/metrics và quản lý quota |
| R07 | [WordPress REST Posts](https://developer.wordpress.org/rest-api/reference/posts/) | Core post fields, revisions/status và endpoint adapter |
| R08 | [PageSpeed Insights](https://developers.google.com/speed/docs/insights/v5/about) | Phân biệt field/lab, p75, cửa sổ và thiếu mẫu |
| R09 | [IndexNow documentation](https://www.indexnow.org/documentation) | Thông báo URL, response receipt không bảo đảm index |
| R10 | [Google: controls and insights for website owners](https://blog.google/products-and-platforms/products/search/new-controls-website-owners/) | Thông báo tính năng AI Search trong Search Console; không suy capability API |
| R11 | [Bing AI Performance](https://www.bing.com/webmasters/help/ai-performance-9f8e7d6c) | Citation reporting và phạm vi surface được hỗ trợ |
| R12 | [Robots introduction](https://developers.google.com/search/docs/crawling-indexing/robots/intro) | Crawl controls và phân biệt indexing |
| R13 | [Canonicalization](https://developers.google.com/search/docs/crawling-indexing/consolidate-duplicate-urls) | Tín hiệu canonical và xử lý URL trùng |
| R14 | [Structured data policies](https://developers.google.com/search/docs/appearance/structured-data/sd-policies) | Dữ kiện hiển thị, markup và eligibility |
| R15 | [Helpful content](https://developers.google.com/search/docs/fundamentals/creating-helpful-content) | Giá trị cho người đọc và tính tin cậy |
| R16 | [Google Indexing API](https://developers.google.com/search/apis/indexing-api/v3/using-api) | Phạm vi JobPosting/BroadcastEvent đủ điều kiện |
| R17 | [Localized versions](https://developers.google.com/search/docs/specialty/international/localized-versions) | Hreflang và quan hệ phiên bản ngôn ngữ |
| R18 | [Bing Webmaster Guidelines](https://www.bing.com/webmasters/help/webmaster-guidelines-30fba23a) | Khám phá, index, chất lượng và grounding |

## Xử lý khác biệt giữa tài liệu và tính năng đang triển khai

Trang hướng dẫn tổng quát và thông báo sản phẩm có thể khác thời điểm cập nhật. Với AI Search reporting, hệ thống lưu source_document_date, verified_at và capability_status theo tài khoản. Không hardcode “không bao giờ có dữ liệu AI riêng”, cũng không hardcode “mọi API đã có báo cáo AI”. Nếu chỉ có giao diện/export, hỗ trợ import có provenance trong khi chờ adapter API được kiểm chứng.

Provider SEO bên thứ ba không được chọn mặc định kèm chi phí. Người triển khai chọn theo license, coverage thị trường, quota và hợp đồng. Mock provider giúp demo; live provider chỉ bật sau cấu hình, health check và phạm vi được phép.
