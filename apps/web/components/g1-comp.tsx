"use client";
/**
 * S07 Cơ cấu thu nhập và lịch sử lương (chỉ người có quyền xem lương; server trả 403 cho quản lý/IT).
 * Lịch sử theo hiệu lực, đoạn hiệu lực trong tháng (thay lương giữa kỳ), đề xuất → gửi duyệt khoá hash → người duyệt cuối.
 * Chồng hiệu lực trái phép bị chặn ở server (TEMPORAL_OVERLAP) và hiển thị khoảng xung đột.
 */
import * as React from "react";
import { Briefcase, Calculator, Coins, Copy, Info, Layers, Pencil, Plus, Send, Sparkles, Trash2, User, Users, Wallet } from "lucide-react";
import { Button, Card, ConfirmDialog, EmptyState, Field, Input, KeyValue, Modal, Notice, Select, StatusBadge, Textarea, useToast } from "@taki/design-system";
import { api, useAction, useApi, useUrlState, qs } from "@/lib/api";
import { useSession } from "@/lib/session";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { ApprovalDialog, Money } from "@/components/common";
import { moneyFull } from "@/lib/format";
import { FormError, G1Badge, d, useFieldErrors } from "./g1-shared";

interface Allow { code: string; label: string; amount: string | null; taxable: boolean; insurable: boolean; prorate: boolean }
interface Rev { id: string; base_amount: string | null; allowances: Allow[]; allowances_total: string; contract_total: string; valid_from: string; valid_to: string | null; status: string; display_state: string; reason: string | null; approval_hash: string | null; approved_by_name: string | null; approved_at: string | null; created_by_name: string | null; created_at: string | null; version: number; approval: { id: string; state: string; subject_hash: string } | null }
interface Detail {
  employee: { employment_id: string; employee_code: string; full_name: string; position_title: string | null; unit_name: string | null; status: string } | null; as_of: string;
  current: Rev | null; summary: { base_amount: string | null; allowances_total: string; variable_expected: string; variable_note: string; contract_total: string | null; expected_total: string; period: string } | null;
  concepts_note: string; components: { code: string; label: string; type: string; amount: string | null; taxable: boolean; insurable: boolean; prorate: boolean; valid_from: string; valid_to: string | null }[];
  segments: { from: string; to: string; revision_id: string; base_amount: string | null }[]; revisions: Rev[]; pending: string[];
}
interface ListRow { employment_id: string; employee_code: string; full_name: string; unit_name: string | null; position_title: string | null; base_amount: string | null; pending_changes: number }

