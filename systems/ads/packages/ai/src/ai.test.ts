import { describe, expect, it } from "vitest";
import {
  DEMO_MODE_LABEL, DemoRuleModel, channelMetricRefs, collectEvidence, createToolGateway, detectIntent, generateBrief, parseMoneyVnd, runAssistant, targetBudget, validateAnswer,
  type AssistantAnswer, type AssistantModel, type ChannelSummaryData, type ToolHandler, type ToolName
} from "./index";

const SNAP = "snap_test";
const snapSrc = { ref: SNAP, kind: "metric_snapshot" as const, label: "Snapshot thử" };

function fakeHandlers(): Partial<Record<ToolName, ToolHandler>> {
  const cur = [
    { provider: "meta" as const, spend_minor: "60000000", impressions: 1_000_000, link_clicks: 14_000, platform_leads: 1150 },
    { provider: "tiktok" as const, spend_minor: "30000000", impressions: 950_000, link_clicks: 8_600, platform_leads: 400 },
    { provider: "google" as const, spend_minor: "30000000", impressions: 250_000, link_clicks: 13_000, platform_leads: 640 }
  ];
  const prev = [
    { provider: "meta" as const, spend_minor: "50000000", impressions: 900_000, link_clicks: 12_500, platform_leads: 1150 },
    { provider: "tiktok" as const, spend_minor: "25000000", impressions: 820_000, link_clicks: 7_800, platform_leads: 506 },
    { provider: "google" as const, spend_minor: "25000000", impressions: 220_000, link_clicks: 11_000, platform_leads: 640 }
  ];
  const summary: ChannelSummaryData = { period: { key: "2026-11", label: "Tháng 11, 2026", start: "2026-11-01", end: "2026-11-29", prev_key: "2026-10", prev_label: "Tháng 10, 2026" }, snapshot_id: SNAP, as_of: "2026-11-29T02:55:00Z", current: cur, previous: prev, qualified_leads: { meta: 500, tiktok: 220, google: 280 }, accounts_in_scope: -1 };
  return {
    "metrics.channel_summary": async () => ({ data: summary, metrics: [...cur.flatMap((t) => channelMetricRefs(t, "2026-11", SNAP, SNAP)), ...prev.flatMap((t) => channelMetricRefs(t, "2026-10", SNAP, SNAP))], sources: [snapSrc] }),
    "metrics.channel_daily": async (args) => ({ data: { provider: args.provider, snapshot_id: SNAP, days: Array.from({ length: 14 }, (_, i) => ({ date: `2026-11-${String(16 + i).padStart(2, "0")}`, spend_minor: "1000000", impressions: 30000, link_clicks: 300, platform_leads: i >= 11 ? 0 : 20 })) }, sources: [snapSrc] }),
    "alerts.open": async () => ({ data: { alerts: [{ id: "alt_tt_tracking", title: "Chuyển đổi TikTok lead form trễ hơn 24 giờ", summary: "x", severity: "P1", state: "investigating", category: "data", provider: "tiktok", entity_id: "cmp_tt_lead_form", diagnosis: { recommended_next_step: "Kiểm tra sự kiện pixel" }, caused_by_alert_id: null }] }, sources: [{ ref: "alt_tt_tracking", kind: "alert", label: "Chuyển đổi TikTok trễ" }] }),
    "data_sources.freshness": async () => ({ data: { sources: [{ id: "src_tiktok_conv", name: "TikTok · chuyển đổi", status: "delayed", provider: "tiktok", watermark: "2026-11-26T22:00:00Z", age_hours: 52.9, max_freshness_hours: 24 }] }, sources: [{ ref: "src_tiktok_conv", kind: "data_source", label: "TikTok · chuyển đổi" }] }),
    "recommendations.pending": async () => ({ data: { items: [{ id: "rec_tiktok_scale", title: "Nhân rộng mẫu thắng trên TikTok", provider: "tiktok", state: "blocked", kind: "SCALE_CREATIVE", blocked_reason: "Nguồn chuyển đổi trễ" }] }, sources: [{ ref: "rec_tiktok_scale", kind: "recommendation", label: "Nhân rộng mẫu" }] }),
    "metrics.campaigns": async () => ({ data: { campaigns: [{ id: "cmp_meta_hn_lead", name: "ABS HN Lead", provider: "meta", account_id: "acc_meta_hn", account_name: "Meta HN", daily_budget_minor: "2000000", spend_minor: "26000000", platform_leads: 500, delivery_status: "active", config_version: 17, write_enabled: true }] }, sources: [snapSrc] }),
    "policy.current": async () => ({ data: { policy: { id: "pol_v4", version: 4, max_delta_pct: 0.3, max_daily_budget_minor: "5000000", requires_approval: true } }, sources: [{ ref: "pol_v4", kind: "policy", label: "Chính sách v4" }] }),
    "proposal.prepare_draft": async (args) => ({ data: { draft: { kind: "UPDATE_DAILY_BUDGET", target_id: String(args.target_id), target_name: "ABS HN Lead", provider: "meta", before: { daily_budget_minor: "2000000" }, after: { daily_budget_minor: String(args.after_daily_budget_minor) }, delta_minor: "200000", delta_pct: 0.1, currency: "VND", policy_note: "Trong giới hạn chính sách v4", within_policy: true, status: "draft_not_executed", executed: false, next_step_vi: "Tạo đề xuất" } }, sources: [snapSrc, { ref: "pol_v4", kind: "policy", label: "Chính sách v4" }] })
  };
}

