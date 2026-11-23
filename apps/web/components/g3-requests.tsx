"use client";
/**
 * G3 · M17 Yêu cầu thu: biểu mẫu tạo (chọn đơn → đợt còn phải thu → số tiền ≤ phần còn có thể yêu cầu → kênh, hiệu lực),
 * xem trước đúng nội dung khách thấy (người thụ hưởng, số tiền, đơn, kênh hỗ trợ) trước khi tạo; thay thế (phiên bản mới).
 * Yêu cầu thu KHÔNG phải giao dịch đã thu; tài khoản nhận lấy từ phiên bản đang áp dụng (không nhập tay).
 */
import * as React from "react";
import { Button, Checkbox, Drawer, Field, Input, Modal, Notice, Select, Textarea, useToast } from "@taki/design-system";
import { D, dstr } from "@taki/domain";
import { RiskConfirm } from "@/components/common";
import { api, useApi } from "@/lib/api";
import { dmy, money } from "@/lib/format";
import { ActionErrorBox, MoneyField, dsafe, useMoneyAction, useMoneyOnline } from "@/components/g3-money";

export interface PrItem {
  id: string;
  code: string;
  order: { id: string; code: string };
  customer_name: string;
  installments: { id: string; seq: number; label: string; due_date: string | null; remaining: string | null }[];
  installments_label: string;
  amount: string;
  currency: string;
  reference: string;
  expires_at: string | null;
  status: string;
  display_status: string;
  display_label: string;
  overdue_days: number | null;
  remaining_of_installments: string;
  covered_by_ledger: boolean;
  dispute: { code: string; amount: string; status: string } | null;
  channels: { key: string; label: string }[];
  receiving_account: { account_code: string; version: number; bank_name: string; account_name: string; account_no_masked: string; current: boolean } | null;
  account_outdated: boolean;
  supersedes: string | null;
  superseded_by: string | null;
  revoke_reason: string | null;
  revoked_at: string | null;
  created_by: { display_name: string } | null;
  created_at: string | null;
  dataset: string;
  version: number;
  can_revoke: boolean;
  can_replace: boolean;
}

interface Options {
  orders: { id: string; code: string; customer_name: string; currency: string; receivable: string; dataset: string }[];
  validity_days: number;
  channels: { key: string; label: string }[];
}

interface Preview {
  order: { id: string; code: string; currency: string; customer_name: string; dataset: string };
  installments: { id: string; seq: number; group_no: number; label: string; amount: string; due_date: string | null; remaining: string; bucket: string; days_overdue: number | null; open_requests: { code: string; amount: string }[] }[];
  receiving_account: { account_code: string; version: number; bank_name: string; account_name: string; account_no_masked: string } | null;
  receiving_account_error: string | null;
  validity_days: number;
  channels: { key: string; label: string }[];
  support_channel: string;
  note: string;
}

