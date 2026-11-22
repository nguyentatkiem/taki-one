/**
 * Tiện ích dùng chung cho route nhóm G1 (S02-S07): quyền theo từng project, tên người dùng, độ mới kết nối,
 * registry capability, bộ 40 câu hỏi DNA, chuẩn hoá domain. Chỉ nhóm G1 sửa file này.
 */
import { DomainError, ROLES, permissionsForRoles, type Permission } from "@taki/contracts";
import { checkUrl, freshnessOf } from "@taki/domain";
import type { Queryable } from "@taki/db";
import { projectAllowed, rolesFor, type Ctx, type MembershipRow } from "../../context";
import { todayLocal } from "../../lib/metrics";

export type Freshness = "fresh" | "delayed" | "stale" | "unknown";

/** Membership của người đang gọi trong tenant hiện tại (đọc lại mỗi request). */
export async function membershipOf(ctx: Ctx): Promise<MembershipRow> {
  const m = (await ctx.q<MembershipRow>("SELECT id, roles, project_ids, project_roles, status FROM memberships WHERE user_id = $1", [ctx.user.id]))[0];
  if (!m || m.status !== "active") throw new DomainError("FORBIDDEN_SCOPE", "Bạn không còn là thành viên hoạt động của doanh nghiệp này");
  return m;
}

/** Quyền tính theo vai trò của chính project đó (vai trò có thể khác nhau theo project). null = vai trò gốc. */
export function permsFor(m: MembershipRow, projectId: string | null): Set<Permission> {
  return permissionsForRoles(rolesFor(m, projectId));
}

export function roleLabels(roles: string[]): string[] {
  return roles.map((r) => ROLES[r]?.label ?? r);
}

export function requirePerm(perms: Set<Permission>, p: Permission, msg?: string) {
  if (!perms.has(p)) throw new DomainError("FORBIDDEN_SCOPE", msg ?? "Bạn không có quyền thực hiện thao tác này", { context: { missing_permission: p } });
}

/** Cần ít nhất một trong các quyền. */
export function requireAny(ctx: Ctx, ...ps: Permission[]) {
  if (!ps.some((p) => ctx.has(p))) throw new DomainError("FORBIDDEN_SCOPE", "Bạn không có quyền thực hiện thao tác này", { context: { missing_permission: ps.join(" | ") } });
}

export interface ProjectRow {
  id: string; name: string; industry: string; description: string | null; status: string; timezone: string; owner_user_id: string | null; brand_id: string | null;
  onboarding: Record<string, any>; created_at: Date; updated_at: Date; archived_at: Date | null; archived_reason: string | null; version: number;
}

/** Project trong tenant (RLS) và trong phạm vi membership; ngoài phạm vi → 404 không lộ tên (T001). */
export async function projectInScope(ctx: Ctx, id: string, m?: MembershipRow): Promise<{ project: ProjectRow; membership: MembershipRow }> {
  const mem = m ?? (await membershipOf(ctx));
  if (!projectAllowed(mem, id)) throw new DomainError("NOT_FOUND");
  const p = (await ctx.q<ProjectRow>("SELECT id, name, industry, description, status, timezone, owner_user_id, brand_id, onboarding, created_at, updated_at, archived_at, archived_reason, version FROM projects WHERE id = $1", [id]))[0];
  if (!p) throw new DomainError("NOT_FOUND");
  return { project: p, membership: mem };
}

/** Tên hiển thị người dùng (bảng users là bảng hệ thống, chỉ lấy id + name). */
export async function userNames(ctx: Ctx, ids: (string | null | undefined)[]): Promise<Map<string, string>> {
  const list = [...new Set(ids.filter((x): x is string => Boolean(x)))];
  if (!list.length) return new Map();
  const r = await ctx.db.system.query<{ id: string; name: string }>("SELECT id, name FROM users WHERE id = ANY($1)", [list]);
  return new Map(r.rows.map((u) => [u.id, u.name]));
}

