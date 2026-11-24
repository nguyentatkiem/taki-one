"use client";
/**
 * M08 · Quy tắc tính hoa hồng: công thức của phiên bản đang chọn, phép tính minh hoạ một đơn (O-004), mô phỏng từng đơn bị ảnh hưởng
 * (không ghi sổ), vòng đời phiên bản: nháp → gửi duyệt → chủ doanh nghiệp duyệt (xác thực lại, người đề xuất không tự duyệt) → phát hành có ngày hiệu lực.
 */
import * as React from "react";
import { FlaskConical, Plus, Send, ShieldCheck, Undo2, Upload } from "lucide-react";
import { Button, Checkbox, DataTable, EmptyState, Field, Input, Modal, Notice, Select, Tabs, Textarea, useToast, type Column } from "@taki/design-system";
import { HashText, Money, MissingList, NoteBox, TimeText, useStepUp } from "@/components/common";
import { api, useAction, type ApiError } from "@/lib/api";
import { useSession } from "@/lib/session";
import { Badge, FieldBox, G2Card, KVRows, POLICY_TONE, PRIORITY_LABEL, bpsLabel, fieldError, isoToVnLocal, percentToBps, vnLocalToIso, type PolicyRule, type PolicyVersionView, type PolicyView, type SimResult, type WorkedExample } from "./g2-ui";

const RULE_TEXT = {
  commission_type: (v: string) => (v === "percentage" ? "Phần trăm" : v),
  base: (v: string) => (v === "collected_eligible_line_value" ? "Tiền thu đủ điều kiện" : v),
  snapshot: (v: string) => (v === "order_confirmed_at" ? "Khi xác nhận đơn" : v),
  rounding: (v: string) => (v === "half_up_cumulative" ? "Lũy kế · half up" : v),
  exclude: (v: string[]) => (v.includes("tax") && v.includes("shipping") ? "Loại khỏi cơ sở" : v.length ? `Loại: ${v.join(", ")}` : "Chưa loại trừ")
};

export function RuleCard({ v }: { v: PolicyVersionView }) {
  const r = v.rule_json;
  return (
    <G2Card title={`${v.label} · ${v.demo_only ? "Công thức mẫu" : "Công thức"}`} actions={<Badge label={v.state_label} tone={POLICY_TONE[v.state]} />}>
      <div className="grid grid-cols-1 gap-x-5 gap-y-4 sm:grid-cols-2">
        <FieldBox label="Loại hoa hồng">{RULE_TEXT.commission_type(r.commission_type)}</FieldBox>
        <FieldBox label={v.demo_only ? "Tỷ lệ minh họa" : "Tỷ lệ"}>{bpsLabel(r.rate_bps)} · {r.rate_bps} bps</FieldBox>
        <FieldBox label="Cơ sở">{RULE_TEXT.base(r.base)}</FieldBox>
        <FieldBox label="Thuế và vận chuyển">{RULE_TEXT.exclude(r.exclude)}</FieldBox>
        <FieldBox label="Ghim chính sách">{RULE_TEXT.snapshot(r.snapshot_at)}</FieldBox>
        <FieldBox label="Làm tròn">{RULE_TEXT.rounding(r.rounding)}</FieldBox>
      </div>
      <div className="mt-6 rounded-lg border border-primary/20 bg-primary-soft px-4 py-4 text-[15px] leading-relaxed text-navy">
        <p>B = max(0, min(E, C) − R)</p>
        <p>Hoa hồng mục tiêu = làm tròn(B × tỷ lệ). Ghi chênh lệch so với sổ đã có.</p>
      </div>
      <dl className="mt-5 grid grid-cols-1 gap-x-5 gap-y-2 text-sm sm:grid-cols-2">
        <div><dt className="inline text-muted">Ưu tiên ghi nhận: </dt><dd className="inline text-navy">{r.attribution_priority.map((p) => PRIORITY_LABEL[p] ?? p).join(" → ")}</dd></div>
        <div><dt className="inline text-muted">Bảo vệ lead / cửa sổ click: </dt><dd className="inline text-navy">{r.lead_protection_days} ngày / {r.click_window_days} ngày</dd></div>
        <div><dt className="inline text-muted">Thời gian giữ: </dt><dd className="inline text-navy">{r.hold_days === null ? "Chưa cấu hình" : `${r.hold_days} ngày`}</dd></div>
        <div><dt className="inline text-muted">Ngưỡng chi: </dt><dd className="inline text-navy">{r.payout_minimum === null ? "Chưa cấu hình" : <Money minor={r.payout_minimum} />}</dd></div>
        <div><dt className="inline text-muted">Hiệu lực: </dt><dd className="inline text-navy">{v.effective_from ? <TimeText iso={v.effective_from} /> : "Chưa phát hành"}{v.effective_to ? <> đến <TimeText iso={v.effective_to} /></> : v.effective_from ? " · không thời hạn" : ""}</dd></div>
        <div><dt className="inline text-muted">Đơn đã ghim: </dt><dd className="inline text-navy">{v.pinned_lines} dòng</dd></div>
        <div className="sm:col-span-2"><dt className="inline text-muted">Nội dung: </dt><dd className="inline"><HashText hash={v.content_hash} /></dd></div>
      </dl>
      <p className="mt-6 text-sm text-muted">{v.demo_only ? "Tỷ lệ là ví dụ. " : ""}Phát hành mới cần phê duyệt và ngày hiệu lực.</p>
    </G2Card>
  );
}

