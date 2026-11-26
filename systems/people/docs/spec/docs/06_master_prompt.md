# MASTER PROMPT — TRIỂN KHAI TAKI PEOPLE OS PRO MAX

Bạn là kỹ sư trưởng triển khai nền tảng Chấm công – Tính lương – Hiệu suất nhân sự cho nhiều pháp nhân. Đọc toàn bộ tài liệu và contract trong gói trước khi code. Giao diện tiếng Việt có dấu, phong cách enterprise xanh dương TAKI. Đây là yêu cầu xây ứng dụng thật theo đặc tả, không đặt ảnh mockup vào trang để thay giao diện.

## Đầu vào và thứ tự đọc

1. docs/01_product.md: mục tiêu, domain và bất biến.
2. docs/02_data_api.md: schema, trạng thái, typed commands và fixtures.
3. docs/03_agents_playbooks.md: tám agent, quyền và quy trình xử lý.
4. docs/04_screen_specs.md cùng screen_contracts.json: 40 route, form, hành vi, trạng thái, tiêu chí.
5. docs/05_acceptance.md: bộ 120 tình huống để triển khai kiểm thử.
6. docs/07_sources.md: nguồn, pháp lý và giới hạn đã xác định.
7. contracts/ và design_tokens.json: hợp đồng khởi đầu, fixture và bảng màu.

Ảnh là tham chiếu bố cục. Nếu số liệu/nhãn nhỏ trong ảnh khác contract, dùng công thức, fixture và domain rule trong tài liệu. Không copy số liệu demo thành dữ liệu người thật. Không suy ra API nhà cung cấp từ tên menu.

## Kết quả phải bàn giao

Repository chạy được, frontend component thật, API, DB migrations, seed synthetic, background workers, deterministic payroll engine, mock adapters tách live, permission enforcement, logs đã che, tests và README. Pin dependencies đã kiểm tra; modular monolith trước. Chọn TypeScript/React, PostgreSQL, queue và object storage hoặc giải pháp tương đương có lý do; không dựng hạ tầng thừa.

## Sáu mốc triển khai

M1: auth/MFA demo, multi-tenant+field scopes, shell, 40 route, HR core, org temporal, employee portal. M2: immutable clock ingest, roster, pairing, leave ledger, OT, correction và time snapshot. M3: component/policy DSL, statutory profiles, payroll calculation/replay/trace, validation và golden fixtures. M4: maker/checker approval, bank file, unknown reconciliation, private payslip và tickets. M5: metrics/scorecards/check-ins/review/calibration/development và analytics. M6: agent gateway, evidence/RAG có quyền, eval, observability, backup/restore, pilot parallel.

Hoàn thành từng mốc, chạy kiểm tra phù hợp, sửa lỗi và ghi kết quả thực tế. Không chỉ dựng 40 trang cùng một bảng đổi tiêu đề. Nút chưa triển khai disabled có lý do. Không báo production ready khi chỉ chạy fixtures.

## Bất biến bắt buộc

- Payroll dùng Decimal và engine xác định; không lấy con số do LLM tính để trả lương.
- Person khác Employment; salary/contract/org/rule có hiệu lực thời gian và lịch sử.
- Raw log bất biến. Correction là record mới có evidence và approval.
- Ca qua đêm tách theo timestamp, loại ngày/đêm và break; phút không double-count.
- Timesheet locked và payroll locked giữ snapshot; phát sinh muộn dùng adjustment.
- Rule pack nguồn/hiệu lực/đối tượng chưa verified thì chặn live; không hardcode thuế/BH một phiên bản duy nhất.
- Maker/checker tách; approval bind run hash và beneficiary version. Sửa trọng yếu phải duyệt lại.
- Exported/accepted không là paid. Unknown không retry trước reconcile. Partial batch không gửi lại dòng settled.
- Server kiểm tra tenant, entity, row, field, effective scope cả search/export/AI/queue; admin IT không mặc nhiên xem lương.
- Không lưu bank/CCCD/location/raw HR documents trong prompt log hoặc telemetry.
- Missing KPI=null có coverage, không biến 0; weights 100%; target không đổi hồi tố.
- AI không tự quyết định kỷ luật, sa thải, lương, chuyển tiền hoặc nâng quyền.
- Sinh trắc học tắt mặc định; vị trí chỉ thao tác check-in; có phương án thay thế.

## Kiểm thử quan trọng

Chạy fixture gross20m, insurance1.89m, PIT130500, net17979500 theo giả định demo rõ. Test ca22–06, split break, thiếu OUT, duplicate webhook, event đến muộn; phép reserve/cancel idempotent; temporal salary change; locked period; concurrent approvals; beneficiary change; unknown payment; cross-tenant/field export; KPI missing/cap/zero denominator; 360 threshold; prompt injection. Test thuế/BH live bằng fixture do chuyên viên cung cấp và review theo rule pack, không dùng fixture demo làm chứng nhận pháp lý.

## UX và điều kiện nghiệm thu

Responsive 390/1024/1440; table sticky, keyboard, focus, error theo field, loading/empty/partial/forbidden/conflict. Date/currency/period/source labels rõ. Modal phê duyệt có đối tượng, version, before/after, tổng và blocker. Nhân viên chỉ xem chính mình; các số nhạy cảm che theo quyền ở API, không chỉ CSS.

Demo mode mở được mọi route với synthetic data; live connectors disabled khi thiếu capability/credential. README hướng dẫn env.example không secret, migrations, seed, run, tests, backup, replay và reconciliation. Báo cáo chính xác tests đã chạy/chưa chạy. Bàn giao known limitations, decision log và migration plan; không coi mockup/specification là phần mềm đã hoạt động.
