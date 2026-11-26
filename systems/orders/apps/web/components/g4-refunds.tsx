"use client";
/**
 * G4 · thành phần Hoàn tiền và Tranh chấp (M25, M40): lập hồ sơ hoàn (giữ chỗ ngay, đúng khoản gốc/người thụ hưởng/số tiền),
 * giải thích hoàn ≠ giảm nghĩa vụ (AC26/AC27) bằng số thật của đơn, ngăn tranh chấp (chuyển trạng thái có lý do, bằng chứng,
 * tạm dừng nhắc/bàn giao, chargeback có xác thực lại).
 */
import * as React from "react";
import Link from "next/link";
import { Button, Checkbox, Drawer, Field, Input, Modal, Notice, Select, Textarea, useToast } from "@taki/design-system";
import { DatasetBadge, NoteBox, RiskConfirm, useStepUp } from "@/components/common";
import { ApiError, api, newIdempotencyKey, qs, useApi } from "@/lib/api";
import { dmy, money } from "@/lib/format";
import { Chip, ErrorBox, digitsOf, groupDigits } from "./g4-ui";

export interface Explain {
  refund_done: boolean; original: string; adjustments_down: string; obligation: string; gross_allocated: string; refunded: string; net_allocated: string; receivable_now: string; refund_amount: string;
  linked_adjustment: { id: string; code: string; delta: string } | null;
  without_reduction: { obligation: string; net_allocated: string; receivable: string; label: string };
  with_reduction: { obligation: string; net_allocated: string; receivable: string; label: string; requires: string | null };
}

const tr = (v: string) => {
  const n = Number(v);
  return Math.abs(n) >= 1_000_000 ? `${(n / 1_000_000).toLocaleString("vi-VN", { maximumFractionDigits: 1 })}` : money(v);
};

/** Hoàn và giảm nghĩa vụ là hai nghiệp vụ riêng: công thức tính bằng số thật của đơn (đơn vị triệu đồng). */
export function ObligationExplain({ e, orderCode }: { e: Explain; orderCode: string | null }) {
  const gross = e.refund_done ? e.gross_allocated : e.net_allocated;
  const refunded = e.refund_done ? e.refunded : e.refund_amount;
  const baseObl = e.linked_adjustment ? e.without_reduction.obligation : e.obligation;
  const reduce = e.linked_adjustment ? String(-Number(e.linked_adjustment.delta)) : e.refund_amount;
  return (
    <section className="rounded-lg border border-border bg-subtle p-4 text-[15px]">
      <h3 className="font-bold text-navy">Hoàn tiền không tự giảm nghĩa vụ{orderCode ? ` · ${orderCode}` : ""}</h3>
      <p className="mt-1 text-sm text-muted">Hoàn gắn đơn ghi bút toán hoàn (giảm thu ròng). Giảm nghĩa vụ là điều chỉnh đơn có duyệt riêng. Số tính bằng triệu đồng.</p>
      <dl className="mt-3 space-y-2">
        <div>
          <dt className="font-semibold text-navy">{e.without_reduction.label}</dt>
          <dd className="tabular-nums">{tr(baseObl)} − ({tr(gross)} − {tr(refunded)}) = <strong>{money(e.without_reduction.receivable)}</strong> còn phải thu</dd>
        </div>
        <div>
          <dt className="font-semibold text-navy">{e.with_reduction.label}</dt>
          <dd className="tabular-nums">({tr(baseObl)} − {tr(reduce)}) − ({tr(gross)} − {tr(refunded)}) = <strong>{money(e.with_reduction.receivable)}</strong> còn phải thu</dd>
          {e.linked_adjustment ? <dd className="text-sm text-muted">Điều chỉnh {e.linked_adjustment.code} đã duyệt: nghĩa vụ hiện tại {money(e.obligation)}.</dd> : e.with_reduction.requires ? <dd className="text-sm text-muted">{e.with_reduction.requires}.</dd> : null}
        </div>
        <div className="border-t border-border pt-2"><dt className="inline text-muted">Hiện tại: </dt><dd className="inline font-semibold text-navy">nghĩa vụ {money(e.obligation)} · thu ròng {money(e.net_allocated)} · còn phải thu {money(e.receivable_now)}</dd></div>
      </dl>
    </section>
  );
}

