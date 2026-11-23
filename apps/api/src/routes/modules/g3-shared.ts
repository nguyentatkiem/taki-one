/**
 * G3 · tiện ích dùng chung cho route pipeline/cơ hội (chỉ nhóm G3 dùng). Đọc dữ liệu NGOÀI ctx.tx; tính toán thuần ở đây.
 * - Điều kiện giai đoạn hiển thị (batchFacts) dùng cùng quy tắc với opportunityFacts của lib/crm.ts; máy chủ luôn kiểm lại khi chuyển.
 * - Thanh toán CHỈ ĐỌC từ order_links + payment_snapshots (nguồn tài chính); thắng KHÔNG đồng nghĩa đã thu (AC13).
 */
import type { Queryable } from "@taki/db";
import { DomainError, OPPORTUNITY_STATUS_LABELS, QUOTE_STATUS_LABELS } from "@taki/contracts";
import { collectionLabel, D, dstr, localParts, missingCriteria, opportunityRisks, periodBounds, STAGE_CRITERIA, type OpportunityFacts } from "@taki/domain";
import type { Ctx } from "../../context";
import { dateStr, iso, money } from "../../http";
import type { MemberLite } from "../../lib/common";

export interface StageRow { id: string; pipeline_id: string; key: string; name: string; position: number; probability: string; entry_criteria: string[]; is_won: boolean; is_lost: boolean; active: boolean; retired_at: string | null; version: number }
export interface PipelineRow { id: string; code: string; name: string; kind: string; require_next_action: boolean; config_version: number; active: boolean; version: number }

/** Truy vấn ngoài transaction dưới dạng Queryable (cho hàm lib nhận q). */
export function ctxQ(ctx: Ctx): Queryable {
  return { query: async (sql, params) => ({ rows: await ctx.q(sql, params) }) } as Queryable;
}

export function criteriaView(keys: string[]): { key: string; label: string }[] {
  return keys.map((k) => ({ key: k, label: (STAGE_CRITERIA as Record<string, string>)[k] ?? k }));
}

export async function loadPipelines(ctx: Ctx): Promise<PipelineRow[]> {
  return ctx.q<PipelineRow>("SELECT id, code, name, kind, require_next_action, config_version, active, version FROM pipelines WHERE active ORDER BY code");
}

export async function loadStages(ctx: Ctx, pipelineIds?: string[]): Promise<StageRow[]> {
  const rows = pipelineIds
    ? await ctx.q<any>("SELECT id, pipeline_id, key, name, position, probability::text AS probability, entry_criteria, is_won, is_lost, active, retired_at, version FROM pipeline_stages WHERE pipeline_id = ANY($1) ORDER BY pipeline_id, position", [pipelineIds])
    : await ctx.q<any>("SELECT id, pipeline_id, key, name, position, probability::text AS probability, entry_criteria, is_won, is_lost, active, retired_at, version FROM pipeline_stages ORDER BY pipeline_id, position");
  return rows.map((s) => ({ ...s, probability: money(s.probability) ?? "0", retired_at: iso(s.retired_at), entry_criteria: s.entry_criteria ?? [] }));
}

export function stageView(s: StageRow) {
  return { id: s.id, key: s.key, name: s.name, position: s.position, probability: s.probability, is_won: s.is_won, is_lost: s.is_lost, active: s.active, entry_criteria: criteriaView(s.entry_criteria) };
}

/** Giai đoạn mở đầu tiên của pipeline (vị trí nhỏ nhất, không thắng/mất, đang dùng). */
export function firstOpenStage(stages: StageRow[]): StageRow | undefined {
  return stages.filter((s) => s.active && !s.is_won && !s.is_lost).sort((a, b) => a.position - b.position)[0];
}

export function daysSince(at: string | null, nowIso: string): number | null {
  if (!at) return null;
  return Math.max(0, Math.floor((Date.parse(nowIso) - Date.parse(at)) / 86_400_000));
}

