"use client";
/**
 * G3 · Khoản thu: kiểu dữ liệu, ghi nhận chờ kiểm tra (M19), khối đối chiếu nguồn (M38 "Mở đối chiếu"), chuyển phân bổ nhầm đơn (AC23).
 * Không xác nhận tiền chỉ bằng ảnh chuyển khoản; mất mạng không xếp hàng lệnh xác nhận.
 */
import * as React from "react";
import Link from "next/link";
import { ExternalLink, FileText, Search, ShieldCheck } from "lucide-react";
import { Button, Field, Input, Modal, Notice, Select, Textarea, useToast } from "@taki/design-system";
import { RiskConfirm, TimeText } from "@/components/common";
import { api, useApi } from "@/lib/api";
import { useSession } from "@/lib/session";
import { dmy, money } from "@/lib/format";
import { ActionErrorBox, Chip, MoneyField, dsafe, useMoneyAction, useMoneyOnline, useStepUpGuard } from "@/components/g3-money";

export interface ReceiptListItem {
  id: string;
  code: string;
  legal_entity: { id: string; short_name: string };
  source_kind: string;
  source_label: string;
  provider: string | null;
  external_transaction_id: string | null;
  source_reference: string | null;
  customer_name: string | null;
  order_hint: { id: string; code: string | null } | null;
  allocated_orders: { id: string | null; code: string; net: string }[];
  allocation_label: string;
  proposed_count: number;
  amount: string;
  currency: string;
  gateway_fee: string;
  txn_date: string;
  status: string;
  status_label: string;
  allocated: string;
  unallocated: string;
  available: string;
  refunded: string;
  evidence_kinds: string[];
  trusted_evidence: boolean;
  dataset: string;
}

export interface ReceiptDetail {
  id: string;
  code: string;
  legal_entity: { id: string; short_name: string };
  status: string;
  status_label: string;
  conclusion: string;
  amount: string;
  amount_label: string;
  currency: string;
  gateway_fee: string;
  fee_note: string | null;
  txn_date: string;
  source_kind: string;
  source_label: string;
  customer_name: string | null;
  order_hint: { id: string; code: string | null } | null;
  notes: string | null;
  dataset: string;
  version: number;
  created_by: { display_name: string } | null;
  confirmed_by: { display_name: string } | null;
  confirmed_at: string | null;
  reversed_by: { display_name: string } | null;
  reversed_at: string | null;
  reversal_reason: string | null;
  source_transaction: { provider: string; merchant_account: string; external_transaction_id: string; amount: string; currency: string; fee: string; txn_date: string; booked_at: string | null; description: string | null; reference: string | null; counterparty_masked: string | null; provider_state: string } | null;
  evidence: { id: string; source_kind: string; label: string; source_ref: string; trusted: boolean; trust_label: string; note: string | null; received_at: string | null }[];
  documents: { id: string | null; kind: string; file_name: string; mime: string | null; sha256: string | null; is_simulated: boolean; created_at: string | null; masked: boolean }[];
  evidence_summary: string;
  confirm_check: { ok: boolean; via: string | null; missing: { key: string; label: string }[]; only_customer_evidence: boolean; message: string | null };
  balance: { captured: string; allocated: string; proposed: string; refunded: string; refund_in_flight: string; unallocated: string; available: string; refundable: string } | null;
  ledger: { id: string; code: string; order: { id: string | null; code: string }; installment_label: string | null; amount: string; entry_type: string; entry_label: string; status: string; status_label: string; reversal_of: string | null; reversed: boolean; transfer_group_id: string | null; reason: string | null; effective_date: string; proposed_by: { display_name: string } | null; posted_by: { display_name: string } | null; approval_code: string | null; approval_id: string | null; created_at: string | null; can_transfer: boolean }[];
  refunds: { id: string; code: string; order_id: string | null; amount: string; status: string }[];
  notices: { id: string; amount_claimed: string; note: string | null; created_at: string | null; pr_code: string | null; reference: string | null }[];
  exceptions: { id: string; code: string; kind: string; status: string; title: string }[];
  suggestions: { order_id: string; order_code: string; customer_name: string; reason: string; via: string; receivable: string | null }[];
  actions: { can_confirm: boolean; cannot_confirm_reason: string | null; can_verify_source: boolean; can_reject: boolean; can_allocate: boolean; cannot_allocate_reason: string | null; can_reverse: boolean; cannot_reverse_reason: string | null };
}

export interface Target {
  id: string;
  code: string;
  customer_name: string;
  currency: string;
  receivable: string;
  proposed: string;
  room: string;
  obligation: string;
  net_allocated: string;
  installments: { id: string; seq: number; label: string | null; due_date: string | null; remaining: string; bucket: string }[];
}

