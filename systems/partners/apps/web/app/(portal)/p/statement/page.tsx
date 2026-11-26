"use client";
/**
 * M38 · Xác nhận bảng kê (cổng đối tác, 390px): thẻ "ST-001 · Kỳ 11/2026" (nhãn trạng thái, Earn ròng, Giữ, Đã chi, Khả dụng),
 * ghi chú phiên bản, "Xem bảng kê" mở từng khoản. Xác nhận/khiếu nại chỉ khi bảng kê đã phát hành, cần online và gắn đúng hash
 * (lệch → tải lại bản mới); không xếp hàng gửi khi ngoại tuyến.
 */
import * as React from "react";
import { Button, Checkbox, ErrorState, Field, Input, LoadingBlock, Modal, Select, useToast } from "@taki/design-system";
import { PortalCard, PortalHeader, PortalPrimary } from "@/components/portal-shell";
import { HashText, Money, NoteBox, TimeText, VersionConflict } from "@/components/common";
import { BlockTag, periodLabel, STATEMENT_TAG, STATEMENT_TONE, type StatementDetail, type StatementTotals } from "@/components/g4-ui";
import { api, useAction, useApi, type ApiError } from "@/lib/api";
import { useOnline, useRealtime } from "@/lib/realtime";

interface ListItem { id: string; code: string; period_code: string; revision: number; state: string; content_hash: string; totals: StatementTotals; closing: Record<string, string> | null; can_respond: boolean }
interface ListData { items: ListItem[]; current_id: string | null }

function Row({ label, children }: { label: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex min-h-12 items-center justify-between gap-3 border-b border-border py-3 text-[16px] last:border-b-0">
      <span className="text-muted">{label}</span>
      <span className="font-bold text-navy">{children}</span>
    </div>
  );
}

function RespondDialog({ open, onClose, s, decision, onDone }: { open: boolean; onClose: () => void; s: StatementDetail; decision: "accept" | "dispute"; onDone: () => void }) {
  const toast = useToast();
  const online = useOnline();
  const [orders, setOrders] = React.useState<string[]>([]);
  const [ref, setRef] = React.useState("");
  React.useEffect(() => {
    if (open) {
      setOrders([]);
      setRef("");
    }
  }, [open]);
  const act = useAction(async (key: string) => {
    const evidence = decision === "dispute" ? [...orders, ...(ref.trim() ? [ref.trim().slice(0, 120)] : [])] : [];
    await api.post(`/portal/statements/${s.id}/responses`, { decision, expected_hash: s.content_hash, evidence_refs: evidence }, key);
    toast.push({ tone: "success", title: decision === "accept" ? `Đã xác nhận ${s.code}` : `Đã gửi khiếu nại ${s.code}` });
    onDone();
    onClose();
  }, { silent: true });
  const err = act.error as ApiError | null;
  const why = !online ? "Cần có mạng để gửi quyết định; không xếp hàng gửi sau" : decision === "dispute" && !orders.length && !ref.trim() ? "Chọn dòng hoặc nêu bằng chứng" : null;
  return (
    <Modal open={open} onClose={onClose} title={decision === "accept" ? "Xác nhận bảng kê" : "Khiếu nại bảng kê"} size="sm" footer={<div className="flex justify-end gap-2"><Button onClick={onClose} className="h-12">Huỷ</Button><Button variant={decision === "accept" ? "primary" : "warning"} loading={act.pending} disabledReason={why} onClick={() => act.run()} className="h-12">{decision === "accept" ? "Xác nhận" : "Gửi khiếu nại"}</Button></div>}>
      <div className="space-y-3 text-[15px]">
        <div className="rounded-lg border border-border">
          <Row label="Bảng kê">{s.code}</Row>
          <Row label="Phiên bản">Revision {s.revision}</Row>
          <Row label="Earn ròng"><Money minor={s.totals.net} /></Row>
        </div>
        <p className="text-muted">Mã phiên bản: <HashText hash={s.content_hash} /></p>
        {decision === "dispute" ? (
          <>
            <fieldset className="space-y-2">
              <legend className="mb-1 font-semibold text-navy">Dòng cần xem lại</legend>
              {s.by_order.filter((o) => o.order_id).map((o) => (
                <Checkbox key={o.line_id ?? o.order_id!} label={`${o.order_id} · ${o.customer_code ?? ""}`} checked={orders.includes(o.order_id!)} onChange={(v) => setOrders((x) => (v ? [...x, o.order_id!] : x.filter((y) => y !== o.order_id)))} />
              ))}
            </fieldset>
            <Field label="Bằng chứng (mã chứng từ, đường dẫn)" htmlFor="g4-evidence" hint="Tối đa 120 ký tự; chi tiết và tệp gửi qua mục Hỗ trợ">
              <Input id="g4-evidence" value={ref} onChange={(e) => setRef(e.target.value)} maxLength={120} className="h-12 text-base" />
            </Field>
          </>
        ) : (
          <p className="text-navy">Bạn xác nhận số liệu của đúng phiên bản này. Quyết định cần có mạng; khi bảng kê đổi, bạn cần xem lại bản mới.</p>
        )}
        {err?.status === 409 ? <VersionConflict onReload={() => { act.setError(null); onDone(); onClose(); }} message={err.message} /> : err ? <NoteBox tone="warning">{err.message}</NoteBox> : null}
      </div>
    </Modal>
  );
}

