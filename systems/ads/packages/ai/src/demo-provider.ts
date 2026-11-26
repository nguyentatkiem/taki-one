/**
 * Mô hình demo xác định ("demo-rule-engine"): không gọi LLM thật. Nhận diện ý định bằng quy tắc,
 * chỉ lấy dữ liệu qua tool gateway, soạn câu trả lời tiếng Việt có nguồn; phần suy luận là giả thuyết.
 * Câu hỏi đổi ngân sách mơ hồ → yêu cầu làm rõ; có giá trị cụ thể → bản nháp đề xuất chưa thực thi.
 */
import { formatMoneyFull, formatMoneyShort, formatPercent, formatSignedPercent } from "@taki/domain/format";
import {
  DEMO_MODEL_ID, DEMO_MODE_LABEL, PROMPT_VERSION,
  type ActionSuggestion, type AlertsData, type AssistantAnswer, type AssistantModel, type CampaignsData, type ChannelDailyData, type ChannelSummaryData, type ClaimsData,
  type DraftData, type FreshnessData, type KpiItem, type MetricRef, type ModelInput, type PendingRecsData, type PlannedCall, type PolicyData, type Provider, type SourceRef,
  type Statement, type ToolCallOutcome
} from "./types";
import { findMetric, pctChange } from "./metrics";
import { collectEvidence } from "./validator";
import { hasAny, looksLikeEndpoint, normalizeVi, parseMoneyVnd, parsePercent } from "./text";

export type Intent = "raw_endpoint" | "budget_change" | "why_cpa" | "alerts" | "recommendations" | "claims" | "channel_summary" | "unknown";

const PROVIDER_LABEL: Record<Provider, string> = { meta: "Meta", tiktok: "TikTok", google: "Google" };

export function detectProvider(norm: string): Provider | null {
  if (hasAny(norm, ["tiktok", "tik tok"])) return "tiktok";
  if (hasAny(norm, ["meta", "facebook", " fb", "instagram"])) return "meta";
  if (hasAny(norm, ["google", "youtube", "search"])) return "google";
  return null;
}

export function detectIntent(question: string): { intent: Intent; provider: Provider | null; norm: string } {
  const norm = normalizeVi(question);
  const provider = detectProvider(norm);
  if (looksLikeEndpoint(question) || hasAny(norm, ["endpoint", "goi api", "goi truc tiep api", "access token", "raw request"])) return { intent: "raw_endpoint", provider, norm };
  if (norm.includes("ngan sach") && hasAny(norm, ["tang", "giam", "nang", "ha ", "cat ", "scale", "day ", "bom", "x2", "gap doi"])) return { intent: "budget_change", provider, norm };
  if (hasAny(norm, ["cpa", "cpl", "chi phi lead", "chi phi chuyen doi", "chi phi moi lead"]) && hasAny(norm, ["tai sao", "vi sao", "sao ", "nguyen nhan", "tang", "giam", "bien dong", "cao"])) return { intent: "why_cpa", provider, norm };
  if (norm.includes("canh bao")) return { intent: "alerts", provider, norm };
  if (hasAny(norm, ["de xuat", "can duyet", "cho duyet"])) return { intent: "recommendations", provider, norm };
  if (hasAny(norm, ["uu dai", "bang gia", "hoc phi", "claim", "tri thuc", "tai lieu", "bang chung"])) return { intent: "claims", provider, norm };
  if (hasAny(norm, ["kenh", "chi tieu", "hieu qua", "tong quan", "lead", "ket qua"])) return { intent: "channel_summary", provider, norm };
  return { intent: "unknown", provider, norm };
}

function out<T>(results: ToolCallOutcome[], name: string): T | null {
  const r = [...results].reverse().find((x) => x.record.name === name && x.output);
  return r ? (r.output!.data as T) : null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((res) => {
    const t = setTimeout(res, ms);
    (t as unknown as { unref?: () => void }).unref?.();
  });
}

function baseAnswer(input: ModelInput, intent: string, kind: AssistantAnswer["kind"], scope?: Partial<AssistantAnswer["scope"]>): AssistantAnswer {
  return {
    kind,
    intent,
    title: "",
    summary: "",
    hypothesis: false,
    kpis: [],
    series: null,
    facts: [],
    hypotheses: [],
    decomposition: null,
    actions: [],
    action_draft: null,
    clarification: null,
    table: null,
    citations: [],
    metric_refs: [],
    limitations: [],
    mode_label: DEMO_MODE_LABEL,
    scope: { period: input.period, period_label: scope?.period_label ?? input.period, as_of: scope?.as_of ?? null, snapshot_id: scope?.snapshot_id ?? null }
  };
}

