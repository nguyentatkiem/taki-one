/**
 * S12 Trung tâm cảnh báo (đặc tả mục 11). Danh sách theo mức độ/nhóm/chủ sở hữu/thời gian, chi tiết có bằng chứng,
 * chẩn đoán, timeline, số lần lặp (gộp theo fingerprint) và quan hệ nguyên nhân giả định (caused_by_alert_id).
 * PATCH chuyển trạng thái qua validateAlertTransition: assignee phải là thành viên active có alert.read trong phạm vi;
 * tạm ẩn bắt buộc có hạn ở tương lai; xử lý xong cần lý do hoặc bằng chứng tự xác minh. Nhận xử lý không tự chạy đề xuất.
 * Lưu ý: GET /api/v1/alerts/summary nằm ở overview.ts.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { ALERT_CATEGORY_LABEL, ALERT_STATE_LABEL, DomainError, permissionsForRoles, ROLES, type AlertCategory, type AlertState } from "@taki/contracts";
import { localDate, validateAlertTransition } from "@taki/domain";
import type { ServerDeps } from "../server";
import type { Ctx } from "../context";
import { iso, pageOf, pickSort, sendOk, sortRows } from "../http";
import { withIdempotency } from "../lib/idempotency";
import { audit, outbox } from "../lib/audit";

const SORTS = ["severity_rank", "last_seen", "first_seen", "count"] as const;
const ACTIONS = ["acknowledge", "assign", "investigate", "snooze", "resolve", "reopen"] as const;
type AlertAction = (typeof ACTIONS)[number];
const ACTION_TARGET: Record<AlertAction, AlertState | null> = { acknowledge: "acknowledged", assign: null, investigate: "investigating", snooze: "snoozed", resolve: "resolved", reopen: "open" };
const ACTION_LABEL: Record<AlertAction, string> = { acknowledge: "Nhận xử lý", assign: "Phân công", investigate: "Bắt đầu điều tra", snooze: "Tạm ẩn", resolve: "Đánh dấu đã xử lý", reopen: "Mở lại" };
const MAX_SNOOZE_DAYS = 30;

/** Liên kết tới màn nguồn của một tham chiếu bằng chứng (id opaque từ server). */
export function evidenceHref(ref: string | null | undefined): string | null {
  if (!ref) return null;
  if (ref.startsWith("src_")) return `/data-sources?id=${encodeURIComponent(ref)}`;
  if (ref.startsWith("sync_")) return `/data-sources?sync=${encodeURIComponent(ref)}`;
  if (ref.startsWith("snap") || ref.startsWith("demo_snapshot")) return `/data-quality?snapshot=${encodeURIComponent(ref)}`;
  if (ref.startsWith("off_")) return `/products?offer=${encodeURIComponent(ref)}`;
  if (ref.startsWith("clm_")) return `/knowledge?claim=${encodeURIComponent(ref)}`;
  if (ref.startsWith("cmp_")) return `/campaigns/${encodeURIComponent(ref)}`;
  if (ref.startsWith("crv_")) return `/creatives/${encodeURIComponent(ref)}`;
  if (ref.startsWith("acc_")) return `/ad-accounts?id=${encodeURIComponent(ref)}`;
  if (ref.startsWith("env_")) return "/allocation";
  if (ref.startsWith("rec_")) return `/recommendations/${encodeURIComponent(ref)}`;
  if (ref.startsWith("ap_")) return `/operations?plan=${encodeURIComponent(ref)}`;
  return null;
}

const ALERT_SELECT = `SELECT a.*, CASE a.severity WHEN 'P1' THEN 1 WHEN 'P2' THEN 2 ELSE 3 END AS severity_rank,
  u.name AS assignee_name, u.email AS assignee_email, u.phone_masked AS assignee_phone,
  coalesce(e.name, cr.name) AS entity_name, e.entity_type AS entity_type, acc.name AS account_name, acc.provider AS provider, acc.connection_state AS account_connection_state,
  c.title AS caused_by_title, c.severity AS caused_by_severity, c.state AS caused_by_state,
  (SELECT count(*) FROM alerts x WHERE x.caused_by_alert_id = a.id AND x.state <> 'resolved')::int AS effects_open
  FROM alerts a
  LEFT JOIN users u ON u.id = a.assignee_id
  LEFT JOIN ad_entities e ON e.id = a.entity_id AND e.tenant_id = a.tenant_id
  LEFT JOIN creatives cr ON cr.id = a.entity_id AND cr.tenant_id = a.tenant_id
  LEFT JOIN ad_accounts acc ON acc.id = a.account_id AND acc.tenant_id = a.tenant_id
  LEFT JOIN alerts c ON c.id = a.caused_by_alert_id AND c.tenant_id = a.tenant_id`;

