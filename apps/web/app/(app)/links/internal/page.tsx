"use client";
/**
 * S26 Liên kết nội bộ và trang mồ côi (/links/internal, docs/spec/ui/SEO_26.jpg; playbook P06).
 * Graph từ inventory + crawl, trang mồ côi, đề xuất có đoạn trước/sau, anchor, đích indexable, revision nguồn.
 * Không chèn vào menu/footer/checkout/policy; giới hạn link/trang và URL/ngày theo policy; batch preview trước,
 * duyệt batch tạo changeset links.patch qua gateway (risk do server tính).
 */
import * as React from "react";
import Link from "next/link";
import { Check, Eye, Layers, Link2, Plus, RefreshCw, X } from "lucide-react";
import { Button, Card, CheckList, ConfirmDialog, DataTable, Drawer, EmptyState, Field, Input, MetricCard, Modal, Notice, Select, StateBadge, StatusBadge, Tabs, Textarea, useToast, type Column } from "@taki/design-system";
import type { RatioResult } from "@taki/domain";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { ChangesetNotice, JOB_LABEL, RiskBadge, SiteSelect, UrlLink, useJobWatch, useSiteParam } from "@/components/g4-shared";
import { api, useAction, useApi, type ApiError } from "@/lib/api";
import { dateTime, number, percent } from "@/lib/format";
import { useSession } from "@/lib/session";

interface Node { id: string; url: string; path: string; title: string | null; http_status: number | null; indexability: string; in_sitemap: boolean; page_type: string; template: string | null; inlinks_inventory: number | null; inlinks_crawl: number | null; outlinks: number | null; orphan: boolean; excluded_zone: string | null }
interface Graph {
  nodes: Node[]; edges: { from: string; to: string }[];
  orphans: (Node & { issue_id: string | null; proposals: number })[];
  stats: { linked_ratio: RatioResult; opportunities: number; ready: number; orphans: number; definition: string };
  source_run: { id: string; finished_at: string | null; partial: boolean; urls_fetched: number } | null;
  rules: { excluded_blocks: string[]; excluded_paths: string[]; max_per_page_default: number; max_per_page_cap: number; note: string };
  policy: { id: string; version: number; max_changed_urls_per_day: number; changed_today: number; remaining_today: number; allowed_paths: string[]; blocked_paths: string[]; allows_links: boolean } | null;
}
interface Check { key: string; label: string; status: "pass" | "warn" | "block"; detail?: string }
interface Proposal { id: string; source_url: string; source_path: string; target_url: string; target_path: string; anchor: string; paragraph_before: string; paragraph_after: string; block_id: string | null; source_revision_id: string | null; relevance: number; reason: string; status: string; batch_id: string | null; changeset_id: string | null; created_by_name: string; created_at: string; decided_by_name: string | null; decision_reason: string | null; version: number; checks: Check[]; blocked: boolean; warnings: number }
interface Proposals { items: Proposal[]; counts: Record<string, number>; can: { decide: boolean; batch: boolean } }
interface Preview {
  included: { id: string; source_path: string; target_path: string; anchor: string }[];
  excluded: { id: string; source_path: string; target_path: string; anchor: string; reasons: string[] }[];
  pages: { source_url: string; source_path: string; links: number }[];
  policy: { id: string; version: number; max_changed_urls_per_day: number; changed_today: number; remaining_today: number } | null;
  decision: { allowed: boolean; risk: string; blockers: string[]; warnings: string[] };
  risk: string; approval_requirement: { approvers: number; roles: string[]; forbidSelf: boolean }; blockers: string[]; ok: boolean; max_per_page: number; preview_hash: string;
}
const STATUS_LABEL: Record<string, string> = { proposed: "Đề xuất", approved: "Đã duyệt link", rejected: "Từ chối", applied: "Đã áp dụng", verified: "Đã xác minh", stale: "Cũ" };

