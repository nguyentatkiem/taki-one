"use client";
/**
 * S12 Khoảng trống và cơ hội: kiểu dữ liệu, bản đồ giá trị/nỗ lực (SVG), panel điểm ưu tiên nội bộ (đóng góp từng
 * thành phần + thiếu dữ liệu), hộp thoại chấp nhận/lên kế hoạch (tạo công việc có owner + acceptance), bỏ qua có lý do.
 * Điểm là thứ tự nội bộ, không phải xác suất lên hạng.
 */
import * as React from "react";
import { Button, Field, Input, KeyValue, Modal, Notice, Select, StatusBadge, Textarea, useToast } from "@taki/design-system";
import { api, useAction } from "@/lib/api";
import { AGENT_NAME, ApiErrorNotice, ConfidenceBadge, ROLE_LABEL, dec } from "./g2-shared";

export interface Opportunity {
  id: string; site_id: string; type: string; title: string; target_url: string | null; cluster: { id: string; name: string | null } | null;
  keywords: { id: string; text: string; intent: string | null; locale: string; volume_point: number | null; volume_label: string }[];
  factors: Record<string, number | null>; score: number | null; stored_score: number | null; score_drift: boolean; score_error: string | null;
  confidence: string; confidence_label: string; needs_review: boolean; missing: string[]; coverage: number;
  contributions: { factor: string; value: number | null; weight: number; contribution: number | null }[];
  model_version: string; stored_model_version: string; score_note: string; score_kind: string; score_disclaimer: string;
  evidence: { snapshot_id?: string; [k: string]: unknown }[]; explanation: string; effort_hours: number | null; status: string; decided_by_name: string | null; decision_reason: string | null;
  work_items: { id: string; title: string; state: string; owner_name: string | null; due_date: string | null }[];
  quadrant: { value: number | null; ease: number | null; label: string }; keep_low_volume_buy_intent: boolean; version: number; created_at: string | null; updated_at: string | null;
}
export interface OppList {
  items: Opportunity[];
  summary: { total: number; open: number; accepted: number; planned: number; rejected: number; needs_review: number; by_type: Record<string, number>; keep_low_volume_buy_intent: number };
  model: { version: string; weights: Record<string, number>; formula: string; disclaimer: string };
  competitors: { domain: string; name: string }[];
  members: { id: string; name: string; roles: string[] }[];
  agents: string[];
}

export const OPP_TYPE: Record<string, string> = { technical_fix: "Kỹ thuật", refresh: "Làm mới", new_content: "Nội dung mới", ctr_improvement: "CTR", internal_links: "Liên kết nội bộ", cannibalization_candidate: "Ứng viên trùng intent", schema: "Schema", local: "Địa phương", consolidation: "Hợp nhất" };
export const OPP_STATUS: Record<string, string> = { open: "Đang mở", accepted: "Đã chấp nhận", rejected: "Đã bỏ qua", planned: "Đã lên kế hoạch", done: "Hoàn tất" };
export const OPP_STATUS_TONE: Record<string, "info" | "success" | "neutral" | "pending"> = { open: "info", accepted: "success", rejected: "neutral", planned: "pending", done: "success" };
export const FACTOR_LABEL: Record<string, string> = { business_fit: "Phù hợp kinh doanh", evidence: "Bằng chứng", demand: "Nhu cầu", opportunity: "Cơ hội trên SERP", effort: "Nỗ lực (cao = dễ làm)" };
const level = (v: number | null) => (v === null ? "N/A" : v >= 0.7 ? "Cao" : v >= 0.4 ? "Trung bình" : "Thấp");

export function levelBadge(v: number | null, invert = false) {
  if (v === null) return <StatusBadge tone="neutral" icon={false}>N/A</StatusBadge>;
  const hi = v >= 0.7, mid = v >= 0.4;
  const tone = invert ? (hi ? "success" : mid ? "warning" : "danger") : hi ? "success" : mid ? "warning" : "neutral";
  return <StatusBadge tone={tone} icon={false}>{invert ? (hi ? "Thấp" : mid ? "Trung bình" : "Cao") : level(v)}</StatusBadge>;
}

