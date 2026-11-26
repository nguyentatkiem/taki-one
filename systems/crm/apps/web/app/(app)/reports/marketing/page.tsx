"use client";
/**
 * M28 Nguồn lead và đóng góp marketing: UTM, chiến dịch, nguồn đầu, nguồn cuối trước lead, chi phí, doanh số, tiền thu.
 * Giao dịch chưa xác định nguồn để ở Chưa xác định; không phân bổ tuỳ ý. Không cộng các mô hình attribution với nhau.
 * Thiếu chi phí → Chưa đủ dữ liệu (AC22), không hiểu là 0.
 */
import * as React from "react";
import Link from "next/link";
import { Receipt } from "lucide-react";
import { Button, Card, EmptyState, HBarCompare, LoadingBlock, Notice, SegmentedControl, StatusBadge, Tabs } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { DrawerShell, KpiTile, MissingReasons, ReportFilterBar, SimpleTable, moneyFull, moneyText, useReportFilters, type Definition, type Filters } from "@/components/g6-report";
import { useApi, useUrlState } from "@/lib/api";
import { dateTime } from "@/lib/format";

interface SrcRow { key: string; label: string; kind: "campaign" | "utm" | "source" | "unknown"; channel: string | null; campaign_id: string | null; campaign_code: string | null; utm_campaign: string | null; leads: number; valid_leads: number; qualified: number; opportunities: number; won_count: number; closed_revenue: string; cash_collected: string | null; cost: string | null; cost_status: string; cost_reason: string | null; cost_synced_at: string | null; cpl: string | null; cpl_reason: string | null }
interface ModelView { label: string; attributed_revenue: string; unattributed_revenue: string; attributed_cash: string | null; unattributed_cash: string | null; rows: SrcRow[] }
interface Marketing {
  filters: Filters;
  scope_note: string;
  totals: { leads: number; valid_leads: number; invalid_leads: number; closed_revenue: string; won_count: number; cash_collected: string | null; cash_reason: string | null; cost_total: string | null; cpl: string | null; cpl_reason: string | null; cac: string | null; cac_reason: string | null; currency: string };
  models: { first: ModelView; last: ModelView };
  utm: { normalized: { source: string; medium: string; campaign: string }; has_utm: boolean; leads: number; raw_variants: Record<string, string>[] }[];
  connector: { ads: { status: string; last_sync_at: string | null } | null; finance: { status: string | null; last_sync_at: string | null } };
  notes: string[];
  definitions: Record<string, Definition>;
}
interface TxData { source: SrcRow; model: string; type: string; filters: Filters; total: Record<string, unknown>; rows: { id: string; code: string; name?: string | null; customer_name?: string | null; hidden: boolean; status?: string; valid?: boolean; qualified?: boolean; at: string; amount?: string | null; currency?: string; kind?: string; counted?: boolean; utm?: Record<string, string>; utm_norm?: Record<string, string>; href: string | null }[] }

type Model = "first" | "last";
type TxType = "revenue" | "leads" | "cash";

const COST_LABEL: Record<string, string> = { synced: "Đã đồng bộ", missing: "Chưa đủ dữ liệu", partial: "Thiếu một phần", not_connected: "Chưa kết nối", not_applicable: "Không áp dụng" };

