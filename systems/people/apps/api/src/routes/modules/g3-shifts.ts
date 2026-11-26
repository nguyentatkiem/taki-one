/**
 * G3 · S13 Thư viện ca và quy tắc công.
 * GET /shift-templates · POST /shift-templates · POST /shift-templates/:id/revisions · POST /shift-simulations
 * - Mẫu ca có revision: sửa tạo revision mới có hiệu lực tương lai, kết quả cũ không đổi (engine chọn revision theo ngày).
 * - Mô phỏng chạy đúng engine computeDay: không cố định 8 giờ/ngày, ca đêm tách đoạn theo ngày địa phương (T028),
 *   ca 08:30-17:30 nghỉ trưa không trả = 480 phút (T029), hai lần vào thiếu ra là ngoại lệ (T030), ca gãy ghép hai khoảng (T031).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { addDays, computeDay, localParts, localToUtc, materializeShift, pairEvents, type LeaveSpan, type MaterializedShift, type OtSpan, type ShiftTemplate } from "@taki/domain";
import { sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion } from "../../lib/scope";
import { envOf, hhmmPattern } from "./g3-common";
import { loadTemplates, normTemplate, toTemplate, type TemplateRow } from "./g3-time-calc";

const hhmm = z.string().regex(hhmmPattern(), "Giờ dạng HH:MM");
const dateZ = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Ngày dạng YYYY-MM-DD");
const blockZ = z.strictObject({ start: hhmm, end: hhmm });
const breakZ = z.strictObject({ start: hhmm, end: hhmm, paid: z.boolean() });
const ruleFields = {
  name: z.string().trim().min(3).max(120),
  blocks: z.array(blockZ).min(1).max(3),
  breaks: z.array(breakZ).max(4).default([]),
  window_before_min: z.number().int().min(0).max(360),
  window_after_min: z.number().int().min(0).max(480),
  max_interval_min: z.number().int().min(60).max(1440),
  grace_min: z.number().int().min(0).max(60).default(5),
  required_skills: z.array(z.string().regex(/^[a-z0-9_]{2,40}$/)).max(5).default([]),
  color: z.string().regex(/^#[0-9A-Fa-f]{6}$/).nullable().optional()
};
const CreateZ = z.strictObject({ code: z.string().regex(/^[A-Z0-9_]{2,16}$/, "Mã ca: chữ in hoa, số, gạch dưới (2-16 ký tự)"), valid_from: dateZ, ...ruleFields });
const ReviseZ = z.strictObject({ expected_version: z.number().int(), valid_from: dateZ, reason: z.string().trim().min(5).max(500), ...ruleFields });
const pointZ = z.strictObject({ time: hhmm, day: z.number().int().min(0).max(1).default(0) });
const SimZ = z.strictObject({
  shift_template_id: z.string().max(80).optional(),
  template: z.strictObject({ code: z.string().max(16).default("MOPHONG"), blocks: z.array(blockZ).min(1).max(3), breaks: z.array(breakZ).max(4).default([]), window_before_min: z.number().int().min(0).max(360), window_after_min: z.number().int().min(0).max(480), max_interval_min: z.number().int().min(60).max(1440), grace_min: z.number().int().min(0).max(60).default(5) }).optional(),
  business_date: dateZ,
  events: z.array(z.strictObject({ time: hhmm, day: z.number().int().min(0).max(1).default(0), direction: z.enum(["in", "out", "unknown"]) })).max(20).default([]),
  leave: z.array(z.strictObject({ from: pointZ, to: pointZ, paid: z.boolean() })).max(3).default([]),
  overtime: z.array(z.strictObject({ from: pointZ, to: pointZ, approved: z.boolean() })).max(3).default([])
});

type RuleInput = { blocks: { start: string; end: string }[]; breaks: { start: string; end: string; paid: boolean }[]; window_before_min: number; window_after_min: number; max_interval_min: number; grace_min: number };

/** Dựng ca thử trên một ngày để kiểm tra break nằm trong block, phút có trả > 0. */
function validateRules(code: string, r: RuleInput, sampleDate: string, tz: string): MaterializedShift {
  let m: MaterializedShift;
  try {
    m = materializeShift(sampleDate, { code, ...r }, tz);
  } catch (e) {
    throw new DomainError("VALIDATION_FAILED", (e as Error).message, { fieldErrors: { breaks: "Nghỉ giữa ca phải nằm trong khối giờ làm" } });
  }
  if (m.expected_minutes <= 0) throw new DomainError("VALIDATION_FAILED", "Ca không có phút làm có trả lương", { fieldErrors: { blocks: "Khối giờ không hợp lệ" } });
  const total = m.blocks.reduce((s, b) => s + (b.end - b.start), 0) / 60_000;
  if (total > 16 * 60) throw new DomainError("VALIDATION_FAILED", "Tổng khối giờ một ca vượt 16 giờ", { fieldErrors: { blocks: "Tối đa 16 giờ" } });
  for (let i = 1; i < m.blocks.length; i++) if (m.blocks[i].start < m.blocks[i - 1].end) throw new DomainError("VALIDATION_FAILED", "Các khối giờ chồng nhau", { fieldErrors: { blocks: "Khối sau phải bắt đầu sau khối trước" } });
  return m;
}