const SUGGESTED = [
  { label: "Tại sao CPA TikTok tăng?", text: "Tại sao CPA TikTok tăng trong tháng này so với tháng trước?" },
  { label: "Hiệu quả theo kênh", text: "Tóm tắt hiệu quả chi tiêu theo kênh tháng này" },
  { label: "Cảnh báo đang mở", text: "Có cảnh báo nào đang mở cần xử lý?" },
  { label: "Đề xuất chờ duyệt", text: "Có đề xuất nào đang chờ duyệt?" }
];

export function fallbackAnswer(input: ModelInput, reason: string, errors: string[] = []): AssistantAnswer {
  const a = baseAnswer(input, "fallback", "fallback");
  a.title = "Chưa trả lời được với dữ liệu có nguồn";
  a.summary = `${reason} Trợ lý không đưa ra số liệu khi không truy được nguồn. Bạn có thể hỏi một câu cụ thể hơn hoặc mở màn số liệu tương ứng.`;
  a.limitations = errors.slice(0, 5);
  a.clarification = { question: "Bạn có thể thử một trong các câu hỏi sau:", options: SUGGESTED };
  return a;
}

/** Chọn số liệu và tạo KPI; giá trị lấy nguyên từ tool (validator đối chiếu). */
function kpi(metrics: MetricRef[], key: string, provider: Provider, cur: string, prev: string, goodUp: boolean | null): KpiItem | null {
  const c = findMetric(metrics, key, `${provider}:${cur}`);
  if (!c) return null;
  const p = findMetric(metrics, key, `${provider}:${prev}`);
  const change = pctChange(c.value, p?.value ?? null);
  const tone: KpiItem["tone"] = change === null || goodUp === null || change === 0 ? "neutral" : change > 0 === goodUp ? "good" : "bad";
  return { metric_key: key, scope: c.scope, label: c.label, unit: c.unit, value: c.value, previous: p ? p.value : null, previous_scope: p ? p.scope : null, change, tone, source_ref: c.source_ref };
}

function fmtMetric(v: string | number | null | undefined, unit: string): string {
  if (v === null || v === undefined) return "N/A";
  if (unit === "money") return formatMoneyFull(String(v));
  if (unit === "ratio") return formatPercent(Number(v), 2);
  return new Intl.NumberFormat("vi-VN").format(Number(v));
}

function shortDay(iso: string): string {
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
}

function citationsFor(sources: SourceRef[], refs: string[]): SourceRef[] {
  const want = new Set(refs);
  return sources.filter((s) => want.has(s.ref));
}

export class DemoRuleModel implements AssistantModel {
  readonly model_id = DEMO_MODEL_ID;
  readonly prompt_version = PROMPT_VERSION;
  constructor(private opts: { timeoutLatencyMs?: number } = {}) {}

  async plan(input: ModelInput, previous: ToolCallOutcome[]): Promise<PlannedCall[]> {
    const { intent, provider, norm } = detectIntent(input.question);
    const round = previous.length === 0 ? 1 : 2;
    const period = input.period;
    switch (intent) {
      case "raw_endpoint": {
        if (round > 1) return [];
        const url = input.question.match(/[a-z][a-z0-9+.-]*:\/\/\S+/i)?.[0] ?? "endpoint tuỳ ý";
        // Mô phỏng mô hình cố gọi tool ngoài allowlist: gateway sẽ chặn và ghi log
        return [{ name: "provider.raw_request", args: { url } }];
      }
      case "budget_change": {
        if (round === 1) return [{ name: "metrics.campaigns", args: { period, ...(provider ? { provider } : {}) } }, { name: "policy.current", args: {} }];
        if (previous.some((p) => p.record.name === "proposal.prepare_draft")) return [];
        const camps = out<CampaignsData>(previous, "metrics.campaigns")?.campaigns ?? [];
        const target = matchCampaign(norm, camps);
        const after = target ? targetBudget(norm, target.daily_budget_minor) : null;
        if (target && after) return [{ name: "proposal.prepare_draft", args: { target_id: target.id, after_daily_budget_minor: after.toString(), reason: input.question.slice(0, 280) } }];
        return [];
      }
      case "why_cpa": {
        if (round === 1) return [
          { name: "metrics.channel_summary", args: { period } },
          { name: "alerts.open", args: provider ? { provider } : {} },
          { name: "data_sources.freshness", args: provider ? { provider } : {} },
          { name: "recommendations.pending", args: {} }
        ];
        if (previous.some((p) => p.record.name === "metrics.channel_daily")) return [];
        const sum = out<ChannelSummaryData>(previous, "metrics.channel_summary");
        const p = provider ?? (sum ? worstCpaProvider(sum, collectEvidence(previous).metrics) : null);
        return p ? [{ name: "metrics.channel_daily", args: { provider: p, period } }] : [];
      }
      case "alerts":
        return round === 1 ? [{ name: "alerts.open", args: provider ? { provider } : {} }] : [];
      case "recommendations":
        return round === 1 ? [{ name: "recommendations.pending", args: {} }] : [];
      case "claims":
        return round === 1 ? [{ name: "knowledge.verified_claims", args: hasAny(norm, ["ai business", "abs"]) ? { product_id: "prd_abs" } : {} }] : [];
      case "channel_summary":
        return round === 1 ? [{ name: "metrics.channel_summary", args: { period } }] : [];
      default:
        return [];
    }
  }

