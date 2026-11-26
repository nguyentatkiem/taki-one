/**
 * G6 · S31 Chiến lược và cây mục tiêu OKR. Objective (kết quả chiến lược) khác KPI vận hành; KR đo tiến triển có nguồn.
 * Cây công ty → đơn vị → cá nhân; không cộng thô các KR khác đơn vị: tiến độ objective là đánh giá của owner, KR tính riêng.
 * Duyệt kỳ tạo baseline hash; mục tiêu con không tự điều chỉnh mục tiêu cha.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { D, dstr, newId, proposalHash } from "@taki/domain";
import { dateStr, iso, money, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion } from "../../lib/scope";
import type { Ctx } from "../../context";
import { DEC_RE, injectionFlag, peopleOf, rnd } from "./g6-common";

const dec = z.string().trim().regex(DEC_RE, "Số thập phân dạng chuỗi");
const QUARTER_RE = /^\d{4}-Q[1-4]$/;

export function quarterRange(p: string): { from: string; to: string } {
  const [y, q] = p.split("-Q").map(Number);
  const m0 = (q - 1) * 3 + 1;
  const last = new Date(Date.UTC(y, m0 + 2, 0)).getUTCDate();
  return { from: `${y}-${String(m0).padStart(2, "0")}-01`, to: `${y}-${String(m0 + 2).padStart(2, "0")}-${last}` };
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

/** Tiến độ KR = (hiện tại − nền) / (mục tiêu − nền) (giảm thì đảo chiều); null khi chưa có số hoặc mẫu số 0. */
export function krProgress(k: { direction: string; baseline: string | null; target: string; current_value: string | null }): string | null {
  if (k.current_value === null) return null;
  const base = D(k.baseline ?? "0");
  const span = k.direction === "decrease" ? base.minus(D(k.target)) : D(k.target).minus(base);
  if (span.isZero()) return null;
  const done = k.direction === "decrease" ? base.minus(D(k.current_value)) : D(k.current_value).minus(base);
  return dstr(done.div(span).toDecimalPlaces(4));
}

export function krHealth(progress: string | null, expected: number): "no_data" | "ahead" | "on_track" | "at_risk" {
  if (progress === null) return "no_data";
  const p = Number(progress);
  if (p >= expected + 0.05) return "ahead";
  if (p >= expected - 0.1) return "on_track";
  return "at_risk";
}

const OBJ_COLS = "id, parent_id, level, alignment_type, title, description, period, period_from, period_to, owner_employment_id, unit_id, status, progress::text, progress_note, baseline_hash, created_by, approved_by, approved_at, created_at, updated_at, version";

async function visibleObjectives(ctx: Ctx, rows: Record<string, any>[]): Promise<Record<string, any>[]> {
  if (ctx.has("performance.read") && ctx.scope.mode === "entity") return rows;
  const vis = ctx.has("performance.read") ? await ctx.visibleEmploymentIds() : ctx.scope.employment_id ? [ctx.scope.employment_id] : [];
  const units = new Set(ctx.scope.unit_ids ?? []);
  let myUnit: string | null = null;
  if (ctx.scope.employment_id) myUnit = (await peopleOf(ctx, [ctx.scope.employment_id])).get(ctx.scope.employment_id)?.unit_id ?? null;
  if (myUnit) units.add(myUnit);
  return rows.filter((o) => o.level === "company" || (o.unit_id && units.has(o.unit_id)) || (vis && vis.includes(o.owner_employment_id)));
}

