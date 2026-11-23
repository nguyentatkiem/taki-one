/**
 * G2 · Phân khúc khách hàng (M11): tĩnh (danh sách) hoặc động (điều kiện AND/OR trên trường cho phép), xem trước số khớp
 * và mẫu THEO QUYỀN người xem, quyền dùng private/team/tenant, tính lại theo lịch (registerSchedulerTick).
 * Số đủ điều kiện nhận tin tính riêng theo quyền liên hệ và chỉ là ước tính tại thời điểm xem: kiểm tra lại ngay trước khi gửi.
 * Không rò rỉ số lượng: số hiển thị là số khách bạn đọc được; tổng toàn doanh nghiệp chỉ trả cho phạm vi toàn doanh nghiệp.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Queryable } from "@taki/db";
import { DomainError } from "@taki/contracts";
import { addDays, localParts, newId } from "@taki/domain";
import { registerSchedulerTick } from "@taki/runtime";
import { iso, pageOf, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion, lite, membersLite } from "../../lib/common";
import { customerVisibilitySql, opportunityVisibilitySql } from "../../lib/access";
import type { Ctx } from "../../context";
import type { ServerDeps } from "../../server";
import { KIND_LABELS, LIFECYCLE_LABELS, readableCustomerIds } from "./g2-shared";
import { segmentVisibleToMe } from "./g2-customers";

type FieldType = "enum" | "text" | "member" | "team" | "product" | "bool" | "number" | "date";
export const SEGMENT_FIELDS: Record<string, { label: string; type: FieldType; ops: string[]; options?: { value: string; label: string }[]; hint?: string }> = {
  kind: { label: "Loại khách", type: "enum", ops: ["eq", "neq"], options: Object.entries(KIND_LABELS).map(([value, label]) => ({ value, label })) },
  lifecycle: { label: "Vòng đời", type: "enum", ops: ["eq", "neq", "in"], options: Object.entries(LIFECYCLE_LABELS).map(([value, label]) => ({ value, label })) },
  region: { label: "Khu vực", type: "text", ops: ["eq", "neq", "in", "contains"] },
  segment: { label: "Nhóm khách", type: "enum", ops: ["eq"], options: [{ value: "B2B", label: "Doanh nghiệp (B2B)" }, { value: "B2C", label: "Cá nhân (B2C)" }] },
  tag: { label: "Thẻ", type: "text", ops: ["has"] },
  owner_id: { label: "Người phụ trách", type: "member", ops: ["eq", "in"] },
  team_id: { label: "Đội", type: "team", ops: ["eq", "in"] },
  product_interest: { label: "Quan tâm sản phẩm (theo cơ hội)", type: "product", ops: ["in"] },
  won_product: { label: "Đã mua sản phẩm (cơ hội thắng)", type: "product", ops: ["in"] },
  has_open_opportunity: { label: "Có cơ hội đang mở", type: "bool", ops: ["eq"] },
  need_contains: { label: "Nhu cầu chứa từ", type: "text", ops: ["contains"], hint: "So khớp có dấu, không phân biệt hoa thường" },
  contact_title_contains: { label: "Chức danh người liên hệ chứa", type: "text", ops: ["contains"], hint: "Ví dụ: Giám đốc" },
  entitlement_ends_within_days: { label: "Quyền lợi hết hạn trong (ngày)", type: "number", ops: ["lte"] },
  created_at: { label: "Ngày tạo hồ sơ", type: "date", ops: ["gte", "lte"] },
  marketing_email: { label: "Quyền tiếp thị qua email", type: "enum", ops: ["eq"], options: [{ value: "granted", label: "Đã đồng ý và không bị chặn" }, { value: "not_granted", label: "Chưa đồng ý hoặc bị chặn" }] }
};
export const OP_LABELS: Record<string, string> = { eq: "bằng", neq: "khác", in: "thuộc", contains: "chứa", has: "có", lte: "không quá", gte: "từ" };

const zValue = z.union([z.string().max(200), z.number(), z.boolean(), z.array(z.string().max(80)).max(50)]);
const zCond = z.strictObject({ field: z.string().max(60), op: z.string().max(20), value: zValue });
const zGroup = z.strictObject({ op: z.enum(["and", "or"]), conditions: z.array(z.union([zCond, z.strictObject({ op: z.enum(["and", "or"]), conditions: z.array(zCond).max(20) })])).max(20) });
export type SegmentDefinition = z.infer<typeof zGroup>;
type Cond = z.infer<typeof zCond>;

function isGroup(x: unknown): x is { op: "and" | "or"; conditions: Cond[] } {
  return Boolean(x && typeof x === "object" && Array.isArray((x as any).conditions));
}

/** Kiểm tra điều kiện chỉ dùng trường + toán tử cho phép (không SQL tuỳ ý). */
export function validateDefinition(def: SegmentDefinition, requireConditions: boolean): SegmentDefinition {
  const fe: Record<string, string> = {};
  const check = (c: Cond, path: string) => {
    const f = SEGMENT_FIELDS[c.field];
    if (!f) { fe[`${path}.field`] = "Trường không được phép"; return; }
    if (!f.ops.includes(c.op)) { fe[`${path}.op`] = `Toán tử không hợp lệ cho ${f.label}`; return; }
    const v = c.value;
    if (c.op === "in") { if (!Array.isArray(v) || !v.length) fe[`${path}.value`] = "Chọn ít nhất một giá trị"; return; }
    if (f.type === "bool") { if (typeof v !== "boolean") fe[`${path}.value`] = "Giá trị đúng/sai"; return; }
    if (f.type === "number") { if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 3650) fe[`${path}.value`] = "Số ngày từ 0 đến 3650"; return; }
    if (f.type === "date") { if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) fe[`${path}.value`] = "Ngày dạng YYYY-MM-DD"; return; }
    if (typeof v !== "string" || !v.trim()) { fe[`${path}.value`] = "Nhập giá trị"; return; }
    if (f.options && !f.options.some((o) => o.value === v)) fe[`${path}.value`] = "Giá trị không hợp lệ";
  };
  let n = 0;
  def.conditions.forEach((c, i) => {
    if (isGroup(c)) c.conditions.forEach((x, j) => { n++; check(x, `conditions.${i}.conditions.${j}`); });
    else { n++; check(c as Cond, `conditions.${i}`); }
  });
  if (requireConditions && !n) fe.conditions = "Phân khúc động cần ít nhất một điều kiện";
  if (Object.keys(fe).length) throw new DomainError("VALIDATION_FAILED", "Điều kiện phân khúc chưa hợp lệ", { fieldErrors: fe });
  return def;
}

