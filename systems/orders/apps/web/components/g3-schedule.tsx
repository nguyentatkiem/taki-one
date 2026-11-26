"use client";
/**
 * G3 · M16 Lịch thu nhiều đợt: biểu mẫu đề xuất lịch mới (kiểm tổng trực tiếp, hiện phần lệch), ghi nhận mốc của đợt chưa có hạn.
 */
import * as React from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button, Field, Input, Modal, Notice, Select, Textarea, useToast } from "@taki/design-system";
import { D, dstr } from "@taki/domain";
import { useOfflineDraft } from "@/components/common";
import { api } from "@/lib/api";
import { money } from "@/lib/format";
import { ActionErrorBox, MoneyField, dsafe, useMoneyAction, useMoneyOnline } from "@/components/g3-money";

export interface ScheduleItem {
  id: string;
  seq: number;
  group_no: number;
  label: string;
  amount: string;
  due_date: string | null;
  due_state: "date" | "undetermined";
  due_label: string;
  trigger_kind: string;
  trigger_label: string;
  trigger_ref: string | null;
  trigger_met_at: string | null;
  due_rule: string | null;
  allocated_net?: string;
  remaining?: string;
  days_overdue?: number | null;
  bucket?: string;
  bucket_label?: string;
  projected_allocated_net?: string;
  projected_remaining?: string;
  before?: { amount: string | null; due_date: string | null; label: string } | null;
  changed?: boolean;
}

export interface ScheduleVersion {
  id: string;
  version: number;
  status: string;
  status_label: string;
  total: string;
  reason: string | null;
  adjustment_code: string | null;
  created_by: { display_name: string } | null;
  created_at: string | null;
  approved_by: { display_name: string } | null;
  activated_at: string | null;
  approval: { id: string; code: string; state: string } | null;
  mapping: { rule: string | null; from_version: number | null; allocated_net_at_switch: string | null } | null;
  superseded_by_version: number | null;
  allocated_net_at_supersede: string | null;
  items: ScheduleItem[];
}

export interface ScheduleData {
  order: { id: string; code: string; status: string; version: number; currency: string; customer_name: string; dataset: string; legal_entity_id: string };
  ledger: { original: string; adjustments_down: string; adjustments_up: string; obligation: string; gross_allocated: string; refunded: string; net_allocated: string; receivable: string; credit: string; payment_status: string; proposed_allocations: string };
  aging: { overdue: string; not_due: string; no_due: string; next_due: { date: string; amount: string } | null };
  current: (ScheduleVersion & { items: ScheduleItem[]; groups: { group_no: number; label: string; count: number; amount: string; allocated_net: string; remaining: string }[]; has_sub_milestones: boolean; total: string; obligation: string; matches_obligation: boolean; diff: string }) | null;
  pending: (ScheduleVersion & { items: ScheduleItem[]; removed: { seq: number; label: string; amount: string; due_date: string | null }[]; approval: { id: string; code: string; state: string; version: number; content_hash: string; due_at: string | null; require_step_up: boolean; requested_by: { display_name: string } | null; can_decide: boolean; cannot_decide_reason: string | null; overdue: boolean } | null; total_matches_obligation: boolean }) | null;
  versions: ScheduleVersion[];
  adjustments: { id: string; code: string; delta: string; status: string; reason: string; effective_date: string | null }[];
  permissions: { can_propose: boolean; can_propose_reason: string | null; can_trigger: boolean };
  as_of: string;
}

interface Row {
  key: string;
  label: string;
  amount: string;
  due_date: string;
  trigger_kind: "date" | "signing" | "milestone" | "acceptance";
  trigger_ref: string;
  due_rule: string;
  group_no: number;
}

const TRIGGERS = [
  { key: "date", label: "Theo ngày cố định" },
  { key: "signing", label: "Khi ký đủ hợp đồng" },
  { key: "milestone", label: "Theo mốc triển khai" },
  { key: "acceptance", label: "Khi nghiệm thu" }
] as const;

