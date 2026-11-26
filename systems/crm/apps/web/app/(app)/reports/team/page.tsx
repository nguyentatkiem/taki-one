"use client";
/**
 * M27 Hiệu suất đội sales: mục tiêu, doanh số, tỷ lệ thắng, SLA, cơ hội tồn, chất lượng dữ liệu, tải lead. Hành động chính: Xem nguyên nhân.
 * So sánh cùng kỳ trước, cùng định nghĩa. Không đánh giá nhân sự chỉ bằng số cuộc gọi hoặc số tin nhắn (báo cáo không có các số đó).
 */
import * as React from "react";
import Link from "next/link";
import { Search } from "lucide-react";
import { Button, Card, EmptyState, HBarCompare, LoadingBlock, Notice, StatusBadge } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { PersonLabel, type MemberLite } from "@/components/common";
import { DrawerShell, KpiTile, MissingReasons, ReportFilterBar, SimpleTable, moneyFull, moneyText, pctText, ratioText, useReportFilters, type Definition, type Filters, type Ratio, type TeamOpt } from "@/components/g6-report";
import { useApi } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { dateTime } from "@/lib/format";

interface Summary {
  target: string | null; target_reason: string | null; closed_revenue: string; won_count: number; attainment: number | null; prev_closed_revenue: string;
  win_rate: Ratio; prev_win_rate: Ratio; lead_sla: Ratio; first_attempt: Ratio; connected: Ratio; response_median_minutes: number | null; response_count: number; awaiting_first_attempt: number;
  aged: number; missing_next_step: number; missing_decision_maker: number; open_opportunities: number; lead_load: { open: number; capacity: number | null; ratio: number | null };
}
interface TeamReport {
  filters: Filters;
  compare: { period: string; label: string; note: string };
  teams: TeamOpt[];
  totals: Summary;
  members: (Summary & { member: MemberLite | null; support: { key: string; label: string; href: string }[] })[];
  stage_age_limit_days: number;
  notes: string[];
  definitions: Record<string, Definition>;
}
interface Causes { member: MemberLite | null; metric: string; label: string; definition: string; filters: Filters; summary: Record<string, unknown>; rows: { id: string; code: string; title: string; detail?: string; amount?: string | null; currency?: string; at?: string | null; met?: boolean; outcome?: string; href: string }[]; notes: string[] }

function minutesText(m: number | null): string {
  if (m === null) return "Chưa có dữ liệu";
  if (m < 60) return `${m} phút`;
  return `${Math.floor(m / 60)} giờ ${m % 60} phút`;
}