export function ExampleCard({ ex, orderRef, onOrder, reason }: { ex: WorkedExample | null; orderRef: string; onOrder: (v: string) => void; reason?: string | null }) {
  const [draft, setDraft] = React.useState(orderRef);
  React.useEffect(() => setDraft(orderRef), [orderRef]);
  return (
    <G2Card title={`Kết quả mô phỏng ${ex?.order_id ?? orderRef}`}>
      <form className="mb-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (draft.trim()) onOrder(draft.trim().toUpperCase()); }}>
        <label htmlFor="ex-order" className="sr-only">Mã đơn để mô phỏng</label>
        <Input id="ex-order" value={draft} onChange={(e) => setDraft(e.target.value)} className="h-9" />
        <Button type="submit" size="sm">Xem</Button>
      </form>
      {!ex ? <p className="py-6 text-sm text-muted">{reason ?? "Không có dữ liệu đơn trong phạm vi bạn được xem."}</p> : (
        <>
          <KVRows items={[
            { label: "Cơ sở thu", value: <Money minor={ex.collected_capped_minor} /> },
            { label: "Hoàn đủ điều kiện", value: <Money minor={ex.refunded_minor} /> },
            { label: "Cơ sở ròng", value: <Money minor={ex.basis_minor} /> },
            { label: `Target ${bpsLabel(ex.rate_bps)}`, value: <Money minor={ex.target_minor} /> },
            { label: Number(ex.refunded_minor) > 0 ? "Đã ghi trước hoàn" : "Đã ghi", value: <Money minor={ex.recorded_before_refund_minor} /> },
            { label: "Bút toán cần ghi", value: <Money minor={ex.entry_needed_minor} /> }
          ]} />
          <div className="mt-4 flex flex-wrap items-center gap-2">
            {ex.matches === true ? <Badge label="KHỚP PHÉP TÍNH" tone="success" /> : ex.matches === false ? <Badge label="CHƯA KHỚP SỔ" tone="warning" /> : <Badge label="KHÔNG PHÁT SINH HOA HỒNG" tone="neutral" />}
            {ex.policy ? <span className="text-xs text-muted">Policy đã ghim: {ex.policy}</span> : null}
          </div>
          {ex.blocked_reason ? <p className="mt-2 text-sm text-muted">{ex.blocked_reason}</p> : null}
          {ex.exception ? <p className="mt-2 text-sm text-danger">{ex.exception}</p> : null}
          {ex.entries.length ? <p className="mt-3 text-xs text-muted">Bút toán: {ex.entries.map((e) => `${e.code} ${e.type} ${e.amount_minor}`).join(" · ")}</p> : null}
        </>
      )}
    </G2Card>
  );
}