export interface QuoteVersionLite { opportunity_id: string; quote_id: string; quote_code: string; id: string; version_no: number; status: string; valid_until: string | null; net_before_tax: string | null; discount_pct: string | null; discount_total: string | null; subtotal: string | null; total: string | null; tax_state: string; approval_tier: string; submitted_at: string | null; issued_at: string | null; accepted_at: string | null; created_at: string | null; acceptance_evidence: unknown; current_version_id: string | null }

export async function loadQuoteVersions(ctx: Ctx, oppIds: string[]): Promise<QuoteVersionLite[]> {
  if (!oppIds.length) return [];
  const rows = await ctx.q<any>(
    `SELECT qu.opportunity_id, qu.id AS quote_id, qu.code AS quote_code, qu.current_version_id, qv.id, qv.version_no, qv.status, qv.valid_until::text AS valid_until, qv.net_before_tax::text AS net_before_tax, qv.discount_pct::text AS discount_pct,
            qv.discount_total::text AS discount_total, qv.subtotal::text AS subtotal, qv.total::text AS total, qv.tax_state, qv.approval_tier, qv.submitted_at, qv.issued_at, qv.accepted_at, qv.created_at, qv.acceptance_evidence
       FROM quotes qu JOIN quote_versions qv ON qv.quote_id = qu.id WHERE qu.opportunity_id = ANY($1) ORDER BY qu.code, qv.version_no`,
    [oppIds]
  );
  return rows.map((r) => ({ ...r, valid_until: dateStr(r.valid_until), net_before_tax: money(r.net_before_tax), discount_pct: money(r.discount_pct), discount_total: money(r.discount_total), subtotal: money(r.subtotal), total: money(r.total), submitted_at: iso(r.submitted_at), issued_at: iso(r.issued_at), accepted_at: iso(r.accepted_at), created_at: iso(r.created_at) }));
}

/** Dữ kiện điều kiện giai đoạn (cùng quy tắc opportunityFacts của lib/crm.ts) từ dữ liệu đã tải. */
export function factsOf(o: Record<string, any>, quotes: QuoteVersionLite[], today: string): OpportunityFacts {
  const qv = quotes.filter((q) => q.opportunity_id === o.id && ["approved", "issued", "accepted"].includes(q.status));
  return {
    next_action: o.next_action ?? null,
    next_action_due_at: iso(o.next_action_due_at),
    amount: o.amount === null || o.amount === undefined ? null : String(o.amount),
    expected_close_date: dateStr(o.expected_close_date),
    need: o.need ?? null,
    product_interest: o.product_interest ?? null,
    decision_maker_contact_id: o.decision_maker_contact_id ?? null,
    decision_maker_state: o.decision_maker_state ?? null,
    has_valid_quote: qv.some((v) => v.status === "accepted" || !v.valid_until || v.valid_until >= today),
    has_acceptance_evidence: qv.some((v) => v.status === "accepted") || Boolean(o.won_evidence && o.won_evidence.approved_by)
  };
}

export function risksOf(ctx: Ctx, o: Record<string, any>) {
  return opportunityRisks(
    { status: o.status, stage_entered_at: iso(o.stage_entered_at), next_action: o.next_action ?? null, next_action_due_at: iso(o.next_action_due_at), expected_close_date: dateStr(o.expected_close_date), last_customer_reply_at: iso(o.last_customer_reply_at) },
    ctx.nowIso(),
    ctx.today(),
    Number(ctx.setting("stage_age_limit_days", 14)),
    Number(ctx.setting("silent_customer_days", 7))
  );
}

/** Nhãn thu tiền (chỉ đọc). Trạng thái lấy từ order_links + payment_snapshots của nguồn tài chính. */
export const COLLECTION_LABELS: Record<string, string> = {
  no_order: "Chưa có đơn hàng",
  order_pending: "Đơn hàng đang chờ tạo",
  needs_reconcile: "Đơn hàng cần đối soát",
  cancelled: "Đơn hàng đã huỷ",
  not_linked: "Chưa liên kết thanh toán",
  unpaid: "Chưa thu",
  partial: "Thu một phần",
  paid: "Đã thu đủ",
  overpaid: "Thu vượt, cần đối soát"
};

