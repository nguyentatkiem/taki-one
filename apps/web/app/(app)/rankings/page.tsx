"use client";
/**
 * S33 Theo dõi thứ hạng và biến động (/rankings) · nhóm G5. Ảnh tham chiếu docs/spec/ui/SEO_33.jpg.
 * Phân biệt Tìm thấy / Ngoài top N / Lỗi provider / Chưa kiểm tra; lỗi không phải rớt hạng (T083, T084).
 * Vị trí trung bình GSC ở tab riêng, không so trực tiếp với SERP snapshot (T085).
 */
import * as React from "react";
import { ArrowDown, ArrowUp, Bell, Eye, GitCompare, Minus, Plus, Target } from "lucide-react";
import { Button, Card, DataTable, EmptyState, Field, Modal, Notice, Select, StatusBadge, Tabs, useToast, type Column } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { RankChart, SiteSelect, Stat, shortUrl, useSiteSelection } from "@/components/g5-common";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { dateTime, number } from "@/lib/format";
import { useSession } from "@/lib/session";

interface Obs { id: string; observed_on: string; position: number | null; status: string; label: string; error: string | null; url: string | null; serp_features: string[]; provider: string; captured_at: string }
interface Track {
  id: string; keyword_id: string; keyword: string; intent: string | null; engine: string; locale: string; geo: string; device: string; top_n: number; frequency: string; provider: string;
  scope_label: string; current: Obs | null; previous: Obs | null; change: { value: number | null; direction: string; reason_null: string | null };
  gsc_avg_position: { value: number | null; impressions: number; period: string; source: string; reason_null?: string };
}
interface RankData {
  site: { id: string; domain: string };
  summary: { tracked: number; improved: number; declined: number; unchanged: number; outside_top_n: number; errors: number; not_checked: number; not_comparable: number; definition: string };
  items: Track[];
  filter_options: { engines: string[]; geos: string[]; devices: string[] };
  keyword_options: { id: string; text: string; locale: string; tracked: boolean }[];
  source: { provider: string | null; captured_at: string | null; timezone: string };
  gsc_note: string;
}
interface History { track: { id: string; keyword: string; top_n: number; geo: string; device: string; engine: string }; items: Obs[]; gaps: string[]; chart_note: string }

const FEATURE: Record<string, string> = { ai_overview: "AI Overview", paa: "Mọi người cũng hỏi", local_pack: "Local pack", featured_snippet: "Đoạn trích nổi bật", video: "Video" };

function StatusCell({ o, topN }: { o: Obs | null; topN: number }) {
  if (!o || o.status === "not_checked") return <StatusBadge tone="neutral" icon={false}>Chưa kiểm tra</StatusBadge>;
  if (o.status === "error") return <StatusBadge tone="danger" title={o.error ?? undefined}>Lỗi provider</StatusBadge>;
  if (o.status === "outside_top_n") return <StatusBadge tone="neutral" icon={false}>Ngoài top {topN}</StatusBadge>;
  return <span className={`inline-flex min-w-10 justify-center rounded-md px-2 py-0.5 text-sm font-bold tabular-nums ${(o.position ?? 99) <= 3 ? "bg-success-soft text-success" : (o.position ?? 99) <= 10 ? "bg-primary-soft text-primary" : "bg-subtle text-navy"}`}>{o.position}</span>;
}

function ChangeCell({ c }: { c: Track["change"] }) {
  if (c.value === null) return <span className="text-xs text-muted" title={c.reason_null ?? undefined}>{c.direction === "left_top_n" ? "Rời top N" : c.direction === "entered_top_n" ? "Vào top N" : "Không tính"}</span>;
  if (c.value > 0) return <span className="inline-flex items-center gap-0.5 font-semibold text-success"><ArrowUp className="h-3.5 w-3.5" aria-hidden />{c.value}<span className="sr-only"> bậc cải thiện</span></span>;
  if (c.value < 0) return <span className="inline-flex items-center gap-0.5 font-semibold text-danger"><ArrowDown className="h-3.5 w-3.5" aria-hidden />{Math.abs(c.value)}<span className="sr-only"> bậc giảm</span></span>;
  return <span className="inline-flex items-center text-muted"><Minus className="h-3.5 w-3.5" aria-label="Không đổi" /></span>;
}

