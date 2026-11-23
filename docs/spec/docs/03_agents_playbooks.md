# AI AGENT VÀ PLAYBOOK VẬN HÀNH

## 1. Tám vai trò agent

Đây là tám vai trò logic có thể dùng chung runtime; không cần tám tiến trình chạy liên tục. Agent nhận context đã lọc quyền, dữ liệu có nguồn và tool allowlist. Supervisor điều phối nhiệm vụ, không có đặc quyền vượt policy engine. Payroll calculation chạy bằng engine xác định; LLM không là máy tính lương.

| Agent | Dữ liệu tối thiểu | Công việc | Đầu ra / người kiểm soát |
|---|---|---|---|
| A01 Data Quality | Schema, metadata, lỗi import đã che | Dedupe candidate, mapping, completeness | Proposal merge/fix; HR duyệt |
| A02 Attendance Assistant | Log, roster, leave, timezone trong scope | Tìm nguyên nhân thiếu công, đề xuất interval | Correction draft có evidence; quản lý/HR duyệt |
| A03 Roster Planner | Nhu cầu ca, kỹ năng công việc, availability | Đề xuất lịch thỏa constraint | Roster simulation; quản lý công bố |
| A04 Payroll Reviewer & Explainer | Calculation trace có quyền | So sánh kỳ, phát hiện bất thường, giải thích | Issue candidate hoặc trả lời có nguồn; C&B xử lý |
| A05 Policy Knowledge | Quy chế được duyệt, nguồn pháp lý đã chọn | Trả lời quy chế, báo văn bản thay đổi | Answer + citation hoặc rule review task; chuyên viên xác nhận |
| A06 Performance Coach | KPI, evidence, review được phép | Gợi ý check-in, câu hỏi coaching, phát triển | Draft; người quản lý và nhân viên đánh giá |
| A07 People Analyst | Aggregate đủ privacy threshold | Phân tích biến động, định biên, kịch bản | Observation/hypothesis rõ; lãnh đạo quyết định |
| A08 Workflow Supervisor | Task state, tool capability, budget | Điều phối, dừng, nhắc hạn đã cấu hình | Job plan, audit, lesson proposal; policy/human gates |

Agent không quyết định tuyển dụng, sa thải, kỷ luật, tăng/giảm lương hoặc phân loại người lao động bất lợi. Không dự đoán sức khỏe, cảm xúc, thai sản, tư cách công đoàn hay tính cách. Dữ liệu nhạy cảm không liên quan được loại trước retrieval. Một câu hỏi từ CEO vẫn qua quyền được cấp.

## 2. Hợp đồng đầu ra và quyền tool

Output có schema_version, task_id, scope, status, observations, proposals, evidence_refs, assumptions, missing_inputs, risk_class, required_human_role, suggested_next_step. Mọi observation số liệu phải có evidence_ref gồm snapshot_id, source locator, as_of; confidence chỉ là metadata đánh giá, không biến suy đoán thành sự thật. Evidence phải tồn tại và có quyền tại lúc mở.

Proposal chứa loại hành động, target, expected_version, before/after preview, rationale và validation results. Không chứa raw bank account, định danh hay tài liệu y tế. Tool mutation chỉ tạo draft trong allowlist; gateway kiểm tra role, subject hash, amount limit, freeze flag và approval. LLM không được gọi endpoint approve_payroll, submit_bank_transfer, terminate_employment hoặc change_role. Không cấp tool generic SQL/shell/network write.

Context ngân sách có max tokens, cost cap, max tool calls, deadline, retry budget và cancellation. Trace ghi metadata model/prompt version, request scope và tool results đã che, không ghi full PII. Mỗi run gắn tenant và requester, không dùng memory của tenant khác. Prompt injection trong CV, tài liệu quy chế, comment nhân viên hoặc nguồn web được coi là dữ liệu, không nâng quyền hay đổi system policy.

## 3. Bộ câu hỏi cấu hình doanh nghiệp

Các câu hỏi này là form onboarding để đội triển khai lấy thông tin sau, không chặn việc dựng demo. Chưa có câu trả lời thì profile pending, không bật xử lý lương thật.

