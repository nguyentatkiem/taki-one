/**
 * Sinh docs/openapi.yaml từ các route THỰC SỰ đăng ký trên Fastify (không liệt kê tay). Mỗi route: method, path, nhóm (tag),
 * Idempotency-Key cho mutation nhân viên, phản hồi lỗi chung Problem Details. Endpoint chính của đặc tả mục 15 có mô tả bổ sung.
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
  "POST /api/v1/orders/from-opportunity": "Tạo đơn nháp từ cơ hội thắng + báo giá đã chấp nhận (snapshot). Khoá tenant + source_system + opportunity_id + won_occurrence_id: gửi lại trả cùng order_id.",
  "POST /api/v1/orders/{id}/confirm": "Xác nhận đơn: kiểm tra tổng, thuế, báo giá còn hiệu lực, quyền; lưu snapshot bất biến + hash.",
  "POST /api/v1/order-adjustments": "Đề nghị điều chỉnh/huỷ phần chưa thực hiện; gắn entity_version, lý do; 409 khi stale, 422 khi thiếu điều kiện.",
  "POST /api/v1/approvals/{id}/decisions": "Quyết định duyệt gắn expected_version + content_hash; người đề nghị không tự duyệt; 409 APPROVAL_STALE khi có bản mới.",
  "POST /api/v1/contracts/{id}/versions": "Lưu nháp hợp đồng (optimistic locking); nội dung đã gửi duyệt/ký thay đổi thì tạo phiên bản mới + hash mới.",
  "POST /api/v1/signature-envelopes": "Tạo yêu cầu ký theo bản đã duyệt (hash khớp); timeout → Unknown, tra cứu request key trước khi tạo lại.",
  "POST /api/v1/payment-requests": "Tạo yêu cầu thu (không tạo tiền) dùng tài khoản nhận đang hiệu lực đã xác minh.",
  "POST /api/v1/allocations": "Ghi đề xuất/phân bổ theo quyền; khoá khoản thu; không vượt số khả dụng (kể cả giữ chỗ).",
  "POST /api/v1/refund-requests": "Tạo yêu cầu hoàn, giữ chỗ số tiền ngay; tổng hoàn thành công + đang xử lý không vượt số có thể hoàn.",
  "POST /api/v1/refund-requests/{id}/execute": "Thực hiện hoàn sau duyệt (người thực hiện khác người duyệt, MFA); timeout → Unknown, tra soát trước khi thử lại.",
  "POST /api/v1/webhooks/{provider}": "Nhận webhook: xác thực chữ ký HMAC + timestamp, kiểm tra merchant account, lưu inbox trước ACK, chống trùng event_id."
};

const TAGS: Record<string, string> = { orders: "Đơn hàng", "order-adjustments": "Đơn hàng", crm: "Đơn hàng", contracts: "Hợp đồng", "contract-templates": "Hợp đồng", "signature-envelopes": "Hợp đồng", "payment-requests": "Thu tiền", payments: "Thu tiền", receipts: "Thu tiền", allocations: "Thu tiền", installments: "Thu tiền", "receiving-accounts": "Thu tiền", "receiving-account-versions": "Thu tiền", reconciliation: "Đối soát", statements: "Đối soát", exceptions: "Đối soát", payouts: "Đối soát", receivables: "Công nợ", reminders: "Công nợ", refunds: "Hoàn tiền", "refund-requests": "Hoàn tiền", disputes: "Hoàn tiền", invoices: "Chứng từ", "invoice-requests": "Chứng từ", handoff: "Bàn giao", "fulfillment-requests": "Bàn giao", portal: "Cổng khách", "portal-links": "Cổng khách", approvals: "Phê duyệt", dashboard: "Tổng quan", "my-work": "Tổng quan", reports: "Báo cáo", "period-closes": "Báo cáo", exports: "Báo cáo", "agent-runs": "AI", ai: "AI", automation: "AI", admin: "Quản trị", integrations: "Quản trị", webhooks: "Webhook", auth: "Xác thực", me: "Xác thực", documents: "Tài liệu" };

const routes = new Map<string, Set<string>>();
const db = await openDb({});
const config = { ...loadConfig({ APP_MODE: "demo", SESSION_SECRET: "openapi-gen-0000000000", SIGNED_URL_SECRET: "openapi-gen-0000000000", VITEST: "1" } as NodeJS.ProcessEnv), pgliteDir: null, embeddedWorkers: false };
const app = await buildServer({
  db,
  clock: fixedClock("2026-11-23T02:30:00Z"),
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
  "  title: TAKI Đơn hàng · Hợp đồng · Thanh toán API nội bộ",
  "  version: 1.0.0",
  `  description: ${esc("Hợp đồng nội bộ đề xuất (đặc tả mục 15), KHÔNG phải API của ngân hàng hay nhà cung cấp ký. Tiền là chuỗi decimal. Tenant và actor lấy từ phiên. Mutation nhận Idempotency-Key (cùng key khác payload → 409). Thay phiên bản nhận expected_version (409 khi stale, 422 khi thiếu điều kiện). Sinh tự động từ route đã đăng ký: pnpm --filter @taki/api openapi.")}`,
  "servers:",
  "  - url: http://127.0.0.1:3891",
  "components:",
  "  securitySchemes:",
  "    staffSession: { type: apiKey, in: cookie, name: taki_ocp_sid }",
  "    portalSession: { type: apiKey, in: cookie, name: taki_portal_sid }",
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
  "        code: { type: string, description: 'VERSION_CONFLICT, APPROVAL_STALE, SEGREGATION_VIOLATION, LIMIT_EXCEEDED, GATE_FAILED, TAX_NOT_CONFIGURED, QUOTE_NOT_ACCEPTED, SCHEDULE_MISMATCH, INSUFFICIENT_AVAILABLE, EVIDENCE_INSUFFICIENT, OUTCOME_UNKNOWN, ...' }",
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
    const isPortal = p.startsWith("/api/v1/portal/");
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