/** Độ mới theo data_through và độ trễ kỳ vọng; token hết hạn/thu hồi luôn là stale; chưa nối là unknown. */
export function connectionFreshness(ctx: Ctx, c: { status: string; data_through: string | null; expected_lag_days: number }): Freshness {
  if (c.status === "expired" || c.status === "revoked") return "stale";
  if (c.status === "not_connected" || c.status === "pending_auth") return "unknown";
  return freshnessOf(c.data_through, todayLocal(ctx), c.expected_lag_days);
}

export function today(ctx: Ctx): string {
  return todayLocal(ctx);
}

export const CMS_PROVIDERS = ["wordpress", "shopify", "webflow"] as const;
export const OAUTH_PROVIDERS = ["gsc", "ga4", "gsc_bigquery"] as const;
export const PROVIDERS = ["gsc", "gsc_bigquery", "ga4", "crm", "wordpress", "shopify", "webflow", "serp_provider", "keyword_provider", "backlink_provider", "crux", "pagespeed", "indexnow", "bing_wmt", "ai_visibility", "local_profile", "catalog_feed"] as const;

export const PROVIDER_NAME: Record<string, string> = {
  gsc: "Google Search Console", gsc_bigquery: "GSC BigQuery export", ga4: "Google Analytics 4", crm: "CRM", wordpress: "WordPress", shopify: "Shopify", webflow: "Webflow",
  serp_provider: "Nhà cung cấp SERP", keyword_provider: "Nhà cung cấp từ khoá", backlink_provider: "Nhà cung cấp backlink", crux: "CrUX / PageSpeed Insights", pagespeed: "PageSpeed",
  indexnow: "IndexNow", bing_wmt: "Bing Webmaster Tools", ai_visibility: "AI visibility sampler", local_profile: "Hồ sơ địa phương", catalog_feed: "Catalog feed"
};

/** Cách kết nối theo provider: OAuth (Google), form secret/API key (cần vault), hoặc nhập file. */
export const CONNECT_METHOD: Record<string, "oauth" | "secret" | "import"> = {
  gsc: "oauth", gsc_bigquery: "oauth", ga4: "oauth", crm: "import", wordpress: "secret", shopify: "secret", webflow: "secret", serp_provider: "secret", keyword_provider: "secret",
  backlink_provider: "secret", crux: "secret", pagespeed: "secret", indexnow: "secret", bing_wmt: "secret", ai_visibility: "secret", local_profile: "secret", catalog_feed: "import"
};

/** Scope đọc tối thiểu ghi nhận khi kết nối minh hoạ (không phải danh sách scope chính thức). */
export const DEMO_READ_SCOPES: Record<string, string[]> = { gsc: ["webmasters.readonly"], gsc_bigquery: ["bigquery.readonly"], ga4: ["analytics.readonly"] };

/**
 * Registry capability theo provider. documentation_ref trỏ vào docs/spec/docs/07_sources.md.
 * Mặc định mọi capability là unknown cho tới khi có contract test thật; write = khả năng ghi lên hệ thống đích.
 */
