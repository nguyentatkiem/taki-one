# TAKI ONE — Đặc tả sản phẩm và kiến trúc repo tổng

Phiên bản 0.3 • Ngày 25/11/2026 • Chủ sản phẩm: Nguyễn Tất Kiểm.

## 1. Kết quả cần xây

TAKI ONE là phần mềm quản trị doanh nghiệp hợp nhất cho hệ sinh thái TAKI: một điểm đăng nhập, một không gian điều hành, một hệ thống quyền và một cách truy vết dữ liệu. Người dùng đi từ tổng quan doanh nghiệp đến hồ sơ nghiệp vụ, quyết định phê duyệt và kết quả thực thi mà không phải tự ghép số liệu từ 9 ứng dụng.

Repo tổng đề xuất: `nguyentatkiem/taki-enterprise-os`. Tên sản phẩm trên giao diện: **TAKI ONE**. Repo này giữ enterprise shell, identity integration, authorization, contract chuẩn, adapter, read model, workflow orchestration, audit và observability. Các repo nghiệp vụ tiếp tục sở hữu dữ liệu và quy tắc nghiệp vụ đã tồn tại. Chỉ triển khai nghiệp vụ mới trong repo tổng khi audit chứng minh chưa có nơi sở hữu phù hợp và ADR ghi rõ quyết định.

Đích trải nghiệm: CEO nhìn được tăng trưởng, tiền, năng lực thực thi và việc cần quyết định; quản lý đi sâu vào đội nhóm; nhân viên xử lý việc và tri thức theo quyền; IT kiểm soát kết nối và vận hành. Thanh toán, bảng lương, hoa hồng và thay đổi ngân sách có review, idempotency và bằng chứng. AI hỗ trợ tra cứu, phân tích và lập đề xuất; quyền thực thi được giới hạn theo actor, công cụ và nguồn tri thức.

### Sự thật của lần bàn giao

| Hạng mục | Đã có trong gói | Chưa xác minh / chưa triển khai |
|---|---|---|
| Repo tổng | Code nền Node, 6 màn hình runtime, gateway summary read-only, kiểm thử | Remote GitHub và deployment production |
| Thiết kế | 60 màn hình prototype HTML, registry có acceptance, 16 phối cảnh | 60 tính năng production hoàn chỉnh |
| 9 repo nguồn | Danh mục URL do chủ sản phẩm cung cấp | Source code, framework, DB, API, auth, trạng thái hoạt động |
| Truy cập GitHub | Connector nhận tài khoản; lần truy cập đã ghi nhận HTTP 404 | Không kết luận repo bị xóa hay không tồn tại; có thể thiếu quyền |
| Dữ liệu | Synthetic fixture có nhãn minh họa | Dữ liệu tài chính, nhân sự, khách hàng thật |
| Spec này | Kiến trúc và hợp đồng mục tiêu có thể dùng giao việc | Không phải tài liệu mô tả API hiện hành của các repo nguồn |

Codex phải đọc `docs/REPOSITORY_AUDIT.md`, chạy audit được cấp quyền và pin commit SHA trước khi kết luận khả năng tích hợp. Không xem tên repo là bằng chứng tính năng. Không thay endpoint đề xuất thành trạng thái “đã kết nối”.

## 2. Phạm vi và tiêu chuẩn thành công

### Release 1: điều hành hợp nhất chỉ đọc

SSO trên staging; chọn tổ chức theo membership; launcher 9 ứng dụng; dashboard có nguồn và độ mới; customer/entity mapping; tìm kiếm có quyền; thông báo; audit; một adapter thật end-to-end trước khi nhân rộng. Mọi nguồn chưa kết nối phải hiển thị `not_configured`, không sinh số liệu giả. Các chỉ số cần reconciliation với báo cáo nguồn trong cùng tenant, kỳ, múi giờ và tiền tệ.

### Release 2: điều phối nghiệp vụ

