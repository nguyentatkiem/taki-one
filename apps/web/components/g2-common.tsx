"use client";
/**
 * Component riêng nhóm G2 (vòng đời tài liệu): kiểu dữ liệu API, hiển thị nội dung tài liệu dạng văn bản thuần (tự dựng tiêu đề §, đoạn, danh sách bằng React,
 * KHÔNG dangerouslySetInnerHTML), bảng so sánh theo mục §, phạm vi ảnh hưởng, ngăn mở nguồn qua cổng kiểm quyền, form báo lỗi / đề nghị sửa,
 * khung quyết định duyệt (chỉ khi online, gửi đúng hash đang xem, mất mạng không xếp hàng; có mạng lại thì tải lại và yêu cầu quyết định mới).
 */
import * as React from "react";
import Link from "next/link";
import { AlertTriangle, ExternalLink, FileSearch, WifiOff } from "lucide-react";
import { Button, Drawer, Field, LoadingBlock, Notice, Select, StatusBadge, Textarea, cn, useToast } from "@taki/design-system";
import { APPROVAL_STATE, BUNDLE_STATE, CONTENT_STATE, READING_STATE, RUN_STATE, SOP_STATE } from "@taki/contracts";
import { HashText, MissingList, RiskConfirm, StateChip, TimeText, VersionConflict, useOfflineDraft, type MemberLite } from "@/components/common";
import { ApiError, api, useAction, useApi } from "@/lib/api";
import { useOnline } from "@/lib/realtime";

// ---------------------------------------------------------------- kiểu dữ liệu API

export interface VersionMetaT {
  id: string;
  document_id: string;
  version_no: number;
  label: string;
  revision: number;
  content_hash: string;
  content_state: string;
  processing_state: string;
  index_state: string;
  processing_note: string | null;
  author: MemberLite | null;
  change_reason: string | null;
  material_change: boolean;
  restored_from_version_id: string | null;
  submitted_at: string | null;
  approved_at: string | null;
  effective_from: string | null;
  effective_to: string | null;
  replaced_by_version_id: string | null;
  updated_at: string;
}

export interface DocSummaryT {
  id: string;
  code: string;
  title: string;
  type: string;
  classification: string;
  owner: MemberLite | null;
  deputy: MemberLite | null;
  org_unit: { id: string; name: string | null } | null;
  applies_to: string;
  language: string;
  labels: string[];
  origin: string;
  review_cycle_days: number | null;
  review_due_at: string | null;
  lifecycle: string;
  legal_hold: boolean;
  serving_blocked_reason: string | null;
  current_version_id: string | null;
  version: number;
  review_state?: string;
}

export interface SectionRefT {
  path: string;
  title: string;
  anchor_id: string | null;
}

export interface ImpactT {
  sops: { id: string; code: string; version_label: string; version_id: string; state: string; title: string; uses_version: boolean }[];
  runs: { id: string; code: string; state: string; sop_code: string; sop_version_label: string; version_id: string; uses_version: boolean }[];
  readings: { id: string; code: string; title: string; state: string; version_id: string; version_label: string; targets: number; acknowledged: number; due_at: string | null; uses_version: boolean }[];
  bundles: { bundle_id: string; code: string; bundle_state: string; version_no: number; state: string; version_id: string | null; source_label: string | null; agent_name: string | null; uses_version: boolean }[];
  download_links_active: number;
  version_id: string | null;
  version_label: string | null;
  as_of: string;
}

export interface ParagraphChangeT {
  kind: "same" | "added" | "removed" | "modified";
  a: string | null;
  b: string | null;
  added_sentences?: string[];
  removed_sentences?: string[];
}

export interface SectionChangeT {
  path: string;
  title: string;
  change: "added" | "removed" | "modified" | "unchanged";
  a_text: string | null;
  b_text: string | null;
  paragraphs: ParagraphChangeT[];
}

export interface DiffT {
  sections: SectionChangeT[];
  summary: { added: number; removed: number; modified: number; unchanged: number };
}

export interface ApprovalRowT {
  id: string;
  code: string;
  title: string;
  summary: string | null;
  object_type: string;
  object_label: string;
  link: string | null;
  document: { id: string; code: string; title: string; type: string; owner: MemberLite | null } | null;
  version: { id: string; label: string | null; content_state: string | null; current_hash: string | null } | null;
  content_hash: string;
  revision: number;
  requested_by: MemberLite | null;
  author: MemberLite | null;
  reviewers: MemberLite[];
  state: string;
  require_separate_author: boolean;
  due_at: string | null;
  created_at: string;
  decided_at: string | null;
  decided_by: MemberLite | null;
  decision_reason: string | null;
  stale: boolean;
  can_decide: boolean;
  decide_blocked_reason: string | null;
}

