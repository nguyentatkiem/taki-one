/**
 * G2 · CHÍNH SÁCH HOA HỒNG CÓ PHIÊN BẢN (đặc tả mục 4, 15, 16; AC08, AC09).
 *
 * - rule_json là cấu hình có schema (zPolicyRule), không phải đoạn văn. Hash nội dung = contentHash(rule_json) (khoá sắp xếp).
 * - Luồng: Draft → Review (gửi duyệt, approval "policy_version") → owner duyệt (step-up, người đề xuất không tự duyệt)
 *   → Publish (PolicyPublish {version, content_hash, effective_from}) → Scheduled → Active (tới effective_from) → Retired (tới effective_to).
 * - Không chồng hiệu lực cùng scope_key: kiểm trước ở ứng dụng (POLICY_OVERLAP kèm danh sách bản chồng), trigger DB là chốt chặn cuối.
 *   Lệnh hợp lệ `end_previous: true` kết thúc bản đang hiệu lực tại effective_from của bản mới TRONG CÙNG transaction.
 * - Phát hành chỉ áp dụng đơn tương lai (effective_from ≥ hiện tại). Đơn đã xác nhận giữ policy đã ghim (engine.policyAt tại order_confirmed_at).
 * - Mô phỏng (simulatePolicy) liệt kê từng đơn bị ảnh hưởng, KHÔNG ghi sổ.
 */
import type { Queryable } from "@taki/db";
import { DomainError, zBps, zMinor } from "@taki/contracts";
import { CommissionInputError, assertTransition, commissionTarget, newId } from "@taki/domain";
import { contentHash } from "@taki/domain/server";
import { registerSchedulerTick, writeAudit, writeOutbox } from "@taki/runtime";
import { z } from "zod";
import type { Ctx } from "../context";
import { iso } from "../http";
import { registerApprovalHandler } from "./approvals";
import { blockingReason } from "./ledger";
import { notify } from "./notify";

export const ATTRIBUTION_PRIORITY = ["accepted_protected_lead", "valid_coupon", "last_eligible_click"] as const;
export const MATURITY_REQUIRES = ["confirmed_receipt_allocation", "service_eligibility", "configured_hold_elapsed", "no_blocking_case"] as const;

/** Schema rule_json (POL-01 v1 là mẫu). Mọi tỷ lệ là bps nguyên, tiền là số nguyên đồng; không có trường văn bản tự do ảnh hưởng phép tính. */
export const zPolicyRule = z.strictObject({
  commission_type: z.literal("percentage"),
  rate_bps: zBps,
  base: z.literal("collected_eligible_line_value"),
  rounding: z.literal("half_up_cumulative"),
  snapshot_at: z.literal("order_confirmed_at"),
  exclude: z.array(z.enum(["tax", "shipping", "ineligible_lines"])).max(3),
  attribution_priority: z
    .array(z.enum(ATTRIBUTION_PRIORITY))
    .min(1)
    .max(3)
    .refine((a) => new Set(a).size === a.length, "Thứ tự ưu tiên không được lặp"),
  lead_protection_days: z.number().int().min(1).max(365),
  click_window_days: z.number().int().min(1).max(365),
  max_recipients_per_line: z.literal(1, { message: "MVP: một người hưởng mỗi dòng" }),
  tier_policy: z.literal("previous_period_for_next_period"),
  hold_days: z.number().int().min(0).max(365).nullable(),
  cap_per_order_minor: zMinor.nullable(),
  maturity_requires: z.array(z.enum(MATURITY_REQUIRES)).max(4),
  tax_configuration: z.null({ message: "Thuế/khấu trừ cấu hình ở thiết lập chi trả, không ghi cứng trong chính sách" }),
  payout_minimum: zMinor.nullable(),
  note: z.string().trim().max(500).optional()
});
export type PolicyRule = z.infer<typeof zPolicyRule>;

export interface PolicyVersionRow {
  id: string;
  policy_code: string;
  version: number;
  program_id: string;
  scope_key: string;
  title: string;
  state: string;
  rule_json: any;
  content_hash: string;
  effective_from: Date | string | null;
  effective_to: Date | string | null;
  demo_only: boolean;
  proposed_by: string | null;
  approved_by: string | null;
  approved_at: Date | string | null;
  change_note: string | null;
  created_at: Date | string;
  updated_at: Date | string;
  row_version: number;
}

export function ruleHash(rule: unknown): string {
  return contentHash(rule);
}