function Detail({ id, onChanged }: { id: string; onChanged: () => void }) {
  const s = useApi<StatementDetail>(`/portal/statements/${encodeURIComponent(id)}`);
  const online = useOnline();
  const [show, setShow] = React.useState(false);
  const [decision, setDecision] = React.useState<"accept" | "dispute" | null>(null);
  useRealtime(["statement.updated"], () => s.reload());
  if (s.error) return <ErrorState message={s.error.message} code={s.error.code} requestId={s.error.requestId} onRetry={s.reload} />;
  if (!s.data) return <PortalCard><LoadingBlock rows={5} /></PortalCard>;
  const d = s.data;
  const c = d.closing;
  const respondReason = !online ? "Cần có mạng để gửi quyết định; không xếp hàng gửi sau" : d.actions.respond.reason;
  return (
    <>
      <PortalCard>
        <h2 className="text-[22px] font-extrabold text-navy">{d.code} · Kỳ {periodLabel(d.period_code)}</h2>
        <div className="mt-4"><BlockTag tone={STATEMENT_TONE[d.state] ?? "neutral"}>{STATEMENT_TAG[d.state] ?? d.state}</BlockTag></div>
        <div className="mt-4">
          <Row label="Earn ròng"><Money minor={d.totals.net} /></Row>
          <Row label="Giữ">{c ? <Money minor={c.holding} /> : "Xem bảng gốc"}</Row>
          <Row label="Đã chi">{c ? <Money minor={c.paid} /> : "Xem bảng gốc"}</Row>
          <Row label="Khả dụng">{c ? <Money minor={c.available} /> : "Xem bảng gốc"}</Row>
          {c && c.reserved !== "0" ? <Row label="Reserved"><Money minor={c.reserved} /></Row> : null}
          {c && c.recoverable !== "0" ? <Row label="Phải thu hồi"><Money minor={c.recoverable} /></Row> : null}
        </div>
      </PortalCard>
      <div className="mt-5">
        <NoteBox>
          <span className="text-[16px]">
            {d.state === "draft" ? "Bảng kê chưa phát hành để xác nhận. Khi phát hành, quyết định gắn đúng phiên bản." : d.state === "issued" ? `Phiên bản ${d.revision} đã phát hành. Xác nhận hoặc khiếu nại cần có mạng và gắn đúng phiên bản này.` : d.state === "superseded" ? `Bản này đã được thay bằng ${d.superseded_by?.code ?? "bản mới"}.` : `Bạn đã ${d.response === "dispute" ? "khiếu nại" : "xác nhận"} phiên bản ${d.revision}.`}
          </span>
        </NoteBox>
      </div>
      {d.state === "issued" ? (
        <div className="mt-5 grid grid-cols-2 gap-3">
          <Button variant="primary" size="lg" onClick={() => setDecision("accept")} disabledReason={respondReason} className="h-14 w-full text-[16px]">Xác nhận</Button>
          <Button size="lg" onClick={() => setDecision("dispute")} disabledReason={respondReason} className="h-14 w-full text-[16px]">Khiếu nại</Button>
        </div>
      ) : null}
      <PortalPrimary onClick={() => setShow((v) => !v)} aria-expanded={show}>{show ? "Ẩn bảng kê" : "Xem bảng kê"}</PortalPrimary>
      {show ? (
        <div className="mt-6 space-y-4">
          <PortalCard>
            <p className="font-bold text-navy">Từng đơn</p>
            {d.by_order.filter((o) => o.order_id).map((o) => (
              <Row key={o.line_id ?? o.order_id} label={`${o.order_id} · ${o.customer_code ?? ""}`}><Money minor={o.net} />{o.reversed !== "0" ? <span className="block text-right text-xs font-normal text-muted">sau hoàn</span> : null}</Row>
            ))}
            <p className="mt-3 text-sm text-muted">Earn <Money minor={d.totals.earned} /> · Đảo do hoàn <Money minor={d.totals.reversed === "0" ? "0" : `-${d.totals.reversed}`} />. Chưa xác định số thực nhận sau khấu trừ.</p>
          </PortalCard>
          <PortalCard>
            <p className="font-bold text-navy">Bút toán ({d.entry_count})</p>
            <ul className="mt-2 space-y-2 text-[15px]">
              {d.entries.map((e) => <li key={e.code} className="flex justify-between gap-2"><span className="text-muted">{e.code} · {e.order_id ?? ""} · {e.type}</span><Money minor={e.signed_minor !== "0" ? e.signed_minor : e.amount_minor} /></li>)}
            </ul>
          </PortalCard>
          {d.pending_items.length ? <NoteBox tone="warning">Chưa đủ dữ liệu, không tính vào bảng kê: {d.pending_items.map((p) => `${p.order_id} (${p.label})`).join("; ")}.</NoteBox> : null}
          {d.responses.length ? (
            <PortalCard>
              <p className="font-bold text-navy">Phản hồi đã gửi</p>
              {d.responses.map((r, i) => <Row key={i} label={r.responded_at ? <TimeText iso={r.responded_at} /> : "Đã gửi"}>{r.decision === "accept" ? "Xác nhận" : "Khiếu nại"}</Row>)}
            </PortalCard>
          ) : null}
          <p className="text-sm text-muted">Mã phiên bản: <HashText hash={d.content_hash} /></p>
        </div>
      ) : null}
      {decision ? <RespondDialog open onClose={() => setDecision(null)} s={d} decision={decision} onDone={() => { s.reload(); onChanged(); }} /> : null}
    </>
  );
}

