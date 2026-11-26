/**
 * Sinh docs/openapi.yaml từ các route THỰC SỰ đăng ký trên Fastify (không liệt kê tay). Mỗi route: method, path, nhóm (tag),
 * Idempotency-Key cho mutation, phản hồi lỗi chung Problem Details. Endpoint chính của đặc tả mục 19 có mô tả bổ sung.
 * Chạy: pnpm --filter @taki/api openapi
 */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { openDb } from "@taki/db";
import { fixedClock } from "@taki/domain";
import { loadConfig } from "./config";
import { buildServer } from "./server";
import "./jobs";

const DESCRIPTIONS: Record<string, string> = {
  "POST /api/v1/imports": "Nạp nguồn thành job (Idempotency-Key bắt buộc): kiểm MIME/kích thước/mã độc theo byte, cách ly khi lỗi, trích xuất + OCR đánh dấu chỗ thiếu, tạo bản nháp. Không phát hành.",
  "POST /api/v1/imports/url": "Nạp URL trong allowlist: chặn localhost/IP nội bộ/metadata, kiểm lại IP ở từng bước chuyển hướng (SSRF).",
  "POST /api/v1/documents": "Tạo tài liệu + phiên bản nháp v1 với metadata tối thiểu (trường chưa biết ghi Unknown) và grant ban đầu; không mở rộng quyền.",
  "PUT /api/v1/documents/{id}/draft": "Lưu nháp theo revision (If-Match/base_revision): 409 khi xung đột, giữ cả hai nháp; sửa bản đang chờ duyệt làm lượt duyệt cũ hết hiệu lực.",
  "POST /api/v1/versions/{id}/submit": "Gửi đúng hash để duyệt: thiếu metadata → 422; SOP phải có đồ thị hợp lệ; chụp bản bất biến.",
  "POST /api/v1/approvals/{id}/decide": "Quyết định trên đúng bản (version_hash): 409 APPROVAL_STALE khi hash khác, 403 khi tác giả tự duyệt trái chính sách hoặc không đủ quyền.",
  "POST /api/v1/releases": "Tạo lịch phát hành: chỉ bản đã duyệt, kiểm predecessor + chồng lấn + đồng thời; đến hạn đổi con trỏ hiện hành nguyên tử. Phát hành ≠ AI sẵn sàng.",
  "POST /api/v1/documents/{id}/revoke": "Thu hồi: chặn cổng phục vụ ngay, ghi nhật ký (DB + ngoài DB), tăng epoch quyền, job dọn chỉ mục/cache/bản xuất có đối soát.",
  "POST /api/v1/search": "Tìm có ACL: lọc tenant + quyền + phân loại + cổng TRƯỚC khi đọc nội dung; facet/tổng số chỉ trong quyền.",
  "POST /api/v1/answers": "Trả lời có nguồn: khẳng định gắn anchor, kiểm nguồn hỗ trợ từng khẳng định, nêu khoảng trống/mâu thuẫn; revalidate hội thoại cũ; không thực thi lệnh trong nguồn.",
  "POST /api/v1/sop-runs": "Tạo lượt chạy ghim version SOP + policy; retry cùng khoá trả cùng run.",
  "POST /api/v1/runs/{id}/steps/{step}/complete": "Hoàn tất bước: kiểm đủ bằng chứng bắt buộc và expected_revision; dấu tích checklist không thay bằng chứng.",
  "POST /api/v1/bundles/{id}/activate": "Kích hoạt gói tri thức: cần eval run đạt ngưỡng, duyệt và nguồn hợp lệ; quyền kiểm lại mỗi lần dùng.",
  "POST /api/v1/reading-assignments/{id}/ack": "Xác nhận đã đọc đúng version đang hiển thị (nonce); không ghi Đạt kiểm tra.",
  "GET /api/v1/source/{anchor_id}": "Đọc nguồn qua cổng kiểm quyền hiện tại + nhật ký thu hồi; bản không còn hiện hành có cảnh báo.",
  "GET /api/v1/files/{token}": "Tải qua gateway: kiểm quyền và thu hồi ở MỖI lần tải, không chỉ dựa thời hạn link.",
  "POST /api/v1/webhooks/{provider}": "Nhận sự kiện CRM/Workspace/People/Drive (mô phỏng): chữ ký HMAC + timestamp, inbox trước ACK, chống trùng event_id."
};

