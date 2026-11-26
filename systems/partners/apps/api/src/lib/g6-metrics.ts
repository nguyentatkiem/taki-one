/**
 * G6 · Số liệu tổng hợp chỉ đọc (M01 tổng quan, M28 hiệu quả theo đối tác, M29 xếp hạng, M33 trang chủ cổng).
 *
 * Nguyên tắc (đặc tả mục 12, master prompt "NGUYÊN TẮC DỮ LIỆU"):
 * - Phạm vi đối tác CHỈ lấy qua lib/access.ts (visiblePartnerIds). Ngoài phạm vi không lộ tên, số lượng hay tổng (AC01, AC02).
 * - Số dư lấy từ projection partner_balances (CÙNG nguồn với cổng đối tác, M33) qua ledger.partnerBalances; không tính lại tay.
 * - Cơ sở hoa hồng theo dòng: min(E, C) "thu trước hoàn", R "hoàn đã xác nhận", max(0, min(E, C) − R) "thu ròng"; chỉ dòng đã có Earn.
 *   Không dùng tổng giá trị đơn làm tiền thu. Tiền luôn bigint, trả JSON dạng chuỗi số nguyên.
 * - Mọi số liệu có as_of, kỳ, currency, mẫu số. Thiếu quyền xem tiền → null kèm lý do (không thay bằng 0).
 * Chỉ dùng ctx.q (không mở transaction).
 */
import type { Queryable } from "@taki/db";
import { localParts, toMinor } from "@taki/domain";
import type { Ctx } from "../context";
import { visiblePartnerIds } from "./access";
import { partnerBalances } from "./ledger";

export const TZ = "Asia/Ho_Chi_Minh";
export const CURRENCY = "VND";

/** Bọc ctx.q thành Queryable để gọi hàm lib nhận q (đọc, ngoài transaction). */
export function readQ(ctx: Ctx): Queryable {
  return { query: async (sql: string, params?: unknown[]) => ({ rows: (await ctx.q(sql, params)) as any[] }) } as Queryable;
}

export interface Scope {
  all: boolean;
  ids: string[];
}

/** Phạm vi đối tác của người xem: all = mọi đối tác của doanh nghiệp (vẫn liệt kê id để lọc projection). */
export async function scopeOf(ctx: Ctx): Promise<Scope> {
  const v = await visiblePartnerIds(ctx);
  if (v === "all") {
    const rows = await ctx.q<{ id: string }>("SELECT id FROM partners ORDER BY code");
    return { all: true, ids: rows.map((r) => r.id) };
  }
  return { all: false, ids: v };
}

const big = (v: unknown): bigint => (v === null || v === undefined ? 0n : toMinor(v as string));
const s = (v: bigint | null): string | null => (v === null ? null : v.toString());
const minB = (a: bigint, b: bigint) => (a < b ? a : b);
const maxB = (a: bigint, b: bigint) => (a > b ? a : b);

export function periodOfIso(at: unknown): string {
  return localParts(at instanceof Date ? at : String(at), TZ).date.slice(0, 7);
}

export function periodLabel(period: string | null): string {
  if (!period) return "Lũy kế đến thời điểm tính";
  const [y, m] = period.split("-");
  return `Tháng ${m}/${y}`;
}

export interface LineFact {
  id: string;
  order_id: string;
  partner_id: string | null;
  order_status: string;
  attribution_state: string;
  allocation_state: string;
  program_id: string | null;
  policy_label: string | null;
  confirmed_period: string;
  E: bigint;
  C: bigint;
  R: bigint;
  cap: bigint;
  basis: bigint;
  /** Bút toán của đối tác đang được ghi nhận trên dòng. */
  earn: bigint;
  reverse: bigint;
  recover: bigint;
  holding: bigint;
  available: bigint;
  has_earn: boolean;
}

