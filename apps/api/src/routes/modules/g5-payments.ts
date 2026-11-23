/**
 * S29 Chi trả và đối soát ngân hàng (chế độ tệp, không có kết nối chuyển tiền trực tiếp).
 * - Lô chi chỉ tạo từ bảng lương đã khoá + obligation_ids; số tiền và token người nhận lấy từ bản đã duyệt.
 * - Xuất tệp (step-up): CSV schema chung, checksum, tổng dòng/tổng tiền, người xuất, hạn tải ngắn (files + signed_urls),
 *   ô CSV chống formula injection (T112). Xuất tệp → exported, KHÔNG báo đã chi (T073).
 * - Người nhận đổi sau duyệt → khoá xuất dòng đó, tệp cũ superseded, cần approval mới payment_retry (P06, T067).
 * - Nhập sao kê: bank_observations append-only; auto-match chính xác ref + số tiền + token + loại tiền (T078, T079);
 *   settle một lần (T077); acknowledged chưa giảm outstanding (T074).
 * - Unknown chỉ đối soát, không chi lại (PAYMENT_UNKNOWN, T075); failed đã xác nhận → attempt mới có liên kết (T080).
 * - Tóm tắt lô theo nghĩa vụ bằng summarizeBatch; không đánh dấu cả lô settled khi còn dòng chưa xong (T076, T081).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { D, INSTRUCTION_TRANSITIONS, canRetry, csvCell, detectPromptInjection, dstr, dsum, matchObservation, newId, proposalHash, settlementDecision, summarizeBatch, beneficiaryHash, totalsHash, type InstructionState } from "@taki/domain";
import { sha256 } from "@taki/domain/hash";
import type { Queryable } from "@taki/db";
import type { Ctx } from "../../context";
import { iso, money, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion } from "../../lib/scope";
import { createApproval, decideApproval, loadApproval, registerApprovalHandler } from "../../lib/approvals";
import type { ServerDeps } from "../../server";
import {
  type BenRow, type InstrRow, type Q, type RunRow, UNRESOLVED_STATES, addMinutesIso, approvedBeneficiary, beneficiaryChangeOf, checkRunApproval, csvRecords, currentBeneficiary,
  isIntString, latestApproval, latestByObligation, loadApprovalsFor, loadBeneficiaries, loadInstructions, loadRun, maskName, nameOf, pathTo, pendingBeneficiary, userNames, viaCtx, viaTx
} from "./g5-lib";

const READ_PERMS = ["payroll.read", "treasury.reconcile", "payroll.export"] as const;
const FILE_TTL_MIN = 24 * 60;
const LINK_TTL_MIN = 10;
const EXPORT_COLUMNS = ["line_no", "payment_ref", "employee_code", "beneficiary_token", "bank_code", "account_last4", "holder_name", "amount", "currency", "value_date", "description"];

const zCreateBatch = z.strictObject({ locked_run_id: z.string().min(1).max(120), obligation_ids: z.array(z.string().min(1).max(160)).min(1).max(2000), title: z.string().trim().min(3).max(200).optional() });
const zExport = z.strictObject({ expected_version: z.number().int().min(1), reason: z.string().trim().max(500).optional() });
const zImport = z.strictObject({ file_name: z.string().trim().min(1).max(200), csv: z.string().min(1).max(500_000), mode: z.enum(["preview", "commit"]) });
const zReconcile = z.strictObject({
  expected_version: z.number().int().min(1),
  decision: z.enum(["settled", "failed", "still_unknown", "needs_review"]),
  bank_observation_ids: z.array(z.string().min(1).max(160)).max(20).default([]),
  reason: z.string().trim().min(5).max(1000),
  evidence: z.string().trim().max(2000).optional()
});
const zRetry = z.strictObject({ expected_version: z.number().int().min(1), reason: z.string().trim().min(5).max(1000) });
const zDecide = z.strictObject({ decision: z.enum(["approved", "rejected"]), reason: z.string().trim().max(1000).optional(), expected_subject_hash: z.string().min(8).max(200) });

function refFor(runId: string, code: string, attempt: number): string {
  return `PAY-${runId.replace(/^run_/, "").replace(/_/g, "")}-${code}${attempt > 1 ? `-A${attempt}` : ""}`;
}

function retrySubject(i: { obligation_id: string; amount: string; beneficiary_version_id: string; beneficiary_token: string; attempt_no: number; previous_instruction_id: string | null }): string {
  return proposalHash({ obligation: i.obligation_id, amount: i.amount, beneficiary_version_id: i.beneficiary_version_id, token: i.beneficiary_token, attempt: i.attempt_no, previous: i.previous_instruction_id });
}

interface BatchRow {
  id: string;
  legal_entity_id: string;
  run_id: string;
  title: string;
  bank_schema: string;
  file_id: string | null;
  checksum: string | null;
  line_count: number;
  total_amount: string;
  status: string;
  beneficiary_hash: string;
  approval_id: string | null;
  exported_by: string | null;
  exported_at: string | null;
  file_expires_at: string | null;
  created_by: string;
  created_at: string;
  version: number;
  kind: string;
}

async function loadBatch(q: Q, entityId: string, id: string): Promise<BatchRow | null> {
  const r = (await q("SELECT id, legal_entity_id, run_id, title, bank_schema, file_id, checksum, line_count, total_amount, status, beneficiary_hash, approval_id, exported_by, exported_at, file_expires_at, created_by, created_at, version, kind FROM payment_batches WHERE id = $1 AND legal_entity_id = $2", [id, entityId]))[0];
  return r ? { ...r, total_amount: money(r.total_amount)!, exported_at: iso(r.exported_at), file_expires_at: iso(r.file_expires_at), created_at: iso(r.created_at)!, version: Number(r.version), line_count: Number(r.line_count) } : null;
}

/** Tóm tắt theo nghĩa vụ của lô: attempt mới nhất trên mọi lô (lần chi lại nằm ở lô khác vẫn được tính một lần). */
function summaryFor(batchInstr: InstrRow[], all: InstrRow[]) {
  const obligations = new Set(batchInstr.map((i) => i.obligation_id));
  return summarizeBatch(all.filter((i) => obligations.has(i.obligation_id)));
}

/** Cập nhật trạng thái lô sau đối soát: tất cả nghĩa vụ settled → settled; có một phần → partially_settled. */
async function refreshBatchStatuses(q: Queryable, batchIds: string[], now: string) {
  for (const b of [...new Set(batchIds)]) {
    const rows = (await q.query<{ obligation_id: string; attempt_no: number; state: string; status: string }>(
      `SELECT pi.obligation_id, pi.attempt_no, pi.state, pb.status FROM payment_instructions pi JOIN payment_batches pb ON pb.id = $1
        WHERE pi.obligation_id IN (SELECT obligation_id FROM payment_instructions WHERE batch_id = $1)`, [b])).rows;
    if (!rows.length) continue;
    const latest = new Map<string, { attempt_no: number; state: string }>();
    for (const r of rows) {
      if (r.state === "superseded" || r.state === "cancelled") continue;
      const c = latest.get(r.obligation_id);
      if (!c || Number(r.attempt_no) > c.attempt_no) latest.set(r.obligation_id, { attempt_no: Number(r.attempt_no), state: r.state });
    }
    const states = [...latest.values()].map((x) => x.state);
    const cur = rows[0].status;
    if (cur === "prepared" || cur === "cancelled" || cur === "superseded") continue;
    const next = states.length && states.every((s) => s === "settled") ? "settled" : states.some((s) => s === "settled") ? "partially_settled" : cur;
    if (next !== cur) await q.query("UPDATE payment_batches SET status = $2, version = version + 1 WHERE id = $1", [b, next]);
  }
  void now;
}

async function settleObligation(q: Queryable, obligationId: string) {
  await q.query("UPDATE payment_obligations SET status = 'settled' WHERE id = $1 AND status = 'open'", [obligationId]);
}

/** Kiểm tra phê duyệt cho phép xuất tệp của lô (regular: duyệt cuối của run; retry: payment_retry). */
async function exportApprovalCheck(ctx: Ctx, Q: Q, batch: BatchRow, run: RunRow, lines: InstrRow[], bens: BenRow[]): Promise<{ ok: boolean; code?: "APPROVAL_STALE" | "CONFLICT"; reason: string | null }> {
  const now = ctx.nowIso();
  if (batch.kind === "retry") {
    if (!batch.approval_id) return { ok: false, code: "APPROVAL_STALE", reason: "Lần chi mới chưa có phê duyệt" };
    const a = (await loadApprovalsFor(Q, "payment_instruction", lines.map((l) => l.id))).find((x) => x.id === batch.approval_id);
    if (!a) return { ok: false, code: "APPROVAL_STALE", reason: "Không tìm thấy phê duyệt lần chi mới" };
    if (a.state === "pending") return { ok: false, code: "CONFLICT", reason: "Lần chi mới đang chờ người duyệt cuối phê duyệt" };
    if (a.state !== "approved" || a.decision !== "approved") return { ok: false, code: "APPROVAL_STALE", reason: `Phê duyệt lần chi mới ở trạng thái ${a.state}` };
    if (a.expires_at && a.expires_at <= now) return { ok: false, code: "APPROVAL_STALE", reason: "Phê duyệt lần chi mới đã hết hạn; cần duyệt lại" };
    const l = lines[0];
    const cur = l ? currentBeneficiary(bens, l.employment_id, ctx.today()) : null;
    if (l && (!cur || retrySubject({ ...l, beneficiary_version_id: cur.id, beneficiary_token: cur.account_token }) !== a.subject_hash)) return { ok: false, code: "APPROVAL_STALE", reason: "Tài khoản nhận hoặc số tiền đã đổi sau khi duyệt lần chi mới" };
    return { ok: true, reason: null };
  }
  if (run.status !== "locked") return { ok: false, code: "CONFLICT", reason: "Bảng lương chưa khoá" };
  const approvals = await loadApprovalsFor(Q, "payroll_run", [run.id]);
  const a = latestApproval(approvals, "payroll_approve", ["approved", "expired", "invalidated"]);
  const c = checkRunApproval(a, run, now, false);
  if (!c.valid) return { ok: false, code: "APPROVAL_STALE", reason: `${c.message}. Không xuất tệp bằng phê duyệt không còn hiệu lực.` };
  return { ok: true, reason: null };
}