/** Bản đồ cơ hội theo giá trị kinh doanh (trục dọc) và mức dễ làm (trục ngang). Điểm thiếu dữ liệu không vẽ. */
export function QuadrantChart({ items, selectedId, onSelect }: { items: Opportunity[]; selectedId: string | null; onSelect: (id: string) => void }) {
  const W = 420, H = 260, P = 34;
  const pts = items.filter((o) => o.quadrant.value !== null && o.quadrant.ease !== null);
  const x = (e: number) => P + (1 - e) * (W - P - 10);
  const y = (v: number) => H - P - v * (H - P - 10);
  const missing = items.length - pts.length;
  return (
    <figure>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="group" aria-label={`Bản đồ ${pts.length} cơ hội theo giá trị kinh doanh và nỗ lực; ${missing} cơ hội thiếu dữ liệu không vẽ`}>
        <rect x={P} y={10} width={(W - P - 10) / 2} height={(H - P - 10) / 2} fill="#ECFDF3" />
        <rect x={P + (W - P - 10) / 2} y={10} width={(W - P - 10) / 2} height={(H - P - 10) / 2} fill="#EAF4FD" />
        <rect x={P} y={10 + (H - P - 10) / 2} width={(W - P - 10) / 2} height={(H - P - 10) / 2} fill="#F9FAFB" />
        <rect x={P + (W - P - 10) / 2} y={10 + (H - P - 10) / 2} width={(W - P - 10) / 2} height={(H - P - 10) / 2} fill="#F4F3FF" />
        <text x={P + 6} y={24} fontSize={11} fontWeight={700} fill="#027A48">Ưu tiên nhanh</text>
        <text x={W - 14} y={24} fontSize={11} fontWeight={700} fill="#0176D3" textAnchor="end">Dự án chiến lược</text>
        <text x={P + 6} y={H - P - 6} fontSize={11} fontWeight={700} fill="#475467">Cơ hội nhỏ</text>
        <text x={W - 14} y={H - P - 6} fontSize={11} fontWeight={700} fill="#6941C6" textAnchor="end">Xem xét sau</text>
        <line x1={P} y1={H - P} x2={W - 10} y2={H - P} stroke="#98A2B3" />
        <line x1={P} y1={10} x2={P} y2={H - P} stroke="#98A2B3" />
        <text x={(W + P) / 2} y={H - 8} fontSize={11} textAnchor="middle" fill="#475467">Nỗ lực triển khai (thấp → cao)</text>
        <text x={12} y={(H - P) / 2} fontSize={11} textAnchor="middle" fill="#475467" transform={`rotate(-90 12 ${(H - P) / 2})`}>Giá trị kinh doanh</text>
        {pts.map((o) => (
          <g key={o.id} role="button" tabIndex={0} aria-label={`${o.title}: ${o.quadrant.label}`} onClick={() => onSelect(o.id)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(o.id); } }} className="cursor-pointer focus:outline-none">
            <circle cx={x(o.quadrant.ease!)} cy={y(o.quadrant.value!)} r={o.id === selectedId ? 9 : 6.5} fill={o.needs_review ? "#F79009" : "#0176D3"} stroke={o.id === selectedId ? "#032D60" : "#fff"} strokeWidth={2}><title>{o.title}</title></circle>
          </g>
        ))}
      </svg>
      <figcaption className="mt-1 flex flex-wrap gap-3 text-xs text-muted"><span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-full bg-primary" />Đủ dữ liệu</span><span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-full bg-warning" />Cần review</span>{missing ? <span>{missing} cơ hội thiếu giá trị/nỗ lực không vẽ</span> : null}</figcaption>
    </figure>
  );
}

