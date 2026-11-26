"use client";
/**
 * S09 Phân cụm và ý định: kiểu dữ liệu, đồ thị ngữ nghĩa (tối đa 6 nút), hộp thoại xem trước/commit phân cụm
 * (preview_hash, PREVIEW_STALE), tách, gộp (cảnh báo trộn intent + tài liệu bị ảnh hưởng), duyệt mapping URL.
 */
import * as React from "react";
import { Button, Checkbox, Field, Input, Modal, Notice, Select, StatusBadge, Textarea, useToast } from "@taki/design-system";
import { api, useAction, type ApiError } from "@/lib/api";
import { number } from "@/lib/format";
import { ApiErrorNotice, INTENT_LABEL, IntentBadge, shortUrl } from "./g2-shared";

export interface ClusterMember { id: string; text: string; intent: string | null; volume_point: number | null; volume_label: string; mapped_url: string | null; version: number; current_position: number | null }
export interface AffectedDoc { type: "brief" | "content" | "url"; id: string; title: string; state: string; cluster_id: string }
export interface Cluster {
  id: string; name: string; locale: string; intent: string; status: string; cluster_version: number; version: number; method: string; confidence: string; reason: string; primary_url: string | null; decision_owner_name: string | null; created_at: string | null;
  mixed_intent: boolean; intent_distribution: Record<string, number>; members: ClusterMember[]; keyword_count: number; total_volume: number; volume_na_count: number;
  serp_overlap: { value: number | null; pairs: number; keywords_with_snapshot: number; reason: string | null; definition: string };
  split_suggestion: { buy: string[]; learn: string[]; undecided: string[]; message: string } | null;
  affected: AffectedDoc[];
}
export interface ClusterList {
  locale: string; locales: string[]; clusters: Cluster[];
  review_candidates: { query: string; keyword_id: string | null; snapshot_id: string; device: string; captured_at: string | null; urls: { url: string; rank: number; page_type: string | null; intent_hint: string | null }[]; intents_differ: boolean; action: string; auto_action: null; note: string }[];
  unclustered: { id: string; text: string; intent: string | null; volume_point: number | null; volume_label: string; version: number; status: string }[];
  history: { id: string; operation: string; reason: string; actor_name: string; created_at: string | null; affected_cluster_ids: string[]; rolled_back_at: string | null; rollback_of: string | null }[];
  rule: string;
}

export const DOC_LABEL: Record<string, string> = { brief: "Brief", content: "Nội dung", url: "URL" };
export const OP_LABEL: Record<string, string> = { commit: "Commit phân cụm", split: "Tách cụm", merge: "Gộp cụm", rollback: "Hoàn tác", assign: "Đưa vào cụm" };

export function AffectedList({ docs }: { docs: AffectedDoc[] }) {
  if (!docs.length) return <p className="text-xs text-muted">Không có brief, nội dung hoặc URL gắn với cụm.</p>;
  return (
    <ul className="space-y-1 text-sm">
      {docs.map((d) => (
        <li key={`${d.type}-${d.id}`} className="flex items-start gap-2">
          <StatusBadge tone="neutral" icon={false}>{DOC_LABEL[d.type]}</StatusBadge>
          <span className="min-w-0 break-words">{d.type === "url" ? shortUrl(d.title) : d.title} <span className="text-xs text-muted">({d.state})</span></span>
        </li>
      ))}
    </ul>
  );
}

