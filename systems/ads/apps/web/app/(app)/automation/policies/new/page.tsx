"use client";
/**
 * S27 Thiết lập quyền tự động của AI (UI_27). Chọn cấp rồi chọn hành động, phạm vi, giới hạn có đơn vị; lưu thành bản chạy bóng
 * với phiên bản mới; mô phỏng trên quyết định gần đây; người có quyền (khác người tạo khi bật bốn mắt) mới duyệt thành bản áp dụng.
 * Không có công tắc bật tự động mơ hồ; AI không tự sửa trần chi tiêu hay tự cấp quyền.
 */
import * as React from "react";
import { BadgeCheck, CheckCircle2, Clock3, Crown, Eye, FileText, Gauge, Lightbulb, Lock, Play, Save, Shield, ShieldCheck, Target, TrendingUp, User, Workflow } from "lucide-react";
import {
  Button, Card, Checkbox, ConfirmDialog, DataTable, EmptyState, Field, HBarCompare, Input, KeyValue, Modal, Notice, PlatformIcon, Select, StatusBadge, Toggle, useToast, type Column
} from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { api, useAction, useApi, useUrlState } from "@/lib/api";
import { dateTime, money } from "@/lib/format";
import { ChoiceCard, PolicyStateBadge, hoursText, pct, vnd, type PolicySummaryDTO } from "@/components/groupE";

interface PolicyItem extends PolicySummaryDTO { state_label: string; created_by: string | null; created_by_name: string | null; created_by_email: string | null; approved_by_name: string | null; approved_by_email: string | null; approved_at: string | null; created_at: string; updated_at: string; version: number; can_approve_reason: string | null }
interface Account { id: string; name: string; provider: string; brand_id: string; connection_state: string; write_enabled: boolean; in_user_scope: boolean; capability_checked_at: string | null; capability_expired: boolean; capabilities: Record<string, { state: string; reason: string }> }
interface ActionDef { kind: string; label: string; capability: string; capability_label: string; levels: Record<string, "none" | "suggest" | "auto"> }
interface PoliciesData {
  items: PolicyItem[];
  active_id: string | null;
  accounts: Account[];
  brands: { id: string; name: string; parent_brand_id: string | null }[];
  actions: ActionDef[];
  levels: { key: string; label: string; description: string }[];
  campaigns: { id: string; name: string; account_id: string; daily_budget_minor: string }[];
  user_scope_account_ids: string[] | null;
  forbidden_agent_fields: string[];
  can_manage: boolean;
  can_approve: boolean;
  four_eyes: boolean;
  me: { id: string; name: string; email: string };
  currency: string;
}
interface Form { name: string; autonomy: string; actions: string[]; accounts: string[]; max_daily: string; max_delta: string; max_cum: string; cooldown: number; quiet_on: boolean; quiet_start: number; quiet_end: number; requires_approval: boolean; base_version: number | null }
interface CheckResult { ok: boolean; errors: { code: string; message: string }[]; changed_fields: string[]; base_version: number | null; rules_affected: { rule_id: string; name: string; mode: string; issues: string[] }[] }
interface SimResult { policy_version: number; compared_with_version: number | null; summary: { total: number; auto: number; needs_approval: number; blocked: number; changed: number }; items: { source: string; id: string; title: string; kind_label: string; target_name: string | null; decision: string; violations: string[]; active_decision: string; changed: boolean; created_at: string }[]; budget_exposure: { campaigns_in_scope: number; max_one_step_increase_per_day_minor: string; over_ceiling: { id: string; name: string; daily_budget_minor: string }[] }; rules_would_block: { rule_id: string; name: string; mode: string }[]; note_vi: string }

const LEVEL_ICON: Record<string, React.ReactNode> = { observation: <Eye className="h-5 w-5" />, recommend: <Lightbulb className="h-5 w-5" />, bounded: <Target className="h-5 w-5" />, portfolio: <Workflow className="h-5 w-5" /> };
const DECISION: Record<string, { label: string; tone: "success" | "warning" | "danger" }> = { auto: { label: "Tự động trong hạn mức", tone: "success" }, needs_approval: { label: "Cần duyệt", tone: "warning" }, blocked: { label: "Bị chặn", tone: "danger" } };
const FIELD_LABEL: Record<string, string> = { name: "Tên", autonomy: "Cấp tự động", allowed_actions: "Hành động", account_scope: "Phạm vi", max_daily_budget_minor: "Trần chi tiêu", max_delta_pct: "Mức tăng tối đa", max_cumulative_delta_pct: "Tăng tích luỹ", cooldown_hours: "Thời gian chờ", quiet_hours: "Giờ yên lặng", requires_approval: "Yêu cầu duyệt" };