function lineActions(ctx: Ctx, i: InstrRow, newer: InstrRow | null, bens: BenRow[]) {
  let retry: { ok: boolean; reason: string | null };
  if (!ctx.has("payroll.export")) retry = { ok: false, reason: "Bạn không có quyền tạo lần chi mới" };
  else if (newer) retry = { ok: false, reason: `Đã có lần chi mới (lần ${newer.attempt_no}, ${newer.state})` };
  else if (i.state === "failed" || i.state === "superseded") {
    const pend = pendingBeneficiary(bens, i.employment_id);
    retry = pend ? { ok: false, reason: "Tài khoản nhận mới đang chờ xác minh độc lập (P06); chưa thể chi lại" } : !currentBeneficiary(bens, i.employment_id, ctx.today()) ? { ok: false, reason: "Không có tài khoản nhận đang hiệu lực" } : { ok: true, reason: null };
  } else retry = canRetry(i);
  let reconcile: { ok: boolean; reason: string | null };
  if (!ctx.has("treasury.reconcile")) reconcile = { ok: false, reason: "Bạn không có quyền đối soát" };
  else if (["settled", "failed", "superseded", "cancelled"].includes(i.state)) reconcile = { ok: false, reason: "Dòng đã có kết quả cuối" };
  else if (i.state === "prepared") reconcile = { ok: false, reason: "Dòng chưa xuất tệp; chưa có gì để đối soát" };
  else reconcile = { ok: true, reason: null };
  return { retry, reconcile };
}

/** Handler phê duyệt lần chi mới (dòng thất bại đã xác nhận hoặc người nhận đổi sau duyệt). */
registerApprovalHandler("payment_retry", {
  permission: "payroll.approve",
  async currentHash(ctx, q, a) {
    const i = (await q.query("SELECT obligation_id, amount, beneficiary_version_id, beneficiary_token, attempt_no, previous_instruction_id, employment_id, state FROM payment_instructions WHERE id = $1", [a.subject_id])).rows[0] as Record<string, unknown> | undefined;
    if (!i) return null;
    const bens = await loadBeneficiaries(viaTx(q), [String(i.employment_id)]);
    const cur = currentBeneficiary(bens, String(i.employment_id), ctx.today());
    return retrySubject({ obligation_id: String(i.obligation_id), amount: money(i.amount)!, beneficiary_version_id: cur?.id ?? "none", beneficiary_token: cur?.account_token ?? "none", attempt_no: Number(i.attempt_no), previous_instruction_id: (i.previous_instruction_id as string | null) ?? null });
  },
  async validate(ctx, q, a) {
    ctx.requireStepUp();
    const i = (await q.query<{ state: string }>("SELECT state FROM payment_instructions WHERE id = $1", [a.subject_id])).rows[0];
    if (!i) throw new DomainError("NOT_FOUND");
    if (i.state !== "prepared") throw new DomainError("CONFLICT", `Lần chi mới đang ở trạng thái ${i.state}`);
  },
  async apply(ctx, q, a, d) {
    const i = (await q.query<{ batch_id: string }>("SELECT batch_id FROM payment_instructions WHERE id = $1", [a.subject_id])).rows[0];
    if (d.decision === "approved") {
      await q.query("UPDATE payment_instructions SET blocked_reason = NULL, updated_at = $2, version = version + 1 WHERE id = $1", [a.subject_id, ctx.nowIso()]);
      await ctx.outbox(q, { aggregate_type: "payment_instruction", aggregate_id: a.subject_id, type: "PaymentRetryApproved", payload: { instruction_id: a.subject_id, approval_id: a.id } });
      return { instruction_state: "prepared", export_allowed: true };
    }
    await q.query("UPDATE payment_instructions SET state = 'cancelled', blocked_reason = 'Lần chi mới bị từ chối', updated_at = $2, version = version + 1 WHERE id = $1 AND state = 'prepared'", [a.subject_id, ctx.nowIso()]);
    await q.query("UPDATE payment_batches SET status = 'cancelled', version = version + 1 WHERE id = $1 AND status = 'prepared'", [i.batch_id]);
    return { instruction_state: "cancelled" };
  }
});

type ObsInput = { row_no: number; external_ref: string; payment_ref: string; amount: string; currency: string; beneficiary_token: string | null; beneficiary_name: string | null; status: "settled" | "failed" | "acknowledged" | "pending"; observed_at: string };
type RowPlan = { row_no: number; external_ref: string | null; payment_ref: string | null; instruction_id: string | null; match_kind: "exact" | "needs_review" | "no_match" | "duplicate" | "invalid"; outcome: string; reasons: string[]; target?: InstructionState | null; obs?: ObsInput };

const OUTCOME_LABEL: Record<string, string> = {
  settle: "Ghi nhận đã chi (khớp chính xác)", fail: "Ghi nhận thất bại (khớp chính xác)", acknowledge: "Ngân hàng đã nhận, chưa chi (không giảm số còn phải chi)",
  already_settled: "Đã ghi nhận đã chi trước đó; bỏ qua bản lặp", no_change: "Không đổi trạng thái", review: "Cần người đối soát xem", duplicate: "Quan sát đã nhận trước đó; bỏ qua", invalid: "Dòng không hợp lệ", unmatched: "Không khớp lệnh chi nào"
};