/** Đồ thị ngữ nghĩa: cụm ở giữa, tối đa 6 từ khoá có volume lớn nhất xung quanh; có mô tả cho trình đọc màn hình. */
export function ClusterGraph({ cluster }: { cluster: Cluster }) {
  const nodes = cluster.members.slice(0, 6);
  const W = 520, H = 300, cx = W / 2, cy = H / 2, R = 115;
  const summary = `Cụm ${cluster.name} có ${cluster.keyword_count} từ khoá; hiển thị ${nodes.length}: ${nodes.map((n) => `${n.text} (${n.intent ? INTENT_LABEL[n.intent] : "chưa phân loại"})`).join(", ")}`;
  const color = (i: string | null) => (i === "informational" ? "#0176D3" : i === "commercial" || i === "transactional" ? "#B54708" : i === "navigational" ? "#475467" : "#7A5AF8");
  return (
    <figure>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={summary}>
        {nodes.map((n, i) => {
          const a = (Math.PI * 2 * i) / Math.max(1, nodes.length) - Math.PI / 2;
          const x = cx + Math.cos(a) * R * 1.55, y = cy + Math.sin(a) * R;
          return <line key={`l-${n.id}`} x1={cx} y1={cy} x2={x} y2={y} stroke="#B9D7F5" strokeWidth={2} />;
        })}
        {nodes.map((n, i) => {
          const a = (Math.PI * 2 * i) / Math.max(1, nodes.length) - Math.PI / 2;
          const x = cx + Math.cos(a) * R * 1.55, y = cy + Math.sin(a) * R;
          const label = n.text.length > 26 ? `${n.text.slice(0, 25)}…` : n.text;
          return (
            <g key={n.id}>
              <rect x={x - 78} y={y - 20} width={156} height={40} rx={20} fill="#EAF4FD" stroke={color(n.intent)} strokeWidth={1.5} />
              <text x={x} y={y - 2} textAnchor="middle" fontSize={11.5} fill="#032D60" fontWeight={600}>{label}</text>
              <text x={x} y={y + 12} textAnchor="middle" fontSize={10} fill={color(n.intent)}>{n.intent ? INTENT_LABEL[n.intent] : "Chưa phân loại"} · {n.volume_point === null ? "N/A" : number(n.volume_point)}</text>
            </g>
          );
        })}
        <rect x={cx - 95} y={cy - 24} width={190} height={48} rx={24} fill="#0176D3" />
        <text x={cx} y={cy + 5} textAnchor="middle" fontSize={14} fill="#fff" fontWeight={700}>{cluster.name.length > 26 ? `${cluster.name.slice(0, 25)}…` : cluster.name}</text>
      </svg>
      <figcaption className="mt-1 flex flex-wrap gap-3 text-xs text-muted">
        <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-full bg-primary" />Tìm hiểu</span>
        <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-full" style={{ background: "#B54708" }} />Thương mại/giao dịch</span>
        <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-full" style={{ background: "#7A5AF8" }} />Hỗn hợp</span>
        {cluster.members.length > 6 ? <span>Hiển thị 6/{cluster.members.length} từ khoá volume lớn nhất</span> : null}
      </figcaption>
    </figure>
  );
}

// ---------------- Xem trước + commit ----------------
interface Preview {
  preview_id: string; preview_hash: string; locale: string; input_summary: { keywords: number; clusters: number; method: string; min_jaccard: number };
  clusters: { key: string; existing_id: string | null; source_cluster_id: string | null; action: string; name: string; intent: string; keyword_ids: string[]; reason: string; confidence: string }[];
  moves: { keyword_id: string; text: string; intent: string | null; from_cluster_name: string | null; to_name: string }[];
  changes: number; affected: AffectedDoc[];
}
const ACTION_LABEL: Record<string, string> = { keep: "Giữ nguyên", update: "Bổ sung từ khoá", split_keep: "Tách: giữ phần chính", split_new: "Tách: cụm mới", new: "Cụm mới" };

