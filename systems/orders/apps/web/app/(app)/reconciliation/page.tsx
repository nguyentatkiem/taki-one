"use client";
/**
 * M21 Đối soát ngân hàng và cổng thu (G4). Hai lớp: giao dịch khách trả ↔ khoản thu; tổng cổng thu ↔ tiền ngân hàng nhận sau
 * phí/hoàn/điều chỉnh (GATE-001: 10 − 0,2 = 9,8, chênh lệch 0, tình huống riêng không cộng DEMO-A). Phiên đối soát có đầu kỳ/cuối kỳ,
 * khớp, chưa khớp, phí, chênh lệch, người duyệt; "Duyệt khớp giao dịch" mở các phiên cần hành động. Số liệu lấy từ API.
 */
import * as React from "react";
import Link from "next/link";
import { AlertTriangle, ClipboardCheck, FileUp, PlusCircle } from "lucide-react";
import { Button, Card, Drawer, Select } from "@taki/design-system";
import { ApiState, MetaBar } from "@/components/page";
import { ArDetail, ArTable, BankTable, D03Hero, D03Kpis, EmptyDetail, TxnDetail, type D03Tab, type ReceivablesData } from "@/components/d03-recon";
import { DatasetBadge, Money, NoteBox, TimeText } from "@/components/common";
import { ActionableBatches, BatchDrawer, CreateBatchModal, CustomerLayer, PayoutTable, type BatchView, type LineView, type PayoutView } from "@/components/g4-recon";
import { CardLine, Chip, LinkButton, MoneyOfflineBanner, Rows, Tile, useMoneyGuard, trieu } from "@/components/g4-ui";
import { qs, useApi, useUrlState } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";
import { dmy } from "@/lib/format";

interface ReconData {
  period: { from: string; to: string };
  scope: { legal_entity_ids: string[]; datasets: string[]; note: string };
  customer_layer: { lines: LineView[]; totals: { source_total: string; matched: string; unmatched: string; candidates: number; difference: string } };
  payout_layer: { payouts: PayoutView[] };
  gateway_case: PayoutView | null;
  batches: BatchView[];
  imports: { id: string; code: string; file_name: string; status: string; status_label: string; status_tone: string; rows_total: number; rows_valid: number; rows_duplicate: number; rows_error: number; rows_collision: number; created_at: string; dataset: string }[];
  exceptions_open: { total: number; by_kind: { kind: string; label: string; count: number }[] };
  datasets_by_legal_entity: { legal_entity_id: string; dataset: string }[];
  can: { run: boolean; import: boolean; approve: boolean; close: boolean };
}

