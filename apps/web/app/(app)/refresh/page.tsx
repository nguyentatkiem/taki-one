"use client";
/**
 * S21 Phát hiện suy giảm và làm mới (/refresh) · nhóm G3 (docs/spec/ui/SEO_21.jpg).
 * So clicks/impressions theo trang giữa hai kỳ 28 ngày hoàn chỉnh (GSC cấp trang). Kỳ thiếu ngày → "chưa đủ dữ
 * liệu", không kết luận tụt. Lý do là giả thuyết có bằng chứng; biểu đồ trước/sau không chứng minh nhân quả.
 * Hành động: tạo brief làm mới, tạo việc, đánh dấu cần làm mới, hoãn. Không có nút xoá (0 clicks không phải lý do xoá).
 */
import * as React from "react";
import Link from "next/link";
import { CalendarClock, FilePlus2, ListPlus, RefreshCw, TestTubes } from "lucide-react";
import { Button, Card, DataTable, Drawer, EmptyState, Field, Input, KeyValue, LineChart, Modal, Notice, Select, StateBadge, StatusBadge, Textarea, cn, useToast, type Column } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { ProblemNotice } from "@/components/g3-shared";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { dateTime, number, signedPercent } from "@/lib/format";
import { useSession } from "@/lib/session";

interface Hyp { key: string; label: string; status: "supported" | "not_supported" | "unknown"; evidence: { label: string; value: string; source: string }[] }
interface Page {
  url: string; path: string; title: string | null; url_id: string | null;
  content: { id: string; title: string; state: string; version: number; refresh_reason: string | null; brief_id: string | null; can_mark: boolean } | null;
  clicks: { current: number; previous: number; change: number | null; reason_null: string | null };
  impressions: { current: number; previous: number; change: number | null; reason_null: string | null };
  ctr: { current: number | null; previous: number | null }; position: { current: number | null; previous: number | null };
  complete_days: { current: number; previous: number; expected: number };
  incomplete: boolean; declining: boolean; hypotheses: Hyp[]; supported: string[]; confidence: "high" | "medium" | "low";
  daily: { current: (number | null)[]; previous: (number | null)[] };
  last_decision: { action: string; reason: string; defer_until: string | null; created_at: string } | null; deferred_until: string | null;
}
interface Data { site: { id: string; domain: string }; period: { current: { start: string; end: string }; previous: { start: string; end: string }; days: number }; threshold: number; candidates: Page[]; incomplete: Page[]; stable_count: number; zero_click_pages: number; pages_total: number; annotations: { id: string; date: string; kind: string; title: string }[]; seasonality_known: boolean; can: { mark: boolean; brief: boolean; work_item: boolean; defer: boolean } }

const CONF_LABEL: Record<string, string> = { high: "Cao", medium: "Trung bình", low: "Thấp" };
const ACTION_LABEL: Record<string, string> = { mark_candidate: "Đánh dấu cần làm mới", create_brief: "Tạo brief làm mới", create_work_item: "Tạo việc làm mới", defer: "Hoãn" };