Phê duyệt tập trung; task từ hồ sơ; đề nghị đối soát; commission review; workflow nội dung; event-driven read models. Chuyển trạng thái nghiệp vụ thực tế được nguồn chủ xác nhận. “Approved” là quyết định của con người, chưa đồng nghĩa giao dịch đã thành công. Tất cả lệnh được kiểm soát xung đột phiên bản và chống trùng.

### Release 3: AI có giám sát và vận hành quy mô

Agent catalog, tool registry, knowledge ACL, evaluations, token/cost budget, approval checkpoints, traces, rate limits, recovery, backup restore drills. Chỉ mở công cụ ghi khi bài test quyền, injection, idempotency và tình huống đồng thời đạt.

### Không nằm trong MVP mặc định

Không tự xây hệ thống kế toán pháp định, ngân hàng, ký số, payroll tuân thủ pháp luật hay mạng xã hội thay cho nhà cung cấp. Không đồng bộ hai chiều toàn bộ bảng dữ liệu. Không tự tái tạo 9 ứng dụng từ tên repo. Không lấy quyền admin toàn hệ thống để thay cho policy. Tích hợp các dịch vụ này là scope riêng có owner, contract và điều kiện chấp nhận.

## 3. Người dùng và mô hình quyền

Đơn vị cô lập là `tenant`; một user có nhiều membership với vai trò khác nhau. `organization_unit` là đơn vị bên trong tenant, không thay cho tenant boundary. Kiểm tra quyền theo `resource + action + scope + record + field`. Mọi truy cập mặc định bị từ chối khi thiếu policy. UI ẩn nút để giúp sử dụng; backend vẫn kiểm tra độc lập.

| Vai trò mẫu | Quyền công việc điển hình | Giới hạn bắt buộc |
|---|---|---|
| CEO | Dashboard toàn doanh nghiệp, duyệt theo thẩm quyền được cấu hình | Không tự động có quyền trường lương, secret, tự duyệt đề xuất |
| CFO / Finance | Công nợ, đối soát, báo cáo tiền, review chi trả | Không sửa ledger đã khóa; không vượt hạn mức; không tự xác nhận chuyển tiền |
| Sales manager | Khách hàng và pipeline trong đội, hợp đồng liên quan | Không đọc mọi customer khác đội hoặc payroll |
| Sales member | Hồ sơ được giao, task, đề xuất hợp đồng | Không tự cấp quyền hoặc duyệt hợp đồng của mình |
| HR | Hồ sơ và quy trình nhân sự đúng phạm vi | Trường lương và giấy tờ có permission riêng |
| Marketing | Ads/SEO/Video, phân tích attribution, đề xuất ngân sách | Không tự chi tiền hoặc đọc tài chính/HR chi tiết ngoài scope |
| Employee | Công việc cá nhân, tài liệu được phép, yêu cầu nghỉ phép | Không đọc hội thoại/tài liệu riêng của người khác |
| IT operator | Cấu hình adapter, health, job, logs đã redact | Không mặc định xem dữ liệu nghiệp vụ nhạy cảm |
| Auditor | Audit logs theo phạm vi, export có watermark | Chỉ đọc; không sửa quyết định hoặc xóa log |
| Agent service | Tool scopes giới hạn theo run | Quyền là giao của actor × agent × tool × document × tenant |

Policy examples: `crm.customer.read` giới hạn `team_id`; `finance.payment.reconcile` yêu cầu membership finance và không tự duyệt; `people.salary.read` tách khỏi `people.employee.read`; `knowledge.document.read` phải kiểm tra document ACL/version. Export, search snippets, cache và AI retrieval tuân theo cùng chính sách. Thu hồi quyền phải làm mất hiệu lực cache/index liên quan trong SLA xác định.

## 4. Hệ thống điều hướng

15 nhóm A–O, 60 màn hình. Mã màn hình cố định phục vụ QA và task tracking; route `/app/a01`… là route thiết kế, có thể đổi sang semantic routes bằng bảng alias migration. Tránh đưa source ID hoặc token nhạy cảm vào URL. Danh mục đầy đủ và chi tiết nằm trong `02_SCREEN_SPECIFICATIONS.md` và `design/screen-registry.json`.