export default function ReconciliationPage() {
  const { session } = useSession();
  const [f, setF] = useUrlState({ dataset: "DEMO-A", legal_entity: "", batch: "", tab: "workspace" });
  const state = useApi<ReconData>(`/reconciliation${qs({ dataset: f.dataset, legal_entity: f.legal_entity || null })}`);
  const ar = useApi<ReceivablesData>(`/receivables${qs({ dataset: f.dataset, legal_entity: f.legal_entity || null })}`);
  const [sel, setSel] = React.useState<{ kind: "txn"; i: number } | { kind: "ar"; key: string } | null>(null);
  const tab: D03Tab = f.tab === "sessions" ? "sessions" : "workspace";
  const guard = useMoneyGuard(state.reload);
  const [create, setCreate] = React.useState(false);
  const [actions, setActions] = React.useState(false);
  useRealtime(["reconciliation.updated", "exception.updated", "receipt.updated", "approval.updated", "resync"], () => { state.reload(); ar.reload(); });
  const les = session?.current?.legal_entities ?? [];
  const today = session?.now?.slice(0, 10) ?? new Date().toISOString().slice(0, 10);
  const actionable = (state.data?.batches ?? []).filter((b) => b.actions.decide.allowed || b.actions.submit.allowed).length;
  return (
    <>
      <D03Hero
        tab={tab}
        onTab={(t) => setF({ tab: t === "workspace" ? null : t })}
        period={state.data ? `${dmy(state.data.period.from)} → ${dmy(state.data.period.to)}` : "kỳ hiện tại"}
        exceptions={state.data?.exceptions_open.total ?? null}
        controls={
          <>
            <label className="sr-only" htmlFor="rc-ds">Phạm vi dữ liệu</label>
            <Select id="rc-ds" className="w-full sm:w-auto" value={f.dataset} onChange={(e) => { setSel(null); setF({ dataset: e.target.value }); }}>
              <option value="DEMO-A">Bộ DEMO-A</option>
              <option value="SCENARIO">Tình huống riêng</option>
              <option value="LIVE">Dữ liệu thật</option>
            </Select>
            {les.length > 1 ? (
              <>
                <label className="sr-only" htmlFor="rc-le">Pháp nhân</label>
                <Select id="rc-le" className="w-full sm:w-auto" value={f.legal_entity} onChange={(e) => { setSel(null); setF({ legal_entity: e.target.value }); }}>
                  <option value="">Mọi pháp nhân được giao</option>
                  {les.map((l) => <option key={l.id} value={l.id}>{l.short_name}</option>)}
                </Select>
              </>
            ) : null}
          </>
        }
        actions={
          <>
            <Link href="/reconciliation/import" className="inline-flex h-11 items-center gap-2 rounded-xl border border-white/50 bg-white/15 px-4 text-[15px] font-semibold text-white backdrop-blur hover:bg-white/25"><FileUp className="h-5 w-5" aria-hidden />Nhập sao kê</Link>
            <button type="button" disabled={Boolean(state.data && !actionable)} title={state.data && !actionable ? "Không có phiên đối soát chờ bạn duyệt hoặc gửi duyệt" : undefined} onClick={() => setActions(true)} className="inline-flex h-11 items-center gap-2 rounded-xl bg-white px-4 text-[15px] font-bold text-[#0755ec] shadow-[0_8px_22px_#00205522] disabled:cursor-not-allowed disabled:opacity-60"><ClipboardCheck className="h-5 w-5" aria-hidden />Duyệt khớp giao dịch</button>
          </>
        }
      />
      <MoneyOfflineBanner online={guard.online} reconnected={guard.reconnected} onDismiss={guard.dismiss} />
      <div className="mb-3 flex justify-end"><MetaBar meta={state.meta} onRefresh={() => { state.reload(); ar.reload(); }} /></div>
      <ApiState state={state}>
        {(d) => {
          const g = d.gateway_case;
          const lines = d.customer_layer.lines;
          if (tab === "workspace") {
            const first = lines.findIndex((l) => l.status !== "matched");
            const cur = sel ?? (lines.length ? { kind: "txn" as const, i: first >= 0 ? first : 0 } : null);
            const line = cur?.kind === "txn" ? lines[cur.i] ?? null : null;
            const row = cur?.kind === "ar" ? ar.data?.rows.find((r) => r.key === cur.key) ?? null : null;
            const linked = new Set<string>();
            const ref = line?.detail?.reference ? String(line.detail.reference).replace(/\s+/g, "").toUpperCase() : "";
            if (ref) for (const r of ar.data?.rows ?? []) if (ref.includes(r.order_code.replace("-", ""))) linked.add(r.order_id);
            return (
              <>
                <D03Kpis lines={lines} totals={d.customer_layer.totals} exceptions={d.exceptions_open.total} />
                <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(380px,0.8fr)]">
                  <div className="min-w-0 space-y-5">
                    <BankTable lines={lines} selected={cur?.kind === "txn" ? cur.i : null} onSelect={(i) => setSel({ kind: "txn", i })} />
                    <ArTable state={ar} selected={cur?.kind === "ar" ? cur.key : null} onSelect={(key) => setSel({ kind: "ar", key })} linked={linked} />
                  </div>
                  <div className="min-w-0">
                    {line ? <TxnDetail key={`${line.label}-${cur?.kind === "txn" ? cur.i : ""}`} line={line} canApprove={actionable > 0} onApprove={() => setActions(true)} /> : row ? <ArDetail row={row} /> : <EmptyDetail />}
                  </div>
                </div>
                <Drawer open={actions} onClose={() => setActions(false)} title="Duyệt khớp giao dịch" width={560}>
                  <p className="mb-3 text-sm text-muted">Phiên chờ bạn duyệt (bạn không phải người lập) hoặc chờ gửi duyệt. Duyệt khớp không tự xác nhận hay phân bổ tiền.</p>
                  <ActionableBatches batches={d.batches} onOpen={(id) => { setActions(false); setF({ batch: id, tab: "sessions" }); }} />
                </Drawer>
              </>
            );
          }
          return (
            <div className="space-y-5">
              {g ? (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
                  <Tile label="Khách thanh toán" value={trieu(g.rows.find((r) => r.key === "customer")?.amount ?? null)} hint={`${g.dataset === "SCENARIO" ? "Fixture " : ""}${g.customer_transactions.map((c) => c.external_id).join(", ")}${g.dataset === "SCENARIO" ? " riêng" : ""}`} badge={<DatasetBadge dataset={g.dataset} />} />
                  <Tile label="Phí cổng" value={trieu(g.fees)} hint="Không tăng nợ khách" />
                  <Tile label="Ngân hàng nhận" value={g.bank_received === null ? "Chưa thấy" : trieu(g.bank_received)} hint={g.bank_received === null ? "Thiếu payout: cần tra soát" : "Payout đã đối chiếu"} tone={g.bank_received === null ? "bad" : "neutral"} />
                  <Tile label="Chênh lệch" value={g.difference === null ? "Chưa rõ" : trieu(g.difference)} hint={g.difference === "0" ? "Khớp tổng" : "Cần xử lý chênh lệch"} tone={g.difference === "0" ? "neutral" : "bad"} />
                </div>
              ) : (
                <NoteBox>Chưa có payout cổng thu trong kỳ {dmy(d.period.from)} → {dmy(d.period.to)} và phạm vi đang chọn.</NoteBox>
              )}

              {d.payout_layer.payouts.map((p) => (
                <Card key={p.id} title={`Đối soát payout ${p.code}${p.dataset === "SCENARIO" ? " · Ví dụ riêng, không cộng DEMO-A" : ""}`} subtitle={`Ngày payout ${dmy(p.payout_date)} · ${p.provider}`} actions={<DatasetBadge dataset={p.dataset} />}>
                  <PayoutTable p={p} />
                  <div className="mt-4"><NoteBox>Đối soát hai lớp: khoản khách trả và khoản cổng chuyển về ngân hàng. Giữ tham chiếu phí và hoàn riêng.</NoteBox></div>
                </Card>
              ))}

              <Card title="Lớp 1 · Giao dịch khách trả ↔ khoản thu" subtitle={`Kỳ ${dmy(d.period.from)} → ${dmy(d.period.to)} · ${d.scope.note}`}>
                <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
                  <div className="rounded-lg bg-subtle px-3 py-2"><p className="text-xs text-muted">Giao dịch nguồn</p><p className="font-bold text-navy"><Money value={d.customer_layer.totals.source_total} /></p></div>
                  <div className="rounded-lg bg-subtle px-3 py-2"><p className="text-xs text-muted">Đã khớp</p><p className="font-bold text-navy"><Money value={d.customer_layer.totals.matched} /></p></div>
                  <div className="rounded-lg bg-subtle px-3 py-2"><p className="text-xs text-muted">Chưa khớp</p><p className="font-bold text-danger"><Money value={d.customer_layer.totals.unmatched} /></p></div>
                  <div className="rounded-lg bg-subtle px-3 py-2"><p className="text-xs text-muted">Ứng viên cần kiểm tra</p><p className="font-bold text-navy">{d.customer_layer.totals.candidates} dòng</p></div>
                </div>
                <CustomerLayer lines={d.customer_layer.lines} />
              </Card>

              <Card
                title="Phiên đối soát"
                subtitle="Đầu kỳ, cuối kỳ, khớp, chưa khớp, phí, chênh lệch, người duyệt (khác người lập)"
                actions={<Button icon={<PlusCircle className="h-4 w-4" />} disabledReason={!d.can.run ? "Cần quyền đối soát (Tài chính)" : guard.offlineReason} onClick={() => setCreate(true)}>Lập phiên đối soát</Button>}
              >
                <Rows
                  caption="Phiên đối soát"
                  head={["Phiên", "Kỳ", "Khớp", "Chưa khớp", "Chênh lệch", "Trạng thái"]}
                  align={["left", "left", "right", "right", "right", "left"]}
                  rows={d.batches.map((b) => ({
                    key: b.id,
                    onClick: () => setF({ batch: b.id }),
                    cells: [
                      <span key="c">{b.code}<span className="block text-xs font-normal text-muted">{b.kind_label}</span></span>,
                      `${dmy(b.period_from)} → ${dmy(b.period_to)}`,
                      <Money key="m" value={b.matched_total} />,
                      <Money key="u" value={b.unmatched_total} />,
                      <Money key="d" value={b.difference} />,
                      <span key="s" className="flex flex-wrap items-center gap-1"><Chip tone={b.status_tone}>{b.status_label}</Chip><DatasetBadge dataset={b.dataset} /></span>
                    ],
                    card: (
                      <>
                        <div className="flex items-center justify-between gap-2"><p className="font-bold text-navy">{b.code}</p><Chip tone={b.status_tone}>{b.status_label}</Chip></div>
                        <p className="text-sm text-muted">{b.kind_label} · {dmy(b.period_from)} → {dmy(b.period_to)}</p>
                        <CardLine label="Khớp" strong><Money value={b.matched_total} /></CardLine>
                        <CardLine label="Chưa khớp"><Money value={b.unmatched_total} /></CardLine>
                        <CardLine label="Chênh lệch"><Money value={b.difference} /></CardLine>
                      </>
                    )
                  }))}
                  empty={<p className="py-6 text-center text-[15px] text-muted">Chưa có phiên đối soát trong phạm vi.</p>}
                />
              </Card>

              <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                <Card title="Ngoại lệ đang mở" subtitle="Chưa rõ khách, lệch tiền, trùng nghi vấn, thiếu payout, chờ nguồn" actions={<LinkButton href="/reconciliation/exceptions">Mở hàng ngoại lệ</LinkButton>}>
                  {d.exceptions_open.total ? (
                    <ul className="divide-y divide-border">
                      {d.exceptions_open.by_kind.map((k) => (
                        <li key={k.kind} className="flex items-center justify-between py-2.5 text-[15px]"><span className="flex items-center gap-2"><AlertTriangle className="h-4 w-4 text-warning" aria-hidden />{k.label}</span><span className="font-bold text-navy">{k.count}</span></li>
                      ))}
                    </ul>
                  ) : <p className="text-[15px] text-muted">Không có ngoại lệ đang mở.</p>}
                </Card>
                <Card title="Nhập sao kê gần đây" subtitle="Ghi theo lô; trùng chỉ liên kết bằng chứng" actions={<LinkButton href="/reconciliation/import" icon={<FileUp className="h-4 w-4" aria-hidden />}>Nhập sao kê</LinkButton>}>
                  {d.imports.length ? (
                    <ul className="divide-y divide-border">
                      {d.imports.map((i) => (
                        <li key={i.id} className="py-2.5">
                          <Link href={`/reconciliation/import?id=${i.id}`} className="flex flex-wrap items-center justify-between gap-2 text-[15px] hover:text-primary">
                            <span className="min-w-0"><span className="font-semibold text-navy">{i.code}</span> · {i.file_name}<span className="block text-xs text-muted">{i.rows_total} dòng · hợp lệ {i.rows_valid} · trùng {i.rows_duplicate} · va chạm {i.rows_collision} · lỗi {i.rows_error} · <TimeText iso={i.created_at} /></span></span>
                            <Chip tone={i.status_tone}>{i.status_label}</Chip>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  ) : <p className="text-[15px] text-muted">Chưa có lô sao kê.</p>}
                </Card>
              </div>

              <CreateBatchModal open={create} onClose={() => setCreate(false)} onCreated={(id) => { state.reload(); setF({ batch: id }); }} legalEntities={les} datasetsByLe={d.datasets_by_legal_entity} today={today} />
              <Drawer open={actions} onClose={() => setActions(false)} title="Duyệt khớp giao dịch" width={560}>
                <p className="mb-3 text-sm text-muted">Phiên chờ bạn duyệt (bạn không phải người lập) hoặc chờ gửi duyệt. Duyệt khớp không tự xác nhận hay phân bổ tiền.</p>
                <ActionableBatches batches={d.batches} onOpen={(id) => { setActions(false); setF({ batch: id }); }} />
              </Drawer>
            </div>
          );
        }}
      </ApiState>
      <BatchDrawer id={f.batch || null} onClose={() => setF({ batch: null })} onChanged={state.reload} offlineReason={guard.offlineReason} />
    </>
  );
}
