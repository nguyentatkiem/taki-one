"use client";
/**
 * G3 · M13 Chi tiết cơ hội (máy tính) và M36 Cơ hội bán hàng (điện thoại, <768px) trên cùng route /opportunities/[id].
 * Cùng API và quy tắc máy chủ: cập nhật bước tiếp (PATCH expected_version), chuyển giai đoạn (POST /transition).
 * Xung đột phiên bản: hiển thị bản mới nhất, người dùng xác nhận lại; không ghi đè im lặng. Mất mạng: giữ nháp bước tiếp trên máy.
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CalendarPlus, ExternalLink, FilePlus2, Flag, MessageSquareText, Pencil, Sparkles } from "lucide-react";
import { AuditTimeline, Button, Card, CheckList, Field, Input, KeyValue, Modal, Notice, Select, StatusBadge, Textarea, cn, useToast } from "@taki/design-system";
import { PageHeader, ApiState, MetaBar } from "@/components/page";
import { Money, PersonLabel } from "@/components/common";
import { api, useAction, useApi } from "@/lib/api";
import { useOnline, useRealtime } from "@/lib/realtime";
import { dateTime, dmy, money, timeOf, weekdayName, localDateOf } from "@/lib/format";
import { CollectionText, DueText, RiskBadges, ServerProblem, TransitionDialog, fromLocalInput, moneyInput, toLocalInput, useServerNow, type OppDetail, type TransitionTarget } from "./g3-common";

const DRAFT = (id: string) => `taki_crm_draft:opp_next:${id}`;

function readDraft(id: string): { next_action: string; due: string; base_version: number } | null {
  try {
    const v = localStorage.getItem(DRAFT(id));
    return v ? JSON.parse(v) : null;
  } catch {
    return null;
  }
}
function writeDraft(id: string, v: { next_action: string; due: string; base_version: number } | null) {
  try {
    if (v) localStorage.setItem(DRAFT(id), JSON.stringify(v));
    else localStorage.removeItem(DRAFT(id));
  } catch {
    /* bộ nhớ trình duyệt không khả dụng: bỏ qua nháp */
  }
}

function targetOf(d: OppDetail): TransitionTarget {
  return { id: d.id, code: d.code, name: `${d.customer?.display_name ?? ""} · ${d.name}`, version: d.version, stage_id: d.stage?.id ?? "", status: d.status, stages: d.stages };
}