function p(params: unknown[], v: unknown): string {
  params.push(v);
  return `$${params.length}`;
}

function condSql(c: Cond, a: string, params: unknown[], today: string): string {
  const v = c.value;
  const list = Array.isArray(v) ? v : [v];
  const eqOrIn = (col: string) => (c.op === "in" ? `${col} = ANY(${p(params, list)})` : c.op === "neq" ? `${col} IS DISTINCT FROM ${p(params, v)}` : `${col} = ${p(params, v)}`);
  switch (c.field) {
    case "kind": case "lifecycle": case "segment": case "owner_id": case "team_id":
      return eqOrIn(`${a}.${c.field}`);
    case "region":
      return c.op === "contains" ? `${a}.region ILIKE ${p(params, `%${v}%`)}` : eqOrIn(`${a}.region`);
    case "tag":
      return `${p(params, v)} = ANY(${a}.tags)`;
    case "product_interest":
      return `EXISTS (SELECT 1 FROM opportunities so WHERE so.customer_id = ${a}.id AND so.product_interest = ANY(${p(params, list)}))`;
    case "won_product":
      return `EXISTS (SELECT 1 FROM opportunities so WHERE so.customer_id = ${a}.id AND so.status = 'won' AND so.product_interest = ANY(${p(params, list)}))`;
    case "has_open_opportunity":
      return `${v ? "" : "NOT "}EXISTS (SELECT 1 FROM opportunities so WHERE so.customer_id = ${a}.id AND so.status = 'open')`;
    case "need_contains": {
      const x = p(params, `%${v}%`);
      return `EXISTS (SELECT 1 FROM opportunities so WHERE so.customer_id = ${a}.id AND (so.need ILIKE ${x} OR so.name ILIKE ${x}))`;
    }
    case "contact_title_contains":
      return `EXISTS (SELECT 1 FROM contacts sct WHERE sct.merged_into_id IS NULL AND sct.title ILIKE ${p(params, `%${v}%`)} AND (sct.customer_id = ${a}.id OR EXISTS (SELECT 1 FROM account_contacts sac JOIN accounts sa ON sa.id = sac.account_id WHERE sac.contact_id = sct.id AND sa.customer_id = ${a}.id)))`;
    case "entitlement_ends_within_days":
      return `EXISTS (SELECT 1 FROM customer_entitlements se WHERE se.customer_id = ${a}.id AND se.status = 'active' AND se.ends_on >= ${p(params, today)}::date AND se.ends_on <= ${p(params, addDays(today, Number(v)))}::date)`;
    case "created_at":
      return `${a}.created_at ${c.op === "gte" ? ">=" : "<"} (${p(params, c.op === "gte" ? v : addDays(String(v), 1))})::date`;
    case "marketing_email": {
      const granted = `(EXISTS (SELECT 1 FROM consents sc WHERE sc.customer_id = ${a}.id AND sc.superseded_at IS NULL AND sc.channel = 'email' AND sc.purpose = 'marketing' AND sc.status = 'granted') AND NOT EXISTS (SELECT 1 FROM suppressions ss WHERE ss.customer_id = ${a}.id AND ss.lifted_at IS NULL AND (ss.channel IS NULL OR ss.channel = 'email') AND (ss.purpose IS NULL OR ss.purpose = 'marketing')))`;
      return v === "granted" ? granted : `NOT ${granted}`;
    }
  }
  throw new DomainError("VALIDATION_FAILED", "Trường không được phép");
}