/** Sự thật theo dòng trong phạm vi (dòng không có người hưởng chỉ hiện với phạm vi toàn doanh nghiệp). */
export async function lineFacts(ctx: Ctx, scope: Scope, opts: { period?: string | null; programId?: string | null } = {}): Promise<LineFact[]> {
  if (!scope.all && !scope.ids.length) return [];
  const where = scope.all ? "TRUE" : "ol.partner_id = ANY($1)";
  const params = scope.all ? [] : [scope.ids];
  const rows = await ctx.q(
    `SELECT ol.id, ol.order_id, ol.partner_id, ol.order_status, ol.attribution_state, ol.allocation_state, ol.confirmed_at, ol.eligible_value_minor::text AS e,
            pv.program_id, pv.policy_code, pv.version AS policy_version,
            COALESCE(ra.c, '0') AS c, COALESCE(rf.r, '0') AS r
       FROM order_lines ol
       LEFT JOIN policy_versions pv ON pv.id = ol.policy_version_id
       LEFT JOIN (SELECT order_line_id, sum(amount_minor)::text AS c FROM receipt_allocations GROUP BY order_line_id) ra ON ra.order_line_id = ol.id
       LEFT JOIN (SELECT order_line_id, sum(amount_minor)::text AS r FROM refund_allocations GROUP BY order_line_id) rf ON rf.order_line_id = ol.id
      WHERE ${where}
      ORDER BY ol.order_id, ol.line_no`,
    params
  );
  const ent = await ctx.q<{ partner_id: string; order_line_id: string; earn: string; reverse: string; recover: string }>(
    `SELECT partner_id, order_line_id,
            sum(CASE WHEN type = 'Earn' THEN amount_minor ELSE 0 END)::text AS earn,
            sum(CASE WHEN type = 'Reverse' THEN amount_minor ELSE 0 END)::text AS reverse,
            sum(CASE WHEN type = 'Recover' THEN amount_minor ELSE 0 END)::text AS recover
       FROM commission_entries WHERE order_line_id IS NOT NULL ${scope.all ? "" : "AND partner_id = ANY($1)"}
      GROUP BY partner_id, order_line_id`,
    params
  );
  const lb = await ctx.q<{ partner_id: string; order_line_id: string; h: string; a: string }>(
    `SELECT partner_id, order_line_id, holding_minor::text AS h, available_minor::text AS a FROM line_balances ${scope.all ? "" : "WHERE partner_id = ANY($1)"}`,
    params
  );
  const key = (p: string | null, l: string) => `${p ?? ""}|${l}`;
  const entMap = new Map(ent.map((e) => [key(e.partner_id, e.order_line_id), e]));
  const lbMap = new Map(lb.map((e) => [key(e.partner_id, e.order_line_id), e]));
  const out: LineFact[] = [];
  for (const r of rows) {
    const confirmed_period = periodOfIso(r.confirmed_at);
    if (opts.period && confirmed_period !== opts.period) continue;
    if (opts.programId && r.program_id !== opts.programId) continue;
    const E = big(r.e);
    const C = big(r.c);
    const R = big(r.r);
    const cap = minB(E, C);
    const e = r.partner_id ? entMap.get(key(r.partner_id, r.id)) : undefined;
    const b = r.partner_id ? lbMap.get(key(r.partner_id, r.id)) : undefined;
    const earn = big(e?.earn);
    out.push({
      id: r.id,
      order_id: r.order_id,
      partner_id: r.partner_id,
      order_status: r.order_status,
      attribution_state: r.attribution_state,
      allocation_state: r.allocation_state,
      program_id: r.program_id ?? null,
      policy_label: r.policy_code ? `${r.policy_code}/v${r.policy_version}` : null,
      confirmed_period,
      E,
      C,
      R,
      cap,
      basis: maxB(0n, cap - R),
      earn,
      reverse: big(e?.reverse),
      recover: big(e?.recover),
      holding: big(b?.h),
      available: big(b?.a),
      has_earn: earn > 0n
    });
  }
  return out;
}

