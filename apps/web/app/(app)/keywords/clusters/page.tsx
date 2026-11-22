"use client";
/**
 * S09 Phân cụm và ý định tìm kiếm (docs/spec/ui/SEO_09.jpg). Danh sách cụm (trái), đồ thị ngữ nghĩa + từ khoá
 * trong cụm (giữa), chi tiết cụm (phải): phân bổ intent, cảnh báo trộn intent kèm thao tác tách, tài liệu bị
 * ảnh hưởng. Chạy phân cụm có xem trước + preview_hash; ứng viên trùng URL chỉ để review; lịch sử có hoàn tác.
 */
import * as React from "react";
import Link from "next/link";
import { AlertTriangle, CheckCheck, GitMerge, Play, Scissors, Undo2 } from "lucide-react";
import { Button, Card, ConfirmDialog, DataTable, EmptyState, Input, KeyValue, Notice, Select, StatusBadge, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { AffectedList, ClusterGraph, MappingDialog, MergeDialog, OP_LABEL, PreviewDialog, SplitDialog, type Cluster, type ClusterList } from "@/components/g2-clusters";
import { ConfidenceBadge, FilterSelect, INTENT_LABEL, IntentBadge, SiteSelect, shortUrl } from "@/components/g2-shared";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { dateTime, number, percent } from "@/lib/format";
import { useSession } from "@/lib/session";

const DEFAULTS = { site_id: "", locale: "", sort: "size", q: "", id: "", status: "active" };

export default function ClustersPage() {
  const { can, session } = useSession();
  const toast = useToast();
  const [f, setF] = useUrlState(DEFAULTS);
  const [dialog, setDialog] = React.useState<null | "preview" | "split" | "merge" | "mapping">(null);
  const [rollback, setRollback] = React.useState<string | null>(null);
  const [search, setSearch] = React.useState(f.q);
  const state = useApi<ClusterList>(`/clusters${qs({ site_id: f.site_id, locale: f.locale, sort: f.sort, q: f.q, status: f.status })}`);
  React.useEffect(() => { const t = setTimeout(() => { if (search !== f.q) setF({ q: search || null }); }, 350); return () => clearTimeout(t); }, [search]); // eslint-disable-line react-hooks/exhaustive-deps
  const canManage = can("keyword.manage");
  const d = state.data;
  const selected: Cluster | null = d ? d.clusters.find((c) => c.id === f.id) ?? d.clusters[0] ?? null : null;
  const siteId = f.site_id || session?.current?.sites[0]?.id || "";
  const rb = useAction(async (key, id: string, reason: string) => (await api.post(`/cluster-mappings/${id}/rollback`, { reason }, key)).data);
  const why = (needSel = true) => (!canManage ? "Cần quyền quản lý từ khoá" : needSel && !selected ? "Chọn một cụm trước" : null);

  return (
    <div className="space-y-5">
      <PageHeader
        title="Phân cụm và ý định tìm kiếm"
        subtitle="Kết hợp ngữ nghĩa và cấu trúc SERP để lập cụm từ khóa."
        actions={
          <>
            <Button variant="primary" icon={<Play className="h-4 w-4" />} onClick={() => setDialog("preview")} disabledReason={why(false) ?? (d ? null : "Đang tải dữ liệu")}>Chạy phân cụm</Button>
            <Button icon={<Scissors className="h-4 w-4" />} onClick={() => setDialog("split")} disabledReason={why() ?? (selected && selected.members.length < 2 ? "Cụm cần ít nhất 2 từ khoá để tách" : null)}>Tách</Button>
            <Button icon={<GitMerge className="h-4 w-4" />} onClick={() => setDialog("merge")} disabledReason={why() ?? (d && d.clusters.length < 2 ? "Cần ít nhất hai cụm" : null)}>Gộp</Button>
            <Button icon={<CheckCheck className="h-4 w-4" />} onClick={() => setDialog("mapping")} disabledReason={why()}>Duyệt mapping</Button>
          </>
        }
      />
      <MetaBar meta={state.meta} onRefresh={state.reload} />
      <Notice tone="info"><strong>Không gộp chỉ vì trùng từ;</strong> URL thương mại và hướng dẫn có thể cần tách.</Notice>
      <ApiState state={state}>
        {(data) => (
          <>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <SiteSelect value={f.site_id} onChange={(v) => setF({ site_id: v || null, id: null })} />
              <FilterSelect label="Locale" value={f.locale} onChange={(v) => setF({ locale: v || null, id: null })} options={data.locales.map((l) => ({ value: l, label: l }))} allLabel={`Mặc định (${data.locale})`} />
              <FilterSelect label="Trạng thái cụm" value={f.status === "active" ? "" : f.status} onChange={(v) => setF({ status: v || null })} options={[{ value: "all", label: "Gồm cả cụm đã tách/gộp/lưu trữ" }]} allLabel="Đang hoạt động" />
              <div>
                <label htmlFor="cl-search" className="mb-1 block text-xs font-semibold text-navy">Tìm cụm</label>
                <Input id="cl-search" placeholder="Tên cụm, từ khoá" value={search} onChange={(e) => setSearch(e.target.value)} />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
              <Card title={`Cụm từ khoá (${data.clusters.length})`} className="xl:col-span-4" actions={
                <label className="flex items-center gap-2 text-xs text-muted">Sắp xếp
                  <Select aria-label="Sắp xếp cụm" value={f.sort} onChange={(e) => setF({ sort: e.target.value })} className="h-8 w-32 text-xs">
                    <option value="size">Kích thước</option><option value="volume">Volume</option><option value="name">Tên</option><option value="confidence">Độ tin cậy</option>
                  </Select>
                </label>
              }>
                {data.clusters.length ? (
                  <ul className="max-h-[560px] space-y-2 overflow-y-auto pr-1">
                    {data.clusters.map((c) => {
                      const active = selected?.id === c.id;
                      const dist = Object.entries(c.intent_distribution);
                      return (
                        <li key={c.id}>
                          <button type="button" onClick={() => setF({ id: c.id })} aria-pressed={active} className={`w-full rounded-lg border p-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-primary ${active ? "border-primary bg-primary-soft/60" : "border-border hover:border-primary/50"}`}>
                            <span className="flex items-start justify-between gap-2">
                              <span className="min-w-0">
                                <span className="block font-semibold text-navy">{c.name}</span>
                                <span className="text-xs text-muted">{c.keyword_count} từ khoá · v{c.cluster_version}{c.status !== "active" ? ` · ${c.status}` : ""}</span>
                              </span>
                              <span className="text-right">
                                <span className="block font-bold tabular-nums text-navy">{number(c.total_volume)}</span>
                                <span className="text-[11px] text-muted">Vol. tổng{c.volume_na_count ? ` · ${c.volume_na_count} N/A` : ""}</span>
                              </span>
                            </span>
                            <span className="mt-2 flex flex-wrap gap-1">
                              {dist.map(([k, n]) => <StatusBadge key={k} tone={k === "informational" ? "info" : k === "mixed" ? "ai" : "warning"} icon={false}>{INTENT_LABEL[k] ?? k} {Math.round((n / Math.max(1, c.keyword_count)) * 100)}%</StatusBadge>)}
                              {c.mixed_intent ? <StatusBadge tone="warning">Trộn intent</StatusBadge> : null}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                ) : <EmptyState title="Chưa có cụm cho locale này" description="Bấm Chạy phân cụm để xem đề xuất." />}
              </Card>

              <div className="space-y-5 xl:col-span-5">
                <Card title="Đồ thị ngữ nghĩa của cụm">
                  {selected ? <ClusterGraph cluster={selected} /> : <EmptyState title="Chọn một cụm" />}
                </Card>
                {selected ? (
                  <Card title={`Từ khoá trong cụm "${selected.name}" (${selected.members.length})`}>
                    <DataTable dense caption={`Từ khoá trong cụm ${selected.name}`} rowKey={(m) => m.id} rows={selected.members} columns={[
                      { key: "text", header: "Từ khoá", cell: (m) => <Link className="font-medium text-navy hover:text-primary" href={`/keywords?id=${m.id}`}>{m.text}</Link> },
                      { key: "vol", header: "Volume", align: "right", cell: (m) => (m.volume_point === null ? <span className="text-muted">N/A</span> : number(m.volume_point)) },
                      { key: "intent", header: "Ý định", cell: (m) => <IntentBadge intent={m.intent} /> },
                      { key: "url", header: "URL mục tiêu", cell: (m) => (m.mapped_url ? <a className="text-xs text-primary hover:underline" href={m.mapped_url} target="_blank" rel="noopener noreferrer">{shortUrl(m.mapped_url)}</a> : <span className="text-xs text-muted">Chưa gán</span>) }
                    ]} />
                  </Card>
                ) : null}
              </div>

              <Card title="Chi tiết cụm đã chọn" className="xl:col-span-3">
                {selected ? (
                  <div className="space-y-4">
                    <div className="flex flex-wrap items-center gap-2"><span className="text-lg font-bold text-navy">{selected.name}</span><ConfidenceBadge value={selected.confidence} /></div>
                    <KeyValue items={[
                      { label: "Intent cụm", value: <IntentBadge intent={selected.intent} /> },
                      { label: "Phiên bản cụm", value: `v${selected.cluster_version}` },
                      { label: "URL chính", value: selected.primary_url ? <a className="text-primary hover:underline" href={selected.primary_url} target="_blank" rel="noopener noreferrer">{shortUrl(selected.primary_url)}</a> : "Chưa duyệt" },
                      { label: "SERP overlap", value: selected.serp_overlap.value === null ? "N/A" : percent(selected.serp_overlap.value, 0) },
                      { label: "Phương pháp", value: selected.method },
                      { label: "Người quyết định", value: selected.decision_owner_name ?? "N/A" }
                    ]} />
                    <p className="text-xs text-muted">{selected.serp_overlap.reason ?? `${selected.serp_overlap.definition} (${selected.serp_overlap.pairs} cặp).`} Lý do cụm: {selected.reason}</p>
                    {selected.mixed_intent && selected.split_suggestion ? (
                      <Notice tone="warning" title="Lưu ý tách cụm">
                        <p>{selected.split_suggestion.message}</p>
                        <p className="mt-1 text-xs">Mua/so sánh: {selected.split_suggestion.buy.length} · Hướng dẫn: {selected.split_suggestion.learn.length} · Cần quyết định: {selected.split_suggestion.undecided.length}</p>
                        <div className="mt-2"><Button size="sm" variant="warning" icon={<Scissors className="h-4 w-4" />} onClick={() => setDialog("split")} disabledReason={why()}>Tách cụm</Button></div>
                      </Notice>
                    ) : null}
                    <div>
                      <h3 className="mb-1 text-sm font-bold text-navy">Tài liệu bị ảnh hưởng nếu đổi cụm</h3>
                      <AffectedList docs={selected.affected} />
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" icon={<Scissors className="h-4 w-4" />} onClick={() => setDialog("split")} disabledReason={why() ?? (selected.members.length < 2 ? "Cụm cần ít nhất 2 từ khoá" : null)}>Tách cụm</Button>
                      <Button size="sm" variant="primary" icon={<GitMerge className="h-4 w-4" />} onClick={() => setDialog("merge")} disabledReason={why()}>Gộp cụm</Button>
                    </div>
                  </div>
                ) : <EmptyState title="Chưa chọn cụm" />}
              </Card>
            </div>

            <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
              <Card title="Ứng viên review: nhiều URL cho cùng truy vấn" subtitle="Không tự gộp, không tự xoá. Cần người xem xét intent và trang đích.">
                {data.review_candidates.length ? (
                  <ul className="space-y-3">
                    {data.review_candidates.map((c) => (
                      <li key={`${c.snapshot_id}`} className="rounded-md border border-border p-3">
                        <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-navy"><AlertTriangle className="h-4 w-4 text-warning" aria-hidden />"{c.query}" <span className="text-xs font-normal text-muted">{c.device === "mobile" ? "Di động" : "Máy tính"} · {dateTime(c.captured_at)}</span>{c.intents_differ ? <StatusBadge tone="warning" icon={false}>Intent khác nhau</StatusBadge> : null}</p>
                        <ul className="mt-1 space-y-0.5 text-xs">{c.urls.map((u) => <li key={u.url}>#{u.rank} {shortUrl(u.url)} · {u.page_type ?? "N/A"}{u.intent_hint ? ` · gợi ý ${INTENT_LABEL[u.intent_hint]}` : ""}</li>)}</ul>
                        <p className="mt-1 text-xs text-muted">{c.note}</p>
                        <Link className="mt-1 inline-block text-xs font-semibold text-primary" href={`/research/serp?snapshot=${c.snapshot_id}`}>Xem snapshot SERP</Link>
                      </li>
                    ))}
                  </ul>
                ) : <EmptyState title="Không có ứng viên" />}
              </Card>
              <Card title="Lịch sử mapping" subtitle="Mỗi thay đổi lưu trạng thái trước/sau để hoàn tác có kiểm tra phiên bản">
                {data.history.length ? (
                  <ul className="divide-y divide-border">
                    {data.history.map((h) => (
                      <li key={h.id} className="flex flex-wrap items-start justify-between gap-2 py-2 text-sm">
                        <span className="min-w-0">
                          <span className="font-semibold text-navy">{OP_LABEL[h.operation] ?? h.operation}</span> <span className="text-xs text-muted">· {h.actor_name} · {dateTime(h.created_at)}</span>
                          <span className="block text-xs text-muted">{h.reason}</span>
                        </span>
                        {h.rolled_back_at ? <StatusBadge tone="neutral">Đã hoàn tác</StatusBadge> : (
                          <Button size="sm" variant="ghost" icon={<Undo2 className="h-4 w-4" />} onClick={() => setRollback(h.id)} disabledReason={canManage ? null : "Cần quyền quản lý từ khoá"}>Hoàn tác</Button>
                        )}
                      </li>
                    ))}
                  </ul>
                ) : <EmptyState title="Chưa có thay đổi mapping" description="Tách, gộp, đưa vào cụm hoặc commit phân cụm sẽ xuất hiện ở đây." />}
                {data.unclustered.length ? <p className="mt-3 text-xs text-muted">{data.unclustered.length} từ khoá {data.locale} chưa vào cụm: {data.unclustered.slice(0, 5).map((u) => u.text).join(", ")}{data.unclustered.length > 5 ? "…" : ""}</p> : null}
              </Card>
            </div>

            <PreviewDialog open={dialog === "preview"} onClose={() => setDialog(null)} siteId={siteId} locale={data.locale} onDone={state.reload} />
            <SplitDialog cluster={selected} open={dialog === "split"} onClose={() => setDialog(null)} onDone={state.reload} />
            <MergeDialog target={selected} clusters={data.clusters} open={dialog === "merge"} onClose={() => setDialog(null)} onDone={state.reload} />
            <MappingDialog cluster={selected} open={dialog === "mapping"} onClose={() => setDialog(null)} onDone={state.reload} />
            <ConfirmDialog open={Boolean(rollback)} onClose={() => setRollback(null)} title="Hoàn tác phiên bản mapping" tone="warning" requireReason confirmLabel="Hoàn tác" loading={rb.pending}
              description="Khôi phục thành viên và thuộc tính cụm như trước thay đổi. Nếu đã có thay đổi mới hơn trên cùng cụm, hệ thống từ chối để tránh ghi đè."
              onConfirm={(reason) => rb.run(rollback!, reason).then((r) => { if (r) { toast.push({ tone: "success", title: "Đã hoàn tác mapping" }); setRollback(null); state.reload(); } })} />
          </>
        )}
      </ApiState>
    </div>
  );
}
