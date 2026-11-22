"use client";
/**
 * S17 Tạo chiến dịch (UI_17). Wizard Mục tiêu → Tài khoản → Ngân sách & lịch → Đối tượng/tín hiệu → Nội dung & tracking → Kiểm tra.
 * Lưu từng bước (reload giữ draft), đổi tài khoản/loại chiến dịch thì server vô hiệu trường không tương thích,
 * capability tài khoản quyết định trường hiển thị. Nhấn Tiếp tục không bao giờ xuất bản.
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, ArrowRight, BadgeCheck, CalendarDays, Eye, FilePlus2, Layers, Package, PlugZap, Rocket, Save, Target, Wallet } from "lucide-react";
import { Button, Card, Checkbox, EmptyState, Field, Input, KeyValue, Modal, Notice, PlatformIcon, Select, StatusBadge, Textarea, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { api, useAction, useApi, useUrlState } from "@/lib/api";
import { date, dateTime, money, moneyFull } from "@/lib/format";
import { useSession } from "@/lib/session";
import { BuilderStepper, CreativeStatusBadge, CreativeThumb, DonutAmount, ProviderAccountCard, type ThumbStyle } from "@/components/groupF";

interface AccountOpt { id: string; name: string; provider: string; currency: string; timezone: string; connection_state: string; write_enabled: boolean; create_campaign: { state: string; reason: string }; capabilities: Record<string, { state: string; reason: string }>; capability_checked_at: string | null; selectable: boolean; reason: string | null }
interface DraftDetail {
  id: string; name: string; step: string; step_label: string; status: string; status_label: string; account_id: string | null; goal_plan_id: string | null; version: number; config_hash: string;
  config: Record<string, any>;
  steps: { key: string; label: string }[];
  options: {
    goal_plans: { id: string; name: string; state: string; period_start: string; period_end: string; selectable: boolean; reason: string | null }[];
    products: { id: string; name: string; sku: string; price_minor: string; currency: string }[];
    objectives: { key: string; label: string; kpis: string[] }[];
    kpis: { key: string; label: string }[];
    accounts: AccountOpt[];
    campaign_types: Record<string, { key: string; label: string; supported: boolean; reason?: string }[]>;
    timezones: string[]; locations: string[]; audience_presets: string[];
    creatives: { id: string; name: string; status: string; tags: string[]; format: string; product_id: string | null; current_version: number; approved_version: number | null; approved_current: boolean; thumbnail_style: ThumbStyle; headline: string | null }[];
  };
  field_visibility: { keywords: boolean; audiences: boolean; locations: boolean; lead_form: boolean };
  summary: { name: string; objective_label: string | null; kpi_label: string | null; product_name: string | null; goal_plan_name: string | null; account: null | { id: string; name: string; provider: string; currency: string }; campaign_type: string | null; schedule: null | { start: string; end: string; days: number; timezone: string | null }; budget: null | { total_minor: string; daily_minor: string; currency: string }; envelope: null | { id: string; name: string; available_minor: string; ceiling_minor: string; fits: boolean | null }; creatives: number; locations: string[] };
  validation: null | { stale?: boolean; invalidated?: { field: string; reason: string }[]; summary?: { errors: number; warnings: number } };
  can: { edit_reason: string | null };
}

const CAP_LABEL: Record<string, string> = { read_insights: "Đọc số liệu", read_entities: "Đọc cấu trúc", create_campaign: "Tạo chiến dịch", update_budget: "Đổi ngân sách", pause_entity: "Tạm dừng", create_creative: "Tạo mẫu", upload_conversion: "Gửi chuyển đổi", manage_rules: "Quy tắc nền tảng", retrieve_recommendations: "Đề xuất nền tảng" };
const CAP_STATE: Record<string, { label: string; tone: "success" | "warning" | "danger" | "neutral" }> = { supported: { label: "Hỗ trợ", tone: "success" }, requires_access: { label: "Cần cấp quyền", tone: "warning" }, unsupported: { label: "Chưa hỗ trợ", tone: "danger" }, unknown: { label: "Chưa xác định", tone: "neutral" } };
const OBJ_ICON: Record<string, string> = { Lead: "Tăng lead đạt", "Chuyển đổi": "Tăng khách hàng mới", "Lưu lượng": "Tăng lượt truy cập", "Nhận diện": "Tăng nhận diện thương hiệu" };

export default function CampaignBuilderPage() {
  const router = useRouter();
  const toast = useToast();
  const { can } = useSession();
  const [f, setF] = useUrlState({ draft: "drf_dec_meta", step: "" });
  const list = useApi<{ items: { id: string; name: string; status_label: string; step_label: string }[]; can_create: boolean }>("/campaign-drafts");
  const state = useApi<DraftDetail>(f.draft ? `/campaign-drafts/${f.draft}` : null);
  const [newOpen, setNewOpen] = React.useState(false);
  const [newName, setNewName] = React.useState("");
  const create = useAction(async (key: string) => (await api.post<{ id: string }>("/campaign-drafts", { name: newName.trim() }, key)).data);
  return (
    <>
      <PageHeader
        title="Tạo chiến dịch"
        subtitle="Thiết lập chiến dịch quảng cáo từng bước; xuất bản chỉ sau khi kiểm tra và được duyệt."
        actions={
          <>
            <label htmlFor="draft-sel" className="sr-only">Bản nháp</label>
            <Select id="draft-sel" className="w-64" value={f.draft} onChange={(e) => setF({ draft: e.target.value, step: null })}>
              {(list.data?.items ?? []).map((d) => <option key={d.id} value={d.id}>{d.name} · {d.status_label}</option>)}
              {!list.data?.items.some((d) => d.id === f.draft) ? <option value={f.draft}>{f.draft}</option> : null}
            </Select>
            <Button icon={<FilePlus2 className="h-4 w-4" />} disabledReason={can("campaign_draft.manage") ? null : "Bạn không có quyền tạo bản nháp"} onClick={() => { setNewName(""); setNewOpen(true); }}>Bản nháp mới</Button>
          </>
        }
      />
      <MetaBar meta={state.meta} onRefresh={state.reload} />
      <div className="mt-3">
        <ApiState state={state} skeletonRows={12}>
          {(d) => <Wizard key={`${d.id}-${d.version}`} d={d} step={f.step || d.step} goStep={(s) => setF({ step: s })} reload={() => { state.reload(); list.reload(); }} onReview={() => router.push(`/campaign-builder/review?draft=${d.id}`)} />}
        </ApiState>
      </div>
      <Modal open={newOpen} onClose={() => setNewOpen(false)} title="Tạo bản nháp chiến dịch" size="sm" footer={<><Button onClick={() => setNewOpen(false)}>Huỷ</Button><Button variant="primary" loading={create.pending} disabledReason={newName.trim().length < 3 ? "Tên tối thiểu 3 ký tự" : null} onClick={async () => {
        const r = await create.run();
        if (r) { setNewOpen(false); list.reload(); setF({ draft: r.id, step: "goal" }); toast.push({ tone: "success", title: "Đã tạo bản nháp" }); }
      }}>Tạo bản nháp</Button></>}>
        <Field label="Tên chiến dịch" required htmlFor="new-name" error={create.error?.fieldErrors?.name ?? create.error?.message ?? null}><Input id="new-name" value={newName} onChange={(e) => setNewName(e.target.value)} autoFocus /></Field>
      </Modal>
    </>
  );
}

function Wizard({ d, step, goStep, reload, onReview }: { d: DraftDetail; step: string; goStep: (s: string) => void; reload: () => void; onReview: () => void }) {
  const toast = useToast();
  const cfg = d.config ?? {};
  const [capOpen, setCapOpen] = React.useState(false);
  const order = d.steps.map((s) => s.key);
  const idx = Math.max(0, order.indexOf(step));
  const done = order.filter((k) => k === "goal" ? Boolean(cfg.goal?.objective) : k === "account" ? Boolean(cfg.account?.campaign_type) : k === "budget_schedule" ? Boolean(cfg.budget_schedule?.total_minor) : k === "audience_or_signals" ? Boolean(cfg.audience_or_signals) : k === "creative_tracking" ? Boolean(cfg.creative_tracking?.landing_url) : false);
  // Trạng thái form từng bước
  const [goal, setGoal] = React.useState({ name: d.name, goal_plan_id: cfg.goal?.goal_plan_id ?? d.goal_plan_id ?? "", objective: cfg.goal?.objective ?? "Lead", product_id: cfg.goal?.product_id ?? d.options.products[0]?.id ?? "", kpi: cfg.goal?.kpi ?? "qualified_leads" });
  const [acc, setAcc] = React.useState({ account_id: cfg.account?.account_id ?? d.account_id ?? "", campaign_type: cfg.account?.campaign_type ?? "" });
  const [bud, setBud] = React.useState({ total: cfg.budget_schedule?.total_minor ?? "", days: String(cfg.budget_schedule?.days ?? ""), start: cfg.budget_schedule?.start ?? "", timezone: cfg.budget_schedule?.timezone ?? "" });
  const [aud, setAud] = React.useState({ locations: (cfg.audience_or_signals?.locations ?? []) as string[], audiences: (cfg.audience_or_signals?.audiences ?? []) as string[], keywords: ((cfg.audience_or_signals?.keywords ?? []) as string[]).join("\n") });
  const utm0 = new URLSearchParams(cfg.creative_tracking?.utm ?? "");
  const [crt, setCrt] = React.useState({ creative_ids: (cfg.creative_tracking?.creative_ids ?? []) as string[], landing_url: cfg.creative_tracking?.landing_url ?? "", utm_source: utm0.get("utm_source") ?? "", utm_medium: utm0.get("utm_medium") ?? "", utm_campaign: utm0.get("utm_campaign") ?? "" });
  const account = d.options.accounts.find((a) => a.id === acc.account_id) ?? null;
  const provider = account?.provider ?? null;
  const vis = { keywords: provider === "google" && acc.campaign_type === "Search", audiences: provider === "meta" || provider === "tiktok" };

  const payload = (s: string): Record<string, unknown> => {
    if (s === "goal") return { name: goal.name, goal_plan_id: goal.goal_plan_id, objective: goal.objective, product_id: goal.product_id, kpi: goal.kpi };
    if (s === "account") return { account_id: acc.account_id, campaign_type: acc.campaign_type };
    if (s === "budget_schedule") return { total_minor: String(bud.total).replace(/\D/g, ""), days: Number(bud.days), start: bud.start, timezone: bud.timezone };
    if (s === "audience_or_signals") return { locations: aud.locations, ...(vis.audiences ? { audiences: aud.audiences } : {}), ...(vis.keywords ? { keywords: aud.keywords.split(/\n|,/).map((x) => x.trim()).filter(Boolean) } : {}) };
    if (s === "creative_tracking") {
      const sp = new URLSearchParams();
      if (crt.utm_source) sp.set("utm_source", crt.utm_source);
      if (crt.utm_medium) sp.set("utm_medium", crt.utm_medium);
      if (crt.utm_campaign) sp.set("utm_campaign", crt.utm_campaign);
      return { creative_ids: crt.creative_ids, landing_url: crt.landing_url, utm: sp.toString() || undefined };
    }
    return {};
  };
  const save = useAction(async (key: string, s: string, goTo: string) => (await api.patch<{ step: string; invalidated: { field: string; reason: string }[]; published: boolean }>(`/campaign-drafts/${d.id}`, { step: s, config: payload(s), version: d.version, go_to: goTo }, key)).data);
  const run = async (goTo: string) => {
    if (step === "review") return goTo === "creative_tracking" ? goStep(goTo) : onReview();
    const r = await save.run(step, goTo);
    if (!r) {
      toast.push({ tone: "danger", title: "Chưa lưu được bước này", detail: save.error?.message });
      return;
    }
    if (r.invalidated.length) toast.push({ tone: "warning", title: "Một số trường cần kiểm tra lại", detail: r.invalidated.map((i) => i.reason).join("; ") });
    else toast.push({ tone: "success", title: "Đã lưu bước", detail: "Chưa xuất bản. Xuất bản chỉ sau khi kiểm tra và được duyệt." });
    if (goTo === "review" && step !== "review") return onReview();
    goStep(goTo);
    reload();
  };
  const fe = save.error?.fieldErrors ?? {};
  const editDenied = d.can.edit_reason;
  const next = order[Math.min(order.length - 1, idx + 1)];
  const prev = order[Math.max(0, idx - 1)];

  return (
    <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
      <div className="min-w-0 space-y-4 xl:col-span-2">
        <Card bodyClassName="p-2"><BuilderStepper steps={d.steps} current={order[idx]} done={done} onSelect={goStep} /></Card>
        {editDenied ? <Notice tone="info" title="Bản nháp không còn sửa được">{editDenied}. Mở màn Kiểm tra để theo dõi trạng thái.</Notice> : null}
        {d.validation?.invalidated?.length ? <Notice tone="warning" title="Trường đã bị vô hiệu do thay đổi trước đó">{d.validation.invalidated.map((i) => `${i.field}: ${i.reason}`).join("; ")}</Notice> : null}
        {order[idx] === "goal" ? (
          <Card title="1. Mục tiêu chiến dịch" icon={<Target className="h-5 w-5" />}>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <Field label="Tên chiến dịch" required htmlFor="g-name" error={fe.name}><Input id="g-name" value={goal.name} onChange={(e) => setGoal({ ...goal, name: e.target.value })} /></Field>
              <Field label="Kế hoạch mục tiêu" required htmlFor="g-plan" error={fe.goal_plan_id} hint="Chỉ gắn kế hoạch đang áp dụng">
                <Select id="g-plan" value={goal.goal_plan_id} onChange={(e) => setGoal({ ...goal, goal_plan_id: e.target.value })}>
                  <option value="">Chọn kế hoạch</option>
                  {d.options.goal_plans.map((g) => <option key={g.id} value={g.id} disabled={!g.selectable}>{g.name}{g.selectable ? "" : ` (${g.state})`}</option>)}
                </Select>
              </Field>
            </div>
            <fieldset className="mt-4">
              <legend className="mb-2 text-sm font-semibold text-navy">Mục tiêu chiến dịch <span className="text-danger">*</span></legend>
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                {d.options.objectives.map((o) => (
                  <label key={o.key} className={`flex cursor-pointer flex-col items-center gap-2 rounded-lg border-2 p-4 text-center text-sm ${goal.objective === o.key ? "border-primary bg-primary-soft font-semibold text-primary" : "border-border hover:border-border-strong"}`}>
                    <input type="radio" name="objective" className="sr-only" checked={goal.objective === o.key} onChange={() => setGoal({ ...goal, objective: o.key, kpi: o.kpis[0] })} />
                    <Target className="h-6 w-6" aria-hidden />{OBJ_ICON[o.key] ?? o.label}
                  </label>
                ))}
              </div>
            </fieldset>
            <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
              <Field label="KPI chính" required htmlFor="g-kpi" error={fe.kpi}>
                <Select id="g-kpi" value={goal.kpi} onChange={(e) => setGoal({ ...goal, kpi: e.target.value })}>
                  {d.options.objectives.find((o) => o.key === goal.objective)?.kpis.map((k) => <option key={k} value={k}>{d.options.kpis.find((x) => x.key === k)?.label ?? k}</option>)}
                </Select>
              </Field>
              <Field label="Sản phẩm quảng cáo" required htmlFor="g-prd" error={fe.product_id}>
                <Select id="g-prd" value={goal.product_id} onChange={(e) => setGoal({ ...goal, product_id: e.target.value })}>
                  {d.options.products.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.sku} · {moneyFull(p.price_minor)}</option>)}
                </Select>
              </Field>
            </div>
          </Card>
        ) : null}
        {order[idx] === "account" ? (
          <Card title="2. Tài khoản quảng cáo" icon={<Layers className="h-5 w-5" />} subtitle="Capability của tài khoản quyết định loại chiến dịch và trường hiển thị" actions={<Button size="sm" icon={<PlugZap className="h-4 w-4" />} disabledReason={account ? null : "Chọn tài khoản trước"} onClick={() => setCapOpen(true)}>Kiểm tra khả năng API</Button>}>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 2xl:grid-cols-3">
              {d.options.accounts.map((a) => (
                <ProviderAccountCard key={a.id} provider={a.provider} name={a.name} sub={`${a.currency} · ${a.timezone}`} selected={acc.account_id === a.id} disabledReason={a.selectable ? null : a.reason} onSelect={() => setAcc({ account_id: a.id, campaign_type: a.provider === provider ? acc.campaign_type : "" })} />
              ))}
            </div>
            {fe.account_id ? <p className="mt-2 text-xs text-danger">{fe.account_id}</p> : null}
            <Field className="mt-4 max-w-md" label="Loại chiến dịch" required htmlFor="a-type" error={fe.campaign_type} hint={cfg.account?.account_id && cfg.account.account_id !== acc.account_id ? "Đổi tài khoản sẽ vô hiệu các trường không tương thích và phê duyệt cũ" : undefined}>
              <Select id="a-type" value={acc.campaign_type} disabled={!provider} onChange={(e) => setAcc({ ...acc, campaign_type: e.target.value })}>
                <option value="">{provider ? "Chọn loại chiến dịch" : "Chọn tài khoản trước"}</option>
                {(provider ? d.options.campaign_types[provider] : []).map((t) => <option key={t.key} value={t.key} disabled={!t.supported}>{t.label}{t.supported ? "" : ` (${t.reason})`}</option>)}
              </Select>
            </Field>
          </Card>
        ) : null}
        {order[idx] === "budget_schedule" ? (
          <Card title="3. Ngân sách & lịch chạy" icon={<Wallet className="h-5 w-5" />} subtitle="Ngân sách cùng tiền tệ tài khoản; lịch chạy phải có múi giờ rõ ràng">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <Field label="Tổng ngân sách" required htmlFor="b-total" error={fe.total_minor} hint={bud.total ? moneyFull(String(bud.total).replace(/\D/g, "") || "0", account?.currency ?? "VND") : undefined}>
                <Input id="b-total" inputMode="numeric" value={bud.total} onChange={(e) => setBud({ ...bud, total: e.target.value.replace(/[^\d]/g, "") })} suffix={account?.currency ?? "VND"} />
              </Field>
              <Field label="Số ngày chạy" required htmlFor="b-days" error={fe.days}><Input id="b-days" type="number" min={1} max={365} value={bud.days} onChange={(e) => setBud({ ...bud, days: e.target.value })} /></Field>
              <Field label="Ngày bắt đầu" required htmlFor="b-start" error={fe.start}><Input id="b-start" type="date" value={bud.start} onChange={(e) => setBud({ ...bud, start: e.target.value })} /></Field>
              <Field label="Múi giờ lịch chạy" required htmlFor="b-tz" error={fe.timezone}>
                <Select id="b-tz" value={bud.timezone} onChange={(e) => setBud({ ...bud, timezone: e.target.value })}>
                  <option value="">Chọn múi giờ</option>
                  {d.options.timezones.map((t) => <option key={t}>{t}</option>)}
                </Select>
              </Field>
            </div>
            {bud.total && Number(bud.days) > 0 ? <p className="mt-3 text-sm">Ngân sách ngày dự kiến: <b>{moneyFull(String(BigInt(String(bud.total).replace(/\D/g, "") || "0") / BigInt(Math.max(1, Number(bud.days)))), account?.currency ?? "VND")}</b>/ngày{bud.start ? <> · từ {date(bud.start)} trong {bud.days} ngày</> : null}</p> : null}
            {save.error?.code === "BUDGET_GUARD_REJECTED" ? <Notice tone="danger" className="mt-3" title="Vượt ngân sách khả dụng">{save.error.message}</Notice> : null}
          </Card>
        ) : null}
        {order[idx] === "audience_or_signals" ? (
          <Card title="4. Đối tượng & tín hiệu" icon={<BadgeCheck className="h-5 w-5" />} subtitle={provider ? `Trường hiển thị theo ${provider} · ${acc.campaign_type || "chưa chọn loại"}` : "Chọn tài khoản ở bước 2 để hiện trường phù hợp"}>
            <fieldset>
              <legend className="mb-2 text-sm font-semibold text-navy">Khu vực</legend>
              <div className="flex flex-wrap gap-4">{d.options.locations.map((l) => <Checkbox key={l} label={l} checked={aud.locations.includes(l)} onChange={(v) => setAud({ ...aud, locations: v ? [...aud.locations, l] : aud.locations.filter((x) => x !== l) })} />)}</div>
            </fieldset>
            {vis.audiences ? (
              <fieldset className="mt-4">
                <legend className="mb-2 text-sm font-semibold text-navy">Nhóm đối tượng / tín hiệu</legend>
                <div className="grid grid-cols-1 gap-2 md:grid-cols-2">{d.options.audience_presets.map((l) => <Checkbox key={l} label={l} checked={aud.audiences.includes(l)} onChange={(v) => setAud({ ...aud, audiences: v ? [...aud.audiences, l] : aud.audiences.filter((x) => x !== l) })} />)}</div>
              </fieldset>
            ) : null}
            {vis.keywords ? (
              <Field className="mt-4" label="Từ khoá (mỗi dòng một từ khoá)" required htmlFor="k-words" error={fe.keywords}><Textarea id="k-words" rows={5} value={aud.keywords} onChange={(e) => setAud({ ...aud, keywords: e.target.value })} /></Field>
            ) : <p className="mt-3 text-xs text-muted">Từ khoá chỉ hiển thị cho tài khoản Google, loại chiến dịch Search.</p>}
          </Card>
        ) : null}
        {order[idx] === "creative_tracking" ? (
          <Card title="5. Nội dung & tracking" icon={<Package className="h-5 w-5" />} subtitle="Chỉ mẫu có phiên bản hiện hành đã duyệt mới xuất bản được">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 2xl:grid-cols-3">
              {d.options.creatives.filter((c) => !goal.product_id || c.product_id === goal.product_id).map((c) => {
                const on = crt.creative_ids.includes(c.id);
                const fits = provider ? c.tags.includes(provider) : true;
                return (
                  <label key={c.id} className={`flex cursor-pointer flex-col gap-2 rounded-lg border-2 p-2 ${on ? "border-primary" : "border-border"}`}>
                    <CreativeThumb style={c.thumbnail_style} format={c.format} compact />
                    <span className="flex items-start gap-2">
                      <input type="checkbox" checked={on} onChange={() => setCrt({ ...crt, creative_ids: on ? crt.creative_ids.filter((x) => x !== c.id) : [...crt.creative_ids, c.id] })} className="mt-0.5 h-4 w-4 accent-[var(--color-primary)]" />
                      <span className="min-w-0 text-sm"><span className="block font-semibold text-navy">{c.name}</span><span className="mt-1 flex flex-wrap gap-1"><CreativeStatusBadge status={c.approved_current ? "approved" : c.status} label={c.approved_current ? `Đã duyệt v${c.current_version}` : `v${c.current_version} chưa duyệt`} />{!fits ? <StatusBadge tone="warning">Chưa gắn {provider}</StatusBadge> : null}</span></span>
                    </span>
                  </label>
                );
              })}
            </div>
            <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
              <Field className="md:col-span-2" label="URL trang đích" required htmlFor="t-url" error={fe.landing_url}><Input id="t-url" value={crt.landing_url} placeholder="https://" onChange={(e) => setCrt({ ...crt, landing_url: e.target.value })} /></Field>
              <Field label="utm_source" htmlFor="t-src"><Input id="t-src" value={crt.utm_source} onChange={(e) => setCrt({ ...crt, utm_source: e.target.value })} /></Field>
              <Field label="utm_medium" htmlFor="t-med"><Input id="t-med" value={crt.utm_medium} onChange={(e) => setCrt({ ...crt, utm_medium: e.target.value })} /></Field>
              <Field label="utm_campaign" htmlFor="t-cmp" hint="Thiếu UTM sẽ là lỗi chặn ở bước kiểm tra"><Input id="t-cmp" value={crt.utm_campaign} onChange={(e) => setCrt({ ...crt, utm_campaign: e.target.value })} /></Field>
            </div>
          </Card>
        ) : null}
        {order[idx] === "review" ? (
          <Card title="6. Kiểm tra" icon={<Eye className="h-5 w-5" />}>
            <p className="text-sm">Bước kiểm tra chạy toàn bộ điều kiện (URL, UTM, múi giờ, tiền tệ, quyền tài sản, ưu đãi, claim, ngân sách trong envelope, mục tiêu, capability) và liệt kê lỗi kèm liên kết về bước sửa.</p>
            <Button className="mt-3" variant="primary" icon={<ArrowRight className="h-4 w-4" />} onClick={onReview}>Mở màn Kiểm tra trước khi xuất bản</Button>
          </Card>
        ) : null}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button icon={<ArrowLeft className="h-4 w-4" />} disabledReason={idx === 0 ? "Đang ở bước đầu" : null} onClick={() => goStep(prev)}>Quay lại</Button>
          <div className="flex flex-wrap gap-2">
            <Button icon={<Save className="h-4 w-4" />} loading={save.pending} disabledReason={editDenied ?? (order[idx] === "review" ? "Bước kiểm tra không có trường để lưu" : null)} onClick={() => run(order[idx])}>Lưu nháp</Button>
            <Button variant="primary" icon={<ArrowRight className="h-4 w-4" />} loading={save.pending} disabledReason={editDenied && order[idx] !== "review" ? editDenied : null} onClick={() => run(next)}>{order[idx] === "review" ? "Mở kiểm tra" : "Tiếp tục"}</Button>
          </div>
        </div>
        <p className="text-xs text-muted">Tiếp tục chỉ lưu bước hiện tại, không bao giờ gửi lệnh lên nền tảng.</p>
      </div>
      <SummaryPanel d={d} onReview={onReview} />
      <Modal open={capOpen} onClose={() => setCapOpen(false)} title={`Khả năng API · ${account?.name ?? ""}`}>
        {account ? (
          <div className="space-y-2">
            <p className="text-xs text-muted">Kiểm tra lúc {dateTime(account.capability_checked_at)}. Capability chưa xác định không được coi là hỗ trợ.</p>
            <ul className="divide-y divide-border">
              {Object.entries(account.capabilities).map(([k, v]) => (
                <li key={k} className="flex items-start justify-between gap-3 py-2 text-sm"><span><b className="text-navy">{CAP_LABEL[k] ?? k}</b><span className="block text-xs text-muted">{v.reason}</span></span><StatusBadge tone={CAP_STATE[v.state]?.tone ?? "neutral"}>{CAP_STATE[v.state]?.label ?? v.state}</StatusBadge></li>
              ))}
            </ul>
          </div>
        ) : <EmptyState title="Chưa chọn tài khoản" />}
      </Modal>
    </div>
  );
}

function SummaryPanel({ d, onReview }: { d: DraftDetail; onReview: () => void }) {
  const s = d.summary;
  const total = s.budget ? Number(s.budget.total_minor) : 0;
  const avail = s.envelope ? Number(s.envelope.available_minor) : 0;
  return (
    <div className="space-y-4 xl:sticky xl:top-20 xl:self-start">
      <Card title="Tóm tắt chiến dịch" icon={<Rocket className="h-5 w-5" />} subtitle={<span className="inline-flex items-center gap-2">Trạng thái <StatusBadge tone={d.status === "draft" ? "pending" : d.status === "validated" ? "info" : "warning"}>{d.status_label}</StatusBadge></span>}>
        <KeyValue items={[
          { label: "Tên chiến dịch", value: s.name },
          { label: "Thời gian chạy", value: s.schedule ? `${date(s.schedule.start)} đến ${date(s.schedule.end)} (${s.schedule.days} ngày)` : "Chưa nhập" },
          { label: "Múi giờ", value: s.schedule?.timezone ?? "Chưa chọn" },
          { label: "Mục tiêu", value: s.objective_label ? `${s.objective_label}${s.kpi_label ? ` · ${s.kpi_label}` : ""}` : "Chưa chọn" },
          { label: "Kế hoạch", value: s.goal_plan_name ?? "Chưa gắn" },
          { label: "Sản phẩm", value: s.product_name ?? "Chưa chọn" },
          { label: "Tài khoản", value: s.account ? <span className="inline-flex items-center gap-1.5"><PlatformIcon provider={s.account.provider} size={16} />{s.account.name}</span> : "Chưa chọn" },
          { label: "Loại chiến dịch", value: s.campaign_type ?? "Chưa chọn" },
          { label: "Mẫu quảng cáo", value: `${s.creatives} mẫu` }
        ]} />
      </Card>
      <Card title="Ngân sách (dự kiến)" icon={<Wallet className="h-5 w-5" />}>
        {s.budget ? (
          <div className="flex flex-wrap items-center gap-4">
            <DonutAmount center={money(s.budget.total_minor, s.budget.currency)} sub="Tổng ngân sách" parts={s.envelope ? [{ key: "b", label: "Chiến dịch", value: total, color: "#0176D3" }, { key: "r", label: "Còn khả dụng", value: Math.max(0, avail - total), color: "#B9D8F6" }] : [{ key: "b", label: "Chiến dịch", value: total, color: "#0176D3" }]} />
            <div className="min-w-0 flex-1 space-y-1.5 text-sm">
              <p>{moneyFull(s.budget.daily_minor, s.budget.currency)}/ngày</p>
              {s.envelope ? <p className={s.envelope.fits ? "text-success" : "text-danger"}>{s.envelope.fits ? "Trong" : "Vượt"} envelope {s.envelope.name}: khả dụng {money(s.envelope.available_minor)}</p> : <p className="text-warning">Chưa có envelope cho kỳ chạy; cần lập trước khi giữ chỗ ngân sách.</p>}
            </div>
          </div>
        ) : <p className="text-sm text-muted">Chưa nhập ngân sách.</p>}
        <p className="mt-3 text-xs text-muted">Kết quả dự kiến chưa được ước tính: hệ thống không hiển thị dự báo khi chưa có mô hình và dữ liệu tương ứng.</p>
      </Card>
      <div className="flex flex-col gap-2">
        <Button className="w-full" icon={<Eye className="h-4 w-4" />} onClick={onReview}>Xem trước</Button>
        <Button className="w-full" variant="primary" icon={<CalendarDays className="h-4 w-4" />} onClick={onReview}>Tạo kế hoạch xuất bản</Button>
      </div>
      <p className="text-xs text-muted">Tạo kế hoạch xuất bản mở màn Kiểm tra: cần không còn lỗi chặn, gửi duyệt và được người khác duyệt đúng cấu hình. <Link href="/creatives" className="text-primary hover:underline">Mở Xưởng nội dung</Link></p>
    </div>
  );
}