export default function MarketingReportPage() {
  const { state, set, query } = useReportFilters();
  const [ms, setMs] = useUrlState({ model: "first" });
  const model = (ms.model === "last" ? "last" : "first") as Model;
  const st = useApi<Marketing>(`/reports/marketing${query}`);
  const [tx, setTx] = React.useState<{ source: string; type: TxType } | null>(null);
  const d = st.data;
  const view = d?.models[model];
  const openDefault = () => {
    if (!view) return;
    const r = view.rows.find((x) => Number(x.closed_revenue) > 0) ?? view.rows[0];
    if (r) setTx({ source: r.key, type: Number(r.closed_revenue) > 0 ? "revenue" : "leads" });
  };
  return (
    <div className="mx-auto max-w-[1280px]">
      <PageHeader code="M28" title="Nguồn lead và đóng góp marketing" subtitle="UTM · Theo quyền và phạm vi được cấp" actions={<Button variant="primary" size="lg" icon={<Receipt className="h-4 w-4" />} disabledReason={view && view.rows.length ? null : "Chưa có nguồn nào trong kỳ"} onClick={openDefault}>Xem giao dịch nguồn</Button>} />
      <ReportFilterBar state={state} set={set} filters={d?.filters ?? null} showTeam={false} extra={
        <div>
          <span className="mb-1 block text-xs font-semibold text-muted">Góc nhìn attribution</span>
          <SegmentedControl label="Mô hình attribution" value={model} onChange={(v) => setMs({ model: v })} options={[{ key: "first", label: "Nguồn đầu tiên" }, { key: "last", label: "Nguồn cuối trước lead" }]} />
        </div>
      } />
      <ApiState state={st}>
        {(m) => {
          const v = m.models[model];
          const cur = m.totals.currency;
          return (
            <div className="space-y-5">
              <MetaBar meta={st.meta} onRefresh={st.reload} label="Tính lúc" />
              <p className="text-sm text-muted">{m.scope_note}</p>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
                <KpiTile label="Lead hợp lệ" value={String(m.totals.valid_leads)} sub={`Trong kỳ và phạm vi nguồn · ${m.totals.invalid_leads} lead thiếu liên hệ không tính`} definition={m.definitions.valid_leads} />
                <KpiTile label="Doanh số có nguồn" value={moneyText(v.attributed_revenue, cur)} sub={`${model === "first" ? "Theo nguồn đầu tiên" : "Theo nguồn cuối trước lead"} · tổng kỳ ${moneyText(m.totals.closed_revenue, cur)}`} definition={m.definitions.attribution} />
                <KpiTile label="Chưa rõ nguồn" value={moneyText(v.unattributed_revenue, cur)} sub="Giữ riêng để đối soát, không phân bổ tuỳ ý" onOpen={v.rows.some((r) => r.key === "unknown") ? () => setTx({ source: "unknown", type: "revenue" }) : undefined} openLabel="Xem giao dịch" />
                <KpiTile label="CPL / CAC" value={m.totals.cpl ? moneyText(m.totals.cpl, cur) : "Chưa đủ dữ liệu"} sub={m.totals.cpl ? `CAC: ${m.totals.cac ? moneyText(m.totals.cac, cur) : "Chưa đủ dữ liệu"}` : "Thiếu dữ liệu chi phí"} missing={m.totals.cpl ? m.totals.cac_reason : m.totals.cpl_reason} definition={m.definitions.cpl} />
              </div>
              <MissingReasons reasons={st.meta?.missing_reasons} />

              <Card title={`${v.label} · ${m.filters.label}`} subtitle="Bấm vào một nguồn để xem giao dịch nguồn khớp tổng của dòng">
                {v.rows.some((r) => Number(r.closed_revenue) > 0) ? (
                  <HBarCompare summary={`Doanh số chốt theo ${v.label.toLowerCase()}`} format={(x) => moneyText(String(x), cur)} rows={v.rows.filter((r) => Number(r.closed_revenue) > 0).map((r) => ({ label: r.label, values: [{ key: "rev", label: "Doanh số", value: Number(r.closed_revenue), color: r.kind === "unknown" ? "var(--color-border-strong)" : "var(--color-primary)" }] }))} />
                ) : <EmptyState title="Chưa có doanh số chốt trong kỳ" description="Số lead và chi phí theo nguồn vẫn hiển thị ở bảng dưới." />}
                <div className="mt-5">
                  <SimpleTable caption={`Bảng nguồn lead theo ${v.label}`} rowKey={(r) => r.key} rows={v.rows} cols={[
                    { key: "src", header: "Nguồn", cell: (r) => <button type="button" onClick={() => setTx({ source: r.key, type: "leads" })} className="text-left font-semibold text-navy hover:text-primary hover:underline">{r.label}<span className="block text-xs font-normal text-muted">{[r.campaign_code, r.channel, r.utm_campaign ? `utm_campaign ${r.utm_campaign}` : null, r.kind === "unknown" ? "Direct hoặc mất nguồn" : null].filter(Boolean).join(" · ")}</span></button> },
                    { key: "l", header: "Lead", align: "right", cell: (r) => r.leads },
                    { key: "v", header: "Hợp lệ", align: "right", cell: (r) => r.valid_leads },
                    { key: "q", header: "Đủ điều kiện", align: "right", cell: (r) => r.qualified },
                    { key: "o", header: "Cơ hội", align: "right", cell: (r) => r.opportunities },
                    { key: "rev", header: "Doanh số chốt", align: "right", cell: (r) => <button type="button" onClick={() => setTx({ source: r.key, type: "revenue" })} className="hover:text-primary hover:underline">{moneyText(r.closed_revenue, cur)}</button> },
                    { key: "cash", header: "Tiền thu", align: "right", cell: (r) => r.cash_collected === null ? "Chưa kết nối" : <button type="button" onClick={() => setTx({ source: r.key, type: "cash" })} className="hover:text-primary hover:underline">{moneyText(r.cash_collected, cur)}</button> },
                    { key: "cost", header: "Chi phí", align: "right", cell: (r) => r.cost ? <span title={r.cost_synced_at ? `Đồng bộ ${dateTime(r.cost_synced_at)}` : undefined}>{moneyText(r.cost, cur)}</span> : <span className="text-muted" title={r.cost_reason ?? undefined}>{COST_LABEL[r.cost_status] ?? "Chưa có"}</span> },
                    { key: "cpl", header: "CPL", align: "right", cell: (r) => r.cpl ? moneyText(r.cpl, cur) : <span className="text-muted" title={r.cpl_reason ?? undefined}>{r.kind === "unknown" ? "Không áp dụng" : "Chưa đủ dữ liệu"}</span> }
                  ]} footer={<tr><td className="px-3 py-2 font-semibold text-navy">Tổng kỳ</td><td className="px-3 py-2 text-right font-semibold">{m.totals.leads}</td><td className="px-3 py-2 text-right font-semibold">{m.totals.valid_leads}</td><td /><td /><td className="px-3 py-2 text-right font-semibold tabular-nums">{moneyText(m.totals.closed_revenue, cur)}</td><td className="px-3 py-2 text-right font-semibold tabular-nums">{m.totals.cash_collected === null ? "Chưa kết nối" : moneyText(m.totals.cash_collected, cur)}</td><td className="px-3 py-2 text-right font-semibold tabular-nums">{m.totals.cost_total ? moneyText(m.totals.cost_total, cur) : "Chưa đủ dữ liệu"}</td><td className="px-3 py-2 text-right font-semibold">{m.totals.cpl ? moneyText(m.totals.cpl, cur) : "Chưa đủ dữ liệu"}</td></tr>} />
                </div>
                <Notice tone="warning" className="mt-4">{m.notes.join(" ")}</Notice>
              </Card>

              <Card title="UTM gốc và chuẩn hoá" subtitle="UTM được giữ nguyên kèm phiên bản chuẩn hoá (lead hợp lệ trong kỳ)">
                <SimpleTable caption="UTM gốc và chuẩn hoá" rowKey={(u) => `${u.normalized.source}|${u.normalized.medium}|${u.normalized.campaign}`} rows={m.utm} cols={[
                  { key: "n", header: "Chuẩn hoá (source / medium / campaign)", cell: (u) => u.has_utm ? <code className="rounded bg-subtle px-1.5 py-0.5 text-xs">{[u.normalized.source || "(trống)", u.normalized.medium || "(trống)", u.normalized.campaign || "(trống)"].join(" / ")}</code> : <span className="text-muted">Chưa có UTM</span> },
                  { key: "l", header: "Lead", align: "right", cell: (u) => u.leads },
                  { key: "r", header: "Giá trị gốc ghi nhận", cell: (u) => u.raw_variants.length ? <span className="flex flex-col gap-0.5">{u.raw_variants.slice(0, 3).map((x, i) => <code key={i} className="text-xs text-muted">{Object.entries(x).map(([k, val]) => `${k}=${val}`).join("&")}</code>)}</span> : <span className="text-muted">Không có</span> }
                ]} />
              </Card>
              <p className="text-xs text-muted">Kết nối Ads: {m.connector.ads ? `${m.connector.ads.status === "connected" ? "đã kết nối (mô phỏng)" : m.connector.ads.status}${m.connector.ads.last_sync_at ? ` · đồng bộ cuối ${dateTime(m.connector.ads.last_sync_at)}` : ""}` : "chưa cấu hình"} · Tài chính: {m.connector.finance.status ?? "chưa cấu hình"}{m.connector.finance.last_sync_at ? ` · đồng bộ cuối ${dateTime(m.connector.finance.last_sync_at)}` : ""}</p>
            </div>
          );
        }}
      </ApiState>
      <TxDrawer tx={tx} model={model} query={query} onClose={() => setTx(null)} onType={(t) => setTx((x) => (x ? { ...x, type: t } : x))} />
    </div>
  );
}

