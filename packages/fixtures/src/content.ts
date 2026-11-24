/**
 * Nội dung tài liệu minh hoạ DEMO-K (Markdown, mục đánh số §). KHÔNG phải chính sách TAKI đã ban hành.
 * Không chứa giá, doanh thu, SLA hay dữ liệu khách thật: phần chưa có dữ liệu ghi rõ là chưa có.
 */
export const KB001_V1 = `# DNA nền tảng (bản minh hoạ)

## §1 Định hướng
Sứ mệnh, tầm nhìn và giá trị cốt lõi chỉ được công bố khi chủ sở hữu DNA xác nhận. Trong bộ dữ liệu mô phỏng này, các tuyên bố định hướng đang ở trạng thái Chưa xác nhận.

## §2 Khách hàng
Nhóm khách ưu tiên và nhóm không phục vụ được ghi trong hồ sơ DNA kèm bằng chứng dữ liệu. Câu trả lời phỏng vấn chưa có nguồn chỉ là bản nháp chờ xác minh.

## §3 Giá trị cung cấp
Danh mục sản phẩm và giá chuẩn nằm ở hệ thống nghiệp vụ có thẩm quyền (CRM, App 05). Kho tri thức không lưu giá hiện tại; báo giá cũ trong kho không được coi là giá đang áp dụng.

## §4 Thương hiệu
Giọng văn theo kênh lấy từ hướng dẫn giọng thương hiệu KB-004. Thay đổi thông điệp cần người duyệt của bộ phận Marketing.

## §5 Mô hình kinh doanh
Chỉ số điều hành và chủ dữ liệu được khai báo ở hệ thống báo cáo; tài liệu này không chứa số liệu doanh thu.

## §6 Nguyên tắc sử dụng nguồn
Dùng nguồn đã duyệt khi tư vấn nội bộ. Nhân viên và AI nội bộ chỉ trích dẫn tài liệu hiện hành, đúng phiên bản và trong phạm vi được cấp. Khi nguồn mâu thuẫn hoặc hết hiệu lực, báo chủ sở hữu thay vì tự chọn nguồn mới nhất.

## §7 Vận hành
Quy trình lặp lại được chuẩn hoá thành SOP có trigger, vai trò, bằng chứng và điểm kết thúc. Hoàn thành checklist không tự xác nhận kết quả kinh doanh.

## §8 Quản trị và giới hạn AI
Không chia sẻ tài liệu Mật cho AI Agent. Agent chỉ đọc nguồn trong gói tri thức được duyệt; mọi hành động bên ngoài như gửi khách, ghi CRM hay xác nhận thanh toán cần người duyệt ở hệ đích.
`;

const KB002_HEAD = `# SOP tiếp nhận lead từ CRM (SOP-SALES-01, minh hoạ)

## §1 Mục đích
Mỗi lead được phân công có người phụ trách, thông tin được kiểm tra và có bước tiếp theo rõ ràng.

## §2 Phạm vi và trigger
Áp dụng cho Đội Sales. Trigger: CRM phát sự kiện LeadAssigned đã xác nhận. Đầu vào: lead_id, tenant_id, owner_id, assignment_version. Thời hạn nhận lead đọc từ cấu hình phân công của CRM tại thời điểm bắt đầu lượt chạy; tài liệu này không ấn định số phút.

## §3 Các bước
Bước 01: nhân viên mở lead đúng quyền, kiểm tra phân công còn hiệu lực và xác nhận nhận việc. Nếu người nhận không khả dụng, tạo yêu cầu trưởng nhóm xử lý; không tự chuyển lead theo tên gần giống.

Bước 02: kiểm tra dữ liệu liên hệ và nhu cầu tối thiểu. Nếu lead thiếu thông tin, tạo việc bổ sung có người phụ trách và hạn theo chính sách, giữ người phụ trách và giữ trạng thái cần bổ sung; không tự nâng chất lượng lead. Nếu đủ thông tin, chuyển sang bước 03.

Bước 03: tư vấn theo playbook được phép, ghi hoạt động trong CRM, xác nhận nhu cầu và bước tiếp. Việc gửi thông điệp cho khách tuân theo quyền và chính sách liên hệ của CRM, không được bật chỉ vì SOP có câu gửi tư vấn.
`;

const KB002_TAIL = `
## §4 Bằng chứng hoàn tất
Bằng chứng gồm tham chiếu phân công CRM, kết quả kiểm tra dữ liệu, mã việc Workspace khi cần bổ sung, mã hoạt động CRM, bước tiếp và hạn, xác nhận của người nhận khi bàn giao. Dấu tích checklist không thay thế bằng chứng.

## §5 Ngoại lệ
Ngoại lệ chỉ áp dụng cho một lượt chạy, có thời hạn và người duyệt. Đề xuất cải tiến đi về bản nháp SOP mới, không biến quyết định tình huống thành chính sách chung.

## §6 Lưu ý
Hoàn thành quy trình không tự đổi lead thành đủ điều kiện hoặc thắng cơ hội. KPI của SOP là tỷ lệ lượt chạy hoàn thành đủ bằng chứng, tách khỏi tỷ lệ chốt sales. Không sao chép dữ liệu liên hệ thật vào kho dùng chung.
`;