/** Ô Bước tiếp + Hạn: lưu bằng PATCH với expected_version; nháp giữ trên máy khi mất mạng. */
function NextStepForm({ d, onSaved, onReload, inputRef, compact }: { d: OppDetail; onSaved: () => void; onReload: () => void; inputRef?: React.Ref<HTMLInputElement>; compact?: boolean }) {
  const online = useOnline();
  const toast = useToast();
  const uid = React.useId();
  const [action, setAction] = React.useState(d.next_action ?? "");
  const [due, setDue] = React.useState(toLocalInput(d.next_action_due_at));
  const [restored, setRestored] = React.useState(false);
  const base = React.useRef(d.version);
  React.useEffect(() => {
    const dr = readDraft(d.id);
    if (dr && (dr.next_action !== (d.next_action ?? "") || dr.due !== toLocalInput(d.next_action_due_at))) {
      setAction(dr.next_action);
      setDue(dr.due);
      base.current = dr.base_version;
      setRestored(true);
    } else {
      setAction(d.next_action ?? "");
      setDue(toLocalInput(d.next_action_due_at));
      base.current = d.version;
      setRestored(false);
    }
  }, [d.id, d.version, d.next_action, d.next_action_due_at]);
  const dirty = action !== (d.next_action ?? "") || due !== toLocalInput(d.next_action_due_at);
  React.useEffect(() => {
    if (dirty) writeDraft(d.id, { next_action: action, due, base_version: base.current });
  }, [dirty, action, due, d.id]);
  const save = useAction(async (key) => {
    const body: Record<string, unknown> = { expected_version: base.current };
    if (action.trim() !== (d.next_action ?? "")) body.next_action = action.trim();
    const iso = fromLocalInput(due);
    if (iso && iso !== d.next_action_due_at) body.next_action_due_at = iso;
    return (await api.patch(`/opportunities/${d.id}`, body, key)).data;
  }, { silent: true });
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const r = await save.run();
    if (r) {
      writeDraft(d.id, null);
      setRestored(false);
      toast.push({ tone: "success", title: "Đã lưu bước tiếp" });
      onSaved();
    }
  };
  const fe = save.error?.fieldErrors ?? {};
  const reason = !d.permissions.edit ? (d.status !== "open" ? "Cơ hội đã đóng" : "Bạn chỉ có quyền xem cơ hội này") : !online ? "Đang mất kết nối; bản nháp được giữ trên máy này" : !dirty ? "Chưa có thay đổi" : !action.trim() || !due ? "Cần bước tiếp và hạn" : null;
  return (
    <form onSubmit={submit} className="space-y-3">
      <div className={cn("grid gap-3", compact ? "grid-cols-1" : "grid-cols-1 md:grid-cols-[1fr_220px]")}>
        <Field label="Bước tiếp" htmlFor={`${uid}-a`} error={fe.next_action}>
          <Input ref={inputRef} id={`${uid}-a`} value={action} onChange={(e) => setAction(e.target.value)} maxLength={300} disabled={!d.permissions.edit} invalid={Boolean(fe.next_action)} className={compact ? "h-12 text-base" : undefined} />
        </Field>
        <Field label="Hạn (giờ Việt Nam)" htmlFor={`${uid}-d`} error={fe.next_action_due_at}>
          <Input id={`${uid}-d`} type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} disabled={!d.permissions.edit} invalid={Boolean(fe.next_action_due_at)} className={compact ? "h-12 text-base" : undefined} />
        </Field>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" variant="primary" size={compact ? "lg" : "md"} loading={save.pending} disabledReason={reason} className={compact ? "w-full" : undefined}>Lưu bước tiếp</Button>
        {dirty ? <StatusBadge tone="warning">Chưa lưu{restored ? " · nháp khôi phục trên máy" : ""}</StatusBadge> : null}
        {dirty ? <Button size="sm" variant="ghost" onClick={() => { writeDraft(d.id, null); setAction(d.next_action ?? ""); setDue(toLocalInput(d.next_action_due_at)); setRestored(false); save.setError(null); }}>Bỏ thay đổi</Button> : null}
      </div>
      <ServerProblem error={save.error} onReload={() => { save.setError(null); base.current = d.version; onReload(); }} />
    </form>
  );
}