// ---------------------------------------------------------------- Ghi nhận chờ kiểm tra

export function RecordReceiptModal({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: (id: string) => void }) {
  const toast = useToast();
  const { session } = useSession();
  const { offlineReason } = useMoneyOnline();
  const les = session?.current?.legal_entities ?? [];
  const today = session?.now ? new Date(Date.parse(session.now) + 7 * 3_600_000).toISOString().slice(0, 10) : "";
  const [kind, setKind] = React.useState<"bank_notice" | "cash_voucher">("bank_notice");
  const [le, setLe] = React.useState("");
  const [amount, setAmount] = React.useState("");
  const [date, setDate] = React.useState(today);
  const [voucher, setVoucher] = React.useState("");
  const [ref, setRef] = React.useState("");
  const [order, setOrder] = React.useState("");
  const [note, setNote] = React.useState("");
  const opts = useApi<{ orders: { id: string; code: string; customer_name: string; currency: string; receivable: string }[] }>(open ? "/payment-requests/options?dataset=all" : null);
  React.useEffect(() => {
    if (open) {
      setLe(les[0]?.id ?? "");
      setDate(today);
      setAmount("");
      setVoucher("");
      setRef("");
      setOrder("");
      setNote("");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const act = useMoneyAction(async (key) => api.post<{ id: string; code: string }>("/receipts", { kind, legal_entity_id: le, amount, currency: "VND", txn_date: date, order_hint_id: order || null, reference: ref.trim() || null, voucher_no: kind === "cash_voucher" ? voucher.trim() : null, note: note.trim() }, key));
  const blocked = !le ? "Chọn pháp nhân" : !amount || dsafe(amount).lte(0) ? "Nhập số tiền" : !date ? "Chọn ngày giao dịch" : kind === "cash_voucher" && !voucher.trim() ? "Tiền mặt cần số phiếu thu" : note.trim().length < 5 ? "Mô tả nguồn thông tin (tối thiểu 5 ký tự)" : offlineReason;
  return (
    <Modal open={open} onClose={onClose} title="Ghi nhận chờ kiểm tra" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={blocked} onClick={async () => {
      const r = await act.run();
      if (r.ok) {
        toast.push({ tone: "success", title: `Đã ghi ${r.data.data.code} chờ kiểm tra`, detail: "Chưa tính là đã thu cho tới khi xác nhận theo giao dịch nguồn hoặc kiểm quỹ" });
        onDone(r.data.data.id);
        onClose();
      }
    }}>Ghi nhận chờ kiểm tra</Button></>}>
      <div className="space-y-4">
        <Notice tone="warning">Khoản ghi nhận ở trạng thái Chờ kiểm tra, KHÔNG tính là đã thu. Xác nhận cần giao dịch nguồn tin cậy (sao kê, webhook, tra cứu ngân hàng) hoặc phiếu thu tiền mặt được người khác kiểm quỹ.</Notice>
        <Field label="Loại" htmlFor="rc-kind" required>
          <Select id="rc-kind" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
            <option value="bank_notice">Thông tin chuyển khoản tài chính thấy (chưa có giao dịch nguồn)</option>
            <option value="cash_voucher">Phiếu thu tiền mặt</option>
          </Select>
        </Field>
        <Field label="Pháp nhân nhận" htmlFor="rc-le" required>
          <Select id="rc-le" value={le} onChange={(e) => setLe(e.target.value)}>
            {les.map((l) => <option key={l.id} value={l.id}>{l.short_name}</option>)}
          </Select>
        </Field>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Số tiền" htmlFor="rc-amount" required><MoneyField id="rc-amount" value={amount} onChange={setAmount} /></Field>
          <Field label="Ngày giao dịch" htmlFor="rc-date" required><Input id="rc-date" type="date" value={date} max={today || undefined} onChange={(e) => setDate(e.target.value)} /></Field>
        </div>
        {kind === "cash_voucher" ? <Field label="Số phiếu thu" htmlFor="rc-voucher" required><Input id="rc-voucher" value={voucher} onChange={(e) => setVoucher(e.target.value)} /></Field> : <Field label="Nội dung/tham chiếu thấy được" htmlFor="rc-ref"><Input id="rc-ref" value={ref} onChange={(e) => setRef(e.target.value)} /></Field>}
        <Field label="Đơn gợi ý (nếu khách đã xác định)" htmlFor="rc-order" hint="Chỉ chọn khi đã xác minh khách; không gán theo tên gần giống">
          <Select id="rc-order" value={order} onChange={(e) => setOrder(e.target.value)}>
            <option value="">Chưa rõ khách: giữ chưa phân bổ</option>
            {(opts.data?.orders ?? []).map((o) => <option key={o.id} value={o.id}>{o.code} · {o.customer_name}</option>)}
          </Select>
        </Field>
        <Field label="Nguồn thông tin" htmlFor="rc-note" required><Textarea id="rc-note" rows={3} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        <ActionErrorBox error={act.error} />
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- Mở đối chiếu (M38)

export function ReconcilePanel({ d, onChanged }: { d: ReceiptDetail; onChanged: () => void }) {
  const toast = useToast();
  const { online, offlineReason } = useMoneyOnline(onChanged);
  const step = useStepUpGuard();
  const [ext, setExt] = React.useState("");
  const [result, setResult] = React.useState<{ outcome: string; message: string; duplicate_of?: { id: string; code: string } } | null>(null);
  const [confirm, setConfirm] = React.useState(false);
  const [reject, setReject] = React.useState(false);
  const verify = useMoneyAction(async (key) => api.post<{ outcome: string; message: string; duplicate_of?: { id: string; code: string } }>(`/receipts/${d.id}/verify-source`, { external_transaction_id: ext.trim() || null, expected_version: d.version }, key));
  const conf = useMoneyAction(async (key) => api.post(`/receipts/${d.id}/confirm`, { expected_version: d.version }, key));
  const rej = useMoneyAction(async (key, reason: string) => api.post(`/receipts/${d.id}/reject`, { reason, expected_version: d.version }, key));
  const openDoc = async (id: string) => {
    try {
      const r = await api.post<{ url: string }>(`/documents/${id}/link`, {}, `doc-${id}-${Date.now()}`);
      window.open(r.data.url, "_blank", "noopener");
    } catch (e) {
      toast.push({ tone: "danger", title: (e as Error).message });
    }
  };
  const pending = d.status === "pending_verification";
  return (
    <div className="space-y-4">
      <section aria-label="Bằng chứng">
        <h3 className="mb-2 font-semibold text-navy">Bằng chứng hiện có</h3>
        {d.evidence.length ? (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {d.evidence.map((e) => (
              <li key={e.id} className="flex flex-col gap-1 px-3 py-3 text-[15px] md:text-sm">
                <div className="flex flex-wrap items-center gap-2"><span className="font-semibold text-navy">{e.label}</span><Chip tone={e.trusted && e.trust_label === "Nguồn tin cậy" ? "success" : "warning"}>{e.trust_label}</Chip></div>
                <span className="text-muted">{e.source_ref}{e.received_at ? <> · <TimeText iso={e.received_at} /></> : null}</span>
                {e.note ? <span className="text-muted">{e.note}</span> : null}
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-muted">Chưa có bằng chứng.</p>}
        {d.documents.length ? (
          <ul className="mt-2 space-y-2">
            {d.documents.map((doc, i) => (
              <li key={doc.id ?? i} className="flex flex-wrap items-center gap-2 text-sm">
                <FileText className="h-4 w-4 text-muted" aria-hidden />
                <span className={doc.masked ? "text-muted" : "text-navy"}>{doc.file_name}{doc.is_simulated ? " (mô phỏng)" : ""}</span>
                {doc.id ? <Button size="sm" variant="link" icon={<ExternalLink className="h-4 w-4" />} onClick={() => void openDoc(doc.id!)}>Xem</Button> : <span className="text-xs text-muted">Không có quyền xem tài liệu khoản thu</span>}
              </li>
            ))}
          </ul>
        ) : null}
      </section>

      {d.source_transaction ? (
        <section className="rounded-lg border border-border p-3 text-sm">
          <h3 className="mb-1 font-semibold text-navy">Giao dịch nguồn</h3>
          <p>{d.source_transaction.provider} · {d.source_transaction.merchant_account} · <span className="font-mono">{d.source_transaction.external_transaction_id}</span></p>
          <p className="text-muted">{money(d.source_transaction.amount, d.source_transaction.currency)} · {dmy(d.source_transaction.txn_date)} · trạng thái nguồn: {d.source_transaction.provider_state}{d.source_transaction.reference ? ` · tham chiếu ${d.source_transaction.reference}` : ""}</p>
        </section>
      ) : null}

      {pending && d.actions.can_verify_source ? (
        <section className="space-y-2 rounded-lg border border-border p-3">
          <h3 className="font-semibold text-navy">Tra cứu giao dịch nguồn</h3>
          <p className="text-sm text-muted">Hỏi ngân hàng (mô phỏng) theo mã giao dịch hoặc tham chiếu yêu cầu thu. Tìm thấy và khớp thì bằng chứng gắn vào đúng {d.code}, không tạo khoản thu thứ hai.</p>
          <Field label="Mã giao dịch ngân hàng (nếu có)" htmlFor="vs-ext"><Input id="vs-ext" value={ext} onChange={(e) => setExt(e.target.value)} placeholder="Để trống: tra theo tham chiếu yêu cầu thu" /></Field>
          <Button className="h-11 w-full md:w-auto" icon={<Search className="h-4 w-4" />} loading={verify.pending} disabledReason={offlineReason} onClick={async () => {
            const r = await verify.run();
            if (r.ok) {
              setResult(r.data.data);
              if (r.data.data.outcome === "confirmed") toast.push({ tone: "success", title: r.data.data.message });
              onChanged();
            }
          }}>Tra cứu nguồn</Button>
          {result ? <Notice tone={result.outcome === "confirmed" ? "success" : result.outcome === "not_found" ? "warning" : "danger"}>{result.message}{result.duplicate_of ? <> · <Link className="font-semibold underline" href={`/payments/${result.duplicate_of.id}`}>Mở {result.duplicate_of.code}</Link></> : null}</Notice> : null}
          <ActionErrorBox error={verify.error} onReload={onChanged} />
        </section>
      ) : null}

      {d.exceptions.length ? (
        <section className="text-sm">
          <h3 className="mb-1 font-semibold text-navy">Hàng ngoại lệ đối soát</h3>
          <ul className="space-y-1">{d.exceptions.map((x) => <li key={x.id}><Link className="font-semibold text-primary hover:underline" href={`/reconciliation/exceptions?id=${encodeURIComponent(x.id)}`}>{x.code}</Link> · {x.title} · {x.status}</li>)}</ul>
        </section>
      ) : null}

      {pending ? (
        <div className="flex flex-col gap-2 border-t border-border pt-4 md:flex-row md:flex-wrap">
          <Button variant="primary" size="lg" className="w-full md:w-auto" icon={<ShieldCheck className="h-5 w-5" />} disabledReason={!d.actions.can_confirm ? d.actions.cannot_confirm_reason : offlineReason} onClick={() => setConfirm(true)}>Xác nhận đã thu</Button>
          <Button size="lg" className="w-full md:w-auto" disabledReason={!d.actions.can_reject ? "Cần quyền xác nhận khoản thu" : offlineReason} onClick={() => setReject(true)}>Loại thông báo</Button>
        </div>
      ) : null}
      {!online ? <p className="text-sm text-warning">Mất kết nối: lệnh xác nhận không được xếp hàng tự chạy lại. Khi có mạng, trang tải lại trạng thái mới.</p> : null}

      <RiskConfirm
        open={confirm}
        onClose={() => { setConfirm(false); conf.setError(null); }}
        title={`Xác nhận đã thu ${d.code}`}
        confirmLabel="Xác nhận đã thu"
        loading={conf.pending}
        items={[
          { label: "Khoản thu", value: `${d.code} · ${d.legal_entity.short_name}` },
          { label: "Số tiền", value: money(d.amount, d.currency) },
          { label: "Bằng chứng", value: d.confirm_check.via === "cash_voucher" ? "Phiếu thu tiền mặt (đã kiểm quỹ)" : d.evidence.filter((e) => e.trusted).map((e) => e.label).join(", ") },
          { label: "Đơn gợi ý", value: d.order_hint?.code ?? "Chưa rõ khách" }
        ]}
        note={<div className="space-y-2"><p className="text-sm text-muted">Thao tác tiền cần xác thực lại trong 15 phút gần nhất.</p><ActionErrorBox error={conf.error} onReload={onChanged} /></div>}
        onConfirm={() => step.guard(true, async () => {
          const r = await conf.run();
          if (r.ok) {
            setConfirm(false);
            toast.push({ tone: "success", title: `${d.code} đã xác nhận` });
            onChanged();
          }
          return r;
        })}
      />
      <RiskConfirm
        open={reject}
        onClose={() => { setReject(false); rej.setError(null); }}
        title={`Loại ${d.code}`}
        tone="danger"
        requireReason
        confirmLabel="Loại thông báo"
        loading={rej.pending}
        items={[{ label: "Khoản", value: d.code }, { label: "Số tiền", value: money(d.amount, d.currency) }, { label: "Kết quả", value: "Không ghi nhận là đã thu (giữ lịch sử, không xoá)" }]}
        note={<ActionErrorBox error={rej.error} onReload={onChanged} />}
        onConfirm={async (reason) => {
          const r = await rej.run(reason);
          if (r.ok) {
            setReject(false);
            toast.push({ tone: "success", title: `Đã loại ${d.code}` });
            onChanged();
          }
        }}
      />
      {step.dialog}
    </div>
  );
}

// ---------------------------------------------------------------- Chuyển phân bổ nhầm đơn

export function TransferModal({ receipt, entry, open, onClose, onDone }: { receipt: ReceiptDetail; entry: ReceiptDetail["ledger"][number] | null; open: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const { offlineReason } = useMoneyOnline();
  const targets = useApi<{ orders: Target[] }>(open ? `/payments/${receipt.id}/allocation-targets` : null);
  const [to, setTo] = React.useState("");
  const [amount, setAmount] = React.useState("");
  const [reason, setReason] = React.useState("");
  const [confirm, setConfirm] = React.useState(false);
  React.useEffect(() => {
    if (open && entry) {
      setTo("");
      setAmount(entry.amount.split(".")[0]);
      setReason("");
    }
  }, [open, entry]);
  const act = useMoneyAction(async (key) => api.post<{ entries: { code: string; type: string; order: string; amount: string }[] }>(`/allocations/${entry!.id}/transfer`, { to_order_id: to, amount, reason: reason.trim() }, key));
  if (!entry) return null;
  const options = (targets.data?.orders ?? []).filter((o) => o.id !== entry.order.id);
  const target = options.find((o) => o.id === to);
  const blocked = !to ? "Chọn đơn đúng" : !amount || dsafe(amount).lte(0) ? "Nhập số tiền" : dsafe(amount).gt(dsafe(entry.amount)) ? `Tối đa ${money(entry.amount, receipt.currency)}` : target && dsafe(amount).gt(dsafe(target.room)) ? `Đơn đích chỉ còn ${money(target.room, receipt.currency)}` : reason.trim().length < 5 ? "Cần ghi lý do tối thiểu 5 ký tự" : offlineReason;
  return (
    <Modal open={open} onClose={onClose} title={`Chuyển phân bổ ${entry.code}`} footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" disabledReason={blocked} onClick={() => setConfirm(true)}>Xem trước chuyển</Button></>}>
      <div className="space-y-4">
        <Notice tone="info">Ghi bút toán đảo toàn bộ {entry.code} ({money(entry.amount, receipt.currency)} vào {entry.order.code}), ghi lại phần giữ ở {entry.order.code} và phần chuyển vào đơn đúng, trong một giao dịch; bản gốc giữ nguyên.</Notice>
        <Field label="Đơn đúng" htmlFor="tf-to" required hint="Cùng khách hàng (nếu đã xác định), pháp nhân và tiền tệ">
          <Select id="tf-to" value={to} onChange={(e) => setTo(e.target.value)}>
            <option value="">Chọn đơn</option>
            {options.map((o) => <option key={o.id} value={o.id}>{o.code} · {o.customer_name} · còn {money(o.room, o.currency)}</option>)}
          </Select>
        </Field>
        <Field label="Số tiền chuyển" htmlFor="tf-amount" required><MoneyField id="tf-amount" value={amount} onChange={setAmount} /></Field>
        <Field label="Lý do" htmlFor="tf-reason" required><Textarea id="tf-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <ActionErrorBox error={act.error} currency={receipt.currency} onReload={onDone} />
      </div>
      <RiskConfirm
        open={confirm}
        onClose={() => setConfirm(false)}
        title="Chuyển phân bổ nhầm đơn"
        confirmLabel="Chuyển phân bổ"
        loading={act.pending}
        items={[
          { label: "Khoản thu", value: receipt.code },
          { label: "Từ đơn", value: `${entry.order.code} (bút toán ${entry.code})` },
          { label: "Sang đơn", value: target ? `${target.code} · ${target.customer_name}` : "" },
          { label: "Số tiền chuyển", value: money(amount, receipt.currency) },
          { label: "Giữ lại đơn cũ", value: money(String(dsafe(entry.amount).minus(dsafe(amount))), receipt.currency) }
        ]}
        onConfirm={async () => {
          const r = await act.run();
          setConfirm(false);
          if (r.ok) {
            toast.push({ tone: "success", title: "Đã chuyển phân bổ", detail: r.data.data.entries.map((e) => `${e.code} ${e.type === "reverse" ? "đảo" : "ghi"} ${e.order}`).join(" · ") });
            onDone();
            onClose();
          }
        }}
      />
    </Modal>
  );
}
