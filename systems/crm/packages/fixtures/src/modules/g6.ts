/**
 * Fixtures của nhóm G6 (xem docs/DEV_GUIDE.md). Chỉ nhóm G6 sửa file này. Toàn bộ là số liệu MÔ PHỎNG.
 * - sales_targets: mục tiêu tháng 11 và 12/2026 cho từng sales + đội B2B/B2C (do giám đốc kinh doanh đặt).
 * - marketing_costs: chi phí tháng 10-11 CHỈ cho cmp_ai_b2b_q4 và cmp_fb_course_nov. Hội thảo 21/11 (cmp_event_2111) và SEO
 *   (cmp_seo_organic) cố ý KHÔNG có chi phí để báo cáo hiển thị "Chưa đủ dữ liệu" (AC22), không coi là 0.
 * - forecast_snapshots "fcs_2026_11_w47": chụp chiều 16/11 cho toàn doanh nghiệp, lines giữ xác suất giai đoạn TẠI LÚC CHỤP
 *   (OPP-202 khi đó ở Đề xuất 50%, OPP-204 ở Tư vấn 30%; sau đó đã chuyển giai đoạn nhưng snapshot không bị viết lại).
 * - forecast_commits: cam kết quản lý có người chốt + lý do, hiển thị riêng, không cộng vào pipeline có trọng số.
 */
import { M, OPP, STG, T, TEAM, CMP } from "../ids";
import { vn, type Row } from "../util";

const TARGETS: { period: string; who: string; member?: string; team?: string; amount: string }[] = [
  { period: "2026-11", who: "minhanh", member: "minhanh", amount: "150000000" },
  { period: "2026-11", who: "tuan", member: "tuan", amount: "120000000" },
  { period: "2026-11", who: "thao", member: "thao", amount: "40000000" },
  { period: "2026-11", who: "duc", member: "duc", amount: "36000000" },
  { period: "2026-11", who: "lan", member: "lan", amount: "30000000" },
  { period: "2026-11", who: "b2b", team: TEAM.b2b, amount: "300000000" },
  { period: "2026-11", who: "b2c", team: TEAM.b2c, amount: "110000000" },
  { period: "2026-12", who: "minhanh", member: "minhanh", amount: "180000000" },
  { period: "2026-12", who: "tuan", member: "tuan", amount: "150000000" },
  { period: "2026-12", who: "thao", member: "thao", amount: "45000000" },
  { period: "2026-12", who: "duc", member: "duc", amount: "40000000" },
  { period: "2026-12", who: "lan", member: "lan", amount: "30000000" },
  { period: "2026-12", who: "b2b", team: TEAM.b2b, amount: "360000000" },
  { period: "2026-12", who: "b2c", team: TEAM.b2c, amount: "120000000" }
];

const COSTS: { campaign: string; tag: string; period: string; amount: string; synced: string }[] = [
  { campaign: CMP.aiB2b, tag: "ai_b2b", period: "2026-10", amount: "18500000", synced: vn("2026-11-01", "06:00") },
  { campaign: CMP.aiB2b, tag: "ai_b2b", period: "2026-11", amount: "21000000", synced: vn("2026-11-23", "06:00") },
  { campaign: CMP.fbCourse, tag: "fb_course", period: "2026-10", amount: "6200000", synced: vn("2026-11-01", "06:00") },
  { campaign: CMP.fbCourse, tag: "fb_course", period: "2026-11", amount: "14800000", synced: vn("2026-11-23", "06:00") }
];

