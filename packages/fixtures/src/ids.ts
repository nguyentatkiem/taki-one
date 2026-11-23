/**
 * Mã cố định của dữ liệu mô phỏng (hợp đồng giữa các nhóm màn hình). Bản ghi xương sống do world.ts tạo;
 * nhóm sở hữu bảng thêm bản ghi với đúng mã dưới đây khi được ghi "nhóm GN tạo"; nhóm khác chỉ tham chiếu.
 * Toàn bộ là dữ liệu giả lập, không phải khách hàng hay số liệu thật của TAKI.
 */
export const T = "tn_taki";
export const BETA = "tn_beta";

export const M = (key: string) => `mem_${key}`;

export const TEAM = { b2b: "team_b2b", b2c: "team_b2c", mkt: "team_mkt", cskh: "team_cskh", tc: "team_tc", kt: "team_kt", bgd: "team_bgd", beta: "team_beta_sales" } as const;

export const PRD = {
  aiOwner: "prd_ai_owner",
  tenX: "prd_10x_sales",
  coachingAi: "prd_coaching_ai",
  aiAgent: "prd_ai_agent",
  community: "prd_community",
  workshop: "prd_workshop"
} as const;

export const PL = { b2c: "pl_b2c", b2b: "pl_b2b" } as const;

export const STG = {
  b2cVerify: "stg_b2c_verify", b2cConsult: "stg_b2c_consult", b2cProposal: "stg_b2c_proposal", b2cDecision: "stg_b2c_decision", b2cWon: "stg_b2c_won", b2cLost: "stg_b2c_lost",
  b2bDiscovery: "stg_b2b_discovery", b2bQualified: "stg_b2b_qualified", b2bSolution: "stg_b2b_solution", b2bQuote: "stg_b2b_quote", b2bNegotiation: "stg_b2b_negotiation", b2bWon: "stg_b2b_won", b2bLost: "stg_b2b_lost"
} as const;

export const CUS = {
  minhAn: "cus_minhan", anPhat: "cus_anphat", binhMinh: "cus_binhminh", haiDang: "cus_haidang", thanhCong: "cus_thanhcong", saoViet: "cus_saoviet",
  dongA: "cus_donga", vietLong: "cus_vietlong", hoangYen: "cus_hoangyen", quocBao: "cus_quocbao", maiHuong: "cus_maihuong", tuanKiet: "cus_tuankiet",
  ngocAnh: "cus_ngocanh", minhChau: "cus_minhchau", beta1: "cus_beta_1"
} as const;

export const ACC = { minhAn: "acc_minhan", minhAnHcm: "acc_minhan_hcm", anPhat: "acc_anphat", binhMinh: "acc_binhminh", haiDang: "acc_haidang", thanhCong: "acc_thanhcong", saoViet: "acc_saoviet", dongA: "acc_donga", vietLong: "acc_vietlong" } as const;

export const CON = {
  an: "con_an", trang: "con_trang", ke: "con_ke", phat: "con_phat", binh: "con_binh", haiDang: "con_haidang_lien", thanhCong: "con_thanhcong_hung", saoViet: "con_saoviet_tu",
  dongA: "con_donga_nga", vietLong: "con_vietlong_long", hoangYen: "con_hoangyen", quocBao: "con_quocbao", maiHuong: "con_maihuong", tuanKiet: "con_tuankiet", ngocAnh: "con_ngocanh", minhChau: "con_minhchau", beta1: "con_beta_1"
} as const;

export const OPP = {
  o101: "opp_101", o102: "opp_102", o103: "opp_103", o104: "opp_104", o105: "opp_105", o106: "opp_106", o107: "opp_107", o108: "opp_108", o109: "opp_109",
  o190: "opp_190", o201: "opp_201", o202: "opp_202", o203: "opp_203", o204: "opp_204", o205: "opp_205", beta1: "opp_beta_1"
} as const;

export const LEAD = {
  l101: "lead_101", l102: "lead_102", l103: "lead_103", l104: "lead_104", l105: "lead_105", l106: "lead_106", l107: "lead_107", l108: "lead_108", l109: "lead_109", l110: "lead_110",
  l111: "lead_111", l112: "lead_112", l113: "lead_113", l114: "lead_114", l115: "lead_115", l116: "lead_116", l117: "lead_117", l118: "lead_118", l119: "lead_119", l120: "lead_120", beta1: "lead_beta_1"
} as const;

export const QUO = { q101: "quo_101", q102: "quo_102", q103: "quo_103", q109: "quo_109", q190: "quo_190", q201: "quo_201", q202: "quo_202", q204: "quo_204" } as const;
export const QV = {
  q101v1: "qv_101_1", q102v1: "qv_102_1", q102v2: "qv_102_2", q102v3: "qv_102_3", q103v1: "qv_103_1", q109v1: "qv_109_1", q190v1: "qv_190_1", q201v1: "qv_201_1", q202v1: "qv_202_1", q204v1: "qv_204_1"
} as const;
export const APR = { q102v3: "apr_q102_v3", q109v1: "apr_q109_v1", q102v2: "apr_q102_v2_auto" } as const;

export const CLO = { o101: "clo_101_won", o103: "clo_103_won", o106: "clo_106_lost", o190: "clo_190_won", o201: "clo_201_won", o202: "clo_202_won", o205: "clo_205_lost" } as const;

export const CMP = { aiB2b: "cmp_ai_b2b_q4", fbCourse: "cmp_fb_course_nov", event: "cmp_event_2111", seo: "cmp_seo_organic" } as const;

export const RR = { b2b: "rr_b2b", b2cCommunity: "rr_b2c_community", b2c: "rr_b2c" } as const;

export const INT = { workspace: "int_workspace", ads: "int_ads", finance: "int_finance", orders: "int_orders", lms: "int_lms", email: "int_email_sandbox", zalo: "int_zalo_oa", hr: "int_hr", website: "int_website_form" } as const;

/**
 * Bản ghi các nhóm PHẢI tạo trong fixtures của mình (để màn hình và báo cáo khớp nhau):
 * - G4: activity "act_binhminh_discovery" cuộc hẹn discovery OPP-105 14:00-15:00 23/11 (owner minhanh, event_id "evt_binhminh_discovery");
 *        activity "act_minhan_meeting_2311" ghi chú sau cuộc hẹn OPP-102 09:30 23/11; thread hộp thư "thr_minhan_email" (email với con_trang).
 * - G5: order_links "ord_101" (OPP-101, đơn ORD-2026-0101, tổng 82.500.000, đã thu 50.000.000), "ord_103" (OPP-103, 27.500.000 thu đủ),
 *        "ord_201" (OPP-201, 13.200.000 thu đủ rồi hoàn 2.000.000), "ord_202" (OPP-202, 9.900.000 chưa thu); handoffs cho các lần thắng.
 * - G2: customer_entitlements "ent_minhchau_community" (hết hạn 10/12/2026) để tái mua (M25).
 */
export const FIXED_NOTE = "Dữ liệu mô phỏng";
