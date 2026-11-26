/** Mã cố định của bộ dữ liệu minh hoạ DEMO-A (demo_fixture.json, đặc tả mục 20). Toàn bộ là dữ liệu giả định. */
export const T = "tn_taki";
export const BETA = "tn_beta";
export const U = (key: string) => `usr_${key}`;
export const M = (key: string) => `mem_${key}`;

export const ORG = {
  company: "org_company",
  leadership: "org_leadership",
  partner_channel: "org_partner_channel",
  sales: "org_sales",
  finance: "org_finance",
  risk: "org_risk",
  tech: "org_tech"
} as const;

/** Đối tác: id nội bộ ổn định, mã hiển thị P-00n. */
export const P = (n: number) => `ptn_${String(n).padStart(3, "0")}`;
export const PCODE = (n: number) => `P-${String(n).padStart(3, "0")}`;
/** Thành viên cổng của đối tác (members.kind = partner). */
export const PM = (n: number) => `mem_p${String(n).padStart(3, "0")}`;
export const PU = (n: number) => `usr_p${String(n).padStart(3, "0")}`;
/** Membership PRG-01 của đối tác. */
export const MB = (n: number) => `mb_${String(n).padStart(3, "0")}`;
/** Dòng hàng: id = mã hiển thị O-00n-L1 (snapshot từ App 05). */
export const LINE = (n: number) => `O-${String(n).padStart(3, "0")}-L1`;
export const ORDER = (n: number) => `O-${String(n).padStart(3, "0")}`;

export const PRG1 = "prg_01";
export const PRG2 = "prg_02";
export const POL1_V1 = "pol_01_v1";
export const AGR1_V1 = "agr_001_v1";
export const LDG1 = "ldg_01";
export const CP1 = "cp_001";
export const PERIOD_OCT = "per_2026_10";
export const PERIOD_NOV = "per_2026_11";