export function CreateRequestDrawer({ open, onClose, onDone, dataset, presetOrder }: { open: boolean; onClose: () => void; onDone: () => void; dataset: string; presetOrder?: string | null }) {
  const toast = useToast();
  const { offlineReason } = useMoneyOnline();
  const opts = useApi<Options>(open ? `/payment-requests/options?dataset=${encodeURIComponent(dataset)}` : null);
  const [orderId, setOrderId] = React.useState<string>(presetOrder ?? "");
  const prev = useApi<Preview>(open && orderId ? `/payment-requests/preview?order_id=${encodeURIComponent(orderId)}` : null);
  const [sel, setSel] = React.useState<string[]>([]);
  const [amount, setAmount] = React.useState("");
  const [channels, setChannels] = React.useState<string[]>(["portal", "email"]);
  const [days, setDays] = React.useState("7");
  const [note, setNote] = React.useState("");
  const [confirm, setConfirm] = React.useState(false);
  React.useEffect(() => {
    if (open) {
      setOrderId(presetOrder ?? "");
      setSel([]);
      setAmount("");
      setNote("");
    }
  }, [open, presetOrder]);
  React.useEffect(() => {
    if (opts.data) setDays(String(opts.data.validity_days));
  }, [opts.data]);
  const p = prev.data;
  const cy = p?.order.currency ?? "VND";
  const available = p ? p.installments.filter((i) => sel.includes(i.id)).reduce((s, i) => s.plus(D(i.remaining)).minus(i.open_requests.reduce((t, r) => t.plus(D(r.amount)), D(0))), D(0)) : D(0);
  const availableStr = dstr(available.gt(0) ? available : 0);
  React.useEffect(() => {
    setAmount(availableStr === "0" ? "" : availableStr);
  }, [availableStr]);
  const act = useMoneyAction(async (key) => api.post<PrItem>("/payment-requests", { order_id: orderId, installment_ids: sel, amount, channels, expires_in_days: Number(days), note: note.trim() || null }, key));
  const blocked = !orderId ? "Chọn đơn" : !sel.length ? "Chọn ít nhất một đợt" : !amount || dsafe(amount).lte(0) ? "Nhập số tiền" : dsafe(amount).gt(available) ? `Vượt phần còn có thể yêu cầu (${money(availableStr, cy)})` : !channels.length ? "Chọn kênh gửi" : !/^\d{1,2}$/.test(days) || Number(days) < 1 || Number(days) > 60 ? "Hiệu lực 1-60 ngày" : !p?.receiving_account ? p?.receiving_account_error ?? "Chưa có tài khoản nhận đang áp dụng" : offlineReason;
  const submit = async () => {
    const r = await act.run();
    if (r.ok) {
      setConfirm(false);
      toast.push({ tone: "success", title: `Đã tạo ${r.data.data.code}`, detail: `Tham chiếu ${r.data.data.reference}. Yêu cầu thu không phải giao dịch đã thu.` });
      onDone();
      onClose();
    } else setConfirm(false);
  };
  return (
    <Drawer open={open} onClose={onClose} title="Tạo yêu cầu thu" width={560} footer={<div className="flex w-full justify-end gap-2"><Button onClick={onClose}>Huỷ</Button><Button variant="primary" disabledReason={blocked} onClick={() => setConfirm(true)}>Xem trước và tạo</Button></div>}>
      <div className="space-y-4">
        <Notice tone="info">Yêu cầu thu không phải giao dịch đã thu. Tiền chỉ được tính khi có giao dịch nguồn đã xác nhận.</Notice>
        <Field label="Đơn" htmlFor="pr-order" required>
          <Select id="pr-order" value={orderId} onChange={(e) => { setOrderId(e.target.value); setSel([]); }}>
            <option value="">Chọn đơn đã xác nhận còn phải thu</option>
            {(opts.data?.orders ?? []).map((o) => <option key={o.id} value={o.id}>{o.code} · {o.customer_name} · còn {money(o.receivable, o.currency)}</option>)}
          </Select>
        </Field>
        {orderId && prev.loading ? <p className="text-sm text-muted">Đang tải các đợt…</p> : null}
        {prev.error ? <ActionErrorBox error={prev.error} /> : null}
        {p ? (
          <>
            <fieldset className="space-y-2">
              <legend className="mb-1 text-sm font-semibold text-navy">Đợt thu</legend>
              {p.installments.map((i) => (
                <div key={i.id} className="rounded-lg border border-border p-3">
                  <Checkbox
                    label={<span className="font-semibold text-navy">{i.label} · còn {money(i.remaining, cy)}</span>}
                    description={<span>{i.due_date ? `Hạn ${dmy(i.due_date)}${i.days_overdue ? ` · quá hạn ${i.days_overdue} ngày` : ""}` : "Chưa xác định hạn"}{i.open_requests.length ? ` · Đang có ${i.open_requests.map((r) => `${r.code} (${money(r.amount, cy)})`).join(", ")}` : ""}</span>}
                    checked={sel.includes(i.id)}
                    disabled={D(i.remaining).lte(0)}
                    onChange={(v) => setSel((xs) => (v ? [...xs, i.id] : xs.filter((x) => x !== i.id)))}
                  />
                </div>
              ))}
            </fieldset>
            <Field label="Số tiền yêu cầu" htmlFor="pr-amount" required hint={sel.length ? `Tối đa ${money(availableStr, cy)} (phần còn của các đợt trừ yêu cầu đang hiệu lực)` : "Chọn đợt trước"}>
              <MoneyField id="pr-amount" value={amount} onChange={setAmount} invalid={Boolean(amount) && dsafe(amount).gt(available)} />
            </Field>
            <fieldset>
              <legend className="mb-1 text-sm font-semibold text-navy">Kênh gửi</legend>
              <div className="grid grid-cols-2 gap-2">
                {p.channels.map((c) => <Checkbox key={c.key} label={c.label} checked={channels.includes(c.key)} onChange={(v) => setChannels((xs) => (v ? [...xs, c.key] : xs.filter((x) => x !== c.key)))} />)}
              </div>
              <p className="mt-1 text-xs text-muted">Bản demo không tự gửi khách thật; cổng khách hiển thị yêu cầu đang hiệu lực.</p>
            </fieldset>
            <Field label="Hiệu lực (ngày)" htmlFor="pr-days" required>
              <Input id="pr-days" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, "").slice(0, 2))} />
            </Field>
            <Field label="Ghi chú nội bộ" htmlFor="pr-note">
              <Textarea id="pr-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
            </Field>
            <div className="rounded-lg border border-border bg-subtle p-3 text-sm">
              <p className="mb-1 font-semibold text-navy">Khách sẽ thấy</p>
              {p.receiving_account ? (
                <ul className="space-y-0.5 text-text">
                  <li>Người thụ hưởng: <strong>{p.receiving_account.account_name}</strong> · {p.receiving_account.bank_name} {p.receiving_account.account_no_masked}</li>
                  <li>Số tiền: <strong>{amount ? money(amount, cy) : "Chưa nhập"}</strong> · Đơn {p.order.code}</li>
                  <li>Mã tham chiếu: cấp khi tạo (duy nhất, dùng để khớp giao dịch)</li>
                  <li>Kênh hỗ trợ: {p.support_channel}</li>
                </ul>
              ) : <p className="text-danger">{p.receiving_account_error}</p>}
            </div>
          </>
        ) : null}
        <ActionErrorBox error={act.error} currency={cy} onReload={prev.reload} />
      </div>
      <RiskConfirm
        open={confirm}
        onClose={() => setConfirm(false)}
        onConfirm={() => void submit()}
        title="Tạo yêu cầu thu"
        confirmLabel="Tạo yêu cầu thu"
        loading={act.pending}
        items={[
          { label: "Khách / đơn", value: p ? `${p.order.customer_name} · ${p.order.code}` : "" },
          { label: "Đợt", value: p ? p.installments.filter((i) => sel.includes(i.id)).map((i) => i.label).join(", ") : "" },
          { label: "Số tiền", value: money(amount, cy) },
          { label: "Người thụ hưởng", value: p?.receiving_account ? `${p.receiving_account.account_name} · ${p.receiving_account.bank_name} ${p.receiving_account.account_no_masked}` : "" },
          { label: "Kênh · hiệu lực", value: `${channels.join(", ")} · ${days} ngày` }
        ]}
        note={<p className="text-sm text-muted">Yêu cầu thu không tạo tiền. Thay số tiền/tài khoản sau này sẽ tạo phiên bản mới và thu hồi liên kết cũ.</p>}
      />
    </Drawer>
  );
}