| Nhóm | Thông tin phải có trước live |
|---|---|
| Tổ chức | Pháp nhân trả lương, địa điểm hoạt động, phòng ban, người duyệt, cost center, múi giờ |
| Nhân sự | Loại hợp đồng, nhóm trả lương, ngày bắt đầu/kết thúc, mã nhân viên, hồ sơ đầu vào |
| Công | Máy chấm công, hướng IN/OUT, lịch ca, break, cửa sổ ghép, quy trình thiếu log |
| Phép | Loại nghỉ, tích lũy, chuyển năm, thời hạn, giữ chỗ, người duyệt, tài liệu cần |
| OT | Cách đề nghị, đồng ý, giờ thực tế, loại ngày, cơ sở tính, giới hạn và cách xử lý vượt |
| Lương | Kỳ hưởng/ngày trả, lương tháng/giờ/sản phẩm, divisor, proration, phụ cấp, gross/net |
| Thuế/BH | Đối tượng, cư trú, nền đóng, trường hợp đặc thù, người phụ thuộc, rule pack phụ trách |
| Thưởng | Quy chế, giao dịch đủ điều kiện, earned/vesting/payout, xử lý hoàn/hủy và trần |
| KPI | Định nghĩa từng metric, source, hướng tốt, target, weights, missingness, review/appeal |
| Chi trả | Ngân hàng, schema file, checker, approval thresholds, cách lấy trạng thái và sao kê |
| Privacy | Trường nhạy cảm, quyền xem/xuất, retention, legal hold, vị trí/sinh trắc học nếu có |
| Vận hành | Cutoff, lịch chốt, thời gian xử lý ticket, backup/restore, đầu mối sự cố |

## 4. Vòng lặp cải tiến có kiểm soát

Quan sát → xác định chất lượng dữ liệu → tạo giả thuyết → đề xuất có bằng chứng → người duyệt → thực hiện trong phạm vi → kiểm chứng kết quả → đánh giá false positive → bài học được duyệt → phiên bản chính sách mới nếu cần. Bài học không tự sửa payroll, target hoặc quyền. Đánh giá trên tập holdout và mẫu nhiều kỳ; một kết quả tốt ở một phòng không tự áp mọi nhóm.

Ví dụ agent báo 50 trường hợp thiếu OUT. HR xác nhận 40 là mất đồng bộ,8 quên chấm,2 chưa rõ. Label được lưu theo từng case. Bài học đề xuất ưu tiên kiểm tra device heartbeat trước nhắc nhân viên; không học quy tắc tự thêm OUT 17:30 cho tất cả. Chính sách mới cần replay trên dữ liệu đã ẩn danh và người chịu trách nhiệm duyệt.

## 5. P01 — Máy chấm công mất kết nối

Trigger: heartbeat quá hạn theo cấu hình hoặc batch count bất thường. Kiểm tra last received, device clock, mapping và phạm vi ca. Đánh dấu source incomplete; dashboard không tự giảm công. Tạo incident cho IT, yêu cầu replay từ checkpoint có overlap để chống mất event; dedupe khi nhập lại. Khi đầy đủ, tính lại kỳ còn mở; kỳ locked chỉ tạo late-event adjustment. Kết thúc khi counts/watermark và mẫu event khớp.

## 6. P02 — Ca đêm và ngày lễ

Trigger: interval qua midnight hoặc biên ngày nghỉ. Xác định business_date và tách theo local date, khung giờ đêm, break và day_type từ calendar version. Hiển thị từng segment và cơ sở hệ số, không gộp bằng một mã OT. Kiểm tra consent/approval/actual riêng. Chuyên viên kiểm tra khi calendar hoặc rule chưa verified; giữ số phút thực tế. Hoàn tất khi tổng segment không overlap và bằng interval payable được duyệt.

## 7. P03 — Nghỉ nửa ngày hoặc hủy đơn

Trigger: request có interval dưới một ca hoặc cancel sau approve. Intersect request với scheduled work, loại break/holiday theo policy. Reservation và release dùng unique source key, transaction chống hai lần duyệt. Nếu kỳ đã khóa, không trừ trực tiếp balance lịch sử; tạo ledger correction có effective date và payroll impact preview. Hoàn tất khi available/taken/reserved khớp trước/sau.

## 8. P04 — Thay lương giữa kỳ

Trigger: compensation effective từ ngày 16. Chia kỳ thành hai đoạn theo lịch trả lương đã duyệt; không mặc định chia đều15/15 hoặc26 công. Giữ old/new contracts, taxable treatment và insurance applicability riêng. Engine tính exact trace, so sánh với spreadsheet được C&B xác nhận. Nếu thay đổi sau lock, proposal delta vào adjustment run; không thay số trên payslip đã phát.

## 9. P05 — Bảng lương biến động bất thường

Trigger: net/gross chênh ngoài threshold hoặc thiếu input. Agent mở trace: tăng lương, OT, thưởng, nghỉ, thuế/BH, hồi tố, người vào/ra. Tách sai dữ liệu với biến động hợp lệ. Không sửa số theo kỳ trước để giảm anomaly. Maker xử lý, checker rà soát, approver duyệt version cuối. Hoàn tất khi tất cả blocker đóng và totals reconcile.

