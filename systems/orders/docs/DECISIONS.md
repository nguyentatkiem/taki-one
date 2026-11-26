# Quyết định kiến trúc (ADR rút gọn)

D01 · Stack. Monorepo pnpm cùng chuẩn các mini app TAKI đã bàn giao (TAKI WORKSPACE, CRM, PEOPLE OS): Fastify + Postgres (PGlite nhúng cho demo, `DATABASE_URL` cho Postgres thật) + Next.js 16 + Tailwind 4, TypeScript, vitest. Cổng web 3890, API 3891. Không thêm hạ tầng mới (không Redis, không message broker): hàng đợi job và outbox chạy trên Postgres (SKIP LOCKED + lease + fence).

D02 · Cách ly và quyền. RLS FORCE theo `tenant_id` ở mọi bảng nghiệp vụ (role `taki_app` không BYPASSRLS). Quyền bản ghi một nguồn `apps/api/src/lib/access.ts`: phạm vi theo vai trò (own < handoff < team < legal_entity, none cho quản trị kỹ thuật) giao với pháp nhân được giao. Ngoài phạm vi trả 404.

D03 · Tiền. Decimal ở mọi tầng (decimal.js 40 chữ số; DB numeric(18,2); API truyền chuỗi). VND làm tròn tới 1 đồng, HALF_UP.

D04 · Phân bổ giảm toàn đơn xuống dòng: phần dư lớn nhất (Hamilton), hoà thì dòng trước nhận trước. Chờ chủ quy trình duyệt trước production (AC05).

D05 · Sổ tiền. Phân bổ là sổ bút toán bất biến (allocate +, reverse −, refund −), không sửa số tiền; trạng thái thanh toán và số dư luôn TÍNH từ sổ (domain/ledger.ts), không lưu nhãn sửa tay. Khoản đề xuất phân bổ và hoàn đang xử lý GIỮ CHỖ số dư. Bất biến kiểm tra ở domain service (có khoá dòng khoản thu) và ở DB (constraint trigger hoãn tới commit).

D06 · Số đã thu theo đợt tính bằng thác nước FIFO (thu ròng phân bổ của đơn áp lên các đợt của lịch đang hiệu lực theo thứ tự hạn, đợt chưa có hạn sau cùng). Đổi lịch không cần ánh xạ lại bút toán nên không thể phân bổ cùng khoản tiền hai lần; lịch cũ giữ nguyên để báo cáo theo thời điểm, `mapping` ghi số đã thu tại lúc chuyển. installment_id trên bút toán là gợi ý truy vết.

D07 · Hoàn tiền và giảm nghĩa vụ là hai nghiệp vụ riêng. Hoàn gắn đơn tạo bút toán refund (giảm thu ròng của đơn); giảm nghĩa vụ là điều chỉnh đơn có duyệt. AC26 (còn 36) và AC27 (còn 30) đều tính được.

D08 · Dataset. Bản ghi có `dataset`: DEMO-A (dashboard), SCENARIO (RF-205, GATE-001; pháp nhân Đào tạo), LIVE. Màn tổng hợp mặc định DEMO-A và ghi rõ phạm vi; dữ liệu thật không bao giờ cộng với dữ liệu demo.

D09 · Kết nối bên ngoài: chỉ adapter MÔ PHỎNG trong app (bảng `sandbox_external`, chế độ timeout/lỗi để kiểm thử). Integrations giữ `not_connected`; không giả "đã kết nối". Chữ ký webhook mô phỏng HMAC-SHA256 "t=,v1=" chỉ cho sandbox; adapter thật theo tài liệu chính thức của nhà cung cấp được chọn.

D10 · Phê duyệt gắn `object_version` + `content_hash`; quyết định compare-and-swap; người đề nghị không tự duyệt (kể cả gọi API trực tiếp, có audit denied); chính sách theo loại + pháp nhân + khoảng tiền (min < số tiền ≤ max).

D11 · Mâu thuẫn trong bộ thiết kế (đã báo cáo, chưa tự chọn bên cho nghiệp vụ):
- M02/M12 ghi "Duyệt điều chỉnh DH-201 · chờ duyệt / AP-301 Giảm nghĩa vụ DH-201 6 triệu · Chờ duyệt", trong khi M05/M07 và DEMO-A (nghĩa vụ 114, tổng 254) coi điều chỉnh giảm 6 triệu ĐÃ duyệt. Bản dựng giữ số DEMO-A: AP-301 đã duyệt (lịch sử); việc "chờ duyệt" của DH-201 là đề xuất lịch thu v3 (AP-305: lùi đợt 3, tổng không đổi).
- M02 ghi "Bàn giao đơn DH-203 · Sẵn sàng" trong khi M27 ghi DH-203 "Đã tiếp nhận · OPS-203". Bản dựng theo M27; việc ở M02 là theo dõi bàn giao DH-203.
- M10 ghi đại diện Bình Minh "Cần xác minh thẩm quyền" trong khi M14 cho thấy HD-202 đã gửi ký. Bản dựng: người ký Bình Minh đã xác minh (giấy uỷ quyền minh hoạ); trường hợp "cần xác minh" minh hoạ ở HD-204 Đại Việt.
Cần chủ quy trình xác nhận các điểm trên.

D12 · Thuế suất 10% trên các sản phẩm minh hoạ là cấu hình MINH HOẠ để tổng DEMO-A khớp (120/80/40/20 triệu đã gồm thuế); sản phẩm Triển khai AI Agent để "chưa xác định" nhằm kiểm thử AC03. Kế toán phải xác nhận thuế suất, thời điểm lập hoá đơn trước dữ liệu thật.