export default function TeamReportPage() {
  const { state, set, query } = useReportFilters();
  const st = useApi<TeamReport>(`/reports/team${query}`);
  const [cause, setCause] = React.useState<{ member: string; metric: string } | null>(null);
  useRealtime(["opportunity.updated", "lead.updated", "lead.assigned"], () => st.reload());
  const d = st.data;
  const defaultCause = () => {
    if (!d?.members.length) return;
    const m = [...d.members].sort((a, b) => b.support.length - a.support.length)[0];
    setCause({ member: m.member!.id, metric: "support" });
  };
  const cell = (memberId: string | undefined, metric: string, text: React.ReactNode, label: string) => memberId ? <button type="button" onClick={() => setCause({ member: memberId, metric })} className="text-right font-medium text-navy hover:text-primary hover:underline" aria-label={`Xem nguyên nhân ${label}`}>{text}</button> : text;
  return (
    <div className="mx-auto max-w-[1280px]">
      <PageHeader code="M27" title="Hiệu suất đội sales" subtitle="Mục tiêu · Theo quyền và phạm vi được cấp" actions={<Button variant="primary" size="lg" icon={<Search className="h-4 w-4" />} disabledReason={d && d.members.length ? null : "Chưa có thành viên trong phạm vi"} onClick={defaultCause}>Xem nguyên nhân</Button>} />
      <ReportFilterBar state={state} set={set} filters={d?.filters ?? null} teams={d?.teams} />
      <ApiState state={st}>
        {(r) => {
          const t = r.totals;
          const cur = r.filters.currency;
          return (
            <div className="space-y-5">
              <MetaBar meta={st.meta} onRefresh={st.reload} label="Tính lúc" />
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
                <KpiTile label="Doanh số chốt" value={moneyText(t.closed_revenue, cur)} sub={`${r.filters.label} · ${r.compare.label}: ${moneyText(t.prev_closed_revenue, cur)}`} definition={r.definitions.closed_revenue} />
                <KpiTile label="Tỷ lệ thắng" value={t.win_rate.value === null ? "Chưa có dữ liệu" : pctText(t.win_rate.value)} sub={t.win_rate.denominator ? `${t.win_rate.numerator} thắng / ${t.win_rate.denominator} đã đóng · kỳ trước ${ratioText(t.prev_win_rate)}` : `Kỳ trước ${ratioText(t.prev_win_rate)}`} definition={r.definitions.win_rate} />
                <KpiTile label="Nhận lead đúng hạn" value={t.lead_sla.value === null ? "Chưa có dữ liệu" : pctText(t.lead_sla.value)} sub={`${t.lead_sla.numerator} / ${t.lead_sla.denominator} lead đến hạn`} definition={r.definitions.lead_sla} />
                <KpiTile label="Thiếu bước tiếp" value={String(t.missing_next_step)} sub={`Trên ${t.open_opportunities} cơ hội đang mở`} tone={t.missing_next_step ? "warn" : "neutral"} definition={r.definitions.data_quality} />
              </div>
              <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
                {[
                  { l: "Liên hệ đầu đúng hạn", v: ratioText(t.first_attempt) },
                  { l: "Kết nối được", v: ratioText(t.connected) },
                  { l: "Trung vị phản hồi", v: `${minutesText(t.response_median_minutes)}${t.response_count ? ` (${t.response_count} lead)` : ""}` },
                  { l: `Cơ hội tồn quá ${r.stage_age_limit_days} ngày`, v: String(t.aged) },
                  { l: "Thiếu người quyết định", v: String(t.missing_decision_maker) },
                  { l: "Tải lead", v: t.lead_load.capacity ? `${t.lead_load.open} / ${t.lead_load.capacity}` : `${t.lead_load.open} lead mở` }
                ].map((x) => <div key={x.l} className="rounded-lg border border-border bg-surface p-3 shadow-card"><p className="text-xs text-muted">{x.l}</p><p className="mt-1 text-sm font-bold text-navy">{x.v}</p></div>)}
              </div>
              <MissingReasons reasons={st.meta?.missing_reasons} />

              <Card title="Hiệu suất theo người" subtitle="Bấm vào số để xem bản ghi nguồn (Xem nguyên nhân)">
                {r.members.length ? (
                  <>
                    <HBarCompare summary="Doanh số chốt so với mục tiêu theo người" format={(v) => moneyText(String(v), cur)} rows={r.members.map((m) => ({ label: m.member?.display_name ?? "", values: [{ key: "rev", label: "Doanh số", value: Number(m.closed_revenue), color: "var(--color-primary)" }, ...(m.target ? [{ key: "tg", label: "Mục tiêu", value: Number(m.target), color: "var(--color-border-strong)" }] : [])] }))} />
                    <div className="mt-5">
                      <SimpleTable caption="Bảng hiệu suất đội sales" rowKey={(m) => m.member?.id ?? ""} rows={r.members} cols={[
                        { key: "m", header: "Nhân viên", cell: (m) => <PersonLabel member={m.member} size={28} /> },
                        { key: "rev", header: "Doanh số chốt", align: "right", cell: (m) => cell(m.member?.id, "closed_revenue", moneyText(m.closed_revenue, cur), "doanh số") },
                        { key: "tg", header: "Mục tiêu", align: "right", cell: (m) => (m.target ? moneyText(m.target, cur) : <span className="text-muted">Chưa đặt</span>) },
                        { key: "att", header: "Hoàn thành", align: "right", cell: (m) => pctText(m.attainment, "Chưa có dữ liệu") },
                        { key: "win", header: "Tỷ lệ thắng", align: "right", cell: (m) => cell(m.member?.id, "win_rate", m.win_rate.denominator ? `${pctText(m.win_rate.value)} (${m.win_rate.numerator}/${m.win_rate.denominator})` : "Chưa có dữ liệu", "tỷ lệ thắng") },
                        { key: "sla", header: "SLA nhận lead", align: "right", cell: (m) => cell(m.member?.id, "lead_sla", m.lead_sla.denominator ? `${m.lead_sla.numerator} / ${m.lead_sla.denominator}` : "Chưa có dữ liệu", "SLA nhận lead") },
                        { key: "fa", header: "Liên hệ đầu đúng hạn", align: "right", cell: (m) => cell(m.member?.id, "first_attempt", m.first_attempt.denominator ? `${m.first_attempt.numerator} / ${m.first_attempt.denominator}` : "Chưa có dữ liệu", "liên hệ đầu") },
                        { key: "cn", header: "Kết nối", align: "right", cell: (m) => cell(m.member?.id, "connected", m.connected.denominator ? `${m.connected.numerator} / ${m.connected.denominator}` : "Chưa có dữ liệu", "kết nối") },
                        { key: "rt", header: "Trung vị phản hồi", align: "right", cell: (m) => cell(m.member?.id, "response_time", minutesText(m.response_median_minutes), "thời gian phản hồi") },
                        { key: "aged", header: "Cơ hội tồn", align: "right", cell: (m) => cell(m.member?.id, "aged", m.aged, "cơ hội tồn") },
                        { key: "dq", header: "Thiếu bước tiếp / người quyết định", align: "right", cell: (m) => <span>{cell(m.member?.id, "missing_next_step", m.missing_next_step, "thiếu bước tiếp")} / {cell(m.member?.id, "missing_decision_maker", m.missing_decision_maker, "thiếu người quyết định")}</span> },
                        { key: "load", header: "Tải lead", align: "right", cell: (m) => cell(m.member?.id, "lead_load", m.lead_load.capacity ? `${m.lead_load.open} / ${m.lead_load.capacity}` : m.lead_load.open, "tải lead") },
                        { key: "sp", header: "Cần hỗ trợ", cell: (m) => m.support.length ? <span className="flex flex-col gap-0.5">{m.support.slice(0, 3).map((s) => <Link key={s.key} href={s.href} className="text-primary hover:underline">{s.label}</Link>)}{m.support.length > 3 ? <button type="button" className="text-left text-xs text-muted hover:underline" onClick={() => setCause({ member: m.member!.id, metric: "support" })}>+{m.support.length - 3} mục khác</button> : null}</span> : <span className="text-muted">Không</span> }
                      ]} />
                    </div>
                  </>
                ) : <EmptyState title="Không có thành viên trong phạm vi" />}
                <Notice className="mt-5">{r.notes.join(" ")}</Notice>
                <p className="mt-3 text-xs text-muted">Bộ lọc: {r.teams.find((x) => x.id === r.filters.team)?.name ?? (r.filters.level === "self" ? "Cá nhân" : r.filters.level === "team" ? "Đội phụ trách" : "Toàn doanh nghiệp")} · {r.filters.label} · {r.filters.tz} · Giá trị trước thuế · So sánh {r.compare.label} ({r.compare.note})</p>
              </Card>
            </div>
          );
        }}
      </ApiState>
      <CausesDrawer cause={cause} query={query} onClose={() => setCause(null)} />
    </div>
  );
}