const TYPE_LABEL: Record<string, [string, "info" | "success" | "ai"]> = { base: ["Lương", "info"], allowance: ["Phụ cấp", "success"], variable: ["Khoản biến đổi", "ai"] };
const prevDay = (dt: string) => new Date(Date.parse(`${dt}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

function ProposeModal({ open, onClose, det, onDone }: { open: boolean; onClose: () => void; det: Detail; onDone: () => void }) {
  const toast = useToast();
  const [base, setBase] = React.useState("");
  const [rows, setRows] = React.useState<Allow[]>([]);
  const [from, setFrom] = React.useState("");
  const [to, setTo] = React.useState("");
  const [reason, setReason] = React.useState("");
  const fe = useFieldErrors();
  React.useEffect(() => { if (open) { setBase(det.current?.base_amount ?? ""); setRows((det.current?.allowances ?? []).map((a) => ({ ...a, amount: a.amount ?? "0" }))); setFrom(""); setTo(""); setReason(""); fe.clear(); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const act = useAction(async (k) => api.post<Rev>("/compensation-changes", { employment_id: det.employee!.employment_id, base_amount: base, allowances: rows.map((r) => ({ code: r.code, label: r.label, amount: r.amount ?? "0", taxable: r.taxable, insurable: r.insurable, prorate: r.prorate })), valid_from: from, ...(to ? { valid_to: to } : {}), reason }, k), { silent: true });
  React.useEffect(() => { fe.setErr(act.error); }, [act.error]); // eslint-disable-line react-hooks/exhaustive-deps
  const setRow = (i: number, patch: Partial<Allow>) => setRows((x) => x.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <Modal open={open} onClose={onClose} title={`Đề xuất điều chỉnh ${det.employee?.employee_code ?? ""}`} size="lg" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={!base ? "Nhập lương cơ bản" : !from ? "Chọn ngày hiệu lực" : reason.trim().length < 5 ? "Ghi lý do tối thiểu 5 ký tự" : null} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: "Đã tạo bản nháp; gửi duyệt để khoá phiên bản" }); onDone(); onClose(); } }}>Tạo bản nháp</Button></>}>
      <Notice tone="info">Bản mới có hiệu lực từ ngày chọn; khi được duyệt, bản đang áp dụng đóng tại ngày đó (giữ lịch sử, không ghi đè). Không nhận ngày thuộc kỳ đã khoá hoặc chồng với đề xuất khác.</Notice>
      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label="Lương cơ bản (VND)" htmlFor="cp-base" required error={fe.f("base_amount")}><Input id="cp-base" inputMode="numeric" value={base} onChange={(e) => setBase(e.target.value.replace(/[^\d]/g, ""))} /></Field>
        <Field label="Hiệu lực từ" htmlFor="cp-from" required error={fe.f("valid_from")}><Input id="cp-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} invalid={Boolean(fe.f("valid_from"))} /></Field>
        <Field label="Hiệu lực đến (tuỳ chọn)" htmlFor="cp-to" error={fe.f("valid_to")}><Input id="cp-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
      </div>
      <fieldset className="mt-3 rounded-lg border border-border p-3">
        <legend className="px-1 text-sm font-semibold text-navy">Phụ cấp</legend>
        {rows.map((r, i) => (
          <div key={i} className="mb-2 grid grid-cols-2 items-end gap-2 sm:grid-cols-[1fr_1.4fr_1fr_auto_auto_auto]">
            <Field label="Mã" htmlFor={`al-c-${i}`}><Input id={`al-c-${i}`} value={r.code} onChange={(e) => setRow(i, { code: e.target.value.toUpperCase() })} /></Field>
            <Field label="Tên" htmlFor={`al-l-${i}`}><Input id={`al-l-${i}`} value={r.label} onChange={(e) => setRow(i, { label: e.target.value })} /></Field>
            <Field label="Số tiền" htmlFor={`al-a-${i}`}><Input id={`al-a-${i}`} inputMode="numeric" value={r.amount ?? ""} onChange={(e) => setRow(i, { amount: e.target.value.replace(/[^\d]/g, "") })} /></Field>
            <label className="flex items-center gap-1 pb-2 text-xs"><input type="checkbox" checked={r.taxable} onChange={(e) => setRow(i, { taxable: e.target.checked })} />Chịu thuế</label>
            <label className="flex items-center gap-1 pb-2 text-xs"><input type="checkbox" checked={r.insurable} onChange={(e) => setRow(i, { insurable: e.target.checked })} />Đóng BH</label>
            <Button size="sm" variant="ghost" aria-label={`Xoá phụ cấp ${r.label}`} icon={<Trash2 className="h-4 w-4" />} onClick={() => setRows((x) => x.filter((_, j) => j !== i))} />
          </div>
        ))}
        <Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => setRows((x) => [...x, { code: "ALW_", label: "", amount: "0", taxable: true, insurable: false, prorate: false }])}>Thêm phụ cấp</Button>
        <p className="mt-2 text-xs text-muted">Cờ chịu thuế/đóng BH là phân loại của khoản; thuế và nền BH cuối cùng xác định theo hồ sơ quy tắc.</p>
      </fieldset>
      <Field label="Lý do" htmlFor="cp-reason" required error={fe.f("reason")} className="mt-3"><Textarea id="cp-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      <div className="mt-3"><FormError error={fe.err} /></div>
    </Modal>
  );
}

function CompareModal({ open, onClose, revs }: { open: boolean; onClose: () => void; revs: Rev[] }) {
  const [a, setA] = React.useState("");
  const [b, setB] = React.useState("");
  React.useEffect(() => { if (open) { setA(revs[1]?.id ?? ""); setB(revs[0]?.id ?? ""); } }, [open, revs]);
  const ra = revs.find((r) => r.id === a);
  const rb = revs.find((r) => r.id === b);
  const codes = [...new Set([...(ra?.allowances ?? []), ...(rb?.allowances ?? [])].map((x) => x.code))];
  const label = (r: Rev) => `${d(r.valid_from)} - ${r.valid_to ? d(prevDay(r.valid_to)) : "nay"} · ${r.display_state}`;
  return (
    <Modal open={open} onClose={onClose} title="So sánh phiên bản cơ cấu thu nhập" size="lg">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Phiên bản A" htmlFor="cmp-a"><Select id="cmp-a" value={a} onChange={(e) => setA(e.target.value)}>{revs.map((r) => <option key={r.id} value={r.id}>{label(r)}</option>)}</Select></Field>
        <Field label="Phiên bản B" htmlFor="cmp-b"><Select id="cmp-b" value={b} onChange={(e) => setB(e.target.value)}>{revs.map((r) => <option key={r.id} value={r.id}>{label(r)}</option>)}</Select></Field>
      </div>
      {ra && rb ? (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-sm">
            <caption className="sr-only">So sánh hai phiên bản</caption>
            <thead className="bg-table-head text-left"><tr><th className="px-3 py-2">Thành phần</th><th className="px-3 py-2 text-right">A</th><th className="px-3 py-2 text-right">B</th></tr></thead>
            <tbody>
              <tr className="border-t border-border"><td className="px-3 py-2">Lương cơ bản</td><td className="px-3 py-2 text-right"><Money value={ra.base_amount} /></td><td className={`px-3 py-2 text-right ${ra.base_amount !== rb.base_amount ? "font-bold text-primary" : ""}`}><Money value={rb.base_amount} /></td></tr>
              {codes.map((c) => { const x = ra.allowances.find((y) => y.code === c); const y = rb.allowances.find((z) => z.code === c); return <tr key={c} className="border-t border-border"><td className="px-3 py-2">{x?.label ?? y?.label}</td><td className="px-3 py-2 text-right">{x ? <Money value={x.amount} /> : "Không có"}</td><td className={`px-3 py-2 text-right ${x?.amount !== y?.amount ? "font-bold text-primary" : ""}`}>{y ? <Money value={y.amount} /> : "Không có"}</td></tr>; })}
              <tr className="border-t border-border bg-subtle font-semibold"><td className="px-3 py-2">Tổng lương hợp đồng</td><td className="px-3 py-2 text-right"><Money value={ra.contract_total} /></td><td className="px-3 py-2 text-right"><Money value={rb.contract_total} /></td></tr>
              <tr className="border-t border-border"><td className="px-3 py-2">Khoảng hiệu lực</td><td className="px-3 py-2 text-right">{label(ra)}</td><td className="px-3 py-2 text-right">{label(rb)}</td></tr>
            </tbody>
          </table>
        </div>
      ) : <EmptyState title="Chưa đủ phiên bản để so sánh" />}
    </Modal>
  );
}

export function CompensationScreen() {
  const { can, session } = useSession();
  const toast = useToast();
  const [url, setUrl] = useUrlState({ emp: "", q: "", as_of: "" });
  const list = useApi<ListRow[]>(`/compensation${qs({ q: url.q || null, limit: 200 })}`);
  const emp = url.emp || list.data?.find((r) => r.employee_code === "NV001")?.employment_id || list.data?.[0]?.employment_id || "";
  const det = useApi<Detail>(emp ? `/compensation/${emp}${qs({ as_of: url.as_of || null })}` : null);
  const [modal, setModal] = React.useState<"propose" | "compare" | null>(null);
  const [approveRev, setApproveRev] = React.useState<Rev | null>(null);
  const [cancelRev, setCancelRev] = React.useState<Rev | null>(null);
  const submit = useAction(async (k, r: Rev) => api.post<Rev>(`/compensation-changes/${r.id}/submit`, { expected_version: r.version }, k));
  const approve = useAction(async (k, r: Rev, b: { decision: string; reason: string; expected_subject_hash: string }) => api.post(`/compensation-changes/${r.id}/approve`, b, k));
  const cancel = useAction(async (k, r: Rev, reason: string) => api.post(`/compensation-changes/${r.id}/cancel`, { expected_version: r.version, reason }, k));
  const reload = () => { det.reload(); list.reload(); };
  const draft = det.data?.revisions.find((r) => r.status === "draft") ?? null;
  return (
    <div>
      <PageHeader title="Cơ cấu thu nhập và lịch sử lương" subtitle="Quản lý lương vị trí, phụ cấp và khoản biến đổi theo khoảng hiệu lực."
        actions={<>
          <Button icon={<Pencil className="h-4 w-4" />} onClick={() => setModal("propose")} disabledReason={!can("comp.propose") ? "Cần quyền đề xuất thu nhập (C&B)" : !det.data?.employee ? "Chọn nhân sự" : null}>Đề xuất điều chỉnh</Button>
          <Button icon={<Copy className="h-4 w-4" />} onClick={() => setModal("compare")} disabledReason={(det.data?.revisions.length ?? 0) < 2 ? "Cần ít nhất 2 phiên bản" : null}>So sánh phiên bản</Button>
          <Button variant="primary" icon={<Send className="h-4 w-4" />} loading={submit.pending} disabledReason={!can("comp.propose") ? "Cần quyền đề xuất thu nhập" : !draft ? "Không có bản nháp để gửi duyệt" : null} onClick={async () => { if (!draft) return; const r = await submit.run(draft); if (r) toast.push({ tone: "success", title: "Đã gửi duyệt; phiên bản đã khoá hash" }); reload(); }}>Gửi duyệt</Button>
        </>} />
      <ApiState state={list}>
        {(rows) => (
          <div className="space-y-5">
            <Card bodyClassName="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-[1.2fr_1fr_1fr_1fr_auto]">
              <div className="flex items-end gap-2">
                <User className="mb-2 h-8 w-8 shrink-0 rounded-lg bg-primary-soft p-1.5 text-primary" aria-hidden />
                <Field label="Nhân sự" htmlFor="cp-emp" className="flex-1"><Select id="cp-emp" value={emp} onChange={(e) => setUrl({ emp: e.target.value })}>{rows.map((r) => <option key={r.employment_id} value={r.employment_id}>{r.employee_code} · {r.full_name}{r.pending_changes ? " (có đề xuất)" : ""}</option>)}</Select></Field>
              </div>
              <div><p className="flex items-center gap-1 text-xs text-muted"><Users className="h-3.5 w-3.5" aria-hidden />Họ và tên</p><p className="font-bold text-navy">{det.data?.employee?.full_name ?? "N/A"}</p></div>
              <div><p className="flex items-center gap-1 text-xs text-muted"><Briefcase className="h-3.5 w-3.5" aria-hidden />Vị trí</p><p className="font-bold text-navy">{det.data?.employee?.position_title ?? "N/A"}</p></div>
              <div><p className="flex items-center gap-1 text-xs text-muted"><Layers className="h-3.5 w-3.5" aria-hidden />Đơn vị</p><p className="font-bold text-navy">{det.data?.employee?.unit_name ?? "N/A"}</p></div>
              <div><p className="text-xs text-muted">Vai trò xem lương</p><StatusBadge tone="neutral" icon={false}>{session?.current?.role_labels.join(", ")}</StatusBadge></div>
            </Card>
            {emp ? (
              <ApiState state={det}>
                {(x) => {
                  const pendingRev = x.revisions.find((r) => r.status === "pending");
                  return (
                    <div className="space-y-5">
                      <MetaBar meta={det.meta} onRefresh={reload} />
                      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
                        <Card title="Tổng quan cơ cấu thu nhập (dự kiến)" icon={<Layers className="h-5 w-5" />} actions={x.current ? <StatusBadge tone="neutral" icon={false}>Hiệu lực: {d(x.current.valid_from)} - {x.current.valid_to ? d(prevDay(x.current.valid_to)) : "nay"}</StatusBadge> : null}>
                          {x.summary ? (
                            <div className="grid grid-cols-2 items-stretch gap-3 md:grid-cols-[1fr_auto_1fr_auto_1fr_auto_1fr]">
                              <div className="rounded-lg bg-primary-soft p-3"><Wallet className="h-5 w-5 text-primary" aria-hidden /><p className="mt-1 text-sm text-text">Lương cơ bản</p><p className="text-xl font-extrabold text-navy"><Money value={x.summary.base_amount} /></p></div>
                              <span className="hidden self-center text-xl text-muted md:block" aria-hidden>+</span>
                              <div className="rounded-lg bg-success-soft p-3"><Coins className="h-5 w-5 text-success" aria-hidden /><p className="mt-1 text-sm text-text">Phụ cấp</p><p className="text-xl font-extrabold text-navy"><Money value={x.summary.allowances_total} /></p></div>
                              <span className="hidden self-center text-xl text-muted md:block" aria-hidden>+</span>
                              <div className="rounded-lg bg-ai-soft p-3"><Sparkles className="h-5 w-5 text-ai" aria-hidden /><p className="mt-1 text-sm text-text">Khoản biến đổi (dự kiến)</p><p className="text-xl font-extrabold text-navy"><Money value={x.summary.variable_expected} /></p></div>
                              <span className="hidden self-center text-xl text-muted md:block" aria-hidden>=</span>
                              <div className="rounded-lg border-2 border-primary p-3"><Calculator className="h-5 w-5 text-primary" aria-hidden /><p className="mt-1 text-sm text-text">Tổng thu nhập (dự kiến)</p><p className="text-xl font-extrabold text-primary"><Money value={x.summary.expected_total} /></p></div>
                            </div>
                          ) : <EmptyState title="Chưa có cơ cấu thu nhập hiệu lực" description="Tạo đề xuất điều chỉnh để thiết lập." />}
                          {x.summary ? <p className="mt-2 text-xs text-muted">{x.summary.variable_note}. Lương hợp đồng (cơ bản + phụ cấp): {moneyFull(x.summary.contract_total)}.</p> : null}
                        </Card>
                        <Notice tone="info" title="Lương hợp đồng, thu nhập chịu thuế và nền đóng bảo hiểm là ba khái niệm riêng."><p className="text-sm">{x.concepts_note}</p></Notice>
                      </div>
                      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
                        <Card title="Lịch sử và khoảng hiệu lực cơ cấu thu nhập" actions={<Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => setModal("propose")} disabledReason={can("comp.propose") ? null : "Cần quyền đề xuất thu nhập"}>Thêm phiên bản</Button>}>
                          <ol className="space-y-2">
                            {x.revisions.map((r) => (
                              <li key={r.id} className={`rounded-lg border p-3 ${r.display_state === "effective" ? "border-primary bg-primary-soft/40" : "border-border"}`}>
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div className="flex flex-wrap items-center gap-2"><b className="text-navy">{d(r.valid_from)} - {r.valid_to ? d(prevDay(r.valid_to)) : "không thời hạn"}</b><G1Badge state={r.display_state} /></div>
                                  <div className="flex flex-wrap gap-1.5">
                                    {r.status === "pending" ? <Button size="sm" variant="primary" onClick={() => setApproveRev(r)} disabledReason={!can("comp.approve") ? "Chỉ người duyệt cuối được duyệt" : null}>Duyệt</Button> : null}
                                    {r.status === "draft" ? <Button size="sm" variant="ghost" onClick={() => setCancelRev(r)} disabledReason={can("comp.propose") ? null : "Cần quyền đề xuất"}>Huỷ nháp</Button> : null}
                                  </div>
                                </div>
                                <p className="mt-1 text-sm text-text">Lương: {moneyFull(r.base_amount)} | Phụ cấp: {moneyFull(r.allowances_total)}</p>
                                <p className="text-xs text-muted">{r.reason ?? ""}{r.approved_by_name ? ` · duyệt bởi ${r.approved_by_name}` : ""}{r.approval_hash ? ` · mã duyệt ${r.approval_hash.slice(0, 16)}` : ""}</p>
                              </li>
                            ))}
                          </ol>
                        </Card>
                        <div className="space-y-5">
                          <Card title="Chi tiết phiên bản hiện tại" actions={x.current ? <StatusBadge tone="neutral" icon={false}>Phiên bản v{x.current.version}</StatusBadge> : null}>
                            {x.current ? <KeyValue items={[{ label: "Khoảng hiệu lực", value: `${d(x.current.valid_from)} - ${x.current.valid_to ? d(prevDay(x.current.valid_to)) : "nay"}` }, { label: "Trạng thái", value: <G1Badge state={x.current.display_state} /> }, { label: "Ngày duyệt", value: x.current.approved_at ? d(x.current.approved_at) : "N/A" }, { label: "Người duyệt", value: x.current.approved_by_name ?? "N/A" }, { label: "Người lập", value: x.current.created_by_name ?? "N/A" }]} /> : <EmptyState title="Không có phiên bản hiệu lực" />}
                          </Card>
                          <Card title={`Đoạn hiệu lực trong tháng ${x.as_of.slice(5, 7)}/${x.as_of.slice(0, 4)}`} subtitle="Thay lương giữa tháng được tách đoạn, giữ cả bản cũ và mới">
                            <Field label="Xem theo ngày" htmlFor="cp-asof" className="mb-2"><Input id="cp-asof" type="date" value={url.as_of} onChange={(e) => setUrl({ as_of: e.target.value || null })} /></Field>
                            {x.segments.length ? <ul className="space-y-1 text-sm">{x.segments.map((s) => <li key={s.from} className="flex justify-between gap-2"><span>{d(s.from)} - {d(prevDay(s.to))}</span><b><Money value={s.base_amount} /></b></li>)}</ul> : <p className="text-sm text-muted">Không có đoạn hiệu lực trong tháng</p>}
                          </Card>
                        </div>
                      </div>
                      <Card title="Danh mục thành phần thu nhập" actions={<span className="flex items-center gap-1 text-xs italic text-muted"><Info className="h-3.5 w-3.5" aria-hidden />Thuế và bảo hiểm được xác định theo hồ sơ quy tắc.</span>}>
                        <div className="overflow-x-auto">
                          <table className="w-full text-sm">
                            <caption className="sr-only">Thành phần thu nhập</caption>
                            <thead className="bg-table-head text-left"><tr><th className="px-3 py-2">#</th><th className="px-3 py-2">Thành phần thu nhập</th><th className="px-3 py-2">Loại</th><th className="px-3 py-2 text-right">Số tiền (VND)</th><th className="px-3 py-2">Tính thuế TNCN</th><th className="px-3 py-2">Tham gia BH</th><th className="px-3 py-2">Khoảng hiệu lực</th></tr></thead>
                            <tbody>
                              {x.components.map((c, i) => (
                                <tr key={`${c.code}-${i}`} className="border-t border-border">
                                  <td className="px-3 py-2">{i + 1}</td><td className="px-3 py-2">{c.label}</td>
                                  <td className="px-3 py-2"><StatusBadge tone={TYPE_LABEL[c.type]?.[1] ?? "neutral"} icon={false}>{TYPE_LABEL[c.type]?.[0] ?? c.type}</StatusBadge></td>
                                  <td className="px-3 py-2 text-right tabular-nums"><Money value={c.amount} /></td>
                                  <td className="px-3 py-2"><span className="rounded bg-subtle px-2 py-0.5 text-xs">Theo hồ sơ quy tắc{c.taxable ? "" : " · khoản không chịu thuế"}</span></td>
                                  <td className="px-3 py-2"><span className="rounded bg-subtle px-2 py-0.5 text-xs">Theo hồ sơ quy tắc{c.insurable ? " · thuộc nền BH" : ""}</span></td>
                                  <td className="px-3 py-2 text-xs">{d(c.valid_from)} - {c.valid_to ? d(prevDay(c.valid_to)) : "nay"}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                        {x.components.length === 0 ? <EmptyState title="Chưa có thành phần" /> : null}
                        <p className="mt-2 text-xs text-muted">Không có khấu trừ tự động theo KPI; khoản biến đổi chỉ vào bảng lương khi đã duyệt.</p>
                      </Card>
                      {modal === "propose" ? <ProposeModal open onClose={() => setModal(null)} det={x} onDone={reload} /> : null}
                      {modal === "compare" ? <CompareModal open onClose={() => setModal(null)} revs={x.revisions} /> : null}
                      {approveRev && approveRev.approval ? (
                        <ApprovalDialog open onClose={() => setApproveRev(null)} pending={approve.pending}
                          subject={{ title: "Duyệt điều chỉnh cơ cấu thu nhập", target: `${x.employee?.employee_code} ${x.employee?.full_name} từ ${d(approveRev.valid_from)}`, version: approveRev.version, hash: approveRev.approval.subject_hash, before: <span><Money value={x.current?.base_amount ?? null} /> + phụ cấp <Money value={x.current?.allowances_total ?? null} /></span>, after: <span><Money value={approveRev.base_amount} /> + phụ cấp <Money value={approveRev.allowances_total} /></span>, totals: [{ label: "Lương hợp đồng mới", value: <Money value={approveRev.contract_total} /> }], warnings: ["Duyệt xong: bản hiện tại đóng tại ngày hiệu lực mới (không ghi đè); kỳ lương đang mở có người này cần tính lại"] }}
                          onDecide={async (b) => { const r = await approve.run(approveRev, b); if (r) { toast.push({ tone: "success", title: b.decision === "approved" ? "Đã duyệt; ghi mã duyệt vào phiên bản" : "Đã từ chối đề xuất" }); setApproveRev(null); } reload(); }} />
                      ) : null}
                      <ConfirmDialog open={Boolean(cancelRev)} onClose={() => setCancelRev(null)} title="Huỷ bản nháp" description="Bản nháp được đánh dấu huỷ, lịch sử vẫn giữ." confirmLabel="Huỷ bản nháp" tone="warning" requireReason loading={cancel.pending} onConfirm={async (reason) => { if (!cancelRev) return; const r = await cancel.run(cancelRev, reason); if (r) toast.push({ tone: "success", title: "Đã huỷ bản nháp" }); setCancelRev(null); reload(); }} />
                      {pendingRev && !can("comp.approve") ? <Notice tone="warning">Có đề xuất đang chờ người duyệt cuối; bản chờ duyệt không sửa được, cần tạo bản khác nếu muốn đổi.</Notice> : null}
                    </div>
                  );
                }}
              </ApiState>
            ) : <EmptyState title="Không có nhân sự trong phạm vi" />}
          </div>
        )}
      </ApiState>
    </div>
  );
}
