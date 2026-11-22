"use client";
/**
 * S38 Quyền tự động và giới hạn chi phí (/policies, docs/spec/ui/SEO_38.jpg). Policy theo site với mức tự động,
 * allowlist, đường dẫn, hạn mức URL/ngày, ngân sách AI, người duyệt, quy tắc hai người. Vòng đời đề xuất → duyệt →
 * kích hoạt (revision bất biến, bản cũ superseded); đề xuất agent tự nâng quyền bị đánh dấu và không kích hoạt được.
 * Ngân sách: cap, actual (settle), reserved, forecast + độ tin cậy tách riêng.
 */
import * as React from "react";
import Link from "next/link";
import { Check, Eye, FlaskConical, KeyRound, Lightbulb, Network, Plus, ShieldAlert, SlidersHorizontal, X } from "lucide-react";
import { ApprovalDiff, Button, Card, Checkbox, ConfirmDialog, EmptyState, Field, Input, KeyValue, Modal, Notice, ProgressBar, Select, StateBadge, StatusBadge, Tabs, Textarea, Toggle, useToast, type Tone } from "@taki/design-system";
import { CHANGE_OPERATIONS, ROLES, type Permission } from "@taki/contracts";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { ActionError, Chip, MiniTable, labelOfDate } from "@/components/g6-ui";
import { api, useAction, useApi, useUrlState, qs } from "@/lib/api";
import { dateTime, moneyFull, number, percent } from "@/lib/format";
import { useSession } from "@/lib/session";

interface Change { field: string; from: number | string | string[]; to: number | string | string[] }
interface Policy { id: string; site_id: string; domain: string | null; name: string; autonomy_level: string; level_label: string; allow_operations: string[]; allowed_paths: string[]; blocked_paths: string[]; max_changed_urls_per_day: number; monthly_ai_budget_minor: string | null; currency: string; required_approver_roles: string[]; two_person_rule: boolean; state: string; version: number; proposed_by: string; proposed_by_type: string; proposed_by_name: string; reviewed_by_name: string | null; activated_by_name: string | null; activated_at: string | null; supersedes_id: string | null; updated_at: string; changes: Change[]; violations: string[]; high_risk_ops: string[]; changed_24h: number | null }
interface MatrixRow { key: string; label: string; cells: Record<string, { status: string; detail: string }> }
interface PolicyList { items: Policy[]; matrix: MatrixRow[]; levels: { key: string; label: string }[]; revisions: { id: string; policy_id: string; version: number; note: string | null; author_name: string; created_at: string }[]; roles: { key: string; label: string }[]; sites: { id: string; domain: string }[]; can: { propose: boolean; approve: boolean; view_cost: boolean }; rules: string[] }
interface PolicyDetail extends Policy { base: { id: string; name: string; version: number; state: string } | null; revisions: { id: string; version: number; note: string | null; author_name: string; created_at: string }[]; audit: { id: string; actor_name: string | null; actor_type: string; action: string; summary: string; occurred_at: string }[] }
interface SimResult { label: string; operation: string; url_count: number; paths_preview: string[]; risk: string; allowed: boolean; requires_approval: boolean; blockers: string[]; warnings: string[] }
interface Budgets { month: string; items: { id: string; category: string; currency: string; cap_minor: string | null; actual_minor: string | null; reserved_minor: string | null; available_minor: string | null; forecast_minor: string | null; forecast_confidence: string | null; used_rate: number | null; committed_rate: number | null; forecast_over_cap: boolean | null; blocks_new_jobs: boolean }[]; totals: Record<string, { cap_minor: string; actual_minor: string; reserved_minor: string; forecast_minor: string }>; reservations: { id: string; category: string; purpose: string; estimated_minor: string; reserved_minor: string; actual_minor: string | null; state: string; release_reason: string | null; created_at: string }[]; usage: { id: string; category: string; units: string; unit: string; cost_minor: string; currency: string; source: string; occurred_at: string }[]; cost_hidden: boolean; definition: string }

