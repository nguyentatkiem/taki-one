/**
 * Khung chiến dịch minh hoạ. Tổng tháng 11 khớp fixture đặc tả:
 * Meta 60 triệu / 50 khách / 500 lead đạt; TikTok 30 / 20 / 220; Google 30 / 30 / 280.
 */
export interface CampaignSpec {
  id: string;
  account: string;
  name: string;
  objective: string;
  campaign_type: string;
  daily_budget: bigint;
  spend: bigint; // tháng 11 (đến 29/11)
  customers: number; // phân bổ nội bộ tháng 11
  qualified: number; // lead đạt tháng 11
  platform_extra_claims: number; // đơn nền tảng tự nhận thêm (không phải doanh thu thật)
  cpm: number; // VND / 1000 hiển thị
  ctr: number;
  learning_state: string;
  delivery_status: string;
  product: string;
  bid_strategy: string;
  config_version: number;
}

const M = 1_000_000n;

export const ACCOUNTS = [
  { id: "acc_meta_hn", provider: "meta", external_id: "act_demo_100001", name: "TAKI Meta · Hà Nội Lead", brand: "brand_abs", state: "healthy", write: true, autonomy: "bounded", conn: "conn_meta" },
  { id: "acc_meta_hcm", provider: "meta", external_id: "act_demo_100002", name: "TAKI Meta · TP HCM", brand: "brand_abs", state: "healthy", write: true, autonomy: "recommend", conn: "conn_meta" },
  { id: "acc_meta_rmk", provider: "meta", external_id: "act_demo_100003", name: "TAKI Meta · Remarketing", brand: "brand_abs", state: "read_only", write: false, autonomy: "observation", conn: "conn_meta" },
  { id: "acc_tt_main", provider: "tiktok", external_id: "tt_demo_700001", name: "TAKI TikTok · Chính", brand: "brand_abs", state: "healthy", write: true, autonomy: "recommend", conn: "conn_tiktok" },
  { id: "acc_tt_video", provider: "tiktok", external_id: "tt_demo_700002", name: "TAKI TikTok · Video", brand: "brand_abs", state: "expired", write: false, autonomy: "observation", conn: "conn_tiktok_video" },
  { id: "acc_tt_lead", provider: "tiktok", external_id: "tt_demo_700003", name: "TAKI TikTok · Lead form", brand: "brand_abs", state: "healthy", write: true, autonomy: "recommend", conn: "conn_tiktok" },
  { id: "acc_gg_search", provider: "google", external_id: "gg-demo-301-0001", name: "TAKI Google · Search", brand: "brand_abs", state: "healthy", write: true, autonomy: "bounded", conn: "conn_google" },
  { id: "acc_gg_yt", provider: "google", external_id: "gg-demo-301-0002", name: "TAKI Google · YouTube", brand: "brand_abs", state: "healthy", write: true, autonomy: "recommend", conn: "conn_google" },
  { id: "acc_gg_academy", provider: "google", external_id: "gg-demo-301-0003", name: "Taki Academy · Search", brand: "brand_academy", state: "healthy", write: true, autonomy: "observation", conn: "conn_google" }
] as const;

