"use client";
/**
 * Kỳ đối soát (M21): kiểu dữ liệu, hộp "Mở kỳ đối soát" (tạo kỳ mở kế tiếp để nhận sự kiện muộn) và hộp "Chốt kỳ"
 * (hiện chặn cứng, cảnh báo cần xác nhận đã xem, lý do bắt buộc; không ghi đè khi phiên bản đã đổi).
 */
import * as React from "react";
import { Button, Checkbox, Field, Input, Modal, useToast } from "@taki/design-system";
import { MissingList, NoteBox, VersionConflict } from "@/components/common";
import { api, useAction, type ApiError } from "@/lib/api";
import { periodLabel } from "@/components/g4-ui";

export interface PeriodListItem {
  id: string;
  code: string;
  starts_on: string;
  ends_on: string;
  timezone: string;
  cut_off: string;
  state: string;
  finalized_at: string | null;
  finalized_by: string | null;
  version: number;
  entries: number;
  earners: number;
  earn_minor: string;
  reverse_minor: string;
  recover_minor: string;
  net_minor: string;
  late_entries: number;
  statements: Record<string, number>;
  open_exceptions: number | null;
}

export interface Check { key: string; label: string; parts: string[]; result_minor: string; ok: boolean; note: string | null }
export interface PeriodDetail {
  period: { id: string; code: string; starts_on: string; ends_on: string; timezone: string; cut_off: string; state: string; finalized_at: string | null; finalized_by_name: string | null; version: number };
  partners_with_earn: { id: string; code: string; name: string }[];
  totals: { earn: string; reverse: string; recover: string; net: string; release: string; reserve: string; unreserve: string; settle: string; entries: number };
  movement: Record<string, string>;
  opening: Record<string, string>;
  closing: Record<string, string>;
  checks: Check[];
  source_exceptions: { order_id: string; line_id: string; code: string; label: string; partner_code: string | null; collected_minor: string; refs: string[] }[];
  open_exceptions: { code: string; kind: string; amount_minor: string | null; note: string; order_id: string | null }[];
  inbox_pending: { event_id: string; event_type: string; aggregate_id: string; aggregate_version: number; status: string }[];
  draft_batches: { code: string; state: string; gross_minor: string; blocking: { code: string; label: string }[] }[];
  reserving_batches: { code: string; state: string; gross_minor: string }[];
  statements: { id: string; code: string; state: string; revision: number; content_hash: string; partner_code: string; partner_name: string }[];
  late_entries: { code: string; type: string; amount_minor: string; partner_code: string; order_id: string | null; period_of_origin: string | null; source_ref: string | null }[];
  late_elsewhere: { code: string; type: string; amount_minor: string; period_code: string; source_ref: string | null }[];
  next_period: { code: string; state: string } | null;
  projection: { ok: boolean; mismatches: number };
  close: { allowed: boolean; blockers: { code: string; label: string }[]; warnings: { code: string; label: string }[] };
  next_code: string;
  can_manage: boolean;
}

export function OpenPeriodDialog({ open, onClose, suggested, onDone }: { open: boolean; onClose: () => void; suggested: string | null; onDone: (code: string) => void }) {
  const toast = useToast();
  const [code, setCode] = React.useState(suggested ?? "");
  const [cutOff, setCutOff] = React.useState("");
  React.useEffect(() => {
    if (open) {
      setCode(suggested ?? "");
      setCutOff("");
    }
  }, [open, suggested]);
  const act = useAction(async (key: string) => {
    const body: Record<string, string> = { code };
    if (cutOff) body.cut_off = new Date(`${cutOff}:00+07:00`).toISOString();
    const r = await api.post<{ code: string }>("/periods", body, key);
    toast.push({ tone: "success", title: `Đã mở kỳ ${periodLabel(r.data.code)}` });
    onDone(r.data.code);
    onClose();
  }, { silent: true });
  const err = act.error as ApiError | null;
  const valid = /^\d{4}-(0[1-9]|1[0-2])$/.test(code);
  return (
    <Modal open={open} onClose={onClose} title="Mở kỳ đối soát" size="sm" footer={<div className="flex justify-end gap-2"><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={valid ? null : "Nhập kỳ dạng YYYY-MM"} onClick={() => act.run()}>Mở kỳ</Button></div>}>
      <div className="space-y-4">
        <Field label="Kỳ (YYYY-MM)" htmlFor="g4-period-code" error={err?.fieldErrors?.code ?? null} required>
          <Input id="g4-period-code" value={code} onChange={(e) => setCode(e.target.value.trim())} placeholder="2026-12" invalid={Boolean(err?.fieldErrors?.code)} />
        </Field>
        <Field label="Cut-off (giờ Việt Nam)" htmlFor="g4-period-cut" hint="Để trống: 23:59 ngày cuối tháng" error={err?.fieldErrors?.cut_off ?? null}>
          <Input id="g4-period-cut" type="datetime-local" value={cutOff} onChange={(e) => setCutOff(e.target.value)} />
        </Field>
        {err && !err.fieldErrors ? <MissingList title="Chưa mở được kỳ" items={[{ label: err.message, detail: err.code }]} /> : null}
        <NoteBox>Kỳ mới ở trạng thái đang mở, timezone Asia/Ho_Chi_Minh. Sự kiện tới muộn của kỳ đã chốt sẽ ghi vào kỳ mở sớm nhất kèm kỳ gốc.</NoteBox>
      </div>
    </Modal>
  );
}

