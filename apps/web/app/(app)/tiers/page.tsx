"use client";
/** M09 · Cấp bậc và thưởng mốc: ngưỡng (chưa cấu hình thì nói rõ), nguyên tắc chốt kỳ trước cho kỳ sau, mô phỏng, chốt cấp, điều chỉnh do nguồn tới muộn. */
import * as React from "react";
import { BarChart3, Lock, Settings2 } from "lucide-react";
import { Button, DataTable, EmptyState, Field, Input, Modal, Select, Textarea, useToast, type Column } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { HashText, MissingList, Money, NoteBox, TimeText, useStepUp } from "@/components/common";
import { Badge, FilterRow, G2Card, bpsLabel, parseMoneyInput, periodLabel } from "@/components/g2-ui";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useRealtime } from "@/lib/realtime";

interface TierRule { tier: string; rank: number; note: string | null; min_basis_minor: string | null; rate_bps: number | null; bonus: { rule_id: string; amount_minor: string; cap_minor: string; condition: string } | null; configured: boolean; status_label: string; demo_only: boolean }
interface TiersView {
  program: { id: string; code: string; name: string };
  rules: TierRule[];
  configured: boolean;
  missing: string[];
  rules_hash: string;
  tier_policy: string | null;
  principles: { headline: string; detail: string; basis: string; recruitment_bonus: boolean };
  periods: { code: string; state: string }[];
  assignments: { id: string; partner_code: string; partner_name: string; basis_period: string; applies_to_period: string; tier: string; basis_minor: string; locked_at: string | null; adjustment_note: string | null }[];
  adjustments: { id: string; partner_code: string; basis_period: string; applies_to_period: string; locked_tier: string; locked_basis_minor: string; recomputed_basis_minor: string; recomputed_tier: string | null; delta_minor: string; carry_to_period: string; note: string; created_at: string | null }[];
  rate_applied_by_engine: boolean;
}
interface SimRow { partner_code: string; partner_name: string; basis_minor: string; lines_basis_minor: string; carried_minor: string; tier: string | null; tier_label: string }
interface SimData { basis_period: string; applies_to_period: string; period_state: string | null; configured: boolean; missing: string[]; rows: SimRow[]; note: string }
interface ComputeResult { basis_period: string; applies_to_period: string; results: { partner_code: string; status: string; tier: string | null; basis_minor: string; recomputed_basis_minor?: string; recomputed_tier?: string | null; delta_minor?: string; carry_to_period?: string; note?: string }[]; note: string }

const STATUS_LABEL: Record<string, string> = { locked: "Đã chốt", unchanged: "Không đổi", adjusted: "Ghi điều chỉnh", below_threshold: "Chưa đạt cấp" };

function TierIcon({ rank }: { rank: number }) {
  return (
    <span aria-hidden className="grid h-14 w-14 place-items-center rounded-xl bg-primary-soft text-primary">
      <span className="flex items-end gap-1">{[1, 2, 3].map((i) => <span key={i} className={i <= rank ? "w-1.5 rounded-sm bg-primary" : "w-1.5 rounded-sm bg-primary/25"} style={{ height: 6 + i * 6 }} />)}</span>
    </span>
  );
}