export function SimulationTable({ sim }: { sim: SimResult }) {
  const columns: Column<SimResult["lines"][number]>[] = [
    { key: "order", header: "Đơn", cell: (l) => <span className="font-semibold text-navy">{l.order_id}</span> },
    { key: "partner", header: "Đối tác", cell: (l) => l.partner_code ?? <span className="text-muted">Không có người hưởng</span> },
    { key: "pinned", header: "Policy đã ghim", cell: (l) => l.pinned_policy ?? "" },
    { key: "basis", header: "Cơ sở ròng", align: "right", cell: (l) => <Money minor={l.basis_minor} /> },
    { key: "cur", header: "Target đã ghim", align: "right", cell: (l) => <Money minor={l.current_target_minor} /> },
    { key: "sim", header: `Nếu dùng ${sim.version}`, align: "right", cell: (l) => <Money minor={l.simulated_target_minor} /> },
    { key: "diff", header: "Chênh lệch", align: "right", cell: (l) => <Money minor={l.difference_minor} signed /> },
    { key: "note", header: "Ghi chú", cell: (l) => <span className="text-sm text-muted">{l.note}</span> }
  ];
  return (
    <G2Card title={`Mô phỏng ${sim.version} · tỷ lệ ${bpsLabel(sim.rate_bps)}`} actions={<Badge label="Không ghi sổ" tone="info" />}>
      <DataTable columns={columns} rows={sim.lines} rowKey={(l) => l.line_id} caption="Từng đơn bị ảnh hưởng" empty={<EmptyState title="Không có đơn trong phạm vi" />} mobileCard={(l) => (
        <div className="space-y-1">
          <p className="font-semibold text-navy">{l.order_id} · {l.partner_code ?? "Không có người hưởng"}</p>
          <p className="text-muted">Đã ghim <Money minor={l.current_target_minor} /> · nếu dùng bản này <Money minor={l.simulated_target_minor} /></p>
          <p className="text-xs text-muted">{l.note}</p>
        </div>
      )} />
      <div className="mt-4 grid grid-cols-1 gap-3 text-sm sm:grid-cols-4">
        <p><span className="text-muted">Số dòng: </span><b className="text-navy">{sim.totals.lines}</b> · <span className="text-muted">chênh nếu hồi tố: </span><b className="text-navy">{sim.totals.would_differ}</b></p>
        <p><span className="text-muted">Tổng target đã ghim: </span><b className="text-navy"><Money minor={sim.totals.current_target_minor} /></b></p>
        <p><span className="text-muted">Tổng nếu hồi tố: </span><b className="text-navy"><Money minor={sim.totals.simulated_target_minor} /></b></p>
        <p><span className="text-muted">Ghi vào sổ: </span><b className="text-navy"><Money minor={sim.totals.applied_to_ledger_minor} /></b></p>
      </div>
      <div className="mt-4"><NoteBox>{sim.note}</NoteBox></div>
    </G2Card>
  );
}

/** Tạo phiên bản nháp mới từ bản đang chọn (chỉ sửa các tham số có schema). */
export function NewVersionDialog({ open, onClose, code, base, onCreated }: { open: boolean; onClose: () => void; code: string; base: PolicyRule | null; onCreated: (id: string) => void }) {
  const toast = useToast();
  const [rate, setRate] = React.useState("");
  const [lead, setLead] = React.useState("");
  const [click, setClick] = React.useState("");
  const [hold, setHold] = React.useState("");
  const [note, setNote] = React.useState("");
  React.useEffect(() => {
    if (open && base) {
      setRate(bpsLabel(base.rate_bps).replace("%", ""));
      setLead(String(base.lead_protection_days));
      setClick(String(base.click_window_days));
      setHold(base.hold_days === null ? "" : String(base.hold_days));
    }
  }, [open, base]);
  const bps = percentToBps(rate);
  const days = (s: string) => (/^\d{1,3}$/.test(s.trim()) ? Number(s.trim()) : null);
  const create = useAction(async (key: string) => {
    const rule = { ...base!, rate_bps: bps!, lead_protection_days: days(lead)!, click_window_days: days(click)!, hold_days: hold.trim() ? days(hold) : null };
    return (await api.post<{ id: string; version: number }>(`/policies/${code}/versions`, { rule_json: rule, change_note: note.trim() }, key)).data;
  });
  const why = !base ? "Chưa có bản gốc" : bps === null ? "Tỷ lệ % hợp lệ (tối đa 2 chữ số thập phân)" : days(lead) === null || days(click) === null ? "Số ngày là số nguyên" : hold.trim() && days(hold) === null ? "Thời gian giữ là số ngày nguyên hoặc để trống" : note.trim().length < 5 ? "Ghi lý do thay đổi tối thiểu 5 ký tự" : null;
  return (
    <Modal open={open} onClose={onClose} title={`Tạo phiên bản mới ${code}`} size="md" footer={
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>Huỷ</Button>
        <Button variant="primary" loading={create.pending} disabledReason={why} onClick={async () => { const r = await create.run(); if (r) { toast.push({ tone: "success", title: `Đã tạo nháp ${code} v${r.version}`, detail: "Mô phỏng rồi gửi duyệt; chưa áp dụng cho đơn nào." }); onCreated(r.id); onClose(); } }}>Lưu nháp</Button>
      </div>
    }>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Tỷ lệ (%)" htmlFor="nv-rate" hint={bps !== null ? `${bps} bps` : "Ví dụ 12 hoặc 12,5"} error={fieldError(create.error, "rule_json.rate_bps")}><Input id="nv-rate" inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} /></Field>
        <Field label="Thời gian giữ (ngày)" htmlFor="nv-hold" hint="Để trống = chưa cấu hình"><Input id="nv-hold" inputMode="numeric" value={hold} onChange={(e) => setHold(e.target.value)} /></Field>
        <Field label="Bảo vệ lead (ngày)" htmlFor="nv-lead"><Input id="nv-lead" inputMode="numeric" value={lead} onChange={(e) => setLead(e.target.value)} /></Field>
        <Field label="Cửa sổ click (ngày)" htmlFor="nv-click"><Input id="nv-click" inputMode="numeric" value={click} onChange={(e) => setClick(e.target.value)} /></Field>
      </div>
      <Field label="Lý do thay đổi" htmlFor="nv-note" className="mt-4" required error={fieldError(create.error, "change_note")}><Textarea id="nv-note" rows={3} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      <div className="mt-4"><NoteBox tone="warning">Phiên bản mới chỉ áp dụng cho đơn xác nhận từ ngày hiệu lực sau khi được duyệt và phát hành. Đơn đã ghim giữ tỷ lệ cũ.</NoteBox></div>
    </Modal>
  );
}