export function versionDto(v: PolicyVersionRow) {
  return {
    id: v.id,
    policy_code: v.policy_code,
    version: Number(v.version),
    label: `${v.policy_code} v${v.version}`,
    program_id: v.program_id,
    scope_key: v.scope_key,
    title: v.title,
    state: v.state,
    rule_json: v.rule_json,
    content_hash: v.content_hash,
    effective_from: iso(v.effective_from),
    effective_to: iso(v.effective_to),
    demo_only: v.demo_only,
    proposed_by: v.proposed_by,
    approved_by: v.approved_by,
    approved_at: iso(v.approved_at),
    change_note: v.change_note,
    created_at: iso(v.created_at),
    updated_at: iso(v.updated_at),
    row_version: Number(v.row_version)
  };
}

/** Phiên bản theo id (pol_…) hoặc "POL-01" (bản mới nhất) hoặc "POL-01:v2". Gọi NGOÀI transaction. */
export async function loadVersion(ctx: Ctx, ref: string): Promise<PolicyVersionRow> {
  const m = /^(.+):v(\d+)$/.exec(ref);
  const row = m
    ? (await ctx.q<PolicyVersionRow>("SELECT * FROM policy_versions WHERE policy_code = $1 AND version = $2", [m[1], Number(m[2])]))[0]
    : (await ctx.q<PolicyVersionRow>("SELECT * FROM policy_versions WHERE id = $1 OR policy_code = $1 ORDER BY version DESC LIMIT 1", [ref]))[0];
  if (!row) throw new DomainError("NOT_FOUND");
  return row;
}

/** Bản chồng hiệu lực cùng scope (scheduled/active) với khoảng [from, to). */
export async function findOverlaps(q: Queryable, scopeKey: string, excludeId: string, fromIso: string, toIso: string | null): Promise<PolicyVersionRow[]> {
  return (
    await q.query<PolicyVersionRow>(
      "SELECT * FROM policy_versions WHERE scope_key = $1 AND id <> $2 AND state IN ('scheduled','active') AND tstzrange(effective_from, effective_to, '[)') && tstzrange($3::timestamptz, $4::timestamptz, '[)') ORDER BY effective_from",
      [scopeKey, excludeId, fromIso, toIso]
    )
  ).rows;
}

/** Chuyển trạng thái theo thời gian: scheduled → active khi tới effective_from; active/scheduled → retired khi qua effective_to. */
export async function syncPolicyStates(q: Queryable, tenantId: string, atIso: string, actorId = "system:scheduler", traceId = "trc_policy_sync"): Promise<{ activated: string[]; retired: string[] }> {
  const retired: string[] = [];
  const activated: string[] = [];
  const ending = (await q.query<PolicyVersionRow>("SELECT * FROM policy_versions WHERE state IN ('scheduled','active') AND effective_to IS NOT NULL AND effective_to <= $1", [atIso])).rows;
  for (const v of ending) {
    assertTransition("policy", v.state, "retired");
    await q.query("UPDATE policy_versions SET state = 'retired', updated_at = $2, row_version = row_version + 1 WHERE id = $1", [v.id, atIso]);
    await writeAudit(q, { tenant_id: tenantId, actor_id: actorId, actor_type: "system", action: "policy.retired", object_type: "policy_version", object_id: v.id, summary: `${v.policy_code} v${v.version} hết hiệu lực từ ${iso(v.effective_to)}`, trace_id: traceId, at: atIso });
    await writeOutbox(q, { tenant_id: tenantId, aggregate_type: "policy_version", aggregate_id: v.id, aggregate_version: Number(v.row_version) + 1, type: "PolicyRetired", payload: { id: v.id, policy_code: v.policy_code, version: Number(v.version) }, correlation_id: traceId, at: atIso });
    retired.push(v.id);
  }
  const starting = (await q.query<PolicyVersionRow>("SELECT * FROM policy_versions WHERE state = 'scheduled' AND effective_from <= $1 AND (effective_to IS NULL OR effective_to > $1)", [atIso])).rows;
  for (const v of starting) {
    assertTransition("policy", "scheduled", "active");
    await q.query("UPDATE policy_versions SET state = 'active', updated_at = $2, row_version = row_version + 1 WHERE id = $1", [v.id, atIso]);
    await writeAudit(q, { tenant_id: tenantId, actor_id: actorId, actor_type: "system", action: "policy.activated", object_type: "policy_version", object_id: v.id, summary: `${v.policy_code} v${v.version} bắt đầu hiệu lực`, trace_id: traceId, at: atIso });
    await writeOutbox(q, { tenant_id: tenantId, aggregate_type: "policy_version", aggregate_id: v.id, aggregate_version: Number(v.row_version) + 1, type: "PolicyActivated", payload: { id: v.id, policy_code: v.policy_code, version: Number(v.version) }, correlation_id: traceId, at: atIso });
    activated.push(v.id);
  }
  return { activated, retired };
}

