/**
 * G5 · bộ xử lý đăng ký lúc nạp module:
 *  - webhook "app05": PayoutStatusChanged (chữ ký + timestamp đã kiểm ở lib/webhook; ở đây kiểm phiên bản nguồn, đối chiếu số tiền).
 *    Loại sự kiện app05 khác → bỏ qua có outcome (sự kiện đơn/thu/hoàn đi qua /source-events).
 *  - approval "payout_batch" (lệnh chi theo hash), "adjustment" (điều chỉnh từ khiếu nại → bút toán bù có nguồn),
 *    "payout_profile" (xác minh độc lập tài khoản nhận tiền).
 *  - Tiện ích dùng chung: quyết định hồ sơ nhận tiền, làm mất hiệu lực lệnh chi khi dữ liệu trọng yếu đổi.
 */
import type { Queryable } from "@taki/db";
import { DomainError } from "@taki/contracts";
import { assertTransition, newId, planReversal, toMinor } from "@taki/domain";
import { contentHash } from "@taki/domain/server";
import type { Ctx } from "../context";
import { markStale, registerApprovalHandler } from "./approvals";
import { nextCode } from "./codes";
import { postEntry } from "./ledger";
import { notify } from "./notify";
import { registerWebhookProcessor } from "./webhook";
import { applyPayoutStatus, computeBatch, loadBatch, loadLines, unreserveLine } from "./g5-payout";

const MONEY_RE = /^-?\d{1,15}$/;
const moneyOrNull = (v: unknown): string | null => (v === null || v === undefined || v === "" ? null : MONEY_RE.test(String(v)) ? String(v) : "invalid");

registerWebhookProcessor("app05", async (q, ev, deps) => {
  if (ev.event_type !== "PayoutStatusChanged") return "ignored_unsupported_type";
  const d = (ev.payload?.data ?? {}) as Record<string, unknown>;
  const amounts = { gross_minor: moneyOrNull(d.gross_minor), deductions_minor: moneyOrNull(d.deductions_minor), fees_minor: moneyOrNull(d.fees_minor), net_minor: moneyOrNull(d.net_minor) };
  const bad = Object.values(amounts).includes("invalid");
  const r = await applyPayoutStatus(
    q,
    ev.tenant_id,
    { external_ref: String(d.external_ref ?? "").slice(0, 120), status: bad ? "" : String(d.status ?? ""), source_version: Number(d.source_version), provider_ref: typeof d.provider_ref === "string" ? d.provider_ref.slice(0, 120) : null, ...amounts, reason: typeof d.reason === "string" ? d.reason : null },
    { at: deps.clock.nowIso(), via: "webhook", actorId: "system:app05", traceId: `trc_${String(ev.event_id).slice(0, 60)}` }
  );
  return r.outcome;
});

// ------------------------------------------------------------------ lệnh chi mất hiệu lực khi dữ liệu trọng yếu đổi

/** Batch chưa gửi có dòng của đối tác (hoặc mọi batch khi partnerId = null): approval cũ stale, đã duyệt → về chờ duyệt (AC34). */
export async function invalidateBatches(q: Queryable, ctx: Ctx, scope: { partnerId?: string; batchId?: string }, reason: string): Promise<string[]> {
  const params: unknown[] = [];
  let where = "";
  if (scope.partnerId) {
    params.push(scope.partnerId);
    where += ` AND l.partner_id = $${params.length}`;
  }
  if (scope.batchId) {
    params.push(scope.batchId);
    where += ` AND b.id = $${params.length}`;
  }
  const rows = (await q.query<{ id: string; code: string; state: string }>(
    `SELECT DISTINCT b.id, b.code, b.state FROM payout_batches b JOIN payout_lines l ON l.batch_id = b.id
      WHERE b.historical = false AND b.state IN ('ready','in_review','approved') AND l.status NOT IN ('succeeded','cancelled')${where}`,
    params
  )).rows;
  const out: string[] = [];
  for (const b of rows) {
    await markStale(q, ctx, "payout_batch", b.id, reason);
    const next = b.state === "approved" ? "in_review" : b.state === "ready" ? "draft" : b.state;
    if (next !== b.state) assertTransition("batch", b.state, next);
    await q.query("UPDATE payout_batches SET state = $2, approved_hash = NULL, approver_member_id = NULL, approved_at = NULL, approval_invalidated_reason = $3, updated_at = $4, version = version + 1 WHERE id = $1", [b.id, next, reason, ctx.nowIso()]);
    await ctx.audit(q, { action: "payout_batch.invalidated", object_type: "payout_batch", object_id: b.id, summary: `${b.code}: phê duyệt cũ hết hiệu lực (${reason}); cần duyệt lại`, before: { state: b.state }, after: { state: next } });
    ctx.emit({ to: "tenant", type: "payout.updated", data: { id: b.id } });
    out.push(b.code);
  }
  return out;
}

