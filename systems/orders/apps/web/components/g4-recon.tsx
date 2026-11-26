"use client";
/**
 * G4 · thành phần Đối soát (M21): bảng payout hai lớp, lớp giao dịch khách ↔ khoản thu, phiên đối soát (lập, xem dòng,
 * quyết định dòng ứng viên, gửi duyệt, duyệt khớp, chốt kỳ, mở lại/điều chỉnh kỳ).
 */
import * as React from "react";
import Link from "next/link";
import { Lock, RotateCcw, Send } from "lucide-react";
import { Button, Drawer, Field, Input, Modal, Notice, Select, Textarea, useToast } from "@taki/design-system";
import { DatasetBadge, Money, NoteBox, RiskConfirm, TimeText } from "@/components/common";
import { ApiError, api, newIdempotencyKey, useApi } from "@/lib/api";
import { dmy, money } from "@/lib/format";
import { CardLine, Chip, DecisionButtons, ErrorBox, Rows, type ApprovalLite } from "./g4-ui";

export interface PayoutView {
  id: string; code: string; provider: string; legal_entity_id: string; dataset: string; payout_date: string; status: string;
  gross: string; fees: string; refunds: string; adjustments: string; net: string; bank_received: string | null; difference: string | null;
  rows: { key: string; label: string; amount: string | null; ref: string }[];
  customer_transactions: { external_id: string; amount: string; receipt: { id: string; code: string } | null }[];
  orders_allocated: { order_id: string; order_code: string; amount: string }[];
  note: string;
}

export interface LineView { layer: string; label: string; amount: string; status: string; status_label: string; status_tone: string; match_rule: string | null; note: string | null; dataset: string; legal_entity_id: string; receipt_id: string | null; provider_transaction_id: string | null; detail?: Record<string, any> }

export interface BatchView {
  id: string; code: string; kind: string; kind_label: string; legal_entity_id: string; dataset: string; period_from: string; period_to: string;
  opening_total: string; closing_total: string; matched_total: string; unmatched_total: string; fee_total: string; difference: string;
  status: string; status_label: string; status_tone: string; version: number; created_by: { display_name: string } | null; approved_by: { id: string; display_name: string } | null;
  created_at: string; closed_at: string | null; snapshot: any; line_counts: Record<string, number>;
  approval: (ApprovalLite & { object_version: number }) | null;
  actions: Record<"submit" | "decide" | "close" | "reopen", { allowed: boolean; reason: string | null }>;
  lines?: { id: string; layer: string; label: string; amount: string; status: string; status_label: string; status_tone: string; match_rule: string | null; note: string | null }[];
  adjusts?: { id: string; code: string } | null;
}

export const RULE_LABEL: Record<string, string> = { external_transaction_id: "Mã giao dịch nguồn", reference: "Tham chiếu đã kiểm soát", fingerprint: "Dấu vân tay sao kê", payout_reference: "Tham chiếu payout", manual_review: "Người kiểm tra xác nhận", near_amount_date: "Gần giống số tiền/ngày", same_amount: "Cùng số tiền", name_hint: "Gần giống tên" };

/** Bảng payout hai lớp (GATE-001): Hạng mục · Số tiền · Mã nguồn + đơn nhận đủ số khách trả. */
export function PayoutTable({ p }: { p: PayoutView }) {
  return (
    <>
      <Rows
        caption={`Đối soát payout ${p.code}`}
        head={["Hạng mục", "Số tiền", "Mã nguồn"]}
        rows={p.rows.map((r) => ({
          key: r.key,
          cells: [r.label, <Money key="m" value={r.amount} />, r.ref],
          card: (
            <>
              <p className="font-bold text-navy">{r.label}</p>
              <CardLine label="Số tiền" strong><Money value={r.amount} /></CardLine>
              <CardLine label="Mã nguồn">{r.ref}</CardLine>
            </>
          )
        }))}
      />
      {p.orders_allocated.length ? (
        <p className="mt-3 text-[15px] text-navy">
          Đơn nhận đủ số khách trả: {p.orders_allocated.map((o) => <span key={o.order_id} className="font-semibold"><Link href={`/orders/${o.order_id}`} className="text-primary hover:underline">{o.order_code}</Link> · {money(o.amount)}</span>)} (phí cổng không làm khách nợ thêm).
        </p>
      ) : null}
    </>
  );
}

