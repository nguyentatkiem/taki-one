/** Mã cố định của bộ dữ liệu minh hoạ DEMO-K (đặc tả mục 24). Toàn bộ là dữ liệu giả định. */
export const T = "tn_taki";
export const BETA = "tn_beta";
export const U = (key: string) => `usr_${key}`;
export const M = (key: string) => `mem_${key}`;

export const ORG = {
  company: "org_company",
  ops: "org_ops",
  sales: "org_sales",
  hr: "org_hr",
  marketing: "org_marketing",
  cskh: "org_cskh",
  legal: "org_legal",
  tech: "org_tech",
  leadership: "org_leadership"
} as const;

export const SP = { company: "sp_company", sales: "sp_sales", hr: "sp_hr", marketing: "sp_marketing", cskh: "sp_cskh" } as const;
export const COL = { dna: "col_dna", sales: "col_sales_playbook", onboarding: "col_onboarding", brand: "col_brand", company: "col_company_handbook" } as const;

/** Tài liệu: id nội bộ ổn định, mã hiển thị KB-xxx (duy nhất trong doanh nghiệp). */
export const DOC = (n: number) => `doc_kb${String(n).padStart(3, "0")}`;
export const VER = (n: number, v: number) => `ver_kb${String(n).padStart(3, "0")}_v${v}`;
export const GEN = (n: number, v: number) => `gen_kb${String(n).padStart(3, "0")}_v${v}`;
export const ANC = (n: number, v: number, key: string) => `anc_kb${String(n).padStart(3, "0")}v${v}_${key.replace("§", "s").replace(/\./g, "_")}`;

export const AGENT_SALES = "agt_sales_assistant";
export const BUNDLE_SALES = "bdl_sales_01";
export const SOP_SALES_V1 = "sop_sales01_v1";
export const SOP_SALES_V2 = "sop_sales01_v2";
export const SOP_HR_V1 = "sop_hr01_v1";
export const RUN_001 = "run_001";
export const LR_001 = "lr_001";
export const AS_001 = "as_001";