/** Biên dịch điều kiện đã kiểm tra thành SQL có tham số (alias khách hàng). */
export function compileDefinition(def: SegmentDefinition, a: string, params: unknown[], today: string): string {
  const parts = def.conditions.map((c) => (isGroup(c) ? (c.conditions.length ? `(${c.conditions.map((x) => condSql(x, a, params, today)).join(c.op === "or" ? " OR " : " AND ")})` : "TRUE") : condSql(c as Cond, a, params, today)));
  if (!parts.length) return "TRUE";
  return `(${parts.join(def.op === "or" ? " OR " : " AND ")})`;
}

/** Tính lại thành viên phân khúc động (toàn doanh nghiệp, không theo người xem). Gọi trong transaction. */
export async function recomputeSegment(q: Queryable, tenantId: string, seg: { id: string; kind: string; definition: any }, nowIso: string, today: string): Promise<number> {
  if (seg.kind !== "dynamic") {
    const n = Number((await q.query<{ n: number }>("SELECT count(*)::int AS n FROM segment_members sm JOIN customers c ON c.id = sm.customer_id WHERE sm.segment_id = $1 AND c.merged_into_id IS NULL", [seg.id])).rows[0]?.n ?? 0);
    await q.query("UPDATE customer_segments SET match_count = $2, last_computed_at = $3 WHERE id = $1", [seg.id, n, nowIso]);
    return n;
  }
  const params: unknown[] = [];
  const cond = compileDefinition(seg.definition as SegmentDefinition, "c", params, today);
  const ids = (await q.query<{ id: string }>(`SELECT c.id FROM customers c WHERE c.merged_into_id IS NULL AND c.is_test = false AND ${cond}`, params)).rows.map((r) => r.id);
  await q.query("DELETE FROM segment_members WHERE segment_id = $1", [seg.id]);
  if (ids.length) await q.query("INSERT INTO segment_members (tenant_id, segment_id, customer_id, added_at, added_by) SELECT $1, $2, x, $4, 'system' FROM unnest($3::text[]) AS x ON CONFLICT DO NOTHING", [tenantId, seg.id, ids, nowIso]);
  await q.query("UPDATE customer_segments SET match_count = $2, last_computed_at = $3 WHERE id = $1", [seg.id, ids.length, nowIso]);
  return ids.length;
}

