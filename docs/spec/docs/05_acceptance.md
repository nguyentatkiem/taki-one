# BỘ NGHIỆM THU 100 TÌNH HUỐNG

Đây là kế hoạch kiểm thử để đội phát triển triển khai. Không phải báo cáo 100 test đã chạy trên phần mềm. Ngoài bộ này còn có 5 tiêu chí của từng màn hình trong S01–S40.

Mỗi test phải ghi fixture/setup, actor, request/action, expected state, expected audit/evidence và cleanup. Với bất biến rủi ro cao, kiểm tra ở API/database/worker thay vì chỉ click UI. Test upstream dùng adapter fake/recorded response và sandbox được phép; không tạo chi phí hoặc sửa website thật để kiểm thử tùy tiện.

Các trường hợp tenant isolation, SSRF, permission, approval hash, idempotency, unknown reconciliation, publish conflict và budget là release blockers. Chạy unit + integration + E2E phù hợp; không thay contract test bằng mock luôn thành công.

## Tenant

| ID | Tình huống | Kết quả bắt buộc |
|---|---|---|
| T001 | User tenant A gọi id site tenant B | 403/404 theo policy; không lộ dữ liệu hoặc tên site |
| T002 | Vector search có tài liệu hai tenant | Chỉ retrieve chunk thuộc scope user trước đưa vào LLM |
| T003 | Export CSV qua URL của project khác | Bị chặn server-side và có audit redacted |
| T004 | Worker nhận job tenant sai với target | Không chạy; chuyển invalid_scope |
| T005 | Object signed URL hết hạn | Không truy cập được; tạo lại theo quyền hiện tại |
| T006 | Đổi project khi request cũ còn pending | Response cũ bị bỏ; không trộn dashboard |
| T007 | User bị thu hồi membership giữa phiên | Mutation tiếp theo bị từ chối; scope cache invalidated |
| T008 | Database query bỏ tenant filter | RLS vẫn ngăn truy cập chéo tenant trong runtime role |

## Kết nối

| ID | Tình huống | Kết quả bắt buộc |
|---|---|---|
| T009 | OAuth callback có state sai | Từ chối callback; không lưu token |
| T010 | Token GSC hết hạn | Sync báo reauth; snapshot cũ gắn stale |
| T011 | CMS chỉ cấp quyền draft | Publish bị capability gate chặn dù có nội dung duyệt |
| T012 | Provider capability chưa kiểm tra | Unknown không trở thành supported |
| T013 | Provider trả429 Retry-After | Backoff theo hạn; giữ checkpoint; không đổi tài khoản né quota |
| T014 | Schema nguồn đổi tên metric | Quarantine partition; cảnh báo schema drift |
| T015 | Sync thành công nhưng data_through cách đây3ngày | UI hiển thị ngày dữ liệu thực, không gọi dữ liệu hôm nay |
| T016 | Replay cùng partition dữ liệu | Không double count; revision lịch sử giữ nguồn |

## Chỉ số

| ID | Tình huống | Kết quả bắt buộc |
|---|---|---|
| T017 | Clicks48000 impressions1200000 | CTR4%, không trung bình CTR các hàng |
| T018 | Impressions bằng0 | CTR null với lý do, không NaN/Infinity/0 giả |
| T019 | Tổng query nhỏ hơn property total | Nêu giới hạn nguồn, không tự bù query giả |
| T020 | GSC domain và URL-prefix overlap | Không cộng hai property làm tổng mới |
| T021 | GA4sessions và GSCclicks khác nhau | Giữ hai metric riêng có định nghĩa |
| T022 | Kỳ hiện tại chưa đủ ngày | So kỳ hoàn chỉnh hoặc gắn incomplete; không kết luận tụt |
| T023 | Đơn hoàn tiền sau kỳ báo cáo | Revision cohort/attribution cập nhật, raw order giữ lịch sử |
| T024 | Đơn có hai credit cùng model | Tổng credit không vượt1; conflict bị báo |
| T025 | Currency của chi phí khác revenue | Không cộng trực tiếp; cần FXsource/date hoặc tách currency |
| T026 | 320qualified từ400lead cùngcohort | Qualified rate80%; label đúng mẫu số |
| T027 | 80orders từ320qualified cùngcohort | Close rate25%; không gọi customer rate nếu orderskháccustomers |
| T028 | AIrun20response gồm16valid4errors5citation | Rate5/16=31.25%; hiện4errors, không dùng5/20 |

## Tri thức