const TAGS: Record<string, string> = { library: "Kho", collections: "Kho", spaces: "Kho", imports: "Tiếp nhận", duplicates: "Tiếp nhận", connectors: "Tiếp nhận", contributions: "Tiếp nhận", documents: "Tài liệu", versions: "Tài liệu", "change-requests": "Tài liệu", approvals: "Phê duyệt", releases: "Phát hành", source: "Nguồn", files: "Nguồn", dna: "DNA", conflicts: "DNA", sops: "SOP", "sop-runs": "SOP", runs: "SOP", "sop-exceptions": "SOP", "sop-improvements": "SOP", reading: "Đọc và đào tạo", "reading-assignments": "Đọc và đào tạo", assessments: "Đọc và đào tạo", search: "Tìm kiếm và AI", answers: "Tìm kiếm và AI", conversations: "Tìm kiếm và AI", feedback: "Tìm kiếm và AI", gaps: "Tìm kiếm và AI", bundles: "Gói agent", "agent-runtime": "Gói agent", eval: "Đánh giá", "eval-runs": "Đánh giá", dashboard: "Tổng quan", "my-work": "Tổng quan", health: "Sức khoẻ kho", m: "Di động", admin: "Quản trị", audit: "Quản trị", integrations: "Quản trị", webhooks: "Sự kiện", auth: "Xác thực", me: "Xác thực", jobs: "Lõi", stream: "Lõi", members: "Lõi", reference: "Lõi", notifications: "Lõi", badges: "Lõi" };

const routes = new Map<string, Set<string>>();
const db = await openDb({});
const config = { ...loadConfig({ APP_MODE: "demo", SESSION_SECRET: "openapi-gen-0000000000", SIGNED_URL_SECRET: "openapi-gen-0000000000", VITEST: "1" } as NodeJS.ProcessEnv), pgliteDir: null, embeddedWorkers: false };
const app = await buildServer({
  db,
  clock: fixedClock("2026-11-24T02:30:00Z"),
  config,
  onRoute: (method, url) => {
    if (!url.startsWith("/api/v1/")) return;
    const p = url.replace(/:([A-Za-z_]+)/g, "{$1}");
    const set = routes.get(p) ?? new Set<string>();
    for (const m of Array.isArray(method) ? method : [method]) if (m !== "HEAD") set.add(m);
    routes.set(p, set);
  }
});
await app.ready();
await app.close();
await db.close();

