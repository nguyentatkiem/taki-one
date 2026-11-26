"use client";
/**
 * G3 · M22 Chốt thắng hoặc chốt mất. Thắng cần báo giá khách chấp nhận hoặc bằng chứng được duyệt (máy chủ kiểm);
 * mất bắt buộc lý do + ghi chú + đối thủ nếu biết. Thắng KHÔNG đồng nghĩa đã thu tiền (AC13).
 * Cơ hội đã đóng: xem kết quả, lịch sử lần chốt; mở lại cần quyền và lý do, giữ lịch sử lần đóng (AC27).
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CheckCircle2, RotateCcw, Send } from "lucide-react";
import { Button, Card, Field, Input, KeyValue, Notice, Select, StatusBadge, Tabs, Textarea, cn, useToast } from "@taki/design-system";
import { PageHeader, ApiState, MetaBar } from "@/components/page";
import { Money } from "@/components/common";
import { api, useAction, useApi, useUrlState } from "@/lib/api";
import { useOnline, useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";
import { dateTime, dmy, money } from "@/lib/format";
import { CollectionText, ServerProblem, fromLocalInput, moneyInput, type Closure, type Collection, type MemberV, type StageV } from "./g3-common";

interface CloseContext {
  opportunity: { id: string; code: string; name: string; status: "open" | "won" | "lost"; status_label: string; version: number; amount: string | null; agreed_amount: string | null; currency: string; expected_close_date: string | null; closed_at: string | null; stage: { id: string; name: string } | null; customer: { id: string; display_name: string } | null; owner: MemberV | null; close_reason_label: string | null; close_note: string | null; competitor: string | null };
  accepted_quotes: { quote_version_id: string; quote_id: string; quote_code: string; version_no: number; net_before_tax: string | null; accepted_at: string | null; evidence_note: string | null }[];
  approved_evidence: { note: string | null; amount: string | null; approved_by: string; approved_at: string } | null;
  pending_evidence: { approval_id: string; amount: string | null; note: string | null; requested_at: string; approvers: MemberV[] } | null;
  win: { allowed: boolean; missing: { key: string; label: string }[]; source: { kind: string; amount: string | null; label: string } | null; default_amount: string | null };
  loss_reasons: { code: string; label: string; requires_competitor: boolean; allowed: boolean; disallowed_reason: string | null; counts_in_win_rate: boolean }[];
  closures: Closure[];
  reopen: { targets: StageV[]; default_stage_id: string | null; require_next_action: boolean; next_action: string | null; next_action_due_at: string | null };
  permissions: { close: boolean; reopen: boolean; request_won_evidence: boolean; has_reopen_permission: boolean };
  collection: Collection | null;
  today: string;
}

const FORM_ID = "g3-close-form";

function AfterWin({ collection }: { collection: Collection | null }) {
  const steps = [
    { title: "Tạo hoặc liên kết đơn", detail: "Hệ thống đơn hàng dùng business key chống trùng" },
    { title: "Yêu cầu bàn giao", detail: "Người nhận phải xác nhận; quyền học chỉ cấp khi điều kiện thanh toán đạt" },
    { title: "Theo dõi tiền thực thu", detail: "Đọc từ nguồn tài chính, CRM không sửa tiền" }
  ];
  return (
    <Card title="Sau khi xác nhận thắng">
      <ol className="space-y-4">
        {steps.map((s) => (
          <li key={s.title} className="flex gap-3 border-b border-border pb-4 last:border-0">
            <span className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full bg-primary" aria-hidden />
            <span><span className="block font-semibold text-navy">{s.title}</span><span className="text-sm text-muted">{s.detail}</span></span>
          </li>
        ))}
      </ol>
      {collection ? <p className="mt-2 text-sm">Trạng thái thu tiền hiện tại: <CollectionText c={collection} /></p> : null}
      <Notice tone="warning" className="mt-4">Thắng không đồng nghĩa đã thu tiền.</Notice>
    </Card>
  );
}

function ClosureHistory({ closures }: { closures: Closure[] }) {
  if (!closures.length) return null;
  return (
    <Card title="Lịch sử lần chốt" subtitle="Không xoá lần đóng cũ; báo cáo theo lần đóng hợp lệ cuối">
      <ul className="space-y-3 text-sm">
        {closures.map((c) => (
          <li key={c.id} className="flex flex-wrap items-start justify-between gap-2 border-b border-border pb-3 last:border-0">
            <span className="min-w-0">
              <span className="font-semibold text-navy">{c.outcome === "won" ? "Chốt thắng" : c.outcome === "lost" ? "Chốt mất" : "Mở lại"}</span>
              {c.amount ? <> · <Money value={c.amount} currency={c.currency} /></> : null}
              {c.reason_label ? ` · ${c.reason_label}` : ""}
              {c.competitor ? ` · đối thủ: ${c.competitor}` : ""}
              {c.note ? <span className="block text-muted">{c.note}</span> : null}
              {c.evidence?.counts_in_win_rate === false ? <span className="block text-xs text-muted">Lead chưa đủ điều kiện: không tính vào tỷ lệ thắng</span> : null}
              <span className="block text-xs text-muted">{dateTime(c.closed_at)} · {c.closed_by?.display_name ?? ""} · phiên bản {c.opportunity_version}</span>
            </span>
            {c.outcome !== "reopened" ? <StatusBadge tone={c.valid ? "success" : "neutral"}>{c.valid ? "Đang hiệu lực" : "Đã mở lại"}</StatusBadge> : null}
          </li>
        ))}
      </ul>
    </Card>
  );
}

function EvidenceRequest({ c, onDone }: { c: CloseContext; onDone: () => void }) {
  const toast = useToast();
  const [amount, setAmount] = React.useState(c.opportunity.amount ?? "");
  const [note, setNote] = React.useState("");
  const [ref, setRef] = React.useState("");
  const send = useAction(async (key) => (await api.post<{ approval_id: string }>(`/opportunities/${c.opportunity.id}/won-evidence`, { expected_version: c.opportunity.version, amount: moneyInput(amount), evidence_note: note.trim(), ...(ref.trim() ? { evidence_ref: ref.trim() } : {}) }, key)).data, { silent: true });
  const fe = send.error?.fieldErrors ?? {};
  if (c.pending_evidence) {
    return (
      <Notice tone="info" title="Bằng chứng thắng đang chờ duyệt">
        <Money value={c.pending_evidence.amount} /> trước thuế · {c.pending_evidence.note}. Người duyệt: {c.pending_evidence.approvers.map((m) => m.display_name).join(", ") || "chưa xác định"} · gửi {dateTime(c.pending_evidence.requested_at)}.{" "}
        <Link href={`/approvals/${c.pending_evidence.approval_id}`} className="font-semibold underline">Mở yêu cầu duyệt</Link>
      </Notice>
    );
  }
  if (!c.permissions.request_won_evidence) return null;
  return (
    <div className="rounded-lg border border-border bg-subtle/50 p-4">
      <p className="mb-3 font-semibold text-navy">Gửi bằng chứng thắng để trưởng nhóm duyệt</p>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <Field label="Giá trị trên bằng chứng (trước thuế, VND)" htmlFor="g3-ev-amt" error={fe.amount} hint={amount ? money(moneyInput(amount)) : undefined}><Input id="g3-ev-amt" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
        <Field label="Tham chiếu (số hợp đồng, email…)" htmlFor="g3-ev-ref" error={fe.evidence_ref}><Input id="g3-ev-ref" value={ref} onChange={(e) => setRef(e.target.value)} maxLength={300} /></Field>
      </div>
      <Field label="Mô tả bằng chứng" required htmlFor="g3-ev-note" error={fe.evidence_note} className="mt-3"><Textarea id="g3-ev-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} /></Field>
      <div className="mt-3 flex items-center gap-2">
        <Button icon={<Send className="h-4 w-4" />} loading={send.pending} disabledReason={note.trim().length < 10 ? "Mô tả bằng chứng tối thiểu 10 ký tự" : !moneyInput(amount) ? "Nhập giá trị" : null} onClick={async () => { const r = await send.run(); if (r) { toast.push({ tone: "success", title: "Đã gửi bằng chứng để duyệt" }); onDone(); } }}>Gửi duyệt</Button>
        <span className="text-xs text-muted">Người phụ trách không tự duyệt bằng chứng của mình.</span>
      </div>
      <div className="mt-2"><ServerProblem error={send.error} onReload={() => { send.setError(null); onDone(); }} /></div>
    </div>
  );
}

function OpenForm({ c, reload }: { c: CloseContext; reload: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const online = useOnline();
  const { can } = useSession();
  const [url, setUrl] = useUrlState({ outcome: "won" });
  const outcome = (url.outcome === "lost" ? "lost" : "won") as "won" | "lost";
  const [won, setWon] = React.useState({ amount: c.win.default_amount ?? "", quote: c.accepted_quotes[0]?.quote_version_id ?? "", note: "", closed_on: c.today });
  const [lost, setLost] = React.useState({ reason: "", note: "", competitor: "", next_plan: "", follow_up_on: "", closed_on: c.today });
  const submit = useAction(async (key) => {
    const body = outcome === "won"
      ? { outcome, expected_version: c.opportunity.version, ...(won.amount ? { agreed_amount: moneyInput(won.amount) } : {}), ...(won.quote && won.quote !== "__evidence" ? { quote_version_id: won.quote } : {}), ...(won.note.trim() ? { evidence_note: won.note.trim() } : {}), closed_on: won.closed_on }
      : { outcome, expected_version: c.opportunity.version, reason_code: lost.reason || undefined, note: lost.note.trim() || undefined, ...(lost.competitor.trim() ? { competitor: lost.competitor.trim() } : {}), ...(lost.next_plan.trim() ? { next_plan: lost.next_plan.trim() } : {}), ...(lost.follow_up_on ? { follow_up_on: lost.follow_up_on } : {}), closed_on: lost.closed_on };
    return (await api.post<{ status: string; collection: Collection | null }>(`/opportunities/${c.opportunity.id}/close`, body, key)).data;
  }, { silent: true });
  const fe = submit.error?.fieldErrors ?? {};
  const reason = c.loss_reasons.find((r) => r.code === lost.reason);
  const blocked = !c.permissions.close ? (can("opportunity.close") ? "Bạn chỉ có quyền xem cơ hội này" : "Bạn không có quyền chốt cơ hội") : !online ? "Đang mất kết nối" : outcome === "won" ? (!c.win.allowed ? "Chưa có báo giá khách chấp nhận hoặc bằng chứng được duyệt" : null) : !lost.reason ? "Chọn lý do mất" : lost.note.trim().length < 5 ? "Ghi chú tối thiểu 5 ký tự" : reason?.requires_competitor && !lost.competitor.trim() ? "Lý do này cần ghi đối thủ" : null;
  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const r = await submit.run();
    if (r) {
      toast.push({ tone: "success", title: r.status === "won" ? `Đã chốt thắng ${c.opportunity.code}` : `Đã chốt mất ${c.opportunity.code}`, detail: r.status === "won" ? `Thanh toán: ${r.collection?.label ?? "đọc từ nguồn tài chính"}` : undefined });
      router.push(`/opportunities/${c.opportunity.id}`);
    }
  };
  return (
    <form id={FORM_ID} onSubmit={onSubmit}>
      <Card title={`Kết quả cơ hội ${c.opportunity.code}`} subtitle={`${c.opportunity.customer?.display_name ?? ""} · ${c.opportunity.name} · giai đoạn ${c.opportunity.stage?.name ?? ""}`}>
        <Tabs tabs={[{ key: "won", label: "Chốt thắng" }, { key: "lost", label: "Chốt mất" }]} value={outcome} onChange={(v) => { setUrl({ outcome: v }); submit.setError(null); }} />
        <div className="mt-5 space-y-4">
          {outcome === "won" ? (
            <>
              {!c.win.allowed ? (
                <Notice tone="warning" title="Chưa đủ điều kiện thắng">{c.win.missing.map((m) => m.label).join("; ")}. Bản báo giá chờ duyệt hoặc mới phát hành chưa phải bằng chứng khách chấp nhận.</Notice>
              ) : (
                <Notice tone="success" title="Có bằng chứng thắng">{c.win.source?.label}</Notice>
              )}
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <Field label="Giá trị chốt trước thuế (VND)" htmlFor="g3-won-amt" error={fe.agreed_amount} hint={won.amount ? money(moneyInput(won.amount), c.opportunity.currency) : "Chưa xác nhận"}>
                  <Input id="g3-won-amt" inputMode="numeric" placeholder="Chưa xác nhận" value={won.amount} onChange={(e) => setWon({ ...won, amount: e.target.value })} disabled={!c.win.allowed} invalid={Boolean(fe.agreed_amount)} />
                </Field>
                <Field label="Ngày chốt" htmlFor="g3-won-date" error={fe.closed_on}>
                  <Input id="g3-won-date" type="date" max={c.today} value={won.closed_on} onChange={(e) => setWon({ ...won, closed_on: e.target.value })} />
                </Field>
                <Field label="Bằng chứng" htmlFor="g3-won-ev" error={fe.quote_version_id}>
                  <Select id="g3-won-ev" value={won.quote || (c.approved_evidence ? "__evidence" : "")} onChange={(e) => {
                    const q = c.accepted_quotes.find((x) => x.quote_version_id === e.target.value);
                    setWon({ ...won, quote: e.target.value, amount: q?.net_before_tax ?? c.approved_evidence?.amount ?? won.amount });
                  }} disabled={!c.win.allowed}>
                    {!c.win.allowed ? <option value="">Chưa đính kèm</option> : null}
                    {c.accepted_quotes.map((q) => <option key={q.quote_version_id} value={q.quote_version_id}>{q.quote_code} v{q.version_no} · khách chấp nhận {q.accepted_at ? dmy(q.accepted_at) : ""}</option>)}
                    {c.approved_evidence ? <option value="__evidence">Bằng chứng đã duyệt · {c.approved_evidence.note ?? ""}</option> : null}
                  </Select>
                </Field>
                <Field label="Quyền xác nhận" htmlFor="g3-won-perm">
                  <Input id="g3-won-perm" readOnly value={c.permissions.close ? "Theo vai trò: bạn được chốt cơ hội này" : "Theo vai trò: không có quyền chốt"} />
                </Field>
              </div>
              <Field label="Ghi chú bằng chứng" htmlFor="g3-won-note" error={fe.evidence_note}>
                <Textarea id="g3-won-note" rows={2} value={won.note} onChange={(e) => setWon({ ...won, note: e.target.value })} maxLength={2000} disabled={!c.win.allowed} />
              </Field>
              {!c.win.allowed ? <EvidenceRequest c={c} onDone={reload} /> : null}
              <Notice tone="info">Khi chốt mất: bắt buộc lý do, ghi chú và đối thủ nếu đã biết.</Notice>
            </>
          ) : (
            <>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <Field label="Lý do mất" required htmlFor="g3-lost-reason" error={fe.reason_code}>
                  <Select id="g3-lost-reason" value={lost.reason} onChange={(e) => setLost({ ...lost, reason: e.target.value })} invalid={Boolean(fe.reason_code)}>
                    <option value="">Chọn lý do</option>
                    {c.loss_reasons.map((r) => <option key={r.code} value={r.code} disabled={!r.allowed} title={r.disallowed_reason ?? undefined}>{r.label}{r.disallowed_reason ? ` (${r.disallowed_reason})` : ""}</option>)}
                  </Select>
                </Field>
                <Field label="Ngày chốt" htmlFor="g3-lost-date" error={fe.closed_on}>
                  <Input id="g3-lost-date" type="date" max={c.today} value={lost.closed_on} onChange={(e) => setLost({ ...lost, closed_on: e.target.value })} />
                </Field>
                <Field label={reason?.requires_competitor ? "Đối thủ" : "Đối thủ (nếu đã biết)"} required={reason?.requires_competitor} htmlFor="g3-lost-comp" error={fe.competitor}>
                  <Input id="g3-lost-comp" value={lost.competitor} onChange={(e) => setLost({ ...lost, competitor: e.target.value })} maxLength={200} invalid={Boolean(fe.competitor)} />
                </Field>
                <Field label="Hẹn liên hệ lại" htmlFor="g3-lost-follow">
                  <Input id="g3-lost-follow" type="date" min={c.today} value={lost.follow_up_on} onChange={(e) => setLost({ ...lost, follow_up_on: e.target.value })} />
                </Field>
              </div>
              <Field label="Ghi chú" required htmlFor="g3-lost-note" error={fe.note}>
                <Textarea id="g3-lost-note" rows={3} value={lost.note} onChange={(e) => setLost({ ...lost, note: e.target.value })} maxLength={2000} invalid={Boolean(fe.note)} />
              </Field>
              <Field label="Phương án tiếp" htmlFor="g3-lost-plan" hint="Ví dụ: mời tham dự workshop quý sau">
                <Input id="g3-lost-plan" value={lost.next_plan} onChange={(e) => setLost({ ...lost, next_plan: e.target.value })} maxLength={500} />
              </Field>
              {reason && !reason.counts_in_win_rate ? <Notice tone="info">Lead chưa đủ điều kiện: đóng lại nhưng không tính là cơ hội mất trong tỷ lệ thắng.</Notice> : <Notice tone="info">Khi chốt mất: bắt buộc lý do, ghi chú và đối thủ nếu đã biết.</Notice>}
            </>
          )}
          <ServerProblem error={submit.error && !Object.keys(fe).length ? submit.error : submit.error?.code === "VERSION_CONFLICT" ? submit.error : null} onReload={() => { submit.setError(null); reload(); }} />
          <div className="flex justify-end md:hidden">
            <Button type="submit" variant="primary" size="lg" className="w-full" loading={submit.pending} disabledReason={blocked} icon={<CheckCircle2 className="h-5 w-5" />}>Xác nhận kết quả</Button>
          </div>
        </div>
      </Card>
    </form>
  );
}

function ReopenForm({ c, reload }: { c: CloseContext; reload: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const [f, setF] = React.useState({ reason: "", stage: c.reopen.default_stage_id ?? "", next_action: "", due: "" });
  const act = useAction(async (key) => (await api.post(`/opportunities/${c.opportunity.id}/reopen`, { expected_version: c.opportunity.version, reason: f.reason.trim(), ...(f.stage ? { to_stage_id: f.stage } : {}), ...(f.next_action.trim() ? { next_action: f.next_action.trim() } : {}), ...(fromLocalInput(f.due) ? { next_action_due_at: fromLocalInput(f.due)! } : {}) }, key)).data, { silent: true });
  const fe = act.error?.fieldErrors ?? {};
  const denied = !c.permissions.has_reopen_permission ? "Mở lại cần quyền của trưởng nhóm hoặc giám đốc kinh doanh" : !c.permissions.reopen ? "Cơ hội ngoài phạm vi bạn được sửa" : null;
  const blocked = denied ?? (f.reason.trim().length < 5 ? "Nhập lý do tối thiểu 5 ký tự" : c.reopen.require_next_action && (!f.next_action.trim() || !f.due) ? "Cần bước tiếp và hạn" : null);
  return (
    <Card title="Mở lại cơ hội" subtitle="Cần quyền và lý do; lần đóng cũ vẫn được giữ trong lịch sử, báo cáo snapshot cũ không bị sửa">
      {denied ? <Notice tone="neutral">{denied}.</Notice> : null}
      <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
        <Field label="Giai đoạn mở lại" htmlFor="g3-ro-stage" error={fe.to_stage_id}>
          <Select id="g3-ro-stage" value={f.stage} onChange={(e) => setF({ ...f, stage: e.target.value })} disabled={Boolean(denied)}>
            {c.reopen.targets.map((s) => <option key={s.id} value={s.id}>{s.name} · {s.probability}%</option>)}
          </Select>
        </Field>
        <Field label="Hạn bước tiếp (giờ Việt Nam)" required={c.reopen.require_next_action} htmlFor="g3-ro-due" error={fe.next_action_due_at}>
          <Input id="g3-ro-due" type="datetime-local" value={f.due} onChange={(e) => setF({ ...f, due: e.target.value })} disabled={Boolean(denied)} />
        </Field>
      </div>
      <Field label="Bước tiếp" required={c.reopen.require_next_action} htmlFor="g3-ro-next" error={fe.next_action} className="mt-3">
        <Input id="g3-ro-next" value={f.next_action} onChange={(e) => setF({ ...f, next_action: e.target.value })} maxLength={300} disabled={Boolean(denied)} />
      </Field>
      <Field label="Lý do mở lại" required htmlFor="g3-ro-reason" error={fe.reason} className="mt-3">
        <Textarea id="g3-ro-reason" rows={3} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} maxLength={2000} disabled={Boolean(denied)} />
      </Field>
      <div className="mt-3"><ServerProblem error={act.error && !Object.keys(fe).length ? act.error : act.error?.code === "VERSION_CONFLICT" ? act.error : null} onReload={() => { act.setError(null); reload(); }} /></div>
      <div className="mt-3 flex justify-end">
        <Button variant="warning" icon={<RotateCcw className="h-4 w-4" />} loading={act.pending} disabledReason={blocked} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: `Đã mở lại ${c.opportunity.code}` }); router.push(`/opportunities/${c.opportunity.id}`); } }}>Mở lại cơ hội</Button>
      </div>
    </Card>
  );
}

export function CloseOpportunityView({ id }: { id: string }) {
  const state = useApi<CloseContext>(`/opportunities/${encodeURIComponent(id)}/close-context`);
  useRealtime(["opportunity.updated", "approval.updated", "quote.updated", "payment.updated", "resync"], (e) => { if (e.type !== "opportunity.updated" || !e.data?.id || e.data.id === id) state.reload(); });
  const online = useOnline();
  return (
    <ApiState state={state}>
      {(c) => {
        const open = c.opportunity.status === "open";
        const blockedReason = !c.permissions.close ? "Bạn không có quyền chốt cơ hội này" : !online ? "Đang mất kết nối" : null;
        return (
          <div>
            <PageHeader
              code="M22"
              title="Chốt thắng hoặc chốt mất"
              breadcrumb={[{ href: "/pipeline", label: "Pipeline" }, { href: `/opportunities/${c.opportunity.id}`, label: c.opportunity.code }, { href: `/opportunities/${c.opportunity.id}/close`, label: "Kết quả" }]}
              badges={<StatusBadge tone={c.opportunity.status === "won" ? "success" : c.opportunity.status === "lost" ? "danger" : "info"}>{c.opportunity.status_label}</StatusBadge>}
              actions={open ? <span className="hidden md:inline-flex"><Button type="submit" form={FORM_ID} variant="primary" icon={<CheckCircle2 className="h-4 w-4" />} disabledReason={blockedReason}>Xác nhận kết quả</Button></span> : null}
            />
            <div className={cn("grid grid-cols-1 gap-5", "lg:grid-cols-[minmax(0,7fr)_minmax(0,4fr)]")}>
              <div className="space-y-5">
                {open ? (
                  <OpenForm c={c} reload={state.reload} />
                ) : (
                  <>
                    <Card title={`Kết quả cơ hội ${c.opportunity.code}`}>
                      <KeyValue items={[
                        { label: "Kết quả", value: <StatusBadge tone={c.opportunity.status === "won" ? "success" : "danger"}>{c.opportunity.status_label}</StatusBadge> },
                        ...(c.opportunity.status === "won" ? [{ label: "Giá trị chốt trước thuế", value: <Money value={c.opportunity.agreed_amount} currency={c.opportunity.currency} /> }, { label: "Thanh toán", value: <CollectionText c={c.collection} /> }] : [{ label: "Lý do mất", value: c.opportunity.close_reason_label ?? "" }, { label: "Đối thủ", value: c.opportunity.competitor ?? "Không ghi nhận" }]),
                        { label: "Ngày chốt", value: c.opportunity.closed_at ? dmy(c.opportunity.closed_at) : "" },
                        { label: "Ghi chú", value: <span className="font-normal">{c.opportunity.close_note ?? ""}</span> },
                        { label: "Khách hàng", value: c.opportunity.customer?.display_name ?? "" }
                      ]} />
                      {c.opportunity.status === "won" ? <Notice tone="warning" className="mt-3">Thắng không đồng nghĩa đã thu tiền, đã cung cấp dịch vụ hay đã ghi nhận doanh thu kế toán.</Notice> : null}
                    </Card>
                    <ReopenForm c={c} reload={state.reload} />
                  </>
                )}
                <ClosureHistory closures={c.closures} />
              </div>
              <div className="space-y-5">
                <AfterWin collection={c.collection} />
                <Card title="Quy tắc chốt">
                  <ul className="space-y-1.5 text-sm text-text">
                    <li>• Thắng cần báo giá khách chấp nhận hoặc bằng chứng được duyệt.</li>
                    <li>• Mất bắt buộc lý do, ghi chú và đối thủ nếu biết.</li>
                    <li>• Lead chưa đủ điều kiện không tính là cơ hội mất.</li>
                    <li>• Mở lại cần quyền và lý do; không xoá lịch sử lần đóng.</li>
                  </ul>
                </Card>
              </div>
            </div>
            <div className="mt-4"><MetaBar meta={state.meta} onRefresh={state.reload} /></div>
          </div>
        );
      }}
    </ApiState>
  );
}
