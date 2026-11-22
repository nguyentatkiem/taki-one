/**
 * S02 Danh mục website (/projects) và S03 Khởi tạo dự án SEO (/projects/new).
 * - Chỉ trả project trong tenant (RLS) và trong phạm vi membership; quyền tính theo vai trò của từng project.
 * - Lưu trữ là đặt status archived + freeze tự động hoá + huỷ job đang chờ; KHÔNG xoá lịch sử.
 * - Wizard lưu nháp từng bước vào projects.onboarding (jsonb) với expected_version; tạo site/locale/kết nối/
 *   năng lực/câu hỏi DNA/mục tiêu nháp trong MỘT transaction. Domain chỉ kiểm tra cú pháp, chưa xác minh sở hữu.
 * - Không cộng Domain property và URL-prefix property thành hai website: danh mục đếm theo site.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, zReason } from "@taki/contracts";
import { checkUrl, newId } from "@taki/domain";
import { sha256 } from "@taki/domain/hash";
import { projectAllowed, rolesFor, type Ctx, type MembershipRow } from "../../context";
import type { ServerDeps } from "../../server";
import { iso, pageOf, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion } from "../../lib/scope";
import {
  CAPABILITY_REGISTRY, CMS_PROVIDERS, MODULES, PROVIDERS, PROVIDER_NAME, connectionFreshness, ensureDnaQuestions, membershipOf, normalizeDomain, permsFor, projectInScope, requirePerm, roleLabels, userNames,
  type Freshness, type ProjectRow
} from "./g1-shared";

const zDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Ngày dạng YYYY-MM-DD");
const zMonth = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Tháng dạng YYYY-MM");

function validTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const zProjectInfo = z.strictObject({
  name: z.string().trim().min(3, "Tên dự án tối thiểu 3 ký tự").max(120),
  industry: z.string().trim().min(3, "Nhập ngành hoặc lĩnh vực").max(200),
  business_model: z.string().trim().max(120).optional(),
  description: z.string().trim().max(1000).optional(),
  products: z.array(z.string().trim().min(2).max(80)).max(10).default([]),
  personas: z.array(z.string().trim().min(2).max(80)).max(6).default([]),
  market: z.string().trim().min(2, "Chọn thị trường").max(80),
  locale: z.string().regex(/^[a-z]{2}-[A-Z]{2}$/, "Ngôn ngữ dạng vi-VN"),
  timezone: z.string().min(3).max(64).refine(validTimezone, "Múi giờ không hợp lệ"),
  brand_id: z.string().max(64).nullable().optional()
});

const zLocale = z.strictObject({
  locale: z.string().regex(/^[a-z]{2}-[A-Z]{2}$/, "Ngôn ngữ dạng vi-VN"),
  market: z.string().trim().min(2).max(80),
  path_prefix: z.string().regex(/^\/([a-z0-9-]+\/)*$/, "Tiền tố đường dẫn dạng / hoặc /en/"),
  currency: z.string().regex(/^[A-Z]{3}$/, "Mã tiền tệ 3 chữ"),
  is_default: z.boolean()
});

const zWebsite = z.strictObject({
  domain: z.string().trim().min(3).max(253),
  cms_type: z.enum(["none", "wordpress", "shopify", "webflow", "headless", "static"]),
  verification_method: z.enum(["dns_txt", "html_file", "gsc_domain_property"]),
  locales: z.array(zLocale).min(1, "Cần ít nhất một ngôn ngữ").max(6),
  priority_urls: z.array(z.string().url("URL không hợp lệ").max(500)).max(20).default([]),
  modules: z.array(z.enum(MODULES)).max(MODULES.length).default(["content", "technical"])
});

const zConnections = z.strictObject({ providers: z.array(z.enum(PROVIDERS)).max(10), notes: z.string().trim().max(500).optional() });

const zRole = z.number().int().min(0).max(5000);
const zKpi = z.strictObject({
  month: zMonth,
  capacity: z.strictObject({ writer: zRole, editor: zRole, expert: zRole, technical: zRole.optional(), developer: zRole.optional(), publisher: zRole.optional() }),
  goals: z.array(z.strictObject({
    metric_key: z.string().regex(/^[a-z0-9_]{3,60}$/, "Mã chỉ số chữ thường, số, gạch dưới"),
    label: z.string().trim().min(3).max(160),
    unit: z.string().trim().min(1).max(20),
    baseline: z.number().min(0).nullable(),
    target: z.number().positive("Target phải lớn hơn 0"),
    period_start: zDate,
    period_end: zDate
  })).max(8).default([])
});

const zKnowledge = z.strictObject({ answers: z.array(z.strictObject({ question_no: z.number().int().min(1).max(40), answer: z.string().trim().min(1).max(4000) })).max(40) });
const zBaseline = z.strictObject({ crawl_run_id: z.string().max(80).nullable(), skipped_reason: z.string().trim().max(300).optional() });

const STEP_ORDER = ["project", "website", "connections", "kpi", "knowledge", "baseline"] as const;
const zOnboardingPatch = z.discriminatedUnion("step", [
  z.strictObject({ step: z.literal("project"), expected_version: z.number().int(), current_step: z.number().int().min(1).max(7), data: zProjectInfo }),
  z.strictObject({ step: z.literal("website"), expected_version: z.number().int(), current_step: z.number().int().min(1).max(7), data: zWebsite }),
  z.strictObject({ step: z.literal("connections"), expected_version: z.number().int(), current_step: z.number().int().min(1).max(7), data: zConnections }),
  z.strictObject({ step: z.literal("kpi"), expected_version: z.number().int(), current_step: z.number().int().min(1).max(7), data: zKpi }),
  z.strictObject({ step: z.literal("knowledge"), expected_version: z.number().int(), current_step: z.number().int().min(1).max(7), data: zKnowledge }),
  z.strictObject({ step: z.literal("baseline"), expected_version: z.number().int(), current_step: z.number().int().min(1).max(7), data: zBaseline })
]);

const RANK_PROMISE = /(top\s*\d+|\btop\b|thứ hạng|xếp hạng|\brank|vị trí\s*\d|position)/i;

const GROUP_OF = (provider: string): "gsc" | "ga4" | "cms" | "crm" | "other" =>
  provider === "gsc" || provider === "gsc_bigquery" ? "gsc" : provider === "ga4" ? "ga4" : (CMS_PROVIDERS as readonly string[]).includes(provider) ? "cms" : provider === "crm" ? "crm" : "other";

const FRESH_RANK: Record<Freshness, number> = { fresh: 0, unknown: 1, delayed: 2, stale: 3 };

interface ConnRow { id: string; project_id: string; site_id: string | null; provider: string; label: string; status: string; mode: string; account_ref: string | null; data_through: string | null; expected_lag_days: number; last_sync_at: Date | null; completeness: string }
interface SiteRow { id: string; project_id: string; domain: string; verified: boolean; verification_method: string | null; cms_type: string; default_locale: string; modules: string[]; status: string; allowed_hosts: string[] }

/** Dựng view danh mục cho một tập project (đã lọc phạm vi). Không trả credential. */
async function portfolio(ctx: Ctx, m: MembershipRow, projects: (ProjectRow & { brand: string | null })[]) {
  const ids = projects.map((p) => p.id);
  if (!ids.length) return [];
  const sites = await ctx.q<SiteRow>("SELECT id, project_id, domain, verified, verification_method, cms_type, default_locale, modules, status, allowed_hosts FROM sites WHERE project_id = ANY($1) ORDER BY created_at, id", [ids]);
  const siteIds = sites.map((s) => s.id);
  const [locales, conns, issues, alerts, policies, members] = await Promise.all([
    siteIds.length ? ctx.q<{ site_id: string; locale: string; market: string | null; is_default: boolean; currency: string; path_prefix: string }>("SELECT site_id, locale, market, is_default, currency, path_prefix FROM site_locales WHERE site_id = ANY($1) ORDER BY is_default DESC, locale", [siteIds]) : Promise.resolve([]),
    ctx.q<ConnRow>("SELECT id, project_id, site_id, provider, label, status, mode, account_ref, data_through::text, expected_lag_days, last_sync_at, completeness FROM connections WHERE project_id = ANY($1) ORDER BY created_at, id", [ids]),
    ctx.q<{ site_id: string; n: number }>("SELECT site_id, count(*)::int AS n FROM technical_issues WHERE project_id = ANY($1) AND status IN ('open','reopened','in_progress') GROUP BY site_id", [ids]),
    ctx.q<{ project_id: string; n: number; high: number }>("SELECT project_id, count(*)::int AS n, count(*) FILTER (WHERE severity IN ('critical','high'))::int AS high FROM alerts WHERE project_id = ANY($1) AND status = 'open' GROUP BY project_id", [ids]),
    siteIds.length ? ctx.q<{ site_id: string; autonomy_level: string; name: string }>("SELECT site_id, autonomy_level, name FROM automation_policies WHERE site_id = ANY($1) AND state = 'active'", [siteIds]) : Promise.resolve([]),
    ctx.q<MembershipRow & { user_id: string }>("SELECT id, user_id, roles, project_ids, project_roles, status FROM memberships WHERE status = 'active'")
  ]);
  const names = await userNames(ctx, projects.map((p) => p.owner_user_id));
  return projects.map((p) => {
    const perms = permsFor(m, p.id);
    const humanMembers = members.filter((x) => !x.roles.includes("ai_service") && projectAllowed(x, p.id));
    const pSites = sites.filter((s) => s.project_id === p.id).map((s) => {
      const sc = conns.filter((c) => c.site_id === s.id);
      const view = (c: ConnRow) => ({ id: c.id, provider: c.provider, label: c.label, status: c.status, mode: c.mode, account_ref: c.account_ref, data_through: c.data_through, freshness: connectionFreshness(ctx, c), last_sync_at: iso(c.last_sync_at) });
      const gscConns = sc.filter((c) => GROUP_OF(c.provider) === "gsc");
      // Domain property ưu tiên làm nguồn tổng; URL-prefix chồng lấn chỉ để tham chiếu, không cộng.
      const primaryGsc = gscConns.find((c) => (c.account_ref ?? "").startsWith("sc-domain:")) ?? gscConns[0] ?? null;
      const cms = sc.find((c) => GROUP_OF(c.provider) === "cms") ?? null;
      const ga4 = sc.find((c) => c.provider === "ga4") ?? null;
      const crm = conns.find((c) => c.project_id === p.id && c.provider === "crm") ?? null;
      const policy = policies.find((x) => x.site_id === s.id) ?? null;
      return {
        id: s.id,
        domain: s.domain,
        verified: s.verified,
        verification_method: s.verification_method,
        cms_type: s.cms_type,
        default_locale: s.default_locale,
        locales: locales.filter((l) => l.site_id === s.id).map(({ site_id: _s, ...l }) => l),
        modules: s.modules,
        status: s.status,
        open_issues: issues.find((i) => i.site_id === s.id)?.n ?? 0,
        autonomy_level: policy?.autonomy_level ?? null,
        policy_name: policy?.name ?? null,
        connections: {
          gsc: primaryGsc ? { ...view(primaryGsc), property_count: gscConns.length, properties: gscConns.map((c) => ({ id: c.id, account_ref: c.account_ref, type: (c.account_ref ?? "").startsWith("sc-domain:") ? "domain" : "url_prefix", status: c.status })), note: gscConns.length > 1 ? `${gscConns.length} property của cùng website (Domain và URL-prefix chồng lấn): dùng Domain property, không cộng thành hai website` : null } : null,
          ga4: ga4 ? view(ga4) : null,
          cms: cms ? view(cms) : null,
          crm: crm ? view(crm) : null
        },
        freshness: primaryGsc ? connectionFreshness(ctx, primaryGsc) : ("unknown" as Freshness),
        data_through: primaryGsc?.data_through ?? null
      };
    });
    const ob = p.onboarding ?? {};
    return {
      id: p.id,
      name: p.name,
      industry: p.industry,
      description: p.description,
      brand: p.brand,
      status: p.status,
      timezone: p.timezone,
      owner: p.owner_user_id ? { id: p.owner_user_id, name: names.get(p.owner_user_id) ?? p.owner_user_id } : null,
      created_at: iso(p.created_at),
      updated_at: iso(p.updated_at),
      archived_at: iso(p.archived_at),
      archived_reason: p.archived_reason,
      version: p.version,
      onboarding: { current_step: typeof ob.current_step === "number" ? ob.current_step : null, step: ob.step ?? null, completed: ob.completed === true || ob.step === "done", provisioned: Boolean(ob.provisioned), missing: Array.isArray(ob.missing) ? ob.missing : [] },
      sites: pSites,
      open_alerts: alerts.find((a) => a.project_id === p.id)?.n ?? 0,
      high_alerts: alerts.find((a) => a.project_id === p.id)?.high ?? 0,
      open_issues: pSites.reduce((s, x) => s + x.open_issues, 0),
      members_count: humanMembers.length,
      my_roles: roleLabels(rolesFor(m, p.id)),
      is_current: ctx.project?.id === p.id,
      can: { manage: perms.has("project.manage"), open: p.status !== "archived", members: perms.has("member.read") }
    };
  });
}

