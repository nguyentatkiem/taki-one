"use client";
/**
 * S26 Thưởng KPI và hoa hồng: hoa hồng theo doanh thu đã thu (booked/hold bị loại, hoàn trả theo giao dịch gốc,
 * owner CRM theo attribution version), thưởng KPI chỉ từ scorecard đã chốt, duyệt khoản biến đổi khoá snapshot.
 * Khoản chưa duyệt không vào bảng lương.
 */
import * as React from "react";
import { CalendarDays, Check, Coins, Database, FileText, Layers, Star, Upload } from "lucide-react";
import { AuditTimeline, Button, Card, DataTable, Field, Modal, Notice, Select, StateBadge, StatusBadge, Textarea, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "./page";
import { ApprovalDialog, Money, PeriodSelect, useStepUp } from "./common";
import { G5Tile, HashText, periodText, when } from "./g5-shared";
import { api, useAction, useApi, useUrlState } from "@/lib/api";
import { moneyFull, ratioPct } from "@/lib/format";
import { useSession } from "@/lib/session";

interface TxnLine { ref: string; kind: string; amount: string; occurred_on: string; decision: "included" | "excluded" | "adjustment"; reason: string; effect: string; attribution_version: number; original_ref: string | null; customer: string | null }
interface CommRow { employment_id: string; employee_code: string; full_name: string; eligible_amount: string | null; rate: string; commission: string | null; adjustment: string | null; cap_applied: boolean; total: string | null; lines: TxnLine[]; existing: { event_id: string; amount: string; state: string } | null; status: string }
interface KpiRow { employment_id: string; employee_code: string; full_name: string; event_id: string; event_state: string; amount: string | null; scorecard: { id: string; status: string; final_score: string | null; coverage: string | null } | null; decision: "included" | "excluded"; reason: string }
interface Earning { id: string; employment_id: string; employee_code: string; full_name: string; scheme_id: string | null; scheme: string | null; code: string; label: string; category: string; source_ref: string; amount: string | null; state: string; in_payable: boolean; payment_stage: string; payout_period: string | null; approved_by: string | null; approved_at: string | null; vp_batch_id: string | null }
interface Batch { id: string; scheme_id: string; period: string; payout_period: string; status: string; item_count: number; total_amount: string | null; snapshot_hash: string; approval_id: string | null; approval_state: string | null; expires_at: string | null; created_by: string | null; created_by_me: boolean; created_at: string; decided_at: string | null }
interface VpData {
  period: string;
  periods: string[];
  schemes: { id: string; code: string; name: string; kind: string; revision: number; rate: string | null; threshold: string | null; basis: string | null; status: string; valid_from: string; valid_to: string | null; source: string }[];
  commission: null | { scheme_id: string; scheme_name: string; scheme_revision: number; rows: CommRow[]; totals: { eligible_total: string | null; commission_total: string | null; adjustment_total: string | null; payout_total: string | null; hold_total: string | null; booked_total: string | null; included_count: number; excluded_count: number; adjustment_count: number; rate: string | null } };
  kpi: null | { scheme_id: string; scheme_name: string; scheme_revision: number; rows: KpiRow[]; totals: { included_total: string | null; excluded_total: string | null; included_count: number; excluded_count: number; threshold: string | null } };
  earnings: Earning[];
  totals: { pending_approval: string | null; payable: string | null; paid: string | null; counts: Record<string, number> };
  batches: Batch[];
  simulations: { id: string; scheme_id: string; scheme_revision: number; result_hash: string; created_by: string | null; created_at: string }[];
  sources: { last_import: null | { id: string; file_name: string; status: string; total_rows: number; ok_rows: number; error_rows: number; by: string | null; at: string | null }; counts: { scheme_id: string; count: number; last_at: string | null }[] };
  can: { simulate: boolean; request_approval: boolean; decide: boolean; import: boolean };
}
interface SimResult { id: string; scheme_id: string; scheme_revision: number; period: string; kind: "commission" | "kpi_bonus"; result_hash: string; rows: (CommRow | KpiRow)[]; totals: Record<string, string | number | null> }

const STAGE_LABEL: Record<string, string> = { pending_approval: "Chờ duyệt, chưa vào bảng lương", payable: "Đã duyệt, chờ vào kỳ chi", in_locked_run: "Đã vào bảng lương đã khoá", paid: "Đã chi", reversed: "Đã hoàn/huỷ", rejected: "Từ chối" };

function nextMonth(p: string): string {
  const [y, m] = p.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}

export function VariablePayView() {
  const [url, setUrl] = useUrlState({ period: "" });
  const state = useApi<VpData>(`/variable-pay${url.period ? `?period=${url.period}` : ""}`);
  const { can } = useSession();
  const toast = useToast();
  const step = useStepUp();
  const [selected, setSelected] = React.useState<string[]>([]);
  const [simOpen, setSimOpen] = React.useState(false);
  const [importOpen, setImportOpen] = React.useState(false);
  const [decideBatch, setDecideBatch] = React.useState<Batch | null>(null);
  React.useEffect(() => setSelected([]), [url.period]);
  const request = useAction(async (key: string, body: Record<string, unknown>) => api.post<{ batch_id: string; item_count: number; skipped: { employee_code: string; reason: string }[] }>("/variable-pay-approvals", body, key));
  const decide = useAction(async (key: string, batchId: string, body: Record<string, unknown>) => api.post(`/variable-pay-approvals/${batchId}/decide`, body, key));

  const d = state.data;
  const pendingBatches = d?.batches.filter((b) => b.status === "pending") ?? [];
  const decideReason = !can("variable_pay.approve") ? "Chỉ người duyệt cuối được duyệt khoản biến đổi; C&B gửi duyệt từ mô phỏng hoặc bảng bên dưới" : !pendingBatches.length ? "Không có lô khoản biến đổi chờ duyệt trong kỳ" : pendingBatches.every((b) => b.created_by_me) ? "Bạn là người gửi duyệt; không tự duyệt" : null;

  const selectedRows = d?.earnings.filter((e) => selected.includes(e.id)) ?? [];
  const sameScheme = new Set(selectedRows.map((e) => e.scheme_id)).size === 1;
  const sendSelected = async () => {
    if (!d || !selectedRows.length) return;
    const r = await request.run({ scheme_id: selectedRows[0].scheme_id, period: d.period, payout_period: nextMonth(d.period), earning_event_ids: selected });
    if (r) {
      toast.push({ tone: "success", title: `Đã gửi duyệt ${r.data.item_count} khoản`, detail: "Chưa vào bảng lương cho tới khi người duyệt cuối phê duyệt" });
      setSelected([]);
    }
    state.reload();
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Thưởng KPI và hoa hồng"
        subtitle="Tính khoản biến đổi theo quy chế đã công bố, dữ liệu ghi nhận và trạng thái đủ điều kiện."
        actions={
          <>
            {d ? <PeriodSelect value={d.period} options={d.periods} onChange={(v) => setUrl({ period: v })} /> : null}
            <Button variant="secondary" icon={<Upload className="h-4 w-4" />} disabledReason={can("variable_pay.manage") ? null : "Bạn không có quyền nhập nguồn"} onClick={() => setImportOpen(true)}>Nhập nguồn</Button>
            <Button variant="secondary" icon={<FileText className="h-4 w-4" />} disabledReason={can("variable_pay.manage") || can("variable_pay.approve") ? null : "Bạn không có quyền mô phỏng"} onClick={() => setSimOpen(true)}>Mô phỏng thưởng</Button>
            <Button variant="primary" icon={<Check className="h-4 w-4" />} disabledReason={decideReason} onClick={() => setDecideBatch(pendingBatches.find((b) => !b.created_by_me) ?? null)}>Duyệt khoản biến đổi</Button>
          </>
        }
      />
      <ApiState state={state}>
        {(v) => {
          const c = v.commission;
          const k = v.kpi;
          const example = c?.rows.find((r) => r.eligible_amount && r.eligible_amount !== "0") ?? null;
          const pendingForPeriod = v.batches.find((b) => b.status === "pending");
          return (
            <div className="space-y-5">
              <MetaBar meta={state.meta} onRefresh={state.reload} />
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
                <G5Tile label="Hoa hồng đủ điều kiện" icon={<Database className="h-5 w-5" />} value={<Money value={c?.totals.commission_total ?? null} redacted={Boolean(c) && c?.totals.commission_total === null} />} hint={c ? `${c.scheme_name} v${c.scheme_revision}` : "Chưa có nguồn giao dịch trong kỳ"} badge={c ? <StatusBadge tone="success">{c.totals.included_count} giao dịch đủ điều kiện</StatusBadge> : null} />
                <G5Tile label="Thưởng KPI" icon={<Star className="h-5 w-5" />} value={<Money value={k?.totals.included_total ?? null} redacted={Boolean(k) && k?.totals.included_total === null} />} hint={k ? `${k.totals.included_count} đủ điều kiện · ${k.totals.excluded_count} chưa đủ` : "Chưa có quy chế KPI"} badge={k && k.totals.excluded_count ? <StatusBadge tone="warning">Chỉ từ scorecard đã chốt</StatusBadge> : null} />
                <G5Tile label="Khoản giữ (hold)" icon={<Layers className="h-5 w-5" />} value={<Money value={c?.totals.hold_total ?? null} redacted={Boolean(c) && c?.totals.hold_total === null} />} badge={<StatusBadge tone="neutral">Không tính vào thưởng</StatusBadge>} />
                <G5Tile label="Kỳ chi" icon={<CalendarDays className="h-5 w-5" />} value={periodText(pendingForPeriod?.payout_period ?? nextMonth(v.period))} badge={pendingForPeriod ? <StatusBadge tone="warning">Chờ duyệt</StatusBadge> : <StatusBadge tone="neutral">Chưa có lô chờ duyệt</StatusBadge>} />
              </div>

              <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
                <Card title="Hoa hồng (Commission)" icon={<Database className="h-5 w-5" />} subtitle={c ? `${c.scheme_name} · v${c.scheme_revision} · tỷ lệ ${ratioPct(c.totals.rate)}` : undefined}>
                  {c && example ? (
                    <div className="space-y-4">
                      <p className="text-sm text-muted">Ví dụ tính theo quy chế ({example.employee_code} · {example.full_name}):</p>
                      <div className="flex flex-wrap items-center gap-3 rounded-lg bg-subtle p-3">
                        <div className="text-center"><p className="text-xl font-extrabold text-navy tabular-nums"><Money value={example.eligible_amount} /></p><p className="text-xs text-muted">Doanh thu đã thu đủ điều kiện</p></div>
                        <span className="text-xl text-muted" aria-hidden>×</span>
                        <div className="text-center"><p className="text-xl font-extrabold text-navy">{ratioPct(example.rate)}</p><p className="text-xs text-muted">Tỷ lệ theo quy chế</p></div>
                        <span className="text-xl text-muted" aria-hidden>=</span>
                        <div className="rounded-md bg-primary-soft px-3 py-1 text-center"><p className="text-xl font-extrabold text-primary tabular-nums"><Money value={example.commission} /></p><p className="text-xs text-muted">Hoa hồng đủ điều kiện</p></div>
                      </div>
                      {c.totals.hold_total && c.totals.hold_total !== "0" ? <Notice tone="warning" title={`Khoản giữ: ${moneyFull(c.totals.hold_total)}`}>Loại trừ khỏi tính hoa hồng; hoàn trả của khoản đang giữ không trừ lại lần nữa.</Notice> : null}
                      {c.totals.booked_total && c.totals.booked_total !== "0" ? <p className="text-xs text-muted">Doanh số mới ký chưa thu (booked) {moneyFull(c.totals.booked_total)} không tính hoa hồng.</p> : null}
                      <DataTable caption="Hoa hồng theo người" rows={c.rows} rowKey={(r) => r.employment_id} dense columns={[
                        { key: "e", header: "Nhân sự", cell: (r) => <span><b className="text-navy">{r.employee_code}</b> {r.full_name}</span> },
                        { key: "el", header: "Đủ điều kiện", align: "right", cell: (r) => <Money value={r.eligible_amount} redacted={r.eligible_amount === null} short /> },
                        { key: "cm", header: "Hoa hồng", align: "right", cell: (r) => <Money value={r.commission} redacted={r.commission === null} /> },
                        { key: "adj", header: "Điều chỉnh", align: "right", cell: (r) => (r.adjustment && r.adjustment !== "0" ? <Money value={r.adjustment} /> : "0") },
                        { key: "st", header: "Ghi nhận", cell: (r) => (r.existing ? <StateBadge state={r.existing.state} /> : <StatusBadge tone="neutral">Chưa ghi nhận</StatusBadge>) }
                      ]} />
                    </div>
                  ) : <p className="text-sm text-muted">Chưa có giao dịch nguồn cho quy chế hoa hồng trong kỳ. Dùng "Nhập nguồn" để nhập giao dịch CRM (doanh thu đã thu).</p>}
                </Card>
                <Card title="Thưởng KPI (theo scorecard đã chốt)" icon={<Star className="h-5 w-5" />} subtitle={k ? `${k.scheme_name} · v${k.scheme_revision}${k.totals.threshold ? ` · ngưỡng điểm ${k.totals.threshold}` : ""}` : undefined}>
                  {k && k.rows.length ? (
                    <DataTable caption="Thưởng KPI theo người" rows={k.rows} rowKey={(r) => r.event_id} dense columns={[
                      { key: "e", header: "Nhân sự", cell: (r) => <span><b className="text-navy">{r.employee_code}</b> {r.full_name}</span> },
                      { key: "s", header: "Scorecard", cell: (r) => (r.scorecard ? <span className="text-xs">{r.scorecard.status} · điểm {r.scorecard.final_score ?? "chưa chốt"}</span> : <span className="text-xs text-muted">Chưa có</span>) },
                      { key: "a", header: "Mức thưởng", align: "right", cell: (r) => <Money value={r.amount} redacted={r.amount === null} /> },
                      { key: "d", header: "Đủ điều kiện", cell: (r) => <span title={r.reason}><StatusBadge tone={r.decision === "included" ? "success" : "warning"}>{r.decision === "included" ? "Đủ điều kiện" : "Chưa đủ"}</StatusBadge></span> }
                    ]} />
                  ) : <p className="text-sm text-muted">Không có khoản thưởng KPI phát sinh trong kỳ.</p>}
                  <p className="mt-3 text-xs text-muted">Thưởng chỉ đề xuất từ scorecard đã chốt (final), không từ điểm tạm tính; điểm thấp không làm giảm lương đã hưởng.</p>
                </Card>
              </div>

              <Card
                title="Chi tiết khoản biến đổi trong kỳ"
                icon={<Coins className="h-5 w-5" />}
                actions={
                  <Button size="sm" variant="primary" loading={request.pending} disabledReason={!can("variable_pay.manage") ? "Bạn không có quyền gửi duyệt" : !selectedRows.length ? "Chọn các khoản đã phát sinh (earned) để gửi duyệt" : !sameScheme ? "Chỉ gửi duyệt các khoản cùng một quy chế trong một lô" : null} onClick={sendSelected}>
                    Gửi duyệt {selectedRows.length ? `(${selectedRows.length})` : ""}
                  </Button>
                }
              >
                <DataTable
                  caption="Khoản biến đổi trong kỳ"
                  rows={v.earnings}
                  rowKey={(r) => r.id}
                  dense
                  selectable={can("variable_pay.manage")}
                  selected={selected}
                  onSelectedChange={setSelected}
                  isRowSelectable={(r) => (r.state === "earned" || r.state === "vested") && !v.batches.some((b) => b.id === r.vp_batch_id && b.status === "pending")}
                  footer={{ total: v.earnings.length, source: "Earning events theo quy chế", asOf: when(state.meta?.as_of) }}
                  mobileCard={(r) => <div className="text-sm"><b className="text-navy">{r.employee_code}</b> {r.label}<div className="mt-1 flex flex-wrap items-center gap-2"><Money value={r.amount} redacted={r.amount === null} /><StateBadge state={r.state} /></div><p className="text-xs text-muted">{STAGE_LABEL[r.payment_stage] ?? r.payment_stage}</p></div>}
                  columns={[
                    { key: "emp", header: "Nhân sự", sticky: true, cell: (r) => <span><b className="text-navy">{r.employee_code}</b> <span className="text-muted">{r.full_name}</span></span> },
                    { key: "item", header: "Khoản mục", cell: (r) => r.label },
                    { key: "src", header: "Dữ liệu ghi nhận / căn cứ", cell: (r) => <span className="font-mono text-xs">{r.source_ref}</span> },
                    { key: "sch", header: "Quy chế", cell: (r) => r.scheme ?? "Quyết định riêng" },
                    { key: "amt", header: "Số tiền (VND)", align: "right", cell: (r) => <Money value={r.amount} redacted={r.amount === null} /> },
                    { key: "st", header: "Trạng thái", cell: (r) => <div className="space-y-0.5"><StateBadge state={r.state} /><p className="text-[11px] text-muted">{STAGE_LABEL[r.payment_stage] ?? r.payment_stage}</p></div> },
                    { key: "pp", header: "Kỳ chi", cell: (r) => (r.payout_period ? periodText(r.payout_period) : r.in_payable ? periodText(v.period) : "Chưa xác định") }
                  ]}
                />
              </Card>

              <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
                <Card title="Quy chế và phiên bản áp dụng">
                  <ul className="space-y-2 text-sm">
                    {v.schemes.map((s) => (
                      <li key={s.id} className="rounded-md border border-border p-2">
                        <p className="font-semibold text-navy">{s.name}</p>
                        <p className="text-xs text-muted">{s.code} v{s.revision} · hiệu lực từ {s.valid_from}{s.valid_to ? ` đến ${s.valid_to}` : ""}{s.rate ? ` · tỷ lệ ${ratioPct(s.rate)}` : ""}{s.threshold ? ` · ngưỡng ${s.threshold}` : ""}</p>
                        <p className="text-xs text-muted">Nguồn: {s.source}</p>
                      </li>
                    ))}
                  </ul>
                </Card>
                <Card title="Dữ liệu chứng minh (CRM)">
                  {c ? (
                    <ul className="max-h-80 space-y-2 overflow-y-auto pr-1 text-xs">
                      {c.rows.flatMap((r) => r.lines.map((l) => ({ ...l, who: r.employee_code }))).map((l, i) => (
                        <li key={`${l.ref}-${i}`} className="rounded-md border border-border p-2">
                          <div className="flex flex-wrap items-center gap-2"><span className="font-mono font-semibold text-navy">{l.ref}</span><StatusBadge tone={l.decision === "included" ? "success" : l.decision === "adjustment" ? "info" : "neutral"}>{l.decision === "included" ? "Tính" : l.decision === "adjustment" ? "Điều chỉnh" : "Loại trừ"}</StatusBadge><span className="text-muted">{l.who} · {l.kind} · attribution v{l.attribution_version}</span></div>
                          <p className="mt-1 text-muted">{moneyFull(l.amount)} · {l.occurred_on} · {l.reason}</p>
                        </li>
                      ))}
                    </ul>
                  ) : <p className="text-sm text-muted">Chưa có bằng chứng nguồn trong kỳ.</p>}
                </Card>
                <Card title="Quy trình khoản biến đổi">
                  <AuditTimeline items={[
                    ...(v.sources.last_import ? [{ at: when(v.sources.last_import.at), title: "Ghi nhận dữ liệu nguồn", actor: v.sources.last_import.by ?? undefined, detail: `${v.sources.last_import.file_name} · ${v.sources.last_import.ok_rows}/${v.sources.last_import.total_rows} dòng`, tone: "success" as const }] : []),
                    ...v.simulations.slice(0, 2).map((s) => ({ at: when(s.created_at), title: `Tính theo quy chế (v${s.scheme_revision})`, actor: s.created_by ?? undefined, detail: `Kết quả ${s.result_hash.slice(0, 18)}…`, tone: "success" as const })),
                    ...v.batches.map((b) => ({ at: when(b.decided_at ?? b.created_at), title: b.status === "pending" ? "Chờ duyệt" : b.status === "approved" ? "Đã duyệt, khoá snapshot" : b.status, actor: b.created_by ?? undefined, detail: `${b.item_count} khoản · kỳ chi ${periodText(b.payout_period)}`, tone: (b.status === "pending" ? "warning" : b.status === "approved" ? "success" : "danger") as "warning" | "success" | "danger" }))
                  ]} />
                </Card>
              </div>
              <Notice tone="info">Không giảm lương đã hưởng vì điểm KPI thấp; hoa hồng hoàn/huỷ theo quy chế hợp lệ và phiên bản.</Notice>
            </div>
          );
        }}
      </ApiState>

      {d ? <SimulationDialog open={simOpen} onClose={() => setSimOpen(false)} data={d} onRequested={() => state.reload()} /> : null}
      {d ? <SourceImportDialog open={importOpen} onClose={() => setImportOpen(false)} data={d} onDone={() => state.reload()} /> : null}
      {decideBatch && d ? (
        <ApprovalDialog
          open
          onClose={() => setDecideBatch(null)}
          pending={decide.pending}
          allowApprove={!decideBatch.created_by_me}
          approveDisabledReason={decideBatch.created_by_me ? "Bạn là người gửi duyệt; không tự duyệt" : null}
          subject={{
            title: "Duyệt khoản biến đổi",
            target: `${d.schemes.find((s) => s.id === decideBatch.scheme_id)?.name ?? decideBatch.scheme_id} · ${periodText(decideBatch.period)}`,
            version: d.schemes.find((s) => s.id === decideBatch.scheme_id)?.revision ?? 1,
            hash: decideBatch.snapshot_hash,
            totals: [{ label: "Số khoản", value: decideBatch.item_count }, { label: "Tổng tiền", value: <Money value={decideBatch.total_amount} redacted={decideBatch.total_amount === null} /> }, { label: "Kỳ chi", value: periodText(decideBatch.payout_period) }, { label: "Hạn duyệt", value: when(decideBatch.expires_at) }],
            evidence: (
              <ul className="max-h-40 space-y-1 overflow-y-auto text-xs">
                {d.earnings.filter((e) => e.vp_batch_id === decideBatch.id).map((e) => <li key={e.id}>{e.employee_code} · {e.label} · <Money value={e.amount} redacted={e.amount === null} /> · căn cứ {e.source_ref}</li>)}
              </ul>
            )
          }}
          onDecide={(dec) => step.ensure(async () => {
            const r = await decide.run(decideBatch.id, { decision: dec.decision, expected_subject_hash: dec.expected_subject_hash, ...(dec.reason ? { reason: dec.reason } : {}) });
            if (r) toast.push({ tone: "success", title: dec.decision === "approved" ? "Đã duyệt; khoản vào kỳ chi đã chọn" : "Đã từ chối lô khoản biến đổi" });
            setDecideBatch(null);
            state.reload();
          })}
        />
      ) : null}
      {step.dialog}
    </div>
  );
}

function SimulationDialog({ open, onClose, data, onRequested }: { open: boolean; onClose: () => void; data: VpData; onRequested: () => void }) {
  const { can } = useSession();
  const toast = useToast();
  const active = data.schemes.filter((s) => s.status === "active" && (s.kind === "commission" || s.kind === "kpi_bonus"));
  const [schemeId, setSchemeId] = React.useState("");
  const [payout, setPayout] = React.useState(nextMonth(data.period));
  const [res, setRes] = React.useState<SimResult | null>(null);
  React.useEffect(() => {
    if (open) {
      setSchemeId(data.commission?.scheme_id ?? active[0]?.id ?? "");
      setPayout(nextMonth(data.period));
      setRes(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, data.period]);
  const sim = useAction(async (key: string) => api.post<SimResult>("/bonus-simulations", { scheme_id: schemeId, period: data.period }, key));
  const req = useAction(async (key: string) => api.post<{ item_count: number; skipped: { employee_code: string; reason: string }[] }>("/variable-pay-approvals", { scheme_id: schemeId, period: data.period, payout_period: payout, simulation_id: res!.id, expected_simulation_hash: res!.result_hash }, key));
  return (
    <Modal open={open} onClose={onClose} title={`Mô phỏng thưởng ${periodText(data.period)}`} size="lg" footer={
      <>
        <Button onClick={onClose}>Đóng</Button>
        <Button variant="secondary" loading={sim.pending} disabledReason={schemeId ? null : "Chọn quy chế"} onClick={async () => { const r = await sim.run(); if (r) setRes(r.data); }}>Chạy mô phỏng</Button>
        <Button variant="primary" loading={req.pending} disabledReason={!can("variable_pay.manage") ? "Chỉ C&B gửi duyệt khoản biến đổi" : !res ? "Chạy mô phỏng trước" : null} onClick={async () => {
          const r = await req.run();
          if (r) {
            toast.push({ tone: "success", title: `Đã gửi duyệt ${r.data.item_count} khoản`, detail: r.data.skipped.length ? `Bỏ qua ${r.data.skipped.length}: ${r.data.skipped[0].reason}` : "Chưa vào bảng lương cho tới khi được duyệt" });
            onClose();
            onRequested();
          }
        }}>Gửi duyệt kết quả này</Button>
      </>
    }>
      <div className="space-y-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Quy chế" htmlFor="sim-scheme" required>
            <Select id="sim-scheme" value={schemeId} onChange={(e) => { setSchemeId(e.target.value); setRes(null); }}>
              {active.map((s) => <option key={s.id} value={s.id}>{s.name} (v{s.revision})</option>)}
            </Select>
          </Field>
          <Field label="Kỳ chi khi duyệt" htmlFor="sim-payout" required>
            <Select id="sim-payout" value={payout} onChange={(e) => setPayout(e.target.value)}>
              {[nextMonth(data.period), nextMonth(nextMonth(data.period))].map((p) => <option key={p} value={p}>{periodText(p)}</option>)}
            </Select>
          </Field>
        </div>
        {res ? (
          <div className="space-y-3">
            <p className="text-xs text-muted">Kết quả <HashText value={res.result_hash} /> · quy chế v{res.scheme_revision}</p>
            {res.kind === "commission" ? (
              (res.rows as CommRow[]).map((r) => (
                <div key={r.employment_id} className="rounded-md border border-border p-3 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2"><b className="text-navy">{r.employee_code} · {r.full_name}</b><span>Hoa hồng <Money value={r.commission} />{r.adjustment && r.adjustment !== "0" ? <> · điều chỉnh <Money value={r.adjustment} /></> : null} · tổng <b><Money value={r.total} /></b></span></div>
                  {r.existing ? <p className="text-xs text-warning">Đã có khoản ghi nhận ({r.existing.state}); sẽ bỏ qua khi gửi duyệt.</p> : null}
                  <ul className="mt-2 space-y-1 text-xs">
                    {r.lines.map((l, i) => <li key={i} className={l.decision === "excluded" ? "text-muted" : "text-text"}><StatusBadge tone={l.decision === "included" ? "success" : l.decision === "adjustment" ? "info" : "neutral"}>{l.decision === "included" ? "Tính" : l.decision === "adjustment" ? "Điều chỉnh" : "Loại trừ"}</StatusBadge> {l.ref} · {moneyFull(l.amount)} · {l.reason}</li>)}
                  </ul>
                </div>
              ))
            ) : (
              <DataTable caption="Kết quả mô phỏng thưởng KPI" rows={res.rows as KpiRow[]} rowKey={(r) => r.event_id} dense columns={[
                { key: "e", header: "Nhân sự", cell: (r) => `${r.employee_code} · ${r.full_name}` },
                { key: "a", header: "Mức thưởng", align: "right", cell: (r) => <Money value={r.amount} /> },
                { key: "d", header: "Kết quả", cell: (r) => <StatusBadge tone={r.decision === "included" ? "success" : "warning"}>{r.decision === "included" ? "Đủ điều kiện" : "Loại trừ"}</StatusBadge> },
                { key: "r", header: "Lý do", cell: (r) => <span className="text-xs">{r.reason}</span> }
              ]} />
            )}
          </div>
        ) : <p className="text-sm text-muted">Mô phỏng hiển thị giao dịch được tính/loại trừ và lý do. Mô phỏng không tạo khoản chi; gửi duyệt mới khoá snapshot.</p>}
      </div>
    </Modal>
  );
}

const SOURCE_HEADER = "external_ref,employee_code,kind,amount,occurred_on,original_ref,hold,hold_reason,customer,owner_from\n";

function SourceImportDialog({ open, onClose, data, onDone }: { open: boolean; onClose: () => void; data: VpData; onDone: () => void }) {
  const toast = useToast();
  const schemes = data.schemes.filter((s) => s.kind === "commission" && s.status === "active");
  const [schemeId, setSchemeId] = React.useState("");
  const [text, setText] = React.useState(SOURCE_HEADER);
  const [fileName, setFileName] = React.useState("crm.csv");
  const [rows, setRows] = React.useState<{ row_no: number; external_ref: string; employee_code: string; kind: string; amount: string; errors: string[]; injection_flags: string[]; owner_change: boolean; attribution_version: number }[] | null>(null);
  React.useEffect(() => {
    if (open) {
      setSchemeId(data.commission?.scheme_id ?? schemes[0]?.id ?? "");
      setText(SOURCE_HEADER);
      setRows(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const act = useAction(async (key: string, mode: "preview" | "commit") => api.post<{ rows: NonNullable<typeof rows>; counts: { total: number; ok: number; errors: number; flagged: number } }>("/variable-pay-sources/imports", { scheme_id: schemeId, period: data.period, file_name: fileName, csv: text, mode }, key));
  return (
    <Modal open={open} onClose={onClose} title={`Nhập nguồn giao dịch ${periodText(data.period)}`} size="lg" footer={
      <>
        <Button onClick={onClose}>Đóng</Button>
        <Button variant="secondary" loading={act.pending} disabledReason={!schemeId ? "Chọn quy chế hoa hồng" : text.trim().split("\n").length < 2 ? "Dán hoặc chọn tệp có dữ liệu" : null} onClick={async () => { const r = await act.run("preview"); if (r) setRows(r.data.rows); }}>Xem trước</Button>
        <Button variant="primary" loading={act.pending} disabledReason={!rows ? "Xem trước trước khi ghi" : !rows.some((r) => !r.errors.length) ? "Không có dòng hợp lệ" : null} onClick={async () => {
          const r = await act.run("commit");
          if (r) {
            toast.push({ tone: "success", title: `Đã ghi ${r.data.counts.ok}/${r.data.counts.total} giao dịch`, detail: r.data.counts.errors ? `${r.data.counts.errors} dòng lỗi không ghi` : undefined });
            onClose();
            onDone();
          }
        }}>Ghi dòng hợp lệ</Button>
      </>
    }>
      <div className="space-y-3">
        <Field label="Quy chế hoa hồng" htmlFor="src-scheme" required>
          <Select id="src-scheme" value={schemeId} onChange={(e) => setSchemeId(e.target.value)}>
            {schemes.map((s) => <option key={s.id} value={s.id}>{s.name} (v{s.revision})</option>)}
          </Select>
        </Field>
        <p className="text-xs text-muted">kind: booked (đã ký, chưa thu) / collected (đã thu) / refund (âm, bắt buộc original_ref). Ngày YYYY-MM-DD. Đổi owner CRM: cùng external_ref, mã nhân sự mới và owner_from; tạo attribution version mới, không sửa bản cũ.</p>
        <Field label="Chọn tệp CSV" htmlFor="src-file"><input id="src-file" type="file" accept=".csv,text/csv" className="text-sm" onChange={async (e) => { const f = e.target.files?.[0]; if (f) { setFileName(f.name); setText(await f.text()); setRows(null); } }} /></Field>
        <Field label="Nội dung CSV" htmlFor="src-text"><Textarea id="src-text" rows={6} className="font-mono text-xs" value={text} onChange={(e) => { setText(e.target.value); setRows(null); }} /></Field>
        {rows ? (
          <DataTable caption="Xem trước giao dịch" rows={rows} rowKey={(r) => String(r.row_no)} dense columns={[
            { key: "n", header: "Dòng", cell: (r) => r.row_no },
            { key: "ref", header: "Mã CRM", cell: (r) => <span className="font-mono text-xs">{r.external_ref}</span> },
            { key: "emp", header: "Nhân sự", cell: (r) => r.employee_code },
            { key: "k", header: "Loại", cell: (r) => `${r.kind}${r.owner_change ? ` · đổi owner (v${r.attribution_version})` : ""}` },
            { key: "a", header: "Số tiền", align: "right", cell: (r) => r.amount },
            { key: "s", header: "Kiểm tra", cell: (r) => (r.errors.length ? <span className="text-xs text-danger">{r.errors.join("; ")}</span> : r.injection_flags.length ? <StatusBadge tone="warning">Gắn cờ nội dung lạ</StatusBadge> : <StatusBadge tone="success">Hợp lệ</StatusBadge>) }
          ]} />
        ) : null}
      </div>
    </Modal>
  );
}

