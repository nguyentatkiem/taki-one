"use client";
/**
 * S04 Hồ sơ nhân sự 360: Person tách Employment (tái tuyển hiển thị nhiều quan hệ lao động), phân công theo thời gian,
 * hợp đồng, thu nhập (chỉ khi có quyền), giấy tờ (PII), ngân hàng (chỉ 4 số cuối), lịch sử theo hiệu lực (as_of),
 * thay đổi hồ sơ có hiệu lực từ ngày (không hồi tố, không cấp quyền xem lương cho quản lý mới).
 */
import * as React from "react";
import Link from "next/link";
import { Briefcase, FileText, FolderOpen, History, IdCard, Info, Layers, LayoutGrid, Lock, Pencil, Send, Shield, User } from "lucide-react";
import { AuditTimeline, Button, Card, EmptyState, Field, Input, KeyValue, Modal, Notice, Select, StatusBadge, Tabs, Textarea, useToast } from "@taki/design-system";
import { api, useAction, useApi, useUrlState, qs } from "@/lib/api";
import { useSession } from "@/lib/session";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { Money } from "@/components/common";
import { EMP_TYPE_LABEL, EmployeeSelect, FormError, G1Badge, Redacted, d, positionsFor, useFieldErrors, useReference } from "./g1-shared";

interface Profile {
  employment_id: string; person_id: string; employee_code: string; full_name: string; preferred_name: string | null; status: string; work_status: string; employment_type: string;
  hire_date: string; probation_end: string | null; exit_date: string | null; last_work_date: string | null; work_email: string | null; location: { id: string; name: string } | null;
  unit: { id: string; name: string } | null; position: { id: string; title: string; job_family: string; grade: string | null } | null; manager: { employment_id: string; employee_code: string; full_name: string } | null; fte: string | null; cost_center: string | null;
  personal: { birth_date: string | null; phone: string | null; personal_email: string | null; address: string | null; national_id_masked: string | null };
  bank: { bank_name: string; account_masked: string; status: string; verified: boolean } | null;
  compensation: { base_amount: string | null; allowances: { code: string; label: string; amount: string | null }[]; valid_from: string } | null;
  contract: { id: string; contract_no: string; kind: string; revision: number; status: string; effective_from: string; effective_to: string | null; signed_at: string | null; signature_provider: string | null; signer_name: string | null; base_amount: string | null } | null;
  documents: { id: string; kind: string; title: string; classification: string; status: string; expires_on: string | null }[];
  employments: { employment_id: string; employee_code: string; status: string; hire_date: string; exit_date: string | null; is_current: boolean }[]; other_entities_count: number;
  assignments: { id: string; valid_from: string; valid_to: string | null; unit_name: string; position_title: string | null; manager_name: string | null; cost_center: string | null; fte: string; change_type: string; effective_now: boolean }[];
  onboarding: { case_id: string; status: string; probation_status: string } | null; offboarding: { case_id: string; status: string; last_work_date: string } | null;
  access: { viewer_roles: string[]; scope_mode: string; is_self: boolean; can_see: { pii: boolean; bank: boolean; comp: boolean }; can_edit: boolean; note: string };
  version: number; person_version: number;
}
interface History { as_of: string; effective_on_as_of: { assignment: { unit_name: string; position_title: string | null; manager_name: string | null; cost_center: string | null; fte: string; valid_from: string; valid_to: string | null } | null; contract: { contract_no: string; kind: string; status: string; effective_from: string; effective_to: string | null } | null; compensation: { base_amount: string; valid_from: string } | null }; events: { date: string; kind: string; title: string; detail: string | null; recorded_at: string | null; employment_code: string }[] }

type Tab = "overview" | "contract" | "docs" | "history" | "access";
const KIND_LABEL: Record<string, string> = { probation: "Hợp đồng thử việc", fixed_term: "Hợp đồng xác định thời hạn", indefinite: "Hợp đồng không xác định thời hạn", service: "Hợp đồng dịch vụ", appendix: "Phụ lục hợp đồng" };