export function PreviewDialog({ open, onClose, siteId, locale, onDone }: { open: boolean; onClose: () => void; siteId: string; locale: string; onDone: () => void }) {
  const toast = useToast();
  const [preview, setPreview] = React.useState<Preview | null>(null);
  const [reason, setReason] = React.useState("");
  const run = useAction(async (key) => (await api.post<Preview>("/clusters/preview", { site_id: siteId, locale }, key)).data, { silent: true });
  const commit = useAction(async (key) => (await api.post<{ mapping_version_id: string }>("/clusters/commit", { preview_id: preview!.preview_id, preview_hash: preview!.preview_hash, reason: reason.trim() }, key)).data, { silent: true });
  React.useEffect(() => { if (open) { setPreview(null); setReason(""); commit.setError(null); run.run().then((p) => p && setPreview(p)); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const stale = commit.error?.code === "PREVIEW_STALE";
  const changed = preview?.clusters.filter((c) => c.action !== "keep") ?? [];
  return (
    <Modal open={open} onClose={onClose} title={`Chạy phân cụm (${locale})`} size="lg" footer={
      <>
        <Button onClick={onClose}>Đóng</Button>
        <Button onClick={() => { commit.setError(null); run.run().then((p) => p && setPreview(p)); }} loading={run.pending}>Xem trước lại</Button>
        <Button variant="primary" loading={commit.pending} disabledReason={!preview ? "Chờ bản xem trước" : !preview.changes ? "Không có thay đổi để áp dụng" : reason.trim().length < 5 ? "Nhập lý do ít nhất 5 ký tự" : stale ? "Bản xem trước đã cũ: xem trước lại" : null}
          onClick={() => commit.run().then((r) => { if (r) { toast.push({ tone: "success", title: "Đã áp dụng phân cụm", detail: `Phiên bản mapping ${r.mapping_version_id}, có thể hoàn tác` }); onDone(); onClose(); } })}>Áp dụng phân cụm</Button>
      </>
    }>
      <div className="space-y-4">
        <Notice tone="info">Kết hợp nhóm intent, độ tương đồng từ ngữ và cụm hiện có. Không gộp chỉ vì trùng từ; cụm trộn intent mua và hướng dẫn được đề xuất tách. Commit chỉ dùng được khi dữ liệu đầu vào chưa đổi.</Notice>
        <ApiErrorNotice error={run.error} />
        {stale ? <Notice tone="warning" title="Dữ liệu đã đổi sau khi xem trước">{commit.error?.message} Bấm "Xem trước lại" để lấy đề xuất mới.</Notice> : <ApiErrorNotice error={commit.error} />}
        {preview ? (
          <>
            <p className="text-sm text-muted">{preview.input_summary.keywords} từ khoá, {preview.input_summary.clusters} cụm hiện có · {preview.changes} cụm thay đổi · {preview.moves.length} từ khoá di chuyển · mã băm <code className="text-xs">{preview.preview_hash.slice(0, 18)}…</code></p>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <caption className="sr-only">Cụm thay đổi trong bản xem trước</caption>
                <thead className="bg-table-head text-left text-navy"><tr><th className="px-2 py-2">Đề xuất</th><th className="px-2 py-2">Cụm</th><th className="px-2 py-2">Intent</th><th className="px-2 py-2 text-right">Từ khoá</th><th className="px-2 py-2">Lý do</th></tr></thead>
                <tbody>{changed.map((c) => (
                  <tr key={c.key} className="border-t border-border"><td className="px-2 py-2"><StatusBadge tone={c.action === "new" ? "info" : "warning"} icon={false}>{ACTION_LABEL[c.action] ?? c.action}</StatusBadge></td><td className="px-2 py-2 font-semibold text-navy">{c.name}</td><td className="px-2 py-2"><IntentBadge intent={c.intent} /></td><td className="px-2 py-2 text-right">{c.keyword_ids.length}</td><td className="px-2 py-2 text-xs text-muted">{c.reason}</td></tr>
                ))}</tbody>
              </table>
            </div>
            {preview.moves.length ? (
              <details className="rounded-md border border-border p-2 text-sm">
                <summary className="cursor-pointer font-semibold text-navy">Từ khoá di chuyển ({preview.moves.length})</summary>
                <ul className="mt-2 space-y-1 text-xs">{preview.moves.map((m) => <li key={m.keyword_id}>{m.text}: {m.from_cluster_name ?? "chưa vào cụm"} → {m.to_name}</li>)}</ul>
              </details>
            ) : null}
            <div>
              <p className="mb-1 text-sm font-semibold text-navy">Tài liệu bị ảnh hưởng</p>
              <AffectedList docs={preview.affected} />
            </div>
            <Field label="Lý do áp dụng" htmlFor="pv-reason" required><Textarea id="pv-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          </>
        ) : null}
      </div>
    </Modal>
  );
}

// ---------------- Tách ----------------
export function SplitDialog({ cluster, open, onClose, onDone }: { cluster: Cluster | null; open: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [ids, setIds] = React.useState<string[]>([]);
  const [name, setName] = React.useState("");
  const [intent, setIntent] = React.useState("informational");
  const [keepIntent, setKeepIntent] = React.useState("");
  const [url, setUrl] = React.useState("");
  const [reason, setReason] = React.useState("");
  React.useEffect(() => {
    if (open && cluster) {
      const s = cluster.split_suggestion;
      setIds(s?.learn ?? []);
      setName(s ? `${cluster.name} · hướng dẫn` : "");
      setIntent("informational");
      setKeepIntent(s ? "commercial" : "");
      setUrl("");
      setReason("");
    }
  }, [open, cluster]);
  const act = useAction(async (key) => (await api.post<{ new_cluster_id: string; affected: AffectedDoc[] }>(`/clusters/${cluster!.id}/split`, { expected_version: cluster!.version, keyword_ids: ids, new_name: name.trim(), new_intent: intent, keep_intent: keepIntent || undefined, new_primary_url: url.trim() || null, reason: reason.trim() }, key)).data, { silent: true });
  if (!cluster) return null;
  const why = ids.length === 0 ? "Chọn từ khoá cần tách" : ids.length >= cluster.members.length ? "Phải giữ lại ít nhất một từ khoá" : name.trim().length < 2 ? "Nhập tên cụm mới" : reason.trim().length < 5 ? "Nhập lý do ít nhất 5 ký tự" : null;
  return (
    <Modal open={open} onClose={onClose} title={`Tách cụm "${cluster.name}"`} size="lg" footer={
      <>
        <Button onClick={onClose}>Huỷ</Button>
        <Button variant="primary" loading={act.pending} disabledReason={why} onClick={() => act.run().then((r) => { if (r) { toast.push({ tone: "success", title: "Đã tách cụm", detail: "Tạo phiên bản mapping, có thể hoàn tác" }); onDone(); onClose(); } })}>Tách cụm</Button>
      </>
    }>
      <div className="space-y-4">
        {cluster.split_suggestion ? <Notice tone="warning" title="Gợi ý tách theo intent">{cluster.split_suggestion.message}</Notice> : null}
        <fieldset>
          <legend className="mb-1 text-sm font-semibold text-navy">Từ khoá chuyển sang cụm mới</legend>
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            {cluster.members.map((m) => (
              <Checkbox key={m.id} checked={ids.includes(m.id)} onChange={(v) => setIds(v ? [...ids, m.id] : ids.filter((x) => x !== m.id))} label={m.text} description={`${m.intent ? INTENT_LABEL[m.intent] : "Chưa phân loại"} · ${m.volume_point === null ? "N/A" : number(m.volume_point)}`} />
            ))}
          </div>
        </fieldset>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Field label="Tên cụm mới" htmlFor="sp-name" required><Input id="sp-name" value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label="Intent cụm mới" htmlFor="sp-intent"><Select id="sp-intent" value={intent} onChange={(e) => setIntent(e.target.value)}>{Object.entries(INTENT_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Field>
          <Field label="Intent cụm gốc sau tách" htmlFor="sp-keep"><Select id="sp-keep" value={keepIntent} onChange={(e) => setKeepIntent(e.target.value)}><option value="">Giữ nguyên ({INTENT_LABEL[cluster.intent] ?? cluster.intent})</option>{Object.entries(INTENT_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Field>
        </div>
        <Field label="URL chính cho cụm mới" htmlFor="sp-url" hint="Để trống nếu cần duyệt mapping sau"><Input id="sp-url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://" /></Field>
        <Field label="Lý do tách" htmlFor="sp-reason" required><Textarea id="sp-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <div><p className="mb-1 text-sm font-semibold text-navy">Tài liệu đang gắn với cụm gốc</p><AffectedList docs={cluster.affected} /></div>
        <ApiErrorNotice error={act.error} />
      </div>
    </Modal>
  );
}

// ---------------- Gộp ----------------
export function MergeDialog({ target, clusters, open, onClose, onDone }: { target: Cluster | null; clusters: Cluster[]; open: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [sources, setSources] = React.useState<string[]>([]);
  const [reason, setReason] = React.useState("");
  const [allowMixed, setAllowMixed] = React.useState(false);
  const [ack, setAck] = React.useState(false);
  React.useEffect(() => { if (open) { setSources([]); setReason(""); setAllowMixed(false); setAck(false); } }, [open]);
  const chosen = clusters.filter((c) => sources.includes(c.id));
  const affected = target ? [...target.affected, ...chosen.flatMap((c) => c.affected)] : [];
  const groups = new Set([target, ...chosen].filter(Boolean).flatMap((c) => c!.members.map((m) => (m.intent === "commercial" || m.intent === "transactional" ? "buy" : m.intent === "informational" ? "learn" : "other"))));
  const mixed = groups.has("buy") && groups.has("learn");
  const act = useAction(async (key) => (await api.post<{ mapping_version_id: string }>("/clusters/merge", { target_id: target!.id, source_ids: sources, expected_versions: Object.fromEntries([target!, ...chosen].map((c) => [c.id, c.version])), reason: reason.trim(), allow_mixed_intent: allowMixed || undefined, acknowledge_affected: ack || undefined }, key)).data, { silent: true });
  if (!target) return null;
  const why = !sources.length ? "Chọn cụm cần gộp vào" : reason.trim().length < 5 ? "Nhập lý do ít nhất 5 ký tự" : mixed && !allowMixed ? "Gộp tạo cụm trộn intent: cần xác nhận" : affected.length && !ack ? "Xác nhận đã xem tài liệu bị ảnh hưởng" : null;
  return (
    <Modal open={open} onClose={onClose} title={`Gộp vào cụm "${target.name}"`} size="lg" footer={
      <>
        <Button onClick={onClose}>Huỷ</Button>
        <Button variant="warning" loading={act.pending} disabledReason={why} onClick={() => act.run().then((r) => { if (r) { toast.push({ tone: "success", title: "Đã gộp cụm", detail: "Có thể hoàn tác trong lịch sử mapping" }); onDone(); onClose(); } })}>Gộp cụm</Button>
      </>
    }>
      <div className="space-y-4">
        <Notice tone="info">Không gộp chỉ vì trùng từ. URL thương mại và bài hướng dẫn có thể cần tách riêng.</Notice>
        <fieldset>
          <legend className="mb-1 text-sm font-semibold text-navy">Cụm gộp vào "{target.name}"</legend>
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            {clusters.filter((c) => c.id !== target.id && c.status === "active").map((c) => (
              <Checkbox key={c.id} checked={sources.includes(c.id)} onChange={(v) => setSources(v ? [...sources, c.id] : sources.filter((x) => x !== c.id))} label={c.name} description={`${INTENT_LABEL[c.intent] ?? c.intent} · ${c.keyword_count} từ khoá${c.affected.length ? ` · ${c.affected.length} tài liệu gắn kèm` : ""}`} />
            ))}
          </div>
        </fieldset>
        {mixed ? (
          <Notice tone="warning" title="Cụm sau gộp trộn intent mua và hướng dẫn">
            <Checkbox checked={allowMixed} onChange={setAllowMixed} label="Tôi vẫn gộp và chịu trách nhiệm phân tách trang đích sau" />
          </Notice>
        ) : null}
        <div>
          <p className="mb-1 text-sm font-semibold text-navy">Tài liệu bị ảnh hưởng ({affected.length})</p>
          <AffectedList docs={affected} />
          {affected.length ? <div className="mt-2"><Checkbox checked={ack} onChange={setAck} label="Đã xem danh sách brief, nội dung, URL bị ảnh hưởng" /></div> : null}
        </div>
        <Field label="Lý do gộp" htmlFor="mg-reason" required><Textarea id="mg-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <ApiErrorNotice error={act.error as ApiError | null} />
      </div>
    </Modal>
  );
}

// ---------------- Duyệt mapping URL ----------------
export function MappingDialog({ cluster, open, onClose, onDone }: { cluster: Cluster | null; open: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [url, setUrl] = React.useState("");
  const [confidence, setConfidence] = React.useState("medium");
  const [reason, setReason] = React.useState("");
  React.useEffect(() => { if (open && cluster) { setUrl(cluster.primary_url ?? ""); setConfidence(cluster.confidence); setReason(""); } }, [open, cluster]);
  const act = useAction(async (key) => (await api.patch(`/clusters/${cluster!.id}`, { expected_version: cluster!.version, primary_url: url.trim() || null, confidence, ...(reason.trim().length >= 3 ? { reason: reason.trim() } : {}) }, key)).data, { silent: true });
  if (!cluster) return null;
  const urls = [...new Set(cluster.members.map((m) => m.mapped_url).filter((x): x is string => Boolean(x)))];
  return (
    <Modal open={open} onClose={onClose} title={`Duyệt mapping: ${cluster.name}`} footer={
      <>
        <Button onClick={onClose}>Huỷ</Button>
        <Button variant="primary" loading={act.pending} onClick={() => act.run().then((r) => { if (r) { toast.push({ tone: "success", title: "Đã lưu mapping URL", detail: "Người duyệt được ghi vào cụm và audit" }); onDone(); onClose(); } })}>Duyệt mapping</Button>
      </>
    }>
      <div className="space-y-3">
        <Field label="URL chính của cụm" htmlFor="mp-url" hint="Một URL chính cho cụm/locale/intent; URL hỗ trợ khác vẫn hợp lệ"><Input id="mp-url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://" /></Field>
        {urls.length ? <p className="text-xs text-muted">URL đích đang gán cho từ khoá trong cụm: {urls.map(shortUrl).join(", ")}{urls.length > 1 ? " (nhiều URL: ứng viên review, không tự gộp)" : ""}</p> : null}
        <Field label="Độ tin cậy phân cụm" htmlFor="mp-conf"><Select id="mp-conf" value={confidence} onChange={(e) => setConfidence(e.target.value)}><option value="high">Cao</option><option value="medium">Trung bình</option><option value="low">Thấp</option></Select></Field>
        <Field label="Ghi chú lý do cụm" htmlFor="mp-reason" hint="Tuỳ chọn, ghi đè lý do hiện tại"><Input id="mp-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder={cluster.reason} /></Field>
        <ApiErrorNotice error={act.error} />
      </div>
    </Modal>
  );
}