function TxDrawer({ tx, model, query, onClose, onType }: { tx: { source: string; type: TxType } | null; model: Model; query: string; onClose: () => void; onType: (t: TxType) => void }) {
  const st = useApi<TxData>(tx ? `/reports/marketing/transactions${query ? `${query}&` : "?"}source=${encodeURIComponent(tx.source)}&model=${model}&type=${tx.type}&limit=200` : null);
  const d = st.data;
  return (
    <DrawerShell open={Boolean(tx)} onClose={onClose} title={d ? `Giao dịch nguồn · ${d.source.label}` : "Giao dịch nguồn"}>
      {tx ? <Tabs<TxType> value={tx.type} onChange={onType} tabs={[{ key: "leads", label: "Lead" }, { key: "revenue", label: "Doanh số chốt" }, { key: "cash", label: "Tiền thu" }]} className="mb-4" /> : null}
      {st.error ? <p className="text-sm text-danger" role="alert">{st.error.message}</p> : !d ? <LoadingBlock rows={6} /> : (
        <div className="space-y-3">
          <p className="rounded-lg bg-primary-soft px-4 py-3 text-sm text-navy">
            {d.type === "leads" ? `${String(d.total.leads)} lead (${String(d.total.valid_leads)} hợp lệ, ${String(d.total.qualified)} đủ điều kiện)` : d.type === "revenue" ? `Doanh số chốt ${moneyFull(String(d.total.closed_revenue), d.filters.currency)} · ${String(d.total.won_count)} cơ hội thắng` : d.total.reason_null ? String(d.total.reason_null) : `Tiền thu ${moneyFull(String(d.total.cash_collected), d.filters.currency)}`}
            <span className="block text-xs text-muted">{model === "first" ? "Nguồn đầu tiên" : "Nguồn cuối trước lead"} · {d.filters.label} · {d.filters.tz} · khớp tổng của dòng</span>
          </p>
          {d.rows.length ? (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {d.rows.map((r) => (
                <li key={r.id} className="flex items-start justify-between gap-3 px-3 py-2.5 text-sm">
                  <div className="min-w-0">
                    <p className="font-semibold text-navy">{r.href ? <Link href={r.href} className="hover:underline">{r.code}</Link> : r.code}{r.hidden ? null : r.name || r.customer_name ? ` · ${r.name ?? r.customer_name}` : null}</p>
                    <p className="text-muted">{[dateTime(r.at), r.kind === "refunded" ? "Hoàn tiền" : null, r.valid === false ? "Thiếu liên hệ (không hợp lệ)" : null, r.qualified ? "Đủ điều kiện" : null, r.hidden ? "Chi tiết ẩn theo quyền" : null].filter(Boolean).join(" · ")}</p>
                    {r.utm && Object.keys(r.utm).length ? <code className="text-xs text-muted">{Object.entries(r.utm).map(([k, v]) => `${k}=${v}`).join("&")}</code> : null}
                  </div>
                  {r.amount !== undefined ? <span className={`shrink-0 font-semibold tabular-nums ${r.counted === false ? "text-muted line-through" : "text-navy"}`}>{moneyFull(r.amount ?? null, r.currency)}</span> : r.status ? <StatusBadge tone="neutral">{r.status}</StatusBadge> : null}
                </li>
              ))}
            </ul>
          ) : <EmptyState title="Không có giao dịch nguồn" description="Dòng này chưa phát sinh bản ghi loại đang chọn trong kỳ." />}
        </div>
      )}
    </DrawerShell>
  );
}