function isDue(schedule: string | null, last: unknown, now: Date): boolean {
  if (!schedule) return false;
  if (!last) return true;
  const age = now.getTime() - new Date(last as string).getTime();
  return schedule === "hourly" ? age >= 60 * 60_000 : age >= 24 * 60 * 60_000;
}

// Tính lại phân khúc động theo lịch (demo chạy ~30 giây/lần; mỗi phân khúc chỉ tính khi đến hạn theo refresh_schedule)
registerSchedulerTick(async (deps) => {
  const tenants = (await deps.db.system.query<{ id: string; timezone: string }>("SELECT id, timezone FROM tenants WHERE status = 'active'")).rows;
  const now = deps.clock.now();
  for (const t of tenants) {
    await deps.db.tenantTx(t.id, async (q) => {
      const segs = (await q.query<{ id: string; kind: string; definition: any; refresh_schedule: string | null; last_computed_at: Date | null }>("SELECT id, kind, definition, refresh_schedule, last_computed_at FROM customer_segments WHERE kind = 'dynamic' AND refresh_schedule IS NOT NULL")).rows;
      for (const s of segs) if (isDue(s.refresh_schedule, s.last_computed_at, now)) await recomputeSegment(q, t.id, s, now.toISOString(), localParts(now, t.timezone || "Asia/Ho_Chi_Minh").date);
    });
  }
});

const SEG_VIS = "(s.owner_id = $1 OR s.visibility = 'tenant' OR (s.visibility = 'team' AND s.team_id = ANY($2)))";

function canEditSegment(ctx: Ctx, s: Record<string, any>): boolean {
  if (!ctx.has("segment.manage")) return false;
  if (s.owner_id === ctx.member.id) return true;
  if (s.visibility === "private") return false;
  if (ctx.scope === "tenant") return true;
  return ctx.scope === "team" && s.visibility === "team" && ctx.ledTeamIds.includes(s.team_id);
}

/** Ước tính đủ điều kiện nhận tin (theo kênh + mục đích) cho tập khách: chặn > từ chối/rút lại > đồng ý; còn lại cần xác nhận. */
async function eligibility(ctx: Ctx, ids: string[], channel: string, purpose: string) {
  if (!ids.length) return { allowed: 0, needs_confirmation: 0, blocked: 0, by_customer: new Map<string, "allowed" | "needs_confirmation" | "blocked">() };
  const methodCol = channel === "email" ? "email_norm" : "phone_norm";
  const rows = await ctx.q<{ id: string; suppressed: boolean; consent: string | null; has_method: boolean }>(
    `SELECT c.id,
       EXISTS (SELECT 1 FROM suppressions s WHERE s.lifted_at IS NULL AND (s.customer_id = c.id OR s.contact_id = c.contact_id) AND (s.channel IS NULL OR s.channel = $2) AND (s.purpose IS NULL OR s.purpose = $3)) AS suppressed,
       (SELECT cs.status FROM consents cs WHERE cs.superseded_at IS NULL AND cs.customer_id = c.id AND cs.channel = $2 AND cs.purpose = $3 ORDER BY cs.recorded_at DESC LIMIT 1) AS consent,
       EXISTS (SELECT 1 FROM contacts ct WHERE ct.merged_into_id IS NULL AND ct.${methodCol} IS NOT NULL AND (ct.customer_id = c.id OR EXISTS (SELECT 1 FROM account_contacts ac JOIN accounts a ON a.id = ac.account_id WHERE ac.contact_id = ct.id AND a.customer_id = c.id))) AS has_method
     FROM customers c WHERE c.id = ANY($1)`,
    [ids, channel, purpose]
  );
  const by = new Map<string, "allowed" | "needs_confirmation" | "blocked">();
  for (const r of rows) {
    const st = r.suppressed || r.consent === "denied" || r.consent === "withdrawn" || !r.has_method ? "blocked" : r.consent === "granted" || (purpose !== "marketing" && r.consent !== null) ? "allowed" : "needs_confirmation";
    by.set(r.id, st);
  }
  const vals = [...by.values()];
  return { allowed: vals.filter((x) => x === "allowed").length, needs_confirmation: vals.filter((x) => x === "needs_confirmation").length, blocked: vals.filter((x) => x === "blocked").length, by_customer: by };
}

