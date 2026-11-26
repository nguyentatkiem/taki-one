"use client";
/**
 * S16 Ngoại lệ và giải trình công: danh sách theo phạm vi (nhóm thiếu log/sai ca/trùng chấm/dữ liệu muộn),
 * chi tiết có log gốc, lịch ca, đơn nghỉ, khoảng đề xuất trước/sau và phút ảnh hưởng.
 * Đề xuất sửa → duyệt theo mã phiên bản (hash) → log mới nguồn "sửa công", log gốc giữ nguyên. Không phạt tiền theo phút muộn.
 */
import * as React from "react";
import { AlertTriangle, ArrowDown, CheckCircle2, ClipboardCheck, Copy, Download, ExternalLink, FileText, Layers, ListChecks, PencilLine, Repeat2, Search, ShieldCheck, Wallet } from "lucide-react";
import { Button, Card, ConfirmDialog, Drawer, Field, Input, Modal, Notice, Select, StatusBadge, Textarea, cn, useToast } from "@taki/design-system";
import { ApiState, MetaBar } from "@/components/page";
import { ApprovalDialog, StatTile } from "@/components/common";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { useSession } from "@/lib/session";
import { ErrorNotice, PeriodPicker, StatusTag, dmy, fieldErr, hm } from "./g3-shared";

interface Item {
  id: string; employment_id: string; employee_code: string; full_name: string; unit_name: string | null; business_date: string; category: string; category_label: string; group: string;
  status: string; impact_minutes: number; detail: string; version: number; resolution: string | null;
  correction: { id: string; status: string; proposed_start: string | null; proposed_end: string | null; reason: string; proposal_hash: string; approval_id: string | null; approval_state: string | null; can_decide: boolean; can_decide_reason: string | null } | null;
}
interface ListData { period: { id: string; period: string; status: string } | null; counts: { total: number; missing: number; wrong_shift: number; duplicate: number; late_data: number; pending_corrections: number }; items: Item[]; self_only: boolean }
interface Detail {
  exception: { id: string; employment_id: string; employee_code: string; full_name: string; unit_name: string | null; business_date: string; category: string; category_label: string; status: string; impact_minutes: number; detail: string; version: number; resolution: string | null };
  period: { id: string; period: string; status: string; locked: boolean } | null;
  shift: { code: string; name: string; revision: number; start: string; end: string; window: { start: string; end: string }; expected_minutes: number; cross_midnight: boolean } | null;
  events: { id: string; local_time: string; local_date: string; direction: string; source: string; device_id: string | null; received_at: string; in_window: boolean; referenced: boolean }[];
  leaves: { id: string; label: string; minutes: number; status: string }[];
  corrections: { id: string; status: string; proposed_start_local: string | null; proposed_end_local: string | null; reason: string; evidence_file_ids: string[]; proposal_hash: string; created_at: string; approved_at: string | null; rejected_reason: string | null; version: number }[];
  approval: { id: string; state: string; subject_hash: string; can_decide: boolean; can_decide_reason: string | null } | null;
  before: { scheduled_minutes: number; regular_minutes: number; unresolved_minutes: number; status_code: string; timesheet_version: number } | null;
  after: { regular_minutes: number; unresolved_minutes: number; exception_count: number } | null;
  delta_minutes: number | null;
  policy_note: string;
  actions: { can_propose: boolean; propose_reason: string | null; can_resolve: boolean; resolve_reason: string | null; can_dismiss: boolean; retro: boolean };
}

const GROUP_ICON: Record<string, React.ReactNode> = { missing: <AlertTriangle className="h-5 w-5" />, wrong_shift: <Repeat2 className="h-5 w-5" />, duplicate: <Copy className="h-5 w-5" />, other: <Layers className="h-5 w-5" /> };

function EventLine({ label, events, tone }: { label: string; events: { time: string; dir: string; note?: string }[]; tone: "raw" | "after" }) {
  return (
    <div className={cn("rounded-lg border p-3", tone === "raw" ? "border-border bg-subtle/50" : "border-primary/40 bg-primary-soft/40")}>
      <p className="mb-2 text-sm font-semibold text-navy">{label}</p>
      <div className="flex flex-wrap items-center gap-2">
        {events.length ? events.map((e, i) => (
          <React.Fragment key={i}>
            {i > 0 ? <span className="h-px w-6 bg-border-strong" aria-hidden /> : null}
            <span className={cn("rounded-md border px-2 py-1 text-xs font-bold", e.dir === "in" ? "border-success/40 bg-success-soft text-success" : e.dir === "out" ? "border-primary/40 bg-primary-soft text-primary" : "border-border bg-surface text-muted")}>
              {e.dir === "in" ? "VÀO" : e.dir === "out" ? "RA" : "?"} {e.time}{e.note ? ` · ${e.note}` : ""}
            </span>
          </React.Fragment>
        )) : <span className="text-xs text-muted">Không có log</span>}
      </div>
    </div>
  );
}