export async function registerPaymentRoutes(app: FastifyInstance, _deps: ServerDeps) {
  /** Danh sách lô chi + tóm tắt theo nghĩa vụ + kỳ khoá còn nghĩa vụ chưa có lệnh chi + trạng thái kết nối ngân hàng. */
  app.get("/api/v1/payment-batches", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny(...READ_PERMS);
    const e = ctx.requireEntity();
    const Q = viaCtx(ctx);
    const batches = await ctx.q("SELECT b.id, b.run_id, b.title, b.status, b.kind, b.line_count, b.total_amount, b.exported_at, b.created_at, b.version, r.title AS run_title, r.period FROM payment_batches b JOIN payroll_runs r ON r.id = b.run_id WHERE b.legal_entity_id = $1 ORDER BY b.created_at DESC", [e.id]);
    const all = await loadInstructions(Q, e.id, "true", []);
    const canComp = ctx.canSeeField("comp");
    const list = batches.map((b) => {
      const mine = all.filter((i) => i.batch_id === b.id);
      const s = summaryFor(mine, all);
      return { id: b.id, run_id: b.run_id, run_title: b.run_title, period: b.period, title: b.title, status: b.status, kind: b.kind, line_count: Number(b.line_count), total_amount: canComp ? money(b.total_amount) : null, exported_at: iso(b.exported_at), created_at: iso(b.created_at), version: Number(b.version), summary: canComp ? s : { ...s, total_amount: null, settled_amount: null, outstanding_amount: null, by_state: Object.fromEntries(Object.entries(s.by_state).map(([k, v]) => [k, { count: v.count, amount: null }])) }, unresolved: mine.filter((i) => (UNRESOLVED_STATES as readonly string[]).includes(i.state)).length };
    });
    const open = await ctx.q(
      `SELECT o.run_id, r.title, r.period, count(*)::int AS n, sum(o.amount)::text AS total, array_agg(o.id ORDER BY o.id) AS ids
         FROM payment_obligations o JOIN payroll_runs r ON r.id = o.run_id
        WHERE r.legal_entity_id = $1 AND r.status = 'locked' AND o.status = 'open' AND NOT EXISTS (SELECT 1 FROM payment_instructions pi WHERE pi.obligation_id = o.id)
        GROUP BY o.run_id, r.title, r.period ORDER BY r.period DESC`, [e.id]);
    const eligible = [];
    for (const o of open) {
      const run = (await loadRun(Q, e.id, o.run_id))!;
      const approvals = await loadApprovalsFor(Q, "payroll_run", [run.id]);
      const c = checkRunApproval(latestApproval(approvals, "payroll_approve", ["approved", "expired", "invalidated"]), run, ctx.nowIso(), false);
      eligible.push({ run_id: o.run_id, title: o.title, period: o.period, obligation_count: Number(o.n), total: canComp ? money(o.total) : null, obligation_ids: o.ids as string[], approval_valid: c.valid, approval_reason: c.valid ? null : c.message });
    }
    const connectors = await ctx.q("SELECT id, kind, name, mode, verified, status, capability FROM connectors WHERE legal_entity_id = $1 AND kind IN ('bank_file','bank_api') ORDER BY kind", [e.id]);
    const direct = connectors.some((c) => c.kind === "bank_api" && c.verified && (c.capability as Record<string, unknown>)?.submit === true);
    return sendOk(reply, { batches: list, eligible_runs: eligible, connectors: connectors.map((c) => ({ id: c.id, kind: c.kind, name: c.name, mode: c.mode, verified: c.verified, status: c.status })), mode: direct ? "api" : "file", direct_transfer: direct }, ctx.meta({ as_of: ctx.nowIso(), redacted_fields: canComp ? [] : ["amount"] }));
  });

  /** Chi tiết lô: từng dòng (attempt, trạng thái, hành động được phép + lý do), tóm tắt theo nghĩa vụ, tệp xuất, sao kê, tiến trình. */
  app.get("/api/v1/payment-batches/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny(...READ_PERMS);
    const e = ctx.requireEntity();
    const { id } = req.params as { id: string };
    const Q = viaCtx(ctx);
    const batch = await loadBatch(Q, e.id, id);
    if (!batch) throw new DomainError("NOT_FOUND");
    const run = (await loadRun(Q, e.id, batch.run_id))!;
    const lines = await loadInstructions(Q, e.id, "pi.batch_id = $2", [id]);
    const obligationIds = [...new Set(lines.map((l) => l.obligation_id))];
    const related = await loadInstructions(Q, e.id, "pi.obligation_id = ANY($2)", [obligationIds]);
    const summary = summaryFor(lines, related);
    const empIds = [...new Set(lines.map((l) => l.employment_id))];
    const emps = await ctx.q<{ id: string; employee_code: string; full_name: string }>("SELECT em.id, em.employee_code, p.full_name FROM employments em JOIN persons p ON p.id = em.person_id WHERE em.id = ANY($1)", [empIds]);
    const bens = await loadBeneficiaries(Q, empIds);
    const recs = lines.length ? await ctx.q("SELECT id, instruction_id, observation_id, decision, method, reason, evidence, decided_by, created_at FROM reconciliations WHERE instruction_id = ANY($1) ORDER BY created_at", [lines.map((l) => l.id)]) : [];
    const obs = lines.length ? await ctx.q("SELECT o.id, o.import_id, o.external_ref, o.payment_ref, o.amount, o.currency, o.beneficiary_token, o.beneficiary_name_masked, o.observed_state, o.observed_at, (SELECT r.instruction_id FROM reconciliations r WHERE r.observation_id = o.id LIMIT 1) AS used_by FROM bank_observations o WHERE o.payment_ref = ANY($1) ORDER BY o.observed_at", [lines.map((l) => l.payment_ref)]) : [];
    const reviewRows = lines.length ? await ctx.q("SELECT instruction_id, observation_id, reasons, created_at FROM payment_import_rows WHERE instruction_id = ANY($1) AND match_kind = 'needs_review' ORDER BY created_at", [lines.map((l) => l.id)]) : [];
    const exportsRows = await ctx.q("SELECT id, seq, status, checksum, line_count, total_amount, exported_by, exported_at, expires_at, downloaded_at, download_count, superseded_reason FROM payment_exports WHERE batch_id = $1 ORDER BY seq", [id]);
    const importIds = [...new Set(obs.map((o) => o.import_id).filter(Boolean))];
    const imports = importIds.length ? await ctx.q("SELECT id, file_name, status, total_rows, ok_rows, error_rows, created_by, created_at, committed_at FROM import_batches WHERE id = ANY($1) ORDER BY created_at", [importIds]) : [];
    const retryApprovals = await loadApprovalsFor(Q, "payment_instruction", lines.map((l) => l.id));
    const names = await userNames(ctx, [batch.created_by, batch.exported_by, ...exportsRows.map((x) => x.exported_by), ...recs.map((r) => r.decided_by), ...lines.map((l) => l.review_owner), ...imports.map((i) => i.created_by)]);
    const canComp = ctx.canSeeField("comp");
    const canBank = ctx.canSeeField("bank");
    const redacted = new Set<string>();
    if (!canComp) redacted.add("amount");
    if (!canBank) redacted.add("beneficiary");
    const latestOf = latestByObligation(related);
    const rows = lines.map((l, idx) => {
      const emp = emps.find((x) => x.id === l.employment_id);
      const ben = bens.find((b) => b.id === l.beneficiary_version_id);
      const latest = latestOf.get(l.obligation_id) ?? null;
      const newer = latest && latest.id !== l.id && latest.attempt_no > l.attempt_no ? latest : null;
      const change = ["prepared", "exported", "failed", "superseded"].includes(l.state) ? beneficiaryChangeOf(bens, l.employment_id, l.beneficiary_version_id, l.created_at, ctx.today()) : null;
      const actions = lineActions(ctx, l, newer, bens);
      const appr = retryApprovals.find((a) => a.subject_id === l.id) ?? null;
      return {
        line_no: idx + 1,
        id: l.id,
        obligation_id: l.obligation_id,
        attempt_no: l.attempt_no,
        previous_instruction_id: l.previous_instruction_id,
        employment_id: l.employment_id,
        employee_code: emp?.employee_code ?? null,
        full_name: emp ? maskName(emp.full_name) : null,
        amount: canComp ? l.amount : null,
        currency: l.currency,
        payment_ref: l.payment_ref,
        beneficiary: canBank ? { version_id: l.beneficiary_version_id, token: l.beneficiary_token, bank_name: ben?.bank_name ?? null, account_masked: ben ? `**** ${ben.account_last4}` : null } : null,
        state: l.state,
        failure_reason: l.failure_reason,
        settled_at: l.settled_at,
        version: l.version,
        review_owner: nameOf(names, l.review_owner),
        review_due_at: l.review_due_at,
        blocked_reason: l.blocked_reason,
        retry_approval: appr ? { id: appr.id, state: appr.state, subject_hash: appr.subject_hash, expires_at: appr.expires_at, requested_by: appr.requested_by } : null,
        newer_attempt: newer ? { id: newer.id, attempt_no: newer.attempt_no, state: newer.state, batch_id: newer.batch_id } : null,
        is_latest: !newer,
        beneficiary_change: change ? { reason: change.reason, pending: Boolean(change.pending_version_id) } : null,
        actions,
        reconciliations: recs.filter((r) => r.instruction_id === l.id).map((r) => ({ id: r.id, decision: r.decision, method: r.method, reason: r.reason, evidence: r.evidence, observation_id: r.observation_id, decided_by: nameOf(names, r.decided_by), created_at: iso(r.created_at) })),
        observations: obs.filter((o) => o.payment_ref === l.payment_ref).map((o) => ({ id: o.id, external_ref: o.external_ref, amount: canComp ? money(o.amount) : null, currency: o.currency, observed_state: o.observed_state, observed_at: iso(o.observed_at), name_masked: o.beneficiary_name_masked, used_by: o.used_by, token_matches: o.beneficiary_token ? o.beneficiary_token === l.beneficiary_token : null })),
        review_items: reviewRows.filter((r) => r.instruction_id === l.id).map((r) => ({ observation_id: r.observation_id, reasons: r.reasons, created_at: iso(r.created_at) }))
      };
    });
    const check = await exportApprovalCheck(ctx, Q, batch, run, lines, bens);
    const exportReason = !ctx.has("payroll.export") ? "Bạn không có quyền xuất tệp ngân hàng" : batch.status !== "prepared" ? "Lô đã xuất hoặc đã đóng; tệp đã xuất không xuất lại. Đối soát trước thao tác tiếp" : !check.ok ? check.reason : null;
    const timeline = [
      { at: batch.created_at, title: "Đã tạo lô chi trả", actor: nameOf(names, batch.created_by), tone: "success" },
      ...exportsRows.map((x) => ({ at: iso(x.exported_at), title: `Đã xuất tệp ngân hàng (lần ${x.seq})`, actor: nameOf(names, x.exported_by), detail: `${x.line_count} dòng · checksum ${String(x.checksum).slice(0, 22)}…${x.status === "superseded" ? ` · ĐÃ BỊ THAY THẾ: ${x.superseded_reason ?? ""}` : ""}`, tone: x.status === "superseded" ? "warning" : "success" })),
      ...imports.map((i) => ({ at: iso(i.committed_at ?? i.created_at), title: "Đã nhập sao kê", actor: nameOf(names, i.created_by), detail: `Tệp ${i.file_name} · ${i.ok_rows}/${i.total_rows} dòng hợp lệ`, tone: "success" })),
      ...(summary.by_state.unknown || summary.by_state.reconciling || summary.by_state.needs_review ? [{ at: ctx.nowIso(), title: `Cần đối soát ${(summary.by_state.unknown?.count ?? 0) + (summary.by_state.reconciling?.count ?? 0) + (summary.by_state.needs_review?.count ?? 0)} giao dịch chưa rõ`, actor: null, detail: "Không chi lại cho tới khi đối soát xong (P07)", tone: "warning" }] : [])
    ].sort((a, b) => String(a.at).localeCompare(String(b.at)));
    return sendOk(reply, {
      batch: { id: batch.id, title: batch.title, kind: batch.kind, status: batch.status, run_id: run.id, run_title: run.title, period: run.period, run_hash: run.run_hash, bank_schema: batch.bank_schema, line_count: batch.line_count, total_amount: canComp ? batch.total_amount : null, checksum: batch.checksum, created_by: nameOf(names, batch.created_by), created_at: batch.created_at, exported_by: nameOf(names, batch.exported_by), exported_at: batch.exported_at, version: batch.version, approval_id: batch.approval_id },
      summary: canComp ? summary : { ...summary, total_amount: null, settled_amount: null, outstanding_amount: null },
      lines: rows,
      exports: exportsRows.map((x) => ({ id: x.id, seq: Number(x.seq), status: x.status, checksum: x.checksum, line_count: Number(x.line_count), total_amount: canComp ? money(x.total_amount) : null, exported_by: nameOf(names, x.exported_by), exported_at: iso(x.exported_at), expires_at: iso(x.expires_at), downloaded_at: iso(x.downloaded_at), download_count: Number(x.download_count), superseded_reason: x.superseded_reason, expired: iso(x.expires_at)! <= ctx.nowIso() })),
      imports: imports.map((i) => ({ id: i.id, file_name: i.file_name, status: i.status, total_rows: Number(i.total_rows), ok_rows: Number(i.ok_rows), created_at: iso(i.created_at) })),
      timeline,
      can: { export: exportReason === null, export_reason: exportReason, import: ctx.has("treasury.reconcile"), import_reason: ctx.has("treasury.reconcile") ? null : "Bạn không có quyền nhập sao kê" }
    }, ctx.meta({ as_of: [batch.exported_at, ...related.map((r) => r.updated_at)].filter(Boolean).sort().pop() ?? batch.created_at, redacted_fields: [...redacted], completeness: summary.fully_settled ? "complete" : "partial" }));
  });

  /** Tạo lô chi từ bảng lương đã khoá; chỉ nhận obligation_ids, số tiền/token lấy từ bản đã duyệt. */
  app.post("/api/v1/payment-batches", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("payroll.export");
    const e = ctx.requireEntity();
    return withIdempotency(req, reply, "POST /payment-batches", async () => {
      const body = zCreateBatch.parse(req.body ?? {});
      const Q = viaCtx(ctx);
      const run = await loadRun(Q, e.id, body.locked_run_id);
      if (!run) throw new DomainError("NOT_FOUND");
      if (run.status !== "locked") throw new DomainError("CONFLICT", "Chỉ tạo lô chi từ bảng lương đã khoá");
      const approvals = await loadApprovalsFor(Q, "payroll_run", [run.id]);
      const appr = latestApproval(approvals, "payroll_approve", ["approved", "expired", "invalidated"]);
      const c = checkRunApproval(appr, run, ctx.nowIso(), false);
      if (!c.valid) throw new DomainError("APPROVAL_STALE", `${c.message}. Không tạo lô chi bằng phê duyệt không còn hiệu lực.`, { context: { reason: c.reason } });
      const ids = [...new Set(body.obligation_ids)];
      const obls = await ctx.q<{ id: string; run_id: string; employment_id: string; amount: string; currency: string; status: string; calculation_id: string | null }>("SELECT id, run_id, employment_id, amount::text AS amount, currency, status, calculation_id FROM payment_obligations WHERE id = ANY($1) AND run_id = $2", [ids, run.id]);
      if (obls.length !== ids.length) throw new DomainError("VALIDATION_FAILED", "Có nghĩa vụ không thuộc bảng lương đã chọn", { fieldErrors: { obligation_ids: "Không thuộc kỳ" } });
      const existing = await ctx.q<{ obligation_id: string; state: string }>("SELECT obligation_id, state FROM payment_instructions WHERE obligation_id = ANY($1)", [ids]);
      for (const o of obls) {
        if (o.status !== "open") throw new DomainError("CONFLICT", `Nghĩa vụ ${o.id} đã ${o.status === "settled" ? "chi xong" : "đóng"}; không tạo lệnh chi lại`);
        const ex = existing.filter((x) => x.obligation_id === o.id);
        if (ex.some((x) => x.state === "settled")) throw new DomainError("CONFLICT", `Nghĩa vụ ${o.id} đã có dòng đã chi; không gửi lại`);
        if (ex.length) throw new DomainError("CONFLICT", `Nghĩa vụ ${o.id} đã có lệnh chi trước đó; dòng thất bại dùng chức năng tạo lần chi mới có phê duyệt`);
      }
      const emps = await ctx.q<{ id: string; employee_code: string }>("SELECT id, employee_code FROM employments WHERE id = ANY($1) AND legal_entity_id = $2", [obls.map((o) => o.employment_id), e.id]);
      const bens = await loadBeneficiaries(Q, obls.map((o) => o.employment_id));
      const lines = obls.map((o) => {
        const code = emps.find((x) => x.id === o.employment_id)?.employee_code ?? o.employment_id;
        const ben = approvedBeneficiary(bens, o.employment_id, run.approved_at ?? run.locked_at) ?? currentBeneficiary(bens, o.employment_id, ctx.today());
        if (!ben) throw new DomainError("VALIDATION_FAILED", `${code} chưa có tài khoản nhận đã xác minh`);
        return { o, code, ben };
      }).sort((a, b) => a.code.localeCompare(b.code));
      const total = dsum(lines.map((l) => l.o.amount));
      const batchId = newId("pb");
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query(
          "INSERT INTO payment_batches (id, tenant_id, legal_entity_id, run_id, title, bank_schema, line_count, total_amount, status, beneficiary_hash, approval_id, created_by, created_at, version, kind) VALUES ($1,$2,$3,$4,$5,'generic_csv_v1',$6,$7,'prepared',$8,$9,$10,$11,1,'regular')",
          [batchId, ctx.tenant.id, e.id, run.id, body.title ?? `Chi ${run.title}`, lines.length, dstr(total), beneficiaryHash(lines.map((l) => ({ employment_id: l.o.employment_id, beneficiary_version_id: l.ben.id, token: l.ben.account_token }))), appr?.id ?? null, ctx.user.id, now]
        );
        for (const l of lines) {
          await q.query(
            "INSERT INTO payment_instructions (id, tenant_id, batch_id, obligation_id, attempt_no, previous_instruction_id, employment_id, amount, currency, payment_ref, beneficiary_version_id, beneficiary_token, state, created_at, updated_at, version) VALUES ($1,$2,$3,$4,1,NULL,$5,$6,$7,$8,$9,$10,'prepared',$11,$11,1)",
            [newId("pi"), ctx.tenant.id, batchId, l.o.id, l.o.employment_id, l.o.amount, l.o.currency, refFor(run.id, l.code, 1), l.ben.id, l.ben.account_token, now]
          );
        }
        await ctx.audit(q, { action: "payment_batch.created", object_type: "payment_batch", object_id: batchId, summary: `Tạo lô chi ${lines.length} dòng từ ${run.title} (chưa xuất, chưa chi)` });
        await ctx.outbox(q, { aggregate_type: "payment_batch", aggregate_id: batchId, type: "PaymentBatchCreated", payload: { batch_id: batchId, run_id: run.id, line_count: lines.length } });
      });
      return { status: 201, body: { data: { batch_id: batchId, state: "prepared", line_count: lines.length, total_amount: dstr(total), paid: false }, meta: ctx.meta({ as_of: now }) } };
    }, { required: true });
  });

  /** Xuất tệp ngân hàng (step-up). Dòng có người nhận đổi sau duyệt bị khoá (superseded) và cần lần chi mới có phê duyệt. */
  app.post("/api/v1/payment-batches/:id/export", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("payroll.export");
    const e = ctx.requireEntity();
    ctx.requireStepUp();
    return withIdempotency(req, reply, "POST /payment-batches/:id/export", async () => {
      const { id } = req.params as { id: string };
      const body = zExport.parse(req.body ?? {});
      const Q = viaCtx(ctx);
      const batch = await loadBatch(Q, e.id, id);
      if (!batch) throw new DomainError("NOT_FOUND");
      assertVersion(batch.version, body.expected_version, "Lô chi trả");
      if (batch.status !== "prepared") throw new DomainError("CONFLICT", "Lô đã xuất hoặc đã đóng. Tệp đã xuất không xuất lại; đối soát trạng thái trước thao tác tiếp");
      const run = (await loadRun(Q, e.id, batch.run_id))!;
      const lines = (await loadInstructions(Q, e.id, "pi.batch_id = $2", [id])).filter((l) => l.state === "prepared");
      const bens = await loadBeneficiaries(Q, lines.map((l) => l.employment_id));
      const check = await exportApprovalCheck(ctx, Q, batch, run, lines, bens);
      if (!check.ok) throw new DomainError(check.code ?? "APPROVAL_STALE", check.reason ?? undefined);
      const emps = await ctx.q<{ id: string; employee_code: string }>("SELECT id, employee_code FROM employments WHERE id = ANY($1)", [lines.map((l) => l.employment_id)]);
      const codeOf = (empId: string) => emps.find((x) => x.id === empId)?.employee_code ?? empId;
      const blocked: { instruction_id: string; employee_code: string; reason: string }[] = [];
      const ok: InstrRow[] = [];
      for (const l of lines) {
        const ch = beneficiaryChangeOf(bens, l.employment_id, l.beneficiary_version_id, batch.kind === "retry" ? l.created_at : run.approved_at, ctx.today());
        if (ch) blocked.push({ instruction_id: l.id, employee_code: codeOf(l.employment_id), reason: ch.reason });
        else ok.push(l);
      }
      const now = ctx.nowIso();
      if (!ok.length) {
        await ctx.tx(async (q) => {
          for (const b of blocked) await q.query("UPDATE payment_instructions SET state = 'superseded', blocked_reason = $2, updated_at = $3, version = version + 1 WHERE id = $1 AND state = 'prepared'", [b.instruction_id, b.reason, now]);
          await ctx.audit(q, { action: "payment_batch.export_blocked", object_type: "payment_batch", object_id: id, summary: `Không xuất: ${blocked.length} dòng có người nhận đổi sau duyệt`, outcome: "denied" });
        });
        throw new DomainError("APPROVAL_STALE", "Tất cả dòng có người nhận đổi sau duyệt; cần lần chi mới có phê duyệt (P06)", { context: { blocked_lines: blocked } });
      }
      const valueDate = run.payment_date;
      const rowsCsv = ok.map((l, idx) => {
        const ben = bens.find((b) => b.id === l.beneficiary_version_id)!;
        return { line_no: idx + 1, payment_ref: l.payment_ref, employee_code: codeOf(l.employment_id), beneficiary_token: l.beneficiary_token, bank_code: ben.bank_code, account_last4: ben.account_last4, holder_name: ben.holder_name_masked, amount: l.amount, currency: l.currency, value_date: valueDate, description: `Chi ${run.title} ${codeOf(l.employment_id)}` };
      });
      const total = dstr(dsum(ok.map((l) => l.amount)));
      const header = EXPORT_COLUMNS.map(csvCell).join(",");
      const body2 = rowsCsv.map((r) => EXPORT_COLUMNS.map((c) => csvCell((r as Record<string, unknown>)[c])).join(","));
      const trailer = ["TOTAL", ok.length, total, "VND", batch.id].map(csvCell).join(",");
      const content = [header, ...body2, trailer].join("\n") + "\n";
      const checksum = `sha256:${sha256(content)}`;
      const prev = await ctx.q<{ n: string }>("SELECT count(*)::text AS n FROM payment_exports WHERE batch_id = $1", [id]);
      const seq = Number(prev[0]?.n ?? 0) + 1;
      const exportId = newId("pex");
      const fileId = newId("file");
      const linkId = newId("su");
      const fileExpires = addMinutesIso(ctx, FILE_TTL_MIN);
      const linkExpires = addMinutesIso(ctx, LINK_TTL_MIN);
      await ctx.tx(async (q) => {
        for (const b of blocked) await q.query("UPDATE payment_instructions SET state = 'superseded', blocked_reason = $2, updated_at = $3, version = version + 1 WHERE id = $1 AND state = 'prepared'", [b.instruction_id, b.reason, now]);
        for (const l of ok) {
          if (!INSTRUCTION_TRANSITIONS[l.state].includes("exported")) throw new DomainError("CONFLICT", `Dòng ${l.payment_ref} không thể chuyển sang đã xuất`);
          const r = await q.query("UPDATE payment_instructions SET state = 'exported', updated_at = $3, version = version + 1 WHERE id = $1 AND state = 'prepared' AND version = $2 RETURNING id", [l.id, l.version, now]);
          if (!r.rows.length) throw new DomainError("VERSION_CONFLICT", "Dòng chi vừa thay đổi bởi thao tác khác");
        }
        await q.query("INSERT INTO files (id, tenant_id, legal_entity_id, owner_type, owner_id, name, mime, size_bytes, checksum, classification, retention_policy, storage_key, scan_status, encrypted, expires_at, created_by, created_at) VALUES ($1,$2,$3,'payment_batch',$4,$5,'text/csv',$6,$7,'restricted','payroll_bank_file',$8,'skipped',true,$9,$10,$11)",
          [fileId, ctx.tenant.id, e.id, id, `${id}_lan${seq}.csv`, Buffer.byteLength(content, "utf8"), checksum, `db:payment_exports/${exportId}`, fileExpires, ctx.user.id, now]);
        await q.query("INSERT INTO payment_exports (id, tenant_id, legal_entity_id, batch_id, file_id, seq, bank_schema, content, checksum, line_count, total_amount, instruction_ids, status, exported_by, exported_at, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'active',$13,$14,$15)",
          [exportId, ctx.tenant.id, e.id, id, fileId, seq, batch.bank_schema, content, checksum, ok.length, total, ok.map((l) => l.id), ctx.user.id, now, fileExpires]);
        await q.query("INSERT INTO signed_urls (id, tenant_id, file_id, created_by, purpose, expires_at, created_at) VALUES ($1,$2,$3,$4,'payment_export_download',$5,$6)", [linkId, ctx.tenant.id, fileId, ctx.user.id, linkExpires, now]);
        const up = await q.query("UPDATE payment_batches SET status = 'exported', file_id = $2, checksum = $3, exported_by = $4, exported_at = $5, file_expires_at = $6, version = version + 1 WHERE id = $1 AND version = $7 RETURNING id", [id, fileId, checksum, ctx.user.id, now, fileExpires, batch.version]);
        if (!up.rows.length) throw new DomainError("VERSION_CONFLICT", "Lô chi vừa thay đổi bởi thao tác khác", { currentVersion: batch.version + 1 });
        await ctx.audit(q, { action: "payment_batch.exported", object_type: "payment_batch", object_id: id, summary: `Xuất tệp ngân hàng lần ${seq}: ${ok.length} dòng, checksum ${checksum.slice(0, 20)}…; chưa chi${blocked.length ? `; khoá ${blocked.length} dòng người nhận đổi sau duyệt` : ""}`, reason: body.reason ?? null });
        await ctx.outbox(q, { aggregate_type: "payment_batch", aggregate_id: id, type: "PaymentBatchExported", payload: { batch_id: id, export_id: exportId, checksum, line_count: ok.length } });
      });
      return {
        status: 200,
        body: {
          data: {
            batch_id: id, state: "exported", paid: false,
            export: { id: exportId, file_id: fileId, seq, checksum, line_count: ok.length, total_amount: total, expires_at: fileExpires, download_url: `/api/v1/payment-exports/${exportId}/download?u=${linkId}`, link_expires_at: linkExpires },
            excluded_lines: blocked,
            notice: "Đã xuất tệp. Xuất tệp không có nghĩa là đã chi; trạng thái chỉ đổi khi nhập sao kê hoặc đối soát."
          },
          meta: ctx.meta({ as_of: now })
        }
      };
    }, { required: true });
  });

  /** Tạo liên kết tải mới (hạn ngắn) cho tệp còn hiệu lực. */
  app.post("/api/v1/payment-exports/:id/links", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("payroll.export");
    const e = ctx.requireEntity();
    ctx.requireStepUp();
    return withIdempotency(req, reply, "POST /payment-exports/:id/links", async () => {
      const { id } = req.params as { id: string };
      const x = (await ctx.q("SELECT id, file_id, status, expires_at FROM payment_exports WHERE id = $1 AND legal_entity_id = $2", [id, e.id]))[0];
      if (!x) throw new DomainError("NOT_FOUND");
      if (x.status !== "active") throw new DomainError("CONFLICT", "Tệp đã bị thay thế hoặc hết hạn; không tạo liên kết tải");
      if (iso(x.expires_at)! <= ctx.nowIso()) throw new DomainError("CONFLICT", "Tệp đã hết hạn lưu tải");
      const linkId = newId("su");
      const exp = addMinutesIso(ctx, LINK_TTL_MIN);
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO signed_urls (id, tenant_id, file_id, created_by, purpose, expires_at, created_at) VALUES ($1,$2,$3,$4,'payment_export_download',$5,$6)", [linkId, ctx.tenant.id, x.file_id, ctx.user.id, exp, ctx.nowIso()]);
        await ctx.audit(q, { action: "payment_export.link_created", object_type: "payment_export", object_id: id, summary: "Tạo liên kết tải tệp ngân hàng (hạn 10 phút)" });
      });
      return { status: 201, body: { data: { download_url: `/api/v1/payment-exports/${id}/download?u=${linkId}`, expires_at: exp }, meta: ctx.meta() } };
    }, { required: true });
  });

  /** Tải tệp: kiểm tra lại quyền, hạn liên kết, tệp còn hiệu lực và người nhận chưa đổi (đổi → tệp superseded, T067). */
  app.get("/api/v1/payment-exports/:id/download", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("payroll.export");
    const e = ctx.requireEntity();
    const { id } = req.params as { id: string };
    const { u } = z.object({ u: z.string().min(4).max(80) }).parse(req.query ?? {});
    const x = (await ctx.q("SELECT id, batch_id, file_id, seq, content, status, expires_at, instruction_ids, downloaded_at FROM payment_exports WHERE id = $1 AND legal_entity_id = $2", [id, e.id]))[0];
    if (!x) throw new DomainError("NOT_FOUND");
    const link = (await ctx.q("SELECT id, file_id, created_by, expires_at FROM signed_urls WHERE id = $1 AND file_id = $2", [u, x.file_id]))[0];
    if (!link || link.created_by !== ctx.user.id) throw new DomainError("NOT_FOUND");
    if (iso(link.expires_at)! <= ctx.nowIso()) throw new DomainError("CONFLICT", "Liên kết tải đã hết hạn; tạo liên kết mới");
    if (x.status !== "active") throw new DomainError("CONFLICT", "Tệp đã bị thay thế hoặc hết hạn; không tải được");
    if (iso(x.expires_at)! <= ctx.nowIso()) throw new DomainError("CONFLICT", "Tệp đã hết hạn lưu tải");
    const Q = viaCtx(ctx);
    const lines = await loadInstructions(Q, e.id, "pi.id = ANY($2)", [x.instruction_ids]);
    const batch = (await loadBatch(Q, e.id, x.batch_id))!;
    const run = (await loadRun(Q, e.id, batch.run_id))!;
    const bens = await loadBeneficiaries(Q, lines.map((l) => l.employment_id));
    const changed = lines.filter((l) => l.state === "exported" && beneficiaryChangeOf(bens, l.employment_id, l.beneficiary_version_id, batch.kind === "retry" ? l.created_at : run.approved_at, ctx.today()));
    if (changed.length) {
      const neverDownloaded = !x.downloaded_at;
      await ctx.tx(async (q) => {
        await q.query("UPDATE payment_exports SET status = 'superseded', superseded_reason = $2 WHERE id = $1 AND status = 'active'", [id, "Tài khoản nhận đổi sau duyệt (P06)"]);
        if (neverDownloaded) for (const l of changed) await q.query("UPDATE payment_instructions SET state = 'superseded', blocked_reason = $2, updated_at = $3, version = version + 1 WHERE id = $1 AND state = 'exported'", [l.id, "Tài khoản nhận đổi sau duyệt; cần lần chi mới có phê duyệt", ctx.nowIso()]);
        await ctx.audit(q, { action: "payment_export.superseded", object_type: "payment_export", object_id: id, summary: `Tệp bị thay thế: ${changed.length} dòng có người nhận đổi sau duyệt${neverDownloaded ? "" : "; tệp đã từng được tải, cần đối soát trước thao tác tiếp"}`, outcome: "denied" });
      });
      throw new DomainError("APPROVAL_STALE", neverDownloaded ? "Tài khoản nhận đã đổi sau duyệt; tệp cũ bị thay thế, dòng liên quan cần lần chi mới có phê duyệt" : "Tài khoản nhận đã đổi sau duyệt và tệp đã từng được tải; tệp bị thay thế, cần đối soát trạng thái các dòng trước thao tác tiếp", { context: { changed_lines: changed.map((l) => l.id) } });
    }
    await ctx.tx(async (q) => {
      await q.query("UPDATE payment_exports SET downloaded_at = COALESCE(downloaded_at, $2), download_count = download_count + 1 WHERE id = $1", [id, ctx.nowIso()]);
      await q.query("UPDATE signed_urls SET used_at = COALESCE(used_at, $2) WHERE id = $1", [u, ctx.nowIso()]);
      await ctx.audit(q, { action: "payment_export.downloaded", object_type: "payment_export", object_id: id, summary: `Tải tệp ngân hàng ${x.batch_id} lần xuất ${x.seq}` });
    });
    return reply.status(200).header("content-type", "text/csv; charset=utf-8").header("content-disposition", `attachment; filename="${x.batch_id}_lan${x.seq}.csv"`).header("cache-control", "no-store").send(x.content);
  });

  /** Nhập sao kê/kết quả ngân hàng: preview (không ghi) hoặc commit (ghi quan sát append-only + đối soát tự động khớp chính xác). */
  app.post("/api/v1/payment-imports", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("treasury.reconcile");
    const e = ctx.requireEntity();
    return withIdempotency(req, reply, "POST /payment-imports", async () => {
      const body = zImport.parse(req.body ?? {});
      const { records } = csvRecords(body.csv, ["external_ref", "payment_ref", "amount", "currency", "status", "observed_at"]);
      if (records.length > 5000) throw new DomainError("VALIDATION_FAILED", "Tệp quá 5.000 dòng; chia nhỏ để nhập");
      const fileHash = `sha256:${sha256(body.csv)}`;
      const Q = viaCtx(ctx);
      if (body.mode === "commit") {
        const prior = (await ctx.q("SELECT id, total_rows, ok_rows, error_rows, status FROM import_batches WHERE kind = 'bank_statement' AND file_hash = $1 AND mapping_version = 'bank_generic_v1'", [fileHash]))[0];
        if (prior) {
          const rows = await ctx.q("SELECT row_no, external_ref, payment_ref, instruction_id, match_kind, outcome, reasons FROM payment_import_rows WHERE import_id = $1 ORDER BY row_no", [prior.id]);
          return { status: 200, body: { data: { import_id: prior.id, mode: "commit", already_imported: true, rows, counts: countRows(rows as RowPlan[]) }, meta: ctx.meta({ warnings: ["Tệp này đã được nhập trước đó; không ghi lại lần hai"] }) } };
        }
      }
      // phân tích từng dòng
      const parsed: (ObsInput | { row_no: number; invalid: string[]; external_ref: string | null; payment_ref: string | null })[] = records.map((r, idx) => {
        const row_no = idx + 2;
        const errs: string[] = [];
        if (!r.external_ref || r.external_ref.length > 100) errs.push("Thiếu mã giao dịch ngân hàng (external_ref)");
        if (!isIntString(r.amount ?? "")) errs.push("Số tiền phải là số nguyên VND, không dấu phân cách");
        if (!/^[A-Z]{3}$/.test(r.currency ?? "")) errs.push("Loại tiền phải là mã 3 chữ in hoa");
        if (!["settled", "failed", "acknowledged", "pending"].includes(r.status ?? "")) errs.push("Trạng thái phải là settled, failed, acknowledged hoặc pending");
        if (!/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?(\.\d+)?(Z|[+-]\d{2}:\d{2}))?$/.test(r.observed_at ?? "") || Number.isNaN(Date.parse(r.observed_at))) errs.push("Thời điểm phải theo ISO 8601 (YYYY-MM-DD hoặc có giờ và múi giờ), không đoán ngày dạng 03/04");
        const flags = detectPromptInjection(`${r.beneficiary_name ?? ""} ${r.external_ref ?? ""}`);
        if (flags.length) errs.push("Nội dung có dấu hiệu chèn chỉ dẫn; dòng được giữ như dữ liệu và không xử lý tự động");
        if (errs.length) return { row_no, invalid: errs, external_ref: r.external_ref || null, payment_ref: r.payment_ref || null };
        return { row_no, external_ref: r.external_ref, payment_ref: r.payment_ref ?? "", amount: r.amount, currency: r.currency, beneficiary_token: r.beneficiary_token || null, beneficiary_name: r.beneficiary_name || null, status: r.status as ObsInput["status"], observed_at: new Date(r.observed_at.length === 10 ? `${r.observed_at}T00:00:00+07:00` : r.observed_at).toISOString() };
      });
      const refs = [...new Set(parsed.map((p) => p.payment_ref).filter((x): x is string => Boolean(x)))];
      const instrs = refs.length ? await loadInstructions(Q, e.id, "pi.payment_ref = ANY($2)", [refs]) : [];
      const extRefs = parsed.map((p) => p.external_ref).filter((x): x is string => Boolean(x));
      const existingObs = extRefs.length ? await ctx.q<{ external_ref: string }>("SELECT external_ref FROM bank_observations WHERE external_ref = ANY($1)", [extRefs]) : [];
      const settledRec = instrs.length ? await ctx.q<{ instruction_id: string; observation_id: string | null }>("SELECT instruction_id, observation_id FROM reconciliations WHERE instruction_id = ANY($1) AND decision = 'settled'", [instrs.map((i) => i.id)]) : [];
      const plans = planRows(parsed, instrs, new Set(existingObs.map((x) => x.external_ref)), settledRec);
      if (body.mode === "preview") {
        return { status: 200, body: { data: { mode: "preview", file_hash: fileHash, rows: plans.map(({ obs: _o, target: _t, ...p }) => p), counts: countRows(plans) }, meta: ctx.meta({ as_of: ctx.nowIso() }) } };
      }
      const importId = newId("imp");
      const now = ctx.nowIso();
      await ctx.visibleEmploymentIds();
      const touched: string[] = [];
      await ctx.tx(async (q) => {
        const okRows = plans.filter((p) => p.match_kind !== "invalid").length;
        await q.query("INSERT INTO import_batches (id, tenant_id, legal_entity_id, kind, file_name, file_hash, mapping_version, date_format, status, total_rows, ok_rows, error_rows, errors, preview, created_by, created_at, committed_at) VALUES ($1,$2,$3,'bank_statement',$4,$5,'bank_generic_v1','ISO8601',$6,$7,$8,$9,$10,'[]'::jsonb,$11,$12,$12)",
          [importId, ctx.tenant.id, e.id, body.file_name, fileHash, okRows === plans.length ? "committed" : "partial", plans.length, okRows, plans.length - okRows, JSON.stringify(plans.filter((p) => p.match_kind === "invalid").map((p) => ({ row: p.row_no, reasons: p.reasons }))), ctx.user.id, now]);
        // trạng thái hiện tại đọc trong transaction (tránh xử lý chồng)
        const live = new Map<string, { state: InstructionState; version: number; obligation_id: string; batch_id: string }>();
        if (instrs.length) for (const r of (await q.query<{ id: string; state: InstructionState; version: number; obligation_id: string; batch_id: string }>("SELECT id, state, version, obligation_id, batch_id FROM payment_instructions WHERE id = ANY($1)", [instrs.map((i) => i.id)])).rows) live.set(r.id, { ...r, version: Number(r.version) });
        for (const p of plans) {
          let obsId: string | null = null;
          if (p.obs && p.match_kind !== "duplicate") {
            obsId = newId("bo");
            const ins = await q.query("INSERT INTO bank_observations (id, tenant_id, import_id, external_ref, payment_ref, amount, currency, beneficiary_token, beneficiary_name_masked, observed_state, observed_at, raw_hash, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT (tenant_id, external_ref) DO NOTHING RETURNING id",
              [obsId, ctx.tenant.id, importId, p.obs.external_ref, p.obs.payment_ref || null, p.obs.amount, p.obs.currency, p.obs.beneficiary_token, maskName(p.obs.beneficiary_name), p.obs.status, p.obs.observed_at, `raw:${sha256(JSON.stringify(p.obs))}`, now]);
            if (!ins.rows.length) {
              obsId = null;
              p.match_kind = "duplicate";
              p.outcome = OUTCOME_LABEL.duplicate;
              p.target = null;
            }
          }
          if (p.instruction_id && obsId && p.target) {
            const cur = live.get(p.instruction_id)!;
            if (p.target === "settled" && cur.state === "settled") {
              p.outcome = OUTCOME_LABEL.already_settled;
            } else {
              const path = pathTo(cur.state, p.target, INSTRUCTION_TRANSITIONS);
              if (path && path.length) {
                await q.query(`UPDATE payment_instructions SET state = $2, version = version + 1, updated_at = $3, last_observation_id = $4${p.target === "settled" ? ", settled_at = $5" : ""}${p.target === "failed" ? ", failure_reason = $5" : ""} WHERE id = $1`,
                  p.target === "settled" ? [p.instruction_id, p.target, now, obsId, p.obs!.observed_at] : p.target === "failed" ? [p.instruction_id, p.target, now, obsId, "Ngân hàng xác nhận thất bại (sao kê)"] : [p.instruction_id, p.target, now, obsId]);
                live.set(p.instruction_id, { ...cur, state: p.target, version: cur.version + 1 });
                touched.push(cur.batch_id);
                if (p.target === "settled" || p.target === "failed") {
                  await q.query("INSERT INTO reconciliations (id, tenant_id, instruction_id, observation_id, decision, method, reason, decided_by, created_at, evidence) VALUES ($1,$2,$3,$4,$5,'auto_exact',$6,$7,$8,$9)",
                    [newId("rec"), ctx.tenant.id, p.instruction_id, obsId, p.target, p.target === "settled" ? "Khớp đúng mã tham chiếu, số tiền, token người nhận, loại tiền" : "Ngân hàng xác nhận thất bại; khớp chính xác", `auto:${ctx.user.id}`, now, `Sao kê ${body.file_name}`]);
                  if (p.target === "settled") {
                    await settleObligation(q, cur.obligation_id);
                    await ctx.outbox(q, { aggregate_type: "payment_instruction", aggregate_id: p.instruction_id, type: "PaymentSettled", payload: { instruction_id: p.instruction_id, observation_id: obsId } });
                  } else await ctx.outbox(q, { aggregate_type: "payment_instruction", aggregate_id: p.instruction_id, type: "PaymentStateObserved", payload: { instruction_id: p.instruction_id, state: "failed" } });
                } else await ctx.outbox(q, { aggregate_type: "payment_instruction", aggregate_id: p.instruction_id, type: "PaymentStateObserved", payload: { instruction_id: p.instruction_id, state: p.target } });
              } else if (!path) p.outcome = `${OUTCOME_LABEL.no_change} (từ ${cur.state})`;
            }
          }
          await q.query("INSERT INTO payment_import_rows (id, tenant_id, import_id, row_no, observation_id, external_ref, payment_ref, instruction_id, match_kind, outcome, reasons, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)",
            [newId("pir"), ctx.tenant.id, importId, p.row_no, obsId, p.external_ref, p.payment_ref, p.instruction_id, p.match_kind, p.outcome, JSON.stringify(p.reasons), now]);
        }
        await refreshBatchStatuses(q, touched, now);
        await ctx.audit(q, { action: "payment_import.committed", object_type: "import_batch", object_id: importId, summary: `Nhập sao kê ${body.file_name}: ${plans.length} dòng (${countRows(plans).exact} khớp chính xác, ${countRows(plans).needs_review} cần xem)` });
      });
      return { status: 201, body: { data: { import_id: importId, mode: "commit", rows: plans.map(({ obs: _o, target: _t, ...p }) => p), counts: countRows(plans) }, meta: ctx.meta({ as_of: now }) } };
    }, { required: true });
  });

  /** Đối soát thủ công một dòng chi (expected_version, lý do, bằng chứng). Unknown/failed cần bằng chứng trước lần chi mới. */
  app.post("/api/v1/payments/:id/reconcile", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("treasury.reconcile");
    const e = ctx.requireEntity();
    return withIdempotency(req, reply, "POST /payments/:id/reconcile", async () => {
      const { id } = req.params as { id: string };
      const body = zReconcile.parse(req.body ?? {});
      const Q = viaCtx(ctx);
      const instr = (await loadInstructions(Q, e.id, "pi.id = $2", [id]))[0];
      if (!instr) throw new DomainError("NOT_FOUND");
      assertVersion(instr.version, body.expected_version, "Dòng chi");
      if (["settled", "failed", "superseded", "cancelled"].includes(instr.state)) throw new DomainError("CONFLICT", `Dòng đã có kết quả cuối (${instr.state})`);
      if (instr.state === "prepared") throw new DomainError("CONFLICT", "Dòng chưa xuất tệp; không có gì để đối soát");
      const obsIds = [...new Set(body.bank_observation_ids)];
      const obs = obsIds.length ? await ctx.q<{ id: string; payment_ref: string | null; amount: string; currency: string; observed_state: string }>("SELECT id, payment_ref, amount::text AS amount, currency, observed_state FROM bank_observations WHERE id = ANY($1)", [obsIds]) : [];
      if (obs.length !== obsIds.length) throw new DomainError("VALIDATION_FAILED", "Có quan sát ngân hàng không tồn tại", { fieldErrors: { bank_observation_ids: "Không tồn tại" } });
      const used = obsIds.length ? await ctx.q<{ observation_id: string; instruction_id: string }>("SELECT observation_id, instruction_id FROM reconciliations WHERE observation_id = ANY($1)", [obsIds]) : [];
      const usedMap = new Map(used.map((u) => [u.observation_id, u.instruction_id]));
      for (const o of obs) {
        const dec = settlementDecision(instr, o.id, usedMap);
        if (!dec.apply && usedMap.get(o.id) !== instr.id) throw new DomainError("CONFLICT", dec.reason, { context: { observation_id: o.id } });
      }
      const needsEvidence = body.decision === "settled" || body.decision === "failed";
      if (needsEvidence && !obsIds.length && (body.evidence ?? "").length < 10) throw new DomainError("VALIDATION_FAILED", "Kết luận đã chi/thất bại cần bằng chứng: quan sát ngân hàng hoặc mô tả bằng chứng (tối thiểu 10 ký tự)", { fieldErrors: { evidence: "Bắt buộc khi không chọn quan sát ngân hàng" } });
      if (body.decision === "settled" && obs.length) {
        if (obs.some((o) => o.observed_state !== "settled")) throw new DomainError("VALIDATION_FAILED", "Quan sát được chọn không xác nhận đã chi", { fieldErrors: { bank_observation_ids: "Trạng thái quan sát khác settled" } });
        const sum = dsum(obs.map((o) => o.amount));
        if (!sum.eq(D(instr.amount)) || obs.some((o) => o.currency !== instr.currency)) throw new DomainError("VALIDATION_FAILED", "Tổng quan sát khác số tiền hoặc loại tiền của dòng chi; không kết luận đã chi", { fieldErrors: { bank_observation_ids: "Số tiền/loại tiền lệch" } });
      }
      const target: InstructionState = body.decision === "still_unknown" ? (instr.state === "unknown" || instr.state === "reconciling" || instr.state === "needs_review" ? "reconciling" : "unknown") : (body.decision as InstructionState);
      const path = pathTo(instr.state, target, INSTRUCTION_TRANSITIONS);
      if (!path) throw new DomainError("CONFLICT", `Không chuyển được từ ${instr.state} sang ${target}`);
      const now = ctx.nowIso();
      const recDecision = body.decision === "needs_review" ? "needs_review" : body.decision === "still_unknown" ? "still_unknown" : body.decision;
      await ctx.tx(async (q) => {
        const sets = ["state = $2", "version = version + 1", "updated_at = $3"];
        const params: unknown[] = [id, target, now];
        if (target === "settled") {
          params.push(now);
          sets.push(`settled_at = $${params.length}`);
        }
        if (target === "failed") {
          params.push(body.reason);
          sets.push(`failure_reason = $${params.length}`);
        }
        if (body.decision === "still_unknown" || body.decision === "needs_review") {
          params.push(ctx.user.id, addMinutesIso(ctx, 2 * 24 * 60));
          sets.push(`review_owner = $${params.length - 1}`, `review_due_at = $${params.length}`);
        }
        params.push(instr.version);
        const r = await q.query(`UPDATE payment_instructions SET ${sets.join(", ")} WHERE id = $1 AND version = $${params.length} RETURNING id`, params);
        if (!r.rows.length) throw new DomainError("VERSION_CONFLICT", "Dòng chi vừa thay đổi", { currentVersion: instr.version + 1 });
        const targets = obsIds.filter((o) => usedMap.get(o) !== instr.id);
        if (targets.length) for (const o of targets) await q.query("INSERT INTO reconciliations (id, tenant_id, instruction_id, observation_id, decision, method, reason, decided_by, created_at, evidence) VALUES ($1,$2,$3,$4,$5,'manual',$6,$7,$8,$9)", [newId("rec"), ctx.tenant.id, id, o, recDecision, body.reason, ctx.user.id, now, body.evidence ?? null]);
        else await q.query("INSERT INTO reconciliations (id, tenant_id, instruction_id, observation_id, decision, method, reason, decided_by, created_at, evidence) VALUES ($1,$2,$3,NULL,$4,'manual',$5,$6,$7,$8)", [newId("rec"), ctx.tenant.id, id, recDecision, body.reason, ctx.user.id, now, body.evidence ?? null]);
        if (target === "settled") await settleObligation(q, instr.obligation_id);
        await refreshBatchStatuses(q, [instr.batch_id], now);
        await ctx.audit(q, { action: "payment.reconciled", object_type: "payment_instruction", object_id: id, summary: `Đối soát thủ công ${instr.payment_ref}: ${instr.state} → ${target}`, reason: body.reason });
        await ctx.outbox(q, { aggregate_type: "payment_instruction", aggregate_id: id, type: target === "settled" ? "PaymentSettled" : "PaymentStateObserved", payload: { instruction_id: id, state: target, method: "manual" } });
      });
      const after = (await loadInstructions(Q, e.id, "pi.id = $2", [id]))[0];
      return { status: 200, body: { data: { id, state: after.state, version: after.version, can_retry: canRetry(after), paid: after.state === "settled" }, meta: ctx.meta({ as_of: now }) } };
    }, { required: true });
  });

  /** Tạo lần chi mới cho dòng thất bại đã xác nhận (hoặc dòng bị thay thế do đổi người nhận). Cần phê duyệt payment_retry trước khi xuất. */
  app.post("/api/v1/payments/:id/retry", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("payroll.export");
    const e = ctx.requireEntity();
    return withIdempotency(req, reply, "POST /payments/:id/retry", async () => {
      const { id } = req.params as { id: string };
      const body = zRetry.parse(req.body ?? {});
      const Q = viaCtx(ctx);
      const instr = (await loadInstructions(Q, e.id, "pi.id = $2", [id]))[0];
      if (!instr) throw new DomainError("NOT_FOUND");
      assertVersion(instr.version, body.expected_version, "Dòng chi");
      if ((UNRESOLVED_STATES as readonly string[]).includes(instr.state)) throw new DomainError("PAYMENT_UNKNOWN", "Chưa biết kết quả ngân hàng của dòng này; chỉ được đối soát, không chi lại (P07)");
      if (instr.state === "settled") throw new DomainError("CONFLICT", "Dòng đã được ngân hàng xác nhận chi; không gửi lại");
      if (instr.state !== "failed" && instr.state !== "superseded") throw new DomainError("CONFLICT", canRetry(instr).reason ?? "Không tạo lần chi mới");
      const siblings = await loadInstructions(Q, e.id, "pi.obligation_id = $2", [instr.obligation_id]);
      const newer = siblings.find((s) => s.attempt_no > instr.attempt_no && s.state !== "cancelled");
      if (newer) throw new DomainError("CONFLICT", `Đã có lần chi mới (lần ${newer.attempt_no}, ${newer.state})`);
      if (siblings.some((s) => s.state === "settled")) throw new DomainError("CONFLICT", "Nghĩa vụ đã có dòng đã chi; không gửi lại");
      const obl = (await ctx.q<{ status: string; run_id: string }>("SELECT status, run_id FROM payment_obligations WHERE id = $1", [instr.obligation_id]))[0];
      if (!obl || obl.status !== "open") throw new DomainError("CONFLICT", "Nghĩa vụ không còn mở");
      const bens = await loadBeneficiaries(Q, [instr.employment_id]);
      if (pendingBeneficiary(bens, instr.employment_id)) throw new DomainError("CONFLICT", "Tài khoản nhận mới đang chờ xác minh độc lập (P06); chưa thể tạo lần chi mới");
      const cur = currentBeneficiary(bens, instr.employment_id, ctx.today());
      if (!cur) throw new DomainError("VALIDATION_FAILED", "Không có tài khoản nhận đang hiệu lực");
      const emp = (await ctx.q<{ employee_code: string }>("SELECT employee_code FROM employments WHERE id = $1", [instr.employment_id]))[0];
      const attempt = Math.max(...siblings.map((s) => s.attempt_no)) + 1;
      const newInstrId = newId("pi");
      const batchId = newId("pb");
      const now = ctx.nowIso();
      const next = { obligation_id: instr.obligation_id, amount: instr.amount, beneficiary_version_id: cur.id, beneficiary_token: cur.account_token, attempt_no: attempt, previous_instruction_id: instr.id };
      const subjectHash = retrySubject(next);
      await ctx.visibleEmploymentIds();
      const approvalId = await ctx.tx(async (q) => {
        await q.query("INSERT INTO payment_batches (id, tenant_id, legal_entity_id, run_id, title, bank_schema, line_count, total_amount, status, beneficiary_hash, approval_id, created_by, created_at, version, kind) VALUES ($1,$2,$3,$4,$5,'generic_csv_v1',1,$6,'prepared',$7,NULL,$8,$9,1,'retry')",
          [batchId, ctx.tenant.id, e.id, obl.run_id, `Chi lại ${emp?.employee_code ?? ""} (lần ${attempt})`, instr.amount, beneficiaryHash([{ employment_id: instr.employment_id, beneficiary_version_id: cur.id, token: cur.account_token }]), ctx.user.id, now]);
        await q.query("INSERT INTO payment_instructions (id, tenant_id, batch_id, obligation_id, attempt_no, previous_instruction_id, employment_id, amount, currency, payment_ref, beneficiary_version_id, beneficiary_token, state, blocked_reason, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'prepared','Chờ phê duyệt lần chi mới',$13,$13,1)",
          [newInstrId, ctx.tenant.id, batchId, instr.obligation_id, attempt, instr.id, instr.employment_id, instr.amount, instr.currency, refFor(obl.run_id, emp?.employee_code ?? "NV", attempt), cur.id, cur.account_token, now]);
        const aid = await createApproval(ctx, q, { kind: "payment_retry", subject_type: "payment_instruction", subject_id: newInstrId, subject_hash: subjectHash, beneficiary_hash: beneficiaryHash([{ employment_id: instr.employment_id, beneficiary_version_id: cur.id, token: cur.account_token }]), totals_hash: totalsHash({ amount: instr.amount, count: 1 }), title: `Duyệt lần chi mới ${emp?.employee_code ?? ""} (lần ${attempt})`, summary: body.reason, requested_for_employment_id: instr.employment_id, assignee_role: "final_approver", due_at: addMinutesIso(ctx, 24 * 60), expires_at: addMinutesIso(ctx, 3 * 24 * 60) });
        await q.query("UPDATE payment_batches SET approval_id = $2 WHERE id = $1", [batchId, aid]);
        await q.query("UPDATE payment_instructions SET approval_id = $2 WHERE id = $1", [newInstrId, aid]);
        // tệp cũ chứa dòng trước bị thay thế (không tải lại để gửi)
        await q.query("UPDATE payment_exports SET status = 'superseded', superseded_reason = $2 WHERE status = 'active' AND $1 = ANY(instruction_ids)", [instr.id, `Đã tạo lần chi mới ${attempt} cho dòng ${instr.payment_ref}`]);
        await ctx.audit(q, { action: "payment.retry_requested", object_type: "payment_instruction", object_id: newInstrId, summary: `Tạo lần chi ${attempt} cho ${instr.payment_ref} (liên kết dòng ${instr.id}); chờ phê duyệt`, reason: body.reason });
        await ctx.outbox(q, { aggregate_type: "payment_instruction", aggregate_id: newInstrId, type: "PaymentRetryRequested", payload: { instruction_id: newInstrId, previous_instruction_id: instr.id, approval_id: aid } });
        return aid;
      });
      return { status: 201, body: { data: { instruction_id: newInstrId, batch_id: batchId, attempt_no: attempt, previous_instruction_id: instr.id, approval_id: approvalId, subject_hash: subjectHash, state: "prepared", export_blocked_reason: "Chờ người duyệt cuối phê duyệt lần chi mới", paid: false }, meta: ctx.meta({ as_of: now }) } };
    }, { required: true });
  });

  /** Quyết định phê duyệt lần chi mới (step-up; gọi decideApproval). */
  app.post("/api/v1/payment-retries/:id/decide", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("payroll.approve");
    ctx.requireEntity();
    ctx.requireStepUp();
    return withIdempotency(req, reply, "POST /payment-retries/:id/decide", async () => {
      const { id } = req.params as { id: string };
      const body = zDecide.parse(req.body ?? {});
      const a = await ctx.tx((q) => loadApproval(q, id));
      if (!a || a.kind !== "payment_retry" || (a.legal_entity_id && a.legal_entity_id !== ctx.entity?.id)) throw new DomainError("NOT_FOUND");
      await ctx.visibleEmploymentIds();
      const res = await ctx.tx((q) => decideApproval(ctx, q, id, { decision: body.decision, reason: body.reason ?? null, expected_subject_hash: body.expected_subject_hash }));
      return { status: 200, body: { data: { approval: { id, state: res.approval.state }, result: res.result ?? null }, meta: ctx.meta({ as_of: ctx.nowIso() }) } };
    }, { required: true });
  });
}