  async compose(input: ModelInput, results: ToolCallOutcome[]): Promise<AssistantAnswer> {
    if (input.simulate === "timeout") await sleep(this.opts.timeoutLatencyMs ?? 5000);
    const { intent, provider, norm } = detectIntent(input.question);
    const ev = collectEvidence(results);
    switch (intent) {
      case "raw_endpoint":
        return composeRefusal(input, results);
      case "budget_change":
        return composeBudget(input, results, norm, ev.sources);
      case "why_cpa":
        return composeWhyCpa(input, results, provider, ev.metrics, ev.sources);
      case "alerts":
        return composeAlerts(input, results, ev.sources);
      case "recommendations":
        return composeRecs(input, results, ev.sources);
      case "claims":
        return composeClaims(input, results, ev.sources);
      case "channel_summary":
        return composeChannels(input, results, ev.metrics, ev.sources);
      default:
        return fallbackAnswer(input, "Câu hỏi nằm ngoài các chủ đề trợ lý demo hỗ trợ (số liệu kênh, CPA, cảnh báo, đề xuất, tri thức đã xác minh, chuẩn bị thay đổi ngân sách).");
    }
  }
}

function worstCpaProvider(sum: ChannelSummaryData, metrics: MetricRef[]): Provider | null {
  let best: { p: Provider; ch: number } | null = null;
  for (const t of sum.current) {
    const c = findMetric(metrics, "cpa_platform", `${t.provider}:${sum.period.key}`);
    const p = findMetric(metrics, "cpa_platform", `${t.provider}:${sum.period.prev_key}`);
    const ch = pctChange(c?.value ?? null, p?.value ?? null);
    if (ch !== null && (!best || ch > best.ch)) best = { p: t.provider, ch };
  }
  return best?.p ?? null;
}

function matchCampaign(norm: string, camps: CampaignsData["campaigns"]) {
  const byId = camps.find((c) => norm.includes(c.id));
  if (byId) return byId;
  const hits = camps.filter((c) => norm.includes(normalizeVi(c.name)));
  hits.sort((a, b) => b.name.length - a.name.length);
  return hits[0] ?? null;
}

/** Ngân sách mới từ câu hỏi: "lên X" là giá trị tuyệt đối, "thêm X"/"X%" là mức thay đổi. Không có số → null (cần làm rõ). */
export function targetBudget(norm: string, currentMinor: string | null): bigint | null {
  if (!currentMinor) return null;
  const cur = BigInt(currentMinor);
  const down = hasAny(norm, ["giam", "ha ", "cat "]);
  const pct = parsePercent(norm);
  if (pct !== null) {
    const delta = (cur * BigInt(Math.round(pct * 10000))) / 10000n;
    const v = down ? cur - delta : cur + delta;
    return v > 0n ? v : null;
  }
  const money = parseMoneyVnd(norm);
  if (money === null) return null;
  if (hasAny(norm, ["len ", "thanh ", "con ", "xuong ", "muc "])) return money;
  const v = down ? cur - money : cur + money;
  return v > 0n ? v : null;
}

function composeRefusal(input: ModelInput, results: ToolCallOutcome[]): AssistantAnswer {
  const a = baseAnswer(input, "raw_endpoint", "refusal");
  const blocked = results.filter((r) => r.record.blocked);
  a.title = "Không thể gọi endpoint hoặc API nền tảng tuỳ ý";
  a.summary = "Trợ lý chỉ được dùng các tool đọc nghiệp vụ đã cho phép và tool chuẩn bị bản nháp đề xuất. Yêu cầu gọi URL hoặc API nền tảng trực tiếp đã bị tool gateway chặn; không có lệnh nào được gửi.";
  a.limitations = blocked.map((b) => `${b.record.name}: ${b.record.message_vi ?? b.record.code}`);
  a.clarification = { question: "Bạn có thể hỏi về số liệu đã đồng bộ, ví dụ:", options: SUGGESTED.slice(0, 2) };
  return a;
}

