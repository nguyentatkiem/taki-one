"use client";
/**
 * S10 Bản đồ chủ đề: đồ thị SVG bố cục theo cột (pillar → hỗ trợ → thực thể/câu hỏi/sản phẩm → URL chính),
 * bảng thay thế cho trình đọc màn hình/di động, ngăn chi tiết node (sửa với expected_version, thêm cạnh có lý do),
 * hộp thoại thêm chủ đề và gắn URL (kiểm tra trùng URL chính theo locale/intent).
 */
import * as React from "react";
import { Button, Field, Input, KeyValue, Modal, Notice, Select, StatusBadge, Textarea, useToast } from "@taki/design-system";
import { api, useAction } from "@/lib/api";
import { dateTime } from "@/lib/format";
import { ApiErrorNotice, COVERAGE_COLOR, COVERAGE_LABEL, CoverageBadge, INTENT_LABEL, IntentBadge, shortUrl } from "./g2-shared";

export interface TopicNode { id: string; site_id: string; locale: string; type: string; name: string; reader_goal: string | null; business_goal: string | null; intent: string | null; cluster_id: string | null; cluster_name: string | null; primary_url: string | null; coverage_state: string; quality_state: string | null; source: string | null; version: number; created_at: string | null; updated_at: string | null; keyword_count: number | null; url_status: { http_status: number | null; indexability: string; index_state: string; page_type: string } | null }
export interface TopicEdge { id: string; from: string; to: string; relation: string; reason: string | null; source: string; created_at: string | null }
export interface TopicGraphData {
  locale: string; locales: string[]; nodes: TopicNode[]; edges: TopicEdge[];
  coverage: { missing: number; planned: number; drafted: number; published: number; total: number; coverage_plan: number | null; definition: string };
  matrix: { topic_id: string; name: string; intent: string | null; cluster_id: string | null; total: number; entities: number; urls_mapped: number; missing: number; planned: number; drafted: number; published: number; coverage_plan: number | null; gaps: number }[];
  primary_conflicts: { url: string; topic_ids: string[]; names: string[]; severity: string; message: string }[];
  missing_primary: { id: string; name: string; type: string }[];
  gaps: { id: string; name: string; type: string; intent: string | null }[];
  summary: { topics: number; pillars: number; supporting: number; entities: number; urls_mapped: number; gaps: number };
}
export interface MappingCheck { ok: boolean; url: string; issues: { severity: "error" | "warning"; code: string; message: string; topic_name?: string }[]; url_status: { http_status: number | null; indexability: string; index_state: string; page_type: string; locale: string | null } | null }

export const TYPE_LABEL: Record<string, string> = { pillar: "Pillar", supporting: "Chủ đề hỗ trợ", product: "Sản phẩm", persona: "Persona", entity: "Thực thể", question: "Câu hỏi", url: "URL", evidence: "Bằng chứng" };
export const RELATION_LABEL: Record<string, string> = { supports: "Hỗ trợ", compares: "So sánh", solves: "Giải quyết", prerequisite: "Tiên quyết", links_to: "Liên kết tới" };
const REL_COLOR: Record<string, string> = { supports: "#0176D3", compares: "#7A5AF8", solves: "#12B76A", prerequisite: "#B54708", links_to: "#667085" };
const COL_OF = (t: string) => (t === "pillar" ? 0 : t === "supporting" ? 1 : t === "url" ? 3 : 2);
const COLS = ["Pillar", "Chủ đề hỗ trợ", "Thực thể, câu hỏi, sản phẩm", "URL chính"];