/** Điều kiện phạm vi: người bị giới hạn brand/tài khoản chỉ thấy cảnh báo thuộc phạm vi (cảnh báo toàn doanh nghiệp bị ẩn). */
const VISIBLE = `($1::boolean = false OR (a.account_id IS NOT NULL AND a.account_id = ANY($2::text[])) OR (a.account_id IS NULL AND a.brand_id IS NOT NULL AND $3::text[] IS NOT NULL AND a.brand_id = ANY($3::text[])))`;

async function scopeParams(ctx: Ctx): Promise<[boolean, string[], string[] | null]> {
  const accounts = await ctx.scopedAccountIds();
  const brands = await ctx.scopedBrandIds();
  return [accounts !== null, accounts ?? [], brands];
}

function entityHref(id: string | null): string | null {
  if (!id) return null;
  return evidenceHref(id);
}

function listItem(r: any) {
  return {
    id: r.id,
    fingerprint: r.fingerprint,
    rule_id: r.rule_id,
    title: r.title,
    summary: r.summary,
    severity: r.severity as "P1" | "P2" | "P3",
    category: r.category as AlertCategory,
    category_label: ALERT_CATEGORY_LABEL[r.category as AlertCategory] ?? r.category,
    state: r.state as AlertState,
    state_label: ALERT_STATE_LABEL[r.state as AlertState] ?? r.state,
    count: r.count,
    first_seen: iso(r.first_seen),
    last_seen: iso(r.last_seen),
    snoozed_until: iso(r.snoozed_until),
    resolution_reason: r.resolution_reason,
    account_id: r.account_id,
    account_name: r.account_name ?? null,
    provider: r.provider ?? null,
    brand_id: r.brand_id,
    entity_id: r.entity_id,
    entity_name: r.entity_name ?? null,
    entity_href: entityHref(r.entity_id),
    assignee_id: r.assignee_id,
    assignee_name: r.assignee_name ?? null,
    assignee_email: r.assignee_email ?? null,
    caused_by_alert_id: r.caused_by_alert_id,
    caused_by_title: r.caused_by_title ?? null,
    effects_open: Number(r.effects_open ?? 0),
    version: r.version
  };
}

/** Mở lại tự động cảnh báo tạm ẩn đã hết hạn (không gửi thông báo mới). */
async function reopenExpiredSnoozes(ctx: Ctx) {
  const now = ctx.nowIso();
  await ctx.q(
    "UPDATE alerts SET state = 'open', snoozed_until = NULL, updated_at = $1::timestamptz, version = version + 1, timeline = timeline || jsonb_build_array(jsonb_build_object('at', $2::text, 'text', 'Hết hạn tạm ẩn, cảnh báo mở lại')) WHERE state = 'snoozed' AND snoozed_until <= $1::timestamptz",
    [now, now]
  );
}

interface Member { user_id: string; name: string; email: string; roles: string[]; scope: { brand_ids: string[] | null; account_ids: string[] | null } }

async function loadMembers(ctx: Ctx): Promise<Member[]> {
  const rows = await ctx.q<any>("SELECT m.user_id, m.roles, m.scope_json, u.name, u.email FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.status = 'active' ORDER BY u.name");
  return rows
    .filter((r) => permissionsForRoles(r.roles).has("alert.read"))
    .map((r) => ({ user_id: r.user_id, name: r.name, email: r.email, roles: r.roles, scope: r.scope_json ?? { brand_ids: null, account_ids: null } }));
}