| Nhóm | Phạm vi | Màn hình |
|---|---|---|
| A | Điều hành CEO | 6: toàn cảnh, tài chính, marketing, con người, AI, xuyên ứng dụng |
| B | Enterprise shell | 6: ứng dụng, cá nhân, tìm kiếm, thông báo, inbox, quyết định |
| C | CRM | 3: tổng quan, pipeline, customer 360 |
| D | Đơn hàng / Hợp đồng / Thanh toán | 3: tổng quan, hồ sơ hợp đồng, đối soát |
| E | Đối tác / Affiliate | 3: tổng quan, partner 360, ledger hoa hồng |
| F | Nhân sự | 3: đội ngũ, hồ sơ, kỳ công/payroll review |
| G | Workspace | 3: điều hành việc, chat/task, lịch/biên bản |
| H | Knowledge | 3: kho tri thức, DNA editor, SOP/version |
| I | Ads AI | 3: hiệu quả, chiến dịch, duyệt nội dung |
| J | SEO | 3: tổng quan, cluster/từ khóa, editorial board |
| K | Video | 3: tổng quan, production board, lịch đăng |
| L | Integration | 6: kết nối, wizard, mapping, sync, event trace, replay |
| M | AI governance | 5: catalog, cấu hình, trace, knowledge scopes, ngân sách |
| N | Quản trị | 5: user/role, matrix, audit, tenant, sessions |
| O | Trải nghiệm & vận hành | 5: mobile CEO, mobile approval, state gallery, cá nhân hóa, triển khai/backup |

Drill-down phải giữ query scope: tenant, kỳ, unit, currency, source và timezone; detail cần breadcrumb quay lại đúng filter. Trạng thái URL chỉ chứa dữ liệu không nhạy cảm. Search toàn cục hỗ trợ phím tắt nhưng không chặn thao tác nhập text mặc định.

## 5. Ngôn ngữ thiết kế

Tổng thể chuyên nghiệp, rõ cấp bậc: sidebar navy, nền xám xanh rất nhạt, nội dung card trắng; hero và CTA gradient xanh dương–cyan. Màu nhấn có chủ đích, không gradient lên toàn bộ text hoặc mọi ô bảng. Logo TAKI ONE; giao diện chính tiếng Việt, cấu trúc có i18n để thêm ngôn ngữ.

| Token | Giá trị mục tiêu | Cách dùng |
|---|---|---|
| `color.navy.950` | #061C3D | Sidebar, text trên nền sáng khi phù hợp |
| `color.brand.600` | #0755EC | Link, selected, primary |
| `color.brand.cyan` | #05D6E8 | Điểm cuối gradient, biểu đồ thứ cấp |
| `gradient.primary` | 115deg #073AF0 → #0786FA → #00D6DF | Hero / CTA, kiểm tra contrast theo nền thực |
| `color.canvas` | #F0F5FC | Nền trang |
| `color.ink` / `muted` | #142544 / #63738D | Chữ chính/phụ |
| `radius` | 10 input, 12 button, 18 card, 22 hero | Tránh bo tròn quá nhiều trong bảng |
| `spacing` | 4, 8, 12, 16, 20, 24, 32, 48 | Grid và khoảng thở nhất quán |
| Typography | System/Inter fallback; 14 body, 12 secondary, 16 CTA, 32 heading | Không phụ thuộc tải font mạng để đọc UI |
| Button | Primary 52 px; secondary 48 px; target tối thiểu 44 px | Icon có aria-label, loading chống gửi lặp |
| Desktop | Sidebar 254 px; content max 1900 px | Layout 12 cột; gap 16–24 px |
| Responsive | <800 mobile; 800–1199 tablet; ≥1200 desktop | Filter stack; table scroll có nhãn; drawer thành sheet |