/** Lý do một dòng chưa vào cơ sở tạo Earn (nhãn hiển thị, không phải kết luận). */
export function notEarnReason(l: LineFact): string {
  if (l.order_status === "cancelled") return "Đơn đã huỷ";
  if (l.attribution_state === "risk_review") return "Đang kiểm tra rủi ro";
  if (l.attribution_state === "pending_review") return "Chờ quyết định attribution";
  if (l.attribution_state === "none" || !l.partner_id) return "Không có attribution hợp lệ";
  if (l.allocation_state === "pending_data") return "Thiếu phân bổ tiền thu theo dòng";
  if (l.C === 0n) return "Chưa thu tiền";
  return "Chưa phát sinh Earn";
}

export function joinVi(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} và ${items[items.length - 1]}`;
}

const VI_COUNT = ["Không", "Một", "Hai", "Ba", "Bốn", "Năm", "Sáu", "Bảy", "Tám", "Chín", "Mười"];
export function countWord(n: number): string {
  return VI_COUNT[n] ?? String(n);
}

export interface BalanceSums {
  holding: bigint;
  available: bigint;
  reserved: bigint;
  paid: bigint;
  recoverable: bigint;
  gross_earned: bigint;
  reversed: bigint;
  recovered: bigint;
  net_earned: bigint;
}

export async function balancesFor(ctx: Ctx, ids: string[]): Promise<Record<string, Record<string, string>>> {
  if (!ids.length) return {};
  return partnerBalances(readQ(ctx), ids);
}

export function sumBalances(b: Record<string, Record<string, string>>): BalanceSums {
  const z: BalanceSums = { holding: 0n, available: 0n, reserved: 0n, paid: 0n, recoverable: 0n, gross_earned: 0n, reversed: 0n, recovered: 0n, net_earned: 0n };
  for (const row of Object.values(b)) for (const k of Object.keys(z) as (keyof BalanceSums)[]) z[k] += big(row[k]);
  return z;
}

// ---------------------------------------------------------------------------------------------- M01 · tổng quan

export interface ActionItem {
  key: string;
  kind: "risk" | "attribution" | "payout";
  code: string;
  title: string;
  subtitle: string;
  detail: string | null;
  href: string;
}

export async function computeDashboard(ctx: Ctx) {
  const scope = await scopeOf(ctx);
  const canMoney = ctx.has("commission.read");
  const asOf = ctx.nowIso();
  const balances = await balancesFor(ctx, scope.ids);
  const b = sumBalances(balances);
  const lines = await lineFacts(ctx, scope);
  const earned = lines.filter((l) => l.has_earn);
  const basis = {
    collected_before_refund: earned.reduce((a, l) => a + l.cap, 0n),
    refunded: earned.reduce((a, l) => a + l.R, 0n),
    net: earned.reduce((a, l) => a + l.basis, 0n)
  };
  const holdingOrders = [...new Set(lines.filter((l) => l.holding > 0n).map((l) => l.order_id))].sort();
  const excluded = lines
    .filter((l) => !l.has_earn && l.C > 0n)
    .map((l) => ({ order_id: l.order_id, collected_minor: canMoney ? l.cap.toString() : null, reason: notEarnReason(l) }));

  // ----- Cần xử lý (lấy từ dữ liệu thật, lọc theo quyền vai trò + phạm vi đối tác)
  const items: ActionItem[] = [];
  if (ctx.has("risk.read") && (scope.all || scope.ids.length)) {
    const risks = await ctx.q<{ code: string; partner_id: string; order_line_ids: string[]; signals: any; hold_minor: string | null }>(
      `SELECT code, partner_id, order_line_ids, signals, hold_minor::text FROM risk_cases WHERE state IN ('open','investigating') ${scope.all ? "" : "AND partner_id = ANY($1)"} ORDER BY created_at`,
      scope.all ? [] : [scope.ids]
    );
    for (const r of risks) {
      const ls = lines.filter((l) => (r.order_line_ids ?? []).includes(l.id));
      const orders = [...new Set(ls.map((l) => l.order_id))];
      const anyEarn = ls.some((l) => l.has_earn);
      const signal = Array.isArray(r.signals) && r.signals[0]?.signal ? String(r.signals[0].signal) : null;
      items.push({ key: `risk:${r.code}`, kind: "risk", code: orders.length ? joinVi(orders) : r.code, title: "Tín hiệu cần kiểm tra", subtitle: anyEarn ? "Đang tạm giữ hoa hồng của dòng" : "Chưa ghi hoa hồng", detail: [r.code, signal].filter(Boolean).join(" · "), href: `/risk/${r.code}` });
    }
  }
  if ((ctx.has("attribution.read") || ctx.has("lead.read")) && scope.all) {
    // Dòng chưa có người hưởng: chỉ phạm vi toàn doanh nghiệp mới thấy (không lộ nguồn cạnh tranh cho phạm vi hẹp)
    const pending = lines.filter((l) => l.attribution_state === "pending_review");
    for (const l of pending) {
      const lc = (await ctx.q<{ code: string; referral_ids: string[] }>("SELECT code, referral_ids FROM lead_cases WHERE order_line_id = $1 AND state = 'open' ORDER BY created_at LIMIT 1", [l.id]))[0];
      const n = lc?.referral_ids?.length ?? 0;
      items.push({ key: `attr:${l.id}`, kind: "attribution", code: l.order_id, title: n >= 2 ? `${countWord(n)} nguồn tranh chấp` : "Nguồn ghi nhận cần xem xét", subtitle: "Chờ quyết định attribution", detail: lc ? `${lc.code} · chưa ghi hoa hồng cho bên nào` : "Chưa ghi hoa hồng cho bên nào", href: `/attribution/${l.order_id}` });
    }
  }
  let draftBatchGross: bigint | null = null;
  if (ctx.has("payout.read") && (scope.all || scope.ids.length)) {
    const batches = await ctx.q<{ id: string; code: string; state: string; gross: string; deductions: string | null; blocking: any }>(
      `SELECT b.id, b.code, b.state, b.gross_minor::text AS gross, b.deductions_minor::text AS deductions, b.blocking
         FROM payout_batches b
        WHERE b.state IN ('draft','ready','in_review')
          ${scope.all ? "" : "AND EXISTS (SELECT 1 FROM payout_lines pl WHERE pl.batch_id = b.id AND pl.partner_id = ANY($1))"}
        ORDER BY b.code`,
      scope.all ? [] : [scope.ids]
    );
    for (const x of batches) {
      const blocking = Array.isArray(x.blocking) ? x.blocking : [];
      if (!blocking.length) continue;
      items.push({ key: `batch:${x.code}`, kind: "payout", code: x.code, title: "Chưa đủ điều kiện", subtitle: x.deductions === null ? "Chưa xác định khấu trừ" : String(blocking[0]?.label ?? "Có điều kiện chặn gửi"), detail: blocking.map((k: any) => String(k?.label ?? k?.code ?? "")).filter(Boolean).join(" · ") || null, href: `/payouts/${x.code}` });
    }
    // Batch nháp/đủ điều kiện CHƯA reserve: không làm giảm khả dụng
    const g = scope.all
      ? await ctx.q<{ s: string | null }>("SELECT COALESCE(sum(gross_minor),0)::text s FROM payout_batches WHERE state IN ('draft','ready')")
      : await ctx.q<{ s: string | null }>("SELECT COALESCE(sum(pl.gross_minor),0)::text s FROM payout_lines pl JOIN payout_batches b ON b.id = pl.batch_id WHERE b.state IN ('draft','ready') AND pl.partner_id = ANY($1)", [scope.ids]);
    draftBatchGross = big(g[0]?.s);
  }

  const partnersActive = scope.ids.length
    ? Number((await ctx.q<{ n: number }>("SELECT count(*)::int n FROM partners WHERE status = 'active' AND id = ANY($1)", [scope.ids]))[0]?.n ?? 0)
    : 0;
  const ordersTotal = new Set(lines.map((l) => l.order_id)).size;
  const lastEntry = scope.ids.length ? (await ctx.q<{ at: Date | null }>("SELECT max(created_at) at FROM commission_entries WHERE partner_id = ANY($1)", [scope.ids]))[0]?.at ?? null : null;
  const openPeriod = (await ctx.q<{ code: string }>("SELECT code FROM periods WHERE state <> 'finalized' ORDER BY code LIMIT 1"))[0]?.code ?? null;
  const m = (v: bigint | null) => (canMoney ? s(v) : null);

  return {
    scope: { all: scope.all, partners_in_scope: scope.ids.length },
    as_of: asOf,
    ledger_last_entry_at: lastEntry ? new Date(lastEntry).toISOString() : null,
    timezone: TZ,
    currency: CURRENCY,
    period: { kind: "cumulative", label: "Lũy kế sổ hoa hồng đến thời điểm tính", open_period: openPeriod },
    money_visible: canMoney,
    commission: {
      net_minor: m(b.net_earned),
      gross_earned_minor: m(b.gross_earned),
      reversed_minor: m(b.reversed),
      recovered_minor: m(b.recovered),
      holding_minor: m(b.holding),
      available_minor: m(b.available),
      reserved_minor: m(b.reserved),
      paid_minor: m(b.paid),
      recoverable_minor: m(b.recoverable),
      holding_orders: canMoney ? holdingOrders : [],
      // Bất biến hiển thị: ròng = giữ + khả dụng + chờ chi + đã chi − phải thu hồi
      identity_ok: b.net_earned === b.holding + b.available + b.reserved + b.paid - b.recoverable
    },
    basis: {
      lines_with_earn: earned.length,
      orders_with_earn: new Set(earned.map((l) => l.order_id)).size,
      collected_before_refund_minor: m(basis.collected_before_refund),
      refunded_minor: m(basis.refunded),
      net_minor: m(basis.net),
      definition: "Chỉ dòng đã phát sinh Earn: thu trước hoàn = min(giá trị đủ điều kiện, tiền thu đã đối soát); thu ròng = thu trước hoàn − hoàn đã xác nhận",
      excluded
    },
    action_items: items,
    unified: {
      partners_active: partnersActive,
      orders_total: ordersTotal,
      reserved_for_payout_minor: m(b.reserved),
      draft_batch_gross_minor: canMoney ? s(draftBatchGross) : null,
      draft_batch_reduces_available: false,
      denominators: { partners: scope.ids.length, orders: ordersTotal, lines: lines.length }
    }
  };
}

// ---------------------------------------------------------------------------------------------- M28 · hiệu quả, M29 · xếp hạng

export interface PerfFilters {
  period: string | null;
  programId: string | null;
  partnerIds?: string[] | null;
}

export async function computePerformance(ctx: Ctx, f: PerfFilters) {
  const scope = await scopeOf(ctx);
  const ids = f.partnerIds ? scope.ids.filter((x) => f.partnerIds!.includes(x)) : scope.ids;
  const partners = ids.length
    ? await ctx.q<{ id: string; code: string; name: string; kind: string; status: string; display_consent: boolean }>("SELECT id, code, name, kind, status, display_consent FROM partners WHERE id = ANY($1) ORDER BY code", [ids])
    : [];
  const lines = await lineFacts(ctx, scope, { period: f.period, programId: f.programId });
  const balances = await balancesFor(ctx, ids);
  const rows = partners.map((p) => {
    const own = lines.filter((l) => l.partner_id === p.id);
    const earned = own.filter((l) => l.has_earn);
    const bal = balances[p.id] ?? {};
    const notEligible = own.filter((l) => !l.has_earn).map((l) => ({ order_id: l.order_id, reason: notEarnReason(l) }));
    const gross = earned.reduce((a, l) => a + l.earn, 0n);
    const rev = earned.reduce((a, l) => a + l.reverse, 0n);
    const rec = earned.reduce((a, l) => a + l.recover, 0n);
    return {
      partner: { id: p.id, code: p.code, name: p.name, kind: p.kind, status: p.status, display_consent: p.display_consent },
      orders_attributed: own.length,
      orders_with_earn: earned.length,
      eligible: earned.length > 0,
      eligibility_label: earned.length > 0 ? "Có đơn tạo Earn" : "Chưa đủ điều kiện",
      collected_before_refund_minor: earned.length ? earned.reduce((a, l) => a + l.cap, 0n) : null,
      refunded_minor: earned.length ? earned.reduce((a, l) => a + l.R, 0n) : null,
      net_basis_minor: earned.length ? earned.reduce((a, l) => a + l.basis, 0n) : null,
      gross_earned_minor: gross,
      reversed_minor: rev,
      recovered_minor: rec,
      net_commission_minor: gross - rev - rec,
      available_minor: big(bal.available),
      holding_minor: big(bal.holding),
      reserved_minor: big(bal.reserved),
      paid_minor: big(bal.paid),
      not_eligible: notEligible,
      missing_reason: earned.length ? null : notEligible.length ? `Chưa có đơn tạo Earn trong kỳ: ${notEligible.map((x) => `${x.order_id} ${x.reason.toLowerCase()}`).join("; ")}` : "Chưa có đơn ghi nhận trong kỳ"
    };
  });
  // Theo chương trình (nút "Xem theo chương trình")
  const programs = await ctx.q<{ id: string; code: string; name: string }>("SELECT id, code, name FROM programs ORDER BY code");
  const byProgram = programs
    .map((pr) => {
      const ls = lines.filter((l) => l.program_id === pr.id && l.partner_id && ids.includes(l.partner_id));
      const earned = ls.filter((l) => l.has_earn);
      return {
        program: { code: pr.code, name: pr.name },
        orders_attributed: ls.length,
        orders_with_earn: earned.length,
        partners_with_earn: new Set(earned.map((l) => l.partner_id)).size,
        net_basis_minor: earned.length ? earned.reduce((a, l) => a + l.basis, 0n) : null,
        net_commission_minor: earned.reduce((a, l) => a + l.earn - l.reverse - l.recover, 0n)
      };
    })
    .filter((x) => x.orders_attributed > 0 || f.programId);
  const totals = {
    partners: rows.length,
    partners_with_earn: rows.filter((r) => r.eligible).length,
    orders_attributed: rows.reduce((a, r) => a + r.orders_attributed, 0),
    orders_with_earn: rows.reduce((a, r) => a + r.orders_with_earn, 0),
    orders_in_period_all: scope.all && !f.partnerIds ? new Set(lines.map((l) => l.order_id)).size : null,
    net_basis_minor: rows.reduce((a, r) => a + (r.net_basis_minor ?? 0n), 0n),
    net_commission_minor: rows.reduce((a, r) => a + r.net_commission_minor, 0n),
    available_minor: rows.reduce((a, r) => a + r.available_minor, 0n)
  };
  const excludedOrders = lines.filter((l) => !l.has_earn && l.C > 0n && (l.attribution_state === "risk_review" || l.attribution_state === "pending_review")).map((l) => l.order_id);
  return { scope, rows, byProgram, totals, excludedOrders, lines };
}

/** Chuỗi hoá bigint trong cấu trúc trả về (tiền là chuỗi số nguyên). */
export function moneyJson<T>(v: T): T {
  return JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x)));
}
