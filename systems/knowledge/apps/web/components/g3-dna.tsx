"use client";
/**
 * Component riêng của nhóm G3 (DNA doanh nghiệp): kiểu dữ liệu API, biểu tượng trụ cột, nhãn trạng thái, nguồn (che khi ngoài quyền,
 * mở qua cổng GET /source/:anchor_id), bộ chọn đoạn nguồn, xem trước ảnh hưởng (chỉ đọc), thẻ mâu thuẫn + hộp giải quyết
 * (căn cứ phạm vi/thẩm quyền/hiệu lực/quyết định chủ sở hữu, không có lựa chọn "mới hơn").
 * Nội dung tuyên bố/nguồn là dữ liệu: hiển thị văn bản thuần.
 */
import * as React from "react";
import Link from "next/link";
import { Ban, Calendar, ChartColumn, Columns3, ExternalLink, FileText, GitCompareArrows, Mail, SquareCheck, User, UserRound } from "lucide-react";
import { Button, Card, Drawer, Field, LoadingBlock, Modal, Notice, Select, StatusBadge, Textarea, useToast, cn } from "@taki/design-system";
import type { Tone } from "@taki/contracts";
import { api, useAction, useApi, type ApiError } from "@/lib/api";
import { useSession } from "@/lib/session";
import { EmptyHint, MissingList, PersonLabel, StatusPill, TimeText, useStepUp, type MemberLite } from "./common";

// ---------------------------------------------------------------- kiểu dữ liệu API

export interface Labelled { key: string; label: string; tone: Tone }

export type SourceView =
  | { visible: true; document_id: string; document_code: string; document_title: string; version_id: string | null; version_label: string | null; version_state: string | null; version_effective_from: string | null; version_effective_to: string | null; anchor_id: string | null; section: string | null; label: string; stale: boolean }
  | { visible: false; label: string };

export interface StatementView {
  id: string;
  code: string;
  pillar: string;
  pillar_name: string | null;
  question_id: string | null;
  question: string | null;
  field_key: string | null;
  field_label: string | null;
  layer_id: string | null;
  layer_name: string | null;
  claim: string;
  scope_label: string;
  classification: string;
  status: Labelled;
  origin: string;
  origin_label: string;
  source: SourceView | null;
  evidence: string | null;
  evidence_masked: boolean;
  has_source_or_evidence: boolean;
  owner: MemberLite | null;
  verified_by: MemberLite | null;
  verified_at: string | null;
  review_due_at: string | null;
  review_overdue: boolean;
  created_by: MemberLite | null;
  created_at: string | null;
  version: number;
  supersedes: { id: string; code: string } | null;
  flags: string[];
}

export interface PillarView {
  key: string;
  ordinal: number;
  code: string;
  name: string;
  subtitle: string;
  owner: MemberLite | null;
  completeness: { numerator: number; denominator: number; ratio: number | null; label: string; as_of: string };
  counts: { verified: number; pending: number; conflict: number };
  evidence?: { sourced: number; verified: number; label: string };
  state: Labelled;
}

export interface ConflictView {
  id: string;
  code: string;
  topic: string;
  scope_label: string;
  status: Labelled;
  owner: MemberLite | null;
  sources: { kind: string; visible: boolean; statement_id: string | null; statement_code: string | null; claim: string | null; status: Labelled | null; document_id: string | null; anchor_id: string | null; label: string }[];
  statements: { id: string; code: string; claim: string; status: Labelled; scope_label: string }[];
  resolution: string | null;
  resolution_basis: { key: string; label: string } | null;
  resolved_by: MemberLite | null;
  resolved_at: string | null;
  created_at: string | null;
  version: number;
  can_resolve: { allowed: boolean; reason: string | null };
  rule: string;
}

export interface AnswerView {
  id: string;
  question_id: string;
  answer: string;
  evidence: string | null;
  evidence_masked: boolean;
  source: SourceView | null;
  answered_by: MemberLite | null;
  verifier: MemberLite | null;
  status: Labelled;
  statement: { id: string; code: string; status: Labelled } | null;
  created_at: string | null;
  updated_at: string | null;
  version: number;
  can_edit: boolean;
  can_normalize: boolean;
}

export interface SourceDoc { document_id: string; code: string; title: string; version_label: string | null; anchors: { id: string; section: string; title: string | null; label: string }[] }

// ---------------------------------------------------------------- hiển thị

