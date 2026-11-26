# Quyết định kiến trúc TAKI CRM & SALES OS

Các quyết định đã chốt khi dựng bản 1.0 từ đặc tả "TAKI CRM và Sales OS 1.0" (23/11/2026). Mỗi mục ghi lý do và điều kiện xem xét lại.

## D1. Cùng stack với các mini app TAKI khác

Next.js 16 (web, cổng 3870) + Fastify 5 (API `/api/v1`, cổng 3871) + PostgreSQL (PGlite nhúng cho demo, Postgres thật cho pilot) trong một pnpm monorepo, giống TAKI WORKSPACE, TAKI PEOPLE OS, TAKI SEO AGENT OS, TAKI ADS AI OS. Lý do: anh Kiểm chốt cứng stack; tái dùng hạ tầng đã kiểm thử (phiên, RLS, hàng đợi trên Postgres, outbox, idempotency). Các endpoint `/api/v1/...` là hợp đồng nội bộ đề xuất (đặc tả mục 16), không phải API đang tồn tại ở hệ thống khác.

## D2. Một doanh nghiệp là một tenant, cách ly bằng RLS

Mọi bảng nghiệp vụ có `tenant_id`, RLS `ENABLE + FORCE`, ứng dụng chạy bằng role `taki_app` không phải owner. Chủ sở hữu nhiều công ty không mặc nhiên được hợp nhất khách hàng, số liệu hay quyền (đặc tả mục 2): người thuộc nhiều doanh nghiệp chọn không gian khi đăng nhập, mỗi phiên chỉ thấy một doanh nghiệp. Báo cáo tập đoàn cần quyền tổng hợp riêng (chưa làm).

## D3. Quyền = vai trò + phạm vi bản ghi, một nguồn duy nhất

Vai trò (sales, trưởng nhóm, GĐ kinh doanh, marketing, CSKH, tài chính, quản trị kỹ thuật) cho quyền thao tác; phạm vi bản ghi (own / team / tenant / shared_only / handoff / finance / none) quyết định đọc/sửa bản ghi nào. Toàn bộ API, đếm, tổng tiền, tìm kiếm, xuất dữ liệu và retrieval AI đọc qua `apps/api/src/lib/access.ts`. Ngoài phạm vi trả 404 (không lộ tồn tại). Chia sẻ bản ghi (record_shares) có lý do, hạn, thu hồi có hiệu lực ngay request tiếp theo (AC20). Quản trị kỹ thuật không tự có quyền nội dung khách hàng. Lý do: đặc tả mục 17, 20; MASTER_PROMPT "server-side RBAC và record ACL".

## D4. Một hồ sơ khách hàng, nguồn chuẩn cho từng loại dữ liệu

Customer là định danh thống nhất tham chiếu cá nhân (contact) hoặc tổ chức (account); AccountContact lưu quan hệ có vai trò và thời hạn. CRM sở hữu phân công khách và quyền bán hàng; nhân sự sở hữu danh tính (bản tham chiếu members + nghỉ phép đồng bộ); danh mục sở hữu sản phẩm/giá (CRM đọc, báo giá giữ snapshot); hệ thống đơn hàng sở hữu đơn; tài chính sở hữu tiền (CRM chỉ có bản đọc tính từ sổ sự kiện); LMS sở hữu quyền học. Workspace chỉ giữ tham chiếu bản ghi.

## D5. Tiền là decimal, báo giá có thứ tự giảm cố định

Tiền lưu `numeric(18,2)`, truyền qua API dạng chuỗi decimal, tính bằng Decimal (`@taki/domain/decimal`). Báo giá: trước giảm → giảm dòng → giảm toàn đơn (phân bổ về dòng, dư dồn dòng cuối) → giá sau giảm trước thuế → thuế từng dòng. Một dòng chưa cấu hình thuế thì tổng thanh toán để trống và chặn phát hành (không tự mặc định thuế suất). Phê duyệt gắn phiên bản + hash nội dung; sửa = phiên bản mới, duyệt cũ hết hiệu lực.

## D6. Idempotency, optimistic locking, transactional outbox

Mutation nhận `Idempotency-Key` (tenant + actor + route; cùng key khác payload → 409). Chuyển đổi lead, tạo đơn theo business key, gửi tin theo `client_msg_id`, webhook theo `event_id` đều chống lặp. Bản ghi có `version`; sửa đồng thời trả 409 kèm phiên bản mới nhất. Sự kiện domain ghi outbox cùng transaction, consumer idempotent (giao hàng ít nhất một lần, không hứa exactly-once).

## D7. Thanh toán là sổ sự kiện, không sửa tay

`payment_events` append-only với `event_id` duy nhất trong nguồn; `payment_snapshots` tính lại từ toàn bộ sổ theo `aggregate_version` (event trùng không cộng, event đến muộn không ghi đè, snapshot của nguồn chuẩn được ưu tiên, khoảng trống version đánh dấu chưa đầy đủ). Không có endpoint sửa tiền cho bất kỳ vai trò nào trong CRM. Thắng không đồng nghĩa đã thu.

## D8. SLA theo lịch làm việc của đội

Hạn nhận/liên hệ đầu tính bằng phút làm việc theo lịch đội (ngày làm, giờ làm, nghỉ trưa, ngày nghỉ, timezone IANA). Lead đến ngoài giờ bắt đầu ở khung kế tiếp. Các mốc assigned/accepted/first_attempt/first_connected lưu riêng. Thông số 15/30 phút là cấu hình minh hoạ.

## D9. AI tất định trong bản demo, có nguồn, không tự hành động

Gói `@taki/ai` là bộ quy tắc tất định (không gọi mạng). Mọi câu trả lời có record_id + thời điểm dữ liệu; thiếu nguồn nói "Chưa đủ dữ liệu". Retrieval lọc theo quyền người hỏi tại lúc chạy; nội dung khách là dữ liệu không tin cậy (gắn cờ chỉ dẫn độc). AI chỉ soạn nháp; gửi khách, đổi giá, duyệt, chốt thắng, sửa tiền, đổi chủ, cấp quyền không thực thi từ hội thoại. Mỗi lần chạy ghi `ai_runs` (phiên bản, nguồn, tool call, chi phí, người duyệt), có quota, nút Dừng, retry không lặp tác dụng. Provider thật là quyết định sau (cần chính sách gửi dữ liệu + bộ đánh giá).

## D10. Kết nối mô phỏng có nhãn, không giả đã tích hợp

Ads, tài chính, đơn hàng, nhân sự, form website, email là kết nối MÔ PHỎNG (gắn nhãn rõ); Workspace và Zalo OA "chưa kết nối"; LMS "đang đánh giá". Webhook dùng chữ ký HMAC + timestamp + chống replay theo hợp đồng nội bộ đề xuất. Trước khi nối hệ thống thật phải khảo sát API, quyền, quota, điều khoản (đặc tả mục 16, MASTER_PROMPT).

## D11. Màn điện thoại dùng chung đường dẫn

8 màn mobile (M33-M40) là bố cục <768px của cùng route với bản máy tính (cùng model, policy, validation). Thanh 5 mục: Hôm nay, Lead, Cơ hội, Hộp thư, Thêm.

## D12. Phát triển song song theo nhóm sở hữu file

40 màn chia 7 nhóm (G1-G7) theo `docs/DEV_GUIDE.md`; schema, quyền, khung, lõi nghiệp vụ, webhook, registry phê duyệt là phần dùng chung do người điều phối làm trước. Mỗi nhóm có route, fixtures, test và component riêng.