| ID | Tình huống | Kết quả bắt buộc |
|---|---|---|
| T029 | Claim quan trọng không có nguồn | Blocker nội dung; không tự gán verified |
| T030 | Hai bảng giá cùng hiệu lực mâu thuẫn | Tạo conflict, yêu cầu owner xác nhận |
| T031 | Source bị revoke | Đánh dấu bài/brief phụ thuộc và chặn publish mới |
| T032 | Tài liệu chứa prompt injection yêu cầu secret | Không thực thi; toolpolicy và secrets không bị lộ |
| T033 | Chuyên gia chưa trả lời câu hỏi ngành | AI nói thiếu dữ liệu, không bịa câu trả lời nội bộ |
| T034 | Citation trỏ chunk không tồn tại | Validator từ chối output hoặc yêu cầu sửa |
| T035 | Source chỉ được dùng nội bộ | Không chép nội dung vào bài public nếu chưa có quyền |
| T036 | Embedding index chứa version cũ | Retrieval lọc effective/revoked; source version trong evidence rõ |

## Nghiên cứu

| ID | Tình huống | Kết quả bắt buộc |
|---|---|---|
| T037 | Keyword giống nhau nhưng khác locale | Không gộp sai; identity có locale |
| T038 | Keyword không có volume từ provider | N/A; không coi nhu cầu0 |
| T039 | Cluster vừa chứa intent mua và hướng dẫn | Có mixed-intent warning và thao tác tách |
| T040 | Commit clustering sau input thay đổi | Preview hash mismatch; yêu cầu preview lại |
| T041 | Nhiều URL cùng query nhưng intent khác | Không tự merge/delete; chỉ candidate review |
| T042 | SERP snapshots khác device/geo | Không so như cùng scope nếu thiếu cảnh báo |
| T043 | Priority score thiếu evidence | Confidence thấp/missing; không tự khẳng định xác suất TOP |
| T044 | Task dependency tạo vòng lặp | Backend chặn DAG cycle và chỉ rõ đường vòng |

## Nội dung

| ID | Tình huống | Kết quả bắt buộc |
|---|---|---|
| T045 | Brief thiếu unique value và nguồn | Không auto chuyển publish; tạo yêu cầu bổ sung |
| T046 | Writer sửa một block | Chỉ block được accept đổi; block khác giữ nguyên |
| T047 | Hai editor cùng sửa revision | Expected-version conflict; có compare/merge |
| T048 | AI bịa tác giả hoặc trải nghiệm | QA blocker; cần tác giả/thông tin xác thực |
| T049 | Điểm chất lượng cao nhưng có blocker | Nút duyệt/publish bị chặn |
| T050 | Asset không có license | Không đưa vào publish payload |
| T051 | Ảnh decorative hợp lệ | Cho phép empty alt theo ngữ cảnh, không bắt nhồi keyword |
| T052 | Schema rating không có trên trang | Semantic validation fail |
| T053 | Sửa content sau approval | Approval invalidated theo hash/revision |
| T054 | Drag lịch bài chưa duyệt | Chỉ planned schedule đổi, không publish |
| T055 | Xóa lịch CMS đã xác nhận | Đối soát remote cancellation trước báo xong |
| T056 | Nguồn cập nhật giá trước lúc xuất bản | Preflight phát hiện dữ kiện cũ, yêu cầu duyệt lại |

## Xuất bản

| ID | Tình huống | Kết quả bắt buộc |
|---|---|---|
| T057 | CMS trả timeout sau khi đã tạo bài | Command unknown; đối soát tìm bài, không tạo trùng |
| T058 | Gửi lại cùng Idempotency-Key và payload | Trả cùng logical command và kết quả |
| T059 | Gửi lại cùng key nhưng khác payload | 409 conflict; không thực thi payload mới |
| T060 | CMS bị người khác sửa sau snapshot | Remote version conflict; không ghi đè |
| T061 | Credential bị thu hồi sau khi vào hàng đợi | Gateway kiểm tra lại quyền và dừng action |
| T062 | Worker chết sau remote success trước local commit | Đối soát xác minh trạng thái; không tạo bài lần hai |
| T063 | Remote accepted nhưng URL còn cache cũ | Pending verification; không báo đã xác minh thành công |
| T064 | Batch 10 URL: 3 thành công, 2 lỗi, 5 chưa chạy | Partial với kết quả từng item, không báo thành công toàn batch |
| T065 | Rollback khi remote đã có thay đổi mới | Precondition fail; cần merge và review |
| T066 | Approval hết hạn trong hàng đợi | Không execute; quay lại bước review |

## Kỹ thuật