export interface ApprovalDetailT {
  approval: ApprovalRowT;
  content: string | null;
  content_source: "snapshot" | "version" | null;
  base: { id: string; label: string; content_hash: string } | null;
  diff: DiffT | null;
  current: { id: string; label: string; content_hash: string; content_state: string; revision: number } | null;
  newer: { id: string; code: string; state: string; content_hash: string } | null;
  decisions: { id: string; decision: string; reason: string | null; decided_by: MemberLite | null; on_behalf_of: MemberLite | null; version_hash: string; outcome: string; created_at: string }[];
  policy: { require_separate_author: boolean; require_step_up: boolean; reviewer_roles: string[] } | null;
}

export const CR_KINDS = [
  { value: "error", label: "Sai nội dung" },
  { value: "clarify", label: "Cần làm rõ phạm vi" },
  { value: "outdated", label: "Đã lỗi thời" },
  { value: "improve", label: "Đề xuất cải tiến" },
  { value: "risk", label: "Rủi ro tuân thủ hoặc bảo mật" }
];
export const CR_SEVERITIES = [
  { value: "low", label: "Thấp" },
  { value: "medium", label: "Trung bình" },
  { value: "high", label: "Cao" },
  { value: "critical", label: "Nghiêm trọng" }
];

export function stateLabel(state: string | null | undefined): string {
  return state ? CONTENT_STATE[state]?.label ?? state : "Chưa có";
}

export function vnDateTime(iso: string | null | undefined): string {
  if (!iso) return "Chưa đặt";
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Ho_Chi_Minh", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(new Date(iso));
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? "";
  return `${g("day")}/${g("month")}/${g("year")} · ${g("hour") === "24" ? "00" : g("hour")}:${g("minute")}`;
}

export function vnDate(isoOrDate: string | null | undefined): string {
  if (!isoOrDate) return "Chưa đặt";
  if (/^\d{4}-\d{2}-\d{2}$/.test(isoOrDate)) return isoOrDate.split("-").reverse().join("/");
  return vnDateTime(isoOrDate).split(" · ")[0];
}

/** Giờ Việt Nam (UTC+7, không đổi giờ mùa hè) → ISO UTC để gửi API. */
export function vnToIso(date: string, time: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) return null;
  const t = Date.parse(`${date}T${time}:00+07:00`);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

export function isoToVnParts(iso: string): { date: string; time: string } {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(new Date(iso));
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? "";
  return { date: `${g("year")}-${g("month")}-${g("day")}`, time: `${g("hour") === "24" ? "00" : g("hour")}:${g("minute")}` };
}

// ---------------------------------------------------------------- nội dung tài liệu (văn bản thuần)

const GAP = /\[\[THIẾU:\s*([^|\]]+?)\s*(?:\|[^\]]*)?\]\]/g;

function Inline({ text }: { text: string }) {
  const parts: React.ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(GAP)) {
    if (m.index! > last) parts.push(text.slice(last, m.index));
    parts.push(<span key={m.index} className="mx-0.5 rounded bg-warning-soft px-1.5 py-0.5 text-xs font-semibold text-warning">Không đọc được: {m[1]}</span>);
    last = m.index! + m[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts}</>;
}

export function sectionId(path: string): string {
  return `sec-${path.replace("§", "s").replace(/\./g, "-")}`;
}

/**
 * Hiển thị Markdown đơn giản bằng React: "# " tiêu đề tài liệu, "## §n" mục, "###" mục con, đoạn văn, danh sách "-"/"1.".
 * Nội dung là dữ liệu không đáng tin: chỉ dựng văn bản, không thực thi, không mở liên kết trong nội dung.
 */
