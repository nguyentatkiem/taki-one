"use client";
/**
 * S11 Đối thủ và SERP: kiểu dữ liệu, danh sách kết quả SERP, so sánh hai snapshot (chỉ hiện chênh lệch khi cùng
 * scope hoặc người dùng xác nhận đọc như dữ liệu khác scope), chụp snapshot mới, theo dõi đối thủ.
 */
import * as React from "react";
import { ExternalLink, Globe } from "lucide-react";
import { Button, Checkbox, Field, Input, KeyValue, Modal, Notice, Select, StatusBadge, useToast } from "@taki/design-system";
import { api, useAction, useApi, qs } from "@/lib/api";
import { dateTime, money } from "@/lib/format";
import { ApiErrorNotice, shortUrl } from "./g2-shared";
import type { Budget } from "./g2-keywords";

export interface SerpResult { id: string; rank: number; rank_type: string; url: string; domain: string; title: string | null; snippet: string | null; is_own: boolean; content_type: string | null; is_competitor: boolean; untrusted_flags: string[] }
export interface Snapshot { id: string; site_id: string; keyword_id: string | null; query: string; engine: string; locale: string; geo: string; device: string; provider: string; license: string; features: string[]; status: string; error: string | null; captured_at: string | null; research_run_id: string | null; scope_label: string; result_count: number; own_best_rank: number | null; own_urls: string[]; results: SerpResult[] }
export interface SnapshotList { items: Snapshot[]; facets: { queries: { query: string; count: number; keyword_id: string | null; latest: string | null }[]; devices: string[]; geos: string[]; engines: string[] }; tracked_competitors: string[]; capture: { unit_cost_minor: string | null; budget: Budget; runs: { id: string; state: string; error: string | null; created_at: string | null }[] }; notice: string }
export interface Competitor { id: string; domain: string; name: string; note: string | null; tracked: boolean; confirmed_by_name: string | null; created_at: string | null; version: number; appearances: number; best_rank: number | null; queries: number }

export const RANK_TYPE_LABEL: Record<string, string> = { organic: "Organic", featured: "Đoạn nổi bật", ai_overview_citation: "Trích dẫn AI Overview", local_pack: "Local pack", video: "Video", paa: "Câu hỏi (PAA)" };
export const FEATURE_LABEL: Record<string, string> = { ai_overview: "AI Overview", paa: "Mọi người cũng hỏi", video: "Video", local_pack: "Local pack", featured: "Đoạn nổi bật" };
export const DEVICE_LABEL: Record<string, string> = { mobile: "Di động", desktop: "Máy tính" };
const TYPE_LABEL: Record<string, string> = { landing: "Trang đích", article: "Bài viết", faq: "Hỏi đáp", video: "Video", page: "Trang", home: "Trang chủ" };

