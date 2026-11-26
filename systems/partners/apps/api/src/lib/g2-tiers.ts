/**
 * G2 · CẤP BẬC VÀ THƯỞNG MỐC (đặc tả mục 4; AC10; M09).
 * - Mặc định chốt cấp kỳ trước cho kỳ sau (tier_policy "previous_period_for_next_period"); kỳ cơ sở phải ĐÃ CHỐT.
 * - Cơ sở xếp hạng = cơ sở sau hoàn của dòng đã khoá attribution cho đối tác, xác nhận trong kỳ (giờ VN):
 *   Σ max(0, min(E, C) − R) + điều chỉnh mang sang kỳ đó (tier_adjustments.carry_to_period).
 * - Ngưỡng chưa cấu hình → "chưa cấu hình": cho xem mô phỏng, chặn chốt cấp (không tự điền ngưỡng).
 * - Đã chốt thì KHÔNG đổi cấp hồi tố và KHÔNG đổi rate đã ghim trên đơn; nguồn tới muộn (hoàn, thu) ghi tier_adjustments mang sang kỳ mở.
 * - Thưởng mốc là khoản riêng có rule, trần và điều kiện; KHÔNG có loại thưởng tuyển người.
 */
import type { Queryable } from "@taki/db";
import { DomainError, zMinor, zBps } from "@taki/contracts";
import { localParts } from "@taki/domain";
import { contentHash } from "@taki/domain/server";
import { z } from "zod";

export const TIER_KEYS = ["BRONZE", "SILVER", "GOLD"] as const;
export const BONUS_CONDITIONS = ["net_collected_after_refund_threshold", "quality_review_passed"] as const;

const zBonus = z.strictObject({
  rule_id: z.string().trim().regex(/^[A-Z0-9-]{3,30}$/, "Mã rule dạng chữ hoa, số, gạch nối"),
  amount_minor: zMinor.refine((v) => v > 0, "Thưởng phải lớn hơn 0"),
  cap_minor: zMinor.refine((v) => v > 0, "Phải có trần thưởng"),
  condition: z.string().refine((v) => !/recruit|tuyen|tuyển|downline|tang duoi|tầng dưới|referral_of_partner/i.test(v), "Không hỗ trợ thưởng tuyển người hoặc nhiều tầng").refine((v) => (BONUS_CONDITIONS as readonly string[]).includes(v), "Điều kiện thưởng chưa được hỗ trợ")
});

export const zTierRule = z.strictObject({
  tier: z.enum(TIER_KEYS),
  min_basis_minor: zMinor.nullable(),
  rate_bps: zBps.nullable(),
  bonus: zBonus.nullable().optional(),
  note: z.string().trim().max(200).optional()
});
export type TierRuleInput = z.infer<typeof zTierRule>;

export interface TierRuleRow {
  id: string;
  program_id: string;
  tier: string;
  rank: number;
  min_basis_minor: string | null;
  rate_bps: number | null;
  bonus_rule_id: string | null;
  bonus_minor: string | null;
  bonus_cap_minor: string | null;
  bonus_condition: string | null;
  note: string | null;
  demo_only: boolean;
  updated_by: string | null;
  updated_at: Date | string | null;
}

export async function loadTierRules(q: Queryable, programId: string): Promise<TierRuleRow[]> {
  return (await q.query<TierRuleRow>("SELECT id, program_id, tier, rank, min_basis_minor::text, rate_bps, bonus_rule_id, bonus_minor::text, bonus_cap_minor::text, bonus_condition, note, demo_only, updated_by, updated_at FROM tier_rules WHERE program_id = $1 ORDER BY rank", [programId])).rows;
}

/** Hash cấu hình hiện tại (expected_hash cho PUT, rules_hash khi chốt). */
export function rulesHash(rules: TierRuleRow[]): string {
  return contentHash(rules.map((r) => ({ tier: r.tier, rank: Number(r.rank), min: r.min_basis_minor, rate: r.rate_bps === null ? null : Number(r.rate_bps), bonus: r.bonus_rule_id ? [r.bonus_rule_id, r.bonus_minor, r.bonus_cap_minor, r.bonus_condition] : null })));
}

export function missingThresholds(rules: TierRuleRow[]): string[] {
  if (!rules.length) return ["Chương trình chưa có cấu trúc cấp bậc"];
  return rules.filter((r) => r.min_basis_minor === null).map((r) => `${r.tier}: ngưỡng chưa cấu hình`);
}