function local(ms: number, tz: string) {
  const p = localParts(ms, tz);
  return { date: p.date, time: `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}` };
}

/** Timeline hiển thị: khối làm việc tách bởi break (có trả/không trả). */
export function timelineOf(m: MaterializedShift, tz: string) {
  const parts: { kind: "work" | "break_paid" | "break_unpaid"; start: string; end: string; start_date: string; end_date: string; minutes: number }[] = [];
  for (const b of m.blocks) {
    const inner = m.breaks.filter((x) => x.start >= b.start && x.end <= b.end).sort((a, c) => a.start - c.start);
    let cur = b.start;
    for (const br of inner) {
      if (br.start > cur) parts.push({ kind: "work", start: local(cur, tz).time, end: local(br.start, tz).time, start_date: local(cur, tz).date, end_date: local(br.start, tz).date, minutes: Math.round((br.start - cur) / 60_000) });
      parts.push({ kind: br.paid ? "break_paid" : "break_unpaid", start: local(br.start, tz).time, end: local(br.end, tz).time, start_date: local(br.start, tz).date, end_date: local(br.end, tz).date, minutes: Math.round((br.end - br.start) / 60_000) });
      cur = br.end;
    }
    if (b.end > cur) parts.push({ kind: "work", start: local(cur, tz).time, end: local(b.end, tz).time, start_date: local(cur, tz).date, end_date: local(b.end, tz).date, minutes: Math.round((b.end - cur) / 60_000) });
  }
  return parts;
}

function templateDto(t: TemplateRow, all: TemplateRow[], usage: Map<string, { future: number; past: number }>, today: string, tz: string) {
  const m = materializeShift(today, toTemplate(t), tz);
  const revisions = all.filter((x) => x.code === t.code && x.legal_entity_id === t.legal_entity_id).sort((a, b) => a.revision - b.revision);
  const current = t.valid_from <= today && (!t.valid_to || today < t.valid_to);
  const unpaidBreak = m.breaks.filter((x) => !x.paid).reduce((s2, x) => s2 + Math.round((x.end - x.start) / 60_000), 0);
  return {
    id: t.id, code: t.code, name: t.name, revision: t.revision, status: t.status, valid_from: t.valid_from, valid_to: t.valid_to, version: t.version, current,
    blocks: t.blocks, breaks: t.breaks, window_before_min: t.window_before_min, window_after_min: t.window_after_min, max_interval_min: t.max_interval_min, grace_min: t.grace_min,
    cross_midnight: m.cross_midnight, paid_minutes: m.expected_minutes, unpaid_break_minutes: unpaidBreak, required_skills: t.required_skills, color: t.color,
    timeline: timelineOf(m, tz),
    window_local: { start: local(m.window.start, tz).time, end: local(m.window.end, tz).time },
    usage: usage.get(t.id) ?? { future: 0, past: 0 },
    revisions: revisions.map((r) => ({ id: r.id, revision: r.revision, valid_from: r.valid_from, valid_to: r.valid_to, status: r.status, paid_minutes: r.expected_minutes }))
  };
}