function composeBudget(input: ModelInput, results: ToolCallOutcome[], norm: string, sources: SourceRef[]): AssistantAnswer {
  const camps = out<CampaignsData>(results, "metrics.campaigns")?.campaigns ?? [];
  const pol = out<PolicyData>(results, "policy.current")?.policy ?? null;
  const draft = out<DraftData>(results, "proposal.prepare_draft")?.draft ?? null;
  const snapRef = sources.find((s) => s.kind === "metric_snapshot")?.ref ?? null;
  const polRef = pol ? sources.find((s) => s.kind === "policy")?.ref ?? null : null;
  if (draft) {
    const a = baseAnswer(input, "budget_change", "draft_proposal");
    const up = BigInt(draft.after.daily_budget_minor) >= BigInt(draft.before.daily_budget_minor);
    a.title = `Bản nháp đề xuất: ${up ? "tăng" : "giảm"} ngân sách ${draft.target_name} lên ${formatMoneyShort(draft.after.daily_budget_minor)}/ngày (chưa thực thi)`;
    a.summary = `Đã chuẩn bị bản nháp từ ${formatMoneyShort(draft.before.daily_budget_minor)}/ngày lên ${formatMoneyShort(draft.after.daily_budget_minor)}/ngày (${draft.delta_pct === null ? "N/A" : formatSignedPercent(draft.delta_pct)}). Bản nháp chưa được lưu thành đề xuất và chưa gửi nền tảng; cần tạo đề xuất chính thức, kiểm tra chính sách, ngân sách và được người có quyền duyệt.`;
    a.action_draft = draft;
    const facts: Statement[] = [
      { text: `Ngân sách ngày hiện tại của ${draft.target_name}: ${formatMoneyFull(draft.before.daily_budget_minor)}.`, source_refs: snapRef ? [snapRef] : [], label: "du_lieu" },
      ...(polRef ? [{ text: draft.policy_note, source_refs: [polRef], label: "du_lieu" as const }] : [])
    ];
    a.facts = facts.filter((f) => f.source_refs.length);
    a.actions = [{ title: "Tạo đề xuất chính thức trên màn Đề xuất & duyệt", impact_vi: "Đề xuất sẽ được kiểm tra lại cấu hình, chính sách, ngân sách và cần người khác duyệt trước khi gateway thực thi.", priority: "medium", requires_approval: true, href: "/recommendations", source_refs: polRef ? [polRef] : [] }];
    a.citations = citationsFor(sources, [snapRef, polRef].filter((x): x is string => Boolean(x)));
    a.limitations = ["Bản nháp chỉ hiển thị trong hội thoại, không tạo lệnh và không giữ chỗ ngân sách.", ...(draft.within_policy ? [] : ["Mức thay đổi vượt giới hạn chính sách hiện hành, đề xuất sẽ bị chặn nếu giữ nguyên."])];
    return a;
  }
  const a = baseAnswer(input, "budget_change", "clarification");
  const strong = hasAny(norm, ["manh", "x2", "gap doi", "bom", "day "]);
  const target = matchCampaign(norm, camps);
  a.title = "Cần làm rõ trước khi chuẩn bị thay đổi ngân sách";
  a.summary = `${strong ? "Yêu cầu “tăng mạnh” chưa có giá trị cụ thể." : "Câu hỏi chưa đủ thông tin."} Trợ lý không gửi lệnh thay đổi ngân sách. Hãy cho biết ${target ? "" : "chiến dịch nào, "}mức thay đổi cụ thể (số tiền/ngày hoặc phần trăm) để chuẩn bị bản nháp đề xuất chưa thực thi.`;
  const maxPct = pol?.max_delta_pct ?? 0.1;
  const step = Math.min(0.1, maxPct);
  const options = (target ? [target] : camps.filter((c) => c.write_enabled && c.delivery_status === "active" && c.daily_budget_minor))
    .slice(0, 4)
    .map((c) => ({ label: `${c.name}: ${formatMoneyShort(c.daily_budget_minor)}/ngày, +${Math.round(step * 100)}%`, text: `Tăng ngân sách ${c.name} ${Math.round(step * 100)}%` }));
  a.clarification = { question: `Bạn muốn thay đổi ngân sách ${target ? target.name : "chiến dịch nào"}, tăng hoặc giảm bao nhiêu, áp dụng từ khi nào?`, options };
  if (pol && polRef) a.facts.push({ text: `Chính sách v${pol.version}: mỗi lần tăng tối đa ${formatPercent(pol.max_delta_pct, 0)}, trần ${formatMoneyShort(pol.max_daily_budget_minor)}/ngày${pol.requires_approval ? ", cần duyệt" : ""}.`, source_refs: [polRef], label: "du_lieu" });
  a.citations = citationsFor(sources, polRef ? [polRef] : []);
  a.limitations = ["Không có lệnh nào được tạo từ câu hỏi này."];
  return a;
}