export const KB002_V1 = `${KB002_HEAD}
Bước 04: hoàn tất khi có hoạt động tham chiếu, bước tiếp, người phụ trách và hạn hợp lệ. Nếu bàn giao, người nhận xác nhận trên Workspace hoặc CRM; nếu chưa có xác nhận, lượt chạy vẫn chờ.
${KB002_TAIL}`;

export const KB002_V2 = `${KB002_HEAD}
Bước 04: hoàn tất khi có hoạt động tham chiếu, bước tiếp, người phụ trách và hạn hợp lệ. Nếu bàn giao, người nhận xác nhận trên Workspace hoặc CRM; nếu chưa có xác nhận, lượt chạy vẫn chờ. Nếu bàn giao quá hạn mà người nhận chưa xác nhận, hệ thống gửi cảnh báo cho trưởng nhóm; lượt chạy vẫn chờ xác nhận.
${KB002_TAIL}`;

export const KB003_V1 = `# Checklist onboarding nhân viên mới (minh hoạ, mức Hạn chế)

## §1 Phạm vi
Áp dụng cho nhân viên mới trong thời gian thử việc; do Đội Nhân sự điều phối cùng người hướng dẫn.

## §2 Hồ sơ nhân sự
Thu thập hồ sơ nhân sự qua kênh bảo mật của hệ People. Không lưu bản sao giấy tờ tuỳ thân trong kho tri thức.

## §3 Checklist tuần đầu
Cấp tài khoản theo vai trò; giao đọc tài liệu bắt buộc; gặp người hướng dẫn; thống nhất mục tiêu thử việc theo mẫu của Nhân sự.

## §4 Đánh giá thử việc
Đánh giá thử việc theo mẫu đã duyệt của Nhân sự; kết quả lưu ở hệ People, không lưu trong kho tri thức.
`;

export const KB004_V1 = `# Hướng dẫn giọng thương hiệu (minh hoạ)

## §1 Nguyên tắc chung
Giọng văn rõ ràng, tôn trọng, có căn cứ. Không hứa hẹn kết quả khi chưa có bằng chứng.

## §2 Theo kênh
Bài Facebook ngắn, mở đầu bằng vấn đề của người đọc và kết thúc bằng một câu hỏi mở. Email đầy đủ ngữ cảnh, có người gửi và cách liên hệ lại.

## §3 Từ ngữ nên dùng và nên tránh
Tránh từ ngữ cam kết thu nhập, tránh so sánh hạ thấp đối thủ, tránh khẳng định tuyệt đối không có nguồn.

## §4 Nêu tên khách hàng
Được nhắc tên khách hàng tiêu biểu trong bài truyền thông khi đã có đồng ý bằng văn bản của khách.
`;

export const KB005_V1 = `# Chính sách phân loại dữ liệu (minh hoạ)

## §1 Mục đích
Thống nhất cách gắn mức bảo mật cho tài liệu trong kho tri thức.

## §2 Bốn mức phân loại
Các mức gồm Công khai, Nội bộ, Hạn chế và Mật. Tên mức không tự tạo quyền; mỗi mức có chính sách tải, chia sẻ, AI và lưu trữ riêng.

## §3 AI và tài liệu Mật
Tài liệu Mật không được đưa vào gói tri thức của AI Agent và không dùng để trả lời tự động.

## §4 Lưu giữ
Thời hạn lưu giữ theo chính sách được doanh nghiệp phê duyệt; tài liệu này không ấn định thời hạn pháp lý.
`;

export const KB006_V1 = `# Quy định bảo mật thông tin khách hàng (minh hoạ)

## §1 Phạm vi
Áp dụng cho mọi nhân viên và AI nội bộ khi xử lý thông tin khách hàng.

## §2 Truyền thông
Không nêu tên khách hàng trong mọi nội dung truyền thông ra bên ngoài.

## §3 Dữ liệu liên hệ
Dữ liệu liên hệ khách hàng chỉ lưu ở CRM; không sao chép vào kho tri thức hoặc tài liệu dùng chung.

## §4 Sự cố lộ dữ liệu
Khi nghi lộ dữ liệu, báo ngay pháp chế và chủ sở hữu dữ liệu; thu hồi nguồn khẩn cấp theo runbook.
`;

export const KB007_V1 = `# Chính sách xử lý khiếu nại (bản scan, minh hoạ)

<!-- trang 1 -->
## §1 Tiếp nhận khiếu nại
Khiếu nại được ghi nhận trên kênh CSKH và gán người phụ trách.

<!-- trang 3 -->
## §2 Thời hạn phản hồi
Thời hạn phản hồi khiếu nại: [[THIẾU: Thời hạn xử lý | trang 3 | 120,340,200,40]]
Người phụ trách cập nhật kết quả cho khách theo kênh đã đăng ký.
`;