export function ScorePanel({ o, model }: { o: Opportunity; model: OppList["model"] }) {
  return (
    <div className="space-y-3">
      <p className="text-xs text-muted">Score = Σ(trọng số × thành phần có dữ liệu) / tổng trọng số có dữ liệu · model {o.model_version}</p>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <caption className="sr-only">Thành phần điểm ưu tiên của {o.title}</caption>
          <thead className="text-left text-xs text-muted"><tr><th className="py-1.5">Thành phần</th><th className="py-1.5 text-right">Trọng số</th><th className="py-1.5 text-right">Giá trị</th><th className="py-1.5 text-right">Đóng góp</th></tr></thead>
          <tbody>{o.contributions.map((c) => (
            <tr key={c.factor} className="border-t border-border">
              <td className="py-2 text-navy">{FACTOR_LABEL[c.factor] ?? c.factor}</td>
              <td className="py-2 text-right tabular-nums">{Math.round((model.weights[c.factor] ?? c.weight) * 100)}%</td>
              <td className="py-2 text-right tabular-nums">{c.value === null ? <StatusBadge tone="warning" icon={false}>Thiếu</StatusBadge> : dec(c.value)}</td>
              <td className="py-2 text-right tabular-nums">{c.contribution === null ? "N/A" : dec(c.contribution, 3)}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      <div className="flex items-center justify-between rounded-md bg-primary-soft px-3 py-2">
        <span className="text-sm font-semibold text-navy">Score (thứ tự nội bộ, không là xác suất lên hạng)</span>
        <span className="text-xl font-extrabold tabular-nums text-primary">{o.score === null ? "N/A" : dec(o.score * 100, 1)}</span>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-sm"><span>Độ tin cậy:</span><ConfidenceBadge value={o.confidence} label={o.confidence_label} /><span className="text-xs text-muted">phủ {Math.round(o.coverage * 100)}% trọng số</span></div>
      {o.needs_review ? <Notice tone="warning" title="Độ tin cậy thấp, cần review">{o.score_note}. Không dùng điểm này như xác suất lên TOP.</Notice> : null}
      {o.score_drift ? <p className="text-xs text-muted">Điểm đã lưu {o.stored_score === null ? "N/A" : dec(o.stored_score * 100, 1)} khác điểm tính lại; bấm "Chấm lại" để lưu theo model hiện tại.</p> : null}
    </div>
  );
}

export function DecisionDialog({ o, mode, members, agents, open, onClose, onDone }: { o: Opportunity | null; mode: "accept" | "plan"; members: OppList["members"]; agents: string[]; open: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const init = { title: "", owner: "", role: "writer", hours: "4", due: "", acceptance: "", outcome: "", agent: "", reason: "" };
  const [f, setF] = React.useState(init);
  React.useEffect(() => { if (open && o) setF({ ...init, title: o.title, hours: String(o.effort_hours ?? 4), role: o.type === "technical_fix" ? "developer" : o.type === "ctr_improvement" ? "analyst" : "writer" }); }, [open, o]); // eslint-disable-line react-hooks/exhaustive-deps
  const hours = Number(f.hours.replace(",", "."));
  const act = useAction(async (key) => (await api.patch<Opportunity & { created_work_item_id: string | null }>(`/opportunities/${o!.id}`, { expected_version: o!.version, action: mode, ...(f.reason.trim() ? { reason: f.reason.trim() } : {}), work_item: { title: f.title.trim(), role: f.role, estimate_hours: hours, owner_user_id: f.owner, acceptance: f.acceptance.trim(), due_date: f.due || null, outcome_metric: f.outcome.trim() || null, agent_code: f.agent || null } }, key)).data, { silent: true });
  if (!o) return null;
  const why = !f.owner ? "Chọn người phụ trách" : f.acceptance.trim().length < 5 ? "Nhập tiêu chí nghiệm thu (ít nhất 5 ký tự)" : !Number.isFinite(hours) || hours < 0 ? "Giờ ước tính không hợp lệ" : mode === "plan" && !f.due ? "Lên kế hoạch cần hạn hoàn thành" : f.title.trim().length < 3 ? "Nhập tên công việc" : null;
  return (
    <Modal open={open} onClose={onClose} title={mode === "plan" ? "Lên kế hoạch cơ hội" : "Chấp nhận và giao việc"} size="lg" footer={
      <>
        <Button onClick={onClose}>Huỷ</Button>
        <Button variant="primary" loading={act.pending} disabledReason={why} onClick={() => act.run().then((r) => { if (r) { toast.push({ tone: "success", title: mode === "plan" ? "Đã lên kế hoạch" : "Đã chấp nhận cơ hội", detail: `Tạo công việc ${r.created_work_item_id ?? ""} trong lộ trình` }); onDone(); onClose(); } })}>{mode === "plan" ? "Lên kế hoạch" : "Chấp nhận"}</Button>
      </>
    }>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <p className="text-sm text-muted sm:col-span-2">Cơ hội: <strong className="text-navy">{o.title}</strong>. Công việc mới vào lộ trình (S13) có người phụ trách và tiêu chí nghiệm thu.</p>
        <div className="sm:col-span-2"><Field label="Tên công việc" htmlFor="dc-title" required><Input id="dc-title" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field></div>
        <Field label="Người phụ trách" htmlFor="dc-owner" required><Select id="dc-owner" value={f.owner} onChange={(e) => setF({ ...f, owner: e.target.value })}><option value="">Chọn người</option>{members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field>
        <Field label="Vai trò năng lực" htmlFor="dc-role"><Select id="dc-role" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>{Object.entries(ROLE_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Field>
        <Field label="Giờ ước tính" htmlFor="dc-hours"><Input id="dc-hours" inputMode="decimal" value={f.hours} onChange={(e) => setF({ ...f, hours: e.target.value })} /></Field>
        <Field label="Hạn hoàn thành" htmlFor="dc-due" required={mode === "plan"}><Input id="dc-due" type="date" value={f.due} onChange={(e) => setF({ ...f, due: e.target.value })} /></Field>
        <Field label="Agent hỗ trợ" htmlFor="dc-agent"><Select id="dc-agent" value={f.agent} onChange={(e) => setF({ ...f, agent: e.target.value })}><option value="">Không giao agent</option>{agents.filter((a) => a !== "A10").map((a) => <option key={a} value={a}>{a} {AGENT_NAME[a]}</option>)}</Select></Field>
        <Field label="Chỉ số kết quả" htmlFor="dc-out"><Input id="dc-out" value={f.outcome} onChange={(e) => setF({ ...f, outcome: e.target.value })} placeholder="Ví dụ: clicks GSC của URL đích" /></Field>
        <div className="sm:col-span-2"><Field label="Tiêu chí nghiệm thu" htmlFor="dc-acc" required><Textarea id="dc-acc" rows={2} value={f.acceptance} onChange={(e) => setF({ ...f, acceptance: e.target.value })} /></Field></div>
        <div className="sm:col-span-2"><Field label="Ghi chú quyết định" htmlFor="dc-reason"><Input id="dc-reason" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field></div>
        <div className="sm:col-span-2"><ApiErrorNotice error={act.error} /></div>
      </div>
    </Modal>
  );
}

export function OppSummary({ o }: { o: Opportunity }) {
  return (
    <KeyValue items={[
      { label: "Loại", value: OPP_TYPE[o.type] ?? o.type },
      { label: "Trạng thái", value: <StatusBadge tone={OPP_STATUS_TONE[o.status] ?? "neutral"}>{OPP_STATUS[o.status] ?? o.status}</StatusBadge> },
      { label: "URL đích", value: o.target_url ?? "N/A" },
      { label: "Cụm", value: o.cluster?.name ?? "N/A" },
      { label: "Từ khoá", value: o.keywords.length ? o.keywords.map((k) => `${k.text} (${k.volume_label})`).join("; ") : "N/A" },
      { label: "Bằng chứng", value: o.evidence.length ? o.evidence.map((e) => String(e.snapshot_id ?? JSON.stringify(e))).join(", ") : "Chưa có" },
      { label: "Nỗ lực ước tính", value: o.effort_hours === null ? "N/A" : `${o.effort_hours} giờ` },
      { label: "Quyết định", value: o.decided_by_name ? `${o.decided_by_name}: ${o.decision_reason ?? ""}` : "Chưa quyết định" }
    ]} />
  );
}