function ProposeDialog({ open, onClose, d, onSaved }: { open: boolean; onClose: () => void; d: Detail; onSaved: () => void }) {
  const toast = useToast();
  const [start, setStart] = React.useState("");
  const [end, setEnd] = React.useState("");
  const [endDay, setEndDay] = React.useState("0");
  const [reason, setReason] = React.useState("");
  const [note, setNote] = React.useState("");
  React.useEffect(() => { if (open) { setStart(""); setEnd(""); setEndDay(d.shift?.cross_midnight ? "1" : "0"); setReason(""); setNote(""); } }, [open, d.shift?.cross_midnight]);
  const save = useAction(async (key) => {
    const r = await api.post<{ id: string; retro: boolean }>("/time-corrections", { exception_id: d.exception.id, expected_version: d.exception.version, proposed_start: start || null, proposed_end: end || null, end_day: Number(endDay), reason: reason.trim(), evidence_note: note.trim() || undefined }, key);
    toast.push({ tone: "success", title: "Đã gửi đề nghị sửa công", detail: r.data.retro ? "Kỳ đã khoá: khi duyệt sẽ tạo điều chỉnh hồi tố" : "Chờ người duyệt xem bằng chứng" });
    onSaved();
    onClose();
    return r;
  });
  const err = save.error;
  return (
    <Modal open={open} onClose={onClose} title={`Đề xuất sửa công ${d.exception.employee_code} · ${dmy(d.exception.business_date)}`} footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={save.pending} disabledReason={!start && !end ? "Nhập giờ vào hoặc giờ ra đề xuất" : reason.trim().length < 10 ? "Lý do tối thiểu 10 ký tự" : null} onClick={() => void save.run()}>Gửi đề nghị</Button></>}>
      <div className="space-y-3">
        <p className="text-sm text-muted">Ca {d.shift ? `${d.shift.code} ${d.shift.start}-${d.shift.end}` : "không có"}. Đề nghị tạo log mới nguồn “sửa công”; log gốc giữ nguyên.</p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Field label="Giờ vào đề xuất" htmlFor="pc-s" error={fieldErr(err, "proposed_start")}><Input id="pc-s" type="time" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
          <Field label="Giờ ra đề xuất" htmlFor="pc-e" error={fieldErr(err, "proposed_end")}><Input id="pc-e" type="time" value={end} onChange={(e) => setEnd(e.target.value)} /></Field>
          <Field label="Giờ ra thuộc" htmlFor="pc-ed"><Select id="pc-ed" value={endDay} onChange={(e) => setEndDay(e.target.value)}><option value="0">Cùng ngày</option><option value="1">Hôm sau</option></Select></Field>
        </div>
        <Field label="Lý do giải trình" htmlFor="pc-r" required error={fieldErr(err, "reason")}><Textarea id="pc-r" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <Field label="Mô tả bằng chứng (email, biên bản, xác nhận...)" htmlFor="pc-n"><Input id="pc-n" value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        <ErrorNotice err={err} />
      </div>
    </Modal>
  );
}

