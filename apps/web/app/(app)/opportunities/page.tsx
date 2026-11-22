"use client";
/**
 * S12 Khoảng trống và cơ hội SEO (docs/spec/ui/SEO_12.jpg). Tổng quan, bản đồ giá trị/nỗ lực, panel "Điểm ưu tiên
 * nội bộ" (server tính lại bằng priorityScore), danh sách có lọc; chấp nhận/lên kế hoạch tạo công việc có owner +
 * acceptance; bỏ qua bắt buộc lý do; ?id= mở sẵn panel (liên kết từ S01). Score không phải xác suất lên hạng.
 */
import * as React from "react";
import Link from "next/link";
import { CalendarPlus, Check, RefreshCcw, RotateCcw, UserPlus, X } from "lucide-react";
import { Button, Card, ConfirmDialog, DataTable, EmptyState, MetricCard, Notice, StatusBadge, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { DecisionDialog, OPP_STATUS, OPP_STATUS_TONE, OPP_TYPE, OppSummary, QuadrantChart, ScorePanel, levelBadge, type OppList, type Opportunity } from "@/components/g2-opportunities";
import { ConfidenceBadge, FilterSelect, SiteSelect, dec } from "@/components/g2-shared";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { number } from "@/lib/format";
import { useSession } from "@/lib/session";

const DEFAULTS = { site_id: "", status: "", type: "", confidence: "", sort: "-score", id: "" };

export default function OpportunitiesPage() {
  const { can } = useSession();
  const toast = useToast();
  const [f, setF] = useUrlState(DEFAULTS);
  const [dialog, setDialog] = React.useState<null | "accept" | "plan" | "reject">(null);
  const state = useApi<OppList>(`/opportunities${qs({ site_id: f.site_id, status: f.status, type: f.type, confidence: f.confidence, sort: f.sort })}`);
  const detail = useApi<Opportunity>(f.id && state.data && !state.data.items.some((o) => o.id === f.id) ? `/opportunities/${f.id}` : null);
  const canManage = can("roadmap.manage");
  const d = state.data;
  const selected: Opportunity | null = (d?.items.find((o) => o.id === f.id) ?? detail.data ?? (f.id ? null : d?.items[0])) ?? null;
  const patch = useAction(async (key, o: Opportunity, action: string, reason?: string) => (await api.patch<Opportunity>(`/opportunities/${o.id}`, { expected_version: o.version, action, ...(reason ? { reason } : {}) }, key)).data);
  const reload = () => { state.reload(); detail.reload(); };
  const deny = (o: Opportunity | null, allowed: string[]) => (!canManage ? "Cần quyền quản lý lộ trình" : !o ? "Chọn một cơ hội trước" : !allowed.includes(o.status) ? `Không áp dụng khi cơ hội ${OPP_STATUS[o.status]?.toLowerCase() ?? o.status}` : null);

  return (
    <div className="space-y-5">
      <PageHeader
        title="Khoảng trống và cơ hội SEO"
        subtitle="Ưu tiên cơ hội dựa trên phù hợp kinh doanh và bằng chứng."
        actions={
          <>
            <Button icon={<CalendarPlus className="h-4 w-4" />} variant="primary" onClick={() => setDialog("plan")} disabledReason={deny(selected, ["open"])}>Tạo kế hoạch</Button>
            <Link href="/roadmap" className="text-sm font-semibold text-primary">Mở lộ trình</Link>
          </>
        }
      />
      <MetaBar meta={state.meta} onRefresh={reload} />
      <ApiState state={state}>
        {(data) => (
          <>
            <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
              <Card title="Tổng quan khoảng trống">
                <div className="grid grid-cols-2 gap-3">
                  <MetricCard label="Đang mở" value={number(data.summary.open)} source={`${number(data.summary.total)} cơ hội`} />
                  <MetricCard label="Cần review" value={number(data.summary.needs_review)} source="Thiếu thành phần điểm" />
                  <MetricCard label="Đã chấp nhận / kế hoạch" value={`${data.summary.accepted} / ${data.summary.planned}`} source={`${data.summary.rejected} đã bỏ qua`} />
                  <MetricCard label="Intent mua, volume thấp" value={number(data.summary.keep_low_volume_buy_intent)} source="Giữ lại, không tự loại" />
                </div>
                <p className="mb-1 mt-3 text-xs font-semibold text-navy">Đối thủ tham chiếu (doanh nghiệp xác nhận)</p>
                <div className="flex flex-wrap gap-1.5">{data.competitors.length ? data.competitors.map((c) => <StatusBadge key={c.domain} tone="neutral" icon={false}>{c.domain}</StatusBadge>) : <span className="text-xs text-muted">Chưa có</span>}</div>
              </Card>
              <Card title="Bản đồ cơ hội theo giá trị kinh doanh / nỗ lực">
                <QuadrantChart items={data.items} selectedId={selected?.id ?? null} onSelect={(id) => setF({ id })} />
              </Card>
              <Card title="Điểm ưu tiên nội bộ" subtitle={selected ? selected.title : undefined}>
                {selected ? <ScorePanel o={selected} model={data.model} /> : detail.loading ? <p className="text-sm text-muted">Đang tải cơ hội...</p> : <EmptyState title="Chọn một cơ hội" description={f.id ? "Không tìm thấy cơ hội trong dự án đang chọn" : undefined} />}
              </Card>
            </div>

            <Card title={`Danh sách cơ hội (${data.items.length})`} actions={
              <div className="flex flex-wrap gap-2">
                <Button size="sm" icon={<RefreshCcw className="h-4 w-4" />} loading={patch.pending} disabledReason={deny(selected, ["open", "accepted", "planned", "rejected", "done"])} onClick={() => selected && patch.run(selected, "rescore").then((r) => { if (r) { toast.push({ tone: "success", title: "Đã chấm lại", detail: `Score ${r.score === null ? "N/A" : dec(r.score * 100, 1)} · ${r.confidence_label}` }); reload(); } })}>Chấm lại</Button>
                <Button size="sm" variant="primary" icon={<UserPlus className="h-4 w-4" />} onClick={() => setDialog("accept")} disabledReason={deny(selected, ["open"])}>Giao việc</Button>
                <Button size="sm" icon={<Check className="h-4 w-4" />} onClick={() => setDialog("accept")} disabledReason={deny(selected, ["open"])}>Chấp nhận</Button>
                <Button size="sm" icon={<X className="h-4 w-4" />} onClick={() => setDialog("reject")} disabledReason={deny(selected, ["open", "accepted", "planned"])}>Bỏ qua có lý do</Button>
                <Button size="sm" variant="ghost" icon={<RotateCcw className="h-4 w-4" />} loading={patch.pending} disabledReason={deny(selected, ["rejected"])} onClick={() => selected && patch.run(selected, "reopen", "Đánh giá lại sau khi dữ liệu thay đổi").then((r) => { if (r) { toast.push({ tone: "success", title: "Đã mở lại để đánh giá" }); reload(); } })}>Mở lại</Button>
              </div>
            }>
              <div className="mb-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <SiteSelect value={f.site_id} onChange={(v) => setF({ site_id: v || null, id: null })} />
                <FilterSelect label="Trạng thái" value={f.status} onChange={(v) => setF({ status: v || null })} options={Object.entries(OPP_STATUS).map(([v, l]) => ({ value: v, label: l }))} />
                <FilterSelect label="Loại" value={f.type} onChange={(v) => setF({ type: v || null })} options={Object.keys(data.summary.by_type).map((t) => ({ value: t, label: OPP_TYPE[t] ?? t }))} />
                <FilterSelect label="Độ tin cậy" value={f.confidence} onChange={(v) => setF({ confidence: v || null })} options={[{ value: "high", label: "Cao" }, { value: "medium", label: "Trung bình" }, { value: "needs_review", label: "Cần review" }]} />
              </div>
              <DataTable<Opportunity>
                caption="Danh sách cơ hội"
                rows={data.items}
                rowKey={(o) => o.id}
                sort={f.sort}
                onSortChange={(s) => setF({ sort: s })}
                onRowClick={(o) => setF({ id: o.id })}
                empty={<EmptyState title="Không có cơ hội trong bộ lọc" />}
                columns={[
                  { key: "title", header: "Cơ hội", sortable: true, sticky: true, cell: (o) => <span className={o.id === selected?.id ? "font-bold text-primary" : "font-semibold text-navy"}>{o.title}<span className="block max-w-[340px] truncate text-xs font-normal text-muted">{o.explanation}</span>{o.keep_low_volume_buy_intent ? <StatusBadge tone="info" icon={false} className="mt-1">Intent mua, giữ dù volume thấp</StatusBadge> : null}</span> },
                  { key: "type", header: "Khoảng trống", cell: (o) => <StatusBadge tone="info" icon={false}>{OPP_TYPE[o.type] ?? o.type}</StatusBadge> },
                  { key: "fit", header: "Giá trị KD", cell: (o) => levelBadge(o.factors.business_fit ?? null) },
                  { key: "evidence", header: "Bằng chứng", cell: (o) => (o.factors.evidence === null || o.factors.evidence === undefined ? <StatusBadge tone="warning" icon={false}>Thiếu</StatusBadge> : <span className="text-xs">{dec(o.factors.evidence)} · {o.evidence.length} nguồn</span>) },
                  { key: "demand", header: "Nhu cầu", hideable: true, cell: (o) => (o.factors.demand === null || o.factors.demand === undefined ? <span className="text-xs text-muted">N/A</span> : levelBadge(o.factors.demand)) },
                  { key: "effort_hours", header: "Nỗ lực", sortable: true, cell: (o) => <span className="flex flex-col items-start gap-0.5">{levelBadge(o.factors.effort ?? null, true)}<span className="text-[11px] text-muted">{o.effort_hours === null ? "N/A" : `${o.effort_hours} giờ`}</span></span> },
                  { key: "score", header: "Score", sortable: true, align: "right", cell: (o) => <button type="button" className="font-bold tabular-nums text-primary hover:underline" onClick={(e) => { e.stopPropagation(); setF({ id: o.id }); }} aria-label={`Xem thành phần điểm của ${o.title}`}>{o.score === null ? "N/A" : dec(o.score * 100, 1)}</button> },
                  { key: "confidence", header: "Độ tin cậy", cell: (o) => <ConfidenceBadge value={o.confidence} label={o.confidence_label} /> },
                  { key: "status", header: "Trạng thái", cell: (o) => <StatusBadge tone={OPP_STATUS_TONE[o.status] ?? "neutral"}>{OPP_STATUS[o.status] ?? o.status}</StatusBadge> }
                ]}
                mobileCard={(o) => (
                  <div className="space-y-1">
                    <p className="font-semibold text-navy">{o.title}</p>
                    <p className="text-xs text-muted">{OPP_TYPE[o.type]} · Score {o.score === null ? "N/A" : dec(o.score * 100, 1)} · {OPP_STATUS[o.status]}</p>
                    <ConfidenceBadge value={o.confidence} label={o.confidence_label} />
                  </div>
                )}
                footer={{ total: data.items.length, source: `Model ${data.model.version}, tính lại phía server` }}
              />
            </Card>

            {selected ? (
              <Card title="Chi tiết cơ hội" subtitle={selected.title}>
                <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                  <OppSummary o={selected} />
                  <div>
                    <h3 className="mb-2 text-sm font-bold text-navy">Công việc liên kết</h3>
                    {selected.work_items.length ? (
                      <ul className="space-y-1 text-sm">{selected.work_items.map((w) => <li key={w.id}><Link className="font-semibold text-primary" href={`/roadmap?id=${w.id}`}>{w.title}</Link> <span className="text-xs text-muted">· {w.state} · {w.owner_name ?? "chưa có người"} · hạn {w.due_date ?? "N/A"}</span></li>)}</ul>
                    ) : <p className="text-sm text-muted">Chưa có công việc. Chấp nhận để giao việc.</p>}
                  </div>
                </div>
              </Card>
            ) : null}

            <Notice tone="info">Score là thứ tự nội bộ, không là xác suất lên hạng. Ưu tiên dựa trên phù hợp kinh doanh và bằng chứng; thiếu thành phần làm giảm độ tin cậy chứ không thành 0.</Notice>

            <DecisionDialog o={selected} mode={dialog === "plan" ? "plan" : "accept"} members={data.members} agents={data.agents} open={dialog === "accept" || dialog === "plan"} onClose={() => setDialog(null)} onDone={reload} />
            <ConfirmDialog open={dialog === "reject"} onClose={() => setDialog(null)} title="Bỏ qua cơ hội" tone="warning" requireReason confirmLabel="Bỏ qua" loading={patch.pending}
              description={selected ? <span>Bỏ qua "{selected.title}". Lý do được lưu; có thể mở lại khi dữ liệu thay đổi.</span> : null}
              onConfirm={(reason) => selected && patch.run(selected, "reject", reason).then((r) => { if (r) { toast.push({ tone: "success", title: "Đã bỏ qua cơ hội" }); setDialog(null); reload(); } })} />
          </>
        )}
      </ApiState>
    </div>
  );
}