const zList = z.object({
  q: z.string().trim().max(200).optional(),
  status: z.enum(["open", "all", "active", "setup", "paused", "archived"]).optional(),
  cms: z.string().max(20).optional(),
  market: z.string().max(20).optional(),
  cursor: z.string().max(400).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional()
});

export async function registerProjects(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/projects", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("project.read");
    const m = await membershipOf(ctx);
    const f = zList.parse(req.query ?? {});
    const status = f.status ?? "open";
    const rows = (await ctx.q<ProjectRow & { brand: string | null }>(
      "SELECT p.id, p.name, p.industry, p.description, p.status, p.timezone, p.owner_user_id, p.brand_id, p.onboarding, p.created_at, p.updated_at, p.archived_at, p.archived_reason, p.version, b.name AS brand FROM projects p LEFT JOIN brands b ON b.id = p.brand_id ORDER BY p.created_at, p.id"
    )).filter((p) => projectAllowed(m, p.id));
    const archivedCount = rows.filter((p) => p.status === "archived").length;
    const setupCount = rows.filter((p) => p.status === "setup").length;
    const byStatus = rows.filter((p) => (status === "all" ? true : status === "open" ? p.status !== "archived" : p.status === status));
    let items = await portfolio(ctx, m, byStatus);
    const q = f.q?.toLowerCase();
    if (q) items = items.filter((p) => [p.name, p.industry, p.brand ?? "", ...p.sites.flatMap((s) => [s.domain, s.cms_type])].some((x) => x.toLowerCase().includes(q)));
    if (f.cms) items = items.filter((p) => p.sites.some((s) => s.cms_type === f.cms));
    if (f.market) items = items.filter((p) => p.sites.some((s) => s.locales.some((l) => l.locale === f.market) || s.default_locale === f.market));
    const brands = await ctx.q<{ id: string; name: string }>("SELECT id, name FROM brands ORDER BY name");
    const scopeKey = `${ctx.tenant.id}:projects:${JSON.stringify({ status, q: f.q ?? null, cms: f.cms ?? null, market: f.market ?? null })}`;
    const pg = pageOf(items, f.cursor, f.limit ?? 100, scopeKey);
    const allSites = items.flatMap((p) => p.sites);
    const connected = allSites.filter((s) => s.data_through);
    const worst = allSites.reduce<Freshness>((w, s) => (FRESH_RANK[s.freshness] > FRESH_RANK[w] ? s.freshness : w), "fresh");
    const minThrough = connected.length ? connected.map((s) => s.data_through as string).sort()[0] : null;
    const warnings = ["Danh mục đếm theo website: một website có thể có nhiều property GSC (Domain và URL-prefix), không cộng thành hai website"];
    for (const p of items) for (const s of p.sites) if (s.freshness === "stale" || s.freshness === "delayed") warnings.push(`${s.domain}: dữ liệu GSC tới ${s.data_through ?? "chưa rõ"} (${s.freshness === "stale" ? "cũ" : "trễ"})`);
    return sendOk(reply, {
      items: pg.items,
      brands,
      summary: { projects: items.length, sites: allSites.length, archived: archivedCount, setup: setupCount, markets: [...new Set(allSites.flatMap((s) => s.locales.map((l) => l.locale)))], cms: [...new Set(allSites.map((s) => s.cms_type))] },
      can_create: permsFor(m, null).has("project.manage")
    }, ctx.meta({ data_through: minThrough, freshness: allSites.length ? worst : "unknown", completeness: "complete", definition_version: "portfolio_v1", warnings }), { page: pg.page });
  });

  app.get("/api/v1/projects/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("project.read");
    const { project, membership } = await projectInScope(ctx, (req.params as { id: string }).id);
    const brand = project.brand_id ? (await ctx.q<{ name: string }>("SELECT name FROM brands WHERE id = $1", [project.brand_id]))[0]?.name ?? null : null;
    const [view] = await portfolio(ctx, membership, [{ ...project, brand }]);
    const perms = permsFor(membership, project.id);
    let members: unknown[] | null = null;
    if (perms.has("member.read")) {
      const ms = (await ctx.q<MembershipRow & { user_id: string }>("SELECT id, user_id, roles, project_ids, project_roles, status FROM memberships WHERE status = 'active' ORDER BY created_at, id")).filter((x) => !x.roles.includes("ai_service") && projectAllowed(x, project.id));
      const names = await userNames(ctx, ms.map((x) => x.user_id));
      members = ms.map((x) => ({ user_id: x.user_id, name: names.get(x.user_id) ?? x.user_id, roles: roleLabels(rolesFor(x, project.id)), scope: x.project_ids ? "Chỉ dự án được giao" : "Mọi dự án của doanh nghiệp" }));
    }
    const audit = perms.has("audit.read")
      ? (await ctx.q("SELECT id, actor_name, actor_type, action, summary, occurred_at FROM audit_events WHERE project_id = $1 OR (object_type = 'project' AND object_id = $1) ORDER BY occurred_at DESC LIMIT 12", [project.id])).map((a: any) => ({ ...a, occurred_at: iso(a.occurred_at) }))
      : null;
    const crawls = (await ctx.q("SELECT id, site_id, mode, state, max_urls, fetcher, created_at FROM crawl_runs WHERE project_id = $1 ORDER BY created_at DESC LIMIT 5", [project.id])).map((c: any) => ({ ...c, created_at: iso(c.created_at) }));
    const ob = project.onboarding ?? {};
    return sendOk(reply, {
      ...view,
      onboarding_detail: perms.has("project.manage") || project.status === "setup" ? { current_step: ob.current_step ?? null, steps: ob.steps ?? {}, provisioned: ob.provisioned ?? null, completed: ob.completed === true || ob.step === "done", started_at: ob.started_at ?? null, mode: ob.mode ?? null } : null,
      members,
      audit,
      crawl_runs: crawls
    }, ctx.meta({ definition_version: "portfolio_v1", completeness: "complete" }));
  });

  app.get("/api/v1/projects/:id/archive-preview", async (req, reply) => {
    const ctx = req.ctx;
    const { project, membership } = await projectInScope(ctx, (req.params as { id: string }).id);
    requirePerm(permsFor(membership, project.id), "project.manage");
    const [jobs, changesets, schedules, conns, kept] = await Promise.all([
      ctx.q<{ queue: string; state: string; n: number }>("SELECT queue, state, count(*)::int AS n FROM jobs WHERE tenant_id = $1 AND project_id = $2 AND state IN ('queued','running') GROUP BY queue, state ORDER BY queue", [ctx.tenant.id, project.id]),
      ctx.q<{ status: string; n: number }>("SELECT status, count(*)::int AS n FROM changesets WHERE project_id = $1 AND status IN ('draft','preflight_failed','ready','awaiting_approval','approved','queued','executing','unknown','reconciling') GROUP BY status", [project.id]),
      ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM schedules WHERE project_id = $1 AND state IN ('planned','approved','scheduled_local','accepted_remote')", [project.id]),
      ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM connections WHERE project_id = $1 AND status = 'connected'", [project.id]),
      ctx.q<{ content: number; audit: number; sites: number }>("SELECT (SELECT count(*)::int FROM content_items WHERE project_id = $1) AS content, (SELECT count(*)::int FROM audit_events WHERE project_id = $1) AS audit, (SELECT count(*)::int FROM sites WHERE project_id = $1) AS sites", [project.id])
    ]);
    const queued = jobs.filter((j) => j.state === "queued").reduce((s, j) => s + j.n, 0);
    const running = jobs.filter((j) => j.state === "running").reduce((s, j) => s + j.n, 0);
    const unknown = changesets.filter((c) => ["executing", "unknown", "reconciling"].includes(c.status)).reduce((s, c) => s + c.n, 0);
    return sendOk(reply, {
      project: { id: project.id, name: project.name, status: project.status, version: project.version },
      jobs,
      changesets,
      effects: [
        `${queued} job đang chờ sẽ bị huỷ (không chạy nữa)`,
        running ? `${running} job đang chạy sẽ hoàn tất lượt hiện tại, không tạo lượt mới` : "Không có job đang chạy",
        "Bật dừng tự động hoá (freeze) cấp dự án: không ghi CMS mới; bài đã đăng không bị gỡ",
        unknown ? `${unknown} lệnh đang chờ đối soát vẫn tiếp tục đối soát để biết kết quả thật` : "Không có lệnh đang đối soát",
        `${schedules[0]?.n ?? 0} lịch đăng còn hiệu lực sẽ không được thực thi khi dự án lưu trữ`,
        `${conns[0]?.n ?? 0} kết nối giữ nguyên credential trong vault; thu hồi riêng ở màn Kết nối nếu cần`,
        `Giữ toàn bộ lịch sử: ${kept[0]?.sites ?? 0} website, ${kept[0]?.content ?? 0} nội dung, ${kept[0]?.audit ?? 0} sự kiện audit. Không xoá dữ liệu`
      ],
      can_restore: true
    }, ctx.meta());
  });

  const zPatch = z.strictObject({
    expected_version: z.number().int(),
    name: z.string().trim().min(3).max(120).optional(),
    description: z.string().trim().max(1000).nullable().optional(),
    industry: z.string().trim().min(3).max(200).optional(),
    timezone: z.string().min(3).max(64).refine(validTimezone, "Múi giờ không hợp lệ").optional(),
    status: z.enum(["active", "paused", "archived"]).optional(),
    reason: zReason.optional()
  });

  app.patch("/api/v1/projects/:id", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /projects/:id", async () => {
      const ctx = req.ctx;
      const id = (req.params as { id: string }).id;
      const { project, membership } = await projectInScope(ctx, id);
      requirePerm(permsFor(membership, project.id), "project.manage");
      const body = zPatch.parse(req.body ?? {});
      assertVersion(project.version, body.expected_version, "Dự án");
      const now = ctx.nowIso();
      const to = body.status ?? project.status;
      if (to === "archived" && project.status !== "archived" && !body.reason) throw new DomainError("VALIDATION_FAILED", "Lưu trữ dự án cần lý do", { fieldErrors: { reason: "Cần ghi lý do tối thiểu 5 ký tự" } });
      if (project.status === "archived" && to !== "archived" && !body.reason) throw new DomainError("VALIDATION_FAILED", "Khôi phục dự án cần lý do", { fieldErrors: { reason: "Cần ghi lý do tối thiểu 5 ký tự" } });
      if (project.status === "setup" && body.status && body.status !== "archived") throw new DomainError("CONFLICT", "Dự án đang khởi tạo: hoàn tất wizard trước khi đổi trạng thái");
      const out = await ctx.tx(async (q) => {
        const effects: Record<string, number> = {};
        const next = {
          name: body.name ?? project.name,
          description: body.description === undefined ? project.description : body.description,
          industry: body.industry ?? project.industry,
          timezone: body.timezone ?? project.timezone
        };
        if (to === "archived" && project.status !== "archived") {
          const jobs = await q.query<{ id: string }>("UPDATE jobs SET state = 'cancelled', last_error = $3, updated_at = $4 WHERE tenant_id = $1 AND project_id = $2 AND state = 'queued' RETURNING id", [ctx.tenant.id, project.id, `Dự án đã lưu trữ: ${body.reason}`, now]);
          effects.cancelled_jobs = jobs.rows.length;
          const frz = newId("frz");
          await q.query("INSERT INTO automation_freezes (id, tenant_id, scope_type, scope_id, reason, frozen_by, frozen_at, active) VALUES ($1,$2,'project',$3,$4,$5,$6,true)", [frz, ctx.tenant.id, project.id, `Lưu trữ dự án: ${body.reason}`, ctx.user.id, now]);
          effects.freeze_created = 1;
          await q.query("UPDATE projects SET status = 'archived', archived_at = $2, archived_reason = $3, name = $4, description = $5, industry = $6, timezone = $7, updated_at = $2, version = version + 1 WHERE id = $1", [project.id, now, body.reason, next.name, next.description, next.industry, next.timezone]);
          await ctx.audit(q, { action: "project.archive", object_type: "project", object_id: project.id, summary: `Lưu trữ dự án ${project.name}: ${body.reason}. Huỷ ${effects.cancelled_jobs} job đang chờ, bật freeze cấp dự án; giữ toàn bộ lịch sử`, before: { status: project.status }, after: { status: "archived" } });
        } else if (project.status === "archived" && to !== "archived") {
          const lifted = await q.query<{ id: string }>("UPDATE automation_freezes SET active = false, lifted_by = $2, lifted_at = $3, lift_reason = $4 WHERE scope_type = 'project' AND scope_id = $1 AND active AND reason LIKE 'Lưu trữ dự án:%' RETURNING id", [project.id, ctx.user.id, now, `Khôi phục dự án: ${body.reason}`]);
          effects.freezes_lifted = lifted.rows.length;
          await q.query("UPDATE projects SET status = $2, archived_at = NULL, archived_reason = NULL, name = $3, description = $4, industry = $5, timezone = $6, updated_at = $7, version = version + 1 WHERE id = $1", [project.id, to, next.name, next.description, next.industry, next.timezone, now]);
          await ctx.audit(q, { action: "project.restore", object_type: "project", object_id: project.id, summary: `Khôi phục dự án ${project.name}: ${body.reason}. Job đã huỷ không tự chạy lại`, before: { status: "archived" }, after: { status: to } });
        } else {
          await q.query("UPDATE projects SET status = $2, name = $3, description = $4, industry = $5, timezone = $6, updated_at = $7, version = version + 1 WHERE id = $1", [project.id, to, next.name, next.description, next.industry, next.timezone, now]);
          await ctx.audit(q, { action: "project.update", object_type: "project", object_id: project.id, summary: `Cập nhật thiết lập dự án ${next.name}`, before: { name: project.name, industry: project.industry, timezone: project.timezone, status: project.status }, after: { ...next, status: to } });
        }
        return effects;
      });
      return { status: 200, body: { data: { id: project.id, status: to, version: project.version + 1, effects: out }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ---------- S03: wizard ----------
  app.post("/api/v1/sites/verify", async (req, reply) => {
    const ctx = req.ctx;
    const m = await membershipOf(ctx);
    if (!permsFor(m, null).has("project.manage") && !ctx.has("project.manage")) throw new DomainError("FORBIDDEN_SCOPE", "Cần quyền quản lý dự án", { context: { missing_permission: "project.manage" } });
    const body = z.strictObject({ domain: z.string().max(300), method: z.enum(["dns_txt", "html_file", "gsc_domain_property"]).optional(), project_id: z.string().max(80).optional() }).parse(req.body ?? {});
    const n = normalizeDomain(body.domain);
    if (!n.ok) return sendOk(reply, { syntax_ok: false, reason: n.reason, host: null, ownership: "not_checked" }, ctx.meta());
    const dup = (await ctx.q<{ id: string; project_id: string }>("SELECT id, project_id FROM sites WHERE domain = $1 AND status <> 'archived'", [n.host]))[0];
    const dupVisible = dup && projectAllowed(m, dup.project_id);
    const method = body.method ?? "dns_txt";
    const token = `taki-site-verification=${sha256(`${ctx.tenant.id}:${n.host}`).slice(0, 32)}`;
    const instructions: Record<string, string> = {
      dns_txt: `Thêm bản ghi TXT tại ${n.host} với giá trị ${token}`,
      html_file: `Đặt file https://${n.host}/taki-verify.txt chứa ${token}`,
      gsc_domain_property: `Chứng minh quyền qua Domain property sc-domain:${n.host} đã xác minh trong Search Console sau khi kết nối OAuth`
    };
    return sendOk(reply, {
      syntax_ok: true,
      host: n.host,
      also_consider: n.host.startsWith("www.") ? n.host.slice(4) : `www.${n.host}`,
      duplicate: dup ? { exists: true, in_your_scope: Boolean(dupVisible), site_id: dupVisible ? dup.id : null } : { exists: false, in_your_scope: false, site_id: null },
      ownership: "pending_verification",
      method,
      token,
      instructions: instructions[method],
      note: ctx.config.appMode === "demo" ? "Bản demo không truy vấn DNS/HTTP; quyền sở hữu giữ trạng thái chờ xác minh. Kiểm tra cú pháp không phải bằng chứng sở hữu, chưa được ghi CMS." : "Chưa có bộ xác minh sở hữu live: giữ trạng thái chờ xác minh."
    }, ctx.meta());
  });

  app.post("/api/v1/projects", async (req, reply) =>
    withIdempotency(req, reply, "POST /projects", async () => {
      const ctx = req.ctx;
      const m = await membershipOf(ctx);
      requirePerm(permsFor(m, null), "project.manage", "Cần quyền quản lý dự án ở cấp doanh nghiệp để tạo dự án mới");
      const data = zProjectInfo.parse(req.body ?? {});
      if (data.brand_id && !(await ctx.q("SELECT id FROM brands WHERE id = $1", [data.brand_id]))[0]) throw new DomainError("VALIDATION_FAILED", "Thương hiệu không thuộc doanh nghiệp", { fieldErrors: { brand_id: "Không tìm thấy" } });
      const id = newId("prj");
      const now = ctx.nowIso();
      const onboarding = { current_step: 2, completed: false, provisioned: null, steps: { project: data }, started_by: ctx.user.id, started_at: now, mode: ctx.config.appMode };
      await ctx.tx(async (q) => {
        await q.query(
          "INSERT INTO projects (id, tenant_id, brand_id, name, industry, description, status, timezone, owner_user_id, onboarding, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,$6,'setup',$7,$8,$9,$10,$10,1)",
          [id, ctx.tenant.id, data.brand_id ?? null, data.name, data.industry, data.description ?? null, data.timezone, ctx.user.id, JSON.stringify(onboarding), now]
        );
        // Membership giới hạn theo dự án: thêm dự án mới vào phạm vi của người tạo để tiếp tục được wizard.
        if (m.project_ids) await q.query("UPDATE memberships SET project_ids = array_append(project_ids, $2), updated_at = $3, version = version + 1 WHERE id = $1 AND NOT ($2 = ANY(project_ids))", [m.id, id, now]);
        await ctx.audit(q, { action: "project.create_draft", object_type: "project", object_id: id, summary: `Bắt đầu khởi tạo dự án ${data.name} (nháp)`, after: { name: data.name, industry: data.industry, market: data.market } });
      });
      return { status: 201, body: { data: { id, status: "setup", version: 1, onboarding }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.patch("/api/v1/projects/:id/onboarding", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /projects/:id/onboarding", async () => {
      const ctx = req.ctx;
      const { project, membership } = await projectInScope(ctx, (req.params as { id: string }).id);
      requirePerm(permsFor(membership, project.id), "project.manage");
      const body = zOnboardingPatch.parse(req.body ?? {});
      if (project.status !== "setup") throw new DomainError("CONFLICT", "Dự án đã hoàn tất khởi tạo; sửa ở màn tương ứng");
      assertVersion(project.version, body.expected_version, "Bản nháp khởi tạo");
      const ob = project.onboarding ?? {};
      if (ob.provisioned && ["website", "connections", "kpi", "knowledge"].includes(body.step)) throw new DomainError("CONFLICT", "Đã tạo hồ sơ website; sửa website, kết nối, KPI và câu hỏi DNA ở màn tương ứng sau khi hoàn tất");
      let data: unknown = body.data;
      if (body.step === "website") {
        const w = body.data;
        const n = normalizeDomain(w.domain);
        if (!n.ok) throw new DomainError("VALIDATION_FAILED", n.reason, { fieldErrors: { "data.domain": n.reason } });
        const hosts = [n.host, n.host.startsWith("www.") ? n.host.slice(4) : `www.${n.host}`];
        for (const u of w.priority_urls) {
          const g = checkUrl(u, { allowedHosts: hosts });
          if (!g.ok) throw new DomainError("SCOPE_UNSAFE", `URL ưu tiên ngoài phạm vi website: ${g.reason}`, { fieldErrors: { "data.priority_urls": g.reason }, context: { url: u } });
        }
        if (w.locales.filter((l) => l.is_default).length !== 1) throw new DomainError("VALIDATION_FAILED", "Cần đúng một ngôn ngữ mặc định", { fieldErrors: { "data.locales": "Chọn một ngôn ngữ mặc định" } });
        const dup = (await ctx.q("SELECT id FROM sites WHERE domain = $1", [n.host]))[0];
        if (dup) throw new DomainError("CONFLICT", "Tên miền đã thuộc một website khác trong doanh nghiệp", { fieldErrors: { "data.domain": "Đã tồn tại" } });
        data = { ...w, domain: n.host };
      }
      if (body.step === "kpi") {
        for (const g of body.data.goals) {
          if (RANK_PROMISE.test(`${g.metric_key} ${g.label}`)) throw new DomainError("POLICY_REJECTED", "Mục tiêu không được là cam kết thứ hạng hoặc TOP; dùng chỉ số kinh doanh hoặc khối lượng triển khai", { fieldErrors: { "data.goals": g.label } });
          if (g.period_end < g.period_start) throw new DomainError("VALIDATION_FAILED", "Kỳ kết thúc trước kỳ bắt đầu", { fieldErrors: { "data.goals": g.label } });
        }
      }
      if (body.step === "project" && body.data.brand_id && !(await ctx.q("SELECT id FROM brands WHERE id = $1", [body.data.brand_id]))[0]) throw new DomainError("VALIDATION_FAILED", "Thương hiệu không thuộc doanh nghiệp", { fieldErrors: { "data.brand_id": "Không tìm thấy" } });
      if (body.step === "baseline" && body.data.crawl_run_id) {
        const cr = (await ctx.q("SELECT id FROM crawl_runs WHERE id = $1 AND project_id = $2", [body.data.crawl_run_id, project.id]))[0];
        if (!cr) throw new DomainError("NOT_FOUND", "Không tìm thấy lần crawl của dự án này");
      }
      const steps = { ...(ob.steps ?? {}), [body.step]: data };
      const nextOb = { ...ob, steps, current_step: body.current_step, last_saved_step: body.step, last_saved_at: ctx.nowIso() };
      const p = body.step === "project" ? body.data : null;
      await ctx.tx(async (q) => {
        await q.query(
          "UPDATE projects SET onboarding = $2, name = coalesce($3, name), industry = coalesce($4, industry), timezone = coalesce($5, timezone), description = coalesce($6, description), brand_id = CASE WHEN $8 THEN $7 ELSE brand_id END, updated_at = $9, version = version + 1 WHERE id = $1",
          [project.id, JSON.stringify(nextOb), p?.name ?? null, p?.industry ?? null, p?.timezone ?? null, p?.description ?? null, p?.brand_id ?? null, Boolean(p && p.brand_id !== undefined), ctx.nowIso()]
        );
        await ctx.audit(q, { action: "project.onboarding_save", object_type: "project", object_id: project.id, summary: `Lưu nháp bước ${STEP_ORDER.indexOf(body.step) + 1} (${body.step}) của wizard khởi tạo` });
      });
      return { status: 200, body: { data: { id: project.id, version: project.version + 1, onboarding: nextOb }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Tạo website, ngôn ngữ, kết nối (chưa nối, demo), năng lực, câu hỏi DNA và mục tiêu nháp trong MỘT transaction. */
  app.post("/api/v1/projects/:id/onboarding/provision", async (req, reply) =>
    withIdempotency(req, reply, "POST /projects/:id/onboarding/provision", async () => {
      const ctx = req.ctx;
      const { project, membership } = await projectInScope(ctx, (req.params as { id: string }).id);
      requirePerm(permsFor(membership, project.id), "project.manage");
      const body = z.strictObject({ expected_version: z.number().int() }).parse(req.body ?? {});
      if (project.status !== "setup") throw new DomainError("CONFLICT", "Dự án không ở trạng thái khởi tạo");
      assertVersion(project.version, body.expected_version, "Bản nháp khởi tạo");
      const ob = project.onboarding ?? {};
      if (ob.provisioned) throw new DomainError("CONFLICT", "Hồ sơ website đã được tạo");
      const info = zProjectInfo.safeParse(ob.steps?.project);
      const web = zWebsite.safeParse(ob.steps?.website);
      const missing: string[] = [];
      if (!info.success) missing.push("Bước 1: thông tin dự án và ngành");
      if (!web.success) missing.push("Bước 2: website và xác minh");
      if (!info.success || !web.success) throw new DomainError("VALIDATION_FAILED", `Chưa đủ dữ liệu bắt buộc: ${missing.join("; ")}`, { context: { missing } });
      const conn = zConnections.safeParse(ob.steps?.connections ?? { providers: [] });
      const kpi = zKpi.safeParse(ob.steps?.kpi);
      const know = zKnowledge.safeParse(ob.steps?.knowledge ?? { answers: [] });
      const w = web.data;
      const n = normalizeDomain(w.domain);
      if (!n.ok) throw new DomainError("VALIDATION_FAILED", n.reason);
      const now = ctx.nowIso();
      const siteId = newId("site");
      const created = await ctx.tx(async (q) => {
        const dup = (await q.query("SELECT id FROM sites WHERE domain = $1", [n.host])).rows[0];
        if (dup) throw new DomainError("CONFLICT", "Tên miền đã thuộc một website khác trong doanh nghiệp");
        const def = w.locales.find((l) => l.is_default) ?? w.locales[0];
        await q.query(
          "INSERT INTO sites (id, tenant_id, project_id, domain, verified, verification_method, cms_type, timezone, default_locale, url_policy_version, modules, status, allowed_hosts, created_at, updated_at, version) VALUES ($1,$2,$3,$4,false,$5,$6,$7,$8,'urlpol_v1',$9,'setup',$10,$11,$11,1)",
          [siteId, ctx.tenant.id, project.id, n.host, w.verification_method, w.cms_type, info.data.timezone, def.locale, w.modules, [n.host], now]
        );
        for (const l of w.locales) await q.query("INSERT INTO site_locales (id, tenant_id, site_id, locale, market, path_prefix, currency, is_default, status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'active')", [newId("loc"), ctx.tenant.id, siteId, l.locale, l.market, l.path_prefix, l.currency, l.is_default]);
        const providers = new Set<string>(conn.success ? conn.data.providers : []);
        if (w.cms_type !== "none" && (CMS_PROVIDERS as readonly string[]).includes(w.cms_type)) providers.add(w.cms_type);
        const connIds: string[] = [];
        for (const prov of providers) {
          const cid = newId("con");
          connIds.push(cid);
          const siteScoped = prov !== "crm" && prov !== "serp_provider" && prov !== "keyword_provider" && prov !== "backlink_provider" && prov !== "ai_visibility";
          await q.query(
            "INSERT INTO connections (id, tenant_id, project_id, site_id, provider, label, mode, account_ref, status, secret_ref, scopes, api_version, last_sync_at, data_through, expected_lag_days, completeness, last_error, limitations, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,$6,'demo',NULL,'not_connected',NULL,ARRAY[]::text[],NULL,NULL,NULL,$7,'unknown',NULL,$8,$9,$9,1)",
            [cid, ctx.tenant.id, project.id, siteScoped ? siteId : null, prov, `${PROVIDER_NAME[prov] ?? prov} · chưa kết nối`, prov === "gsc" ? 2 : 1, ["Chưa có credential: chạy chế độ minh hoạ, không tạo số liệu giả", ...(CMS_PROVIDERS as readonly string[]).includes(prov) ? ["Chưa xác minh quyền sở hữu domain: không cấp quyền ghi CMS"] : []], now]
          );
          for (const c of CAPABILITY_REGISTRY[prov] ?? []) {
            await q.query("INSERT INTO capability_checks (id, tenant_id, connection_id, capability, status, account_scope, api_version, documentation_ref, test_result, note, checked_at) VALUES ($1,$2,$3,$4,'unknown',NULL,NULL,$5,'Chưa chạy contract test',$6,NULL)", [newId("cap"), ctx.tenant.id, cid, c.capability, c.doc, c.note ?? null]);
          }
        }
        let capacityRows = 0;
        let goals = 0;
        if (kpi.success) {
          for (const [role, hours] of Object.entries(kpi.data.capacity)) {
            if (hours === undefined) continue;
            await q.query("INSERT INTO capacity_plans (id, tenant_id, project_id, month, role, hours_capacity, note) VALUES ($1,$2,$3,$4,$5,$6,'Nhập từ wizard khởi tạo') ON CONFLICT (tenant_id, project_id, month, role) DO UPDATE SET hours_capacity = EXCLUDED.hours_capacity", [newId("cap"), ctx.tenant.id, project.id, kpi.data.month, role, hours]);
            capacityRows++;
          }
          for (const g of kpi.data.goals) {
            const gid = newId("goal");
            await q.query("INSERT INTO goals (id, tenant_id, project_id, metric_key, label, unit, baseline, target, period_start, period_end, assumptions, dependencies, status, created_by, version, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'[]'::jsonb,'[]'::jsonb,'draft',$11,1,$12,$12)", [gid, ctx.tenant.id, project.id, g.metric_key, g.label, g.unit, g.baseline, g.target, g.period_start, g.period_end, ctx.user.id, now]);
            await q.query("INSERT INTO goal_revisions (id, tenant_id, goal_id, version, snapshot, author_id, created_at) VALUES ($1,$2,$3,1,$4,$5,$6)", [newId("grv"), ctx.tenant.id, gid, JSON.stringify({ ...g, status: "draft", source: "wizard" }), ctx.user.id, now]);
            goals++;
          }
        }
        const answers = new Map<number, string>((know.success ? know.data.answers : []).map((a) => [a.question_no, a.answer]));
        const dna = await ensureDnaQuestions(q, ctx.tenant.id, project.id, now, answers, ctx.user.id);
        const provisioned = { site_id: siteId, at: now, connections: connIds.length, capacity_rows: capacityRows, goals, dna_questions: dna };
        const nextOb = { ...ob, provisioned, current_step: 6 };
        await q.query("UPDATE projects SET onboarding = $2, updated_at = $3, version = version + 1 WHERE id = $1", [project.id, JSON.stringify(nextOb), now]);
        await ctx.audit(q, { action: "project.provision", object_type: "project", object_id: project.id, summary: `Tạo website ${n.host} (chờ xác minh sở hữu), ${w.locales.length} ngôn ngữ, ${connIds.length} kết nối chưa nối (demo), ${capacityRows} dòng năng lực, ${goals} mục tiêu nháp, ${dna} câu hỏi DNA`, after: provisioned });
        return provisioned;
      });
      return { status: 201, body: { data: { id: project.id, version: project.version + 1, provisioned: created, site: { id: siteId, domain: n.host, verified: false, allowed_hosts: [n.host] } }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/projects/:id/onboarding/complete", async (req, reply) =>
    withIdempotency(req, reply, "POST /projects/:id/onboarding/complete", async () => {
      const ctx = req.ctx;
      const { project, membership } = await projectInScope(ctx, (req.params as { id: string }).id);
      requirePerm(permsFor(membership, project.id), "project.manage");
      const body = z.strictObject({ expected_version: z.number().int() }).parse(req.body ?? {});
      if (project.status !== "setup") throw new DomainError("CONFLICT", "Dự án đã hoàn tất khởi tạo");
      assertVersion(project.version, body.expected_version, "Bản nháp khởi tạo");
      const ob = project.onboarding ?? {};
      if (!ob.provisioned) throw new DomainError("VALIDATION_FAILED", "Chưa tạo hồ sơ website (bước 6)");
      const now = ctx.nowIso();
      const nextOb = { ...ob, current_step: 7, completed: true, completed_at: now, step: "done", baseline_done: Boolean(ob.steps?.baseline?.crawl_run_id) };
      await ctx.tx(async (q) => {
        await q.query("UPDATE projects SET status = 'active', onboarding = $2, updated_at = $3, version = version + 1 WHERE id = $1", [project.id, JSON.stringify(nextOb), now]);
        await q.query("UPDATE sites SET status = 'active', updated_at = $2, version = version + 1 WHERE project_id = $1 AND status = 'setup'", [project.id, now]);
        await ctx.audit(q, { action: "project.onboarding_complete", object_type: "project", object_id: project.id, summary: `Hoàn tất khởi tạo dự án ${project.name}. Website chưa xác minh sở hữu: chỉ chế độ minh hoạ, chưa ghi CMS` });
      });
      return { status: 200, body: { data: { id: project.id, status: "active", version: project.version + 1, onboarding: nextOb }, meta: ctx.meta() } };
    }, { required: true })
  );
}
