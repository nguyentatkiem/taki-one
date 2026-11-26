# Báo cáo nghiệm thu TAKI VIDEO AGENT

Ngày 23/11/2026. Đối chiếu đặc tả "Hệ thống điều hành video AI" 1.0 (16/11/2026, `docs/DAC-TA.txt`) và 24 ảnh mẫu (`docs/mau/`).

## Kết luận
Repo chạy được ở máy phát triển: 24 màn S01–S24, 187 endpoint `/api/v1`, worker có lease, 51 bảng dữ liệu, seed demo có nhãn. 14/14 ca nghiệm thu AT01–AT14 có test tự động và đạt; toàn bộ 130 test đạt. **Chưa phải bản production**: TikTok và Facebook chưa được xác minh kết nối nên chỉ đăng bằng gói thủ công; chưa có nhà cung cấp tạo ảnh và video AI thật; chưa đo tải ở staging.

## Ca nghiệm thu (mục 21)
| Mã | Yêu cầu | Test | Kết quả |
|---|---|---|---|
| AT01 | Nhập lại cùng đối thủ giữ một bản | `tests/g2/radar.test.ts` | Đạt, kể cả URL khác dạng, @handle |
| AT02 | Một snapshot thì B null có giải thích | `tests/g2/opportunities.test.ts`, `packages/domain/test/scoring.test.ts` | Đạt; ví dụ 10.000 → 16.000 trong 2 giờ = 3.000 view/giờ |
| AT03 | Run cũ giữ skill v1 khi v2 phát hành | `tests/g3/agents.test.ts` | Đạt; chuyển v2 có audit |
| AT04 | v1 đã duyệt chuyển sang v2 thì chặn đăng | `tests/g5/publications.test.ts`, `approvals.test.ts` | Đạt; đổi caption sau duyệt cũng vô hiệu |
| AT05 | Hai worker nhận một bản đăng | `tests/g5/publications.test.ts` | Đạt; 3 worker song song chỉ một lượt gửi |
| AT06 | Timeout sau khi gửi | `tests/g5/publications.test.ts` | Đạt; chuyển unknown, đối soát trước khi gửi lại |
| AT07 | Mất quyền kênh trước giờ đăng | `tests/g5/publications.test.ts` | Đạt; blocked, có thông báo, không gọi adapter |
| AT08 | Reserve vượt ngân sách | `tests/g3/agents.test.ts` | Đạt; không gọi nhà cung cấp, sổ chi phí không phát sinh |
| AT09 | Operator gọi API duyệt | `tests/g5/approvals.test.ts` | Đạt; 403, trạng thái không đổi |
| AT10 | Workspace A hỏi ID của B | `tests/g1/g1.test.ts` | Đạt; 404, không lộ dữ liệu, cả tìm kiếm |
| AT11 | Cảnh 3 lỗi, thử lại | `tests/g4/at11.test.ts` | Đạt; chỉ gọi lại cảnh 3 và phần phía sau |
| AT12 | Đổi múi giờ hiển thị lịch | `tests/g5/publications.test.ts`, `packages/domain/test/scoring.test.ts` | Đạt; UTC không đổi |
| AT13 | Thử nghiệm ít dữ liệu | `tests/g6/learning.test.ts` | Đạt; Inconclusive, skill không đổi |
| AT14 | Nhà cung cấp không có publish | `tests/g5/publications.test.ts` | Đạt; chỉ xuất gói, xác nhận URL tay mới thành đã xuất bản |

## Màn hình (mục 04)
Đã mở từng màn trên trình duyệt ở 1672x941 với dữ liệu demo, không có lỗi console mới; đo ở điện thoại 375px, cả 24 màn và các tab cài đặt không cuộn ngang.

| Mã | Đường dẫn | Mã | Đường dẫn |
|---|---|---|---|
| S01 Tổng quan | `/overview` | S13 Danh sách agent | `/agents` |
| S02 Thương hiệu | `/brands`, `/brands/:id` | S14 Thiết lập agent | `/agents/new`, `/agents/:id/setup` |
| S03 Chi tiết kênh | `/channels/:id` (7 tab) | S15 Chi tiết lần chạy | `/agents/runs/:runId` |
| S04 Radar đối thủ | `/radar` | S16 Bảng sản xuất | `/production` |
| S05 Khám phá | `/radar/discover` | S17 Hồ sơ video | `/production/videos/:id` (9 tab) |
| S06 Tham chiếu | `/radar/references/:id` | S18 Hàng đợi duyệt | `/approvals` |
| S07 Cơ hội viral | `/opportunities` | S19 Phòng duyệt | `/approvals/:id` |
| S08 Chi tiết cơ hội | `/opportunities/:id` | S20 Lịch đăng | `/calendar` (tuần, tháng, danh sách) |
| S09 Thư viện skill | `/skills` | S21 Phân tích | `/analytics` |
| S10 Soạn skill | `/skills/:id` (wizard 6 bước) | S22 Học cải tiến | `/learning`, `/learning/:id` |
| S11 Phong cách | `/styles` | S23 Kho tài nguyên | `/assets` |
| S12 Chỉnh phong cách | `/styles/:id` | S24 Cài đặt vận hành | `/settings` (7 tab) |

