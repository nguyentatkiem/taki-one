/**
 * Mã cố định của dữ liệu minh hoạ (hợp đồng giữa các nhóm màn hình). Nhóm khác chỉ tham chiếu, không tạo lại.
 * entity_id (cột id) bất biến; mã hiển thị (code) như DH-201 là cột riêng.
 */
export const T = "tn_taki";
export const BETA = "tn_beta";

export const M = (key: string) => `mem_${key}`;
export const U = (key: string) => `usr_${key}`;

export const LE = { taki: "le_taki", edu: "le_edu", beta: "le_beta" } as const;
export const TEAM = { b2b: "team_b2b", b2c: "team_b2c", finance: "team_finance", legal: "team_legal", ops: "team_ops", board: "team_board", tech: "team_tech" } as const;

export const CUS = { minhan: "cus_minhan", binhminh: "cus_binhminh", anphat: "cus_anphat", daiviet: "cus_daiviet", thanhcong: "cus_thanhcong", vietlong: "cus_vietlong", haidang: "cus_haidang", saomai: "cus_saomai", hocvien: "cus_hocvien_k", beta: "cus_beta_1" } as const;
export const CON = { minhanAn: "con_minhan_an", binhminhBinh: "con_binhminh_binh", binhminhKeToan: "con_binhminh_ketoan", anphatPhat: "con_anphat_phat", daivietViet: "con_daiviet_viet", hocvien: "con_hocvien_k" } as const;

export const PRD = { coach: "prd_coach", onboard: "prd_onboard", support: "prd_support", course: "prd_course_ai", impl: "prd_ai_impl", workshop: "prd_workshop" } as const;

export const OPP = { o201: "crm_opp_201", o202: "crm_opp_202", o203: "crm_opp_203", o204: "crm_opp_204", o205: "crm_opp_205", o206: "crm_opp_206", o207: "crm_opp_207", o208: "crm_opp_208", o210: "crm_opp_210" } as const;

/** Đơn DEMO-A (dashboard) + DH-205 (fixture tình huống riêng, pháp nhân Đào tạo). */
export const ORD = { dh201: "ord_201", dh202: "ord_202", dh203: "ord_203", dh204: "ord_204", dh205: "ord_205", beta: "ord_beta_201" } as const;

export const ADJ = { a201: "adj_201_01" } as const;
export const SCH = { s201v1: "sch_201_v1", s201v2: "sch_201_v2", s201v3: "sch_201_v3", s202v1: "sch_202_v1", s202v2: "sch_202_v2", s203v1: "sch_203_v1", s204v1: "sch_204_v1", s205v1: "sch_205_v1", beta: "sch_beta_v1" } as const;

export const TPL = { b2b: "tpl_b2b_coaching", b2c: "tpl_b2c_course", impl: "tpl_ai_impl", amend: "tpl_amend_scope" } as const;
export const TPLV = { b2b4: "tplv_b2b_v4", b2b3: "tplv_b2b_v3", b2c3: "tplv_b2c_v3", impl2: "tplv_impl_v2", impl1: "tplv_impl_v1", amend2: "tplv_amend_v2" } as const;

export const CTR = { hd201: "ctr_201", pl201: "ctr_pl_201_01", hd202: "ctr_202", hd203: "ctr_203", hd204: "ctr_204" } as const;
export const CV = { hd201v1: "cv_201_v1", hd201v2: "cv_201_v2", hd201v3: "cv_201_v3", pl201v1: "cv_pl201_v1", hd202v1: "cv_202_v1", hd202v2: "cv_202_v2", hd203v1: "cv_203_v1", hd204v1: "cv_204_v1" } as const;
export const ENV = { e201: "env_201_v3", epl201: "env_pl201", e202: "env_202_v2", e203: "env_203_v1" } as const;

export const ACC = { bank: "racc_bank_demo", bankV1: "racv_bank_v1", bankV2: "racv_bank_v2", edu: "racc_edu_demo", eduV1: "racv_edu_v1" } as const;

export const RCPT = { tx001: "rcpt_tx001", tx002: "rcpt_tx002", tx003: "rcpt_tx003", tx004: "rcpt_tx004", tx005: "rcpt_tx005", tx006: "rcpt_tx006", tx205: "rcpt_tx205" } as const;
export const PTX = { tx001: "ptx_tx001", tx002: "ptx_tx002", tx003: "ptx_tx003", tx004: "ptx_tx004", tx005: "ptx_tx005", gate001: "ptx_gate001", settle001: "ptx_settle001", batch07dup: "ptx_batch07_dup" } as const;

export const PR = { p201_01: "pr_201_01", p201_02: "pr_201_02", p202_01: "pr_202_01", p203_01: "pr_203_01", p204_01: "pr_204_01" } as const;
export const RF = { rf201: "rf_201", rf205: "rf_205" } as const;
export const DS = { ds202: "ds_202" } as const;
export const AP = { ap301: "apr_301", ap302: "apr_302", ap303: "apr_303", ap304: "apr_304", ap305: "apr_305" } as const;
export const INV = { r201: "invreq_201", r202: "invreq_202", r203: "invreq_203", d203: "invdoc_203" } as const;
export const FUL = { ops201: "ful_201", ops203: "ful_203" } as const;
export const EXC = { tx005: "exc_tx005", tx006: "exc_tx006", batch07: "exc_batch07", gate009: "exc_gate009" } as const;
export const PORTAL = { binh: "pu_binh", viet: "pu_viet", hocvien: "pu_hocvien" } as const;