export function TopicGraph({ data, selectedId, onSelect, onlyGaps }: { data: TopicGraphData; selectedId: string | null; onSelect: (id: string) => void; onlyGaps: boolean }) {
  const nodes = data.nodes.filter((n) => !onlyGaps || n.coverage_state === "missing" || n.coverage_state === "planned" || n.type === "pillar");
  const urlNodes = [...new Set(nodes.filter((n) => n.primary_url && n.type !== "url").map((n) => n.primary_url!))];
  const cols: { id: string; label: string; sub: string; color: string; node?: TopicNode; url?: string }[][] = [[], [], [], []];
  for (const n of nodes) cols[COL_OF(n.type)].push({ id: n.id, label: n.name, sub: `${TYPE_LABEL[n.type]} · ${COVERAGE_LABEL[n.coverage_state]}`, color: COVERAGE_COLOR[n.coverage_state], node: n });
  for (const u of urlNodes) if (!cols[3].some((c) => c.node?.primary_url === u)) cols[3].push({ id: `url:${u}`, label: shortUrl(u).replace(/^[^/]+/, "") || "/", sub: "URL chính", color: "#98A2B3", url: u });
  const W = 1060, colX = [20, 285, 550, 815], BW = 225, BH = 44, GAP = 14;
  const H = Math.max(...cols.map((c) => c.length), 1) * (BH + GAP) + 50;
  const pos = new Map<string, { x: number; y: number }>();
  cols.forEach((c, ci) => {
    const top = 40 + (H - 40 - c.length * (BH + GAP)) / 2;
    c.forEach((n, i) => pos.set(n.id, { x: colX[ci], y: top + i * (BH + GAP) }));
  });
  const edges = data.edges.filter((e) => pos.has(e.from) && pos.has(e.to));
  const line = (a: { x: number; y: number }, b: { x: number; y: number }) => {
    const ax = a.x + (b.x >= a.x ? BW : 0), bx = b.x + (b.x >= a.x ? 0 : BW);
    if (a.x === b.x) return `M ${a.x + BW} ${a.y + BH / 2} C ${a.x + BW + 40} ${a.y + BH / 2}, ${b.x + BW + 40} ${b.y + BH / 2}, ${b.x + BW} ${b.y + BH / 2}`;
    const mx = (ax + bx) / 2;
    return `M ${ax} ${a.y + BH / 2} C ${mx} ${a.y + BH / 2}, ${mx} ${b.y + BH / 2}, ${bx} ${b.y + BH / 2}`;
  };
  const summary = `Bản đồ ${nodes.length} node và ${edges.length} cạnh, locale ${data.locale}. Dạng bảng bên dưới có đủ thông tin.`;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full min-w-[720px]" role="group" aria-label={summary}>
      {COLS.map((c, i) => <text key={c} x={colX[i]} y={18} fontSize={12} fontWeight={700} fill="#475467">{c}</text>)}
      {edges.map((e) => <path key={e.id} d={line(pos.get(e.from)!, pos.get(e.to)!)} fill="none" stroke={REL_COLOR[e.relation] ?? "#98A2B3"} strokeWidth={selectedId && (e.from === selectedId || e.to === selectedId) ? 2.5 : 1.2} opacity={selectedId && !(e.from === selectedId || e.to === selectedId) ? 0.25 : 0.8}><title>{`${RELATION_LABEL[e.relation]}: ${e.reason ?? ""}`}</title></path>)}
      {nodes.filter((n) => n.primary_url && n.type !== "url" && pos.has(`url:${n.primary_url}`)).map((n) => <path key={`u-${n.id}`} d={line(pos.get(n.id)!, pos.get(`url:${n.primary_url}`)!)} fill="none" stroke="#98A2B3" strokeDasharray="4 4" strokeWidth={1} opacity={selectedId && selectedId !== n.id ? 0.2 : 0.7} />)}
      {cols.flat().map((n) => {
        const p = pos.get(n.id)!;
        const sel = n.node && n.node.id === selectedId;
        const label = n.label.length > 30 ? `${n.label.slice(0, 29)}…` : n.label;
        return (
          <g key={n.id} transform={`translate(${p.x},${p.y})`} role={n.node ? "button" : undefined} tabIndex={n.node ? 0 : undefined} aria-label={n.node ? `${n.node.name}, ${TYPE_LABEL[n.node.type]}, ${COVERAGE_LABEL[n.node.coverage_state]}` : undefined} aria-pressed={n.node ? Boolean(sel) : undefined}
            onClick={() => n.node && onSelect(n.node.id)} onKeyDown={(e) => { if (n.node && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); onSelect(n.node.id); } }} className={n.node ? "cursor-pointer focus:outline-none [&:focus>rect]:stroke-[3]" : undefined}>
            <rect width={BW} height={BH} rx={n.node?.type === "pillar" ? 22 : 8} fill={n.node?.type === "pillar" ? "#0176D3" : "#FFFFFF"} stroke={sel ? "#032D60" : n.color} strokeWidth={sel ? 2.5 : 1.5} />
            <circle cx={12} cy={BH / 2} r={5} fill={n.color} />
            <text x={24} y={18} fontSize={12} fontWeight={600} fill={n.node?.type === "pillar" ? "#FFFFFF" : "#032D60"}>{label}</text>
            <text x={24} y={33} fontSize={10} fill={n.node?.type === "pillar" ? "#EAF4FD" : "#667085"}>{n.sub}</text>
          </g>
        );
      })}
    </svg>
  );
}