// ------------------------------------------------------------------ hồ sơ nhận tiền

export async function memberIdsOfPartner(q: Queryable, partnerId: string): Promise<string[]> {
  return (await q.query<{ id: string }>("SELECT id FROM members WHERE partner_id = $1 AND status = 'active'", [partnerId])).rows.map((r) => r.id);
}

export async function memberIdsWithRole(q: Queryable, role: string): Promise<string[]> {
  return (await q.query<{ member_id: string }>("SELECT member_id FROM memberships WHERE status = 'active' AND $1 = ANY(roles)", [role])).rows.map((r) => r.member_id);
}

/** Xác minh hoặc từ chối một phiên bản hồ sơ (người xác minh ≠ người đề nghị kiểm ở route/approval). Audit chỉ fingerprint. */
export async function applyProfileDecision(q: Queryable, ctx: Ctx, profileId: string, decision: "verify" | "reject", reason: string): Promise<{ id: string; state: string; profile_version: number; partner_id: string }> {
  const p = (await q.query<{ id: string; partner_id: string; profile_version: number; state: string; fingerprint: string; requested_by: string; version: number }>("SELECT id, partner_id, profile_version, state, fingerprint, requested_by, version FROM payout_profiles WHERE id = $1", [profileId])).rows[0];
  if (!p) throw new DomainError("NOT_FOUND");
  if (p.requested_by === ctx.member.id) throw new DomainError("SEGREGATION_VIOLATION", "Người đề nghị đổi tài khoản không tự xác minh");
  const to = decision === "verify" ? "verified" : "rejected";
  assertTransition("profile", p.state, to);
  const now = ctx.nowIso();
  if (to === "verified") {
    const prev = (await q.query<{ id: string; state: string; profile_version: number }>("SELECT id, state, profile_version FROM payout_profiles WHERE partner_id = $1 AND id <> $2 AND state IN ('verified','pending_verification')", [p.partner_id, p.id])).rows;
    for (const o of prev) {
      if (o.state === "verified") {
        assertTransition("profile", "verified", "superseded");
        await q.query("UPDATE payout_profiles SET state = 'superseded', decision_reason = $2, version = version + 1 WHERE id = $1", [o.id, `Thay bằng v${p.profile_version} đã xác minh`]);
      } else if (o.profile_version < p.profile_version) {
        await q.query("UPDATE payout_profiles SET state = 'rejected', decision_reason = $2, version = version + 1 WHERE id = $1", [o.id, `Không dùng: đã có v${p.profile_version} được xác minh`]);
      }
    }
  }
  await q.query("UPDATE payout_profiles SET state = $2, verified_by = $3, verified_at = $4, decision_reason = $5, version = version + 1 WHERE id = $1", [p.id, to, ctx.member.id, now, reason]);
  const pend = (await q.query<{ id: string; content_hash: string }>("SELECT id, content_hash FROM approvals WHERE object_type = 'payout_profile' AND object_id = $1 AND state = 'pending'", [p.id])).rows[0];
  if (pend) {
    await q.query("UPDATE approvals SET state = $2, decided_by = $3, decided_at = $4, decision_reason = $5, version = version + 1 WHERE id = $1", [pend.id, to === "verified" ? "approved" : "rejected", ctx.member.id, now, reason]);
    await q.query("INSERT INTO approval_decisions (id, tenant_id, approval_id, decision, content_hash, actor_id, reason, decided_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [newId("apd"), ctx.tenant.id, pend.id, to === "verified" ? "approve" : "reject", pend.content_hash, ctx.member.id, reason, now]);
  }
  await ctx.audit(q, { action: `payout_profile.${to}`, object_type: "payout_profile", object_id: p.id, summary: `${to === "verified" ? "Xác minh độc lập" : "Từ chối"} hồ sơ nhận tiền v${p.profile_version}`, reason, before: { state: p.state }, after: { state: to, profile_version: p.profile_version, fingerprint: p.fingerprint } });
  await ctx.outbox(q, { aggregate_type: "payout_profile", aggregate_id: p.id, aggregate_version: p.version + 1, type: to === "verified" ? "PayoutProfileVerified" : "PayoutProfileRejected", payload: { id: p.id, version: p.version + 1, profile_version: p.profile_version } });
  await notify(q, { tenant_id: ctx.tenant.id, member_ids: await memberIdsOfPartner(q, p.partner_id), category: "payout", kind: `payout_profile.${to}`, title: to === "verified" ? `Tài khoản nhận tiền v${p.profile_version} đã được xác minh` : `Đề nghị tài khoản nhận tiền v${p.profile_version} chưa được chấp nhận`, link: "/p/profile", object_type: "payout_profile", object_id: p.id, actor_member_id: ctx.member.id, at: now });
  ctx.emit({ to: "tenant", type: "payout.updated", data: { id: p.id } });
  return { id: p.id, state: to, profile_version: p.profile_version, partner_id: p.partner_id };
}

registerApprovalHandler("payout_profile", {
  label: "Tài khoản nhận tiền",
  async current(q, a) {
    const p = (await q.query<{ id: string; profile_version: number; fingerprint: string; state: string; version: number }>("SELECT id, profile_version, fingerprint, state, version FROM payout_profiles WHERE id = $1", [a.object_id])).rows[0];
    if (!p || p.state !== "pending_verification") return null;
    return { hash: profileHash(p), revision: p.version };
  },
  async onApproved(q, ctx, a) {
    await applyProfileDecision(q, ctx, a.object_id, "verify", a.decision_reason ?? "Xác minh độc lập");
  },
  async onRejected(q, ctx, a) {
    await applyProfileDecision(q, ctx, a.object_id, "reject", a.decision_reason ?? "Từ chối");
  },
  link: () => "/payouts/profiles"
});

export function profileHash(p: { id: string; profile_version: number; fingerprint: string }): string {
  return contentHash({ profile: p.id, profile_version: p.profile_version, fingerprint: p.fingerprint });
}

// ------------------------------------------------------------------ lệnh chi

registerApprovalHandler("payout_batch", {
  label: "Lệnh chi",
  async current(q, a) {
    const b = await loadBatch(q, a.object_id);
    if (!b || b.state !== "in_review") return null;
    const c = await computeBatch(q, b.id);
    return { hash: c.hash, revision: b.version };
  },
  async authorize(ctx, a) {
    const b = (await ctx.q<{ maker_member_id: string }>("SELECT maker_member_id FROM payout_batches WHERE id = $1", [a.object_id]))[0];
    if (b && b.maker_member_id === ctx.member.id) {
      await ctx.tx((q) => ctx.audit(q, { action: "approval.self_denied", object_type: "payout_batch", object_id: a.object_id, summary: "Người lập đợt chi tự duyệt bị chặn", outcome: "denied" }));
      throw new DomainError("SEGREGATION_VIOLATION");
    }
  },
  async onApproved(q, ctx, a) {
    const b = await loadBatch(q, a.object_id);
    if (!b) throw new DomainError("NOT_FOUND");
    assertTransition("batch", b.state, "approved");
    await q.query("UPDATE payout_batches SET state = 'approved', approver_member_id = $2, approved_hash = $3, approved_at = $4, approval_invalidated_reason = NULL, updated_at = $4, version = version + 1 WHERE id = $1", [b.id, ctx.member.id, a.content_hash, ctx.nowIso()]);
    await ctx.audit(q, { action: "payout_batch.approved", object_type: "payout_batch", object_id: b.id, summary: `Duyệt ${b.code} theo hash ${a.content_hash.slice(7, 19)}`, reason: a.decision_reason, before: { state: b.state }, after: { state: "approved", hash: a.content_hash } });
    await ctx.outbox(q, { aggregate_type: "payout_batch", aggregate_id: b.id, aggregate_version: b.version + 1, type: "PayoutBatchApproved", payload: { id: b.id, version: b.version + 1, content_hash: a.content_hash } });
    await notify(q, { tenant_id: ctx.tenant.id, member_ids: await memberIdsWithRole(q, "finance"), category: "payout", kind: "payout_batch.approved", title: `${b.code} đã duyệt, chờ gửi App 05`, link: `/payouts/${b.code}/review`, object_type: "payout_batch", object_id: b.id, actor_member_id: ctx.member.id, at: ctx.nowIso() });
    ctx.emit({ to: "tenant", type: "payout.updated", data: { id: b.id } });
  },
  async onRejected(q, ctx, a) {
    const b = await loadBatch(q, a.object_id);
    if (!b) throw new DomainError("NOT_FOUND");
    assertTransition("batch", b.state, "rejected");
    // Từ chối duyệt giải phóng reservation trong cùng giao dịch (đặc tả mục 15)
    for (const l of await loadLines(q, b.id)) {
      if (l.status !== "reserved") continue;
      await unreserveLine(q, ctx.tenant.id, l, ctx.member.id, ctx.nowIso(), `Từ chối duyệt ${b.code}`);
      assertTransition("payout_line", "reserved", "cancelled");
      await q.query("UPDATE payout_lines SET status = 'cancelled', updated_at = $2, version = version + 1 WHERE id = $1", [l.id, ctx.nowIso()]);
    }
    await q.query("UPDATE payout_batches SET state = 'rejected', updated_at = $2, version = version + 1 WHERE id = $1", [b.id, ctx.nowIso()]);
    await ctx.audit(q, { action: "payout_batch.rejected", object_type: "payout_batch", object_id: b.id, summary: `Từ chối ${b.code}; đã giải phóng số giữ`, reason: a.decision_reason, before: { state: b.state }, after: { state: "rejected" } });
    await ctx.outbox(q, { aggregate_type: "payout_batch", aggregate_id: b.id, aggregate_version: b.version + 1, type: "PayoutBatchRejected", payload: { id: b.id, version: b.version + 1 } });
    ctx.emit({ to: "tenant", type: "payout.updated", data: { id: b.id } });
  },
  link: (a) => `/payouts/${a.object_id}/review`
});

// ------------------------------------------------------------------ điều chỉnh từ khiếu nại

export interface AdjustmentRow {
  id: string;
  code: string;
  dispute_id: string | null;
  partner_id: string;
  order_line_id: string | null;
  amount_minor: string;
  reason: string;
  evidence_refs: string[];
  state: string;
  content_hash: string;
  maker_member_id: string;
  checker_member_id: string | null;
  decided_at: string | null;
  entry_ids: string[];
  created_at: string;
  version: number;
}

export const ADJ_COLS = "id, code, dispute_id, partner_id, order_line_id, amount_minor::text amount_minor, reason, evidence_refs, state, content_hash, maker_member_id, checker_member_id, decided_at, entry_ids, created_at, version";

export function adjustmentHash(a: { code: string; dispute_id: string | null; partner_id: string; order_line_id: string | null; amount_minor: string; reason: string; evidence_refs: string[] }): string {
  return contentHash({ adjustment: a.code, dispute: a.dispute_id, partner: a.partner_id, line: a.order_line_id, amount: a.amount_minor, currency: "VND", reason: a.reason, evidence: a.evidence_refs });
}

/**
 * Ghi bút toán bù cho điều chỉnh đã duyệt (cấp đối tác, tham chiếu dòng gốc ở source_ref) để không bị lần tính lại của dòng đảo ngược:
 * tăng → Earn vào Khả dụng; giảm → Reverse từ Khả dụng/Đang giữ, phần vượt → Recover (khoản phải thu hồi, không tự rút tiền).
 */
async function postAdjustment(q: Queryable, ctx: Ctx, a: AdjustmentRow): Promise<string[]> {
  const amount = toMinor(a.amount_minor);
  const common = { partner_id: a.partner_id, order_line_id: null, source_ref: a.order_line_id ?? a.code, adjustment_id: a.id, actor_id: ctx.member.id, occurred_at: ctx.nowIso() };
  const codes: string[] = [];
  if (amount > 0n) {
    const e = await postEntry(q, ctx.tenant.id, { ...common, type: "Earn", amount, from_bucket: null, to_bucket: "Available", source_key: `adj:${a.id}:earn`, reason: `Điều chỉnh ${a.code} đã duyệt: ${a.reason}`.slice(0, 300) });
    codes.push(e.code);
    return codes;
  }
  const bal = (await q.query<{ h: string; a: string }>("SELECT holding_minor::text h, available_minor::text a FROM partner_balances WHERE partner_id = $1", [a.partner_id])).rows[0];
  const plan = planReversal({ holding: BigInt(bal?.h ?? "0"), available: BigInt(bal?.a ?? "0"), reserved: 0n, paid: 1n << 60n }, -amount);
  for (const p of plan.entries) {
    const e = await postEntry(q, ctx.tenant.id, { ...common, type: p.type, amount: p.amount, from_bucket: p.from_bucket, to_bucket: p.to_bucket, source_key: `adj:${a.id}:${p.type.toLowerCase()}:${p.from_bucket ?? p.to_bucket}`, reason: `Điều chỉnh ${a.code} đã duyệt: ${a.reason}`.slice(0, 300) });
    codes.push(e.code);
    if (p.type === "Recover" && !e.duplicate) {
      await q.query("INSERT INTO recoverables (id, tenant_id, code, partner_id, order_line_id, refund_ref, entry_id, amount_minor, treatment, state, note, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'pending_decision','open',$9,$10)", [newId("rcv"), ctx.tenant.id, await nextCode(q, ctx.tenant.id, "RCV"), a.partner_id, a.order_line_id, a.code, e.id, p.amount.toString(), "Điều chỉnh giảm vượt số chưa chi: chờ quyết định thu hồi/bù trừ theo thoả thuận", ctx.nowIso()]);
    }
  }
  return codes;
}

registerApprovalHandler("adjustment", {
  label: "Điều chỉnh hoa hồng",
  async current(q, a) {
    const r = (await q.query<AdjustmentRow>(`SELECT ${ADJ_COLS} FROM adjustments WHERE id = $1`, [a.object_id])).rows[0];
    if (!r || r.state !== "pending") return null;
    return { hash: adjustmentHash(r), revision: r.version };
  },
  async onApproved(q, ctx, ap) {
    const a = (await q.query<AdjustmentRow>(`SELECT ${ADJ_COLS} FROM adjustments WHERE id = $1`, [ap.object_id])).rows[0];
    assertTransition("adjustment", a.state, "approved");
    const codes = await postAdjustment(q, ctx, a);
    const ids = (await q.query<{ id: string }>("SELECT id FROM commission_entries WHERE code = ANY($1)", [codes])).rows.map((r) => r.id);
    await q.query("UPDATE adjustments SET state = 'approved', checker_member_id = $2, decided_at = $3, entry_ids = $4, version = version + 1 WHERE id = $1", [a.id, ctx.member.id, ctx.nowIso(), ids]);
    if (a.dispute_id) await q.query("UPDATE disputes SET hold_minor = NULL, ledger_impact = $2, updated_at = $3, version = version + 1 WHERE id = $1", [a.dispute_id, `Đã ghi bút toán bù ${codes.join(", ")} theo ${a.code} (duyệt độc lập)`, ctx.nowIso()]);
    await ctx.audit(q, { action: "adjustment.approved", object_type: "adjustment", object_id: a.id, summary: `Duyệt ${a.code} ${a.amount_minor} đ; bút toán ${codes.join(", ")}`, reason: ap.decision_reason, after: { state: "approved", entries: codes } });
    await ctx.outbox(q, { aggregate_type: "adjustment", aggregate_id: a.id, aggregate_version: a.version + 1, type: "CommissionAdjusted", payload: { id: a.id, version: a.version + 1, entries: codes } });
    ctx.emit({ to: "tenant", type: "commission.updated", data: { id: a.id } });
    ctx.emit({ to: "tenant", type: "dispute.updated", data: { id: a.dispute_id } });
  },
  async onRejected(q, ctx, ap) {
    const a = (await q.query<AdjustmentRow>(`SELECT ${ADJ_COLS} FROM adjustments WHERE id = $1`, [ap.object_id])).rows[0];
    assertTransition("adjustment", a.state, "rejected");
    await q.query("UPDATE adjustments SET state = 'rejected', checker_member_id = $2, decided_at = $3, version = version + 1 WHERE id = $1", [a.id, ctx.member.id, ctx.nowIso()]);
    if (a.dispute_id) await q.query("UPDATE disputes SET hold_minor = NULL, ledger_impact = $2, updated_at = $3, version = version + 1 WHERE id = $1", [a.dispute_id, `Điều chỉnh ${a.code} bị từ chối; sổ không đổi`, ctx.nowIso()]);
    await ctx.audit(q, { action: "adjustment.rejected", object_type: "adjustment", object_id: a.id, summary: `Từ chối ${a.code}; sổ không đổi`, reason: ap.decision_reason });
    ctx.emit({ to: "tenant", type: "dispute.updated", data: { id: a.dispute_id } });
  },
  link: (a) => `/disputes?adjustment=${a.object_id}`
});