export default function RankingsPage() {
  const { can } = useSession();
  const toast = useToast();
  const site = useSiteSelection();
  const [f, setF] = useUrlState({ engine: "", geo: "", device: "", status: "", tab: "serp", track: "" });
  const path = `/rank-tracks${qs({ site_id: site.siteId || null, engine: f.engine || null, geo: f.geo || null, device: f.device || null, status: f.status || null })}`;
  const state = useApi<RankData>(path);
  const [addOpen, setAddOpen] = React.useState(false);
  const [form, setForm] = React.useState({ keyword_id: "", geo: "Hà Nội, VN", device: "mobile", top_n: "100" });
  const selected = state.data?.items.find((x) => x.id === f.track) ?? state.data?.items.find((x) => x.current?.status === "found") ?? state.data?.items[0] ?? null;
  const hist = useApi<History>(selected ? `/rank-observations?track_id=${selected.id}` : null);
  const [serp, setSerp] = React.useState<Track | null>(null);
  const add = useAction(async (key: string) => api.post<{ id: string; deduplicated: boolean; note: string }>("/rank-tracks", { keyword_id: form.keyword_id, geo: form.geo, device: form.device, top_n: Number(form.top_n) }, key));
  const canManage = can("rank.manage");

  const columns: Column<Track>[] = [
    { key: "keyword", header: "Từ khoá", sticky: true, width: 220, cell: (r) => <button type="button" className="text-left font-semibold text-navy hover:text-primary" onClick={() => setF({ track: r.id })}>{r.keyword}<span className="block text-xs font-normal text-muted">{r.scope_label}</span></button> },
    { key: "current", header: "Thứ hạng hiện tại", align: "center", cell: (r) => <StatusCell o={r.current} topN={r.top_n} /> },
    { key: "change", header: "Biến động", align: "center", cell: (r) => <ChangeCell c={r.change} /> },
    { key: "url", header: "URL xếp hạng", cell: (r) => (r.current?.url ? <a href={r.current.url} target="_blank" rel="noreferrer" className="block max-w-[220px] truncate text-primary hover:underline">{shortUrl(r.current.url)}</a> : <span className="text-muted">Không có</span>) },
    { key: "features", header: "Tính năng SERP", hideable: true, cell: (r) => (r.current?.serp_features.length ? <span className="flex flex-wrap gap-1">{r.current.serp_features.map((x) => <StatusBadge key={x} tone="info" icon={false}>{FEATURE[x] ?? x}</StatusBadge>)}</span> : <span className="text-muted">Không</span>) },
    { key: "date", header: "Ngày quan sát", hideable: true, cell: (r) => r.current?.observed_on?.split("-").reverse().join("/") ?? "Chưa có" },
    { key: "actions", header: "Thao tác", cell: (r) => <Button size="sm" icon={<Eye className="h-4 w-4" />} onClick={() => setSerp(r)} aria-label={`Mở SERP ${r.keyword}`}>Mở SERP</Button> }
  ];
  const gscColumns: Column<Track>[] = [
    { key: "keyword", header: "Từ khoá", sticky: true, cell: (r) => <span className="font-semibold text-navy">{r.keyword}</span> },
    { key: "gsc", header: "Vị trí TB GSC", align: "center", cell: (r) => (r.gsc_avg_position.value === null ? <span className="text-xs text-muted" title={r.gsc_avg_position.reason_null}>N/A</span> : <span className="font-semibold tabular-nums">{String(r.gsc_avg_position.value).replace(".", ",")}</span>) },
    { key: "imp", header: "Impressions", align: "right", cell: (r) => number(r.gsc_avg_position.impressions) },
    { key: "serp", header: "SERP snapshot (tham khảo)", align: "center", cell: (r) => <StatusCell o={r.current} topN={r.top_n} /> },
    { key: "scope", header: "Phạm vi SERP", cell: (r) => <span className="text-xs text-muted">{r.scope_label}</span> }
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title="Theo dõi thứ hạng và biến động"
        subtitle="Snapshot theo từ khoá, công cụ, địa điểm và thiết bị. Lỗi provider và ngoài top N không được tính là rớt hạng."
        actions={
          <>
            <SiteSelect value={site.siteId} onChange={site.setSiteId} sites={site.sites} />
            <Button icon={<GitCompare className="h-4 w-4" />} onClick={() => setF({ tab: "gsc" })}>So sánh với GSC</Button>
            <Button icon={<Bell className="h-4 w-4" />} disabledReason="Quy tắc cảnh báo thứ hạng chưa hỗ trợ trong bản này; cảnh báo lỗi provider hiện ở trang Vận hành">Tạo cảnh báo</Button>
            <Button variant="primary" icon={<Plus className="h-4 w-4" />} disabledReason={canManage ? null : "Cần quyền quản lý theo dõi thứ hạng"} onClick={() => setAddOpen(true)}>Thêm bộ theo dõi</Button>
          </>
        }
      />
      <MetaBar meta={state.meta} onRefresh={state.reload} />
      <div className="flex flex-wrap items-end gap-3 rounded-lg border border-border bg-surface p-3">
        {(["engine", "geo", "device"] as const).map((k) => (
          <Field key={k} label={k === "engine" ? "Công cụ" : k === "geo" ? "Địa điểm" : "Thiết bị"} className="min-w-[150px] flex-1 sm:flex-none">
            <Select value={f[k]} onChange={(e) => setF({ [k]: e.target.value, track: null })} aria-label={k}>
              <option value="">Tất cả</option>
              {(state.data?.filter_options[k === "engine" ? "engines" : k === "geo" ? "geos" : "devices"] ?? []).map((v) => <option key={v} value={v}>{v === "google" ? "Google" : v === "mobile" ? "Mobile" : v === "desktop" ? "Desktop" : v}</option>)}
            </Select>
          </Field>
        ))}
        <Field label="Trạng thái" className="min-w-[170px] flex-1 sm:flex-none">
          <Select value={f.status} onChange={(e) => setF({ status: e.target.value, track: null })}>
            <option value="">Tất cả</option>
            <option value="found">Tìm thấy</option>
            <option value="outside_top_n">Ngoài top N</option>
            <option value="error">Lỗi provider</option>
            <option value="not_checked">Chưa kiểm tra</option>
          </Select>
        </Field>
      </div>
      <Tabs tabs={[{ key: "serp", label: "SERP snapshot" }, { key: "gsc", label: "GSC average position" }]} value={f.tab === "gsc" ? "gsc" : "serp"} onChange={(v) => setF({ tab: v })} />
      <ApiState state={state}>
        {(d) => (
          <>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-6">
              <Stat label="Từ khoá theo dõi" value={d.summary.tracked} icon={<Target className="h-5 w-5" />} />
              <Stat label="Cải thiện" value={d.summary.improved} tone="good" icon={<ArrowUp className="h-5 w-5" />} hint="Cả hai lần đều tìm thấy" />
              <Stat label="Giảm" value={d.summary.declined} tone="bad" icon={<ArrowDown className="h-5 w-5" />} hint="Cả hai lần đều tìm thấy" />
              <Stat label="Không đổi" value={d.summary.unchanged} icon={<Minus className="h-5 w-5" />} />
              <Stat label={`Ngoài top N`} value={d.summary.outside_top_n} hint="Đã quan sát, không thấy URL" />
              <Stat label="Lỗi / chưa kiểm" value={`${d.summary.errors} / ${d.summary.not_checked}`} tone={d.summary.errors ? "warn" : "neutral"} hint="Không phải rớt hạng" />
            </div>
            {f.tab === "gsc" ? (
              <Card title="Vị trí trung bình GSC theo từ khoá" subtitle="Nguồn khác với SERP snapshot: không phải lỗi mâu thuẫn">
                <Notice tone="info" className="mb-3">{d.gsc_note}</Notice>
                <DataTable columns={gscColumns} rows={d.items} rowKey={(r) => r.id} caption="Vị trí trung bình GSC" footer={{ total: d.items.length, source: "GSC Search Analytics (query, 01-28/11/2026)" }}
                  mobileCard={(r) => <div className="space-y-1 text-sm"><p className="font-semibold text-navy">{r.keyword}</p><p>GSC TB: {r.gsc_avg_position.value ?? "N/A"} · SERP: {r.current?.label ?? "Chưa kiểm tra"}</p></div>} />
              </Card>
            ) : (
              <div className="grid grid-cols-1 gap-5 xl:grid-cols-5">
                <Card title="Thứ hạng từ khoá (SERP snapshot)" subtitle={d.summary.definition} className="xl:col-span-3">
                  <DataTable columns={columns} rows={d.items} rowKey={(r) => r.id} caption="Thứ hạng từ khoá" onRowClick={(r) => setF({ track: r.id })}
                    empty={<EmptyState title="Chưa có bộ theo dõi" description="Thêm bộ theo dõi: chọn từ khoá, địa điểm và thiết bị. Lần kiểm tra đầu chạy theo lịch của provider." />}
                    footer={{ total: d.items.length, source: `Nguồn: ${d.source.provider ?? "chưa có provider"}`, asOf: d.source.captured_at ? dateTime(d.source.captured_at) : null }}
                    mobileCard={(r) => (
                      <div className="space-y-1.5 text-sm">
                        <p className="font-semibold text-navy">{r.keyword}</p>
                        <p className="text-xs text-muted">{r.scope_label}</p>
                        <div className="flex items-center gap-3"><StatusCell o={r.current} topN={r.top_n} /><ChangeCell c={r.change} /></div>
                        <Button size="sm" onClick={(e) => { e.stopPropagation(); setSerp(r); }}>Mở SERP</Button>
                      </div>
                    )} />
                </Card>
                <Card title="Biến động thứ hạng" subtitle={selected ? `${selected.keyword} · ${selected.scope_label}` : "Chọn từ khoá"} className="xl:col-span-2">
                  {selected ? (
                    <div className="space-y-3">
                      <Field label="Từ khoá">
                        <Select value={selected.id} onChange={(e) => setF({ track: e.target.value })}>
                          {d.items.map((x) => <option key={x.id} value={x.id}>{x.keyword} · {x.geo} · {x.device}</option>)}
                        </Select>
                      </Field>
                      <ApiState state={hist} skeletonRows={4}>
                        {(h) => (
                          <>
                            <RankChart topN={h.track.top_n} points={h.items.map((o) => ({ date: o.observed_on, position: o.position, status: o.status }))} summary={`Lịch sử thứ hạng "${h.track.keyword}": ${h.items.map((o) => `${o.observed_on} ${o.label}`).join("; ")}`} />
                            <p className="text-xs text-muted">{h.chart_note}</p>
                            {h.gaps.map((g) => <Notice key={g} tone="warning">{g}</Notice>)}
                            <ul className="divide-y divide-border text-sm">
                              {[...h.items].reverse().map((o) => (
                                <li key={o.id} className="flex items-center justify-between gap-3 py-2">
                                  <span>{o.observed_on.split("-").reverse().join("/")}</span>
                                  <StatusCell o={o} topN={h.track.top_n} />
                                  <span className="hidden text-xs text-muted sm:inline">{o.provider}</span>
                                </li>
                              ))}
                            </ul>
                          </>
                        )}
                      </ApiState>
                    </div>
                  ) : <EmptyState title="Chưa có lịch sử" />}
                </Card>
              </div>
            )}
            <Notice tone="info" title="Lưu ý về nguồn">
              Vị trí trung bình GSC không phải thứ hạng cố định. Ngoài top N nghĩa là đã quan sát nhưng không thấy URL trong phạm vi theo dõi; Lỗi provider hoặc Chưa kiểm tra là thiếu dữ liệu, không quy thành hạng 100 hay tụt hạng. Nguồn: {d.source.provider ?? "chưa có"} · cập nhật {d.source.captured_at ? dateTime(d.source.captured_at) : "chưa rõ"} ({d.source.timezone}).
            </Notice>
          </>
        )}
      </ApiState>

      <Modal open={Boolean(serp)} onClose={() => setSerp(null)} title={serp ? `SERP snapshot: ${serp.keyword}` : ""} size="md">
        {serp ? (
          <div className="space-y-3 text-sm">
            <p className="text-muted">{serp.scope_label} · top {serp.top_n} · {serp.provider}</p>
            {[serp.current, serp.previous].map((o, i) => (
              <div key={i} className="rounded-md border border-border p-3">
                <p className="font-semibold text-navy">{i === 0 ? "Lần gần nhất" : "Lần trước"}: {o ? o.observed_on.split("-").reverse().join("/") : "Không có"}</p>
                {o ? (
                  <ul className="mt-1 space-y-1">
                    <li>Kết quả: {o.label}</li>
                    {o.error ? <li className="text-danger">Lỗi: {o.error}</li> : null}
                    {o.url ? <li>URL: <a href={o.url} target="_blank" rel="noreferrer" className="text-primary hover:underline">{shortUrl(o.url)}</a></li> : null}
                    <li>Tính năng SERP: {o.serp_features.length ? o.serp_features.map((x) => FEATURE[x] ?? x).join(", ") : "Không ghi nhận"}</li>
                    <li className="text-xs text-muted">Thu thập {dateTime(o.captured_at)}</li>
                  </ul>
                ) : null}
              </div>
            ))}
            <Notice tone="info">Snapshot là quan sát tại một địa điểm và thiết bị; kết quả SERP thay đổi theo người tìm.</Notice>
          </div>
        ) : null}
      </Modal>

      <Modal open={addOpen} onClose={() => setAddOpen(false)} title="Thêm bộ theo dõi" size="md"
        footer={<><Button onClick={() => setAddOpen(false)}>Huỷ</Button><span className="w-3" /><Button variant="primary" loading={add.pending} disabledReason={!form.keyword_id ? "Chọn từ khoá" : form.geo.trim().length < 2 ? "Nhập địa điểm" : null}
          onClick={async () => {
            const r = await add.run();
            if (r) {
              toast.push({ tone: r.data.deduplicated ? "info" : "success", title: r.data.deduplicated ? "Đã có bộ theo dõi cùng phạm vi" : "Đã thêm bộ theo dõi", detail: r.data.note });
              setAddOpen(false);
              setF({ track: r.data.id });
              state.reload();
            }
          }}>Thêm</Button></>}>
        <div className="space-y-3">
          <Field label="Từ khoá" htmlFor="rk-kw" required>
            <Select id="rk-kw" value={form.keyword_id} onChange={(e) => setForm({ ...form, keyword_id: e.target.value })}>
              <option value="">Chọn từ khoá của dự án</option>
              {(state.data?.keyword_options ?? []).map((k) => <option key={k.id} value={k.id}>{k.text} ({k.locale}){k.tracked ? " · đã theo dõi" : ""}</option>)}
            </Select>
          </Field>
          <Field label="Địa điểm" htmlFor="rk-geo" required hint="Ví dụ: Hà Nội, VN. Thứ hạng khác nhau theo địa điểm.">
            <input id="rk-geo" value={form.geo} onChange={(e) => setForm({ ...form, geo: e.target.value })} className="h-10 w-full rounded-md border border-border-strong px-3 text-sm focus:border-primary focus:outline-none" />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Thiết bị" htmlFor="rk-dev">
              <Select id="rk-dev" value={form.device} onChange={(e) => setForm({ ...form, device: e.target.value })}><option value="mobile">Mobile</option><option value="desktop">Desktop</option></Select>
            </Field>
            <Field label="Top N" htmlFor="rk-top">
              <Select id="rk-top" value={form.top_n} onChange={(e) => setForm({ ...form, top_n: e.target.value })}>{["10", "20", "50", "100"].map((n) => <option key={n} value={n}>Top {n}</option>)}</Select>
            </Field>
          </div>
          <Notice tone="info">Trùng từ khoá + công cụ + locale + địa điểm + thiết bị sẽ dùng lại bộ theo dõi đã có. Lần đầu hiển thị "Chưa kiểm tra" cho tới khi provider trả kết quả.</Notice>
        </div>
      </Modal>
    </div>
  );
}