/** Cấp cao nhất có ngưỡng ≤ cơ sở. null nếu thiếu cấu hình. */
export function pickTier(rules: TierRuleRow[], basis: bigint): string | null {
  if (missingThresholds(rules).length) return null;
  let best: TierRuleRow | null = null;
  for (const r of rules) if (BigInt(r.min_basis_minor!) <= basis && (!best || Number(r.rank) > Number(best.rank))) best = r;
  return best?.tier ?? null;
}

export function nextPeriod(p: string): string {
  const [y, m] = p.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}

/** Kỳ mở để ghi điều chỉnh: kỳ của hôm nay nếu chưa chốt, không thì kỳ mở gần nhất sau đó. */
export async function openPeriodFor(q: Queryable, atIso: string): Promise<string> {
  const month = localParts(atIso, "Asia/Ho_Chi_Minh").date.slice(0, 7);
  const own = (await q.query<{ state: string }>("SELECT state FROM periods WHERE code = $1", [month])).rows[0];
  if (!own || own.state !== "finalized") return month;
  const open = (await q.query<{ code: string }>("SELECT code FROM periods WHERE state <> 'finalized' AND code > $1 ORDER BY code LIMIT 1", [month])).rows[0];
  return open?.code ?? nextPeriod(month);
}

export interface PartnerBasis {
  partner_id: string;
  partner_code: string;
  partner_name: string;
  lines_basis: bigint;
  carried: bigint;
  basis: bigint;
  lines: { line_id: string; order_id: string; basis_minor: string; note: string | null }[];
}

/**
 * Cơ sở xếp hạng theo kỳ cho mọi đối tác có membership trong chương trình (đối tác ngoài phạm vi lọc sau ở route).
 * Dùng toàn bộ thu/hoàn đã biết tới hiện tại (nguồn tới muộn sẽ lộ ra khi kiểm lại → ghi điều chỉnh, không đổi cấp đã chốt).
 */
export async function basisForPeriod(q: Queryable, programId: string, period: string): Promise<PartnerBasis[]> {
  const partners = (await q.query<{ id: string; code: string; name: string }>("SELECT DISTINCT p.id, p.code, p.name FROM partner_memberships m JOIN partners p ON p.id = m.partner_id WHERE m.program_id = $1 AND m.state <> 'invited' ORDER BY p.code", [programId])).rows;
  const lines = (
    await q.query<{ id: string; order_id: string; partner_id: string; e: string; c: string; r: string }>(
      `SELECT ol.id, ol.order_id, ol.partner_id, ol.eligible_value_minor::text AS e,
              (SELECT COALESCE(sum(amount_minor),0)::text FROM receipt_allocations ra WHERE ra.order_line_id = ol.id) AS c,
              (SELECT COALESCE(sum(amount_minor),0)::text FROM refund_allocations rf WHERE rf.order_line_id = ol.id) AS r
         FROM order_lines ol JOIN policy_versions pv ON pv.id = ol.policy_version_id
        WHERE pv.program_id = $1 AND ol.attribution_state = 'locked' AND ol.order_status = 'confirmed' AND ol.partner_id IS NOT NULL
          AND to_char(ol.confirmed_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM') = $2
        ORDER BY ol.order_id`,
      [programId, period]
    )
  ).rows;
  const carried = (await q.query<{ partner_id: string; s: string }>("SELECT partner_id, sum(delta_minor)::text s FROM tier_adjustments WHERE program_id = $1 AND carry_to_period = $2 GROUP BY partner_id", [programId, period])).rows;
  return partners.map((p) => {
    const own = lines.filter((l) => l.partner_id === p.id).map((l) => {
      const E = BigInt(l.e);
      const C = BigInt(l.c);
      const R = BigInt(l.r);
      const cap = E < C ? E : C;
      const b = cap - R;
      return { line_id: l.id, order_id: l.order_id, basis: b < 0n ? 0n : b, note: b < 0n ? "Hoàn vượt cơ sở đã thu: tính 0, cần xác minh nguồn" : null };
    });
    const lb = own.reduce((s, l) => s + l.basis, 0n);
    const cr = BigInt(carried.find((c) => c.partner_id === p.id)?.s ?? "0");
    const total = lb + cr;
    return { partner_id: p.id, partner_code: p.code, partner_name: p.name, lines_basis: lb, carried: cr, basis: total < 0n ? 0n : total, lines: own.map((l) => ({ line_id: l.line_id, order_id: l.order_id, basis_minor: l.basis.toString(), note: l.note })) };
  });
}

export function assertPeriodCode(p: string): void {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(p)) throw new DomainError("VALIDATION_FAILED", "Kỳ dạng YYYY-MM", { fieldErrors: { basis_period: "Kỳ dạng YYYY-MM" } });
}