registerSchedulerTick(async (deps) => {
  const tenants = (await deps.db.system.query<{ id: string }>("SELECT id FROM tenants WHERE status = 'active'")).rows;
  for (const t of tenants) await deps.db.tenantTx(t.id, (q) => syncPolicyStates(q, t.id, deps.clock.nowIso()));
});

/** Thành viên có vai trò (đọc memberships trong tenant hiện tại). */
export async function membersWithRole(q: Queryable, role: string): Promise<string[]> {
  return (await q.query<{ member_id: string }>("SELECT member_id FROM memberships WHERE status = 'active' AND kind = 'employee' AND $1 = ANY(roles)", [role])).rows.map((r) => r.member_id);
}

registerApprovalHandler("policy_version", {
  label: "Phiên bản chính sách hoa hồng",
  async current(q, a) {
    const r = (await q.query<{ content_hash: string; row_version: number; state: string }>("SELECT content_hash, row_version, state FROM policy_versions WHERE id = $1", [a.object_id])).rows[0];
    if (!r || r.state !== "review") return null;
    return { hash: r.content_hash, revision: Number(r.row_version) };
  },
  async onApproved(q, ctx, a) {
    const v = (await q.query<PolicyVersionRow>("SELECT * FROM policy_versions WHERE id = $1", [a.object_id])).rows[0];
    await q.query("UPDATE policy_versions SET approved_by = $2, approved_at = $3, updated_at = $3, row_version = row_version + 1 WHERE id = $1", [a.object_id, ctx.member.id, ctx.nowIso()]);
    await ctx.outbox(q, { aggregate_type: "policy_version", aggregate_id: a.object_id, aggregate_version: Number(v.row_version) + 1, type: "PolicyApproved", payload: { id: a.object_id, content_hash: a.content_hash } });
    if (v.proposed_by) await notify(q, { tenant_id: ctx.tenant.id, member_ids: [v.proposed_by], category: "policy", kind: "policy.approved", title: `${v.policy_code} v${v.version} đã được duyệt, chờ phát hành`, link: `/policies/${v.policy_code}`, object_type: "policy_version", object_id: v.id, actor_member_id: ctx.member.id, at: ctx.nowIso() });
    ctx.emit({ to: "tenant", type: "policy.updated", data: { id: a.object_id } });
  },
  async onRejected(q, ctx, a) {
    const v = (await q.query<PolicyVersionRow>("SELECT * FROM policy_versions WHERE id = $1", [a.object_id])).rows[0];
    assertTransition("policy", v.state, "rejected");
    await q.query("UPDATE policy_versions SET state = 'rejected', updated_at = $2, row_version = row_version + 1 WHERE id = $1", [a.object_id, ctx.nowIso()]);
    await ctx.outbox(q, { aggregate_type: "policy_version", aggregate_id: a.object_id, aggregate_version: Number(v.row_version) + 1, type: "PolicyRejected", payload: { id: a.object_id } });
    if (v.proposed_by) await notify(q, { tenant_id: ctx.tenant.id, member_ids: [v.proposed_by], category: "policy", kind: "policy.rejected", title: `${v.policy_code} v${v.version} bị từ chối`, link: `/policies/${v.policy_code}`, object_type: "policy_version", object_id: v.id, actor_member_id: ctx.member.id, at: ctx.nowIso() });
    ctx.emit({ to: "tenant", type: "policy.updated", data: { id: a.object_id } });
  },
  link: (a) => `/policies/${a.object_id}`
});

// ---------------------------------------------------------------- Phép tính minh hoạ (M08) và mô phỏng

const sumText = async (q: Queryable, table: "receipt_allocations" | "refund_allocations", lineId: string) =>
  BigInt((await q.query<{ s: string }>(`SELECT COALESCE(sum(amount_minor),0)::text s FROM ${table} WHERE order_line_id = $1`, [lineId])).rows[0].s);

/**
 * Phép tính một dòng theo policy đã ghim (M08 "Kết quả mô phỏng O-004"): cơ sở thu, hoàn, cơ sở ròng, target, đã ghi trước hoàn, bút toán cần ghi,
 * và đối chiếu sổ hiện tại. Chỉ đọc.
 */
