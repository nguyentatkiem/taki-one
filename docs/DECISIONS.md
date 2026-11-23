# Quyết định kiến trúc TAKI WORKSPACE

Các quyết định đã chốt khi dựng bản 1.0 từ đặc tả. Mỗi mục ghi lý do và điều kiện xem xét lại.

## D1. Cùng stack với các sản phẩm TAKI khác

Next.js 16 (web, cổng 3850) + Fastify 5 (API `/api/v1`, cổng 3851) + PostgreSQL (PGlite nhúng cho demo, Postgres thật cho pilot) trong một pnpm monorepo, giống TAKI ADS AI OS, TAKI SEO AGENT OS, TAKI PEOPLE OS. Lý do: anh Kiểm chốt cứng stack; tái dùng hạ tầng đã kiểm thử (phiên, RLS, hàng đợi trên Postgres, outbox, idempotency).

## D2. Một doanh nghiệp là một tenant, cách ly bằng RLS

Mọi bảng nghiệp vụ có `tenant_id`, RLS `ENABLE + FORCE`, ứng dụng chạy bằng role `taki_app` không phải owner. Không gộp dữ liệu giữa các công ty cùng chủ sở hữu (đặc tả mục 1). Người thuộc nhiều doanh nghiệp chọn không gian khi đăng nhập; truy vấn membership luôn lọc thêm `tenant_id` (đã có lỗi phiên đọc nhầm membership doanh nghiệp khác khi chỉ dựa vào policy theo user, đã sửa).

## D3. Bản ghi chính + thẻ là cửa sổ nhìn vào bản ghi

Tin nhắn thẻ chỉ lưu `card_type`, `card_object_id`, `card_version`. Trạng thái và nút hành động do resolver của nhóm sở hữu tính ở server theo người xem (`lib/cards.ts`). Không lưu HTML/JS trong thẻ. Hành động gửi `expected_version`; lệch phiên bản → `CARD_STALE`/`APPROVAL_STALE`. Lý do: đặc tả mục 2 "mỗi việc có một bản ghi chính", mục 8.

## D4. Thời gian thực bằng SSE trong tiến trình

`/api/v1/stream` (Server-Sent Events) qua rewrite của Next; sự kiện chỉ mang id, client tải lại bản ghi qua API (quyền kiểm tra lại). Sự kiện chỉ phát sau khi response thành công (đã commit). Mất kết nối: EventSource tự nối lại, phát "resync" để trang đồng bộ theo cursor (`after_seq`). Giới hạn: nhiều tiến trình API cần LISTEN/NOTIFY hoặc hàng đợi sự kiện (xem KNOWN_LIMITATIONS).

## D5. Tin nhắn có seq theo hội thoại và client_msg_id

`seq` cấp bằng `UPDATE conversations SET last_seq = last_seq + 1 RETURNING` (khoá dòng). `UNIQUE (conversation_id, sender_member_id, client_msg_id)` chống trùng khi gửi lại. Trạng thái Đã nhận/Đã đọc tính từ con trỏ `last_delivered_seq`/`last_read_seq` do thiết bị người nhận gửi lên, không suy diễn.

## D6. Tệp tải từng phần, kiểm tra an toàn bắt buộc trước khi phát hành

Phần 5 MB, tiếp tục theo danh sách phần còn thiếu, xác minh SHA-256 khi ghép. Tệp ở `scanning` cho tới khi job quét xong; dịch vụ quét không hoạt động → giữ chờ, không phát hành. URL tải sống 5 phút và kiểm tra lại quyền ở cả lúc tạo lẫn lúc tải. Bản demo quét bằng quy tắc (đuôi thực thi, macro, mẫu EICAR); production thay bằng dịch vụ quét thật.

## D7. AI tất định trong bản demo, mọi lần gọi được ghi nhận

Gói `@taki/ai` là bộ quy tắc tất định (không gọi mạng) để tóm tắt, trích việc, trả lời từ tài liệu, lập biên bản. `withAiRun` ghi `ai_runs` (tác nhân, người uỷ quyền, phạm vi, đầu vào đã giảm dữ liệu, kết quả, thời gian, chi phí ước tính), kiểm tra nút Dừng và hạn mức tháng. Provider thật là quyết định sau (cần chính sách gửi dữ liệu và bộ đánh giá).

## D8. Mật khẩu demo dùng chung, MFA demo bằng mã cố định

Chỉ ở `APP_MODE=demo`: mọi tài khoản minh hoạ cùng một mật khẩu (hiển thị trên trang đăng nhập) và mã MFA cố định. Live bắt buộc SSO/MFA của nhà cung cấp đã xác minh; đăng nhập email không có ở live cho tới khi có chính sách mật khẩu và phục hồi gửi email thật.

## D9. Màn điện thoại dùng chung đường dẫn

8 màn mobile (M33-M40) là bố cục <768px của cùng route (shell đổi sang 5 mục dưới đáy, ngăn phải thành trang chi tiết). `/me` (M40) và `/me/performance` (M39) là route riêng vì là nhóm chức năng của mục Cá nhân trên điện thoại.

## D10. Phát triển song song theo nhóm sở hữu file

40 màn chia 7 nhóm (G1-G7) theo `docs/DEV_GUIDE.md`; schema, quyền, thẻ, tải tệp, realtime, AI và khung giao diện là phần dùng chung do người điều phối làm trước. Mỗi nhóm có route, fixtures, test và component riêng.