function errorItems(err: ApiError | null): { label: string; detail?: string }[] {
  if (!err) return [];
  const conflicts = (err.details?.conflicts as { label: string; effective_from: string | null; effective_to: string | null; state: string }[] | undefined) ?? [];
  return [{ label: err.message }, ...conflicts.map((c) => ({ label: `${c.label} · ${c.state}`, detail: `từ ${c.effective_from ?? "?"}${c.effective_to ? ` đến ${c.effective_to}` : " · không thời hạn"}` }))];
}

/** Hành động theo trạng thái phiên bản đang chọn. Nút không dùng được luôn kèm lý do. */
export function VersionActions({ view, v, onChanged, onSimulate, simulating }: { view: PolicyView; v: PolicyVersionView; onChanged: (id?: string) => void; onSimulate: () => void; simulating: boolean }) {
  const toast = useToast();
  const { can, me } = useSession();
  const step = useStepUp();
  const [mode, setMode] = React.useState<null | "new" | "approve" | "reject" | "publish" | "withdraw">(null);
  const [reason, setReason] = React.useState("");
  const [from, setFrom] = React.useState("");
  const [endPrev, setEndPrev] = React.useState(false);
  React.useEffect(() => {
    if (mode === "publish") {
      setFrom(`${isoToVnLocal(new Date(Date.parse(view.now) + 86_400_000).toISOString()).slice(0, 10)}T00:00`);
      setEndPrev(false);
    }
    setReason("");
  }, [mode, view.now]);
  const submit = useAction(async (key: string) => api.post(`/policies/${v.id}/submit`, { expected_version: v.row_version }, key));
  const withdraw = useAction(async (key: string) => api.post(`/policies/${v.id}/withdraw`, { expected_version: v.row_version, reason }, key));
  const decide = useAction(async (key: string, decision: "approve" | "reject") => api.post(`/policies/${v.id}/decide`, { decision, expected_hash: v.content_hash, reason }, key), { silent: true });
  const publish = useAction(async (key: string) => api.post<{ state: string; ended_previous: string[] }>(`/policies/${v.id}/publish`, { version: v.version, content_hash: v.content_hash, effective_from: vnLocalToIso(from), end_previous: endPrev || undefined }, key), { silent: true });
  const approved = v.approval?.state === "approved";
  const isProposer = v.proposed_by && me?.id === v.proposed_by;
  const canPropose = can("policy.propose");
  const canApprove = can("policy.approve");
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button icon={<FlaskConical className="h-4 w-4" />} loading={simulating} onClick={onSimulate} disabledReason={can("order.read") ? null : "Cần quyền xem đơn để mô phỏng"}>Mô phỏng {v.label}</Button>
      <Button icon={<Plus className="h-4 w-4" />} onClick={() => setMode("new")} disabledReason={canPropose ? null : "Chỉ người có quyền đề xuất chính sách"}>Tạo phiên bản mới</Button>
      {v.state === "draft" ? <Button variant="primary" icon={<Send className="h-4 w-4" />} loading={submit.pending} disabledReason={canPropose ? null : "Chỉ người có quyền đề xuất chính sách"} onClick={async () => { if (await submit.run()) { toast.push({ tone: "success", title: `Đã gửi duyệt ${v.label}` }); onChanged(v.id); } }}>Gửi duyệt</Button> : null}
      {v.state === "review" && !approved ? (
        <>
          <Button variant="primary" icon={<ShieldCheck className="h-4 w-4" />} onClick={() => step.ensure(() => setMode("approve"))} disabledReason={!canApprove ? "Chủ doanh nghiệp duyệt riêng; người đề xuất không tự duyệt" : isProposer ? "Người đề xuất không tự duyệt" : null}>Duyệt</Button>
          <Button variant="danger" onClick={() => step.ensure(() => setMode("reject"))} disabledReason={!canApprove ? "Chỉ người duyệt chính sách" : isProposer ? "Người đề xuất không tự quyết định" : null}>Từ chối</Button>
          <Button icon={<Undo2 className="h-4 w-4" />} onClick={() => setMode("withdraw")} disabledReason={canPropose ? null : "Chỉ người có quyền đề xuất"}>Rút về nháp</Button>
        </>
      ) : null}
      {v.state === "review" && approved ? <Button variant="primary" icon={<Upload className="h-4 w-4" />} onClick={() => step.ensure(() => setMode("publish"))} disabledReason={canApprove ? null : "Chỉ chủ doanh nghiệp phát hành bản đã duyệt"}>Phát hành</Button> : null}
      {step.dialog}

      <NewVersionDialog open={mode === "new"} onClose={() => setMode(null)} code={view.code} base={v.rule_json} onCreated={(id) => onChanged(id)} />

      <Modal open={mode === "approve" || mode === "reject"} onClose={() => setMode(null)} title={mode === "approve" ? `Duyệt ${v.label}` : `Từ chối ${v.label}`} size="md" footer={
        <div className="flex justify-end gap-2">
          <Button onClick={() => setMode(null)}>Huỷ</Button>
          <Button variant={mode === "approve" ? "primary" : "danger"} loading={decide.pending} disabledReason={reason.trim().length < 5 ? "Ghi lý do tối thiểu 5 ký tự" : null} onClick={async () => { const r = await decide.run(mode === "approve" ? "approve" : "reject"); if (r) { toast.push({ tone: "success", title: mode === "approve" ? `Đã duyệt ${v.label}` : `Đã từ chối ${v.label}` }); setMode(null); onChanged(v.id); } }}>{mode === "approve" ? "Duyệt đúng nội dung này" : "Từ chối"}</Button>
        </div>
      }>
        <KVRows items={[{ label: "Phiên bản", value: v.label }, { label: "Tỷ lệ", value: `${bpsLabel(v.rule_json.rate_bps)} · ${v.rule_json.rate_bps} bps` }, { label: "Người đề xuất", value: v.proposed_by_member?.display_name ?? "Chưa rõ" }, { label: "Hash nội dung", value: <HashText hash={v.content_hash} /> }]} />
        <Field label="Lý do" htmlFor="dc-reason" className="mt-4" required><Textarea id="dc-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        {decide.error ? <div className="mt-3"><MissingList title="Chưa ghi được quyết định" items={errorItems(decide.error)} /></div> : null}
      </Modal>

      <Modal open={mode === "withdraw"} onClose={() => setMode(null)} title={`Rút ${v.label} về nháp`} size="sm" footer={
        <div className="flex justify-end gap-2">
          <Button onClick={() => setMode(null)}>Huỷ</Button>
          <Button variant="primary" loading={withdraw.pending} disabledReason={reason.trim().length < 5 ? "Ghi lý do tối thiểu 5 ký tự" : null} onClick={async () => { if (await withdraw.run()) { toast.push({ tone: "success", title: "Đã rút về nháp" }); setMode(null); onChanged(v.id); } }}>Rút về nháp</Button>
        </div>
      }>
        <Field label="Lý do" htmlFor="wd-reason" required><Textarea id="wd-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </Modal>

      <Modal open={mode === "publish"} onClose={() => setMode(null)} title={`Phát hành ${v.label}`} size="md" footer={
        <div className="flex justify-end gap-2">
          <Button onClick={() => setMode(null)}>Huỷ</Button>
          <Button variant="primary" loading={publish.pending} disabledReason={!vnLocalToIso(from) ? "Chọn ngày giờ hiệu lực" : null} onClick={async () => { const r = await publish.run(); if (r) { toast.push({ tone: "success", title: `Đã lên lịch ${v.label}`, detail: r.data.ended_previous.length ? `Kết thúc ${r.data.ended_previous.join(", ")} tại ngày hiệu lực mới` : undefined }); setMode(null); onChanged(v.id); } }}>Phát hành</Button>
        </div>
      }>
        <KVRows items={[{ label: "Phiên bản", value: v.label }, { label: "Tỷ lệ", value: `${bpsLabel(v.rule_json.rate_bps)} · ${v.rule_json.rate_bps} bps` }, { label: "Người duyệt", value: v.approval?.decided_by?.display_name ?? "Chưa rõ" }, { label: "Hash nội dung", value: <HashText hash={v.content_hash} /> }]} />
        <Field label="Hiệu lực từ (giờ Việt Nam)" htmlFor="pb-from" className="mt-4" required error={fieldError(publish.error, "effective_from")}><Input id="pb-from" type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <div className="mt-3"><Checkbox label="Kết thúc phiên bản đang hiệu lực tại thời điểm này" description="Chỉ dùng khi muốn thay thế; hai bản không được chồng hiệu lực cùng phạm vi." checked={endPrev} onChange={setEndPrev} /></div>
        {publish.error ? <div className="mt-3"><MissingList title={publish.error.code === "POLICY_OVERLAP" ? "Chồng hiệu lực cùng phạm vi" : "Chưa phát hành được"} items={errorItems(publish.error)} /></div> : null}
        <div className="mt-4"><NoteBox tone="warning">Chỉ áp dụng cho đơn xác nhận từ ngày hiệu lực. Không phát hành hồi tố; đơn đã ghim giữ tỷ lệ cũ.</NoteBox></div>
      </Modal>
    </div>
  );
}