export function ClosePeriodDialog({ open, onClose, detail, onDone }: { open: boolean; onClose: () => void; detail: PeriodDetail; onDone: () => void }) {
  const toast = useToast();
  const [reason, setReason] = React.useState("");
  const [ack, setAck] = React.useState(false);
  React.useEffect(() => {
    if (open) {
      setReason("");
      setAck(false);
    }
  }, [open]);
  const act = useAction(async (key: string) => {
    await api.post(`/periods/${detail.period.code}/close`, { expected_version: detail.period.version, reason, acknowledge_warnings: ack }, key);
    toast.push({ tone: "success", title: `Đã chốt kỳ ${periodLabel(detail.period.code)}` });
    onDone();
    onClose();
  }, { silent: true });
  const err = act.error as ApiError | null;
  const blocked = detail.close.blockers.length > 0;
  const needAck = detail.close.warnings.length > 0 && !ack;
  const why = blocked ? "Còn điều kiện chặn chốt kỳ" : reason.trim().length < 5 ? "Ghi lý do tối thiểu 5 ký tự" : needAck ? "Xác nhận đã xem các cảnh báo" : null;
  return (
    <Modal open={open} onClose={onClose} title={`Chốt kỳ ${periodLabel(detail.period.code)}`} size="md" footer={<div className="flex justify-end gap-2"><Button onClick={onClose}>Huỷ</Button><Button variant="danger" loading={act.pending} disabledReason={why} onClick={() => act.run()}>Chốt kỳ</Button></div>}>
      <div className="space-y-4 text-sm">
        <p className="text-navy">Sau khi chốt, kỳ không nhận bút toán mới; sự kiện tới muộn ghi vào kỳ mở kế tiếp ({detail.next_period ? periodLabel(detail.next_period.code) : "chưa có"}) với tham chiếu kỳ gốc. Snapshot bảng kê đã lập không đổi.</p>
        <MissingList title="Chặn chốt kỳ" items={detail.close.blockers.map((b) => ({ key: b.code, label: b.label }))} />
        {detail.close.warnings.length ? (
          <div className="rounded-lg border border-warning/40 bg-warning-soft px-4 py-3 text-warning">
            <p className="font-semibold">Cảnh báo cần xem trước khi chốt</p>
            <ul className="mt-1 list-disc space-y-1 pl-5">{detail.close.warnings.map((w) => <li key={w.code}>{w.label}</li>)}</ul>
            <div className="mt-3 text-navy"><Checkbox label="Tôi đã xem các cảnh báo; các khoản ngoại lệ tiếp tục xử lý ở kỳ sau" checked={ack} onChange={setAck} /></div>
          </div>
        ) : null}
        <Field label="Lý do chốt kỳ" htmlFor="g4-close-reason" required>
          <textarea id="g4-close-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} className="w-full rounded-md border border-border-strong px-3 py-2 text-sm focus:border-primary focus:outline-none" />
        </Field>
        {err?.status === 409 ? <VersionConflict onReload={() => { onDone(); onClose(); }} message={err.message} /> : err ? <MissingList title="Chưa chốt được kỳ" items={[{ label: err.message, detail: err.code }]} /> : null}
      </div>
    </Modal>
  );
}