function show(v: string | null | undefined, redacted: boolean) {
  if (redacted) return <Redacted />;
  return v ?? <span className="text-muted">Chưa có</span>;
}

function AssignmentModal({ open, onClose, p, onDone }: { open: boolean; onClose: () => void; p: Profile; onDone: () => void }) {
  const toast = useToast();
  const ref = useReference();
  const [f, setF] = React.useState<Record<string, string>>({});
  const fe = useFieldErrors();
  React.useEffect(() => { if (open) { setF({ unit_id: p.unit?.id ?? "", position_id: "", manager_employment_id: "", fte: "", effective_from: "", reason: "" }); fe.clear(); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const act = useAction(async (k) => api.post<{ status: string; impact: { cost_center: { before: string; after: string } | null } }>("/employee-changes", {
    kind: "assignment", employment_id: p.employment_id, effective_from: f.effective_from, reason: f.reason, expected_version: p.version,
    ...(f.unit_id && f.unit_id !== p.unit?.id ? { unit_id: f.unit_id } : {}), ...(f.position_id ? { position_id: f.position_id } : {}),
    ...(f.manager_employment_id ? { manager_employment_id: f.manager_employment_id } : {}), ...(f.fte ? { fte: f.fte } : {})
  }, k), { silent: true });
  React.useEffect(() => { fe.setErr(act.error); }, [act.error]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (k: string, v: string) => setF((x) => ({ ...x, [k]: v }));
  return (
    <Modal open={open} onClose={onClose} title="Gửi yêu cầu thay đổi phân công" size="lg" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={!f.effective_from ? "Chọn ngày hiệu lực" : (f.reason ?? "").trim().length < 5 ? "Ghi lý do tối thiểu 5 ký tự" : null} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: r.data.status === "scheduled" ? "Đã lên lịch thay đổi theo ngày hiệu lực" : "Đã áp dụng thay đổi" }); onDone(); onClose(); } }}>Gửi thay đổi</Button></>}>
      <Notice tone="info">Thay đổi có hiệu lực từ ngày chọn, không hồi tố và không sửa kỳ đã khoá. Quản lý mới thấy hồ sơ từ ngày hiệu lực nhưng không được quyền xem lương hay dữ liệu nhạy cảm trước đó.</Notice>
      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Đơn vị" htmlFor="as-unit" error={fe.f("unit_id")}><Select id="as-unit" value={f.unit_id} onChange={(e) => { set("unit_id", e.target.value); set("position_id", ""); }}>{(ref.data?.units ?? []).map((u) => <option key={u.id} value={u.id}>{u.code} · {u.name}</option>)}</Select></Field>
        <Field label="Vị trí" htmlFor="as-pos" error={fe.f("position_id")}><Select id="as-pos" value={f.position_id} onChange={(e) => set("position_id", e.target.value)}><option value="">Giữ vị trí hiện tại</option>{positionsFor(ref.data, f.unit_id).map((x) => <option key={x.id} value={x.id}>{x.code} · {x.title}</option>)}</Select></Field>
        <Field label="Quản lý trực tiếp" htmlFor="as-mgr" hint="Bỏ trống: theo trưởng đơn vị khi đổi đơn vị, hoặc giữ nguyên" error={fe.f("manager_employment_id")}><EmployeeSelect id="as-mgr" value={f.manager_employment_id} onChange={(v) => set("manager_employment_id", v)} placeholder="Không đổi / theo đơn vị" /></Field>
        <Field label="FTE" htmlFor="as-fte" error={fe.f("fte")}><Select id="as-fte" value={f.fte} onChange={(e) => set("fte", e.target.value)}><option value="">Giữ {p.fte ?? "hiện tại"}</option><option value="1">1</option><option value="0.75">0,75</option><option value="0.5">0,5</option><option value="0.25">0,25</option></Select></Field>
        <Field label="Có hiệu lực từ" htmlFor="as-eff" required error={fe.f("effective_from")}><Input id="as-eff" type="date" value={f.effective_from} onChange={(e) => set("effective_from", e.target.value)} invalid={Boolean(fe.f("effective_from"))} /></Field>
        <Field label="Lý do" htmlFor="as-reason" required error={fe.f("reason")} className="sm:col-span-2"><Textarea id="as-reason" rows={2} value={f.reason} onChange={(e) => set("reason", e.target.value)} /></Field>
      </div>
      <div className="mt-3"><FormError error={fe.err} onReload={() => { onDone(); onClose(); }} /></div>
    </Modal>
  );
}

