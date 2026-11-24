# Quyết định kiến trúc (App 06 Kho tri thức · DNA · SOP)

D1. **Cùng stack với App 05/CRM/Workspace/People**: pnpm monorepo, Fastify + Zod (API), Next.js 16 + Tailwind 4 (web), PGlite nhúng cho demo và PostgreSQL thật cho pilot, worker trên bảng `jobs` (SKIP LOCKED + lease + fence token), transactional outbox. Lý do: Sếp chốt cứng stack; tái dùng khung phiên, RLS, idempotency, design system đã kiểm thử ở các app trước.

D2. **Cách ly tenant hai lớp**: RLS (ENABLE + FORCE, role `taki_app` không BYPASSRLS, `app.tenant_id` theo transaction) và khoá ngoại cùng tenant `(tenant_id, id)` ở các bảng lõi (documents, versions, releases, pointers, generations, runs, steps, reading). ID không phải cơ chế bảo mật.

D3. **Quyền bản ghi một nguồn**: `decideAcl` thuần trong `packages/domain` + `lib/access.ts`. Vai trò chỉ cho phép LOẠI thao tác; grant bản ghi quyết định tài liệu nào. Admin kỹ thuật không có `doc.read` nên grant theo đơn vị công ty không cho họ đọc nội dung. Ngoài quyền đọc trả 404 (không lộ tồn tại); có đọc nhưng thiếu hành động trả 403.

D4. **Cổng phục vụ một nguồn** (`lib/serving.ts`): tìm kiếm, hỏi AI, agent runtime, mở nguồn, tải đều đi qua cổng: ACL → phân loại → nhật ký thu hồi → con trỏ hiện hành → thế hệ chỉ mục đang phục vụ. Không có đường đọc chunk nào khác.

D5. **Bốn trục trạng thái độc lập** của phiên bản: `content_state`, `processing_state`, `index_state`, rà soát (tính từ `review_due_at`). Đếm dashboard bằng `lifecycleBucket` loại trừ nhau; rà soát là thuộc tính chồng lấp (AC40).

D6. **Bất biến phiên bản ở DB**: trigger cấm đổi nội dung/hash khi bản không còn là nháp; ảnh chụp bất biến `version_snapshots` theo hash; lượt duyệt gắn `content_hash`, sửa sau khi gửi làm stale. Phục hồi bản cũ = tạo version mới qua duyệt (AC19), không hạ số version.

D7. **Con trỏ hiện hành nguyên tử**: `current_pointers` (PK tài liệu + phạm vi, revision) + unique index "một release current". `switchPointer` khoá dòng, đổi bản cũ sang superseded, nâng thế hệ chỉ mục của bản mới nếu đã sẵn sàng; nếu chưa thì con trỏ KHÔNG có thế hệ phục vụ (AI chưa sẵn sàng), không quay về bản cũ đã hết hiệu lực (AC16, AC17).

D8. **Thu hồi chặn trước, dọn sau**: `recordRevocation` ghi deny registry + nhật ký NGOÀI DB (jsonl, cho khôi phục) + tăng epoch + chặn con trỏ trong cùng transaction; job dọn chỉ mục/link/xuất/gói chạy bất đồng bộ có đối soát. Sự kiện cũ phát lại không khôi phục vì cổng đọc nhật ký, không đọc trạng thái suy ra (AC18, AC39).

D9. **Phạm vi phát hành**: bản demo dùng `scope_key = 'default'` cho mỗi tài liệu (phạm vi tổ chức ghi trong `releases.scope` để hiển thị). Nhiều phạm vi song song (vd. một tài liệu hai phiên bản cho hai thương hiệu) đã có chỗ trong schema (`scope_key`) nhưng chưa có giao diện; khuyến nghị tách tài liệu theo phạm vi cho tới khi nghiệp vụ cần.

D10. **Trích dẫn ổn định**: `citation_anchors` tách khỏi thế hệ chỉ mục (anchor sống qua việc dựng lại chỉ mục); `chunks` chỉ là đơn vị tìm kiếm, giữ `context_prefix` (tiêu đề mục + câu dẫn) để không cắt mất điều kiện/phủ định.

D11. **AI tất định trong app**: truy hồi từ khoá + đồng nghĩa (ngữ nghĩa mô phỏng), câu trả lời trích câu nguồn, kiểm hỗ trợ từng khẳng định bằng `supportScore`, câu hỏi đòi con số mà nguồn không có số → chưa đủ căn cứ. Không gọi LLM thật ở bản này; provider thật chỉ bật sau khi bộ eval thật đạt ngưỡng chốt trước (zero leak trên ca quyền bắt buộc). Nội dung nguồn là dữ liệu: câu giống lệnh bị loại và gắn cờ.

D12. **Kết nối mô phỏng có trạng thái thật**: mọi `integrations` = `not_connected`; adapter mô phỏng ghi `sandbox_external` idempotent theo `external_ref`, có chế độ timeout để kiểm thử "Unknown → tra cứu trước khi tạo lại". Giao diện luôn ghi "Chưa kết nối". Không mock success ở production (`APP_MODE=live` không có sandbox).

D13. **Đọc ≠ xác nhận ≠ đạt**: `view_events`, `acknowledgements` (unique đợt + người + version), `assessment_results` là ba bảng riêng; LMS chưa kết nối không có chứng nhận.

D14. **Mâu thuẫn chép theo bảng `knowledge_conflicts`**: trả lời AI gặp nguồn thuộc mâu thuẫn đang mở → trạng thái `conflict`, nêu cả hai nguồn, chuyển owner; không chọn bản mới hơn.

D15. **Dữ liệu minh hoạ tách biệt**: DEMO-K chỉ nạp khi `APP_MODE=demo` và DB trống; `pnpm db:reset` từ chối chạy khi có `DATABASE_URL`. Nội dung tài liệu mẫu không chứa giá, SLA, doanh thu hay dữ liệu khách thật; trụ cột DNA chưa có dữ liệu hiển thị "Chưa xác nhận".

D16. **Mâu thuẫn trong bộ thiết kế** (ghi lại, không tự chọn bên):
- M02 ghi mã khoảng trống "KB-GAP-01", M27 ghi "GAP-001" cho cùng chủ đề SLA nhận lead → dùng một mã `GAP-001` để tránh hai bản ghi cho một việc.
- M21 ghi "Liên kết hoạt động CRM: Còn thiếu" nhưng M22 ghi "Bằng chứng CRM ACT-DEMO-01" → dữ liệu demo có ACT-DEMO-01 (mô phỏng) và thiếu "bước tiếp + hạn"; checklist M21 hiển thị theo dữ liệu thật của lượt chạy.
- KB-008 không có trong demo_fixture (12 phiên bản thuộc 11 tài liệu) → giữ nguyên, không tạo thêm.
Cần Sếp chốt nếu muốn khác.