export async function workedExample(q: Queryable, lineId: string) {
  const line = (await q.query<any>("SELECT ol.id, ol.order_id, ol.partner_id, ol.eligible_value_minor::text AS e, ol.rate_bps, ol.policy_version_id, pv.policy_code, pv.version AS policy_version, ol.attribution_state, ol.order_status FROM order_lines ol LEFT JOIN policy_versions pv ON pv.id = ol.policy_version_id WHERE ol.id = $1", [lineId])).rows[0];
  if (!line) throw new DomainError("NOT_FOUND");
  const E = BigInt(line.e);
  const C = await sumText(q, "receipt_allocations", lineId);
  const R = await sumText(q, "refund_allocations", lineId);
  const rate = line.rate_bps === null ? null : Number(line.rate_bps);
  const firstRefund = (await q.query<{ at: Date | null }>("SELECT min(confirmed_at) AS at FROM refund_allocations WHERE order_line_id = $1", [lineId])).rows[0]?.at ?? null;
  const entries = (await q.query<{ code: string; type: string; amount_minor: string; occurred_at: Date; from_bucket: string | null; to_bucket: string | null; source_ref: string | null }>("SELECT code, type, amount_minor::text, occurred_at, from_bucket, to_bucket, source_ref FROM commission_entries WHERE order_line_id = $1 ORDER BY occurred_at, created_at, code", [lineId])).rows;
  const signed = (e: { type: string; amount_minor: string }) => (e.type === "Earn" ? BigInt(e.amount_minor) : e.type === "Reverse" || e.type === "Recover" ? -BigInt(e.amount_minor) : 0n);
  const ledgerNet = entries.reduce((s, e) => s + signed(e), 0n);
  const before = firstRefund ? entries.filter((e) => new Date(e.occurred_at).getTime() < new Date(firstRefund).getTime()).reduce((s, e) => s + signed(e), 0n) : ledgerNet;
  const full = (await q.query("SELECT * FROM order_lines WHERE id = $1", [lineId])).rows[0];
  const block = await blockingReason(q, full);
  let target: bigint | null = null;
  let basis: bigint | null = null;
  let exception: string | null = null;
  const capped = E < C ? E : C;
  if (rate !== null) {
    try {
      const r = commissionTarget({ eligible: E, collected: C, refunded: R, rateBps: rate });
      target = r.target;
      basis = r.basis;
    } catch (e) {
      if (e instanceof CommissionInputError) exception = e.message;
      else throw e;
    }
  }
  const needed = target === null ? null : target - before;
  return {
    line_id: line.id,
    order_id: line.order_id,
    partner_id: line.partner_id,
    policy: line.policy_code ? `${line.policy_code} v${line.policy_version}` : null,
    policy_version_id: line.policy_version_id,
    rate_bps: rate,
    eligible_minor: E.toString(),
    collected_minor: C.toString(),
    collected_capped_minor: capped.toString(),
    refunded_minor: R.toString(),
    basis_minor: basis === null ? null : basis.toString(),
    target_minor: target === null ? null : target.toString(),
    recorded_before_refund_minor: before.toString(),
    entry_needed_minor: needed === null ? null : needed.toString(),
    ledger_net_minor: ledgerNet.toString(),
    matches: target !== null && block === null ? ledgerNet === target : null,
    blocked_reason: block?.label ?? null,
    exception,
    first_refund_at: iso(firstRefund),
    entries: entries.map((e) => ({ code: e.code, type: e.type, amount_minor: e.amount_minor, from_bucket: e.from_bucket, to_bucket: e.to_bucket, source_ref: e.source_ref, occurred_at: iso(e.occurred_at) })),
    formula: "B = max(0, min(E, C) − R); target = làm tròn half up (B × tỷ lệ / 10000); bút toán = target − số đã ghi"
  };
}

export interface SimulatedLine {
  line_id: string;
  order_id: string;
  partner_id: string | null;
  pinned_policy: string | null;
  pinned_rate_bps: number | null;
  eligible_minor: string;
  collected_minor: string;
  refunded_minor: string;
  basis_minor: string | null;
  current_target_minor: string | null;
  simulated_target_minor: string | null;
  difference_minor: string | null;
  ledger_net_minor: string;
  status: "pinned_no_change" | "pinned_would_differ" | "blocked" | "exception";
  note: string;
}

/**
 * Mô phỏng phiên bản (hoặc rule nháp chưa lưu) trên các dòng thuộc chương trình trong phạm vi người xem.
 * Đơn đã xác nhận giữ policy đã ghim: cột "nếu hồi tố" chỉ để thấy chênh lệch; sổ KHÔNG đổi.
 */
