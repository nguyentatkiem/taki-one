"use client";
/**
 * S12 Trung tâm cảnh báo (UI_12). Hộp thư sự cố chia đôi: danh sách theo mức độ/nhóm/chủ sở hữu/thời gian (bộ lọc trên URL, ?id= mở sẵn),
 * panel chi tiết: tóm tắt, bằng chứng có liên kết nguồn, chẩn đoán, timeline, số lần lặp theo fingerprint, quan hệ nguyên nhân giả định.
 * Nhận xử lý chỉ cập nhật trạng thái, không tự chạy đề xuất.
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertOctagon, AlertTriangle, BellOff, CalendarClock, CheckCircle2, ExternalLink, FileSearch, GitMerge, Info, RefreshCw, RotateCcw, Search, Stethoscope, UserPlus, Workflow } from "lucide-react";
import { AuditTimeline, Button, Card, CheckList, EmptyState, Field, Input, MetricCard, Modal, Notice, PlatformIcon, SegmentedControl, Select, StackedBar, StatusBadge, Textarea, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { MiniBars, SEVERITY_LABEL, SeverityBadge, alertTone, type AlertAction, type AlertDetail, type AlertItem, type AlertList } from "@/components/groupD";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { dateTime, relative, shortDate } from "@/lib/format";
import { useSession } from "@/lib/session";

const WINDOWS = [{ key: "24h", label: "24 giờ qua" }, { key: "7d", label: "7 ngày qua" }, { key: "30d", label: "30 ngày qua" }, { key: "all", label: "Mọi thời gian" }];
const STATES = [{ key: "", label: "Đang mở (chưa xử lý xong)" }, { key: "open", label: "Mới" }, { key: "acknowledged", label: "Đã nhận" }, { key: "investigating", label: "Đang xử lý" }, { key: "snoozed", label: "Tạm ẩn" }, { key: "resolved", label: "Đã xử lý" }, { key: "all", label: "Tất cả trạng thái" }];
const CATEGORIES = [{ key: "", label: "Mọi nhóm" }, { key: "data", label: "Dữ liệu" }, { key: "connection", label: "Kết nối" }, { key: "spend", label: "Chi tiêu" }, { key: "performance", label: "Hiệu quả" }, { key: "content", label: "Nội dung" }, { key: "capacity", label: "Công suất" }];
const SORTS = [{ key: "", label: "Mức độ, mới nhất" }, { key: "-last_seen", label: "Mới nhất" }, { key: "first_seen", label: "Phát hiện sớm nhất" }, { key: "-count", label: "Lặp nhiều nhất" }];
const SEV_COLOR: Record<string, string> = { P1: "var(--color-danger)", P2: "var(--color-warning)", P3: "var(--color-primary)" };
const CAT_COLOR: Record<string, string> = { data: "#0176D3", connection: "#6F4BC3", spend: "#A15C00", performance: "#BA2532", content: "#18794E", capacity: "#14B8C4" };
const CAT_LABEL: Record<string, string> = Object.fromEntries(CATEGORIES.filter((c) => c.key).map((c) => [c.key, c.label]));

/** Giờ địa phương +07:00 dạng yyyy-MM-ddTHH:mm cho input datetime-local. */
function toLocalInput(ms: number) {
  return new Date(ms + 7 * 3_600_000).toISOString().slice(0, 16);
}