const LEVEL_ICON: Record<string, React.ReactNode> = { observe: <Eye className="h-5 w-5" />, suggest: <Lightbulb className="h-5 w-5" />, draft: <SlidersHorizontal className="h-5 w-5" />, reviewed_publish: <Check className="h-5 w-5" />, bounded_auto: <Network className="h-5 w-5" /> };
const LEVEL_DESC: Record<string, string> = { observe: "Chỉ đọc dữ liệu, phân tích và báo cáo.", suggest: "Tạo đề xuất, không tự thay đổi.", draft: "Soạn bản nháp; không xuất bản.", reviewed_publish: "Xuất bản sau khi người có quyền duyệt.", bounded_auto: "Tự động trong hạn mức cho thao tác rủi ro thấp." };
const STATE_LABEL: Record<string, string> = { draft: "Nháp chờ duyệt", pending_activation: "Đã duyệt, chờ kích hoạt", active: "Đang hiệu lực", revoked: "Đã thu hồi", superseded: "Bị thay thế" };
const STATE_TONE: Record<string, Tone> = { draft: "neutral", pending_activation: "warning", active: "success", revoked: "danger", superseded: "neutral" };
const CELL: Record<string, { label: string; tone: Tone }> = { allowed: { label: "Cho phép", tone: "success" }, approval: { label: "Cần duyệt", tone: "warning" }, auto: { label: "Tự động có giới hạn", tone: "info" }, blocked: { label: "Không", tone: "danger" } };
const FIELD_LABEL: Record<string, string> = { autonomy_level: "Mức tự động", allow_operations: "Thao tác được phép", allowed_paths: "Đường dẫn được phép", blocked_paths: "Đường dẫn bị chặn", max_changed_urls_per_day: "URL thay đổi tối đa/ngày", monthly_ai_budget_minor: "Ngân sách AI tháng", required_approver_roles: "Vai trò người duyệt", two_person_rule: "Quy tắc hai người" };
const CAT_LABEL: Record<string, string> = { llm: "LLM", serp: "SERP", keyword: "Keyword", crawl: "Crawl", render: "Render", ai_visibility: "Mẫu AI", storage: "Lưu trữ", backlink: "Backlink" };
const KEY_PERMS: Permission[] = ["policy.propose", "policy.approve", "publish.request", "publish.approve", "publish.execute", "agent.run", "automation.freeze", "automation.unfreeze", "cost.read", "audit.read"];

function fmtVal(field: string, v: number | string | string[], cur: string) {
  if (Array.isArray(v)) return v.join(", ") || "Trống";
  if (field === "monthly_ai_budget_minor") return typeof v === "number" ? moneyFull(String(v), cur) : String(v);
  if (field === "two_person_rule") return v === "true" ? "Bật" : "Tắt";
  return String(v);
}