const PILLAR_ICON: Record<string, React.ComponentType<{ className?: string }>> = {
  orientation: SquareCheck,
  customer: User,
  value: UserRound,
  brand: Columns3,
  business_model: Calendar,
  organization: Mail,
  operations: FileText,
  governance: ChartColumn
};

export function PillarIcon({ pillar, className }: { pillar: string; className?: string }) {
  const I = PILLAR_ICON[pillar] ?? FileText;
  return <I className={cn("h-7 w-7 text-primary", className)} aria-hidden />;
}

export function LabelChip({ v, prefix }: { v: Labelled | null | undefined; prefix?: string }) {
  if (!v) return null;
  return <StatusPill label={prefix ? `${prefix}: ${v.label}` : v.label} tone={v.tone} />;
}

/** Nguồn: đọc được → nhãn "KB-001 §6 · v1" bấm mở qua cổng kiểm quyền; ngoài quyền → nhãn che, không bấm được. */
export function SourceLine({ source, onOpen, empty = "Chưa có nguồn" }: { source: SourceView | null | undefined; onOpen?: (anchorId: string) => void; empty?: string }) {
  if (!source) return <span className="text-muted">{empty}</span>;
  if (!source.visible) return <span className="inline-flex items-center gap-1 rounded-md border border-border bg-subtle px-2 py-0.5 text-xs font-semibold text-muted" title="Bạn không có quyền đọc tài liệu nguồn nên tên nguồn được che"><Ban className="h-3 w-3" aria-hidden />{source.label}</span>;
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {source.anchor_id && onOpen ? (
        <button type="button" onClick={() => onOpen(source.anchor_id!)} className="inline-flex items-center gap-1 rounded-md bg-primary-soft px-2 py-0.5 text-xs font-semibold text-primary hover:underline" aria-label={`Mở nguồn ${source.label}`}>
          {source.label}
          <ExternalLink className="h-3 w-3" aria-hidden />
        </button>
      ) : (
        <span className="inline-flex items-center rounded-md bg-primary-soft px-2 py-0.5 text-xs font-semibold text-primary">{source.label}</span>
      )}
      {source.stale ? <StatusBadge tone="warning">Bản không còn hiện hành</StatusBadge> : null}
    </span>
  );
}

interface SourceData { document_code: string; title: string; version_label: string; version_state: string; section: string; section_title: string | null; content: string; stale: boolean; effective_from: string | null }

/** Mở đoạn nguồn qua GET /source/:anchor_id (kiểm quyền + thu hồi mỗi lần mở). Nội dung hiển thị văn bản thuần. */
export function SourceDrawer({ anchorId, onClose }: { anchorId: string | null; onClose: () => void }) {
  const s = useApi<SourceData>(anchorId ? `/source/${encodeURIComponent(anchorId)}` : null);
  return (
    <Drawer open={Boolean(anchorId)} onClose={onClose} title="Nguồn qua cổng kiểm quyền">
      {s.loading ? <LoadingBlock rows={5} /> : s.error ? (
        <Notice tone={s.error.code === "REVOKED" ? "warning" : "danger"} title={s.error.status === 404 ? "Không có nguồn khả dụng trong phạm vi của bạn" : s.error.message}>
          {s.error.requestId ? `Mã yêu cầu ${s.error.requestId}` : null}
        </Notice>
      ) : s.data ? (
        <div className="space-y-3">
          <p className="text-sm font-semibold text-navy">{s.data.document_code} · {s.data.title}</p>
          <p className="text-xs text-muted">{s.data.section_title ?? s.data.section} · phiên bản {s.data.version_label}{s.data.effective_from ? <> · hiệu lực từ <TimeText iso={s.data.effective_from} /></> : null}</p>
          {s.data.stale ? <Notice tone="warning" title="Phiên bản không còn hiện hành">Chỉ dùng để đối chiếu, không dùng làm căn cứ mới.</Notice> : null}
          <div className="whitespace-pre-wrap rounded-lg border border-border bg-subtle p-4 text-sm leading-relaxed text-text">{s.data.content}</div>
        </div>
      ) : null}
    </Drawer>
  );
}