export const CAMPAIGNS: CampaignSpec[] = [
  { id: "cmp_meta_hn_lead", account: "acc_meta_hn", name: "ABS HN Lead", objective: "Lead", campaign_type: "Lead form", daily_budget: 2n * M, spend: 26n * M, customers: 22, qualified: 240, platform_extra_claims: 3, cpm: 62000, ctr: 0.014, learning_state: "stable", delivery_status: "active", product: "prd_abs", bid_strategy: "Chi phí thấp nhất", config_version: 17 },
  { id: "cmp_meta_hn_rt", account: "acc_meta_hn", name: "ABS HN Retarget", objective: "Chuyển đổi", campaign_type: "Conversions", daily_budget: 400_000n, spend: 6n * M, customers: 5, qualified: 30, platform_extra_claims: 2, cpm: 95000, ctr: 0.021, learning_state: "stable", delivery_status: "active", product: "prd_abs", bid_strategy: "Chi phí thấp nhất", config_version: 6 },
  { id: "cmp_meta_hcm_lead", account: "acc_meta_hcm", name: "ABS HCM Lead", objective: "Lead", campaign_type: "Lead form", daily_budget: 600_000n, spend: 14n * M, customers: 12, qualified: 125, platform_extra_claims: 1, cpm: 58000, ctr: 0.013, learning_state: "stable", delivery_status: "active", product: "prd_abs", bid_strategy: "Chi phí thấp nhất", config_version: 9 },
  { id: "cmp_meta_hcm_webinar", account: "acc_meta_hcm", name: "ABS HCM Webinar", objective: "Lead", campaign_type: "Lead form", daily_budget: 300_000n, spend: 6n * M, customers: 5, qualified: 45, platform_extra_claims: 1, cpm: 51000, ctr: 0.011, learning_state: "learning", delivery_status: "active", product: "prd_abs", bid_strategy: "Chi phí thấp nhất", config_version: 3 },
  { id: "cmp_meta_rmk_all", account: "acc_meta_rmk", name: "Remarketing toàn quốc", objective: "Chuyển đổi", campaign_type: "Conversions", daily_budget: 300_000n, spend: 8n * M, customers: 6, qualified: 60, platform_extra_claims: 0, cpm: 88000, ctr: 0.019, learning_state: "stable", delivery_status: "active", product: "prd_abs", bid_strategy: "Chi phí thấp nhất", config_version: 4 },
  { id: "cmp_tt_main_hook", account: "acc_tt_main", name: "TikTok Hook nỗi đau báo cáo", objective: "Lead", campaign_type: "Lead generation", daily_budget: 400_000n, spend: 9n * M, customers: 6, qualified: 70, platform_extra_claims: 2, cpm: 31000, ctr: 0.009, learning_state: "stable", delivery_status: "active", product: "prd_abs", bid_strategy: "Lowest cost", config_version: 5 },
  { id: "cmp_tt_main_offer", account: "acc_tt_main", name: "TikTok Ưu đãi tháng 11", objective: "Lead", campaign_type: "Lead generation", daily_budget: 300_000n, spend: 7n * M, customers: 5, qualified: 50, platform_extra_claims: 1, cpm: 29000, ctr: 0.01, learning_state: "stable", delivery_status: "active", product: "prd_abs", bid_strategy: "Lowest cost", config_version: 4 },
  { id: "cmp_tt_video_spark", account: "acc_tt_video", name: "TikTok Spark Ads video học viên", objective: "Video view", campaign_type: "Spark Ads", daily_budget: 250_000n, spend: 6n * M, customers: 3, qualified: 40, platform_extra_claims: 1, cpm: 24000, ctr: 0.007, learning_state: "stable", delivery_status: "unknown", product: "prd_abs", bid_strategy: "Lowest cost", config_version: 2 },
  { id: "cmp_tt_lead_form", account: "acc_tt_lead", name: "TikTok Lead form ABS", objective: "Lead", campaign_type: "Lead generation", daily_budget: 300_000n, spend: 8n * M, customers: 6, qualified: 60, platform_extra_claims: 1, cpm: 33000, ctr: 0.009, learning_state: "stable", delivery_status: "active", product: "prd_abs", bid_strategy: "Cost cap", config_version: 7 },
  { id: "cmp_gg_search_brand", account: "acc_gg_search", name: "Search thương hiệu ABS", objective: "Lead", campaign_type: "Search", daily_budget: 220_000n, spend: 5n * M, customers: 9, qualified: 70, platform_extra_claims: 1, cpm: 140000, ctr: 0.09, learning_state: "stable", delivery_status: "active", product: "prd_abs", bid_strategy: "Maximize conversions", config_version: 10 },
  { id: "cmp_gg_search_generic", account: "acc_gg_search", name: "Search phần mềm AI doanh nghiệp", objective: "Lead", campaign_type: "Search", daily_budget: 500_000n, spend: 13n * M, customers: 15, qualified: 130, platform_extra_claims: 1, cpm: 120000, ctr: 0.045, learning_state: "stable", delivery_status: "active", product: "prd_abs", bid_strategy: "Target CPA", config_version: 8 },
  { id: "cmp_gg_yt_video", account: "acc_gg_yt", name: "YouTube video giới thiệu ABS", objective: "Cân nhắc", campaign_type: "Video", daily_budget: 250_000n, spend: 7n * M, customers: 6, qualified: 50, platform_extra_claims: 1, cpm: 26000, ctr: 0.004, learning_state: "stable", delivery_status: "active", product: "prd_abs", bid_strategy: "Target CPV", config_version: 3 },
  { id: "cmp_gg_acad_search", account: "acc_gg_academy", name: "Search khoá AI Marketing", objective: "Lead", campaign_type: "Search", daily_budget: 200_000n, spend: 5n * M, customers: 0, qualified: 30, platform_extra_claims: 0, cpm: 110000, ctr: 0.05, learning_state: "stable", delivery_status: "active", product: "prd_mkt", bid_strategy: "Maximize clicks", config_version: 5 }
];

export const PROVIDER_OF: Record<string, "meta" | "tiktok" | "google"> = Object.fromEntries(ACCOUNTS.map((a) => [a.id, a.provider]));

/** Số ngày cuối có dữ liệu theo chiến dịch (mô phỏng token hết hạn, trễ, thiếu ngày). */
export const FACT_LIMITS: Record<string, { last_day?: string; missing_days?: string[]; leads_last_day?: string }> = {
  cmp_tt_video_spark: { last_day: "2026-11-24" },
  cmp_tt_lead_form: { leads_last_day: "2026-11-26" },
  cmp_gg_acad_search: { missing_days: ["2026-11-28"] }
};