function countRows(rows: Pick<RowPlan, "match_kind" | "outcome">[]) {
  const c = { total: rows.length, exact: 0, needs_review: 0, no_match: 0, duplicate: 0, invalid: 0, settled: 0, failed: 0, acknowledged: 0 };
  for (const r of rows) {
    c[r.match_kind]++;
    if (r.outcome === OUTCOME_LABEL.settle) c.settled++;
    if (r.outcome === OUTCOME_LABEL.fail) c.failed++;
    if (r.outcome === OUTCOME_LABEL.acknowledge) c.acknowledged++;
  }
  return c;
}

/** Kế hoạch xử lý từng dòng sao kê (dùng chung preview/commit). */
function planRows(parsed: (ObsInput | { row_no: number; invalid: string[]; external_ref: string | null; payment_ref: string | null })[], instrs: InstrRow[], existingExt: Set<string>, settledRec: { instruction_id: string; observation_id: string | null }[]): RowPlan[] {
  const byRef = new Map(instrs.map((i) => [i.payment_ref, i]));
  const seen = new Set<string>();
  const state = new Map(instrs.map((i) => [i.id, i.state]));
  const used = new Map<string, string>();
  for (const r of settledRec) if (r.observation_id) used.set(r.observation_id, r.instruction_id);
  return parsed.map((p) => {
    if ("invalid" in p) return { row_no: p.row_no, external_ref: p.external_ref, payment_ref: p.payment_ref, instruction_id: null, match_kind: "invalid", outcome: OUTCOME_LABEL.invalid, reasons: p.invalid };
    const base = { row_no: p.row_no, external_ref: p.external_ref, payment_ref: p.payment_ref || null, obs: p };
    if (existingExt.has(p.external_ref) || seen.has(p.external_ref)) return { ...base, instruction_id: byRef.get(p.payment_ref)?.id ?? null, match_kind: "duplicate", outcome: OUTCOME_LABEL.duplicate, reasons: ["Mã giao dịch ngân hàng đã được ghi nhận (webhook/sao kê lặp)"], target: null };
    seen.add(p.external_ref);
    const instr = byRef.get(p.payment_ref);
    if (!instr) {
      const reasons = ["Không khớp mã tham chiếu thanh toán"];
      if (p.beneficiary_name) reasons.push("Trùng tên người nhận không đủ để đối soát tự động");
      return { ...base, instruction_id: null, match_kind: "no_match", outcome: OUTCOME_LABEL.unmatched, reasons, target: null };
    }
    const m = matchObservation({ ...instr, state: state.get(instr.id)! }, { id: `pending:${p.external_ref}`, external_ref: p.external_ref, payment_ref: p.payment_ref, amount: p.amount, currency: p.currency, beneficiary_token: p.beneficiary_token, beneficiary_name: p.beneficiary_name, observed_state: p.status });
    const cur = state.get(instr.id)!;
    if (m.kind === "needs_review") return { ...base, instruction_id: instr.id, match_kind: "needs_review", outcome: OUTCOME_LABEL.review, reasons: m.reasons, target: cur === "unknown" || cur === "reconciling" ? "needs_review" : null };
    if (m.kind === "no_match") return { ...base, instruction_id: null, match_kind: "no_match", outcome: OUTCOME_LABEL.unmatched, reasons: m.reasons, target: null };
    if (cur === "prepared") return { ...base, instruction_id: instr.id, match_kind: "needs_review", outcome: OUTCOME_LABEL.review, reasons: ["Dòng chưa xuất tệp nhưng đã có quan sát ngân hàng"], target: null };
    if (p.status === "settled") {
      const d = settlementDecision({ ...instr, state: cur }, `pending:${p.external_ref}`, used);
      if (!d.apply || cur === "settled") return { ...base, instruction_id: instr.id, match_kind: "exact", outcome: OUTCOME_LABEL.already_settled, reasons: [d.reason], target: null };
      state.set(instr.id, "settled");
      return { ...base, instruction_id: instr.id, match_kind: "exact", outcome: OUTCOME_LABEL.settle, reasons: ["Khớp đúng mã tham chiếu, số tiền, token người nhận, loại tiền"], target: "settled" };
    }
    if (p.status === "failed") {
      if (cur === "settled" || cur === "failed") return { ...base, instruction_id: instr.id, match_kind: "exact", outcome: `${OUTCOME_LABEL.no_change} (đã ${cur})`, reasons: [], target: null };
      state.set(instr.id, "failed");
      return { ...base, instruction_id: instr.id, match_kind: "exact", outcome: OUTCOME_LABEL.fail, reasons: ["Ngân hàng xác nhận thất bại"], target: "failed" };
    }
    if (p.status === "acknowledged") {
      if (cur === "exported" || cur === "submitted") {
        state.set(instr.id, "acknowledged");
        return { ...base, instruction_id: instr.id, match_kind: "exact", outcome: OUTCOME_LABEL.acknowledge, reasons: ["Ngân hàng đã nhận lệnh; chưa phải đã chi"], target: "acknowledged" };
      }
      return { ...base, instruction_id: instr.id, match_kind: "exact", outcome: `${OUTCOME_LABEL.no_change} (đang ${cur})`, reasons: [], target: null };
    }
    return { ...base, instruction_id: instr.id, match_kind: "exact", outcome: OUTCOME_LABEL.no_change, reasons: ["Ngân hàng báo đang xử lý"], target: null };
  });
}

export { refFor, retrySubject };
