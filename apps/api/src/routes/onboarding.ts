/**
 * S22 Thiết lập doanh nghiệp lần đầu: sáu bước (Doanh nghiệp, Thương hiệu, Tri thức, Kết nối quảng cáo, CRM, Mục tiêu KPI).
 * Hoàn thành mỗi bước tính từ dữ liệu thật (có brand, tài liệu, kết nối, nguồn CRM, kế hoạch KPI) kết hợp tenants.onboarding.
 * Bỏ qua bước tuỳ chọn không bao giờ được coi là đã có dữ liệu; checklist vẫn giữ việc còn thiếu.
 * Hoàn tất chỉ ghi nhận chế độ quan sát mặc định: không nâng autonomy của tài khoản nào.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { hashPayload } from "@taki/domain/hash";
import type { ServerDeps } from "../server";
import type { Ctx } from "../context";
import { iso, sendOk } from "../http";
import { withIdempotency } from "../lib/idempotency";
import { audit, outbox } from "../lib/audit";
import { roleLabel } from "./settings";

type StepKey = "company" | "brands" | "knowledge" | "connections" | "crm" | "goals";

const STEPS: { key: StepKey; label: string; title: string; description: string; optional: boolean; href: string | null; href_label: string | null }[] = [
  { key: "company", label: "Doanh nghiệp", title: "Thông tin doanh nghiệp", description: "Tên, ngành, múi giờ, tiền tệ báo cáo và người sở hữu.", optional: false, href: null, href_label: null },
  { key: "brands", label: "Thương hiệu", title: "Thương hiệu", description: "Tạo ít nhất một thương hiệu để gán tài khoản quảng cáo và sản phẩm.", optional: false, href: "/organizations", href_label: "Mở Doanh nghiệp và thương hiệu" },
  { key: "knowledge", label: "Tri thức", title: "Tri thức doanh nghiệp", description: "Nạp bảng giá, ưu đãi, chính sách để nội dung và AI dẫn đúng nguồn.", optional: true, href: "/knowledge", href_label: "Mở Bộ não doanh nghiệp" },
  { key: "connections", label: "Kết nối quảng cáo", title: "Kết nối kênh quảng cáo", description: "Kết nối Meta, TikTok, Google. Quyền đọc trước, quyền ghi sau.", optional: true, href: "/connections/new", href_label: "Kết nối tài khoản quảng cáo" },
  { key: "crm", label: "CRM", title: "Nguồn CRM và đơn hàng", description: "Nối CRM hoặc nguồn đơn hàng để đo lead đạt, khách mới và doanh thu thật.", optional: true, href: "/data-sources", href_label: "Mở Nguồn dữ liệu" },
  { key: "goals", label: "Mục tiêu KPI", title: "Mục tiêu và KPI", description: "Đặt mục tiêu doanh thu, khách mới và trần ngân sách theo kỳ.", optional: true, href: "/goals", href_label: "Mở KPI và ngân sách" }
];
const OPTIONAL_STEPS = STEPS.filter((s) => s.optional).map((s) => s.key) as [StepKey, ...StepKey[]];
const REQUIRED_STEPS = STEPS.filter((s) => !s.optional).map((s) => s.key);

const CRM_CONNECTOR_TYPES = ["crm", "erp_orders", "orders"];
const TIMEZONES = ["Asia/Ho_Chi_Minh", "Asia/Bangkok", "Asia/Singapore", "Asia/Jakarta", "Asia/Tokyo", "UTC"];
const CURRENCIES = [{ code: "VND", label: "VND · Đồng Việt Nam (₫)" }, { code: "USD", label: "USD · Đô la Mỹ ($)" }];
const LEGAL_FORMS = ["Công ty TNHH", "Công ty cổ phần", "Doanh nghiệp tư nhân", "Hộ kinh doanh", "Khác"];
const STAFF_SIZES = ["1-10", "11-50", "51-200", "201-500", "Trên 500"];
const SECTOR_SUGGESTIONS = ["Đào tạo và giáo dục", "Thương mại điện tử", "Bán lẻ", "Dịch vụ", "Sản xuất", "Bất động sản", "Y tế và làm đẹp", "Tài chính", "Công nghệ", "Ăn uống"];

interface OnboardingJson {
  step?: number;
  completed?: string[];
  skipped?: string[];
  completed_at?: string | null;
  completed_by?: string | null;
  default_autonomy?: string;
}

function isTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

async function buildState(ctx: Ctx) {
  const t = (await ctx.q<any>("SELECT id, name, legal_name, sector, timezone, currency, is_demo, onboarding, four_eyes, version FROM tenants WHERE id = $1", [ctx.tenant.id]))[0];
  const ob: OnboardingJson = t.onboarding ?? {};
  const completed = new Set(ob.completed ?? []);
  const skipped = new Set(ob.skipped ?? []);
  const settings = (await ctx.q<any>("SELECT company_profile FROM tenant_settings WHERE tenant_id = $1", [ctx.tenant.id]))[0];
  const profile = (settings?.company_profile ?? {}) as Record<string, string | null>;

  const [brands] = await ctx.q<any>("SELECT count(*)::int AS n FROM brands");
  const [docs] = await ctx.q<any>("SELECT count(*) FILTER (WHERE revoked_at IS NULL AND state <> 'rejected')::int AS n, count(*) FILTER (WHERE state = 'reviewed' AND revoked_at IS NULL)::int AS reviewed FROM documents");
  const [claims] = await ctx.q<any>("SELECT count(*) FILTER (WHERE verification = 'verified')::int AS verified FROM knowledge_claims");
  const accounts = await ctx.q<any>("SELECT provider, connection_state, autonomy, write_enabled FROM ad_accounts");
  const adConns = await ctx.q<any>("SELECT provider, status FROM connections WHERE provider IN ('meta','tiktok','google') AND revoked_at IS NULL");
  const sources = await ctx.q<any>("SELECT id, name, connector_type, status FROM data_sources");
  const crmConns = await ctx.q<any>("SELECT provider, status, label FROM connections WHERE provider IN ('crm','orders') AND revoked_at IS NULL");
  const [leads] = await ctx.q<any>("SELECT count(*)::int AS n FROM leads");
  const [orders] = await ctx.q<any>("SELECT count(*)::int AS n FROM orders");
  const [products] = await ctx.q<any>("SELECT count(*) FILTER (WHERE status = 'active')::int AS n FROM products");
  const plans = await ctx.q<any>("SELECT id, name, state FROM goal_plans ORDER BY created_at DESC");
  const policy = (await ctx.q<any>("SELECT policy_version FROM automation_policies WHERE state = 'active' LIMIT 1"))[0] ?? null;

  const liveAccounts = accounts.filter((a) => ["healthy", "read_only"].includes(a.connection_state));
  const liveAdConns = adConns.filter((c) => ["healthy", "read_only"].includes(c.status));
  const crmSources = sources.filter((s) => CRM_CONNECTOR_TYPES.includes(s.connector_type));
  const crmLive = crmSources.filter((s) => ["connected", "delayed"].includes(s.status));
  const activePlans = plans.filter((p) => ["active", "approved"].includes(p.state));
  const draftPlans = plans.filter((p) => ["draft", "validated"].includes(p.state));

  const companyFieldsOk = Boolean(t.name && t.sector && t.timezone && t.currency);
  const data: Record<StepKey, { done: boolean; evidence: string; missing: string | null }> = {
    company: {
      done: companyFieldsOk && completed.has("company"),
      evidence: companyFieldsOk ? `${t.name} · ${t.sector} · ${t.timezone} · ${t.currency}` : "Chưa đủ tên, ngành, múi giờ, tiền tệ",
      missing: companyFieldsOk ? (completed.has("company") ? null : "Xác nhận và lưu thông tin doanh nghiệp") : "Điền tên, ngành, múi giờ và tiền tệ báo cáo"
    },
    brands: {
      done: Number(brands.n) > 0,
      evidence: Number(brands.n) > 0 ? `${brands.n} thương hiệu` : "Chưa có thương hiệu",
      missing: Number(brands.n) > 0 ? null : "Tạo ít nhất một thương hiệu"
    },
    knowledge: {
      done: Number(docs.n) > 0,
      evidence: Number(docs.n) > 0 ? `${docs.n} tài liệu, ${docs.reviewed} đã duyệt, ${claims.verified} tuyên bố đã xác minh` : "Chưa có tài liệu",
      missing: Number(docs.n) > 0 ? null : "Nạp ít nhất một tài liệu giá, ưu đãi hoặc chính sách"
    },
    connections: {
      done: liveAccounts.length > 0 || liveAdConns.length > 0,
      evidence: liveAccounts.length ? `${liveAccounts.length} tài khoản quảng cáo đang kết nối (${[...new Set(liveAccounts.map((a) => a.provider))].join(", ")})` : adConns.length ? `${adConns.length} kết nối nhưng chưa có kết nối hoạt động` : "Chưa có kết nối quảng cáo",
      missing: liveAccounts.length || liveAdConns.length ? null : "Kết nối ít nhất một kênh quảng cáo"
    },
    crm: {
      done: crmLive.length > 0,
      evidence: crmLive.length ? crmLive.map((s) => s.name).join(", ") : crmSources.length ? `${crmSources.length} nguồn CRM chưa hoạt động (${crmSources.map((s) => s.status).join(", ")})` : crmConns.length ? "Đã có kết nối CRM nhưng chưa tạo nguồn dữ liệu" : "Chưa có nguồn CRM",
      missing: crmLive.length ? null : "Nối CRM hoặc nguồn đơn hàng để đo lead đạt và doanh thu thật"
    },
    goals: {
      done: activePlans.length > 0,
      evidence: activePlans.length ? activePlans.map((p) => p.name).join(", ") : draftPlans.length ? `${draftPlans.length} kế hoạch nháp, chưa kích hoạt` : "Chưa có kế hoạch KPI",
      missing: activePlans.length ? null : "Lập và kích hoạt kế hoạch KPI"
    }
  };

  const steps = STEPS.map((s, i) => {
    const d = data[s.key];
    const status = d.done ? "done" : skipped.has(s.key) ? "skipped" : "pending";
    return { ...s, index: i + 1, status, evidence: d.evidence, missing: d.missing, done_by: d.done ? (s.key === "company" ? "saved" : "data") : null };
  });
  const doneCount = steps.filter((s) => s.status === "done").length;
  const current = steps.find((s) => s.status === "pending") ?? steps.find((s) => s.status === "skipped") ?? null;

  const hasCrm = crmLive.length > 0;
  const capabilities = [
    { key: "ads_reporting", label: "Theo dõi chi tiêu và hiệu quả quảng cáo", ready: liveAccounts.length > 0, step: "connections", reason: liveAccounts.length ? `${liveAccounts.length} tài khoản đang đồng bộ` : "Chưa đủ dữ liệu: chưa có tài khoản quảng cáo kết nối" },
    { key: "lead_quality", label: "Tối ưu theo chất lượng lead", ready: hasCrm && Number(leads.n) > 0, step: "crm", reason: !hasCrm ? "Chưa đủ dữ liệu: chưa có nguồn CRM để xác nhận lead đạt" : Number(leads.n) > 0 ? `${leads.n} lead từ CRM` : "Chưa đủ dữ liệu: CRM đã nối nhưng chưa có lead" },
    { key: "profit_optimization", label: "Tối ưu lợi nhuận (doanh thu thật, đóng góp sau ads)", ready: hasCrm && Number(orders.n) > 0 && Number(products.n) > 0, step: "crm", reason: !hasCrm ? "Chưa đủ dữ liệu: chưa có nguồn CRM hoặc đơn hàng nên không tính được doanh thu thật và lợi nhuận" : Number(orders.n) === 0 ? "Chưa đủ dữ liệu: chưa có đơn hàng" : Number(products.n) === 0 ? "Chưa đủ dữ liệu: chưa có sản phẩm và chi phí biến đổi" : `${orders.n} đơn hàng, ${products.n} sản phẩm đang bán` },
    { key: "goal_tracking", label: "Theo dõi KPI và cảnh báo lệch mục tiêu", ready: activePlans.length > 0 && hasCrm, step: activePlans.length ? "crm" : "goals", reason: !activePlans.length ? "Chưa đủ dữ liệu: chưa có kế hoạch KPI đang hiệu lực" : !hasCrm ? "Chưa đủ dữ liệu: có kế hoạch nhưng chưa có nguồn doanh thu để đo tiến độ" : "Có kế hoạch và nguồn đo" },
    { key: "content_claims", label: "Kiểm tra tuyên bố nội dung theo nguồn", ready: Number(claims.verified) > 0, step: "knowledge", reason: Number(claims.verified) > 0 ? `${claims.verified} tuyên bố đã xác minh` : "Chưa đủ dữ liệu: chưa có tuyên bố đã xác minh trong tri thức" },
    { key: "write_actions", label: "Thực thi thay đổi trên nền tảng (sau khi duyệt)", ready: accounts.some((a) => a.write_enabled) && Boolean(policy), step: "connections", reason: !accounts.some((a) => a.write_enabled) ? "Chưa bật: chưa có tài khoản cấp quyền ghi; hệ thống chỉ quan sát và đề xuất" : !policy ? "Chưa bật: chưa có chính sách tự động được duyệt" : `Có quyền ghi và chính sách v${policy.policy_version}; mọi thay đổi vẫn qua cổng duyệt` }
  ];

  const owner = profile.owner_user_id ? (await ctx.q<any>("SELECT u.id, u.name, u.email, u.phone_masked, m.roles, m.status FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = $1 AND m.user_id = $2", [ctx.tenant.id, profile.owner_user_id]))[0] ?? null : null;
  // Danh sách thành viên (có email) chỉ trả cho người có quyền xem thành viên
  const ownerOptions = ctx.has("member.read") || ctx.has("org.manage")
    ? await ctx.q<any>("SELECT u.id, u.name, u.email, u.phone_masked, m.roles FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = $1 AND m.status = 'active' ORDER BY u.name", [ctx.tenant.id])
    : owner ? [owner] : [];
  const autonomy: Record<string, number> = {};
  for (const a of accounts) autonomy[a.autonomy] = (autonomy[a.autonomy] ?? 0) + 1;
  const canManage = ctx.has("org.manage");
  const requiredMissing = steps.filter((s) => !s.optional && s.status !== "done");

  return {
    tenant: { id: t.id, name: t.name, legal_name: t.legal_name, sector: t.sector, timezone: t.timezone, currency: t.currency, is_demo: t.is_demo, version: t.version },
    profile: {
      legal_form: profile.legal_form ?? null,
      tax_code: profile.tax_code ?? null,
      website: profile.website ?? null,
      staff_size: profile.staff_size ?? null,
      address: profile.address ?? null,
      owner_user_id: profile.owner_user_id ?? null
    },
    owner: owner ? { user_id: owner.id, name: owner.name, email: owner.email, phone_masked: owner.phone_masked, roles: (owner.roles as string[]).map(roleLabel), active: owner.status === "active" } : null,
    owner_options: ownerOptions.map((o) => ({ user_id: o.id, name: o.name, email: o.email, phone_masked: o.phone_masked, roles: (o.roles as string[]).map(roleLabel) })),
    steps,
    progress: { done: doneCount, total: STEPS.length, pct: doneCount / STEPS.length },
    current_step: current?.key ?? null,
    missing: steps.filter((s) => s.status !== "done").map((s) => ({ step: s.key, label: s.label, detail: s.missing, optional: s.optional, skipped: s.status === "skipped" })),
    capabilities,
    completed_at: ob.completed_at ?? null,
    default_autonomy: ob.default_autonomy ?? "observation",
    accounts_by_autonomy: autonomy,
    options: { timezones: TIMEZONES, currencies: CURRENCIES, legal_forms: LEGAL_FORMS, staff_sizes: STAFF_SIZES, sectors: SECTOR_SUGGESTIONS },
    currency_locked: accounts.length > 0 || Number(orders.n) > 0,
    currency_locked_reason: accounts.length > 0 || Number(orders.n) > 0 ? "Đã có tài khoản quảng cáo hoặc đơn hàng tính bằng tiền tệ hiện tại. Đổi tiền tệ báo cáo cần quy trình quy đổi có nguồn tỷ giá, không đổi trực tiếp ở đây." : null,
    can_manage: canManage,
    manage_reason: canManage ? null : "Bạn không có quyền sửa thông tin doanh nghiệp",
    complete_reason: !canManage ? "Bạn không có quyền sửa thông tin doanh nghiệp" : requiredMissing.length ? `Cần hoàn thành bước bắt buộc: ${requiredMissing.map((s) => s.label).join(", ")}` : null
  };
}

const zCompany = z.object({
  name: z.string().trim().min(2, "Tên doanh nghiệp ít nhất 2 ký tự").max(160),
  sector: z.string().trim().min(2, "Nhập lĩnh vực hoạt động").max(120),
  timezone: z.string().trim().min(1, "Chọn múi giờ").max(64),
  currency: z.string().trim().regex(/^[A-Z]{3}$/, "Mã tiền tệ ISO 3 chữ"),
  owner_user_id: z.string().trim().min(1, "Chọn người sở hữu").max(80),
  legal_name: z.string().trim().max(200).optional().nullable(),
  legal_form: z.enum(LEGAL_FORMS as [string, ...string[]]).optional().nullable(),
  tax_code: z.string().trim().regex(/^(\d{10}|\d{10}-\d{3})$/, "Mã số thuế gồm 10 số hoặc 10 số kèm -xxx").optional().nullable().or(z.literal("")),
  website: z.string().trim().max(200).regex(/^https?:\/\/[^\s]+$/, "Website bắt đầu bằng http:// hoặc https://").optional().nullable().or(z.literal("")),
  staff_size: z.enum(STAFF_SIZES as [string, ...string[]]).optional().nullable(),
  address: z.string().trim().max(300).optional().nullable()
});

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/onboarding", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("org.read");
    return sendOk(reply, await buildState(ctx), await ctx.meta());
  });

  app.patch("/api/v1/onboarding", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("org.manage");
    return withIdempotency(req, reply, "PATCH /onboarding", async () => {
      const b = z.object({ step: z.literal("company", { message: "Chỉ bước Doanh nghiệp được lưu tại đây; các bước khác lưu ở màn tương ứng" }), data: zCompany, version: z.number().int().min(1) }).parse(req.body ?? {});
      const d = b.data;
      const fieldErrors: Record<string, string> = {};
      if (!TIMEZONES.includes(d.timezone) || !isTimezone(d.timezone)) fieldErrors["data.timezone"] = "Múi giờ không hợp lệ";
      if (!CURRENCIES.some((c) => c.code === d.currency)) fieldErrors["data.currency"] = "Tiền tệ chưa được hỗ trợ";
      const owner = (await ctx.q<any>("SELECT m.user_id FROM memberships m WHERE m.tenant_id = $1 AND m.user_id = $2 AND m.status = 'active'", [ctx.tenant.id, d.owner_user_id]))[0];
      if (!owner) fieldErrors["data.owner_user_id"] = "Người sở hữu phải là thành viên đang hoạt động";
      if (Object.keys(fieldErrors).length) throw new DomainError("VALIDATION_FAILED", "Thông tin doanh nghiệp chưa hợp lệ", { fieldErrors });

      await ctx.tx(async (q) => {
        const t = (await q.query<any>("SELECT id, name, legal_name, sector, timezone, currency, onboarding, version FROM tenants WHERE id = $1 FOR UPDATE", [ctx.tenant.id])).rows[0];
        if (t.version !== b.version) throw new DomainError("CONFLICT", "Thông tin doanh nghiệp vừa được người khác cập nhật. Vui lòng tải lại.");
        if (d.currency !== t.currency) {
          const [acc] = (await q.query<any>("SELECT (SELECT count(*) FROM ad_accounts)::int AS a, (SELECT count(*) FROM orders)::int AS o")).rows;
          if (Number(acc.a) > 0 || Number(acc.o) > 0) throw new DomainError("VALIDATION_FAILED", "Không đổi tiền tệ báo cáo khi đã có tài khoản quảng cáo hoặc đơn hàng. Cần quy trình quy đổi có nguồn tỷ giá.", { fieldErrors: { "data.currency": "Tiền tệ đã khoá vì đã có dữ liệu tiền" } });
        }
        const ob: OnboardingJson = { ...(t.onboarding ?? {}) };
        ob.completed = [...new Set([...(ob.completed ?? []), "company"])];
        ob.skipped = (ob.skipped ?? []).filter((s) => s !== "company");
        const before = { name: t.name, legal_name: t.legal_name, sector: t.sector, timezone: t.timezone, currency: t.currency };
        const after = { name: d.name, legal_name: d.legal_name || null, sector: d.sector, timezone: d.timezone, currency: d.currency };
        await q.query("UPDATE tenants SET name = $2, legal_name = $3, sector = $4, timezone = $5, currency = $6, onboarding = $7, updated_at = $8, version = version + 1 WHERE id = $1", [ctx.tenant.id, after.name, after.legal_name, after.sector, after.timezone, after.currency, JSON.stringify(ob), ctx.nowIso()]);
        const profile = { legal_form: d.legal_form || null, tax_code: d.tax_code || null, website: d.website || null, staff_size: d.staff_size || null, address: d.address || null, owner_user_id: d.owner_user_id };
        // Hồ sơ được bảo vệ bởi tenants.version; không tăng version cấu hình bảo mật (tab Bảo mật dùng version riêng)
        await q.query(
          `INSERT INTO tenant_settings (tenant_id, company_profile, updated_by, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$4,1)
           ON CONFLICT (tenant_id) DO UPDATE SET company_profile = EXCLUDED.company_profile, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at`,
          [ctx.tenant.id, JSON.stringify(profile), ctx.user.id, ctx.nowIso()]
        );
        const changed = Object.keys(after).filter((k) => (before as Record<string, unknown>)[k] !== (after as Record<string, unknown>)[k]);
        await audit(q, ctx, { action: "onboarding.company_saved", object_type: "tenant", object_id: ctx.tenant.id, summary: `Lưu thông tin doanh nghiệp${changed.length ? ` (đổi: ${changed.join(", ")})` : ""}; múi giờ ${after.timezone}, tiền tệ ${after.currency}`, before_hash: hashPayload(before), after_hash: hashPayload({ ...after, profile }) });
        await outbox(q, ctx, "onboarding.updated", ctx.tenant.id, { step: "company" });
      });
      return { status: 200, body: { data: await buildState(ctx), meta: await ctx.meta() } };
    }, { required: true });
  });

  app.post("/api/v1/onboarding/skip", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("org.manage");
    return withIdempotency(req, reply, "POST /onboarding/skip", async () => {
      const raw = (req.body ?? {}) as { step?: string };
      if (raw.step && REQUIRED_STEPS.includes(raw.step as StepKey)) throw new DomainError("VALIDATION_FAILED", "Bước bắt buộc không bỏ qua được", { fieldErrors: { step: "Bước bắt buộc" } });
      const b = z.object({ step: z.enum(OPTIONAL_STEPS, { message: "Bước không hợp lệ" }) }).parse(req.body ?? {});
      const state = await buildState(ctx);
      const st = state.steps.find((s) => s.key === b.step)!;
      if (st.status === "done") throw new DomainError("VALIDATION_FAILED", "Bước này đã có dữ liệu thật, không cần bỏ qua");
      await ctx.tx(async (q) => {
        const t = (await q.query<any>("SELECT onboarding FROM tenants WHERE id = $1 FOR UPDATE", [ctx.tenant.id])).rows[0];
        const ob: OnboardingJson = { ...(t.onboarding ?? {}) };
        ob.skipped = [...new Set([...(ob.skipped ?? []), b.step])];
        // Bỏ qua không phải hoàn thành: không thêm vào completed
        ob.completed = (ob.completed ?? []).filter((s) => s !== b.step);
        await q.query("UPDATE tenants SET onboarding = $2, updated_at = $3, version = version + 1 WHERE id = $1", [ctx.tenant.id, JSON.stringify(ob), ctx.nowIso()]);
        await audit(q, ctx, { action: "onboarding.step_skipped", object_type: "tenant", object_id: ctx.tenant.id, summary: `Bỏ qua bước tuỳ chọn ${st.label}; việc còn thiếu vẫn giữ trong checklist: ${st.missing ?? ""}` });
      });
      return { status: 200, body: { data: await buildState(ctx), meta: await ctx.meta() } };
    }, { required: true });
  });

  app.post("/api/v1/onboarding/complete", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("org.manage");
    return withIdempotency(req, reply, "POST /onboarding/complete", async () => {
      const state = await buildState(ctx);
      const requiredMissing = state.steps.filter((s) => !s.optional && s.status !== "done");
      if (requiredMissing.length) throw new DomainError("VALIDATION_FAILED", `Cần hoàn thành bước bắt buộc trước: ${requiredMissing.map((s) => s.label).join(", ")}`, { details: { missing_steps: requiredMissing.map((s) => s.key) } });
      const alreadyCompleted = Boolean(state.completed_at);
      let completedAt = state.completed_at;
      if (!alreadyCompleted) {
        completedAt = ctx.nowIso();
        await ctx.tx(async (q) => {
          const t = (await q.query<any>("SELECT onboarding FROM tenants WHERE id = $1 FOR UPDATE", [ctx.tenant.id])).rows[0];
          const ob: OnboardingJson = { ...(t.onboarding ?? {}) };
          ob.completed_at = completedAt;
          ob.completed_by = ctx.user.id;
          // Chỉ ghi nhận chế độ quan sát mặc định; không đổi autonomy của tài khoản nào
          ob.default_autonomy = "observation";
          await q.query("UPDATE tenants SET onboarding = $2, updated_at = $3, version = version + 1 WHERE id = $1", [ctx.tenant.id, JSON.stringify(ob), ctx.nowIso()]);
          const notReady = state.capabilities.filter((c) => !c.ready);
          await audit(q, ctx, { action: "onboarding.completed", object_type: "tenant", object_id: ctx.tenant.id, summary: `Hoàn tất thiết lập ${state.progress.done}/${state.progress.total} bước; chế độ mặc định: quan sát; ${notReady.length} năng lực chưa đủ dữ liệu${notReady.length ? ` (${notReady.map((c) => c.label).join("; ")})` : ""}` });
          await outbox(q, ctx, "onboarding.completed", ctx.tenant.id, { default_autonomy: "observation" });
        });
      }
      const after = await buildState(ctx);
      return {
        status: 200,
        body: {
          data: {
            completed_at: completedAt ? iso(completedAt) : null,
            already_completed: alreadyCompleted,
            default_autonomy: "observation",
            accounts_by_autonomy: after.accounts_by_autonomy,
            autonomy_raised: 0,
            missing_capabilities: after.capabilities.filter((c) => !c.ready),
            missing_steps: after.missing,
            state: after
          },
          meta: await ctx.meta()
        }
      };
    }, { required: true });
  });
}