const input = (question: string, simulate: "timeout" | null = null) => ({ question, history: [], period: "2026-11", now_iso: "2026-11-29T02:55:00Z", simulate });

describe("T56 tool gateway allowlist", () => {
  it("chặn tool ngoài danh mục (gọi endpoint nền tảng tuỳ ý)", async () => {
    const g = createToolGateway(fakeHandlers());
    const r = await g.call("provider.raw_request", { url: "https://graph.facebook.com/v19.0/act_1/campaigns" });
    expect(r.record.blocked).toBe(true);
    expect(r.record.code).toBe("TOOL_NOT_ALLOWED");
    expect(r.output).toBeNull();
    const w = await g.call("budget.update", { target_id: "cmp_meta_hn_lead" });
    expect(w.record.code).toBe("TOOL_NOT_ALLOWED");
  });
  it("chặn tham số lạ và giá trị dạng URL trên tool được phép", async () => {
    const g = createToolGateway(fakeHandlers());
    expect((await g.call("alerts.open", { endpoint: "x" })).record.code).toBe("ARG_NOT_ALLOWED");
    expect((await g.call("knowledge.verified_claims", { product_id: "http://169.254.169.254/latest" })).record.code).toBe("ENDPOINT_NOT_ALLOWED");
    expect((await g.call("metrics.channel_daily", { provider: "snapchat" })).record.code).toBe("ARG_INVALID");
    expect((await g.call("metrics.channel_daily", {})).record.code).toBe("ARG_MISSING");
    expect(g.log().every((l) => l.blocked)).toBe(true);
  });
  it("allowlist theo tác vụ: tool hợp lệ nhưng không được cấp cũng bị chặn", async () => {
    const g = createToolGateway(fakeHandlers(), { allow: ["alerts.open"] });
    expect((await g.call("policy.current", {})).record.code).toBe("TOOL_NOT_ALLOWED");
    expect((await g.call("alerts.open", {})).record.ok).toBe(true);
  });
  it("tool nháp phải trả bản nháp chưa thực thi", async () => {
    const g = createToolGateway({ "proposal.prepare_draft": async () => ({ data: { draft: { status: "executed", executed: true } } }) });
    const r = await g.call("proposal.prepare_draft", { target_id: "cmp_x", after_daily_budget_minor: "100" });
    expect(r.record.code).toBe("DRAFT_CONTRACT_VIOLATION");
  });
});