export default function AlertsPage() {
  const toast = useToast();
  const { session } = useSession();
  const nowIso = session?.now ?? new Date().toISOString();
  const [f, setF] = useUrlState({ severity: "", category: "", state: "", assignee: "", window: "7d", q: "", sort: "", id: "" });
  const [search, setSearch] = React.useState(f.q);
  const [overview, setOverview] = React.useState<"severity" | "category">("severity");
  const list = useApi<AlertList>(`/alerts${qs({ severity: f.severity, category: f.category, state: f.state, assignee: f.assignee, window: f.window, q: f.q, sort: f.sort, limit: 100 })}`);
  const items = list.data?.items ?? [];
  const selectedId = f.id || null;
  const detail = useApi<AlertDetail>(selectedId ? `/alerts/${selectedId}` : null);

  // Chọn sẵn cảnh báo đầu tiên khi chưa chọn (giữ ?id= nếu mở từ liên kết)
  React.useEffect(() => {
    if (!f.id && items.length && typeof window !== "undefined" && window.matchMedia("(min-width: 1280px)").matches) setF({ id: items[0].id });
  }, [items, f.id, setF]);

  const reload = () => {
    list.reload();
    detail.reload();
  };
  const counts = list.data?.counts;
  const tree = React.useMemo(() => {
    const ids = new Set(items.map((i) => i.id));
    const children = new Map<string, AlertItem[]>();
    for (const i of items) if (i.caused_by_alert_id && ids.has(i.caused_by_alert_id)) children.set(i.caused_by_alert_id, [...(children.get(i.caused_by_alert_id) ?? []), i]);
    return { roots: items.filter((i) => !(i.caused_by_alert_id && ids.has(i.caused_by_alert_id))), children };
  }, [items]);

  return (
    <>
      <PageHeader
        title="Trung tâm cảnh báo"
        subtitle="Phát hiện, theo dõi và xử lý sự cố ảnh hưởng đến đo lường, phân phối và hiệu quả chiến dịch."
        actions={
          <>
            <label className="sr-only" htmlFor="alert-window">Khoảng thời gian</label>
            <div className="relative">
              <CalendarClock className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
              <Select id="alert-window" className="w-48 pl-9" value={f.window} onChange={(e) => setF({ window: e.target.value, id: null })}>
                {WINDOWS.map((w) => <option key={w.key} value={w.key}>{w.label}</option>)}
              </Select>
            </div>
            <Button icon={<RefreshCw className="h-4 w-4" />} onClick={reload} aria-label="Tải lại cảnh báo">Tải lại</Button>
          </>
        }
      />
      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        {(["P1", "P2", "P3"] as const).map((s) => (
          <MetricCard key={s} label={SEVERITY_LABEL[s]} value={counts ? String(counts.by_severity[s] ?? 0) : "..."} icon={s === "P1" ? <AlertOctagon className="h-6 w-6" /> : s === "P2" ? <AlertTriangle className="h-6 w-6" /> : <Info className="h-6 w-6" />} footnote={<p className="mt-1 text-[11px] text-muted">{f.severity === s ? "Đang lọc, bấm để bỏ lọc" : "Đang mở trong khoảng thời gian"}</p>} onClick={() => setF({ severity: f.severity === s ? null : s, id: null })} className={f.severity === s ? "border-primary" : undefined} />
        ))}
        <MetricCard label="Tổng đang mở" value={counts ? String(counts.total_active) : "..."} icon={<Workflow className="h-6 w-6" />} footnote={<p className="mt-1 text-[11px] text-muted">{counts ? `${counts.total} cảnh báo kể cả đã xử lý` : ""}</p>} />
      </div>
      <div className="mt-3"><MetaBar meta={list.meta} onRefresh={reload} /></div>
      <div className="mt-3 grid grid-cols-1 gap-5 xl:grid-cols-5">
        <div className="space-y-5 xl:col-span-2">
          <Card title="Tổng quan cảnh báo" actions={<SegmentedControl label="Nhóm theo" options={[{ key: "severity", label: "Theo mức độ" }, { key: "category", label: "Theo nhóm" }]} value={overview} onChange={setOverview} />}>
            {counts ? (
              <div className="space-y-4">
                {counts.total_active ? (
                  <StackedBar
                    format={(v) => String(v)}
                    parts={overview === "severity"
                      ? (["P1", "P2", "P3"] as const).map((s) => ({ key: s, label: s, value: counts.by_severity[s] ?? 0, color: SEV_COLOR[s] }))
                      : Object.entries(counts.by_category).map(([k, v]) => ({ key: k, label: CAT_LABEL[k] ?? k, value: v, color: CAT_COLOR[k] ?? "#59677C" }))}
                  />
                ) : <p className="text-sm text-muted">Không có cảnh báo đang mở trong khoảng thời gian.</p>}
                <div>
                  <p className="mb-1 text-xs font-semibold text-navy">Xu hướng 7 ngày (cảnh báo còn hiệu lực mỗi ngày)</p>
                  <MiniBars label="Số cảnh báo còn hiệu lực theo ngày" data={(list.data?.trend ?? []).map((t) => ({ key: t.date, label: shortDate(t.date), value: t.active }))} />
                </div>
              </div>
            ) : <p className="text-sm text-muted">Đang tải...</p>}
          </Card>
          <Card title={`Danh sách cảnh báo${list.page?.total !== undefined && list.page?.total !== null ? ` (${list.page.total})` : ""}`} bodyClassName="p-0">
            <div className="grid grid-cols-1 gap-2 border-b border-border p-3 sm:grid-cols-2">
              <div className="relative sm:col-span-2">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
                <Input aria-label="Tìm cảnh báo" placeholder="Tìm theo tiêu đề, tóm tắt" className="pl-9" value={search} maxLength={80} onChange={(e) => setSearch(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") setF({ q: search.trim() || null, id: null }); }} onBlur={() => search !== f.q && setF({ q: search.trim() || null, id: null })} />
              </div>
              <Select aria-label="Trạng thái" value={f.state} onChange={(e) => setF({ state: e.target.value || null, id: null })}>{STATES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</Select>
              <Select aria-label="Nhóm cảnh báo" value={f.category} onChange={(e) => setF({ category: e.target.value || null, id: null })}>{CATEGORIES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</Select>
              <Select aria-label="Chủ sở hữu" value={f.assignee} onChange={(e) => setF({ assignee: e.target.value || null, id: null })}>
                <option value="">Mọi chủ sở hữu</option><option value="me">Của tôi</option><option value="none">Chưa phân công</option>
                {(list.data?.assignees ?? []).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </Select>
              <Select aria-label="Sắp xếp" value={f.sort} onChange={(e) => setF({ sort: e.target.value || null })}>{SORTS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</Select>
            </div>
            <ApiState state={list}>
              {(l) =>
                l.items.length === 0 ? (
                  <div className="p-4"><EmptyState title="Không có cảnh báo phù hợp" description="Đổi bộ lọc hoặc khoảng thời gian để xem thêm. Cảnh báo đã xử lý nằm trong trạng thái Đã xử lý." action={<Button onClick={() => { setSearch(""); setF({ severity: null, category: null, state: null, assignee: null, q: null, id: null }); }}>Xoá bộ lọc</Button>} /></div>
                ) : (
                  <ul className="divide-y divide-border" aria-label="Danh sách cảnh báo">
                    {tree.roots.map((r) => (
                      <li key={r.id}>
                        <AlertRow a={r} selected={r.id === selectedId} nowIso={nowIso} onSelect={() => setF({ id: r.id })} />
                        {(tree.children.get(r.id) ?? []).map((c) => (
                          <div key={c.id} className="border-t border-dashed border-border pl-6">
                            <p className="flex items-center gap-1 px-3 pt-2 text-[11px] text-muted"><GitMerge className="h-3 w-3" aria-hidden />Gộp dưới sự cố này (nguyên nhân giả định)</p>
                            <AlertRow a={c} selected={c.id === selectedId} nowIso={nowIso} onSelect={() => setF({ id: c.id })} />
                          </div>
                        ))}
                      </li>
                    ))}
                  </ul>
                )
              }
            </ApiState>
            {list.data ? <p className="border-t border-border px-4 py-2 text-xs text-muted">Hiển thị {items.length} cảnh báo · cùng dấu vết (fingerprint) lặp lại được gộp và tăng số lần, không tạo thông báo mới.</p> : null}
          </Card>
        </div>
        <div className="xl:col-span-3">
          {selectedId ? (
            <ApiState state={detail} skeletonRows={12}>
              {(d) => <AlertDetailPanel d={d} nowIso={nowIso} onChanged={reload} onSelect={(id) => setF({ id })} toast={toast} />}
            </ApiState>
          ) : (
            <Card><EmptyState title="Chọn một cảnh báo" description="Chọn cảnh báo ở danh sách để xem bằng chứng, chẩn đoán, dòng thời gian và thao tác xử lý." icon={<FileSearch className="h-8 w-8" />} /></Card>
          )}
        </div>
      </div>
    </>
  );
}

function AlertRow({ a, selected, onSelect, nowIso }: { a: AlertItem; selected: boolean; onSelect: () => void; nowIso: string }) {
  return (
    <button type="button" onClick={onSelect} aria-current={selected ? "true" : undefined} className={`flex w-full items-start gap-3 px-3 py-3 text-left transition-colors ${selected ? "bg-primary-soft" : "hover:bg-subtle"}`}>
      <SeverityBadge severity={a.severity} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold text-navy">{a.title}</span>
        <span className="block truncate text-xs text-muted">{a.category_label}{a.entity_name ? ` · ${a.entity_name}` : a.account_name ? ` · ${a.account_name}` : ""}</span>
        <span className="mt-1 flex flex-wrap items-center gap-1.5">
          <StatusBadge tone={alertTone(a.state)}>{a.state_label}</StatusBadge>
          {a.count > 1 ? <StatusBadge tone="neutral" icon={false} title="Số lần lặp cùng dấu vết">Lặp {a.count} lần</StatusBadge> : null}
          {a.effects_open ? <StatusBadge tone="info" icon={false}>Gộp {a.effects_open} cảnh báo</StatusBadge> : null}
        </span>
      </span>
      <span className="hidden w-28 shrink-0 text-right text-xs text-muted sm:block">
        <span className="block font-medium text-text">{a.assignee_name ?? "Chưa phân công"}</span>
        <span className="block">{dateTime(a.last_seen).slice(0, 10)}</span>
        <span className="block">{relative(a.last_seen, nowIso)}</span>
      </span>
    </button>
  );
}

function AlertDetailPanel({ d, nowIso, onChanged, onSelect, toast }: { d: AlertDetail; nowIso: string; onChanged: () => void; onSelect: (id: string) => void; toast: ReturnType<typeof useToast> }) {
  const router = useRouter();
  const [modal, setModal] = React.useState<null | "assign" | "snooze" | "resolve">(null);
  const [assignee, setAssignee] = React.useState("");
  const [reason, setReason] = React.useState("");
  const [until, setUntil] = React.useState("");
  const act = useAction(async (key: string, body: { action: AlertAction; assignee_id?: string; snooze_until?: string; reason?: string }) => (await api.patch<{ state_label: string }>(`/alerts/${d.id}`, { ...body, version: d.version }, key)).data);
  React.useEffect(() => {
    setModal(null);
    setReason("");
  }, [d.id]);
  const run = async (body: { action: AlertAction; assignee_id?: string; snooze_until?: string; reason?: string }, ok: string) => {
    const r = await act.run(body);
    if (r) {
      toast.push({ tone: "success", title: ok, detail: `Trạng thái: ${r.state_label}. Không có đề xuất nào được tự chạy.` });
      setModal(null);
      setReason("");
      onChanged();
    } else if (act.error) toast.push({ tone: "danger", title: act.error.message, detail: act.error.code === "CONFLICT" ? "Đã tải lại dữ liệu mới nhất." : undefined });
    if (!r && act.error?.code === "CONFLICT") onChanged();
  };
  const R = d.action_reasons;
  const nowMs = new Date(nowIso).getTime();
  const quick = [{ label: "4 giờ", h: 4 }, { label: "24 giờ", h: 24 }, { label: "3 ngày", h: 72 }];
  const untilIso = until ? new Date(`${until}:00+07:00`).toISOString() : "";
  const untilErr = !until ? "Chọn thời hạn tạm ẩn" : new Date(untilIso).getTime() <= nowMs ? "Thời hạn phải ở tương lai" : new Date(untilIso).getTime() > nowMs + d.max_snooze_days * 86_400_000 ? `Tối đa ${d.max_snooze_days} ngày` : null;
  return (
    <Card bodyClassName="p-0">
      <div className="space-y-4 p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-3">
            <SeverityBadge severity={d.severity} />
            <div className="min-w-0">
              <h2 className="text-lg font-bold text-navy">{d.title}</h2>
              <p className="text-xs text-muted">Mã {d.id} · dấu vết <code className="rounded bg-subtle px-1">{d.fingerprint}</code></p>
            </div>
          </div>
          <StatusBadge tone={alertTone(d.state)}>{d.state_label}{d.state === "snoozed" && d.snoozed_until ? ` đến ${dateTime(d.snoozed_until)}` : ""}</StatusBadge>
        </div>
        <p className="text-sm text-text">{d.summary}</p>
        {d.cause ? (
          <Notice tone="info" title="Nguyên nhân giả định">
            Có thể do sự cố <button type="button" className="font-semibold text-primary hover:underline" onClick={() => onSelect(d.cause!.id)}>{d.cause.title}</button> ({d.cause.severity}, {d.cause.state_label}). Nên xử lý sự cố gốc trước khi kết luận.
          </Notice>
        ) : null}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div><p className="text-xs text-muted">Ảnh hưởng</p><p className="text-sm font-semibold text-navy">{d.category_label}</p><p className="text-xs text-muted">Lặp {d.count} lần theo dấu vết</p></div>
          <div>
            <p className="text-xs text-muted">Đối tượng</p>
            {d.entity_name ? (d.entity_href ? <Link href={d.entity_href} className="inline-flex items-center gap-1 text-sm font-semibold text-primary hover:underline">{d.entity_name}<ExternalLink className="h-3 w-3" aria-hidden /></Link> : <p className="text-sm font-semibold text-navy">{d.entity_name}</p>) : <p className="text-sm text-muted">Toàn tài khoản/thương hiệu</p>}
            {d.account ? <p className="flex items-center gap-1 text-xs text-muted"><PlatformIcon provider={d.account.provider} size={12} />{d.account.name}</p> : null}
          </div>
          <div><p className="text-xs text-muted">Thời gian phát hiện</p><p className="text-sm font-semibold text-navy">{dateTime(d.first_seen)}</p><p className="text-xs text-muted">Lần gần nhất {relative(d.last_seen, nowIso)}</p></div>
        </div>
        <div className="rounded-lg border border-border px-4 py-3">
          <p className="text-xs text-muted">Chủ sở hữu</p>
          {d.assignee ? (
            <p className="text-sm"><b className="text-navy">{d.assignee.name}</b> · {d.assignee.email}{d.assignee.phone_masked ? ` · ${d.assignee.phone_masked}` : ""}</p>
          ) : <p className="text-sm text-muted">Chưa phân công</p>}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-0 border-t border-border lg:grid-cols-2">
        <section className="p-5 lg:border-r lg:border-border" aria-labelledby="alert-tl">
          <h3 id="alert-tl" className="mb-3 font-bold text-navy">Dòng thời gian sự cố</h3>
          {d.timeline.length ? <AuditTimeline items={d.timeline.map((t) => ({ at: t.at ? dateTime(t.at) : "N/A", title: t.text, actor: t.actor ?? undefined }))} /> : <p className="text-sm text-muted">Chưa có sự kiện.</p>}
        </section>
        <section className="p-5" aria-labelledby="alert-ev">
          <h3 id="alert-ev" className="mb-3 font-bold text-navy">Bằng chứng</h3>
          {d.evidence.length ? (
            <ul className="space-y-2">
              {d.evidence.map((e, i) => (
                <li key={i} className="rounded-lg border border-border px-3 py-2">
                  <p className="text-xs text-muted">{e.label}</p>
                  <p className="text-sm font-semibold text-navy">{e.value ?? "N/A"}</p>
                  {e.href ? <Link href={e.href} className="inline-flex items-center gap-1 text-xs text-primary hover:underline">Mở nguồn {e.ref}<ExternalLink className="h-3 w-3" aria-hidden /></Link> : e.ref ? <span className="text-xs text-muted">Tham chiếu {e.ref}</span> : null}
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-muted">Chưa có bằng chứng đính kèm.</p>}
        </section>
      </div>

      <section className="border-t border-border p-5" aria-labelledby="alert-dx">
        <h3 id="alert-dx" className="mb-3 flex items-center gap-2 font-bold text-navy"><Stethoscope className="h-4 w-4 text-primary" aria-hidden />Chẩn đoán</h3>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <p className="text-xs font-semibold text-navy">Sự kiện quan sát được</p>
            {d.diagnosis.observed_facts.length ? <ul className="mt-1 list-disc space-y-0.5 pl-4 text-sm">{d.diagnosis.observed_facts.map((x) => <li key={x}>{x}</li>)}</ul> : <p className="text-sm text-muted">Chưa ghi nhận.</p>}
            <p className="mt-3 text-xs font-semibold text-navy">Giả thuyết <StatusBadge tone="ai" icon={false} className="ml-1">chưa kết luận</StatusBadge></p>
            {d.diagnosis.hypotheses.length ? <ul className="mt-1 list-disc space-y-0.5 pl-4 text-sm">{d.diagnosis.hypotheses.map((x) => <li key={x}>{x}</li>)}</ul> : <p className="text-sm text-muted">Chưa có giả thuyết.</p>}
          </div>
          <div>
            <p className="text-xs font-semibold text-navy">Bằng chứng còn thiếu</p>
            {d.diagnosis.missing_evidence.length ? <ul className="mt-1 list-disc space-y-0.5 pl-4 text-sm text-warning">{d.diagnosis.missing_evidence.map((x) => <li key={x}>{x}</li>)}</ul> : <p className="text-sm text-muted">Không ghi nhận.</p>}
            <p className="mt-3 text-xs font-semibold text-navy">Căn cứ độ tin cậy</p>
            <p className="text-sm">{d.diagnosis.confidence_reason ?? "Chưa có"}</p>
          </div>
        </div>
        {d.diagnosis.recommended_next_step ? (
          <div className="mt-4 rounded-lg border border-success/30 bg-success-soft px-4 py-3">
            <p className="flex items-center gap-2 text-sm font-semibold text-success"><CheckCircle2 className="h-4 w-4" aria-hidden />Đề xuất xử lý</p>
            <p className="mt-1 text-sm text-text">{d.diagnosis.recommended_next_step}</p>
          </div>
        ) : null}
        {d.effects.length ? (
          <div className="mt-4">
            <p className="text-xs font-semibold text-navy">Cảnh báo gộp dưới sự cố này</p>
            <ul className="mt-1 space-y-1">{d.effects.map((e) => <li key={e.id}><button type="button" className="flex items-center gap-2 text-sm text-primary hover:underline" onClick={() => onSelect(e.id)}><SeverityBadge severity={e.severity} />{e.title} · {e.state_label}{e.count > 1 ? ` · lặp ${e.count} lần` : ""}</button></li>)}</ul>
          </div>
        ) : null}
        {d.related_recommendations.length ? (
          <div className="mt-4">
            <p className="text-xs font-semibold text-navy">Đề xuất bị ảnh hưởng (không tự chạy)</p>
            <ul className="mt-1 space-y-1 text-sm">{d.related_recommendations.map((r) => <li key={r.id}><Link href={r.href} className="text-primary hover:underline">{r.title}</Link>{r.blocked_reason ? <span className="text-xs text-muted"> · {r.blocked_reason}</span> : null}</li>)}</ul>
          </div>
        ) : null}
      </section>

      {d.audit.length ? (
        <details className="border-t border-border px-5 py-3">
          <summary className="cursor-pointer text-sm font-semibold text-navy">Nhật ký kiểm toán ({d.audit.length})</summary>
          <div className="mt-3"><AuditTimeline items={d.audit.map((a) => ({ at: dateTime(a.at), actor: a.actor_name ?? undefined, title: a.summary }))} /></div>
        </details>
      ) : null}

      <div className="flex flex-wrap items-center gap-2 border-t border-border bg-subtle/50 px-5 py-3">
        {d.state === "acknowledged" ? (
          <Button variant="primary" icon={<Workflow className="h-4 w-4" />} loading={act.pending} disabledReason={R.investigate} onClick={() => run({ action: "investigate" }, "Đã chuyển sang đang xử lý")}>Bắt đầu xử lý</Button>
        ) : (
          <Button variant="primary" icon={<CheckCircle2 className="h-4 w-4" />} loading={act.pending} disabledReason={R.acknowledge} onClick={() => run({ action: "acknowledge" }, "Đã nhận xử lý")}>Nhận xử lý</Button>
        )}
        <Button icon={<UserPlus className="h-4 w-4" />} disabledReason={R.assign} onClick={() => { setAssignee(d.assignee?.id ?? ""); setModal("assign"); }}>Phân công</Button>
        <Button icon={<BellOff className="h-4 w-4" />} disabledReason={R.snooze} onClick={() => { setUntil(toLocalInput(nowMs + 24 * 3_600_000)); setModal("snooze"); }}>Tạm ẩn theo thời hạn</Button>
        {d.state === "resolved" || d.state === "snoozed" ? (
          <Button icon={<RotateCcw className="h-4 w-4" />} loading={act.pending} disabledReason={R.reopen} onClick={() => run({ action: "reopen" }, "Đã mở lại cảnh báo")}>Mở lại</Button>
        ) : (
          <Button icon={<CheckCircle2 className="h-4 w-4" />} disabledReason={R.resolve} onClick={() => setModal("resolve")}>Xử lý xong</Button>
        )}
        <Button variant="ghost" icon={<ExternalLink className="h-4 w-4" />} disabledReason={d.source_href ? null : "Cảnh báo không có nguồn liên kết"} onClick={() => d.source_href && router.push(d.source_href)}>Mở nguồn</Button>
        <p className="w-full text-[11px] text-muted">{d.note_vi}</p>
      </div>

      <Modal open={modal === "assign"} onClose={() => setModal(null)} title="Phân công xử lý" size="sm" footer={<><Button onClick={() => setModal(null)}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={!assignee ? "Chọn người phụ trách" : null} onClick={() => run({ action: "assign", assignee_id: assignee, reason: reason.trim() || undefined }, "Đã phân công")}>Phân công</Button></>}>
        <Field label="Người phụ trách" htmlFor="as-user" required hint="Chỉ thành viên đang hoạt động có quyền xem cảnh báo trong phạm vi tài khoản/thương hiệu này">
          <Select id="as-user" value={assignee} onChange={(e) => setAssignee(e.target.value)}>
            <option value="">Chọn thành viên</option>
            {d.assignable.map((m) => <option key={m.id} value={m.id}>{m.name} · {m.role_labels.join(", ")}</option>)}
          </Select>
        </Field>
        <Field label="Ghi chú" htmlFor="as-note" className="mt-3"><Textarea id="as-note" rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </Modal>
      <Modal open={modal === "snooze"} onClose={() => setModal(null)} title="Tạm ẩn theo thời hạn" size="sm" footer={<><Button onClick={() => setModal(null)}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={untilErr} onClick={() => run({ action: "snooze", snooze_until: untilIso, reason: reason.trim() || undefined }, "Đã tạm ẩn cảnh báo")}>Tạm ẩn</Button></>}>
        <p className="text-sm text-muted">Hết hạn, cảnh báo tự mở lại. Trong lúc tạm ẩn, lặp lại cùng dấu vết không gửi thông báo mới.</p>
        <div className="mt-3 flex flex-wrap gap-2">{quick.map((qk) => <Button key={qk.h} size="sm" onClick={() => setUntil(toLocalInput(nowMs + qk.h * 3_600_000))}>{qk.label}</Button>)}</div>
        <Field label="Tạm ẩn đến (giờ Việt Nam)" htmlFor="sn-until" required error={untilErr} className="mt-3"><Input id="sn-until" type="datetime-local" value={until} onChange={(e) => setUntil(e.target.value)} /></Field>
        <Field label="Lý do" htmlFor="sn-reason" className="mt-3"><Textarea id="sn-reason" rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </Modal>
      <Modal open={modal === "resolve"} onClose={() => setModal(null)} title="Đánh dấu đã xử lý" size="sm" footer={<><Button onClick={() => setModal(null)}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={!d.self_verify.ok && reason.trim().length < 5 ? "Nhập lý do ít nhất 5 ký tự hoặc chờ tự xác minh đạt" : null} onClick={() => run({ action: "resolve", reason: reason.trim() || undefined }, "Đã đánh dấu xử lý xong")}>Xác nhận đã xử lý</Button></>}>
        {d.self_verify.possible ? (
          <div className="mb-3">
            <p className="mb-2 text-sm font-semibold text-navy">Tự xác minh điều kiện khắc phục</p>
            <CheckList items={d.self_verify.checks.map((c) => ({ label: c.label, ok: c.ok, detail: c.detail }))} />
            <p className="mt-2 text-xs text-muted">{d.self_verify.ok ? "Điều kiện đã đạt: có thể đóng không cần lý do." : "Chưa đạt: cần lý do kết luận của người xử lý."}</p>
          </div>
        ) : <p className="mb-3 text-sm text-muted">Cảnh báo này không có điều kiện tự xác minh. Cần lý do kết luận.</p>}
        <Field label="Lý do / kết luận" htmlFor="rs-reason" required={!d.self_verify.ok}><Textarea id="rs-reason" rows={3} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        {d.effects.length ? <p className="mt-2 text-xs text-warning">Có {d.effects.length} cảnh báo gộp dưới sự cố này; kiểm tra lại chúng sau khi xử lý.</p> : null}
      </Modal>
    </Card>
  );
}