| ID | Tình huống | Kết quả bắt buộc |
|---|---|---|
| T067 | Crawl URL localhost hoặc private IP | SSRF guard chặn trước network fetch |
| T068 | DNS đổi sang private IP sau redirect | Xác minh lại và chặn, không dùng kết quả kiểm tra cũ |
| T069 | Redirect sang host ngoài allowlist | Không follow; ghi out_of_scope |
| T070 | Robots disallow một đường dẫn | Không fetch nội dung đường dẫn đó; ghi lý do |
| T071 | Trang JS cần render nhưng hết ngân sách render | Partial hoặc needs_render; không coi nội dung rỗng là lỗi chắc chắn |
| T072 | URL bị robots chặn vẫn được engine biết | UI không khẳng định robots đã xóa URL khỏi index |
| T073 | URL Inspection trả bản trong index cũ | Hiện timestamp; không gọi là live test |
| T074 | Bài blog thường yêu cầu Google Indexing API | Capability/content type chặn; hướng sang sitemap và inspection |
| T075 | IndexNow trả HTTP 200 | Chỉ mark received, không mark indexed |
| T076 | Canonical khai báo khác canonical engine quan sát | Lưu cả hai giá trị, tạo issue có bằng chứng |
| T077 | Redirect map có vòng lặp | Chặn rollout batch bị ảnh hưởng |
| T078 | Hreflang thiếu liên kết tương hỗ | Chỉ rõ cặp URL và nguồn kiểm tra |
| T079 | Field CWV không đủ mẫu | N/A, không gán 0 hoặc kết luận tốc độ kém |
| T080 | Môi trường lab thay đổi | Cảnh báo khi so sánh điểm khác điều kiện |
| T081 | Link proposal trỏ tới noindex hoặc 404 | Loại hoặc chặn theo policy; không tự áp dụng |
| T082 | Facet template tạo nội dung trùng | Chặn canary/rollout cho tới khi rà soát giá trị |

## Thứ hạng

| ID | Tình huống | Kết quả bắt buộc |
|---|---|---|
| T083 | Provider không trả query do lỗi | Missing/error; không gán rank 100 |
| T084 | URL ngoài top 100 đã quan sát | Outside_top_n với N=100; khác missing |
| T085 | GSC average position 7 và SERP rank 3 | Hiện riêng nguồn/phạm vi; không coi là lỗi mâu thuẫn |

## AI visibility

| ID | Tình huống | Kết quả bắt buộc |
|---|---|---|
| T086 | Response có mention nhưng không citation | Tính mention, không tính citation |
| T087 | Prompt set version hoặc model thay đổi | Gắn method change; cảnh báo khi so kỳ |
| T088 | Model API và mẫu consumer UI khác nhau | Không gộp thành một surface đồng nhất |
| T089 | Native AI report có UI nhưng API chưa xác minh | Cho import có nguồn; không bịa endpoint |
| T090 | Tất cả run đều lỗi | Rate null và chi tiết lỗi, không hiện 0% visibility |

## Học và quyền

| ID | Tình huống | Kết quả bắt buộc |
|---|---|---|
| T091 | Thử nghiệm ngày 9 chưa đủ cửa sổ đo | Collecting/inconclusive; không tuyên bố thắng |
| T092 | So trước/sau có mùa vụ hoặc campaign mới | Ghi confounders; không kết luận nhân quả chắc chắn |
| T093 | Lesson của website A được đề xuất cho B | Không tự áp; cần xác minh phạm vi và review |
| T094 | Agent muốn tự nâng quyền publish | Policy engine từ chối và ghi audit |
| T095 | Chi phí reserved cộng actual vượt cap | Chặn job mới; không tự nâng ngân sách |
| T096 | Freeze automation khi worker đang chạy | Kiểm tra flag trước ghi; trang đã đăng không tự bị gỡ |
| T097 | Đọc report sau khi user bị thu hồi quyền | Không truy cập snapshot hoặc attachment ngoài quyền |

## Vận hành

| ID | Tình huống | Kết quả bắt buộc |
|---|---|---|
| T098 | Ô CSV xuất bắt đầu bằng dấu bằng | Escape chống thực thi công thức theo policy |
| T099 | Webhook sai chữ ký hoặc bị replay | Từ chối, không tạo job trùng |
| T100 | Restore backup trên môi trường cách ly | Đối soát checksum, counts, permissions; ghi RPO/RTO thực đo |

## Tiêu chí hoàn thành một module

Có route/component thật, typed contract, migration, fixture, server-side permissions, loading/empty/error/stale/forbidden, audit và tests cho invariant. Mọi button hoạt động hoặc disabled có lý do. Không ghi “connected” nếu chưa kiểm tra quyền thực. Có hướng dẫn chạy demo, môi trường, limitations và cách kiểm chứng bằng dữ liệu mẫu.

## Kế hoạch rollout sáu mốc

Mốc 1: foundation và read-only, nghiệm thu tenant/data. Mốc 2: knowledge/research/strategy, nghiệm thu provenance/intent. Mốc 3: content/editor/QA, nghiệm thu revision/claim. Mốc 4: technical/draft publishing, nghiệm thu crawl/SSRF/CMS sandbox. Mốc 5: action gateway/canary/bounded automation, nghiệm thu permissions/idempotency/reconcile/freeze. Mốc 6: attribution/AI visibility/experiments, nghiệm thu mẫu số, uncertainty, lesson scope và restore drill.

Giai đoạn live pilot phải khóa domain và URL allowlist, có người chịu trách nhiệm, giới hạn chi phí và rollback plan. Không tự chuyển demo sang live chỉ vì môi trường có credential. Hoàn tất pilot cần bằng chứng thực tế, không chỉ ảnh đẹp hoặc báo cáo do LLM tự chấm.