function fromPolicy(p: PolicySummaryDTO | undefined, nextVersion: number): Form {
  return {
    name: `Chính sách tự động v${nextVersion}`,
    autonomy: p?.autonomy ?? "recommend",
    actions: p?.allowed_actions ?? [],
    accounts: p?.account_ids ?? [],
    max_daily: p?.limits.max_daily_budget_minor ?? "",
    max_delta: p ? String(Math.round(p.limits.max_delta_pct * 100)) : "20",
    max_cum: p ? String(Math.round(p.limits.max_cumulative_delta_pct * 100)) : "50",
    cooldown: p?.limits.cooldown_hours ?? 24,
    quiet_on: Boolean(p?.limits.quiet_hours),
    quiet_start: p?.limits.quiet_hours?.start ?? 23,
    quiet_end: p?.limits.quiet_hours?.end ?? 6,
    requires_approval: p?.limits.requires_approval ?? true,
    base_version: p?.policy_version ?? null
  };
}

export default function PolicySetupPage() {
  const toast = useToast();
  const state = useApi<PoliciesData>("/automation-policies");
  const [u, setU] = useUrlState({ from: "" });
  const [form, setForm] = React.useState<Form | null>(null);
  const [savedId, setSavedId] = React.useState<string | null>(null);
  const [check, setCheck] = React.useState<CheckResult | null>(null);
  const [sim, setSim] = React.useState<{ id: string; data: SimResult } | null>(null);
  const [approveId, setApproveId] = React.useState<string | null>(null);
  const [scopeMode, setScopeMode] = React.useState<"accounts" | "brand" | "all">("accounts");
  const [brand, setBrand] = React.useState("");
  const d = state.data;

  // Nạp biểu mẫu từ bản đang áp dụng (hoặc bản được chọn ở URL) một lần khi có dữ liệu
  React.useEffect(() => {
    if (!d || form) return;
    const next = Math.max(0, ...d.items.map((p) => p.policy_version)) + 1;
    const base = d.items.find((p) => p.id === u.from) ?? d.items.find((p) => p.id === d.active_id);
    setForm(fromPolicy(base, next));
  }, [d, form, u.from]);
  React.useEffect(() => setCheck(null), [form]);

  const body = (f: Form) => ({
    name: f.name.trim(),
    autonomy: f.autonomy,
    allowed_actions: f.actions,
    account_ids: f.accounts,
    limits: {
      max_daily_budget_minor: f.max_daily.replace(/\D/g, ""),
      max_delta_pct: Number(f.max_delta.replace(",", ".")) / 100,
      max_cumulative_delta_pct: Number(f.max_cum.replace(",", ".")) / 100,
      cooldown_hours: f.cooldown,
      quiet_hours: f.quiet_on ? { start: f.quiet_start, end: f.quiet_end } : null,
      requires_approval: f.autonomy === "recommend" ? true : f.requires_approval,
      currency: d?.currency ?? "VND"
    },
    ...(f.base_version ? { based_on_version: f.base_version } : {})
  });
  const validate = useAction(async (_k: string, f: Form) => (await api.post<CheckResult>("/automation-policies/validate", body(f))).data);
  const save = useAction(async (key: string, f: Form) => (await api.post<{ id: string; policy_version: number; state_label: string; note_vi: string }>("/automation-policies", body(f), key)).data);
  const simulate = useAction(async (_k: string, id: string) => (await api.post<SimResult>(`/automation-policies/${id}/simulate`, {})).data);
  const approve = useAction(async (key: string, id: string, version: number, reason: string) => (await api.post<{ policy_version: number; retired: string[]; rules_blocked: { name: string; reason: string }[] }>(`/automation-policies/${id}/approve`, { version, reason }, key)).data);

  const runSim = async (id: string) => {
    const r = await simulate.run(id);
    if (r) setSim({ id, data: r });
    else if (simulate.error) toast.push({ tone: "danger", title: simulate.error.message });
  };

  return (
    <>
      <PageHeader
        title="Thiết lập quyền tự động của AI"
        breadcrumb={[{ href: "/automation", label: "Tự động hoá" }, { href: "/automation/policies/new", label: "Quyền tự động của AI" }]}
        actions={d ? (
          <div className="flex flex-wrap gap-2">
            <div className="flex items-center gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-xs"><User className="h-4 w-4 text-primary" /><span><b className="block text-navy">Người tạo</b>{d.me.email}</span></div>
            <div className="flex items-center gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-xs"><Crown className="h-4 w-4 text-primary" /><span><b className="block text-navy">Người phê duyệt</b>{d.four_eyes ? "Người có quyền duyệt, khác người tạo" : "Người có quyền duyệt chính sách"}</span></div>
          </div>
        ) : null}
      />
      <p className="-mt-3 mb-4 text-[15px] text-muted">Xác định mức độ tự động, phạm vi, giới hạn và chính sách để AI hành động an toàn. Mọi thay đổi tạo phiên bản mới và cần duyệt.</p>
      <MetaBar meta={state.meta} onRefresh={state.reload} />
      <ApiState state={state}>
        {(data) => {
          if (!form) return null;
          const f = form;
          const set = (patch: Partial<Form>) => setForm((x) => (x ? { ...x, ...patch } : x));
          const accounts = data.accounts;
          const selectedAccounts = accounts.filter((a) => f.accounts.includes(a.id));
          const levelOf = (a: ActionDef) => a.levels[f.autonomy] ?? "none";
          const capIssue = (a: ActionDef) => selectedAccounts.filter((acc) => acc.capabilities[a.capability]?.state !== "supported").map((acc) => `${acc.name}: ${acc.capabilities[a.capability]?.state ?? "unknown"}`);
          const issues = f.actions.flatMap((k) => {
            const a = data.actions.find((x) => x.kind === k);
            return a ? capIssue(a).map((x) => `${a.label} · ${x}`) : [];
          });
          const nums = { daily: Number(f.max_daily.replace(/\D/g, "")), delta: Number(f.max_delta.replace(",", ".")), cum: Number(f.max_cum.replace(",", ".")) };
          const saveReason = !data.can_manage ? "Bạn không có quyền quản lý tự động hoá" : f.name.trim().length < 3 ? "Đặt tên chính sách" : !f.accounts.length ? "Chọn tường minh ít nhất một tài khoản" : (f.autonomy === "bounded" || f.autonomy === "portfolio") && !f.actions.length ? "Chọn cụ thể hành động được phép" : f.autonomy === "portfolio" && !f.actions.includes("REALLOCATE_BUDGET") ? "Cấp Điều phối cần chọn hành động Chuyển ngân sách giữa kênh" : issues.length ? "Có hành động chưa được tài khoản hỗ trợ" : !(nums.daily > 0) ? "Nhập trần chi tiêu ngày" : !(nums.delta > 0 && nums.delta <= 100) ? "Mức tăng tối đa trong khoảng 1 đến 100%" : !(nums.cum >= nums.delta) ? "Tăng tích luỹ phải lớn hơn hoặc bằng mức tăng mỗi lần" : null;
          const saved = data.items.find((p) => p.id === savedId) ?? null;
          const userScope = accounts.filter((a) => a.in_user_scope);
          const cols: Column<PolicyItem>[] = [
            { key: "v", header: "Phiên bản", cell: (p) => <span className="font-semibold text-navy">v{p.policy_version}</span> },
            { key: "name", header: "Tên", cell: (p) => <div className="min-w-[160px]"><p className="font-medium">{p.name}</p><p className="text-xs text-muted">{p.autonomy_label} · {p.allowed_actions.length} hành động · {p.account_ids.length} tài khoản</p></div> },
            { key: "state", header: "Trạng thái", cell: (p) => <PolicyStateBadge state={p.state} label={p.state_label} /> },
            { key: "who", header: "Tạo / duyệt", hideable: true, cell: (p) => <span className="text-xs">{p.created_by_name ?? "N/A"}{p.approved_by_name ? ` / ${p.approved_by_name}` : " / chưa duyệt"}</span> },
            { key: "at", header: "Cập nhật", hideable: true, cell: (p) => <span className="text-xs">{dateTime(p.updated_at)}</span> },
            { key: "act", header: "Thao tác", cell: (p) => (
              <div className="flex flex-wrap gap-1.5">
                <Button size="sm" onClick={() => { setForm({ ...fromPolicy(p, Math.max(...data.items.map((x) => x.policy_version)) + 1) }); setSavedId(null); setU({ from: p.id }); }}>Nạp vào biểu mẫu</Button>
                <Button size="sm" icon={<Play className="h-3.5 w-3.5" />} loading={simulate.pending} onClick={() => runSim(p.id)}>Mô phỏng</Button>
                <Button size="sm" variant="primary" disabledReason={p.can_approve_reason} onClick={() => setApproveId(p.id)}>Phê duyệt</Button>
              </div>
            ) }
          ];
          const scopeCampaigns = data.campaigns.filter((c) => f.accounts.includes(c.account_id)).slice(0, 6);
          return (
            <div className="mt-3 space-y-5">
              <section aria-label="Cấp tự động" className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
                {data.levels.map((l) => (
                  <ChoiceCard key={l.key} name="autonomy" selected={f.autonomy === l.key} icon={LEVEL_ICON[l.key]} title={l.label} description={l.description} disabled={!data.can_manage} disabledReason="Bạn không có quyền quản lý tự động hoá"
                    onSelect={() => {
                      const allowed = f.actions.filter((k) => data.actions.find((a) => a.kind === k)?.levels[l.key] !== "none");
                      set({ autonomy: l.key, actions: l.key === "observation" ? [] : allowed, requires_approval: l.key === "recommend" ? true : f.requires_approval });
                    }}
                  />
                ))}
              </section>
              <Notice tone="info" title="AI không tự nâng quyền">
                Agent AI không được tự sửa {data.forbidden_agent_fields.map((x) => FIELD_LABEL[x] ?? x).join(", ").toLowerCase()}. Chính sách mới luôn ở chế độ chạy bóng tới khi người có quyền phê duyệt.
              </Notice>
              <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
                <div className="space-y-5 xl:col-span-2">
                  <Card title="Ma trận hành động (Allowlist)" subtitle="Chọn hành động AI được làm ở cấp đã chọn. Ô bị khoá khi tài khoản chưa hỗ trợ capability tương ứng." icon={<ShieldCheck className="h-5 w-5" />}
                    actions={<div className="flex flex-wrap gap-3 text-xs text-muted"><span className="inline-flex items-center gap-1"><CheckCircle2 className="h-3.5 w-3.5 text-success" />Hỗ trợ</span><span className="inline-flex items-center gap-1"><Lock className="h-3.5 w-3.5" />Chưa hỗ trợ</span><span className="inline-flex items-center gap-1"><FileText className="h-3.5 w-3.5" />Chỉ đề xuất</span></div>}>
                    <div className="overflow-x-auto rounded-lg border border-border">
                      <table className="w-full text-sm">
                        <caption className="sr-only">Ma trận hành động theo tài khoản</caption>
                        <thead className="bg-table-head">
                          <tr>
                            <th scope="col" className="px-3 py-2.5 text-left font-semibold text-navy">Hành động của AI</th>
                            <th scope="col" className="px-3 py-2.5 text-left font-semibold text-navy">Ở cấp đã chọn</th>
                            {selectedAccounts.map((a) => <th key={a.id} scope="col" className="px-2 py-2.5 text-center text-xs font-semibold text-navy"><span className="flex flex-col items-center gap-1"><PlatformIcon provider={a.provider} size={16} /><span className="max-w-[110px] truncate" title={a.name}>{a.name.replace(/^TAKI /, "")}</span></span></th>)}
                          </tr>
                        </thead>
                        <tbody>
                          {data.actions.map((a) => {
                            const mode = levelOf(a);
                            const ci = capIssue(a);
                            const on = f.actions.includes(a.kind);
                            const reason = !data.can_manage ? "Bạn không có quyền quản lý tự động hoá" : mode === "none" ? `Không dùng ở cấp ${data.levels.find((l) => l.key === f.autonomy)?.label}` : ci.length && !on ? `Chưa hỗ trợ trên: ${ci.join("; ")}` : null;
                            return (
                              <tr key={a.kind} className="border-t border-border">
                                <td className="px-3 py-2">
                                  <label className="flex items-center gap-2" title={reason ?? undefined}>
                                    <input type="checkbox" className="h-4 w-4 accent-[var(--color-primary)]" checked={on} disabled={Boolean(reason) && !on} onChange={() => set({ actions: on ? f.actions.filter((x) => x !== a.kind) : [...f.actions, a.kind] })} aria-describedby={reason ? `why-${a.kind}` : undefined} />
                                    <span className="font-medium text-navy">{a.label}</span>
                                  </label>
                                  {reason ? <p id={`why-${a.kind}`} className="ml-6 text-[11px] text-muted">{reason}</p> : null}
                                  {on && ci.length ? <p className="ml-6 text-[11px] font-semibold text-danger">Chưa hỗ trợ: {ci.join("; ")}</p> : null}
                                </td>
                                <td className="px-3 py-2 text-xs">{mode === "auto" ? <StatusBadge tone="success">Tự động trong hạn mức</StatusBadge> : mode === "suggest" ? <StatusBadge tone="neutral" icon={<FileText className="h-3.5 w-3.5" />}>Chỉ đề xuất</StatusBadge> : <StatusBadge tone="neutral">Không dùng</StatusBadge>}</td>
                                {selectedAccounts.map((acc) => {
                                  const c = acc.capabilities[a.capability];
                                  const ok = c?.state === "supported";
                                  return (
                                    <td key={acc.id} className="px-2 py-2 text-center" title={`${a.capability_label}: ${c?.state ?? "unknown"}. ${c?.reason ?? ""}`}>
                                      {ok ? <CheckCircle2 className="mx-auto h-4.5 w-4.5 text-success" aria-label="Hỗ trợ" /> : <Lock className="mx-auto h-4 w-4 text-muted" aria-label={`Chưa hỗ trợ: ${c?.reason ?? "chưa có thông tin"}`} />}
                                    </td>
                                  );
                                })}
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                    {!selectedAccounts.length ? <p className="mt-2 text-xs text-muted">Chọn tài khoản ở mục Phạm vi để xem capability từng tài khoản.</p> : null}
                    {issues.length ? <Notice className="mt-3" tone="danger" title="Hành động được chọn chưa được mọi tài khoản hỗ trợ">{issues.join("; ")}</Notice> : null}
                  </Card>
                  <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                    <Card title="Phạm vi tài khoản áp dụng" icon={<Shield className="h-5 w-5" />}>
                      <fieldset className="space-y-2 text-sm">
                        <legend className="sr-only">Cách chọn phạm vi</legend>
                        <label className="flex items-center gap-2"><input type="radio" name="scope" checked={scopeMode === "accounts"} onChange={() => setScopeMode("accounts")} className="accent-[var(--color-primary)]" />Chọn từng tài khoản</label>
                        <label className="flex flex-wrap items-center gap-2"><input type="radio" name="scope" checked={scopeMode === "brand"} onChange={() => setScopeMode("brand")} className="accent-[var(--color-primary)]" />Theo thương hiệu
                          <Select aria-label="Thương hiệu" className="h-8 w-48 text-xs" value={brand} disabled={scopeMode !== "brand"} onChange={(e) => { setBrand(e.target.value); set({ accounts: userScope.filter((a) => a.brand_id === e.target.value || data.brands.find((b) => b.id === a.brand_id)?.parent_brand_id === e.target.value).map((a) => a.id) }); }}>
                            <option value="">Chọn thương hiệu...</option>
                            {data.brands.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                          </Select>
                        </label>
                        <label className="flex items-center gap-2"><input type="radio" name="scope" checked={scopeMode === "all"} onChange={() => { setScopeMode("all"); set({ accounts: userScope.map((a) => a.id) }); }} className="accent-[var(--color-primary)]" />Tất cả tài khoản trong phạm vi của bạn ({userScope.length} tài khoản)</label>
                      </fieldset>
                      <ul className="mt-3 max-h-72 divide-y divide-border overflow-y-auto rounded-lg border border-border">
                        {accounts.map((a) => {
                          const on = f.accounts.includes(a.id);
                          const why = !a.in_user_scope ? "Ngoài phạm vi quyền của bạn" : null;
                          return (
                            <li key={a.id} className="px-3 py-2">
                              <label className="flex items-start gap-2 text-sm" title={why ?? undefined}>
                                <input type="checkbox" className="mt-0.5 h-4 w-4 accent-[var(--color-primary)]" checked={on} disabled={Boolean(why) || scopeMode === "all"} onChange={() => { setScopeMode("accounts"); set({ accounts: on ? f.accounts.filter((x) => x !== a.id) : [...f.accounts, a.id] }); }} />
                                <span className="min-w-0">
                                  <span className="flex items-center gap-1.5 font-medium text-navy"><PlatformIcon provider={a.provider} size={14} />{a.name}</span>
                                  <span className="block text-[11px] text-muted">{a.write_enabled ? "Có quyền ghi" : "Chỉ đọc"} · {a.capability_expired ? "Capability hết hạn, cần kiểm tra lại" : `Kiểm tra ${dateTime(a.capability_checked_at)}`}{why ? ` · ${why}` : ""}</span>
                                </span>
                              </label>
                            </li>
                          );
                        })}
                      </ul>
                    </Card>
                    <Card title="Thông tin policy" icon={<FileText className="h-5 w-5" />}>
                      <KeyValue items={[
                        { label: "Người tạo", value: saved?.created_by_email ?? data.me.email },
                        { label: "Người phê duyệt", value: saved?.approved_by_email ?? (data.four_eyes ? "Người có quyền, khác người tạo" : "Người có quyền duyệt") },
                        { label: "Dựa trên", value: f.base_version ? `v${f.base_version}` : "Bản mới" },
                        { label: "Cập nhật gần nhất", value: saved ? dateTime(saved.updated_at) : "Chưa lưu" },
                        { label: "Trạng thái", value: saved ? <PolicyStateBadge state={saved.state} label={saved.can_approve_reason === null ? `${saved.state_label}, sẵn sàng phê duyệt` : saved.state_label} /> : <StatusBadge tone="pending">Nháp trên màn hình</StatusBadge> }
                      ]} />
                      {saved?.can_approve_reason ? <p className="mt-2 text-xs text-muted">{saved.can_approve_reason}</p> : null}
                    </Card>
                  </div>
                </div>
                <div className="space-y-5">
                  <Card title="Giới hạn và kiểm soát tự động" icon={<Gauge className="h-5 w-5" />}>
                    <div className="space-y-4">
                      <Field label="Trần chi tiêu" hint="Ngân sách ngày tối đa của một chiến dịch sau thay đổi tự động" htmlFor="pl-daily" required>
                        <Input id="pl-daily" inputMode="numeric" value={f.max_daily ? Number(f.max_daily.replace(/\D/g, "")).toLocaleString("vi-VN") : ""} onChange={(e) => set({ max_daily: e.target.value.replace(/\D/g, "") })} suffix={`${data.currency}/ngày`} />
                      </Field>
                      <Field label="Mức tăng tối đa" hint="Mỗi lần thay đổi, so với ngân sách hiện tại" htmlFor="pl-delta" required>
                        <Input id="pl-delta" inputMode="decimal" value={f.max_delta} onChange={(e) => set({ max_delta: e.target.value })} suffix="%/lần" />
                      </Field>
                      <Field label="Tăng tích luỹ tối đa" hint="Tổng mức tăng trong cửa sổ thời gian chờ dài" htmlFor="pl-cum" required>
                        <Input id="pl-cum" inputMode="decimal" value={f.max_cum} onChange={(e) => set({ max_cum: e.target.value })} suffix="%" />
                      </Field>
                      <Field label="Thời gian chờ (cooldown)" hint="Thời gian chờ giữa 2 lần điều chỉnh cùng đối tượng" htmlFor="pl-cool">
                        <Select id="pl-cool" value={String(f.cooldown)} onChange={(e) => set({ cooldown: Number(e.target.value) })}>{[6, 12, 24, 48, 72].map((h) => <option key={h} value={h}>{hoursText(h)}</option>)}</Select>
                      </Field>
                      <div>
                        <div className="flex items-center justify-between"><span className="text-sm font-semibold text-navy">Giờ yên lặng</span><Toggle checked={f.quiet_on} onChange={(v) => set({ quiet_on: v })} label="Bật giờ yên lặng" /></div>
                        <div className="mt-1.5 grid grid-cols-2 gap-2">
                          <Select aria-label="Bắt đầu" disabled={!f.quiet_on} value={String(f.quiet_start)} onChange={(e) => set({ quiet_start: Number(e.target.value) })}>{Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>Từ {String(h).padStart(2, "0")}:00</option>)}</Select>
                          <Select aria-label="Kết thúc" disabled={!f.quiet_on} value={String(f.quiet_end)} onChange={(e) => set({ quiet_end: Number(e.target.value) })}>{Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>Đến {String(h).padStart(2, "0")}:00</option>)}</Select>
                        </div>
                        <p className="mt-1 text-xs text-muted">Trong giờ yên lặng, tự động hoá không gửi lệnh (giờ Việt Nam).</p>
                      </div>
                      <Checkbox label="Yêu cầu người duyệt trước khi thực thi" checked={f.autonomy === "recommend" ? true : f.requires_approval} disabled={f.autonomy === "recommend"} onChange={(v) => set({ requires_approval: v })} description={f.autonomy === "recommend" ? "Cấp Đề xuất luôn cần duyệt" : undefined} />
                    </div>
                  </Card>
                  <Card title="Hạn mức chi tiêu (minh hoạ)" subtitle="Ngân sách ngày hiện tại của chiến dịch trong phạm vi so với trần đang nhập" icon={<TrendingUp className="h-5 w-5" />}>
                    {scopeCampaigns.length && nums.daily > 0 ? (
                      <HBarCompare
                        summary={`So sánh ngân sách ngày với trần ${money(String(nums.daily))}/ngày cho ${scopeCampaigns.length} chiến dịch`}
                        format={(v) => money(String(v))}
                        max={Math.max(nums.daily, ...scopeCampaigns.map((c) => Number(c.daily_budget_minor)))}
                        rows={scopeCampaigns.map((c) => ({ label: c.name, values: [{ key: "b", label: "Hiện tại", value: Number(c.daily_budget_minor), color: Number(c.daily_budget_minor) > nums.daily ? "var(--color-danger)" : "var(--color-primary)" }, { key: "c", label: "Trần", value: nums.daily, color: "var(--color-border-strong)" }] }))}
                      />
                    ) : <EmptyState title="Chưa đủ thông tin" description="Chọn tài khoản và nhập trần chi tiêu để xem so sánh." />}
                    <p className="mt-2 text-xs text-muted">Trần do doanh nghiệp cấu hình, không phải quy tắc chung cho mọi nền tảng.</p>
                  </Card>
                </div>
              </div>
              {check ? (
                <Card title="Kết quả kiểm tra xung đột" icon={<Shield className="h-5 w-5" />}>
                  {check.ok ? <Notice tone="success" title="Không có lỗi">Chính sách hợp lệ với capability, phạm vi và quyền của bạn.</Notice> : <Notice tone="danger" title="Cần sửa trước khi lưu">{check.errors.map((e) => e.message).join("; ")}</Notice>}
                  <p className="mt-2 text-sm">Trường thay đổi so với v{check.base_version ?? "?"}: {check.changed_fields.length ? check.changed_fields.map((x) => FIELD_LABEL[x] ?? x).join(", ") : "không có"}</p>
                  {check.rules_affected.length ? <Notice className="mt-2" tone="warning" title={`${check.rules_affected.length} quy tắc sẽ bị chặn nếu duyệt`}>{check.rules_affected.map((r) => `${r.name}: ${r.issues.join(", ")}`).join("; ")}</Notice> : null}
                </Card>
              ) : null}
              <Card title="Các phiên bản chính sách" icon={<BadgeCheck className="h-5 w-5" />}>
                <DataTable columns={cols} rows={data.items} rowKey={(p) => p.id} footer={{ total: data.items.length, source: "automation_policies" }} empty={<EmptyState title="Chưa có chính sách" />} mobileCard={(p) => <div className="space-y-1"><div className="flex items-center justify-between"><b className="text-navy">v{p.policy_version} · {p.name}</b><PolicyStateBadge state={p.state} label={p.state_label} /></div><p className="text-xs text-muted">{p.autonomy_label}</p><div className="flex gap-2"><Button size="sm" onClick={() => runSim(p.id)}>Mô phỏng</Button><Button size="sm" variant="primary" disabledReason={p.can_approve_reason} onClick={() => setApproveId(p.id)}>Phê duyệt</Button></div></div>} />
              </Card>
              <div className="sticky bottom-0 z-10 -mx-1 flex flex-wrap items-center gap-2 rounded-lg border border-border bg-surface p-3 shadow-card">
                <label className="sr-only" htmlFor="pl-base">Bắt đầu từ phiên bản</label>
                <Select id="pl-base" className="w-56" value={u.from} onChange={(e) => { const p = data.items.find((x) => x.id === e.target.value); setU({ from: e.target.value }); setForm(fromPolicy(p, Math.max(...data.items.map((x) => x.policy_version)) + 1)); setSavedId(null); }}>
                  <option value="">Chọn quyền: từ bản đang áp dụng</option>
                  {data.items.map((p) => <option key={p.id} value={p.id}>Từ v{p.policy_version} ({p.state_label})</option>)}
                </Select>
                <Button icon={<Play className="h-4 w-4" />} loading={simulate.pending} disabledReason={savedId ? null : "Lưu thiết lập trước để mô phỏng bản mới (hoặc mô phỏng một phiên bản ở bảng trên)"} onClick={() => savedId && runSim(savedId)}>Mô phỏng</Button>
                <Button icon={<Shield className="h-4 w-4" />} loading={validate.pending} onClick={async () => {
                  const r = await validate.run(f);
                  if (r) setCheck(r);
                  else if (validate.error) toast.push({ tone: "danger", title: "Dữ liệu chưa hợp lệ", detail: Object.values(validate.error.fieldErrors ?? {}).join("; ") || validate.error.message });
                }}>Kiểm tra xung đột</Button>
                <Button icon={<FileText className="h-4 w-4" />} disabledReason={!saved ? "Lưu thiết lập trước khi gửi phê duyệt" : saved.can_approve_reason} onClick={() => saved && setApproveId(saved.id)}>Phê duyệt policy</Button>
                <span className="flex-1" />
                <Button variant="primary" size="lg" icon={<Save className="h-4 w-4" />} loading={save.pending} disabledReason={saveReason} onClick={async () => {
                  const r = await save.run(f);
                  if (r) {
                    setSavedId(r.id);
                    toast.push({ tone: "success", title: `Đã lưu chính sách v${r.policy_version} ở chế độ ${r.state_label.toLowerCase()}`, detail: r.note_vi });
                    state.reload();
                  } else if (save.error) toast.push({ tone: "danger", title: "Chưa lưu được chính sách", detail: save.error.message });
                }}>Lưu thiết lập</Button>
              </div>
            </div>
          );
        }}
      </ApiState>
      <SimModal sim={sim} onClose={() => setSim(null)} />
      <ConfirmDialog
        open={Boolean(approveId)}
        onClose={() => setApproveId(null)}
        tone="warning"
        requireReason
        title={`Phê duyệt chính sách ${d?.items.find((p) => p.id === approveId) ? `v${d.items.find((p) => p.id === approveId)!.policy_version}` : ""}`}
        confirmLabel="Phê duyệt và áp dụng"
        loading={approve.pending}
        description={<p>Bản đang áp dụng sẽ chuyển sang Đã thay thế. Quy tắc đang chạy thật mà chính sách mới không cho phép sẽ bị chặn. Nên chạy mô phỏng trước khi duyệt.</p>}
        onConfirm={async (reason) => {
          const p = d?.items.find((x) => x.id === approveId);
          if (!p) return;
          const r = await approve.run(p.id, p.version, reason);
          if (r) {
            toast.push({ tone: "success", title: `Đã áp dụng chính sách v${r.policy_version}`, detail: r.rules_blocked.length ? `${r.rules_blocked.length} quy tắc bị chặn: ${r.rules_blocked.map((x) => x.name).join(", ")}` : "Không quy tắc nào bị chặn." });
            setApproveId(null);
            state.reload();
          } else if (approve.error) toast.push({ tone: "danger", title: "Chưa phê duyệt được", detail: approve.error.message });
        }}
      />
    </>
  );
}

function SimModal({ sim, onClose }: { sim: { id: string; data: SimResult } | null; onClose: () => void }) {
  if (!sim) return null;
  const s = sim.data;
  return (
    <Modal open onClose={onClose} size="lg" title={`Mô phỏng chính sách v${s.policy_version}${s.compared_with_version ? ` so với v${s.compared_with_version}` : ""}`} footer={<Button onClick={onClose}>Đóng</Button>}>
      <Notice tone="info" title="Không gửi lệnh, không đổi chính sách">{s.note_vi}</Notice>
      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {[{ k: "auto", l: "Tự động", v: s.summary.auto }, { k: "needs_approval", l: "Cần duyệt", v: s.summary.needs_approval }, { k: "blocked", l: "Bị chặn", v: s.summary.blocked }, { k: "changed", l: "Khác bản hiện tại", v: s.summary.changed }].map((x) => (
          <div key={x.k} className="rounded-lg border border-border p-3 text-center"><p className="text-xs text-muted">{x.l}</p><p className="text-2xl font-bold text-navy">{x.v}</p></div>
        ))}
      </div>
      <p className="mt-3 text-sm">Nếu mọi chiến dịch trong phạm vi ({s.budget_exposure.campaigns_in_scope}) cùng tăng một lần ở mức tối đa, ngân sách ngày tăng thêm tối đa <b>{money(s.budget_exposure.max_one_step_increase_per_day_minor)}/ngày</b>.{s.budget_exposure.over_ceiling.length ? ` ${s.budget_exposure.over_ceiling.length} chiến dịch đang vượt trần: ${s.budget_exposure.over_ceiling.map((c) => c.name).join(", ")}.` : ""}</p>
      {s.rules_would_block.length ? <Notice className="mt-2" tone="warning" title="Quy tắc sẽ bị chặn">{s.rules_would_block.map((r) => r.name).join(", ")}</Notice> : null}
      <ul className="mt-3 max-h-80 space-y-2 overflow-y-auto">
        {s.items.map((it) => (
          <li key={`${it.source}-${it.id}`} className="rounded-lg border border-border p-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2"><span className="font-semibold text-navy">{it.title}</span><span className="flex gap-1"><StatusBadge tone={DECISION[it.decision]?.tone ?? "neutral"}>{DECISION[it.decision]?.label ?? it.decision}</StatusBadge>{it.changed ? <StatusBadge tone="info" icon={<Clock3 className="h-3.5 w-3.5" />}>Hiện tại: {DECISION[it.active_decision]?.label ?? it.active_decision}</StatusBadge> : null}</span></div>
            <p className="text-muted">{it.source === "operation" ? "Lệnh đã thực thi" : "Đề xuất"} · {it.kind_label} · {it.target_name ?? ""} · {dateTime(it.created_at)}</p>
            {it.violations.length ? <p className="mt-0.5 text-danger">{it.violations.join("; ")}</p> : null}
          </li>
        ))}
      </ul>
      <p className="mt-2 text-[11px] text-muted">Mỗi quyết định được đánh giá độc lập theo giờ phát sinh; thời gian chờ theo lịch sử thay đổi không được tính trong mô phỏng.</p>
    </Modal>
  );
}