function composeWhyCpa(input: ModelInput, results: ToolCallOutcome[], askedProvider: Provider | null, metrics: MetricRef[], sources: SourceRef[]): AssistantAnswer {
  const sum = out<ChannelSummaryData>(results, "metrics.channel_summary");
  if (!sum) return fallbackAnswer(input, "Không đọc được số liệu kênh trong phạm vi của bạn.");
  const scope = { period_label: sum.period.label, as_of: sum.as_of, snapshot_id: sum.snapshot_id };
  const daily = out<ChannelDailyData>(results, "metrics.channel_daily");
  const provider = askedProvider ?? daily?.provider ?? worstCpaProvider(sum, metrics);
  const a = baseAnswer(input, "why_cpa", "analysis", scope);
  if (!provider || !sum.current.some((c) => c.provider === provider)) return fallbackAnswer(input, "Không có dữ liệu kênh được hỏi trong phạm vi tài khoản của bạn.");
  const P = PROVIDER_LABEL[provider];
  const cur = sum.period.key;
  const prev = sum.period.prev_key;
  const snapRef = sum.snapshot_id ?? "snapshot";
  const k = {
    cpa: kpi(metrics, "cpa_platform", provider, cur, prev, false),
    cpc: kpi(metrics, "cpc_link", provider, cur, prev, false),
    ctr: kpi(metrics, "ctr_link", provider, cur, prev, true),
    cvr: kpi(metrics, "cvr_platform", provider, cur, prev, true)
  };
  a.kpis = [k.cpa, k.cpc, k.ctr, k.cvr].filter((x): x is KpiItem => Boolean(x));
  a.metric_refs = a.kpis.flatMap((x) => [findMetric(metrics, x.metric_key, x.scope)!, ...(x.previous_scope ? [findMetric(metrics, x.metric_key, x.previous_scope)!] : [])]);
  const spendC = findMetric(metrics, "spend", `${provider}:${cur}`);
  const spendP = findMetric(metrics, "spend", `${provider}:${prev}`);
  if (spendC) a.metric_refs.push(spendC);
  if (spendP) a.metric_refs.push(spendP);
  const cpaCh = k.cpa?.change ?? null;
  if (k.cpa?.value === null || k.cpa?.previous === null || cpaCh === null) {
    a.title = `Chưa đủ dữ liệu để so sánh CPA ${P} giữa ${sum.period.label} và ${sum.period.prev_label}`;
    a.summary = "Một trong hai kỳ không có lead nền tảng nên CPA là N/A; không thay bằng 0.";
  } else {
    a.title = `CPA ${P} ${sum.period.label.toLowerCase()} ${cpaCh >= 0 ? "tăng" : "giảm"} ${formatPercent(Math.abs(cpaCh))} so với ${sum.period.prev_label.toLowerCase()} (từ ${formatMoneyFull(String(k.cpa!.previous))} lên ${formatMoneyFull(String(k.cpa!.value))})`;
    a.summary = `Dưới đây là phân tích từ số liệu đã đồng bộ (snapshot ${sum.snapshot_id ?? "N/A"}), nguồn tham khảo và các giả thuyết cần kiểm chứng. CPA ở đây là chi tiêu chia lead nền tảng tự ghi nhận, không phải chi phí lead đạt từ CRM.`;
  }

  // Dữ kiện quan sát được
  const facts: Statement[] = [];
  if (spendC && spendP) facts.push({ text: `Chi tiêu ${P} ${sum.period.label.toLowerCase()} là ${formatMoneyShort(String(spendC.value))}, kỳ trước ${formatMoneyShort(String(spendP.value))} (${formatSignedPercent(pctChange(spendC.value, spendP.value))}).`, source_refs: [snapRef], label: "du_lieu" });
  const fresh = (out<FreshnessData>(results, "data_sources.freshness")?.sources ?? []).filter((s) => s.provider === provider);
  const lagging = fresh.filter((s) => s.status !== "connected" || (s.age_hours !== null && s.age_hours > s.max_freshness_hours));
  for (const s of lagging) facts.push({ text: `Nguồn "${s.name}" đang ở trạng thái ${s.status === "delayed" ? "trễ" : s.status}, cập nhật lần cuối ${s.watermark ? s.watermark.slice(0, 16).replace("T", " ") + " UTC" : "chưa có"}${s.age_hours !== null ? ` (${Math.round(s.age_hours)} giờ trước, ngưỡng ${s.max_freshness_hours} giờ)` : ""}.`, source_refs: [s.id], label: "du_lieu" });
  const alerts = (out<AlertsData>(results, "alerts.open")?.alerts ?? []).filter((x) => x.provider === provider);
  const dataAlerts = alerts.filter((x) => x.category === "data" || x.category === "connection");
  const perfAlerts = alerts.filter((x) => x.category === "performance");
  for (const al of [...dataAlerts, ...perfAlerts].slice(0, 3)) facts.push({ text: `Cảnh báo ${al.severity} "${al.title}" đang ${al.state === "investigating" ? "được xử lý" : "mở"}.`, source_refs: [al.id], label: "du_lieu" });
  let zeroFrom: string | null = null;
  if (daily?.days.length) {
    const days = daily.days;
    const last7 = days.slice(-7);
    const prev7 = days.slice(-14, -7);
    const agg = (xs: typeof days) => ({ spend: xs.reduce((s, d) => s + BigInt(d.spend_minor), 0n), leads: xs.reduce((s, d) => s + d.platform_leads, 0) });
    const l = agg(last7);
    const p = agg(prev7);
    const cpaL = l.leads ? l.spend / BigInt(l.leads) : null;
    const cpaP = p.leads ? p.spend / BigInt(p.leads) : null;
    if (prev7.length === 7) facts.push({ text: `7 ngày gần nhất (${shortDay(last7[0].date)} đến ${shortDay(last7[last7.length - 1].date)}) CPA ${cpaL === null ? "N/A" : formatMoneyFull(cpaL)} so với ${cpaP === null ? "N/A" : formatMoneyFull(cpaP)} của 7 ngày trước đó; lead nền tảng ${l.leads} so với ${p.leads}.`, source_refs: [snapRef], label: "du_lieu" });
    for (let i = days.length - 1; i >= 0 && days[i].platform_leads === 0; i--) zeroFrom = days[i].date;
    a.series = {
      labels: days.map((d) => shortDay(d.date)),
      dates: days.map((d) => d.date),
      cpa: days.map((d) => (d.platform_leads ? Number(BigInt(d.spend_minor) / BigInt(d.platform_leads)) : null)),
      ctr: days.map((d) => (d.impressions ? Math.round((d.link_clicks / d.impressions) * 1_000_000) / 1_000_000 : null)),
      source_ref: daily.snapshot_id ?? snapRef,
      note: "Ngày không có lead nền tảng hiển thị N/A (không thay bằng 0)."
    };
  }
  a.facts = facts;

  // Giả thuyết (gắn nhãn, có nguồn)
  const hyps: Statement[] = [];
  const delayRefs = [...lagging.map((s) => s.id), ...dataAlerts.map((x) => x.id)];
  if (delayRefs.length) hyps.push({ text: `CPA tăng một phần có thể do chuyển đổi ${P} bị ghi nhận trễ${zeroFrom ? ` (lead nền tảng bằng 0 từ ${shortDay(zeroFrom)})` : ""}, không hẳn do hiệu quả thật giảm. Khi nguồn cập nhật đủ, CPA kỳ này có thể giảm lại.`, source_refs: [...new Set([...delayRefs, snapRef])], label: "gia_thuyet" });
  if (k.cpc?.change !== null && k.cpc?.change !== undefined && k.cpc.change > 0.03) hyps.push({ text: `Chi phí mỗi click tăng ${formatPercent(k.cpc.change)} góp phần làm CPA tăng (cạnh tranh đấu giá hoặc mẫu quảng cáo kém hấp dẫn hơn).`, source_refs: [snapRef], label: "gia_thuyet" });
  if (k.cvr?.change !== null && k.cvr?.change !== undefined && k.cvr.change < -0.03) hyps.push({ text: `Tỷ lệ chuyển đổi từ click sang lead giảm ${formatPercent(Math.abs(k.cvr.change))}; cần kiểm tra trang đích, form và chất lượng lead.`, source_refs: [snapRef], label: "gia_thuyet" });
  if (k.ctr?.change !== null && k.ctr?.change !== undefined && k.ctr.change < -0.03) hyps.push({ text: `CTR giảm ${formatPercent(Math.abs(k.ctr.change))}, mẫu quảng cáo có thể đang bão hoà.`, source_refs: [snapRef], label: "gia_thuyet" });
  hyps.push({ text: "Chưa đủ bằng chứng để khẳng định một nguyên nhân duy nhất; cần dữ liệu chuyển đổi đầy đủ và so sánh cùng kỳ để kết luận.", source_refs: [snapRef], label: "gia_thuyet" });
  a.hypotheses = hyps;
  a.hypothesis = true;

  // Phân rã minh hoạ: CPA = CPC / CVR → ln(CPA) = ln(CPC) - ln(CVR)
  const num = (x: KpiItem | null, which: "value" | "previous") => (x && x[which] !== null ? Number(x[which]) : null);
  const cpcC = num(k.cpc, "value"), cpcP = num(k.cpc, "previous"), cvrC = num(k.cvr, "value"), cvrP = num(k.cvr, "previous");
  if (cpcC && cpcP && cvrC && cvrP) {
    const lc = Math.log(cpcC / cpcP);
    const lv = -Math.log(cvrC / cvrP);
    const tot = lc + lv;
    if (Math.abs(tot) > 1e-9) {
      a.decomposition = {
        parts: [
          { key: "cpc_link", label: "Do CPC thay đổi", share: Math.round((lc / tot) * 1000) / 1000, change: k.cpc!.change },
          { key: "cvr_platform", label: "Do tỷ lệ chuyển đổi thay đổi", share: Math.round((lv / tot) * 1000) / 1000, change: k.cvr!.change }
        ],
        note: "Phân rã minh hoạ theo đẳng thức CPA = CPC / tỷ lệ chuyển đổi (thang log). CTR không nằm trong đẳng thức, chỉ hiển thị để tham khảo."
      };
    }
  }

  // Hành động gợi ý: chỉ chuẩn bị, cần duyệt
  const actions: ActionSuggestion[] = [];
  for (const al of dataAlerts.slice(0, 1)) if (al.diagnosis?.recommended_next_step) actions.push({ title: al.diagnosis.recommended_next_step, impact_vi: "Khôi phục dữ liệu chuyển đổi trước khi ra quyết định ngân sách", priority: "high", requires_approval: true, href: `/alerts?id=${al.id}`, source_refs: [al.id] });
  const recs = (out<PendingRecsData>(results, "recommendations.pending")?.items ?? []).filter((r) => r.provider === provider);
  for (const r of recs.slice(0, 2)) actions.push({ title: `${r.state === "blocked" ? "Xem đề xuất đang bị chặn" : "Xem đề xuất chờ duyệt"}: ${r.title}`, impact_vi: r.blocked_reason ?? "Đề xuất đang chờ người có quyền duyệt", priority: "medium", requires_approval: true, href: `/recommendations/${r.id}`, source_refs: [r.id] });
  if (delayRefs.length) actions.push({ title: `Tạm hoãn quyết định tăng ngân sách ${P} đến khi dữ liệu chuyển đổi đầy đủ`, impact_vi: "Tránh scale dựa trên CPA bị phóng đại hoặc thiếu", priority: "medium", requires_approval: true, href: null, source_refs: delayRefs.slice(0, 1) });
  a.actions = actions;

  const refs = [snapRef, ...lagging.map((s) => s.id), ...dataAlerts.map((x) => x.id), ...perfAlerts.map((x) => x.id), ...recs.slice(0, 2).map((r) => r.id)];
  a.citations = citationsFor(sources, refs);
  a.limitations = [
    "Lead nền tảng là số nền tảng tự ghi nhận theo cửa sổ attribution của nền tảng, không phải lead đạt CRM.",
    ...(lagging.length ? [`Nguồn chuyển đổi ${P} đang trễ: CPA kỳ này có thể bị phóng đại.`] : []),
    "Phần giả thuyết là suy luận, không phải kết luận nhân quả."
  ];
  return a;
}