export async function registerShiftRoutes(app: FastifyInstance) {
  app.get("/api/v1/shift-templates", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("time.read", "shift.manage", "roster.manage", "self.portal");
    const e = ctx.requireEntity();
    const env = envOf(ctx);
    const all = await loadTemplates({ query: async (sql, p) => ({ rows: await ctx.q(sql, p) }) }, e.id);
    const use = await ctx.q<{ shift_template_id: string; future: number; past: number }>(
      `SELECT sa.shift_template_id, count(*) FILTER (WHERE sa.business_date >= $2)::int AS future, count(*) FILTER (WHERE sa.business_date < $2)::int AS past
         FROM shift_assignments sa JOIN roster_versions rv ON rv.id = sa.roster_version_id WHERE rv.legal_entity_id = $1 AND rv.status = 'published' GROUP BY sa.shift_template_id`,
      [e.id, env.today]
    );
    const usage = new Map(use.map((u) => [u.shift_template_id, { future: Number(u.future), past: Number(u.past) }]));
    const latest = all.filter((t) => !all.some((x) => x.code === t.code && x.revision > t.revision));
    const lockedPeriods = await ctx.q<{ period: string }>("SELECT period FROM time_periods WHERE legal_entity_id = $1 AND status = 'locked' ORDER BY period", [e.id]);
    const policy = (await ctx.q("SELECT id, name, min_rest_minutes, max_daily_minutes, ot_monthly_limit_minutes, night_start, night_end, verified, note FROM time_rule_profiles WHERE legal_entity_id = $1 ORDER BY valid_from DESC LIMIT 1", [e.id]))[0] ?? null;
    return sendOk(reply, {
      timezone: env.timezone,
      today: env.today,
      templates: latest.map((t) => templateDto(t, all, usage, env.today, env.timezone)),
      all_revisions: all.map((t) => ({ id: t.id, code: t.code, revision: t.revision, valid_from: t.valid_from, valid_to: t.valid_to })),
      locked_periods: lockedPeriods.map((p) => p.period),
      policy,
      rules: [
        "Phút công = giao khoảng làm thực tế với lịch làm có trả lương (đã trừ nghỉ giữa ca không trả).",
        "Không cố định mọi ngày là 8 giờ hoặc mọi tháng là 26 công; công chuẩn lấy theo lịch từng người.",
        "Ca qua đêm: ngày nghiệp vụ là ngày bắt đầu ca; phút được tách theo ngày địa phương và khung đêm.",
        "Chấm sớm hoặc về muộn không tự sinh làm thêm giờ được trả; cần đề nghị và duyệt OT.",
        "Sửa mẫu ca tạo phiên bản mới có hiệu lực tương lai; bảng công và kỳ đã khoá giữ phiên bản cũ."
      ],
      presets: [
        { key: "T029", label: "Ca hành chính, vào 08:28 ra 17:31", shift_code: "HC", events: [{ time: "08:28", day: 0, direction: "in" }, { time: "17:31", day: 0, direction: "out" }] },
        { key: "T028", label: "Ca đêm 22:00-06:00 qua ngày", shift_code: "DEM", events: [{ time: "21:55", day: 0, direction: "in" }, { time: "06:04", day: 1, direction: "out" }] },
        { key: "T031", label: "Ca gãy hai khoảng làm", shift_code: "GAY", events: [{ time: "07:58", day: 0, direction: "in" }, { time: "12:02", day: 0, direction: "out" }, { time: "16:57", day: 0, direction: "in" }, { time: "21:03", day: 0, direction: "out" }] },
        { key: "T030", label: "Hai lần vào, thiếu giờ ra", shift_code: "HC", events: [{ time: "08:25", day: 0, direction: "in" }, { time: "08:27", day: 0, direction: "in" }] }
      ]
    }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", definition_version: "people-time@1.0.0" }));
  });

  app.post("/api/v1/shift-templates", async (req, reply) =>
    withIdempotency(req, reply, "POST /shift-templates", async () => {
      const ctx = req.ctx;
      ctx.require("shift.manage");
      const e = ctx.requireEntity();
      const env = envOf(ctx);
      const b = CreateZ.parse(req.body ?? {});
      if (b.valid_from < env.today) throw new DomainError("VALIDATION_FAILED", "Ca mới không được hiệu lực hồi tố", { fieldErrors: { valid_from: "Từ hôm nay trở đi" } });
      const m = validateRules(b.code, { ...b, breaks: b.breaks ?? [] }, b.valid_from, env.timezone);
      const dup = await ctx.q("SELECT id FROM shift_templates WHERE legal_entity_id = $1 AND code = $2", [e.id, b.code]);
      if (dup.length) throw new DomainError("CONFLICT", `Mã ca ${b.code} đã tồn tại; dùng "Lưu phiên bản" để sửa`, { fieldErrors: { code: "Đã tồn tại" } });
      const id = `st_${b.code.toLowerCase()}_${e.id === "le_taki" ? "1" : e.id}`;
      const row = await ctx.tx(async (q) => {
        await q.query(
          `INSERT INTO shift_templates (id, tenant_id, legal_entity_id, code, name, revision, blocks, breaks, window_before_min, window_after_min, max_interval_min, grace_min, cross_midnight, expected_minutes, required_skills, color, status, valid_from, valid_to, created_at, version)
           VALUES ($1,$2,$3,$4,$5,1,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'active',$16,NULL,$17,1)`,
          [id, ctx.tenant.id, e.id, b.code, b.name, JSON.stringify(b.blocks), JSON.stringify(b.breaks ?? []), b.window_before_min, b.window_after_min, b.max_interval_min, b.grace_min ?? 5, m.cross_midnight, m.expected_minutes, b.required_skills ?? [], b.color ?? null, b.valid_from, env.now]
        );
        await ctx.audit(q, { action: "shift_template.created", object_type: "shift_template", object_id: id, summary: `Tạo ca ${b.code} (${m.expected_minutes} phút có trả)`, after: { code: b.code, blocks: b.blocks, breaks: b.breaks } });
        await ctx.outbox(q, { aggregate_type: "shift_template", aggregate_id: id, type: "ShiftTemplateCreated", payload: { shift_template_id: id, code: b.code, revision: 1 } });
        return (await q.query("SELECT * FROM shift_templates WHERE id = $1", [id])).rows[0];
      });
      const t = normTemplate(row);
      return { status: 201, body: { data: templateDto(t, [t], new Map(), env.today, env.timezone), meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/shift-templates/:id/revisions", async (req, reply) =>
    withIdempotency(req, reply, "POST /shift-templates/:id/revisions", async () => {
      const ctx = req.ctx;
      ctx.require("shift.manage");
      const e = ctx.requireEntity();
      const env = envOf(ctx);
      const { id } = req.params as { id: string };
      const b = ReviseZ.parse(req.body ?? {});
      const cur = (await ctx.q("SELECT * FROM shift_templates WHERE id = $1 AND legal_entity_id = $2", [id, e.id]))[0];
      if (!cur) throw new DomainError("NOT_FOUND");
      const t = normTemplate(cur);
      assertVersion(t.version, b.expected_version, "Mẫu ca");
      const newer = await ctx.q("SELECT id FROM shift_templates WHERE legal_entity_id = $1 AND code = $2 AND revision > $3", [e.id, t.code, t.revision]);
      if (newer.length) throw new DomainError("VERSION_CONFLICT", "Đã có phiên bản mới hơn của ca này", { currentVersion: t.version });
      if (b.valid_from <= env.today) throw new DomainError("VALIDATION_FAILED", "Phiên bản mới chỉ có hiệu lực tương lai (không đổi kết quả cũ)", { fieldErrors: { valid_from: "Phải sau hôm nay" } });
      if (b.valid_from <= t.valid_from) throw new DomainError("TEMPORAL_OVERLAP", "Ngày hiệu lực phải sau phiên bản hiện tại", { fieldErrors: { valid_from: `Sau ${t.valid_from}` } });
      const m = validateRules(t.code, { ...b, breaks: b.breaks ?? [] }, b.valid_from, env.timezone);
      const newId = `${t.id.replace(/_\d+$/, "")}_${t.revision + 1}`;
      const impact = await ctx.q<{ n: number }>(
        `SELECT count(*)::int AS n FROM shift_assignments sa JOIN shift_templates st ON st.id = sa.shift_template_id JOIN roster_versions rv ON rv.id = sa.roster_version_id
          WHERE st.legal_entity_id = $1 AND st.code = $2 AND sa.business_date >= $3 AND rv.status IN ('published','draft')`,
        [e.id, t.code, b.valid_from]
      );
      const row = await ctx.tx(async (q) => {
        await q.query("UPDATE shift_templates SET valid_to = $2, version = version + 1 WHERE id = $1", [t.id, b.valid_from]);
        await q.query(
          `INSERT INTO shift_templates (id, tenant_id, legal_entity_id, code, name, revision, blocks, breaks, window_before_min, window_after_min, max_interval_min, grace_min, cross_midnight, expected_minutes, required_skills, color, status, valid_from, valid_to, created_at, version)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,'active',$17,NULL,$18,1)`,
          [newId, ctx.tenant.id, e.id, t.code, b.name, t.revision + 1, JSON.stringify(b.blocks), JSON.stringify(b.breaks ?? []), b.window_before_min, b.window_after_min, b.max_interval_min, b.grace_min ?? 5, m.cross_midnight, m.expected_minutes, b.required_skills ?? [], b.color ?? t.color, b.valid_from, env.now]
        );
        await ctx.audit(q, { action: "shift_template.revised", object_type: "shift_template", object_id: newId, summary: `Ca ${t.code} phiên bản ${t.revision + 1} hiệu lực từ ${b.valid_from} (${m.expected_minutes} phút có trả)`, reason: b.reason, before: { revision: t.revision, blocks: t.blocks, breaks: t.breaks }, after: { revision: t.revision + 1, blocks: b.blocks, breaks: b.breaks } });
        await ctx.outbox(q, { aggregate_type: "shift_template", aggregate_id: newId, type: "ShiftTemplateRevised", payload: { shift_template_id: newId, previous_id: t.id, code: t.code, revision: t.revision + 1, valid_from: b.valid_from } });
        return (await q.query("SELECT * FROM shift_templates WHERE legal_entity_id = $1 AND code = $2 ORDER BY revision", [e.id, t.code])).rows.map(normTemplate);
      });
      const nt = row.find((x) => x.id === newId)!;
      return { status: 201, body: { data: { ...templateDto(nt, row, new Map(), env.today, env.timezone), previous: { id: t.id, revision: t.revision, valid_to: b.valid_from }, impact: { future_assignments: Number(impact[0]?.n ?? 0), past_results_changed: 0, note: "Ngày trước hiệu lực vẫn dùng phiên bản cũ; bảng công và snapshot đã khoá không đổi." } }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/shift-simulations", async (req, reply) =>
    withIdempotency(req, reply, "POST /shift-simulations", async () => {
      const ctx = req.ctx;
      ctx.requireAny("time.read", "shift.manage", "roster.manage");
      const e = ctx.requireEntity();
      const env = envOf(ctx);
      const tz = env.timezone;
      const b = SimZ.parse(req.body ?? {});
      let tpl: ShiftTemplate & { name?: string };
      let meta: { id: string | null; code: string; name: string; revision: number | null };
      if (b.shift_template_id) {
        const all = await loadTemplates({ query: async (sql, p) => ({ rows: await ctx.q(sql, p) }) }, e.id);
        const base = all.find((t) => t.id === b.shift_template_id);
        if (!base) throw new DomainError("NOT_FOUND");
        const r = all.filter((t) => t.code === base.code).find((t) => t.valid_from <= b.business_date && (!t.valid_to || b.business_date < t.valid_to)) ?? base;
        tpl = toTemplate(r);
        meta = { id: r.id, code: r.code, name: r.name, revision: r.revision };
      } else if (b.template) {
        tpl = { code: b.template.code, blocks: b.template.blocks, breaks: b.template.breaks ?? [], window_before_min: b.template.window_before_min, window_after_min: b.template.window_after_min, max_interval_min: b.template.max_interval_min, grace_min: b.template.grace_min ?? 5 };
        meta = { id: null, code: b.template.code, name: "Ca đang soạn (chưa lưu)", revision: null };
      } else throw new DomainError("VALIDATION_FAILED", "Cần chọn ca hoặc nhập quy tắc ca", { fieldErrors: { shift_template_id: "Bắt buộc" } });
      const shift = validateRules(tpl.code, { blocks: tpl.blocks, breaks: tpl.breaks, window_before_min: tpl.window_before_min, window_after_min: tpl.window_after_min, max_interval_min: tpl.max_interval_min, grace_min: tpl.grace_min ?? 5 }, b.business_date, tz);
      const at = (p: { time: string; day: number }) => localToUtc(addDays(b.business_date, p.day ?? 0), p.time, tz);
      const events = (b.events ?? []).map((x, i) => ({ id: `sim_${i + 1}`, occurred_at: new Date(at(x)).toISOString(), direction: x.direction }));
      const pair = pairEvents(events, shift, { max_interval_min: tpl.max_interval_min });
      const leave: LeaveSpan[] = (b.leave ?? []).map((l, i) => ({ start: at(l.from), end: at(l.to), paid: l.paid, leave_type: l.paid ? "AL" : "UL", request_id: `sim_leave_${i + 1}` }));
      const ot: OtSpan[] = (b.overtime ?? []).map((o, i) => ({ start: at(o.from), end: at(o.to), approved: o.approved, request_id: `sim_ot_${i + 1}` }));
      const dt = computeDay({ shift, business_date: b.business_date, timezone: tz, intervals: pair.intervals, pair_exceptions: pair.exceptions, leave, overtime: ot, grace_min: tpl.grace_min ?? 0 });
      const loc = (ms: number) => local(ms, tz);
      const notes: string[] = [];
      if (dt.outside_schedule_minutes > 0 && dt.ot_actual_minutes === 0) notes.push(`Có ${dt.outside_schedule_minutes} phút ngoài lịch nhưng không có OT được duyệt: không phát sinh làm thêm.`);
      if (!dt.outside_schedule_minutes && !ot.length) notes.push("Không phát sinh làm thêm.");
      if (shift.cross_midnight) notes.push("Ca qua đêm: ngày nghiệp vụ là ngày bắt đầu ca, phút được tách theo ngày địa phương.");
      if (pair.exceptions.some((x) => x.category === "MISSING_OUT")) notes.push("Thiếu giờ ra: hệ thống không tự đặt giờ ra theo giờ kết thúc ca.");
      return {
        status: 200,
        body: {
          data: {
            business_date: b.business_date, timezone: tz, template: meta,
            shift: { cross_midnight: shift.cross_midnight, expected_minutes: shift.expected_minutes, blocks: shift.blocks.map((x) => ({ start: new Date(x.start).toISOString(), end: new Date(x.end).toISOString(), start_local: loc(x.start), end_local: loc(x.end) })), window: { start_local: loc(shift.window.start), end_local: loc(shift.window.end) }, timeline: timelineOf(shift, tz) },
            events: events.map((x) => ({ ...x, local: loc(Date.parse(x.occurred_at)), in_window: Date.parse(x.occurred_at) >= shift.window.start && Date.parse(x.occurred_at) <= shift.window.end })),
            intervals: pair.intervals.map((x) => ({ start_local: loc(x.start), end_local: loc(x.end), minutes: Math.floor((x.end - x.start) / 60_000), confidence: x.confidence, in_event_id: x.in_event_id, out_event_id: x.out_event_id })),
            totals: { scheduled: dt.scheduled_minutes, regular: dt.regular_minutes, paid_leave: dt.paid_leave_minutes, unpaid_leave: dt.unpaid_leave_minutes, night: dt.night_minutes, outside_schedule: dt.outside_schedule_minutes, ot_actual: dt.ot_actual_minutes, ot_payable: dt.ot_payable_minutes, unresolved: dt.unresolved_minutes, late: dt.late_minutes, early_out: dt.early_out_minutes },
            segments: dt.segments,
            exceptions: dt.exceptions,
            notes
          },
          meta: ctx.meta({ as_of: ctx.nowIso(), definition_version: "people-time@1.0.0" })
        }
      };
    }, { required: false })
  );
}