function ConfigureDialog({ open, onClose, view, onDone }: { open: boolean; onClose: () => void; view: TiersView; onDone: () => void }) {
  const toast = useToast();
  const [vals, setVals] = React.useState<Record<string, string>>({});
  const [reason, setReason] = React.useState("");
  React.useEffect(() => {
    if (open) setVals(Object.fromEntries(view.rules.map((r) => [r.tier, r.min_basis_minor ?? ""])));
  }, [open, view.rules]);
  const parsed = view.rules.map((r) => ({ tier: r.tier, v: parseMoneyInput(vals[r.tier] ?? "") }));
  const bad = parsed.find((p) => p.v === "invalid");
  const save = useAction(async (key: string) => api.put(`/tiers/rules`, { program_id: view.program.id, expected_hash: view.rules_hash, reason: reason.trim(), rules: view.rules.map((r) => ({ tier: r.tier, min_basis_minor: parsed.find((p) => p.tier === r.tier)!.v as number | null, rate_bps: r.rate_bps })) }, key), { silent: true });
  return (
    <Modal open={open} onClose={onClose} title="Cấu hình ngưỡng cấp bậc" size="md" footer={
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>Huỷ</Button>
        <Button variant="primary" loading={save.pending} disabledReason={bad ? `Ngưỡng ${bad.tier} phải là số nguyên đồng` : reason.trim().length < 5 ? "Ghi lý do tối thiểu 5 ký tự" : null} onClick={async () => { if (await save.run()) { toast.push({ tone: "success", title: "Đã lưu cấu hình cấp bậc" }); onDone(); onClose(); } }}>Lưu cấu hình</Button>
      </div>
    }>
      <div className="space-y-3">
        {view.rules.map((r) => (
          <Field key={r.tier} label={`${r.tier} · ngưỡng cơ sở sau hoàn (đồng)`} htmlFor={`tier-${r.tier}`} hint="Để trống = chưa cấu hình"><Input id={`tier-${r.tier}`} inputMode="numeric" value={vals[r.tier] ?? ""} onChange={(e) => setVals((s) => ({ ...s, [r.tier]: e.target.value }))} /></Field>
        ))}
        <Field label="Lý do" htmlFor="tier-reason" required><Textarea id="tier-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </div>
      {save.error ? <div className="mt-3"><MissingList title="Chưa lưu được" items={[{ label: save.error.message }]} /></div> : null}
      <div className="mt-4"><NoteBox tone="warning">Giá trị là ví dụ cho tới khi chính sách được duyệt. Không có loại thưởng tuyển người hoặc nhiều tầng.</NoteBox></div>
    </Modal>
  );
}