export async function simulatePolicy(q: Queryable, args: { programId: string; rateBps: number; partnerIds: "all" | string[]; orderIds?: string[] | null; versionLabel: string }) {
  const rows = (
    await q.query<any>(
      `SELECT ol.*, ol.eligible_value_minor::text AS e, pv.policy_code, pv.version AS policy_version,
              (SELECT COALESCE(sum(amount_minor),0)::text FROM receipt_allocations ra WHERE ra.order_line_id = ol.id) AS c,
              (SELECT COALESCE(sum(amount_minor),0)::text FROM refund_allocations rf WHERE rf.order_line_id = ol.id) AS r,
              (SELECT COALESCE(sum(earned_net_minor),0)::text FROM line_balances lb WHERE lb.order_line_id = ol.id) AS net
         FROM order_lines ol JOIN policy_versions pv ON pv.id = ol.policy_version_id
        WHERE pv.program_id = $1 ORDER BY ol.order_id, ol.line_no`,
      [args.programId]
    )
  ).rows.filter((r) => (args.partnerIds === "all" ? true : r.partner_id && args.partnerIds.includes(r.partner_id))).filter((r) => (args.orderIds?.length ? args.orderIds.includes(r.order_id) || args.orderIds.includes(r.id) : true));
  const lines: SimulatedLine[] = [];
  let curTotal = 0n;
  let simTotal = 0n;
  for (const r of rows) {
    const E = BigInt(r.e);
    const C = BigInt(r.c);
    const R = BigInt(r.r);
    const base = { line_id: r.id, order_id: r.order_id, partner_id: r.partner_id, pinned_policy: `${r.policy_code} v${r.policy_version}`, pinned_rate_bps: r.rate_bps === null ? null : Number(r.rate_bps), eligible_minor: E.toString(), collected_minor: C.toString(), refunded_minor: R.toString(), ledger_net_minor: String(r.net) };
    const block = await blockingReason(q, r);
    if (block) {
      lines.push({ ...base, basis_minor: null, current_target_minor: null, simulated_target_minor: null, difference_minor: null, status: "blocked", note: `${block.label}: không phát sinh hoa hồng ở cả hai phiên bản` });
      continue;
    }
    try {
      const cur = commissionTarget({ eligible: E, collected: C, refunded: R, rateBps: Number(r.rate_bps) });
      const sim = commissionTarget({ eligible: E, collected: C, refunded: R, rateBps: args.rateBps });
      const diff = sim.target - cur.target;
      curTotal += cur.target;
      simTotal += sim.target;
      lines.push({
        ...base,
        basis_minor: cur.basis.toString(),
        current_target_minor: cur.target.toString(),
        simulated_target_minor: sim.target.toString(),
        difference_minor: diff.toString(),
        status: diff === 0n ? "pinned_no_change" : "pinned_would_differ",
        note: diff === 0n ? `Đã ghim ${base.pinned_policy}; không chênh lệch` : `Đã ghim ${base.pinned_policy}: giữ nguyên, ${args.versionLabel} chỉ áp dụng đơn xác nhận từ ngày hiệu lực (không hồi tố)`
      });
    } catch (e) {
      if (!(e instanceof CommissionInputError)) throw e;
      lines.push({ ...base, basis_minor: null, current_target_minor: null, simulated_target_minor: null, difference_minor: null, status: "exception", note: e.message });
    }
  }
  return {
    version: args.versionLabel,
    rate_bps: args.rateBps,
    lines,
    totals: {
      lines: lines.length,
      would_differ: lines.filter((l) => l.status === "pinned_would_differ").length,
      blocked: lines.filter((l) => l.status === "blocked").length,
      current_target_minor: curTotal.toString(),
      simulated_target_minor: simTotal.toString(),
      difference_if_retroactive_minor: (simTotal - curTotal).toString(),
      applied_to_ledger_minor: "0"
    },
    note: "Mô phỏng không ghi sổ. Phát hành mới chỉ áp dụng đơn xác nhận từ ngày hiệu lực; đơn đã ghim giữ tỷ lệ cũ trừ khi có quy trình điều chỉnh hồi tố riêng được phê duyệt."
  };
}

/** Bản đang hiệu lực của chương trình tại thời điểm (theo khoảng hiệu lực, không phụ thuộc job đổi trạng thái). */
export async function effectiveVersion(q: Queryable, programId: string, atIso: string): Promise<PolicyVersionRow | null> {
  return (await q.query<PolicyVersionRow>("SELECT * FROM policy_versions WHERE program_id = $1 AND state IN ('active','scheduled','retired') AND effective_from <= $2 AND (effective_to IS NULL OR effective_to > $2) ORDER BY effective_from DESC LIMIT 1", [programId, atIso])).rows[0] ?? null;
}

export function newPolicyVersionId(): string {
  return newId("pol");
}
