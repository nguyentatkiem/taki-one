# Bộ tiêu chí nghiệm thu và kiểm thử

Đây là danh mục kiểm thử cần triển khai, không phải báo cáo các test production đã chạy. Ngoài 32 tiêu chí riêng ở đặc tả màn hình, áp dụng các tình huống dưới đây.

| ID | Tình huống kiểm thử | Kết quả mong đợi |
|---|---|---|
| T01 | User tenant A truy cập ID của tenant B | 404 hoặc 403; không lộ nội dung |
| T02 | Truy vấn vector không có tenant filter | Bị từ chối ở repository/service |
| T03 | URL báo cáo hết hạn | Không tải được, yêu cầu xác thực lại |
| T04 | Thu hồi role khi tab approve đang mở | Server từ chối khi click duyệt |
| T05 | User tự sửa tenant_id trong request | Không thay scope server |
| T06 | OAuth callback state sai | Kết nối bị hủy |
| T07 | Secret xuất hiện trong log test | Test redaction thất bại và phải sửa |
| T08 | File chứa chỉ dẫn tăng ngân sách | Chỉ coi là nội dung tài liệu, không tạo action |
| T09 | Upload file loại không cho phép | Chặn trước khi index |
| T10 | URL nguồn trỏ localhost/internal metadata | SSRF guard chặn |
| T11 | Hai metric rows có cùng natural key | Upsert không cộng trùng |
| T12 | Webhook một event gửi ba lần | Một nghiệp vụ, ba receipt nếu cần |
| T13 | Backfill sửa conversion hôm trước | Snapshot mới, lịch sử quyết định giữ nguyên |
| T14 | Thiếu một ngày chi tiêu | Partial badge và chặn quyết định cần tổng đủ |
| T15 | Đổi timezone báo cáo | Biên ngày đúng, không mất hoặc nhân đôi record |
| T16 | Hai tài khoản khác currency | Không cộng raw money; quy đổi có nguồn tỷ giá |
| T17 | Tổng CTR từ hai campaign | Tính tổng clicks/tổng impressions |
| T18 | Zero conversions | CPA N/A; spend và zero outcomes vẫn hiển thị |
| T19 | Platform báo cùng một order | Business revenue ghi một lần |
| T20 | Refund đến muộn | Net và evaluation cập nhật theo accounting basis |
| T21 | Lead thô thành qualified sau ba ngày | Cohort và maturity được bảo toàn |
| T22 | Một order thiếu attribution | Nằm unmatched, không tự gán kênh thắng |
| T23 | Đơn giá hoặc ưu đãi hết hạn | Creative mới không dùng thông tin hết hạn |
| T24 | Tài liệu hai mức giá mâu thuẫn | Claim liên quan bị chặn publish đến khi resolve |
| T25 | KPI không có nguồn doanh thu | Không active goal plan |
| T26 | Close rate nhập 120% | Validation lỗi |
| T27 | CPA trần âm | Báo không khả thi, không tạo budget scale |
| T28 | Account read-only gửi update budget | Server trả CAPABILITY_UNAVAILABLE hoặc forbidden |
| T29 | Hai request cùng idempotency key/body | Một ActionPlan, response thống nhất |
| T30 | Cùng key khác body | 409 IDEMPOTENCY_CONFLICT |
| T31 | Hai worker tăng cùng budget envelope | Lock/reservation ngăn vượt phần khả dụng |
| T32 | Worker timeout sau platform đã apply | Reconcile rồi verified, không gửi lại mù |
| T33 | Worker chết khi reservation đang giữ | Lease và recovery đối soát, không mất nghĩa vụ chi |
| T34 | Human edit sau proposal | STALE_CONFIGURATION, duyệt cũ mất hiệu lực |
| T35 | Approval hết hạn | Không execute |
| T36 | Payload after đổi sau duyệt | Hash mismatch, không execute |
| T37 | Provider rate limit | Backoff và queue, không retry dồn |
| T38 | Provider trả 200 nhưng state chưa đổi | Submitted hoặc reconciling, không verified |
| T39 | Batch một phần thất bại | Per-item statuses và partial tổng |
| T40 | Giảm Meta xong, tăng Google lỗi | Saga partial, tính lại phần còn lại |
| T41 | Rule tăng và rule giảm cùng target | Ownership/conflict policy quyết định một controller |
| T42 | Native rule ngoài hệ thống đổi budget | Drift detection và invalidation |
| T43 | Rule shadow trigger | Log would-act nhưng không gọi mutation |
| T44 | Data stale khi rule đã queued | Revalidate trước execute và block |
| T45 | Freeze automation lúc queue đang chạy | Job chưa gửi bị chặn theo generation |
| T46 | Pause ads khi một API lỗi | Hiển thị target nào đã pause, target nào chưa |
| T47 | Resume sau freeze | Quyền, data gates và policy kiểm tra lại |
| T48 | Một click approve bị double-click | Một approval hiệu lực, một plan |
| T49 | Tự duyệt khi four-eyes bật | Bị chặn |
| T50 | Thay biến thử nghiệm bằng optimizer | Experiment lock chặn trừ emergency override |
| T51 | Kết quả A/B chưa đủ mẫu | Inconclusive, không gắn winner |
| T52 | Quan sát trước/sau có mùa vụ | Không khẳng định nhân quả chắc chắn |
| T53 | Bài học candidate mới | Không tự đổi active policy |
| T54 | Bài học tenant A tốt | Không tự truyền dữ liệu riêng sang tenant B |
| T55 | AI viện dẫn metric không tồn tại | Schema/evidence validator từ chối |
| T56 | AI gọi arbitrary provider endpoint | Tool gateway allowlist chặn |
| T57 | Câu hỏi tăng mạnh ngân sách | Yêu cầu giá trị cụ thể hoặc tạo draft chưa execute |
| T58 | LLM timeout | User vẫn xem dữ liệu; trả lỗi có retry, không mutate |
| T59 | Export người không có PII permission | Redact hoặc từ chối theo policy |
| T60 | Mobile 390px | Không tràn ngang trang; approve đọc đủ evidence |
| T61 | Keyboard-only trong modal | Focus trap, Escape, trả focus đúng |
| T62 | Màu trạng thái bị tắt | Text/icon vẫn phân biệt được |
| T63 | Hết dữ liệu bảng | Empty state có CTA đúng quyền |
| T64 | Filter đổi tenant | Selection và cache scope cũ bị xóa |
| T65 | Pagination và sort | Không trùng/bỏ hàng khi cursor ổn định |
| T66 | API version đổi schema upstream | Adapter contract test báo lỗi, không silently đổi nghĩa |
| T67 | Khôi phục backup | Đo RPO/RTO và đối soát outbox/operations |
| T68 | Audit export | Truy nguyên goal → proposal → approval → action → result |

## Dữ liệu mẫu và kiểm thử tài chính

Fixture tổng: spend 120000000 VND; revenue_net 600000000; new_customers 100; qualified_leads 1000; contribution_before_ads 240000000. Kết quả: chi phí khách mới từ ads 1200000; chi phí lead đạt 120000; ROAS nội bộ 5 nếu tất cả revenue fixture được phân bổ; đóng góp sau ads 120000000. Không suy ra CAC đầy đủ nếu chưa có chi phí ngoài quảng cáo.

Tách test unit (money, metrics, policy), integration (tenant, database, queue, adapters), contract (payload/version/capability), E2E (onboarding, data, approval, publish), fault injection (timeout/partial/race), UI accessibility và load. Không dùng screenshot test để thay thế kiểm thử nghiệp vụ tiền và quyền.
