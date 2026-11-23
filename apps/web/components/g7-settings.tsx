"use client";
/**
 * S40 Quản trị, tích hợp và bảo vệ dữ liệu (bố cục PEOPLE_40): tab Vai trò và quyền (ma trận + mô phỏng + quyền tạm),
 * Kết nối và tích hợp (capability, kiểm tra giả lập, cài đặt riêng tư, thông báo), Lưu trữ (quy tắc, legal hold, yêu cầu dữ liệu cá nhân),
 * Nhật ký (lọc, che, xuất có watermark), Vận hành (hàng đợi, outbox, dead letter, diễn tập sao lưu, báo lỗi đã lọc, phiên bản).
 */
import * as React from "react";
import { Activity, Bell, CheckCircle2, Database, Fingerprint, KeyRound, Landmark, Link2, Lock, MapPin, Play, Plus, RefreshCw, Shield, ShieldCheck, Upload, Users, XCircle } from "lucide-react";
import { Button, Card, Checkbox, ConfirmDialog, EmptyState, Field, Input, Modal, Notice, Select, StatusBadge, StateBadge, Tabs, Textarea, Toggle, cn, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { ApprovalDialog, useStepUp } from "@/components/common";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { useSession } from "@/lib/session";
import { ExportButton, dt, useG7Job, JobBadge } from "@/components/g7-common";

type TabKey = "roles" | "connections" | "retention" | "audit" | "ops";

interface Policies { roles: { key: string; label: string; description: string; default_scope: string; permissions: string[] }[]; field_groups: { key: string; label: string }[]; matrix: { field: string; label: string; roles: Record<string, "all" | "team" | "self" | "none"> }[]; members: { user_id: string; name: string; email: string | null; roles: string[]; role_labels: string[]; scope_mode: string; unit_ids: string[] | null; status: string }[]; grants: { id: string; user_id: string; role: string; reason: string; valid_to: string; status: string; approval_id: string | null; subject_hash: string | null; requested_by: string; version: number }[]; agent_principal: { label: string; note: string }; can: { manage: boolean; simulate: boolean } }
interface Sim { allowed: boolean; target: { employee_code: string }; field_label: string; action: string; steps: { key: string; label: string; ok: boolean; detail: string }[]; note: string }
interface Connector { id: string; kind: string; name: string; provider: string; mode: string; verified: boolean; status: string; capability: Record<string, unknown>; last_test_at: string | null; last_sync_at: string | null; usage_note: string; version: number }
interface Privacy { location_mode: string; biometric_enabled: boolean; restricted_export: boolean; export_watermark: boolean; notify_access_anomaly: boolean; notify_connector: boolean; notify_retention: boolean; version: number; biometric_note: string; watermark_note: string }
interface Rule { id: string; category: string; label: string; retention_text: string; after_expiry: string; erasable_on_request: boolean; note: string | null }
interface Hold { id: string; title: string; reason: string; categories: string[]; status: string; placed_at: string; version: number }
interface PReq { id: string; employee_code: string; kind: string; reason: string; status: string; preview: { category: string; label: string; action: string; reason: string; object_count: number }[]; subject_hash: string; can_decide: boolean; created_at: string }
interface AuditRow { id: string; actor_name: string | null; actor_type: string; action: string; object_type: string; object_id: string; summary: string; outcome: string; occurred_at: string; before_redacted: unknown; after_redacted: unknown }
interface Health { app: { name: string; version: string; mode: string; db: string; ai_provider: string; now: string }; jobs: { queue: string; state: string; n: number }[]; expired_leases: number; outbox: { unpublished: number; oldest_unpublished_at: string | null; published: number; consumer_receipts: number; note: string }; dead_letters: { id: string; source: string; error_class: string; created_at: string; resolved_at: string | null }[]; worker_note: string }
interface Drill { id: string; status: string; simulate_corruption: boolean; results: { tables: { key: string; label: string; source_count: number; restored_count: number; ok: boolean; source_hash: string }[]; invariants: { key: string; label: string; ok: boolean; detail: string }[]; scope_note: string; targets: { note: string } } | null; rpo_seconds: number | null; rto_ms: number | null; created_at: string; finished_at: string | null }

const ROLE_COLS = [
  { key: "employee", label: "Nhân viên", sub: "(Tự quản)" },
  { key: "manager", label: "Quản lý", sub: "(Đội nhóm)" },
  { key: "hr_ops", label: "HR", sub: "(Hồ sơ)" },
  { key: "cb_maker", label: "Tính lương", sub: "(Lương)" },
  { key: "checker", label: "Kế toán", sub: "(Kiểm tra)" },
  { key: "ceo", label: "Lãnh đạo", sub: "(Tổng hợp)" },
  { key: "it_admin", label: "IT", sub: "(Không lương)" },
  { key: "auditor", label: "Kiểm toán", sub: "(Đọc có mục đích)" }
];
const SCOPE_TEXT: Record<string, string> = { all: "Cả pháp nhân", team: "Đội được giao", self: "Chỉ bản thân", none: "Không có quyền" };

export function SettingsView() {
  const { can, canAny } = useSession();
  const [f, setF] = useUrlState({ tab: "roles" });
  const tab = f.tab as TabKey;
  const [simOpen, setSimOpen] = React.useState(false);
  const [conOpen, setConOpen] = React.useState(false);
  return (
    <div className="space-y-5">
      <PageHeader
        title="Quản trị, tích hợp và bảo vệ dữ liệu"
        subtitle="Quản lý quyền, kết nối, retention, audit, thông báo và dữ liệu nhạy cảm."
        actions={<>
          <Button variant="secondary" icon={<Shield className="h-4 w-4" />} onClick={() => { setF({ tab: "roles" }); setSimOpen(true); }} disabledReason={canAny("access.manage", "audit.read") ? null : "Cần quyền quản trị truy cập hoặc kiểm toán"}>Kiểm tra quyền</Button>
          <Button variant="secondary" icon={<Link2 className="h-4 w-4" />} onClick={() => { setF({ tab: "connections" }); setConOpen(true); }} disabledReason={can("connector.manage") ? null : "Cần quyền quản lý kết nối (IT)"}>Kết nối nguồn</Button>
          <ExportButton kind="audit_events" label="Xuất audit" sensitive disabledReason={can("audit.read") ? null : "Chỉ kiểm toán/bảo vệ dữ liệu được xuất nhật ký"} />
        </>}
      />
      <Tabs<TabKey> value={tab} onChange={(v) => setF({ tab: v })} tabs={[
        { key: "roles", label: <span className="inline-flex items-center gap-1.5"><Users className="h-4 w-4" aria-hidden />Vai trò &amp; Quyền</span> },
        { key: "connections", label: <span className="inline-flex items-center gap-1.5"><Link2 className="h-4 w-4" aria-hidden />Kết nối &amp; Tích hợp</span> },
        { key: "retention", label: <span className="inline-flex items-center gap-1.5"><Database className="h-4 w-4" aria-hidden />Retention (Lưu trữ)</span> },
        { key: "audit", label: <span className="inline-flex items-center gap-1.5"><ShieldCheck className="h-4 w-4" aria-hidden />Audit (Nhật ký)</span> },
        { key: "ops", label: <span className="inline-flex items-center gap-1.5"><Activity className="h-4 w-4" aria-hidden />Vận hành</span> }
      ]} />
      {tab === "roles" ? <RolesTab simOpen={simOpen} setSimOpen={setSimOpen} /> : null}
      {tab === "connections" ? <ConnectionsTab addOpen={conOpen} setAddOpen={setConOpen} /> : null}
      {tab === "retention" ? <RetentionTab /> : null}
      {tab === "audit" ? <AuditTab /> : null}
      {tab === "ops" ? <OpsTab /> : null}
      <p className="text-sm italic text-muted">Phân quyền tới dòng và trường, cả tìm kiếm, xuất dữ liệu và AI; sinh trắc học là tích hợp tuỳ chọn. Toàn bộ dữ liệu, người, ngày và số tiền trên màn hình là minh hoạ.</p>
    </div>
  );
}

function Cell({ v }: { v: string }) {
  if (v === "none") return <span title={SCOPE_TEXT[v]} className="inline-flex"><XCircle className="h-5 w-5 text-danger" aria-hidden /><span className="sr-only">{SCOPE_TEXT[v]}</span></span>;
  return <span title={SCOPE_TEXT[v]} className="inline-flex flex-col items-center"><CheckCircle2 className="h-5 w-5 text-success" aria-hidden /><span className="text-[10px] text-muted">{v === "all" ? "" : v === "team" ? "đội" : "bản thân"}</span><span className="sr-only">{SCOPE_TEXT[v]}</span></span>;
}

function RolesTab({ simOpen, setSimOpen }: { simOpen: boolean; setSimOpen: (v: boolean) => void }) {
  const st = useApi<Policies>("/access-policies");
  return (
    <ApiState state={st}>
      {(p) => (
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-[1.4fr_1fr]">
          <Card title="Phân quyền theo vai trò" subtitle="Quyền truy cập theo nhóm trường dữ liệu; phạm vi thực tế còn giới hạn theo pháp nhân, đơn vị, thời gian." icon={<Users className="h-5 w-5" aria-hidden />} actions={<Button size="sm" variant="secondary" icon={<Shield className="h-4 w-4" />} onClick={() => setSimOpen(true)} disabledReason={p.can.simulate ? null : "Cần quyền quản trị truy cập hoặc kiểm toán"}>Kiểm tra quyền</Button>}>
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="w-full min-w-[760px] text-sm"><caption className="sr-only">Ma trận quyền xem theo vai trò</caption>
                <thead className="bg-table-head"><tr><th scope="col" className="sticky left-0 bg-table-head px-3 py-2 text-left">Chức năng / Dữ liệu</th>{ROLE_COLS.map((r) => <th key={r.key} scope="col" className="px-2 py-2 text-center text-xs font-semibold">{r.label}<span className="block font-normal text-muted">{r.sub}</span></th>)}</tr></thead>
                <tbody>{p.matrix.map((m) => <tr key={m.field} className="border-t border-border"><th scope="row" className="sticky left-0 bg-surface px-3 py-2 text-left font-semibold">{m.label}</th>{ROLE_COLS.map((r) => <td key={r.key} className="px-2 py-2 text-center"><Cell v={m.roles[r.key] ?? "none"} /></td>)}</tr>)}</tbody>
              </table>
            </div>
            <p className="mt-2 text-xs text-muted">Phiếu lương cá nhân: nhân viên chỉ xem của bản thân. IT quản trị kỹ thuật, không mặc nhiên xem lương. {p.agent_principal.label}: {p.agent_principal.note}.</p>
          </Card>
          <div className="space-y-5">
            <Card title="Người dùng và vai trò" icon={<KeyRound className="h-5 w-5" aria-hidden />}>
              <ul className="divide-y divide-border text-sm">{p.members.map((m) => <li key={m.user_id} className="flex items-center justify-between gap-2 py-2"><span className="min-w-0"><span className="block truncate font-semibold text-navy">{m.name}</span><span className="block truncate text-xs text-muted">{m.email ?? m.user_id} · {m.scope_mode === "entity" ? "cả pháp nhân" : m.scope_mode === "units" ? `đơn vị ${(m.unit_ids ?? []).join(", ")}` : "bản thân"}</span></span><span className="shrink-0 text-right text-xs">{m.role_labels.join(", ")}</span></li>)}</ul>
            </Card>
            <GrantsCard p={p} onDone={st.reload} />
          </div>
          <SimulatorModal open={simOpen} onClose={() => setSimOpen(false)} members={p.members} fields={p.field_groups} />
        </div>
      )}
    </ApiState>
  );
}

function SimulatorModal({ open, onClose, members, fields }: { open: boolean; onClose: () => void; members: Policies["members"]; fields: Policies["field_groups"] }) {
  const dir = useApi<{ employment_id: string; employee_code: string; full_name: string }[]>(open ? "/directory" : null);
  const [user, setUser] = React.useState("");
  const [emp, setEmp] = React.useState("");
  const [field, setField] = React.useState("comp");
  const [action, setAction] = React.useState("read");
  const [res, setRes] = React.useState<Sim | null>(null);
  const act = useAction(async (key: string) => api.post<Sim>("/access-simulations", { user_id: user, employment_id: emp, field, action }, key));
  return (
    <Modal open={open} onClose={onClose} title="Mô phỏng quyền truy cập" size="lg" footer={<><Button onClick={onClose}>Đóng</Button><Button variant="primary" icon={<Shield className="h-4 w-4" />} loading={act.pending} disabledReason={!user || !emp ? "Chọn người dùng và hồ sơ" : null} onClick={async () => { const r = await act.run(); if (r) setRes(r.data); }}>Kiểm tra</Button></>}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Người dùng (X)" htmlFor="sim-user"><Select id="sim-user" value={user} onChange={(e) => setUser(e.target.value)}><option value="">Chọn người dùng</option>{members.map((m) => <option key={m.user_id} value={m.user_id}>{m.name} · {m.role_labels.join(", ")}</option>)}</Select></Field>
        <Field label="Hồ sơ (Z)" htmlFor="sim-emp"><Select id="sim-emp" value={emp} onChange={(e) => setEmp(e.target.value)}><option value="">Chọn hồ sơ</option>{(dir.data ?? []).map((d) => <option key={d.employment_id} value={d.employment_id}>{d.employee_code} · {d.full_name}</option>)}</Select></Field>
        <Field label="Nhóm trường (Y)" htmlFor="sim-field"><Select id="sim-field" value={field} onChange={(e) => setField(e.target.value)}>{fields.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</Select></Field>
        <Field label="Hành động" htmlFor="sim-action"><Select id="sim-action" value={action} onChange={(e) => setAction(e.target.value)}><option value="read">Xem</option><option value="export">Xuất</option><option value="edit">Sửa</option></Select></Field>
      </div>
      {res ? (
        <div className="mt-4 space-y-2">
          <Notice tone={res.allowed ? "success" : "danger"} title={res.allowed ? "Được phép" : "Bị từ chối"}>{res.field_label} của {res.target.employee_code} · {res.action === "read" ? "xem" : res.action === "export" ? "xuất" : "sửa"}</Notice>
          <ul className="space-y-1 text-sm">{res.steps.map((s) => <li key={s.key} className="flex items-start gap-2">{s.ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 text-success" aria-hidden /> : <XCircle className="mt-0.5 h-4 w-4 text-danger" aria-hidden />}<span><b>{s.label}:</b> {s.detail}</span></li>)}</ul>
          <p className="text-xs text-muted">{res.note}</p>
        </div>
      ) : null}
    </Modal>
  );
}

function GrantsCard({ p, onDone }: { p: Policies; onDone: () => void }) {
  const { session, can } = useSession();
  const toast = useToast();
  const stepUp = useStepUp();
  const [open, setOpen] = React.useState(false);
  const [form, setForm] = React.useState({ user_id: "", role: "auditor", reason: "", days: "2" });
  const [decide, setDecide] = React.useState<Policies["grants"][number] | null>(null);
  const create = useAction(async (key: string) => api.post<{ id: string }>("/access-grants", { user_id: form.user_id, role: form.role, reason: form.reason, valid_to: new Date(Date.parse(session?.now ?? new Date().toISOString()) + Number(form.days) * 86_400_000).toISOString() }, key));
  const dec = useAction(async (key: string, id: string, body: unknown) => api.post(`/access-grants/${id}/decision`, body, key));
  const revoke = useAction(async (key: string, id: string, reason: string) => api.post(`/access-grants/${id}/revoke`, { reason }, key));
  const [revokeId, setRevokeId] = React.useState<string | null>(null);
  const isCeo = session?.current?.roles.includes("ceo") ?? false;
  return (
    <Card title="Cấp quyền tạm" icon={<Lock className="h-5 w-5" aria-hidden />} subtitle="Cần người khác duyệt, có hạn, tự thu hồi khi hết hạn" actions={<Button size="sm" variant="secondary" icon={<Plus className="h-4 w-4" />} onClick={() => stepUp.ensure(() => setOpen(true))} disabledReason={p.can.manage ? null : "Cần quyền quản trị truy cập"}>Đề nghị</Button>}>
      {p.grants.length ? <ul className="divide-y divide-border text-sm">{p.grants.map((g) => (
        <li key={g.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
          <span><b>{g.user_id}</b> · {g.role} · tới {dt(g.valid_to)}<span className="block text-xs text-muted">{g.reason}</span></span>
          <span className="flex items-center gap-2"><StateBadge state={g.status} />
            {g.status === "pending" ? <Button size="sm" variant="secondary" onClick={() => setDecide(g)} disabledReason={!isCeo || !can("approval.decide") ? "Lãnh đạo duyệt quyền tạm" : g.requested_by === session?.user.id ? "Không tự duyệt" : null}>Duyệt</Button> : null}
            {g.status === "active" || g.status === "pending" ? <Button size="sm" variant="ghost" onClick={() => setRevokeId(g.id)} disabledReason={p.can.manage ? null : "Cần quyền quản trị truy cập"}>Thu hồi</Button> : null}
          </span>
        </li>
      ))}</ul> : <p className="text-sm text-muted">Chưa có quyền tạm.</p>}
      {stepUp.dialog}
      <Modal open={open} onClose={() => setOpen(false)} title="Đề nghị cấp quyền tạm" size="sm" footer={<><Button onClick={() => setOpen(false)}>Huỷ</Button><Button variant="primary" loading={create.pending} disabledReason={!form.user_id ? "Chọn người dùng" : form.reason.trim().length < 5 ? "Ghi lý do" : null} onClick={async () => { const r = await create.run(); if (r) { toast.push({ tone: "success", title: "Đã gửi đề nghị; chờ lãnh đạo duyệt" }); setOpen(false); onDone(); } }}>Gửi đề nghị</Button></>}>
        <div className="space-y-3">
          <Field label="Người dùng" htmlFor="gr-user"><Select id="gr-user" value={form.user_id} onChange={(e) => setForm({ ...form, user_id: e.target.value })}><option value="">Chọn</option>{p.members.filter((m) => m.user_id !== session?.user.id).map((m) => <option key={m.user_id} value={m.user_id}>{m.name}</option>)}</Select></Field>
          <Field label="Vai trò tạm" htmlFor="gr-role"><Select id="gr-role" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>{p.roles.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}</Select></Field>
          <Field label="Số ngày hiệu lực (tối đa 30)" htmlFor="gr-days"><Input id="gr-days" inputMode="numeric" value={form.days} onChange={(e) => setForm({ ...form, days: e.target.value })} /></Field>
          <Field label="Lý do" htmlFor="gr-reason" required><Textarea id="gr-reason" rows={2} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} /></Field>
        </div>
      </Modal>
      {decide ? <GrantDecision g={decide} onClose={() => setDecide(null)} onDecide={async (d) => { const r = await dec.run(decide.id, d); if (r) { setDecide(null); onDone(); } }} pending={dec.pending} /> : null}
      <ConfirmDialog open={Boolean(revokeId)} onClose={() => setRevokeId(null)} title="Thu hồi quyền tạm" tone="danger" requireReason confirmLabel="Thu hồi" loading={revoke.pending} onConfirm={async (reason) => { if (!revokeId) return; const r = await revoke.run(revokeId, reason); if (r) { setRevokeId(null); onDone(); } }} />
    </Card>
  );
}

function GrantDecision({ g, onClose, onDecide, pending }: { g: Policies["grants"][number]; onClose: () => void; onDecide: (d: { decision: "approved" | "rejected"; reason: string; expected_subject_hash: string }) => void; pending: boolean }) {
  return <ApprovalDialog open onClose={onClose} pending={pending} subject={{ title: "Duyệt cấp quyền tạm", target: `${g.user_id} → ${g.role}`, version: g.version, hash: g.subject_hash ?? "", after: <p className="text-sm">Vai trò <b>{g.role}</b> tới {dt(g.valid_to)}. Lý do: {g.reason}</p>, warnings: ["Quyền tự thu hồi khi hết hạn; mọi truy cập được ghi nhật ký"] }} allowApprove={Boolean(g.subject_hash)} approveDisabledReason="Thiếu phiên bản yêu cầu" onDecide={onDecide} />;
}

function ConnectionsTab({ addOpen, setAddOpen }: { addOpen: boolean; setAddOpen: (v: boolean) => void }) {
  const { can } = useSession();
  const toast = useToast();
  const st = useApi<Connector[]>("/connectors");
  const ps = useApi<Privacy>("/privacy-settings");
  const test = useAction(async (key: string, c: Connector) => api.post<{ ok: boolean; message: string }>(`/connectors/${c.id}/test`, { expected_version: c.version }, key));
  const add = useAction(async (key: string, body: unknown) => api.post("/connectors", body, key));
  const patch = useAction(async (key: string, body: Record<string, unknown>) => api.patch<Privacy>("/privacy-settings", { expected_version: ps.data?.version, ...body }, key));
  const [form, setForm] = React.useState({ kind: "erp", name: "", provider: "", mode: "mock" });
  const iconFor = (k: string) => k === "sso" ? <KeyRound className="h-6 w-6" aria-hidden /> : k.startsWith("bank") ? <Landmark className="h-6 w-6" aria-hidden /> : k === "csv_import" ? <Upload className="h-6 w-6" aria-hidden /> : <Link2 className="h-6 w-6" aria-hidden />;
  const save = async (body: Record<string, unknown>) => { const r = await patch.run(body); if (r) { ps.setData(r.data); toast.push({ tone: "success", title: "Đã lưu cài đặt" }); } else ps.reload(); };
  return (
    <div className="grid grid-cols-1 gap-5 xl:grid-cols-[1.4fr_1fr]">
      <Card title="Kết nối và tích hợp dữ liệu" subtitle="Chỉ capability đã kiểm tra mới được bật; chưa xác minh thì chạy giả lập hoặc xuất bản nháp." icon={<Link2 className="h-5 w-5" aria-hidden />} actions={<Button size="sm" variant="secondary" icon={<Plus className="h-4 w-4" />} onClick={() => setAddOpen(true)} disabledReason={can("connector.manage") ? null : "Cần quyền quản lý kết nối"}>Kết nối nguồn</Button>}>
        <ApiState state={st}>
          {(cs) => (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {cs.map((c) => (
                <div key={c.id} className="flex flex-col rounded-lg border border-border p-3">
                  <div className="flex items-start gap-2"><span className="text-primary">{iconFor(c.kind)}</span><div className="min-w-0 flex-1"><p className="font-bold text-navy">{c.name}</p><p className="truncate text-xs text-muted">{c.provider} · {c.mode === "live" ? "chạy thật" : c.mode === "file" ? "tệp" : "giả lập"}</p></div><StateBadge state={c.status} label={c.status === "healthy" ? (c.verified ? "Đã kết nối" : "Giả lập") : undefined} /></div>
                  <p className="mt-2 flex-1 text-xs text-muted">{c.usage_note}{c.last_sync_at ? ` · đồng bộ ${dt(c.last_sync_at)}` : ""}</p>
                  <div className="mt-2 flex items-center justify-between gap-2">{c.verified ? <StatusBadge tone="success">Đã xác minh</StatusBadge> : <StatusBadge tone="neutral">Chưa xác minh</StatusBadge>}<Button size="sm" variant="secondary" icon={<RefreshCw className="h-3.5 w-3.5" />} loading={test.pending} onClick={async () => { const r = await test.run(c); if (r) { toast.push({ tone: r.data.ok ? "success" : "warning", title: r.data.ok ? "Kiểm tra giả lập đạt" : "Chưa đạt", detail: r.data.message }); st.reload(); } }} disabledReason={can("connector.manage") ? null : "Cần quyền quản lý kết nối"}>Kiểm tra (giả lập)</Button></div>
                </div>
              ))}
            </div>
          )}
        </ApiState>
      </Card>
      <div className="space-y-5">
        <Card title="Bảo vệ dữ liệu và quyền riêng tư" icon={<Shield className="h-5 w-5" aria-hidden />}>
          <ApiState state={ps}>
            {(s) => (
              <ul className="space-y-3 text-sm">
                <li className="flex items-center justify-between gap-3 rounded-lg border border-border p-3"><span className="flex items-start gap-2"><MapPin className="mt-0.5 h-5 w-5 text-primary" aria-hidden /><span><b>Vị trí (GPS)</b><span className="block text-xs text-muted">Chỉ ghi nhận tại thời điểm chấm công, không theo dõi liên tục</span></span></span><Toggle label="Vị trí khi chấm công" checked={s.location_mode === "checkin_only"} onChange={(v) => save({ location_mode: v ? "checkin_only" : "off" })} disabled={!can("settings.manage")} disabledReason="Cần quyền quản trị cài đặt" /></li>
                <li className="flex items-center justify-between gap-3 rounded-lg border border-border p-3"><span className="flex items-start gap-2"><Fingerprint className="mt-0.5 h-5 w-5 text-primary" aria-hidden /><span><b>Sinh trắc học</b><span className="block text-xs text-muted">{s.biometric_note}</span></span></span><Toggle label="Sinh trắc học" checked={s.biometric_enabled} onChange={() => undefined} disabled disabledReason="Chưa có kết nối sinh trắc học được xác minh" /></li>
                <li className="flex items-center justify-between gap-3 rounded-lg border border-border p-3"><span className="flex items-start gap-2"><Upload className="mt-0.5 h-5 w-5 text-primary" aria-hidden /><span><b>Xuất dữ liệu (hạn chế)</b><span className="block text-xs text-muted">Chỉ theo quyền, có kiểm soát. {s.watermark_note}</span></span></span><span className="flex items-center gap-2"><StatusBadge tone="info">Gắn watermark</StatusBadge><Toggle label="Xuất hạn chế" checked={s.restricted_export} onChange={() => undefined} disabled disabledReason="Bắt buộc theo chính sách; không tắt được" /></span></li>
              </ul>
            )}
          </ApiState>
        </Card>
        <Card title="Thông báo và cảnh báo" icon={<Bell className="h-5 w-5" aria-hidden />} subtitle="Thông báo không chứa số tiền hay dữ liệu cá nhân">
          {ps.data ? (
            <div className="space-y-2">
              <Checkbox label="Cảnh báo truy cập bất thường" checked={ps.data.notify_access_anomaly} onChange={(v) => save({ notify_access_anomaly: v })} disabled={!can("settings.manage") || patch.pending} />
              <Checkbox label="Thông báo kết nối (thành công / lỗi)" checked={ps.data.notify_connector} onChange={(v) => save({ notify_connector: v })} disabled={!can("settings.manage") || patch.pending} />
              <Checkbox label="Nhắc retention định kỳ" checked={ps.data.notify_retention} onChange={(v) => save({ notify_retention: v })} disabled={!can("settings.manage") || patch.pending} />
              {!can("settings.manage") ? <p className="text-xs text-muted">Chỉ IT/quản trị cài đặt được thay đổi.</p> : null}
            </div>
          ) : null}
        </Card>
      </div>
      <Modal open={addOpen} onClose={() => setAddOpen(false)} title="Thêm kết nối nguồn" size="sm" footer={<><Button onClick={() => setAddOpen(false)}>Huỷ</Button><Button variant="primary" loading={add.pending} disabledReason={form.name.trim().length < 3 || form.provider.trim().length < 2 ? "Nhập tên và nhà cung cấp" : null} onClick={async () => { const r = await add.run(form); if (r) { toast.push({ tone: "success", title: "Đã thêm kết nối (chưa xác minh, chỉ giả lập)" }); setAddOpen(false); st.reload(); } }}>Thêm</Button></>}>
        <div className="space-y-3">
          <Field label="Loại" htmlFor="cn-kind"><Select id="cn-kind" value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>{[["attendance_device", "Máy chấm công"], ["csv_import", "Nhập CSV"], ["erp", "Kế toán / ERP"], ["crm", "CRM"], ["sso", "SSO"], ["bank_file", "Tệp ngân hàng"], ["lms", "LMS"]].map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select></Field>
          <Field label="Tên" htmlFor="cn-name" required><Input id="cn-name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="Nhà cung cấp" htmlFor="cn-prov" required><Input id="cn-prov" value={form.provider} onChange={(e) => setForm({ ...form, provider: e.target.value })} /></Field>
          <Field label="Chế độ" htmlFor="cn-mode" hint="Chế độ chạy thật chỉ bật sau khi xác minh capability và hợp đồng"><Select id="cn-mode" value={form.mode} onChange={(e) => setForm({ ...form, mode: e.target.value })}><option value="mock">Giả lập</option><option value="file">Tệp</option></Select></Field>
        </div>
      </Modal>
    </div>
  );
}

function RetentionTab() {
  const { can, canAny } = useSession();
  const toast = useToast();
  const rules = useApi<Rule[]>("/retention-rules");
  const holds = useApi<Hold[]>(canAny("privacy.manage", "audit.read") ? "/legal-holds" : null);
  const reqs = useApi<PReq[]>(canAny("privacy.manage", "employee.edit", "audit.read") ? "/privacy-requests" : null);
  const dir = useApi<{ employment_id: string; employee_code: string; full_name: string; status: string }[]>(canAny("privacy.manage", "employee.edit") ? "/directory" : null);
  const [open, setOpen] = React.useState(false);
  const [form, setForm] = React.useState({ employment_id: "", kind: "erasure", reason: "" });
  const [preview, setPreview] = React.useState<PReq | null>(null);
  const [decide, setDecide] = React.useState<PReq | null>(null);
  const [holdOpen, setHoldOpen] = React.useState(false);
  const [hold, setHold] = React.useState({ title: "", reason: "", categories: ["payroll"] as string[] });
  const create = useAction(async (key: string) => api.post<PReq>("/privacy-requests", form, key));
  const dec = useAction(async (key: string, id: string, body: unknown) => api.post<{ result: unknown }>(`/privacy-requests/${id}/decision`, body, key));
  const placeHold = useAction(async (key: string) => api.post("/legal-holds", hold, key));
  const release = useAction(async (key: string, h: Hold, reason: string) => api.post(`/legal-holds/${h.id}/release`, { reason, expected_version: h.version }, key));
  const [releaseH, setReleaseH] = React.useState<Hold | null>(null);
  return (
    <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
      <Card title="Retention (Lưu trữ và vòng đời dữ liệu)" subtitle="Chỉ xoá khi đủ điều kiện; không áp thời hạn mặc định cho mọi loại hồ sơ" icon={<Database className="h-5 w-5" aria-hidden />}>
        <ApiState state={rules}>
          {(rs) => (
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="w-full min-w-[520px] text-sm"><caption className="sr-only">Quy tắc lưu trữ</caption>
                <thead className="bg-table-head"><tr><th scope="col" className="px-3 py-2 text-left">Nhóm dữ liệu</th><th scope="col" className="px-3 py-2 text-left">Thời gian lưu trữ</th><th scope="col" className="px-3 py-2 text-left">Sau khi hết hạn</th></tr></thead>
                <tbody>{rs.map((r) => <tr key={r.id} className="border-t border-border"><td className="px-3 py-2 font-semibold">{r.label}</td><td className="px-3 py-2">{r.retention_text}</td><td className="px-3 py-2">{r.after_expiry}</td></tr>)}</tbody>
              </table>
            </div>
          )}
        </ApiState>
      </Card>
      <Card title="Legal hold" icon={<Lock className="h-5 w-5" aria-hidden />} actions={<Button size="sm" variant="secondary" icon={<Plus className="h-4 w-4" />} onClick={() => setHoldOpen(true)} disabledReason={can("privacy.manage") ? null : "Chỉ người bảo vệ dữ liệu đặt legal hold"}>Đặt legal hold</Button>}>
        {holds.data ? (holds.data.length ? <ul className="divide-y divide-border text-sm">{holds.data.map((h) => <li key={h.id} className="flex items-start justify-between gap-2 py-2"><span><b>{h.title}</b><span className="block text-xs text-muted">{h.reason} · nhóm: {h.categories.join(", ")} · từ {dt(h.placed_at)}</span></span><span className="flex items-center gap-2"><StateBadge state={h.status} />{h.status === "active" ? <Button size="sm" variant="ghost" onClick={() => setReleaseH(h)} disabledReason={can("privacy.manage") ? null : "Cần quyền bảo vệ dữ liệu"}>Gỡ</Button> : null}</span></li>)}</ul> : <p className="text-sm text-muted">Không có legal hold.</p>) : <p className="text-sm text-muted">{canAny("privacy.manage", "audit.read") ? "Đang tải" : "Cần quyền bảo vệ dữ liệu hoặc kiểm toán để xem."}</p>}
      </Card>
      <Card className="xl:col-span-2" title="Yêu cầu dữ liệu cá nhân" subtitle="Tách phần được xoá và phần phải giữ kèm lý do; người bảo vệ dữ liệu duyệt trước khi thực hiện. Không xoá nhật ký kiểm toán và kết quả tính lương." icon={<ShieldCheck className="h-5 w-5" aria-hidden />} actions={<Button size="sm" variant="secondary" icon={<Plus className="h-4 w-4" />} onClick={() => setOpen(true)} disabledReason={canAny("privacy.manage", "employee.edit") ? null : "Cần quyền HR hoặc bảo vệ dữ liệu"}>Tạo yêu cầu</Button>}>
        {reqs.data ? (reqs.data.length ? (
          <ul className="space-y-2">{reqs.data.map((r) => (
            <li key={r.id} className="rounded-lg border border-border p-3 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2"><span><b>{r.employee_code}</b> · {r.kind === "erasure" ? "Xoá dữ liệu" : "Truy cập dữ liệu"} · {dt(r.created_at)}</span><span className="flex items-center gap-2"><StateBadge state={r.status === "pending_approval" ? "pending" : r.status} /><Button size="sm" variant="ghost" onClick={() => setPreview(r)}>Xem phân loại</Button>{r.status === "pending_approval" ? <Button size="sm" variant="secondary" onClick={() => setDecide(r)} disabledReason={r.can_decide ? null : "Người bảo vệ dữ liệu khác người tạo mới duyệt được"}>Duyệt</Button> : null}</span></div>
              <p className="mt-1 text-xs text-muted">{r.preview.filter((i) => i.action === "erase").length} nhóm được xoá · {r.preview.filter((i) => i.action !== "erase").length} nhóm phải giữ/hạn chế</p>
            </li>
          ))}</ul>
        ) : <EmptyState title="Chưa có yêu cầu" />) : <p className="text-sm text-muted">{canAny("privacy.manage", "employee.edit", "audit.read") ? "Đang tải" : "Không có quyền xem."}</p>}
      </Card>
      <Modal open={open} onClose={() => setOpen(false)} title="Tạo yêu cầu dữ liệu cá nhân" size="sm" footer={<><Button onClick={() => setOpen(false)}>Huỷ</Button><Button variant="primary" loading={create.pending} disabledReason={!form.employment_id ? "Chọn hồ sơ" : form.reason.trim().length < 5 ? "Ghi lý do" : null} onClick={async () => { const r = await create.run(); if (r) { setOpen(false); setPreview(r.data); reqs.reload(); } }}>Xem phân loại và gửi duyệt</Button></>}>
        <div className="space-y-3">
          <Field label="Hồ sơ" htmlFor="pr-emp"><Select id="pr-emp" value={form.employment_id} onChange={(e) => setForm({ ...form, employment_id: e.target.value })}><option value="">Chọn</option>{(dir.data ?? []).map((d) => <option key={d.employment_id} value={d.employment_id}>{d.employee_code} · {d.full_name}</option>)}</Select></Field>
          <Field label="Loại yêu cầu" htmlFor="pr-kind"><Select id="pr-kind" value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}><option value="erasure">Xoá dữ liệu</option><option value="access">Truy cập dữ liệu</option></Select></Field>
          <Field label="Lý do" htmlFor="pr-reason" required><Textarea id="pr-reason" rows={2} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} /></Field>
        </div>
      </Modal>
      <Modal open={Boolean(preview)} onClose={() => setPreview(null)} title="Phân loại dữ liệu theo yêu cầu" size="lg">
        {preview ? <PreviewTable items={preview.preview} /> : null}
      </Modal>
      {decide ? <ApprovalDialog open onClose={() => setDecide(null)} pending={dec.pending} subject={{ title: "Duyệt yêu cầu dữ liệu cá nhân", target: `${decide.employee_code} · ${decide.kind === "erasure" ? "xoá" : "truy cập"}`, version: 1, hash: decide.subject_hash, evidence: <PreviewTable items={decide.preview} />, warnings: ["Chỉ các nhóm 'Được xoá' bị xoá; nhật ký kiểm toán và kết quả tính lương được giữ"] }} onDecide={async (d) => { const r = await dec.run(decide.id, d); if (r) { toast.push({ tone: "success", title: d.decision === "approved" ? "Đã duyệt và thực hiện phần được xoá" : "Đã từ chối yêu cầu" }); setDecide(null); reqs.reload(); } }} /> : null}
      <Modal open={holdOpen} onClose={() => setHoldOpen(false)} title="Đặt legal hold" size="sm" footer={<><Button onClick={() => setHoldOpen(false)}>Huỷ</Button><Button variant="primary" loading={placeHold.pending} disabledReason={hold.title.trim().length < 5 || hold.reason.trim().length < 5 || !hold.categories.length ? "Nhập tiêu đề, lý do, nhóm dữ liệu" : null} onClick={async () => { const r = await placeHold.run(); if (r) { setHoldOpen(false); holds.reload(); } }}>Đặt</Button></>}>
        <div className="space-y-3">
          <Field label="Tiêu đề" htmlFor="lh-title" required><Input id="lh-title" value={hold.title} onChange={(e) => setHold({ ...hold, title: e.target.value })} /></Field>
          <Field label="Lý do" htmlFor="lh-reason" required><Textarea id="lh-reason" rows={2} value={hold.reason} onChange={(e) => setHold({ ...hold, reason: e.target.value })} /></Field>
          <fieldset><legend className="mb-1 text-sm font-semibold text-navy">Nhóm dữ liệu</legend>{[["profile", "Hồ sơ"], ["contact", "Liên hệ"], ["time", "Chấm công"], ["payroll", "Lương"], ["sensitive", "Giấy tờ"]].map(([k, l]) => <Checkbox key={k} label={l} checked={hold.categories.includes(k)} onChange={(v) => setHold({ ...hold, categories: v ? [...hold.categories, k] : hold.categories.filter((c) => c !== k) })} />)}</fieldset>
        </div>
      </Modal>
      <ConfirmDialog open={Boolean(releaseH)} onClose={() => setReleaseH(null)} title="Gỡ legal hold" tone="warning" requireReason confirmLabel="Gỡ" loading={release.pending} onConfirm={async (reason) => { if (!releaseH) return; const r = await release.run(releaseH, reason); if (r) { setReleaseH(null); holds.reload(); } }} />
    </div>
  );
}

function PreviewTable({ items }: { items: PReq["preview"] }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <table className="w-full min-w-[520px] text-sm"><caption className="sr-only">Phân loại dữ liệu</caption>
        <thead className="bg-table-head"><tr><th scope="col" className="px-3 py-2 text-left">Nhóm</th><th scope="col" className="px-3 py-2 text-right">Số bản ghi</th><th scope="col" className="px-3 py-2 text-left">Xử lý</th><th scope="col" className="px-3 py-2 text-left">Lý do</th></tr></thead>
        <tbody>{items.map((i) => <tr key={i.category} className="border-t border-border"><td className="px-3 py-2">{i.label}</td><td className="px-3 py-2 text-right tabular-nums">{i.object_count}</td><td className="px-3 py-2"><StatusBadge tone={i.action === "erase" ? "danger" : i.action === "restrict" ? "warning" : "info"}>{i.action === "erase" ? "Được xoá" : i.action === "restrict" ? "Hạn chế truy cập" : "Phải giữ"}</StatusBadge></td><td className="px-3 py-2 text-xs">{i.reason}</td></tr>)}</tbody>
      </table>
    </div>
  );
}

function AuditTab() {
  const { canAny } = useSession();
  const [f, setF] = React.useState({ action: "", object_type: "", outcome: "" });
  const [cursor, setCursor] = React.useState<string | null>(null);
  const [stack, setStack] = React.useState<string[]>([]);
  const st = useApi<AuditRow[]>(canAny("audit.read", "settings.read") ? `/audit-events${qs({ action: f.action || null, object_type: f.object_type || null, outcome: f.outcome || null, cursor, limit: 25 })}` : null);
  const [detail, setDetail] = React.useState<AuditRow | null>(null);
  const change = (patch: Partial<typeof f>) => { setF({ ...f, ...patch }); setCursor(null); setStack([]); };
  return (
    <Card title="Audit (Nhật ký truy cập và thao tác)" subtitle="Ghi nhận và tra cứu lịch sử truy cập, xem, sửa, xuất dữ liệu. Chi tiết đã che." icon={<ShieldCheck className="h-5 w-5" aria-hidden />} actions={<ExportButton kind="audit_events" label="Xuất audit" sensitive variant="secondary" disabledReason={canAny("audit.read") ? null : "Chỉ kiểm toán/bảo vệ dữ liệu được xuất nhật ký"} />}>
      <div className="mb-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
        <Field label="Hành động bắt đầu bằng" htmlFor="au-action"><Input id="au-action" value={f.action} onChange={(e) => change({ action: e.target.value })} placeholder="report., agent., access." /></Field>
        <Field label="Đối tượng" htmlFor="au-obj"><Select id="au-obj" value={f.object_type} onChange={(e) => change({ object_type: e.target.value })}><option value="">Tất cả</option>{["employment", "report_export", "agent_run", "connector", "access_grant", "automation_freeze", "privacy_request", "payroll_run", "approval_request"].map((o) => <option key={o} value={o}>{o}</option>)}</Select></Field>
        <Field label="Kết quả" htmlFor="au-out"><Select id="au-out" value={f.outcome} onChange={(e) => change({ outcome: e.target.value })}><option value="">Tất cả</option><option value="allowed">Cho phép</option><option value="denied">Từ chối</option></Select></Field>
      </div>
      <MetaBar meta={st.meta} />
      <ApiState state={st}>
        {(rows) => rows.length ? (
          <>
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="w-full min-w-[760px] text-sm"><caption className="sr-only">Nhật ký kiểm toán</caption>
                <thead className="bg-table-head"><tr><th scope="col" className="px-3 py-2 text-left">Thời gian</th><th scope="col" className="px-3 py-2 text-left">Người thực hiện</th><th scope="col" className="px-3 py-2 text-left">Hành động</th><th scope="col" className="px-3 py-2 text-left">Đối tượng</th><th scope="col" className="px-3 py-2 text-left">Kết quả</th><th scope="col" className="px-3 py-2 text-left">Chi tiết</th></tr></thead>
                <tbody>{rows.map((r) => <tr key={r.id} className="border-t border-border"><td className="whitespace-nowrap px-3 py-2 text-xs">{dt(r.occurred_at)}</td><td className="px-3 py-2">{r.actor_name ?? "N/A"}{r.actor_type !== "user" ? <span className="ml-1 text-xs text-muted">({r.actor_type === "agent" ? "AI" : "hệ thống"})</span> : null}</td><td className="px-3 py-2 font-mono text-xs">{r.action}</td><td className="px-3 py-2 text-xs">{r.object_type}</td><td className="px-3 py-2"><StatusBadge tone={r.outcome === "denied" ? "danger" : "success"}>{r.outcome === "denied" ? "Từ chối" : "Cho phép"}</StatusBadge></td><td className="px-3 py-2"><Button size="sm" variant="link" onClick={() => setDetail(r)}>Xem (đã che)</Button></td></tr>)}</tbody>
              </table>
            </div>
            <div className="mt-2 flex justify-end gap-2">
              <Button size="sm" onClick={() => { const prev = [...stack]; const c = prev.pop() ?? null; setStack(prev); setCursor(c); }} disabledReason={stack.length ? null : "Đang ở trang đầu"}>Trang trước</Button>
              <Button size="sm" onClick={() => { if (st.page?.next_cursor) { setStack([...stack, cursor ?? ""]); setCursor(st.page.next_cursor); } }} disabledReason={st.page?.next_cursor ? null : "Không còn trang sau"}>Trang sau</Button>
            </div>
          </>
        ) : <EmptyState title="Không có sự kiện phù hợp bộ lọc" />}
      </ApiState>
      <Modal open={Boolean(detail)} onClose={() => setDetail(null)} title="Chi tiết sự kiện (đã che)" size="md">
        {detail ? <div className="space-y-2 text-sm"><p>{detail.summary}</p><p className="font-mono text-xs">{detail.object_type} · {detail.object_id}</p><pre className="max-h-64 overflow-auto rounded bg-subtle p-2 text-xs">{JSON.stringify({ truoc: detail.before_redacted, sau: detail.after_redacted }, null, 2)}</pre></div> : null}
      </Modal>
    </Card>
  );
}

function OpsTab() {
  const { can } = useSession();
  const toast = useToast();
  const health = useApi<Health>("/ops/health", { pollMs: 10000 });
  const drills = useApi<Drill[]>("/backup-drills");
  const errors = useApi<{ id: string; route: string; message: string; context: unknown; created_at: string }[]>("/client-errors");
  const [corrupt, setCorrupt] = React.useState(false);
  const [jobId, setJobId] = React.useState<string | null>(null);
  const run = useAction(async (key: string) => api.post<{ job_id: string; drill_id: string }>("/backup-drills", { simulate_corruption: corrupt }, key));
  const job = useG7Job(jobId, (j) => { toast.push({ tone: j.result?.passed ? "success" : "warning", title: j.result?.passed ? "Diễn tập đạt: toàn vẹn khớp" : "Diễn tập phát hiện sai lệch" }); drills.reload(); health.reload(); });
  return (
    <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
      <Card title="Sức khoẻ hàng đợi và sự kiện" icon={<Activity className="h-5 w-5" aria-hidden />} actions={<Button size="sm" variant="ghost" icon={<RefreshCw className="h-4 w-4" />} onClick={health.reload}>Làm mới</Button>}>
        <ApiState state={health}>
          {(h) => (
            <div className="space-y-3 text-sm">
              <p className="text-xs text-muted">{h.app.name} phiên bản <b className="text-navy">{h.app.version}</b> · chế độ {h.app.mode === "demo" ? "minh hoạ" : "thật"} · CSDL {h.app.db} · AI {h.app.ai_provider === "demo" ? "tất định (demo)" : h.app.ai_provider}</p>
              <div className="overflow-x-auto rounded-lg border border-border"><table className="w-full text-sm"><caption className="sr-only">Job theo hàng đợi</caption><thead className="bg-table-head"><tr><th scope="col" className="px-3 py-2 text-left">Hàng đợi</th><th scope="col" className="px-3 py-2 text-left">Trạng thái</th><th scope="col" className="px-3 py-2 text-right">Số job</th></tr></thead><tbody>{h.jobs.length ? h.jobs.map((j) => <tr key={`${j.queue}-${j.state}`} className="border-t border-border"><td className="px-3 py-1.5">{j.queue}</td><td className="px-3 py-1.5"><StateBadge state={j.state} /></td><td className="px-3 py-1.5 text-right tabular-nums">{j.n}</td></tr>) : <tr><td colSpan={3} className="px-3 py-2 text-muted">Chưa có job</td></tr>}</tbody></table></div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <Mini label="Lease hết hạn" value={h.expired_leases} bad={h.expired_leases > 0} />
                <Mini label="Outbox chờ phát" value={h.outbox.unpublished} bad={h.outbox.unpublished > 0} />
                <Mini label="Đã phát" value={h.outbox.published} />
                <Mini label="Biên nhận consumer" value={h.outbox.consumer_receipts} />
              </div>
              <p className="text-xs text-muted">{h.outbox.note}. {h.worker_note}.</p>
              <div><p className="font-semibold text-navy">Dead letter ({h.dead_letters.length})</p>{h.dead_letters.length ? <ul className="text-xs">{h.dead_letters.map((d) => <li key={d.id}>{d.source} · {d.error_class} · {dt(d.created_at)}{d.resolved_at ? " · đã xử lý" : ""}</li>)}</ul> : <p className="text-xs text-muted">Không có.</p>}</div>
            </div>
          )}
        </ApiState>
      </Card>
      <Card title="Diễn tập sao lưu và khôi phục" icon={<Database className="h-5 w-5" aria-hidden />} subtitle="Sao lưu nhất quán, khôi phục vào vùng cách ly, kiểm tra toàn vẹn snapshot/ledger/chi trả, đo RPO/RTO thực tế (dữ liệu demo)">
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <Button variant="primary" icon={<Play className="h-4 w-4" />} loading={run.pending || Boolean(jobId && !job?.done)} onClick={async () => { const r = await run.run(); if (r) setJobId(r.data.job_id); }} disabledReason={can("settings.manage") ? null : "Cần quyền quản trị cài đặt (IT)"}>Chạy diễn tập</Button>
          <Checkbox label="Giả lập hỏng một bản ghi để kiểm tra bộ phát hiện" checked={corrupt} onChange={setCorrupt} disabled={!can("settings.manage")} />
          {jobId ? <JobBadge job={job} /> : null}
        </div>
        <ApiState state={drills}>
          {(ds) => ds.length ? (
            <ul className="space-y-2">{ds.slice(0, 5).map((d) => (
              <li key={d.id} className="rounded-lg border border-border p-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2"><span>{dt(d.created_at)}{d.simulate_corruption ? " · có giả lập hỏng" : ""}</span><StatusBadge tone={d.status === "passed" ? "success" : d.status === "failed" ? "danger" : "pending"}>{d.status === "passed" ? "Đạt" : d.status === "failed" ? "Phát hiện sai lệch" : d.status === "running" ? "Đang chạy" : "Trong hàng đợi"}</StatusBadge></div>
                {d.results ? (
                  <>
                    <p className="mt-1 text-xs">RPO đo được: <b>{d.rpo_seconds ?? "N/A"} giây</b> · RTO đo được: <b>{d.rto_ms ?? "N/A"} ms</b> · {d.results.targets.note}</p>
                    <ul className="mt-1 grid grid-cols-1 gap-0.5 text-xs sm:grid-cols-2">{d.results.tables.map((t) => <li key={t.key} className="flex items-center gap-1">{t.ok ? <CheckCircle2 className="h-3.5 w-3.5 text-success" aria-hidden /> : <XCircle className="h-3.5 w-3.5 text-danger" aria-hidden />}{t.label}: {t.restored_count}/{t.source_count}</li>)}</ul>
                    <ul className="mt-1 text-xs">{d.results.invariants.map((i) => <li key={i.key} className={cn(i.ok ? "text-muted" : "text-danger")}>{i.ok ? "Đạt" : "Lỗi"} · {i.label}: {i.detail}</li>)}</ul>
                    <p className="mt-1 text-[11px] italic text-muted">{d.results.scope_note}</p>
                  </>
                ) : null}
              </li>
            ))}</ul>
          ) : <EmptyState title="Chưa diễn tập" description="Chạy diễn tập để đo RPO/RTO thực tế trên dữ liệu demo." />}
        </ApiState>
      </Card>
      <Card className="xl:col-span-2" title="Báo lỗi trình duyệt (đã lọc lương, định danh)" icon={<Bell className="h-5 w-5" aria-hidden />}>
        <ApiState state={errors}>
          {(es) => es.length ? <ul className="divide-y divide-border text-xs">{es.map((e) => <li key={e.id} className="py-1.5"><span className="text-muted">{dt(e.created_at)} · {e.route}</span> · {e.message}</li>)}</ul> : <p className="text-sm text-muted">Chưa có báo lỗi.</p>}
        </ApiState>
      </Card>
    </div>
  );
}

function Mini({ label, value, bad }: { label: string; value: number; bad?: boolean }) {
  return <div className={cn("rounded-lg border p-2 text-center", bad ? "border-warning/40 bg-warning-soft" : "border-border")}><p className="text-[11px] text-muted">{label}</p><p className="font-bold tabular-nums text-navy">{value}</p></div>;
}