export async function registerOkr(app: FastifyInstance) {
  app.get("/api/v1/objectives", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("performance.read", "self.portal");
    const e = ctx.requireEntity();
    const f = z.object({ period: z.string().regex(QUARTER_RE).default("2026-Q4"), status: z.enum(["draft", "active", "closed", "cancelled", "all"]).default("all") }).parse(req.query ?? {});
    const all = await ctx.q(`SELECT ${OBJ_COLS} FROM objectives WHERE legal_entity_id = $1 AND period = $2 ORDER BY level, created_at`, [e.id, f.period]);
    let rows = await visibleObjectives(ctx, all);
    if (f.status !== "all") rows = rows.filter((o) => o.status === f.status);
    const krs = rows.length ? await ctx.q("SELECT id, objective_id, code, title, metric_definition_id, unit_label, direction, baseline::text, target::text, current_value::text, current_as_of, source, owner_employment_id, sort_order, version FROM key_results WHERE objective_id = ANY($1) ORDER BY objective_id, sort_order", [rows.map((o) => o.id)]) : [];
    const people = await peopleOf(ctx, [...rows.map((o) => o.owner_employment_id), ...krs.map((k) => k.owner_employment_id)]);
    const units = await ctx.q<{ unit_id: string; name: string }>("SELECT unit_id, name FROM org_unit_revisions WHERE valid_from <= $1 AND (valid_to IS NULL OR valid_to > $1)", [ctx.today()]);
    const uname = new Map(units.map((u) => [u.unit_id, u.name]));
    const qr = quarterRange(f.period);
    const today = ctx.today();
    const total = daysBetween(qr.from, qr.to) + 1;
    const elapsed = Math.min(Math.max(daysBetween(qr.from, today), 0), total);
    const expected = Number((elapsed / total).toFixed(4));
    const owner = (id: string) => {
      const p = people.get(id);
      return p ? { employment_id: id, employee_code: p.employee_code, full_name: p.full_name, position_title: p.position_title } : { employment_id: id, employee_code: null, full_name: null, position_title: null };
    };
    const items = rows.map((o) => {
      const ks = krs.filter((k) => k.objective_id === o.id).map((k) => {
        const progress = krProgress({ direction: k.direction, baseline: k.baseline, target: k.target, current_value: k.current_value });
        return { ...k, baseline: money(k.baseline), target: money(k.target), current_value: money(k.current_value), current_as_of: dateStr(k.current_as_of), version: Number(k.version), progress, health: krHealth(progress, expected), owner: owner(k.owner_employment_id), missing_reason: k.current_value === null ? "Chưa có số liệu nguồn cho KR này" : null };
      });
      return {
        ...o, id: o.id as string, status: o.status as string, period_from: dateStr(o.period_from), period_to: dateStr(o.period_to), progress: money(o.progress), approved_at: iso(o.approved_at), created_at: iso(o.created_at), updated_at: iso(o.updated_at), version: Number(o.version),
        owner: owner(o.owner_employment_id), unit_name: o.unit_id ? uname.get(o.unit_id) ?? null : o.level === "company" ? "Công ty" : null,
        progress_method: "Owner đánh giá, không cộng tự động từ KR khác đơn vị",
        health: krHealth(money(o.progress), expected),
        key_results: ks,
        children: rows.filter((c) => c.parent_id === o.id).map((c) => c.id),
        parent_visible: o.parent_id ? rows.some((p) => p.id === o.parent_id) : null
      };
    });
    const summary = { period: f.period, period_from: qr.from, period_to: qr.to, expected_progress: rnd(String(expected), 4), objectives: items.length, draft: items.filter((o) => o.status === "draft").length, active: items.filter((o) => o.status === "active").length, key_results: krs.length, kr_no_data: items.flatMap((o) => o.key_results).filter((k) => k.progress === null).length };
    return sendOk(reply, { summary, items }, ctx.meta({ as_of: krs.map((k) => dateStr(k.current_as_of)).filter(Boolean).sort().pop() ?? today, freshness: "fresh", completeness: summary.kr_no_data ? "partial" : "complete", missing_reasons: summary.kr_no_data ? { key_results: `${summary.kr_no_data} KR chưa có số liệu nguồn` } : undefined }));
  });

  const krInput = z.strictObject({ title: z.string().trim().min(3).max(200), unit_label: z.string().trim().min(1).max(60), direction: z.enum(["increase", "decrease"]), baseline: dec.nullable().optional(), target: dec, source: z.string().trim().min(2).max(120), metric_definition_id: z.string().max(80).nullable().optional() });

  app.post("/api/v1/objectives", async (req, reply) =>
    withIdempotency(req, reply, "POST /objectives", async () => {
      const ctx = req.ctx;
      ctx.requireAny("performance.manage", "scorecard.manage", "org.approve");
      const e = ctx.requireEntity();
      const b = z.strictObject({
        parent_id: z.string().max(80).nullable().optional(),
        parent_missing_reason: z.string().trim().min(5).max(300).optional(),
        level: z.enum(["company", "unit", "individual"]),
        alignment_type: z.enum(["root", "cascade", "contribute", "support"]),
        title: z.string().trim().min(5).max(200),
        description: z.string().trim().max(1000).nullable().optional(),
        period: z.string().regex(QUARTER_RE, "Kỳ dạng YYYY-Qn"),
        owner_employment_id: z.string().max(80),
        unit_id: z.string().max(80).nullable().optional(),
        key_results: z.array(krInput).min(1, "Cần ít nhất một KR").max(5)
      }).parse(req.body ?? {});
      if (b.level === "company") {
        ctx.requireAny("performance.manage", "org.approve");
        if (b.parent_id) throw new DomainError("VALIDATION_FAILED", "Mục tiêu công ty không có mục tiêu cha", { fieldErrors: { parent_id: "Bỏ trống" } });
      } else if (!b.parent_id && !b.parent_missing_reason) throw new DomainError("VALIDATION_FAILED", "Chọn mục tiêu cha để liên kết hoặc ghi lý do không liên kết", { fieldErrors: { parent_id: "Bắt buộc (hoặc ghi lý do)" } });
      if (b.level === "unit" && !b.unit_id) throw new DomainError("VALIDATION_FAILED", "Mục tiêu đơn vị cần đơn vị", { fieldErrors: { unit_id: "Bắt buộc" } });
      if (b.parent_id) {
        const p = (await ctx.q<{ period: string; status: string }>("SELECT period, status FROM objectives WHERE id = $1 AND legal_entity_id = $2", [b.parent_id, e.id]))[0];
        if (!p) throw new DomainError("NOT_FOUND", "Mục tiêu cha không tồn tại trong pháp nhân");
        if (p.period !== b.period) throw new DomainError("VALIDATION_FAILED", "Mục tiêu con phải cùng kỳ với mục tiêu cha", { fieldErrors: { period: `Theo kỳ ${p.period}` } });
        if (["closed", "cancelled"].includes(p.status)) throw new DomainError("CONFLICT", "Mục tiêu cha đã đóng");
      }
      if (b.level !== "company") await ctx.assertEmploymentVisible(b.owner_employment_id);
      else {
        const ok = (await ctx.q("SELECT id FROM employments WHERE id = $1 AND legal_entity_id = $2", [b.owner_employment_id, e.id]))[0];
        if (!ok) throw new DomainError("NOT_FOUND", "Owner không thuộc pháp nhân");
      }
      if (b.unit_id && ctx.scope.mode === "units" && !(ctx.scope.unit_ids ?? []).includes(b.unit_id)) throw new DomainError("NOT_FOUND", "Đơn vị ngoài phạm vi");
      const qr = quarterRange(b.period);
      const id = newId("obj");
      const now = ctx.nowIso();
      const flag = injectionFlag(`${b.title} ${b.description ?? ""}`);
      await ctx.tx(async (q) => {
        await q.query(`INSERT INTO objectives (id, tenant_id, legal_entity_id, parent_id, level, alignment_type, title, description, period, period_from, period_to, owner_employment_id, unit_id, status, progress, progress_note, created_by, created_at, updated_at, version)
                       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'draft',NULL,$14,$15,$16,$16,1)`,
          [id, ctx.tenant.id, e.id, b.parent_id ?? null, b.level, b.alignment_type, b.title, b.description ?? null, b.period, qr.from, qr.to, b.owner_employment_id, b.unit_id ?? null, b.parent_missing_reason ? `Không liên kết mục tiêu cha: ${b.parent_missing_reason}` : null, ctx.user.id, now]);
        let i = 0;
        for (const k of b.key_results) {
          i++;
          await q.query("INSERT INTO key_results (id, tenant_id, objective_id, code, title, metric_definition_id, unit_label, direction, baseline, target, current_value, current_as_of, source, owner_employment_id, sort_order, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NULL,NULL,$11,$12,$13,$14,1)",
            [newId("kr"), ctx.tenant.id, id, `KR${i}`, k.title, k.metric_definition_id ?? null, k.unit_label, k.direction, k.baseline ?? "0", k.target, k.source, b.owner_employment_id, i, now]);
        }
        await ctx.audit(q, { action: "objective.create", object_type: "objective", object_id: id, summary: `Tạo mục tiêu ${b.level} "${b.title}" (${b.key_results.length} KR, nháp)${flag ? " · nội dung có dấu hiệu chèn lệnh, hiển thị như dữ liệu" : ""}` });
      });
      return { status: 201, body: { data: { id, status: "draft", version: 1, injection_flag: flag }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/objectives/:id/key-results", async (req, reply) =>
    withIdempotency(req, reply, "POST /objectives/:id/key-results", async () => {
      const ctx = req.ctx;
      ctx.requireAny("performance.manage", "scorecard.manage", "org.approve");
      const e = ctx.requireEntity();
      const { id } = req.params as { id: string };
      const b = z.strictObject({ ...krInput.shape, expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      const o = (await ctx.q<{ id: string; status: string; version: number; owner_employment_id: string; level: string }>("SELECT id, status, version, owner_employment_id, level FROM objectives WHERE id = $1 AND legal_entity_id = $2", [id, e.id]))[0];
      if (!o) throw new DomainError("NOT_FOUND");
      if (o.level !== "company") await ctx.assertEmploymentVisible(o.owner_employment_id);
      assertVersion(o.version, b.expected_version, "Mục tiêu");
      if (o.status !== "draft") throw new DomainError("CONFLICT", "Mục tiêu đã duyệt kỳ (có baseline); không thêm KR vào bản đã chốt");
      const n = (await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM key_results WHERE objective_id = $1", [id]))[0].n;
      if (Number(n) >= 5) throw new DomainError("VALIDATION_FAILED", "Tối đa 5 KR cho một mục tiêu");
      const kid = newId("kr");
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO key_results (id, tenant_id, objective_id, code, title, metric_definition_id, unit_label, direction, baseline, target, source, owner_employment_id, sort_order, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,1)",
          [kid, ctx.tenant.id, id, `KR${Number(n) + 1}`, b.title, b.metric_definition_id ?? null, b.unit_label, b.direction, b.baseline ?? "0", b.target, b.source, o.owner_employment_id, Number(n) + 1, ctx.nowIso()]);
        await q.query("UPDATE objectives SET version = version + 1, updated_at = $2 WHERE id = $1", [id, ctx.nowIso()]);
        await ctx.audit(q, { action: "objective.link_kr", object_type: "objective", object_id: id, summary: `Liên kết KR "${b.title}" (${b.unit_label})` });
      });
      return { status: 201, body: { data: { id: kid, objective_id: id, objective_version: Number(o.version) + 1 }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/objectives/:id/approve", async (req, reply) =>
    withIdempotency(req, reply, "POST /objectives/:id/approve", async () => {
      const ctx = req.ctx;
      ctx.requireAny("performance.manage", "org.approve");
      const e = ctx.requireEntity();
      const { id } = req.params as { id: string };
      const b = z.strictObject({ expected_version: z.number().int().min(1), note: z.string().trim().max(500).optional() }).parse(req.body ?? {});
      const o = (await ctx.q<{ id: string; status: string; version: number; created_by: string; owner_employment_id: string; level: string; title: string }>("SELECT id, status, version, created_by, owner_employment_id, level, title FROM objectives WHERE id = $1 AND legal_entity_id = $2", [id, e.id]))[0];
      if (!o) throw new DomainError("NOT_FOUND");
      if (o.level !== "company") await ctx.assertEmploymentVisible(o.owner_employment_id);
      assertVersion(o.version, b.expected_version, "Mục tiêu");
      if (o.status !== "draft") throw new DomainError("CONFLICT", "Chỉ duyệt mục tiêu nháp");
      if (o.created_by === ctx.user.id) throw new DomainError("SEGREGATION_VIOLATION", "Người tạo mục tiêu không tự duyệt kỳ");
      if (o.owner_employment_id === ctx.scope.employment_id) throw new DomainError("SEGREGATION_VIOLATION", "Owner không tự duyệt mục tiêu của mình");
      const krs = await ctx.q<{ id: string; baseline: string | null; target: string }>("SELECT id, baseline::text, target::text FROM key_results WHERE objective_id = $1 ORDER BY sort_order", [id]);
      if (!krs.length) throw new DomainError("VALIDATION_FAILED", "Mục tiêu chưa có KR; liên kết KR trước khi duyệt");
      const baseline = `base:${proposalHash({ id, krs: krs.map((k) => [k.id, money(k.baseline), money(k.target)]) }).slice(5, 45)}`;
      await ctx.tx(async (q) => {
        await q.query("UPDATE objectives SET status = 'active', baseline_hash = $2, approved_by = $3, approved_at = $4, updated_at = $4, version = version + 1 WHERE id = $1", [id, baseline, ctx.user.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "objective.approve", object_type: "objective", object_id: id, summary: `Duyệt kỳ mục tiêu "${o.title}", tạo baseline`, reason: b.note ?? null });
        await ctx.outbox(q, { aggregate_type: "objective", aggregate_id: id, aggregate_version: Number(o.version) + 1, type: "ObjectiveApproved", payload: { objective_id: id, baseline_hash: baseline } });
      });
      return { status: 200, body: { data: { id, status: "active", baseline_hash: baseline, version: Number(o.version) + 1 }, meta: ctx.meta() } };
    }, { required: true })
  );
}
