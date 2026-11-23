"use client";
/**
 * M28 Trung tâm phê duyệt: tabs Yêu cầu của tôi / Tôi cần phê duyệt / Lịch sử, tìm + lọc, danh sách hồ sơ có nhãn trạng thái,
 * chi tiết bên phải (người gửi, phòng ban, ngày gửi, phiên bản, nội dung, tệp đính kèm, lịch sử phiên bản), nút Duyệt / Yêu cầu sửa /
 * Từ chối (lý do theo cấu hình). Hai người duyệt cùng lúc: người sau nhận thông báo đã xử lý và thấy trạng thái mới (AC12).
 * ?new=1 mở form tạo yêu cầu; ?id=<id> mở hồ sơ. Điện thoại: danh sách → trang chi tiết có nút quay lại.
 */
import * as React from "react";
import Link from "next/link";
import { ArrowLeft, Check, ChevronDown, ClipboardCheck, FileText, Pencil, Plus, Undo2, X } from "lucide-react";
import { Button, ConfirmDialog, Field, Input, Modal, Notice, Select, StatusBadge, Textarea, cn, useToast } from "@taki/design-system";
import { api, qs, useApi, useUrlState } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { useBadges } from "./shell";
import { dmy, timeOf } from "@/lib/format";
import { ApiState, PageHeader } from "./page";
import { Avatar, DropZone, EmptyHint, FileChip, MemberPicker, SearchBox, UploadQueue, useFiles, useUploader, type FileViewDto, type MemberLite } from "./common";
import { isConflict, localInputToIso, useG3Action } from "./g3-common";

interface ApprovalSummary {
  id: string; code: string; kind: string; kind_label: string; title: string; excerpt: string; requester: MemberLite | null; department: { id: string; name: string | null } | null; approvers: MemberLite[];
  state: string; state_label: string; state_tone: "neutral" | "info" | "success" | "warning" | "danger" | "pending"; current_version_no: number; current_version_label: string; created_at: string; updated_at: string;
  due_at: string | null; decided_by: MemberLite | null; decided_at: string | null; decision_reason: string | null; my_role: "requester" | "approver"; needs_my_action: boolean; version: number;
}
interface ApprovalDetail extends ApprovalSummary {
  description: string | null;
  reason_required_for: string[];
  versions: { id: string; version_no: number; label: string; description: string | null; change_note: string | null; created_at: string; created_by: MemberLite | null; is_current: boolean; files: FileViewDto[]; hidden_files: number; decision: { decision: string; reason: string | null; decided_by: MemberLite | null; decided_at: string } | null }[];
  timeline: { at: string; kind: string; version_label: string; actor: MemberLite | null; text: string; reason: string | null }[];
  permissions: { can_decide: boolean; decide_disabled_reason: string | null; can_resubmit: boolean; can_withdraw: boolean };
}
interface ListDto { box: string; counts: { mine: number; to_me: number; history: number }; items: ApprovalSummary[]; can_request: boolean; can_decide: boolean }

const STATES = [
  { key: "", label: "Mọi trạng thái" },
  { key: "pending", label: "Chờ duyệt" },
  { key: "changes_requested", label: "Cần bổ sung" },
  { key: "approved", label: "Đã duyệt" },
  { key: "rejected", label: "Từ chối" },
  { key: "withdrawn", label: "Đã rút" }
];
const KINDS = [["plan", "Kế hoạch"], ["purchase", "Mua sắm"], ["event", "Sự kiện"], ["training", "Đào tạo"], ["budget", "Ngân sách"], ["content", "Nội dung"], ["leave", "Nghỉ phép"], ["other", "Khác"]] as const;