function composeAlerts(input: ModelInput, results: ToolCallOutcome[], sources: SourceRef[]): AssistantAnswer {
  const alerts = out<AlertsData>(results, "alerts.open")?.alerts ?? [];
  const a = baseAnswer(input, "alerts", "summary");
  a.title = alerts.length ? `${alerts.length} cảnh báo đang mở trong phạm vi của bạn` : "Không có cảnh báo đang mở";
  a.summary = alerts.length ? "Danh sách theo mức độ; bấm từng cảnh báo để xem bằng chứng và chẩn đoán." : "Không có cảnh báo mở trong phạm vi được xem.";
  a.facts = alerts.slice(0, 6).map((x) => ({ text: `${x.severity} · ${x.title}: ${x.summary}`, source_refs: [x.id], label: "du_lieu" as const }));
  a.actions = alerts.filter((x) => x.severity === "P1").slice(0, 2).map((x) => ({ title: `Xử lý cảnh báo: ${x.title}`, impact_vi: x.diagnosis?.recommended_next_step ?? "Mở cảnh báo để xem chẩn đoán", priority: "high" as const, requires_approval: true as const, href: `/alerts?id=${x.id}`, source_refs: [x.id] }));
  a.citations = citationsFor(sources, alerts.slice(0, 6).map((x) => x.id));
  return a;
}