/** Thành viên có phạm vi bao cảnh báo không (brand gồm brand con). */
async function coverageChecker(ctx: Ctx) {
  const brands = await ctx.q<{ id: string; parent_brand_id: string | null }>("SELECT id, parent_brand_id FROM brands");
  const accounts = await ctx.q<{ id: string; brand_id: string }>("SELECT id, brand_id FROM ad_accounts");
  const accBrand = new Map(accounts.map((a) => [a.id, a.brand_id]));
  const expand = (ids: string[]) => {
    const out = new Set(ids);
    let grew = true;
    while (grew) {
      grew = false;
      for (const b of brands) if (b.parent_brand_id && out.has(b.parent_brand_id) && !out.has(b.id)) {
        out.add(b.id);
        grew = true;
      }
    }
    return out;
  };
  return (scope: Member["scope"], alert: { account_id: string | null; brand_id: string | null }) => {
    if (!scope?.brand_ids && !scope?.account_ids) return true;
    if (alert.account_id) {
      if (scope.account_ids && !scope.account_ids.includes(alert.account_id)) return false;
      if (scope.brand_ids && !expand(scope.brand_ids).has(accBrand.get(alert.account_id) ?? "")) return false;
      return true;
    }
    if (alert.brand_id && scope.brand_ids) return expand(scope.brand_ids).has(alert.brand_id);
    return false;
  };
}

function roleLabels(roles: string[]) {
  return roles.map((r) => (ROLES as Record<string, { label: string }>)[r]?.label ?? r);
}

/** Tự xác minh điều kiện khắc phục: nguồn dữ liệu đủ mới, kết nối khoẻ. */
async function selfVerify(ctx: Ctx, a: any) {
  const checks: { label: string; ok: boolean; detail: string }[] = [];
  const refs: string[] = (Array.isArray(a.evidence) ? a.evidence : []).map((e: any) => e?.ref).filter((x: unknown): x is string => typeof x === "string");
  const srcIds = [...new Set(refs.filter((r) => r.startsWith("src_")))];
  if (srcIds.length) {
    const srcs = await ctx.q<any>("SELECT id, name, status, watermark, quality_policy FROM data_sources WHERE id = ANY($1)", [srcIds]);
    for (const s of srcs) {
      const age = s.watermark ? (ctx.now().getTime() - new Date(s.watermark).getTime()) / 3_600_000 : null;
      const max = Number(s.quality_policy?.max_freshness_hours ?? 6);
      checks.push({ label: `Nguồn ${s.name} đủ mới`, ok: s.status === "connected" && age !== null && age <= max, detail: age === null ? "Chưa đồng bộ" : `Cập nhật ${age.toFixed(1)} giờ trước (ngưỡng ${max} giờ), trạng thái ${s.status}` });
    }
  }
  if (a.category === "connection" && a.account_id) {
    const acc = (await ctx.q<any>("SELECT name, connection_state FROM ad_accounts WHERE id = $1", [a.account_id]))[0];
    if (acc) checks.push({ label: `Kết nối ${acc.name} hoạt động`, ok: acc.connection_state === "healthy", detail: `Trạng thái kết nối: ${acc.connection_state}` });
  }
  return { possible: checks.length > 0, ok: checks.length > 0 && checks.every((c) => c.ok), checks };
}

function flowAllowed(from: AlertState, to: AlertState, now: Date): boolean {
  const msg = validateAlertTransition(from, to, { snooze_until: new Date(now.getTime() + 3_600_000).toISOString(), resolution_reason: "kiểm tra luồng", auto_verified: true, now });
  return msg === null;
}

