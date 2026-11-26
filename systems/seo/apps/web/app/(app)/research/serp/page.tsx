"use client";
/**
 * S11 Đối thủ và SERP (docs/spec/ui/SEO_11.jpg). Bộ lọc truy vấn/thiết bị/vị trí/snapshot trên URL; kết quả SERP
 * có engine, vị trí, thiết bị, thời điểm, provider, license; kết quả của site được đánh dấu; đối thủ do doanh
 * nghiệp xác nhận; so sánh hai snapshot cảnh báo khi khác phạm vi. Snapshot không đại diện mọi người dùng.
 */
import * as React from "react";
import { BellPlus, Camera, GitCompare } from "lucide-react";
import { Button, Card, DataTable, EmptyState, Notice, StatusBadge, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { CaptureDialog, CompareDialog, CompetitorDialog, DEVICE_LABEL, FEATURE_LABEL, RANK_TYPE_LABEL, SerpResults, type Competitor, type SnapshotList } from "@/components/g2-serp";
import { FilterSelect, SiteSelect } from "@/components/g2-shared";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { dateTime, number } from "@/lib/format";
import { useSession } from "@/lib/session";

const DEFAULTS = { site_id: "", query: "", device: "", geo: "", snapshot: "" };

export default function SerpPage() {
  const { can, session } = useSession();
  const toast = useToast();
  const [f, setF] = useUrlState(DEFAULTS);
  const [dialog, setDialog] = React.useState<null | "capture" | "compare" | "competitor">(null);
  const state = useApi<SnapshotList>(`/serp-snapshots${qs({ site_id: f.site_id, query: f.query, device: f.device, geo: f.geo, limit: 50 })}`);
  const comps = useApi<Competitor[]>(`/competitors${qs({ site_id: f.site_id })}`);
  const canRun = can("serp.run");
  const siteId = f.site_id || session?.current?.sites[0]?.id || "";
  const toggle = useAction(async (key, c: Competitor) => (await api.patch(`/competitors/${c.id}`, { expected_version: c.version, tracked: !c.tracked }, key)).data);
  const d = state.data;
  const snap = d ? d.items.find((s) => s.id === f.snapshot) ?? d.items[0] ?? null : null;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Đối thủ và SERP"
        subtitle="Phân tích kết quả tìm kiếm tại vị trí, thiết bị và thời điểm cụ thể."
        actions={
          <>
            <Button icon={<Camera className="h-4 w-4" />} onClick={() => setDialog("capture")} disabledReason={canRun ? (d ? null : "Đang tải dữ liệu") : "Cần quyền chạy SERP"}>Chụp snapshot</Button>
            <Button icon={<GitCompare className="h-4 w-4" />} onClick={() => setDialog("compare")} disabledReason={d && d.items.length >= 2 ? null : "Cần ít nhất hai snapshot trong bộ lọc"}>So sánh</Button>
            <Button variant="primary" icon={<BellPlus className="h-4 w-4" />} onClick={() => setDialog("competitor")} disabledReason={canRun ? null : "Cần quyền chạy SERP để xác nhận đối thủ"}>Theo dõi đối thủ</Button>
          </>
        }
      />
      <MetaBar meta={state.meta} onRefresh={state.reload} label="Snapshot mới nhất" />
      <ApiState state={state}>
        {(data) => {
          const top5 = snap?.results.filter((r) => r.rank_type === "organic").slice(0, 5) ?? [];
          const typeCounts = snap ? Object.entries(snap.results.reduce<Record<string, number>>((a, r) => ({ ...a, [r.rank_type]: (a[r.rank_type] ?? 0) + 1 }), {})) : [];
          return (
            <>
              <Card>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5">
                  <SiteSelect value={f.site_id} onChange={(v) => setF({ site_id: v || null, snapshot: null })} />
                  <FilterSelect label="Từ khoá" value={f.query} onChange={(v) => setF({ query: v || null, snapshot: null })} options={data.facets.queries.map((q) => ({ value: q.query, label: `${q.query} (${q.count})` }))} allLabel="Tất cả truy vấn" />
                  <FilterSelect label="Vị trí" value={f.geo} onChange={(v) => setF({ geo: v || null, snapshot: null })} options={data.facets.geos.map((g) => ({ value: g, label: g }))} />
                  <FilterSelect label="Thiết bị" value={f.device} onChange={(v) => setF({ device: v || null, snapshot: null })} options={data.facets.devices.map((x) => ({ value: x, label: DEVICE_LABEL[x] ?? x }))} />
                  <FilterSelect label="Thời điểm snapshot" value={snap?.id ?? ""} onChange={(v) => setF({ snapshot: v || null })} options={data.items.map((s) => ({ value: s.id, label: `${dateTime(s.captured_at)} · ${s.query} · ${DEVICE_LABEL[s.device]}${s.status !== "ok" ? " (lỗi)" : ""}` }))} allLabel="Mới nhất" />
                </div>
              </Card>

              <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
                <Card className="xl:col-span-6" title="Kết quả tìm kiếm (SERP)" actions={<StatusBadge tone="info" icon={false}>Snapshot mẫu</StatusBadge>}
                  subtitle={snap ? `"${snap.query}" · ${snap.scope_label} · ${dateTime(snap.captured_at)} · ${snap.provider}` : undefined}>
                  {snap ? (
                    <>
                      <p className="mb-2 text-xs text-muted">License: {snap.license}{snap.features.length ? ` · Tính năng: ${snap.features.map((x) => FEATURE_LABEL[x] ?? x).join(", ")}` : ""}</p>
                      <SerpResults snap={snap} />
                    </>
                  ) : <EmptyState title="Chưa có snapshot trong bộ lọc" description="Chụp snapshot mới cho truy vấn, thiết bị và vị trí cần phân tích." />}
                </Card>
                <div className="space-y-5 xl:col-span-6">
                  <Card title="So sánh đối thủ trong top 5" subtitle={snap ? `Theo snapshot đang chọn (${DEVICE_LABEL[snap.device]}, ${snap.geo})` : undefined}>
                    {top5.length ? (
                      <div className="overflow-x-auto">
                        <table className="w-full text-sm">
                          <caption className="sr-only">Top 5 kết quả organic của snapshot</caption>
                          <thead className="bg-table-head text-left text-navy"><tr><th className="px-2 py-2">Hạng</th><th className="px-2 py-2">Tên miền</th><th className="px-2 py-2">Định dạng</th><th className="px-2 py-2">Vai trò</th></tr></thead>
                          <tbody>{top5.map((r) => (
                            <tr key={r.id} className="border-t border-border"><td className="px-2 py-2 tabular-nums">{r.rank}</td><td className="px-2 py-2 font-medium text-navy">{r.domain}</td><td className="px-2 py-2 text-xs">{r.content_type ?? "N/A"}</td>
                              <td className="px-2 py-2">{r.is_own ? <StatusBadge tone="success" icon={false}>Website của bạn</StatusBadge> : r.is_competitor ? <StatusBadge tone="warning" icon={false}>Đối thủ theo dõi</StatusBadge> : <span className="text-xs text-muted">Chưa xác nhận</span>}</td></tr>
                          ))}</tbody>
                        </table>
                        <p className="mt-1 text-xs text-muted">Bằng chứng gốc và độ mới của bài đối thủ: N/A (provider minh hoạ không trả).</p>
                      </div>
                    ) : <EmptyState title="Không có kết quả organic" />}
                  </Card>
                  <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                    <Card title="Tổng quan SERP">
                      {typeCounts.length ? (
                        <ul className="space-y-2 text-sm">{typeCounts.map(([k, n]) => (
                          <li key={k} className="flex items-center gap-2"><span className="w-36 shrink-0">{RANK_TYPE_LABEL[k] ?? k}</span><span className="h-2 flex-1 overflow-hidden rounded bg-subtle"><span className="block h-full rounded bg-primary" style={{ width: `${(n / Math.max(1, snap!.results.length)) * 100}%` }} /></span><span className="w-6 text-right font-semibold tabular-nums">{n}</span></li>
                        ))}</ul>
                      ) : <p className="text-sm text-muted">Không có kết quả để tổng hợp.</p>}
                    </Card>
                    <Card title="Nhận định nhanh" subtitle="Tính từ snapshot, không phải dự báo">
                      {snap && snap.status === "ok" ? (
                        <ul className="list-disc space-y-1 pl-4 text-sm">
                          <li>Vị trí tốt nhất của site: {snap.own_best_rank ?? `không có trong ${snap.result_count} kết quả`}</li>
                          <li>{snap.own_urls.length > 1 ? `${snap.own_urls.length} URL của site cùng xuất hiện: ứng viên review intent, không tự gộp` : "Một hoặc không URL của site xuất hiện"}</li>
                          <li>Đối thủ theo dõi trong top 5: {top5.filter((r) => r.is_competitor).length}</li>
                          <li>Tính năng SERP: {snap.features.map((x) => FEATURE_LABEL[x] ?? x).join(", ") || "không có"}</li>
                        </ul>
                      ) : <p className="text-sm text-muted">Snapshot lỗi hoặc chưa chọn: không rút nhận định.</p>}
                    </Card>
                  </div>
                </div>
              </div>

              <Card title="Đối thủ do doanh nghiệp xác nhận" subtitle="Số lần xuất hiện tính trên snapshot hợp lệ của website đang chọn">
                <ApiState state={comps} skeletonRows={3}>
                  {(list) => (
                    <DataTable<Competitor> caption="Danh sách đối thủ" rowKey={(c) => c.id} rows={list} empty={<EmptyState title="Chưa có đối thủ" description="Bấm Theo dõi đối thủ để thêm tên miền do doanh nghiệp xác nhận." />} columns={[
                      { key: "domain", header: "Tên miền", cell: (c) => <span className="font-semibold text-navy">{c.domain}<span className="block text-xs font-normal text-muted">{c.name}</span></span> },
                      { key: "appear", header: "Xuất hiện", align: "right", cell: (c) => `${number(c.appearances)} lần / ${number(c.queries)} truy vấn` },
                      { key: "best", header: "Hạng tốt nhất", align: "right", cell: (c) => c.best_rank ?? "N/A" },
                      { key: "by", header: "Xác nhận bởi", cell: (c) => <span className="text-xs">{c.confirmed_by_name ?? "N/A"}{c.created_at ? ` · ${dateTime(c.created_at)}` : ""}</span> },
                      { key: "note", header: "Ghi chú", hideable: true, cell: (c) => <span className="text-xs text-muted">{c.note ?? ""}</span> },
                      { key: "tracked", header: "Theo dõi", cell: (c) => (
                        <span className="flex items-center gap-2">
                          <StatusBadge tone={c.tracked ? "success" : "neutral"}>{c.tracked ? "Đang theo dõi" : "Ngừng theo dõi"}</StatusBadge>
                          <Button size="sm" variant="ghost" loading={toggle.pending} disabledReason={canRun ? null : "Cần quyền chạy SERP"} onClick={() => toggle.run(c).then((r) => { if (r) { toast.push({ tone: "success", title: c.tracked ? "Đã ngừng theo dõi" : "Đã theo dõi lại" }); comps.reload(); state.reload(); } })}>{c.tracked ? "Ngừng" : "Theo dõi lại"}</Button>
                        </span>
                      ) }
                    ]} />
                  )}
                </ApiState>
              </Card>

              {data.capture.runs.length ? (
                <Card title="Lần chụp SERP gần đây">
                  <ul className="divide-y divide-border text-sm">{data.capture.runs.map((r) => (
                    <li key={r.id} className="flex flex-wrap justify-between gap-2 py-2"><span className="text-xs text-muted">{dateTime(r.created_at)}</span>{r.state === "done" ? <StatusBadge tone="success">Hoàn tất</StatusBadge> : <StatusBadge tone="danger">{r.error ?? r.state}</StatusBadge>}</li>
                  ))}</ul>
                </Card>
              ) : null}

              <Notice tone="info"><strong>Snapshot không đại diện mọi người dùng; không sao chép bài đối thủ.</strong> Đây là dữ liệu minh hoạ phục vụ phân tích, không phải dữ liệu thời gian thực hay cam kết thứ hạng.</Notice>

              <CaptureDialog open={dialog === "capture"} onClose={() => setDialog(null)} siteId={siteId} queries={data.facets.queries} capture={data.capture} defaults={{ query: snap?.query ?? f.query, device: f.device || snap?.device || "mobile", geo: f.geo || snap?.geo || "Hà Nội, VN" }} onDone={(id) => { setF({ snapshot: id, query: null, device: null, geo: null }); state.reload(); }} />
              <CompareDialog open={dialog === "compare"} onClose={() => setDialog(null)} snapshots={data.items} defaultA={snap?.id ?? null} />
              <CompetitorDialog open={dialog === "competitor"} onClose={() => setDialog(null)} onDone={() => { comps.reload(); state.reload(); }} />
            </>
          );
        }}
      </ApiState>
    </div>
  );
}
