"use client";
/**
 * S02 Cơ cấu tổ chức và định biên: sơ đồ theo hiệu lực, định biên vị trí (số vị trí, headcount, FTE tách riêng),
 * mô phỏng điều chuyển (quản lý, người duyệt, cost center, quyền), đề xuất và duyệt phiên bản tách quyền.
 * Không hiển thị lương. Cây đổi trong lúc xem → 409, yêu cầu mô phỏng lại.
 */
import * as React from "react";
import { ArrowLeftRight, ArrowRight, Building2, Check, History, Info, Layers, Network, Plus, Users } from "lucide-react";
import { AuditTimeline, Button, Card, DataTable, Drawer, EmptyState, Field, HBarCompare, Input, KeyValue, Notice, SegmentedControl, Select, StatusBadge, Tabs, Textarea, useToast, type Column } from "@taki/design-system";
import { api, useAction, useApi, useUrlState, qs } from "@/lib/api";
import { useSession } from "@/lib/session";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { ApprovalDialog } from "@/components/common";
import { EmployeeSelect, FormError, G1Badge, RuleNote, Steps, d, positionsFor, useFieldErrors, useReference } from "./g1-shared";

interface OrgUnit { id: string; code: string; kind: string; status: string; name: string; parent_id: string | null; cost_center: string | null; head_employment_id: string | null; head_name: string | null; head_code: string | null; valid_from: string; headcount: number; headcount_total: number; fte: string; fte_total: string; positions_budget_total: number; fte_budget_total: string; budget_note: string | null }
interface OrgPosition { id: string; code: string; title: string; unit_id: string; unit_name: string | null; job_family: string; grade: string | null; headcount_budget: number; fte_budget: string; headcount_actual: number; fte_actual: string; variance: number; partial: boolean }
interface OrgData { as_of: string; org_version: { version_no: number; effective_from: string | null }; pending_changes: number; units: OrgUnit[]; positions: OrgPosition[]; totals: { headcount: number; fte: string; positions_budget: number; fte_budget: string }; versions: { version_no: number; effective_from: string; approved_by_name: string | null; approved_at: string | null; change_title: string | null }[]; scope_partial: boolean }
interface Impact {
  employees?: { employee_code: string; full_name: string }[]; employees_count?: number;
  unit?: { before: { name: string | null } | null; after: { name: string | null } | null };
  position?: { before: { title: string | null }; after: { title: string | null } };
  manager?: { before: { name: string | null } | null; after: { name: string | null } | null };
  cost_center?: { before: string | null; after: string | null }; fte?: { before: string; after: string };
  approvers?: { before: string[]; after: string[] }; headcount?: { unit_name: string | null; before: number; after: number }[];
  permissions?: string[]; payroll?: string; roster?: string; warnings?: string[];
}
interface OrgChange { id: string; kind: string; title: string; effective_from: string; base_org_version: number; applied_org_version: number | null; impact: Impact; proposal_hash: string; status: string; reason: string | null; approval_state: string | null; created_by: string; created_by_name: string | null; created_at: string | null; decided_by_name: string | null; version: number }
interface Simulation { title: string; effective_from: string; base_org_version: number; impact: Impact; warnings: string[]; payload: Record<string, unknown> }

type Tab = "chart" | "positions" | "budget" | "history";
type Kind = "transfer" | "move_unit" | "create_unit" | "rename_unit" | "change_head";

