# Đối chiếu 86 màn hình thiết kế → ứng dụng thật

Nguồn: `design/screen_manifest.csv` (bộ 86 ảnh trong `design/`). Mỗi ID màn hình được ánh xạ tới route, modal, panel hoặc trạng thái có thật trong `src/ui`. Ảnh chụp ứng dụng thật được tạo bằng `npm run test:e2e` (thư mục `test/e2e/shots`).

| ID | Tên | Tính năng | Ảnh thiết kế | Vị trí trong ứng dụng | Thành phần | Trạng thái |
|---|---|---|---|---|---|---|
| D01 | Bắt đầu sử dụng | F01 | [TAKI_ONE_NOTE_D01.png](../design/desktop/TAKI_ONE_NOTE_D01.png) | #/onboarding | Bước 0 "Bắt đầu" | Đạt |
| D02 | Tạo hoặc tham gia workspace | F01 F13 | [TAKI_ONE_NOTE_D02.png](../design/desktop/TAKI_ONE_NOTE_D02.png) | #/onboarding → Bắt đầu | Tạo workspace cá nhân/đội nhóm, mẫu/nhập/trống | Đạt (tham gia workspace bằng lời mời cần dịch vụ tài khoản) |
| D03 | Trang chủ | F01 | [TAKI_ONE_NOTE_D03.png](../design/desktop/TAKI_ONE_NOTE_D03.png) | #/home | Trang chủ: chụp nhanh, gần đây, ghim, đầu việc | Đạt |
| D04 | Không gian dự án | F01 F03 | [TAKI_ONE_NOTE_D04.png](../design/desktop/TAKI_ONE_NOTE_D04.png) | #/item/<project|space> | ProjectView | Đạt |
| D05 | Thư viện mẫu | F03 F06 | [TAKI_ONE_NOTE_D05.png](../design/desktop/TAKI_ONE_NOTE_D05.png) | #/templates | Thư viện mẫu trang + Freeform + mẫu riêng | Đạt |
| D06 | Inbox | F04 F09 | [TAKI_ONE_NOTE_D06.png](../design/desktop/TAKI_ONE_NOTE_D06.png) | #/inbox | Inbox: ghi nhanh text/link/ảnh/tệp/âm thanh, chuyển đích, → việc | Đạt |
| D07 | Menu lệnh nhanh | F01 F09 | [TAKI_ONE_NOTE_D07.png](../design/desktop/TAKI_ONE_NOTE_D07.png) | Ctrl/⌘+K | CommandPalette | Đạt |
| D08 | Tìm kiếm toàn workspace | F09 | [TAKI_ONE_NOTE_D08.png](../design/desktop/TAKI_ONE_NOTE_D08.png) | #/search?q= | Tìm kiếm + bộ lọc + skeleton + không kết quả | Đạt |
| D09 | Trình soạn thảo chính | F02 | [TAKI_ONE_NOTE_D09_EDITOR.png](../design/desktop/TAKI_ONE_NOTE_D09_EDITOR.png) | #/item/<page> | PageView/PageDoc | Đạt |
| D10 | Lệnh / và định dạng khối | F02 | [TAKI_ONE_NOTE_D10.png](../design/desktop/TAKI_ONE_NOTE_D10.png) | gõ "/" trong khối | Slash menu + Markdown nhanh | Đạt (gồm định dạng trong dòng Ctrl+B/I/E/K) |
| D11 | Mở hai tài liệu cạnh nhau | F01 F02 | [TAKI_ONE_NOTE_D11.png](../design/desktop/TAKI_ONE_NOTE_D11.png) | #/item/<page>?split=<id> | Mở cạnh nhau | Đạt |
| D12 | Chèn tài liệu hoặc khối sống | F02 F03 | [TAKI_ONE_NOTE_D12.png](../design/desktop/TAKI_ONE_NOTE_D12.png) | / → Nhúng, Khối đồng bộ, thẻ việc sống | EmbedBlock, synced, RefBlock | Đạt |
| D13 | Bình luận theo đoạn | F02 F11 | [TAKI_ONE_NOTE_D13.png](../design/desktop/TAKI_ONE_NOTE_D13.png) | Trang → Bình luận | CommentsPanel: theo đoạn, thread, mention, đề xuất, mất mốc | Đạt |
| D14 | Lịch sử phiên bản | F02 F14 | [TAKI_ONE_NOTE_D14.png](../design/desktop/TAKI_ONE_NOTE_D14.png) | Trang → Lịch sử | HistoryPanel: phiên bản, diff, phục hồi tạo bản mới | Đạt |
| D15 | Wiki và backlink | F03 F09 | [TAKI_ONE_NOTE_D15.png](../design/desktop/TAKI_ONE_NOTE_D15.png) | Trang → Backlink | LinksPanel: wiki [[ ]], backlink, trang tương tự, thẻ, hạn rà soát | Đạt |
| D16 | Trình xem tệp | F05 | [TAKI_ONE_NOTE_D16.png](../design/desktop/TAKI_ONE_NOTE_D16.png) | #/files → chọn tệp | Trình xem tệp, PDF/audio/video nhúng, phiên bản tệp | Đạt |
| D17 | Lớp phủ chọn vùng | F04 | [TAKI_ONE_NOTE_D17_CAPTURE.png](../design/desktop/TAKI_ONE_NOTE_D17_CAPTURE.png) | Nút Chụp / Ctrl+Shift+4 | CaptureOverlay chọn vùng/cửa sổ/toàn màn hình/hẹn giờ | Đạt (web: getDisplayMedia; desktop: phím toàn cục + chụp qua hệ điều hành) |
| D18 | Cài đặt chụp và quyền | F04 F17 | [TAKI_ONE_NOTE_D18.png](../design/desktop/TAKI_ONE_NOTE_D18.png) | #/settings | Cài đặt phím tắt chụp + báo xung đột + ma trận quyền | Đạt |
| D19 | Xem trước chuỗi ảnh | F04 | [TAKI_ONE_NOTE_D19.png](../design/desktop/TAKI_ONE_NOTE_D19.png) | #/capture | CapturePreview: chuỗi ảnh, đổi thứ tự, chụp thêm/lại | Đạt |
| D20 | Trình chú thích ảnh | F05 | [TAKI_ONE_NOTE_D20_ANNOTATION.png](../design/desktop/TAKI_ONE_NOTE_D20_ANNOTATION.png) | Ảnh → Chú thích | AnnotateModal: crop, xoay, mũi tên, số bước, khung, highlight, bút, chữ, làm mờ, che đặc, undo/redo | Đạt |
| D21 | Chọn vị trí chèn | F04 | [TAKI_ONE_NOTE_D21.png](../design/desktop/TAKI_ONE_NOTE_D21.png) | #/capture → Đổi vị trí chèn | TargetPicker | Đạt |
| D22 | OCR văn bản | F05 | [TAKI_ONE_NOTE_D22.png](../design/desktop/TAKI_ONE_NOTE_D22.png) | Ảnh → OCR | OcrPanel: hàng đợi, sửa, copy, tạo khối, thử lại | Đạt (tesseract.js vie+eng, offline) |
| D23 | Kho tệp workspace | F05 F18 | [TAKI_ONE_NOTE_D23.png](../design/desktop/TAKI_ONE_NOTE_D23.png) | #/files | Kho tệp workspace | Đạt |
| D24 | Phê duyệt ảnh đã che | F05 F14 | [TAKI_ONE_NOTE_D24.png](../design/desktop/TAKI_ONE_NOTE_D24.png) | Chú thích → Xuất bản đã che | createRedactedExport | Đạt (bước "phê duyệt" ảnh che dùng chung luồng duyệt tài liệu) |
| D25 | Bảng Freeform chính | F06 | [TAKI_ONE_NOTE_D25_FREEFORM.png](../design/desktop/TAKI_ONE_NOTE_D25_FREEFORM.png) | #/item/<board> | BoardView | Đạt |
| D26 | Bút, hình và căn chỉnh | F06 | [TAKI_ONE_NOTE_D26.png](../design/desktop/TAKI_ONE_NOTE_D26.png) | Freeform: công cụ Bút/Hình + chọn nhiều | Bút áp lực, hình, căn/phân bố | Đạt |
| D27 | Tổ chức frame và đường nối | F06 | [TAKI_ONE_NOTE_D27.png](../design/desktop/TAKI_ONE_NOTE_D27.png) | Freeform: Frame + Đường nối | Frame, connector có nhãn/neo, menu Khung | Đạt |
| D28 | Workshop và bình chọn | F06 F11 | [TAKI_ONE_NOTE_D28.png](../design/desktop/TAKI_ONE_NOTE_D28.png) | Freeform → Bình chọn | Bình chọn, bình luận gắn đối tượng/tọa độ | Đạt |
| D29 | Trình chiếu từng frame | F06 | [TAKI_ONE_NOTE_D29.png](../design/desktop/TAKI_ONE_NOTE_D29.png) | Freeform → Trình chiếu | Trình chiếu từng frame + timer | Đạt (gồm theo dõi người trình bày giữa thiết bị) |
| D30 | Thẻ sống và chuyển thành việc | F06 F10 | [TAKI_ONE_NOTE_D30.png](../design/desktop/TAKI_ONE_NOTE_D30.png) | Freeform: sticky → việc, thẻ sống | stickyToTask, ref card | Đạt |
| D31 | Mind Map chính | F07 | [TAKI_ONE_NOTE_D31_MIND_MAP.png](../design/desktop/TAKI_ONE_NOTE_D31_MIND_MAP.png) | #/item/<map> | MapView | Đạt |
| D32 | Chỉnh outline song song | F07 | [TAKI_ONE_NOTE_D32.png](../design/desktop/TAKI_ONE_NOTE_D32.png) | Mind Map → Outline | OutlinePanel cùng một cây | Đạt |
| D33 | Thuộc tính node | F07 | [TAKI_ONE_NOTE_D33.png](../design/desktop/TAKI_ONE_NOTE_D33.png) | Mind Map → chọn node | NodeInspector: màu, ưu tiên, tiến độ, thẻ, tham chiếu, → trang/việc/bản ghi | Đạt |
| D34 | Bố cục và quan hệ giữa nhánh | F07 | [TAKI_ONE_NOTE_D34.png](../design/desktop/TAKI_ONE_NOTE_D34.png) | Mind Map → Bố cục | Ngang/dọc/tỏa tròn/tổ chức, chỉnh tay, quan hệ chéo | Đạt |
| D35 | Trình bày và lọc nhánh | F07 | [TAKI_ONE_NOTE_D35.png](../design/desktop/TAKI_ONE_NOTE_D35.png) | Mind Map → Trình bày / Lọc | Trình bày từng nhánh, phóng theo nhánh, lọc node | Đạt |
| D36 | Nhập/xuất Mind Map | F07 F14 | [TAKI_ONE_NOTE_D36.png](../design/desktop/TAKI_ONE_NOTE_D36.png) | Mind Map → Xuất | Markdown/OPML (+ tóm tắt phần mất), PNG toàn bộ/nhánh, nhập có xem trước | Đạt |
| D37 | Table view | F08 | [TAKI_ONE_NOTE_D37_DATABASE.png](../design/desktop/TAKI_ONE_NOTE_D37_DATABASE.png) | #/item/<database> (Bảng) | TableLayout | Đạt |
| D38 | Kanban view | F08 | [TAKI_ONE_NOTE_D38.png](../design/desktop/TAKI_ONE_NOTE_D38.png) | Tab Kanban | KanbanLayout kéo thả | Đạt |
| D39 | Calendar view | F08 | [TAKI_ONE_NOTE_D39.png](../design/desktop/TAKI_ONE_NOTE_D39.png) | Tab Lịch | CalendarLayout kéo đổi ngày + hỏi khi đổi nhiều trường | Đạt |
| D40 | Timeline view | F08 | [TAKI_ONE_NOTE_D40.png](../design/desktop/TAKI_ONE_NOTE_D40.png) | + View → Timeline | TimelineLayout | Đạt (kéo đổi ngày và độ dài) |
| D41 | Gallery và List views | F08 | [TAKI_ONE_NOTE_D41.png](../design/desktop/TAKI_ONE_NOTE_D41.png) | Tab Gallery / Danh sách | GalleryLayout | Đạt |
| D42 | Chi tiết bản ghi | F08 | [TAKI_ONE_NOTE_D42.png](../design/desktop/TAKI_ONE_NOTE_D42.png) | #/item/<record> | RecordView: thuộc tính + trang | Đạt |
| D43 | Thuộc tính, công thức và saved view | F08 | [TAKI_ONE_NOTE_D43.png](../design/desktop/TAKI_ONE_NOTE_D43.png) | CSDL → Thuộc tính / Lọc | PropsPanel, FilterPanel (AND/OR, sort nhiều cột, nhóm, ẩn cột) | Đạt (nhóm lọc lồng AND/OR tới 3 tầng) |
| D44 | Nhập và chỉnh sửa hàng loạt | F08 F14 | [TAKI_ONE_NOTE_D44.png](../design/desktop/TAKI_ONE_NOTE_D44.png) | CSDL → Nhập CSV / Sửa hàng loạt | ImportPanel, BulkPanel | Đạt |
| D45 | Biểu mẫu và báo cáo | F08 | [TAKI_ONE_NOTE_D45.png](../design/desktop/TAKI_ONE_NOTE_D45.png) | CSDL → Biểu mẫu / Báo cáo | FormPanel, ReportPanel | Đạt |
| D46 | Việc của tôi | F10 | [TAKI_ONE_NOTE_D46.png](../design/desktop/TAKI_ONE_NOTE_D46.png) | #/tasks | TasksView + TaskDetail | Đạt |
| D47 | Biên bản, ghi âm và transcript | F10 | [TAKI_ONE_NOTE_D47.png](../design/desktop/TAKI_ONE_NOTE_D47.png) | Trang họp (mẫu Ghi chú họp) | MeetingTools: ghi âm, transcript thời điểm, nhảy timestamp | Đạt (transcript tự động khi trình duyệt có Web Speech API) |
| D48 | Duyệt và ban hành SOP | F03 F11 | [TAKI_ONE_NOTE_D48.png](../design/desktop/TAKI_ONE_NOTE_D48.png) | Trang → Duyệt; #/approvals | ApprovalPanel, ApprovalsView | Đạt |
| D49 | Chia sẻ và quyền truy cập | F11 F13 | [TAKI_ONE_NOTE_D49.png](../design/desktop/TAKI_ONE_NOTE_D49.png) | #/item/<id>/share | ShareView | Đạt |
| D50 | Thông báo | F10 F11 | [TAKI_ONE_NOTE_D50.png](../design/desktop/TAKI_ONE_NOTE_D50.png) | #/notifications | NotificationsView | Đạt (kênh email cần dịch vụ gửi thư) |
| D51 | Hỏi đáp kho tri thức | F09 F15 | [TAKI_ONE_NOTE_D51.png](../design/desktop/TAKI_ONE_NOTE_D51.png) | #/ask | AskView có trích dẫn | Đạt (quy tắc local hoặc Claude qua dịch vụ) |
| D52 | Xem trước thay đổi của AI | F15 | [TAKI_ONE_NOTE_D52.png](../design/desktop/TAKI_ONE_NOTE_D52.png) | Trang → AI | AiPanel: bản nháp + nguồn + duyệt trước khi ghi | Đạt |
| D53 | Đồng bộ và giải quyết xung đột | F12 | [TAKI_ONE_NOTE_D53.png](../design/desktop/TAKI_ONE_NOTE_D53.png) | #/sync | SyncView + giải quyết xung đột | Đạt |
| D54 | Nhập, xuất và phục hồi | F14 F18 | [TAKI_ONE_NOTE_D54.png](../design/desktop/TAKI_ONE_NOTE_D54.png) | #/import | ImportExportView | Đạt |
| D55 | Thùng rác | F14 | [TAKI_ONE_NOTE_D55.png](../design/desktop/TAKI_ONE_NOTE_D55.png) | #/trash | TrashView | Đạt |
| D56 | Thành viên, nhóm và thiết bị | F13 | [TAKI_ONE_NOTE_D56.png](../design/desktop/TAKI_ONE_NOTE_D56.png) | #/members | MembersView | Đạt (danh sách thiết bị khác cần hệ tài khoản) |
| D57 | Bộ tạo quy tắc tự động | F16 | [TAKI_ONE_NOTE_D57.png](../design/desktop/TAKI_ONE_NOTE_D57.png) | #/automation | AutomationView | Đạt |
| D58 | Tích hợp và API | F16 | [TAKI_ONE_NOTE_D58.png](../design/desktop/TAKI_ONE_NOTE_D58.png) | #/integrations | IntegrationsView | Đạt (vỏ TAKI ONE và Knowledge OS kết nối thật; Screen Studio/Office Việt thủ công) |
| D59 | Cài đặt cá nhân và khả năng tiếp cận | F15 F17 | [TAKI_ONE_NOTE_D59.png](../design/desktop/TAKI_ONE_NOTE_D59.png) | #/settings | SettingsView | Đạt |
| D60 | Quản trị workspace | F13 F18 | [TAKI_ONE_NOTE_D60.png](../design/desktop/TAKI_ONE_NOTE_D60.png) | #/admin | AdminView | Đạt |
| M01 | Trang chủ mobile | F01 F17 | [TAKI_ONE_NOTE_M01.png](../design/mobile/TAKI_ONE_NOTE_M01.png) | #/home ở màn hình < 850 px | Bố cục mobile + thanh điều hướng dưới | Đạt (web responsive) |
| M02 | Inbox và ghi nhanh | F04 F09 | [TAKI_ONE_NOTE_M02.png](../design/mobile/TAKI_ONE_NOTE_M02.png) | #/inbox (mobile) | Inbox + ghi nhanh | Đạt |
| M03 | Camera scan | F04 | [TAKI_ONE_NOTE_M03_SCAN.png](../design/mobile/TAKI_ONE_NOTE_M03_SCAN.png) | #/scan | ScanView mở camera, tự phát hiện mép giấy + nắn phối cảnh | Đạt |
| M04 | Chỉnh scan nhiều trang | F04 F05 | [TAKI_ONE_NOTE_M04.png](../design/mobile/TAKI_ONE_NOTE_M04.png) | #/scan sau khi chụp | Nhiều trang, xoay, cắt lề, tương phản, sắp thứ tự, PDF | Đạt |
| M05 | Editor mobile | F02 F04 | [TAKI_ONE_NOTE_M05.png](../design/mobile/TAKI_ONE_NOTE_M05.png) | #/item/<page> (mobile) | Editor gọn | Đạt |
| M06 | Xem Freeform và Mind Map | F06 F07 | [TAKI_ONE_NOTE_M06.png](../design/mobile/TAKI_ONE_NOTE_M06.png) | #/item/<board|map> (mobile) | Xem board/map, kéo bằng chạm | Đạt |
| M07 | Tìm kiếm trên mobile | F09 | [TAKI_ONE_NOTE_M07.png](../design/mobile/TAKI_ONE_NOTE_M07.png) | #/search (mobile) | Tìm kiếm | Đạt |
| M08 | Việc và trao đổi | F10 F11 | [TAKI_ONE_NOTE_M08.png](../design/mobile/TAKI_ONE_NOTE_M08.png) | #/tasks (mobile) + bình luận | Việc và trao đổi | Đạt |
| D41-list | Góc nhìn danh sách | F08 | [TAKI_ONE_NOTE_D41-list.png](../design/states/TAKI_ONE_NOTE_D41-list.png) | Tab Danh sách | GalleryLayout list | Đạt |
| D45-form | Biểu mẫu | F08 | [TAKI_ONE_NOTE_D45-form.png](../design/states/TAKI_ONE_NOTE_D45-form.png) | CSDL → Biểu mẫu | FormPanel + xác nhận gửi + chống gửi trùng | Đạt |
| D54-restore | Xem trước phục hồi | F14 F18 | [TAKI_ONE_NOTE_D54-restore.png](../design/states/TAKI_ONE_NOTE_D54-restore.png) | #/import → chọn gói | Xem trước phục hồi + kiểm tra gói | Đạt |
| M06-map | Xem Mind Map trên mobile | F06 F07 | [TAKI_ONE_NOTE_M06-map.png](../design/states/TAKI_ONE_NOTE_M06-map.png) | #/item/<map> (mobile) | MapView | Đạt |
| M08-thread | Luồng bình luận mobile | F10 F11 | [TAKI_ONE_NOTE_M08-thread.png](../design/states/TAKI_ONE_NOTE_M08-thread.png) | Bình luận (mobile) | CommentsPanel | Đạt |
| D03-empty | Trang chủ | F01 | [TAKI_ONE_NOTE_D03-empty.png](../design/states/TAKI_ONE_NOTE_D03-empty.png) | #/home khi workspace trống | Trạng thái trống + tạo trang/dùng mẫu | Đạt |
| D08-loading | Tìm kiếm toàn workspace | F09 | [TAKI_ONE_NOTE_D08-loading.png](../design/states/TAKI_ONE_NOTE_D08-loading.png) | #/search khi đang gõ | Skeleton | Đạt |
| D08-no-results | Tìm kiếm toàn workspace | F09 | [TAKI_ONE_NOTE_D08-no-results.png](../design/states/TAKI_ONE_NOTE_D08-no-results.png) | #/search không kết quả | Gợi ý bỏ lọc/sửa từ khóa | Đạt |
| D09-dark | Trình soạn thảo chính | F02 | [TAKI_ONE_NOTE_D09-dark_EDITOR.png](../design/states/TAKI_ONE_NOTE_D09-dark_EDITOR.png) | Cài đặt → Chủ đề Tối | body.dark | Đạt |
| D15-access | Wiki và backlink | F03 F09 | [TAKI_ONE_NOTE_D15-access.png](../design/states/TAKI_ONE_NOTE_D15-access.png) | Mở link mục không có quyền | LinkState forbidden + Xin quyền | Đạt |
| D17-denied | Lớp phủ chọn vùng | F04 | [TAKI_ONE_NOTE_D17-denied_CAPTURE.png](../design/states/TAKI_ONE_NOTE_D17-denied_CAPTURE.png) | Từ chối quyền chụp | Hướng dẫn theo hệ + dán ảnh + hủy | Đạt |
| D19-fallback | Xem trước chuỗi ảnh | F04 | [TAKI_ONE_NOTE_D19-fallback.png](../design/states/TAKI_ONE_NOTE_D19-fallback.png) | Đích chèn mất → Inbox | CapturePreview fallback | Đạt |
| D22-retry | OCR văn bản | F05 | [TAKI_ONE_NOTE_D22-retry.png](../design/states/TAKI_ONE_NOTE_D22-retry.png) | OCR lỗi | Thử lại + nhập thủ công | Đạt |
| D25-compact | Bảng Freeform chính | F06 | [TAKI_ONE_NOTE_D25-compact_FREEFORM.png](../design/states/TAKI_ONE_NOTE_D25-compact_FREEFORM.png) | Màn hình ≤ 1180 px | Sidebar thu gọn + inspector drawer | Đạt |
| D37-import-error | Table view | F08 | [TAKI_ONE_NOTE_D37-import-error_DATABASE.png](../design/states/TAKI_ONE_NOTE_D37-import-error_DATABASE.png) | Nhập CSV có dòng lỗi | Báo lỗi theo dòng + tải báo cáo | Đạt |
| D49-revoked | Chia sẻ và quyền truy cập | F11 F13 | [TAKI_ONE_NOTE_D49-revoked.png](../design/states/TAKI_ONE_NOTE_D49-revoked.png) | #/s/<token> sau thu hồi | ShareLanding | Đạt |
| D53-offline | Đồng bộ và giải quyết xung đột | F12 | [TAKI_ONE_NOTE_D53-offline.png](../design/states/TAKI_ONE_NOTE_D53-offline.png) | #/sync khi offline | Số thao tác chờ, tệp chưa có | Đạt |
| M03-denied | Camera scan | F04 | [TAKI_ONE_NOTE_M03-denied_SCAN.png](../design/states/TAKI_ONE_NOTE_M03-denied_SCAN.png) | #/scan khi camera bị từ chối | Hướng dẫn + chọn từ thư viện | Đạt |

Tổng: 86 màn. Chưa ánh xạ: 0 []