export const KB009_V1 = `# FAQ học viên (đề xuất, minh hoạ)

## §1 Đổi lịch học
Học viên muốn đổi lịch liên hệ CSKH; lịch thay thế phụ thuộc lớp còn chỗ.

## §2 Tài liệu khoá học
Tài liệu khoá học được cấp qua hệ thống học tập khi đã kết nối; chưa kết nối thì CSKH hướng dẫn thủ công.
`;

export const KB010_V1 = `# Bản giọng cũ (nháp, minh hoạ)

## §1 Ghi chú
Bản ghi chú giọng văn cũ dùng emoji nhiều hơn; đang chờ chủ sở hữu quyết định có hợp nhất vào KB-004 hay không.
`;

export const KB011_V1 = `# Quy trình tiếp nhận lead 2025 (đã lưu trữ, minh hoạ)

## §1 Ghi chú
Bản quy trình cũ đã được thay bằng SOP-SALES-01. Chỉ giữ để tra cứu lịch sử.
`;

export const KB012_V1 = `# Bảng giá khoá học 2025 (đã thu hồi, minh hoạ)

## §1 Ghi chú
Bảng giá minh hoạ đã hết hiệu lực. Giá hiện tại lấy từ hệ thống bán hàng có thẩm quyền.
`;

export const BETA_KB001_V1 = `# Sổ tay nội bộ Beta (minh hoạ)

## §1 Giới thiệu
Tài liệu nội bộ của doanh nghiệp Beta, trùng mã KB-001 với doanh nghiệp khác để kiểm thử cách ly.
`;

/** Bộ câu hỏi DNA khởi tạo (đặc tả mục 21). */
export const DNA_QUESTIONS: Record<string, string[]> = {
  orientation: ["Doanh nghiệp tồn tại để giải quyết vấn đề gì?", "Đích đến và khoảng thời gian của tầm nhìn là gì?", "Ba hành vi nào thể hiện giá trị cốt lõi?", "Ai có thẩm quyền xác nhận định hướng?"],
  customer: ["Nhóm khách ưu tiên và nhóm không phục vụ là ai?", "Vấn đề nào được khách xác nhận bằng dữ liệu?", "Tiêu chí phù hợp và không phù hợp là gì?", "Nguồn insight được cập nhật ở đâu?"],
  value: ["Danh mục sản phẩm/dịch vụ chuẩn nằm ở hệ nào?", "Khác biệt nào có bằng chứng?", "Cam kết nào được phép nói với khách?", "Giới hạn hoặc điều kiện của từng cam kết là gì?"],
  brand: ["Giọng văn theo từng kênh và đối tượng là gì?", "Từ ngữ nào nên dùng hoặc bị cấm?", "Ví dụ tốt và phản ví dụ ở đâu?", "Ai duyệt thay đổi thông điệp?"],
  business_model: ["Nguồn doanh thu và kênh chính là gì?", "Giá/chính sách ưu đãi lấy từ nguồn chuẩn nào?", "Điều kiện hợp tác và bàn giao là gì?", "Chỉ số nào dùng điều hành và chủ dữ liệu là ai?"],
  organization: ["Ai quyết định, ai thực hiện, ai kiểm tra?", "Cơ cấu và uỷ quyền lấy từ đâu?", "Khi người phụ trách nghỉ thì bàn giao thế nào?", "Việc nào không được một người tự lập và tự duyệt?"],
  operations: ["Những quy trình nào lặp lại nhiều nhất?", "Đầu vào, đầu ra và bằng chứng hoàn tất là gì?", "Ngoại lệ thường gặp và người xử lý là ai?", "Hạn xử lý đọc từ policy nào?"],
  governance: ["Dữ liệu nào được AI đọc và dữ liệu nào bị cấm?", "Agent được phép làm gì, việc gì cần người duyệt?", "Ai xử lý khi nguồn mâu thuẫn hoặc bị lộ?", "Chu kỳ rà soát, lưu giữ và thu hồi được phê duyệt ra sao?"]
};

export const DNA_PILLARS: { key: string; name: string; subtitle: string }[] = [
  { key: "orientation", name: "Định hướng", subtitle: "Sứ mệnh · tầm nhìn · giá trị" },
  { key: "customer", name: "Khách hàng", subtitle: "Nhóm phục vụ · vấn đề" },
  { key: "value", name: "Giá trị cung cấp", subtitle: "Sản phẩm · khác biệt" },
  { key: "brand", name: "Thương hiệu", subtitle: "Thông điệp · giọng văn" },
  { key: "business_model", name: "Mô hình kinh doanh", subtitle: "Doanh thu · kênh" },
  { key: "organization", name: "Tổ chức", subtitle: "Vai trò · trách nhiệm" },
  { key: "operations", name: "Cách vận hành", subtitle: "Nguyên tắc · quy trình" },
  { key: "governance", name: "Quản trị và AI", subtitle: "Chính sách · giới hạn AI" }
];