export function SerpResults({ snap }: { snap: Snapshot }) {
  if (snap.status !== "ok") return <Notice tone="danger" title={snap.status === "quota_exceeded" ? "Hết quota provider" : "Provider lỗi"}>{snap.error ?? "Không có kết quả"}. Không có kết quả; không được hiểu là site không xuất hiện.</Notice>;
  if (!snap.results.length) return <p className="text-sm text-muted">Snapshot không có kết quả.</p>;
  return (
    <ol className="divide-y divide-border">
      {snap.results.map((r) => (
        <li key={r.id} className={`flex gap-3 py-3 ${r.is_own ? "rounded-md bg-primary-soft/50 px-2" : ""}`}>
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-subtle text-sm font-bold text-navy">{r.rank}</span>
          <div className="min-w-0 flex-1">
            <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted"><Globe className="h-3.5 w-3.5" aria-hidden />{r.domain}
              {r.is_own ? <StatusBadge tone="success" icon={false}>Website của bạn</StatusBadge> : null}
              {r.is_competitor ? <StatusBadge tone="warning" icon={false}>Đối thủ theo dõi</StatusBadge> : null}
            </p>
            <p className="font-semibold text-primary">{r.title ?? shortUrl(r.url)}</p>
            {r.snippet ? <p className="text-sm text-text">{r.snippet}</p> : null}
            {r.untrusted_flags.length ? <p className="text-xs text-danger">Nội dung có câu lệnh nhắm vào AI: chỉ hiển thị như dữ liệu, không thực thi.</p> : null}
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1">
            <StatusBadge tone={r.rank_type === "organic" ? "success" : r.rank_type === "ai_overview_citation" ? "ai" : "info"} icon={false}>{RANK_TYPE_LABEL[r.rank_type] ?? r.rank_type}</StatusBadge>
            {r.content_type ? <span className="text-[11px] text-muted">{TYPE_LABEL[r.content_type] ?? r.content_type}</span> : null}
            <a href={r.url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer" className="inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline" aria-label={`Mở nguồn ${r.domain} ở tab mới`}><ExternalLink className="h-3.5 w-3.5" aria-hidden />Mở nguồn</a>
          </div>
        </li>
      ))}
    </ol>
  );
}

interface Compare { comparable: boolean; differences: string[]; same_query: boolean; acknowledged: boolean; scope_warning: string | null; a: Snapshot; b: Snapshot; diff: { url: string; domain: string; is_own: boolean; rank_a: number | null; rank_b: number | null; change: number | null; cross_scope: boolean }[] | null; features: { only_a: string[]; only_b: string[]; both: string[] }; note: string }

export function CompareDialog({ open, onClose, snapshots, defaultA }: { open: boolean; onClose: () => void; snapshots: Snapshot[]; defaultA: string | null }) {
  const [a, setA] = React.useState("");
  const [b, setB] = React.useState("");
  const [ack, setAck] = React.useState(false);
  React.useEffect(() => {
    if (!open) return;
    const first = snapshots.find((s) => s.id === defaultA) ?? snapshots[0];
    setA(first?.id ?? "");
    setB(snapshots.find((s) => s.id !== first?.id && s.query === first?.query)?.id ?? snapshots.find((s) => s.id !== first?.id)?.id ?? "");
    setAck(false);
  }, [open, defaultA, snapshots]);
  React.useEffect(() => setAck(false), [a, b]);
  const res = useApi<Compare>(open && a && b && a !== b ? `/serp-snapshots/compare${qs({ a, b, acknowledge_scope: ack ? "true" : null })}` : null);
  const label = (s: Snapshot) => `${s.query} · ${s.scope_label} · ${dateTime(s.captured_at)}${s.status !== "ok" ? " (lỗi)" : ""}`;
  const c = res.data;
  return (
    <Modal open={open} onClose={onClose} title="So sánh hai snapshot SERP" size="lg" footer={<Button onClick={onClose}>Đóng</Button>}>
      <div className="space-y-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Snapshot A (trước)" htmlFor="cmp-a"><Select id="cmp-a" value={a} onChange={(e) => setA(e.target.value)}>{snapshots.map((s) => <option key={s.id} value={s.id}>{label(s)}</option>)}</Select></Field>
          <Field label="Snapshot B (sau)" htmlFor="cmp-b"><Select id="cmp-b" value={b} onChange={(e) => setB(e.target.value)}>{snapshots.map((s) => <option key={s.id} value={s.id}>{label(s)}</option>)}</Select></Field>
        </div>
        {a === b ? <Notice tone="info">Chọn hai snapshot khác nhau.</Notice> : null}
        <ApiErrorNotice error={res.error} />
        {c ? (
          <>
            {c.comparable ? <Notice tone="success" title="Cùng phạm vi">{c.note}</Notice> : (
              <Notice tone="warning" title="Khác phạm vi: không so như cùng scope">
                <p>{c.scope_warning}</p>
                {c.differences.length ? <p className="mt-1 text-xs">Khác biệt: {c.differences.join("; ")}</p> : null}
                <div className="mt-2"><Checkbox checked={ack} onChange={setAck} label="Tôi hiểu đây là hai phạm vi khác nhau; vẫn xem chênh lệch để tham khảo" /></div>
              </Notice>
            )}
            {c.diff ? (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <caption className="sr-only">Chênh lệch thứ hạng organic giữa hai snapshot</caption>
                  <thead className="bg-table-head text-left text-navy"><tr><th className="px-2 py-2">URL</th><th className="px-2 py-2 text-right">A</th><th className="px-2 py-2 text-right">B</th><th className="px-2 py-2 text-right">Thay đổi</th></tr></thead>
                  <tbody>{c.diff.map((x) => (
                    <tr key={x.url} className={`border-t border-border ${x.is_own ? "bg-primary-soft/40" : ""}`}>
                      <td className="px-2 py-2"><span className="font-medium text-navy">{shortUrl(x.url)}</span>{x.is_own ? <StatusBadge tone="success" icon={false} className="ml-1">Của bạn</StatusBadge> : null}</td>
                      <td className="px-2 py-2 text-right tabular-nums">{x.rank_a ?? "Không có"}</td>
                      <td className="px-2 py-2 text-right tabular-nums">{x.rank_b ?? "Không có"}</td>
                      <td className="px-2 py-2 text-right tabular-nums">{x.change === null ? "N/A" : x.change > 0 ? `+${x.change}` : x.change}{x.cross_scope ? <span className="block text-[11px] text-warning">khác scope</span> : null}</td>
                    </tr>
                  ))}</tbody>
                </table>
                <p className="mt-1 text-xs text-muted">{c.note}</p>
              </div>
            ) : c.comparable ? null : <p className="text-sm text-muted">Chênh lệch thứ hạng được ẩn cho tới khi bạn xác nhận.</p>}
            <p className="text-xs text-muted">Tính năng SERP chỉ ở A: {c.features.only_a.map((f) => FEATURE_LABEL[f] ?? f).join(", ") || "không"} · chỉ ở B: {c.features.only_b.map((f) => FEATURE_LABEL[f] ?? f).join(", ") || "không"}</p>
          </>
        ) : res.loading ? <p className="text-sm text-muted">Đang so sánh...</p> : null}
      </div>
    </Modal>
  );
}

export function CaptureDialog({ open, onClose, siteId, queries, capture, defaults, onDone }: { open: boolean; onClose: () => void; siteId: string; queries: SnapshotList["facets"]["queries"]; capture: SnapshotList["capture"]; defaults: { query: string; device: string; geo: string }; onDone: (snapshotId: string) => void }) {
  const toast = useToast();
  const [query, setQuery] = React.useState(defaults.query);
  const [device, setDevice] = React.useState(defaults.device || "mobile");
  const [geo, setGeo] = React.useState(defaults.geo || "Hà Nội, VN");
  React.useEffect(() => { if (open) { setQuery(defaults.query); setDevice(defaults.device || "mobile"); setGeo(defaults.geo || "Hà Nội, VN"); } }, [open, defaults.query, defaults.device, defaults.geo]);
  const kw = queries.find((q) => q.query === query);
  const b = capture.budget;
  const est = capture.unit_cost_minor ? Number(capture.unit_cost_minor) : null;
  const over = est !== null && b.available_minor !== null && est > Number(b.available_minor);
  const act = useAction(async (key) => (await api.post<{ snapshot_id: string; status: string; error: string | null; result: { results: number } }>("/serp-jobs", { site_id: siteId, ...(kw?.keyword_id ? { keyword_id: kw.keyword_id } : { query: query.trim() }), geo: geo.trim(), device }, key)).data, { silent: true });
  return (
    <Modal open={open} onClose={onClose} title="Chụp snapshot SERP" footer={
      <>
        <Button onClick={onClose}>Huỷ</Button>
        <Button variant="primary" loading={act.pending} disabledReason={query.trim().length < 2 ? "Nhập truy vấn" : geo.trim().length < 2 ? "Nhập vị trí" : !b.configured ? "Chưa cấu hình hạn mức SERP" : over ? "Vượt phần còn lại của hạn mức SERP" : null}
          onClick={() => act.run().then((r) => { if (r) { toast.push({ tone: r.status === "ok" ? "success" : "warning", title: r.status === "ok" ? `Snapshot mới: ${r.result.results} kết quả` : "Provider lỗi: không có kết quả", detail: r.error ?? undefined }); onDone(r.snapshot_id); onClose(); } })}>Chụp snapshot</Button>
      </>
    }>
      <div className="space-y-3">
        <Field label="Truy vấn" htmlFor="cap-q" hint="Chọn từ khoá đã có hoặc gõ truy vấn mới" required>
          <Input id="cap-q" list="cap-queries" value={query} onChange={(e) => setQuery(e.target.value)} />
          <datalist id="cap-queries">{queries.map((q) => <option key={q.query} value={q.query} />)}</datalist>
        </Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Thiết bị" htmlFor="cap-d"><Select id="cap-d" value={device} onChange={(e) => setDevice(e.target.value)}><option value="mobile">Di động</option><option value="desktop">Máy tính</option></Select></Field>
          <Field label="Vị trí" htmlFor="cap-g" required><Input id="cap-g" value={geo} onChange={(e) => setGeo(e.target.value)} /></Field>
        </div>
        <p className="text-xs text-muted">Engine Google, provider minh hoạ (mock). Đổi thiết bị hoặc vị trí tạo snapshot mới với nhãn phạm vi riêng.</p>
        {b.visible && b.configured ? <KeyValue items={[{ label: `Hạn mức SERP tháng ${b.period_month}`, value: money(b.cap_minor) }, { label: "Còn lại", value: money(b.available_minor) }, { label: "Ước tính", value: est === null ? "N/A" : money(String(est)) }]} /> : <p className="text-xs text-muted">{b.configured ? "Bạn không có quyền xem chi phí; server vẫn kiểm tra hạn mức." : "Chưa cấu hình hạn mức SERP."}</p>}
        <ApiErrorNotice error={act.error} />
      </div>
    </Modal>
  );
}

export function CompetitorDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [domain, setDomain] = React.useState("");
  const [name, setName] = React.useState("");
  const [note, setNote] = React.useState("");
  React.useEffect(() => { if (open) { setDomain(""); setName(""); setNote(""); } }, [open]);
  const act = useAction(async (key) => (await api.post("/competitors", { domain: domain.trim(), name: name.trim(), ...(note.trim() ? { note: note.trim() } : {}) }, key)).data, { silent: true });
  return (
    <Modal open={open} onClose={onClose} title="Theo dõi đối thủ" size="sm" footer={
      <>
        <Button onClick={onClose}>Huỷ</Button>
        <Button variant="primary" loading={act.pending} disabledReason={domain.trim().length < 3 ? "Nhập tên miền" : name.trim().length < 2 ? "Nhập tên đối thủ" : null} onClick={() => act.run().then((r) => { if (r) { toast.push({ tone: "success", title: "Đã thêm đối thủ theo dõi" }); onDone(); onClose(); } })}>Xác nhận theo dõi</Button>
      </>
    }>
      <div className="space-y-3">
        <p className="text-sm text-muted">Đối thủ do doanh nghiệp xác nhận; bạn là người xác nhận. Chỉ dùng phân tích, không sao chép bài đối thủ.</p>
        <Field label="Tên miền" htmlFor="cp-d" required><Input id="cp-d" value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="example.vn" /></Field>
        <Field label="Tên hiển thị" htmlFor="cp-n" required><Input id="cp-n" value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Ghi chú" htmlFor="cp-note"><Input id="cp-note" value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        <ApiErrorNotice error={act.error} />
      </div>
    </Modal>
  );
}