/** Lớp 1: giao dịch khách trả ↔ khoản thu. Nội dung chuyển khoản là dữ liệu không tin cậy: hiển thị văn bản thuần. */
export function CustomerLayer({ lines }: { lines: LineView[] }) {
  return (
    <Rows
      caption="Giao dịch khách trả và khoản thu"
      head={["Giao dịch ↔ khoản thu", "Số tiền", "Quy tắc khớp", "Kết quả"]}
      align={["left", "right", "left", "left"]}
      rows={lines.map((l, i) => ({
        key: `${l.label}-${i}`,
        cells: [
          <span key="l" className="block min-w-0"><span className="block">{l.label}</span>{l.detail?.description ? <span className="block text-xs font-normal text-muted">Nội dung: {String(l.detail.description)}</span> : null}{l.dataset === "SCENARIO" ? <span className="mt-1 inline-block"><DatasetBadge dataset="SCENARIO" /></span> : null}</span>,
          <Money key="m" value={l.amount} />,
          l.match_rule ? RULE_LABEL[l.match_rule] ?? l.match_rule : "Chưa có",
          <span key="s" className="block"><Chip tone={l.status_tone}>{l.status_label}</Chip>{l.note ? <span className="mt-1 block text-xs text-muted">{l.note}</span> : null}</span>
        ],
        card: (
          <>
            <p className="font-bold text-navy">{l.label}</p>
            <CardLine label="Số tiền" strong><Money value={l.amount} /></CardLine>
            <CardLine label="Quy tắc">{l.match_rule ? RULE_LABEL[l.match_rule] ?? l.match_rule : "Chưa có"}</CardLine>
            <div className="mt-2"><Chip tone={l.status_tone}>{l.status_label}</Chip></div>
            {l.note ? <p className="mt-1 text-sm text-muted">{l.note}</p> : null}
          </>
        )
      }))}
    />
  );
}

