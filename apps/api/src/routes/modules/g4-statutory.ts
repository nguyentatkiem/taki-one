/**
 * G4 · S27 Hồ sơ thuế, người phụ thuộc và BH.
 * - Hồ sơ theo hiệu lực (cư trú, người phụ thuộc, BH theo rule pack / số đã xác nhận / không thuộc đối tượng): sửa = tạo bản mới,
 *   bản cũ đóng hiệu lực (giữ để replay phép tính cũ).
 * - Người phụ thuộc: định danh được token hoá (không lưu, không trả số thô); phát hiện trùng NỘI BỘ, không tuyên bố kiểm tra toàn quốc.
 * - Tờ khai: draft → exported → accepted/rejected → reconciled là các trạng thái riêng; chưa có kết nối thuế/BH → chỉ xuất nháp, không "đã nộp".
 * - IT admin (không có quyền thuế/BH, không xem lương) không thấy số tiền (T003); số tiền che theo quyền comp, định danh theo pii.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { D, dstr, dsum, newId, toCsv } from "@taki/domain";
import { hashPayload } from "@taki/domain/hash";
import type { ServerDeps } from "../../server";
import type { Ctx } from "../../context";
import { iso, money, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion, employeeDirectory } from "../../lib/scope";
import { notFound, userNames, zDate, zId, zMoneyPos, zPeriod, zRate } from "./g4-shared";
import { prevPeriod } from "./g4-calc";

const ymdOf = (v: unknown) => (v ? String(iso(v)).slice(0, 10) : null);
const FILING_SCHEMA = "taki-demo-filing@1 (nháp, chưa đối chiếu schema cơ quan)";
const FILING_NEXT: Record<string, string[]> = { draft: ["exported"], exported: ["accepted", "rejected"], accepted: ["reconciled"], rejected: [], reconciled: [] };

function canSeeTotals(ctx: Ctx) {
  return ctx.has("payroll.read") || ctx.has("overview.payroll_aggregate");
}

function profileView(ctx: Ctx, p: Record<string, any> | null, redacted: Set<string>) {
  if (!p) return null;
  const comp = ctx.canSeeField("comp") && (ctx.has("comp.read") || ctx.has("payroll.read"));
  const pii = ctx.canSeeField("pii") || ctx.has("statutory.manage");
  if (!comp) ["insurance_base_override", "confirmed_ins_employee", "confirmed_ins_employer"].forEach((k) => redacted.add(k));
  if (!pii) ["tax_code_masked", "insurance_no_masked"].forEach((k) => redacted.add(k));
  return {
    id: p.id,
    resident: p.resident,
    dependants: Number(p.dependants),
    insurance_mode: p.insurance_mode,
    insurance_base_override: comp ? money(p.insurance_base_override) : null,
    confirmed_ins_employee: comp ? money(p.confirmed_ins_employee) : null,
    confirmed_ins_employer: comp ? money(p.confirmed_ins_employer) : null,
    insurance_na_reason: p.insurance_na_reason,
    pit_mode: p.pit_mode,
    pit_flat_rate: money(p.pit_flat_rate),
    pit_none_reason: p.pit_none_reason,
    tax_code_masked: pii ? p.tax_code_masked : null,
    insurance_no_masked: pii ? p.insurance_no_masked : null,
    valid_from: ymdOf(p.valid_from),
    valid_to: ymdOf(p.valid_to),
    evidence: p.evidence,
    status: p.status,
    version: p.version,
    created_at: iso(p.created_at)
  };
}

function checksFor(profile: Record<string, any> | null, deps: Record<string, any>[], today: string) {
  const active = deps.filter((d) => d.status === "active");
  const ym = today.slice(0, 7);
  const effective = active.filter((d) => d.eligible_from <= ym && (!d.eligible_to || d.eligible_to >= ym));
  const dup = deps.filter((d) => d.internal_duplicate && d.status !== "rejected");
  const badDates = deps.filter((d) => d.eligible_to && d.eligible_to < d.eligible_from);
  return [
    { code: "PROFILE", label: "Có hồ sơ thuế/BH hiệu lực", ok: Boolean(profile), detail: profile ? `Hiệu lực từ ${ymdOf(profile.valid_from)}` : "Chưa có hồ sơ: kỳ lương sẽ báo lỗi chặn" },
    { code: "DEPENDANT_DUPLICATE", label: "Không có người phụ thuộc trùng lặp (trong doanh nghiệp)", ok: dup.length === 0, detail: dup.length ? `${dup.length} đăng ký trùng định danh với hồ sơ khác trong doanh nghiệp. Chỉ kiểm tra nội bộ, không phải kiểm tra toàn quốc.` : "Chỉ kiểm tra trong dữ liệu doanh nghiệp, không phải kiểm tra toàn quốc" },
    { code: "DEPENDANT_DATES", label: "Thời gian hiệu lực khai báo hợp lệ", ok: badDates.length === 0, detail: badDates.length ? `${badDates.length} đăng ký có tháng kết thúc trước tháng bắt đầu` : "Hợp lệ" },
    { code: "DEPENDANT_COUNT", label: "Số người phụ thuộc trong hồ sơ khớp đăng ký hiệu lực", ok: !profile || Number(profile.dependants) === effective.length, detail: profile ? `Hồ sơ: ${Number(profile.dependants)} · đăng ký hiệu lực tháng ${ym}: ${effective.length}` : null },
    { code: "INSURANCE_BASIS", label: "Căn cứ BH rõ ràng", ok: !profile || profile.insurance_mode !== "not_applicable" || Boolean(profile.insurance_na_reason), detail: profile?.insurance_mode === "not_applicable" ? `Không thuộc đối tượng: ${profile.insurance_na_reason ?? "thiếu lý do"}` : profile?.insurance_mode === "confirmed_amount" ? "Số BH đã xác nhận (có chứng cứ)" : "Theo bộ quy tắc" }
  ];
}

const zProfile = z.strictObject({
  employment_id: zId,
  valid_from: zDate,
  resident: z.boolean(),
  dependants: z.number().int().min(0).max(20),
  insurance_mode: z.enum(["rule_pack", "confirmed_amount", "not_applicable"]),
  insurance_base_override: zMoneyPos.nullable().optional(),
  confirmed_ins_employee: zMoneyPos.nullable().optional(),
  confirmed_ins_employer: zMoneyPos.nullable().optional(),
  insurance_na_reason: z.string().trim().min(5).max(500).nullable().optional(),
  pit_mode: z.enum(["progressive", "flat", "none"]),
  pit_flat_rate: zRate.nullable().optional(),
  pit_none_reason: z.string().trim().min(5).max(500).nullable().optional(),
  evidence: z.string().trim().min(5).max(1000),
  expected_current_version: z.number().int().min(1).nullable()
});

const zDependant = z.strictObject({
  employment_id: zId,
  dependant_label: z.string().trim().min(2).max(120),
  relation: z.enum(["con", "vợ/chồng", "cha/mẹ", "khác"]),
  dependant_identifier: z.string().trim().regex(/^[0-9A-Za-z]{6,20}$/, "Mã định danh 6-20 ký tự chữ/số"),
  eligible_from: zPeriod,
  eligible_to: zPeriod.nullable().optional(),
  evidence_note: z.string().trim().min(5).max(500)
});

export async function registerStatutory(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/statutory-profiles", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("statutory.read", "statutory.manage");
    ctx.requireEntity();
    const f = z.object({ q: z.string().trim().max(60).optional(), unit_id: zId.optional(), issues: z.enum(["0", "1"]).optional() }).parse(req.query ?? {});
    let dir = await employeeDirectory(ctx);
    if (f.unit_id) dir = dir.filter((d) => d.unit_id === f.unit_id);
    if (f.q) dir = dir.filter((d) => d.employee_code.toLowerCase().includes(f.q!.toLowerCase()) || d.full_name.toLowerCase().includes(f.q!.toLowerCase()));
    const ids = dir.map((d) => d.employment_id);
    const today = ctx.today();
    const profiles = ids.length ? await ctx.q("SELECT * FROM statutory_profiles WHERE employment_id = ANY($1) AND status IN ('active','superseded') AND valid_from <= $2 AND (valid_to IS NULL OR valid_to > $2) ORDER BY valid_from DESC", [ids, today]) : [];
    const deps = ids.length ? await ctx.q("SELECT employment_id, status, internal_duplicate, eligible_from, eligible_to FROM dependent_registrations WHERE employment_id = ANY($1)", [ids]) : [];
    const redacted = new Set<string>();
    const rows = dir.map((d) => {
      const p = profiles.find((x) => x.employment_id === d.employment_id) ?? null;
      const ds = deps.filter((x) => x.employment_id === d.employment_id);
      const checks = checksFor(p, ds, today);
      return { employment_id: d.employment_id, employee_code: d.employee_code, full_name: d.full_name, unit_name: d.unit_name, profile: profileView(ctx, p, redacted), dependents_active: ds.filter((x) => x.status === "active").length, dependents_pending: ds.filter((x) => x.status === "pending").length, failed_checks: checks.filter((c) => !c.ok).map((c) => c.code) };
    });
    const out = f.issues === "1" ? rows.filter((r) => r.failed_checks.length) : rows;
    return sendOk(reply, { rows: out, summary: { total: rows.length, with_issues: rows.filter((r) => r.failed_checks.length).length, missing_profile: rows.filter((r) => !r.profile).length } }, ctx.meta({ as_of: today, redacted_fields: [...redacted] }));
  });

  app.get("/api/v1/statutory-profiles/:employmentId", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("statutory.read", "statutory.manage");
    const e = ctx.requireEntity();
    const { employmentId } = req.params as { employmentId: string };
    await ctx.assertEmploymentVisible(employmentId);
    const { period } = z.object({ period: zPeriod.optional() }).parse(req.query ?? {});
    const today = ctx.today();
    const dir = (await employeeDirectory(ctx, { ids: [employmentId], includeEnded: true }))[0] ?? null;
    const history = await ctx.q("SELECT * FROM statutory_profiles WHERE employment_id = $1 ORDER BY valid_from DESC, created_at DESC", [employmentId]);
    const current = history.find((p) => ["active", "superseded"].includes(p.status) && ymdOf(p.valid_from)! <= today && (!p.valid_to || ymdOf(p.valid_to)! > today)) ?? null;
    const deps = await ctx.q("SELECT id, dependant_label, relation, eligible_from, eligible_to, status, internal_duplicate, evidence_note, created_by, decided_by, created_at, version FROM dependent_registrations WHERE employment_id = $1 ORDER BY created_at", [employmentId]);
    const redacted = new Set<string>();
    const per = period ?? prevPeriod(today.slice(0, 7));
    const filings = await ctx.q("SELECT id, kind, period, status, schema_version, exported_at, receipt_ref, reconciled_at, version FROM filing_drafts WHERE legal_entity_id = $1 AND period = $2 ORDER BY kind", [e.id, per]);
    const ids = [...history.map((h) => h.id), ...deps.map((d) => d.id)];
    const audit = ids.length ? await ctx.q("SELECT action, summary, actor_name, occurred_at, reason FROM audit_events WHERE object_id = ANY($1) ORDER BY occurred_at DESC LIMIT 20", [ids]) : [];
    const names = await userNames(ctx, deps.flatMap((d) => [d.created_by, d.decided_by]));
    const connectors = await ctx.q("SELECT id, kind, name, status, verified, capability FROM connectors WHERE kind IN ('tax','insurance')");
    return sendOk(reply, {
      employee: dir ? { employment_id: dir.employment_id, employee_code: dir.employee_code, full_name: dir.full_name, unit_name: dir.unit_name, position_title: dir.position_title } : null,
      current: profileView(ctx, current, redacted),
      history: history.map((h) => profileView(ctx, h, redacted)),
      dependents: deps.map((d) => ({ id: d.id, label: d.dependant_label, relation: d.relation, eligible_from: d.eligible_from, eligible_to: d.eligible_to, status: d.status, internal_duplicate: d.internal_duplicate, evidence_note: d.evidence_note, created_by: d.created_by ? names.get(d.created_by) ?? d.created_by : null, decided_by: d.decided_by ? names.get(d.decided_by) ?? d.decided_by : null, created_at: iso(d.created_at), version: d.version })),
      checks: checksFor(current, deps, today),
      filings: filings.map((f) => ({ ...f, exported_at: iso(f.exported_at), reconciled_at: iso(f.reconciled_at), submitted: false })),
      filing_period: per,
      timeline: audit.map((a) => ({ action: a.action, summary: a.summary, actor: a.actor_name, at: iso(a.occurred_at), reason: a.reason })),
      connectors: connectors.map((c) => ({ id: c.id, kind: c.kind, name: c.name, status: c.status, verified: c.verified, can_submit: Boolean(c.capability?.submit) && c.verified })),
      duplicate_scope_note: "Phát hiện trùng chỉ trong dữ liệu doanh nghiệp; hệ thống không kiểm tra cơ sở dữ liệu toàn quốc"
    }, ctx.meta({ as_of: today, redacted_fields: [...redacted] }));
  });

  app.post("/api/v1/statutory-profiles", async (req, reply) =>
    withIdempotency(req, reply, "POST /statutory-profiles", async () => {
      const ctx = req.ctx;
      ctx.require("statutory.manage");
      ctx.requireEntity();
      const body = zProfile.parse(req.body ?? {});
      await ctx.assertEmploymentVisible(body.employment_id);
      const fe: Record<string, string> = {};
      if (body.insurance_mode === "confirmed_amount" && !body.confirmed_ins_employee) fe.confirmed_ins_employee = "Bắt buộc khi dùng số BH đã xác nhận";
      if (body.insurance_mode === "not_applicable" && !body.insurance_na_reason) fe.insurance_na_reason = "Cần lý do không thuộc đối tượng";
      if (body.pit_mode === "flat" && !body.pit_flat_rate) fe.pit_flat_rate = "Bắt buộc với khấu trừ tỷ lệ cố định";
      if (body.pit_mode === "none" && !body.pit_none_reason) fe.pit_none_reason = "Cần lý do không khấu trừ";
      if (Object.keys(fe).length) throw new DomainError("VALIDATION_FAILED", "Hồ sơ thuế/BH chưa hợp lệ", { fieldErrors: fe });
      const rows = await ctx.q("SELECT * FROM statutory_profiles WHERE employment_id = $1 AND status IN ('active','superseded') ORDER BY valid_from DESC", [body.employment_id]);
      const current = rows.find((p) => ymdOf(p.valid_from)! <= body.valid_from && (!p.valid_to || ymdOf(p.valid_to)! > body.valid_from)) ?? null;
      if (rows.some((p) => ymdOf(p.valid_from)! >= body.valid_from)) throw new DomainError("TEMPORAL_OVERLAP", "Đã có hồ sơ hiệu lực từ ngày này hoặc sau đó; không sửa hồi tố (tạo hồ sơ với ngày hiệu lực sau bản hiện tại)", { fieldErrors: { valid_from: "Chồng hiệu lực" } });
      if (current) assertVersion(current.version, body.expected_current_version, "Hồ sơ thuế/BH");
      const id = newId("stp");
      return ctx.tx(async (q) => {
        if (current) {
          const u = await q.query("UPDATE statutory_profiles SET valid_to = $2, version = version + 1 WHERE id = $1 AND version = $3 RETURNING id", [current.id, body.valid_from, current.version]);
          if (!u.rows.length) throw new DomainError("VERSION_CONFLICT", "Hồ sơ vừa được người khác sửa", { currentVersion: current.version + 1 });
        }
        await q.query(
          `INSERT INTO statutory_profiles (id, tenant_id, employment_id, resident, dependants, insurance_mode, insurance_base_override, confirmed_ins_employee, confirmed_ins_employer, insurance_na_reason, pit_mode, pit_flat_rate, pit_none_reason, tax_code_masked, insurance_no_masked, valid_from, valid_to, evidence, status, created_at, version, created_by, supersedes_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,NULL,$17,'active',$18,1,$19,$20)`,
          [id, ctx.tenant.id, body.employment_id, body.resident, body.dependants, body.insurance_mode, body.insurance_base_override ?? null, body.confirmed_ins_employee ?? null, body.confirmed_ins_employer ?? null, body.insurance_na_reason ?? null, body.pit_mode, body.pit_flat_rate ?? null, body.pit_none_reason ?? null, current?.tax_code_masked ?? null, current?.insurance_no_masked ?? null, body.valid_from, body.evidence, ctx.nowIso(), ctx.user.id, current?.id ?? null]
        );
        await ctx.audit(q, { action: "statutory_profile.revised", object_type: "statutory_profile", object_id: id, summary: `Hồ sơ thuế/BH mới hiệu lực từ ${body.valid_from}${current ? ` (đóng bản ${current.id})` : ""}`, reason: body.evidence });
        await ctx.outbox(q, { aggregate_type: "statutory_profile", aggregate_id: id, type: "StatutoryProfileChanged", payload: { employment_id: body.employment_id, profile_id: id, valid_from: body.valid_from } });
        return { status: 201, body: { data: { id, valid_from: body.valid_from, supersedes: current?.id ?? null }, meta: ctx.meta({ warnings: ["Kỳ lương chưa khoá đã tính trước thay đổi này sẽ báo 'đầu vào thay đổi' khi chạy lại kiểm tra"] }) } };
      });
    }, { required: true })
  );

  app.post("/api/v1/dependent-registrations", async (req, reply) =>
    withIdempotency(req, reply, "POST /dependent-registrations", async () => {
      const ctx = req.ctx;
      ctx.require("statutory.manage");
      ctx.requireEntity();
      const body = zDependant.parse(req.body ?? {});
      await ctx.assertEmploymentVisible(body.employment_id);
      if (body.eligible_to && body.eligible_to < body.eligible_from) throw new DomainError("VALIDATION_FAILED", "Tháng kết thúc trước tháng bắt đầu", { fieldErrors: { eligible_to: "Không hợp lệ" } });
      // Token hoá: không lưu định danh thô; chỉ dùng để phát hiện trùng trong doanh nghiệp
      const tokenValue = `tok_dep_${hashPayload(`${ctx.tenant.id}:${body.dependant_identifier.toUpperCase()}`).slice(0, 20)}`;
      const same = await ctx.q<{ id: string; employment_id: string; status: string }>("SELECT id, employment_id, status FROM dependent_registrations WHERE dependant_token = $1 AND status IN ('pending','active')", [tokenValue]);
      if (same.some((s) => s.employment_id === body.employment_id)) throw new DomainError("CONFLICT", "Người phụ thuộc này đã được đăng ký cho hồ sơ này");
      const dup = same.filter((s) => s.employment_id !== body.employment_id);
      const id = newId("dep");
      return ctx.tx(async (q) => {
        await q.query(
          `INSERT INTO dependent_registrations (id, tenant_id, employment_id, dependant_token, dependant_label, relation, eligible_from, eligible_to, status, evidence_file_id, internal_duplicate, created_at, version, evidence_note, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'pending',NULL,$9,$10,1,$11,$12)`,
          [id, ctx.tenant.id, body.employment_id, tokenValue, body.dependant_label, body.relation, body.eligible_from, body.eligible_to ?? null, dup.length > 0, ctx.nowIso(), body.evidence_note, ctx.user.id]
        );
        if (dup.length) await q.query("UPDATE dependent_registrations SET internal_duplicate = true, version = version + 1 WHERE id = ANY($1)", [dup.map((d) => d.id)]);
        await ctx.audit(q, { action: "dependent.registered", object_type: "dependent_registration", object_id: id, summary: `Đăng ký người phụ thuộc (${body.relation}) từ ${body.eligible_from}${dup.length ? "; trùng nội bộ" : ""}` });
        return { status: 201, body: { data: { id, status: "pending", internal_duplicate: dup.length > 0, duplicate_check: { scope: "internal_tenant", national_check: false, note: dup.length ? `Trùng với ${dup.length} đăng ký khác trong doanh nghiệp; cần đối chiếu trước khi xác nhận` : "Không trùng trong dữ liệu doanh nghiệp. Hệ thống không kiểm tra cơ sở dữ liệu toàn quốc." } }, meta: ctx.meta() } };
      });
    }, { required: true })
  );

  app.post("/api/v1/dependent-registrations/:id/decision", async (req, reply) =>
    withIdempotency(req, reply, "POST /dependent-registrations/:id/decision", async () => {
      const ctx = req.ctx;
      ctx.require("statutory.manage");
      ctx.requireEntity();
      const { id } = req.params as { id: string };
      const body = z.strictObject({ decision: z.enum(["active", "rejected", "ended"]), expected_version: z.number().int().min(1), reason: z.string().trim().min(5).max(1000) }).parse(req.body ?? {});
      const d = (await ctx.q("SELECT id, employment_id, status, internal_duplicate, version FROM dependent_registrations WHERE id = $1", [id]))[0];
      if (!d) notFound();
      await ctx.assertEmploymentVisible(d.employment_id);
      assertVersion(d.version, body.expected_version, "Đăng ký người phụ thuộc");
      const allowed: Record<string, string[]> = { pending: ["active", "rejected"], active: ["ended"], rejected: [], ended: [] };
      if (!(allowed[d.status] ?? []).includes(body.decision)) throw new DomainError("CONFLICT", `Không chuyển từ ${d.status} sang ${body.decision}`);
      if (body.decision === "active" && d.internal_duplicate && body.reason.length < 15) throw new DomainError("VALIDATION_FAILED", "Đăng ký trùng nội bộ: cần ghi rõ kết quả đối chiếu (tối thiểu 15 ký tự)", { fieldErrors: { reason: "Cần giải trình đối chiếu" } });
      return ctx.tx(async (q) => {
        await q.query("UPDATE dependent_registrations SET status = $2, decided_by = $3, version = version + 1 WHERE id = $1", [id, body.decision, ctx.user.id]);
        await ctx.audit(q, { action: `dependent.${body.decision}`, object_type: "dependent_registration", object_id: id, summary: `Cập nhật người phụ thuộc: ${body.decision}`, reason: body.reason });
        return { status: 200, body: { data: { id, status: body.decision }, meta: ctx.meta() } };
      });
    }, { required: true })
  );

  // ---------- tờ khai nháp ----------

  app.get("/api/v1/filing-drafts", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("filing.manage", "statutory.read", "statutory.manage");
    const e = ctx.requireEntity();
    const { period } = z.object({ period: zPeriod.optional() }).parse(req.query ?? {});
    const rows = await ctx.q("SELECT * FROM filing_drafts WHERE legal_entity_id = $1" + (period ? " AND period = $2" : "") + " ORDER BY period DESC, kind", period ? [e.id, period] : [e.id]);
    const recs = rows.length ? await ctx.q("SELECT id, filing_draft_id, action, outcome, receipt_ref, evidence, decided_by, created_at FROM filing_reconciliations WHERE filing_draft_id = ANY($1) ORDER BY created_at", [rows.map((r) => r.id)]) : [];
    const names = await userNames(ctx, [...rows.flatMap((r) => [r.created_by, r.exported_by]), ...recs.map((x) => x.decided_by)]);
    const totals = canSeeTotals(ctx);
    const connectors = await ctx.q("SELECT id, kind, name, status, verified, capability FROM connectors WHERE kind IN ('tax','insurance')");
    return sendOk(reply, {
      drafts: rows.map((r) => ({ id: r.id, kind: r.kind, period: r.period, status: r.status, schema_version: r.schema_version ?? FILING_SCHEMA, source_run_ids: r.source_run_ids, totals: totals ? r.totals : null, checksum: r.checksum, line_count: r.line_count, receipt_ref: r.receipt_ref, created_by: names.get(r.created_by) ?? r.created_by, created_at: iso(r.created_at), exported_by: r.exported_by ? names.get(r.exported_by) ?? r.exported_by : null, exported_at: iso(r.exported_at), reconciled_at: iso(r.reconciled_at), version: r.version, submitted: false, next_states: FILING_NEXT[r.status] ?? [], history: recs.filter((x) => x.filing_draft_id === r.id).map((x) => ({ ...x, decided_by: names.get(x.decided_by) ?? x.decided_by, created_at: iso(x.created_at) })) })),
      connectors: connectors.map((c) => ({ id: c.id, kind: c.kind, name: c.name, status: c.status, verified: c.verified, can_submit: Boolean(c.capability?.submit) && c.verified })),
      note: "Chưa có kết nối nộp thuế/BH đã xác minh: chỉ xuất bản nháp. Xuất tệp không đồng nghĩa đã nộp; chỉ biên nhận nhập về mới ghi nhận chấp nhận/từ chối."
    }, ctx.meta({ as_of: ctx.nowIso(), redacted_fields: totals ? [] : ["totals"] }));
  });

  app.post("/api/v1/filing-drafts", async (req, reply) =>
    withIdempotency(req, reply, "POST /filing-drafts", async () => {
      const ctx = req.ctx;
      ctx.require("filing.manage");
      const e = ctx.requireEntity();
      const body = z.strictObject({ kind: z.enum(["pit_monthly", "insurance_monthly"]), period: zPeriod, source_run_ids: z.array(zId).max(10).optional() }).parse(req.body ?? {});
      const runs = body.source_run_ids?.length
        ? await ctx.q("SELECT id, status, period, legal_entity_id FROM payroll_runs WHERE id = ANY($1)", [body.source_run_ids])
        : await ctx.q("SELECT id, status, period, legal_entity_id FROM payroll_runs WHERE legal_entity_id = $1 AND period = $2 AND status = 'locked' AND superseded_by IS NULL", [e.id, body.period]);
      if (!runs.length) throw new DomainError("SOURCE_INCOMPLETE", `Chưa có kỳ lương đã khoá cho ${body.period}; tờ khai chỉ lập từ bảng lương đã khoá`);
      const bad = runs.filter((r) => r.status !== "locked" || r.legal_entity_id !== e.id || r.period !== body.period);
      if (bad.length) throw new DomainError("CONFLICT", "Tờ khai chỉ lập từ kỳ lương đã khoá của đúng pháp nhân và kỳ", { context: { run_ids: bad.map((r) => r.id) } });
      const exists = await ctx.q("SELECT id FROM filing_drafts WHERE legal_entity_id = $1 AND kind = $2 AND period = $3 AND status = 'draft'", [e.id, body.kind, body.period]);
      if (exists.length) throw new DomainError("CONFLICT", "Đã có bản nháp cho loại tờ khai và kỳ này", { context: { filing_draft_id: exists[0].id } });
      const calcs = await ctx.q<{ totals: Record<string, any> }>("SELECT totals FROM payroll_calculations WHERE run_id = ANY($1)", [runs.map((r) => r.id)]);
      const sum = (k: string) => dstr(dsum(calcs.map((c) => c.totals?.[k] ?? "0")));
      const totals = body.kind === "pit_monthly" ? { pit: sum("pit"), taxable_income: sum("taxable_income"), population: calcs.length } : { insurance_employee: sum("insurance_employee"), insurance_employer: sum("insurance_employer"), insurance_base: sum("insurance_base"), population: calcs.length };
      const id = newId("fd");
      return ctx.tx(async (q) => {
        await q.query("INSERT INTO filing_drafts (id, tenant_id, legal_entity_id, kind, period, status, source_run_ids, totals, checksum, file_id, receipt_ref, created_by, created_at, version, schema_version) VALUES ($1,$2,$3,$4,$5,'draft',$6,$7,NULL,NULL,NULL,$8,$9,1,$10)", [id, ctx.tenant.id, e.id, body.kind, body.period, runs.map((r) => r.id), JSON.stringify(totals), ctx.user.id, ctx.nowIso(), FILING_SCHEMA]);
        await ctx.audit(q, { action: "filing.drafted", object_type: "filing_draft", object_id: id, summary: `Lập tờ khai nháp ${body.kind} kỳ ${body.period} từ ${runs.length} kỳ lương đã khoá` });
        return { status: 201, body: { data: { id, status: "draft", schema_version: FILING_SCHEMA, submitted: false }, meta: ctx.meta() } };
      });
    }, { required: true })
  );

  const filingCsv = async (ctx: Ctx, d: Record<string, any>) => {
    const rows = await ctx.q<{ employee_code: string; totals: Record<string, any>; employment_id: string }>("SELECT c.employee_code, c.employment_id, c.totals FROM payroll_calculations c WHERE c.run_id = ANY($1) ORDER BY c.employee_code", [d.source_run_ids]);
    const prof = rows.length ? await ctx.q("SELECT employment_id, tax_code_masked, insurance_no_masked FROM statutory_profiles WHERE employment_id = ANY($1) AND status IN ('active','superseded') ORDER BY valid_from DESC", [rows.map((r) => r.employment_id)]) : [];
    const pm = new Map<string, Record<string, any>>();
    for (const p of prof) if (!pm.has(p.employment_id)) pm.set(p.employment_id, p);
    const agg = new Map<string, Record<string, any>>();
    for (const r of rows) {
      const a = agg.get(r.employee_code) ?? { employee_code: r.employee_code, id_masked: d.kind === "pit_monthly" ? pm.get(r.employment_id)?.tax_code_masked ?? "" : pm.get(r.employment_id)?.insurance_no_masked ?? "", amount: "0", base: "0" };
      a.amount = dstr(D(a.amount).plus(d.kind === "pit_monthly" ? r.totals.pit ?? "0" : D(r.totals.insurance_employee ?? "0").plus(r.totals.insurance_employer ?? "0")));
      a.base = dstr(D(a.base).plus(d.kind === "pit_monthly" ? r.totals.taxable_income ?? "0" : r.totals.insurance_base ?? "0"));
      agg.set(r.employee_code, a);
    }
    const lines = [...agg.values()];
    return { csv: toCsv(lines, ["employee_code", "id_masked", "base", "amount"], ["Mã NV", d.kind === "pit_monthly" ? "MST (che)" : "Số sổ BH (che)", d.kind === "pit_monthly" ? "Thu nhập tính thuế" : "Nền đóng", d.kind === "pit_monthly" ? "Thuế TNCN" : "Tổng BH"]), count: lines.length };
  };

  app.post("/api/v1/filing-drafts/:id/export", async (req, reply) =>
    withIdempotency(req, reply, "POST /filing-drafts/:id/export", async () => {
      const ctx = req.ctx;
      ctx.require("filing.manage");
      ctx.requireStepUp();
      const e = ctx.requireEntity();
      const { id } = req.params as { id: string };
      const body = z.strictObject({ expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      const d = (await ctx.q("SELECT * FROM filing_drafts WHERE id = $1 AND legal_entity_id = $2", [id, e.id]))[0];
      if (!d) notFound();
      assertVersion(d.version, body.expected_version, "Tờ khai");
      if (!(FILING_NEXT[d.status] ?? []).includes("exported")) throw new DomainError("CONFLICT", `Tờ khai đang ở trạng thái ${d.status}`);
      const { csv, count } = await filingCsv(ctx, d);
      const checksum = `sha256:${hashPayload(csv)}`;
      return ctx.tx(async (q) => {
        await q.query("UPDATE filing_drafts SET status = 'exported', checksum = $2, line_count = $3, exported_at = $4, exported_by = $5, schema_version = COALESCE(schema_version, $6), version = version + 1 WHERE id = $1", [id, checksum, count, ctx.nowIso(), ctx.user.id, FILING_SCHEMA]);
        await ctx.audit(q, { action: "filing.exported", object_type: "filing_draft", object_id: id, summary: `Xuất tệp nháp ${d.kind} kỳ ${d.period} (${count} dòng); chưa nộp` });
        return { status: 200, body: { data: { id, status: "exported", checksum, line_count: count, schema_version: d.schema_version ?? FILING_SCHEMA, submitted: false, download_url: `/api/v1/filing-drafts/${id}/file.csv`, note: "Đã xuất tệp nháp. Chưa nộp: không có kết nối nộp đã xác minh; ghi nhận biên nhận khi cơ quan phản hồi." }, meta: ctx.meta() } };
      });
    }, { required: true })
  );

  app.get("/api/v1/filing-drafts/:id/file.csv", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("filing.manage");
    ctx.requireStepUp();
    const e = ctx.requireEntity();
    const { id } = req.params as { id: string };
    const d = (await ctx.q("SELECT * FROM filing_drafts WHERE id = $1 AND legal_entity_id = $2", [id, e.id]))[0];
    if (!d) notFound();
    if (d.status === "draft") throw new DomainError("CONFLICT", "Chưa xuất tệp");
    const { csv } = await filingCsv(ctx, d);
    await ctx.tx((q) => ctx.audit(q, { action: "filing.downloaded", object_type: "filing_draft", object_id: id, summary: "Tải tệp tờ khai nháp" }));
    return reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", `attachment; filename="to-khai-nhap-${d.kind}-${d.period}.csv"`).send(`﻿${csv}`);
  });

  app.post("/api/v1/filing-reconciliations", async (req, reply) =>
    withIdempotency(req, reply, "POST /filing-reconciliations", async () => {
      const ctx = req.ctx;
      ctx.require("filing.manage");
      const e = ctx.requireEntity();
      const body = z.strictObject({ filing_draft_id: zId, action: z.enum(["record_receipt", "reconcile"]), outcome: z.enum(["accepted", "rejected"]).optional(), receipt_ref: z.string().trim().min(3).max(120).optional(), evidence: z.string().trim().min(5).max(1000), receipt_totals: z.record(z.string().max(40), zMoneyPos).optional(), expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      const d = (await ctx.q("SELECT * FROM filing_drafts WHERE id = $1 AND legal_entity_id = $2", [body.filing_draft_id, e.id]))[0];
      if (!d) notFound();
      assertVersion(d.version, body.expected_version, "Tờ khai");
      const now = ctx.nowIso();
      if (body.action === "record_receipt") {
        if (d.status !== "exported") throw new DomainError("CONFLICT", d.status === "draft" ? "Chưa xuất tệp: không có biên nhận để ghi nhận" : `Tờ khai đang ở trạng thái ${d.status}`);
        if (!body.outcome || !body.receipt_ref) throw new DomainError("VALIDATION_FAILED", "Cần kết quả và mã biên nhận", { fieldErrors: { outcome: body.outcome ? "" : "Bắt buộc", receipt_ref: body.receipt_ref ? "" : "Bắt buộc" } });
        return ctx.tx(async (q) => {
          await q.query("UPDATE filing_drafts SET status = $2, receipt_ref = $3, version = version + 1 WHERE id = $1", [d.id, body.outcome, body.receipt_ref]);
          await q.query("INSERT INTO filing_reconciliations (id, tenant_id, filing_draft_id, action, outcome, receipt_ref, evidence, detail, decided_by, created_at) VALUES ($1,$2,$3,'record_receipt',$4,$5,$6,'{}'::jsonb,$7,$8)", [newId("frc"), ctx.tenant.id, d.id, body.outcome, body.receipt_ref, body.evidence, ctx.user.id, now]);
          await ctx.audit(q, { action: `filing.${body.outcome}`, object_type: "filing_draft", object_id: d.id, summary: `Ghi nhận biên nhận ${body.receipt_ref}: ${body.outcome === "accepted" ? "chấp nhận" : "từ chối"}`, reason: body.evidence });
          return { status: 200, body: { data: { id: d.id, status: body.outcome }, meta: ctx.meta() } };
        });
      }
      if (d.status !== "accepted") throw new DomainError("CONFLICT", "Chỉ đối soát tờ khai đã có biên nhận chấp nhận");
      const totals = (d.totals ?? {}) as Record<string, string | number>;
      const given = body.receipt_totals ?? {};
      const diffs = Object.entries(given).filter(([k]) => k in totals).map(([k, v]) => ({ key: k, filing: String(totals[k]), receipt: v, delta: dstr(D(v).minus(String(totals[k]))) })).filter((x) => x.delta !== "0");
      const matched = Object.keys(given).length > 0 && diffs.length === 0;
      return ctx.tx(async (q) => {
        if (matched) await q.query("UPDATE filing_drafts SET status = 'reconciled', reconciled_at = $2, version = version + 1 WHERE id = $1", [d.id, now]);
        await q.query("INSERT INTO filing_reconciliations (id, tenant_id, filing_draft_id, action, outcome, receipt_ref, evidence, detail, decided_by, created_at) VALUES ($1,$2,$3,'reconcile',$4,$5,$6,$7,$8,$9)", [newId("frc"), ctx.tenant.id, d.id, matched ? "reconciled" : "mismatch", d.receipt_ref, body.evidence, JSON.stringify({ diffs }), ctx.user.id, now]);
        await ctx.audit(q, { action: "filing.reconcile", object_type: "filing_draft", object_id: d.id, summary: matched ? "Đối soát khớp tổng" : `Đối soát lệch ${diffs.length} chỉ tiêu`, reason: body.evidence });
        return { status: 200, body: { data: { id: d.id, status: matched ? "reconciled" : d.status, matched, diffs }, meta: ctx.meta() } };
      });
    }, { required: true })
  );
}
