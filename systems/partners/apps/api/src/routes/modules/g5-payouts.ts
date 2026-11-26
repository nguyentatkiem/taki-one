/**
 * G5 · Chi trả (M24 lập đợt chi, M25 phê duyệt, M26 theo dõi kết quả) + cấu hình chi + mô phỏng kết quả App 05.
 * Đặc tả mục 10, 15; api_contract BatchCreate/BatchSubmit/BatchApprove/BatchDispatch/PayoutStatus; AC30-AC37.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { BATCH_STATE, DomainError, PAYOUT_LINE_STATE, labelOf, zReason } from "@taki/contracts";
import { assertTransition, newId, toMinor } from "@taki/domain";
import { signWebhook } from "@taki/domain/server";
import type { Queryable } from "@taki/db";
import type { Ctx } from "../../context";
import { iso, sendOk } from "../../http";
import { auditDenied, canSeePartner, partnerFilter } from "../../lib/access";
import { createApproval, decideApproval } from "../../lib/approvals";
import { nextCode } from "../../lib/codes";
import { lookupExternal, setExternalState } from "../../lib/connectors";
import { withIdempotency } from "../../lib/idempotency";
import { notify } from "../../lib/notify";
import { maskedProfile, people, str, zMoneyStr } from "../../lib/g5-common";
import { invalidateBatches, memberIdsWithRole } from "../../lib/g5-handlers";
import {
  computeBatch,
  createAttempt,
  currentProfileOf,
  externalRefFor,
  lineHolds,
  loadBatch,
  loadLine,
  loadLines,
  loadSettings,
  policiesOfLines,
  profilesOf,
  queryLine,
  reserveLine,
  rollupBatch,
  sendLine,
  settingsReadiness,
  unreserveLine,
  type BatchComputed,
  type Item,
  type LineRow
} from "../../lib/g5-payout";
import type { ServerDeps } from "../../server";

const zBatchCreate = z.strictObject({ statement_ids: z.array(z.string().trim().min(1).max(80)).min(1).max(50), expected_revisions: z.record(z.string(), z.number().int().min(0)) });
const zBatchSubmit = z.strictObject({ expected_hash: z.string().min(1).max(200), profile_versions: z.record(z.string(), z.number().int().min(0)) });
const zBatchApprove = z.strictObject({ expected_hash: z.string().min(1).max(200), decision: z.enum(["approve", "reject"]), reason: z.string().trim().min(1).max(2000) });
const zBatchDispatch = z.strictObject({ expected_hash: z.string().min(1).max(200) });
const zVersioned = z.strictObject({ expected_version: z.number().int().min(1) });
const zCancel = z.strictObject({ expected_version: z.number().int().min(1), reason: zReason });
const zTaxRule = z.strictObject({ partner_kind: z.enum(["company", "collaborator", "affiliate"]), withholding_bps: z.number().int().min(0).max(10000), min_gross_minor: zMoneyStr.nullable(), note: z.string().trim().max(300).optional() });
const zTax = z.strictObject({ source_ref: z.string().trim().min(3).max(200), rules: z.array(zTaxRule).min(1).max(10), fee_per_line_minor: zMoneyStr });
const zSettings = z.strictObject({
  tax_configuration: zTax.nullable(),
  deductions_confirmed: z.boolean(),
  eligibility_confirmed: z.boolean(),
  documents_rule: z.string().trim().min(3).max(500).nullable(),
  payout_minimum_minor: zMoneyStr.nullable(),
  note: z.string().trim().max(1000).nullable().optional(),
  expected_version: z.number().int().min(1)
});
const zSandboxResult = z.strictObject({ external_ref: z.string().trim().min(3).max(120), status: z.enum(["processing", "succeeded", "failed"]), reason: z.string().trim().max(300).optional() });

const ACTIVE = new Set(["reserved", "sent", "processing", "unknown"]);
const gate = (allowed: boolean, reason: string | null) => ({ allowed, reason: allowed ? null : reason });

async function approvalsOf(ctx: Ctx, objectId: string) {
  return ctx.q<{ id: string; code: string; state: string; content_hash: string; maker_member_id: string; decided_by: string | null; decided_at: string | null; decision_reason: string | null; created_at: string; revision: number }>("SELECT id, code, state, content_hash, maker_member_id, decided_by, decided_at, decision_reason, created_at, revision FROM approvals WHERE object_type = 'payout_batch' AND object_id = $1 ORDER BY created_at DESC, code DESC", [objectId]);
}

/** Dữ liệu màn M24/M25: số tiền (gross, khấu trừ, phí, net riêng), điều kiện chặn, hồ sơ đã che, hash, lịch sử duyệt, quyền thao tác. */
export async function batchView(ctx: Ctx, idOrCode: string) {
  const { c, cr } = await ctx.tx(async (q) => ({ c: await computeBatch(q, idOrCode), cr: await computeBatch(q, idOrCode, { resnapshot: true }) }));
  const b = c.batch;
  const vis = await Promise.all(c.lines.map((l) => canSeePartner(ctx, l.row.partner_id)));
  if (c.lines.length && !vis.some(Boolean)) throw new DomainError("NOT_FOUND");
  const approvals = await approvalsOf(ctx, b.id);
  const lineIds = c.lines.map((l) => l.row.id);
  const attempts = lineIds.length ? await ctx.q<Record<string, any>>("SELECT code, payout_line_id, external_ref, provider_ref, status, gross_minor::text gross_minor, deductions_minor::text deductions_minor, fees_minor::text fees_minor, net_minor::text net_minor, currency, source_version, note, created_at, result_at FROM payment_attempts WHERE payout_line_id = ANY($1) ORDER BY created_at, code", [lineIds]) : [];
  const events = lineIds.length ? await ctx.q<Record<string, any>>("SELECT payout_line_id, external_ref, status, source_version, outcome, received_at FROM payout_status_events WHERE payout_line_id = ANY($1) ORDER BY received_at DESC LIMIT 50", [lineIds]) : [];
  const orderOf = new Map((await ctx.q<{ id: string; order_id: string }>("SELECT id, order_id FROM order_lines WHERE id = ANY($1)", [c.lines.flatMap((l) => l.row.items.map((i) => i.order_line_id)).filter(Boolean)])).map((r) => [r.id, r.order_id]));
  const who = await people(ctx, [b.maker_member_id, b.approver_member_id, b.dispatched_by, ...approvals.flatMap((a) => [a.maker_member_id, a.decided_by])]);
  const canProfile = ctx.has("payout_profile.read_masked");
  const frozen = b.historical || b.state === "closed";
  const pending = approvals.find((a) => a.state === "pending") ?? null;
  const me = ctx.member.id;
  const st = b.state;
  const failed = c.lines.filter((l) => l.row.status === "failed").length;
  const can = {
    check: gate(ctx.has("payout.prepare") && ["draft", "ready"].includes(st), !ctx.has("payout.prepare") ? "Cần quyền lập đợt chi" : "Chỉ kiểm tra đợt chi nháp"),
    submit: gate(ctx.has("payout.prepare") && (["draft", "ready"].includes(st) || (st === "in_review" && !pending)) && cr.blocking.length === 0, !ctx.has("payout.prepare") ? "Cần quyền lập đợt chi" : cr.blocking.length ? "Chưa đủ điều kiện: xem danh sách chặn" : st === "in_review" ? "Đang chờ duyệt" : "Trạng thái hiện tại không gửi duyệt được"),
    approve: gate(ctx.has("payout.approve") && st === "in_review" && Boolean(pending) && b.maker_member_id !== me && pending?.maker_member_id !== me, b.maker_member_id === me || pending?.maker_member_id === me ? "Người lập không tự duyệt (tách lập và duyệt)" : !ctx.has("payout.approve") ? "Cần quyền duyệt lệnh chi" : !pending ? "Chưa có yêu cầu duyệt hiệu lực" : "Chỉ duyệt đợt đang chờ duyệt"),
    dispatch: gate(ctx.has("payout.dispatch") && st === "approved" && c.blocking.length === 0 && b.maker_member_id !== me && c.hash === b.approved_hash, !ctx.has("payout.dispatch") ? "Cần quyền gửi chi (tài chính)" : st !== "approved" ? "Chỉ gửi đợt đã duyệt" : c.blocking.length ? "Điều kiện chi chưa đủ" : c.hash !== b.approved_hash ? "Nội dung đã đổi sau duyệt: cần duyệt lại" : "Người lập không tự gửi"),
    cancel: gate(ctx.has("payout.prepare") && ["draft", "ready", "in_review", "approved"].includes(st) && !b.historical, !ctx.has("payout.prepare") ? "Cần quyền lập đợt chi" : "Đợt đã gửi hoặc đã đóng không huỷ được"),
    retry_failed: gate(ctx.has("payout.dispatch") && failed > 0 && ["exception", "sending"].includes(st), !ctx.has("payout.dispatch") ? "Cần quyền gửi chi" : "Không có dòng thất bại chắc chắn")
  };
  return {
    id: b.id,
    code: b.code,
    state: st,
    state_label: labelOf(BATCH_STATE, st),
    historical: b.historical,
    period_code: b.period_code,
    currency: b.currency,
    note: b.note,
    gross_minor: c.gross.toString(),
    deductions_minor: str(c.deductions),
    fees_minor: str(c.fees),
    net_minor: str(c.net),
    reserved_minor: c.reserved.toString(),
    content_hash: c.hash,
    submit_hash: cr.hash,
    stored_hash: b.content_hash,
    approved_hash: b.approved_hash,
    approval_invalidated_reason: b.approval_invalidated_reason,
    maker: who(b.maker_member_id),
    approver: who(b.approver_member_id),
    dispatched_by: who(b.dispatched_by),
    submitted_at: iso(b.submitted_at),
    approved_at: iso(b.approved_at),
    dispatched_at: iso(b.dispatched_at),
    created_at: iso(b.created_at),
    updated_at: iso(b.updated_at),
    version: b.version,
    settings: { ready: c.readiness.ready, items: c.readiness.items, version: c.settings?.version ?? null, source_ref: c.settings?.tax_configuration?.source_ref ?? null },
    blocking: c.blocking,
    submit_blocking: cr.blocking,
    lines: c.lines.map((l, i) => {
      const r = l.row;
      const crl = cr.lines[i];
      return {
        id: r.id,
        partner: l.partner,
        statement: l.statement,
        gross_minor: r.gross_minor,
        deductions_minor: frozen ? r.deductions_minor : str(l.deductions),
        fees_minor: frozen ? r.fees_minor : str(l.fees),
        net_minor: frozen ? r.net_minor : str(l.net),
        currency: r.currency,
        profile: canProfile ? maskedProfile(l.profile) : null,
        current_profile: canProfile ? maskedProfile(l.current_profile) : null,
        profile_version: r.profile_version,
        current_profile_version: l.current_profile?.profile_version ?? null,
        profile_hidden: !canProfile,
        status: r.status,
        status_label: labelOf(PAYOUT_LINE_STATE, r.status),
        external_ref: r.external_ref,
        attempts: r.attempts,
        source_version: r.source_version,
        last_error: r.last_error,
        hold_reason: r.hold_reason,
        items: r.items.map((it) => ({ ...it, order_id: it.order_line_id ? orderOf.get(it.order_line_id) ?? null : null })),
        blocking: l.blocking,
        submit_blocking: crl?.blocking ?? [],
        eligible: l.blocking.length === 0 && c.blocking.filter((x) => !x.line_id).length === 0
      };
    }),
    approvals: approvals.map((a) => ({ id: a.id, code: a.code, state: a.state, content_hash: a.content_hash, revision: a.revision, maker: who(a.maker_member_id), decided_by: who(a.decided_by), decided_at: iso(a.decided_at), decision_reason: a.decision_reason, created_at: iso(a.created_at) })),
    attempts: attempts.map((a) => ({ ...a, created_at: iso(a.created_at), result_at: iso(a.result_at) })),
    status_events: events.map((e) => ({ ...e, received_at: iso(e.received_at) })),
    can
  };
}