export default function PortalStatementPage() {
  const list = useApi<ListData>("/portal/statements");
  const [sel, setSel] = React.useState<string>("");
  useRealtime(["statement.updated"], () => list.reload());
  const id = sel || list.data?.current_id || "";
  return (
    <div>
      <PortalHeader code="M38" title="Xác nhận bảng kê" />
      {list.error ? (
        <ErrorState message={list.error.message} code={list.error.code} requestId={list.error.requestId} onRetry={list.reload} />
      ) : !list.data ? (
        <PortalCard><LoadingBlock rows={5} /></PortalCard>
      ) : !list.data.items.length ? (
        <PortalCard><p className="text-[16px] text-muted">Chưa có bảng kê nào cho bạn. Bảng kê được lập theo kỳ đối soát sau khi có hoa hồng ghi nhận.</p></PortalCard>
      ) : (
        <>
          {list.data.items.length > 1 ? (
            <div className="mb-4">
              <label htmlFor="g4-st-select" className="mb-2 block text-[15px] text-muted">Chọn bảng kê</label>
              <Select id="g4-st-select" value={id} onChange={(e) => setSel(e.target.value)} className="h-12 text-base">
                {list.data.items.map((i) => <option key={i.id} value={i.id}>{i.code} · Kỳ {periodLabel(i.period_code)} · {STATEMENT_TAG[i.state] ?? i.state}</option>)}
              </Select>
            </div>
          ) : null}
          {id ? <Detail key={id} id={id} onChanged={list.reload} /> : null}
        </>
      )}
    </div>
  );
}