/** Chọn đoạn nguồn (chỉ tài liệu bạn đọc được, bản hiện hành, chưa thu hồi). */
export function AnchorPicker({ value, onChange, id }: { value: string; onChange: (anchorId: string) => void; id?: string }) {
  const s = useApi<SourceDoc[]>("/dna/sources");
  if (s.loading) return <div className="h-10 animate-pulse rounded-md bg-subtle" aria-label="Đang tải nguồn" />;
  if (s.error) return <p className="text-sm text-danger">Không tải được danh sách nguồn ({s.error.code})</p>;
  return (
    <Select id={id} value={value} onChange={(e) => onChange(e.target.value)} aria-label="Đoạn nguồn">
      <option value="">Chưa chọn nguồn</option>
      {(s.data ?? []).map((d) => (
        <optgroup key={d.document_id} label={`${d.code} · ${d.title}`}>
          {d.anchors.map((a) => <option key={a.id} value={a.id}>{a.label}{a.title ? ` · ${a.title.replace(/^§\S+\s*/, "")}` : ""}</option>)}
        </optgroup>
      ))}
    </Select>
  );
}

interface ImpactData { groups: { key: string; label: string; items: { kind: string; id: string; code: string; title: string; state_label: string; reasons: string[]; link: string | null }[] }[]; total: number; note: string }

/** Xem trước ảnh hưởng tới SOP, mẫu nội dung, gói agent, bổ sung tầng dưới. Chỉ đọc, không sửa hàng loạt. */
export function ImpactPanel({ statementId, compact }: { statementId: string; compact?: boolean }) {
  const s = useApi<ImpactData>(`/dna/impact?statement=${encodeURIComponent(statementId)}`);
  if (s.loading) return <LoadingBlock rows={4} />;
  if (s.error) return <Notice tone="danger" title="Không tải được phần phụ thuộc">{s.error.message}</Notice>;
  const d = s.data!;
  return (
    <div className="space-y-4">
      {d.groups.map((g) => (
        <section key={g.key} aria-label={g.label}>
          <h3 className="mb-1.5 text-sm font-bold text-navy">{g.label} <span className="font-normal text-muted">· {g.items.length}</span></h3>
          {g.items.length ? (
            <ul className="divide-y divide-border">
              {g.items.slice(0, compact ? 4 : 50).map((i) => (
                <li key={i.id} className="flex items-start gap-2.5 py-2.5">
                  <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-primary" aria-hidden />
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-navy">{i.link ? <Link href={i.link} className="hover:text-primary">{i.code}</Link> : i.code} <span className="font-normal text-muted">· {i.state_label}</span></p>
                    <p className="text-[13px] text-text [overflow-wrap:anywhere]">{i.title}</p>
                    <p className="text-xs text-muted">{i.reasons.join(" · ")}</p>
                  </div>
                </li>
              ))}
            </ul>
          ) : <p className="text-[13px] text-muted">Không có đối tượng phụ thuộc trong phạm vi bạn được xem</p>}
        </section>
      ))}
      <Notice tone="info" title="Nếu cập nhật">{d.note}</Notice>
    </div>
  );
}

// ---------------------------------------------------------------- mâu thuẫn

const BASIS: { key: string; label: string; hint: string }[] = [
  { key: "scope", label: "Phạm vi áp dụng", hint: "Hai nguồn áp cho phạm vi khác nhau" },
  { key: "authority", label: "Thẩm quyền ban hành", hint: "Nguồn của người/bộ phận có thẩm quyền cao hơn" },
  { key: "effective_period", label: "Thời gian hiệu lực", hint: "Một nguồn đã hết hoặc chưa tới hiệu lực" },
  { key: "owner_decision", label: "Quyết định của chủ sở hữu", hint: "Chủ sở hữu quyết định có lý do ghi rõ" }
];