export function ApprovalCenter() {
  const [f, setF] = useUrlState({ box: "", q: "", state: "", id: "", new: "", conversation: "" });
  const [search, setSearch] = React.useState(f.q);
  React.useEffect(() => {
    const h = setTimeout(() => { if (search !== f.q) setF({ q: search || null }); }, 300);
    return () => clearTimeout(h);
  }, [search, f.q, setF]);
  const list = useApi<ListDto>(`/approvals${qs({ box: f.box, q: f.q, state: f.state })}`);
  const { refresh } = useBadges();
  useRealtime(["approval.updated", "resync"], () => { list.reload(); refresh(); });
  const box = list.data?.box ?? f.box ?? "to_me";
  const tabs = [
    { key: "mine", label: "Yêu cầu của tôi", n: list.data?.counts.mine },
    { key: "to_me", label: "Tôi cần phê duyệt", n: list.data?.counts.to_me },
    { key: "history", label: "Lịch sử", n: null as number | null | undefined }
  ];
  return (
    <div>
      <div className={cn(f.id ? "hidden lg:block" : "")}>
        <PageHeader
          title={<span className="inline-flex items-center gap-2"><ClipboardCheck className="h-7 w-7 text-primary" aria-hidden />Trung tâm phê duyệt</span>}
          actions={<Button variant="primary" icon={<Plus className="h-4 w-4" />} disabledReason={list.data && !list.data.can_request ? "Vai trò của bạn chưa gửi được yêu cầu phê duyệt" : null} onClick={() => setF({ new: "1" })}>Tạo yêu cầu</Button>}
        />
      </div>
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(320px,400px)_minmax(0,1fr)]">
        <section aria-label="Danh sách hồ sơ" className={cn("min-w-0", f.id ? "hidden lg:block" : "")}>
          <div role="tablist" aria-label="Hộp phê duyệt" className="mb-3 flex gap-1 overflow-x-auto border-b border-border">
            {tabs.map((t) => (
              <button key={t.key} role="tab" type="button" aria-selected={box === t.key} onClick={() => setF({ box: t.key, id: null })} className={cn("-mb-px inline-flex min-h-[44px] shrink-0 items-center gap-2 border-b-2 px-3 text-sm font-semibold", box === t.key ? "border-primary text-primary" : "border-transparent text-muted hover:text-navy")}>
                {t.label}
                {typeof t.n === "number" ? <span className={cn("min-w-[22px] rounded-full px-1.5 text-xs leading-[22px]", box === t.key ? "bg-primary text-white" : "bg-subtle text-navy")}>{t.n}</span> : null}
              </button>
            ))}
          </div>
          <div className="mb-3 flex gap-2">
            <SearchBox className="flex-1" value={search} onChange={setSearch} placeholder="Tìm kiếm yêu cầu (tiêu đề, người gửi…)" label="Tìm kiếm yêu cầu" />
            <label className="sr-only" htmlFor="g3-apr-state">Lọc trạng thái</label>
            <Select id="g3-apr-state" className="w-auto" value={f.state} onChange={(e) => setF({ state: e.target.value || null })}>
              {STATES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
            </Select>
          </div>
          <ApiState state={list} skeletonRows={5}>
            {(d) => d.items.length ? (
              <>
                <ul className="space-y-2">
                  {d.items.map((r) => (
                    <li key={r.id}>
                      <button type="button" onClick={() => setF({ id: r.id })} aria-current={f.id === r.id ? "true" : undefined}
                        className={cn("flex w-full items-start gap-3 rounded-lg border p-3 text-left transition-colors", f.id === r.id ? "border-primary bg-primary-soft" : "border-border bg-surface hover:bg-subtle")}>
                        <span className="mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-md bg-primary-soft text-primary"><FileText className="h-5 w-5" aria-hidden /></span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-[14px] font-semibold leading-snug text-navy">{r.title}</span>
                          <span className="mt-0.5 flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
                            <span>{r.requester?.display_name} · {dmy(r.created_at)} · {r.current_version_label}</span>
                            <StatusBadge tone={r.state_tone === "pending" ? "pending" : r.state_tone}>{r.state_label}</StatusBadge>
                          </span>
                          {r.needs_my_action ? <span className="mt-1 block text-xs font-semibold text-warning">Chờ bạn quyết định</span> : null}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
                <p className="mt-3 text-center text-xs text-muted">Hiển thị {d.items.length} / {box === "mine" ? d.counts.mine : box === "to_me" ? d.counts.to_me : d.counts.history} yêu cầu</p>
              </>
            ) : (
              <div className="rounded-lg border border-border bg-surface"><EmptyHint icon={<ClipboardCheck className="h-6 w-6" />} title={box === "to_me" ? "Không có hồ sơ chờ bạn duyệt" : box === "mine" ? "Bạn chưa gửi yêu cầu nào" : "Chưa có lịch sử"} description={box === "mine" ? "Bấm Tạo yêu cầu để gửi hồ sơ cần phê duyệt." : undefined} /></div>
            )}
          </ApiState>
        </section>
        <section aria-label="Chi tiết hồ sơ" className={cn("min-w-0", f.id ? "" : "hidden lg:block")}>
          {f.id ? <ApprovalDetailPane id={f.id} onBack={() => setF({ id: null })} onChanged={() => { list.reload(); refresh(); }} /> : (
            <div className="rounded-lg border border-border bg-surface"><EmptyHint icon={<FileText className="h-6 w-6" />} title="Chọn một hồ sơ để xem chi tiết" description="Nội dung, phiên bản, tệp đính kèm và lịch sử quyết định hiển thị ở đây." /></div>
          )}
        </section>
      </div>
      <CreateApprovalDialog open={f.new === "1"} conversationId={f.conversation || null} onClose={() => setF({ new: null, conversation: null })} onCreated={(id) => { setF({ new: null, conversation: null, box: "mine", id }); list.reload(); }} />
    </div>
  );
}

function ApprovalDetailPane({ id, onBack, onChanged }: { id: string; onBack: () => void; onChanged: () => void }) {
  const toast = useToast();
  const state = useApi<ApprovalDetail>(`/approvals/${id}`);
  useRealtime(["approval.updated"], (e) => { if (e.data?.id === id) state.reload(); });
  const [decision, setDecision] = React.useState<null | "approved" | "changes_requested" | "rejected">(null);
  const [resubmit, setResubmit] = React.useState(false);
  const [withdraw, setWithdraw] = React.useState(false);
  const [historyOpen, setHistoryOpen] = React.useState(true);
  const decide = useG3Action(async (key: string, d: string, reason: string) => (await api.post<ApprovalSummary>(`/approvals/${id}/decide`, { decision: d, reason: reason || null, expected_version: state.data!.version }, key)).data);
  const withdrawAct = useG3Action(async (key: string, reason: string) => (await api.post(`/approvals/${id}/withdraw`, { reason: reason || null, expected_version: state.data!.version }, key)).data);
  const runDecision = async (d: "approved" | "changes_requested" | "rejected", reason: string) => {
    const r = await decide.run(d, reason);
    setDecision(null);
    if (r) toast.push({ tone: "success", title: `${r.state_label}: ${r.title}` });
    else if (isConflict(decide.last.current)) toast.push({ tone: "warning", title: "Hồ sơ đã được xử lý hoặc có phiên bản mới", detail: "Đã tải lại trạng thái mới nhất." });
    state.reload();
    onChanged();
  };
  return (
    <ApiState state={state}>
      {(a) => {
        const needsReason = (d: string) => (a.reason_required_for ?? []).includes(d);
        const current = a.versions.find((v) => v.is_current) ?? a.versions[0];
        return (
          <div className="rounded-lg border border-border bg-surface shadow-card">
            <div className="border-b border-border p-4">
              <button type="button" onClick={onBack} className="mb-2 inline-flex min-h-[44px] items-center gap-1 text-sm font-semibold text-primary lg:hidden"><ArrowLeft className="h-4 w-4" aria-hidden />Danh sách hồ sơ</button>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <h2 className="text-[19px] font-extrabold leading-snug text-navy">{a.title}</h2>
                <StatusBadge tone={a.state_tone === "pending" ? "pending" : a.state_tone}>{a.state_label}</StatusBadge>
              </div>
              <p className="mt-0.5 text-xs text-muted">{a.code} · {a.kind_label}</p>
            </div>
            <div className="space-y-5 p-4">
              <dl className="grid grid-cols-[110px_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm">
                <dt className="text-muted">Người gửi</dt><dd className="flex items-center gap-2 font-semibold text-navy"><Avatar member={a.requester} size={24} />{a.requester?.display_name}{a.requester?.title ? <span className="font-normal text-muted">({a.requester.title})</span> : null}</dd>
                <dt className="text-muted">Phòng ban</dt><dd className="font-semibold text-navy">{a.department?.name ?? "Chưa rõ"}</dd>
                <dt className="text-muted">Ngày gửi</dt><dd className="font-semibold text-navy">{dmy(a.created_at)}</dd>
                <dt className="text-muted">Phiên bản</dt><dd className="font-semibold text-navy">{a.current_version_label} ({dmy(current?.created_at)})</dd>
                <dt className="text-muted">Người duyệt</dt><dd className="font-semibold text-navy">{a.approvers.map((x) => x.display_name).join(", ")}</dd>
                {a.due_at ? <><dt className="text-muted">Hạn duyệt</dt><dd className="font-semibold text-navy">{timeOf(a.due_at)} {dmy(a.due_at)}</dd></> : null}
              </dl>
              {a.state !== "pending" && a.decided_by ? (
                <Notice tone={a.state === "approved" ? "success" : a.state === "rejected" ? "danger" : "warning"} title={`${a.state_label} bởi ${a.decided_by.display_name} lúc ${timeOf(a.decided_at)} ${dmy(a.decided_at)}`}>{a.decision_reason ? `Lý do: ${a.decision_reason}` : null}</Notice>
              ) : null}
              <div>
                <h3 className="mb-1 text-sm font-bold text-navy">Nội dung đề nghị</h3>
                <p className="whitespace-pre-wrap text-sm leading-relaxed text-text">{a.description}</p>
              </div>
              <div>
                <h3 className="mb-2 text-sm font-bold text-navy">Tệp đính kèm ({current?.files.length ?? 0})</h3>
                <div className="space-y-2">{current?.files.map((fl) => <FileChip key={fl.id} file={fl} compact />)}</div>
                {current?.hidden_files ? <p className="mt-1 text-xs text-muted">{current.hidden_files} tệp bạn không có quyền xem.</p> : null}
                {!current?.files.length && !current?.hidden_files ? <p className="text-sm text-muted">Không có tệp đính kèm.</p> : null}
              </div>
              <div>
                <button type="button" aria-expanded={historyOpen} onClick={() => setHistoryOpen((x) => !x)} className="flex w-full items-center justify-between text-sm font-bold text-navy">
                  Lịch sử yêu cầu<span className="flex items-center gap-1 text-xs font-normal text-muted">{a.versions.length} phiên bản<ChevronDown className={cn("h-4 w-4 transition-transform", !historyOpen && "-rotate-90")} aria-hidden /></span>
                </button>
                {historyOpen ? (
                  <ol className="mt-2 space-y-2">
                    {a.timeline.map((e, i) => (
                      <li key={i} className="grid grid-cols-[48px_minmax(0,1fr)] gap-2 text-sm">
                        <span className={cn("text-xs font-bold", e.kind === "decision" ? "text-warning" : "text-navy")}>{e.version_label}</span>
                        <span className="min-w-0">
                          <span className="block text-text">{e.text}</span>
                          {e.reason ? <span className="block text-muted">“{e.reason}”</span> : null}
                          <span className="text-xs text-muted">{timeOf(e.at)} {dmy(e.at)}</span>
                        </span>
                      </li>
                    ))}
                  </ol>
                ) : null}
              </div>
            </div>
            <div className="flex flex-wrap justify-end gap-2 border-t border-border p-4">
              {a.permissions.can_withdraw ? <Button icon={<Undo2 className="h-4 w-4" />} onClick={() => setWithdraw(true)}>Rút yêu cầu</Button> : null}
              {a.permissions.can_resubmit ? <Button variant={a.state === "changes_requested" ? "primary" : "secondary"} icon={<Pencil className="h-4 w-4" />} onClick={() => setResubmit(true)}>Nộp phiên bản mới</Button> : null}
              {a.my_role === "approver" ? (
                <>
                  <Button className="border-success text-success" icon={<Check className="h-4 w-4" />} loading={decide.pending} disabledReason={a.permissions.decide_disabled_reason} onClick={() => needsReason("approved") ? setDecision("approved") : runDecision("approved", "")}>Duyệt</Button>
                  <Button className="border-primary text-primary" icon={<Pencil className="h-4 w-4" />} disabledReason={a.permissions.decide_disabled_reason} onClick={() => setDecision("changes_requested")}>Yêu cầu sửa</Button>
                  <Button className="border-danger text-danger" icon={<X className="h-4 w-4" />} disabledReason={a.permissions.decide_disabled_reason} onClick={() => setDecision("rejected")}>Từ chối</Button>
                </>
              ) : null}
            </div>
            <ConfirmDialog open={Boolean(decision)} onClose={() => setDecision(null)} title={decision === "approved" ? "Duyệt hồ sơ" : decision === "rejected" ? "Từ chối hồ sơ" : "Yêu cầu sửa hồ sơ"} confirmLabel={decision === "approved" ? "Duyệt" : decision === "rejected" ? "Từ chối" : "Gửi yêu cầu sửa"} tone={decision === "rejected" ? "danger" : "primary"}
              requireReason={decision ? needsReason(decision) : false} loading={decide.pending} onConfirm={(reason) => decision && runDecision(decision, reason)}
              description={<>Quyết định áp dụng cho <strong>{a.current_version_label}</strong>. Nếu hồ sơ vừa có phiên bản mới hoặc đã được người khác xử lý, hệ thống sẽ từ chối và tải lại trạng thái mới.</>} />
            <ConfirmDialog open={withdraw} onClose={() => setWithdraw(false)} title="Rút yêu cầu phê duyệt" confirmLabel="Rút yêu cầu" tone="warning" loading={withdrawAct.pending}
              onConfirm={async (reason) => { const r = await withdrawAct.run(reason); setWithdraw(false); if (r) toast.push({ tone: "success", title: "Đã rút yêu cầu" }); state.reload(); onChanged(); }} description="Người duyệt sẽ nhận thông báo. Hồ sơ giữ nguyên lịch sử." />
            <ResubmitDialog a={a} open={resubmit} onClose={() => setResubmit(false)} onDone={() => { state.reload(); onChanged(); }} />
          </div>
        );
      }}
    </ApiState>
  );
}

function ResubmitDialog({ a, open, onClose, onDone }: { a: ApprovalDetail; open: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const current = a.versions.find((v) => v.is_current) ?? a.versions[0];
  const [note, setNote] = React.useState("");
  const [desc, setDesc] = React.useState(a.description ?? "");
  const [fileIds, setFileIds] = React.useState<string[]>([]);
  React.useEffect(() => { if (open) { setNote(""); setDesc(a.description ?? ""); setFileIds(current?.files.map((f) => f.id) ?? []); } }, [open, a, current]);
  const files = useFiles(fileIds);
  const uploader = useUploader({ context_type: "approval", context_id: a.id, onDone: (fid) => setFileIds((xs) => [...xs, fid]) });
  const inputRef = React.useRef<HTMLInputElement>(null);
  const act = useG3Action(async (key: string) => (await api.post(`/approvals/${a.id}/versions`, { change_note: note.trim(), description: desc.trim(), file_ids: fileIds, expected_version: a.version }, key)).data);
  return (
    <Modal open={open} onClose={onClose} title={`Nộp phiên bản v${a.current_version_no + 1}.0`} size="lg" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={note.trim().length < 5 ? "Ghi chú thay đổi ít nhất 5 ký tự" : desc.trim().length < 10 ? "Nội dung tối thiểu 10 ký tự" : null} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: "Đã nộp phiên bản mới, người duyệt được thông báo" }); onClose(); } onDone(); }}>Nộp bản mới</Button></>}>
      <div className="space-y-4">
        {a.decision_reason && a.state === "changes_requested" ? <Notice tone="warning" title="Yêu cầu sửa">{a.decision_reason}</Notice> : null}
        <Field label="Ghi chú thay đổi" htmlFor="g3-rs-note" required><Input id="g3-rs-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Ví dụ: Bổ sung lịch học và chi phí dự kiến" /></Field>
        <Field label="Nội dung đề nghị" htmlFor="g3-rs-desc" required><Textarea id="g3-rs-desc" rows={5} value={desc} onChange={(e) => setDesc(e.target.value)} /></Field>
        <div>
          <p className="mb-1.5 text-sm font-semibold text-navy">Tệp đính kèm của phiên bản mới</p>
          <div className="space-y-2">{files.files.map((fl) => <FileChip key={fl.id} file={fl} compact onRemove={() => setFileIds((xs) => xs.filter((x) => x !== fl.id))} />)}</div>
          <UploadQueue uploader={uploader} />
          <input ref={inputRef} type="file" multiple className="sr-only" aria-label="Chọn tệp" onChange={(e) => { if (e.target.files?.length) uploader.add(e.target.files); e.target.value = ""; }} />
          <Button className="mt-2" size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => inputRef.current?.click()}>Thêm tệp</Button>
        </div>
      </div>
    </Modal>
  );
}