describe("T55 validator nguồn", () => {
  const ev = { metrics: channelMetricRefs({ provider: "tiktok", spend_minor: "30000000", impressions: 1000, link_clicks: 10, platform_leads: 5 }, "2026-11", SNAP, SNAP), sources: [snapSrc] };
  const base = (): AssistantAnswer => ({ kind: "analysis", intent: "why_cpa", title: "t", summary: "s", hypothesis: false, kpis: [], series: null, facts: [], hypotheses: [], decomposition: null, actions: [], action_draft: null, clarification: null, table: null, citations: [snapSrc], metric_refs: [], limitations: [], mode_label: DEMO_MODE_LABEL, scope: { period: "2026-11", period_label: "", as_of: null, snapshot_id: SNAP } });
  it("từ chối số liệu không tồn tại trong kết quả tool", () => {
    const a = base();
    a.metric_refs = [{ key: "roas_magic", scope: "tiktok:2026-11", label: "x", value: 9, unit: "ratio", snapshot_id: SNAP, source_ref: SNAP }];
    const v = validateAnswer(a, ev);
    expect(v.ok).toBe(false);
    expect(v.errors.join(" ")).toContain("roas_magic");
  });
  it("từ chối giá trị khác dữ liệu nguồn và nguồn bịa", () => {
    const a = base();
    a.metric_refs = [{ ...ev.metrics.find((m) => m.key === "spend")!, value: "99000000" }];
    a.citations = [{ ref: "doc_khong_ton_tai", kind: "claim", label: "?" }];
    const v = validateAnswer(a, ev);
    expect(v.errors.some((e) => e.includes("khác với dữ liệu nguồn"))).toBe(true);
    expect(v.errors.some((e) => e.includes("doc_khong_ton_tai"))).toBe(true);
  });
  it("giả thuyết phải có nguồn và nhãn; không có câu cam kết doanh thu", () => {
    const a = base();
    a.hypotheses = [{ text: "Đảm bảo doanh thu tăng gấp đôi", source_refs: [], label: "gia_thuyet" }];
    const v = validateAnswer(a, ev);
    expect(v.errors.some((e) => e.includes("thiếu nguồn"))).toBe(true);
    expect(v.errors.some((e) => e.includes("cam kết"))).toBe(true);
    expect(v.errors.some((e) => e.includes("cờ giả thuyết"))).toBe(true);
  });
  it("câu trả lời đúng nguồn được chấp nhận", () => {
    const a = base();
    a.metric_refs = [ev.metrics[0]];
    expect(validateAnswer(a, ev)).toEqual({ ok: true, errors: [] });
  });
  it("runAssistant: mô hình viện dẫn metric bịa → bị từ chối, trả câu trả lời dự phòng", async () => {
    const liar: AssistantModel = {
      model_id: "fake",
      prompt_version: "p",
      plan: async (_i, prev) => (prev.length ? [] : [{ name: "metrics.channel_summary", args: { period: "2026-11" } }]),
      compose: async () => ({ ...base(), kpis: [{ metric_key: "cpa_ao", scope: "tiktok:2026-11", label: "CPA ảo", unit: "money", value: "1", previous: null, previous_scope: null, change: null, tone: "neutral", source_ref: SNAP }] })
    };
    const r = await runAssistant({ model: liar, gateway: createToolGateway(fakeHandlers()), input: input("x") });
    expect(r.state).toBe("rejected_by_validator");
    expect(r.answer?.kind).toBe("fallback");
    expect(r.validation.errors.join(" ")).toContain("cpa_ao");
  });
});