function Highlight({ text, anchor }: { text: string; anchor: string }) {
  const clean = text.replace(`[${anchor}]`, anchor);
  const i = clean.indexOf(anchor);
  if (i < 0) return <>{clean}</>;
  return <>{clean.slice(0, i)}<mark className="rounded bg-primary-soft px-0.5 font-semibold text-primary underline">{anchor}</mark>{clean.slice(i + anchor.length)}</>;
}

export default function InternalLinksPage() {
  const { can } = useSession();
  const toast = useToast();
  const { state, setState, siteId, sites, qsSite } = useSiteParam({ status: "all", p: "", focus: "", per: "3" });
  const graph = useApi<Graph>(`/link-graph?${qsSite}`);
  const props = useApi<Proposals>(`/link-proposals?${qsSite}${qsSite ? "&" : ""}status=${state.status || "all"}`);
  const [selected, setSelected] = React.useState<string[]>([]);
  const [preview, setPreview] = React.useState<Preview | null>(null);
  const [previewErr, setPreviewErr] = React.useState<ApiError | null>(null);
  const [created, setCreated] = React.useState<{ changeset_id: string; risk: string; status: string; approval_requirement: { approvers: number; roles: string[]; forbidSelf: boolean }; note: string } | null>(null);
  const [rejecting, setRejecting] = React.useState<Proposal | null>(null);
  const [newFor, setNewFor] = React.useState<Node | null>(null);
  const reload = React.useCallback(() => { graph.reload(); props.reload(); }, [graph, props]);
  const watcher = useJobWatch(reload);
  const per = Math.min(5, Math.max(1, Number(state.per) || 3));
  const current = props.data?.items.find((p) => p.id === state.p) ?? props.data?.items[0] ?? null;

  const decide = useAction(async (key: string, p: Proposal, decision: "approve" | "reject", reason?: string) => {
    const r = await api.patch(`/link-proposals/${p.id}`, { decision, expected_version: p.version, ...(reason ? { reason } : {}) }, key);
    toast.push({ tone: "success", title: decision === "approve" ? "Đã duyệt link (chưa áp dụng)" : "Đã từ chối đề xuất" });
    props.reload();
    return r;
  });
  const runPreview = useAction(async (_key: string) => {
    setPreviewErr(null);
    try {
      const r = await api.post<Preview>("/link-batches/preview", { site_id: siteId, proposal_ids: selected, max_per_page: per });
      setPreview(r.data);
      return r;
    } catch (e) {
      setPreviewErr(e as ApiError);
      throw e;
    }
  });
  const createBatch = useAction(async (key: string) => {
    if (!preview) return null;
    const r = await api.post<NonNullable<typeof created>>("/link-batches", { site_id: siteId, proposal_ids: selected, max_per_page: per, preview_hash: preview.preview_hash }, key);
    setCreated(r.data);
    setPreview(null);
    setSelected([]);
    reload();
    return r;
  });
  const recheck = useAction(async (key: string, urls: string[], hosts: string[]) => {
    const r = await api.post<{ id: string; job_id: string | null }>("/crawl-runs", { site_id: siteId, seeds: urls, allowed_hosts: hosts, max_urls: urls.length, requests_per_second: 1, render_budget: 0, respect_robots: true, mode: "execute" }, key);
    if (r.data.job_id) watcher.watch(r.data.job_id);
    toast.push({ tone: "success", title: `Đã crawl lại ${urls.length} trang nguồn để kiểm tra anchor/href` });
    return r;
  });
  const hosts = sites.find((s) => s.id === siteId)?.domain ? [sites.find((s) => s.id === siteId)!.domain] : [];

  const columns: Column<Proposal>[] = [
    { key: "src", header: "Nguồn (đặt link)", cell: (p) => <span className="text-sm"><span className="font-medium text-navy">{p.source_path}</span><span className="block text-xs text-muted">{p.block_id ?? "đoạn nội dung"}</span></span> },
    { key: "tgt", header: "Đích", cell: (p) => <span className="text-sm">{p.target_path}</span> },
    { key: "anchor", header: "Anchor", cell: (p) => <span className="text-sm">&ldquo;{p.anchor}&rdquo;</span>, hideable: true },
    { key: "rel", header: "Liên quan", align: "right", cell: (p) => p.relevance.toLocaleString("vi-VN", { maximumFractionDigits: 2 }), hideable: true },
    { key: "status", header: "Trạng thái", cell: (p) => <span className="flex flex-wrap gap-1"><StatusBadge tone={p.status === "approved" ? "success" : p.status === "rejected" ? "neutral" : "info"}>{STATUS_LABEL[p.status] ?? p.status}</StatusBadge>{p.blocked ? <StatusBadge tone="danger">Bị chặn</StatusBadge> : p.warnings ? <StatusBadge tone="warning">{p.warnings} cảnh báo</StatusBadge> : null}{p.changeset_id ? <StatusBadge tone="pending">Trong changeset</StatusBadge> : null}</span> }
  ];

  return (
    <div className="space-y-5">
      <PageHeader title="Liên kết nội bộ và trang mồ côi" subtitle="Đề xuất liên kết theo ngữ cảnh và bảo vệ cấu trúc điều hướng." actions={<SiteSelect value={siteId} sites={sites} onChange={(id) => { setSelected([]); setState({ site: id, p: null, focus: null }); }} />} />
      <MetaBar meta={graph.meta} onRefresh={reload} label="Graph từ lần crawl" />
      {watcher.job ? <Notice tone={watcher.job.state === "done" ? "success" : "info"} title={`Kiểm tra lại trang nguồn: ${JOB_LABEL[watcher.job.state] ?? watcher.job.state}`}>{watcher.job.error ?? "Sau khi CMS render, crawler kiểm tra anchor và href trong HTML."}</Notice> : null}
      {created ? <ChangesetNotice result={created} onClose={() => setCreated(null)} /> : null}
      <ApiState state={graph}>
        {(g) => {
          const focus = g.nodes.find((n) => n.id === state.focus) ?? g.orphans[0] ?? g.nodes[0] ?? null;
          return (
            <>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
                <MetricCard label="Cơ hội liên kết" value={number(g.stats.opportunities)} source="Đề xuất đang chờ, chưa vào changeset" />
                <MetricCard label="Đề xuất sẵn sàng" value={number(g.stats.ready)} source="Đã duyệt từng link, chờ batch" />
                <MetricCard label="Trang mồ côi" value={number(g.stats.orphans)} source="Indexable, trong sitemap, 0 link vào" />
                <MetricCard label="Tỷ lệ trang có liên kết" value={percent(g.stats.linked_ratio.value)} source={`${g.stats.linked_ratio.numerator ?? "N/A"}/${g.stats.linked_ratio.denominator ?? "N/A"} trang`} definition={{ formula: g.stats.definition, na: g.stats.linked_ratio.reason_null ?? undefined }} />
              </div>
              <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
                <Card title="Sơ đồ liên kết nội bộ" subtitle={g.source_run ? `Từ lần crawl ${g.source_run.id}${g.source_run.partial ? " (một phần)" : ""}` : "Chưa có lần crawl hoàn tất"}>
                  {focus ? <LinkGraph g={g} focus={focus} onFocus={(id) => setState({ focus: id })} /> : <EmptyState title="Chưa có URL" />}
                </Card>
                <Card title="Đề xuất liên kết theo ngữ cảnh" subtitle="Chọn đề xuất đã duyệt để xem trước batch" className="xl:col-span-2">
                  <div className="mb-2 flex flex-wrap items-end gap-2">
                    <Field label="Trạng thái" htmlFor="lp-st"><Select id="lp-st" value={state.status} onChange={(e) => { setSelected([]); setState({ status: e.target.value, p: null }); }}><option value="all">Tất cả</option>{Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v} ({props.data?.counts[k] ?? 0})</option>)}</Select></Field>
                  </div>
                  <ApiState state={props} skeletonRows={4}>
                    {(p) => (
                      <DataTable<Proposal>
                        caption="Đề xuất liên kết nội bộ"
                        rows={p.items}
                        rowKey={(x) => x.id}
                        columns={columns}
                        selectable={p.can.batch}
                        selected={selected}
                        onSelectedChange={setSelected}
                        isRowSelectable={(x) => !x.changeset_id && x.status !== "rejected"}
                        onRowClick={(x) => setState({ p: x.id })}
                        mobileCard={(x) => (
                          <div className="space-y-1 text-sm">
                            <p className="font-medium text-navy">{x.source_path} → {x.target_path}</p>
                            <p className="text-xs">&ldquo;{x.anchor}&rdquo;</p>
                            <p className="flex flex-wrap gap-1"><StatusBadge tone={x.status === "approved" ? "success" : "info"}>{STATUS_LABEL[x.status] ?? x.status}</StatusBadge>{x.blocked ? <StatusBadge tone="danger">Bị chặn</StatusBadge> : null}</p>
                          </div>
                        )}
                        empty={<EmptyState title="Chưa có đề xuất" description="Tạo đề xuất từ danh sách trang mồ côi." />}
                        footer={{ total: p.items.length, source: `link_proposals · đã chọn ${selected.length}` }}
                      />
                    )}
                  </ApiState>
                </Card>
              </div>

              <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
                <Card title="Xem trước đoạn chèn liên kết" subtitle={current ? `${current.source_path} → ${current.target_path}` : undefined} className="xl:col-span-2">
                  {current ? <ProposalPreview p={current} canDecide={Boolean(props.data?.can.decide)} pending={decide.pending} onApprove={() => void decide.run(current, "approve")} onReject={() => setRejecting(current)} /> : <EmptyState title="Chọn một đề xuất" />}
                </Card>
                <Card title="Trang mồ côi" subtitle="Trang indexable trong sitemap chưa có link vào">
                  {g.orphans.length ? (
                    <ul className="space-y-2">
                      {g.orphans.map((o) => (
                        <li key={o.id} className="rounded-md border border-warning/40 bg-warning-soft/40 p-3 text-sm">
                          <UrlLink id={o.id} path={o.path} url={o.url} />
                          <span className="block text-xs text-muted">{o.title ?? ""} · {o.proposals} đề xuất{o.issue_id ? " · có issue mở" : ""}</span>
                          <span className="mt-1 flex flex-wrap gap-2">
                            <Button size="sm" variant="ghost" onClick={() => setState({ focus: o.id })}>Xem trên sơ đồ</Button>
                            <Button size="sm" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => setNewFor(o)} disabledReason={can("publish.request") || can("technical.change") ? null : "Cần quyền tạo đề xuất"}>Tạo đề xuất</Button>
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : <EmptyState title="Không có trang mồ côi" />}
                </Card>
              </div>

              <Card title="Cấu hình áp dụng và batch" subtitle="Giới hạn theo trang và theo ngày; batch preview loại đích lỗi hoặc ngoài phạm vi">
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
                  <div className="space-y-3">
                    <Field label="Tối đa link mới / trang" htmlFor="lp-per" hint={`Mặc định ${g.rules.max_per_page_default}, trần ${g.rules.max_per_page_cap}`}>
                      <Select id="lp-per" value={String(per)} onChange={(e) => { setPreview(null); setState({ per: e.target.value }); }}>{Array.from({ length: g.rules.max_per_page_cap }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}</option>)}</Select>
                    </Field>
                    {g.policy ? (
                      <p className="text-sm">Policy {g.policy.id} v{g.policy.version}: tối đa <strong>{g.policy.max_changed_urls_per_day}</strong> URL thay đổi/ngày; đã dùng {g.policy.changed_today}, còn {g.policy.remaining_today}.{g.policy.allows_links ? "" : " Policy không cho phép links.patch."}</p>
                    ) : <Notice tone="warning">Chưa có policy tự động đang hiệu lực: batch sẽ bị chặn ở preflight.</Notice>}
                  </div>
                  <Notice tone="info" title="Quy tắc chèn liên kết">{g.rules.note}. Vùng loại trừ: {g.rules.excluded_blocks.join(", ")}; đường dẫn: {g.rules.excluded_paths.join(", ")}.</Notice>
                  <div className="flex flex-wrap content-start gap-2">
                    <Button variant="primary" icon={<Layers className="h-4 w-4" />} loading={runPreview.pending} onClick={() => void runPreview.run()} disabledReason={!can("technical.read") ? "Thiếu quyền" : selected.length ? null : "Chọn đề xuất trong bảng"}>Batch preview ({selected.length})</Button>
                    <Button icon={<RefreshCw className="h-4 w-4" />} loading={recheck.pending} onClick={() => { const urls = [...new Set((props.data?.items ?? []).filter((x) => selected.includes(x.id)).map((x) => x.source_url))]; void recheck.run(urls, hosts); }} disabledReason={!can("technical.run") ? "Cần quyền chạy kỹ thuật" : selected.length ? null : "Chọn đề xuất để kiểm tra lại trang nguồn"}>Kiểm tra lại</Button>
                  </div>
                </div>
                {previewErr ? <Notice tone="danger" className="mt-3" title={previewErr.message}>Mã {previewErr.code}</Notice> : null}
              </Card>

              <Modal open={Boolean(preview)} onClose={() => setPreview(null)} title="Xem trước batch liên kết" size="lg"
                footer={preview ? <><Button onClick={() => setPreview(null)}>Đóng</Button><span className="w-3" /><Button variant="primary" icon={<Link2 className="h-4 w-4" />} loading={createBatch.pending} disabledReason={!can("publish.request") ? "Cần quyền tạo changeset" : preview.ok ? null : preview.blockers[0] ?? "Còn lỗi chặn"} onClick={() => void createBatch.run()}>Duyệt batch: tạo changeset</Button></> : null}>
                {preview ? <BatchPreview p={preview} /> : null}
                {createBatch.error ? <Notice tone="danger" className="mt-3" title={createBatch.error.message}>Mã {createBatch.error.code}{createBatch.error.code === "PREVIEW_STALE" ? ": chạy lại batch preview" : ""}</Notice> : null}
              </Modal>
              <ConfirmDialog open={Boolean(rejecting)} onClose={() => setRejecting(null)} title="Từ chối đề xuất link" confirmLabel="Từ chối" tone="warning" requireReason loading={decide.pending}
                description={rejecting ? <>Link {rejecting.source_path} → {rejecting.target_path} với anchor &ldquo;{rejecting.anchor}&rdquo; sẽ không vào batch.</> : null}
                onConfirm={(reason) => { if (rejecting) void decide.run(rejecting, "reject", reason).then(() => setRejecting(null)); }} />
              <NewProposalDrawer target={newFor} nodes={g.nodes} siteId={siteId} onClose={() => setNewFor(null)} onCreated={() => { setNewFor(null); reload(); }} />
            </>
          );
        }}
      </ApiState>
    </div>
  );
}