async function sampleRows(ctx: Ctx, ids: string[], elig: Map<string, string>) {
  if (!ids.length) return [];
  const cs = await ctx.q("SELECT id, code, display_name, kind, region, lifecycle, owner_id FROM customers WHERE id = ANY($1)", [ids]);
  const oParams: unknown[] = [ids];
  const oVis = opportunityVisibilitySql(ctx, "o", oParams);
  const opps = await ctx.q<{ customer_id: string; status: string; product_name: string | null; need: string | null }>(`SELECT o.customer_id, o.status, pr.name AS product_name, o.need FROM opportunities o LEFT JOIN products pr ON pr.id = o.product_interest WHERE o.customer_id = ANY($1) AND ${oVis} ORDER BY (o.status = 'open') DESC, o.created_at DESC`, oParams);
  const members = await membersLite(ctx, cs.map((c) => c.owner_id));
  return ids.map((id) => cs.find((c) => c.id === id)).filter(Boolean).map((c: any) => {
    const os = opps.filter((o) => o.customer_id === c.id);
    return { id: c.id, code: c.code, display_name: c.display_name, kind: c.kind, kind_label: KIND_LABELS[c.kind], region: c.region, lifecycle: c.lifecycle, lifecycle_label: LIFECYCLE_LABELS[c.lifecycle], owner: lite(members, c.owner_id), open_opportunities: os.filter((o) => o.status === "open").length, interest: os[0]?.product_name ?? null, contact_status: elig.get(c.id) ?? "needs_confirmation", link: `/customers/${c.id}` };
  });
}