function CreateApprovalDialog({ open, conversationId, onClose, onCreated }: { open: boolean; conversationId: string | null; onClose: () => void; onCreated: (id: string) => void }) {
  const toast = useToast();
  const [kind, setKind] = React.useState("plan");
  const [title, setTitle] = React.useState("");
  const [desc, setDesc] = React.useState("");
  const [approvers, setApprovers] = React.useState<MemberLite[]>([]);
  const [due, setDue] = React.useState("");
  const [fileIds, setFileIds] = React.useState<string[]>([]);
  React.useEffect(() => { if (open) { setKind("plan"); setTitle(""); setDesc(""); setApprovers([]); setDue(""); setFileIds([]); } }, [open]);
  const files = useFiles(fileIds);
  const uploader = useUploader({ context_type: "approval", onDone: (fid) => setFileIds((xs) => [...xs, fid]) });
  const inputRef = React.useRef<HTMLInputElement>(null);
  const act = useG3Action(async (key: string) => (await api.post<ApprovalSummary>("/approvals", { kind, title: title.trim(), description: desc.trim(), approver_member_ids: approvers.map((x) => x.id), file_ids: fileIds, due_at: localInputToIso(due), source_conversation_id: conversationId }, key)).data);
  const fe = act.last.current?.fieldErrors ?? {};
  const why = title.trim().length < 5 ? "Tiêu đề tối thiểu 5 ký tự" : desc.trim().length < 10 ? "Mô tả tối thiểu 10 ký tự" : !approvers.length ? "Chọn ít nhất một người duyệt" : null;
  return (
    <Modal open={open} onClose={onClose} title="Tạo yêu cầu phê duyệt" size="lg" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={why} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: `Đã gửi ${r.code}` }); onCreated(r.id); } }}>Gửi yêu cầu</Button></>}>
      <div className="space-y-4">
        {conversationId ? <Notice tone="info">Thẻ phê duyệt sẽ được phát vào hội thoại nguồn sau khi gửi.</Notice> : null}
        <div className="grid gap-4 sm:grid-cols-[180px_minmax(0,1fr)]">
          <Field label="Loại" htmlFor="g3-na-kind"><Select id="g3-na-kind" value={kind} onChange={(e) => setKind(e.target.value)}>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select></Field>
          <Field label="Tiêu đề" htmlFor="g3-na-title" required error={fe.title}><Input id="g3-na-title" value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        </div>
        <Field label="Nội dung đề nghị" htmlFor="g3-na-desc" required error={fe.description}><Textarea id="g3-na-desc" rows={5} value={desc} onChange={(e) => setDesc(e.target.value)} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <MemberPicker id="g3-na-approvers" label="Người duyệt *" multiple value={approvers} onChange={setApprovers} />
            {fe.approver_member_ids ? <p className="mt-1 text-xs text-danger">{fe.approver_member_ids}</p> : null}
            <p className="mt-1 text-xs text-muted">Người gửi không tự duyệt. Nhiều người duyệt: quyết định hợp lệ đầu tiên được ghi nhận.</p>
          </div>
          <Field label="Hạn duyệt mong muốn" htmlFor="g3-na-due" error={fe.due_at}><Input id="g3-na-due" type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} /></Field>
        </div>
        <div>
          <p className="mb-1.5 text-sm font-semibold text-navy">Tệp đính kèm</p>
          <DropZone onFiles={(fl) => uploader.add(fl)}>
            <div className="rounded-lg border border-dashed border-border-strong p-4 text-center text-sm text-muted">Kéo thả tệp hoặc <button type="button" className="font-semibold text-primary hover:underline" onClick={() => inputRef.current?.click()}>chọn tệp</button></div>
          </DropZone>
          <input ref={inputRef} type="file" multiple className="sr-only" aria-label="Chọn tệp đính kèm" onChange={(e) => { if (e.target.files?.length) uploader.add(e.target.files); e.target.value = ""; }} />
          <div className="mt-2 space-y-2"><UploadQueue uploader={uploader} />{files.files.map((fl) => <FileChip key={fl.id} file={fl} compact onRemove={() => setFileIds((xs) => xs.filter((x) => x !== fl.id))} />)}</div>
        </div>
        {act.last.current && !Object.keys(fe).length ? <Notice tone="danger">{act.last.current.message}</Notice> : null}
        <p className="text-xs text-muted">Có thể theo dõi trạng thái tại tab <Link href="/approvals?box=mine" className="text-primary hover:underline">Yêu cầu của tôi</Link>.</p>
      </div>
    </Modal>
  );
}
