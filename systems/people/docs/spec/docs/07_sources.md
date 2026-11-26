# NGUỒN THAM CHIẾU VÀ QUYẾT ĐỊNH TÍCH HỢP

Ngày đối chiếu:22/11/2026. Đây là nguồn nền phục vụ thiết kế, không phải danh mục pháp lý đầy đủ hoặc rule pack đã được chuyên viên phê duyệt. Cần rà văn bản sửa đổi, văn bản hướng dẫn và hiệu lực chuyển tiếp tại thời điểm triển khai. Các yêu cầu kiến trúc, UI và kiểm thử là đề xuất thiết kế của bộ tài liệu, không phải trích nguyên văn quy định.

| Mã | Nguồn chính thức | Phạm vi sử dụng |
|---|---|---|
| R01 | [Bộ luật Lao động, bản hợp nhất18/VBHN-VPQH2026](https://datafiles.chinhphu.vn/cpp/files/vbpq/2026/02/18-vbhn-vpqh.pdf) | Khung lao động, lương, công, nghỉ và xử lý kỷ luật; cần đối chiếu điều áp dụng |
| R02 | [Nghị định145/2020/NĐ-CP](https://chinhphu.vn/default.aspx?docid=201967&pageid=27160) | Hướng dẫn điều kiện lao động; công thức OT/đêm phải có profile đúng |
| R03 | [Cách tính TNCN từ lương, tiền công – Cổng Chính phủ](https://xaydungchinhsach.chinhphu.vn/cach-tinh-thue-thu-nhap-ca-nhan-tu-tien-luong-tien-cong-119260623094516526.htm) | Cấu trúc thu nhập tính thuế, biểu thuế và giảm trừ dùng cho fixture minh họa |
| R04 | [Luật109/2025/QH15](https://vanban.chinhphu.vn/?classid=1&docid=216495&pageid=27160&typegroupid=3) | Metadata Luật TNCN, hiệu lực ghi nhận01/07/2026; cần kiểm tra chuyển tiếp và bản hợp nhất |
| R05 | [Luật BHXH41/2024/QH15](https://vanban.chinhphu.vn/?classid=1&docid=211199&orggroupid=1&pageid=27160) | Metadata luật, hiệu lực01/07/2025; không suy ra mọi mức đóng từ trang metadata |
| R06 | [Nghị định293/2025/NĐ-CP](https://chinhphu.vn/?docid=215832&pageid=27160) | Lương tối thiểu hiệu lực01/01/2026; địa bàn phải mapping theo phụ lục hiện hành |
| R07 | [Luật bảo vệ dữ liệu cá nhân91/2025/QH15](https://vanban.chinhphu.vn/?classid=1&docid=214590&pageid=27160&typegroup=) | Metadata hiệu lực01/01/2026, cơ sở thiết kế privacy workflow |
| R08 | [Bảo vệ dữ liệu người lao động](https://xaydungchinhsach.chinhphu.vn/doanh-nghiep-phai-xoa-du-lieu-ca-nhan-nguoi-lao-dong-khi-cham-dut-hop-dong-119250728094419409.htm) | Thông báo biện pháp quản lý, lưu trữ và xử lý khi chấm dứt có ngoại lệ pháp lý/thỏa thuận |
| R09 | [Dữ liệu vị trí và sinh trắc học](https://xaydungchinhsach.chinhphu.vn/quy-dinh-bao-ve-du-lieu-ca-nhan-doi-voi-du-lieu-vi-tri-ca-nhan-du-lieu-sinh-trac-hoc-119250730155653784.htm) | Kiểm soát collection, quyền truy cập và lựa chọn theo dõi vị trí |
| R10 | [Căn cứ tính lương OT, trả lời chính sách18/11/2026](https://chinhsachonline.chinhphu.vn/can-cu-tinh-tien-luong-lam-them-gio-93751.htm) | Nhắc việc chọn cơ sở tính theo hình thức trả lương và quy định liên quan |

## Những gì chưa được coi là đã xác minh

Không cung cấp bộ tỷ lệ BHXH/BHYT/BHTN production hoàn chỉnh cho mọi loại nhân sự; cần xác nhận luật chuyên ngành và hướng dẫn còn hiệu lực, nền đóng/trần/sàn, trường hợp đặc thù và quy chế doanh nghiệp. Không đưa mức tối thiểu vào code như một hằng số theo tên tỉnh; cần địa bàn và ngày hiệu lực. Lịch nghỉ lễ là calendar version có nguồn, không hardcode số ngày nghỉ cố định hằng năm.

Metadata hiệu lực của một luật không đủ để chọn quy tắc khấu trừ cho mọi tháng/năm; tax-year, payment_date và điều khoản chuyển tiếp là dữ liệu độc lập. Fixture tiền lương chỉ dùng kiểm chứng số học theo giả định được nêu, không thay phép tính của chuyên viên với hồ sơ thật.

API ngân hàng, thuế, BH, máy chấm công, e-sign và CRM phụ thuộc nhà cung cấp và hợp đồng. Capability registry ghi read/import/export/submit/status/reconcile, auth, version, quota, owner và thời điểm test. Chưa verified thì dùng mock hoặc export draft. Không có kết nối thật, credential hay quyền chi trả được thiết lập bởi bộ bàn giao này.

## Danh sách hồ sơ cần cho pilot

Sơ đồ pháp nhân/địa điểm; bảng nhân viên đã tối thiểu hóa; hợp đồng và quy chế lương; lịch ca/break/phép; export chấm công mẫu; quy định thưởng và KPI; hồ sơ rule pack được chuyên viên xác nhận; schema ngân hàng và sao kê mẫu đã che; quy định phân quyền/retention; dữ liệu hai kỳ để parallel run; người ký nghiệm thu từng nghiệp vụ.