export function DocText({ content, onSection }: { content: string; onSection?: (path: string) => React.ReactNode }) {
  const blocks: React.ReactNode[] = [];
  let para: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  let k = 0;
  const flushPara = () => {
    if (para.length) blocks.push(<p key={k++} className="whitespace-pre-line text-[15px] leading-relaxed text-text"><Inline text={para.join("\n")} /></p>);
    para = [];
  };
  const flushList = () => {
    if (list) {
      const Tag = list.ordered ? "ol" : "ul";
      blocks.push(<Tag key={k++} className={cn("space-y-1 pl-6 text-[15px] leading-relaxed", list.ordered ? "list-decimal" : "list-disc")}>{list.items.map((it, i) => <li key={i}><Inline text={it} /></li>)}</Tag>);
    }
    list = null;
  };
  for (const raw of content.split("\n")) {
    const line = raw.replace(/\s+$/, "");
    const page = /<!--\s*trang\s+(\d+)\s*-->/i.exec(line);
    if (page) {
      flushPara();
      flushList();
      blocks.push(<p key={k++} className="text-xs font-semibold uppercase tracking-wide text-muted">Trang {page[1]}</p>);
      continue;
    }
    const h = /^(#{1,3})\s+(.*)$/.exec(line);
    if (h) {
      flushPara();
      flushList();
      const level = h[1].length;
      const sec = /^(§\s*\d+(?:\.\d+)*)/.exec(h[2]);
      const path = sec ? sec[1].replace(/\s+/g, "") : null;
      if (level === 1) blocks.push(<h2 key={k++} className="text-xl font-extrabold uppercase text-navy">{h[2]}</h2>);
      else
        blocks.push(
          <div key={k++} id={path ? sectionId(path) : undefined} className="flex flex-wrap items-baseline justify-between gap-2 pt-3">
            {level === 2 ? <h3 className="text-[17px] font-bold text-navy">{h[2]}</h3> : <h4 className="text-[15px] font-bold text-navy">{h[2]}</h4>}
            {path && onSection ? onSection(path) : null}
          </div>
        );
      continue;
    }
    const li = /^\s*(?:([-*])|(\d+)[.)])\s+(.*)$/.exec(line);
    if (li) {
      flushPara();
      const ordered = Boolean(li[2]);
      if (!list || list.ordered !== ordered) {
        flushList();
        list = { ordered, items: [] };
      }
      list.items.push(li[3]);
      continue;
    }
    if (!line.trim()) {
      flushPara();
      flushList();
      continue;
    }
    flushList();
    para.push(line);
  }
  flushPara();
  flushList();
  return <div className="space-y-3 [overflow-wrap:anywhere]">{blocks}</div>;
}

/** Mục § trong văn bản nháp (cho bình luận theo mục). */
export function sectionsOfText(content: string): { path: string; title: string }[] {
  const out: { path: string; title: string }[] = [];
  for (const line of content.split("\n")) {
    const m = /^#{2,3}\s+(§\s*\d+(?:\.\d+)*)\s*(.*)$/.exec(line);
    if (m) out.push({ path: m[1].replace(/\s+/g, ""), title: `${m[1].replace(/\s+/g, "")} ${m[2]}`.trim() });
  }
  return out;
}

// ---------------------------------------------------------------- mở nguồn qua cổng kiểm quyền

interface SourceT {
  document_code: string;
  title: string;
  version_label: string;
  version_state: string;
  effective_from: string | null;
  effective_to: string | null;
  section: string;
  section_title: string | null;
  page: number | null;
  content: string;
  stale: boolean;
}

/** Ngăn "Mở nguồn": gọi GET /source/:anchor_id mỗi lần mở (kiểm lại quyền + thu hồi + phiên bản). */
export function SourceDrawer({ anchorId, onClose }: { anchorId: string | null; onClose: () => void }) {
  const st = useApi<SourceT>(anchorId ? `/source/${encodeURIComponent(anchorId)}` : null);
  return (
    <Drawer open={Boolean(anchorId)} onClose={onClose} title="Đoạn nguồn (kiểm quyền và phiên bản khi mở)">
      {st.error ? (
        <Notice tone={st.error.code === "REVOKED" ? "danger" : "warning"} title={st.error.code === "REVOKED" ? "Nguồn đã bị thu hồi" : "Không mở được nguồn"}>
          {st.error.status === 404 ? "Không có nguồn khả dụng trong phạm vi của bạn." : st.error.message} {st.error.requestId ? `Mã yêu cầu ${st.error.requestId}.` : ""}
        </Notice>
      ) : st.loading || !st.data ? (
        <LoadingBlock rows={4} />
      ) : (
        <div className="space-y-3">
          <p className="text-sm font-semibold text-navy">{st.data.document_code} · {st.data.version_label} · {st.data.section_title ?? st.data.section}{st.data.page ? ` · trang ${st.data.page}` : ""}</p>
          <StateChip map={CONTENT_STATE} value={st.data.version_state} prefix="Phiên bản" />
          {st.data.stale ? <Notice tone="warning" title="Không còn hiện hành">Đoạn này thuộc phiên bản không còn hiện hành; chỉ dùng để đối chiếu.</Notice> : null}
          {st.meta?.warnings?.length ? <ul className="text-xs text-muted">{st.meta.warnings.map((w) => <li key={w}>• {w}</li>)}</ul> : null}
          <div className="rounded-lg border border-border bg-subtle/40 p-4"><DocText content={st.data.content} /></div>
          <p className="text-xs text-muted">Hiệu lực {vnDate(st.data.effective_from)}{st.data.effective_to ? ` đến ${vnDate(st.data.effective_to)}` : ""}</p>
        </div>
      )}
    </Drawer>
  );
}