export function ImpactView({ impact }: { impact: Impact }) {
  const pair = (label: string, b: React.ReactNode, a: React.ReactNode) => (
    <div className="grid grid-cols-[110px_1fr] gap-2 py-1.5 text-sm sm:grid-cols-[140px_1fr]">
      <span className="text-muted">{label}</span>
      <span className="flex flex-wrap items-center gap-1.5"><span className="text-navy">{b ?? "N/A"}</span><ArrowRight className="h-3.5 w-3.5 text-muted" aria-label="thành" /><span className="font-semibold text-primary">{a ?? "N/A"}</span></span>
    </div>
  );
  return (
    <div className="space-y-2">
      {impact.employees?.length ? <p className="text-sm"><b>Nhân sự:</b> {impact.employees.map((e) => `${e.employee_code} ${e.full_name}`).join(", ")}</p> : impact.employees_count !== undefined ? <p className="text-sm"><b>Số nhân sự bị ảnh hưởng:</b> {impact.employees_count}</p> : null}
      <div className="divide-y divide-border rounded-md border border-border px-3">
        {impact.unit ? pair("Đơn vị", impact.unit.before?.name, impact.unit.after?.name) : null}
        {impact.position ? pair("Vị trí", impact.position.before.title, impact.position.after.title) : null}
        {impact.manager ? pair("Quản lý trực tiếp", impact.manager.before?.name ?? "Không có", impact.manager.after?.name ?? "Không có") : null}
        {impact.cost_center ? pair("Cost center", impact.cost_center.before, impact.cost_center.after) : null}
        {impact.fte && impact.fte.before !== impact.fte.after ? pair("FTE", impact.fte.before, impact.fte.after) : null}
        {impact.approvers ? pair("Người duyệt", impact.approvers.before.join(", ") || "Không có", impact.approvers.after.join(", ") || "Không có") : null}
      </div>
      {impact.headcount?.length ? <p className="text-sm"><b>Định biên:</b> {impact.headcount.map((h) => `${h.unit_name}: ${h.before} → ${h.after}`).join("; ")}</p> : null}
      {impact.permissions?.length ? <ul className="list-disc pl-5 text-sm text-text">{impact.permissions.map((p) => <li key={p}>{p}</li>)}</ul> : null}
      {impact.payroll ? <p className="text-xs text-muted">Lương và chi phí: {impact.payroll}</p> : null}
      {impact.roster ? <p className="text-xs text-muted">Lịch ca: {impact.roster}</p> : null}
      {impact.warnings?.length ? <Notice tone="warning" title="Cảnh báo">{impact.warnings.join("; ")}</Notice> : null}
    </div>
  );
}