/** Khoản khả dụng theo dòng của đối tác, loại dòng đang khiếu nại/kiểm tra/ngoại lệ (AC29: không lẫn dòng tranh chấp). */
async function planItems(q: Queryable, partnerId: string): Promise<{ items: Item[]; excluded: { order_line_id: string | null; amount_minor: string; reason: string }[] }> {
  const lines = (await q.query<{ order_line_id: string; a: string }>("SELECT order_line_id, available_minor::text a FROM line_balances WHERE partner_id = $1 AND available_minor > 0 ORDER BY order_line_id", [partnerId])).rows;
  const holds = await lineHolds(q, lines.map((l) => l.order_line_id));
  const items: Item[] = [];
  const excluded: { order_line_id: string | null; amount_minor: string; reason: string }[] = [];
  for (const l of lines) {
    if (holds.has(l.order_line_id)) excluded.push({ order_line_id: l.order_line_id, amount_minor: l.a, reason: holds.get(l.order_line_id)! });
    else items.push({ order_line_id: l.order_line_id, amount_minor: l.a });
  }
  const pa = (await q.query<{ a: string }>("SELECT available_minor::text a FROM partner_balances WHERE partner_id = $1", [partnerId])).rows[0];
  const partnerLevel = BigInt(pa?.a ?? "0") - lines.reduce((s, l) => s + BigInt(l.a), 0n);
  if (partnerLevel > 0n) items.push({ order_line_id: null, amount_minor: partnerLevel.toString() });
  return { items, excluded };
}

async function requireBatchVisible(ctx: Ctx, idOrCode: string): Promise<BatchComputed> {
  ctx.require("payout.read");
  const c = await ctx.tx((q) => computeBatch(q, idOrCode));
  if (c.lines.length) {
    const vis = await Promise.all(c.lines.map((l) => canSeePartner(ctx, l.row.partner_id)));
    if (!vis.some(Boolean)) throw new DomainError("NOT_FOUND");
  }
  return c;
}