export default function TiersPage() {
  const toast = useToast();
  const { can } = useSession();
  const step = useStepUp();
  const [f, setF] = useUrlState({ program: "PRG-01", period: "" });
  const state = useApi<TiersView>(`/tiers${qs({ program: f.program })}`);
  const [sim, setSim] = React.useState<SimData | null>(null);
  const [computed, setComputed] = React.useState<ComputeResult | null>(null);
  const [configure, setConfigure] = React.useState(false);
  useRealtime(["policy.updated"], () => state.reload());
  const v = state.data;
  const finalized = (v?.periods ?? []).filter((p) => p.state === "finalized");
  const period = f.period || finalized[0]?.code || v?.periods[0]?.code || "";
  const periodState = v?.periods.find((p) => p.code === period)?.state ?? null;
  const simulate = useAction(async (key: string) => (await api.post<SimData>("/tiers/simulate", { program_id: f.program, basis_period: period }, key)).data);
  const compute = useAction(async (key: string) => (await api.post<ComputeResult>("/tiers/compute", { program_id: f.program, basis_period: period }, key)).data, { silent: true });
  React.useEffect(() => { setSim(null); setComputed(null); }, [period, f.program]);

  const simCols: Column<SimRow>[] = [
    { key: "p", header: "Đối tác", cell: (r) => <span className="font-semibold text-navy">{r.partner_code} · {r.partner_name}</span> },
    { key: "l", header: "Cơ sở các đơn", align: "right", cell: (r) => <Money minor={r.lines_basis_minor} /> },
    { key: "c", header: "Điều chỉnh mang sang", align: "right", cell: (r) => <Money minor={r.carried_minor} signed /> },
    { key: "b", header: "Cơ sở sau hoàn", align: "right", cell: (r) => <b><Money minor={r.basis_minor} /></b> },
    { key: "t", header: "Cấp", cell: (r) => <Badge label={r.tier_label} tone={r.tier ? "info" : "warning"} /> }
  ];

  return (
    <div>
      <PageHeader
        code="M09"
        title="Cấp bậc và thưởng mốc"
        subtitle="Kỳ · Theo phạm vi được cấp"
        actions={<Button variant="primary" size="lg" icon={<BarChart3 className="h-4 w-4" />} loading={simulate.pending} disabledReason={period ? null : "Chưa có kỳ đánh giá"} onClick={async () => { const r = await simulate.run(); if (r) setSim(r); }} className="w-full sm:w-auto">Xem mô phỏng</Button>}
      />
      <FilterRow>
        <Select aria-label="Kỳ đánh giá" value={period} onChange={(e) => setF({ period: e.target.value || null })} className="h-11 font-semibold lg:w-auto">
          {(v?.periods ?? []).map((p) => <option key={p.code} value={p.code}>Kỳ đánh giá {periodLabel(p.code)}{p.state === "finalized" ? " · đã chốt" : " · đang mở"}</option>)}
        </Select>
        <span className="inline-flex h-11 items-center rounded-lg border border-border-strong bg-surface px-4 text-sm font-semibold text-navy" title="Cơ sở xếp hạng duy nhất được hỗ trợ">Cơ sở sau hoàn</span>
        <span className="inline-flex h-11 items-center rounded-lg border border-border-strong bg-surface px-4 text-sm font-semibold text-navy">{v?.configured ? "Đã cấu hình ngưỡng" : "Chưa phát hành"}</span>
      </FilterRow>
      <ApiState state={state}>
        {(d) => (
          <div className="space-y-5">
            <G2Card title="Cấu trúc cấp bậc đề xuất" actions={<Button icon={<Settings2 className="h-4 w-4" />} onClick={() => step.ensure(() => setConfigure(true))} disabledReason={can("policy.approve") ? null : "Chủ doanh nghiệp cấu hình ngưỡng; quản lý kênh chỉ xem mô phỏng"}>Cấu hình ngưỡng</Button>}>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                {d.rules.map((r) => (
                  <div key={r.tier} className="rounded-xl border border-border p-5">
                    <TierIcon rank={r.rank} />
                    <p className="mt-4 text-xl font-extrabold text-navy">{r.tier}</p>
                    <p className="mt-1 text-[15px] text-muted">{r.note ?? ""}</p>
                    <div className="mt-4">{r.configured ? <Badge label="Đã cấu hình ngưỡng" tone="info" /> : <Badge label="Ngưỡng chưa cấu hình" tone="warning" />}</div>
                    {r.configured ? <p className="mt-2 text-sm text-navy">Ngưỡng: <Money minor={r.min_basis_minor} /></p> : null}
                    <p className="mt-1 text-sm text-muted">Tỷ lệ theo cấp: {r.rate_bps === null ? "Theo chính sách đã ghim" : bpsLabel(r.rate_bps)}</p>
                    {r.bonus ? <p className="mt-1 text-sm text-muted">Thưởng mốc {r.bonus.rule_id}: <Money minor={r.bonus.amount_minor} /> · trần <Money minor={r.bonus.cap_minor} /></p> : null}
                  </div>
                ))}
              </div>
              {d.missing.length ? <p className="mt-4 text-sm text-warning">{d.missing.join(" · ")}. Chỉ xem mô phỏng; chưa chốt cấp được.</p> : null}
              <p className="mt-2 text-xs text-muted">Cấu hình hiện tại: <HashText hash={d.rules_hash} /></p>
            </G2Card>
            <G2Card title="Nguyên tắc áp dụng">
              <p className="text-xl font-extrabold text-navy">{d.principles.headline}</p>
              <p className="mt-2 text-[15px] text-muted">{d.principles.detail}</p>
              <p className="mt-2 text-sm text-muted">{d.principles.basis}</p>
              {!d.rate_applied_by_engine ? <p className="mt-2 text-sm text-muted">Tỷ lệ theo cấp (nếu cấu hình) chưa được engine ghim vào đơn; đơn vẫn dùng tỷ lệ của chính sách đã ghim.</p> : null}
            </G2Card>
            {sim ? (
              <G2Card title={`Mô phỏng ${periodLabel(sim.basis_period)} → áp dụng ${periodLabel(sim.applies_to_period)}`} actions={<Badge label={sim.period_state === "finalized" ? "Kỳ đã chốt" : "Kỳ chưa chốt"} tone={sim.period_state === "finalized" ? "success" : "warning"} />}>
                <DataTable columns={simCols} rows={sim.rows} rowKey={(r) => r.partner_code} caption="Mô phỏng xếp hạng" empty={<EmptyState title="Không có đối tác trong phạm vi" />} mobileCard={(r) => (
                  <div className="space-y-1"><p className="font-semibold text-navy">{r.partner_code} · {r.partner_name}</p><p className="text-muted">Cơ sở <Money minor={r.basis_minor} /> · {r.tier_label}</p></div>
                )} />
                <div className="mt-4 flex flex-wrap items-center gap-3">
                  <Button variant="primary" icon={<Lock className="h-4 w-4" />} loading={compute.pending} disabledReason={!(can("program.manage") || can("period.manage")) ? "Cần quyền quản lý chương trình hoặc kỳ đối soát" : !d.configured ? "Ngưỡng chưa cấu hình" : periodState !== "finalized" ? "Kỳ cơ sở chưa chốt" : null} onClick={async () => { const r = await compute.run(); if (r) { setComputed(r); toast.push({ tone: "success", title: `Đã chốt cấp ${periodLabel(r.basis_period)} cho ${periodLabel(r.applies_to_period)}` }); state.reload(); } }}>Chốt cấp kỳ {periodLabel(period)}</Button>
                  <span className="text-sm text-muted">{sim.note}</span>
                </div>
                {compute.error ? <div className="mt-3"><MissingList title="Chưa chốt được" items={[{ label: compute.error.message }, ...(((compute.error.details?.missing as string[]) ?? []).map((m) => ({ label: m })))]} /></div> : null}
              </G2Card>
            ) : null}
            {computed ? (
              <G2Card title="Kết quả chốt cấp">
                <ul className="divide-y divide-border text-sm">
                  {computed.results.map((r) => (
                    <li key={r.partner_code} className="py-2.5">
                      <span className="font-semibold text-navy">{r.partner_code}</span> · <Badge label={STATUS_LABEL[r.status] ?? r.status} tone={r.status === "adjusted" ? "warning" : "info"} /> {r.tier ? <b className="text-navy">{r.tier}</b> : null}
                      {r.note ? <p className="mt-1 text-muted">{r.note}</p> : null}
                    </li>
                  ))}
                </ul>
                <p className="mt-3 text-sm text-muted">{computed.note}</p>
              </G2Card>
            ) : null}
            <G2Card title="Cấp đã chốt và điều chỉnh">
              {d.assignments.length ? (
                <ul className="divide-y divide-border">
                  {d.assignments.map((a) => (
                    <li key={a.id} className="flex flex-wrap items-start justify-between gap-2 py-3 text-sm">
                      <div className="min-w-0">
                        <p className="font-semibold text-navy">{a.partner_code} · {a.partner_name}</p>
                        <p className="text-muted">Cơ sở {periodLabel(a.basis_period)} <Money minor={a.basis_minor} /> → áp dụng {periodLabel(a.applies_to_period)} · chốt <TimeText iso={a.locked_at} /></p>
                        {a.adjustment_note ? <p className="mt-1 text-warning">{a.adjustment_note}</p> : null}
                      </div>
                      <Badge label={a.tier} tone="info" />
                    </li>
                  ))}
                </ul>
              ) : <p className="text-sm text-muted">Chưa chốt cấp kỳ nào.</p>}
              {d.adjustments.length ? <p className="mt-3 text-sm text-muted">{d.adjustments.length} điều chỉnh do nguồn tới muộn đã ghi sang kỳ mở; không đổi cấp đã chốt và tỷ lệ đã ghim.</p> : null}
            </G2Card>
            <MetaBar meta={state.meta} onRefresh={state.reload} />
            <ConfigureDialog open={configure} onClose={() => setConfigure(false)} view={d} onDone={() => state.reload()} />
            {step.dialog}
          </div>
        )}
      </ApiState>
    </div>
  );
}