function ProposalPreview({ p, canDecide, pending, onApprove, onReject }: { p: Proposal; canDecide: boolean; pending: boolean; onApprove: () => void; onReject: () => void }) {
  const [tab, setTab] = React.useState<"before" | "after">("after");
  React.useEffect(() => setTab("after"), [p.id]);
  const blocked = p.checks.filter((c) => c.status === "block");
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <div>
        <Tabs<"before" | "after"> value={tab} onChange={setTab} tabs={[{ key: "before", label: "Trước khi chèn" }, { key: "after", label: "Sau khi chèn" }]} />
        <blockquote className="mt-3 rounded-md border border-border bg-subtle/40 p-3 text-sm leading-relaxed">
          {tab === "before" ? p.paragraph_before : <Highlight text={p.paragraph_after} anchor={p.anchor} />}
        </blockquote>
        <p className="mt-2 text-xs text-muted">Anchor: &ldquo;{p.anchor}&rdquo; · Đích: {p.target_path} · Revision nguồn: {p.source_revision_id ?? "không gắn"} · Liên quan {p.relevance.toLocaleString("vi-VN")}</p>
        <p className="mt-1 text-xs text-muted">Lý do: {p.reason}</p>
        <p className="mt-1 text-xs text-muted">Tạo bởi {p.created_by_name} · {dateTime(p.created_at)}{p.decided_by_name ? ` · quyết định bởi ${p.decided_by_name}${p.decision_reason ? `: ${p.decision_reason}` : ""}` : ""}</p>
      </div>
      <div>
        <p className="mb-2 text-sm font-semibold text-navy">Kiểm tra</p>
        <CheckList items={p.checks.map((c) => ({ label: `${c.label}${c.status === "warn" ? " (cảnh báo)" : ""}`, ok: c.status !== "block", detail: c.detail }))} />
        <div className="mt-4 flex flex-wrap gap-2">
          <Button variant="primary" icon={<Check className="h-4 w-4" />} loading={pending} onClick={onApprove} disabledReason={!canDecide ? "Cần quyền tạo/duyệt đề xuất" : p.status !== "proposed" ? `Đang ở trạng thái ${STATUS_LABEL[p.status] ?? p.status}` : blocked.length ? `Bị chặn: ${blocked[0].detail ?? blocked[0].label}` : null}>Duyệt từng link</Button>
          <Button icon={<X className="h-4 w-4" />} onClick={onReject} disabledReason={!canDecide ? "Cần quyền" : ["proposed", "approved"].includes(p.status) && !p.changeset_id ? null : "Không từ chối được ở trạng thái này"}>Từ chối</Button>
          {p.changeset_id ? <Link href={`/publishing/${p.changeset_id}`} className="inline-flex items-center gap-1 text-sm font-semibold text-primary hover:underline"><Eye className="h-4 w-4" aria-hidden />Changeset {p.changeset_id}</Link> : null}
        </div>
        <p className="mt-2 text-xs text-muted">Duyệt từng link chưa áp dụng lên website; cần batch và changeset qua gateway.</p>
      </div>
    </div>
  );
}