/** Thẻ mâu thuẫn: nguồn hai bên (che nếu ngoài quyền), chủ sở hữu, nút giải quyết (chỉ chủ sở hữu hoặc người quản lý DNA). */
export function ConflictCard({ conflict, onChanged, highlight }: { conflict: ConflictView; onChanged: () => void; highlight?: boolean }) {
  const [open, setOpen] = React.useState(false);
  const [src, setSrc] = React.useState<string | null>(null);
  return (
    <article id={`conflict-${conflict.id}`} className={cn("rounded-lg border bg-surface p-4", highlight ? "border-primary ring-2 ring-primary/30" : "border-border")}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs font-bold uppercase tracking-wide text-muted">{conflict.code} · {conflict.scope_label}</p>
          <h3 className="text-[15px] font-bold text-navy [overflow-wrap:anywhere]">{conflict.topic}</h3>
        </div>
        <LabelChip v={conflict.status} />
      </div>
      <ul className="mt-3 space-y-2">
        {conflict.sources.map((s, i) => (
          <li key={i} className="rounded-md border border-border bg-subtle px-3 py-2 text-sm">
            {s.kind === "statement" && s.visible ? (
              <>
                <p className="flex flex-wrap items-center gap-2"><Link href={`/dna/statements/${s.statement_id}`} className="font-semibold text-primary hover:underline">{s.statement_code}</Link><LabelChip v={s.status} /></p>
                <p className="mt-0.5 text-text [overflow-wrap:anywhere]">{s.claim}</p>
                <p className="mt-0.5 text-xs text-muted">{s.anchor_id ? <button type="button" className="text-primary hover:underline" onClick={() => setSrc(s.anchor_id)}>{s.label}</button> : s.label}</p>
              </>
            ) : s.visible && s.anchor_id ? (
              <button type="button" className="font-semibold text-primary hover:underline" onClick={() => setSrc(s.anchor_id)} aria-label={`Mở nguồn ${s.label}`}>{s.label}</button>
            ) : (
              <span className="text-muted">{s.label}</span>
            )}
          </li>
        ))}
      </ul>
      {conflict.statements.length && conflict.sources.every((s) => s.kind !== "statement") ? (
        <p className="mt-2 text-xs text-muted">Tuyên bố DNA liên quan: {conflict.statements.map((s, i) => <React.Fragment key={s.id}>{i ? ", " : ""}<Link className="font-semibold text-primary hover:underline" href={`/dna/statements/${s.id}`}>{s.code}</Link> ({s.status.label})</React.Fragment>)}</p>
      ) : null}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-2 text-xs text-muted">Chủ sở hữu: <PersonLabel member={conflict.owner} size={24} /></span>
        {conflict.status.key === "open" ? (
          <Button size="sm" variant="primary" icon={<GitCompareArrows className="h-4 w-4" />} disabledReason={conflict.can_resolve.allowed ? null : conflict.can_resolve.reason} onClick={() => setOpen(true)}>Giải quyết mâu thuẫn</Button>
        ) : (
          <p className="text-xs text-muted">{conflict.resolution_basis ? `Căn cứ: ${conflict.resolution_basis.label} · ` : ""}{conflict.resolution}</p>
        )}
      </div>
      <p className="mt-2 text-xs text-muted">{conflict.rule}</p>
      <ResolveDialog conflict={conflict} open={open} onClose={() => setOpen(false)} onDone={() => { setOpen(false); onChanged(); }} />
      <SourceDrawer anchorId={src} onClose={() => setSrc(null)} />
    </article>
  );
}