/** Sửa thông tin chính (tên, sản phẩm, giá trị, ngày dự kiến chốt, nhu cầu, người quyết định). */
function EditInfoModal({ d, open, onClose, onSaved, onReload }: { d: OppDetail; open: boolean; onClose: () => void; onSaved: () => void; onReload: () => void }) {
  const products = useApi<{ products: { id: string; name: string; price: string | null; currency: string }[]; customers: { id: string; contacts: { id: string; display_name: string; title: string | null }[] }[] }>(open && d.customer ? `/opportunities/options?customer_id=${encodeURIComponent(d.customer.id)}` : null);
  const [f, setF] = React.useState({ name: d.name, product_interest: d.product_interest ?? "", amount: d.amount ?? "", expected_close_date: d.expected_close_date ?? "", need: d.need ?? "", dm: d.decision_maker?.id ?? (d.decision_maker_state === "unknown_declared" ? "__unknown" : "") });
  React.useEffect(() => {
    if (open) setF({ name: d.name, product_interest: d.product_interest ?? "", amount: d.amount ?? "", expected_close_date: d.expected_close_date ?? "", need: d.need ?? "", dm: d.decision_maker?.id ?? (d.decision_maker_state === "unknown_declared" ? "__unknown" : "") });
  }, [open, d]);
  const save = useAction(async (key) => {
    const body: Record<string, unknown> = { expected_version: d.version };
    if (f.name.trim() !== d.name) body.name = f.name.trim();
    if ((f.product_interest || null) !== d.product_interest) body.product_interest = f.product_interest || null;
    const amt = f.amount ? moneyInput(f.amount) : null;
    if (amt !== d.amount) body.amount = amt;
    if ((f.expected_close_date || null) !== d.expected_close_date) body.expected_close_date = f.expected_close_date || null;
    if ((f.need.trim() || null) !== d.need) body.need = f.need.trim() || null;
    if (f.dm === "__unknown" && d.decision_maker_state !== "unknown_declared") body.decision_maker_state = "unknown_declared";
    else if (f.dm && f.dm !== "__unknown" && f.dm !== d.decision_maker?.id) body.decision_maker_contact_id = f.dm;
    else if (!f.dm && (d.decision_maker || d.decision_maker_state)) { body.decision_maker_contact_id = null; body.decision_maker_state = null; }
    return (await api.patch(`/opportunities/${d.id}`, body, key)).data;
  }, { silent: true });
  const fe = save.error?.fieldErrors ?? {};
  const contacts = products.data?.customers[0]?.contacts ?? (d.contact ? [d.contact] : []);
  return (
    <Modal open={open} onClose={onClose} title={`Sửa thông tin ${d.code}`} footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={save.pending} onClick={async () => { const r = await save.run(); if (r) { onClose(); onSaved(); } }}>Lưu</Button></>}>
      <div className="space-y-3">
        <Field label="Tên cơ hội" htmlFor="g3-e-name" error={fe.name}><Input id="g3-e-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Sản phẩm quan tâm" htmlFor="g3-e-prd" error={fe.product_interest}>
          <Select id="g3-e-prd" value={f.product_interest} onChange={(e) => setF({ ...f, product_interest: e.target.value })}>
            <option value="">Chưa chọn</option>
            {(products.data?.products ?? (d.product ? [{ id: d.product.id, name: d.product.name, price: null, currency: "VND" }] : [])).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </Field>
        <Field label="Giá trị kỳ vọng trước thuế (VND)" htmlFor="g3-e-amt" error={fe.amount} hint={f.amount ? money(moneyInput(f.amount)) : "Để trống nếu chưa xác định"}><Input id="g3-e-amt" inputMode="numeric" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
        <Field label="Ngày dự kiến chốt" htmlFor="g3-e-close" error={fe.expected_close_date}><Input id="g3-e-close" type="date" value={f.expected_close_date} onChange={(e) => setF({ ...f, expected_close_date: e.target.value })} /></Field>
        <Field label="Người tham gia quyết định" htmlFor="g3-e-dm" error={fe.decision_maker_contact_id}>
          <Select id="g3-e-dm" value={f.dm} onChange={(e) => setF({ ...f, dm: e.target.value })}>
            <option value="">Chưa ghi nhận</option>
            <option value="__unknown">Chưa xác định (ghi rõ)</option>
            {contacts.map((c) => <option key={c.id} value={c.id}>{c.display_name}{c.title ? ` · ${c.title}` : ""}</option>)}
          </Select>
        </Field>
        <Field label="Nhu cầu" htmlFor="g3-e-need" error={fe.need}><Textarea id="g3-e-need" rows={3} value={f.need} onChange={(e) => setF({ ...f, need: e.target.value })} /></Field>
        <ServerProblem error={save.error} onReload={() => { save.setError(null); onClose(); onReload(); }} />
      </div>
    </Modal>
  );
}

function StageBar({ d, onPick }: { d: OppDetail; onPick: (stageId: string | null, result?: boolean) => void }) {
  const open = d.stages.filter((s) => !s.is_won && !s.is_lost);
  const terminal = d.stages.find((s) => s.is_current && (s.is_won || s.is_lost));
  return (
    <nav aria-label="Giai đoạn cơ hội" className="mb-5 grid gap-2" style={{ gridTemplateColumns: `repeat(${open.length + 1}, minmax(0, 1fr))` }}>
      {open.map((s) => (
        <button
          key={s.id}
          type="button"
          aria-current={s.is_current ? "step" : undefined}
          onClick={() => onPick(s.id)}
          disabled={!d.permissions.transition || s.is_current}
          title={s.is_current ? "Giai đoạn hiện tại" : s.missing.length ? `Có thể thiếu: ${s.missing.map((m) => m.label).join("; ")}` : `Chuyển sang ${s.name}`}
          className={cn("min-h-[48px] truncate rounded-lg px-4 py-3 text-left text-[15px] font-bold transition-colors disabled:cursor-default", s.is_current ? "bg-primary text-white" : "bg-subtle text-muted hover:bg-primary-soft hover:text-primary")}
        >
          {s.name}
        </button>
      ))}
      <button type="button" onClick={() => onPick(null, true)} className={cn("min-h-[48px] truncate rounded-lg px-4 py-3 text-left text-[15px] font-bold", terminal ? (terminal.is_won ? "bg-success text-white" : "bg-danger text-white") : "bg-subtle text-muted hover:bg-primary-soft hover:text-primary")}>
        {terminal ? terminal.name : "Kết quả"}
      </button>
    </nav>
  );
}