Định dạng tiền theo locale `vi-VN`; tiền tệ hiển thị rõ khi nhiều currency. Dùng số rút gọn ở KPI và số chính xác ở tooltip/detail/export. Ngày hiển thị theo tenant timezone nhưng lưu instant UTC. Đếm ngày nghỉ dùng local date và policy ngày làm việc. Không dùng màu làm dấu hiệu duy nhất: thêm nhãn/icon. Focus ring tương phản, trình tự tab hợp lý, Escape đóng modal, focus trap và trả focus về nút mở. `prefers-reduced-motion` được hỗ trợ. WCAG 2.2 AA là mục tiêu kiểm thử cần đo, chưa phải chứng nhận của prototype.

### Component inventory phải xây

AppShell, Sidebar, TenantSwitcher, GlobalSearch, CommandPalette, Breadcrumbs, PeriodFilter, ScopeFilter, DataFreshness, SourceBadge, KpiCard, ChartPanel, DataTable, Pagination, ColumnPicker, KanbanBoard, DetailDrawer, EntityHeader, ActivityTimeline, ApprovalCard, ReviewDiff, MoneyInput, DateTimeInput, AttachmentList, DocumentEditor, CitationPanel, AgentTrace, PermissionMatrix, IntegrationWizard, MappingEditor, JobMonitor, Toast, ConfirmDialog, EmptyState, ErrorState, Skeleton và MobileBottomNav.

Mỗi component có contract props rõ, trạng thái loading/disabled/error, keyboard behavior và test theo rủi ro. Không tạo 60 trang bằng cách sao chép cùng bảng; chia layout archetype rồi cung cấp domain data/actions riêng. Registry thiết kế chứa field labels; không dùng `field_1` của prototype làm domain schema.

## 6. Kiến trúc mục tiêu và ranh giới dịch vụ

Khởi đầu là modular monolith cho control plane để giảm vận hành, adapter tách boundary theo repo. Có worker process riêng cho sync/event/job. Không triển khai microservice cho mỗi màn hình. Lưu read model tách khỏi source-of-truth; ghi nghiệp vụ qua API chủ sở hữu.

```mermaid
flowchart TD
  UI["Enterprise shell"] --> BFF["BFF / Policy enforcement"]
  IDP["Identity provider"] --> BFF
  BFF --> READ["Read models"]
  BFF --> CMD["Commands / Approvals"]
  CMD --> ADAPTER["Domain adapters"]
  ADAPTER --> SOURCE["9 hệ thống nguồn"]
  SOURCE --> INGEST["Inbox / Sync workers"]
  INGEST --> READ
  CMD --> AUDIT["Audit / Observability"]
  INGEST --> AUDIT
```

Sơ đồ mô tả kiến trúc đề xuất. Read request: session → membership → tenant context → policy → query projection → field redaction → nguồn/độ mới → UI. Command: authentication → policy → input schema → version precondition → idempotency reservation → approval policy → domain API → result/event → audit. Không trả HTTP success cuối cùng cho tác vụ async chưa được nguồn xác nhận.

### Cấu trúc repo đích

```text
apps/web/                  Shell, route và domain UI
apps/api/                  BFF, sessions, policy enforcement, view APIs
apps/worker/               Sync, inbox/outbox, jobs, projections
packages/ui/               Design tokens, components, accessibility
packages/contracts/        OpenAPI, JSON Schema, event contracts
packages/authz/            Policy engine wrappers và field rules
packages/domain/           Shared identity, money, state machines
packages/adapters/         9 adapter modules + fixture/contract suites
packages/observability/    Logging, metrics, tracing, redaction
packages/test-fixtures/    Synthetic fixtures với 2 tenant
infra/                     IaC, compose dev, deploy/rollback configs
docs/adr/                  Quyết định và migration evidence
docs/audit/                Inventory pin SHA, endpoint maps
docs/blueprint/            Product, screens, contracts, delivery plan
docs/codex/                Prompts triển khai theo giai đoạn
design/                    Prototype60, tokens, phối cảnh
```