// ---------------------------------------------------------------- so sánh theo mục §

const CHANGE_LABEL: Record<string, { label: string; tone: "success" | "danger" | "warning" | "neutral" }> = {
  added: { label: "Thêm", tone: "success" },
  removed: { label: "Bỏ", tone: "danger" },
  modified: { label: "Sửa", tone: "warning" },
  unchanged: { label: "Giữ nguyên", tone: "neutral" }
};

function ParagraphDiff({ p }: { p: ParagraphChangeT }) {
  if (p.kind === "same") return <p className="text-sm text-muted">{p.a}</p>;
  if (p.kind === "added") return <p className="rounded bg-success-soft px-2 py-1 text-sm text-text"><span className="sr-only">Thêm: </span>+ {p.b}</p>;
  if (p.kind === "removed") return <p className="rounded bg-danger-soft px-2 py-1 text-sm text-text line-through"><span className="sr-only">Bỏ: </span>{p.a}</p>;
  return (
    <div className="space-y-1">
      {p.removed_sentences?.map((s) => <p key={`r${s}`} className="rounded bg-danger-soft px-2 py-1 text-sm line-through"><span className="sr-only">Bỏ câu: </span>{s}</p>)}
      {p.added_sentences?.map((s) => <p key={`a${s}`} className="rounded bg-success-soft px-2 py-1 text-sm"><span className="sr-only">Thêm câu: </span>+ {s}</p>)}
    </div>
  );
}