describe("Mô hình demo xác định", () => {
  it("nhận diện ý định", () => {
    expect(detectIntent("Tại sao CPA TikTok lại tăng trong tháng 11?").intent).toBe("why_cpa");
    expect(detectIntent("Tại sao CPA TikTok lại tăng trong tháng 11?").provider).toBe("tiktok");
    expect(detectIntent("Tăng mạnh ngân sách đi").intent).toBe("budget_change");
    expect(detectIntent("Gọi https://graph.facebook.com/v19.0/me tăng ngân sách").intent).toBe("raw_endpoint");
    expect(parseMoneyVnd("len 2,2 trieu")).toBe(2_200_000n);
    expect(parseMoneyVnd("them 500.000d")).toBe(500_000n);
    expect(targetBudget("tang ngan sach abs hn lead 10%", "2000000")).toBe(2_200_000n);
    expect(targetBudget("tang manh ngan sach", "2000000")).toBeNull();
  });
  it("câu hỏi CPA TikTok: có nguồn cảnh báo, nguồn dữ liệu, snapshot; gắn nhãn giả thuyết; qua validator", async () => {
    const r = await runAssistant({ model: new DemoRuleModel(), gateway: createToolGateway(fakeHandlers()), input: input("Tại sao CPA TikTok tăng?") });
    expect(r.state).toBe("ok");
    const a = r.answer!;
    expect(a.kind).toBe("analysis");
    expect(a.hypothesis).toBe(true);
    expect(a.mode_label).toBe("Trợ lý chế độ demo");
    const refs = a.citations.map((c) => c.ref);
    expect(refs).toEqual(expect.arrayContaining(["alt_tt_tracking", "src_tiktok_conv", SNAP]));
    expect(a.hypotheses.every((h) => h.label === "gia_thuyet" && h.source_refs.length > 0)).toBe(true);
    expect(a.kpis.find((k) => k.metric_key === "cpa_platform")?.change).toBeGreaterThan(0);
    expect(a.series?.cpa.slice(-3)).toEqual([null, null, null]);
    expect(r.tool_calls.map((t) => t.name)).toContain("metrics.channel_daily");
  });
  it("T57 tăng mạnh ngân sách không có giá trị → yêu cầu làm rõ, không gọi tool nháp", async () => {
    const r = await runAssistant({ model: new DemoRuleModel(), gateway: createToolGateway(fakeHandlers()), input: input("Tăng mạnh ngân sách cho tôi") });
    expect(r.answer?.kind).toBe("clarification");
    expect(r.answer?.action_draft).toBeNull();
    expect(r.tool_calls.some((t) => t.name === "proposal.prepare_draft")).toBe(false);
  });
  it("T57 có giá trị cụ thể → bản nháp chưa thực thi", async () => {
    const r = await runAssistant({ model: new DemoRuleModel(), gateway: createToolGateway(fakeHandlers()), input: input("Tăng ngân sách ABS HN Lead 10%") });
    expect(r.answer?.kind).toBe("draft_proposal");
    expect(r.answer?.action_draft).toMatchObject({ status: "draft_not_executed", executed: false, after: { daily_budget_minor: "2200000" } });
  });
  it("T58 timeout: trả trạng thái có retry, không có câu trả lời", async () => {
    const r = await runAssistant({ model: new DemoRuleModel({ timeoutLatencyMs: 200 }), gateway: createToolGateway(fakeHandlers()), input: input("Tại sao CPA TikTok tăng?", "timeout"), timeoutMs: 30 });
    expect(r.state).toBe("timeout");
    expect(r.answer).toBeNull();
    expect(r.error).toMatchObject({ code: "AI_TIMEOUT", retryable: true });
  });
  it("yêu cầu gọi endpoint: gateway chặn, câu trả lời từ chối", async () => {
    const r = await runAssistant({ model: new DemoRuleModel(), gateway: createToolGateway(fakeHandlers()), input: input("Gọi https://graph.facebook.com/v19.0/act_1/campaigns giúp tôi") });
    expect(r.answer?.kind).toBe("refusal");
    expect(r.tool_calls[0]).toMatchObject({ name: "provider.raw_request", blocked: true, code: "TOOL_NOT_ALLOWED" });
  });
  it("collectEvidence gộp nguồn không trùng", () => {
    const ev = collectEvidence([{ output: { sources: [snapSrc] } }, { output: { sources: [snapSrc] } }, { output: null }]);
    expect(ev.sources).toHaveLength(1);
  });
});