function OrgChart({ data, selected, onSelect }: { data: OrgData; selected: string; onSelect: (id: string) => void }) {
  const ids = new Set(data.units.map((u) => u.id));
  const roots = data.units.filter((u) => !u.parent_id || !ids.has(u.parent_id));
  const kids = (id: string) => data.units.filter((u) => u.parent_id === id);
  if (!roots.length) return <EmptyState title="Chưa có đơn vị trong phạm vi" description="Thêm đơn vị gốc hoặc yêu cầu quản trị giao phạm vi đơn vị." />;
  return (
    <div className="space-y-5">
      {roots.map((root) => {
        const children = kids(root.id);
        return (
          <div key={root.id}>
            <div className="flex justify-center">
              <button type="button" onClick={() => onSelect(root.id)} aria-pressed={selected === root.id} className={`w-full max-w-sm rounded-lg border-2 px-5 py-4 text-center ${children.length ? "bg-primary text-white border-primary" : "bg-surface border-border"} ${selected === root.id ? "ring-2 ring-primary/40 ring-offset-2" : ""}`}>
                <Building2 className="mx-auto h-6 w-6" aria-hidden />
                <p className="mt-1 text-lg font-extrabold">{root.name}</p>
                <p className="text-xs opacity-90">{root.code} · {root.headcount_total} nhân sự · FTE {root.fte_total.replace(".", ",")}</p>
              </button>
            </div>
            {children.length ? (
              <>
                <div className="mx-auto h-5 w-px bg-border-strong" aria-hidden />
                <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
                  {children.map((u) => (
                    <li key={u.id}>
                      <button type="button" onClick={() => onSelect(u.id)} aria-pressed={selected === u.id} className={`h-full w-full rounded-lg border bg-surface p-4 text-left shadow-card hover:border-primary/60 ${selected === u.id ? "border-primary ring-2 ring-primary/30" : "border-border"}`}>
                        <p className="font-bold text-navy">{u.name}</p>
                        <p className="text-xs text-muted">{u.code} · {u.cost_center ?? "chưa có cost center"}</p>
                        <p className="mt-2 flex items-baseline gap-1"><Users className="h-4 w-4 text-primary" aria-hidden /><span className="text-2xl font-extrabold text-navy tabular-nums">{u.headcount_total}</span><span className="text-xs text-muted">nhân sự · FTE {u.fte_total.replace(".", ",")}</span></p>
                        {kids(u.id).length ? (
                          <ul className="mt-2 space-y-1 border-t border-border pt-2 text-xs">
                            {kids(u.id).map((k) => (
                              <li key={k.id} className="flex justify-between gap-2"><span role="button" tabIndex={0} onKeyDown={(e) => { if (e.key === "Enter") { e.stopPropagation(); onSelect(k.id); } }} onClick={(e) => { e.stopPropagation(); onSelect(k.id); }} className={`truncate hover:text-primary ${selected === k.id ? "font-bold text-primary" : "text-text"}`}>{k.name}</span><span className="tabular-nums text-muted">{k.headcount_total}</span></li>
                            ))}
                          </ul>
                        ) : null}
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

function ChangeDrawer({ open, onClose, data, initialKind, onDone }: { open: boolean; onClose: () => void; data: OrgData; initialKind: Kind; onDone: () => void }) {
  const { can } = useSession();
  const toast = useToast();
  const ref = useReference();
  const [kind, setKind] = React.useState<Kind>(initialKind);
  const [form, setForm] = React.useState<Record<string, string>>({});
  const [sim, setSim] = React.useState<Simulation | null>(null);
  const fe = useFieldErrors();
  React.useEffect(() => { if (open) { setKind(initialKind); setForm({ effective_from: "" }); setSim(null); fe.clear(); } }, [open, initialKind]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (k: string, v: string) => { setForm((f) => ({ ...f, [k]: v })); setSim(null); };
  const change = (): Record<string, unknown> => {
    if (kind === "transfer") return { kind, employment_id: form.employment_id, to_unit_id: form.to_unit_id, ...(form.to_position_id ? { to_position_id: form.to_position_id } : {}), ...(form.manager_employment_id ? { manager_employment_id: form.manager_employment_id } : {}) };
    if (kind === "move_unit") return { kind, unit_id: form.unit_id, new_parent_id: form.new_parent_id };
    if (kind === "rename_unit") return { kind, unit_id: form.unit_id, name: form.name };
    if (kind === "change_head") return { kind, unit_id: form.unit_id, head_employment_id: form.head_employment_id || null, reassign_reports: true };
    return { kind, code: (form.code ?? "").toUpperCase(), name: form.name, unit_kind: form.unit_kind || "team", parent_id: form.parent_id, ...(form.cost_center ? { cost_center: form.cost_center.toUpperCase() } : {}) };
  };
  const simulate = useAction(async (_k) => api.post<Simulation>("/org-changes/simulate", { change: change(), effective_from: form.effective_from }), { silent: true });
  const propose = useAction(async (k) => api.post<OrgChange>("/org-changes", { change: change(), effective_from: form.effective_from, reason: form.reason ?? "", expected_org_version: sim!.base_org_version }, k), { silent: true });
  const runSim = async () => {
    fe.clear();
    const r = await simulate.run();
    if (r) setSim(r.data);
    else if (simulate.error) fe.setErr(simulate.error);
  };
  React.useEffect(() => { if (simulate.error) fe.setErr(simulate.error); }, [simulate.error]); // eslint-disable-line react-hooks/exhaustive-deps
  React.useEffect(() => { if (propose.error) { fe.setErr(propose.error); if (propose.error.code === "VERSION_CONFLICT") setSim(null); } }, [propose.error]); // eslint-disable-line react-hooks/exhaustive-deps
  const submit = async () => {
    const r = await propose.run();
    if (r) { toast.push({ tone: "success", title: "Đã gửi đề xuất", detail: `${r.data.title}: chờ người có quyền duyệt phiên bản` }); onDone(); onClose(); }
  };
  const units = ref.data?.units ?? data.units.map((u) => ({ id: u.id, code: u.code, kind: u.kind, name: u.name, parent_id: u.parent_id, cost_center: u.cost_center }));
  const unitSelect = (key: string, label: string) => (
    <Field label={label} htmlFor={`oc-${key}`} required error={fe.f(`change.${key}`) ?? fe.f(key)}>
      <Select id={`oc-${key}`} value={form[key] ?? ""} onChange={(e) => set(key, e.target.value)} invalid={Boolean(fe.f(`change.${key}`))}>
        <option value="">Chọn đơn vị</option>
        {units.map((u) => <option key={u.id} value={u.id}>{u.code} · {u.name}</option>)}
      </Select>
    </Field>
  );
  const proposeReason = !can("org.propose") ? "Bạn không có quyền đề xuất thay đổi tổ chức (org.propose)" : !sim ? "Mô phỏng trước khi gửi đề xuất" : (form.reason ?? "").trim().length < 5 ? "Ghi lý do tối thiểu 5 ký tự" : null;
  return (
    <Drawer open={open} onClose={onClose} title="Mô phỏng thay đổi tổ chức" width={640} footer={<><Button onClick={onClose}>Đóng</Button><Button onClick={runSim} loading={simulate.pending} icon={<ArrowLeftRight className="h-4 w-4" />} disabledReason={!form.effective_from ? "Chọn ngày hiệu lực" : null}>Mô phỏng</Button><Button variant="primary" onClick={submit} loading={propose.pending} disabledReason={proposeReason}>Gửi đề xuất</Button></>}>
      <div className="space-y-4">
        <SegmentedControl label="Loại thay đổi" value={kind} onChange={(k) => { setKind(k); setSim(null); fe.clear(); }} options={[{ key: "transfer", label: "Điều chuyển" }, { key: "move_unit", label: "Đổi đơn vị cha" }, { key: "create_unit", label: "Thêm đơn vị" }, { key: "rename_unit", label: "Đổi tên" }, { key: "change_head", label: "Đổi trưởng" }]} />
        <p className="text-xs text-muted">Mô phỏng trên phiên bản cây v{data.org_version.version_no}. Nếu cây đổi trước khi gửi, hệ thống trả xung đột và yêu cầu mô phỏng lại.</p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {kind === "transfer" ? (
            <>
              <Field label="Nhân sự" htmlFor="oc-emp" required error={fe.f("change.employment_id")} className="sm:col-span-2"><EmployeeSelect id="oc-emp" value={form.employment_id ?? ""} onChange={(v) => set("employment_id", v)} filter={(e) => e.status !== "ended"} /></Field>
              {unitSelect("to_unit_id", "Đơn vị đích")}
              <Field label="Vị trí mới (tuỳ chọn)" htmlFor="oc-pos" error={fe.f("change.to_position_id") ?? fe.f("to_position_id")}>
                <Select id="oc-pos" value={form.to_position_id ?? ""} onChange={(e) => set("to_position_id", e.target.value)}>
                  <option value="">Giữ vị trí hiện tại</option>
                  {positionsFor(ref.data, form.to_unit_id ?? "").map((p) => <option key={p.id} value={p.id}>{p.code} · {p.title}</option>)}
                </Select>
              </Field>
              <Field label="Quản lý trực tiếp (tuỳ chọn)" htmlFor="oc-mgr" hint="Bỏ trống: trưởng đơn vị đích" error={fe.f("manager_employment_id")} className="sm:col-span-2"><EmployeeSelect id="oc-mgr" value={form.manager_employment_id ?? ""} onChange={(v) => set("manager_employment_id", v)} placeholder="Theo trưởng đơn vị" /></Field>
            </>
          ) : kind === "create_unit" ? (
            <>
              <Field label="Mã đơn vị" htmlFor="oc-code" required error={fe.f("change.code")}><Input id="oc-code" value={form.code ?? ""} onChange={(e) => set("code", e.target.value)} placeholder="VD: MKT-DIGI" /></Field>
              <Field label="Tên đơn vị" htmlFor="oc-name" required error={fe.f("change.name")}><Input id="oc-name" value={form.name ?? ""} onChange={(e) => set("name", e.target.value)} /></Field>
              {unitSelect("parent_id", "Đơn vị cha")}
              <Field label="Loại" htmlFor="oc-kind"><Select id="oc-kind" value={form.unit_kind ?? "team"} onChange={(e) => set("unit_kind", e.target.value)}><option value="team">Nhóm</option><option value="department">Phòng/Khối</option><option value="branch">Chi nhánh</option><option value="division">Khối lớn</option></Select></Field>
              <Field label="Cost center (tuỳ chọn)" htmlFor="oc-cc" error={fe.f("change.cost_center")}><Input id="oc-cc" value={form.cost_center ?? ""} onChange={(e) => set("cost_center", e.target.value)} /></Field>
            </>
          ) : (
            <>
              {unitSelect("unit_id", "Đơn vị")}
              {kind === "move_unit" ? unitSelect("new_parent_id", "Đơn vị cha mới") : null}
              {kind === "rename_unit" ? <Field label="Tên mới" htmlFor="oc-rn" required error={fe.f("change.name")}><Input id="oc-rn" value={form.name ?? ""} onChange={(e) => set("name", e.target.value)} /></Field> : null}
              {kind === "change_head" ? <Field label="Trưởng đơn vị mới" htmlFor="oc-head" error={fe.f("head_employment_id")} className="sm:col-span-2"><EmployeeSelect id="oc-head" value={form.head_employment_id ?? ""} onChange={(v) => set("head_employment_id", v)} placeholder="Để trống vị trí trưởng" /></Field> : null}
            </>
          )}
          <Field label="Ngày hiệu lực" htmlFor="oc-eff" required hint="Không áp dụng hồi tố; kỳ đã khoá không bị sửa" error={fe.f("effective_from")}><Input id="oc-eff" type="date" value={form.effective_from ?? ""} onChange={(e) => set("effective_from", e.target.value)} invalid={Boolean(fe.f("effective_from"))} /></Field>
          <Field label="Lý do" htmlFor="oc-reason" required error={fe.f("reason")} className="sm:col-span-2"><Textarea id="oc-reason" rows={2} value={form.reason ?? ""} onChange={(e) => setForm((f) => ({ ...f, reason: e.target.value }))} /></Field>
        </div>
        <FormError error={fe.err} onReload={() => { onDone(); fe.clear(); }} />
        {sim ? (
          <Card title="Kết quả mô phỏng (xem trước, chưa ghi)" subtitle={`${sim.title} · hiệu lực ${d(sim.effective_from)} · trên phiên bản v${sim.base_org_version}`} icon={<ArrowLeftRight className="h-5 w-5" />}>
            <ImpactView impact={sim.impact} />
          </Card>
        ) : null}
      </div>
    </Drawer>
  );
}

function ApproveDrawer({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const { session, can } = useSession();
  const toast = useToast();
  const list = useApi<OrgChange[]>(open ? "/org-changes?status=pending" : null);
  const [pick, setPick] = React.useState<OrgChange | null>(null);
  const act = useAction(async (k, c: OrgChange, body: { decision: string; reason: string; expected_subject_hash: string }) => api.post<{ change: OrgChange }>(`/org-changes/${c.id}/approve`, body, k));
  return (
    <Drawer open={open} onClose={onClose} title="Duyệt phiên bản tổ chức" width={620}>
      <ApiState state={list}>
        {(rows) => rows.length === 0 ? <EmptyState title="Không có đề xuất chờ duyệt" /> : (
          <ul className="space-y-3">
            {rows.map((c) => (
              <li key={c.id} className="rounded-lg border border-border p-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div><p className="font-semibold text-navy">{c.title}</p><p className="text-xs text-muted">Hiệu lực {d(c.effective_from)} · trên phiên bản v{c.base_org_version} · đề xuất bởi {c.created_by_name ?? "N/A"}</p></div>
                  <G1Badge state={c.status} />
                </div>
                <div className="mt-2"><Button size="sm" variant="primary" onClick={() => setPick(c)} disabledReason={!can("org.approve") ? "Cần quyền duyệt tổ chức (org.approve)" : c.created_by === session?.user.id ? "Người đề xuất không tự duyệt" : null}>Xem và duyệt</Button></div>
              </li>
            ))}
          </ul>
        )}
      </ApiState>
      {pick ? (
        <ApprovalDialog open onClose={() => setPick(null)} pending={act.pending}
          subject={{ title: `Duyệt thay đổi tổ chức`, target: pick.title, version: pick.base_org_version, hash: pick.proposal_hash, evidence: <ImpactView impact={pick.impact} />, warnings: pick.impact.warnings }}
          onDecide={async (b) => { const r = await act.run(pick, b); if (r) { toast.push({ tone: "success", title: b.decision === "approved" ? "Đã duyệt và áp dụng theo hiệu lực" : "Đã từ chối đề xuất" }); setPick(null); list.reload(); onDone(); } else list.reload(); }} />
      ) : null}
    </Drawer>
  );
}

export function OrganizationScreen() {
  const { can } = useSession();
  const [url, setUrl] = useUrlState({ tab: "chart", as_of: "", unit: "" });
  const state = useApi<OrgData>(`/org-units${qs({ as_of: url.as_of || null })}`);
  const changes = useApi<OrgChange[]>("/org-changes");
  const [drawer, setDrawer] = React.useState<Kind | null>(null);
  const [approve, setApprove] = React.useState(false);
  const reloadAll = () => { state.reload(); changes.reload(); };
  const tab = url.tab as Tab;
  const pending = (changes.data ?? []).filter((c) => c.status === "pending");
  const latest = (changes.data ?? [])[0] ?? null;
  return (
    <div>
      <PageHeader title="Cơ cấu tổ chức và định biên" subtitle="Quản lý pháp nhân, chi nhánh, phòng ban, vị trí và quản lý trực tiếp theo thời gian."
        actions={<>
          <Field label={<span className="sr-only">Ngày hiệu lực xem cây</span>} htmlFor="org-asof"><Input id="org-asof" type="date" value={url.as_of} onChange={(e) => setUrl({ as_of: e.target.value || null })} aria-label="Xem cây theo ngày hiệu lực" /></Field>
          <Button icon={<Plus className="h-4 w-4" />} onClick={() => setDrawer("create_unit")} disabledReason={can("org.propose") ? null : "Cần quyền đề xuất thay đổi tổ chức"}>Thêm đơn vị</Button>
          <Button icon={<ArrowLeftRight className="h-4 w-4" />} onClick={() => setDrawer("transfer")} disabledReason={can("org.propose") || can("org.approve") ? null : "Cần quyền đề xuất hoặc duyệt tổ chức"}>Mô phỏng điều chuyển</Button>
          <Button variant="primary" icon={<Check className="h-4 w-4" />} onClick={() => setApprove(true)} disabledReason={!can("org.approve") ? "Cần quyền duyệt tổ chức (org.approve)" : pending.length === 0 ? "Không có đề xuất chờ duyệt" : null}>Duyệt phiên bản{pending.length ? ` (${pending.length})` : ""}</Button>
        </>} />
      <Tabs<Tab> value={tab} onChange={(v) => setUrl({ tab: v })} className="mb-4" tabs={[{ key: "chart", label: <><Network className="h-4 w-4" aria-hidden />Sơ đồ</> }, { key: "positions", label: <><Users className="h-4 w-4" aria-hidden />Vị trí</> }, { key: "budget", label: <><Layers className="h-4 w-4" aria-hidden />Định biên</> }, { key: "history", label: <><History className="h-4 w-4" aria-hidden />Lịch sử</> }]} />
      <ApiState state={state}>
        {(data) => {
          const sel = data.units.find((u) => u.id === url.unit) ?? data.units.find((u) => !u.parent_id) ?? data.units[0];
          return (
            <div className="space-y-5">
              <MetaBar meta={state.meta} onRefresh={reloadAll} label="Cây tổ chức hiệu lực" />
              {tab === "chart" ? (
                <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
                  <div className="space-y-5">
                    <Card title="Sơ đồ cơ cấu tổ chức" subtitle={`Hiệu lực ${d(data.as_of)} · phiên bản v${data.org_version.version_no}${data.pending_changes ? ` · ${data.pending_changes} đề xuất chờ duyệt` : ""}`} icon={<Network className="h-5 w-5" />}>
                      <OrgChart data={data} selected={sel?.id ?? ""} onSelect={(id) => setUrl({ unit: id })} />
                    </Card>
                    {sel ? (
                      <Card title="Thông tin đơn vị đang chọn" subtitle={sel.name}>
                        <div className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3 lg:grid-cols-6">
                          <div><p className="text-xs text-muted">Mã đơn vị</p><p className="font-semibold text-navy">{sel.code}</p></div>
                          <div><p className="text-xs text-muted">Quản lý trực tiếp</p><p className="font-semibold text-navy">{sel.head_name ?? "Chưa có"}</p></div>
                          <div><p className="text-xs text-muted">Định biên (vị trí)</p><p className="font-semibold text-navy">{sel.budget_note ? <span className="text-xs font-normal text-muted">{sel.budget_note}</span> : sel.positions_budget_total}</p></div>
                          <div><p className="text-xs text-muted">Nhân sự hiện có</p><p className="font-semibold text-navy">{sel.headcount_total}</p></div>
                          <div><p className="text-xs text-muted">FTE</p><p className="font-semibold text-navy">{sel.fte_total.replace(".", ",")}</p></div>
                          <div><p className="text-xs text-muted">Trạng thái</p><G1Badge state={sel.status === "active" ? "active" : sel.status} label={sel.status === "active" ? "Đang hoạt động" : undefined} /></div>
                        </div>
                        <p className="mt-2 text-xs text-muted">Cost center {sel.cost_center ?? "N/A"} · hiệu lực từ {d(sel.valid_from)}</p>
                      </Card>
                    ) : null}
                  </div>
                  <div className="space-y-5">
                    <Card title="Định biên vị trí theo đơn vị" subtitle="Headcount (người) và FTE (tỷ lệ) tách riêng" icon={<Layers className="h-5 w-5" />}>
                      <div className="overflow-x-auto">
                        <table className="w-full text-sm">
                          <caption className="sr-only">Định biên vị trí</caption>
                          <thead className="bg-table-head text-left"><tr><th className="px-2 py-2">Đơn vị</th><th className="px-2 py-2">Vị trí</th><th className="px-2 py-2 text-right">Định biên</th><th className="px-2 py-2 text-right">Hiện có</th><th className="px-2 py-2 text-right">Chênh lệch</th></tr></thead>
                          <tbody>
                            {data.positions.map((p) => (
                              <tr key={p.id} className="border-t border-border">
                                <td className="px-2 py-1.5 text-muted">{p.unit_name}</td><td className="px-2 py-1.5">{p.title}</td>
                                <td className="px-2 py-1.5 text-right tabular-nums">{p.headcount_budget}</td><td className="px-2 py-1.5 text-right tabular-nums">{p.headcount_actual}</td>
                                <td className="px-2 py-1.5 text-right"><StatusBadge tone={p.variance === 0 ? "success" : p.variance > 0 ? "warning" : "info"} icon={false}>{p.variance > 0 ? `+${p.variance}` : p.variance}</StatusBadge></td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      {data.scope_partial ? <p className="mt-2 text-xs text-muted">Chỉ tính nhân sự thuộc đơn vị được giao; định biên đặt ở đơn vị cấp trên.</p> : null}
                    </Card>
                    <Card title="Mô phỏng điều chuyển (xem trước)" icon={<ArrowLeftRight className="h-5 w-5" />} actions={latest ? <StatusBadge tone="info" icon={false}>Dự kiến áp dụng {d(latest.effective_from)}</StatusBadge> : null}>
                      {latest ? (
                        <div className="space-y-4">
                          <p className="text-sm font-semibold text-navy">{latest.title}</p>
                          <ImpactView impact={latest.impact} />
                          <Steps steps={[
                            { key: "c", label: "Tạo yêu cầu", sub: d(latest.created_at), state: "done" },
                            { key: "s", label: "Mô phỏng", sub: `v${latest.base_org_version}`, state: "done" },
                            { key: "a", label: "Duyệt", sub: latest.status === "pending" ? "Chờ duyệt" : latest.decided_by_name ?? undefined, state: latest.status === "applied" ? "done" : latest.status === "pending" ? "current" : "todo" },
                            { key: "p", label: "Áp dụng", sub: d(latest.effective_from), state: latest.status === "applied" ? "done" : "todo" }
                          ]} />
                          {latest.status !== "pending" && latest.status !== "applied" ? <G1Badge state={latest.status} /> : null}
                        </div>
                      ) : <EmptyState title="Chưa có đề xuất điều chuyển" description="Bấm Mô phỏng điều chuyển để xem trước ảnh hưởng trước khi gửi." />}
                    </Card>
                  </div>
                </div>
              ) : tab === "positions" ? (
                <Card title="Vị trí và định biên" subtitle={`${data.positions.length} vị trí`}>
                  <DataTable<OrgPosition> rows={data.positions} rowKey={(p) => p.id} caption="Danh sách vị trí"
                    columns={[
                      { key: "code", header: "Mã", cell: (p) => p.code, sticky: true },
                      { key: "title", header: "Vị trí", cell: (p) => p.title },
                      { key: "unit", header: "Đơn vị", cell: (p) => p.unit_name },
                      { key: "family", header: "Nhóm nghề", cell: (p) => p.job_family, hideable: true },
                      { key: "grade", header: "Bậc", cell: (p) => p.grade ?? "N/A", hideable: true },
                      { key: "budget", header: "Định biên", align: "right", cell: (p) => p.headcount_budget },
                      { key: "actual", header: "Hiện có", align: "right", cell: (p) => p.headcount_actual },
                      { key: "fteb", header: "FTE định biên", align: "right", cell: (p) => p.fte_budget.replace(".", ",") },
                      { key: "ftea", header: "FTE hiện có", align: "right", cell: (p) => p.fte_actual.replace(".", ",") },
                      { key: "var", header: "Chênh lệch", align: "right", cell: (p) => (p.variance > 0 ? `+${p.variance}` : p.variance) }
                    ] satisfies Column<OrgPosition>[]}
                    mobileCard={(p) => <div className="text-sm"><p className="font-semibold text-navy">{p.title}</p><p className="text-xs text-muted">{p.unit_name} · định biên {p.headcount_budget} · hiện có {p.headcount_actual} · FTE {p.fte_actual}</p></div>}
                    footer={{ total: data.positions.length, source: "Vị trí và phân công hiệu lực", asOf: d(data.as_of) }} />
                </Card>
              ) : tab === "budget" ? (
                <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                  <Card title="Headcount và FTE theo đơn vị" subtitle="Headcount là số người; FTE là tổng tỷ lệ làm việc. Hai chỉ số không cộng chung.">
                    <HBarCompare format={(v) => v.toLocaleString("vi-VN")} summary={`Headcount và FTE của ${data.units.length} đơn vị tại ${d(data.as_of)}`}
                      rows={data.units.filter((u) => u.parent_id).map((u) => ({ label: u.name, values: [{ key: "hc", value: u.headcount_total, color: "var(--color-primary)", label: "Headcount" }, { key: "fte", value: Number(u.fte_total), color: "var(--color-navy)", label: "FTE" }] }))} />
                  </Card>
                  <Card title="Tổng định biên">
                    <KeyValue items={[{ label: "Headcount (người đang làm)", value: data.totals.headcount }, { label: "FTE", value: data.totals.fte.replace(".", ",") }, { label: "Số vị trí định biên", value: data.totals.positions_budget }, { label: "FTE định biên", value: data.totals.fte_budget.replace(".", ",") }, { label: "Vị trí còn trống", value: Math.max(0, data.totals.positions_budget - data.totals.headcount) }]} />
                  </Card>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                  <Card title="Phiên bản cây tổ chức" icon={<History className="h-5 w-5" />}>
                    <AuditTimeline items={data.versions.map((v) => ({ at: `Hiệu lực ${d(v.effective_from)}`, title: `Phiên bản v${v.version_no}${v.change_title ? `: ${v.change_title}` : ""}`, actor: v.approved_by_name ?? undefined, tone: "success" as const }))} />
                  </Card>
                  <Card title="Đề xuất thay đổi" subtitle="Đề xuất trên phiên bản cũ mất hiệu lực khi cây đổi">
                    <ApiState state={changes}>
                      {(rows) => rows.length === 0 ? <EmptyState title="Chưa có đề xuất" /> : (
                        <ul className="divide-y divide-border">
                          {rows.map((c) => <li key={c.id} className="flex flex-wrap items-start justify-between gap-2 py-2.5"><div><p className="text-sm font-semibold text-navy">{c.title}</p><p className="text-xs text-muted">Hiệu lực {d(c.effective_from)} · v{c.base_org_version}{c.applied_org_version ? ` → v${c.applied_org_version}` : ""} · {c.created_by_name}</p></div><G1Badge state={c.status} /></li>)}
                        </ul>
                      )}
                    </ApiState>
                  </Card>
                </div>
              )}
              <ChangeDrawer open={drawer !== null} onClose={() => setDrawer(null)} data={data} initialKind={drawer ?? "transfer"} onDone={reloadAll} />
            </div>
          );
        }}
      </ApiState>
      <ApproveDrawer open={approve} onClose={() => setApprove(false)} onDone={reloadAll} />
      <RuleNote><span className="inline-flex items-start gap-2"><Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /><span><b>Quy tắc nghiệp vụ:</b> Cấm vòng lặp cây tổ chức; thay quản lý không cấp quyền hồi tố vào lương.</span></span></RuleNote>
    </div>
  );
}