/** Bảng "Điểm kiểm soát | bản A | bản B": mục thêm/sửa/bỏ; mục giữ nguyên ẩn theo mặc định. */
export function DiffTable({ diff, aLabel, bLabel, showUnchanged = false }: { diff: DiffT; aLabel: string; bLabel: string; showUnchanged?: boolean }) {
  const rows = diff.sections.filter((s) => showUnchanged || s.change !== "unchanged");
  if (!rows.length) return <p className="py-6 text-center text-sm text-muted">Hai bản giống nhau ở mọi mục.</p>;
  return (
    <div>
      <div className="hidden grid-cols-[minmax(160px,1fr)_2fr_2fr] gap-4 rounded-t-lg bg-table-head px-4 py-3 text-sm font-semibold text-muted md:grid">
        <span>Điểm kiểm soát</span>
        <span>{aLabel}</span>
        <span>{bLabel}</span>
      </div>
      <ul className="divide-y divide-border">
        {rows.map((s) => (
          <li key={s.path} className="grid grid-cols-1 gap-3 px-1 py-4 md:grid-cols-[minmax(160px,1fr)_2fr_2fr] md:gap-4 md:px-4">
            <div className="space-y-1">
              <p className="font-semibold text-navy">{s.title}</p>
              <StatusBadge tone={CHANGE_LABEL[s.change].tone}>{CHANGE_LABEL[s.change].label}</StatusBadge>
            </div>
            <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
              <p className="text-xs font-semibold text-muted md:hidden">{aLabel}</p>
              {s.change === "added" ? <p className="text-sm text-muted">Chưa có</p> : s.change === "unchanged" ? <p className="line-clamp-3 text-sm text-muted">{s.a_text}</p> : s.paragraphs.filter((p) => p.kind === "removed" || p.kind === "modified").map((p, i) => <p key={i} className="text-sm text-text">{p.a}</p>)}
              {s.change === "modified" && !s.paragraphs.some((p) => p.kind === "removed" || p.kind === "modified") ? <p className="text-sm text-muted">Giữ nguyên các đoạn cũ</p> : null}
            </div>
            <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
              <p className="text-xs font-semibold text-muted md:hidden">{bLabel}</p>
              {s.change === "removed" ? <p className="text-sm text-danger">Đã bỏ mục này</p> : s.change === "unchanged" ? <p className="text-sm text-muted">Giữ nguyên</p> : s.paragraphs.filter((p) => p.kind !== "same").map((p, i) => <ParagraphDiff key={i} p={p} />)}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------- phạm vi ảnh hưởng

export function ImpactPanel({ impact, versionLabel }: { impact: ImpactT; versionLabel?: string | null }) {
  const vl = versionLabel ?? impact.version_label;
  const empty = !impact.sops.length && !impact.runs.length && !impact.readings.length && !impact.bundles.length;
  const uses = (u: boolean) => (u && vl ? <StatusBadge tone="warning">Đang dùng {vl}</StatusBadge> : null);
  return (
    <div className="space-y-5">
      <p className="text-xs text-muted">Tính đến {vnDateTime(impact.as_of)} · chỉ đọc, không tự sửa hàng loạt</p>
      {empty ? <p className="text-sm text-muted">Không có SOP, lượt chạy, đợt đọc hay gói agent nào đang dùng tài liệu này.</p> : null}
      {impact.sops.length ? (
        <section>
          <h3 className="mb-2 text-sm font-bold text-navy">Định nghĩa SOP</h3>
          <ul className="space-y-2">{impact.sops.map((s) => <li key={s.id} className="flex flex-wrap items-center gap-2 text-sm"><span className="font-semibold text-navy">{s.code} · {s.version_label}</span><StateChip map={SOP_STATE} value={s.state} />{uses(s.uses_version)}</li>)}</ul>
        </section>
      ) : null}
      {impact.runs.length ? (
        <section>
          <h3 className="mb-2 text-sm font-bold text-navy">Lượt chạy đang mở (ghim phiên bản, không tự đổi)</h3>
          <ul className="space-y-2">{impact.runs.map((r) => <li key={r.id} className="flex flex-wrap items-center gap-2 text-sm"><Link href={`/runs/${r.id}`} className="font-semibold text-primary hover:underline">{r.code}</Link><span className="text-muted">{r.sop_code} · {r.sop_version_label}</span><StateChip map={RUN_STATE} value={r.state} />{uses(r.uses_version)}</li>)}</ul>
        </section>
      ) : null}
      {impact.readings.length ? (
        <section>
          <h3 className="mb-2 text-sm font-bold text-navy">Đợt đọc bắt buộc</h3>
          <ul className="space-y-2">{impact.readings.map((r) => <li key={r.id} className="flex flex-wrap items-center gap-2 text-sm"><span className="font-semibold text-navy">{r.code}</span><span className="text-muted">{r.version_label} · đã xác nhận {r.acknowledged}/{r.targets} người</span><StateChip map={READING_STATE} value={r.state} />{uses(r.uses_version)}</li>)}</ul>
        </section>
      ) : null}
      {impact.bundles.length ? (
        <section>
          <h3 className="mb-2 text-sm font-bold text-navy">Gói tri thức cho agent</h3>
          <ul className="space-y-2">{impact.bundles.map((b) => <li key={`${b.bundle_id}-${b.version_no}-${b.version_id}`} className="flex flex-wrap items-center gap-2 text-sm"><span className="font-semibold text-navy">{b.code} · bản {b.version_no}</span><span className="text-muted">{b.agent_name ?? "Agent"} · nguồn {b.source_label ?? "Chưa rõ"}</span><StateChip map={BUNDLE_STATE} value={b.bundle_state} />{uses(b.uses_version)}</li>)}</ul>
        </section>
      ) : null}
      <p className="text-sm text-muted">Link tải qua gateway còn hạn: {impact.download_links_active}</p>
    </div>
  );
}

// ---------------------------------------------------------------- đề nghị sửa / báo lỗi

export interface ChangeRequestResultT {
  id: string;
  code: string;
  status: string;
  version_label: string;
  section_label: string | null;
  severity: string;
  owner: MemberLite | null;
  review_task_id: string;
  revoke_decision_by_owner: boolean;
  document_changed: boolean;
}

/** Form tạo yêu cầu sửa: không sửa trực tiếp tài liệu; mức cao/nghiêm trọng chuyển chủ sở hữu quyết định thu hồi. */
export function ChangeRequestForm({ documentId, versionId, sections, defaultAnchor, channel, onCreated, mobile, kindValue, onKindChange, sectionValue, onSectionChange }: { documentId: string; versionId: string | null; sections: SectionRefT[]; defaultAnchor?: string | null; channel: "web" | "mobile"; onCreated: (r: ChangeRequestResultT) => void; mobile?: boolean; kindValue?: string; onKindChange?: (v: string) => void; sectionValue?: string; onSectionChange?: (v: string) => void }) {
  const toast = useToast();
  const online = useOnline();
  const [anchorLocal, setAnchorLocal] = React.useState(defaultAnchor ?? "");
  const [kindLocal, setKindLocal] = React.useState("clarify");
  const anchor = sectionValue ?? anchorLocal;
  const setAnchor = onSectionChange ?? setAnchorLocal;
  const kind = kindValue ?? kindLocal;
  const setKind = onKindChange ?? setKindLocal;
  const [severity, setSeverity] = React.useState("medium");
  // Ghi chú báo lỗi là nháp ít nhạy cảm: giữ khi mất mạng theo chính sách "chỉ ghi chú"
  const [desc, setDesc, clearDesc] = useOfflineDraft(`cr:${documentId}:desc`);
  const [evidence, setEvidence, clearEvidence] = useOfflineDraft(`cr:${documentId}:evidence`);
  const create = useAction(async (key: string) => api.post<ChangeRequestResultT>("/change-requests", { document_id: documentId, ...(versionId ? { version_id: versionId } : {}), anchor_id: anchor || null, kind, severity, description: desc.trim(), ...(evidence.trim() ? { evidence: evidence.trim() } : {}), channel }, key), { silent: true });
  const fe = create.error?.fieldErrors ?? {};
  const submit = async () => {
    const r = await create.run();
    if (r) {
      clearDesc();
      clearEvidence();
      toast.push({ tone: "success", title: `Đã tạo ${r.data.code}`, detail: r.data.revoke_decision_by_owner ? "Chủ sở hữu được giao quyết định có thu hồi hay không" : "Đã chuyển chủ sở hữu xem xét; tài liệu hiện hành chưa bị sửa" });
      onCreated(r.data);
    }
  };
  const blocked = !online ? "Mất kết nối: ghi chú được giữ trên máy, gửi khi có mạng" : desc.trim().length < 10 ? "Mô tả tối thiểu 10 ký tự" : null;
  const big = mobile ? "min-h-11 text-base" : "";
  return (
    <div className="space-y-4">
      <Field label="Đoạn nguồn" htmlFor="cr-section" hint="Chọn đúng mục § của phiên bản đang đọc" error={fe.anchor_id}>
        <Select id="cr-section" value={anchor} onChange={(e) => setAnchor(e.target.value)} className={cn(mobile && "h-12 text-base")}>
          <option value="">Cả tài liệu (không chọn mục)</option>
          {sections.filter((s) => s.anchor_id).map((s) => <option key={s.anchor_id!} value={s.anchor_id!}>{s.title}</option>)}
        </Select>
      </Field>
      <div className={cn("grid gap-4", !mobile && "sm:grid-cols-2")}>
        <Field label="Loại vấn đề" htmlFor="cr-kind">
          <Select id="cr-kind" value={kind} onChange={(e) => setKind(e.target.value)} className={cn(mobile && "h-12 text-base")}>{CR_KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}</Select>
        </Field>
        <Field label="Mức ảnh hưởng" htmlFor="cr-severity" hint={severity === "high" || severity === "critical" ? "Chủ sở hữu sẽ quyết định có thu hồi hay không; bạn không tự thu hồi" : undefined}>
          <Select id="cr-severity" value={severity} onChange={(e) => setSeverity(e.target.value)} className={cn(mobile && "h-12 text-base")}>{CR_SEVERITIES.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}</Select>
        </Field>
      </div>
      <Field label="Mô tả đoạn sai hoặc cần cập nhật" htmlFor="cr-desc" required error={fe.description}>
        <Textarea id="cr-desc" rows={mobile ? 4 : 3} value={desc} onChange={(e) => setDesc(e.target.value)} className={big} />
      </Field>
      <Field label="Bằng chứng" htmlFor="cr-evidence" hint="Nguồn, biên bản, mã việc... Không dán dữ liệu liên hệ khách hàng" error={fe.evidence}>
        <Textarea id="cr-evidence" rows={2} value={evidence} onChange={(e) => setEvidence(e.target.value)} className={big} />
      </Field>
      {create.error && !Object.keys(fe).length ? <Notice tone="danger" title={create.error.message}>{create.error.code ? `Mã lỗi ${create.error.code}` : null}{create.error.requestId ? ` · Mã yêu cầu ${create.error.requestId}` : null}</Notice> : null}
      <Button variant="primary" size={mobile ? "lg" : "md"} className={mobile ? "w-full" : undefined} loading={create.pending} disabledReason={blocked} onClick={submit}>Tạo yêu cầu sửa</Button>
    </div>
  );
}

// ---------------------------------------------------------------- quyết định duyệt

const DECISIONS: { key: "approve" | "request_changes" | "reject"; label: string; variant: "primary" | "secondary" | "danger" }[] = [
  { key: "approve", label: "Duyệt", variant: "primary" },
  { key: "request_changes", label: "Yêu cầu sửa", variant: "secondary" },
  { key: "reject", label: "Từ chối", variant: "danger" }
];

/**
 * Khung quyết định: chỉ gửi khi online, kèm ĐÚNG hash đang xem. 409 APPROVAL_STALE → VersionConflict + tải lại bản mới.
 * Mất mạng: khoá nút (không xếp hàng). Có mạng lại: tự tải lại phiên bản và yêu cầu quyết định mới (AC37).
 */
export function DecisionPanel({ detail, onDecided, onReload, mobile }: { detail: ApprovalDetailT; onDecided: () => void; onReload: () => void; mobile?: boolean }) {
  const toast = useToast();
  const online = useOnline();
  const [pick, setPick] = React.useState<(typeof DECISIONS)[number] | null>(null);
  const [conflict, setConflict] = React.useState<ApiError | null>(null);
  const wasOffline = React.useRef(false);
  const a = detail.approval;
  React.useEffect(() => {
    if (!online) {
      wasOffline.current = true;
      setPick(null);
      return;
    }
    if (wasOffline.current) {
      wasOffline.current = false;
      setPick(null);
      onReload();
      toast.push({ tone: "warning", title: "Đã có mạng lại: đã tải lại phiên bản", detail: "Quyết định trước khi mất mạng KHÔNG được gửi. Xem lại và quyết định mới." });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [online]);
  const decide = useAction(async (key: string, decision: string, reason: string) => api.post<{ state: string; code: string }>(`/approvals/${encodeURIComponent(a.id)}/decide`, { decision, version_hash: a.content_hash, reason }, key), { silent: true });
  const confirm = async (reason: string) => {
    if (!pick) return;
    setConflict(null);
    const r = await decide.run(pick.key, reason);
    setPick(null);
    if (r) {
      toast.push({ tone: "success", title: `${r.data.code}: ${APPROVAL_STATE[r.data.state]?.label ?? r.data.state}` });
      onDecided();
    }
  };
  React.useEffect(() => {
    const e = decide.error;
    if (!e) return;
    if (e.status === 409) setConflict(e);
    else toast.push({ tone: "danger", title: e.message, detail: [e.code && `Mã ${e.code}`, e.requestId && `Yêu cầu ${e.requestId}`].filter(Boolean).join(" · ") });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [decide.error]);
  const blocked = !online ? "Mất kết nối: quyết định chỉ gửi khi online, không xếp hàng; có mạng lại sẽ tải lại bản và yêu cầu quyết định mới" : !a.can_decide ? a.decide_blocked_reason ?? "Bạn không quyết định được lượt duyệt này" : null;
  return (
    <div className="space-y-3">
      {!online ? <Notice tone="warning" title="Đang ngoại tuyến"><span className="inline-flex items-center gap-1"><WifiOff className="h-4 w-4" aria-hidden />Nút quyết định bị khoá. Không có hàng đợi tự duyệt.</span></Notice> : null}
      {conflict ? (
        <VersionConflict message={conflict.code === "APPROVAL_STALE" ? "Bản bạn đang xem không còn đúng bản cần duyệt. Quyết định CHƯA được ghi." : conflict.message} onReload={() => { setConflict(null); onReload(); }}>
          <p className="mt-1 text-xs">Mã {conflict.code}{conflict.requestId ? ` · Yêu cầu ${conflict.requestId}` : ""}. Tải lại bản mới, đọc thay đổi rồi quyết định lại.</p>
        </VersionConflict>
      ) : null}
      {a.state === "pending" && blocked && online ? <p className="text-sm text-muted">{blocked}</p> : null}
      <div className={cn("flex gap-2", mobile ? "flex-col" : "flex-wrap")}>
        {DECISIONS.map((d) => (
          <Button key={d.key} variant={d.variant} size={mobile ? "lg" : "md"} className={mobile ? "w-full" : undefined} disabledReason={a.state !== "pending" ? `Lượt duyệt đã ở trạng thái ${APPROVAL_STATE[a.state]?.label ?? a.state}` : blocked} onClick={() => setPick(d)}>
            {d.label}
          </Button>
        ))}
      </div>
      <RiskConfirm
        open={Boolean(pick)}
        onClose={() => setPick(null)}
        onConfirm={confirm}
        loading={decide.pending}
        title={pick ? `${pick.label} ${a.code}` : ""}
        tone={pick?.key === "reject" ? "danger" : "primary"}
        confirmLabel={pick?.label ?? "Xác nhận"}
        requireReason
        items={[
          { label: "Tài liệu", value: a.document ? `${a.document.code} · ${a.document.title}` : a.title },
          { label: "Phiên bản", value: a.version?.label ?? "Không áp dụng" },
          { label: "Hash đang xem", value: <HashText hash={a.content_hash} /> },
          { label: "Người soạn", value: a.author?.display_name ?? "Chưa xác định" },
          { label: "Sau khi duyệt", value: "Đã duyệt chưa đồng nghĩa có hiệu lực; cần phát hành riêng" }
        ]}
        note={<p className="text-xs text-muted">Máy chủ kiểm lại quyền, tách tác giả và hash. Bản đã đổi sau khi bạn mở sẽ bị từ chối.</p>}
      />
    </div>
  );
}

/** Tóm tắt lượt duyệt + nội dung đúng hash + so với bản hiện hành + lịch sử quyết định (dùng ở M12 và M39). */
export function ApprovalBody({ d, compact }: { d: ApprovalDetailT; compact?: boolean }) {
  const a = d.approval;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <StateChip map={APPROVAL_STATE} value={a.state} />
        {a.version ? <StateChip map={CONTENT_STATE} value={a.version.content_state} prefix="Phiên bản" /> : null}
        <HashText hash={a.content_hash} label="Hash yêu cầu" />
      </div>
      {d.newer ? (
        <Notice tone="warning" title={`Đã có yêu cầu mới hơn: ${d.newer.code}`}>
          Bản đã sửa cần được xem lại. <Link className="font-semibold text-primary hover:underline" href={compact ? `/m/approve/${d.newer.id}` : `/approvals?open=${d.newer.id}`}>Mở {d.newer.code}</Link>
        </Notice>
      ) : null}
      {d.diff && d.base ? (
        <section>
          <h3 className="mb-2 text-sm font-bold text-navy">Thay đổi so với bản hiện hành {d.base.label}</h3>
          <p className="mb-2 text-xs text-muted">Thêm {d.diff.summary.added} · Sửa {d.diff.summary.modified} · Bỏ {d.diff.summary.removed} mục</p>
          <DiffTable diff={d.diff} aLabel={`${d.base.label} hiện hành`} bLabel={`${a.version?.label ?? "Bản"} đề xuất`} />
        </section>
      ) : null}
      {d.content !== null ? (
        <details className="rounded-lg border border-border p-4" open={!d.diff}>
          <summary className="cursor-pointer text-sm font-semibold text-navy">Toàn văn bản gửi duyệt ({d.content_source === "snapshot" ? "ảnh chụp bất biến theo hash" : "nội dung phiên bản"})</summary>
          <div className="mt-3"><DocText content={d.content} /></div>
        </details>
      ) : a.object_type === "document_version" ? <Notice tone="warning">Không còn nội dung đúng hash của yêu cầu này.</Notice> : null}
      {d.decisions.length ? (
        <section>
          <h3 className="mb-2 text-sm font-bold text-navy">Lịch sử quyết định</h3>
          <ul className="space-y-2 text-sm">
            {d.decisions.map((x) => (
              <li key={x.id} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="text-muted"><TimeText iso={x.created_at} /></span>
                <span className="font-semibold text-navy">{x.decided_by?.display_name ?? "Hệ thống"}</span>
                <span>{DECISION_LABEL[x.decision] ?? x.decision}</span>
                {x.outcome !== "applied" ? <StatusBadge tone="danger">{x.outcome === "rejected_stale" ? "Từ chối: hash cũ" : "Từ chối theo chính sách"}</StatusBadge> : null}
                {x.reason ? <span className="text-muted">· {x.reason}</span> : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

const DECISION_LABEL: Record<string, string> = { approve: "Duyệt", reject: "Từ chối", request_changes: "Yêu cầu sửa", stale: "Hết hiệu lực do nội dung đổi", withdrawn: "Rút gửi duyệt", denied: "Bị chặn" };

export function MissingMeta({ items }: { items: { key: string; label: string }[] }) {
  return <MissingList items={items} title="Thiếu metadata tối thiểu để gửi duyệt" />;
}

export function OfflineNote() {
  const online = useOnline();
  if (online) return null;
  return (
    <Notice tone="warning" title="Đang ngoại tuyến">
      <span className="inline-flex items-center gap-1"><AlertTriangle className="h-4 w-4" aria-hidden />Thay đổi chưa được gửi. Duyệt, phát hành, thu hồi không được xếp hàng tự chạy lại.</span>
    </Notice>
  );
}

export function OpenSourceButton({ anchorId, onOpen }: { anchorId: string | null; onOpen: (id: string) => void }) {
  if (!anchorId) return null;
  return (
    <Button size="sm" variant="ghost" icon={<FileSearch className="h-4 w-4" />} onClick={() => onOpen(anchorId)} aria-label="Mở nguồn của mục này">
      Mở nguồn
    </Button>
  );
}

export function ExtLink({ href, children }: { href: string; children: React.ReactNode }) {
  return <Link href={href} className="inline-flex items-center gap-1 font-semibold text-primary hover:underline">{children}<ExternalLink className="h-3.5 w-3.5" aria-hidden /></Link>;
}