export const CAPABILITY_REGISTRY: Record<string, { capability: string; write: boolean; doc: string | null; note?: string }[]> = {
  gsc: [
    { capability: "search_analytics.read", write: false, doc: "R03" },
    { capability: "url_inspection.read", write: false, doc: "R04", note: "Trạng thái bản trong index, không phải live test" },
    { capability: "sitemaps.submit", write: true, doc: "R03" },
    { capability: "ai_features_report.read", write: false, doc: "R10", note: "Giao diện có báo cáo không đồng nghĩa API đã có" }
  ],
  gsc_bigquery: [{ capability: "bulk_export.read", write: false, doc: "R05", note: "Không có lịch sử trước ngày bật export" }],
  ga4: [{ capability: "run_report", write: false, doc: "R06" }],
  wordpress: [
    { capability: "posts.create_draft", write: true, doc: "R07" },
    { capability: "posts.publish", write: true, doc: "R07" },
    { capability: "posts.schedule", write: true, doc: "R07" },
    { capability: "seo_plugin_fields.write", write: true, doc: "R07", note: "Trường của plugin SEO phải xác minh riêng" },
    { capability: "remote_marker.meta", write: true, doc: null }
  ],
  shopify: [{ capability: "content.write", write: true, doc: null, note: "Adapter bổ sung cần contract test trước live" }],
  webflow: [{ capability: "content.write", write: true, doc: null, note: "Adapter bổ sung cần contract test trước live" }],
  crm: [{ capability: "leads.read", write: false, doc: null }, { capability: "orders.read", write: false, doc: null }],
  indexnow: [{ capability: "indexnow.submit", write: true, doc: "R09", note: "Nhận thông báo không có nghĩa đã crawl/index" }],
  bing_wmt: [{ capability: "ai_performance.read", write: false, doc: "R11" }, { capability: "url_submission", write: true, doc: "R18" }],
  crux: [{ capability: "field_data.read", write: false, doc: "R08" }],
  pagespeed: [{ capability: "lab_run", write: false, doc: "R08" }],
  serp_provider: [{ capability: "serp.fetch", write: false, doc: null, note: "Theo license nhà cung cấp" }],
  keyword_provider: [{ capability: "volume.read", write: false, doc: null }],
  backlink_provider: [{ capability: "backlinks.read", write: false, doc: null }],
  ai_visibility: [{ capability: "model_api.sample", write: false, doc: null, note: "Model API khác giao diện AI của người dùng" }],
  local_profile: [{ capability: "profile.read", write: false, doc: null }, { capability: "review_reply.send", write: true, doc: null }],
  catalog_feed: [{ capability: "feed.read", write: false, doc: null }]
};

export function isWriteCapability(provider: string, capability: string): boolean {
  const reg = CAPABILITY_REGISTRY[provider]?.find((c) => c.capability === capability);
  if (reg) return reg.write;
  return /\.(write|publish|schedule|submit|send|create_draft)$|^posts\.|_submission$/.test(capability);
}

/**
 * Vô hiệu kế hoạch ghi phụ thuộc chưa thực thi của một website (changeset trước khi chạy + lệnh đang chờ).
 * Dùng khi thu hồi kết nối CMS hoặc capability ghi bị hạ cấp (docs/01_product.md mục 6).
 */
export async function invalidateWritePlans(q: Queryable, siteId: string, reason: string, now: string): Promise<{ changesets: number; commands: number }> {
  const cs = await q.query<{ id: string }>(
    "UPDATE changesets SET status = 'invalidated', updated_at = $2 WHERE site_id = $1 AND status IN ('draft','preflight_failed','ready','awaiting_approval','approved','queued') RETURNING id",
    [siteId, now]
  );
  const ids = cs.rows.map((r) => r.id);
  let commands = 0;
  if (ids.length) {
    await q.query("UPDATE changeset_approvals SET state = 'invalidated' WHERE changeset_id = ANY($1) AND state IN ('approved','pending')", [ids]);
    const c = await q.query<{ id: string }>("UPDATE action_commands SET state = 'cancelled', last_error = $2, updated_at = $3 WHERE changeset_id = ANY($1) AND state IN ('proposed','validated','awaiting_approval','approved','queued') RETURNING id", [ids, reason, now]);
    commands = c.rows.length;
  }
  return { changesets: ids.length, commands };
}

