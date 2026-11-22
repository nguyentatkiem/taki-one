"use client";
/**
 * S10 Bản đồ chủ đề và thực thể (docs/spec/ui/SEO_10.jpg). Đồ thị theo cột pillar → hỗ trợ → thực thể → URL,
 * bảng thay thế cho trình đọc màn hình/di động, chi tiết node, ma trận coverage nội bộ theo cụm hỗ trợ.
 * Coverage phản ánh kế hoạch nội bộ, không phải điểm uy tín Google; mỗi locale/intent một URL chính.
 */
import * as React from "react";
import Link from "next/link";
import { FileText, Link2, Plus, Radar, Table2 } from "lucide-react";
import { Button, Card, EmptyState, MetricCard, Notice, ProgressBar, StatusBadge } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { AddTopicDialog, GraphLegend, LinkUrlDialog, NodeInspector, TopicGraph, TopicTable, TYPE_LABEL, type TopicGraphData } from "@/components/g2-topics";
import { FilterSelect, IntentBadge, SiteSelect } from "@/components/g2-shared";
import { qs, useApi, useUrlState } from "@/lib/api";
import { number, percent } from "@/lib/format";
import { useSession } from "@/lib/session";

const DEFAULTS = { site_id: "", locale: "", id: "", gaps: "", view: "" };