Thao tác thật đã thử trên giao diện: duyệt một phiên bản ở phòng duyệt (điện thoại) → database ghi phê duyệt, phiên bản approved, video chuyển giai đoạn, có audit.

## Cổng nghiệm thu theo lát cắt (mục 22)
| Lát cắt | Trạng thái |
|---|---|
| 1. Khung quản trị và dữ liệu | Xong: app shell, đăng nhập, workspace từ phiên, token giao diện, thương hiệu/kênh lưu thật, fixtures có nhãn |
| 2. Radar tới nhiệm vụ | Xong: AT01, AT02; truy nguyên cơ hội → task → video; adapter mock có hợp đồng |
| 3. Skill tới video | Xong: AT03, AT08, AT11; pipeline thật tại máy dựng MP4 1080x1920 có tiếng (ffmpeg + giọng macOS); tiến độ đúng sau reload |
| 4. Duyệt tới xuất bản | Xong phần trong hệ thống: AT04–AT07, AT09, AT12, AT14. Đăng production chưa bật: chưa có kết nối TikTok/Facebook đã xác minh và luồng thử được chủ hệ thống cho phép |
| 5. Đo lường và cải tiến | Xong: AT10, AT13; báo cáo ghi nguồn, tuổi video, bao phủ; adopt chỉ tạo bản nháp; rollback đổi phiên bản cho lần chạy sau |

## Definition of Done chung
| Mục | Trạng thái |
|---|---|
| Không lỗi blocker trong luồng chính | 130 test đạt; 24 màn mở được |
| Không secret trong trình duyệt và log | Cookie httpOnly; kết nối chỉ lưu `secret_ref`; `redact()` ở audit, log, output bước; logger che cookie, authorization |
| Migration chạy trên database sạch | Mỗi file test tạo database mới rồi migrate; dev đã `--reset` và seed lại |
| Restart worker không mất nhiệm vụ | `tests/core/worker.test.ts`: worker chết, lease hết hạn, worker khác làm đúng một lần |
| Thao tác lặp không gây đăng trùng | AT05, idempotency key duy nhất, khoá dòng |
| Hướng dẫn adapter, backup, restore, dừng khẩn | `docs/ADAPTERS.md`, `docs/VAN-HANH.md`; backup và restore đã chạy thử vào `tva_restore_check` |
| Chức năng demo hoặc thiếu capability công bố rõ | Nhãn Demo trên dữ liệu và kết nối mô phỏng; mục Giới hạn dưới đây |

## Giới hạn còn lại
1. **TikTok, Facebook chưa xác minh**: chưa có ứng dụng OAuth được duyệt. Adapter trả "chưa kết nối"; workspace thật chỉ đăng bằng gói thủ công (video, caption, thumbnail, checklist) rồi nhập URL. Đăng trực tiếp chỉ chạy qua kết nối mô phỏng ở workspace demo.
2. **Tạo ảnh, video AI cho cảnh**: chưa có nhà cung cấp thật; workspace thật dùng thẻ chữ dựng tại máy, demo dùng mock có nhãn.
3. **Sinh kịch bản bằng AI**: bật bằng `LLM_PROVIDER=claude_cli` (gói Claude trên máy). Chưa bật thì người viết kịch bản trong hồ sơ video, pipeline vẫn dựng được.
4. **Giọng đọc** là giọng tiếng Việt hệ thống macOS (Linh), không phải giọng thương hiệu.
5. **Rubric QA bằng AI** chưa chấm; kiểm tra máy (file, thời lượng, tỉ lệ, âm thanh, khung đen, trùng file) chạy thật; rubric để "chưa đánh giá" và chuyển chờ duyệt.
6. **Thu thập chỉ số đối thủ, chỉ số bài đăng**: chỉ qua mock ở demo; workspace thật nhập tay hoặc CSV.
7. **Lịch kích hoạt agent theo cron**: lưu cấu hình, chưa tự tạo lần chạy.
8. **Hiệu năng** (p95 dưới 2 giây với 10.000 video): chưa đo ở staging.
9. **Thành viên mới** nhận mật khẩu tạm hiển thị một lần cho chủ sở hữu, chưa có kênh gửi email.
10. **Hai quyền bổ sung** chưa có trong ma trận mục 19, đặt mặc định đề xuất: thay ngân sách (chủ sở hữu, quản lý), xử lý sự cố (chủ sở hữu, quản lý, vận hành).

## Ảnh mẫu lệch đặc tả (đã theo đặc tả)
- Một số ảnh mẫu dùng kênh YouTube; đặc tả chỉ có TikTok và Facebook: hệ thống chỉ có hai nền tảng này cho kênh sở hữu, YouTube chỉ có ở radar đối thủ.
- Số liệu trong ảnh mẫu (128 video, 2,4 triệu lượt xem...) là minh hoạ; hệ thống tính từ dữ liệu, thiếu thì "Chưa có dữ liệu".
- Khung chung theo S01: thanh trên trắng, thanh bên trắng, mục đang chọn xanh.