let rowN = 0;
const rowOf = (i?: ScheduleItem): Row => ({ key: `r${++rowN}`, label: i?.label ?? "", amount: i ? dstr(i.amount) : "", due_date: i?.due_date ?? "", trigger_kind: (i?.trigger_kind as Row["trigger_kind"]) ?? "date", trigger_ref: i?.trigger_ref ?? "", due_rule: i?.due_rule ?? "", group_no: i?.group_no ?? 1 });

export function ScheduleProposalForm({ data, open, onClose, onDone }: { data: ScheduleData; open: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const { offlineReason } = useMoneyOnline();
  const [rows, setRows] = React.useState<Row[]>(() => (data.current?.items ?? []).map(rowOf));
  const [reason, setReason, clearReason] = useOfflineDraft(`schedule-reason:${data.order.id}`);
  React.useEffect(() => {
    if (open) setRows((data.current?.items ?? []).map(rowOf));
  }, [open, data.current?.id]);
  const currency = data.order.currency;
  const obligation = data.current?.obligation ?? data.ledger.obligation;
  const total = dstr(rows.reduce((s, r) => s.plus(dsafe(r.amount)), D(0)));
  const diff = dstr(D(total).minus(D(obligation)));
  const errs: Record<string, string> = {};
  rows.forEach((r, k) => {
    if (!r.label.trim()) errs[`${k}.label`] = "Cần tên đợt";
    if (!r.amount || dsafe(r.amount).lte(0)) errs[`${k}.amount`] = "Số tiền phải lớn hơn 0";
    if (r.trigger_kind === "date" && !r.due_date) errs[`${k}.due_date`] = "Đợt theo ngày cần ngày đến hạn";
  });
  const mismatch = !D(diff).isZero();
  const blocked = !rows.length ? "Cần ít nhất một đợt" : Object.keys(errs).length ? "Còn trường chưa hợp lệ" : mismatch ? `Tổng các đợt ${D(diff).gt(0) ? "vượt" : "thiếu"} ${money(dstr(D(diff).abs()), currency)} so với nghĩa vụ` : reason.trim().length < 5 ? "Cần ghi lý do tối thiểu 5 ký tự" : offlineReason;
  const act = useMoneyAction(async (key) =>
    api.post<{ id: string; version: number; approval: { code: string } }>(`/orders/${data.order.id}/schedule-versions`, {
      installments: rows.map((r, k) => ({ label: r.label.trim(), amount: r.amount, due_date: r.due_date || null, trigger_kind: r.trigger_kind, trigger_ref: r.trigger_ref.trim() || null, due_rule: r.due_rule.trim() || null, group_no: r.group_no || k + 1 })),
      reason: reason.trim(),
      expected_order_version: data.order.version
    }, key)
  );
  const set = (k: number, patch: Partial<Row>) => setRows((xs) => xs.map((x, i) => (i === k ? { ...x, ...patch } : x)));
  const submit = async () => {
    const r = await act.run();
    if (r.ok) {
      clearReason();
      toast.push({ tone: "success", title: `Đã gửi duyệt lịch v${r.data.data.version}`, detail: `Phê duyệt ${r.data.data.approval.code}; lịch hiện hành giữ nguyên tới khi được duyệt` });
      onDone();
      onClose();
    }
  };
  return (
    <Modal open={open} onClose={onClose} size="lg" title={`Đề xuất lịch thu mới · ${data.order.code}`} footer={
      <div className="flex w-full flex-wrap items-center justify-between gap-3">
        <p className={`text-sm font-semibold ${mismatch ? "text-danger" : "text-success"}`} aria-live="polite">
          Tổng {money(total, currency)} / nghĩa vụ {money(obligation, currency)}{mismatch ? ` · ${D(diff).gt(0) ? "Vượt" : "Thiếu"} ${money(dstr(D(diff).abs()), currency)}` : " · Khớp nghĩa vụ"}
        </p>
        <div className="flex gap-2">
          <Button onClick={onClose}>Huỷ</Button>
          <Button variant="primary" loading={act.pending} disabledReason={blocked} onClick={submit}>Gửi duyệt lịch mới</Button>
        </div>
      </div>
    }>
      <div className="space-y-4">
        <Notice tone="info">Tổng các đợt phải bằng nghĩa vụ hiện tại của đơn ({money(obligation, currency)}). Lịch mới chỉ có hiệu lực sau khi được duyệt; số đã thu áp theo thứ tự hạn (FIFO), không phân bổ lại bút toán.</Notice>
        {rows.map((r, k) => (
          <fieldset key={r.key} className="rounded-lg border border-border p-3">
            <legend className="px-1 text-sm font-semibold text-navy">Đợt {k + 1}</legend>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <Field label="Tên đợt" htmlFor={`lb-${r.key}`} error={errs[`${k}.label`]} required>
                <Input id={`lb-${r.key}`} value={r.label} onChange={(e) => set(k, { label: e.target.value })} invalid={Boolean(errs[`${k}.label`])} />
              </Field>
              <Field label="Số tiền phải thu" htmlFor={`am-${r.key}`} error={errs[`${k}.amount`]} required>
                <MoneyField id={`am-${r.key}`} value={r.amount} onChange={(v) => set(k, { amount: v })} invalid={Boolean(errs[`${k}.amount`])} />
              </Field>
              <Field label="Điều kiện kích hoạt" htmlFor={`tk-${r.key}`}>
                <Select id={`tk-${r.key}`} value={r.trigger_kind} onChange={(e) => set(k, { trigger_kind: e.target.value as Row["trigger_kind"] })}>
                  {TRIGGERS.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
                </Select>
              </Field>
              <Field label={r.trigger_kind === "date" ? "Ngày đến hạn" : "Ngày đến hạn (để trống = Chưa xác định hạn)"} htmlFor={`dd-${r.key}`} error={errs[`${k}.due_date`]} required={r.trigger_kind === "date"}>
                <Input id={`dd-${r.key}`} type="date" value={r.due_date} onChange={(e) => set(k, { due_date: e.target.value })} invalid={Boolean(errs[`${k}.due_date`])} />
              </Field>
              {r.trigger_kind !== "date" ? (
                <>
                  <Field label="Mốc nguồn / tài liệu" htmlFor={`tr-${r.key}`} hint="Ví dụ: Biên bản nghiệm thu buổi 4">
                    <Input id={`tr-${r.key}`} value={r.trigger_ref} onChange={(e) => set(k, { trigger_ref: e.target.value })} />
                  </Field>
                  <Field label="Quy tắc hạn" htmlFor={`ru-${r.key}`} hint="Ví dụ: 7 ngày sau nghiệm thu (đúng quy tắc thì ghi mốc tự áp dụng)">
                    <Input id={`ru-${r.key}`} value={r.due_rule} onChange={(e) => set(k, { due_rule: e.target.value })} />
                  </Field>
                </>
              ) : null}
              <Field label="Nhóm đợt (tiểu mốc cùng nhóm)" htmlFor={`gr-${r.key}`}>
                <Input id={`gr-${r.key}`} type="number" min={1} max={50} value={String(r.group_no)} onChange={(e) => set(k, { group_no: Math.max(1, Number(e.target.value) || 1) })} />
              </Field>
              <div className="flex items-end justify-end">
                <Button variant="ghost" icon={<Trash2 className="h-4 w-4" />} aria-label={`Bỏ đợt ${k + 1}`} disabledReason={rows.length <= 1 ? "Lịch cần ít nhất một đợt" : null} onClick={() => setRows((xs) => xs.filter((_, i) => i !== k))}>Bỏ đợt</Button>
              </div>
            </div>
          </fieldset>
        ))}
        <Button icon={<Plus className="h-4 w-4" />} onClick={() => setRows((xs) => [...xs, { ...rowOf(), group_no: (xs[xs.length - 1]?.group_no ?? 0) + 1, amount: D(diff).lt(0) ? dstr(D(diff).abs()) : "" }])}>Thêm đợt</Button>
        <Field label="Lý do đổi lịch" htmlFor="sch-reason" required hint="Lưu nháp trên máy khi mất mạng; lệnh gửi duyệt không tự chạy lại">
          <Textarea id="sch-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <ActionErrorBox error={act.error} currency={currency} onReload={onDone} />
      </div>
    </Modal>
  );
}

/** Giờ máy chủ (đồng hồ nghiệp vụ) → giá trị datetime-local giờ Việt Nam. */
function localInputAt(nowIso: string): string {
  return new Date(Date.parse(nowIso) + 7 * 3_600_000).toISOString().slice(0, 16);
}

export function TriggerModal({ item, orderCode, open, onClose, onDone, nowIso }: { item: ScheduleItem | null; orderCode: string; open: boolean; onClose: () => void; onDone: () => void; nowIso: string }) {
  const toast = useToast();
  const { offlineReason } = useMoneyOnline();
  const rule = item?.due_rule ? /(\d{1,3})/.exec(item.due_rule)?.[1] ?? "" : "";
  const [metAt, setMetAt] = React.useState(localInputAt(nowIso));
  const [days, setDays] = React.useState(rule || "7");
  const [src, setSrc] = React.useState("");
  React.useEffect(() => {
    if (open) {
      setMetAt(localInputAt(nowIso));
      setDays(rule || "7");
      setSrc("");
    }
  }, [open, rule, nowIso]);
  const act = useMoneyAction(async (key) => api.post<{ version: number; status: string; due_date: string; auto_activated: boolean; approval: { code: string } | null }>(`/installments/${item!.id}/trigger`, { met_at: `${metAt}:00+07:00`, due_in_days: Number(days), source_ref: src.trim() }, key));
  if (!item) return null;
  const blocked = !metAt ? "Chọn thời điểm mốc" : !/^\d{1,3}$/.test(days) ? "Số ngày không hợp lệ" : src.trim().length < 2 ? "Nhập mã/tên tài liệu nguồn của mốc" : offlineReason;
  return (
    <Modal open={open} onClose={onClose} title={`Ghi nhận mốc · ${item.label}`} size="md" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={blocked} onClick={async () => {
      const r = await act.run();
      if (r.ok) {
        const d = r.data.data;
        toast.push({ tone: "success", title: d.auto_activated ? `Đã áp dụng lịch v${d.version}: hạn ${d.due_date.split("-").reverse().join("/")}` : `Đã gửi duyệt hạn mới (${d.approval?.code})` });
        onDone();
        onClose();
      }
    }}>Ghi nhận mốc</Button></>}>
      <div className="space-y-4">
        <p className="text-sm text-muted">{orderCode} · {item.trigger_label}{item.trigger_ref ? ` · ${item.trigger_ref}` : ""}{item.due_rule ? ` · Quy tắc: ${item.due_rule}` : " · Chưa có quy tắc hạn: cần duyệt"}</p>
        <Field label="Thời điểm mốc đạt (giờ Việt Nam)" htmlFor="tg-at" required>
          <Input id="tg-at" type="datetime-local" value={metAt} onChange={(e) => setMetAt(e.target.value)} />
        </Field>
        <Field label="Số ngày đến hạn sau mốc" htmlFor="tg-days" required hint={rule ? `Đúng quy tắc (${rule} ngày) thì phiên bản lịch mới tự áp dụng; khác quy tắc thì gửi duyệt` : "Hạn mới sẽ gửi trưởng tài chính duyệt"}>
          <Input id="tg-days" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, "").slice(0, 3))} />
        </Field>
        <Field label="Tài liệu nguồn của mốc" htmlFor="tg-src" required hint="Ví dụ: BBNT-204-01 (biên bản nghiệm thu)">
          <Input id="tg-src" value={src} onChange={(e) => setSrc(e.target.value)} />
        </Field>
        <ActionErrorBox error={act.error} onReload={onDone} />
      </div>
    </Modal>
  );
}