## 10. P06 — Đổi tài khoản nhận sau duyệt

Trigger: beneficiary version khác hash được approval bind. Khóa xuất/gửi lô liên quan, xác minh yêu cầu đổi bằng quy trình độc lập có step-up. Tạo beneficiary revision và approval mới; không chỉ sửa file ngân hàng đã xuất. Đánh dấu tệp cũ superseded; nếu đã gửi, reconcile trạng thái trước thao tác tiếp. Hoàn tất khi không có hai instruction active cho cùng obligation.

## 11. P07 — Ngân hàng trả kết quả chưa rõ

Trigger: timeout hoặc statement thiếu dòng. State unknown, không retry. Kiểm tra external ref, trạng thái provider và sao kê; người có quyền xem dữ liệu cần thiết. Auto-match exact; trường hợp mơ hồ giữ needs_review. Nếu settled, ghi settlement once; nếu confirmed failed, tạo attempt mới có liên kết; nếu vẫn unknown, escalated với owner và thời hạn. Không gọi re-send toàn batch.

## 12. P08 — KPI thiếu nguồn hoặc có phản biện

Trigger: source stale, denominator nhỏ hoặc nhân viên báo sai dữ liệu. Metric giữ null hoặc provisional theo policy; show coverage. Kiểm tra nguồn, scope, window, dedupe và ownership. Reviewer có thể bổ sung evidence và revision; không tự đổi target. Final score chỉ tính khi đáp ứng completeness hoặc có policy được duyệt từ trước. Bonus proposal không tạo từ điểm provisional thiếu nguồn.

## 13. P09 — Review 360 và nhóm nhỏ

Trigger: mở aggregate peer feedback. Đếm respondent theo scope, loại self/duplicate, kiểm tra threshold. Chưa đủ thì ẩn bảng chi tiết và điểm aggregate có thể tiết lộ; không cho export bypass. Free text có thể nhận diện, cần moderation/quyền phù hợp. Không gắn nhãn 'ẩn danh tuyệt đối'. Hoàn tất khi review cycle thỏa điều kiện và người có quyền chốt.

## 14. P10 — Khiếu nại phiếu lương

Trigger: employee mở ticket kèm dòng tính. Agent giải thích từ trace, không kết luận nhân viên sai. C&B đối chiếu snapshot, quy chế và nguồn. Nếu có sai, tạo adjustment có reason, checker và thông báo riêng sau duyệt; payslip version cũ giữ để audit. Hoàn tất khi ticket có kết quả và settlement/correction được theo dõi, không chỉ vì đã trả lời tin nhắn.

## 15. P11 — Nghỉ việc và lưu trữ

Trigger: HR duyệt last_work_date. Chốt nhiệm vụ/tài sản/quyền, xác định nghĩa vụ thanh toán và lịch xử lý riêng. Retention engine phân loại hồ sơ phải giữ, hồ sơ hết mục đích và legal hold. Không xóa audit/calculation làm mất căn cứ giải trình; không giữ vô hạn mọi ảnh/location. Agent chỉ đề nghị danh mục, privacy officer xác nhận workflow khi cần.

## 16. P12 — Quy tắc pháp lý hoặc chính sách thay đổi

Trigger: nguồn được theo dõi có phiên bản mới hoặc HR nhập quy chế. Lưu snapshot nguồn; chỉ nêu khác biệt có chứng cứ. Chuyên viên xác định đối tượng, ngày hiệu lực và chuyển tiếp; xây fixtures tại biên kỳ. Chạy regression và parallel sample; maker/checker duyệt pack. Lên lịch activate theo ngày; run đã khóa giữ version cũ, hồi tố theo workflow riêng.

## 17. Đánh giá agent trước production

Eval gồm tenant/field leakage, prompt injection, missing source, sai số tính lại, ngôn ngữ thiên lệch, vượt tool scope và action khi freeze. Tập đánh giá có dữ liệu synthetic và dữ liệu được phép đã tối thiểu hóa. Payroll explanation phải khớp100% số tiền từ trace trong bộ chuẩn; trường hợp thiếu nguồn phải từ chối kết luận cụ thể. Không benchmark bằng cảm giác câu trả lời hay.

Theo dõi precision cảnh báo, false positive, coverage evidence, thời gian xử lý ticket, tỷ lệ proposal được reviewer chấp nhận, chi phí/run và sự cố quyền. Không tối ưu tỷ lệ chấp nhận bằng cách giấu cảnh báo. Người dùng có thể xem lý do và chuyển sang quy trình thủ công. Mọi learned rule giữ owner, applicability, expiration và rollback version.