export default function PoliciesPage() {
  const { session } = useSession();
  const toast = useToast();
  const [url, setUrl] = useUrlState({ tab: "policy", id: "", site: "" });
  const state = useApi<PolicyList>(`/policies${qs({ site_id: url.site || null })}`);
  const sel = url.id || state.data?.items.find((p) => p.state === "draft" || p.state === "pending_activation")?.id || state.data?.items[0]?.id || null;
  const detail = useApi<PolicyDetail>(sel ? `/policies/${sel}` : null);
  const budgets = useApi<Budgets>(url.tab === "budget" || url.tab === "policy" ? "/budgets" : null);
  const [sim, setSim] = React.useState<{ id: string; data: { results: SimResult[]; note: string; changed_24h: number; frozen: { frozen: boolean; reason: string | null } } } | null>(null);
  const [confirm, setConfirm] = React.useState<null | "approve" | "activate" | "revoke">(null);
  const [propose, setPropose] = React.useState<Policy | null | "new">(null);
  const me = session?.user.id;
  const simAct = useAction(async (_key: string, id: string) => api.post<{ results: SimResult[]; note: string; changed_24h: number; frozen: { frozen: boolean; reason: string | null } }>(`/policies/${id}/simulate`, {}));
  const decideAct = useAction(async (key: string, action: string, p: PolicyDetail, text: string) => api.post<{ state: string }>(`/policies/${p.id}/${action}`, { expected_version: p.version, ...(action === "revoke" ? { reason: text } : text ? { comment: text } : {}) }, key));
  const reload = () => { state.reload(); detail.reload(); };

  return (
    <div className="space-y-5">
      <PageHeader title="Quyền tự động và giới hạn chi phí" subtitle="Thiết lập quyền, giới hạn thay đổi, API và chi phí AI theo vai trò." actions={<Button variant="primary" icon={<Plus className="h-4 w-4" />} disabledReason={state.data && !state.data.can.propose ? "Cần quyền đề xuất policy (policy.propose)" : null} onClick={() => setPropose("new")}>Đề xuất policy</Button>} />
      <Tabs value={url.tab as "policy"} onChange={(v) => setUrl({ tab: v === "policy" ? null : v })} tabs={[{ key: "policy", label: "Policy" }, { key: "roles", label: "Vai trò" }, { key: "budget", label: "Ngân sách và chi phí" }, { key: "keys", label: "Khoá API" }, { key: "audit", label: "Nhật ký" }]} />
      <MetaBar meta={state.meta} onRefresh={reload} />
      <ApiState state={state}>
        {(d) => {
          const active = d.items.find((p) => p.state === "active" && (!url.site || p.site_id === url.site));
          if (url.tab === "roles") return <RolesTab />;
          if (url.tab === "budget") return <BudgetTab state={budgets} />;
          if (url.tab === "keys") return <Card title="Khoá API"><EmptyState icon={<KeyRound className="h-8 w-8" />} title="Quản lý khoá API chưa hỗ trợ trong bản này" description="Credential CMS và nguồn dữ liệu nằm trong vault theo kết nối; không hiển thị hay tải xuống tại đây. Quản lý kết nối ở màn Kết nối và dữ liệu." action={<Link href="/connections" className="text-sm font-semibold text-primary">Mở Kết nối và dữ liệu</Link>} /></Card>;
          if (url.tab === "audit") return (
            <Card title="Lịch sử revision policy" subtitle="Revision bất biến, tạo khi kích hoạt" actions={<Link href="/operations?tab=audit&object_type=automation_policy" className="text-sm font-semibold text-primary">Nhật ký audit đầy đủ</Link>}>
              <MiniTable caption="Revision policy" rowKey={(r) => r.id} rows={d.revisions} columns={[
                { key: "p", header: "Policy", cell: (r) => <button type="button" className="font-semibold text-primary hover:underline" onClick={() => setUrl({ tab: null, id: r.policy_id })}>{r.policy_id}</button> },
                { key: "v", header: "Phiên bản", cell: (r) => `v${r.version}` },
                { key: "n", header: "Ghi chú", cell: (r) => r.note ?? "" },
                { key: "a", header: "Người kích hoạt", cell: (r) => r.author_name },
                { key: "t", header: "Thời điểm", cell: (r) => dateTime(r.created_at) }
              ]} />
            </Card>
          );
          return (
            <>
              <Card title="Mức quyền tự động" subtitle={active ? `Đang hiệu lực: ${active.name} (${active.domain})` : "Chưa có policy hiệu lực cho phạm vi đang lọc: mọi lệnh ghi tự động bị chặn"}>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5">
                  {d.levels.map((l) => (
                    <div key={l.key} className={`rounded-lg border p-4 ${active?.autonomy_level === l.key ? "border-primary bg-primary-soft/50" : "border-border"}`}>
                      <span className="flex h-9 w-9 items-center justify-center rounded-md bg-primary-soft text-primary">{LEVEL_ICON[l.key]}</span>
                      <p className="mt-2 font-semibold text-navy">{l.label}</p>
                      <p className="mt-1 text-xs text-muted">{LEVEL_DESC[l.key]}</p>
                      {active?.autonomy_level === l.key ? <Chip tone="success">Đang áp dụng</Chip> : null}
                    </div>
                  ))}
                </div>
              </Card>

              <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
                <Card title="Policy theo website" className="xl:col-span-2" actions={
                  <><label htmlFor="p-site" className="sr-only">Lọc website</label><Select id="p-site" className="h-9 w-56" value={url.site} onChange={(e) => setUrl({ site: e.target.value || null, id: null })}><option value="">Mọi website của dự án</option>{d.sites.map((s) => <option key={s.id} value={s.id}>{s.domain}</option>)}</Select></>
                }>
                  <MiniTable caption="Danh sách policy" rowKey={(p) => p.id} rows={d.items} onRowClick={(p) => { setUrl({ id: p.id }); setSim(null); }} columns={[
                    { key: "n", header: "Policy", cell: (p) => <span><span className={`font-semibold ${sel === p.id ? "text-primary" : "text-navy"}`}>{p.name}</span><span className="block text-xs text-muted">{p.domain} · v{p.version}</span></span> },
                    { key: "l", header: "Mức", cell: (p) => p.level_label },
                    { key: "s", header: "Trạng thái", cell: (p) => <StatusBadge tone={STATE_TONE[p.state] ?? "neutral"}>{STATE_LABEL[p.state] ?? p.state}</StatusBadge> },
                    { key: "b", header: "Đề xuất bởi", cell: (p) => <span className="text-xs">{p.proposed_by_name}</span> },
                    { key: "v", header: "Kiểm tra", cell: (p) => (p.violations.length ? <Chip tone="danger">{p.violations.length} vi phạm tự nâng quyền</Chip> : p.high_risk_ops.length ? <Chip tone="warning">Có thao tác rủi ro cao</Chip> : <Chip tone="success">Đạt</Chip>) }
                  ]} />
                </Card>
                <Card title="Ngân sách và giới hạn vận hành" subtitle={active ? active.domain ?? undefined : undefined}>
                  {active ? (
                    <div className="space-y-4">
                      <div>
                        <p className="text-sm text-muted">Ngân sách AI hằng tháng (policy)</p>
                        <p className="text-2xl font-bold text-navy">{active.monthly_ai_budget_minor ? moneyFull(active.monthly_ai_budget_minor, active.currency) : "Ẩn"}</p>
                        {budgets.data && !budgets.data.cost_hidden ? (() => { const llm = budgets.data.items.find((b) => b.category === "llm"); return llm ? <><ProgressBar value={llm.used_rate} label="Đã dùng ngân sách LLM" /><p className="mt-1 text-xs text-muted">Đã settle {moneyFull(llm.actual_minor)} ({percent(llm.used_rate)}) · giữ chỗ {moneyFull(llm.reserved_minor)} (tách riêng)</p></> : null; })() : null}
                      </div>
                      <div>
                        <p className="text-sm text-muted">Giới hạn URL thay đổi mỗi ngày</p>
                        <p className="text-2xl font-bold text-navy">Tối đa {number(active.max_changed_urls_per_day)} URL</p>
                        <ProgressBar value={active.changed_24h ?? 0} max={Math.max(1, active.max_changed_urls_per_day)} label="URL đã thay đổi 24 giờ qua" tone={(active.changed_24h ?? 0) >= active.max_changed_urls_per_day ? "danger" : "info"} />
                        <p className="mt-1 text-xs text-muted">Đã dùng 24 giờ qua: {active.changed_24h ?? 0}/{active.max_changed_urls_per_day}</p>
                      </div>
                    </div>
                  ) : <EmptyState title="Chưa có policy hiệu lực" />}
                </Card>
              </div>

              {!sel ? <Card><EmptyState title="Chưa có policy cho phạm vi này" description="Đề xuất policy đầu tiên; khi chưa có policy hiệu lực, mọi lệnh ghi tự động bị chặn." /></Card> : null}
              {sel ? <ApiState state={detail}>
                {(p) => {
                  const mine = p.proposed_by === me;
                  const approveWhy = !d.can.approve ? "Cần quyền duyệt policy (policy.approve)" : mine ? "Người đề xuất không tự duyệt" : p.violations.length ? "Vi phạm tự nâng quyền: không thể duyệt" : p.state !== "draft" ? "Chỉ duyệt policy ở trạng thái nháp" : null;
                  const activateWhy = !d.can.approve ? "Cần quyền duyệt policy (policy.approve)" : mine ? "Người đề xuất không tự kích hoạt" : p.violations.length ? "Vi phạm tự nâng quyền: không thể kích hoạt" : p.state !== "pending_activation" ? (p.state === "draft" ? "Cần duyệt trước khi kích hoạt" : "Policy không chờ kích hoạt") : null;
                  const revokeWhy = !d.can.approve ? "Cần quyền duyệt policy (policy.approve)" : !["draft", "pending_activation", "active"].includes(p.state) ? "Policy đã kết thúc vòng đời" : null;
                  return (
                    <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
                      <Card title={p.name} subtitle={`${p.domain ?? p.site_id} · v${p.version} · cập nhật ${dateTime(p.updated_at)}`} className="xl:col-span-2" actions={<StatusBadge tone={STATE_TONE[p.state] ?? "neutral"}>{STATE_LABEL[p.state] ?? p.state}</StatusBadge>}>
                        {p.violations.length ? (
                          <Notice tone="danger" title="Đề xuất của agent vi phạm tự nâng quyền">
                            <ul className="mt-1 space-y-0.5">{p.violations.map((v) => <li key={v}>• {v}</li>)}</ul>
                            <p className="mt-1">Không thể duyệt hoặc kích hoạt. Mọi lần thử bị từ chối và ghi audit.</p>
                          </Notice>
                        ) : null}
                        <div className="mt-3 grid grid-cols-1 gap-x-8 md:grid-cols-2">
                          <KeyValue items={[
                            { label: "Mức tự động", value: p.level_label },
                            { label: "URL thay đổi tối đa/ngày", value: number(p.max_changed_urls_per_day) },
                            { label: "Ngân sách AI tháng", value: p.monthly_ai_budget_minor ? moneyFull(p.monthly_ai_budget_minor, p.currency) : "Ẩn" },
                            { label: "Vai trò duyệt", value: p.required_approver_roles.map((r) => d.roles.find((x) => x.key === r)?.label ?? r).join(", ") },
                            { label: "Quy tắc hai người", value: p.two_person_rule ? "Bật" : "Tắt" }
                          ]} />
                          <KeyValue items={[
                            { label: "Đề xuất", value: p.proposed_by_name },
                            { label: "Duyệt", value: p.reviewed_by_name ?? "Chưa" },
                            { label: "Kích hoạt", value: p.activated_by_name ? `${p.activated_by_name} · ${dateTime(p.activated_at)}` : "Chưa" },
                            { label: "Thay thế", value: p.base ? `${p.base.name} v${p.base.version}` : "Không" }
                          ]} />
                        </div>
                        <div className="mt-3 space-y-2 text-sm">
                          <p><span className="font-semibold text-navy">Thao tác được phép: </span>{p.allow_operations.map((o) => <Chip key={o} tone={p.high_risk_ops.includes(o) ? "warning" : "info"}>{o}</Chip>)}</p>
                          <p><span className="font-semibold text-navy">Đường dẫn được phép: </span>{p.allowed_paths.length ? p.allowed_paths.join(", ") : "Mọi đường dẫn (trừ bị chặn)"}</p>
                          <p><span className="font-semibold text-navy">Đường dẫn bị chặn: </span>{p.blocked_paths.join(", ") || "Không"}</p>
                        </div>
                        {p.changes.length ? (
                          <section className="mt-4">
                            <h3 className="mb-2 text-sm font-semibold text-navy">Khác biệt so với {p.base ? `${p.base.name} v${p.base.version}` : "bản trước"}</h3>
                            <div className="space-y-3">{p.changes.map((c) => <div key={c.field}><p className="mb-1 text-xs font-semibold text-muted">{FIELD_LABEL[c.field] ?? c.field}</p><ApprovalDiff before={fmtVal(c.field, c.from, p.currency)} after={fmtVal(c.field, c.to, p.currency)} deltaTone={p.violations.length ? "danger" : "info"} /></div>)}</div>
                          </section>
                        ) : null}
                        <div className="mt-4 flex flex-wrap gap-2">
                          <Button icon={<FlaskConical className="h-4 w-4" />} loading={simAct.pending} onClick={async () => { const r = await simAct.run(p.id); if (r) setSim({ id: p.id, data: r.data }); }}>Mô phỏng policy</Button>
                          <Button variant="secondary" icon={<Check className="h-4 w-4" />} disabledReason={approveWhy} onClick={() => setConfirm("approve")}>Duyệt</Button>
                          <Button variant="primary" disabledReason={activateWhy} onClick={() => setConfirm("activate")}>Kích hoạt</Button>
                          <Button variant="danger" icon={<X className="h-4 w-4" />} disabledReason={revokeWhy} onClick={() => setConfirm("revoke")}>Thu hồi</Button>
                          <Button variant="ghost" disabledReason={d.can.propose ? null : "Cần quyền đề xuất policy"} onClick={() => setPropose(p)}>Đề xuất bản mới từ policy này</Button>
                        </div>
                        <ActionError error={decideAct.error ?? simAct.error} />
                      </Card>
                      <Card title="Lịch sử và audit" subtitle="Revision bất biến; mọi quyết định có audit">
                        <ul className="space-y-2 text-sm">
                          {p.revisions.map((r) => <li key={r.id} className="rounded-md border border-border px-3 py-2"><span className="font-semibold text-navy">Revision v{r.version}</span> · {r.author_name} · {dateTime(r.created_at)}{r.note ? <span className="block text-xs text-muted">{r.note}</span> : null}</li>)}
                          {p.audit.map((a) => <li key={a.id} className="text-xs"><span className="font-semibold text-navy">{a.action}</span> · {a.actor_name ?? a.actor_type} · {dateTime(a.occurred_at)}<span className="block text-muted">{a.summary}</span></li>)}
                          {!p.revisions.length && !p.audit.length ? <li className="text-xs text-muted">Chưa có revision hay audit</li> : null}
                        </ul>
                      </Card>
                    </div>
                  );
                }}
              </ApiState> : null}

              {sim ? (
                <Card title="Kết quả mô phỏng" subtitle={`${sim.data.note} · URL đã đổi 24 giờ: ${sim.data.changed_24h}${sim.data.frozen.frozen ? ` · đang dừng tự động hoá: ${sim.data.frozen.reason}` : ""}`} actions={<Button size="sm" variant="ghost" onClick={() => setSim(null)}>Đóng</Button>}>
                  <MiniTable caption="Kết quả mô phỏng policy" rowKey={(r) => r.label} rows={sim.data.results} columns={[
                    { key: "l", header: "Thao tác mẫu", cell: (r) => <span><span className="font-medium text-navy">{r.label}</span><span className="block text-xs text-muted">{r.operation} · {r.url_count} URL · {r.paths_preview.join(", ")}</span></span> },
                    { key: "r", header: "Rủi ro", cell: (r) => <Chip tone={r.risk === "critical" || r.risk === "high" ? "danger" : r.risk === "medium" ? "warning" : "success"}>{r.risk}</Chip> },
                    { key: "a", header: "Kết quả", cell: (r) => (r.allowed ? (r.requires_approval ? <Chip tone="warning">Cho phép, cần duyệt</Chip> : <Chip tone="success">Tự động trong hạn mức</Chip>) : <Chip tone="danger">Bị chặn</Chip>) },
                    { key: "b", header: "Lý do", cell: (r) => <span className="text-xs">{[...r.blockers, ...r.warnings].join("; ") || "Không"}</span> }
                  ]} footer="Mô phỏng dùng policy engine thật trên dữ liệu lịch sử; không phát lệnh nào." />
                </Card>
              ) : null}

              <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
                <Card title="Ma trận quyền theo tác vụ" subtitle="Tính bằng policy engine cho từng mức tự động" className="xl:col-span-2">
                  <MiniTable caption="Ma trận quyền theo mức tự động" rowKey={(r) => r.key} rows={d.matrix} dense columns={[
                    { key: "l", header: "Tác vụ", cell: (r) => <span className="font-medium text-navy">{r.label}</span> },
                    ...d.levels.map((l) => ({ key: l.key, header: l.label, cell: (r: MatrixRow) => { const c = r.cells[l.key]; return <Chip tone={CELL[c.status]?.tone ?? "neutral"} title={c.detail}>{CELL[c.status]?.label ?? c.status}</Chip>; } }))
                  ]} />
                </Card>
                <Card title="Quy tắc quan trọng">
                  <Notice tone="danger" title="Thay đổi canonical/robots/redirect luôn qua quy trình rủi ro cao" />
                  <ul className="mt-3 space-y-1.5 text-sm">{d.rules.map((r) => <li key={r} className="flex gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden />{r}</li>)}</ul>
                  <ol className="mt-4 space-y-1 text-xs text-muted">
                    {["Đề xuất thay đổi (người hoặc agent)", "Đánh giá rủi ro tự động + mô phỏng", "Duyệt bởi người khác người đề xuất", "Kích hoạt: revision bất biến, bản cũ bị thay thế", "Ghi audit, theo dõi và có thể thu hồi"].map((s, i) => <li key={s}>{i + 1}. {s}</li>)}
                  </ol>
                </Card>
              </div>

              {detail.data ? (
                <ConfirmDialog
                  open={Boolean(confirm)}
                  onClose={() => setConfirm(null)}
                  title={confirm === "approve" ? "Duyệt policy" : confirm === "activate" ? "Kích hoạt policy" : "Thu hồi policy"}
                  tone={confirm === "revoke" ? "danger" : confirm === "activate" ? "warning" : "primary"}
                  requireReason={confirm === "revoke"}
                  loading={decideAct.pending}
                  confirmLabel={confirm === "approve" ? "Duyệt" : confirm === "activate" ? "Kích hoạt" : "Thu hồi"}
                  description={
                    <div className="space-y-2">
                      <p><strong>{detail.data.name}</strong> · {detail.data.domain} · v{detail.data.version}</p>
                      <p>Thay đổi: {detail.data.changes.length ? detail.data.changes.map((c) => `${FIELD_LABEL[c.field] ?? c.field}: ${fmtVal(c.field, c.from, detail.data!.currency)} → ${fmtVal(c.field, c.to, detail.data!.currency)}`).join("; ") : "policy mới"}</p>
                      <p className="text-muted">{confirm === "activate" ? "Hệ quả: policy đang hiệu lực của site chuyển sang bị thay thế; tạo revision bất biến; lệnh tự động sau đó theo policy mới." : confirm === "revoke" ? (detail.data.state === "active" ? "Hệ quả: site không còn policy hiệu lực, mọi lệnh ghi tự động bị chặn cho tới khi kích hoạt policy khác." : "Đề xuất bị đóng, không thể kích hoạt.") : "Hệ quả: policy chuyển sang chờ kích hoạt; chưa có hiệu lực."}</p>
                    </div>
                  }
                  onConfirm={async (reason) => { if (!confirm || !detail.data) return; const r = await decideAct.run(confirm, detail.data, reason); if (r) { toast.push({ tone: "success", title: `Policy: ${STATE_LABEL[r.data.state] ?? r.data.state}` }); setConfirm(null); reload(); } }}
                />
              ) : null}
            </>
          );
        }}
      </ApiState>
      {state.data && propose ? <ProposeModal list={state.data} from={propose === "new" ? state.data.items.find((p) => p.state === "active") ?? null : propose} onClose={() => setPropose(null)} onDone={(id) => { setPropose(null); setUrl({ id, tab: null }); state.reload(); }} /> : null}
    </div>
  );
}

function RolesTab() {
  return (
    <Card title="Vai trò và quyền liên quan tự động hoá" subtitle="Quyền kiểm tra ở server; giao diện chỉ khoá nút">
      <MiniTable caption="Vai trò và quyền" rowKey={(r) => r.key} rows={Object.entries(ROLES).map(([key, v]) => ({ key, ...v }))} dense columns={[
        { key: "r", header: "Vai trò", cell: (r) => <span><span className="font-semibold text-navy">{r.label}</span><span className="block max-w-xs text-xs text-muted">{r.description}</span></span> },
        ...KEY_PERMS.map((perm) => ({ key: perm, header: <span className="font-mono text-[11px]">{perm}</span>, align: "center" as const, cell: (r: { perms: Permission[] }) => (r.perms.includes(perm) ? <Check className="mx-auto h-4 w-4 text-success" aria-label="Có" /> : <X className="mx-auto h-4 w-4 text-muted" aria-label="Không" />) }))
      ]} footer="AI service identity không có quyền duyệt hay kích hoạt policy; agent chỉ đề xuất." />
    </Card>
  );
}

function BudgetTab({ state }: { state: ReturnType<typeof useApi<Budgets>> }) {
  return (
    <ApiState state={state}>
      {(b) => (
        <div className="space-y-5">
          {b.cost_hidden ? <Notice tone="info" title="Số tiền được ẩn">Vai trò của bạn không có quyền xem chi phí; chỉ thấy trạng thái chặn job.</Notice> : null}
          <Notice tone="info">{b.definition}</Notice>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {b.items.map((x) => (
              <Card key={x.id} title={`Ngân sách ${CAT_LABEL[x.category] ?? x.category}`} subtitle={`Tháng ${b.month} · ${x.currency}`} actions={x.blocks_new_jobs ? <Chip tone="danger">Chặn job mới</Chip> : x.forecast_over_cap ? <Chip tone="warning">Dự báo vượt</Chip> : null}>
                <ProgressBar value={x.used_rate} label={`Đã dùng ngân sách ${x.category}`} tone={(x.committed_rate ?? 0) >= 0.95 ? "danger" : (x.committed_rate ?? 0) >= 0.8 ? "warning" : "info"} />
                <KeyValue className="mt-2" items={[
                  { label: "Hạn mức (cap)", value: moneyFull(x.cap_minor, x.currency) },
                  { label: "Thực chi (đã settle)", value: `${moneyFull(x.actual_minor, x.currency)} (${percent(x.used_rate)})` },
                  { label: "Đang giữ chỗ (reserved)", value: moneyFull(x.reserved_minor, x.currency) },
                  { label: "Khả dụng", value: moneyFull(x.available_minor, x.currency) },
                  { label: `Dự báo (độ tin cậy ${x.forecast_confidence ?? "chưa rõ"})`, value: moneyFull(x.forecast_minor, x.currency) }
                ]} />
              </Card>
            ))}
          </div>
          {!b.cost_hidden ? (
            <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
              <Card title="Giữ chỗ ngân sách" subtitle="Estimate → reserve → settle → release phần dư">
                <MiniTable caption="Giữ chỗ" rowKey={(r) => r.id} rows={b.reservations} dense columns={[
                  { key: "p", header: "Mục đích", cell: (r) => <span><span className="text-navy">{r.purpose}</span><span className="block text-xs text-muted">{CAT_LABEL[r.category] ?? r.category} · {dateTime(r.created_at)}</span></span> },
                  { key: "s", header: "Trạng thái", cell: (r) => <StateBadge state={r.state === "reserved" ? "pending" : r.state === "settled" ? "succeeded" : "cancelled"} label={r.state === "reserved" ? "Đang giữ" : r.state === "settled" ? "Đã settle" : "Đã nhả"} /> },
                  { key: "r", header: "Giữ chỗ", align: "right", cell: (r) => moneyFull(r.reserved_minor) },
                  { key: "a", header: "Thực tế", align: "right", cell: (r) => (r.actual_minor ? moneyFull(r.actual_minor) : "Chưa có") },
                  { key: "n", header: "Ghi chú", cell: (r) => <span className="text-xs text-muted">{r.release_reason ?? ""}</span> }
                ]} />
              </Card>
              <Card title="Sự kiện sử dụng" subtitle="Usage đã ghi nhận theo job">
                <MiniTable caption="Usage" rowKey={(r) => r.id} rows={b.usage} dense empty="Chưa có usage trong tháng" columns={[
                  { key: "c", header: "Hạng mục", cell: (r) => CAT_LABEL[r.category] ?? r.category },
                  { key: "u", header: "Lượng", align: "right", cell: (r) => `${number(Number(r.units))} ${r.unit}` },
                  { key: "m", header: "Chi phí", align: "right", cell: (r) => moneyFull(r.cost_minor, r.currency) },
                  { key: "s", header: "Nguồn", cell: (r) => <span className="text-xs">{r.source}</span> },
                  { key: "t", header: "Thời điểm", cell: (r) => dateTime(r.occurred_at) }
                ]} />
              </Card>
            </div>
          ) : null}
          <p className="text-xs text-muted">Tháng {labelOfDate(`${b.month}-01`).slice(3)} · không tự nâng hạn mức; đổi ngân sách cần đề xuất policy mới và duyệt.</p>
        </div>
      )}
    </ApiState>
  );
}

function linesOf(s: string) {
  return s.split(/\n+/).map((x) => x.trim()).filter(Boolean);
}

function ProposeModal({ list, from, onClose, onDone }: { list: PolicyList; from: Policy | null; onClose: () => void; onDone: (id: string) => void }) {
  const toast = useToast();
  const [f, setF] = React.useState(() => ({
    site_id: from?.site_id ?? list.sites[0]?.id ?? "",
    name: from ? `${from.name} (bản đề xuất)` : "",
    autonomy_level: from?.autonomy_level ?? "suggest",
    allow_operations: from?.allow_operations ?? [],
    allowed_paths: (from?.allowed_paths ?? []).join("\n"),
    blocked_paths: (from?.blocked_paths ?? ["/wp-admin*"]).join("\n"),
    max_changed_urls_per_day: String(from?.max_changed_urls_per_day ?? 10),
    monthly_ai_budget_minor: from?.monthly_ai_budget_minor ?? "5000000",
    required_approver_roles: from?.required_approver_roles ?? ["seo_lead", "owner"],
    two_person_rule: from?.two_person_rule ?? true,
    note: ""
  }));
  const active = list.items.find((p) => p.state === "active" && p.site_id === f.site_id) ?? null;
  const act = useAction(async (key: string) => api.post<{ id: string; violations: string[] }>("/policies", {
    site_id: f.site_id, name: f.name, autonomy_level: f.autonomy_level, allow_operations: f.allow_operations, allowed_paths: linesOf(f.allowed_paths), blocked_paths: linesOf(f.blocked_paths),
    max_changed_urls_per_day: Number(f.max_changed_urls_per_day), monthly_ai_budget_minor: Number(f.monthly_ai_budget_minor), currency: "VND", required_approver_roles: f.required_approver_roles,
    two_person_rule: f.two_person_rule, expected_version: active?.version ?? 0, ...(f.note.trim() ? { note: f.note.trim() } : {})
  }, key), { silent: true });
  const fe = act.error?.fieldErrors ?? {};
  const invalid = f.name.trim().length < 3 ? "Tên tối thiểu 3 ký tự" : !f.required_approver_roles.length ? "Chọn ít nhất một vai trò duyệt" : !/^\d+$/.test(f.max_changed_urls_per_day) || !/^\d+$/.test(f.monthly_ai_budget_minor) ? "Hạn mức và ngân sách là số nguyên không âm" : null;
  return (
    <Modal open onClose={onClose} title="Đề xuất policy" size="lg" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={invalid} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: "Đã tạo đề xuất policy", detail: "Cần người khác duyệt rồi mới kích hoạt" }); onDone(r.data.id); } }}>Gửi đề xuất</Button></>}>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Field label="Website" required htmlFor="pp-s" hint={active ? `Sẽ thay ${active.name} v${active.version} khi kích hoạt` : "Chưa có policy hiệu lực"}><Select id="pp-s" value={f.site_id} onChange={(e) => setF({ ...f, site_id: e.target.value })}>{list.sites.map((s) => <option key={s.id} value={s.id}>{s.domain}</option>)}</Select></Field>
        <Field label="Tên policy" required htmlFor="pp-n" error={fe.name}><Input id="pp-n" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Mức tự động" required htmlFor="pp-l"><Select id="pp-l" value={f.autonomy_level} onChange={(e) => setF({ ...f, autonomy_level: e.target.value })}>{list.levels.map((l) => <option key={l.key} value={l.key}>{l.label}</option>)}</Select></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="URL tối đa/ngày" required htmlFor="pp-m" error={fe.max_changed_urls_per_day}><Input id="pp-m" type="number" min={0} value={f.max_changed_urls_per_day} onChange={(e) => setF({ ...f, max_changed_urls_per_day: e.target.value })} /></Field>
          <Field label="Ngân sách AI/tháng (VND)" required htmlFor="pp-b" error={fe.monthly_ai_budget_minor}><Input id="pp-b" type="number" min={0} value={f.monthly_ai_budget_minor} onChange={(e) => setF({ ...f, monthly_ai_budget_minor: e.target.value })} /></Field>
        </div>
        <fieldset className="md:col-span-2"><legend className="mb-1 text-sm font-semibold text-navy">Thao tác được phép</legend><div className="flex flex-wrap gap-4">{CHANGE_OPERATIONS.map((o) => <Checkbox key={o} label={o} description={["redirect.patch", "canonical.patch", "robots.patch"].includes(o) ? "Rủi ro cao: luôn cần duyệt" : undefined} checked={f.allow_operations.includes(o)} onChange={(c) => setF({ ...f, allow_operations: c ? [...f.allow_operations, o] : f.allow_operations.filter((x) => x !== o) })} />)}</div></fieldset>
        <Field label="Đường dẫn được phép (mỗi dòng, * ở cuối = tiền tố)" htmlFor="pp-a"><Textarea id="pp-a" rows={3} value={f.allowed_paths} onChange={(e) => setF({ ...f, allowed_paths: e.target.value })} /></Field>
        <Field label="Đường dẫn bị chặn" htmlFor="pp-x"><Textarea id="pp-x" rows={3} value={f.blocked_paths} onChange={(e) => setF({ ...f, blocked_paths: e.target.value })} /></Field>
        <fieldset className="md:col-span-2"><legend className="mb-1 text-sm font-semibold text-navy">Vai trò người duyệt</legend><div className="flex flex-wrap gap-4">{list.roles.map((r) => <Checkbox key={r.key} label={r.label} checked={f.required_approver_roles.includes(r.key)} onChange={(c) => setF({ ...f, required_approver_roles: c ? [...f.required_approver_roles, r.key] : f.required_approver_roles.filter((x) => x !== r.key) })} />)}</div></fieldset>
        <div className="flex items-center gap-3"><Toggle checked={f.two_person_rule} onChange={(v) => setF({ ...f, two_person_rule: v })} label="Quy tắc hai người" /><span className="text-sm text-navy">Quy tắc hai người cho thao tác rủi ro cao</span></div>
        <Field label="Ghi chú" htmlFor="pp-note"><Input id="pp-note" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
      </div>
      <div className="mt-3 space-y-2">
        <Notice tone="info">Đề xuất tạo bản nháp; người khác người đề xuất mới duyệt được. Kích hoạt tạo revision bất biến và thay bản đang hiệu lực. <ShieldAlert className="inline h-4 w-4" aria-hidden /> Agent không gọi được bước duyệt/kích hoạt.</Notice>
        <ActionError error={act.error} />
      </div>
    </Modal>
  );
}