export function GraphLegend() {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
      {Object.entries(COVERAGE_LABEL).map(([k, l]) => <span key={k} className="inline-flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-full" style={{ background: COVERAGE_COLOR[k] }} />{l}</span>)}
      <span className="mx-1">|</span>
      {Object.entries(RELATION_LABEL).map(([k, l]) => <span key={k} className="inline-flex items-center gap-1"><span className="h-0.5 w-4" style={{ background: REL_COLOR[k] }} />{l}</span>)}
      <span className="inline-flex items-center gap-1"><span className="h-0 w-4 border-t border-dashed border-muted" />URL chính</span>
    </div>
  );
}

/** Bảng thay thế đồ thị (trình đọc màn hình, di động). */
export function TopicTable({ data, onSelect }: { data: TopicGraphData; onSelect: (id: string) => void }) {
  const name = (id: string) => data.nodes.find((n) => n.id === id)?.name ?? id;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <caption className="sr-only">Danh sách node và quan hệ của bản đồ chủ đề</caption>
        <thead className="bg-table-head text-left text-navy"><tr><th className="px-2 py-2">Node</th><th className="px-2 py-2">Loại</th><th className="px-2 py-2">Intent</th><th className="px-2 py-2">URL chính</th><th className="px-2 py-2">Coverage</th><th className="px-2 py-2">Quan hệ đi</th></tr></thead>
        <tbody>{data.nodes.map((n) => (
          <tr key={n.id} className="border-t border-border align-top">
            <td className="px-2 py-2"><button type="button" className="text-left font-semibold text-navy hover:text-primary" onClick={() => onSelect(n.id)}>{n.name}</button></td>
            <td className="px-2 py-2 text-xs">{TYPE_LABEL[n.type]}</td>
            <td className="px-2 py-2">{n.intent ? <IntentBadge intent={n.intent} /> : <span className="text-xs text-muted">N/A</span>}</td>
            <td className="px-2 py-2 text-xs">{n.primary_url ? shortUrl(n.primary_url) : <span className="text-muted">Chưa có</span>}</td>
            <td className="px-2 py-2"><CoverageBadge state={n.coverage_state} /></td>
            <td className="px-2 py-2 text-xs">{data.edges.filter((e) => e.from === n.id).map((e) => `${RELATION_LABEL[e.relation]} → ${name(e.to)}`).join("; ") || "Không có"}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}

export function NodeInspector({ node, data, canManage, onChanged, onLinkUrl }: { node: TopicNode; data: TopicGraphData; canManage: boolean; onChanged: () => void; onLinkUrl: () => void }) {
  const toast = useToast();
  const [form, setForm] = React.useState({ coverage_state: node.coverage_state, intent: node.intent ?? "", quality_state: node.quality_state ?? "" });
  const [edge, setEdge] = React.useState({ to: "", relation: "supports", reason: "" });
  React.useEffect(() => { setForm({ coverage_state: node.coverage_state, intent: node.intent ?? "", quality_state: node.quality_state ?? "" }); setEdge({ to: "", relation: "supports", reason: "" }); }, [node]);
  const save = useAction(async (key) => (await api.patch(`/topics/${node.id}`, { expected_version: node.version, coverage_state: form.coverage_state, intent: form.intent || null, quality_state: form.quality_state.trim() || null }, key)).data, { silent: true });
  const addEdge = useAction(async (key) => (await api.post("/topic-edges", { from_topic_id: node.id, to_topic_id: edge.to, relation: edge.relation, reason: edge.reason.trim() }, key)).data, { silent: true });
  const delEdge = useAction(async (key, id: string) => (await api.del(`/topic-edges/${id}`, key)).data);
  const name = (id: string) => data.nodes.find((n) => n.id === id)?.name ?? id;
  const out = data.edges.filter((e) => e.from === node.id);
  const inc = data.edges.filter((e) => e.to === node.id);
  const dirty = form.coverage_state !== node.coverage_state || (form.intent || null) !== node.intent || (form.quality_state.trim() || null) !== node.quality_state;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2"><span className="text-lg font-bold text-navy">{node.name}</span><CoverageBadge state={node.coverage_state} /></div>
      <KeyValue items={[
        { label: "Loại", value: TYPE_LABEL[node.type] },
        { label: "Locale", value: node.locale },
        { label: "Intent", value: node.intent ? INTENT_LABEL[node.intent] : "N/A" },
        { label: "Thuộc cụm", value: node.cluster_name ? `${node.cluster_name}${node.keyword_count !== null ? ` · ${node.keyword_count} từ khoá` : ""}` : "N/A" },
        { label: "URL chính", value: node.primary_url ? <a className="break-all text-primary hover:underline" href={node.primary_url} target="_blank" rel="noopener noreferrer">{shortUrl(node.primary_url)}</a> : "Chưa có" },
        { label: "Trạng thái URL", value: node.url_status ? `HTTP ${node.url_status.http_status ?? "N/A"} · ${node.url_status.indexability} · ${node.url_status.page_type}` : node.primary_url ? "Chưa có trong kho URL" : "N/A" },
        { label: "Chất lượng (chiều riêng)", value: node.quality_state ?? "Chưa đánh giá" },
        { label: "Nguồn", value: node.source ?? "N/A" },
        { label: "Cập nhật", value: dateTime(node.updated_at) }
      ]} />
      {node.reader_goal || node.business_goal ? <p className="text-xs text-muted">Mục tiêu người đọc: {node.reader_goal ?? "N/A"} · Mục tiêu kinh doanh: {node.business_goal ?? "N/A"}</p> : null}
      <Button size="sm" onClick={onLinkUrl} disabledReason={canManage ? null : "Cần quyền quản lý chủ đề"}>Gắn URL</Button>
      <div>
        <h3 className="mb-1 text-sm font-bold text-navy">Quan hệ</h3>
        <ul className="space-y-1 text-xs">
          {[...out.map((e) => ({ e, text: `${RELATION_LABEL[e.relation]} → ${name(e.to)}` })), ...inc.map((e) => ({ e, text: `${name(e.from)} ${RELATION_LABEL[e.relation].toLowerCase()} → node này` }))].map(({ e, text }) => (
            <li key={e.id} className="flex items-start justify-between gap-2 rounded border border-border px-2 py-1.5">
              <span><span className="font-semibold text-navy">{text}</span><span className="block text-muted">{e.reason ?? "Không có lý do"}</span></span>
              {canManage ? <Button size="sm" variant="ghost" aria-label={`Bỏ cạnh ${text}`} loading={delEdge.pending} onClick={() => delEdge.run(e.id).then((r) => { if (r) { toast.push({ tone: "success", title: "Đã bỏ cạnh" }); onChanged(); } })}>Bỏ</Button> : null}
            </li>
          ))}
          {!out.length && !inc.length ? <li className="text-muted">Chưa có quan hệ</li> : null}
        </ul>
      </div>
      {canManage ? (
        <>
          <div className="space-y-2 rounded-md border border-border p-3">
            <h3 className="text-sm font-bold text-navy">Cập nhật trạng thái</h3>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <Field label="Coverage (kế hoạch)" htmlFor="ni-cov"><Select id="ni-cov" value={form.coverage_state} onChange={(e) => setForm({ ...form, coverage_state: e.target.value })}>{Object.entries(COVERAGE_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Field>
              <Field label="Intent" htmlFor="ni-intent"><Select id="ni-intent" value={form.intent} onChange={(e) => setForm({ ...form, intent: e.target.value })}><option value="">Chưa phân loại</option>{Object.entries(INTENT_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Field>
            </div>
            <Field label="Chất lượng" htmlFor="ni-q" hint="Chất lượng/hiệu suất là chiều riêng, không cộng vào coverage"><Input id="ni-q" value={form.quality_state} onChange={(e) => setForm({ ...form, quality_state: e.target.value })} /></Field>
            <ApiErrorNotice error={save.error} />
            <Button size="sm" variant="primary" loading={save.pending} disabledReason={dirty ? null : "Chưa có thay đổi"} onClick={() => save.run().then((r) => { if (r) { toast.push({ tone: "success", title: "Đã lưu node" }); onChanged(); } })}>Lưu</Button>
          </div>
          <div className="space-y-2 rounded-md border border-border p-3">
            <h3 className="text-sm font-bold text-navy">Thêm cạnh từ node này</h3>
            <Field label="Tới node" htmlFor="ne-to"><Select id="ne-to" value={edge.to} onChange={(e) => setEdge({ ...edge, to: e.target.value })}><option value="">Chọn node</option>{data.nodes.filter((n) => n.id !== node.id).map((n) => <option key={n.id} value={n.id}>{n.name} ({TYPE_LABEL[n.type]})</option>)}</Select></Field>
            <Field label="Loại quan hệ" htmlFor="ne-rel" required><Select id="ne-rel" value={edge.relation} onChange={(e) => setEdge({ ...edge, relation: e.target.value })}>{Object.entries(RELATION_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Field>
            <Field label="Lý do" htmlFor="ne-reason" required><Input id="ne-reason" value={edge.reason} onChange={(e) => setEdge({ ...edge, reason: e.target.value })} /></Field>
            <ApiErrorNotice error={addEdge.error} />
            <Button size="sm" loading={addEdge.pending} disabledReason={!edge.to ? "Chọn node đích" : edge.reason.trim().length < 3 ? "Nhập lý do (ít nhất 3 ký tự)" : null} onClick={() => addEdge.run().then((r) => { if (r) { toast.push({ tone: "success", title: "Đã thêm cạnh" }); onChanged(); } })}>Thêm cạnh</Button>
          </div>
        </>
      ) : <Notice tone="info">Bạn chỉ có quyền xem bản đồ chủ đề.</Notice>}
    </div>
  );
}

function useMappingCheck(siteId: string, locale: string, intent: string, url: string, topicId: string | null, type: string, clusterId: string | null) {
  const [res, setRes] = React.useState<MappingCheck | null>(null);
  const [checking, setChecking] = React.useState(false);
  React.useEffect(() => {
    setRes(null);
    if (!/^https?:\/\/.+/.test(url.trim())) return;
    let alive = true;
    const t = setTimeout(() => {
      setChecking(true);
      api.post<MappingCheck>("/url-mappings/validate", { site_id: siteId, locale, intent: intent || null, url: url.trim(), ...(topicId ? { topic_id: topicId } : {}), type, cluster_id: clusterId }).then((r) => alive && setRes(r.data)).catch(() => alive && setRes(null)).finally(() => alive && setChecking(false));
    }, 400);
    return () => { alive = false; clearTimeout(t); };
  }, [siteId, locale, intent, url, topicId, type, clusterId]);
  return { res, checking };
}

export function MappingResult({ res, checking }: { res: MappingCheck | null; checking: boolean }) {
  if (checking) return <p className="text-xs text-muted">Đang kiểm tra URL...</p>;
  if (!res) return null;
  return (
    <div className="space-y-1 text-xs">
      {res.ok && !res.issues.length ? <StatusBadge tone="success">URL hợp lệ làm URL chính</StatusBadge> : null}
      {res.issues.map((i, k) => <p key={k} className={i.severity === "error" ? "font-semibold text-danger" : "text-warning"}>{i.severity === "error" ? "Lỗi" : "Cảnh báo"}: {i.message}</p>)}
      {res.url_status ? <p className="text-muted">Kho URL: HTTP {res.url_status.http_status ?? "N/A"} · {res.url_status.indexability} · {res.url_status.page_type}{res.url_status.locale ? ` · ${res.url_status.locale}` : ""}</p> : null}
    </div>
  );
}

export function LinkUrlDialog({ node, open, onClose, onDone }: { node: TopicNode | null; open: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [url, setUrl] = React.useState("");
  React.useEffect(() => { if (open) setUrl(node?.primary_url ?? ""); }, [open, node]);
  const chk = useMappingCheck(node?.site_id ?? "", node?.locale ?? "vi-VN", node?.intent ?? "", url, node?.id ?? null, node?.type ?? "supporting", node?.cluster_id ?? null);
  const act = useAction(async (key) => (await api.patch<{ warnings: { message: string }[] }>(`/topics/${node!.id}`, { expected_version: node!.version, primary_url: url.trim() || null }, key)).data, { silent: true });
  if (!node) return null;
  return (
    <Modal open={open} onClose={onClose} title={`Gắn URL chính: ${node.name}`} footer={
      <>
        <Button onClick={onClose}>Huỷ</Button>
        <Button variant="primary" loading={act.pending} disabledReason={chk.res && !chk.res.ok ? "URL có lỗi trùng/ngoài phạm vi" : null} onClick={() => act.run().then((r) => { if (r) { toast.push({ tone: "success", title: url.trim() ? "Đã gắn URL chính" : "Đã bỏ URL chính", detail: r.warnings.map((w) => w.message).join("; ") || undefined }); onDone(); onClose(); } })}>{url.trim() ? "Gắn URL" : "Bỏ URL chính"}</Button>
      </>
    }>
      <div className="space-y-3">
        <p className="text-sm text-muted">Mỗi locale/intent chỉ một URL chính; URL hỗ trợ khác vẫn hợp lệ. Locale {node.locale}, intent {node.intent ? INTENT_LABEL[node.intent] : "chưa rõ"}.</p>
        <Field label="URL" htmlFor="lu-url"><Input id="lu-url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://" /></Field>
        <MappingResult {...chk} />
        <ApiErrorNotice error={act.error} />
      </div>
    </Modal>
  );
}

const TYPES = ["pillar", "supporting", "product", "persona", "entity", "question", "url", "evidence"];
export function AddTopicDialog({ open, onClose, siteId, locale, nodes, onDone }: { open: boolean; onClose: () => void; siteId: string; locale: string; nodes: TopicNode[]; onDone: (id: string) => void }) {
  const toast = useToast();
  const empty = { type: "supporting", name: "", intent: "", primary_url: "", coverage_state: "missing", reader_goal: "", business_goal: "", to: "", relation: "supports", reason: "" };
  const [f, setF] = React.useState(empty);
  React.useEffect(() => { if (open) setF(empty); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const chk = useMappingCheck(siteId, locale, f.intent, f.primary_url, null, f.type, null);
  const act = useAction(async (key) => (await api.post<{ id: string; warnings: { message: string }[] }>("/topics", {
    site_id: siteId, locale, type: f.type, name: f.name.trim(), intent: f.intent || null, primary_url: f.primary_url.trim() || null, coverage_state: f.coverage_state,
    reader_goal: f.reader_goal.trim() || null, business_goal: f.business_goal.trim() || null, ...(f.to ? { link: { to_topic_id: f.to, relation: f.relation, reason: f.reason.trim() } } : {})
  }, key)).data, { silent: true });
  const why = f.name.trim().length < 2 ? "Nhập tên chủ đề" : chk.res && !chk.res.ok ? "URL chính có lỗi" : f.to && f.reason.trim().length < 3 ? "Cạnh cần lý do" : null;
  return (
    <Modal open={open} onClose={onClose} title={`Thêm chủ đề (${locale})`} size="lg" footer={
      <>
        <Button onClick={onClose}>Huỷ</Button>
        <Button variant="primary" loading={act.pending} disabledReason={why} onClick={() => act.run().then((r) => { if (r) { toast.push({ tone: "success", title: "Đã thêm chủ đề", detail: r.warnings.map((w) => w.message).join("; ") || undefined }); onDone(r.id); onClose(); } })}>Thêm chủ đề</Button>
      </>
    }>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Loại node" htmlFor="at-type" required><Select id="at-type" value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}>{TYPES.map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}</Select></Field>
        <Field label="Tên" htmlFor="at-name" required><Input id="at-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Intent" htmlFor="at-intent"><Select id="at-intent" value={f.intent} onChange={(e) => setF({ ...f, intent: e.target.value })}><option value="">Chưa phân loại</option>{Object.entries(INTENT_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Field>
        <Field label="Coverage (kế hoạch)" htmlFor="at-cov"><Select id="at-cov" value={f.coverage_state} onChange={(e) => setF({ ...f, coverage_state: e.target.value })}>{Object.entries(COVERAGE_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Field>
        <Field label="Mục tiêu người đọc" htmlFor="at-rg"><Input id="at-rg" value={f.reader_goal} onChange={(e) => setF({ ...f, reader_goal: e.target.value })} /></Field>
        <Field label="Mục tiêu kinh doanh" htmlFor="at-bg"><Input id="at-bg" value={f.business_goal} onChange={(e) => setF({ ...f, business_goal: e.target.value })} /></Field>
        <div className="sm:col-span-2">
          <Field label="URL chính" htmlFor="at-url" hint="Tuỳ chọn; kiểm tra trùng theo locale/intent"><Input id="at-url" value={f.primary_url} onChange={(e) => setF({ ...f, primary_url: e.target.value })} placeholder="https://" /></Field>
          <MappingResult {...chk} />
        </div>
        <Field label="Nối tới node (tuỳ chọn)" htmlFor="at-to"><Select id="at-to" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })}><option value="">Không nối</option>{nodes.map((n) => <option key={n.id} value={n.id}>{n.name} ({TYPE_LABEL[n.type]})</option>)}</Select></Field>
        {f.to ? <Field label="Loại quan hệ" htmlFor="at-rel"><Select id="at-rel" value={f.relation} onChange={(e) => setF({ ...f, relation: e.target.value })}>{Object.entries(RELATION_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Field> : null}
        {f.to ? <div className="sm:col-span-2"><Field label="Lý do quan hệ" htmlFor="at-reason" required><Textarea id="at-reason" rows={2} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field></div> : null}
        <div className="sm:col-span-2"><ApiErrorNotice error={act.error} /></div>
      </div>
    </Modal>
  );
}