function QuoteList({ d }: { d: OppDetail }) {
  if (!d.quotes.length) return <p className="text-sm text-muted">Chưa có báo giá cho cơ hội này.</p>;
  return (
    <ul className="space-y-3">
      {d.quotes.map((q) => (
        <li key={q.id}>
          <Link href={`/quotes/${q.id}`} className="font-semibold text-primary hover:underline">{q.code}</Link>
          <ul className="mt-1 space-y-1">
            {[...q.versions].reverse().map((v) => (
              <li key={v.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span>v{v.version_no} · <Money value={v.net_before_tax} /> trước thuế{v.discount_pct && v.discount_pct !== "0" ? ` · giảm ${v.discount_pct}%` : ""}{v.tax_state === "not_configured" ? " · chưa cấu hình thuế" : ""}</span>
                <StatusBadge tone={v.status === "pending_approval" ? "warning" : v.status === "accepted" || v.status === "approved" ? "success" : v.status === "issued" ? "info" : v.status === "rejected" ? "danger" : "neutral"}>{v.status_label}</StatusBadge>
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}

function ClosureList({ d }: { d: OppDetail }) {
  if (!d.closures.length) return null;
  return (
    <Card title="Lịch sử chốt và mở lại" subtitle="Lần đóng cũ được giữ nguyên; báo cáo dùng lần đóng hợp lệ cuối">
      <ul className="space-y-2 text-sm">
        {d.closures.map((c) => (
          <li key={c.id} className="flex flex-wrap items-start justify-between gap-2 border-b border-border pb-2 last:border-0">
            <span className="min-w-0">
              <span className="font-semibold text-navy">{c.outcome === "won" ? "Thắng" : c.outcome === "lost" ? "Mất" : "Mở lại"}</span>
              {c.amount ? <> · <Money value={c.amount} /></> : null}
              {c.reason_label ? ` · ${c.reason_label}` : ""}
              {c.note ? <span className="block text-xs text-muted">{c.note}</span> : null}
              <span className="block text-xs text-muted">{dateTime(c.closed_at)} · {c.closed_by?.display_name ?? ""}</span>
            </span>
            {c.outcome !== "reopened" ? <StatusBadge tone={c.valid ? "success" : "neutral"}>{c.valid ? "Đang hiệu lực" : "Đã mở lại"}</StatusBadge> : null}
          </li>
        ))}
      </ul>
    </Card>
  );
}

export function OpportunityDetailView({ id }: { id: string }) {
  const router = useRouter();
  const toast = useToast();
  const nowIso = useServerNow();
  const state = useApi<OppDetail>(`/opportunities/${encodeURIComponent(id)}`);
  useRealtime(["opportunity.updated", "quote.updated", "approval.updated", "activity.updated", "payment.updated", "resync"], (e) => { if (e.type !== "opportunity.updated" || !e.data?.id || e.data.id === id) state.reload(); });
  const [dialog, setDialog] = React.useState<{ stage: string | null } | null>(null);
  const [edit, setEdit] = React.useState(false);
  const [mobileEdit, setMobileEdit] = React.useState(false);
  const nextRef = React.useRef<HTMLInputElement>(null);
  return (
    <ApiState state={state}>
      {(d) => {
        const tgt = targetOf(d);
        const pick = (stageId: string | null, result?: boolean) => {
          if (result) router.push(`/opportunities/${d.id}/close`);
          else if (d.permissions.transition) setDialog({ stage: stageId });
        };
        const quoteBtn = d.permissions.create_quote ? <Link href={`/quotes/new?opportunity=${d.id}`} className="inline-flex h-10 items-center gap-2 rounded-md border border-border-strong bg-surface px-4 text-sm font-semibold text-navy hover:bg-subtle"><FilePlus2 className="h-4 w-4" aria-hidden />Soạn báo giá</Link> : <Button icon={<FilePlus2 className="h-4 w-4" />} disabledReason={d.status !== "open" ? "Cơ hội đã đóng" : "Bạn không có quyền soạn báo giá cho cơ hội này"}>Soạn báo giá</Button>;
        const meetingBtn = d.permissions.log_activity ? <Link href={`/activities?new=meeting&opportunity=${d.id}`} className="inline-flex h-10 items-center gap-2 rounded-md border border-border-strong bg-surface px-4 text-sm font-semibold text-navy hover:bg-subtle"><CalendarPlus className="h-4 w-4" aria-hidden />Tạo lịch hẹn</Link> : <Button icon={<CalendarPlus className="h-4 w-4" />} disabledReason="Bạn không có quyền ghi hoạt động">Tạo lịch hẹn</Button>;
        const closeBtn = <Link href={`/opportunities/${d.id}/close`} className="inline-flex h-10 items-center gap-2 rounded-md border border-border-strong bg-surface px-4 text-sm font-semibold text-navy hover:bg-subtle"><Flag className="h-4 w-4" aria-hidden />{d.status === "open" ? "Chốt thắng / chốt mất" : "Kết quả và mở lại"}</Link>;
        const info = [
          { label: "Khách hàng", value: d.customer ? <Link href={`/customers/${d.customer.id}`} className="hover:underline">{d.customer.display_name}</Link> : "Chưa xác định" },
          { label: d.status === "won" ? "Giá trị chốt (trước thuế)" : "Giá trị kỳ vọng (trước thuế)", value: <Money value={d.status === "won" ? d.agreed_amount : d.amount} currency={d.currency} empty="Chưa có giá trị" /> },
          { label: "Phụ trách", value: d.owner?.display_name ?? "Chưa giao" },
          { label: d.status === "open" ? "Dự kiến chốt" : "Ngày chốt", value: d.status === "open" ? (d.expected_close_date ? dmy(d.expected_close_date) : "Chưa có") : d.closed_at ? dmy(d.closed_at) : "Chưa có" },
          { label: "Xác suất quy ước", value: d.stage ? `${d.stage.probability}%` : "Chưa có" },
          { label: "Thanh toán", value: <CollectionText c={d.collection} /> },
          { label: "Sản phẩm", value: d.product?.name ?? "Chưa chọn" },
          { label: "Người quyết định", value: d.decision_maker ? `${d.decision_maker.display_name}${d.decision_maker.title ? ` · ${d.decision_maker.title}` : ""}` : d.decision_maker_state === "unknown_declared" ? "Chưa xác định (đã ghi rõ)" : "Chưa ghi nhận" },
          { label: "Nhu cầu", value: <span className="block max-w-[320px] whitespace-pre-line text-right font-normal">{d.need ?? "Chưa ghi"}</span> }
        ];
        const statusTone = d.status === "won" ? "success" : d.status === "lost" ? "danger" : "info";
        const notes = d.activities.filter((a) => a.outcome_note || a.body).slice(0, 3);
        return (
          <>
            {/* ---------------- Máy tính: M13 ---------------- */}
            <div className="hidden md:block">
              <PageHeader
                code="M13"
                title="Chi tiết cơ hội"
                breadcrumb={[{ href: "/pipeline", label: "Pipeline" }, { href: `/opportunities/${d.id}`, label: `${d.code} · ${d.customer?.display_name ?? ""}` }]}
                badges={<StatusBadge tone={statusTone}>{d.status_label}</StatusBadge>}
                actions={<Button variant="primary" onClick={() => { nextRef.current?.focus(); nextRef.current?.scrollIntoView({ block: "center", behavior: "smooth" }); }} disabledReason={d.permissions.edit ? null : d.status !== "open" ? "Cơ hội đã đóng" : "Bạn chỉ có quyền xem cơ hội này"}>Cập nhật bước tiếp</Button>}
              />
              <StageBar d={d} onPick={pick} />
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
                <Card title={`${d.code} · ${d.name}`} actions={d.permissions.edit ? <Button size="sm" variant="ghost" icon={<Pencil className="h-4 w-4" />} onClick={() => setEdit(true)}>Sửa</Button> : null}>
                  <KeyValue items={info} />
                  {d.collection?.payment ? <p className="mt-2 text-xs text-muted">Thu ròng <Money value={d.collection.payment.net_received} /> · còn phải thu <Money value={d.collection.payment.outstanding} /> · {d.collection.source}</p> : <p className="mt-2 text-xs text-muted">Tiền thực thu chỉ đọc từ đối soát tài chính; thắng không đồng nghĩa đã thu.</p>}
                  <div className="mt-5 flex flex-wrap gap-2">
                    {d.customer ? <Link href={`/customers/${d.customer.id}`} className="inline-flex h-10 items-center gap-2 rounded-md border border-border-strong bg-surface px-4 text-sm font-semibold text-navy hover:bg-subtle"><ExternalLink className="h-4 w-4" aria-hidden />Mở hồ sơ khách hàng</Link> : null}
                    <Link href={`/assistant?context=opportunity:${d.id}`} className="inline-flex h-10 items-center gap-2 rounded-md border border-ai/30 bg-ai-soft px-4 text-sm font-semibold text-ai hover:brightness-95"><Sparkles className="h-4 w-4" aria-hidden />Hỏi AI về cơ hội</Link>
                  </div>
                </Card>
                <Card title="Bước tiếp và nội dung tư vấn">
                  <div className="space-y-2">
                    {d.alerts.map((a, i) => (
                      <Notice key={i} tone={a.tone}>{a.text}{a.link ? <> <Link href={a.link} className="font-semibold underline">Mở</Link></> : null}</Notice>
                    ))}
                  </div>
                  <div className="mt-4"><NextStepForm d={d} onSaved={state.reload} onReload={state.reload} inputRef={nextRef} /></div>
                  <h3 className="mb-3 mt-6 text-sm font-bold text-navy">Dòng thời gian</h3>
                  {d.timeline.length ? (
                    <AuditTimeline items={d.timeline.slice(0, 12).map((t) => ({ at: `${dmy(t.at).slice(0, 5)} · ${timeOf(t.at)}`, title: t.link ? <Link href={t.link} className="hover:underline">{t.title}</Link> : t.title, actor: t.actor ?? undefined, detail: t.detail ?? undefined, tone: t.tone as any }))} />
                  ) : <p className="text-sm text-muted">Chưa có hoạt động.</p>}
                </Card>
              </div>
              <div className="mt-5 grid grid-cols-1 gap-5 lg:grid-cols-3">
                <Card title={d.next_stage ? `Điều kiện vào "${d.next_stage.name}"` : "Điều kiện giai đoạn"} subtitle="Máy chủ kiểm lại khi chuyển giai đoạn">
                  {d.next_stage ? <CheckList items={d.next_stage.criteria.map((c) => ({ label: c.label, ok: c.ok }))} /> : <p className="text-sm text-muted">{d.status === "open" ? "Đang ở giai đoạn cuối trước khi chốt." : "Cơ hội đã đóng."}</p>}
                  {d.permissions.transition ? <Button className="mt-3" size="sm" onClick={() => setDialog({ stage: d.next_stage && !d.next_stage.is_won ? d.next_stage.id : null })}>Chuyển giai đoạn</Button> : null}
                </Card>
                <Card title="Rủi ro" subtitle="Chỉ cảnh báo; không tự đổi cơ hội thành mất">
                  {d.risks.length ? <ul className="space-y-1.5 text-sm">{d.risks.map((r) => <li key={r.key} className="text-warning">• {r.label}</li>)}</ul> : <p className="text-sm text-muted">Không có cảnh báo.</p>}
                  <p className="mt-3 text-xs text-muted">Tuổi cơ hội {d.age_days ?? 0} ngày · ở giai đoạn hiện tại {d.stage?.age_days ?? 0} ngày{d.last_customer_reply_at ? ` · khách phản hồi gần nhất ${dmy(d.last_customer_reply_at)}` : ""}</p>
                </Card>
                <Card title="Báo giá" actions={quoteBtn}>
                  <QuoteList d={d} />
                </Card>
              </div>
              <div className="mt-5 grid grid-cols-1 gap-5 lg:grid-cols-2">
                <Card title="Lịch sử giai đoạn">
                  {d.stage_history.length ? <AuditTimeline items={d.stage_history.map((h) => ({ at: dateTime(h.changed_at), title: h.from_stage_name ? `${h.from_stage_name} → ${h.to_stage_name}` : `Tạo ở ${h.to_stage_name}`, actor: h.changed_by?.display_name, detail: [h.probability ? `Xác suất quy ước lúc đó ${h.probability}%` : null, h.note].filter(Boolean).join(" · ") || undefined }))} /> : <p className="text-sm text-muted">Chưa có lịch sử.</p>}
                </Card>
                <div className="space-y-5">
                  <Card title="Thao tác">
                    <div className="flex flex-wrap gap-2">{meetingBtn}{closeBtn}</div>
                    <div className="mt-3"><PersonLabel member={d.owner as any} sub={d.team?.name ?? undefined} /></div>
                  </Card>
                  <ClosureList d={d} />
                </div>
              </div>
              <div className="mt-4"><MetaBar meta={state.meta} onRefresh={state.reload} /></div>
            </div>

            {/* ---------------- Điện thoại: M36 ---------------- */}
            <div className="space-y-4 md:hidden">
              <div>
                <p className="text-[13px] font-bold uppercase tracking-wide text-primary">M36 · Sales di động</p>
                <h1 className="mt-1 text-[26px] font-extrabold leading-tight text-navy">Cơ hội bán hàng</h1>
                <p className="mt-1 text-base text-muted">{weekdayName(localDateOf(nowIso))}, {dmy(nowIso)}</p>
              </div>
              <section className="rounded-xl border border-border bg-surface p-4 shadow-card">
                <h2 className="text-lg font-bold text-navy">{d.code} · {d.name}</h2>
                <div className="mt-2"><StatusBadge tone={statusTone}>{d.stage?.name ?? d.status_label}</StatusBadge></div>
                <p className="mt-3 text-[40px] font-extrabold leading-none text-navy"><Money value={d.status === "won" ? d.agreed_amount : d.amount} short empty="Chưa có giá trị" /></p>
                <p className="mt-1 text-base text-muted">{d.status === "won" ? "Giá trị chốt" : "Giá trị kỳ vọng"} trước thuế · {d.currency}</p>
                <dl className="mt-3 divide-y divide-border text-base">
                  <div className="flex justify-between gap-3 py-2.5"><dt className="text-muted">Khách hàng</dt><dd className="text-right font-semibold text-navy">{d.customer ? <Link href={`/customers/${d.customer.id}`}>{d.customer.display_name}</Link> : "Chưa xác định"}</dd></div>
                  <div className="flex justify-between gap-3 py-2.5"><dt className="text-muted">{d.status === "open" ? "Dự kiến chốt" : "Ngày chốt"}</dt><dd className="font-semibold text-navy">{d.status === "open" ? (d.expected_close_date ? dmy(d.expected_close_date) : "Chưa có") : d.closed_at ? dmy(d.closed_at) : ""}</dd></div>
                  <div className="flex justify-between gap-3 py-2.5"><dt className="text-muted">Thanh toán</dt><dd className="font-semibold"><CollectionText c={d.collection} /></dd></div>
                </dl>
              </section>
              <section className="rounded-xl border border-border bg-surface p-4 shadow-card">
                <h2 className="text-lg font-bold text-navy">Bước tiếp theo</h2>
                {mobileEdit ? (
                  <div className="mt-3"><NextStepForm d={d} compact onSaved={() => { setMobileEdit(false); state.reload(); }} onReload={state.reload} /></div>
                ) : (
                  <>
                    <p className="mt-2 text-lg font-semibold text-navy">{d.next_action ?? "Chưa có bước tiếp"}</p>
                    <p className="text-base"><DueText due={d.next_action_due_at} nowIso={nowIso} />{d.owner ? <span className="text-muted"> · {d.owner.display_name}</span> : null}</p>
                    {d.permissions.edit ? <Button className="mt-3 w-full" size="lg" variant="secondary" onClick={() => setMobileEdit(true)}>Sửa bước tiếp</Button> : null}
                  </>
                )}
                {d.alerts.length ? <ul className="mt-3 space-y-2">{d.alerts.map((a, i) => <li key={i} className={cn("rounded-lg px-3 py-2 text-[15px] font-semibold", a.tone === "danger" ? "bg-danger-soft text-danger" : a.tone === "warning" ? "bg-warning-soft text-warning" : "bg-primary-soft text-primary")}>{a.text}</li>)}</ul> : null}
                <div className="mt-2"><RiskBadges risks={d.risks} max={3} /></div>
              </section>
              <section className="rounded-xl border border-border bg-surface p-4 shadow-card">
                <h2 className="flex items-center gap-2 text-lg font-bold text-navy"><MessageSquareText className="h-5 w-5" aria-hidden />Ghi chú</h2>
                {notes.length ? <ul className="mt-2 space-y-3 text-base">{notes.map((a) => <li key={a.id}><p className="font-semibold text-navy">{a.subject}</p><p className="text-sm text-muted">{dateTime(a.at)} · {a.owner?.display_name ?? ""}</p><p className="whitespace-pre-line">{a.outcome_note ?? a.body}</p></li>)}</ul> : <p className="mt-2 text-base text-muted">Chưa có ghi chú tư vấn.</p>}
                {d.permissions.log_activity ? <Link href={`/activities?new=meeting&opportunity=${d.id}`} className="mt-3 flex h-12 items-center justify-center gap-2 rounded-md border border-border-strong text-base font-semibold text-navy"><CalendarPlus className="h-5 w-5" aria-hidden />Tạo lịch hẹn</Link> : null}
              </section>
              <section className="rounded-xl border border-border bg-surface p-4 shadow-card">
                <h2 className="text-lg font-bold text-navy">Báo giá</h2>
                <div className="mt-2 text-base"><QuoteList d={d} /></div>
              </section>
              <section className="rounded-xl border border-border bg-surface p-4 shadow-card">
                <h2 className="text-lg font-bold text-navy">Lịch sử</h2>
                <ul className="mt-2 space-y-2 text-base">
                  {d.stage_history.slice(0, 6).map((h) => <li key={h.id}><span className="font-semibold text-navy">{h.from_stage_name ? `${h.from_stage_name} → ${h.to_stage_name}` : `Tạo ở ${h.to_stage_name}`}</span><span className="block text-sm text-muted">{dateTime(h.changed_at)} · {h.changed_by?.display_name ?? ""}</span></li>)}
                </ul>
              </section>
              <div className="sticky bottom-20 z-10 space-y-2">
                {d.status === "open" ? (
                  <Button variant="primary" size="lg" className="w-full text-base" onClick={() => setDialog({ stage: null })} disabledReason={d.permissions.transition ? null : "Bạn chỉ có quyền xem cơ hội này"}>Cập nhật giai đoạn</Button>
                ) : (
                  <Link href={`/opportunities/${d.id}/close`} className="flex h-12 items-center justify-center rounded-md bg-primary text-base font-semibold text-white">Xem kết quả và mở lại</Link>
                )}
              </div>
            </div>

            <TransitionDialog
              open={Boolean(dialog)}
              onClose={() => setDialog(null)}
              target={tgt}
              initialStageId={dialog?.stage ?? null}
              onDone={(r) => { toast.push({ tone: "success", title: `${d.code} đã sang "${r.stage_name}"` }); setDialog(null); state.reload(); }}
              onReload={() => state.reload()}
            />
            <EditInfoModal d={d} open={edit} onClose={() => setEdit(false)} onSaved={state.reload} onReload={state.reload} />
          </>
        );
      }}
    </ApiState>
  );
}