function ContactModal({ open, onClose, p, onDone }: { open: boolean; onClose: () => void; p: Profile; onDone: () => void }) {
  const toast = useToast();
  const [f, setF] = React.useState<Record<string, string>>({});
  const fe = useFieldErrors();
  React.useEffect(() => { if (open) { setF({ phone: p.personal.phone ?? "", personal_email: p.personal.personal_email ?? "", address: p.personal.address ?? "", preferred_name: p.preferred_name ?? "", reason: "" }); fe.clear(); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const act = useAction(async (k) => api.post("/employee-changes", { kind: "contact", employment_id: p.employment_id, reason: f.reason, expected_version: p.person_version, ...Object.fromEntries(["phone", "personal_email", "address", "preferred_name"].map((x) => [x, f[x] ? f[x] : null])) }, k), { silent: true });
  React.useEffect(() => { fe.setErr(act.error); }, [act.error]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (k: string, v: string) => setF((x) => ({ ...x, [k]: v }));
  return (
    <Modal open={open} onClose={onClose} title="Cập nhật thông tin liên hệ" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={(f.reason ?? "").trim().length < 5 ? "Ghi lý do tối thiểu 5 ký tự" : null} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: "Đã cập nhật thông tin liên hệ" }); onDone(); onClose(); } }}>Lưu thay đổi</Button></>}>
      <div className="grid grid-cols-1 gap-3">
        <Field label="Tên thường gọi" htmlFor="ct-pref" error={fe.f("preferred_name")}><Input id="ct-pref" value={f.preferred_name} onChange={(e) => set("preferred_name", e.target.value)} /></Field>
        <Field label="Điện thoại" htmlFor="ct-phone" error={fe.f("phone")}><Input id="ct-phone" value={f.phone} onChange={(e) => set("phone", e.target.value)} /></Field>
        <Field label="Email cá nhân" htmlFor="ct-email" error={fe.f("personal_email")}><Input id="ct-email" type="email" value={f.personal_email} onChange={(e) => set("personal_email", e.target.value)} /></Field>
        <Field label="Địa chỉ" htmlFor="ct-addr" error={fe.f("address")}><Input id="ct-addr" value={f.address} onChange={(e) => set("address", e.target.value)} /></Field>
        <Field label="Lý do" htmlFor="ct-reason" required error={fe.f("reason")}><Textarea id="ct-reason" rows={2} value={f.reason} onChange={(e) => set("reason", e.target.value)} /></Field>
        <FormError error={fe.err} onReload={() => { onDone(); onClose(); }} />
      </div>
    </Modal>
  );
}