export default function TopicsPage() {
  const { can, session } = useSession();
  const [f, setF] = useUrlState(DEFAULTS);
  const [dialog, setDialog] = React.useState<null | "add" | "url">(null);
  const state = useApi<TopicGraphData>(`/topic-graph${qs({ site_id: f.site_id, locale: f.locale })}`);
  const canManage = can("topic.manage");
  const d = state.data;
  const selected = d ? d.nodes.find((n) => n.id === f.id) ?? d.nodes.find((n) => n.type === "pillar") ?? d.nodes[0] ?? null : null;
  const siteId = f.site_id || session?.current?.sites[0]?.id || "";
  const showTable = f.view === "table";

  return (
    <div className="space-y-5">
      <PageHeader
        title="Bản đồ chủ đề và thực thể"
        subtitle="Xây pillar, cluster, entity và URL map theo nhu cầu."
        actions={
          <>
            <Button variant="primary" icon={<Plus className="h-4 w-4" />} onClick={() => setDialog("add")} disabledReason={canManage ? (d ? null : "Đang tải dữ liệu") : "Cần quyền quản lý chủ đề"}>Thêm chủ đề</Button>
            <Button icon={<Link2 className="h-4 w-4" />} onClick={() => setDialog("url")} disabledReason={!canManage ? "Cần quyền quản lý chủ đề" : selected ? null : "Chọn một node trước"}>Gắn URL</Button>
            <Button icon={<Radar className="h-4 w-4" />} aria-pressed={f.gaps === "1"} onClick={() => setF({ gaps: f.gaps === "1" ? null : "1" })}>{f.gaps === "1" ? "Xem toàn bộ" : "Xem khoảng trống"}</Button>
            {selected ? (
              <Link href={`/briefs?topic_id=${selected.id}`}><Button icon={<FileText className="h-4 w-4" />}>Tạo brief</Button></Link>
            ) : <Button icon={<FileText className="h-4 w-4" />} disabledReason="Chọn một node để tạo brief">Tạo brief</Button>}
          </>
        }
      />
      <MetaBar meta={state.meta} onRefresh={state.reload} />
      <ApiState state={state}>
        {(data) => (
          <>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <SiteSelect value={f.site_id} onChange={(v) => setF({ site_id: v || null, id: null })} />
              <FilterSelect label="Locale" value={f.locale} onChange={(v) => setF({ locale: v || null, id: null })} options={data.locales.map((l) => ({ value: l, label: l }))} allLabel={`Mặc định (${data.locale})`} />
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-5">
              <MetricCard label="Tổng chủ đề" value={number(data.summary.topics)} source={`${data.summary.pillars} pillar · ${data.summary.supporting} hỗ trợ`} />
              <MetricCard label="Thực thể" value={number(data.summary.entities)} source="Node loại thực thể" />
              <MetricCard label="URL đã gắn" value={number(data.summary.urls_mapped)} source={`${data.missing_primary.length} pillar/hỗ trợ chưa có URL chính`} />
              <MetricCard label="Coverage nội bộ" value={percent(data.coverage.coverage_plan)} source="Kế hoạch nội bộ, không phải điểm uy tín Google" definition={{ formula: data.coverage.definition }} />
              <MetricCard label="Khoảng trống" value={number(data.summary.gaps)} source="Node còn thiếu nội dung" />
            </div>
            {data.primary_conflicts.length ? (
              <Notice tone="warning" title="URL chính trùng giữa nhiều chủ đề">
                {data.primary_conflicts.map((c) => <p key={c.url} className="text-sm">{c.message}: {c.names.join(", ")} ({c.url})</p>)}
              </Notice>
            ) : null}

            <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
              <Card title="Bản đồ chủ đề (Topical Map)" className="xl:col-span-2" actions={<Button size="sm" variant="ghost" icon={<Table2 className="h-4 w-4" />} onClick={() => setF({ view: showTable ? null : "table" })}>{showTable ? "Dạng đồ thị" : "Dạng bảng"}</Button>}>
                <GraphLegend />
                {data.nodes.length ? (
                  <>
                    <div className={showTable ? "hidden" : "mt-3 hidden overflow-x-auto md:block"}>
                      <TopicGraph data={data} selectedId={selected?.id ?? null} onSelect={(id) => setF({ id })} onlyGaps={f.gaps === "1"} />
                    </div>
                    <div className={showTable ? "mt-3" : "mt-3 md:hidden"}>
                      <TopicTable data={f.gaps === "1" ? { ...data, nodes: data.nodes.filter((n) => n.coverage_state === "missing" || n.coverage_state === "planned") } : data} onSelect={(id) => setF({ id })} />
                    </div>
                  </>
                ) : <EmptyState title="Chưa có chủ đề cho locale này" description="Thêm pillar và chủ đề hỗ trợ để bắt đầu." />}
              </Card>
              <Card title="Chi tiết thực thể">
                {selected ? <NodeInspector node={selected} data={data} canManage={canManage} onChanged={state.reload} onLinkUrl={() => setDialog("url")} /> : <EmptyState title="Chọn một node" />}
              </Card>
            </div>

            {f.gaps === "1" || data.gaps.length ? (
              <Card title={`Khoảng trống (${data.gaps.length})`} subtitle="Node còn thiếu nội dung theo kế hoạch">
                {data.gaps.length ? (
                  <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
                    {data.gaps.map((g) => (
                      <li key={g.id}><button type="button" className="w-full rounded-md border border-border px-3 py-2 text-left hover:border-primary/50" onClick={() => setF({ id: g.id })}>
                        <span className="block text-sm font-semibold text-navy">{g.name}</span>
                        <span className="mt-1 flex gap-1"><StatusBadge tone="neutral" icon={false}>{TYPE_LABEL[g.type]}</StatusBadge>{g.intent ? <IntentBadge intent={g.intent} /> : null}</span>
                      </button></li>
                    ))}
                  </ul>
                ) : <EmptyState title="Không có khoảng trống" />}
              </Card>
            ) : null}

            <Card title="Ma trận coverage nội bộ theo cụm chủ đề" subtitle="Điểm coverage nội bộ phản ánh kế hoạch, không phải điểm uy tín Google.">
              {data.matrix.length ? (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[760px] text-sm">
                    <caption className="sr-only">Coverage theo cụm chủ đề hỗ trợ</caption>
                    <thead className="bg-table-head text-left text-navy"><tr>
                      <th className="px-3 py-2">#</th><th className="px-3 py-2">Cụm chủ đề</th><th className="px-3 py-2 text-right">Số node</th><th className="px-3 py-2 text-right">Thực thể</th><th className="px-3 py-2 text-right">URL đã gắn</th><th className="px-3 py-2 text-right">Đã xuất bản</th><th className="px-3 py-2 text-right">Bản nháp</th><th className="px-3 py-2 text-right">Kế hoạch</th><th className="px-3 py-2 text-right">Còn thiếu</th><th className="px-3 py-2">Coverage (kế hoạch)</th><th className="px-3 py-2">Hành động</th>
                    </tr></thead>
                    <tbody>
                      {data.matrix.map((m, i) => (
                        <tr key={m.topic_id} className="border-t border-border">
                          <td className="px-3 py-2 text-muted">{i + 1}</td>
                          <td className="px-3 py-2"><button type="button" className="font-semibold text-navy hover:text-primary" onClick={() => setF({ id: m.topic_id })}>{m.name}</button></td>
                          <td className="px-3 py-2 text-right tabular-nums">{m.total}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{m.entities}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{m.urls_mapped}</td>
                          <td className="px-3 py-2 text-right tabular-nums text-success">{m.published}</td>
                          <td className="px-3 py-2 text-right tabular-nums text-warning">{m.drafted}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{m.planned}</td>
                          <td className="px-3 py-2 text-right tabular-nums text-danger">{m.missing}</td>
                          <td className="px-3 py-2"><div className="flex items-center gap-2"><span className="w-14 tabular-nums">{percent(m.coverage_plan)}</span><div className="w-28"><ProgressBar value={m.coverage_plan} label={`Coverage ${m.name}`} /></div></div></td>
                          <td className="px-3 py-2"><span className="flex gap-3 text-xs font-semibold"><button type="button" className="text-primary disabled:text-muted" disabled={!canManage} title={canManage ? undefined : "Cần quyền quản lý chủ đề"} onClick={() => { setF({ id: m.topic_id }); setDialog("url"); }}>Gắn URL</button><Link className="text-primary" href={`/briefs?topic_id=${m.topic_id}`}>Tạo brief</Link></span></td>
                        </tr>
                      ))}
                      <tr className="border-t-2 border-border bg-subtle font-semibold">
                        <td className="px-3 py-2" /><td className="px-3 py-2">Tổng (mọi node)</td><td className="px-3 py-2 text-right">{data.coverage.total}</td><td className="px-3 py-2 text-right">{data.summary.entities}</td><td className="px-3 py-2 text-right">{data.summary.urls_mapped}</td><td className="px-3 py-2 text-right">{data.coverage.published}</td><td className="px-3 py-2 text-right">{data.coverage.drafted}</td><td className="px-3 py-2 text-right">{data.coverage.planned}</td><td className="px-3 py-2 text-right">{data.coverage.missing}</td><td className="px-3 py-2">{percent(data.coverage.coverage_plan)}</td><td />
                      </tr>
                    </tbody>
                  </table>
                </div>
              ) : <EmptyState title="Chưa có chủ đề hỗ trợ" />}
            </Card>

            <AddTopicDialog open={dialog === "add"} onClose={() => setDialog(null)} siteId={siteId} locale={data.locale} nodes={data.nodes} onDone={(id) => { setF({ id }); state.reload(); }} />
            <LinkUrlDialog node={selected} open={dialog === "url"} onClose={() => setDialog(null)} onDone={state.reload} />
          </>
        )}
      </ApiState>
    </div>
  );
}