export function ReplaceRequestModal({ pr, open, onClose, onDone }: { pr: PrItem | null; open: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const { offlineReason } = useMoneyOnline();
  const [amount, setAmount] = React.useState("");
  const [days, setDays] = React.useState("7");
  const [reason, setReason] = React.useState("");
  React.useEffect(() => {
    if (open && pr) {
      setAmount(dstr(pr.amount));
      setDays("7");
      setReason("");
    }
  }, [open, pr]);
  const act = useMoneyAction(async (key) => api.post<{ code: string; reference: string; supersedes: string }>(`/payment-requests/${pr!.id}/replace`, { amount, expires_in_days: Number(days), reason: reason.trim(), expected_version: pr!.version }, key));
  if (!pr) return null;
  const blocked = !amount || dsafe(amount).lte(0) ? "Nhập số tiền" : reason.trim().length < 5 ? "Cần ghi lý do tối thiểu 5 ký tự" : !/^\d{1,2}$/.test(days) ? "Hiệu lực 1-60 ngày" : offlineReason;
  return (
    <Modal open={open} onClose={onClose} title={`Thay thế ${pr.code}`} footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={blocked} onClick={async () => {
      const r = await act.run();
      if (r.ok) {
        toast.push({ tone: "success", title: `${pr.code} đã được thay bằng ${r.data.data.code}`, detail: `Tham chiếu mới ${r.data.data.reference}; liên kết cũ hết hiệu lực` });
        onDone();
        onClose();
      }
    }}>Tạo phiên bản thay thế</Button></>}>
      <div className="space-y-4">
        <Notice tone="warning">Yêu cầu mới có mã và tham chiếu mới, dùng tài khoản nhận đang áp dụng; {pr.code} chuyển "Đã thay thế" và liên kết/QR cũ hết hiệu lực.</Notice>
        <Field label="Số tiền mới" htmlFor="rp-amount" required><MoneyField id="rp-amount" value={amount} onChange={setAmount} /></Field>
        <Field label="Hiệu lực (ngày)" htmlFor="rp-days" required><Input id="rp-days" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, "").slice(0, 2))} /></Field>
        <Field label="Lý do thay thế" htmlFor="rp-reason" required><Textarea id="rp-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <ActionErrorBox error={act.error} currency={pr.currency} onReload={onDone} />
      </div>
    </Modal>
  );
}