/** Chuẩn hoá domain: chỉ kiểm tra cú pháp + chặn host nội bộ/IP. KHÔNG chứng minh quyền sở hữu. */
export function normalizeDomain(raw: string): { ok: true; host: string } | { ok: false; reason: string } {
  let s = String(raw ?? "").trim().toLowerCase();
  if (!s) return { ok: false, reason: "Chưa nhập tên miền" };
  s = s.replace(/^[a-z]+:\/\//, "").split(/[/?#]/)[0].replace(/\.$/, "");
  if (s.includes("@")) return { ok: false, reason: "Tên miền không được chứa thông tin đăng nhập (user@)" };
  if (s.includes(":")) return { ok: false, reason: "Không nhập cổng (port) hoặc địa chỉ IPv6; chỉ nhập tên miền" };
  let host: string;
  try {
    host = new URL(`https://${s}/`).hostname.toLowerCase();
  } catch {
    return { ok: false, reason: "Tên miền không đúng cú pháp" };
  }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return { ok: false, reason: "Không dùng địa chỉ IP; nhập tên miền công khai" };
  if (host === "localhost" || /\.(localhost|local|internal|lan|intranet|corp|home|test|invalid)$/.test(host)) return { ok: false, reason: `Host nội bộ ${host} không được dùng (không crawl URL nội bộ)` };
  if (!/^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(host)) return { ok: false, reason: "Tên miền không đúng cú pháp (ví dụ: vidu.vn)" };
  const g = checkUrl(`https://${host}/`, { allowedHosts: [host] });
  if (!g.ok) return { ok: false, reason: g.reason };
  return { ok: true, host };
}

export const MODULES = ["content", "technical", "international", "ai_visibility", "experiments", "commerce", "local"] as const;

/** Bộ 40 câu hỏi nạp DNA ngành và doanh nghiệp (docs/spec/docs/03_agents_playbooks.md mục 5). */
export const DNA_QUESTIONS: [string, string][] = [
  ["Doanh nghiệp và mục tiêu", "Doanh nghiệp bán gì, cho ai, ở đâu, theo mô hình nào?"], ["Doanh nghiệp và mục tiêu", "Ba mục tiêu kinh doanh quan trọng nhất trong 6-12 tháng là gì?"], ["Doanh nghiệp và mục tiêu", "SEO phục vụ thu lead, bán hàng, tuyển dụng hay giảm chi phí hỗ trợ?"], ["Doanh nghiệp và mục tiêu", "Sản phẩm nào có biên lợi nhuận và năng lực phục vụ phù hợp?"], ["Doanh nghiệp và mục tiêu", "Ai chịu trách nhiệm phê duyệt từng loại quyết định?"],
  ["Khách hàng và hành trình mua", "Người tìm kiếm, người dùng và người trả tiền có giống nhau không?"], ["Khách hàng và hành trình mua", "Sự kiện nào khiến khách bắt đầu tìm giải pháp?"], ["Khách hàng và hành trình mua", "Các câu hỏi và phản đối thường gặp trước mua là gì?"], ["Khách hàng và hành trình mua", "Chu kỳ mua, mức cân nhắc và người ảnh hưởng?"], ["Khách hàng và hành trình mua", "Nhóm nào cần loại khỏi chiến lược vì không phù hợp?"],
  ["Sản phẩm, giá và nguồn chứng cứ", "Tính năng, giới hạn, điều kiện và bảo hành theo tài liệu nào?"], ["Sản phẩm, giá và nguồn chứng cứ", "Giá nào đang hiệu lực, ở thị trường nào?"], ["Sản phẩm, giá và nguồn chứng cứ", "Có dữ liệu thử nghiệm, nghiên cứu, chứng nhận hay case thật nào được phép công bố?"], ["Sản phẩm, giá và nguồn chứng cứ", "Lợi thế nào đã được chứng minh, lợi thế nào mới là giả định?"], ["Sản phẩm, giá và nguồn chứng cứ", "Ai là chuyên gia xác minh?"],
  ["Chuyển đổi và tài chính", "Lead hợp lệ, qualified lead, khách mới và đơn xác nhận được định nghĩa thế nào?"], ["Chuyển đổi và tài chính", "CRM nào là nguồn chuẩn?"], ["Chuyển đổi và tài chính", "Tỷ lệ chốt tính trên cohort nào?"], ["Chuyển đổi và tài chính", "Hủy/hoàn tiền, thuế, ghi nhận doanh thu và tiền thu xử lý ra sao?"], ["Chuyển đổi và tài chính", "Chi phí SEO gồm những khoản nào và phân bổ theo kỳ nào?"],
  ["Nội dung và thương hiệu", "Giọng văn, thuật ngữ bắt buộc và thuật ngữ cấm?"], ["Nội dung và thương hiệu", "Nội dung nào cần reviewer chuyên môn?"], ["Nội dung và thương hiệu", "Có tác giả thật và profile chuyên gia không?"], ["Nội dung và thương hiệu", "Có ảnh/video/case nào có quyền sử dụng?"], ["Nội dung và thương hiệu", "Nội dung nào không được công khai hoặc chỉ dùng nội bộ?"],
  ["Website và vận hành", "Domain/CMS/hosting/CDN nào đang dùng?"], ["Website và vận hành", "Có staging và backup không?"], ["Website và vận hành", "Quy tắc URL, locale, taxonomy và canonical hiện tại?"], ["Website và vận hành", "Có migration, redesign, incident hoặc vấn đề index trước đây?"], ["Website và vận hành", "Những đường dẫn không được tự động sửa là gì?"],
  ["Nguồn lực và quyền tự động", "Mỗi tháng writer/editor/expert duyệt được bao nhiêu?"], ["Nguồn lực và quyền tự động", "Chi phí tối đa cho AI, SERP, crawl/render?"], ["Nguồn lực và quyền tự động", "Loại thay đổi nào được tự động, loại nào phải duyệt?"], ["Nguồn lực và quyền tự động", "Ai nhận cảnh báo và trực xử lý?"], ["Nguồn lực và quyền tự động", "Điều kiện dừng hoặc rollback là gì?"],
  ["Hiểu ngành và kiểm chứng", "Những hiểu lầm nguy hiểm phổ biến trong ngành?"], ["Hiểu ngành và kiểm chứng", "Tình huống nào phải nói \"cần chuyên gia\"?"], ["Hiểu ngành và kiểm chứng", "Các tổ chức/nguồn chính thức nào đáng tin?"], ["Hiểu ngành và kiểm chứng", "Các claim có thời hạn và phải rà soát định kỳ?"], ["Hiểu ngành và kiểm chứng", "Bộ 20 câu hỏi kiểm tra kiến thức có đáp án chuẩn do ai duyệt?"]
];

/** Tạo đủ 40 câu hỏi DNA cho project (chỉ chèn câu còn thiếu). */
export async function ensureDnaQuestions(q: Queryable, tenantId: string, projectId: string, now: string, answers: Map<number, string> = new Map(), ownerId: string | null = null): Promise<number> {
  const existing = new Set((await q.query<{ question_no: number }>("SELECT question_no FROM knowledge_answers WHERE project_id = $1", [projectId])).rows.map((r) => Number(r.question_no)));
  let created = 0;
  for (let i = 0; i < DNA_QUESTIONS.length; i++) {
    const no = i + 1;
    if (existing.has(no)) continue;
    const [section, question] = DNA_QUESTIONS[i];
    const answer = answers.get(no) ?? null;
    await q.query(
      "INSERT INTO knowledge_answers (id, tenant_id, project_id, question_no, section, question, answer, source_document_id, owner_user_id, confirmation, updated_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,NULL,$8,$9,$10,1)",
      [`kqa_${projectId}_${no}`, tenantId, projectId, no, section, question, answer, answer ? ownerId : null, answer ? "draft" : "missing", now]
    );
    created++;
  }
  return created;
}

/** Chủ đề tri thức (cây không gian tri thức ở S05). Suy ra từ loại tài liệu nếu chưa gán. */
export const TOPICS = ["business", "product", "customer", "expert", "voice", "other"] as const;
export const TOPIC_LABEL: Record<string, string> = { business: "Doanh nghiệp", product: "Sản phẩm", customer: "Khách hàng", expert: "Chuyên gia", voice: "Giọng văn", other: "Khác" };
export function topicOf(kind: string, topic: string | null | undefined): string {
  if (topic) return topic;
  const map: Record<string, string> = { product_doc: "product", price_list: "product", policy: "business", case_study: "business", expert_qa: "expert", faq: "customer", sales_script: "customer", glossary: "voice", brand_guide: "voice", research: "customer", web_page: "other", other: "other" };
  return map[kind] ?? "other";
}

/** Cắt chuỗi hiển thị. */
export function excerpt(s: string | null | undefined, n = 280): string | null {
  if (s === null || s === undefined) return null;
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}