export default function RefreshPage() {
  const toast = useToast();
  const { session } = useSession();
  const sites = session?.current?.sites ?? [];
  const [f, setF] = useUrlState({ site_id: "", url: "" });
  const state = useApi<Data>(`/refresh-candidates${qs({ site_id: f.site_id })}`);
  const [act, setAct] = React.useState<{ page: Page; action: string; reason: string; defer_until: string } | null>(null);
  const decide = useAction(async (key) => {
    const a = act!;
    const r = await api.post<{ result_ref: string | null }>("/refresh-decisions", { site_id: state.data!.site.id, url: a.page.url, action: a.action, reason: a.reason.trim(), ...(a.action === "defer" ? { defer_until: a.defer_until } : {}), ...(a.action === "mark_candidate" && a.page.content ? { expected_version: a.page.content.version } : {}) }, key);
    toast.push({ tone: "success", title: ACTION_LABEL[a.action], detail: a.action === "create_brief" ? "Brief kế thừa URL và baseline; không tự xuất bản" : undefined });
    setAct(null);
    state.reload();
    return r;
  });
  const columns: Column<Page>[] = [
    { key: "url", header: "URL", sticky: true, cell: (p) => <div className="min-w-[200px]"><button type="button" onClick={(e) => { e.stopPropagation(); setF({ url: p.url }); }} className="text-left font-semibold text-primary hover:underline">{p.path}</button>{p.title ? <p className="truncate text-xs text-muted">{p.title}</p> : null}</div> },
    { key: "clicks", header: "Clicks (kỳ này / trước)", align: "right", cell: (p) => <span className="tabular-nums">{number(p.clicks.current)} / {number(p.clicks.previous)}</span> },
    { key: "delta", header: "Thay đổi", align: "right", cell: (p) => (p.clicks.change === null ? <span className="text-xs text-muted" title={p.clicks.reason_null ?? undefined}>N/A</span> : <span className={cn("font-semibold tabular-nums", p.clicks.change < 0 ? "text-danger" : "text-success")}>{signedPercent(p.clicks.change)}</span>) },
    { key: "impr", header: "Impressions", align: "right", hideable: true, cell: (p) => (p.impressions.change === null ? "N/A" : signedPercent(p.impressions.change)) },
    { key: "pos", header: "Vị trí TB", align: "right", hideable: true, cell: (p) => `${p.position.current ?? "N/A"} (trước ${p.position.previous ?? "N/A"})` },
    { key: "hyp", header: "Giả thuyết có bằng chứng", cell: (p) => (p.supported.length ? <span className="text-xs">{p.supported.map((k) => p.hypotheses.find((h) => h.key === k)?.label).join("; ")}</span> : <span className="text-xs text-muted">Chưa rõ nguyên nhân</span>) },
    { key: "conf", header: "Độ tin cậy", cell: (p) => <StatusBadge tone={p.confidence === "high" ? "success" : p.confidence === "medium" ? "info" : "neutral"}>{CONF_LABEL[p.confidence]}</StatusBadge> },
    { key: "state", header: "Nội dung", hideable: true, cell: (p) => (p.content ? <StateBadge state={p.content.state} /> : <span className="text-xs text-muted">Chưa gắn</span>) },
    { key: "decision", header: "Quyết định gần nhất", hideable: true, cell: (p) => (p.deferred_until ? <StatusBadge tone="neutral">Hoãn tới {p.deferred_until}</StatusBadge> : p.last_decision ? <span className="text-xs">{ACTION_LABEL[p.last_decision.action]}</span> : <span className="text-xs text-muted">Chưa có</span>) }
  ];
  return (
    <div className="space-y-5">
      <PageHeader title="Phát hiện suy giảm và làm mới" subtitle="Tách suy giảm nhu cầu, vị trí, CTR và kỹ thuật. So hai kỳ cùng độ dài; không xoá trang vì ít clicks." actions={sites.length > 1 ? <Select aria-label="Website" value={f.site_id} onChange={(e) => setF({ site_id: e.target.value || null, url: null })} className="w-auto">{sites.map((s) => <option key={s.id} value={s.id}>{s.domain}</option>)}</Select> : null} />
      <MetaBar meta={state.meta} onRefresh={state.reload} />
      <ApiState state={state}>
        {(d) => {
          const sel = [...d.candidates, ...d.incomplete].find((p) => p.url === f.url) ?? d.candidates[0] ?? null;
          const labels = Array.from({ length: d.period.days }, (_, i) => `Ngày ${i + 1}`);
          return (
            <>
              <Notice tone="warning" title="Giả thuyết cần kiểm chứng">Kỳ {d.period.current.start} đến {d.period.current.end} so với {d.period.previous.start} đến {d.period.previous.end} (cùng {d.period.days} ngày). Biểu đồ trước/sau không chứng minh nhân quả. Ngưỡng suy giảm: clicks giảm từ {Math.round(Math.abs(d.threshold) * 100)}%.</Notice>
              <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
                <Card bodyClassName="p-4"><p className="text-xs text-muted">Trang suy giảm</p><p className="text-2xl font-extrabold text-navy">{d.candidates.length}</p></Card>
                <Card bodyClassName="p-4"><p className="text-xs text-muted">Chưa đủ dữ liệu (không kết luận)</p><p className="text-2xl font-extrabold text-warning">{d.incomplete.length}</p></Card>
                <Card bodyClassName="p-4"><p className="text-xs text-muted">Ổn định hoặc tăng</p><p className="text-2xl font-extrabold text-navy">{d.stable_count}</p></Card>
                <Card bodyClassName="p-4"><p className="text-xs text-muted">Trang 0 clicks kỳ này</p><p className="text-2xl font-extrabold text-navy">{d.zero_click_pages}</p><p className="text-[11px] text-muted">Không phải lý do để xoá</p></Card>
              </div>
              {sel ? (
                <Card title={`Clicks theo ngày: ${sel.path}`} subtitle="Kỳ này so với kỳ trước, căn theo thứ tự ngày" actions={<Button size="sm" onClick={() => setF({ url: sel.url })}>Phân tích</Button>}>
                  <LineChart labels={labels} series={[{ key: "cur", label: `Kỳ này (${d.period.current.start}..${d.period.current.end})`, color: "#0176D3", values: sel.daily.current.map((v) => v ?? 0) }, { key: "prev", label: `Kỳ trước (${d.period.previous.start}..${d.period.previous.end})`, color: "#94A3B8", values: sel.daily.previous.map((v) => v ?? 0) }]} yFormat={(v) => number(v)} yLabel="Clicks" summary={`Clicks ${sel.path}: kỳ này ${sel.clicks.current}, kỳ trước ${sel.clicks.previous}${sel.incomplete ? "; có ngày thiếu dữ liệu" : ""}`} />
                  {sel.incomplete ? <p className="mt-2 text-xs text-warning">Ngày thiếu dữ liệu được vẽ bằng 0 trên biểu đồ nhưng không tính là 0 khi so sánh: kỳ này chưa kết luận.</p> : null}
                  {d.annotations.length ? <ul className="mt-3 space-y-1 text-xs text-muted">{d.annotations.map((a) => <li key={a.id}>{a.date} · {a.kind}: {a.title}</li>)}</ul> : <p className="mt-3 text-xs text-muted">Không có ghi chú thay đổi (release, thuật toán, tracking) trong hai kỳ.</p>}
                </Card>
              ) : null}
              <DataTable columns={columns} rows={d.candidates} rowKey={(p) => p.url} onRowClick={(p) => setF({ url: p.url })} caption="Trang suy giảm" empty={<EmptyState title="Không có trang suy giảm vượt ngưỡng" description="So sánh chỉ chạy trên hai kỳ đủ ngày dữ liệu." />} footer={{ total: d.candidates.length, source: `GSC cấp trang · ${d.site.domain}` }}
                mobileCard={(p) => <div className="space-y-1"><p className="font-semibold text-navy">{p.path}</p><p className="text-xs">Clicks {number(p.clicks.current)} / {number(p.clicks.previous)} · <span className="text-danger">{p.clicks.change === null ? "N/A" : signedPercent(p.clicks.change)}</span></p><StatusBadge tone="neutral">Tin cậy {CONF_LABEL[p.confidence]}</StatusBadge></div>} />
              {d.incomplete.length ? (
                <Card title="Chưa đủ dữ liệu để kết luận" subtitle="Kỳ có ngày thiếu: không gọi là suy giảm">
                  <ul className="space-y-1.5 text-sm">{d.incomplete.map((p) => <li key={p.url} className="flex flex-wrap items-center justify-between gap-2"><button type="button" onClick={() => setF({ url: p.url })} className="text-left text-primary hover:underline">{p.path}</button><span className="text-xs text-muted">{p.complete_days.current}/{p.complete_days.expected} ngày kỳ này · {p.complete_days.previous}/{p.complete_days.expected} kỳ trước</span></li>)}</ul>
                </Card>
              ) : null}
              <Drawer open={Boolean(f.url) && Boolean(sel)} onClose={() => setF({ url: null })} width={560} title={sel ? `Phân tích: ${sel.path}` : ""} footer={sel ? <>
                <Button icon={<TestTubes className="h-4 w-4" />} disabledReason="Chọn canary làm mới cần thử nghiệm có nhóm đối chứng ở màn Thử nghiệm">Chọn canary</Button>
                <Button icon={<CalendarClock className="h-4 w-4" />} disabledReason={d.can.defer ? null : "Cần quyền quản lý brief, lộ trình hoặc duyệt"} onClick={() => setAct({ page: sel, action: "defer", reason: "", defer_until: "" })}>Hoãn</Button>
                <Button icon={<ListPlus className="h-4 w-4" />} disabledReason={!d.can.work_item ? "Cần quyền quản lý lộ trình hoặc brief" : sel.incomplete ? "Dữ liệu hai kỳ chưa đầy đủ" : null} onClick={() => setAct({ page: sel, action: "create_work_item", reason: "", defer_until: "" })}>Tạo việc</Button>
                <Button icon={<RefreshCw className="h-4 w-4" />} disabledReason={!d.can.mark ? "Cần quyền sửa nội dung, quản lý brief hoặc duyệt" : !sel.content ? "URL chưa gắn nội dung trong kho" : !sel.content.can_mark ? `Nội dung đang ${sel.content.state}: không chuyển sang cần làm mới` : sel.incomplete ? "Dữ liệu hai kỳ chưa đầy đủ" : null} onClick={() => setAct({ page: sel, action: "mark_candidate", reason: "", defer_until: "" })}>Đánh dấu cần làm mới</Button>
                <Button variant="primary" icon={<FilePlus2 className="h-4 w-4" />} disabledReason={!d.can.brief ? "Cần quyền quản lý brief" : sel.incomplete ? "Dữ liệu hai kỳ chưa đầy đủ" : null} onClick={() => setAct({ page: sel, action: "create_brief", reason: "", defer_until: "" })}>Tạo brief làm mới</Button>
              </> : undefined}>
                {sel ? (
                  <div className="space-y-4">
                    <div className="flex flex-wrap gap-2">{sel.incomplete ? <StatusBadge tone="warning">Chưa đủ dữ liệu</StatusBadge> : sel.declining ? <StatusBadge tone="danger">Suy giảm</StatusBadge> : <StatusBadge tone="success">Ổn định</StatusBadge>}<StatusBadge tone="neutral">Tin cậy {CONF_LABEL[sel.confidence]}</StatusBadge>{sel.content ? <StateBadge state={sel.content.state} /> : null}</div>
                    <KeyValue items={[
                      { label: "Clicks", value: `${number(sel.clicks.current)} / ${number(sel.clicks.previous)} (${sel.clicks.change === null ? sel.clicks.reason_null : signedPercent(sel.clicks.change)})` },
                      { label: "Impressions", value: `${number(sel.impressions.current)} / ${number(sel.impressions.previous)} (${sel.impressions.change === null ? "N/A" : signedPercent(sel.impressions.change)})` },
                      { label: "CTR", value: `${sel.ctr.current === null ? "N/A" : `${(sel.ctr.current * 100).toFixed(2)}%`} / ${sel.ctr.previous === null ? "N/A" : `${(sel.ctr.previous * 100).toFixed(2)}%`}` },
                      { label: "Vị trí trung bình", value: `${sel.position.current ?? "N/A"} / ${sel.position.previous ?? "N/A"}` },
                      { label: "Ngày có dữ liệu", value: `${sel.complete_days.current}/${sel.complete_days.expected} · ${sel.complete_days.previous}/${sel.complete_days.expected}` }
                    ]} />
                    <div>
                      <h3 className="mb-2 text-sm font-bold text-navy">Kiểm tra theo thứ tự (độ đầy đủ, mùa vụ, kỹ thuật trước nội dung)</h3>
                      <ul className="space-y-2">
                        {sel.hypotheses.map((h) => (
                          <li key={h.key} className={cn("rounded-md border p-3", h.status === "supported" ? (h.key === "completeness" ? "border-warning/50 bg-warning-soft/40" : "border-danger/30 bg-danger-soft/30") : "border-border")}>
                            <div className="flex items-center justify-between gap-2"><span className="text-sm font-semibold text-navy">{h.label}</span><StatusBadge tone={h.status === "supported" ? "warning" : h.status === "unknown" ? "neutral" : "success"}>{h.status === "supported" ? "Có bằng chứng" : h.status === "unknown" ? "Chưa kiểm tra được" : "Không thấy dấu hiệu"}</StatusBadge></div>
                            <ul className="mt-1 space-y-0.5 text-xs text-muted">{h.evidence.map((e, i) => <li key={i}>{e.label}: <span className="text-text">{e.value}</span> <span className="italic">({e.source})</span></li>)}</ul>
                          </li>
                        ))}
                      </ul>
                    </div>
                    {sel.content ? <p className="text-sm"><Link href={`/content/${sel.content.id}/edit`} className="text-primary hover:underline">Mở nội dung</Link>{sel.content.brief_id ? <> · <Link href={`/briefs/${sel.content.brief_id}`} className="text-primary hover:underline">Brief gốc</Link></> : null}</p> : null}
                    {sel.last_decision ? <Notice tone="neutral" title={`Quyết định gần nhất: ${ACTION_LABEL[sel.last_decision.action]}`}>{sel.last_decision.reason} · {dateTime(sel.last_decision.created_at)}{sel.last_decision.defer_until ? ` · xem lại ${sel.last_decision.defer_until}` : ""}</Notice> : null}
                  </div>
                ) : null}
              </Drawer>
            </>
          );
        }}
      </ApiState>
      <Modal open={Boolean(act)} onClose={() => setAct(null)} title={act ? ACTION_LABEL[act.action] : ""} footer={<>
        <Button onClick={() => setAct(null)}>Huỷ</Button>
        <Button variant="primary" loading={decide.pending} disabledReason={(act?.reason.trim().length ?? 0) < 5 ? "Ghi lý do và bằng chứng (ít nhất 5 ký tự)" : act?.action === "defer" && !act.defer_until ? "Chọn ngày xem lại" : null} onClick={() => decide.run()}>Xác nhận</Button>
      </>}>
        {act ? (
          <div className="space-y-3">
            <ProblemNotice error={decide.error} />
            <p className="text-sm">{act.page.path}: clicks {number(act.page.clicks.current)} so với {number(act.page.clicks.previous)} kỳ trước. Bằng chứng lúc quyết định được lưu kèm.</p>
            {act.action === "create_brief" ? <Notice tone="info">Brief làm mới kế thừa URL đích, baseline và nguồn của brief gốc; trạng thái nháp, không tự xuất bản.</Notice> : null}
            <Field label="Lý do" required htmlFor="rf-reason"><Textarea id="rf-reason" rows={3} value={act.reason} onChange={(e) => setAct({ ...act, reason: e.target.value })} /></Field>
            {act.action === "defer" ? <Field label="Xem lại vào ngày" required htmlFor="rf-defer"><Input id="rf-defer" type="date" value={act.defer_until} onChange={(e) => setAct({ ...act, defer_until: e.target.value })} /></Field> : null}
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