function CausesDrawer({ cause, query, onClose }: { cause: { member: string; metric: string } | null; query: string; onClose: () => void }) {
  const st = useApi<Causes>(cause ? `/reports/team/causes${query ? `${query}&` : "?"}member=${encodeURIComponent(cause.member)}&metric=${encodeURIComponent(cause.metric)}` : null);
  const c = st.data;
  return (
    <DrawerShell open={Boolean(cause)} onClose={onClose} title={c ? `${c.label} · ${c.member?.display_name ?? ""}` : "Xem nguyên nhân"}>
      {st.error ? <p className="text-sm text-danger" role="alert">{st.error.message}</p> : !c ? <LoadingBlock rows={6} /> : (
        <div className="space-y-4">
          <p className="text-sm text-muted">{c.definition}</p>
          <p className="rounded-lg bg-primary-soft px-4 py-3 text-sm text-navy">{summaryText(c)} · {c.filters.label} · {c.filters.tz}</p>
          {c.rows.length ? (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {c.rows.map((x) => (
                <li key={x.id} className="flex items-start justify-between gap-3 px-3 py-2.5 text-sm">
                  <div className="min-w-0">
                    <Link href={x.href} className="font-semibold text-navy hover:underline">{x.code} · {x.title}</Link>
                    <p className="text-muted">{[x.detail, x.at ? dateTime(x.at) : null].filter(Boolean).join(" · ")}</p>
                  </div>
                  <div className="shrink-0 text-right">
                    {x.amount !== undefined ? <span className="font-semibold tabular-nums text-navy">{moneyFull(x.amount ?? null, x.currency)}</span> : null}
                    {x.met !== undefined ? <StatusBadge tone={x.met ? "success" : "danger"}>{x.met ? "Đạt" : "Chưa đạt"}</StatusBadge> : null}
                    {x.outcome ? <StatusBadge tone={x.outcome === "won" ? "success" : "danger"}>{x.outcome === "won" ? "Thắng" : "Mất"}</StatusBadge> : null}
                  </div>
                </li>
              ))}
            </ul>
          ) : <EmptyState title="Không có bản ghi nguồn" description="Chỉ số này chưa có dữ liệu phát sinh trong kỳ và phạm vi đang chọn." />}
          <p className="text-xs text-muted">{c.notes[0]}</p>
        </div>
      )}
    </DrawerShell>
  );
}

function summaryText(c: Causes): string {
  const s = c.summary as Record<string, any>;
  if ("denominator" in s) return s.denominator ? `${pctText(s.value)} (${s.numerator}/${s.denominator})` : "Chưa có dữ liệu";
  if ("median_minutes" in s) return `Trung vị ${minutesText(s.median_minutes)} trên ${s.count} lead${s.awaiting_first_attempt ? `, ${s.awaiting_first_attempt} lead chưa có nỗ lực liên hệ` : ""}`;
  if ("open" in s) return `${s.open} lead đang mở${s.capacity ? ` / hạn mức ${s.capacity}` : ""}`;
  if ("value" in s) return `Tổng ${moneyFull(s.value)} · ${s.count} cơ hội thắng`;
  return `${s.count ?? c.rows.length} bản ghi`;
}