function BatchPreview({ p }: { p: Preview }) {
  return (
    <div className="space-y-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <RiskBadge risk={p.risk} />
        <span>{p.included.length} link trên {p.pages.length} trang · tối đa {p.max_per_page} link/trang</span>
        <span className="text-xs text-muted">Cần {p.approval_requirement.approvers} người duyệt ({p.approval_requirement.roles.join(", ")}){p.approval_requirement.forbidSelf ? ", khác người tạo" : ""}</span>
      </div>
      {p.policy ? <p>Hạn mức policy: {p.pages.length} URL trong batch, đã dùng {p.policy.changed_today}/{p.policy.max_changed_urls_per_day} URL hôm nay.</p> : null}
      {p.blockers.length ? <Notice tone="danger" title="Preflight batch bị chặn"><ul className="list-inside list-disc">{p.blockers.map((b) => <li key={b}>{b}</li>)}</ul></Notice> : <Notice tone="success" title="Batch đạt preflight nội bộ">Changeset sẽ ở trạng thái nháp; gateway chạy preflight đầy đủ trước khi duyệt.</Notice>}
      {p.decision.warnings.length ? <Notice tone="warning">{p.decision.warnings.join("; ")}</Notice> : null}
      <div>
        <p className="font-semibold text-navy">Sẽ chèn ({p.included.length})</p>
        <ul className="mt-1 space-y-1">{p.included.map((x) => <li key={x.id}>{x.source_path} → {x.target_path} &ldquo;{x.anchor}&rdquo;</li>)}</ul>
      </div>
      {p.excluded.length ? (
        <div>
          <p className="font-semibold text-navy">Bị loại ({p.excluded.length})</p>
          <ul className="mt-1 space-y-1">{p.excluded.map((x) => <li key={x.id}><span>{x.source_path} → {x.target_path}</span><span className="block text-xs text-danger">{x.reasons.join("; ")}</span></li>)}</ul>
        </div>
      ) : null}
      <p className="text-xs text-muted">Hệ quả: tạo một changeset links.patch (không áp dụng ngay). Sau khi đăng, crawler kiểm tra anchor và href trên bản render.</p>
    </div>
  );
}