async function loadVisible(ctx: Ctx, id: string) {
  const [scoped, accs, brands] = await scopeParams(ctx);
  const r = (await ctx.q<any>(`${ALERT_SELECT} WHERE ${VISIBLE} AND a.id = $4`, [scoped, accs, brands, id]))[0];
  if (!r) throw new DomainError("NOT_FOUND");
  return r;
}

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/alerts", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("alert.read");
    const q = z.object({
      state: z.string().optional(),
      severity: z.string().optional(),
      category: z.string().optional(),
      assignee: z.string().optional(),
      window: z.enum(["24h", "7d", "30d", "all"]).optional(),
      q: z.string().max(80).optional(),
      sort: z.string().optional(),
      cursor: z.string().optional(),
      limit: z.coerce.number().optional()
    }).parse(req.query ?? {});
    await reopenExpiredSnoozes(ctx);
    const [scoped, accs, brands] = await scopeParams(ctx);
    const list = (v?: string) => (v ? v.split(",").map((x) => x.trim()).filter(Boolean) : null);
    const states = q.state === "all" ? null : list(q.state) ?? ["open", "acknowledged", "investigating", "snoozed"];
    const windowH = q.window === "24h" ? 24 : q.window === "7d" ? 168 : q.window === "30d" ? 720 : null;
    const since = windowH === null ? null : new Date(ctx.now().getTime() - windowH * 3_600_000).toISOString();
    const assignee = q.assignee === "me" ? ctx.user.id : q.assignee && q.assignee !== "none" ? q.assignee : null;
    const like = q.q ? `%${q.q.replace(/[%_]/g, "")}%` : null;
    const rows = await ctx.q<any>(
      `${ALERT_SELECT} WHERE ${VISIBLE}
        AND ($4::text[] IS NULL OR a.state = ANY($4)) AND ($5::text[] IS NULL OR a.severity = ANY($5)) AND ($6::text[] IS NULL OR a.category = ANY($6))
        AND ($7::text IS NULL OR a.assignee_id = $7) AND ($8::boolean = false OR a.assignee_id IS NULL)
        AND ($9::timestamptz IS NULL OR a.last_seen >= $9::timestamptz) AND ($10::text IS NULL OR a.title ILIKE $10 OR a.summary ILIKE $10)`,
      [scoped, accs, brands, states, list(q.severity), list(q.category), assignee, q.assignee === "none", since, like]
    );
    const s = pickSort(q.sort, SORTS, "severity_rank");
    const sorted = q.sort ? sortRows(rows, s.key, s.dir) : [...rows].sort((x, y) => x.severity_rank - y.severity_rank || new Date(y.last_seen).getTime() - new Date(x.last_seen).getTime() || String(x.id).localeCompare(String(y.id)));
    const { items, page } = pageOf(sorted, q.cursor, q.limit ?? 50);

    // Đếm trên toàn bộ cảnh báo trong phạm vi và cửa sổ thời gian (không phụ thuộc bộ lọc trạng thái/mức độ)
    const all = await ctx.q<{ severity: string; category: string; state: string; first_seen: Date; last_seen: Date }>(
      `SELECT a.severity, a.category, a.state, a.first_seen, a.last_seen FROM alerts a WHERE ${VISIBLE} AND ($4::timestamptz IS NULL OR a.last_seen >= $4::timestamptz)`,
      [scoped, accs, brands, since]
    );
    const active = all.filter((r) => r.state !== "resolved");
    const count = (arr: typeof all, k: "severity" | "category" | "state") => arr.reduce<Record<string, number>>((m, r) => ((m[r[k]] = (m[r[k]] ?? 0) + 1), m), {});
    const today = localDate(ctx.now(), ctx.tenant.timezone);
    const trend: { date: string; active: number; new: number }[] = [];
    for (let i = 6; i >= 0; i--) {
      const dt = new Date(`${today}T00:00:00Z`);
      dt.setUTCDate(dt.getUTCDate() - i);
      const day = dt.toISOString().slice(0, 10);
      const act = all.filter((r) => localDate(new Date(r.first_seen), ctx.tenant.timezone) <= day && localDate(new Date(r.last_seen), ctx.tenant.timezone) >= day).length;
      const created = all.filter((r) => localDate(new Date(r.first_seen), ctx.tenant.timezone) === day).length;
      trend.push({ date: day, active: act, new: created });
    }
    const members = await loadMembers(ctx);
    return sendOk(reply, {
      items: items.map(listItem),
      counts: { by_severity: count(active, "severity"), by_category: count(active, "category"), by_state: count(all, "state"), total_active: active.length, total: all.length },
      trend,
      assignees: members.map((m) => ({ id: m.user_id, name: m.name, email: m.email, role_labels: roleLabels(m.roles) })),
      can_manage: ctx.has("alert.manage"),
      filters: { state: states, window: q.window ?? "all" }
    }, await ctx.meta(), { page });
  });

  app.get("/api/v1/alerts/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("alert.read");
    const { id } = req.params as { id: string };
    await reopenExpiredSnoozes(ctx);
    const r = await loadVisible(ctx, id);
    const [scoped, accs, brands] = await scopeParams(ctx);
    const effects = await ctx.q<any>(`${ALERT_SELECT} WHERE ${VISIBLE} AND a.caused_by_alert_id = $4 ORDER BY a.severity, a.last_seen DESC`, [scoped, accs, brands, id]);
    const cause = r.caused_by_alert_id ? (await ctx.q<any>(`${ALERT_SELECT} WHERE ${VISIBLE} AND a.id = $4`, [scoped, accs, brands, r.caused_by_alert_id]))[0] ?? null : null;
    const evidence = (Array.isArray(r.evidence) ? r.evidence : []).map((e: any) => ({ label: String(e?.label ?? ""), value: e?.value === undefined || e?.value === null ? null : String(e.value), ref: e?.ref ?? null, href: evidenceHref(e?.ref) }));
    const diagRefs: string[] = Array.isArray(r.diagnosis?.evidence_refs) ? r.diagnosis.evidence_refs.map(String) : [];
    const refs: string[] = diagRefs.length ? diagRefs : evidence.map((e: { ref: string | null }) => e.ref).filter((x: string | null): x is string => Boolean(x));
    // Chỉ nguồn đang có vấn đề mới liên quan tới quyết định bị ảnh hưởng
    const srcRefs = (await ctx.q<{ id: string }>("SELECT id FROM data_sources WHERE id = ANY($1) AND status <> 'connected'", [refs.filter((x) => x.startsWith("src_"))])).map((x) => x.id);
    const recs = await ctx.q<any>(
      "SELECT id, title, state, blocked_reason, account_id FROM recommendations WHERE (target_id = $1 OR depends_on_sources && $2::text[]) AND state NOT IN ('verified','rejected','expired','cancelled','failed') AND ($3::boolean = false OR account_id = ANY($4::text[])) ORDER BY created_at DESC LIMIT 6",
      [r.entity_id ?? "", srcRefs, scoped, accs]
    );
    const trail = await ctx.q<any>("SELECT action, summary, actor_name, occurred_at FROM audit_events WHERE object_type = 'alert' AND object_id = $1 ORDER BY occurred_at DESC LIMIT 30", [id]);
    const diag = r.diagnosis ?? {};
    const arr = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);
    const members = await loadMembers(ctx);
    const covers = await coverageChecker(ctx);
    const assignable = members.filter((m) => covers(m.scope, { account_id: r.account_id, brand_id: r.brand_id }));
    const verify = await selfVerify(ctx, r);
    const now = ctx.now();
    const from = r.state as AlertState;
    const manage = ctx.has("alert.manage");
    const deny = "Bạn không có quyền xử lý cảnh báo";
    const stateMsg = `Cảnh báo đang ở trạng thái ${ALERT_STATE_LABEL[from]}`;
    const reasons: Record<AlertAction, string | null> = {
      acknowledge: !manage ? deny : flowAllowed(from, "acknowledged", now) ? null : stateMsg,
      assign: !manage ? deny : from === "resolved" ? "Cảnh báo đã đóng, mở lại trước khi phân công" : assignable.length === 0 ? "Không có thành viên nào trong phạm vi cảnh báo" : null,
      investigate: !manage ? deny : flowAllowed(from, "investigating", now) ? null : stateMsg,
      snooze: !manage ? deny : flowAllowed(from, "snoozed", now) ? null : stateMsg,
      resolve: !manage ? deny : flowAllowed(from, "resolved", now) ? null : stateMsg,
      reopen: !manage ? deny : flowAllowed(from, "open", now) ? null : stateMsg
    };
    const primaryHref = evidence.find((e: { href: string | null }) => e.href)?.href ?? entityHref(r.entity_id) ?? (r.account_id ? evidenceHref(r.account_id) : null);
    return sendOk(reply, {
      ...listItem(r),
      evidence,
      diagnosis: {
        observed_facts: arr(diag.observed_facts),
        hypotheses: arr(diag.hypotheses),
        evidence_refs: arr(diag.evidence_refs),
        missing_evidence: arr(diag.missing_evidence),
        confidence_reason: diag.confidence_reason ? String(diag.confidence_reason) : null,
        recommended_next_step: diag.recommended_next_step ? String(diag.recommended_next_step) : null
      },
      timeline: (Array.isArray(r.timeline) ? r.timeline : []).map((t: any) => ({ at: iso(t?.at), text: String(t?.text ?? ""), actor: t?.actor ?? null })).sort((x: { at: string | null }, y: { at: string | null }) => String(x.at).localeCompare(String(y.at))),
      cause: cause ? { id: cause.id, title: cause.title, severity: cause.severity, state: cause.state, state_label: ALERT_STATE_LABEL[cause.state as AlertState] } : null,
      effects: effects.map((e) => ({ id: e.id, title: e.title, severity: e.severity, state: e.state, state_label: ALERT_STATE_LABEL[e.state as AlertState], count: e.count })),
      related_recommendations: recs.map((x) => ({ id: x.id, title: x.title, state: x.state, blocked_reason: x.blocked_reason, href: `/recommendations/${x.id}` })),
      account: r.account_id ? { id: r.account_id, name: r.account_name, provider: r.provider, connection_state: r.account_connection_state } : null,
      assignee: r.assignee_id ? { id: r.assignee_id, name: r.assignee_name, email: r.assignee_email, phone_masked: r.assignee_phone } : null,
      assignable: assignable.map((m) => ({ id: m.user_id, name: m.name, email: m.email, role_labels: roleLabels(m.roles) })),
      self_verify: verify,
      source_href: primaryHref,
      audit: trail.map((t) => ({ action: t.action, summary: t.summary, actor_name: t.actor_name, at: iso(t.occurred_at) })),
      action_reasons: reasons,
      max_snooze_days: MAX_SNOOZE_DAYS,
      note_vi: "Nhận xử lý chỉ cập nhật trạng thái cảnh báo, không tự chạy đề xuất hay thay đổi quảng cáo."
    }, await ctx.meta());
  });

  app.patch("/api/v1/alerts/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("alert.manage");
    const { id } = req.params as { id: string };
    return withIdempotency(req, reply, `PATCH /alerts/${id}`, async () => {
      const b = z.object({
        action: z.enum(ACTIONS, { message: "Thao tác không hợp lệ" }),
        assignee_id: z.string().min(1).optional(),
        snooze_until: z.string().refine((v) => !Number.isNaN(Date.parse(v)), "Thời hạn tạm ẩn không hợp lệ").optional(),
        reason: z.string().trim().max(1000).optional(),
        version: z.number().int()
      }).parse(req.body ?? {});
      const cur = await loadVisible(ctx, id);
      const now = ctx.now();
      // Kiểm tra người được phân công: active, có alert.read, phạm vi bao cảnh báo
      let assignee: { id: string; name: string } | null = null;
      if (b.action === "assign" && !b.assignee_id) throw new DomainError("VALIDATION_FAILED", "Chọn người phụ trách", { fieldErrors: { assignee_id: "Chọn người phụ trách" } });
      if (b.assignee_id) {
        const m = (await loadMembers(ctx)).find((x) => x.user_id === b.assignee_id);
        const covers = await coverageChecker(ctx);
        if (!m) throw new DomainError("VALIDATION_FAILED", "Người được phân công không phải thành viên đang hoạt động có quyền xem cảnh báo", { fieldErrors: { assignee_id: "Không hợp lệ" } });
        if (!covers(m.scope, { account_id: cur.account_id, brand_id: cur.brand_id })) throw new DomainError("VALIDATION_FAILED", "Người được phân công không có phạm vi trên tài khoản/thương hiệu của cảnh báo", { fieldErrors: { assignee_id: "Ngoài phạm vi" } });
        assignee = { id: m.user_id, name: m.name };
      }
      if (b.action === "snooze" && b.snooze_until && new Date(b.snooze_until).getTime() > now.getTime() + MAX_SNOOZE_DAYS * 86_400_000) {
        throw new DomainError("VALIDATION_FAILED", `Tạm ẩn tối đa ${MAX_SNOOZE_DAYS} ngày`, { fieldErrors: { snooze_until: `Tối đa ${MAX_SNOOZE_DAYS} ngày` } });
      }
      const hasReason = Boolean(b.reason && b.reason.length >= 5);
      const verify = b.action === "resolve" && !hasReason ? await selfVerify(ctx, cur) : null;
      const out = await ctx.tx(async (q) => {
        const a = (await q.query<any>("SELECT * FROM alerts WHERE id = $1 FOR UPDATE", [id])).rows[0];
        if (!a) throw new DomainError("NOT_FOUND");
        if (a.version !== b.version) throw new DomainError("CONFLICT", "Cảnh báo vừa được người khác cập nhật, vui lòng tải lại");
        const from = a.state as AlertState;
        const to = ACTION_TARGET[b.action];
        let newState: AlertState = from;
        let newAssignee: string | null = a.assignee_id;
        let snoozedUntil: string | null = from === "snoozed" ? iso(a.snoozed_until) : null;
        let resolution: string | null = a.resolution_reason;
        let text = "";
        if (b.action === "assign") {
          if (from === "resolved") throw new DomainError("CONFLICT", "Cảnh báo đã đóng, mở lại trước khi phân công");
          newAssignee = assignee!.id;
          text = `Phân công cho ${assignee!.name}${b.reason ? `: ${b.reason}` : ""}`;
        } else {
          const msg = validateAlertTransition(from, to!, { snooze_until: b.snooze_until ?? null, resolution_reason: b.reason ?? null, auto_verified: Boolean(verify?.ok), now });
          if (msg) {
            if (msg.startsWith("Không chuyển được")) throw new DomainError("CONFLICT", `${ACTION_LABEL[b.action]} không áp dụng được: cảnh báo đang ở trạng thái ${ALERT_STATE_LABEL[from]}`);
            const field = to === "snoozed" ? "snooze_until" : "reason";
            throw new DomainError("VALIDATION_FAILED", verify && verify.possible && !verify.ok ? `${msg}. Tự xác minh chưa đạt: ${verify.checks.filter((c) => !c.ok).map((c) => `${c.label} (${c.detail})`).join("; ")}` : msg, { fieldErrors: { [field]: msg } });
          }
          newState = to!;
          if (b.action === "acknowledge" || b.action === "investigate") newAssignee = assignee?.id ?? a.assignee_id ?? ctx.user.id;
          if (b.action === "snooze") snoozedUntil = new Date(b.snooze_until!).toISOString();
          else snoozedUntil = null;
          if (b.action === "resolve") resolution = hasReason ? b.reason! : `Tự xác minh: ${verify!.checks.map((c) => c.label).join("; ")}`;
          if (b.action === "reopen") {
            resolution = null;
            if (from === "resolved") {
              const dup = (await q.query<{ id: string }>("SELECT id FROM alerts WHERE fingerprint = $1 AND state <> 'resolved' AND id <> $2", [a.fingerprint, id])).rows[0];
              if (dup) throw new DomainError("CONFLICT", `Đã có cảnh báo cùng dấu vết đang mở (${dup.id}); xử lý trên cảnh báo đó`, { details: { open_alert_id: dup.id } });
            }
          }
          const who = newAssignee && newAssignee !== a.assignee_id ? ` (phụ trách: ${assignee?.name ?? ctx.user.name})` : "";
          text = b.action === "snooze" ? `Tạm ẩn đến ${snoozedUntil}${b.reason ? `: ${b.reason}` : ""}` : b.action === "resolve" ? `Đánh dấu đã xử lý: ${resolution}` : `${ACTION_LABEL[b.action]}${who}${b.reason ? `: ${b.reason}` : ""}`;
        }
        const entry = { at: ctx.nowIso(), text, actor: ctx.user.name };
        await q.query(
          "UPDATE alerts SET state = $2, assignee_id = $3, snoozed_until = $4, resolution_reason = $5, timeline = timeline || $6::jsonb, updated_at = $7, version = version + 1 WHERE id = $1",
          [id, newState, newAssignee, snoozedUntil, resolution, JSON.stringify([entry]), ctx.nowIso()]
        );
        await audit(q, ctx, { action: `alert.${b.action}`, object_type: "alert", object_id: id, summary: `${a.title}: ${text}` });
        if (b.action === "resolve") await outbox(q, ctx, "alert.resolved", id, { id, fingerprint: a.fingerprint });
        return { id, state: newState, state_label: ALERT_STATE_LABEL[newState], assignee_id: newAssignee, snoozed_until: snoozedUntil, resolution_reason: resolution, version: a.version + 1, timeline_entry: entry, recommendations_executed: 0 };
      });
      return { status: 200, body: { data: out, meta: await ctx.meta() } };
    }, { required: true });
  });
}