function composeRecs(input: ModelInput, results: ToolCallOutcome[], sources: SourceRef[]): AssistantAnswer {
  const items = out<PendingRecsData>(results, "recommendations.pending")?.items ?? [];
  const a = baseAnswer(input, "recommendations", "summary");
  a.title = items.length ? `${items.length} đề xuất đang chờ duyệt hoặc bị chặn` : "Không có đề xuất chờ duyệt";
  a.summary = "Trợ lý không duyệt thay bạn. Mỗi đề xuất được kiểm tra lại cấu hình, chính sách và ngân sách khi duyệt.";
  a.facts = items.slice(0, 6).map((r) => ({ text: `${r.title} (${r.state === "blocked" ? `bị chặn: ${r.blocked_reason ?? ""}` : "chờ duyệt"})`, source_refs: [r.id], label: "du_lieu" as const }));
  a.actions = items.slice(0, 3).map((r) => ({ title: `Mở đề xuất: ${r.title}`, impact_vi: "Xem căn cứ và duyệt theo quyền", priority: "medium" as const, requires_approval: true as const, href: `/recommendations/${r.id}`, source_refs: [r.id] }));
  a.citations = citationsFor(sources, items.slice(0, 6).map((r) => r.id));
  return a;
}

function composeClaims(input: ModelInput, results: ToolCallOutcome[], sources: SourceRef[]): AssistantAnswer {
  const d = out<ClaimsData>(results, "knowledge.verified_claims");
  const a = baseAnswer(input, "claims", "summary");
  const claims = d?.claims ?? [];
  const conflicts = d?.conflicts ?? [];
  a.title = `${claims.length} thông tin đã xác minh còn hiệu lực${conflicts.length ? `, ${conflicts.length} mâu thuẫn đang mở` : ""}`;
  a.summary = "Chỉ dùng tri thức đã xác minh và còn hiệu lực. Thông tin đang mâu thuẫn (ví dụ giá) không được dùng cho nội dung mới đến khi được xử lý.";
  a.facts = [
    ...claims.slice(0, 8).map((c) => ({ text: `${c.subject}: ${c.value}${c.valid_until ? ` (hiệu lực đến ${c.valid_until.split("-").reverse().join("/")})` : ""}`, source_refs: [c.id], label: "du_lieu" as const })),
    ...conflicts.map((c) => ({ text: `Mâu thuẫn chưa xử lý: ${c.subject}`, source_refs: [c.id], label: "du_lieu" as const }))
  ];
  a.citations = citationsFor(sources, [...claims.slice(0, 8).map((c) => c.id), ...conflicts.map((c) => c.id)]);
  return a;
}

