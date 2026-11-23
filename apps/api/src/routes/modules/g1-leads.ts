/**
 * G1 · M04/M05/M34: danh sách lead (lọc, sắp xếp allowlist, phân trang 50, tổng kết theo bộ lọc, chỉ bản ghi đọc được),
 * chi tiết lead (lịch sử nhận, chủ sở hữu, hoạt động, điểm + lý do + thiếu, quyền liên hệ, bước tiếp), tạo tay (kiểm liên hệ,
 * gợi ý trùng trong doanh nghiệp, chạy chia lead), sửa (expected_version), kiểm tra trùng.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, LEAD_STATUS_LABELS, zId, zIsoTime, zReason, zVersion } from "@taki/contracts";
import { addBusinessMinutes, canTransition, fold, localParts, localToUtc, newId, normalizeEmail, normalizePhone, periodBounds, addDays } from "@taki/domain";
import { hashPayload } from "@taki/domain/hash";
import type { ServerDeps } from "../../server";
import { iso, pageOf, sendOk, sortRows } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion, membersLite, lite } from "../../lib/common";
import { activityVisibilitySql, customerVisibilitySql, leadVisibilitySql, maskContactFields, opportunityVisibilitySql, requireLead } from "../../lib/access";
import { contactability, nextCode, teamCalendar } from "../../lib/crm";
import {
  activeRuleSet, actorOfCtx, applyRouting, assertLeadPerm, assertMemberCanReceive, canEditRow, checkContact, clean, computeScore, DECISION_ROLE_LABELS, findDuplicates, LEAD_SOURCES, LEAD_STATUSES, leadRowDto,
  leadSearchText, loadRefs, normUtm, planRouting, qOf, QUALIFICATION_FIELDS, shareEditSql, slaInfo, sourceLabel, storeScore
} from "./g1-shared";

const zQual = z.record(z.string().max(40), z.string().max(300)).refine((o) => Object.keys(o).length <= 12, "Tối đa 12 trường");
const zOptText = (max: number) => z.string().max(max).nullable().optional();

const zListQuery = z.object({
  q: z.string().max(200).optional(),
  status: z.string().max(200).optional(),
  source: z.string().max(200).optional(),
  kind: z.enum(["b2b", "b2c"]).optional(),
  owner: z.string().max(80).optional(),
  team: z.string().max(80).optional(),
  campaign: z.string().max(80).optional(),
  product: z.string().max(80).optional(),
  sla: z.enum(["breached", "at_risk", "pending", "met", "not_applicable", "open"]).optional(),
  score_min: z.coerce.number().int().min(0).max(100).optional(),
  score_max: z.coerce.number().int().min(0).max(100).optional(),
  view: z.enum(["all", "mine", "to_accept", "queue"]).optional(),
  include_test: z.enum(["0", "1"]).optional(),
  received_from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  received_to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  sort: z.string().max(40).optional(),
  cursor: z.string().max(400).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional()
});

const SORT_KEYS = ["received_at", "score", "code", "display_name", "status", "next_action_due_at", "sla_due", "owner"] as const;

const zCreate = z.strictObject({
  kind: z.enum(["b2c", "b2b"]),
  full_name: zOptText(200),
  org_name: zOptText(200),
  title: zOptText(120),
  email: zOptText(200),
  phone: zOptText(40),
  region: zOptText(80),
  source: z.enum(["manual", "referral", "event", "affiliate"]).default("manual"),
  need: zOptText(1000),
  product_interest: zId.nullable().optional(),
  qualification: zQual.optional(),
  next_action: zOptText(300),
  next_action_due_at: zIsoTime.nullable().optional(),
  campaign_id: zId.nullable().optional(),
  utm: z.record(z.string().max(40), z.string().max(200)).optional(),
  confirm_not_duplicate: z.boolean().optional(),
  assign_to_me: z.boolean().optional()
});

const zPatch = z.strictObject({
  expected_version: zVersion,
  kind: z.enum(["b2c", "b2b"]).optional(),
  full_name: zOptText(200),
  org_name: zOptText(200),
  title: zOptText(120),
  email: zOptText(200),
  phone: zOptText(40),
  region: zOptText(80),
  need: zOptText(1000),
  product_interest: zId.nullable().optional(),
  qualification: zQual.optional(),
  next_action: zOptText(300),
  next_action_due_at: zIsoTime.nullable().optional(),
  campaign_id: zId.nullable().optional(),
  attribution_reason: zReason.optional()
});

export async function registerLeadRoutes(app: FastifyInstance, _deps: ServerDeps) {
  // ------------------------------------------------------------ M04 / M34 danh sách
  app.get("/api/v1/leads", async (req, reply) => {
    const ctx = req.ctx;
    assertLeadPerm(ctx);
    const f = zListQuery.parse(req.query ?? {});
    const now = ctx.nowIso();
    const tz = ctx.tenant.timezone || "Asia/Ho_Chi_Minh";
    const params: unknown[] = [];
    const add = (v: unknown) => {
      params.push(v);
      return `$${params.length}`;
    };
    const where: string[] = [leadVisibilitySql(ctx, "l", params)];
    const statuses = (f.status ?? "").split(",").filter((s) => (LEAD_STATUSES as readonly string[]).includes(s));
    if (statuses.length) where.push(`l.status = ANY(${add(statuses)})`);
    else where.push("l.status <> 'merged'");
    const sources = (f.source ?? "").split(",").filter((s) => (LEAD_SOURCES as readonly string[]).includes(s));
    if (sources.length) where.push(`l.source = ANY(${add(sources)})`);
    if (f.kind) where.push(`l.kind = ${add(f.kind)}`);
    if (f.owner === "me") where.push(`l.owner_id = ${add(ctx.member.id)}`);
    else if (f.owner === "unassigned") where.push("l.owner_id IS NULL");
    else if (f.owner) where.push(`l.owner_id = ${add(f.owner)}`);
    if (f.team) where.push(`l.team_id = ${add(f.team)}`);
    if (f.campaign) where.push(`l.campaign_id = ${add(f.campaign)}`);
    if (f.product) where.push(`l.product_interest = ${add(f.product)}`);
    if (f.score_min !== undefined) where.push(`l.score >= ${add(f.score_min)}`);
    if (f.score_max !== undefined) where.push(`l.score <= ${add(f.score_max)}`);
    if (f.view === "mine") where.push(`l.owner_id = ${add(ctx.member.id)}`);
    if (f.view === "to_accept") where.push(`l.owner_id = ${add(ctx.member.id)} AND l.accepted_at IS NULL AND l.status IN ('new','assigned')`);
    if (f.view === "queue") where.push("l.owner_id IS NULL AND l.status IN ('new','needs_info')");
    if (f.include_test !== "1") where.push("l.is_test = false");
    if (f.received_from) where.push(`l.received_at >= ${add(new Date(localToUtc(f.received_from, "00:00", tz)).toISOString())}`);
    if (f.received_to) where.push(`l.received_at < ${add(new Date(localToUtc(addDays(f.received_to, 1), "00:00", tz)).toISOString())}`);
    if (f.q && f.q.trim()) {
      const words = fold(f.q).split(" ").filter(Boolean).slice(0, 6);
      const alt: string[] = [];
      const ph = normalizePhone(f.q);
      if (ph.ok) alt.push(`l.phone_norm = ${add(ph.e164)}`);
      const em = normalizeEmail(f.q);
      if (em.ok) alt.push(`lower(l.email_norm) = lower(${add(em.normalized)})`);
      const wordsSql = words.length ? words.map((w) => `l.search_text LIKE ${add(`%${w}%`)}`).join(" AND ") : "FALSE";
      where.push(`((${wordsSql})${alt.map((a) => ` OR ${a}`).join("")})`);
    }
    const se = shareEditSql(ctx, "l", params);
    const rows = await ctx.q<any>(`SELECT l.*, ${se} AS share_edit FROM leads l WHERE ${where.join(" AND ")}`, params);
    const refs = await loadRefs(ctx);
    const members = await membersLite(ctx, rows.flatMap((r) => [r.owner_id, r.duty_member_id]));
    let items = rows.map((r) => leadRowDto(ctx, r, refs, members, now));
    if (f.sla === "open") items = items.filter((i) => i.sla.kind !== null);
    else if (f.sla) items = items.filter((i) => i.sla.state === f.sla);

    // Tổng kết theo bộ lọc (chỉ bản ghi đã lọc quyền)
    const month = localParts(now, tz).date.slice(0, 7);
    const pb = periodBounds("month", month, tz);
    const by_status: Record<string, number> = {};
    const by_source: Record<string, number> = {};
    for (const i of items) {
      by_status[i.status] = (by_status[i.status] ?? 0) + 1;
      by_source[i.source] = (by_source[i.source] ?? 0) + 1;
    }
    const summary = {
      total: items.length,
      period: month,
      new_in_period: { value: items.filter((i) => !i.is_test && i.received_at && i.received_at >= pb.from && i.received_at < pb.to).length, definition: "Lead không trùng sự kiện nhận trong tháng hiện tại, loại bản ghi test và bản đã hợp nhất (theo bộ lọc và quyền của bạn)" },
      qualified: by_status.qualified ?? 0,
      unassigned: items.filter((i) => !i.owner && i.status === "new").length,
      needs_info: by_status.needs_info ?? 0,
      sla_breached: items.filter((i) => i.sla.state === "breached" && i.sla.kind !== null).length,
      to_accept_mine: items.filter((i) => i.owner?.id === ctx.member.id && !i.accepted_at && ["new", "assigned"].includes(i.status)).length,
      by_status: Object.entries(by_status).map(([status, n]) => ({ status, label: LEAD_STATUS_LABELS[status] ?? status, n })),
      by_source: Object.entries(by_source).map(([source, n]) => ({ source, label: sourceLabel(source, null), n }))
    };

    const s = (() => {
      const raw = (f.sort ?? "-received_at").trim();
      const desc = raw.startsWith("-");
      const key = desc ? raw.slice(1) : raw;
      return (SORT_KEYS as readonly string[]).includes(key) ? { key, dir: desc ? "desc" as const : "asc" as const } : { key: "received_at", dir: "desc" as const };
    })();
    const keyed = items.map((i) => ({ ...i, _k: s.key === "sla_due" ? i.sla.due_at : s.key === "owner" ? i.owner?.display_name ?? null : (i as any)[s.key] }));
    const sorted = sortRows(keyed, "_k", s.dir).map(({ _k, ...rest }) => rest);
    const { cursor: _c, limit: _l, ...filterKey } = f;
    const pg = pageOf(sorted, f.cursor, f.limit ?? 50, `leads:${ctx.member.id}:${hashPayload(filterKey)}`);
    return sendOk(reply, { items: pg.items, summary, sort: `${s.dir === "desc" ? "-" : ""}${s.key}` }, ctx.meta({ as_of: now, freshness: "fresh", completeness: "complete", definition_version: "lead-list-v1" }), { page: pg.page });
  });

  // ------------------------------------------------------------ M05 chi tiết
  app.get("/api/v1/leads/:id", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = z.object({ id: zId }).parse(req.params);
    const { row: l } = await requireLead(ctx, id, "read");
    const now = ctx.nowIso();
    const refs = await loadRefs(ctx);
    const rq = qOf(ctx);
    const events = await ctx.q<any>("SELECT id, source_system, external_id, outcome, payload_redacted, payload_expires_at, received_at, correlation_id FROM lead_events WHERE lead_id = $1 ORDER BY received_at, id", [id]);
    const history = await ctx.q<any>("SELECT id, kind, from_owner_id, to_owner_id, reason, rule_id, changed_by, changed_at FROM lead_owner_history WHERE lead_id = $1 ORDER BY changed_at, id", [id]);
    const ap: unknown[] = [id];
    const acts = ctx.has("activity.use") || ctx.scope === "tenant" ? await ctx.q<any>(`SELECT a.id, a.kind, a.subject, a.status, a.due_at, a.start_at, a.done_at, a.outcome, a.outcome_note, a.owner_id, a.created_at FROM activities a WHERE a.lead_id = $1 AND ${activityVisibilitySql(ctx, "a", ap)} ORDER BY COALESCE(a.done_at, a.start_at, a.due_at, a.created_at) DESC LIMIT 50`, ap) : [];
    const consents = await ctx.q<any>("SELECT id, channel, purpose, status, source, text_version, recorded_at, revoked_at FROM consents WHERE superseded_at IS NULL AND (lead_id = $1 OR ($2::text IS NOT NULL AND contact_id = $2)) ORDER BY recorded_at DESC", [id, l.converted_contact_id ?? null]);
    const sups = await ctx.q<any>("SELECT channel, purpose, reason, created_at FROM suppressions WHERE lifted_at IS NULL AND (lead_id = $1 OR ($2::text IS NOT NULL AND contact_id = $2))", [id, l.converted_contact_id ?? null]);
    const dups = await ctx.q<any>("SELECT id, a_id, b_id, match_on, confidence, shared_contact, status, note, created_at FROM duplicate_candidates WHERE object_type = 'lead' AND status = 'open' AND (a_id = $1 OR b_id = $1) ORDER BY created_at", [id]);
    const otherIds = dups.map((d) => (d.a_id === id ? d.b_id : d.a_id));
    let visibleOthers = new Map<string, any>();
    if (otherIds.length) {
      const vp: unknown[] = [otherIds];
      visibleOthers = new Map((await ctx.q<any>(`SELECT l.id, l.code, l.full_name, l.org_name, l.owner_id, l.status FROM leads l WHERE l.id = ANY($1) AND ${leadVisibilitySql(ctx, "l", vp)}`, vp)).map((r) => [r.id, r]));
    }
    const merges = await ctx.q<any>("SELECT id, primary_id, merged_id, reason, merged_by, merged_at, field_choices, affected FROM merge_records WHERE object_type = 'lead' AND (primary_id = $1 OR merged_id = $1) ORDER BY merged_at", [id]);
    const touches = await ctx.q<any>("SELECT id, kind, campaign_id, utm, occurred_at, source_system FROM touchpoints WHERE lead_id = $1 ORDER BY occurred_at", [id]);
    const attrib = await ctx.q<any>("SELECT id, field, before_value, after_value, reason, changed_by, changed_at FROM attribution_changes WHERE lead_id = $1 ORDER BY changed_at", [id]);
    const { rs } = await activeRuleSet(rq);
    const cal = await teamCalendar(rq, l.team_id);
    // Quyền liên hệ của lead: đọc lại từ CSDL tại thời điểm xem (gửi thật kiểm tra lại ngay trước khi gửi)
    const reach = await ctx.tx(async (q) => {
      const out: { channel: string; purpose: string; allowed: boolean; reason: string | null; consent_status: string }[] = [];
      for (const [channel, purpose] of [["phone", "care"], ["email", "care"], ["email", "marketing"], ["zalo", "care"]] as const) {
        const c = await contactability(q, { customer_id: l.converted_customer_id ?? null, contact_id: l.converted_contact_id ?? null, lead_id: id, channel, purpose });
        out.push({ channel, purpose, allowed: c.allowed, reason: c.reason, consent_status: c.consent_status });
      }
      return out;
    });
    let customer: any = null;
    let opportunity: any = null;
    if (l.converted_customer_id) {
      const cp: unknown[] = [l.converted_customer_id];
      const c = ctx.has("customer.read") ? (await ctx.q<any>(`SELECT c.id, c.code, c.display_name FROM customers c WHERE c.id = $1 AND ${customerVisibilitySql(ctx, "c", cp)}`, cp))[0] : null;
      customer = c ? { id: c.id, code: c.code, name: c.display_name, visible: true } : { id: null, code: null, name: null, visible: false };
    }
    if (l.converted_opportunity_id) {
      const op: unknown[] = [l.converted_opportunity_id];
      const o = (await ctx.q<any>(`SELECT o.id, o.code, o.name, o.status FROM opportunities o WHERE o.id = $1 AND ${opportunityVisibilitySql(ctx, "o", op)}`, op))[0];
      opportunity = o ? { id: o.id, code: o.code, name: o.name, status: o.status, visible: true } : { id: null, code: null, name: null, visible: false };
    }
    const memberIds = [l.owner_id, l.duty_member_id, l.created_by, l.qualified_by, l.converted_by, ...history.flatMap((h) => [h.from_owner_id, h.to_owner_id, h.changed_by]), ...acts.map((a) => a.owner_id), ...merges.map((m) => m.merged_by), ...attrib.map((a) => a.changed_by), ...[...visibleOthers.values()].map((o) => o.owner_id)];
    const members = await membersLite(ctx, memberIds);
    const base = leadRowDto(ctx, { ...l, share_edit: false }, refs, members, now);
    const access = await (async () => {
      const se: unknown[] = [id];
      const r = (await ctx.q<any>(`SELECT ${shareEditSql(ctx, "l", se)} AS share_edit FROM leads l WHERE l.id = $1`, se))[0];
      return canEditRow(ctx, { ...l, share_edit: Boolean(r?.share_edit) });
    })();
    const kind = (l.kind === "b2b" ? "b2b" : "b2c") as "b2b" | "b2c";
    const qual = l.qualification ?? {};
    const qualification = QUALIFICATION_FIELDS[kind].map((fd) => {
      const v = qual[fd.key];
      const isUnknown = v === "unknown";
      const display = v === undefined || v === null || v === "" ? null : isUnknown ? "Chưa biết" : fd.key === "decision_role" ? DECISION_ROLE_LABELS[v] ?? v : String(v);
      return { key: fd.key, label: fd.label, value: v ?? null, display, is_unknown: isUnknown, missing: v === undefined || v === null || v === "" };
    });
    const qualifiedMissing = qualifiedRequirements({ ...l });
    const transitions = (["verifying", "qualified", "nurturing", "unqualified", "unreachable", "new"] as const).filter((to) => canTransition("lead", l.status, to) && !(to === "new" && l.owner_id));
    const masked = maskContactFields(ctx, { phone: l.phone, email: l.email, phone_raw: l.phone_raw });
    return sendOk(reply, {
      ...base,
      can: { ...base.can, edit: access, assign: base.can.assign && access, convert: access && ["assigned", "verifying", "qualified"].includes(l.status) && Boolean(l.owner_id), merge: ctx.has("lead.merge") && access, transition: access && transitions.length > 0 },
      phone_raw: masked.phone_raw,
      title: l.title ?? null,
      created_by: lite(members, l.created_by),
      import_batch_id: l.import_batch_id ?? null,
      external_id: l.external_id ?? null,
      raw_source_ref: ctx.scope === "tenant" ? l.raw_source_ref ?? null : null,
      captured_at: iso(l.captured_at),
      qualification,
      qualified_at: iso(l.qualified_at),
      qualified_by: lite(members, l.qualified_by),
      qualified_missing: qualifiedMissing,
      transitions: transitions.map((t) => ({ to: t, label: LEAD_STATUS_LABELS[t] })),
      engagement: l.engagement ?? {},
      utm: l.utm ?? {},
      utm_norm: l.utm_norm ?? {},
      first_touch: l.first_touch ?? null,
      last_touch: l.last_touch ?? null,
      touchpoints: touches.map((t) => ({ id: t.id, kind: t.kind, campaign: t.campaign_id ? refs.campaigns.get(t.campaign_id) ?? null : null, utm: t.utm, occurred_at: iso(t.occurred_at), source_system: t.source_system })),
      attribution_changes: attrib.map((a) => ({ id: a.id, field: a.field, before: a.before_value, after: a.after_value, reason: a.reason, changed_by: lite(members, a.changed_by), changed_at: iso(a.changed_at) })),
      score_detail: {
        score: l.score ?? null, fit: l.score_fit ?? null, engagement: l.score_engagement ?? null, version: l.score_version ?? null, active_version: rs.version, is_current: l.score_version === rs.version, scored_at: iso(l.scored_at),
        reasons: l.score_reasons ?? [], missing: l.score_missing ?? [], fit_max: rs.fit_max, engagement_max: rs.engagement_max,
        meaning: "Điểm 0-100 là mức ưu tiên xử lý, không phải xác suất mua. Dữ liệu thiếu được liệt kê riêng, không tự bịa."
      },
      sla: slaInfo(l, now, cal),
      calendar: { timezone: cal.timezone, days: cal.days, start: cal.start, end: cal.end, breaks: cal.breaks ?? [], holidays: cal.holidays ?? [] },
      events: events.map((e) => ({ id: e.id, source_system: e.source_system, external_id: e.external_id, outcome: e.outcome, payload: e.payload_redacted, payload_expires_at: iso(e.payload_expires_at), received_at: iso(e.received_at), correlation_id: e.correlation_id })),
      owner_history: history.map((h) => ({ id: h.id, kind: h.kind, from: lite(members, h.from_owner_id), to: lite(members, h.to_owner_id), reason: h.reason, rule: h.rule_id ? refs.rules.get(h.rule_id) ?? null : null, changed_by: h.changed_by === "system" ? null : lite(members, h.changed_by), by_system: h.changed_by === "system", changed_at: iso(h.changed_at) })),
      activities: acts.map((a) => ({ id: a.id, kind: a.kind, subject: a.subject, status: a.status, due_at: iso(a.due_at), start_at: iso(a.start_at), done_at: iso(a.done_at), outcome: a.outcome, outcome_note: a.outcome_note, owner: lite(members, a.owner_id), created_at: iso(a.created_at) })),
      consents: consents.map((c) => ({ id: c.id, channel: c.channel, purpose: c.purpose, status: c.status, source: c.source, text_version: c.text_version, recorded_at: iso(c.recorded_at), revoked_at: iso(c.revoked_at) })),
      suppressions: sups.map((s) => ({ channel: s.channel, purpose: s.purpose, reason: s.reason, created_at: iso(s.created_at) })),
      contactability: reach,
      duplicates: dups.map((d) => {
        const otherId = d.a_id === id ? d.b_id : d.a_id;
        const o = visibleOthers.get(otherId);
        return { id: d.id, match_on: d.match_on, confidence: d.confidence, shared_contact: d.shared_contact, note: d.note, created_at: iso(d.created_at), other: o ? { id: o.id, code: o.code, name: o.full_name ?? o.org_name, owner: lite(members, o.owner_id), status: o.status, status_label: LEAD_STATUS_LABELS[o.status] ?? o.status } : null };
      }),
      merges: merges.map((m) => ({ id: m.id, primary_id: m.primary_id, merged_id: m.merged_id, reason: m.reason, merged_by: lite(members, m.merged_by), merged_at: iso(m.merged_at), field_choices: m.field_choices, affected: m.affected })),
      merged_into_id: l.merged_into_id ?? null,
      conversion: l.status === "converted" ? { converted_at: iso(l.converted_at), converted_by: lite(members, l.converted_by), customer, opportunity, account_id: l.converted_account_id ?? null, contact_id: l.converted_contact_id ?? null } : null
    }, ctx.meta({ as_of: now, freshness: "fresh", completeness: "complete", version: l.version }));
  });

  // ------------------------------------------------------------ kiểm tra trùng (form Thêm lead)
  app.post("/api/v1/leads/check-duplicates", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("lead.create", "lead.read");
    const body = z.strictObject({ phone: zOptText(40), email: zOptText(200), exclude_id: zId.optional() }).parse(req.body ?? {});
    const cc = checkContact(body.phone, body.email);
    const d = await findDuplicates(ctx, { phone_norm: cc.phone_norm, email_norm: cc.email_norm, exclude_ids: body.exclude_id ? [body.exclude_id] : [] });
    const members = await membersLite(ctx, d.candidates.map((c) => c.owner_id));
    return sendOk(reply, { field_errors: cc.field_errors, has_valid_contact: cc.has_valid, candidates: d.candidates.map((c) => ({ ...c, owner: lite(members, c.owner_id) })), hidden_count: d.hidden_count, total: d.total }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  // ------------------------------------------------------------ Thêm lead (M04/M34)
  app.post("/api/v1/leads", async (req, reply) =>
    withIdempotency(req, reply, "POST /leads", async () => {
      const ctx = req.ctx;
      ctx.require("lead.create");
      const b = zCreate.parse(req.body ?? {});
      const fullName = clean(b.full_name, 200);
      const orgName = clean(b.org_name, 200);
      if (!fullName && !orgName) throw new DomainError("VALIDATION_FAILED", "Cần tên người liên hệ hoặc tên tổ chức", { fieldErrors: { full_name: "Cần tên người liên hệ hoặc tên tổ chức" } });
      if (b.kind === "b2b" && !orgName) throw new DomainError("VALIDATION_FAILED", "Lead doanh nghiệp cần tên tổ chức", { fieldErrors: { org_name: "Bắt buộc với lead doanh nghiệp" } });
      const cc = checkContact(b.phone, b.email);
      if (Object.keys(cc.field_errors).length) throw new DomainError("VALIDATION_FAILED", "Liên hệ chưa đúng định dạng", { fieldErrors: cc.field_errors });
      if (!cc.has_valid) throw new DomainError("CONTACT_REQUIRED", undefined, { fieldErrors: { phone: "Cần điện thoại hoặc email hợp lệ", email: "Cần điện thoại hoặc email hợp lệ" } });
      if (b.product_interest && !(await ctx.q("SELECT 1 FROM products WHERE id = $1", [b.product_interest])).length) throw new DomainError("VALIDATION_FAILED", "Sản phẩm không hợp lệ", { fieldErrors: { product_interest: "Không tìm thấy sản phẩm" } });
      if (b.campaign_id && !(await ctx.q("SELECT 1 FROM campaigns WHERE id = $1", [b.campaign_id])).length) throw new DomainError("VALIDATION_FAILED", "Chiến dịch không hợp lệ", { fieldErrors: { campaign_id: "Không tìm thấy chiến dịch" } });
      const dup = await findDuplicates(ctx, { phone_norm: cc.phone_norm, email_norm: cc.email_norm });
      if (dup.total > 0 && !b.confirm_not_duplicate) {
        const members = await membersLite(ctx, dup.candidates.map((c) => c.owner_id));
        throw new DomainError("DUPLICATE_SUSPECTED", dup.candidates.length ? "Có lead hoặc người liên hệ trùng điện thoại/email trong doanh nghiệp. Xem gợi ý trước khi lưu." : "Có bản ghi trong doanh nghiệp trùng điện thoại/email nhưng nằm ngoài phạm vi của bạn. Liên hệ trưởng nhóm trước khi tạo mới.", {
          context: { candidates: dup.candidates.map((c) => ({ ...c, owner: lite(members, c.owner_id) })), hidden_count: dup.hidden_count, total: dup.total }
        });
      }
      const me = ctx.member.id;
      const today = ctx.today();
      let selfTeam: string | null = null;
      if (b.assign_to_me) {
        ctx.require("lead.accept");
        const m = await assertMemberCanReceive(qOf(ctx), me, today);
        selfTeam = m.team_id;
      }
      // Toàn bộ id lead trùng (kể cả ngoài quyền) chỉ dùng trong máy chủ để ghi gợi ý trùng, không trả về client
      const dupLeadIds = dup.total ? (await ctx.q<{ id: string; match: string }>(
        `SELECT id, CASE WHEN phone_norm IS NOT NULL AND phone_norm = $1 THEN 'phone' ELSE 'email' END AS match FROM leads WHERE merged_into_id IS NULL AND status <> 'merged' AND ((phone_norm IS NOT NULL AND phone_norm = $1) OR (email_norm IS NOT NULL AND lower(email_norm) = lower($2)))`,
        [cc.phone_norm ?? "", cc.email_norm ?? ""]
      )) : [];
      const a = actorOfCtx(ctx);
      const id = newId("lead");
      const utm = b.utm ?? {};
      const source = b.source;
      const sourceSystem = source === "manual" || source === "referral" ? "manual" : source === "event" ? "event_manual" : "affiliate_manual";
      const qual = Object.fromEntries(Object.entries(b.qualification ?? {}).map(([k, v]) => [k, clean(v, 300) ?? ""]).filter(([, v]) => v !== ""));
      const result = await ctx.tx(async (q) => {
        const code = await nextCode(q, ctx.tenant.id, "LD");
        const { rs } = await activeRuleSet(q);
        const leadBase = { kind: b.kind, source, product_interest: b.product_interest ?? null, need: clean(b.need, 1000), region: clean(b.region, 80), qualification: qual, engagement: {}, status: "new" };
        const sc = computeScore(leadBase, rs);
        const touch = b.campaign_id ? { campaign_id: b.campaign_id, source: utm.utm_source ?? source, medium: utm.utm_medium ?? null, at: a.now } : null;
        await q.query(
          `INSERT INTO leads (id, tenant_id, code, kind, full_name, org_name, title, email, email_norm, phone, phone_norm, phone_raw, region, source, source_system, external_id, raw_source_ref, captured_at, received_at, created_by,
             need, product_interest, team_id, owner_id, status, qualification, next_action, next_action_due_at, score, score_fit, score_engagement, score_version, score_reasons, score_missing, scored_at, engagement,
             is_test, utm, utm_norm, campaign_id, first_touch, last_touch, search_text, created_at, updated_at, version)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,NULL,NULL,$16,$16,$17,$18,$19,$20,NULL,'new',$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,'{}'::jsonb,false,$31,$32,$33,$34,$34,$35,$16,$16,1)`,
          [id, ctx.tenant.id, code, b.kind, fullName, orgName, clean(b.title, 120), cc.email, cc.email_norm, cc.phone, cc.phone_norm, cc.phone_raw, leadBase.region, source, sourceSystem, a.now, me,
            leadBase.need, leadBase.product_interest, selfTeam, JSON.stringify(qual), clean(b.next_action, 300), b.next_action_due_at ?? null, sc?.score ?? null, sc?.fit ?? null, sc?.engagement ?? null, sc?.version ?? null, JSON.stringify(sc?.reasons ?? []), JSON.stringify(sc?.missing ?? []), sc ? a.now : null,
            JSON.stringify(utm), JSON.stringify(normUtm(utm)), b.campaign_id ?? null, touch ? JSON.stringify(touch) : null, leadSearchText({ code, full_name: fullName, org_name: orgName, email: cc.email, phone_norm: cc.phone_norm, phone_raw: cc.phone_raw })]
        );
        await q.query("INSERT INTO lead_events (id, tenant_id, lead_id, source_system, external_id, outcome, payload_ref, payload_redacted, payload_expires_at, received_at, correlation_id) VALUES ($1,$2,$3,$4,NULL,'created',NULL,$5,NULL,$6,$7)", [newId("lev"), ctx.tenant.id, id, sourceSystem, JSON.stringify({ fields: ["name", "phone", "email", "need"], note: "Nhập tay trên CRM" }), a.now, ctx.traceId]);
        if (b.campaign_id) await q.query("INSERT INTO touchpoints (id, tenant_id, lead_id, customer_id, campaign_id, kind, utm, utm_norm, occurred_at, source_system) VALUES ($1,$2,$3,NULL,$4,'manual_entry',$5,$6,$7,$8)", [newId("tp"), ctx.tenant.id, id, b.campaign_id, JSON.stringify(utm), JSON.stringify(normUtm(utm)), a.now, sourceSystem]);
        for (const d of dupLeadIds) {
          await q.query("INSERT INTO duplicate_candidates (id, tenant_id, object_type, a_id, b_id, match_on, confidence, shared_contact, status, note, created_at) VALUES ($1,$2,'lead',$3,$4,$5,$6,$7,'open',$8,$9) ON CONFLICT (tenant_id, object_type, a_id, b_id) DO NOTHING", [newId("dup"), ctx.tenant.id, d.id, id, d.match, d.match === "email" ? "medium" : "low", d.match === "phone" && dupLeadIds.filter((x) => x.match === "phone").length > 0, "Người tạo đã xác nhận không phải trùng khi nhập tay; chỉ gợi ý, không tự hợp nhất", a.now]);
        }
        let owner: string | null = null;
        let queued = false;
        let queueReason: string | null = null;
        if (b.assign_to_me) {
          const cal = await teamCalendar(q, selfTeam);
          await q.query(`UPDATE leads SET owner_id = $2, team_id = $3, status = 'assigned', assigned_at = $4, accepted_at = $4, accept_due_at = $4, first_attempt_due_at = $5, updated_at = $4, version = version + 1 WHERE id = $1`, [id, me, selfTeam, a.now, addBusinessMinutes(a.now, 30, cal)]);
          await q.query("INSERT INTO lead_owner_history (id, tenant_id, lead_id, kind, from_owner_id, to_owner_id, reason, rule_id, changed_by, changed_at) VALUES ($1,$2,$3,'assigned',NULL,$4,'Người nhập tự nhận lead của mình',NULL,$4,$5),($6,$2,$3,'accepted',$4,$4,NULL,NULL,$4,$5)", [newId("loh"), ctx.tenant.id, id, me, a.now, newId("loh")]);
          owner = me;
        } else {
          const plan = await planRouting(q, { kind: b.kind, product_interest: leadBase.product_interest, region: leadBase.region, source, phone_norm: cc.phone_norm, email_norm: cc.email_norm }, a.now, a.tz);
          const r = await applyRouting(q, a, { id, code }, plan);
          owner = r.owner_id;
          queued = r.queued;
          queueReason = plan.queue_reason;
        }
        await ctx.outbox(q, { aggregate_type: "lead", aggregate_id: id, aggregate_version: 1, type: "LeadCaptured", payload: { lead_id: id, source_system: sourceSystem, external_id: null } });
        await ctx.audit(q, { action: "lead.create", object_type: "lead", object_id: id, summary: `Tạo lead ${code} (nhập tay)${b.confirm_not_duplicate && dup.total ? `, đã xác nhận không trùng với ${dup.total} bản ghi gợi ý` : ""}` });
        const v = (await q.query<{ version: number; status: string }>("SELECT version, status FROM leads WHERE id = $1", [id])).rows[0];
        return { id, code, owner, queued, queueReason, version: v.version, status: v.status };
      });
      ctx.emit({ to: [me, ...(result.owner ? [result.owner] : [])], type: "lead.updated", data: { id } });
      if (result.owner) ctx.emit({ to: [result.owner], type: "badge.changed", data: {} });
      return { status: 201, body: { data: { id: result.id, code: result.code, status: result.status, owner_id: result.owner, queued: result.queued, queue_reason: result.queueReason, version: result.version, duplicates_recorded: dupLeadIds.length }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ------------------------------------------------------------ Sửa lead (expected_version)
  app.patch("/api/v1/leads/:id", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /leads/:id", async () => {
      const ctx = req.ctx;
      ctx.require("lead.edit");
      const { id } = z.object({ id: zId }).parse(req.params);
      const b = zPatch.parse(req.body ?? {});
      const { row: l } = await requireLead(ctx, id, "edit");
      if (["converted", "merged"].includes(l.status)) throw new DomainError("CONFLICT", l.status === "converted" ? "Lead đã chuyển đổi; cập nhật thông tin ở hồ sơ khách hàng" : "Lead đã được hợp nhất vào hồ sơ khác");
      assertVersion(l.version, b.expected_version, "Lead");
      const has = (k: keyof typeof b) => Object.prototype.hasOwnProperty.call(b, k);
      const phone = has("phone") ? b.phone : l.phone_raw ?? l.phone;
      const email = has("email") ? b.email : l.email;
      const cc = checkContact(phone, email);
      if (Object.keys(cc.field_errors).length && (has("phone") || has("email"))) throw new DomainError("VALIDATION_FAILED", "Liên hệ chưa đúng định dạng", { fieldErrors: cc.field_errors });
      if (!cc.has_valid && l.status !== "needs_info") throw new DomainError("CONTACT_REQUIRED", undefined, { fieldErrors: { phone: "Cần điện thoại hoặc email hợp lệ", email: "Cần điện thoại hoặc email hợp lệ" } });
      const next = {
        kind: b.kind ?? l.kind,
        full_name: has("full_name") ? clean(b.full_name, 200) : l.full_name,
        org_name: has("org_name") ? clean(b.org_name, 200) : l.org_name,
        title: has("title") ? clean(b.title, 120) : l.title,
        region: has("region") ? clean(b.region, 80) : l.region,
        need: has("need") ? clean(b.need, 1000) : l.need,
        product_interest: has("product_interest") ? b.product_interest ?? null : l.product_interest,
        next_action: has("next_action") ? clean(b.next_action, 300) : l.next_action,
        next_action_due_at: has("next_action_due_at") ? b.next_action_due_at ?? null : iso(l.next_action_due_at),
        qualification: b.qualification ? { ...(l.qualification ?? {}), ...Object.fromEntries(Object.entries(b.qualification).map(([k, v]) => [k, clean(v, 300) ?? ""])) } : l.qualification ?? {},
        campaign_id: has("campaign_id") ? b.campaign_id ?? null : l.campaign_id
      };
      for (const [k, v] of Object.entries(next.qualification)) if (v === "") delete (next.qualification as any)[k];
      if (!next.full_name && !next.org_name) throw new DomainError("VALIDATION_FAILED", "Cần tên người liên hệ hoặc tên tổ chức", { fieldErrors: { full_name: "Bắt buộc" } });
      if (next.product_interest && !(await ctx.q("SELECT 1 FROM products WHERE id = $1", [next.product_interest])).length) throw new DomainError("VALIDATION_FAILED", "Sản phẩm không hợp lệ", { fieldErrors: { product_interest: "Không tìm thấy sản phẩm" } });
      const campaignChanged = has("campaign_id") && (b.campaign_id ?? null) !== (l.campaign_id ?? null);
      if (campaignChanged && !b.attribution_reason) throw new DomainError("VALIDATION_FAILED", "Đổi chiến dịch ghi nhận cần lý do (lưu lịch sử attribution)", { fieldErrors: { attribution_reason: "Cần lý do tối thiểu 5 ký tự" } });
      if (campaignChanged && b.campaign_id && !(await ctx.q("SELECT 1 FROM campaigns WHERE id = $1", [b.campaign_id])).length) throw new DomainError("VALIDATION_FAILED", "Chiến dịch không hợp lệ", { fieldErrors: { campaign_id: "Không tìm thấy" } });
      const a = actorOfCtx(ctx);
      const changed = Object.keys(b).filter((k) => !["expected_version", "attribution_reason"].includes(k));
      const res = await ctx.tx(async (q) => {
        const r = await q.query<any>(
          `UPDATE leads SET kind = $3, full_name = $4, org_name = $5, title = $6, email = $7, email_norm = $8, phone = $9, phone_norm = $10, phone_raw = $11, region = $12, need = $13, product_interest = $14,
             next_action = $15, next_action_due_at = $16, qualification = $17, campaign_id = $18, search_text = $19, updated_at = $20, version = version + 1
           WHERE id = $1 AND version = $2 RETURNING *`,
          [id, b.expected_version, next.kind, next.full_name, next.org_name, next.title, cc.email, cc.email_norm, cc.phone, cc.phone_norm, cc.phone_raw, next.region, next.need, next.product_interest, next.next_action, next.next_action_due_at, JSON.stringify(next.qualification), next.campaign_id,
            leadSearchText({ code: l.code, full_name: next.full_name, org_name: next.org_name, email: cc.email, phone_norm: cc.phone_norm, phone_raw: cc.phone_raw }), a.now]
        );
        if (!r.rows.length) {
          const cur = (await q.query<{ version: number }>("SELECT version FROM leads WHERE id = $1", [id])).rows[0];
          throw new DomainError("VERSION_CONFLICT", "Lead đã thay đổi, tải bản mới nhất trước khi lưu", { currentVersion: cur?.version, context: { current_version: cur?.version } });
        }
        let row = r.rows[0];
        if (campaignChanged) {
          await q.query("INSERT INTO attribution_changes (id, tenant_id, lead_id, field, before_value, after_value, reason, changed_by, changed_at) VALUES ($1,$2,$3,'campaign_id',$4,$5,$6,$7,$8)", [newId("atc"), ctx.tenant.id, id, JSON.stringify(l.campaign_id ?? null), JSON.stringify(b.campaign_id ?? null), b.attribution_reason, ctx.member.id, a.now]);
        }
        const { rs } = await activeRuleSet(q);
        let routed: { owner_id: string | null; queued: boolean } | null = null;
        // Lead cần bổ sung liên hệ đã đủ liên hệ hợp lệ → về Mới và chạy chia lead
        if (l.status === "needs_info" && cc.has_valid) {
          const up = await q.query<any>("UPDATE leads SET status = 'new', queue_reason = NULL, updated_at = $2, version = version + 1 WHERE id = $1 RETURNING *", [id, a.now]);
          row = up.rows[0];
          const plan = await planRouting(q, { kind: row.kind, product_interest: row.product_interest, region: row.region, source: row.source, phone_norm: row.phone_norm, email_norm: row.email_norm }, a.now, a.tz);
          routed = await applyRouting(q, a, { id, code: l.code }, plan);
        }
        const fresh = (await q.query<any>("SELECT * FROM leads WHERE id = $1", [id])).rows[0];
        await storeScore(q, id, computeScore(fresh, rs), a.now);
        await ctx.audit(q, { action: "lead.update", object_type: "lead", object_id: id, summary: `Cập nhật lead ${l.code}: ${changed.join(", ")}`, reason: b.attribution_reason ?? null, before: { fields: changed, version: l.version }, after: { version: fresh.version, status: fresh.status } });
        return { version: fresh.version as number, status: fresh.status as string, routed };
      });
      ctx.emit({ to: [ctx.member.id, ...(l.owner_id ? [l.owner_id] : []), ...(res.routed?.owner_id ? [res.routed.owner_id] : [])], type: "lead.updated", data: { id } });
      return { status: 200, body: { data: { id, version: res.version, status: res.status, routed: res.routed }, meta: ctx.meta({ version: res.version }) } };
    }, { required: true })
  );
}

/** Điều kiện đánh dấu đủ điều kiện: nhu cầu, sản phẩm quan tâm, người phụ trách, bước tiếp có hạn (đặc tả mục 7). */
export function qualifiedRequirements(l: { need?: string | null; product_interest?: string | null; owner_id?: string | null; next_action?: string | null; next_action_due_at?: unknown }): { key: string; label: string }[] {
  const miss: { key: string; label: string }[] = [];
  if (!l.need || !String(l.need).trim()) miss.push({ key: "need", label: "Nhu cầu của khách" });
  if (!l.product_interest) miss.push({ key: "product_interest", label: "Sản phẩm quan tâm" });
  if (!l.owner_id) miss.push({ key: "owner_id", label: "Người phụ trách" });
  if (!l.next_action || !String(l.next_action).trim()) miss.push({ key: "next_action", label: "Bước tiếp" });
  if (!l.next_action_due_at) miss.push({ key: "next_action_due_at", label: "Hạn bước tiếp" });
  return miss;
}

