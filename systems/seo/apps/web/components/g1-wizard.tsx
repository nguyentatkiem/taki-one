"use client";
/**
 * S03 Khởi tạo dự án SEO (docs/spec/ui/SEO_03.jpg). Wizard lưu server-side từng bước (projects.onboarding,
 * expected_version), mở lại tiếp tục đúng bước. Domain chỉ kiểm tra cú pháp, chưa xác minh sở hữu: chỉ chạy demo,
 * không cấp quyền ghi CMS. Kết nối tạo ở trạng thái chưa nối (demo). Baseline là crawl dry-run giới hạn.
 */
import * as React from "react";
import Link from "next/link";
import { ArrowRight, Check, CheckCircle2, Circle, Globe, Info, Link2, Plus, Save, Trash2 } from "lucide-react";
import { Button, Card, Checkbox, Field, Input, KeyValue, Notice, Select, StatusBadge, Textarea, useToast } from "@taki/design-system";
import { ApiState, PageHeader } from "@/components/page";
import { ApiError, api, useAction, useApi, useUrlState } from "@/lib/api";
import { dateTime } from "@/lib/format";
import { useSession } from "@/lib/session";
import { CMS_LABEL, MODULE_LABEL, ROLE_LABEL } from "@/components/g1-common";
import type { ProjectView } from "@/components/g1-projects";

const STEPS = ["Dự án & ngành", "Website & xác minh", "Kết nối", "KPI & nguồn lực", "Kiến thức DNA", "Baseline", "Tóm tắt"] as const;
const STEP_KEYS = ["project", "website", "connections", "kpi", "knowledge", "baseline", "summary"] as const;
const TZ = ["Asia/Ho_Chi_Minh", "Asia/Bangkok", "Asia/Singapore", "Asia/Tokyo", "UTC"];
const PERSONAS = ["Chủ doanh nghiệp / CEO", "Trưởng marketing", "Chủ shop online", "Quản lý bán hàng"];
const PROVIDER_OPTIONS: { key: string; label: string; method: string }[] = [
  { key: "gsc", label: "Google Search Console", method: "OAuth" },
  { key: "ga4", label: "Google Analytics 4", method: "OAuth" },
  { key: "crm", label: "CRM (bản xuất định kỳ)", method: "Nhập file" },
  { key: "serp_provider", label: "Nhà cung cấp SERP", method: "API key (vault)" },
  { key: "keyword_provider", label: "Nhà cung cấp từ khoá", method: "API key (vault)" },
  { key: "bing_wmt", label: "Bing Webmaster Tools", method: "API key (vault)" },
  { key: "crux", label: "CrUX / PageSpeed Insights", method: "API key (vault)" },
  { key: "indexnow", label: "IndexNow", method: "Khoá xác minh" }
];
const GOAL_PRESETS = [
  { metric_key: "qualified_leads_monthly", label: "Lead đủ chuẩn từ organic mỗi tháng", unit: "lead" },
  { metric_key: "attributed_net_revenue_monthly", label: "Doanh thu thuần phân bổ cho SEO mỗi tháng", unit: "VND" },
  { metric_key: "gsc_clicks_monthly", label: "Clicks GSC (Domain property) mỗi 28 ngày", unit: "click" },
  { metric_key: "quality_pages_published", label: "Bài đạt cổng chất lượng được đăng mỗi tháng", unit: "bài" }
];

interface Locale { locale: string; market: string; path_prefix: string; currency: string; is_default: boolean }
interface Goal { metric_key: string; label: string; unit: string; baseline: number | null; target: number; period_start: string; period_end: string }
interface Steps {
  project?: { name: string; industry: string; business_model?: string; description?: string; products: string[]; personas: string[]; market: string; locale: string; timezone: string; brand_id?: string | null };
  website?: { domain: string; cms_type: string; verification_method: string; locales: Locale[]; priority_urls: string[]; modules: string[] };
  connections?: { providers: string[]; notes?: string };
  kpi?: { month: string; capacity: Record<string, number>; goals: Goal[] };
  knowledge?: { answers: { question_no: number; answer: string }[] };
  baseline?: { crawl_run_id: string | null; skipped_reason?: string };
}
interface Detail extends ProjectView {
  onboarding_detail: { current_step: number | null; steps: Steps; provisioned: { site_id: string; at: string; connections: number; capacity_rows: number; goals: number; dna_questions: number } | null; completed: boolean; started_at: string | null; mode: string | null } | null;
  crawl_runs: { id: string; site_id: string; mode: string; state: string; max_urls: number; fetcher: string; created_at: string }[];
}
interface VerifyResult { syntax_ok: boolean; reason?: string; host: string | null; also_consider?: string; duplicate?: { exists: boolean; in_your_scope: boolean }; ownership: string; method?: string; token?: string; instructions?: string; note?: string }

const DEFAULT_PROJECT = { name: "", industry: "", business_model: "", description: "", products: [] as string[], personas: [] as string[], market: "Việt Nam", locale: "vi-VN", timezone: "Asia/Ho_Chi_Minh", brand_id: null as string | null };
const DEFAULT_WEBSITE = { domain: "", cms_type: "wordpress", verification_method: "dns_txt", locales: [{ locale: "vi-VN", market: "Việt Nam", path_prefix: "/", currency: "VND", is_default: true }] as Locale[], priority_urls: [] as string[], modules: ["content", "technical"] };

function nextMonthOf(iso: string) {
  const [y, m] = iso.slice(0, 7).split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}