/** Sơ đồ quanh một trang: link vào bên trái, link ra bên phải (tối đa 6 mỗi phía). Có danh sách thay thế cho trình đọc màn hình. */
function LinkGraph({ g, focus, onFocus }: { g: Graph; focus: Node; onFocus: (id: string) => void }) {
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const ins = g.edges.filter((e) => e.to === focus.id).map((e) => byId.get(e.from)!).filter(Boolean).slice(0, 6);
  const outs = g.edges.filter((e) => e.from === focus.id).map((e) => byId.get(e.to)!).filter(Boolean).slice(0, 6);
  const W = 320;
  const H = Math.max(200, Math.max(ins.length, outs.length) * 40 + 40);
  const y = (i: number, n: number) => (n ? 20 + ((H - 40) * (i + 0.5)) / n : H / 2);
  const label = (n: Node) => (n.path.length > 18 ? `${n.path.slice(0, 17)}…` : n.path);
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} className="mx-auto block w-full max-w-[420px]" role="img" aria-label={`Sơ đồ liên kết quanh ${focus.path}: ${ins.length} link vào, ${outs.length} link ra`}>
        {ins.map((n, i) => <line key={`li${n.id}`} x1={90} y1={y(i, ins.length)} x2={W / 2 - 40} y2={H / 2} stroke="var(--color-primary)" strokeWidth={1.5} />)}
        {outs.map((n, i) => <line key={`lo${n.id}`} x1={W / 2 + 40} y1={H / 2} x2={W - 90} y2={y(i, outs.length)} stroke="var(--color-border-strong)" strokeWidth={1.5} />)}
        {ins.map((n, i) => <g key={`i${n.id}`} onClick={() => onFocus(n.id)} className="cursor-pointer"><rect x={4} y={y(i, ins.length) - 13} width={86} height={26} rx={6} fill="var(--color-primary-soft)" stroke="var(--color-primary)" /><text x={47} y={y(i, ins.length) + 4} textAnchor="middle" fontSize={9} fill="var(--color-navy)">{label(n)}</text></g>)}
        {outs.map((n, i) => <g key={`o${n.id}`} onClick={() => onFocus(n.id)} className="cursor-pointer"><rect x={W - 90} y={y(i, outs.length) - 13} width={86} height={26} rx={6} fill={n.orphan ? "var(--color-warning-soft)" : "var(--color-subtle)"} stroke={n.orphan ? "var(--color-warning)" : "var(--color-border-strong)"} /><text x={W - 47} y={y(i, outs.length) + 4} textAnchor="middle" fontSize={9} fill="var(--color-navy)">{label(n)}</text></g>)}
        <rect x={W / 2 - 40} y={H / 2 - 18} width={80} height={36} rx={8} fill={focus.orphan ? "var(--color-warning)" : "var(--color-navy)"} />
        <text x={W / 2} y={H / 2 + 4} textAnchor="middle" fontSize={9} fill="#fff">{label(focus)}</text>
      </svg>
      <p className="mt-1 text-xs text-muted">Trái: trang trỏ vào ({ins.length}) · Phải: trang được trỏ tới ({outs.length}) · <span className="text-warning">cam = trang mồ côi</span>. Bấm một trang để đổi tâm.</p>
      {focus.orphan ? <p className="mt-1 text-sm text-warning">{focus.path} chưa có link nội bộ trỏ vào.</p> : null}
      <details className="mt-2 text-xs"><summary className="cursor-pointer text-primary">Danh sách dạng văn bản</summary><p>Vào: {ins.map((n) => n.path).join(", ") || "không có"}</p><p>Ra: {outs.map((n) => n.path).join(", ") || "không có"}</p></details>
    </div>
  );
}