const ELIG_NOTE = "Ước tính tại thời điểm xem theo quyền liên hệ hiện có; hệ thống kiểm tra lại quyền liên hệ và danh sách chặn ngay trước khi gửi";

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/segments/fields", async (req, reply) => {
    const ctx = req.ctx;
    return sendOk(reply, { fields: Object.entries(SEGMENT_FIELDS).map(([key, f]) => ({ key, ...f, op_labels: f.ops.map((o) => ({ op: o, label: OP_LABELS[o] })) })), schedules: [{ value: "daily", label: "Hằng ngày" }, { value: "hourly", label: "Hằng giờ" }], visibilities: [{ value: "private", label: "Riêng tôi" }, { value: "team", label: "Đội của tôi" }, { value: "tenant", label: "Toàn doanh nghiệp" }] }, ctx.meta());
  });

  app.get("/api/v1/segments", async (req, reply) => {
    const ctx = req.ctx;
    const rows = await ctx.q(`SELECT s.* FROM customer_segments s WHERE ${SEG_VIS} ORDER BY s.updated_at DESC`, [ctx.member.id, ctx.teamIds]);
    const out = [];
    for (const s of rows) {
      const params: unknown[] = [s.id];
      const vis = ctx.has("customer.read") ? customerVisibilitySql(ctx, "c", params) : "FALSE";
      const n = Number((await ctx.q<{ n: number }>(`SELECT count(*)::int AS n FROM segment_members sm JOIN customers c ON c.id = sm.customer_id WHERE sm.segment_id = $1 AND c.merged_into_id IS NULL AND ${vis}`, params))[0]?.n ?? 0);
      out.push({ s, visible_count: n });
    }
    const members = await membersLite(ctx, rows.map((r) => r.owner_id));
    return sendOk(reply, out.map(({ s, visible_count }) => ({
      id: s.id, name: s.name, description: s.description, kind: s.kind, visibility: s.visibility, owner: lite(members, s.owner_id), team_id: s.team_id, refresh_schedule: s.refresh_schedule,
      visible_count, total_count: ctx.scope === "tenant" ? s.match_count : null, last_computed_at: iso(s.last_computed_at), version: s.version, can_edit: canEditSegment(ctx, s)
    })), ctx.meta({ as_of: ctx.nowIso(), definition_version: "segment-v1", warnings: ctx.scope === "tenant" ? [] : ["Số khách là số trong phạm vi bạn được xem"] }));
  });

  app.get("/api/v1/segments/:id", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const f = z.object({ cursor: z.string().max(400).optional(), limit: z.coerce.number().int().min(1).max(200).optional(), channel: z.enum(["email", "zalo", "sms", "phone"]).optional(), purpose: z.enum(["marketing", "care", "transactional"]).optional() }).parse(req.query ?? {});
    const s = await segmentVisibleToMe(ctx, id);
    const params: unknown[] = [id];
    const vis = ctx.has("customer.read") ? customerVisibilitySql(ctx, "c", params) : "FALSE";
    const ids = (await ctx.q<{ id: string }>(`SELECT c.id FROM segment_members sm JOIN customers c ON c.id = sm.customer_id WHERE sm.segment_id = $1 AND c.merged_into_id IS NULL AND ${vis} ORDER BY c.display_name`, params)).map((r) => r.id);
    const channel = f.channel ?? "email";
    const purpose = f.purpose ?? "marketing";
    const el = await eligibility(ctx, ids, channel, purpose);
    const pg = pageOf(ids, f.cursor, f.limit ?? 50, `segment:${id}:${ctx.member.id}`);
    const members = await membersLite(ctx, [s.owner_id]);
    return sendOk(reply, {
      segment: { id: s.id, name: s.name, description: s.description, kind: s.kind, definition: s.definition, visibility: s.visibility, owner: lite(members, s.owner_id), team_id: s.team_id, refresh_schedule: s.refresh_schedule, total_count: ctx.scope === "tenant" ? s.match_count : null, last_computed_at: iso(s.last_computed_at), version: s.version, can_edit: canEditSegment(ctx, s) },
      visible_count: ids.length,
      eligibility: { channel, purpose, allowed: el.allowed, needs_confirmation: el.needs_confirmation, blocked: el.blocked, as_of: ctx.nowIso(), note: ELIG_NOTE },
      members: await sampleRows(ctx, pg.items, el.by_customer)
    }, ctx.meta({ as_of: iso(s.last_computed_at) ?? ctx.nowIso(), freshness: s.kind === "dynamic" && !s.last_computed_at ? "unknown" : "fresh", definition_version: "segment-v1", warnings: s.kind === "dynamic" ? [`Phân khúc động tính lại ${s.refresh_schedule === "hourly" ? "hằng giờ" : "hằng ngày"}; danh sách là kết quả lần tính gần nhất`] : [] }), { page: pg.page });
  });

  app.post("/api/v1/segments/preview", async (req, reply) => {
    const ctx = req.ctx;
    const body = z.strictObject({ kind: z.enum(["static", "dynamic"]), definition: zGroup.optional(), customer_ids: z.array(z.string().max(80)).max(500).optional(), channel: z.enum(["email", "zalo", "sms", "phone"]).optional(), purpose: z.enum(["marketing", "care", "transactional"]).optional() }).parse(req.body ?? {});
    let ids: string[] = [];
    if (body.kind === "dynamic") {
      const def = validateDefinition(body.definition ?? { op: "and", conditions: [] }, true);
      const params: unknown[] = [];
      const cond = compileDefinition(def, "c", params, ctx.today());
      const vis = ctx.has("customer.read") ? customerVisibilitySql(ctx, "c", params) : "FALSE";
      ids = (await ctx.q<{ id: string }>(`SELECT c.id FROM customers c WHERE c.merged_into_id IS NULL AND c.is_test = false AND ${cond} AND ${vis} ORDER BY c.display_name`, params)).map((r) => r.id);
    } else {
      const r = await readableCustomerIds(ctx, body.customer_ids ?? []);
      ids = (body.customer_ids ?? []).filter((x) => r.has(x));
    }
    const channel = body.channel ?? "email";
    const purpose = body.purpose ?? "marketing";
    const el = await eligibility(ctx, ids, channel, purpose);
    return sendOk(reply, { matched_visible: ids.length, eligibility: { channel, purpose, allowed: el.allowed, needs_confirmation: el.needs_confirmation, blocked: el.blocked, as_of: ctx.nowIso(), note: ELIG_NOTE }, sample: await sampleRows(ctx, ids.slice(0, 10), el.by_customer) }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", definition_version: "segment-v1", warnings: ["Số khớp và mẫu chỉ gồm khách bạn được xem"] }));
  });

  app.post("/api/v1/segments", async (req, reply) =>
    withIdempotency(req, reply, "POST /segments", async () => {
      const ctx = req.ctx;
      ctx.require("segment.manage");
      const body = z.strictObject({ name: z.string().trim().min(3).max(120), description: z.string().trim().max(300).nullable().optional(), kind: z.enum(["static", "dynamic"]), definition: zGroup.optional(), customer_ids: z.array(z.string().max(80)).max(500).optional(), visibility: z.enum(["private", "team", "tenant"]), refresh_schedule: z.enum(["daily", "hourly"]).nullable().optional() }).parse(req.body ?? {});
      if (body.visibility === "tenant" && ctx.scope !== "tenant" && ctx.scope !== "team") throw new DomainError("SCOPE_DENIED", "Chỉ trưởng nhóm hoặc giám đốc chia sẻ phân khúc cho toàn doanh nghiệp");
      if (body.visibility === "team" && !ctx.member.team_id) throw new DomainError("VALIDATION_FAILED", "Bạn chưa thuộc đội nào", { fieldErrors: { visibility: "Không có đội" } });
      const def = body.kind === "dynamic" ? validateDefinition(body.definition ?? { op: "and", conditions: [] }, true) : { op: "and" as const, conditions: [] };
      const staticIds = body.kind === "static" ? [...(await readableCustomerIds(ctx, body.customer_ids ?? []))] : [];
      if (body.kind === "static" && (body.customer_ids ?? []).length !== staticIds.length) throw new DomainError("VALIDATION_FAILED", "Danh sách có khách ngoài phạm vi của bạn hoặc không tồn tại", { fieldErrors: { customer_ids: "Chỉ thêm khách bạn được xem" } });
      const now = ctx.nowIso();
      const sid = newId("seg");
      const n = await ctx.tx(async (q) => {
        await q.query("INSERT INTO customer_segments (id, tenant_id, name, description, kind, definition, visibility, owner_id, team_id, refresh_schedule, match_count, last_computed_at, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NULL,NULL,$11,$11,1)", [sid, ctx.tenant.id, body.name, body.description ?? null, body.kind, JSON.stringify(def), body.visibility, ctx.member.id, ctx.member.team_id, body.kind === "dynamic" ? body.refresh_schedule ?? "daily" : null, now]);
        if (staticIds.length) await q.query("INSERT INTO segment_members (tenant_id, segment_id, customer_id, added_at, added_by) SELECT $1, $2, x, $4, $5 FROM unnest($3::text[]) AS x ON CONFLICT DO NOTHING", [ctx.tenant.id, sid, staticIds, now, ctx.member.id]);
        const count = await recomputeSegment(q, ctx.tenant.id, { id: sid, kind: body.kind, definition: def }, now, ctx.today());
        await ctx.audit(q, { action: "segment.create", object_type: "segment", object_id: sid, summary: `Tạo phân khúc ${body.kind === "dynamic" ? "động" : "tĩnh"} "${body.name}"`, after: { visibility: body.visibility, definition: def } });
        return count;
      });
      return { status: 201, body: { data: { id: sid, kind: body.kind, total_count: ctx.scope === "tenant" ? n : null }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.patch("/api/v1/segments/:id", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /segments/:id", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ expected_version: z.number().int(), name: z.string().trim().min(3).max(120).optional(), description: z.string().trim().max(300).nullable().optional(), definition: zGroup.optional(), visibility: z.enum(["private", "team", "tenant"]).optional(), refresh_schedule: z.enum(["daily", "hourly"]).nullable().optional() }).parse(req.body ?? {});
      const s = await segmentVisibleToMe(ctx, id);
      if (!canEditSegment(ctx, s)) throw new DomainError("SCOPE_DENIED", "Bạn chỉ được xem phân khúc này");
      assertVersion(s.version, body.expected_version, "Phân khúc");
      if (body.visibility === "tenant" && ctx.scope !== "tenant" && ctx.scope !== "team") throw new DomainError("SCOPE_DENIED", "Chỉ trưởng nhóm hoặc giám đốc chia sẻ phân khúc cho toàn doanh nghiệp");
      const def = body.definition ? (s.kind === "dynamic" ? validateDefinition(body.definition, true) : s.definition) : s.definition;
      const now = ctx.nowIso();
      const version = await ctx.tx(async (q) => {
        const r = await q.query<{ version: number }>("UPDATE customer_segments SET name = $3, description = $4, definition = $5, visibility = $6, refresh_schedule = $7, updated_at = $8, version = version + 1 WHERE id = $1 AND version = $2 RETURNING version", [id, body.expected_version, body.name ?? s.name, body.description === undefined ? s.description : body.description, JSON.stringify(def), body.visibility ?? s.visibility, s.kind === "dynamic" ? (body.refresh_schedule === undefined ? s.refresh_schedule : body.refresh_schedule) : null, now]);
        if (!r.rows.length) throw new DomainError("VERSION_CONFLICT", "Phân khúc vừa được cập nhật", { currentVersion: s.version + 1 });
        if (body.definition && s.kind === "dynamic") await recomputeSegment(q, ctx.tenant.id, { id, kind: s.kind, definition: def }, now, ctx.today());
        await ctx.audit(q, { action: "segment.update", object_type: "segment", object_id: id, summary: `Cập nhật phân khúc "${body.name ?? s.name}"`, before: { definition: s.definition, visibility: s.visibility }, after: { definition: def, visibility: body.visibility ?? s.visibility } });
        return r.rows[0].version;
      });
      return { status: 200, body: { data: { id, version }, meta: ctx.meta({ version }) } };
    }, { required: true })
  );

  app.post("/api/v1/segments/:id/members", async (req, reply) =>
    withIdempotency(req, reply, "POST /segments/:id/members", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ add: z.array(z.string().max(80)).max(500).optional(), remove: z.array(z.string().max(80)).max(500).optional() }).parse(req.body ?? {});
      const s = await segmentVisibleToMe(ctx, id);
      if (!canEditSegment(ctx, s)) throw new DomainError("SCOPE_DENIED", "Bạn chỉ được xem phân khúc này");
      if (s.kind !== "static") throw new DomainError("VALIDATION_FAILED", "Phân khúc động tính theo điều kiện; không thêm tay");
      const add = [...(await readableCustomerIds(ctx, body.add ?? []))];
      const rejected = (body.add ?? []).filter((x) => !add.includes(x)).length;
      const remove = [...(await readableCustomerIds(ctx, body.remove ?? []))];
      const now = ctx.nowIso();
      const n = await ctx.tx(async (q) => {
        if (add.length) await q.query("INSERT INTO segment_members (tenant_id, segment_id, customer_id, added_at, added_by) SELECT $1, $2, x, $4, $5 FROM unnest($3::text[]) AS x ON CONFLICT DO NOTHING", [ctx.tenant.id, id, add, now, ctx.member.id]);
        if (remove.length) await q.query("DELETE FROM segment_members WHERE segment_id = $1 AND customer_id = ANY($2)", [id, remove]);
        const count = await recomputeSegment(q, ctx.tenant.id, s as any, now, ctx.today());
        await q.query("UPDATE customer_segments SET updated_at = $2 WHERE id = $1", [id, now]);
        await ctx.audit(q, { action: "segment.members", object_type: "segment", object_id: id, summary: `Cập nhật danh sách phân khúc "${s.name}": thêm ${add.length}, bớt ${remove.length}` });
        return count;
      });
      return { status: 200, body: { data: { id, added: add.length, removed: remove.length, rejected, total_count: ctx.scope === "tenant" ? n : null }, meta: ctx.meta({ warnings: rejected ? ["Một số khách ngoài phạm vi của bạn không được thêm"] : [] }) } };
    }, { required: true })
  );

  app.post("/api/v1/segments/:id/recompute", async (req, reply) =>
    withIdempotency(req, reply, "POST /segments/:id/recompute", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const s = await segmentVisibleToMe(ctx, id);
      if (!canEditSegment(ctx, s)) throw new DomainError("SCOPE_DENIED", "Bạn chỉ được xem phân khúc này");
      const n = await ctx.tx((q) => recomputeSegment(q, ctx.tenant.id, s as any, ctx.nowIso(), ctx.today()));
      return { status: 200, body: { data: { id, total_count: ctx.scope === "tenant" ? n : null, last_computed_at: ctx.nowIso() }, meta: ctx.meta() } };
    }, { required: true })
  );
}