export function WizardScreen() {
  const [u, setU] = useUrlState({ draft: "" });
  return u.draft ? <Wizard draftId={u.draft} onDraft={(id) => setU({ draft: id })} /> : <Start onDraft={(id) => setU({ draft: id })} />;
}

/** Màn bắt đầu: tiếp tục bản nháp đang dở hoặc bắt đầu mới (bước 1). */
function Start({ onDraft }: { onDraft: (id: string) => void }) {
  const drafts = useApi<{ items: ProjectView[]; brands: { id: string; name: string }[]; can_create: boolean }>("/projects?status=setup");
  return (
    <div className="space-y-5">
      <PageHeader title="Khởi tạo dự án SEO" breadcrumb={[{ href: "/projects", label: "Danh mục website" }, { href: "/projects/new", label: "Khởi tạo dự án" }]} />
      <ApiState state={drafts}>
        {(d) => (
          <>
            {d.items.length ? (
              <Card title="Bản nháp đang dở" subtitle="Mở lại tiếp tục đúng bước đã lưu">
                <ul className="divide-y divide-border">
                  {d.items.map((p) => (
                    <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                      <span><span className="block font-semibold text-navy">{p.name}</span><span className="block text-xs text-muted">{p.industry} · bước {p.onboarding.current_step ?? 1}/7 · cập nhật {dateTime(p.updated_at)}</span></span>
                      <Button size="sm" onClick={() => onDraft(p.id)} disabledReason={p.can.manage ? null : "Cần quyền quản lý dự án"}>Tiếp tục</Button>
                    </li>
                  ))}
                </ul>
              </Card>
            ) : null}
            {d.can_create ? <Wizard draftId={null} onDraft={onDraft} brands={d.brands} /> : <Notice tone="warning" title="Không có quyền tạo dự án">Cần quyền quản lý dự án ở cấp doanh nghiệp (Owner, SEO Lead hoặc Tenant Admin).</Notice>}
          </>
        )}
      </ApiState>
    </div>
  );
}