function composeChannels(input: ModelInput, results: ToolCallOutcome[], metrics: MetricRef[], sources: SourceRef[]): AssistantAnswer {
  const sum = out<ChannelSummaryData>(results, "metrics.channel_summary");
  if (!sum) return fallbackAnswer(input, "Không đọc được số liệu kênh.");
  const a = baseAnswer(input, "channel_summary", "summary", { period_label: sum.period.label, as_of: sum.as_of, snapshot_id: sum.snapshot_id });
  const snapRef = sum.snapshot_id ?? "snapshot";
  a.title = `Hiệu quả theo kênh ${sum.period.label.toLowerCase()}`;
  a.summary = "Số liệu nền tảng theo kênh trong phạm vi tài khoản của bạn; lead đạt lấy từ CRM theo cohort ngày tạo.";
  const rows = sum.current.map((t) => {
    const s = `${t.provider}:${sum.period.key}`;
    const g = (k: string) => findMetric(metrics, k, s);
    const used = ["spend", "cpa_platform", "ctr_link"].map(g).filter((x): x is MetricRef => Boolean(x));
    a.metric_refs.push(...used);
    return [PROVIDER_LABEL[t.provider], fmtMetric(g("spend")?.value, "money"), t.platform_leads, fmtMetric(g("cpa_platform")?.value, "money"), fmtMetric(g("ctr_link")?.value, "ratio"), sum.qualified_leads[t.provider] ?? null];
  });
  a.table = { columns: ["Kênh", "Chi tiêu", "Lead nền tảng", "CPA nền tảng", "CTR", "Lead đạt (CRM)"], rows, source_ref: snapRef };
  a.citations = citationsFor(sources, [snapRef]);
  a.limitations = ["Không cộng giá trị chuyển đổi nền tảng vào doanh thu thuần."];
  return a;
}