function NewProposalDrawer({ target, nodes, siteId, onClose, onCreated }: { target: Node | null; nodes: Node[]; siteId: string; onClose: () => void; onCreated: () => void }) {
  const toast = useToast();
  const [source, setSource] = React.useState("");
  const [anchor, setAnchor] = React.useState("");
  const [before, setBefore] = React.useState("");
  const [after, setAfter] = React.useState("");
  const [reason, setReason] = React.useState("");
  const [err, setErr] = React.useState<ApiError | null>(null);
  React.useEffect(() => { if (target) { setSource(""); setAnchor(""); setBefore(""); setAfter(""); setReason(""); setErr(null); } }, [target]);
  const sources = nodes.filter((n) => n.indexability === "indexable" && n.id !== target?.id && !n.excluded_zone);
  const submit = useAction(async (key: string) => {
    if (!target) return null;
    setErr(null);
    try {
      const r = await api.post("/link-proposals", { site_id: siteId, source_url_id: source, target_url: target.url, anchor: anchor.trim(), paragraph_before: before.trim(), paragraph_after: after.trim(), reason: reason.trim() }, key);
      toast.push({ tone: "success", title: "Đã tạo đề xuất link" });
      onCreated();
      return r;
    } catch (e) {
      setErr(e as ApiError);
      throw e;
    }
  }, { silent: true });
  const invalid = !source ? "Chọn trang nguồn" : anchor.trim().length < 2 ? "Nhập anchor" : before.trim().length < 10 ? "Nhập đoạn trước (ít nhất 10 ký tự)" : !after.includes(anchor.trim()) ? "Đoạn sau phải chứa anchor" : reason.trim().length < 10 ? "Nhập lý do (ít nhất 10 ký tự)" : null;
  return (
    <Drawer open={Boolean(target)} onClose={onClose} title={`Đề xuất link tới ${target?.path ?? ""}`} width={560}
      footer={<><Button onClick={onClose}>Đóng</Button><Button variant="primary" loading={submit.pending} disabledReason={invalid} onClick={() => void submit.run()}>Tạo đề xuất</Button></>}>
      <div className="space-y-3 text-sm">
        <Field label="Trang nguồn" htmlFor="np-src" required hint="Không gồm trang bị loại trừ (checkout, chính sách, tài khoản)"><Select id="np-src" value={source} onChange={(e) => setSource(e.target.value)}><option value="">Chọn</option>{sources.map((n) => <option key={n.id} value={n.id}>{n.path}</option>)}</Select></Field>
        <Field label="Anchor tự nhiên" htmlFor="np-anchor" required hint="Mô tả đúng nội dung đích; tránh lặp exact-match ở nhiều trang"><Input id="np-anchor" value={anchor} onChange={(e) => setAnchor(e.target.value)} /></Field>
        <Field label="Đoạn văn hiện tại" htmlFor="np-before" required><Textarea id="np-before" rows={3} value={before} onChange={(e) => { setBefore(e.target.value); if (!after) setAfter(e.target.value); }} /></Field>
        <Field label="Đoạn văn sau khi chèn" htmlFor="np-after" required hint="Phải chứa nguyên văn anchor"><Textarea id="np-after" rows={3} value={after} onChange={(e) => setAfter(e.target.value)} /></Field>
        <Field label="Lý do / mức liên quan" htmlFor="np-reason" required><Textarea id="np-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        {anchor && after.includes(anchor) ? <blockquote className="rounded-md border border-border bg-subtle/40 p-2"><Highlight text={after} anchor={anchor} /></blockquote> : null}
        {err ? <Notice tone="danger" title={err.code === "HARD_BLOCKER" ? "Đề xuất bị chặn" : err.message}>{err.message} · Mã {err.code}</Notice> : null}
        <StateBadge state="draft" label="Đề xuất mới chưa áp dụng" />
      </div>
    </Drawer>
  );
}