/** Dòng snapshot: xác suất và giai đoạn tại 17:00 ngày 16/11/2026 (trước khi OPP-202, OPP-204 chuyển giai đoạn ngày 18/11). */
const W47_LINES = [
  { opportunity_id: OPP.o103, code: "OPP-103", name: "Workshop AI nội bộ", customer_name: "Công ty Thành Công", owner_id: M("tuan"), stage_id: STG.b2bQuote, stage_name: "Báo giá", probability: "60", amount: "25000000", weighted: "15000000", expected_close_date: "2026-11-18", included: "in_period" },
  { opportunity_id: OPP.o202, code: "OPP-202", name: "Khoá 10X Sales", customer_name: "Lê Quốc Bảo", owner_id: M("duc"), stage_id: STG.b2cProposal, stage_name: "Đề xuất", probability: "50", amount: "9000000", weighted: "4500000", expected_close_date: "2026-11-20", included: "in_period" },
  { opportunity_id: OPP.o204, code: "OPP-204", name: "Khoá Ứng dụng AI cho chủ doanh nghiệp", customer_name: "Phạm Tuấn Kiệt", owner_id: M("duc"), stage_id: STG.b2cConsult, stage_name: "Tư vấn", probability: "30", amount: "12000000", weighted: "3600000", expected_close_date: "2026-11-28", included: "in_period" }
];

export function tables(world: Record<string, Row[]>): Record<string, Row[]> {
  // Tên khách trong snapshot lấy từ xương sống nếu có (tránh lệch tên hiển thị)
  const custName = new Map((world.customers ?? []).map((c) => [String(c.id), String(c.display_name)]));
  const oppCustomer = new Map((world.opportunities ?? []).map((o) => [String(o.id), String(o.customer_id)]));
  const lines = W47_LINES.map((l) => ({ ...l, customer_name: custName.get(oppCustomer.get(l.opportunity_id) ?? "") ?? l.customer_name }));

  const sales_targets: Row[] = TARGETS.map((t) => ({
    id: `tgt_g6_${t.period.replace("-", "_")}_${t.who}`, tenant_id: T, period: t.period, member_id: t.member ? M(t.member) : null, team_id: t.team ?? null,
    amount: t.amount, currency: "VND", set_by: M("trung"), created_at: vn("2026-10-28", "10:00"), version: 1
  }));

  const marketing_costs: Row[] = COSTS.map((c) => ({
    id: `mc_g6_${c.tag}_${c.period.replace("-", "_")}`, tenant_id: T, campaign_id: c.campaign, period: c.period, amount: c.amount, currency: "VND", source_system: "ads", synced_at: c.synced
  }));

  const forecast_snapshots: Row[] = [
    {
      id: "fcs_2026_11_w47", tenant_id: T, period: "2026-11", team_id: null, owner_id: null, definition_version: "forecast.v1",
      open_total: "46000000", weighted_total: "23100000", commit_total: "121000000", won_total: "87000000", target: "410000000", currency: "VND",
      lines, note: "Snapshot tuần 47 trước họp giao ban kinh doanh (dữ liệu mô phỏng)", taken_by: M("trung"), taken_at: vn("2026-11-16", "17:00")
    }
  ];

  const forecast_commits: Row[] = [
    {
      id: "fcm_g6_2026_11_org", tenant_id: T, period: "2026-11", owner_id: null, team_id: null, amount: "121000000", currency: "VND", opportunity_ids: [OPP.o103, OPP.o202],
      reason: "Rà soát pipeline tuần 47: đã thắng OPP-101 và OPP-201 (87 triệu); OPP-103 khách đã đồng ý lịch workshop, OPP-202 khách hẹn chốt trước 20/11",
      committed_by: M("trung"), committed_at: vn("2026-11-16", "16:30"), version: 1
    },
    {
      id: "fcm_g6_2026_11_b2b", tenant_id: T, period: "2026-11", owner_id: null, team_id: TEAM.b2b, amount: "172000000", currency: "VND", opportunity_ids: [OPP.o102],
      reason: "OPP-101 và OPP-103 đã thắng (100 triệu trước thuế); OPP-102 Công ty Minh An dự kiến chốt 72 triệu trước thuế sau khi duyệt Q-102 v3",
      committed_by: M("hung"), committed_at: vn("2026-11-21", "17:00"), version: 1
    }
  ];

  return { sales_targets, marketing_costs, forecast_snapshots, forecast_commits };
}

export const extraOrder: string[] = [];