function HistoryTab({ id }: { id: string }) {
  const [asOf, setAsOf] = React.useState("");
  const h = useApi<History>(`/employees/${id}/history${qs({ as_of: asOf || null })}`);
  return (
    <div className="space-y-4">
      <Field label="Xem trạng thái hiệu lực tại ngày" htmlFor="h-asof" className="max-w-xs"><Input id="h-asof" type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} /></Field>
      <ApiState state={h}>
        {(x) => (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
            <Card title={`Hiệu lực tại ${d(x.as_of)}`} icon={<Layers className="h-5 w-5" />}>
              <KeyValue items={[
                { label: "Đơn vị", value: x.effective_on_as_of.assignment?.unit_name ?? "Ngoài thời gian làm việc" },
                { label: "Vị trí", value: x.effective_on_as_of.assignment?.position_title ?? "N/A" },
                { label: "Quản lý trực tiếp", value: x.effective_on_as_of.assignment?.manager_name ?? "N/A" },
                { label: "Cost center", value: x.effective_on_as_of.assignment?.cost_center ?? "N/A" },
                { label: "Hợp đồng", value: x.effective_on_as_of.contract ? `${x.effective_on_as_of.contract.contract_no}` : "N/A" },
                { label: "Lương cơ bản", value: h.meta?.redacted_fields?.includes("compensation_history") ? <Redacted /> : <Money value={x.effective_on_as_of.compensation?.base_amount ?? null} /> }
              ]} />
            </Card>
            <Card title="Dòng thời gian thay đổi" subtitle="Theo ngày hiệu lực" icon={<History className="h-5 w-5" />}>
              {x.events.length ? <AuditTimeline items={x.events.map((e) => ({ at: d(e.date), title: e.title, detail: [e.detail, e.employment_code].filter(Boolean).join(" · "), tone: e.kind === "compensation" ? "warning" as const : e.kind === "employment" ? "success" as const : undefined }))} /> : <EmptyState title="Chưa có thay đổi" />}
              {h.meta?.redacted_fields?.includes("compensation_history") ? <p className="mt-3 text-xs text-muted"><Lock className="mr-1 inline h-3 w-3" aria-hidden />Lịch sử thu nhập không hiển thị theo quyền của bạn.</p> : null}
            </Card>
          </div>
        )}
      </ApiState>
    </div>
  );
}