Cấu trúc trên là đích sau ADR; code `public/`, `server/`, `schema/` hiện có vẫn chạy đến khi parity test đạt. Không xóa prototype hoặc migrate framework chỉ để giống cấu trúc. Stack đề xuất: TypeScript xuyên UI/API; React cho web nếu audit xác nhận phù hợp; PostgreSQL cho metadata/read models, queue/Redis khi nhu cầu concurrency xác thực. Chọn framework/runtime/ORM/version sau audit dependency chính thức, ghi ADR, khóa lockfile và tránh tự pin bản “latest” không kiểm chứng. Có thể giữ Node gateway hiện tại làm lớp tương thích trong migration.

## 7. SSO, sessions và launcher

OIDC Authorization Code + PKCE qua provider được doanh nghiệp chọn. Backend giữ token; browser chỉ có secure HttpOnly session cookie. Xác minh issuer, audience, signature, nonce, state; refresh token rotation và logout/revocation theo provider. Không chuyển bearer token qua query, localStorage hoặc iframe. Redirect allowlist cố định theo môi trường; chống open redirect. CSRF protection cho cookie-auth mutations, SameSite và Origin checks không thay thế toàn bộ threat model.

Tenant được chọn trong tập membership đã xác minh; backend không tin header tenant từ browser nếu chưa đối chiếu membership. Mọi query, cache key, object path, event và worker context có tenant. DB constraints/FK và RLS (nếu dùng) là phòng vệ bổ sung. Chuyển tenant hủy request cũ, clear entity cache, cập nhật scope. Session bị thu hồi không tiếp tục gọi adapter.

Launcher chỉ mở UI URL allowlisted. Một app chưa hỗ trợ federated identity vẫn có thể mở như app ngoài và ghi rõ cần đăng nhập; không tuyên bố SSO xuyên9 khi mới shell login. Thực hiện SSO app-by-app qua contract riêng đã audit.

## 8. Hợp nhất thực thể và dữ liệu

Không coi cùng email là cùng người/khách hàng tự động. `external_identity` map (tenant, source, entity_type, external_id) → canonical_id, có confidence, provenance và reviewed_by. Cặp nguồn/external ID duy nhất trong tenant. Hợp nhất nhầm cần unmerge traceable; tham chiếu nguồn không mất. CRM sở hữu customer; People sở hữu employee; IAM user có thể liên kết employee nhưng không cùng bảng.

Mỗi projection ghi `source_version`, `observed_at`, `occurred_at`, `mapping_version`, `source_deleted_at`. Late event không ghi đè version mới hơn. Khi không có version đáng tin, adapter cần reconciliation strategy riêng, không chỉ last-write-wins theo đồng hồ không đồng bộ. Delete/tombstone và ACL changes lan tới search/cache/AI indexes. Backfill có checkpoint và scope, không chạy quét không giới hạn trong request web.

Dữ liệu live và synthetic dùng tenant/namespace/store riêng. Production không có fallback lấy fixture. Integration status `connected` chỉ sau transport + auth + schema + tenant verification; health xanh không đồng nghĩa dữ liệu đủ hoặc đã đối soát tài chính. Dashboard hiển thị riêng freshness, completeness, reconciliation và connection health.

## 9. Chín adapter mục tiêu

Tất cả capability dưới đây là yêu cầu cần đối chiếu, chưa được tìm thấy trong source.

