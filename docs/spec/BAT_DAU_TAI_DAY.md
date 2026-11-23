# TAKI PEOPLE OS PRO MAX — Bộ đặc tả và thiết kế

## Mở xem

Giải nén toàn bộ file ZIP rồi mở XEM_40_GIAO_DIEN.html để xem lần lượt 40 màn hình. Bấm ảnh để mở PNG gốc. Album PDF có bookmark từng màn hình. DOC_DAC_TA.html đọc toàn bộ đặc tả offline.

## Đưa vào công cụ vibe coding

Nạp TAKI_PEOPLE_OS_DAC_TA.md, thư mục docs, design_tokens.json và screen_contracts.json. Dùng docs/06_master_prompt.md làm chỉ dẫn triển khai. Nạp ảnh trong ui theo từng module. Dựng component thật theo hành vi trong đặc tả, không dùng ảnh thay ứng dụng.

## Bộ bàn giao

- Đặc tả PDF 68 trang; Word có thể sửa; Markdown đầy đủ.
- 40 ảnh PNG gốc, PEOPLE_01 đến PEOPLE_40, ánh xạ S01–S40.
- Album PDF 40 trang và hai tài liệu HTML xem offline.
- 120 tình huống nghiệm thu, cùng tiêu chí riêng của 40 màn hình.
- 8 vai trò AI Agent, 12 playbook, feedback loop có kiểm soát.
- Mô hình dữ liệu, hiệu lực thời gian, máy trạng thái, quyền, API, công thức và fixture.
- OpenAPI thiết kế: 109 path / 123 operation; một số DTO còn đánh dấu requires-module-dto.
- JSON Schema đầu ra agent, design tokens, screen contracts và fixture kiểm chứng số học.
- Nguồn pháp lý chính thức và giới hạn cần xác minh trước triển khai thật.

## Phạm vi

Hồ sơ, cơ cấu tổ chức, hợp đồng, onboarding/offboarding; ca, log công, giải trình, phép và OT; bảng công, payroll, thuế/BH, thưởng/hoa hồng, duyệt lương, file chi trả, đối soát và phiếu lương; KPI/OKR, check-in, đánh giá 360, hiệu chỉnh, năng lực và phát triển; phân tích, AI và quản trị dữ liệu cá nhân.

## Trạng thái thực tế

Đây là bộ đặc tả và mockup, chưa phải phần mềm production. Chưa kết nối máy chấm công, CRM, thuế/BH hay ngân hàng; chưa xử lý lương hoặc chuyển tiền thật. Dữ liệu trên ảnh là minh họa. Công thức, fixture và domain rule trong tài liệu là nguồn chuẩn khi dựng ứng dụng. Các màn hình có thể minh họa các thời điểm/kịch bản khác nhau, không phải dữ liệu đồng bộ của một hệ thống đang chạy.

120 ca nghiệm thu là yêu cầu để đội phát triển kiểm thử, chưa phải test đã chạy trên ứng dụng. verify_fixtures.py đã kiểm tra số học của fixture demo; điều này không chứng nhận tuân thủ pháp lý. Rule pack live cần chuyên viên xác minh theo đối tượng, thời điểm và quy chế doanh nghiệp.

Ảnh gồm 40 màn hình nghiệp vụ chính. Auth/MFA, loading, empty, forbidden, conflict, các drawer/dialog và phiên bản responsive là yêu cầu trong đặc tả; không có ảnh riêng cho mọi trạng thái phụ. Thiết kế lấy cảm hứng từ phong cách Salesforce Lightning, không phải sản phẩm hoặc sự bảo trợ của Salesforce.