export function CreateBatchModal({ open, onClose, onCreated, legalEntities, datasetsByLe, today }: { open: boolean; onClose: () => void; onCreated: (id: string) => void; legalEntities: { id: string; short_name: string }[]; datasetsByLe: { legal_entity_id: string; dataset: string }[]; today: string }) {
  const toast = useToast();
  const [kind, setKind] = React.useState("customer_receipts");
  const [le, setLe] = React.useState(legalEntities.find((l) => l.id === "le_taki")?.id ?? legalEntities[0]?.id ?? "");
  const options = datasetsByLe.filter((d) => d.legal_entity_id === le).map((d) => d.dataset);
  const [dataset, setDataset] = React.useState(options[0] ?? "DEMO-A");
  const [from, setFrom] = React.useState(`${today.slice(0, 7)}-01`);
  const [to, setTo] = React.useState(today);
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<ApiError | null>(null);
  React.useEffect(() => {
    const opts = datasetsByLe.filter((d) => d.legal_entity_id === le).map((d) => d.dataset);
    if (opts.length && !opts.includes(dataset)) setDataset(opts[0]);
  }, [le]); // eslint-disable-line react-hooks/exhaustive-deps
  const submit = async () => {
    setPending(true);
    setError(null);
    try {
      const r = await api.post<BatchView>("/reconciliation/batches", { kind, legal_entity_id: le, dataset, period_from: from, period_to: to }, newIdempotencyKey("rec"));
      toast.push({ tone: "success", title: `Đã lập ${r.data.code}`, detail: `Khớp ${money(r.data.matched_total)} · chưa khớp ${money(r.data.unmatched_total)}` });
      onCreated(r.data.id);
      onClose();
    } catch (e) {
      setError(e as ApiError);
    } finally {
      setPending(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title="Lập phiên đối soát" size="md" footer={<div className="flex justify-end gap-2"><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={pending} onClick={submit}>Tự khớp và lập phiên</Button></div>}>
      <div className="space-y-4">
        <Field label="Loại đối soát" htmlFor="rb-kind">
          <Select id="rb-kind" value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="customer_receipts">Lớp 1 · Giao dịch khách trả ↔ khoản thu</option>
            <option value="gateway_payout">Lớp 2 · Cổng thu ↔ tiền ngân hàng nhận</option>
            <option value="bank_statement">Sao kê ngân hàng (cả hai lớp)</option>
          </Select>
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Pháp nhân" htmlFor="rb-le">
            <Select id="rb-le" value={le} onChange={(e) => setLe(e.target.value)}>{legalEntities.map((l) => <option key={l.id} value={l.id}>{l.short_name}</option>)}</Select>
          </Field>
          <Field label="Phạm vi dữ liệu" htmlFor="rb-ds" hint="Không trộn dữ liệu mô phỏng với dữ liệu thật">
            <Select id="rb-ds" value={dataset} onChange={(e) => setDataset(e.target.value)}>{(options.length ? options : ["DEMO-A", "SCENARIO", "LIVE"]).map((d) => <option key={d} value={d}>{d === "SCENARIO" ? "Tình huống riêng" : d === "LIVE" ? "Dữ liệu thật" : d}</option>)}</Select>
          </Field>
          <Field label="Từ ngày" htmlFor="rb-from"><Input id="rb-from" type="date" value={from} max={today} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label="Đến ngày" htmlFor="rb-to"><Input id="rb-to" type="date" value={to} max={today} onChange={(e) => setTo(e.target.value)} /></Field>
        </div>
        <NoteBox>Tự khớp ưu tiên mã giao dịch nguồn, tham chiếu đã kiểm soát, tài khoản, tiền tệ, số tiền. Gần giống tên hoặc thời điểm chỉ tạo dòng ứng viên để người kiểm tra, không tự gán.</NoteBox>
        <ErrorBox error={error} />
      </div>
    </Modal>
  );
}

/** Ngăn chi tiết phiên đối soát: số tổng, dòng khớp, quyết định ứng viên, gửi duyệt, duyệt khớp, chốt kỳ, mở lại. */
export function BatchDrawer({ id, onClose, onChanged, offlineReason }: { id: string | null; onClose: () => void; onChanged: () => void; offlineReason: string | null }) {
  const toast = useToast();
  const state = useApi<BatchView>(id ? `/reconciliation/batches/${id}` : null);
  const b = state.data;
  const [risk, setRisk] = React.useState<"submit" | "close" | "reopen" | null>(null);
  const [review, setReview] = React.useState<{ id: string; label: string; decision: "confirm_match" | "reject" } | null>(null);
  const [reason, setReason] = React.useState("");
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<ApiError | null>(null);
  const reload = () => {
    state.reload();
    onChanged();
  };
  const call = async (path: string, payload: Record<string, unknown>, done: string) => {
    setPending(true);
    setError(null);
    try {
      const r = await api.post<BatchView>(path, payload, newIdempotencyKey("rec"));
      toast.push({ tone: "success", title: done });
      setRisk(null);
      setReview(null);
      if (r.data.adjusts && r.data.id !== id) toast.push({ tone: "info", title: `Đã mở phiên điều chỉnh kỳ ${r.data.code}`, detail: `Phiên ${r.data.adjusts.code} giữ nguyên snapshot đã chốt` });
      reload();
    } catch (e) {
      setError(e as ApiError);
    } finally {
      setPending(false);
    }
  };
  const totals = b
    ? [
        { label: "Đầu kỳ", value: <Money value={b.opening_total} /> },
        { label: "Cuối kỳ", value: <Money value={b.closing_total} /> },
        { label: "Khớp", value: <Money value={b.matched_total} /> },
        { label: "Chưa khớp", value: <Money value={b.unmatched_total} /> },
        { label: "Phí", value: <Money value={b.fee_total} /> },
        { label: "Chênh lệch", value: <Money value={b.difference} /> }
      ]
    : [];
  return (
    <Drawer open={Boolean(id)} onClose={onClose} title={b ? `${b.code} · ${b.kind_label}` : "Phiên đối soát"} width={720}>
      {!b ? (
        state.error ? <ErrorBox error={state.error} /> : <p className="text-muted">Đang tải phiên đối soát…</p>
      ) : (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-2">
            <Chip tone={b.status_tone}>{b.status_label}</Chip>
            <DatasetBadge dataset={b.dataset} />
            <span className="text-sm text-muted">Kỳ {dmy(b.period_from)} → {dmy(b.period_to)} · Người lập {b.created_by?.display_name ?? "?"}{b.approved_by ? ` · Người duyệt ${b.approved_by.display_name}` : ""}</span>
          </div>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {totals.map((t) => (
              <div key={t.label} className="rounded-lg border border-border bg-subtle px-3 py-2">
                <dt className="text-xs text-muted">{t.label}</dt>
                <dd className="font-bold text-navy">{t.value}</dd>
              </div>
            ))}
          </dl>
          {b.snapshot?.adjusts ? <Notice tone="info" title="Phiên điều chỉnh kỳ">Điều chỉnh cho phiên đã chốt {b.snapshot.adjusts.code}: {b.snapshot.reason}</Notice> : null}
          {b.status === "closed" ? <Notice tone="info" title="Đã chốt kỳ">Snapshot {b.snapshot?.lines?.length ?? 0} dòng lưu lúc <TimeText iso={b.closed_at} />. Sửa sau chốt bằng phiên điều chỉnh kỳ có lý do, không thay lịch sử.</Notice> : null}
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" icon={<Send className="h-4 w-4" />} disabledReason={offlineReason ?? (b.actions.submit.allowed ? null : b.actions.submit.reason)} onClick={() => setRisk("submit")}>Gửi duyệt khớp</Button>
            <Button icon={<Lock className="h-4 w-4" />} disabledReason={offlineReason ?? (b.actions.close.allowed ? null : b.actions.close.reason)} onClick={() => setRisk("close")}>Chốt kỳ</Button>
            <Button icon={<RotateCcw className="h-4 w-4" />} disabledReason={offlineReason ?? (b.actions.reopen.allowed ? null : b.actions.reopen.reason)} onClick={() => { setReason(""); setRisk("reopen"); }}>{b.status === "closed" ? "Mở điều chỉnh kỳ" : "Mở lại"}</Button>
          </div>
          {b.approval && b.approval.state === "pending" ? (
            <section className="rounded-lg border border-primary/30 bg-primary-soft p-4">
              <p className="mb-2 text-[15px] font-semibold text-navy">Yêu cầu {b.approval.code} chờ duyệt khớp</p>
              <DecisionButtons approval={b.approval} offlineReason={offlineReason} approveLabel="Duyệt khớp giao dịch" items={[{ label: "Phiên", value: `${b.code} · ${b.kind_label}` }, { label: "Kỳ", value: `${dmy(b.period_from)} → ${dmy(b.period_to)}` }, { label: "Khớp", value: money(b.matched_total) }, { label: "Chưa khớp", value: money(b.unmatched_total) }, { label: "Phí", value: money(b.fee_total) }, { label: "Chênh lệch", value: money(b.difference) }]} note={<NoteBox>Người duyệt phải khác người lập phiên. Duyệt khớp không xác nhận hay phân bổ tiền mới.</NoteBox>} onDone={reload} />
            </section>
          ) : null}
          <ErrorBox error={error} onReload={reload} />
          <section>
            <h3 className="mb-2 font-bold text-navy">Dòng đối soát</h3>
            <Rows
              caption={`Dòng của ${b.code}`}
              head={["Dòng", "Số tiền", "Kết quả", ""]}
              align={["left", "right", "left", "left"]}
              rows={(b.lines ?? []).map((l) => ({
                key: l.id,
                cells: [
                  <span key="l">{l.label}<span className="block text-xs font-normal text-muted">{l.layer === "customer" ? "Lớp khách trả" : "Lớp payout"}{l.match_rule ? ` · ${RULE_LABEL[l.match_rule] ?? l.match_rule}` : ""}</span></span>,
                  <Money key="m" value={l.amount} />,
                  <span key="s"><Chip tone={l.status_tone}>{l.status_label}</Chip>{l.note ? <span className="mt-1 block text-xs text-muted">{l.note}</span> : null}</span>,
                  l.status === "candidate" ? (
                    <span key="a" className="flex flex-wrap gap-1">
                      <Button size="sm" disabledReason={offlineReason} onClick={() => { setReason(""); setReview({ id: l.id, label: l.label, decision: "confirm_match" }); }}>Xác nhận khớp</Button>
                      <Button size="sm" variant="ghost" disabledReason={offlineReason} onClick={() => { setReason(""); setReview({ id: l.id, label: l.label, decision: "reject" }); }}>Loại</Button>
                    </span>
                  ) : null
                ],
                card: (
                  <>
                    <p className="font-bold text-navy">{l.label}</p>
                    <CardLine label="Số tiền" strong><Money value={l.amount} /></CardLine>
                    <div className="mt-2"><Chip tone={l.status_tone}>{l.status_label}</Chip></div>
                    {l.note ? <p className="mt-1 text-sm text-muted">{l.note}</p> : null}
                    {l.status === "candidate" ? (
                      <div className="mt-3 flex flex-wrap gap-2">
                        <Button size="md" disabledReason={offlineReason} onClick={() => { setReason(""); setReview({ id: l.id, label: l.label, decision: "confirm_match" }); }}>Xác nhận khớp</Button>
                        <Button size="md" variant="ghost" disabledReason={offlineReason} onClick={() => { setReason(""); setReview({ id: l.id, label: l.label, decision: "reject" }); }}>Loại</Button>
                      </div>
                    ) : null}
                  </>
                )
              }))}
            />
          </section>
        </div>
      )}
      {b ? (
        <>
          <RiskConfirm open={risk === "submit"} onClose={() => setRisk(null)} title={`Gửi duyệt khớp ${b.code}`} loading={pending} confirmLabel="Gửi duyệt" items={[{ label: "Khớp", value: money(b.matched_total) }, { label: "Chưa khớp", value: money(b.unmatched_total) }, { label: "Chênh lệch", value: money(b.difference) }]} onConfirm={() => call(`/reconciliation/batches/${b.id}/submit`, { expected_version: b.version }, `Đã gửi duyệt ${b.code}`)} />
          <RiskConfirm open={risk === "close"} onClose={() => setRisk(null)} title={`Chốt kỳ ${b.code}`} loading={pending} confirmLabel="Chốt kỳ" note={<NoteBox>Sau khi chốt, số liệu lưu snapshot. Muốn sửa phải mở phiên điều chỉnh kỳ có lý do.</NoteBox>} items={[{ label: "Kỳ", value: `${dmy(b.period_from)} → ${dmy(b.period_to)}` }, { label: "Cuối kỳ", value: money(b.closing_total) }, { label: "Chênh lệch", value: money(b.difference) }]} onConfirm={() => call(`/reconciliation/batches/${b.id}/close`, { expected_version: b.version }, `Đã chốt kỳ ${b.code}`)} />
          <RiskConfirm open={risk === "reopen"} onClose={() => setRisk(null)} title={b.status === "closed" ? `Mở điều chỉnh kỳ cho ${b.code}` : `Mở lại ${b.code}`} loading={pending} requireReason tone="danger" confirmLabel={b.status === "closed" ? "Mở điều chỉnh kỳ" : "Mở lại"} items={[{ label: "Phiên", value: b.code }, { label: "Trạng thái", value: b.status_label }]} note={<NoteBox tone="warning">{b.status === "closed" ? "Phiên đã chốt giữ nguyên snapshot; hệ thống lập phiên điều chỉnh mới cùng kỳ." : "Phiên trở về trạng thái mở lại và phải duyệt lại."}</NoteBox>} onConfirm={(r) => call(`/reconciliation/batches/${b.id}/reopen`, { expected_version: b.version, reason: r }, b.status === "closed" ? "Đã mở phiên điều chỉnh kỳ" : `Đã mở lại ${b.code}`)} />
          <Modal open={review !== null} onClose={() => setReview(null)} title={review?.decision === "confirm_match" ? "Xác nhận dòng ứng viên khớp" : "Loại dòng ứng viên"} size="md" footer={<div className="flex justify-end gap-2"><Button onClick={() => setReview(null)}>Huỷ</Button><Button variant={review?.decision === "reject" ? "danger" : "primary"} loading={pending} disabledReason={reason.trim().length < 5 ? "Ghi căn cứ kiểm tra tối thiểu 5 ký tự" : null} onClick={() => review && call(`/reconciliation/batches/${b.id}/lines/${review.id}/review`, { decision: review.decision, reason: reason.trim(), expected_version: b.version }, "Đã ghi quyết định dòng ứng viên")}>{review?.decision === "reject" ? "Loại" : "Xác nhận"}</Button></div>}>
            <p className="text-[15px] text-navy">{review?.label}</p>
            <p className="mt-2 text-sm text-muted">Gần giống tên hoặc thời điểm không phải bằng chứng. Ghi căn cứ đã kiểm tra (sao kê, tra soát ngân hàng). Quyết định này không tự phân bổ tiền.</p>
            <Field label="Căn cứ kiểm tra" htmlFor="rv-reason" className="mt-3" required><Textarea id="rv-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          </Modal>
        </>
      ) : null}
    </Drawer>
  );
}

/** Ngăn "Duyệt khớp giao dịch": các phiên cần hành động của người dùng (chờ duyệt / mở chờ gửi). */
export function ActionableBatches({ batches, onOpen }: { batches: BatchView[]; onOpen: (id: string) => void }) {
  const items = batches.filter((b) => b.actions.decide.allowed || b.actions.submit.allowed);
  if (!items.length) return <p className="text-[15px] text-muted">Không có phiên đối soát chờ bạn duyệt hoặc gửi duyệt.</p>;
  return (
    <ul className="space-y-2">
      {items.map((b) => (
        <li key={b.id}>
          <button type="button" onClick={() => onOpen(b.id)} className="flex min-h-[56px] w-full flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface px-4 py-3 text-left hover:border-primary">
            <span className="min-w-0">
              <span className="block font-bold text-navy">{b.code} · {b.kind_label}</span>
              <span className="block text-sm text-muted">Khớp {money(b.matched_total)} · chưa khớp {money(b.unmatched_total)} · chênh lệch {money(b.difference)}</span>
            </span>
            <Chip tone={b.status_tone}>{b.actions.decide.allowed ? "Chờ bạn duyệt" : "Chờ gửi duyệt"}</Chip>
          </button>
        </li>
      ))}
    </ul>
  );
}