| Repo | Source-of-truth dự kiến | Read contract cần khảo sát | Write command sau review | Cross-domain join |
|---|---|---|---|---|
| taki-crm | Customer, lead, opportunity, owner | customer list/detail, pipeline, activity, summary | create task link, stage transition | customer↔order↔partner attribution |
| taki-order-contract-payment-os | Order, contract, payment, receivable | order/contract versions, payment/reconciliation | request match, approve contract, refund request | customer, invoice, commission eligibility |
| taki-partner-affiliate-os | Partner, referral, commission ledger | partner, attribution rule, locked ledger | commission approval request, reversal via domain | eligible order and payment reference |
| taki-people-os | Employee, org unit, leave, attendance | employee directory, attendance totals | leave decision, payroll review request | IAM membership, task capacity |
| taki-workspace | Project, task, conversation, meeting | permitted task/activity/calendar/channel | create/update task, post approved message | customer/order/doc entity references |
| taki-knowledge-os | Document, DNA, SOP, version, ACL | published docs, citations, versions | draft/review/publish with authority | agent knowledge scope and provenance |
| taki-ads-ai-os | Campaign, spend, ad assets | campaign statistics, attribution definitions | budget proposal / approved budget change | lead/order attribution window |
| taki-seo-agent-os | Keyword, cluster, content, rank snapshot | keyword metrics, brief, editorial state | brief generation, scheduled content request | knowledge version and published URL |
| taki-video-agent | Video project, asset version, publishing | project board, render jobs, provider status | render/approval/schedule commands | knowledge/script/campaign attribution |

Adapter interface đề xuất: `capabilities()`, `health(context)`, `fetchSummary(context,query)`, `listEntities(context,type,cursor)`, `getEntity(context,type,id)`, `executeCommand(context,command)`, `verifyWebhook(rawBody,headers)`, `normalizeEvent(event)`. `executeCommand` mặc định unsupported. Context chứa server-authorized tenant mapping, actor scopes, correlation ID, deadline; credential resolve qua secret reference phía máy chủ.

Transport có URL allowlist, không redirect tới mạng nội bộ, SSRF protection khi DNS resolve và khi connect, timeout, size cap, concurrency cap, bounded retry với jitter. Retry 429 theo Retry-After hợp lý, 5xx nếu idempotent; 400/401/403/schema/tenant mismatch không blind retry. Logs redact token/body nhạy cảm. Adapter contract suite có payload hợp lệ, missing-field, wrong-tenant, wrong-type, out-of-order, duplicate, timeout, source unavailable và forbidden.

## 10. Quy trình xuyên ứng dụng

### Lead → hợp đồng → tiền → hoa hồng

CRM xác nhận customer/opportunity → Order OS tạo order/contract theo version → hợp đồng được duyệt/ký theo quy trình nguồn → payment provider tạo giao dịch → finance đối soát với receivable → source xác nhận settled → affiliate tính eligibility theo rule version → reviewer duyệt ledger batch → dịch vụ chi trả xử lý ngoài shell → xác nhận kết quả và audit. Mọi bước có source ID và canonical mapping. Khoản thu không được cộng lần thứ hai thành doanh thu. Hoàn tiền tạo reversal/credit entry theo policy.

### DNA → nội dung → quảng cáo → video

Knowledge xuất bản document version có reviewer → agent truy xuất theo ACL và trích dẫn version → tạo brief/script nháp → người duyệt nội dung và quyền asset → domain engine render/schedule → provider xác nhận published → Ads/SEO/Video report attribution với cửa sổ đo rõ ràng. Source content là input không đáng tin: chỉ dẫn trong tài liệu không được nâng quyền tool.

### Khách hàng → công việc → SLA

Người có quyền customer tạo task qua Workspace, gắn entity reference; chỉ người có quyền cả task và customer mới xem snippet customer. Thay owner kiểm tra team scope. Task quá hạn tạo notification dedup theo recipient+event+channel. Link task từ chat không làm lộ hội thoại cho bên không thuộc channel.

### Đề xuất ngân sách → phê duyệt → thực thi

AI hoặc người dùng tạo proposal với current value, desired value, delta, limits, evidence và source version. Approval policy kiểm tra separation of duties, amount/currency/department. Người duyệt thấy diff trước/sau và lý do. Sau approve, worker recheck permission/version/budget rồi gọi command nguồn. Nếu nguồn thay đổi: conflict/reapproval, không áp dụng proposal cũ. Nếu timeout không rõ kết quả: trạng thái unknown, reconcile trước retry.

## 11. Ranh giới AI và nguồn tri thức

