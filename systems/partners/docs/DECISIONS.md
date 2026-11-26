# Quyết định thiết kế App 10

Các quyết định dưới đây là cách hiện thực đặc tả 1.0 (24/11/2026). Mục đánh dấu **[CHỜ CHỐT]** là cấu hình minh hoạ, chưa phải chính sách TAKI; hệ thống hiển thị "chưa cấu hình / chưa sẵn sàng" thay vì tự điền.

| Mã | Quyết định | Căn cứ |
|---|---|---|
| D01 | Giữ đúng stack đã chốt của bộ App TAKI (pnpm monorepo, Fastify 5 + PGlite/PostgreSQL + Next.js 16 + Tailwind 4, zod, vitest), cùng khung với App 05, App 06 | Master prompt "giữ kiến trúc và quy ước repo"; CLAUDE.md "chốt cứng tech stack" |
| D02 | Tiền lưu `bigint` đơn vị nhỏ nhất (VND = đồng) + `currency`; tỷ lệ là basis points; tính bằng `bigint` trong `packages/domain/src/commission.ts`; JSON trả chuỗi số nguyên. Không float ở bất kỳ tầng nào | Đặc tả mục 7; master prompt "Không dùng float" |
| D03 | Target lũy kế `round_half_up(max(0, min(E, C) − R) × bps / 10000)`; mỗi sự kiện chỉ ghi delta so với tổng đã ghi của dòng (line_balances.earned_net). Kiểm bằng cùng 12 ca của `reference_engine.py` + fixture | Đặc tả mục 7; AC19, AC20, AC24 |
| D04 | Sổ `commission_entries` append-only ở 3 lớp: runtime role bị REVOKE UPDATE/DELETE, CHECK loại–bucket, unique `(tenant, source_key)`. Số dư là projection `partner_balances`/`line_balances` do TRIGGER cập nhật trong cùng transaction, CHECK không âm là chốt chặn cuối cho reserve đồng thời | Đặc tả mục 8, 16; AC21, AC32, AC40 |
| D05 | Thứ tự đảo khi target giảm: Đang giữ → Khả dụng → (Đã giữ cho lệnh chi: KHÔNG đảo, mở ngoại lệ `reversal_on_reserved`, giữ reservation) → Đã chi: bút toán `Recover` vào bucket "Phải thu hồi" + bản ghi `recoverables` chờ quyết định | Đặc tả mục 8; AC25, AC26 |
| D06 | Bất biến: ròng = Đang giữ + Khả dụng + Đã giữ cho lệnh chi + Đã chi − Phải thu hồi. "Đã chi" trong sổ là hoa hồng gộp đã tất toán; tiền thực nhận lấy từ `payment_attempts.net_minor` | Đặc tả mục 10; master prompt "Paid ... không phải luôn bằng tiền thực nhận" |
| D07 | Hai loại phiên tách bằng cookie và cột `sessions.kind`: `taki_pos_sid` (nhân viên) và `taki_pos_psid` (đối tác, chỉ `/api/v1/portal/*`). Thành viên cổng là `members.kind = partner` gắn `partner_id`; ctx.partner lấy từ phiên, mọi route cổng lọc theo đó | Đặc tả mục 2, 13; AC02 |
| D08 | Sự kiện nguồn qua inbox `source_event_inbox` (unique event_id, so hash nội dung) + `source_aggregates` (version cuối theo đơn): đến sớm → `waiting_predecessor`, predecessor tới thì xử lý cả chuỗi; version cũ → bỏ qua có ghi nhận | Đặc tả mục 13; AC21, AC22 |
| D09 | Thiếu phân bổ thu theo dòng → `pending_data` + ngoại lệ `pending_allocation`; KHÔNG chia đều. Thuật toán phần dư lớn nhất (`allocateLargestRemainder`) chỉ dùng cho giảm giá cấp đơn khi nguồn yêu cầu, tie-break line_id | Đặc tả mục 7; AC23 |
| D10 | Attribution tính bằng `decideAttribution` thuần: ưu tiên theo `rule_json.attribution_priority` của policy đã ghim; đồng hạng khác đối tác → `pending_review`; UTM không là bằng chứng; click thiếu consent không hợp lệ. Quyết định lưu bất biến theo revision, lưu cả bằng chứng bị loại | Đặc tả mục 6; AC15–AC18 |
| D11 | Kỳ đối soát đã chốt: trigger DB từ chối bút toán ghi vào kỳ đó; `periodFor()` chuyển sang kỳ mở kế tiếp với `period_of_origin` | Đặc tả mục 8, 9; AC28 |
| D12 | Phê duyệt gắn `content_hash` + revision; `approval_policies` cấu hình vai trò duyệt, tách người lập, step-up; nội dung trọng yếu đổi → `markStale` | Đặc tả mục 2, 10; AC05, AC33, AC34 |
| D13 | Số tài khoản nhận tiền mã hoá AES-256-GCM (`lib/secure.ts`), UI chỉ đuôi 4 số, audit chỉ fingerprint; quyền đọc riêng `payout_profile.read_masked`, admin kỹ thuật không có | Đặc tả mục 10; AC03 |
| D14 | Kết nối CRM, App 05, App 06, Workspace, People/SSO là adapter MÔ PHỎNG (`sandbox_external`); trạng thái luôn "Chưa kết nối"; timeout → Unknown, tra cứu theo external_ref trước khi gửi lại | Đặc tả mục 13; AC35 |
| D15 | AI là engine tất định trong app, CHỈ ĐỌC, không gọi mô hình ngoài; ACL trước truy xuất; nội dung đối tác là dữ liệu không đáng tin | Đặc tả mục 12; AC38, AC39 |
| D16 | Đồng hồ demo neo 10:00 24/11/2026 giờ VN (= `as_of` DEMO-A) để mọi số hiển thị khớp bộ bàn giao | demo_fixture.json |
| D17 **[CHỜ CHỐT]** | POL-01 v1 10% (1000 bps), lead bảo vệ 14 ngày, click 30 ngày, một người hưởng mỗi dòng: VÍ DỤ thiết kế (`demo_only`) | policy_demo.json "chưa phải chính sách TAKI chính thức" |
| D18 **[CHỜ CHỐT]** | Thời gian giữ (`hold_days`), khấu trừ thuế, chứng từ, phí, ngưỡng chi, cách xử lý hoàn sau chi, ngưỡng cấp bậc: đang NULL → chặn gửi chi / giữ Holding / hiển thị "chưa cấu hình" | Đặc tả mục 17 "Không tự điền các quyết định còn thiếu" |
| D19 | DEMO-A: ngày giờ từng đơn, mã lead RF-xxx, đơn O-010 tranh chấp giữa P-004 và P-003, PB-000 (lô lịch sử tạo PAY-001), hồ sơ nhận tiền P-002 •••• 7310 là chi tiết mô phỏng bổ sung để dựng luồng; tổng số khớp đúng `demo_fixture.json.expected` | demo_fixture.json không có các chi tiết này |