/** Gửi lại MỘT dòng thất bại chắc chắn: tra cứu mã cũ, giữ lại số dư, external_ref mới cho lần gửi mới (không gửi lại dòng đã thành công). */
async function retryFailedLine(ctx: Ctx, c: BatchComputed, line: LineRow): Promise<{ line_id: string; external_ref: string; outcome: string; status: string }> {
  const lc = c.lines.find((l) => l.row.id === line.id);
  if (!lc) throw new DomainError("NOT_FOUND");
  if (lc.blocking.length || c.blocking.some((x) => !x.line_id)) throw new DomainError("PAYOUT_BLOCKED", "Dòng chưa đủ điều kiện gửi lại", { context: { blocking: [...c.blocking.filter((x) => !x.line_id), ...lc.blocking].map((x) => x.code) } });
  if (c.hash !== c.batch.approved_hash) throw new DomainError("APPROVAL_STALE", "Nội dung đợt chi đã đổi sau duyệt; cần duyệt lại trước khi gửi");
  const at = ctx.nowIso();
  const prepared = await ctx.tx(async (q) => {
    const cur = await loadLine(q, line.id);
    if (!cur || cur.status !== "failed" || cur.version !== line.version) throw new DomainError("VERSION_CONFLICT", "Dòng chi đã thay đổi; tải lại");
    // Tra cứu trước khi gửi lại: mã cũ phải được App 05 xác nhận thất bại (hoặc chưa từng nhận)
    if (cur.external_ref) {
      const old = await lookupExternal(q, { tenantId: ctx.tenant.id, kind: "app05", operation: "payout.request", requestKey: cur.external_ref, object: { type: "payout_line", id: cur.id }, actor: ctx.member.id, at });
      if (old.found && String(old.state).toLowerCase() !== "failed") throw new DomainError("OUTCOME_UNKNOWN", `App 05 chưa xác nhận ${cur.external_ref} thất bại (trạng thái ${old.state}); không gửi lệnh mới`);
    }
    assertTransition("payout_line", "failed", "reserved");
    await reserveLine(q, ctx.tenant.id, cur, await policiesOfLines(q, cur.items.map((i) => i.order_line_id).filter(Boolean) as string[]), ctx.member.id, at, `Giữ lại để gửi lần ${cur.attempts + 1} sau thất bại chắc chắn`);
    const attempt = cur.attempts + 1;
    const ref = externalRefFor(c.batch.code, lc.partner.code, cur.id, attempt);
    assertTransition("payout_line", "reserved", "unknown");
    await q.query("UPDATE payout_lines SET status = 'unknown', external_ref = $2, attempts = $3, last_error = NULL, updated_at = $4, version = version + 1 WHERE id = $1", [cur.id, ref, attempt, at]);
    const fresh = (await loadLine(q, cur.id))!;
    await createAttempt(q, ctx.tenant.id, fresh, ref, c.hash, at);
    const b = (await q.query<{ state: string; version: number }>("SELECT state, version FROM payout_batches WHERE id = $1", [c.batch.id])).rows[0];
    if (b.state === "exception") {
      assertTransition("batch", "exception", "sending");
      await q.query("UPDATE payout_batches SET state = 'sending', updated_at = $2, version = version + 1 WHERE id = $1", [c.batch.id, at]);
    }
    await ctx.audit(q, { action: "payout_line.retry", object_type: "payout_line", object_id: cur.id, summary: `Gửi lại dòng thất bại chắc chắn: ${cur.external_ref} → ${ref} (lần ${attempt})`, before: { status: "failed", external_ref: cur.external_ref }, after: { status: "unknown", external_ref: ref } });
    await ctx.outbox(q, { aggregate_type: "payout_line", aggregate_id: cur.id, aggregate_version: fresh.version, type: "PayoutRequested", payload: { id: cur.id, version: fresh.version, external_ref: ref, gross_minor: fresh.gross_minor, net_minor: fresh.net_minor, currency: fresh.currency } });
    return fresh;
  });
  const r = await ctx.tx((q) => sendLine(q, ctx.tenant.id, prepared, { partner_code: lc.partner.code, profile_fingerprint: lc.profile?.fingerprint ?? null, actorId: ctx.member.id, at }));
  return { line_id: prepared.id, external_ref: prepared.external_ref!, outcome: r.outcome, status: r.status };
}

function lineStatusView(l: LineRow, asOf: string) {
  const map: Record<string, string> = { reserved: "Reserved", sent: "Sent", processing: "Processing", succeeded: "Succeeded", failed: "Failed", unknown: "Unknown" };
  if (!map[l.status]) throw new DomainError("CONFLICT", l.status === "draft" ? "Dòng chi còn nháp, chưa giữ số dư" : "Dòng chi đã huỷ");
  return { id: l.id, external_ref: l.external_ref, status: map[l.status], source_version: l.source_version, as_of: asOf };
}