function Wizard({ draftId, onDraft, brands }: { draftId: string | null; onDraft: (id: string) => void; brands?: { id: string; name: string }[] }) {
  const toast = useToast();
  const { can, session } = useSession();
  const detail = useApi<Detail>(draftId ? `/projects/${draftId}` : null);
  const brandList = useApi<{ brands: { id: string; name: string }[] }>(brands ? null : "/projects?status=setup");
  const tmpl = useApi<{ questions: { question_no: number; section: string; question: string }[] }>("/knowledge/dna/template");
  const [step, setStep] = React.useState(1);
  const [version, setVersion] = React.useState(0);
  const [steps, setSteps] = React.useState<Steps>({});
  const [fieldErr, setFieldErr] = React.useState<Record<string, string>>({});
  const [verify, setVerify] = React.useState<VerifyResult | null>(null);
  const loaded = React.useRef<string | null>(null);
  const ob = detail.data?.onboarding_detail ?? null;
  const provisioned = ob?.provisioned ?? null;
  const completed = detail.data ? detail.data.status !== "setup" : false;

  React.useEffect(() => {
    if (!detail.data || loaded.current === detail.data.id) return;
    loaded.current = detail.data.id;
    setVersion(detail.data.version);
    setSteps(detail.data.onboarding_detail?.steps ?? {});
    setStep(Math.min(7, Math.max(1, detail.data.onboarding_detail?.current_step ?? 2)));
  }, [detail.data]);

  const project = { ...DEFAULT_PROJECT, ...(steps.project ?? {}) };
  const website = { ...DEFAULT_WEBSITE, ...(steps.website ?? {}) };
  const month = steps.kpi?.month ?? nextMonthOf(session?.now ?? new Date().toISOString());
  const kpi = { month, capacity: steps.kpi?.capacity ?? { writer: 80, editor: 20, expert: 4 }, goals: steps.kpi?.goals ?? [] };
  const connections = steps.connections ?? { providers: ["gsc", "ga4", "crm"] };
  const knowledge = steps.knowledge ?? { answers: [] };
  const setStepData = <K extends keyof Steps>(k: K, v: Steps[K]) => setSteps((s) => ({ ...s, [k]: v }));

  const handleErr = (e: unknown) => {
    const err = e as ApiError;
    const fe: Record<string, string> = {};
    for (const [k, v] of Object.entries(err?.fieldErrors ?? {})) fe[k.replace(/^data\./, "")] = v;
    setFieldErr(fe);
    if (err?.code === "VERSION_CONFLICT") detail.reload();
  };

  const payloadFor = (n: number): { step: string; data: unknown } | null => {
    if (n === 1) return { step: "project", data: { ...project, business_model: project.business_model || undefined, description: project.description || undefined, brand_id: project.brand_id || null } };
    if (n === 2) return { step: "website", data: { domain: website.domain, cms_type: website.cms_type, verification_method: website.verification_method, locales: website.locales, priority_urls: website.priority_urls, modules: website.modules } };
    if (n === 3) return { step: "connections", data: { providers: connections.providers, ...(connections.notes ? { notes: connections.notes } : {}) } };
    if (n === 4) return { step: "kpi", data: kpi };
    if (n === 5) return { step: "knowledge", data: { answers: knowledge.answers.filter((a) => a.answer.trim()) } };
    return null;
  };

  /** Lưu bước hiện tại (server-side); advance = chuyển bước tiếp theo. */
  const save = useAction(async (key, advance: boolean) => {
    setFieldErr({});
    const next = advance ? Math.min(7, step + 1) : step;
    try {
      if (!draftId) {
        const r = await api.post<{ id: string; version: number }>("/projects", payloadFor(1)!.data, key);
        toast.push({ tone: "success", title: "Đã lưu nháp dự án", detail: "Có thể đóng và mở lại để tiếp tục đúng bước" });
        onDraft(r.data.id);
        return r;
      }
      const pl = payloadFor(step);
      if (!pl || (provisioned && ["website", "connections", "kpi", "knowledge"].includes(pl.step))) {
        setStep(next);
        return null;
      }
      const r = await api.patch<{ version: number }>(`/projects/${draftId}/onboarding`, { step: pl.step, expected_version: version, current_step: next, data: pl.data }, key);
      setVersion(r.data.version);
      if (!advance) toast.push({ tone: "success", title: `Đã lưu nháp bước ${step}` });
      setStep(next);
      return r;
    } catch (e) {
      handleErr(e);
      throw e;
    }
  });

  const checkDomain = useAction(async () => {
    const r = await api.post<VerifyResult>("/sites/verify", { domain: website.domain, method: website.verification_method });
    setVerify(r.data);
    if (r.data.syntax_ok && r.data.host && r.data.host !== website.domain) setStepData("website", { ...website, domain: r.data.host });
    return r;
  });

  const provision = useAction(async (key) => {
    try {
      const r = await api.post<{ version: number; site: { id: string; domain: string } }>(`/projects/${draftId}/onboarding/provision`, { expected_version: version }, key);
      setVersion(r.data.version);
      toast.push({ tone: "success", title: "Đã tạo hồ sơ website", detail: `${r.data.site.domain}: chờ xác minh sở hữu, kết nối ở chế độ minh hoạ` });
      loaded.current = null;
      detail.reload();
      return r;
    } catch (e) {
      handleErr(e);
      throw e;
    }
  });

  const baseline = useAction(async (key, skip: boolean) => {
    if (!draftId || !provisioned) return null;
    let crawlId: string | null = null;
    if (!skip) {
      // crawl-runs dùng dự án trong phiên: chuyển phiên sang dự án mới (server kiểm tra phạm vi).
      await api.post("/auth/select-project", { project_id: draftId });
      const host = detail.data?.sites[0]?.domain ?? website.domain;
      const c = await api.post<{ id: string }>("/crawl-runs", { site_id: provisioned.site_id, seeds: [`https://${host}/`], allowed_hosts: [host], max_urls: 200, requests_per_second: 1, respect_robots: true, mode: "dry_run" }, `${key}-crawl`);
      crawlId = c.data.id;
    }
    const r = await api.patch<{ version: number }>(`/projects/${draftId}/onboarding`, { step: "baseline", expected_version: version, current_step: 7, data: skip ? { crawl_run_id: null, skipped_reason: "Chạy baseline sau ở màn Kỹ thuật" } : { crawl_run_id: crawlId } }, key);
    setVersion(r.data.version);
    setStepData("baseline", skip ? { crawl_run_id: null } : { crawl_run_id: crawlId });
    toast.push({ tone: "success", title: skip ? "Đã bỏ qua baseline" : "Đã tạo crawl dry-run giới hạn 200 URL", detail: skip ? undefined : "Dry-run chỉ lập kế hoạch, chưa tải trang; chạy thật ở màn Kỹ thuật" });
    setStep(7);
    return r;
  });

  const complete = useAction(async (key) => {
    const r = await api.post<{ version: number }>(`/projects/${draftId}/onboarding/complete`, { expected_version: version }, key);
    setVersion(r.data.version);
    toast.push({ tone: "success", title: "Đã hoàn tất khởi tạo dự án", detail: "Website chưa xác minh sở hữu: chỉ chế độ minh hoạ, chưa ghi CMS" });
    loaded.current = null;
    detail.reload();
    return r;
  });

  const checklist = [
    { label: "Nhập tên dự án và ngành", ok: Boolean(steps.project) },
    { label: "Website, ngôn ngữ và phương thức xác minh", ok: Boolean(steps.website) },
    { label: "Chọn nguồn dữ liệu cần kết nối", ok: Boolean(steps.connections) },
    { label: "Mục tiêu KPI và năng lực theo vai trò", ok: Boolean(steps.kpi) },
    { label: "Trả lời câu hỏi DNA (có thể bổ sung sau)", ok: Boolean(steps.knowledge) },
    { label: "Tạo hồ sơ website và baseline giới hạn", ok: Boolean(provisioned && steps.baseline) },
    { label: "Kiểm tra tổng quan và hoàn tất", ok: completed }
  ];
  const mgmtReason = draftId && detail.data && !detail.data.can.manage ? "Cần quyền quản lý dự án" : null;
  const brandOptions = brands ?? brandList.data?.brands ?? [];

  if (draftId && (detail.loading || detail.error) && !detail.data) {
    return (
      <div className="space-y-5">
        <PageHeader title="Khởi tạo dự án SEO" breadcrumb={[{ href: "/projects", label: "Danh mục website" }, { href: "/projects/new", label: "Khởi tạo dự án" }]} />
        <ApiState state={detail}>{() => null}</ApiState>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {draftId ? <PageHeader title="Khởi tạo dự án SEO" subtitle="Thiết lập từ domain đến mục tiêu và baseline cho dự án SEO." breadcrumb={[{ href: "/projects", label: "Danh mục website" }, { href: "/projects/new", label: "Khởi tạo dự án" }, { href: `/projects/new?draft=${draftId}`, label: detail.data?.name ?? "Bản nháp" }]} /> : null}
      <nav aria-label="Các bước khởi tạo" className="overflow-x-auto rounded-lg border border-border bg-surface p-4 shadow-card">
        <ol className="flex min-w-[720px] items-center justify-between gap-2">
          {STEPS.map((label, i) => {
            const n = i + 1;
            const done = checklist[i].ok;
            const reachable = Boolean(draftId) || n === 1;
            return (
              <li key={label} className="flex flex-1 items-center gap-2">
                <button type="button" disabled={!reachable} onClick={() => setStep(n)} aria-current={step === n ? "step" : undefined} className={`flex items-center gap-2 rounded-md px-2 py-1.5 text-sm ${step === n ? "bg-primary-soft font-semibold text-primary" : "text-text"} disabled:opacity-50`}>
                  <span aria-hidden className={`flex h-7 w-7 items-center justify-center rounded-full border text-xs font-bold ${done ? "border-primary bg-primary text-white" : step === n ? "border-primary text-primary" : "border-border-strong text-muted"}`}>{done ? <Check className="h-4 w-4" /> : n}</span>
                  {n}. {label}
                </button>
                {n < STEPS.length ? <span aria-hidden className="h-px flex-1 bg-border-strong" /> : null}
              </li>
            );
          })}
        </ol>
      </nav>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
        <Card title={STEPS[step - 1]} subtitle={step === 1 ? "Xác định ngành, mô hình kinh doanh, khách hàng mục tiêu và bối cảnh thị trường." : step === 2 ? "Kiểm tra cú pháp domain không phải xác minh quyền sở hữu; chưa xác minh thì chỉ chạy demo." : step === 3 ? "Kết nối được tạo ở trạng thái chưa nối; cấp quyền ở màn Kết nối sau khi hoàn tất." : step === 4 ? "Mục tiêu kinh doanh và năng lực theo vai trò; không đặt mục tiêu thứ hạng/TOP." : step === 5 ? "Câu trả lời lưu dạng nháp; xác nhận và gắn nguồn ở màn Bộ não SEO." : step === 6 ? "Tạo hồ sơ website trong một transaction, rồi lập baseline crawl dry-run giới hạn." : "Kiểm tra tổng quan trước khi hoàn tất."} className="min-w-0 xl:col-span-2">
          {completed && step < 7 ? <Notice tone="info" className="mb-3">Dự án đã hoàn tất khởi tạo; sửa ở các màn tương ứng.</Notice> : null}
          {step === 1 ? (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <Field label="Tên dự án" required htmlFor="wz-name" error={fieldErr.name}><Input id="wz-name" value={project.name} onChange={(e) => setStepData("project", { ...project, name: e.target.value })} placeholder="Ví dụ: TAKI Academy SEO" /></Field>
              <Field label="Ngành / lĩnh vực" required htmlFor="wz-ind" error={fieldErr.industry}><Input id="wz-ind" value={project.industry} onChange={(e) => setStepData("project", { ...project, industry: e.target.value })} placeholder="Ví dụ: Giáo dục và đào tạo" /></Field>
              <Field label="Mô hình kinh doanh" htmlFor="wz-bm" hint="Ví dụ: đào tạo trực tuyến, bán lẻ, dịch vụ B2B"><Input id="wz-bm" value={project.business_model ?? ""} onChange={(e) => setStepData("project", { ...project, business_model: e.target.value })} /></Field>
              <Field label="Thương hiệu" htmlFor="wz-brand" hint="Không bắt buộc"><Select id="wz-brand" value={project.brand_id ?? ""} onChange={(e) => setStepData("project", { ...project, brand_id: e.target.value || null })}><option value="">Chưa gán</option>{brandOptions.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select></Field>
              <Field label="Sản phẩm / dịch vụ chính" htmlFor="wz-prod" hint="Phân tách bằng dấu phẩy, tối đa 10" className="md:col-span-2"><Input id="wz-prod" value={project.products.join(", ")} onChange={(e) => setStepData("project", { ...project, products: e.target.value.split(",").map((x) => x.trim()).filter((x) => x.length >= 2).slice(0, 10) })} /></Field>
              <fieldset className="md:col-span-2">
                <legend className="mb-1 text-sm font-semibold text-navy">Khách hàng mục tiêu (persona)</legend>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {PERSONAS.map((p) => <Checkbox key={p} label={p} checked={project.personas.includes(p)} onChange={(v) => setStepData("project", { ...project, personas: v ? [...project.personas, p].slice(0, 6) : project.personas.filter((x) => x !== p) })} />)}
                </div>
              </fieldset>
              <Field label="Thị trường" required htmlFor="wz-market" error={fieldErr.market}><Select id="wz-market" value={project.market} onChange={(e) => setStepData("project", { ...project, market: e.target.value })}><option>Việt Nam</option><option>Quốc tế</option><option>Đông Nam Á</option></Select></Field>
              <Field label="Ngôn ngữ" required htmlFor="wz-locale" error={fieldErr.locale}><Select id="wz-locale" value={project.locale} onChange={(e) => setStepData("project", { ...project, locale: e.target.value })}><option value="vi-VN">vi-VN</option><option value="en-US">en-US</option></Select></Field>
              <Field label="Múi giờ" required htmlFor="wz-tz" error={fieldErr.timezone}><Select id="wz-tz" value={project.timezone} onChange={(e) => setStepData("project", { ...project, timezone: e.target.value })}>{TZ.map((z) => <option key={z} value={z}>{z === "Asia/Ho_Chi_Minh" ? "(GMT+07:00) Hà Nội / TP.HCM" : z}</option>)}</Select></Field>
              <Field label="Mô tả" htmlFor="wz-desc" className="md:col-span-2"><Textarea id="wz-desc" rows={2} value={project.description ?? ""} onChange={(e) => setStepData("project", { ...project, description: e.target.value })} /></Field>
            </div>
          ) : step === 2 ? (
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-3 md:grid-cols-[1fr_auto]">
                <Field label="Domain" required htmlFor="wz-domain" error={fieldErr.domain} hint="Chỉ nhập tên miền công khai (không IP, không host nội bộ)"><Input id="wz-domain" value={website.domain} onChange={(e) => { setVerify(null); setStepData("website", { ...website, domain: e.target.value }); }} placeholder="vidu.vn" /></Field>
                <div className="flex items-end"><Button icon={<Globe className="h-4 w-4" />} loading={checkDomain.pending} disabledReason={website.domain.trim().length < 3 ? "Nhập domain trước" : null} onClick={() => void checkDomain.run()}>Kiểm tra domain</Button></div>
              </div>
              {verify ? verify.syntax_ok ? (
                <Notice tone={verify.duplicate?.exists ? "warning" : "info"} title={`Cú pháp hợp lệ: ${verify.host} · quyền sở hữu: chờ xác minh`}>
                  <p>{verify.instructions}</p>
                  {verify.token ? <p className="mt-1 break-all font-mono text-xs">{verify.token}</p> : null}
                  {verify.duplicate?.exists ? <p className="mt-1 font-semibold">Tên miền đã thuộc một website khác trong doanh nghiệp.</p> : null}
                  <p className="mt-1 text-xs">{verify.note}</p>
                </Notice>
              ) : <Notice tone="danger" title="Domain chưa hợp lệ">{verify.reason}</Notice> : null}
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <Field label="CMS" htmlFor="wz-cms"><Select id="wz-cms" value={website.cms_type} onChange={(e) => setStepData("website", { ...website, cms_type: e.target.value })}>{Object.entries(CMS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
                <Field label="Phương thức xác minh sở hữu" htmlFor="wz-vm" hint="Ghi CMS chỉ mở sau khi xác minh"><Select id="wz-vm" value={website.verification_method} onChange={(e) => { setVerify(null); setStepData("website", { ...website, verification_method: e.target.value }); }}><option value="dns_txt">Bản ghi DNS TXT</option><option value="html_file">File HTML trên website</option><option value="gsc_domain_property">Domain property Search Console</option></Select></Field>
              </div>
              <fieldset>
                <legend className="mb-1 text-sm font-semibold text-navy">Ngôn ngữ và thị trường</legend>
                {fieldErr.locales ? <p className="mb-1 text-xs text-danger" role="alert">{fieldErr.locales}</p> : null}
                <div className="space-y-2">
                  {website.locales.map((l, i) => (
                    <div key={i} className="grid grid-cols-2 items-end gap-2 rounded-md border border-border p-2 md:grid-cols-[1fr_1fr_1fr_90px_auto_auto]">
                      <Field label="Locale" htmlFor={`wz-l-${i}`}><Input id={`wz-l-${i}`} value={l.locale} onChange={(e) => setStepData("website", { ...website, locales: website.locales.map((x, j) => (j === i ? { ...x, locale: e.target.value } : x)) })} /></Field>
                      <Field label="Thị trường" htmlFor={`wz-m-${i}`}><Input id={`wz-m-${i}`} value={l.market} onChange={(e) => setStepData("website", { ...website, locales: website.locales.map((x, j) => (j === i ? { ...x, market: e.target.value } : x)) })} /></Field>
                      <Field label="Tiền tố" htmlFor={`wz-p-${i}`}><Input id={`wz-p-${i}`} value={l.path_prefix} onChange={(e) => setStepData("website", { ...website, locales: website.locales.map((x, j) => (j === i ? { ...x, path_prefix: e.target.value } : x)) })} /></Field>
                      <Field label="Tiền tệ" htmlFor={`wz-c-${i}`}><Input id={`wz-c-${i}`} value={l.currency} maxLength={3} onChange={(e) => setStepData("website", { ...website, locales: website.locales.map((x, j) => (j === i ? { ...x, currency: e.target.value.toUpperCase() } : x)) })} /></Field>
                      <Checkbox label="Mặc định" checked={l.is_default} onChange={() => setStepData("website", { ...website, locales: website.locales.map((x, j) => ({ ...x, is_default: j === i })) })} />
                      <Button size="sm" variant="ghost" aria-label="Xoá ngôn ngữ" icon={<Trash2 className="h-4 w-4" />} disabledReason={website.locales.length <= 1 ? "Cần ít nhất một ngôn ngữ" : null} onClick={() => setStepData("website", { ...website, locales: website.locales.filter((_, j) => j !== i) })} />
                    </div>
                  ))}
                </div>
                <Button size="sm" variant="ghost" className="mt-2" icon={<Plus className="h-4 w-4" />} disabledReason={website.locales.length >= 6 ? "Tối đa 6 ngôn ngữ" : null} onClick={() => setStepData("website", { ...website, locales: [...website.locales, { locale: "en-US", market: "Quốc tế", path_prefix: "/en/", currency: "USD", is_default: false }] })}>Thêm ngôn ngữ</Button>
              </fieldset>
              <Field label="URL ưu tiên" htmlFor="wz-urls" hint="Mỗi dòng một URL cùng domain; URL ngoài phạm vi hoặc nội bộ bị chặn" error={fieldErr.priority_urls}><Textarea id="wz-urls" rows={3} value={website.priority_urls.join("\n")} onChange={(e) => setStepData("website", { ...website, priority_urls: e.target.value.split("\n").map((x) => x.trim()).filter(Boolean).slice(0, 20) })} /></Field>
              <fieldset>
                <legend className="mb-1 text-sm font-semibold text-navy">Module bật</legend>
                <div className="grid grid-cols-2 gap-2 md:grid-cols-4">{Object.entries(MODULE_LABEL).map(([k, v]) => <Checkbox key={k} label={v} checked={website.modules.includes(k)} onChange={(c) => setStepData("website", { ...website, modules: c ? [...website.modules, k] : website.modules.filter((x) => x !== k) })} />)}</div>
              </fieldset>
            </div>
          ) : step === 3 ? (
            <div className="space-y-3">
              <Notice tone="info" title="Chế độ minh hoạ">Chưa có credential: kết nối được tạo ở trạng thái <strong>chưa kết nối</strong>, không tạo số liệu giả. CMS ({CMS_LABEL[website.cms_type] ?? website.cms_type}) tự thêm theo bước 2; quyền ghi CMS chỉ mở sau khi xác minh sở hữu và contract test.</Notice>
              <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                {PROVIDER_OPTIONS.map((p) => (
                  <div key={p.key} className="rounded-md border border-border p-3">
                    <Checkbox label={p.label} description={`Cách kết nối: ${p.method}`} checked={connections.providers.includes(p.key)} onChange={(v) => setStepData("connections", { ...connections, providers: v ? [...connections.providers, p.key] : connections.providers.filter((x) => x !== p.key) })} />
                  </div>
                ))}
              </div>
              <Field label="Ghi chú" htmlFor="wz-cnote"><Textarea id="wz-cnote" rows={2} value={connections.notes ?? ""} onChange={(e) => setStepData("connections", { ...connections, notes: e.target.value })} /></Field>
            </div>
          ) : step === 4 ? (
            <div className="space-y-4">
              <Field label="Tháng kế hoạch năng lực" htmlFor="wz-month" required error={fieldErr.month}><Input id="wz-month" type="month" value={kpi.month} onChange={(e) => setStepData("kpi", { ...kpi, month: e.target.value })} /></Field>
              <fieldset>
                <legend className="mb-1 text-sm font-semibold text-navy">Năng lực theo vai trò (giờ/tháng, tính riêng)</legend>
                <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
                  {(["writer", "editor", "expert", "technical", "developer", "publisher"] as const).map((r) => (
                    <Field key={r} label={ROLE_LABEL[r]} htmlFor={`wz-cap-${r}`}><Input id={`wz-cap-${r}`} type="number" min={0} max={5000} value={kpi.capacity[r] ?? ""} onChange={(e) => { const c = { ...kpi.capacity }; if (e.target.value === "") delete c[r]; else c[r] = Math.max(0, Math.round(Number(e.target.value))); setStepData("kpi", { ...kpi, capacity: c }); }} suffix="giờ" /></Field>
                  ))}
                </div>
              </fieldset>
              <fieldset>
                <legend className="mb-1 text-sm font-semibold text-navy">Mục tiêu (lưu dạng nháp, cần Owner duyệt ở màn KPI)</legend>
                {fieldErr.goals ? <p className="mb-1 text-xs text-danger" role="alert">{fieldErr.goals}</p> : null}
                <div className="space-y-2">
                  {kpi.goals.map((g, i) => (
                    <div key={i} className="grid grid-cols-2 items-end gap-2 rounded-md border border-border p-2 md:grid-cols-[2fr_1fr_1fr_1fr_1fr_auto]">
                      <Field label="Chỉ số" htmlFor={`wz-g-${i}`}><Select id={`wz-g-${i}`} value={g.metric_key} onChange={(e) => { const p = GOAL_PRESETS.find((x) => x.metric_key === e.target.value)!; setStepData("kpi", { ...kpi, goals: kpi.goals.map((x, j) => (j === i ? { ...x, ...p } : x)) }); }}>{GOAL_PRESETS.map((p) => <option key={p.metric_key} value={p.metric_key}>{p.label}</option>)}</Select></Field>
                      <Field label={`Baseline (${g.unit})`} htmlFor={`wz-gb-${i}`}><Input id={`wz-gb-${i}`} type="number" min={0} value={g.baseline ?? ""} onChange={(e) => setStepData("kpi", { ...kpi, goals: kpi.goals.map((x, j) => (j === i ? { ...x, baseline: e.target.value === "" ? null : Number(e.target.value) } : x)) })} /></Field>
                      <Field label={`Target (${g.unit})`} htmlFor={`wz-gt-${i}`}><Input id={`wz-gt-${i}`} type="number" min={1} value={g.target || ""} onChange={(e) => setStepData("kpi", { ...kpi, goals: kpi.goals.map((x, j) => (j === i ? { ...x, target: Number(e.target.value) } : x)) })} /></Field>
                      <Field label="Từ" htmlFor={`wz-gs-${i}`}><Input id={`wz-gs-${i}`} type="date" value={g.period_start} onChange={(e) => setStepData("kpi", { ...kpi, goals: kpi.goals.map((x, j) => (j === i ? { ...x, period_start: e.target.value } : x)) })} /></Field>
                      <Field label="Đến" htmlFor={`wz-ge-${i}`}><Input id={`wz-ge-${i}`} type="date" value={g.period_end} onChange={(e) => setStepData("kpi", { ...kpi, goals: kpi.goals.map((x, j) => (j === i ? { ...x, period_end: e.target.value } : x)) })} /></Field>
                      <Button size="sm" variant="ghost" aria-label="Xoá mục tiêu" icon={<Trash2 className="h-4 w-4" />} onClick={() => setStepData("kpi", { ...kpi, goals: kpi.goals.filter((_, j) => j !== i) })} />
                    </div>
                  ))}
                </div>
                <Button size="sm" variant="ghost" className="mt-2" icon={<Plus className="h-4 w-4" />} disabledReason={kpi.goals.length >= 8 ? "Tối đa 8 mục tiêu" : null} onClick={() => setStepData("kpi", { ...kpi, goals: [...kpi.goals, { ...GOAL_PRESETS[0], baseline: null, target: 100, period_start: `${kpi.month}-01`, period_end: `${kpi.month}-28` }] })}>Thêm mục tiêu</Button>
              </fieldset>
            </div>
          ) : step === 5 ? (
            <ApiState state={tmpl}>
              {(t) => (
                <div className="space-y-3">
                  <p className="text-sm text-muted">{knowledge.answers.filter((a) => a.answer.trim()).length}/40 câu đã có câu trả lời nháp. Câu chưa biết để trống; AI sẽ nói "chưa có dữ liệu" thay vì đoán.</p>
                  {[...new Set(t.questions.map((q) => q.section))].map((section, si) => (
                    <details key={section} className="rounded-md border border-border p-3" open={si === 0}>
                      <summary className="cursor-pointer text-sm font-semibold text-navy">{section}</summary>
                      <div className="mt-2 space-y-3">
                        {t.questions.filter((q) => q.section === section).map((q) => {
                          const cur = knowledge.answers.find((a) => a.question_no === q.question_no)?.answer ?? "";
                          return (
                            <Field key={q.question_no} label={`${q.question_no}. ${q.question}`} htmlFor={`wz-q-${q.question_no}`}>
                              <Textarea id={`wz-q-${q.question_no}`} rows={2} value={cur} onChange={(e) => setStepData("knowledge", { answers: [...knowledge.answers.filter((a) => a.question_no !== q.question_no), { question_no: q.question_no, answer: e.target.value }].sort((a, b) => a.question_no - b.question_no) })} />
                            </Field>
                          );
                        })}
                      </div>
                    </details>
                  ))}
                </div>
              )}
            </ApiState>
          ) : step === 6 ? (
            <div className="space-y-4">
              {!provisioned ? (
                <>
                  <KeyValue items={[
                    { label: "Website", value: website.domain || "Chưa nhập" },
                    { label: "Ngôn ngữ", value: website.locales.map((l) => l.locale).join(", ") },
                    { label: "Kết nối sẽ tạo (chưa nối, demo)", value: [...new Set([...connections.providers, ...(["wordpress", "shopify", "webflow"].includes(website.cms_type) ? [website.cms_type] : [])])].join(", ") || "Không" },
                    { label: "Năng lực tháng " + kpi.month, value: Object.entries(kpi.capacity).map(([r, h]) => `${ROLE_LABEL[r] ?? r} ${h}h`).join(", ") },
                    { label: "Mục tiêu nháp", value: kpi.goals.length },
                    { label: "Câu hỏi DNA", value: `40 câu (${knowledge.answers.filter((a) => a.answer.trim()).length} có nháp)` }
                  ]} />
                  <Notice tone="warning" title="Chưa xác minh quyền sở hữu">Website được tạo ở trạng thái chờ xác minh: chỉ chạy demo, chưa cấp quyền ghi CMS.</Notice>
                  <Button variant="primary" loading={provision.pending} disabledReason={mgmtReason ?? (!steps.project || !steps.website ? "Cần lưu bước 1 và 2 trước" : null)} onClick={() => void provision.run()}>Tạo hồ sơ website</Button>
                </>
              ) : (
                <>
                  <Notice tone="success" title="Đã tạo hồ sơ website">{detail.data?.sites[0]?.domain}: {provisioned.connections} kết nối chưa nối, {provisioned.capacity_rows} dòng năng lực, {provisioned.goals} mục tiêu nháp, {provisioned.dna_questions} câu hỏi DNA ({dateTime(provisioned.at)}).</Notice>
                  <div className="rounded-md border border-border p-3 text-sm">
                    <p className="font-semibold text-navy">Baseline giới hạn (crawl dry-run)</p>
                    <p className="mt-1 text-muted">Tối đa 200 URL, 1 yêu cầu/giây, tôn trọng robots, chỉ host {detail.data?.sites[0]?.domain}. Dry-run chỉ lập kế hoạch, không tải trang. Hệ thống chuyển phiên sang dự án mới để tạo lần crawl.</p>
                    {steps.baseline?.crawl_run_id ? <p className="mt-2"><StatusBadge tone="success">Đã tạo {steps.baseline.crawl_run_id}</StatusBadge></p> : steps.baseline ? <p className="mt-2"><StatusBadge tone="neutral">Đã bỏ qua: chạy sau ở màn Kỹ thuật</StatusBadge></p> : null}
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Button variant="primary" loading={baseline.pending} disabledReason={mgmtReason ?? (!can("technical.run") ? "Cần quyền chạy kỹ thuật (Technical SEO hoặc SEO Lead)" : steps.baseline?.crawl_run_id ? "Đã tạo baseline" : completed ? "Dự án đã hoàn tất" : null)} onClick={() => void baseline.run(false)}>Tạo crawl dry-run</Button>
                      <Button disabledReason={mgmtReason ?? (steps.baseline ? "Đã ghi nhận baseline" : completed ? "Dự án đã hoàn tất" : null)} onClick={() => void baseline.run(true)}>Bỏ qua, chạy sau</Button>
                    </div>
                  </div>
                </>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              <KeyValue items={[
                { label: "Dự án", value: `${project.name || "N/A"} · ${project.industry || "N/A"}` },
                { label: "Thị trường", value: `${project.market} · ${project.locale} · ${project.timezone}` },
                { label: "Website", value: detail.data?.sites[0] ? `${detail.data.sites[0].domain} (${detail.data.sites[0].verified ? "đã xác minh" : "chờ xác minh, chỉ demo"})` : website.domain || "Chưa tạo" },
                { label: "Kết nối", value: detail.data?.sites[0] ? Object.values(detail.data.sites[0].connections).filter(Boolean).map((c) => `${c!.provider}: ${c!.status === "not_connected" ? "chưa kết nối" : c!.status}`).join(", ") || "Chưa có" : "Chưa tạo" },
                { label: "Baseline", value: steps.baseline?.crawl_run_id ? `Crawl dry-run ${steps.baseline.crawl_run_id}` : steps.baseline ? "Bỏ qua (chạy sau)" : "Chưa làm" },
                { label: "Trạng thái", value: completed ? "Đã hoàn tất" : "Đang khởi tạo" }
              ]} />
              {completed ? (
                <div className="flex flex-wrap gap-2">
                  <Button variant="primary" icon={<ArrowRight className="h-4 w-4" />} onClick={async () => { await api.post("/auth/select-project", { project_id: draftId }); window.location.href = "/overview"; }}>Mở dự án</Button>
                  <Link href="/connections"><Button icon={<Link2 className="h-4 w-4" />}>Cấp quyền kết nối</Button></Link>
                  <Link href="/knowledge"><Button>Bổ sung bộ não SEO</Button></Link>
                </div>
              ) : null}
            </div>
          )}
        </Card>

        <div className="space-y-5">
          <Card title="Checklist khởi tạo dự án" actions={<StatusBadge tone="info" icon={false}>{checklist.filter((c) => c.ok).length}/7</StatusBadge>}>
            <ul className="space-y-2">
              {checklist.map((c, i) => (
                <li key={c.label} className={`flex items-start gap-2 rounded-md px-2 py-1.5 text-sm ${step === i + 1 ? "bg-primary-soft" : ""}`}>
                  {c.ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-label="Đã xong" /> : <Circle className="mt-0.5 h-4 w-4 shrink-0 text-muted" aria-label="Chưa xong" />}
                  <span>{c.label}</span>
                </li>
              ))}
            </ul>
            {ob?.started_at ? <p className="mt-3 text-xs text-muted">Bắt đầu {dateTime(ob.started_at)} · phiên bản nháp {version} · {ob.mode === "demo" ? "chế độ minh hoạ" : "live"}</p> : null}
          </Card>
          <Card title="Lưu ý quan trọng" icon={<Info className="h-4 w-4" />}>
            <ul className="list-disc space-y-1.5 pl-5 text-sm">
              <li>Không crawl URL nội bộ (intranet, admin, staging, IP riêng).</li>
              <li>Kiểm tra domain chỉ xác nhận cú pháp; xác minh quyền trước khi kết nối ghi CMS.</li>
              <li>Mục tiêu là kế hoạch kinh doanh, không phải cam kết thứ hạng hay TOP.</li>
              <li>Bản nháp lưu trên server; đóng và mở lại sẽ tiếp tục đúng bước.</li>
            </ul>
          </Card>
        </div>
      </div>

      <div className="sticky bottom-0 z-10 -mx-4 flex flex-wrap items-center gap-2 border-t border-border bg-surface/95 px-4 py-3 backdrop-blur md:-mx-6 md:px-6">
        <Button icon={<Save className="h-4 w-4" />} loading={save.pending} disabledReason={mgmtReason ?? (completed ? "Dự án đã hoàn tất" : step >= 6 ? "Bước này lưu bằng nút trong bước" : provisioned && step > 1 ? "Đã tạo hồ sơ: sửa ở màn tương ứng" : null)} onClick={() => void save.run(false)}>Lưu nháp</Button>
        {step === 2 ? <Button icon={<Globe className="h-4 w-4" />} loading={checkDomain.pending} disabledReason={website.domain.trim().length < 3 ? "Nhập domain trước" : null} onClick={() => void checkDomain.run()}>Kiểm tra domain</Button> : null}
        <span className="flex-1" />
        <Button disabledReason={step <= 1 ? "Đang ở bước đầu" : null} onClick={() => setStep(Math.max(1, step - 1))}>Quay lại</Button>
        {step < 6 ? <Button variant="primary" icon={<ArrowRight className="h-4 w-4" />} loading={save.pending} disabledReason={mgmtReason ?? (completed ? "Dự án đã hoàn tất" : null)} onClick={() => void save.run(true)}>Tiếp tục</Button> : null}
        {step === 6 ? <Button variant="primary" icon={<ArrowRight className="h-4 w-4" />} disabledReason={!provisioned ? "Tạo hồ sơ website trước" : !steps.baseline ? "Tạo baseline hoặc chọn bỏ qua" : null} onClick={() => setStep(7)}>Tiếp tục</Button> : null}
        <Button variant="primary" icon={<Check className="h-4 w-4" />} loading={complete.pending} disabledReason={completed ? "Đã hoàn tất" : step !== 7 ? "Hoàn tất ở bước 7" : !provisioned ? "Chưa tạo hồ sơ website" : mgmtReason} onClick={() => void complete.run()}>Hoàn tất</Button>
      </div>
    </div>
  );
}