export function VersionTabs({ versions, value, onChange }: { versions: PolicyVersionView[]; value: string; onChange: (id: string) => void }) {
  return (
    <>
      <div className="hidden md:block"><Tabs tabs={versions.map((v) => ({ key: v.id, label: `v${v.version}`, badge: <Badge label={v.effective_now ? "Đang hiệu lực" : v.state_label} tone={v.effective_now ? "success" : POLICY_TONE[v.state]} /> }))} value={value} onChange={onChange} /></div>
      <div className="md:hidden">
        <Select aria-label="Chọn phiên bản" value={value} onChange={(e) => onChange(e.target.value)} className="h-11">
          {versions.map((v) => <option key={v.id} value={v.id}>v{v.version} · {v.effective_now ? "Đang hiệu lực" : v.state_label}</option>)}
        </Select>
      </div>
    </>
  );
}

export function ApprovalInfo({ v, policy }: { v: PolicyVersionView; policy: PolicyView["approval_policy"] }) {
  return (
    <div className="space-y-2 text-sm">
      <p><span className="text-muted">Đề xuất: </span><b className="text-navy">{v.proposed_by_member?.display_name ?? "Chưa rõ"}</b>{v.change_note ? <span className="text-muted"> · {v.change_note}</span> : null}</p>
      {v.approval ? (
        <p><span className="text-muted">Phê duyệt {v.approval.code}: </span><Badge label={v.approval.state === "approved" ? "Đã duyệt" : v.approval.state === "pending" ? "Chờ duyệt" : v.approval.state === "rejected" ? "Từ chối" : v.approval.state === "withdrawn" ? "Đã rút" : "Hết hiệu lực"} tone={v.approval.state === "approved" ? "success" : v.approval.state === "pending" ? "pending" : "neutral"} />{v.approval.decided_by ? <span className="text-muted"> · {v.approval.decided_by.display_name} · <TimeText iso={v.approval.decided_at} /></span> : null}</p>
      ) : <p className="text-muted">Chưa gửi duyệt</p>}
      {policy ? <p className="text-muted">Quy định duyệt: {policy.description}</p> : <Notice tone="warning">Chưa cấu hình người duyệt chính sách.</Notice>}
    </div>
  );
}