export async function registerPayoutRoutes(app: FastifyInstance, deps: ServerDeps) {
  // ------------------------------------------------------------ cấu hình chi
  app.get("/api/v1/payout-settings", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("payout.read");
    const s = await ctx.tx((q) => loadSettings(q));
    const who = await people(ctx, [s?.confirmed_by]);
    const r = settingsReadiness(s);
    return sendOk(reply, { settings: s ? { ...s, confirmed_by: who(s.confirmed_by) } : null, readiness: r, can_edit: gate(ctx.has("payout.approve"), "Chỉ chủ doanh nghiệp hoặc người duyệt chi được xác nhận cấu hình chi") }, ctx.meta({ as_of: ctx.nowIso(), completeness: r.ready ? "complete" : "partial", warnings: r.ready ? [] : ["Cấu hình chi chưa xác nhận đủ: net chưa xác định và gửi chi bị chặn"] }));
  });

  app.put("/api/v1/payout-settings", async (req, reply) =>
    withIdempotency(req, reply, "PUT /payout-settings", async () => {
      const ctx = req.ctx;
      ctx.require("payout.approve");
      const body = zSettings.parse(req.body ?? {});
      if (body.deductions_confirmed && !body.tax_configuration) throw new DomainError("VALIDATION_FAILED", "Xác nhận khấu trừ cần có cấu hình thuế/phí có nguồn", { fieldErrors: { tax_configuration: "Bắt buộc khi xác nhận khấu trừ" } });
      ctx.requireStepUp();
      const out = await ctx.tx(async (q) => {
        const cur = await loadSettings(q);
        if (!cur) throw new DomainError("NOT_FOUND");
        if (cur.version !== body.expected_version) throw new DomainError("VERSION_CONFLICT", `Cấu hình chi đã đổi (phiên bản ${cur.version})`, { currentVersion: cur.version });
        await q.query("UPDATE payout_settings SET tax_configuration = $1, deductions_confirmed = $2, eligibility_confirmed = $3, documents_rule = $4, payout_minimum_minor = $5, note = $6, confirmed_by = $7, confirmed_at = $8, version = version + 1", [body.tax_configuration ? JSON.stringify(body.tax_configuration) : null, body.deductions_confirmed, body.eligibility_confirmed, body.documents_rule, body.payout_minimum_minor, body.note ?? cur.note, ctx.member.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "payout_settings.confirmed", object_type: "payout_settings", object_id: ctx.tenant.id, summary: "Cập nhật cấu hình chi (khấu trừ, điều kiện, chứng từ, ngưỡng)", before: { version: cur.version, deductions_confirmed: cur.deductions_confirmed, eligibility_confirmed: cur.eligibility_confirmed }, after: { version: cur.version + 1, deductions_confirmed: body.deductions_confirmed, eligibility_confirmed: body.eligibility_confirmed, tax_source: body.tax_configuration?.source_ref ?? null } });
        await ctx.outbox(q, { aggregate_type: "payout_settings", aggregate_id: ctx.tenant.id, aggregate_version: cur.version + 1, type: "PayoutSettingsChanged", payload: { version: cur.version + 1 } });
        const stale = await invalidateBatches(q, ctx, {}, "Cấu hình chi (khấu trừ/điều kiện) đã đổi");
        return { version: cur.version + 1, invalidated: stale };
      });
      const s = await ctx.tx((q) => loadSettings(q));
      return { status: 200, body: { data: { settings: s, readiness: settingsReadiness(s), invalidated_batches: out.invalidated }, meta: ctx.meta({ as_of: ctx.nowIso() }) } };
    }, { required: true })
  );

  // ------------------------------------------------------------ danh sách, ứng viên, chi tiết
  app.get("/api/v1/payout-batches", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("payout.read");
    const { state } = z.object({ state: z.string().max(20).optional() }).parse(req.query ?? {});
    const rows = await ctx.q<Record<string, any>>(
      `SELECT b.id, b.code, b.state, b.gross_minor::text gross_minor, b.net_minor::text net_minor, b.deductions_minor::text deductions_minor, b.historical, b.maker_member_id, b.created_at, b.submitted_at, b.approved_at, b.dispatched_at, b.version,
              (SELECT count(*)::int FROM payout_lines l WHERE l.batch_id = b.id) line_count,
              (SELECT array_agg(DISTINCT p.code ORDER BY p.code) FROM payout_lines l JOIN partners p ON p.id = l.partner_id WHERE l.batch_id = b.id) partners,
              (SELECT array_agg(DISTINCT l.partner_id) FROM payout_lines l WHERE l.batch_id = b.id) partner_ids,
              (SELECT count(*)::int FROM payout_lines l WHERE l.batch_id = b.id AND l.status = 'unknown') unknown_count,
              (SELECT count(*)::int FROM payout_lines l WHERE l.batch_id = b.id AND l.status = 'failed') failed_count
         FROM payout_batches b ${state ? "WHERE b.state = $1" : ""} ORDER BY b.created_at DESC, b.code DESC`,
      state ? [state] : []
    );
    const visible: Record<string, any>[] = [];
    for (const r of rows) if (!r.partner_ids?.length || (await Promise.all((r.partner_ids as string[]).map((p) => canSeePartner(ctx, p)))).some(Boolean)) visible.push(r);
    const who = await people(ctx, visible.map((r) => r.maker_member_id));
    const data: Record<string, any>[] = visible.map(({ partner_ids: _p, ...r }) => ({ ...r, state_label: labelOf(BATCH_STATE, r.state), maker: who(r.maker_member_id), created_at: iso(r.created_at), submitted_at: iso(r.submitted_at), approved_at: iso(r.approved_at), dispatched_at: iso(r.dispatched_at) }));
    const open = data.filter((r) => !["closed", "cancelled", "rejected"].includes(r.state));
    return sendOk(reply, { items: data, summary: { total: data.length, open: open.length, open_gross_minor: open.reduce((s, r) => s + BigInt(r.gross_minor), 0n).toString(), by_state: Object.fromEntries([...new Set(data.map((r) => r.state))].map((s) => [s, data.filter((r) => r.state === s).length])) } }, ctx.meta({ as_of: ctx.nowIso(), completeness: "complete" }));
  });

  app.get("/api/v1/payout-batches/candidates", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("payout.prepare");
    const f = await partnerFilter(ctx, "s.partner_id");
    const rows = await ctx.q<Record<string, any>>(`SELECT s.id, s.code, s.partner_id, s.period_code, s.state, s.revision, p.code partner_code, p.name partner_name, COALESCE(pb.available_minor, 0)::text available_minor FROM statements s JOIN partners p ON p.id = s.partner_id LEFT JOIN partner_balances pb ON pb.partner_id = s.partner_id WHERE s.state <> 'superseded' AND ${f.sql} ORDER BY s.code`, f.params);
    return sendOk(reply, rows, ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.get("/api/v1/payout-batches/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("payout.read");
    const { id } = req.params as { id: string };
    const v = await batchView(ctx, id);
    return sendOk(reply, v, ctx.meta({ as_of: ctx.nowIso(), completeness: v.net_minor === null ? "partial" : "complete", warnings: v.net_minor === null && !v.historical ? ["Net chưa xác định: khấu trừ, phí hoặc điều kiện chi chưa được xác nhận"] : [] }));
  });

  // ------------------------------------------------------------ lập nháp (KHÔNG reserve, AC30)
  app.post("/api/v1/payout-batches", async (req, reply) =>
    withIdempotency(req, reply, "POST /payout-batches", async () => {
      const ctx = req.ctx;
      ctx.require("payout.prepare");
      const body = zBatchCreate.parse(req.body ?? {});
      const refs = [...new Set(body.statement_ids)];
      const sts = await ctx.q<{ id: string; code: string; partner_id: string; state: string; revision: number; period_code: string }>("SELECT id, code, partner_id, state, revision, period_code FROM statements WHERE id = ANY($1) OR code = ANY($1)", [refs]);
      const chosen: typeof sts = [];
      for (const ref of refs) {
        const s = sts.find((x) => x.id === ref || x.code === ref);
        if (!s || !(await canSeePartner(ctx, s.partner_id))) throw new DomainError("NOT_FOUND", `Không tìm thấy bảng kê ${ref} trong phạm vi`);
        if (chosen.some((x) => x.id === s.id)) continue;
        if (chosen.some((x) => x.partner_id === s.partner_id)) throw new DomainError("VALIDATION_FAILED", "Mỗi đối tác chỉ một bảng kê trong một đợt chi", { fieldErrors: { statement_ids: "Trùng đối tác" } });
        const exp = body.expected_revisions[s.id] ?? body.expected_revisions[s.code];
        if (exp === undefined) throw new DomainError("VALIDATION_FAILED", `Thiếu expected_revisions cho ${s.code}`, { fieldErrors: { [`expected_revisions.${s.code}`]: "Bắt buộc" } });
        if (Number(s.revision) !== exp) throw new DomainError("VERSION_CONFLICT", `Bảng kê ${s.code} đã sang revision ${s.revision}`, { currentVersion: Number(s.revision) });
        if (s.state === "superseded") throw new DomainError("CONFLICT", `Bảng kê ${s.code} đã có bản thay thế`);
        chosen.push(s);
      }
      const at = ctx.nowIso();
      const out = await ctx.tx(async (q) => {
        const plans = [];
        for (const s of chosen) plans.push({ s, ...(await planItems(q, s.partner_id)) });
        const usable = plans.filter((p) => p.items.length);
        if (!usable.length) throw new DomainError("GATE_FAILED", "Không có khoản khả dụng đủ điều kiện để lập đợt chi", { context: { excluded: plans.flatMap((p) => p.excluded) } });
        const profiles = await profilesOf(q, usable.map((p) => p.s.partner_id));
        const code = await nextCode(q, ctx.tenant.id, "PB");
        const id = newId("pb");
        const gross = usable.reduce((s, p) => s + p.items.reduce((x, i) => x + toMinor(i.amount_minor), 0n), 0n);
        const periods = [...new Set(chosen.map((s) => s.period_code))];
        await q.query("INSERT INTO payout_batches (id, tenant_id, code, state, period_code, currency, gross_minor, deductions_minor, fees_minor, net_minor, content_hash, blocking, maker_member_id, historical, note, created_at, updated_at) VALUES ($1,$2,$3,'draft',$4,'VND',$5,NULL,NULL,NULL,'pending','[]'::jsonb,$6,false,$7,$8,$8)", [id, ctx.tenant.id, code, periods.length === 1 ? periods[0] : null, gross.toString(), ctx.member.id, "Đợt chi nháp: chưa giữ số dư, chưa duyệt, chưa gửi", at]);
        for (const p of usable) {
          const prof = currentProfileOf(profiles, p.s.partner_id);
          const g = p.items.reduce((x, i) => x + toMinor(i.amount_minor), 0n);
          await q.query("INSERT INTO payout_lines (id, tenant_id, batch_id, partner_id, statement_id, gross_minor, currency, profile_id, profile_version, items, status, source_version, attempts, updated_at) VALUES ($1,$2,$3,$4,$5,$6,'VND',$7,$8,$9,'draft',0,0,$10)", [newId("pbl"), ctx.tenant.id, id, p.s.partner_id, p.s.id, g.toString(), prof?.id ?? null, prof?.profile_version ?? null, JSON.stringify(p.items), at]);
        }
        const c = await computeBatch(q, id);
        await q.query("UPDATE payout_batches SET content_hash = $2, blocking = $3 WHERE id = $1", [id, c.hash, JSON.stringify(c.blocking)]);
        const excluded = plans.flatMap((p) => p.excluded.map((e) => ({ ...e, partner_id: p.s.partner_id })));
        await ctx.audit(q, { action: "payout_batch.drafted", object_type: "payout_batch", object_id: id, summary: `Lập nháp ${code} gross ${gross} đ từ ${chosen.map((s) => s.code).join(", ")}; chưa giữ số dư`, after: { gross: gross.toString(), statements: chosen.map((s) => s.code), excluded: excluded.map((e) => e.order_line_id) } });
        await ctx.outbox(q, { aggregate_type: "payout_batch", aggregate_id: id, aggregate_version: 1, type: "PayoutBatchDrafted", payload: { id, version: 1 } });
        return { id, excluded };
      });
      ctx.emit({ to: "tenant", type: "payout.updated", data: { id: out.id } });
      const v = await batchView(ctx, out.id);
      return { status: 201, body: { data: { ...v, excluded: out.excluded }, meta: ctx.meta({ as_of: ctx.nowIso() }) } };
    }, { required: true })
  );

  // ------------------------------------------------------------ kiểm tra điều kiện (M24)
  app.post("/api/v1/payout-batches/:id/check", async (req, reply) =>
    withIdempotency(req, reply, "POST /payout-batches/:id/check", async () => {
      const ctx = req.ctx;
      ctx.require("payout.prepare");
      const { id } = req.params as { id: string };
      const body = zVersioned.parse(req.body ?? {});
      const c0 = await requireBatchVisible(ctx, id);
      if (!["draft", "ready"].includes(c0.batch.state)) throw new DomainError("CONFLICT", "Chỉ kiểm tra đợt chi nháp hoặc đã sẵn sàng");
      await ctx.tx(async (q) => {
        const c = await computeBatch(q, c0.batch.id);
        if (c.batch.version !== body.expected_version) throw new DomainError("VERSION_CONFLICT", `Đợt chi đã đổi (phiên bản ${c.batch.version})`, { currentVersion: c.batch.version });
        const next = c.blocking.length ? "draft" : "ready";
        if (next !== c.batch.state) assertTransition("batch", c.batch.state, next);
        for (const l of c.lines) await q.query("UPDATE payout_lines SET deductions_minor = $2, fees_minor = $3, net_minor = $4, updated_at = $5 WHERE id = $1", [l.row.id, str(l.deductions), str(l.fees), str(l.net), ctx.nowIso()]);
        await q.query("UPDATE payout_batches SET state = $2, blocking = $3, deductions_minor = $4, fees_minor = $5, net_minor = $6, content_hash = $7, updated_at = $8, version = version + 1 WHERE id = $1", [c.batch.id, next, JSON.stringify(c.blocking), str(c.deductions), str(c.fees), str(c.net), c.hash, ctx.nowIso()]);
        await ctx.audit(q, { action: "payout_batch.checked", object_type: "payout_batch", object_id: c.batch.id, summary: c.blocking.length ? `${c.batch.code}: chưa đủ điều kiện (${c.blocking.length} mục chặn)` : `${c.batch.code}: đủ điều kiện gửi duyệt`, after: { state: next, blocking: c.blocking.map((x) => x.code) } });
      });
      ctx.emit({ to: "tenant", type: "payout.updated", data: { id: c0.batch.id } });
      return { status: 200, body: { data: await batchView(ctx, c0.batch.id), meta: ctx.meta({ as_of: ctx.nowIso() }) } };
    }, { required: true })
  );

  // ------------------------------------------------------------ gửi duyệt: reserve NGUYÊN TỬ + chốt hash (AC31, AC32, AC34)
  app.post("/api/v1/payout-batches/:id/submit", async (req, reply) =>
    withIdempotency(req, reply, "POST /payout-batches/:id/submit", async () => {
      const ctx = req.ctx;
      ctx.require("payout.prepare");
      const { id } = req.params as { id: string };
      const body = zBatchSubmit.parse(req.body ?? {});
      await requireBatchVisible(ctx, id);
      const pre = await ctx.tx((q) => computeBatch(q, id, { resnapshot: true }));
      const b = pre.batch;
      const pending = (await approvalsOf(ctx, b.id)).find((a) => a.state === "pending");
      if (!(["draft", "ready"].includes(b.state) || (b.state === "in_review" && !pending))) throw new DomainError("CONFLICT", b.state === "in_review" ? "Đợt chi đang chờ duyệt" : `Đợt chi ở trạng thái ${labelOf(BATCH_STATE, b.state)} không gửi duyệt được`);
      if (pre.blocking.length) throw new DomainError("PAYOUT_BLOCKED", `Chưa đủ điều kiện gửi duyệt: ${pre.blocking.map((x) => x.label).join("; ")}`, { context: { blocking: pre.blocking.map((x) => ({ code: x.code, line_id: x.line_id ?? null })), net_minor: str(pre.net) } });
      for (const l of pre.lines) {
        if (["succeeded", "cancelled"].includes(l.row.status)) continue;
        const pv = body.profile_versions[l.partner.id] ?? body.profile_versions[l.partner.code];
        if (pv === undefined) throw new DomainError("VALIDATION_FAILED", `Thiếu profile_versions cho ${l.partner.code}`, { fieldErrors: { [`profile_versions.${l.partner.code}`]: "Bắt buộc" } });
        if (pv !== l.profile?.profile_version) throw new DomainError("VERSION_CONFLICT", `Hồ sơ nhận tiền của ${l.partner.code} hiện là v${l.profile?.profile_version ?? "?"}`, { currentVersion: l.profile?.profile_version ?? 0 });
      }
      if (body.expected_hash !== pre.hash) throw new DomainError("CONTENT_HASH_MISMATCH", "Nội dung đợt chi đã đổi so với bản bạn đang xem; tải lại trước khi gửi duyệt");
      const at = ctx.nowIso();
      const res = await ctx.tx(async (q) => {
        const c = await computeBatch(q, b.id, { resnapshot: true });
        if (c.hash !== body.expected_hash || c.batch.version !== b.version) throw new DomainError("CONTENT_HASH_MISMATCH", "Nội dung đợt chi vừa thay đổi; tải lại");
        if (c.blocking.length) throw new DomainError("PAYOUT_BLOCKED", "Chưa đủ điều kiện gửi duyệt", { context: { blocking: c.blocking.map((x) => x.code) } });
        const policies = await policiesOfLines(q, c.lines.flatMap((l) => l.row.items.map((i) => i.order_line_id)).filter(Boolean) as string[]);
        const entries: string[] = [];
        for (const l of c.lines) {
          if (["succeeded", "cancelled"].includes(l.row.status)) continue;
          if (l.profile && l.row.profile_id !== l.profile.id) await q.query("UPDATE payout_lines SET profile_id = $2, profile_version = $3, version = version + 1 WHERE id = $1", [l.row.id, l.profile.id, l.profile.profile_version]);
          if (l.row.status === "draft") {
            assertTransition("payout_line", "draft", "reserved");
            entries.push(...(await reserveLine(q, ctx.tenant.id, l.row, policies, ctx.member.id, at, `Giữ cho ${b.code} khi gửi duyệt`)));
          }
          await q.query("UPDATE payout_lines SET status = CASE WHEN status = 'draft' THEN 'reserved' ELSE status END, deductions_minor = $2, fees_minor = $3, net_minor = $4, updated_at = $5, version = version + 1 WHERE id = $1", [l.row.id, str(l.deductions), str(l.fees), str(l.net), at]);
        }
        const after = await computeBatch(q, b.id);
        if (b.state !== "in_review") assertTransition("batch", b.state, "in_review");
        const upd = await q.query("UPDATE payout_batches SET state = 'in_review', deductions_minor = $3, fees_minor = $4, net_minor = $5, content_hash = $6, blocking = '[]'::jsonb, submitted_at = $7, approved_hash = NULL, approver_member_id = NULL, approved_at = NULL, approval_invalidated_reason = NULL, updated_at = $7, version = version + 1 WHERE id = $1 AND version = $2", [b.id, b.version, str(after.deductions), str(after.fees), str(after.net), after.hash, at]);
        if (!upd.affectedRows) throw new DomainError("VERSION_CONFLICT", "Đợt chi vừa được người khác cập nhật");
        const apr = await createApproval(q, ctx, { object_type: "payout_batch", object_id: b.id, content_hash: after.hash, revision: b.version + 1, title: `Lệnh chi ${b.code}`, summary: `Gross ${after.gross} đ · khấu trừ ${str(after.deductions)} đ · phí ${str(after.fees)} đ · net ${str(after.net)} đ` });
        await ctx.audit(q, { action: "payout_batch.submitted", object_type: "payout_batch", object_id: b.id, summary: `Gửi duyệt ${b.code}: giữ ${after.reserved} đ (${entries.join(", ") || "đã giữ trước"}), hash ${after.hash.slice(7, 19)}`, before: { state: b.state }, after: { state: "in_review", hash: after.hash, net: str(after.net), profile_versions: after.lines.map((l) => `${l.partner.code}:v${l.profile?.profile_version}`) } });
        await ctx.outbox(q, { aggregate_type: "payout_batch", aggregate_id: b.id, aggregate_version: b.version + 1, type: "PayoutBatchSubmitted", payload: { id: b.id, version: b.version + 1, content_hash: after.hash } });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: await memberIdsWithRole(q, "approver"), category: "payout", kind: "payout_batch.review", title: `${b.code} chờ duyệt theo hash`, link: `/payouts/${b.code}/review`, object_type: "payout_batch", object_id: b.id, actor_member_id: ctx.member.id, at, dedupe_key: `payout_batch.review:${b.id}:${apr.code}` });
        return { approval: apr.code, entries };
      });
      ctx.emit({ to: "tenant", type: "payout.updated", data: { id: b.id } });
      return { status: 200, body: { data: { ...(await batchView(ctx, b.id)), reserve_entries: res.entries, approval_code: res.approval }, meta: ctx.meta({ as_of: ctx.nowIso() }) } };
    }, { required: true })
  );

  // ------------------------------------------------------------ duyệt (AC33: người lập không tự duyệt; AC34: hash cũ → stale)
  app.post("/api/v1/payout-batches/:id/approve", async (req, reply) =>
    withIdempotency(req, reply, "POST /payout-batches/:id/approve", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = zBatchApprove.parse(req.body ?? {});
      const c = await requireBatchVisible(ctx, id);
      const b = c.batch;
      const all = await approvalsOf(ctx, b.id);
      const pending = all.find((a) => a.state === "pending");
      if (b.maker_member_id === ctx.member.id || pending?.maker_member_id === ctx.member.id) {
        await ctx.tx((q) => ctx.audit(q, { action: "approval.self_denied", object_type: "payout_batch", object_id: b.id, summary: `Người lập tự duyệt ${b.code} bị chặn phía máy chủ`, outcome: "denied" }));
        throw new DomainError("SEGREGATION_VIOLATION");
      }
      ctx.require("payout.approve");
      if (!pending) {
        if (all[0]?.state === "stale") throw new DomainError("APPROVAL_STALE", `Phê duyệt cũ của ${b.code} đã hết hiệu lực (${b.approval_invalidated_reason ?? all[0].decision_reason ?? "nội dung đã đổi"}); người lập cần gửi duyệt lại`);
        throw new DomainError("CONFLICT", "Đợt chi chưa có yêu cầu duyệt đang chờ");
      }
      await decideApproval(ctx, pending.id, { decision: body.decision, expected_hash: body.expected_hash, reason: body.reason });
      ctx.emit({ to: "tenant", type: "payout.updated", data: { id: b.id } });
      return { status: 200, body: { data: await batchView(ctx, b.id), meta: ctx.meta({ as_of: ctx.nowIso() }) } };
    }, { required: true })
  );

  // ------------------------------------------------------------ gửi App 05 (mô phỏng): external_ref lưu TRƯỚC khi gọi; ok = Sent, KHÔNG phải Paid
  app.post("/api/v1/payout-batches/:id/dispatch", async (req, reply) =>
    withIdempotency(req, reply, "POST /payout-batches/:id/dispatch", async () => {
      const ctx = req.ctx;
      ctx.require("payout.dispatch");
      const { id } = req.params as { id: string };
      const body = zBatchDispatch.parse(req.body ?? {});
      const c = await requireBatchVisible(ctx, id);
      const b = c.batch;
      if (c.blocking.length) throw new DomainError("PAYOUT_BLOCKED", `Chưa đủ điều kiện gửi chi: ${c.blocking.map((x) => x.label).join("; ")}`, { context: { blocking: c.blocking.map((x) => ({ code: x.code, line_id: x.line_id ?? null })), net_minor: str(c.net) } });
      if (b.maker_member_id === ctx.member.id) throw new DomainError("SEGREGATION_VIOLATION", "Người lập đợt chi không tự gửi chi");
      if (b.state !== "approved") throw new DomainError("CONFLICT", `Chỉ gửi đợt chi đã duyệt (hiện ${labelOf(BATCH_STATE, b.state)})`);
      const flag = (await ctx.q<{ enabled: boolean }>("SELECT enabled FROM service_flags WHERE key = 'payout_dispatch'"))[0];
      if (flag && !flag.enabled) throw new DomainError("CAPABILITY_UNAVAILABLE", "Gửi chi đang tạm dừng theo runbook");
      const apr = (await approvalsOf(ctx, b.id))[0];
      if (!apr || apr.state !== "approved" || apr.content_hash !== b.approved_hash || c.hash !== b.approved_hash) {
        await ctx.tx((q) => invalidateBatches(q, ctx, { batchId: b.id }, "Nội dung đổi sau duyệt (tài khoản, net hoặc dòng chi)"));
        throw new DomainError("APPROVAL_STALE", "Nội dung đợt chi đã đổi sau khi duyệt; cần duyệt lại");
      }
      if (body.expected_hash !== b.approved_hash) throw new DomainError("APPROVAL_STALE", "Bạn đang xem bản khác bản đã duyệt; tải lại");
      const at = ctx.nowIso();
      const prepared = await ctx.tx(async (q) => {
        const upd = await q.query("UPDATE payout_batches SET state = 'sending', dispatched_by = $3, dispatched_at = $4, updated_at = $4, version = version + 1 WHERE id = $1 AND version = $2 AND state = 'approved'", [b.id, b.version, ctx.member.id, at]);
        if (!upd.affectedRows) throw new DomainError("VERSION_CONFLICT", "Đợt chi vừa thay đổi; tải lại");
        assertTransition("batch", "approved", "sending");
        const out: LineRow[] = [];
        for (const l of c.lines) {
          if (l.row.status !== "reserved" || l.row.hold_reason) continue;
          const ref = externalRefFor(b.code, l.partner.code, l.row.id, 1);
          assertTransition("payout_line", "reserved", "unknown");
          await q.query("UPDATE payout_lines SET external_ref = $2, status = 'unknown', attempts = attempts + 1, last_error = 'Đã lưu external_ref, đang chờ phản hồi App 05', updated_at = $3, version = version + 1 WHERE id = $1", [l.row.id, ref, at]);
          const fresh = (await loadLine(q, l.row.id))!;
          await createAttempt(q, ctx.tenant.id, fresh, ref, b.approved_hash!, at);
          await ctx.outbox(q, { aggregate_type: "payout_line", aggregate_id: fresh.id, aggregate_version: fresh.version, type: "PayoutRequested", payload: { id: fresh.id, version: fresh.version, external_ref: ref, gross_minor: fresh.gross_minor, net_minor: fresh.net_minor, currency: fresh.currency } });
          out.push(fresh);
        }
        await ctx.audit(q, { action: "payout_batch.dispatched", object_type: "payout_batch", object_id: b.id, summary: `Gửi ${b.code} sang App 05 (mô phỏng): ${out.map((l) => l.external_ref).join(", ")}`, before: { state: "approved" }, after: { state: "sending", external_refs: out.map((l) => l.external_ref) } });
        return out;
      });
      const results = [];
      for (const line of prepared) {
        const lc = c.lines.find((l) => l.row.id === line.id)!;
        const r = await ctx.tx((q) => sendLine(q, ctx.tenant.id, line, { partner_code: lc.partner.code, profile_fingerprint: lc.profile?.fingerprint ?? null, actorId: ctx.member.id, at }));
        results.push({ line_id: line.id, external_ref: line.external_ref, outcome: r.outcome, status: r.status, error: r.error });
      }
      ctx.emit({ to: "tenant", type: "payout.updated", data: { id: b.id } });
      return { status: 202, body: { data: { ...(await batchView(ctx, b.id)), dispatch_results: results, note: "App 05 tiếp nhận chỉ là Đã gửi; Đã chi chỉ ghi khi có kết quả thành công đã đối chiếu" }, meta: ctx.meta({ as_of: ctx.nowIso() }) } };
    }, { required: true })
  );

  // ------------------------------------------------------------ huỷ trước gửi (Unreserve nguyên tử)
  app.post("/api/v1/payout-batches/:id/cancel", async (req, reply) =>
    withIdempotency(req, reply, "POST /payout-batches/:id/cancel", async () => {
      const ctx = req.ctx;
      ctx.require("payout.prepare");
      const { id } = req.params as { id: string };
      const body = zCancel.parse(req.body ?? {});
      const c = await requireBatchVisible(ctx, id);
      const b = c.batch;
      if (b.historical || !["draft", "ready", "in_review", "approved"].includes(b.state)) throw new DomainError("CONFLICT", "Đợt chi đã gửi hoặc đã đóng không huỷ được");
      if (b.version !== body.expected_version) throw new DomainError("VERSION_CONFLICT", `Đợt chi đã đổi (phiên bản ${b.version})`, { currentVersion: b.version });
      const at = ctx.nowIso();
      await ctx.tx(async (q) => {
        for (const l of await loadLines(q, b.id)) {
          if (l.status === "reserved") await unreserveLine(q, ctx.tenant.id, l, ctx.member.id, at, `Huỷ ${b.code} trước khi gửi`);
          if (l.status === "draft" || l.status === "reserved") {
            assertTransition("payout_line", l.status, "cancelled");
            await q.query("UPDATE payout_lines SET status = 'cancelled', updated_at = $2, version = version + 1 WHERE id = $1", [l.id, at]);
          }
        }
        assertTransition("batch", b.state, "cancelled");
        await q.query("UPDATE payout_batches SET state = 'cancelled', note = $2, updated_at = $3, version = version + 1 WHERE id = $1", [b.id, `Huỷ: ${body.reason}`, at]);
        await q.query("UPDATE approvals SET state = 'withdrawn', decision_reason = $2, version = version + 1 WHERE object_type = 'payout_batch' AND object_id = $1 AND state = 'pending'", [b.id, "Đợt chi đã huỷ"]);
        await ctx.audit(q, { action: "payout_batch.cancelled", object_type: "payout_batch", object_id: b.id, summary: `Huỷ ${b.code}; giải phóng số đã giữ`, reason: body.reason, before: { state: b.state }, after: { state: "cancelled" } });
        await ctx.outbox(q, { aggregate_type: "payout_batch", aggregate_id: b.id, aggregate_version: b.version + 1, type: "PayoutBatchCancelled", payload: { id: b.id, version: b.version + 1 } });
      });
      ctx.emit({ to: "tenant", type: "payout.updated", data: { id: b.id } });
      return { status: 200, body: { data: await batchView(ctx, b.id), meta: ctx.meta({ as_of: ctx.nowIso() }) } };
    }, { required: true })
  );

  // ------------------------------------------------------------ gửi lại CHỈ các dòng thất bại chắc chắn (AC36)
  app.post("/api/v1/payout-batches/:id/retry-failed", async (req, reply) =>
    withIdempotency(req, reply, "POST /payout-batches/:id/retry-failed", async () => {
      const ctx = req.ctx;
      ctx.require("payout.dispatch");
      const { id } = req.params as { id: string };
      const body = zBatchDispatch.parse(req.body ?? {});
      const c = await requireBatchVisible(ctx, id);
      if (c.batch.maker_member_id === ctx.member.id) throw new DomainError("SEGREGATION_VIOLATION", "Người lập đợt chi không tự gửi chi");
      if (body.expected_hash !== c.batch.approved_hash) throw new DomainError("APPROVAL_STALE", "Bạn đang xem bản khác bản đã duyệt; tải lại");
      const failed = c.lines.filter((l) => l.row.status === "failed");
      if (!failed.length) throw new DomainError("CONFLICT", "Không có dòng thất bại chắc chắn để gửi lại");
      const results = [];
      for (const l of failed) results.push(await retryFailedLine(ctx, c, l.row));
      ctx.emit({ to: "tenant", type: "payout.updated", data: { id: c.batch.id } });
      return { status: 202, body: { data: { ...(await batchView(ctx, c.batch.id)), retried: results, skipped: c.lines.filter((l) => l.row.status !== "failed").map((l) => ({ line_id: l.row.id, status: l.row.status })) }, meta: ctx.meta({ as_of: ctx.nowIso() }) } };
    }, { required: true })
  );

  // ------------------------------------------------------------ dòng chi: trạng thái, tra cứu, gửi lại
  app.get("/api/v1/payout-lines/:id/status", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("payout.read");
    const { id } = req.params as { id: string };
    const l = await ctx.tx((q) => loadLine(q, id));
    if (!l || !(await canSeePartner(ctx, l.partner_id))) throw new DomainError("NOT_FOUND");
    return sendOk(reply, lineStatusView(l, ctx.nowIso()), ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/payout-lines/:id/query", async (req, reply) =>
    withIdempotency(req, reply, "POST /payout-lines/:id/query", async () => {
      const ctx = req.ctx;
      ctx.require("payout.dispatch");
      const { id } = req.params as { id: string };
      z.strictObject({}).parse(req.body ?? {});
      const l = await ctx.tx((q) => loadLine(q, id));
      if (!l || !(await canSeePartner(ctx, l.partner_id))) throw new DomainError("NOT_FOUND");
      const r = await ctx.tx((q) => queryLine(q, ctx.tenant.id, l, ctx.member.id, ctx.nowIso(), ctx.traceId));
      await ctx.tx((q) => ctx.audit(q, { action: "payout_line.queried", object_type: "payout_line", object_id: l.id, summary: `Tra cứu App 05 theo ${l.external_ref}: ${r.found ? `có (${r.external_state})` : "chưa nhận"}` }));
      const after = (await ctx.tx((q) => loadLine(q, l.id)))!;
      ctx.emit({ to: "tenant", type: "payout.updated", data: { id: l.batch_id } });
      return { status: 200, body: { data: { ...lineStatusView(after, ctx.nowIso()), lookup: r, last_error: after.last_error }, meta: ctx.meta({ as_of: ctx.nowIso() }) } };
    }, { required: true })
  );

  app.post("/api/v1/payout-lines/:id/retry", async (req, reply) =>
    withIdempotency(req, reply, "POST /payout-lines/:id/retry", async () => {
      const ctx = req.ctx;
      ctx.require("payout.dispatch");
      const { id } = req.params as { id: string };
      const body = zVersioned.parse(req.body ?? {});
      const l = await ctx.tx((q) => loadLine(q, id));
      if (!l || !(await canSeePartner(ctx, l.partner_id))) throw new DomainError("NOT_FOUND");
      if (l.version !== body.expected_version) throw new DomainError("VERSION_CONFLICT", `Dòng chi đã đổi (phiên bản ${l.version})`, { currentVersion: l.version });
      if (l.status === "succeeded") throw new DomainError("CONFLICT", "Dòng đã chi thành công đã đối chiếu; không gửi lại (chống chi trùng)");
      if (!["unknown", "failed"].includes(l.status)) throw new DomainError("CONFLICT", `Dòng ở trạng thái ${labelOf(PAYOUT_LINE_STATE, l.status)}: chờ kết quả hoặc tra cứu, không gửi lại`);
      const c = await requireBatchVisible(ctx, l.batch_id);
      if (c.batch.maker_member_id === ctx.member.id) throw new DomainError("SEGREGATION_VIOLATION", "Người lập đợt chi không tự gửi chi");
      let result: Record<string, unknown>;
      if (l.status === "failed") {
        result = { action: "new_attempt_after_confirmed_failure", ...(await retryFailedLine(ctx, c, l)) };
      } else {
        // Unknown: BẮT BUỘC tra cứu theo external_ref trước; App 05 đã có → đối chiếu, KHÔNG tạo lệnh mới (AC35)
        const lc = c.lines.find((x) => x.row.id === l.id)!;
        result = await ctx.tx(async (q) => {
          const qr = await queryLine(q, ctx.tenant.id, l, ctx.member.id, ctx.nowIso(), ctx.traceId);
          if (qr.found) return { action: "reconciled_without_resend", lookup: qr };
          const fresh = (await loadLine(q, l.id))!;
          const s = await sendLine(q, ctx.tenant.id, fresh, { partner_code: lc.partner.code, profile_fingerprint: lc.profile?.fingerprint ?? null, actorId: ctx.member.id, at: ctx.nowIso() });
          return { action: "resent_same_external_ref", lookup: qr, outcome: s.outcome, status: s.status };
        });
        await ctx.tx((q) => ctx.audit(q, { action: "payout_line.retry_unknown", object_type: "payout_line", object_id: l.id, summary: `Xử lý dòng chưa rõ ${l.external_ref}: ${String(result.action)}` }));
      }
      const after = (await ctx.tx((q) => loadLine(q, l.id)))!;
      ctx.emit({ to: "tenant", type: "payout.updated", data: { id: l.batch_id } });
      return { status: 200, body: { data: { ...lineStatusView(after, ctx.nowIso()), result }, meta: ctx.meta({ as_of: ctx.nowIso() }) } };
    }, { required: true })
  );

  // ------------------------------------------------------------ M26 theo dõi kết quả chi trả
  app.get("/api/v1/payout-tracking", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("payout.read");
    const f = await partnerFilter(ctx, "pa.partner_id");
    const attempts = await ctx.q<Record<string, any>>(`SELECT pa.code, pa.payout_line_id, pa.external_ref, pa.provider_ref, pa.status, pa.gross_minor::text gross_minor, pa.deductions_minor::text deductions_minor, pa.fees_minor::text fees_minor, pa.net_minor::text net_minor, pa.currency, pa.source_version, pa.note, pa.created_at, pa.result_at, p.code partner_code, p.name partner_name, b.code batch_code FROM payment_attempts pa JOIN partners p ON p.id = pa.partner_id LEFT JOIN payout_lines l ON l.id = pa.payout_line_id LEFT JOIN payout_batches b ON b.id = l.batch_id WHERE ${f.sql} ORDER BY pa.created_at DESC, pa.code DESC`, f.params);
    const fl = await partnerFilter(ctx, "l.partner_id");
    const lines = await ctx.q<Record<string, any>>(`SELECT l.id, l.status, l.external_ref, l.gross_minor::text gross_minor, l.net_minor::text net_minor, l.attempts, l.source_version, l.last_error, l.version, l.updated_at, p.code partner_code, b.code batch_code, b.state batch_state FROM payout_lines l JOIN partners p ON p.id = l.partner_id JOIN payout_batches b ON b.id = l.batch_id WHERE l.status IN ('sent','processing','unknown','failed') AND ${fl.sql} ORDER BY l.updated_at DESC`, fl.params);
    const pending = await ctx.q<Record<string, any>>("SELECT b.id, b.code, b.state, b.gross_minor::text gross_minor, b.net_minor::text net_minor, (SELECT array_agg(DISTINCT p.code ORDER BY p.code) FROM payout_lines l JOIN partners p ON p.id = l.partner_id WHERE l.batch_id = b.id) partners FROM payout_batches b WHERE b.historical = false AND b.state IN ('draft','ready','in_review','approved') ORDER BY b.code");
    const integ = (await ctx.q<{ status: string; sandbox_enabled: boolean; last_success_at: string | null }>("SELECT status, sandbox_enabled, last_success_at FROM integrations WHERE kind = 'app05'"))[0] ?? null;
    const verified = attempts.filter((a) => a.status === "succeeded" || a.status === "demo_confirmed");
    const sum = (rows: Record<string, any>[], k: string) => rows.reduce((s, r) => s + BigInt(r[k] ?? 0), 0n).toString();
    return sendOk(
      reply,
      {
        metrics: {
          paid_verified_gross_minor: sum(verified, "gross_minor"),
          paid_verified_net_minor: sum(verified, "net_minor"),
          paid_verified_partners: [...new Set(verified.map((a) => a.partner_code))],
          pending_batches: pending.map((b) => ({ ...b, state_label: labelOf(BATCH_STATE, b.state) })),
          sending_count: lines.filter((l) => l.status === "sent" || l.status === "processing").length,
          unknown_count: lines.filter((l) => l.status === "unknown").length,
          failed_count: lines.filter((l) => l.status === "failed").length
        },
        attempts: attempts.map((a) => ({ ...a, created_at: iso(a.created_at), result_at: iso(a.result_at), status_label: a.status === "demo_confirmed" ? "Đã xác minh mẫu" : labelOf(PAYOUT_LINE_STATE, a.status) })),
        lines: lines.map((l) => ({ ...l, updated_at: iso(l.updated_at), status_label: labelOf(PAYOUT_LINE_STATE, l.status) })),
        integration: integ ? { status: integ.status, sandbox: integ.sandbox_enabled, last_success_at: iso(integ.last_success_at) } : null,
        can: { query: gate(ctx.has("payout.dispatch"), "Cần quyền gửi chi để tra cứu App 05"), retry: gate(ctx.has("payout.dispatch"), "Cần quyền gửi chi"), simulate: gate(ctx.config.appMode === "demo" && (ctx.has("admin.integrations") || ctx.has("payout.dispatch")), "Chỉ có ở chế độ demo cho người vận hành kết nối/tài chính") }
      },
      ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete", warnings: integ?.status !== "connected" ? ["App 05: Chưa kết nối thật, đang dùng adapter mô phỏng"] : [] })
    );
  });

  // ------------------------------------------------------------ mô phỏng App 05 trả kết quả (demo): gửi callback CÓ CHỮ KÝ qua webhook thật
  app.post("/api/v1/sandbox/app05/payout-result", async (req, reply) =>
    withIdempotency(req, reply, "POST /sandbox/app05/payout-result", async () => {
      const ctx = req.ctx;
      if (ctx.config.appMode !== "demo") throw new DomainError("CAPABILITY_UNAVAILABLE", "Mô phỏng App 05 chỉ có ở chế độ demo");
      ctx.requireAny("admin.integrations", "payout.dispatch");
      const body = zSandboxResult.parse(req.body ?? {});
      const l = await ctx.tx((q) => loadLine(q, body.external_ref));
      if (!l || l.external_ref !== body.external_ref) throw new DomainError("NOT_FOUND", "Không có lệnh chi với external_ref này");
      const rec = (await ctx.q<{ state: string; payload: Record<string, any> }>("SELECT state, payload FROM sandbox_external WHERE connector = 'app05' AND request_key = $1", [body.external_ref]))[0];
      if (!rec) throw new DomainError("CONFLICT", "App 05 (mô phỏng) chưa nhận yêu cầu này; không có kết quả để trả");
      const sv = Math.max(Number(rec.payload?.source_version ?? 1), l.source_version) + 1;
      const result = { gross_minor: l.gross_minor, deductions_minor: l.deductions_minor, fees_minor: l.fees_minor, net_minor: l.net_minor, source_version: sv, provider_ref: `APP05-${body.external_ref}` };
      await ctx.tx(async (q) => {
        await setExternalState(q, "app05", body.external_ref, body.status, result, ctx.nowIso());
        await ctx.audit(q, { action: "sandbox.app05_payout_result", object_type: "payout_line", object_id: l.id, summary: `Mô phỏng App 05: ${body.external_ref} → ${body.status} v${sv}` });
      });
      const acct = (await deps.db.system.query<{ merchant_account: string }>("SELECT merchant_account FROM provider_accounts WHERE provider = 'app05' AND tenant_id = $1 AND status = 'active' LIMIT 1", [ctx.tenant.id])).rows[0];
      if (!acct) throw new DomainError("CAPABILITY_UNAVAILABLE", "Chưa ánh xạ tài khoản App 05 cho doanh nghiệp");
      const ev = { id: `evt_sbx_${newId("p")}`, type: "PayoutStatusChanged", created: Math.floor(ctx.now().getTime() / 1000), merchant_account: acct.merchant_account, data: { external_ref: body.external_ref, status: body.status, reason: body.reason ?? null, ...result } };
      const raw = JSON.stringify(ev);
      const r = await app.inject({ method: "POST", url: "/api/v1/webhooks/app05", payload: raw, headers: { "content-type": "application/json", "x-taki-signature": signWebhook(deps.config.webhookSecrets.app05, raw, Math.floor(ctx.now().getTime() / 1000)) } });
      return { status: 202, body: { data: { external_ref: body.external_ref, status: body.status, source_version: sv, webhook_status: r.statusCode, webhook: r.json()?.data ?? null, note: "Callback có chữ ký đã vào inbox webhook; xử lý nền, chỉ Succeeded đã đối chiếu mới ghi Đã chi" }, meta: ctx.meta() } };
    }, { required: true })
  );

  void auditDenied;
}