function ResolveDialog({ conflict, open, onClose, onDone }: { conflict: ConflictView; open: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const { can } = useSession();
  const { ensure, dialog } = useStepUp();
  const [outcome, setOutcome] = React.useState<"keep" | "dismiss">("keep");
  const [keep, setKeep] = React.useState<string[]>([]);
  const [keepAnchors, setKeepAnchors] = React.useState<string[]>([]);
  const [basis, setBasis] = React.useState("authority");
  const [reason, setReason] = React.useState("");
  const [err, setErr] = React.useState<ApiError | null>(null);
  React.useEffect(() => {
    if (open) { setOutcome("keep"); setKeep([]); setKeepAnchors([]); setBasis("authority"); setReason(""); setErr(null); }
  }, [open]);
  const docSources = conflict.sources.filter((s) => s.kind === "document" && s.visible && s.anchor_id);
  const act = useAction(async (key: string) => api.post(`/conflicts/${conflict.id}/resolve`, { outcome, keep_statement_ids: outcome === "keep" ? keep : undefined, keep_anchor_ids: outcome === "keep" && keepAnchors.length ? keepAnchors : undefined, basis, resolution: reason.trim(), expected_version: conflict.version }, key), { silent: true });
  const needsVerify = outcome === "keep" ? keep.length > 0 && can("dna.verify") : can("dna.verify");
  const submit = () => {
    const go = async () => {
      setErr(null);
      const r = await act.run();
      if (r) { toast.push({ tone: "success", title: `Đã xử lý ${conflict.code}` }); onDone(); }
    };
    if (needsVerify) ensure(() => void go()); else void go();
  };
  React.useEffect(() => { if (act.error) setErr(act.error); }, [act.error]);
  const blocked = reason.trim().length < 10 ? "Ghi lý do tối thiểu 10 ký tự" : outcome === "keep" && !keep.length && !keepAnchors.length ? "Chọn bên được giữ" : outcome === "keep" && conflict.statements.length > 0 && !keep.length ? "Chọn tuyên bố DNA được giữ" : null;
  return (
    <Modal open={open} onClose={onClose} title={`Giải quyết ${conflict.code}`} size="md" footer={
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>Huỷ</Button>
        <Button variant="primary" loading={act.pending} disabledReason={blocked} onClick={submit}>Ghi quyết định</Button>
      </div>
    }>
      <div className="space-y-4">
        <Notice tone="info">So phạm vi, thẩm quyền và hiệu lực. Không chọn nguồn chỉ vì mới hơn; mọi quyết định ghi lý do và nhật ký.</Notice>
        <fieldset>
          <legend className="mb-1 text-sm font-semibold text-navy">Kết quả</legend>
          <div className="flex flex-wrap gap-4 text-sm">
            <label className="flex items-center gap-2"><input type="radio" name={`o-${conflict.id}`} checked={outcome === "keep"} onChange={() => setOutcome("keep")} />Giữ một bên</label>
            <label className="flex items-center gap-2"><input type="radio" name={`o-${conflict.id}`} checked={outcome === "dismiss"} onChange={() => setOutcome("dismiss")} />Không phải mâu thuẫn</label>
          </div>
        </fieldset>
        {outcome === "keep" ? (
          <fieldset>
            <legend className="mb-1 text-sm font-semibold text-navy">Bên được giữ</legend>
            <ul className="space-y-2">
              {conflict.statements.map((s) => (
                <li key={s.id}><label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={keep.includes(s.id)} onChange={(e) => setKeep((k) => e.target.checked ? [...k, s.id] : k.filter((x) => x !== s.id))} /><span><b className="text-navy">{s.code}</b> · {s.claim}</span></label></li>
              ))}
              {!conflict.statements.length ? docSources.map((s) => (
                <li key={s.anchor_id!}><label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={keepAnchors.includes(s.anchor_id!)} onChange={(e) => setKeepAnchors((k) => e.target.checked ? [...k, s.anchor_id!] : k.filter((x) => x !== s.anchor_id))} /><span>{s.label}</span></label></li>
              )) : null}
            </ul>
            <p className="mt-1 text-xs text-muted">Tuyên bố không được giữ chuyển Bị từ chối. Tuyên bố được giữ trở lại Hiện hành nếu bạn có quyền xác nhận và tuyên bố có nguồn; nếu không, về Chờ xác minh.</p>
          </fieldset>
        ) : null}
        <Field label="Căn cứ" htmlFor={`basis-${conflict.id}`} hint={BASIS.find((b) => b.key === basis)?.hint}>
          <Select id={`basis-${conflict.id}`} value={basis} onChange={(e) => setBasis(e.target.value)}>
            {BASIS.map((b) => <option key={b.key} value={b.key}>{b.label}</option>)}
          </Select>
        </Field>
        <Field label="Lý do" htmlFor={`reason-${conflict.id}`} required>
          <Textarea id={`reason-${conflict.id}`} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        {err ? <MissingList title={err.message} items={err.fieldErrors ? Object.entries(err.fieldErrors).map(([k, v]) => ({ key: k, label: String(v) })) : [{ label: `Mã ${err.code}${err.requestId ? ` · yêu cầu ${err.requestId}` : ""}` }]} /> : null}
      </div>
      {dialog}
    </Modal>
  );
}

export function ConflictList({ items, onChanged, highlightId, empty }: { items: ConflictView[]; onChanged: () => void; highlightId?: string | null; empty?: string }) {
  if (!items.length) return <EmptyHint title={empty ?? "Không có mâu thuẫn đang mở trong phạm vi của bạn"} />;
  return <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">{items.map((c) => <ConflictCard key={c.id} conflict={c} onChanged={onChanged} highlight={highlightId === c.id} />)}</div>;
}

export function DnaRule({ children }: { children: React.ReactNode }) {
  return <Card className="bg-primary-soft" bodyClassName="p-4"><p className="text-sm text-navy">{children}</p></Card>;
}
