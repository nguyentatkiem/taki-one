/**
 * Sinh docs/openapi.yaml từ các route THỰC SỰ đăng ký trên Fastify (không liệt kê tay). Mỗi route: method, path, nhóm (tag),
 * Idempotency-Key cho mutation, phản hồi lỗi chung Problem Details. 16 endpoint của api_contract.yaml (đặc tả mục 16) có mô tả bổ sung.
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
  "POST /api/v1/partner-applications": "ApplicationCreate (Idempotency-Key bắt buộc): tạo hồ sơ Draft; không tự Active.",
  "POST /api/v1/applications/{id}/decisions": "ApplicationDecision: quyết định trên đúng expected_revision (409 khi bản cũ); hồ sơ nhạy cảm người lập không tự duyệt; duyệt hồ sơ chưa đồng nghĩa membership Active.",
  "POST /api/v1/policies/{id}/publish": "PolicyPublish: 202 scheduled; chặn chồng hiệu lực cùng phạm vi và thiếu phê duyệt; đơn đã khoá giữ policy snapshot.",
  "POST /api/v1/referral-links": "ReferralLinkCreate: token ngẫu nhiên không PII; đích chỉ thuộc landing allowlist (chặn open redirect).",
  "POST /api/v1/referrals": "ReferralCreate: 202 tiếp nhận; tra trùng phía máy chủ, không lộ hồ sơ hay owner trong CRM.",
  "POST /api/v1/attributions/{id}/decisions": "AttributionDecision: revision mới bất biến + bút toán bù khi tiền đổi; người quyết định độc lập; expected_revision.",
  "POST /api/v1/source-events": "SourceEvent có chữ ký producer (X-Source-Signature, X-Source-Producer, X-Source-Account): tenant theo producer mapping; inbox chống trùng; sự kiện sai thứ tự chờ predecessor; 202 received, xử lý nền.",
  "GET /api/v1/commission-ledger": "LedgerPage: bút toán theo quyền (partner_id, period, cursor); không đổi số dư.",
  "POST /api/v1/statements": "StatementCreate: bảng kê Draft là snapshot bút toán + hash.",
  "POST /api/v1/statements/{id}/responses": "StatementResponse: xác nhận hoặc khiếu nại đúng expected_hash; không coi offline là đã xác nhận.",
  "POST /api/v1/payout-batches": "BatchCreate: Draft, net có thể chưa xác định, CHƯA reserve.",
  "POST /api/v1/payout-batches/{id}/submit": "BatchSubmit: kiểm điều kiện (khấu trừ, chứng từ, tài khoản), reserve nguyên tử, chốt hash.",
  "POST /api/v1/payout-batches/{id}/approve": "BatchApprove: đúng hash, người lập không tự duyệt (maker/checker).",
  "POST /api/v1/payout-batches/{id}/dispatch": "BatchDispatch: chỉ gửi yêu cầu sang App 05 với external_ref; HTTP 200 không phải Đã chi; timeout → Unknown, tra cứu trước khi gửi lại.",
  "GET /api/v1/payout-lines/{id}/status": "PayoutStatus: trạng thái theo nguồn + as_of.",
  "POST /api/v1/disputes": "DisputeCreate: 201 Open; không sửa tiền trực tiếp.",
  "POST /api/v1/webhooks/{provider}": "Nhận callback CRM/App 05 (mô phỏng): chữ ký HMAC + timestamp, inbox trước ACK, chống trùng event_id, kiểm version."
};

const TAGS: Record<string, string> = { partners: "Đối tác", "partner-applications": "Đối tác", applications: "Đối tác", memberships: "Đối tác", agreements: "Đối tác", programs: "Chương trình", policies: "Chương trình", tiers: "Chương trình", campaigns: "Công cụ giới thiệu", assets: "Công cụ giới thiệu", "referral-links": "Công cụ giới thiệu", coupons: "Công cụ giới thiệu", r: "Công cụ giới thiệu", referrals: "Lead và ghi nhận", leads: "Lead và ghi nhận", "lead-cases": "Lead và ghi nhận", attribution: "Lead và ghi nhận", attributions: "Lead và ghi nhận", orders: "Đơn và hoa hồng", "commission-ledger": "Đơn và hoa hồng", ledger: "Đơn và hoa hồng", refunds: "Đơn và hoa hồng", recoverables: "Đơn và hoa hồng", releases: "Đơn và hoa hồng", periods: "Đối soát", statements: "Đối soát", disputes: "Đối soát", adjustments: "Đối soát", "payout-batches": "Chi trả", "payout-lines": "Chi trả", "payout-settings": "Chi trả", "payout-profiles": "Chi trả", risk: "Chất lượng kênh", reports: "Chất lượng kênh", dashboard: "Tổng quan", ai: "Trợ lý AI", search: "Tổng quan", portal: "Cổng đối tác", admin: "Quản trị", audit: "Quản trị", integrations: "Quản trị", "source-events": "Sự kiện nguồn", sandbox: "Sự kiện nguồn", webhooks: "Sự kiện nguồn", auth: "Xác thực", me: "Xác thực", jobs: "Lõi", stream: "Lõi", members: "Lõi", reference: "Lõi", notifications: "Lõi", badges: "Lõi", health: "Lõi" };

const routes = new Map<string, Set<string>>();
const db = await openDb({});
const config = { ...loadConfig({ APP_MODE: "demo", SESSION_SECRET: "openapi-gen-0000000000", SIGNED_URL_SECRET: "openapi-gen-0000000000", VITEST: "1" } as NodeJS.ProcessEnv), pgliteDir: null, embeddedWorkers: false };
const app = await buildServer({
  db,
  clock: fixedClock("2026-11-24T03:00:00Z"),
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
  "  title: TAKI Đối tác · CTV · Affiliate API nội bộ (App 10)",
  "  version: 1.0.0",
  `  description: ${esc("Hợp đồng nội bộ (đặc tả mục 16, docs/spec/api_contract.yaml), KHÔNG phải API của CRM, App 05 hay ngân hàng. Tenant và principal lấy từ phiên (nhân viên) hoặc phiên cổng (đối tác, chỉ /api/v1/portal/*); không nhận tenant_id hay partner_id của phiên từ body. Mutation nhận Idempotency-Key (cùng key khác payload → 409). Sửa có revision/If-Match/expected_version (409 khi stale, 422 khi thiếu điều kiện). Lỗi Problem Details có code, thông điệp tiếng Việt, trace_id (correlation) và retryable. Sinh tự động từ route đã đăng ký: pnpm --filter @taki/api openapi.")}`,
  "servers:",
  "  - url: http://127.0.0.1:3931",
  "components:",
  "  securitySchemes:",
  "    staffSession: { type: apiKey, in: cookie, name: taki_pos_sid }",
  "    portalSession: { type: apiKey, in: cookie, name: taki_pos_psid }",
  "    sourceSignature: { type: apiKey, in: header, name: X-Source-Signature }",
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
  "        code: { type: string, description: 'VALIDATION_FAILED, CONSENT_REQUIRED, TERMS_NOT_ACCEPTED, MEMBERSHIP_INACTIVE, URL_BLOCKED, POLICY_OVERLAP, ATTRIBUTION_LOCKED, PENDING_DATA, REFUND_EXCEEDS_BASIS, INSUFFICIENT_BALANCE, PAYOUT_BLOCKED, PROFILE_UNVERIFIED, PERIOD_LOCKED, VERSION_CONFLICT, APPROVAL_STALE, SEGREGATION_VIOLATION, IDEMPOTENCY_CONFLICT, OUTCOME_UNKNOWN, TOOL_DENIED, ...' }",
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
    const segs = p.replace(/^\/api\/v1\//, "").split("/");
    const seg = segs[0] === "portal" ? "portal" : segs[0];
    const isPortal = p.startsWith("/api/v1/portal/") && !p.startsWith("/api/v1/portal/auth/session") && !p.startsWith("/api/v1/portal/auth/logout");
    const isSource = p === "/api/v1/source-events" && m === "POST";
    const isHook = p.startsWith("/api/v1/webhooks/");
    const isPublic = /\/auth\/(session|mfa|demo-info|logout|recover)$/.test(p) || p === "/api/v1/health" || p.startsWith("/api/v1/r/");
    lines.push(`    ${m.toLowerCase()}:`);
    lines.push(`      tags: [${esc(TAGS[seg] ?? "Lõi")}]`);
    lines.push(`      summary: ${esc(DESCRIPTIONS[key] ?? key)}`);
    const params = [...p.matchAll(/\{([A-Za-z_]+)\}/g)].map((x) => x[1]);
    const plist = params.map((n) => `{ name: ${n}, in: path, required: true, schema: { type: string } }`);
    if (m !== "GET" && !isHook && !isPublic) plist.push("{ $ref: '#/components/parameters/IdempotencyKey' }");
    if (plist.length) lines.push(`      parameters: [${plist.join(", ")}]`);
    lines.push(`      security: [${isHook ? "{ webhookSignature: [] }" : isSource ? "{ sourceSignature: [] }" : isPortal ? "{ portalSession: [] }" : isPublic ? "{}" : "{ staffSession: [] }"}]`);
    if (m !== "GET") lines.push("      requestBody: { required: false, content: { application/json: { schema: { type: object } } } }");
    lines.push("      responses:");
    lines.push("        '200': { description: OK, content: { application/json: { schema: { $ref: '#/components/schemas/Envelope' } } } }");
    lines.push("        default: { $ref: '#/components/responses/Error' }");
  }
}
const out = resolve(import.meta.dirname, "../../../docs/openapi.yaml");
writeFileSync(out, `${lines.join("\n")}\n`);
console.log(`Đã sinh ${out}: ${routes.size} đường dẫn, ${[...routes.values()].reduce((a, s) => a + s.size, 0)} thao tác`);