export function ExceptionWorkbench() {
  const { can } = useSession();
  const toast = useToast();
  const [f, setF] = useUrlState({ period: "", group: "", status: "unresolved", q: "", sel: "" });
  const list = useApi<ListData>(`/attendance-exceptions${qs({ period: f.period || null, group: f.group || null, status: f.status || null, q: f.q || null })}`);
  const selId = f.sel || list.data?.items[0]?.id || null;
  const detail = useApi<Detail>(selId ? `/attendance-exceptions/${selId}` : null);
  const [propose, setPropose] = React.useState(false);
  const [approve, setApprove] = React.useState(false);
  const [resolve, setResolve] = React.useState<"confirm" | "dismiss" | null>(null);
  const [logOpen, setLogOpen] = React.useState(false);
  const reloadAll = () => { list.reload(); detail.reload(); };
  const decide = useAction(async (key, corrId: string, dec: { decision: "approved" | "rejected"; reason: string; expected_subject_hash: string }) => {
    const r = await api.post(`/time-corrections/${corrId}/approve`, dec, key);
    toast.push({ tone: "success", title: dec.decision === "approved" ? "Đã duyệt: tạo log sửa công, tính lại ngày, giữ nguyên log gốc" : "Đã từ chối đề nghị sửa công" });
    setApprove(false);
    reloadAll();
    return r;
  });
  const doResolve = useAction(async (key, d: Detail, action: "confirm" | "dismiss", reason: string) => {
    const r = await api.post(`/attendance-exceptions/${d.exception.id}/resolve`, { action, reason, expected_version: d.exception.version }, key);
    toast.push({ tone: "success", title: action === "confirm" ? "Đã xác nhận dữ liệu và đóng ngoại lệ" : "Đã bỏ qua ngoại lệ (có lý do)" });
    setResolve(null);
    reloadAll();
    return r;
  });
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <PeriodPicker value={f.period} onChange={(v) => setF({ period: v, sel: null })} />
        <Button variant="secondary" icon={<Download className="h-4 w-4" />} disabledReason="Xuất tệp đi qua Trung tâm xuất báo cáo có kiểm soát (quyền xuất, hết hạn, nhật ký); chưa bật cho màn này">Xuất báo cáo</Button>
      </div>
      <MetaBar meta={list.meta} onRefresh={list.reload} />
      <ApiState state={list}>
        {(l) => (
          <>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
              {[["missing", "Thiếu log", l.counts.missing], ["wrong_shift", "Sai ca", l.counts.wrong_shift], ["duplicate", "Trùng chấm công", l.counts.duplicate]].map(([k, label, n]) => (
                <button key={k as string} type="button" onClick={() => setF({ group: f.group === k ? null : (k as string), sel: null })} aria-pressed={f.group === k} className={cn("text-left", f.group === k && "rounded-lg ring-2 ring-primary")}>
                  <StatTile label={label as string} value={n as number} icon={GROUP_ICON[k as string]} tone={(n as number) ? "warn" : "good"} />
                </button>
              ))}
              <StatTile label="Dữ liệu muộn" value={l.counts.late_data} icon={<FileText className="h-5 w-5" />} hint="Điều chỉnh hồi tố chờ duyệt" />
              <Notice tone="info" title="Quy tắc nghiệp vụ" className="col-span-2 lg:col-span-1">Duyệt giữ nguyên bản gốc và tạo điều chỉnh; không tự phạt tiền.</Notice>
            </div>
            <div className="grid grid-cols-1 gap-4 xl:grid-cols-[380px_1fr]">
              <Card title={`Danh sách ngoại lệ (${l.items.length})`} icon={<ListChecks className="h-5 w-5" />} bodyClassName="p-3">
                <label className="relative mb-2 block">
                  <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted" aria-hidden />
                  <Input aria-label="Tìm theo nhân sự, phòng ban" className="pl-9" placeholder="Tìm theo nhân sự, phòng ban..." value={f.q} onChange={(e) => setF({ q: e.target.value || null, sel: null })} />
                </label>
                <div className="mb-2 grid grid-cols-2 gap-2">
                  <Select aria-label="Loại ngoại lệ" value={f.group} onChange={(e) => setF({ group: e.target.value || null, sel: null })}><option value="">Tất cả loại</option><option value="missing">Thiếu log</option><option value="wrong_shift">Sai ca</option><option value="duplicate">Trùng chấm</option><option value="other">Khác</option></Select>
                  <Select aria-label="Trạng thái" value={f.status} onChange={(e) => setF({ status: e.target.value, sel: null })}><option value="unresolved">Chưa xử lý</option><option value="all">Tất cả</option><option value="resolved">Đã xử lý</option><option value="dismissed">Đã bỏ qua</option></Select>
                </div>
                {l.items.length ? (
                  <ul className="space-y-1.5">
                    {l.items.map((i) => (
                      <li key={i.id}>
                        <button type="button" onClick={() => setF({ sel: i.id })} aria-current={selId === i.id} className={cn("flex w-full items-center gap-2 rounded-lg border p-2.5 text-left", selId === i.id ? "border-primary bg-primary-soft" : "border-border hover:bg-subtle")}>
                          <span className="text-primary">{GROUP_ICON[i.group]}</span>
                          <span className="min-w-0 flex-1"><b className="block truncate text-navy">{i.employee_code} {i.full_name}</b><span className="text-xs text-muted">{dmy(i.business_date)} · {i.unit_name ?? ""}</span></span>
                          <span className="flex flex-col items-end gap-1"><StatusBadge tone="info">{i.category_label}</StatusBadge><StatusTag status={i.correction && ["proposed", "reviewed"].includes(i.correction.status) ? "explained" : i.status} /></span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : <p className="p-3 text-sm text-muted">{l.self_only ? "Bạn không có ngoại lệ công trong kỳ này." : "Không có ngoại lệ trong phạm vi lọc."}</p>}
              </Card>
              <div>
                {!selId ? <Card><p className="text-sm text-muted">Chọn một ngoại lệ để xem log và đề xuất.</p></Card> : (
                  <ApiState state={detail}>
                    {(d) => {
                      const corr = d.corrections.find((c) => ["proposed", "reviewed"].includes(c.status)) ?? d.corrections[0] ?? null;
                      const raw = d.events.filter((e) => e.source !== "correction").map((e) => ({ time: e.local_time, dir: e.direction, note: e.in_window ? undefined : "ngoài cửa sổ" }));
                      const after = [...d.events.map((e) => ({ time: e.local_time, dir: e.direction, note: e.source === "correction" ? "sửa công" : undefined })), ...(corr && ["proposed", "reviewed"].includes(corr.status) ? [corr.proposed_start_local ? { time: corr.proposed_start_local, dir: "in", note: "đề xuất" } : null, corr.proposed_end_local ? { time: corr.proposed_end_local, dir: "out", note: "đề xuất" } : null].filter(Boolean) as { time: string; dir: string; note?: string }[] : [])].sort((a, b) => a.time.localeCompare(b.time));
                      return (
                        <Card title={<span className="flex items-center gap-2">Chi tiết ngoại lệ <StatusTag status={corr && ["proposed", "reviewed"].includes(corr.status) ? "explained" : d.exception.status} /></span>} icon={<ClipboardCheck className="h-5 w-5" />}>
                          <div className="space-y-4">
                            <dl className="grid grid-cols-2 gap-3 text-sm md:grid-cols-4">
                              <div><dt className="text-muted">Nhân sự</dt><dd className="font-semibold text-navy">{d.exception.employee_code} · {d.exception.full_name}</dd></div>
                              <div><dt className="text-muted">Ngày</dt><dd className="font-semibold text-navy">{dmy(d.exception.business_date)}</dd></div>
                              <div><dt className="text-muted">Loại ngoại lệ</dt><dd className="font-semibold text-navy">{d.exception.category_label}</dd></div>
                              <div><dt className="text-muted">Đơn vị</dt><dd className="font-semibold text-navy">{d.exception.unit_name ?? "N/A"}</dd></div>
                            </dl>
                            <p className="text-sm text-muted">{d.exception.detail}. Phút ảnh hưởng: <b className="text-navy">{d.exception.impact_minutes}</b>.{d.shift ? ` Ca ${d.shift.name} (v${d.shift.revision}), cửa sổ ghép ${d.shift.window.start}-${d.shift.window.end}.` : " Không có ca theo lịch đã công bố."}</p>
                            {d.period?.locked ? <Notice tone="warning" title="Kỳ công đã khoá">Duyệt sẽ tạo điều chỉnh hồi tố vào kỳ xử lý; không sửa bảng công đã chốt.</Notice> : null}
                            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                              <div className="space-y-2">
                                <p className="text-sm font-semibold text-navy">Đối soát chấm công</p>
                                <EventLine label="Trước khi đề xuất (dữ liệu gốc)" events={raw} tone="raw" />
                                <ArrowDown className="mx-auto h-4 w-4 text-muted" aria-hidden />
                                <EventLine label="Sau khi đề xuất (điều chỉnh)" events={after} tone="after" />
                                {d.before ? <p className="text-xs text-muted">Bảng công v{d.before.timesheet_version}: công thường {d.before.regular_minutes} phút, chưa giải trình {d.before.unresolved_minutes} phút{d.after ? ` → sau duyệt: ${d.after.regular_minutes} phút (${d.delta_minutes && d.delta_minutes >= 0 ? "+" : ""}${d.delta_minutes ?? 0} phút)` : ""}.</p> : null}
                              </div>
                              <div className="space-y-2">
                                <p className="text-sm font-semibold text-navy">Đề xuất và giải trình</p>
                                {corr ? (
                                  <div className="space-y-2 rounded-lg border border-border p-3 text-sm">
                                    <p><PencilLine className="mr-1 inline h-4 w-4 text-primary" aria-hidden />Đề xuất: {corr.proposed_start_local ? `VÀO ${corr.proposed_start_local}` : ""} {corr.proposed_end_local ? `RA ${corr.proposed_end_local}` : ""} <StatusTag status={corr.status} /></p>
                                    <p className="whitespace-pre-line rounded-md bg-subtle p-2">{corr.reason}</p>
                                    {corr.rejected_reason ? <p className="text-danger">Lý do từ chối: {corr.rejected_reason}</p> : null}
                                    <p className="truncate text-xs text-muted" title={corr.proposal_hash}>Mã phiên bản đề xuất: {corr.proposal_hash}</p>
                                  </div>
                                ) : <p className="text-sm text-muted">Chưa có đề nghị sửa công.</p>}
                                {d.leaves.length ? <p className="text-xs text-muted">Đơn nghỉ trong ngày: {d.leaves.map((x) => `${x.label} (${x.minutes} phút, ${x.status === "approved" ? "đã duyệt" : "chờ duyệt"})`).join("; ")}</p> : null}
                              </div>
                            </div>
                            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                              <div className="flex gap-2 rounded-lg border border-border p-3 text-sm"><ShieldCheck className="h-5 w-5 shrink-0 text-success" aria-hidden /><span><b className="block text-navy">Xác nhận của quản lý</b>{d.approval ? (d.approval.state === "pending" ? "Chờ người được giao duyệt" : `Trạng thái: ${d.approval.state}`) : corr?.status === "applied" ? `Đã duyệt ${corr.approved_at ? dmy(corr.approved_at) : ""}` : "Chưa có"}</span></div>
                              <div className="flex gap-2 rounded-lg border border-border p-3 text-sm"><Layers className="h-5 w-5 shrink-0 text-primary" aria-hidden /><span><b className="block text-navy">Điều chỉnh (sau duyệt)</b>Tạo log sửa công, giữ nguyên log gốc</span></div>
                              <div className="flex gap-2 rounded-lg border border-success/30 bg-success-soft p-3 text-sm"><Wallet className="h-5 w-5 shrink-0 text-success" aria-hidden /><span><b className="block text-navy">Xử lý phạt</b><span className="font-semibold text-success">Không phạt tiền</span></span></div>
                            </div>
                            {d.exception.resolution ? <Notice tone="success" title="Đã xử lý">{d.exception.resolution}</Notice> : null}
                            <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-3">
                              <Button variant="secondary" icon={<ExternalLink className="h-4 w-4" />} onClick={() => setLogOpen(true)}>Xem log</Button>
                              <Button variant="secondary" icon={<PencilLine className="h-4 w-4" />} disabledReason={d.actions.can_propose ? null : d.actions.propose_reason ?? "Bạn không thể đề xuất cho ngoại lệ này"} onClick={() => setPropose(true)}>Đề xuất sửa</Button>
                              {!corr || !["proposed", "reviewed"].includes(corr.status) ? (
                                <>
                                  <Button variant="secondary" icon={<CheckCircle2 className="h-4 w-4" />} disabledReason={d.actions.can_resolve ? null : d.actions.resolve_reason} onClick={() => setResolve("confirm")}>Xác nhận dữ liệu</Button>
                                  <Button variant="ghost" disabledReason={!d.actions.can_resolve ? d.actions.resolve_reason : !d.actions.can_dismiss ? "Bỏ qua ngoại lệ cần quyền chốt công (HR)" : null} onClick={() => setResolve("dismiss")}>Bỏ qua có lý do</Button>
                                </>
                              ) : null}
                              <Button variant="primary" icon={<CheckCircle2 className="h-4 w-4" />} disabledReason={!d.approval ? "Chưa có đề nghị chờ duyệt" : !can("time.review") ? "Bạn không có quyền duyệt giải trình" : d.approval.can_decide ? null : d.approval.can_decide_reason} onClick={() => setApprove(true)}>Duyệt giải trình</Button>
                            </div>
                          </div>
                          <ProposeDialog open={propose} onClose={() => setPropose(false)} d={d} onSaved={reloadAll} />
                          {approve && d.approval && corr ? (
                            <ApprovalDialog open onClose={() => setApprove(false)} pending={decide.pending} allowApprove={d.approval.can_decide} approveDisabledReason={d.approval.can_decide_reason}
                              subject={{ title: `Duyệt sửa công ${d.exception.employee_code} ngày ${dmy(d.exception.business_date)}`, target: `${d.exception.category_label} · ${d.exception.full_name}`, version: corr.version, hash: d.approval.subject_hash,
                                before: <span className="text-sm">Log gốc: {raw.map((x) => `${x.dir === "in" ? "VÀO" : "RA"} ${x.time}`).join(", ") || "không có"}<br />Công thường {d.before?.regular_minutes ?? 0} phút</span>,
                                after: <span className="text-sm">Thêm log sửa công: {corr.proposed_start_local ? `VÀO ${corr.proposed_start_local} ` : ""}{corr.proposed_end_local ? `RA ${corr.proposed_end_local}` : ""}<br />Công thường {d.after?.regular_minutes ?? "N/A"} phút</span>,
                                totals: [{ label: "Phút thay đổi", value: `${d.delta_minutes ?? 0} phút` }, { label: "Kỳ công", value: d.period ? `${d.period.period} (${d.period.locked ? "đã khoá" : "chưa khoá"})` : "N/A" }],
                                evidence: <span>Lý do: {corr.reason}</span>,
                                warnings: d.period?.locked ? ["Kỳ đã khoá: duyệt sẽ tạo điều chỉnh hồi tố, không sửa snapshot"] : [] }}
                              onDecide={(x) => void decide.run(corr.id, x)} />
                          ) : null}
                          <ConfirmDialog open={resolve !== null} onClose={() => setResolve(null)} title={resolve === "confirm" ? "Xác nhận dữ liệu hiện có" : "Bỏ qua ngoại lệ"} confirmLabel={resolve === "confirm" ? "Xác nhận" : "Bỏ qua"} tone="warning" requireReason loading={doResolve.pending}
                            description={resolve === "confirm" ? "Giữ nguyên phút đã tính từ log gốc và đóng ngoại lệ. Phút chưa giải trình (nếu có) vẫn được ghi nhận là chưa giải trình." : "Đóng ngoại lệ không sửa log. Ghi rõ căn cứ; thao tác được lưu nhật ký."}
                            onConfirm={(reason) => { if (resolve) void doResolve.run(d, resolve, reason); }}>
                            <ErrorNotice err={doResolve.error} />
                          </ConfirmDialog>
                          <Drawer open={logOpen} onClose={() => setLogOpen(false)} title={`Log ngày ${dmy(d.exception.business_date)} · ${d.exception.employee_code}`}>
                            <table className="w-full text-sm">
                              <caption className="sr-only">Nhật ký chấm công trong ngày</caption>
                              <thead className="bg-table-head"><tr><th className="px-2 py-2 text-left">Giờ</th><th className="px-2 py-2 text-left">Hướng</th><th className="px-2 py-2 text-left">Nguồn</th><th className="px-2 py-2 text-left">Nhận lúc</th></tr></thead>
                              <tbody>{d.events.map((e) => <tr key={e.id} className="border-t border-border"><td className="px-2 py-2 tabular-nums">{e.local_time}{e.local_date !== d.exception.business_date ? ` (${dmy(e.local_date)})` : ""}</td><td className="px-2 py-2">{e.direction === "in" ? "Vào" : e.direction === "out" ? "Ra" : "Không rõ"}</td><td className="px-2 py-2">{e.source === "correction" ? "Sửa công" : e.device_id ?? e.source}{!e.in_window ? " · ngoài cửa sổ ca" : ""}</td><td className="px-2 py-2 text-xs text-muted">{dmy(e.received_at)} {hm(e.received_at)}</td></tr>)}</tbody>
                            </table>
                            {!d.events.length ? <p className="mt-2 text-sm text-muted">Không có log trong ngày.</p> : null}
                            <p className="mt-3 text-xs text-muted">Log gốc bất biến; giờ nhận khác giờ phát sinh khi thiết bị đồng bộ trễ.</p>
                          </Drawer>
                        </Card>
                      );
                    }}
                  </ApiState>
                )}
              </div>
            </div>
          </>
        )}
      </ApiState>
    </div>
  );
}