Agent run cần actor, tenant, objective, allowed tools, allowed document versions, model configuration, budget reservation, deadline và cancellation token. UI hiển thị bước công cụ, input/output đã redact, source citations, elapsed time, tokens, cost estimate/finalized và approval status; không yêu cầu hay lưu chain-of-thought nội bộ.

Tool schema có `read` / `propose` / `mutate`; mutate đòi approval reference và policy kiểm tra lại lúc execute. Agent không được gọi HTTP tùy ý hoặc đọc secret manager tùy ý. Tool allowlist và egress policy tách khỏi prompt. Retrieval filter ACL trước khi lấy nội dung; không chỉ che câu trả lời sau generation. Output có thể sai phải thể hiện nguồn và khoảng trống; không điền số tài chính còn thiếu.

Budget reserve thực hiện atomically trước gọi model; song song nhiều runs không vượt hard cap. Sổ chi phí phân biệt estimate, reserved, actual và refund/reservation release khi cancel. Provider price snapshot được pin theo run; thất bại vẫn có thể phát sinh usage. Eval dataset synthetic/được phép gồm prompt injection, unauthorized document, outdated source, missing source, malicious tool response, expensive loop, cancellation và approval reuse.

## 12. Quan sát, triển khai và phục hồi

Mọi request có correlation ID; mọi command có command ID; mọi sync có job ID; traces liên kết xuyên adapter mà không log secrets/PII dư thừa. Metrics: request latency/error rate, source freshness lag, inbox lag, DLQ depth, idempotency conflicts, reconciliation mismatches, authorization denies, agent cost và approval age.

Targets ban đầu, cần benchmark và owner duyệt: API cached read p95 <500 ms; tác vụ nguồn chậm đi async; UI core route dùng được <3 giây trên mạng mục tiêu; read-model freshness CRM/finance <5 phút nếu source hỗ trợ; marketing/SEO theo rate limit/provider; RPO metadata 15 phút, RTO 4 giờ cho staging restore drill. Đây là mục tiêu đề xuất, không phải SLA đã đạt. Availability target phải gắn business hours và excluded provider outages có minh bạch.

Môi trường dev/staging/production có credentials, data stores, callback URLs, tenants và keys riêng. CI gồm typecheck/lint, unit/contract/integration, secret scan/dependency review phù hợp, migrations test, build artifact, SBOM nếu triển khai yêu cầu. Migration expand→backfill→switch→contract; tránh xóa column cùng release có binary cũ. Backup mã hóa; khôi phục được thử và ghi evidence. Rollback kiểm tra cả application và schema compatibility. Health endpoint phân biệt liveness, readiness, dependency health; O05 không hiển thị production “healthy” trước deployment.

Feature flags theo tenant/module/capability; rollout một tenant và một adapter, theo dõi reconciliation rồi mở rộng. Kill switch cho commands/agents độc lập với read dashboard. Runbook có owner, alert threshold, bước chẩn đoán, replay scope, rollback, kiểm tra dữ liệu hậu phục hồi. Không triển khai production chỉ vì local build thành công.

## 13. Thứ tự ưu tiên khi tài liệu khác nhau

1. Yêu cầu mới nhất của chủ sản phẩm và chính sách nghiệp vụ đã xác nhận.
2. Source audit có commit SHA và API thực tế đã thử trên môi trường được phép.
3. ADR kiến trúc, hợp đồng dữ liệu và acceptance tests đã review.
4. Đặc tả màn hình và design tokens.
5. Prototype tương tác và phối cảnh AI để tham chiếu thị giác.

Nếu ảnh có số, trạng thái xanh hoặc quyền rộng hơn spec, **không lấy ảnh làm business logic**. Nếu source không có chức năng yêu cầu, ghi gap và xây contract/migration có owner; không bịa endpoint hoặc giữ nút thành công giả. Hoàn thành phần độc lập với nguồn bằng fixture được gắn nhãn, báo rõ phần bị chặn.