export interface Collection {
  state: string;
  label: string;
  read_only: true;
  source: string;
  order: { id: string; external_order_id: string | null; status: string; order_total: string | null; currency: string; due_date: string | null; closure_id: string | null } | null;
  payment: { gross_received: string; refunded: string; net_received: string; outstanding: string | null; as_of: string | null; aggregate_version: number; incomplete: boolean } | null;
}

export async function loadCollections(ctx: Ctx, oppIds: string[]): Promise<Map<string, Collection>> {
  const out = new Map<string, Collection>();
  if (!oppIds.length) return out;
  const links = await ctx.q<any>(
    `SELECT ol.id, ol.opportunity_id, ol.closure_id, ol.external_order_id, ol.status, ol.order_total::text AS order_total, ol.currency, ol.due_date::text AS due_date, ol.requested_at,
            ps.order_total::text AS ps_order_total, ps.gross_received::text AS gross_received, ps.refunded::text AS refunded, ps.net_received::text AS net_received, ps.outstanding::text AS outstanding,
            ps.cancelled AS ps_cancelled, ps.as_of, ps.aggregate_version, ps.gaps, ps.source_system
       FROM order_links ol LEFT JOIN payment_snapshots ps ON ps.order_link_id = ol.id
      WHERE ol.opportunity_id = ANY($1) ORDER BY ol.requested_at DESC`,
    [oppIds]
  );
  for (const id of oppIds) {
    const mine = links.filter((l) => l.opportunity_id === id);
    const l = mine.find((x) => x.status !== "cancelled") ?? mine[0];
    if (!l) {
      out.set(id, { state: "no_order", label: COLLECTION_LABELS.no_order, read_only: true, source: "Hệ thống đơn hàng và tài chính (chỉ đọc)", order: null, payment: null });
      continue;
    }
    const orderTotal = money(l.ps_order_total ?? l.order_total);
    const order = { id: l.id, external_order_id: l.external_order_id ?? null, status: l.status, order_total: orderTotal, currency: l.currency ?? "VND", due_date: dateStr(l.due_date), closure_id: l.closure_id ?? null };
    let state: string;
    let payment: Collection["payment"] = null;
    if (l.status === "cancelled" || l.ps_cancelled) state = "cancelled";
    else if (l.status === "needs_reconcile" || l.status === "failed") state = "needs_reconcile";
    else if (l.status === "requested") state = "order_pending";
    else {
      if (l.gross_received !== null && l.gross_received !== undefined) {
        payment = { gross_received: money(l.gross_received) ?? "0", refunded: money(l.refunded) ?? "0", net_received: money(l.net_received) ?? "0", outstanding: money(l.outstanding), as_of: iso(l.as_of), aggregate_version: Number(l.aggregate_version ?? 0), incomplete: Array.isArray(l.gaps) && l.gaps.length > 0 };
      }
      state = collectionLabel(orderTotal === null ? null : { order_total: orderTotal, net_received: payment?.net_received ?? "0" });
    }
    out.set(id, { state, label: COLLECTION_LABELS[state] ?? state, read_only: true, source: "Hệ thống đơn hàng và tài chính (chỉ đọc)", order, payment });
  }
  return out;
}

/** Tên sản phẩm để hiển thị. */
export async function productNames(ctx: Ctx, ids: (string | null | undefined)[]): Promise<Map<string, { id: string; name: string; sku: string }>> {
  const uniq = [...new Set(ids.filter(Boolean) as string[])];
  const m = new Map<string, { id: string; name: string; sku: string }>();
  if (!uniq.length) return m;
  for (const r of await ctx.q<any>("SELECT id, name, sku FROM products WHERE id = ANY($1)", [uniq])) m.set(r.id, r);
  return m;
}

export async function customerNames(ctx: Ctx, ids: string[]): Promise<Map<string, { id: string; code: string; display_name: string; kind: string }>> {
  const uniq = [...new Set(ids.filter(Boolean))];
  const m = new Map<string, { id: string; code: string; display_name: string; kind: string }>();
  if (!uniq.length) return m;
  for (const r of await ctx.q<any>("SELECT id, code, display_name, kind FROM customers WHERE id = ANY($1)", [uniq])) m.set(r.id, r);
  return m;
}