interface Source { id: string; code: string; amount: string; txn_date: string; dataset: string; provider: string; external_id: string; source_beneficiary_masked: string | null; refundable: string; unallocated_available: string; orders: { order_id: string; order_code: string; allocated: string; reserved: string; available: string }[] }

export function CreateRefundModal({ open, onClose, onCreated, offlineReason }: { open: boolean; onClose: () => void; onCreated: (id: string) => void; offlineReason: string | null }) {
  const toast = useToast();
  const sources = useApi<Source[]>(open ? "/refund-sources" : null);
  const [receipt, setReceipt] = React.useState("");
  const [order, setOrder] = React.useState("");
  const [amount, setAmount] = React.useState("");
  const [reason, setReason] = React.useState("");
  const [toSource, setToSource] = React.useState(true);
  const [benRef, setBenRef] = React.useState("");
  const [benMasked, setBenMasked] = React.useState("");
  const [reduce, setReduce] = React.useState(false);
  const [confirm, setConfirm] = React.useState(false);
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<ApiError | null>(null);
  React.useEffect(() => { if (open) { setError(null); setConfirm(false); } }, [open]);
  React.useEffect(() => { if (offlineReason) setConfirm(false); }, [offlineReason]);
  const src = sources.data?.find((s) => s.id === receipt) ?? null;
  React.useEffect(() => { setOrder(src?.orders[0]?.order_id ?? ""); }, [receipt]); // eslint-disable-line react-hooks/exhaustive-deps
  React.useEffect(() => { if (!receipt && sources.data?.length) setReceipt(sources.data[0].id); }, [sources.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const pair = src?.orders.find((o) => o.order_id === order) ?? null;
  const limit = pair ? pair.available : src?.unallocated_available ?? "0";
  const over = amount && limit ? BigInt(amount) > BigInt(limit.split(".")[0]) : false;
  const blocked = offlineReason ?? (!src ? "Chọn khoản thu gốc" : !amount ? "Nhập số tiền hoàn" : over ? `Vượt số còn hoàn được ${money(limit)}` : reason.trim().length < 5 ? "Ghi lý do tối thiểu 5 ký tự" : !toSource && (benRef.trim().length < 3 || benMasked.trim().length < 4) ? "Nhập tham chiếu và bản che tài khoản người thụ hưởng" : null);
  const submit = async () => {
    setPending(true);
    setError(null);
    try {
      const r = await api.post<{ id: string; code: string }>("/refund-requests", { receipt_id: receipt, order_id: order || null, amount, reason: reason.trim(), beneficiary_ref: toSource ? "source" : benRef.trim(), ...(toSource ? {} : { beneficiary_masked: benMasked.trim() }), reduce_obligation: Boolean(order) && reduce }, newIdempotencyKey("rf"));
      toast.push({ tone: "success", title: `Đã lập ${r.data.code}: giữ chỗ ${money(amount)}`, detail: "Chờ duyệt; duyệt không đồng nghĩa đã hoàn" });
      setConfirm(false);
      onCreated(r.data.id);
      onClose();
    } catch (e) {
      setError(e as ApiError);
      setConfirm(false);
    } finally {
      setPending(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title="Mở hồ sơ hoàn" size="lg" footer={<div className="flex justify-end gap-2"><Button onClick={onClose}>Huỷ</Button><Button variant="primary" disabledReason={blocked} onClick={() => setConfirm(true)}>Xem lại và gửi duyệt</Button></div>}>
      <div className="space-y-4">
        {sources.error ? <ErrorBox error={sources.error} /> : null}
        <Field label="Khoản thu gốc (đã xác nhận)" htmlFor="rf-src">
          <Select id="rf-src" value={receipt} onChange={(e) => setReceipt(e.target.value)}>
            {(sources.data ?? []).map((s) => <option key={s.id} value={s.id}>{s.code} · {money(s.amount)} · {dmy(s.txn_date)} · còn hoàn được {money(s.refundable)}{s.dataset === "SCENARIO" ? " · tình huống riêng" : ""}</option>)}
          </Select>
        </Field>
        {src ? (
          <Field label="Đơn đã nhận khoản thu" htmlFor="rf-order" hint="Hoàn gắn đơn ghi bút toán hoàn vào đơn; không chọn đơn là hoàn phần chưa phân bổ">
            <Select id="rf-order" value={order} onChange={(e) => setOrder(e.target.value)}>
              {src.orders.map((o) => <option key={o.order_id} value={o.order_id}>{o.order_code} · đã phân bổ {money(o.allocated)} · đang giữ chỗ {money(o.reserved)} · tối đa {money(o.available)}</option>)}
              <option value="">Phần chưa phân bổ · tối đa {money(src.unallocated_available)}</option>
            </Select>
          </Field>
        ) : null}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Số tiền hoàn (đồng)" htmlFor="rf-amt" error={over ? `Vượt số còn hoàn được ${money(limit)}` : null} hint={src ? `Tối đa ${money(limit)} (đã trừ hoàn đang giữ chỗ)` : undefined}>
            <Input id="rf-amt" inputMode="numeric" value={groupDigits(amount)} invalid={over} onChange={(e) => setAmount(digitsOf(e.target.value))} />
          </Field>
          <Field label="Người thụ hưởng" htmlFor="rf-ben">
            <Select id="rf-ben" value={toSource ? "source" : "other"} onChange={(e) => setToSource(e.target.value === "source")}>
              <option value="source">Hoàn về tài khoản đã chuyển ({src?.source_beneficiary_masked ?? "nguồn gốc"})</option>
              <option value="other">Tài khoản khác (cần xác minh độc lập)</option>
            </Select>
          </Field>
        </div>
        {!toSource ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Tham chiếu người thụ hưởng" htmlFor="rf-bref" hint="Mã hồ sơ người thụ hưởng trong kho bí mật, không nhập số tài khoản đầy đủ"><Input id="rf-bref" value={benRef} onChange={(e) => setBenRef(e.target.value)} /></Field>
            <Field label="Bản che tài khoản" htmlFor="rf-bmask" hint="Ví dụ: Công ty X · TK •••• 1234"><Input id="rf-bmask" value={benMasked} onChange={(e) => setBenMasked(e.target.value)} /></Field>
          </div>
        ) : null}
        <Field label="Lý do" htmlFor="rf-reason" required><Textarea id="rf-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        {order ? <Checkbox label="Đề nghị kèm giảm nghĩa vụ đơn" description="Chỉ ghi ý định và liên kết. Giảm nghĩa vụ phải lập điều chỉnh đơn có duyệt riêng (màn Điều chỉnh đơn)." checked={reduce} onChange={setReduce} /> : null}
        <NoteBox>Hồ sơ giữ chỗ số tiền ngay khi lập: tổng hoàn thành công và đang xử lý không vượt số có thể hoàn của khoản gốc. Người đề nghị, người duyệt, người thực hiện là ba người khác nhau.</NoteBox>
        <ErrorBox error={error} />
      </div>
      <RiskConfirm
        open={confirm}
        onClose={() => setConfirm(false)}
        title="Xác nhận lập hồ sơ hoàn"
        loading={pending}
        confirmLabel="Lập hồ sơ và gửi duyệt"
        items={[
          { label: "Khoản gốc", value: src ? `${src.code} · ${money(src.amount)} · ${src.external_id}` : "" },
          { label: "Đơn", value: pair ? pair.order_code : "Phần chưa phân bổ" },
          { label: "Người thụ hưởng", value: toSource ? `Tài khoản đã chuyển · ${src?.source_beneficiary_masked ?? ""}` : `${benMasked} (chưa xác minh)` },
          { label: "Số tiền hoàn", value: money(amount) },
          { label: "Giảm nghĩa vụ", value: order && reduce ? "Đề nghị (điều chỉnh đơn riêng)" : "Không" }
        ]}
        onConfirm={submit}
      />
    </Modal>
  );
}

// ---------------------------------------------------------------- Tranh chấp

export interface DisputeView {
  id: string; code: string; kind: string; kind_label: string; order: { id: string; code: string; customer: string } | null; receipt: { id: string; code: string | null } | null; source_label: string; amount: string;
  status: string; status_label: string; status_tone: string; reason: string; evidence: { label: string; ref: string }[]; due_date: string | null; owner: { display_name: string } | null; created_by: { display_name: string } | null;
  pause_reminders: boolean; pause_fulfillment: boolean; resolution: string | null; resolved_at: string | null; created_at: string; dataset: string; version: number; note: string;
  order_money?: { obligation: string; net_allocated: string; receivable: string; overdue: string } | null;
  reminders?: { id: string; code: string; status: string; pause_reason: string | null }[];
  chargeback_refunds?: { id: string; code: string; amount: string; status: string }[];
  next_states?: { key: string; label: string }[]; can_manage?: boolean; open?: boolean;
}

export function DisputeDrawer({ id, onClose, onChanged, offlineReason }: { id: string | null; onClose: () => void; onChanged: () => void; offlineReason: string | null }) {
  const toast = useToast();
  const step = useStepUp();
  const state = useApi<DisputeView>(id ? `/disputes/${id}` : null);
  const d = state.data;
  const [to, setTo] = React.useState("");
  const [reason, setReason] = React.useState("");
  const [resolution, setResolution] = React.useState("");
  const [receiptId, setReceiptId] = React.useState("");
  const [ev, setEv] = React.useState({ label: "", ref: "" });
  const [confirm, setConfirm] = React.useState(false);
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<ApiError | null>(null);
  const sources = useApi<{ id: string; code: string; orders: { order_id: string; available: string }[] }[]>(d && to === "chargeback" ? `/refund-sources${qs({ order_id: d.order?.id })}` : null);
  React.useEffect(() => { setTo(""); setReason(""); setResolution(""); setError(null); }, [id]);
  React.useEffect(() => { if (offlineReason) setConfirm(false); }, [offlineReason]);
  const reload = () => { state.reload(); onChanged(); };
  const post = async (path: string, payload: Record<string, unknown>, done: string) => {
    setPending(true);
    setError(null);
    try {
      await api.post(path, payload, newIdempotencyKey("ds"));
      toast.push({ tone: "success", title: done });
      setConfirm(false);
      setTo("");
      reload();
    } catch (e) {
      const err = e as ApiError;
      if (err.code === "STEP_UP_REQUIRED") step.ensure(() => setConfirm(true));
      else setError(err);
      setConfirm(false);
    } finally {
      setPending(false);
    }
  };
  const transition = () => d && post(`/disputes/${d.id}/transition`, { to, reason: reason.trim(), expected_version: d.version, ...(resolution.trim() ? { resolution: resolution.trim() } : {}), ...(to === "chargeback" && receiptId ? { receipt_id: receiptId } : {}) }, `Đã chuyển ${d.code}`);
  return (
    <Drawer open={Boolean(id)} onClose={onClose} title={d ? `${d.code} · ${d.kind_label}` : "Tranh chấp"} width={620}>
      {!d ? (state.error ? <ErrorBox error={state.error} /> : <p className="text-muted">Đang tải…</p>) : (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-2"><Chip tone={d.status_tone}>{d.status_label}</Chip><DatasetBadge dataset={d.dataset} />{d.pause_reminders ? <Chip tone="warning">Tạm dừng nhắc</Chip> : null}{d.pause_fulfillment ? <Chip tone="warning">Tạm dừng bàn giao</Chip> : null}</div>
          <dl className="divide-y divide-border rounded-lg border border-border text-[15px]">
            {[
              ["Đơn", d.order ? <Link key="o" className="text-primary hover:underline" href={`/orders/${d.order.id}`}>{d.order.code} · {d.order.customer}</Link> : "Chưa rõ"],
              ["Số tiền tranh chấp", money(d.amount)],
              ["Lý do", d.reason],
              ["Hạn xử lý", d.due_date ? dmy(d.due_date) : "Chưa đặt"],
              ["Người phụ trách", d.owner?.display_name ?? "Chưa phân công"],
              ["Khoản thu liên quan", d.receipt?.code ?? "Chưa gắn"]
            ].map(([l, v]) => <div key={String(l)} className="grid grid-cols-[150px_1fr] gap-3 px-4 py-2.5"><dt className="text-muted">{l}</dt><dd className="break-words font-semibold text-navy">{v}</dd></div>)}
          </dl>
          {d.order_money ? <NoteBox>Tranh chấp không tự giảm nợ: {d.order?.code} vẫn còn phải thu {money(d.order_money.receivable)} (nghĩa vụ {money(d.order_money.obligation)}, thu ròng {money(d.order_money.net_allocated)}).</NoteBox> : null}
          {d.reminders?.length ? <section><h3 className="mb-1 font-bold text-navy">Nhắc thu của đơn</h3><ul className="space-y-1 text-[15px]">{d.reminders.map((r) => <li key={r.id}>{r.code} · {r.status}{r.pause_reason ? <span className="text-muted"> · {r.pause_reason}</span> : null}</li>)}</ul></section> : null}
          {d.chargeback_refunds?.length ? <Notice tone="info" title="Bút toán chargeback">{d.chargeback_refunds.map((x) => `${x.code} ${money(x.amount)} (${x.status})`).join(", ")}. Lịch sử cung cấp dịch vụ giữ nguyên; đã tạo việc đánh giá lại quyền lợi.</Notice> : null}
          <section>
            <h3 className="mb-1 font-bold text-navy">Bằng chứng</h3>
            <ul className="list-disc space-y-1 pl-5 text-[15px]">{d.evidence.map((x, i) => <li key={i}>{x.label} <span className="text-muted">· {x.ref}</span></li>)}</ul>
            {d.open ? (
              <div className="mt-2 grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
                <Input aria-label="Tên bằng chứng" placeholder="Tên bằng chứng" value={ev.label} onChange={(e) => setEv({ ...ev, label: e.target.value })} />
                <Input aria-label="Tham chiếu bằng chứng" placeholder="Tham chiếu" value={ev.ref} onChange={(e) => setEv({ ...ev, ref: e.target.value })} />
                <Button disabledReason={offlineReason ?? (ev.label.trim().length < 2 || ev.ref.trim().length < 2 ? "Nhập tên và tham chiếu" : null)} onClick={() => post(`/disputes/${d.id}/evidence`, { label: ev.label.trim(), ref: ev.ref.trim() }, "Đã thêm bằng chứng").then(() => setEv({ label: "", ref: "" }))}>Thêm</Button>
              </div>
            ) : null}
          </section>
          {d.resolution ? <NoteBox>Kết quả: {d.resolution}</NoteBox> : null}
          {d.can_manage && d.next_states?.length ? (
            <section className="space-y-3 rounded-lg border border-border p-4">
              <h3 className="font-bold text-navy">Chuyển trạng thái</h3>
              <Field label="Trạng thái mới" htmlFor="ds-to">
                <Select id="ds-to" value={to} onChange={(e) => setTo(e.target.value)}>
                  <option value="">Chọn</option>
                  {d.next_states.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
                </Select>
              </Field>
              {to ? <Field label="Lý do" htmlFor="ds-reason" required><Textarea id="ds-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field> : null}
              {["resolved_customer", "resolved_merchant", "chargeback"].includes(to) ? <Field label="Kết quả giải quyết" htmlFor="ds-res" required><Textarea id="ds-res" rows={2} value={resolution} onChange={(e) => setResolution(e.target.value)} /></Field> : null}
              {to === "chargeback" ? (
                <>
                  <Field label="Khoản thu bị hoàn thanh toán" htmlFor="ds-rc">
                    <Select id="ds-rc" value={receiptId} onChange={(e) => setReceiptId(e.target.value)}>
                      <option value="">{d.receipt ? `Dùng ${d.receipt.code}` : "Chọn khoản thu"}</option>
                      {(sources.data ?? []).map((s) => <option key={s.id} value={s.id}>{s.code}</option>)}
                    </Select>
                  </Field>
                  <NoteBox tone="warning">Chargeback được xác nhận ghi bút toán hoàn tương ứng vào đơn (không xoá lịch sử dịch vụ) và tạo việc đánh giá lại quyền lợi. Cần xác thực lại.</NoteBox>
                </>
              ) : null}
              {to === "resolved_customer" ? <NoteBox>Nếu cần giảm nghĩa vụ, lập điều chỉnh đơn có duyệt riêng; tranh chấp không tự giảm nợ.</NoteBox> : null}
              <Button variant={to === "chargeback" ? "danger" : "primary"} disabledReason={offlineReason ?? (!to ? "Chọn trạng thái" : reason.trim().length < 5 ? "Ghi lý do tối thiểu 5 ký tự" : ["resolved_customer", "resolved_merchant", "chargeback"].includes(to) && resolution.trim().length < 5 ? "Ghi kết quả giải quyết" : to === "chargeback" && !receiptId && !d.receipt ? "Chọn khoản thu" : null)} onClick={() => (to === "chargeback" ? step.ensure(() => setConfirm(true)) : setConfirm(true))}>Chuyển trạng thái</Button>
            </section>
          ) : null}
          <ErrorBox error={error} onReload={reload} />
        </div>
      )}
      {d ? (
        <RiskConfirm open={confirm} onClose={() => setConfirm(false)} title={`Chuyển ${d.code} sang ${d.next_states?.find((s) => s.key === to)?.label ?? to}`} loading={pending} tone={to === "chargeback" ? "danger" : "primary"} confirmLabel="Xác nhận" items={[{ label: "Đơn", value: d.order?.code ?? "" }, { label: "Số tiền", value: money(d.amount) }, { label: "Lý do", value: reason }, ...(to === "chargeback" ? [{ label: "Bút toán hoàn", value: `${money(d.amount)} từ ${receiptId ? (sources.data ?? []).find((s) => s.id === receiptId)?.code ?? receiptId : d.receipt?.code ?? ""}` }] : [])]} onConfirm={transition} />
      ) : null}
      {step.dialog}
    </Drawer>
  );
}

export function CreateDisputeModal({ open, onClose, orders, onCreated }: { open: boolean; onClose: () => void; orders: { id: string; code: string; customer: string }[]; onCreated: (id: string) => void }) {
  const toast = useToast();
  const [order, setOrder] = React.useState("");
  const [amount, setAmount] = React.useState("");
  const [reason, setReason] = React.useState("");
  const [due, setDue] = React.useState("");
  const [pauseRem, setPauseRem] = React.useState(true);
  const [pauseFul, setPauseFul] = React.useState(false);
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<ApiError | null>(null);
  React.useEffect(() => { if (open) { setOrder(orders[0]?.id ?? ""); setError(null); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const submit = async () => {
    setPending(true);
    setError(null);
    try {
      const r = await api.post<{ id: string; code: string; reminders_paused: string[] }>("/disputes", { order_id: order, amount, reason: reason.trim(), due_date: due || null, pause_reminders: pauseRem, pause_fulfillment: pauseFul }, newIdempotencyKey("ds"));
      toast.push({ tone: "success", title: `Đã mở ${r.data.code}`, detail: r.data.reminders_paused.length ? `Tạm dừng nhắc ${r.data.reminders_paused.join(", ")}; nợ không đổi` : "Nợ không đổi" });
      onCreated(r.data.id);
      onClose();
    } catch (e) {
      setError(e as ApiError);
    } finally {
      setPending(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title="Mở hồ sơ tranh chấp" size="md" footer={<div className="flex justify-end gap-2"><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={pending} disabledReason={!order ? "Chọn đơn" : !amount ? "Nhập số tiền" : reason.trim().length < 5 ? "Ghi lý do tối thiểu 5 ký tự" : null} onClick={submit}>Mở tranh chấp</Button></div>}>
      <div className="space-y-4">
        <Field label="Đơn" htmlFor="cd-order"><Select id="cd-order" value={order} onChange={(e) => setOrder(e.target.value)}>{orders.map((o) => <option key={o.id} value={o.id}>{o.code} · {o.customer}</option>)}</Select></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Số tiền tranh chấp (đồng)" htmlFor="cd-amt"><Input id="cd-amt" inputMode="numeric" value={groupDigits(amount)} onChange={(e) => setAmount(digitsOf(e.target.value))} /></Field>
          <Field label="Hạn xử lý" htmlFor="cd-due"><Input id="cd-due" type="date" value={due} onChange={(e) => setDue(e.target.value)} /></Field>
        </div>
        <Field label="Lý do" htmlFor="cd-reason" required><Textarea id="cd-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <Checkbox label="Tạm dừng nhắc thu của đơn" checked={pauseRem} onChange={setPauseRem} />
        <Checkbox label="Tạm dừng bàn giao quyền lợi" checked={pauseFul} onChange={setPauseFul} />
        <NoteBox>Tranh chấp là hồ sơ riêng; không tự giảm nợ đơn.</NoteBox>
        <ErrorBox error={error} />
      </div>
    </Modal>
  );
}