export function Employee360Screen({ id }: { id: string }) {
  const { can } = useSession();
  const state = useApi<Profile>(`/employees/${id}`);
  const [url, setUrl] = useUrlState({ tab: "overview" });
  const [assignOpen, setAssignOpen] = React.useState(false);
  const [contactOpen, setContactOpen] = React.useState(false);
  const tab = url.tab as Tab;
  return (
    <div>
      <PageHeader title="Hồ sơ nhân sự 360" breadcrumb={[{ href: "/employees", label: "Danh sách nhân sự" }, { href: `/employees/${id}`, label: state.data ? `${state.data.employee_code} ${state.data.full_name}` : "Hồ sơ" }]} />
      <ApiState state={state}>
        {(p) => {
          const red = (k: string) => Boolean(state.meta?.redacted_fields?.includes(k));
          const editReason = !can("employee.edit") ? "Cần quyền sửa hồ sơ nhân sự" : p.status === "ended" ? "Hồ sơ đã kết thúc quan hệ lao động" : null;
          return (
            <div className="space-y-5">
              <Card bodyClassName="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-4">
                  <span aria-hidden className="flex h-16 w-16 items-center justify-center rounded-full bg-primary-soft text-2xl font-extrabold text-primary sm:h-20 sm:w-20">{p.full_name.split(" ").pop()?.[0]}</span>
                  <div>
                    <div className="flex flex-wrap items-center gap-2"><h2 className="text-2xl font-extrabold text-navy">{p.full_name}</h2><StatusBadge tone="info" icon={false}>{p.employee_code}</StatusBadge></div>
                    <p className="text-sm text-text">{p.position?.title ?? "Chưa có vị trí"}{p.employment_type ? ` · ${EMP_TYPE_LABEL[p.employment_type] ?? p.employment_type}` : ""}</p>
                    <p className="text-sm text-muted">{p.unit?.name ?? "N/A"} | {p.location?.name ?? "N/A"}</p>
                    <div className="mt-1 flex flex-wrap gap-1"><G1Badge state={p.status} />{p.work_status !== "official" ? <G1Badge state={p.work_status} /> : null}</div>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button variant="primary" icon={<Pencil className="h-4 w-4" />} onClick={() => setContactOpen(true)} disabledReason={editReason ?? (p.access.can_see.pii && can("pii.read") ? null : "Cập nhật liên hệ cần quyền xem dữ liệu cá nhân")}>Cập nhật hồ sơ</Button>
                  <Button icon={<Send className="h-4 w-4" />} onClick={() => setAssignOpen(true)} disabledReason={editReason}>Gửi yêu cầu thay đổi</Button>
                  <Button icon={<History className="h-4 w-4" />} onClick={() => setUrl({ tab: "history" })}>Xem lịch sử</Button>
                </div>
              </Card>
              <MetaBar meta={state.meta} onRefresh={state.reload} />
              <Tabs<Tab> value={tab} onChange={(v) => setUrl({ tab: v })} tabs={[{ key: "overview", label: <><LayoutGrid className="h-4 w-4" aria-hidden />Tổng quan</> }, { key: "contract", label: <><FileText className="h-4 w-4" aria-hidden />Hợp đồng</> }, { key: "docs", label: <><FolderOpen className="h-4 w-4" aria-hidden />Hồ sơ</> }, { key: "history", label: <><History className="h-4 w-4" aria-hidden />Lịch sử</> }, { key: "access", label: <><Shield className="h-4 w-4" aria-hidden />Quyền</> }]} />
              {tab === "overview" ? (
                <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
                  <div className="space-y-5">
                    <Card title="Thông tin cá nhân" icon={<User className="h-5 w-5" />}>
                      <KeyValue items={[
                        { label: "Họ và tên", value: p.full_name }, { label: "Mã nhân sự", value: p.employee_code },
                        { label: "Ngày sinh", value: show(p.personal.birth_date ? d(p.personal.birth_date) : null, red("birth_date")) },
                        { label: "Email công việc", value: p.work_email ?? "N/A" },
                        { label: "Số điện thoại", value: show(p.personal.phone, red("phone")) },
                        { label: "Địa điểm làm việc", value: p.location?.name ?? "N/A" },
                        { label: "Ngày vào", value: d(p.hire_date) },
                        ...(p.probation_end ? [{ label: "Kết thúc thử việc", value: d(p.probation_end) }] : []),
                        ...(p.last_work_date ? [{ label: "Ngày làm cuối", value: d(p.last_work_date) }] : [])
                      ]} />
                    </Card>
                    <Card title="Thông tin tài khoản và định danh" icon={<IdCard className="h-5 w-5" />}>
                      <KeyValue items={[
                        { label: "Tài khoản ngân hàng", value: red("bank") ? <Redacted /> : p.bank ? <span className="inline-flex items-center gap-2"><span className="tabular-nums">{p.bank.account_masked}</span><span className="text-xs font-normal text-muted">{p.bank.bank_name}</span>{p.bank.verified ? <StatusBadge tone="success">Đã xác thực</StatusBadge> : <StatusBadge tone="warning">Chờ xác minh</StatusBadge>}</span> : "Chưa có" },
                        { label: "Số định danh cá nhân", value: show(p.personal.national_id_masked, red("national_id_masked")) }
                      ]} />
                      <p className="mt-2 text-xs text-muted">Hệ thống chỉ lưu token và 4 số cuối tài khoản; số định danh luôn ở dạng che.</p>
                    </Card>
                    {p.employments.length > 1 || p.other_entities_count ? (
                      <Card title="Quan hệ lao động của người này" subtitle="Một người, nhiều quan hệ lao động (tái tuyển giữ lịch sử cũ)">
                        <ul className="space-y-2 text-sm">{p.employments.map((e) => <li key={e.employment_id} className="flex flex-wrap items-center justify-between gap-2"><span>{e.is_current ? <b>{e.employee_code}</b> : <Link className="text-primary hover:underline" href={`/employees/${e.employment_id}`}>{e.employee_code}</Link>} · từ {d(e.hire_date)}{e.exit_date ? ` đến ${d(e.exit_date)}` : ""}</span><G1Badge state={e.status} /></li>)}</ul>
                        {p.other_entities_count ? <p className="mt-2 text-xs text-muted">Có {p.other_entities_count} quan hệ lao động ở pháp nhân khác (xem khi chọn pháp nhân đó).</p> : null}
                      </Card>
                    ) : null}
                  </div>
                  <div className="space-y-5">
                    <Card title="Hợp đồng hiện tại" icon={<FileText className="h-5 w-5" />} actions={<Link className="text-sm font-semibold text-primary hover:underline" href={`/contracts${p.contract ? `?id=${p.contract.id}` : ""}`}>Xem tất cả hợp đồng</Link>}>
                      {p.contract ? (
                        <div>
                          <div className="flex flex-wrap items-start justify-between gap-2"><div><p className="font-semibold text-navy">{KIND_LABEL[p.contract.kind] ?? p.contract.kind}</p><p className="text-xs text-muted">Số HĐ: {p.contract.contract_no} · bản {p.contract.revision}</p></div><G1Badge state={p.contract.status === "active" ? "effective" : p.contract.status} /></div>
                          <div className="mt-3 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
                            <div><p className="text-xs text-muted">Ngày ký</p><p className="font-semibold">{p.contract.signed_at ? d(p.contract.signed_at) : "Chưa ký"}</p></div>
                            <div><p className="text-xs text-muted">Hiệu lực từ</p><p className="font-semibold">{d(p.contract.effective_from)}</p></div>
                            <div><p className="text-xs text-muted">Hiệu lực đến</p><p className="font-semibold">{p.contract.effective_to ? d(p.contract.effective_to) : "Không xác định"}</p></div>
                            <div><p className="text-xs text-muted">Lương theo HĐ</p><p className="font-semibold">{red("contract_terms") ? <Redacted /> : <Money value={p.contract.base_amount} />}</p></div>
                          </div>
                        </div>
                      ) : <EmptyState title="Chưa có hợp đồng hiệu lực" description="Tạo hợp đồng ở màn Hợp đồng và hồ sơ lao động." />}
                    </Card>
                    <Card title="Lịch sử vị trí" icon={<Briefcase className="h-5 w-5" />} actions={<button type="button" className="text-sm font-semibold text-primary hover:underline" onClick={() => setUrl({ tab: "history" })}>Xem toàn bộ lịch sử</button>}>
                      <ol className="space-y-3">
                        {p.assignments.slice(0, 5).map((a) => (
                          <li key={a.id} className="flex flex-wrap items-start justify-between gap-2 rounded-md border border-border p-3">
                            <div><p className="text-xs text-muted">{d(a.valid_from)}{a.valid_to ? ` đến ${d(a.valid_to)}` : ""}</p><p className="text-sm font-semibold text-navy">{a.change_type}: {a.position_title ?? "N/A"}</p><p className="text-xs text-muted">{a.unit_name} · quản lý {a.manager_name ?? "không có"} · {a.cost_center ?? "N/A"} · FTE {a.fte.replace(".", ",")}</p></div>
                            {a.effective_now ? <G1Badge state="effective" label="Có hiệu lực" /> : a.valid_from > (state.meta?.as_of ?? "") ? <G1Badge state="scheduled" /> : <G1Badge state="ended" label="Đã kết thúc" />}
                          </li>
                        ))}
                      </ol>
                    </Card>
                    <Card title="Thu nhập" icon={<Lock className="h-5 w-5" />}>
                      {red("compensation") ? <p className="text-sm text-muted"><Redacted label="Đã ẩn theo quyền: chỉ C&B/người duyệt có quyền xem lương" /></p> : p.compensation ? (
                        <KeyValue items={[{ label: "Lương cơ bản", value: <Money value={p.compensation.base_amount} /> }, ...p.compensation.allowances.map((a) => ({ label: a.label, value: <Money value={a.amount} /> })), { label: "Hiệu lực từ", value: d(p.compensation.valid_from) }]} />
                      ) : <p className="text-sm text-muted">Chưa có cơ cấu thu nhập hiệu lực</p>}
                    </Card>
                  </div>
                </div>
              ) : tab === "contract" ? (
                <Card title="Hợp đồng" icon={<FileText className="h-5 w-5" />}>
                  {p.contract ? <KeyValue items={[{ label: "Số hợp đồng", value: p.contract.contract_no }, { label: "Loại", value: KIND_LABEL[p.contract.kind] ?? p.contract.kind }, { label: "Trạng thái", value: <G1Badge state={p.contract.status} /> }, { label: "Người ký", value: p.contract.signer_name ?? "N/A" }, { label: "Nguồn ký", value: p.contract.signature_provider === "wet_ink_scan" ? "Ký tay, có bản quét" : p.contract.signature_provider ?? "Chưa ký" }]} /> : <EmptyState title="Chưa có hợp đồng" />}
                  <Link className="mt-3 inline-block text-sm font-semibold text-primary hover:underline" href={`/contracts${p.contract ? `?id=${p.contract.id}` : ""}`}>Mở màn Hợp đồng và hồ sơ lao động</Link>
                </Card>
              ) : tab === "docs" ? (
                <Card title="Giấy tờ" subtitle="Tài liệu hạn chế; mở bằng đường dẫn ngắn hạn sau khi kiểm tra quyền" icon={<FolderOpen className="h-5 w-5" />}>
                  {red("documents") ? <Redacted label="Giấy tờ cá nhân đã ẩn theo quyền" /> : p.documents.length ? <ul className="divide-y divide-border">{p.documents.map((x) => <li key={x.id} className="flex items-center justify-between py-2 text-sm"><span>{x.title}<span className="ml-2 text-xs text-muted">{x.classification}</span></span><G1Badge state={x.status === "pending_review" ? "pending_review" : x.status} label={x.status === "pending_review" ? "Chờ rà soát" : x.status === "valid" ? "Hợp lệ" : undefined} /></li>)}</ul> : <EmptyState title="Chưa có giấy tờ" />}
                </Card>
              ) : tab === "history" ? (
                <HistoryTab id={id} />
              ) : (
                <Card title="Quyền xem hồ sơ này" icon={<Shield className="h-5 w-5" />}>
                  <KeyValue items={[{ label: "Vai trò của bạn", value: p.access.viewer_roles.join(", ") }, { label: "Phạm vi", value: p.access.scope_mode === "entity" ? "Toàn pháp nhân" : p.access.scope_mode === "units" ? "Đơn vị được giao" : "Chỉ bản thân" }, { label: "Dữ liệu cá nhân (PII)", value: p.access.can_see.pii ? "Được xem" : "Ẩn" }, { label: "Ngân hàng (4 số cuối)", value: p.access.can_see.bank ? "Được xem" : "Ẩn" }, { label: "Lương", value: p.access.can_see.comp ? "Được xem" : "Ẩn" }]} />
                  <p className="mt-3 text-sm text-muted">{p.access.note}</p>
                </Card>
              )}
              <AssignmentModal open={assignOpen} onClose={() => setAssignOpen(false)} p={p} onDone={state.reload} />
              <ContactModal open={contactOpen} onClose={() => setContactOpen(false)} p={p} onDone={state.reload} />
            </div>
          );
        }}
      </ApiState>
      <Notice tone="info" className="mt-5"><span className="inline-flex items-start gap-2"><Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />Thông tin ngân hàng và định danh được che; quản lý không mặc nhiên xem dữ liệu nhạy cảm.</span></Notice>
    </div>
  );
}