export function liteOf(map: Map<string, MemberLite>, id: string | null | undefined) {
  if (!id) return null;
  const m = map.get(id);
  return m ? { id: m.id, display_name: m.display_name, full_name: m.full_name, title: m.title, team_id: m.team_id, team_name: m.team_name, avatar_color: m.avatar_color, avatar_url: m.avatar_url, status: m.status } : null;
}

export function statusLabel(s: string): string {
  return OPPORTUNITY_STATUS_LABELS[s] ?? s;
}

export function quoteStatusLabel(s: string): string {
  return QUOTE_STATUS_LABELS[s] ?? s;
}

/** Kỳ lọc pipeline: "current" (mọi cơ hội mở + đóng trong tháng hiện tại), "YYYY-MM", "YYYY-Qn". */
export function periodOf(ctx: Ctx, period: string | undefined): { key: string; label: string; from: string; to: string; fromDate: string; toDate: string; openFilter: boolean } {
  const tz = ctx.tenant.timezone || "Asia/Ho_Chi_Minh";
  const today = localParts(ctx.now(), tz).date;
  const p = (period ?? "current").trim();
  if (p === "current" || !p) {
    const b = periodBounds("month", today.slice(0, 7), tz);
    return { key: "current", label: `Đang mở + đã đóng tháng ${today.slice(5, 7)}/${today.slice(0, 4)}`, ...b, openFilter: false };
  }
  if (/^\d{4}-\d{2}$/.test(p)) {
    const b = periodBounds("month", p, tz);
    return { key: p, label: `Tháng ${p.slice(5, 7)}/${p.slice(0, 4)}`, ...b, openFilter: true };
  }
  if (/^\d{4}-Q[1-4]$/.test(p)) {
    const b = periodBounds("quarter", p, tz);
    return { key: p, label: `Quý ${p.slice(6)}/${p.slice(0, 4)}`, ...b, openFilter: true };
  }
  throw new DomainError("VALIDATION_FAILED", "Kỳ không hợp lệ (current, YYYY-MM hoặc YYYY-Qn)", { fieldErrors: { period: "Không hợp lệ" } });
}

export function sumMoney(values: (string | null | undefined)[]): string {
  return dstr(values.reduce((a, v) => (v === null || v === undefined ? a : a.plus(D(v))), D(0)));
}

export function weighted(amount: string | null | undefined, probability: string | null | undefined): string {
  if (amount === null || amount === undefined) return "0";
  return dstr(D(amount).mul(D(probability ?? "0")).div(100).toDecimalPlaces(0));
}

/** Đổi lỗi xung đột phiên bản thành 409 kèm bản mới nhất (AC09): không ghi đè im lặng. */
export function versionConflict(row: Record<string, any>, what = "Cơ hội"): DomainError {
  return new DomainError("VERSION_CONFLICT", `${what} đã được người khác cập nhật (phiên bản hiện tại ${row.version}). Tải bản mới nhất rồi xác nhận lại.`, {
    currentVersion: Number(row.version),
    context: {
      current_version: Number(row.version),
      latest: {
        name: row.name, stage_id: row.stage_id, status: row.status, amount: money(row.amount), expected_close_date: dateStr(row.expected_close_date), next_action: row.next_action ?? null,
        next_action_due_at: iso(row.next_action_due_at), need: row.need ?? null, owner_id: row.owner_id, updated_at: iso(row.updated_at)
      }
    }
  });
}

/** Thành viên cần nhận sự kiện thời gian thực về cơ hội: chủ sở hữu + trưởng đội + người thao tác. */
export async function audienceOf(ctx: Ctx, opp: { owner_id: string; team_id: string | null }): Promise<string[]> {
  const leads = opp.team_id ? (await ctx.q<{ lead_member_id: string | null }>("SELECT lead_member_id FROM teams WHERE id = $1", [opp.team_id])).map((r) => r.lead_member_id).filter(Boolean) as string[] : [];
  return [...new Set([opp.owner_id, ctx.member.id, ...leads])];
}