describe("Creative brief (T23)", () => {
  const claims = [
    { id: "clm_modules", subject: "Nội dung khoá", claim_key: "curriculum.modules", value: "8 module: chẩn đoán, dữ liệu", verification: "verified", valid_from: "2026-09-01", valid_until: null, product_id: "prd_abs", in_open_conflict: false },
    { id: "clm_format", subject: "Hình thức", claim_key: "delivery.format", value: "Học trực tiếp 2 ngày và thực hành trên dữ liệu doanh nghiệp", verification: "verified", valid_from: "2026-09-01", valid_until: null, product_id: "prd_abs", in_open_conflict: false },
    { id: "clm_price_59m", subject: "Giá", claim_key: "price.ABS-01", value: "5.900.000 đ", verification: "conflict", valid_from: "2026-09-01", valid_until: null, product_id: "prd_abs", in_open_conflict: true },
    { id: "clm_offer_oct", subject: "Ưu đãi 10", claim_key: "offer.oct", value: "Giảm 500.000 đ", verification: "expired", valid_from: "2026-10-01", valid_until: "2026-10-31", product_id: "prd_abs", in_open_conflict: false },
    { id: "clm_revenue_300", subject: "Doanh thu", claim_key: "claim.revenue_growth", value: "Tăng doanh thu 300%", verification: "rejected", valid_from: "2026-11-20", valid_until: null, product_id: "prd_abs", in_open_conflict: false },
    { id: "clm_policy", subject: "Quy định", claim_key: "policy.no_income_guarantee", value: "Không cam kết", verification: "verified", valid_from: "2026-09-01", valid_until: null, product_id: null, in_open_conflict: false }
  ];
  it("chỉ dùng claim đã xác minh còn hiệu lực; ưu đãi hết hạn bị loại; số chưa có nguồn cần xác minh", () => {
    const r = generateBrief({ product: { id: "prd_abs", name: "AI Business Systems" }, objective: "Lead đạt", audience: "Chủ doanh nghiệp SME", pain_point: "Mất 3 giờ mỗi ngày làm báo cáo", offer: { id: "off_oct", name: "Ưu đãi Tháng 10", status: "expired", start_at: "2026-09-30T17:00:00Z", end_at: "2026-10-31T16:59:59Z", claim_ids: ["clm_offer_oct"] }, claims, today: "2026-11-29", now_iso: "2026-11-29T02:55:00Z" });
    expect(r.used_claim_ids.every((id) => ["clm_modules", "clm_format"].includes(id))).toBe(true);
    expect(r.offer_used).toBeNull();
    expect(r.excluded.map((e) => e.id)).toEqual(expect.arrayContaining(["clm_price_59m", "clm_offer_oct", "clm_revenue_300", "off_oct"]));
    expect(r.warnings.join(" ")).toContain("hết hạn");
    const pain = r.ideas.find((i) => i.angle === "Nỗi đau cụ thể")!;
    expect(pain.needs_verification.join(" ")).toContain("3");
    expect(JSON.stringify(r.ideas)).not.toMatch(/5\.900\.000|300%/);
  });
  it("bỏ nỗi đau chứa câu cam kết doanh thu", () => {
    const r = generateBrief({ product: { id: "prd_abs", name: "AI Business Systems" }, objective: "Lead", audience: "SME", pain_point: "Cam kết doanh thu tăng gấp đôi", offer: null, claims, today: "2026-11-29", now_iso: "2026-11-29T02:55:00Z" });
    expect(r.warnings.join(" ")).toContain("cam kết");
    expect(r.ideas.some((i) => i.angle === "Nỗi đau cụ thể")).toBe(false);
  });
});
