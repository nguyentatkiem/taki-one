"use client";
/**
 * M22 Giao dịch chưa khớp (G4). Hàng ngoại lệ: chưa rõ khách, lệch tiền, trùng nghi vấn, thiếu payout, chờ nguồn; có người phụ trách,
 * hạn tra soát, bằng chứng, trao đổi, kết quả. Không gán bằng tên gần giống (phân bổ chỉ qua màn phân bổ có khoá số dư).
 * Kết quả "Chưa xác định" giữ tới khi có bằng chứng.
 */
import * as React from "react";
import Link from "next/link";
import { CheckCircle2, MessageSquare, UserPlus, XCircle } from "lucide-react";
import { Button, Card, Checkbox, Drawer, Field, Input, Modal, Select, Textarea, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { DatasetBadge, Money, NoteBox, TimeText, useOfflineDraft } from "@/components/common";
import { CardLine, Chip, ErrorBox, MoneyOfflineBanner, Rows, fromLocalInput, toLocalInput, useMoneyGuard, Wide } from "@/components/g4-ui";
import { ApiError, api, newIdempotencyKey, qs, useApi, useUrlState } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";
import { dueHint } from "@/lib/format";

interface Exc {
  id: string; code: string; kind: string; kind_label: string; title: string; source_code: string; amount: string | null; value_label: string | null; dataset: string;
  status: string; status_label: string; status_tone: string; outcome_label: string; owner: { id: string; display_name: string } | null; owner_label: string; due_at: string | null; overdue: boolean;
  evidence: { label: string; ref: string }[]; comments: { by: string; at: string; text: string; system?: boolean; flags?: string[]; by_member: { display_name: string } | null }[];
  resolution: string | null; resolved_at: string | null; version: number;
  source: { receipt: { id: string; code: string } | null; import: { batch_id: string; batch_code: string; line_no: number; row_status: string } | null; payout: { code: string } | null; provider_transaction: { external_id: string } | null };
  actions: { assign: { allowed: boolean; reason: string | null }; resolve: { allowed: boolean; reason: string | null }; dismiss: { allowed: boolean; reason: string | null }; allocate_link: string | null; import_choice: boolean };
}
interface ListData { items: Exc[]; summary: { total: number; overdue: number; unassigned: number; amount_known: string; amount_unknown_count: number }; owners: { id: string; display_name: string }[]; kinds: { key: string; label: string }[]; statuses: { key: string; label: string }[]; rules: string[] }

function value(e: Exc) {
  return e.value_label ? <span>{e.value_label}{e.amount && e.value_label !== "Chưa rõ" ? <span className="block text-xs text-muted"><Money value={e.amount} /></span> : null}</span> : <Money value={e.amount} />;
}

function AssignModal({ open, onClose, items, owners, initial, onDone, nowIso }: { open: boolean; onClose: () => void; items: Exc[]; owners: { id: string; display_name: string }[]; initial: string | null; onDone: () => void; nowIso: string }) {
  const toast = useToast();
  const assignable = items.filter((i) => i.actions.assign.allowed);
  const [excId, setExcId] = React.useState(initial ?? "");
  const [owner, setOwner] = React.useState("");
  const [due, setDue] = React.useState(toLocalInput(new Date(Date.parse(nowIso) + 2 * 86_400_000).toISOString()));
  const [note, setNote] = React.useState("");
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<ApiError | null>(null);
  React.useEffect(() => {
    if (open) {
      setExcId(initial ?? assignable.find((i) => !i.owner)?.id ?? assignable[0]?.id ?? "");
      setError(null);
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const exc = items.find((i) => i.id === excId);
  const submit = async () => {
    if (!exc) return;
    setPending(true);
    setError(null);
    try {
      await api.post(`/exceptions/${exc.id}/assign`, { owner_member_id: owner, due_at: fromLocalInput(due), expected_version: exc.version, ...(note.trim() ? { note: note.trim() } : {}) }, newIdempotencyKey("exc"));
      toast.push({ tone: "success", title: `Đã phân công ${exc.code}` });
      onDone();
      onClose();
    } catch (e) {
      setError(e as ApiError);
    } finally {
      setPending(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title="Phân công xử lý" size="md" footer={<div className="flex justify-end gap-2"><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={pending} disabledReason={!exc ? "Chọn ngoại lệ" : !owner ? "Chọn người phụ trách" : null} onClick={submit}>Phân công</Button></div>}>
      <div className="space-y-4">
        <Field label="Ngoại lệ" htmlFor="as-exc">
          <Select id="as-exc" value={excId} onChange={(e) => setExcId(e.target.value)}>
            {assignable.map((i) => <option key={i.id} value={i.id}>{i.code} · {i.source_code} · {i.kind_label} · {i.owner_label}</option>)}
          </Select>
        </Field>
        <Field label="Người phụ trách" htmlFor="as-owner" hint="Tài chính hoặc kế toán có phạm vi pháp nhân của ngoại lệ">
          <Select id="as-owner" value={owner} onChange={(e) => setOwner(e.target.value)}>
            <option value="">Chọn người</option>
            {owners.map((o) => <option key={o.id} value={o.id}>{o.display_name}</option>)}
          </Select>
        </Field>
        <Field label="Hạn tra soát" htmlFor="as-due"><Input id="as-due" type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} /></Field>
        <Field label="Ghi chú" htmlFor="as-note"><Textarea id="as-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        <NoteBox>Không gán khoản tiền cho khách theo tên gần giống. Người phụ trách tra soát với ngân hàng/cổng thu trước hạn.</NoteBox>
        <ErrorBox error={error} onReload={onDone} />
      </div>
    </Modal>
  );
}

function ExceptionDrawer({ exc, onClose, onChanged, onAssign, offlineReason }: { exc: Exc | null; onClose: () => void; onChanged: () => void; onAssign: (id: string) => void; offlineReason: string | null }) {
  const toast = useToast();
  const [comment, setComment, clearComment] = useOfflineDraft(`exc-comment:${exc?.id ?? "none"}`);
  const [investigate, setInvestigate] = React.useState(false);
  const [mode, setMode] = React.useState<"resolve" | "dismiss" | null>(null);
  const [resolution, setResolution] = React.useState("");
  const [evidence, setEvidence] = React.useState("");
  const [importAction, setImportAction] = React.useState<"" | "commit_as_new" | "mark_duplicate">("");
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<ApiError | null>(null);
  React.useEffect(() => { setMode(null); setError(null); setResolution(""); setEvidence(""); setImportAction(""); }, [exc?.id]);
  if (!exc) return <Drawer open={false} onClose={onClose} title="">{null}</Drawer>;
  const post = async (path: string, payload: Record<string, unknown>, done: string, after?: () => void) => {
    setPending(true);
    setError(null);
    try {
      await api.post(path, payload, newIdempotencyKey("exc"));
      toast.push({ tone: "success", title: done });
      after?.();
      setMode(null);
      onChanged();
    } catch (e) {
      setError(e as ApiError);
    } finally {
      setPending(false);
    }
  };
  return (
    <Drawer open onClose={onClose} title={`${exc.code} · ${exc.kind_label}`} width={620}>
      <div className="space-y-5">
        <div className="flex flex-wrap items-center gap-2"><Chip tone={exc.status_tone}>{exc.status_label}</Chip><Chip tone={exc.status === "resolved" ? "success" : "warning"}>Kết quả: {exc.outcome_label}</Chip><DatasetBadge dataset={exc.dataset} /></div>
        <p className="text-[15px] text-navy">{exc.title}</p>
        <dl className="divide-y divide-border rounded-lg border border-border text-[15px]">
          {[
            ["Mã nguồn", exc.source_code],
            ["Giá trị", exc.amount ? <Money key="m" value={exc.amount} /> : exc.value_label ?? "Chưa rõ"],
            ["Phụ trách", exc.owner?.display_name ?? exc.owner_label],
            ["Hạn tra soát", exc.due_at ? <span key="d"><TimeText iso={exc.due_at} />{exc.overdue ? <span className="ml-2 font-semibold text-danger">Quá hạn</span> : null}</span> : "Chưa đặt"]
          ].map(([l, v]) => (
            <div key={String(l)} className="grid grid-cols-[130px_1fr] gap-3 px-4 py-2.5"><dt className="text-muted">{l}</dt><dd className="font-semibold text-navy">{v}</dd></div>
          ))}
        </dl>
        {exc.actions.allocate_link ? <NoteBox>Khoản thu đã xác nhận nhưng chưa rõ khách: giữ chưa phân bổ. Khi có bằng chứng người chuyển, <Link href={exc.actions.allocate_link} className="font-semibold text-primary hover:underline">mở màn phân bổ (có khoá số dư)</Link>; không gán theo tên gần giống.</NoteBox> : null}
        <section>
          <h3 className="mb-2 font-bold text-navy">Bằng chứng</h3>
          {exc.evidence.length ? <ul className="list-disc space-y-1 pl-5 text-[15px]">{exc.evidence.map((e, i) => <li key={i}>{e.label} <span className="text-muted">· {e.ref}</span></li>)}</ul> : <p className="text-sm text-muted">Chưa có bằng chứng.</p>}
        </section>
        <section>
          <h3 className="mb-2 font-bold text-navy">Trao đổi</h3>
          <ul className="space-y-2">
            {exc.comments.map((c, i) => (
              <li key={i} className="rounded-lg bg-subtle px-3 py-2 text-[15px]">
                <p className="whitespace-pre-wrap break-words text-navy">{c.text}</p>
                <p className="mt-1 text-xs text-muted">{c.by_member?.display_name ?? "Hệ thống"} · <TimeText iso={c.at} />{c.flags?.length ? ` · ${c.flags[0]}` : ""}</p>
              </li>
            ))}
            {!exc.comments.length ? <li className="text-sm text-muted">Chưa có trao đổi.</li> : null}
          </ul>
          {exc.actions.resolve.allowed ? (
            <div className="mt-3 space-y-2">
              <Field label="Ghi trao đổi (giữ nháp khi mất mạng)" htmlFor="ex-cm"><Textarea id="ex-cm" rows={3} value={comment} onChange={(e) => setComment(e.target.value)} /></Field>
              {exc.status === "assigned" ? <Checkbox label="Bắt đầu tra soát (chuyển sang Đang tra soát)" checked={investigate} onChange={setInvestigate} /> : null}
              <Button icon={<MessageSquare className="h-4 w-4" />} disabledReason={offlineReason ? "Đang ngoại tuyến: nháp được giữ, gửi khi có mạng" : comment.trim().length < 2 ? "Nhập nội dung" : null} loading={pending} onClick={() => post(`/exceptions/${exc.id}/comment`, { text: comment.trim(), ...(investigate ? { start_investigation: true } : {}) }, "Đã ghi trao đổi", clearComment)}>Gửi trao đổi</Button>
            </div>
          ) : null}
        </section>
        {exc.resolution ? <NoteBox>Kết quả: {exc.resolution}</NoteBox> : null}
        <ErrorBox error={error} onReload={onChanged} />
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" icon={<UserPlus className="h-4 w-4" />} disabledReason={offlineReason ?? (exc.actions.assign.allowed ? null : exc.actions.assign.reason)} onClick={() => onAssign(exc.id)}>Phân công xử lý</Button>
          <Button icon={<CheckCircle2 className="h-4 w-4" />} disabledReason={offlineReason ?? (exc.actions.resolve.allowed ? null : exc.actions.resolve.reason)} onClick={() => setMode("resolve")}>Đã xử lý</Button>
          <Button variant="ghost" icon={<XCircle className="h-4 w-4" />} disabledReason={offlineReason ?? (exc.actions.dismiss.allowed ? null : exc.actions.dismiss.reason)} onClick={() => setMode("dismiss")}>Bỏ qua</Button>
        </div>
      </div>
      <Modal open={mode !== null} onClose={() => setMode(null)} title={mode === "resolve" ? `Ghi kết quả ${exc.code}` : `Bỏ qua ${exc.code}`} size="md" footer={
        <div className="flex justify-end gap-2">
          <Button onClick={() => setMode(null)}>Huỷ</Button>
          {mode === "resolve" ? (
            <Button variant="primary" loading={pending} disabledReason={resolution.trim().length < 5 ? "Ghi kết quả tối thiểu 5 ký tự" : evidence.trim().length < 3 ? "Cần tham chiếu bằng chứng" : exc.actions.import_choice && !importAction ? "Chọn kết luận cho dòng sao kê" : null} onClick={() => post(`/exceptions/${exc.id}/resolve`, { resolution: resolution.trim(), evidence_ref: evidence.trim(), expected_version: exc.version, ...(importAction ? { import_action: importAction } : {}) }, `Đã xử lý ${exc.code}`)}>Ghi kết quả</Button>
          ) : (
            <Button variant="danger" loading={pending} disabledReason={resolution.trim().length < 5 ? "Ghi lý do tối thiểu 5 ký tự" : null} onClick={() => post(`/exceptions/${exc.id}/dismiss`, { reason: resolution.trim(), expected_version: exc.version }, `Đã bỏ qua ${exc.code}`)}>Bỏ qua</Button>
          )}
        </div>
      }>
        <div className="space-y-4">
          <Field label={mode === "resolve" ? "Kết quả xử lý" : "Lý do bỏ qua"} htmlFor="ex-res" required><Textarea id="ex-res" rows={3} value={resolution} onChange={(e) => setResolution(e.target.value)} /></Field>
          {mode === "resolve" ? <Field label="Tham chiếu bằng chứng" htmlFor="ex-ev" required hint="Ví dụ: thư tra soát ngân hàng, mã phản hồi cổng thu"><Input id="ex-ev" value={evidence} onChange={(e) => setEvidence(e.target.value)} /></Field> : null}
          {mode === "resolve" && exc.actions.import_choice ? (
            <Field label="Kết luận dòng sao kê va chạm" htmlFor="ex-imp" required>
              <Select id="ex-imp" value={importAction} onChange={(e) => setImportAction(e.target.value as typeof importAction)}>
                <option value="">Chọn kết luận</option>
                <option value="commit_as_new">Là giao dịch riêng: ghi khoản thu mới (sau khi lô đã ghi)</option>
                <option value="mark_duplicate">Trùng giao dịch đã có: không ghi</option>
              </Select>
            </Field>
          ) : null}
          {mode === "dismiss" && exc.kind === "unknown_customer" ? <NoteBox tone="warning">Khoản thu còn tiền chưa phân bổ không bỏ qua được: phân bổ theo bằng chứng hoặc lập hoàn.</NoteBox> : null}
        </div>
      </Modal>
    </Drawer>
  );
}

export default function ExceptionsPage() {
  const { session } = useSession();
  const [f, setF] = useUrlState({ status: "open", owner: "all", month: "", id: "" });
  const state = useApi<ListData>(`/reconciliation/exceptions${qs({ status: f.status, owner: f.owner, month: f.month || null })}`);
  const guard = useMoneyGuard(state.reload);
  const [assign, setAssign] = React.useState<{ open: boolean; id: string | null }>({ open: false, id: null });
  useRealtime(["exception.updated", "reconciliation.updated", "resync"], () => state.reload());
  const nowIso = session?.now ?? new Date().toISOString();
  const month = nowIso.slice(0, 7);
  const selected = state.data?.items.find((i) => i.id === f.id) ?? null;
  return (
    <>
      <PageHeader
        code="M22"
        title="Giao dịch chưa khớp"
        subtitle="Chưa rõ khách · Phạm vi được cấp quyền"
        breadcrumb={[{ href: "/reconciliation", label: "Đối soát" }, { href: "/reconciliation/exceptions", label: "Giao dịch chưa khớp" }]}
        actions={<Wide><Button variant="primary" size="lg" className="w-full" icon={<UserPlus className="h-5 w-5" />} disabledReason={guard.offlineReason ?? (state.data && !state.data.items.some((i) => i.actions.assign.allowed) ? "Không có ngoại lệ bạn được phân công" : null)} onClick={() => setAssign({ open: true, id: null })}>Phân công xử lý</Button></Wide>}
      />
      <MoneyOfflineBanner online={guard.online} reconnected={guard.reconnected} onDismiss={guard.dismiss} />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <label className="sr-only" htmlFor="ex-st">Trạng thái</label>
        <Select id="ex-st" className="h-11 w-full sm:w-auto" value={f.status} onChange={(e) => setF({ status: e.target.value })}>
          <option value="open">Đang mở (tất cả trạng thái xử lý)</option>
          <option value="all">Tất cả trạng thái</option>
          {(state.data?.statuses ?? []).map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
        </Select>
        <label className="sr-only" htmlFor="ex-ow">Người phụ trách</label>
        <Select id="ex-ow" className="h-11 w-full sm:w-auto" value={f.owner} onChange={(e) => setF({ owner: e.target.value })}>
          <option value="all">Tất cả người phụ trách</option>
          <option value="me">Của tôi</option>
          <option value="none">Chưa phân công</option>
          {(state.data?.owners ?? []).map((o) => <option key={o.id} value={o.id}>{o.display_name}</option>)}
        </Select>
        <label className="sr-only" htmlFor="ex-mo">Tháng</label>
        <Select id="ex-mo" className="h-11 w-full sm:w-auto" value={f.month} onChange={(e) => setF({ month: e.target.value })}>
          <option value="">Mọi tháng</option>
          <option value={month}>Tháng {month.slice(5, 7)}/{month.slice(0, 4)}</option>
        </Select>
        <div className="ml-auto"><MetaBar meta={state.meta} onRefresh={state.reload} /></div>
      </div>
      <ApiState state={state}>
        {(d) => (
          <div className="space-y-5">
            <Card title="Ngoại lệ cần xác minh" subtitle={`${d.summary.total} ngoại lệ · ${d.summary.unassigned} chưa phân công · ${d.summary.overdue} quá hạn tra soát`}>
              <Rows
                caption="Ngoại lệ cần xác minh"
                head={["Mã nguồn", "Giá trị", "Vấn đề", "Phụ trách", "Hạn tra soát"]}
                rows={d.items.map((e) => ({
                  key: e.id,
                  onClick: () => setF({ id: e.id }),
                  highlight: e.id === f.id,
                  cells: [
                    <span key="c">{e.source_code}<span className="block text-xs font-normal text-muted">{e.code}</span></span>,
                    value(e),
                    <span key="k" className="block">{e.kind_label}<span className="mt-1 flex flex-wrap gap-1"><Chip tone={e.status_tone}>{e.status_label}</Chip><DatasetBadge dataset={e.dataset} /></span></span>,
                    e.owner_label,
                    e.due_at ? <span key="d" className={e.overdue ? "font-semibold text-danger" : undefined}><TimeText iso={e.due_at} />{(() => { const h = dueHint(e.due_at, nowIso); return h ? <span className="block text-xs">{h.text}</span> : null; })()}</span> : "Chưa đặt"
                  ],
                  card: (
                    <>
                      <div className="flex items-center justify-between gap-2"><p className="font-bold text-navy">{e.source_code}</p><Chip tone={e.status_tone}>{e.status_label}</Chip></div>
                      <CardLine label="Giá trị" strong>{value(e)}</CardLine>
                      <CardLine label="Vấn đề">{e.kind_label}</CardLine>
                      <CardLine label="Phụ trách">{e.owner_label}</CardLine>
                      <CardLine label="Hạn">{e.due_at ? <TimeText iso={e.due_at} /> : "Chưa đặt"}</CardLine>
                    </>
                  )
                }))}
                empty={<p className="py-8 text-center text-[15px] text-muted">Không có ngoại lệ trong bộ lọc.</p>}
              />
              <div className="mt-5"><NoteBox>{d.rules.join(" ")}</NoteBox></div>
            </Card>
            <AssignModal open={assign.open} onClose={() => setAssign({ open: false, id: null })} items={d.items} owners={d.owners} initial={assign.id} onDone={state.reload} nowIso={nowIso} />
          </div>
        )}
      </ApiState>
      <ExceptionDrawer exc={selected} onClose={() => setF({ id: null })} onChanged={state.reload} onAssign={(id) => setAssign({ open: true, id })} offlineReason={guard.offlineReason} />
    </>
  );
}