const esc = (s: string) => JSON.stringify(s);
const lines: string[] = [
  "openapi: 3.1.0",
  "info:",
  "  title: TAKI Kho tri thức · DNA · SOP API nội bộ (App 06)",
  "  version: 1.0.0",
  `  description: ${esc("Hợp đồng nội bộ (đặc tả mục 19, docs/spec/api_contract.yaml), KHÔNG phải API của Google Drive, CRM, Workspace hay nhà cung cấp AI. Tenant và principal lấy từ phiên; không nhận tenant_id từ body. Mutation nhận Idempotency-Key (cùng key khác payload → 409). Sửa có revision/If-Match/expected_version (409 khi stale, 422 khi thiếu điều kiện). Lỗi Problem Details có code, thông điệp tiếng Việt, trace_id (correlation) và retryable. Sinh tự động từ route đã đăng ký: pnpm --filter @taki/api openapi.")}`,
  "servers:",
  "  - url: http://127.0.0.1:3911",
  "components:",
  "  securitySchemes:",
  "    staffSession: { type: apiKey, in: cookie, name: taki_kos_sid }",
  "    webhookSignature: { type: apiKey, in: header, name: x-taki-signature }",
  "  parameters:",
  "    IdempotencyKey: { name: Idempotency-Key, in: header, required: true, schema: { type: string, minLength: 8, maxLength: 128 } }",
  "  schemas:",
  "    Problem:",
  "      type: object",
  "      required: [type, title, status, code, detail, request_id, trace_id, retryable]",
  "      properties:",
  "        type: { type: string }",
  "        title: { type: string }",
  "        status: { type: integer }",
  "        code: { type: string, description: 'VERSION_CONFLICT, APPROVAL_STALE, SEGREGATION_VIOLATION, METADATA_INCOMPLETE, SOP_GRAPH_INVALID, EVIDENCE_INSUFFICIENT, FILE_REJECTED, URL_BLOCKED, OVERRIDE_FORBIDDEN, NOT_READY, RELEASE_OVERLAP, REVOKED, LEGAL_HOLD, MAINTENANCE, OUTCOME_UNKNOWN, TOOL_DENIED, ...' }",
  "        detail: { type: string }",
  "        request_id: { type: string }",
  "        trace_id: { type: string }",
  "        retryable: { type: boolean }",
  "        field_errors: { type: object, additionalProperties: { type: string } }",
  "        current_version: { type: integer }",
  "        safe_context: { type: object }",
  "    Envelope:",
  "      type: object",
  "      properties:",
  "        data: {}",
  "        page: { type: object, properties: { next_cursor: { type: [string, 'null'] }, limit: { type: integer }, total: { type: [integer, 'null'] } } }",
  "        meta: { type: object, description: 'request_id, trace_id, mode, as_of, freshness, completeness, definition_version, scope, warnings, missing_reasons' }",
  "  responses:",
  "    Error: { description: Problem Details, content: { application/problem+json: { schema: { $ref: '#/components/schemas/Problem' } } } }",
  "paths:"
];
for (const p of [...routes.keys()].sort()) {
  lines.push(`  ${esc(p)}:`);
  for (const m of [...routes.get(p)!].sort()) {
    const key = `${m} ${p}`;
    const seg = p.replace(/^\/api\/v1\//, "").split("/")[0];
    const isPortal = false;
    const isHook = p.startsWith("/api/v1/webhooks/");
    const isPublic = /\/auth\/(session|mfa|demo-info|logout|recover)$/.test(p) || p === "/api/v1/health";
    lines.push(`    ${m.toLowerCase()}:`);
    lines.push(`      tags: [${esc(TAGS[seg] ?? "Lõi")}]`);
    lines.push(`      summary: ${esc(DESCRIPTIONS[key] ?? key)}`);
    const params = [...p.matchAll(/\{([A-Za-z_]+)\}/g)].map((x) => x[1]);
    const plist = params.map((n) => `{ name: ${n}, in: path, required: true, schema: { type: string } }`);
    if (m !== "GET" && !isHook && !isPortal && !isPublic) plist.push("{ $ref: '#/components/parameters/IdempotencyKey' }");
    if (plist.length) lines.push(`      parameters: [${plist.join(", ")}]`);
    lines.push(`      security: [${isHook ? "{ webhookSignature: [] }" : isPortal ? "{ portalSession: [] }" : isPublic ? "{}" : "{ staffSession: [] }"}]`);
    if (m !== "GET") lines.push("      requestBody: { required: false, content: { application/json: { schema: { type: object } } } }");
    lines.push("      responses:");
    lines.push("        '200': { description: OK, content: { application/json: { schema: { $ref: '#/components/schemas/Envelope' } } } }");
    lines.push("        default: { $ref: '#/components/responses/Error' }");
  }
}
const out = resolve(import.meta.dirname, "../../../docs/openapi.yaml");
writeFileSync(out, `${lines.join("\n")}\n`);
console.log(`Đã sinh ${out}: ${routes.size} đường dẫn, ${[...routes.values()].reduce((a, s) => a + s.size, 0)} thao tác`);
