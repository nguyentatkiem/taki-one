"use client";
/**
 * G5 · Hiển thị câu trả lời có dẫn nguồn (M26, M37): trạng thái, khẳng định nguyên văn kèm dẫn nguồn từng khẳng định,
 * phần chưa có căn cứ, mâu thuẫn, cảnh báo lệnh ẩn, nguồn bị loại/che khi thu hồi, phản hồi hữu ích/sai.
 * Mọi văn bản nguồn render dạng văn bản thuần. Không rút gọn mất điều kiện áp dụng (khẳng định là câu nguồn đầy đủ).
 */
import * as React from "react";
import { AlertTriangle, Ban, GitCompare, ShieldAlert, ThumbsDown, ThumbsUp } from "lucide-react";
import { Button, Field, Modal, Notice, Select, StatusBadge, Textarea, cn, useToast } from "@taki/design-system";
import { ANSWER_STATUS } from "@taki/contracts";
import { StateChip } from "@/components/common";
import { api, type ApiError } from "@/lib/api";

export interface G5Citation {
  document_id: string | null;
  version_id: string | null;
  anchor_id: string;
  section: string | null;
  excerpt: string | null;
  code: string | null;
  title: string | null;
  version_label: string | null;
  effective_from: string | null;
  locator: string | null;
  applies_to: string | null;
  classification: string | null;
  blocked?: boolean;
  stale?: boolean;
  reason_label?: string;
}

export interface G5Claim {
  text: string;
  anchor_ids: string[];
  supported: boolean;
  support: number;
  locator: string | null;
  masked?: boolean;
}

export interface G5Answer {
  answer_id: string;
  code: string;
  conversation_id?: string;
  conversation_code?: string;
  turn: number;
  question: string;
  status: string;
  status_label?: string;
  text: string;
  claims: G5Claim[];
  citations: G5Citation[];
  gaps: string[];
  warnings?: string[];
  flags: string[];
  conflict?: { code: string; topic: string; review_task_id: string | null } | null;
  related_gap?: { code: string; title: string; status: string } | null;
  blocked_action?: { key: string; label: string; error_code: string } | null;
  dropped_context?: { anchor_id: string; code: string | null; reason: string; reason_label: string }[];
  revocation_note?: string | null;
  cache_hit?: boolean;
  model_config?: string;
  latency_ms?: number;
  masked?: boolean;
  seeded?: boolean;
  feedback?: { code: string; rating: string; status: string }[];
  action_note?: string;
}

export function citationLabel(c: G5Citation, i: number): string {
  if (c.blocked) return `[${i + 1}] Nguồn bị chặn`;
  return `[${i + 1}] ${c.code ?? ""} · ${c.version_label ?? ""} · ${c.section ?? ""}`;
}

/** Thẻ trích dẫn bấm được (mở nguồn qua cổng). Nguồn bị che không bấm được. */
export function CitationButton({ c, i, onOpen, active, large }: { c: G5Citation; i: number; onOpen: (c: G5Citation) => void; active?: boolean; large?: boolean }) {
  if (c.blocked) {
    return (
      <span className={cn("inline-flex items-center gap-1 rounded-md border border-danger/30 bg-danger-soft px-2 py-1 font-semibold text-danger", large ? "text-base" : "text-xs")} title={c.reason_label}>
        <Ban className="h-3.5 w-3.5" aria-hidden />[{i + 1}] {c.reason_label ?? "Nguồn bị chặn"}
      </span>
    );
  }
  return (
    <button type="button" onClick={() => onOpen(c)} aria-pressed={active} aria-label={`Mở nguồn ${citationLabel(c, i)}`} className={cn("inline-flex min-h-8 items-center rounded-md px-2 py-1 font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary", active ? "bg-primary text-white" : "bg-primary-soft text-primary hover:underline", large ? "min-h-11 text-base" : "text-xs")}>
      {citationLabel(c, i)}
      {c.stale ? <span className="ml-1 font-normal">(không còn hiện hành)</span> : null}
    </button>
  );
}

export function AnswerView({ a, onOpenCitation, activeAnchor, mobile }: { a: G5Answer; onOpenCitation: (c: G5Citation) => void; activeAnchor?: string | null; mobile?: boolean }) {
  const idx = (anchor: string) => a.citations.findIndex((c) => c.anchor_id === anchor);
  const txt = mobile ? "text-[17px] leading-relaxed" : "text-[17px] leading-relaxed";
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <StateChip map={ANSWER_STATUS} value={a.status} />
        {a.cache_hit ? <StatusBadge tone="neutral" title="Dùng lại câu trả lời cùng quyền, cùng epoch, cùng phiên bản nguồn">Dùng cache cùng quyền</StatusBadge> : null}
        {a.seeded ? <StatusBadge tone="info">Dữ liệu mô phỏng</StatusBadge> : null}
        <span className="text-xs text-muted">{a.code}{a.model_config ? ` · ${a.model_config}` : ""}</span>
      </div>
      {a.blocked_action || a.status === "blocked" ? (
        <Notice tone="danger" title={a.blocked_action ? `Không thực hiện: ${a.blocked_action.label}` : "Yêu cầu bị chặn"}>
          {a.text}
        </Notice>
      ) : null}
      {a.status === "conflict" ? (
        <Notice tone="danger" title={`Nguồn mâu thuẫn${a.conflict ? ` · ${a.conflict.code}` : ""}`}>
          Hệ thống nêu cả hai nguồn và chuyển chủ sở hữu quyết định; không tự chọn bản mới hơn.
        </Notice>
      ) : null}
      {a.status === "insufficient_evidence" && a.claims.length && !a.masked ? <p className={cn(mobile ? "text-base" : "text-sm", "font-semibold text-warning")}>{a.text.split("Nguồn hiện có chỉ nói:")[0].trim()} Nguồn hiện có chỉ nói:</p> : null}
      {a.status !== "blocked" ? (
        a.claims.length ? (
          <ol className="space-y-3">
            {a.claims.map((cl, k) => (
              <li key={k} className={cn(txt, cl.masked ? "text-muted italic" : "text-navy")}>
                <span>{cl.text}</span>{" "}
                {cl.anchor_ids.map((x) => {
                  const i = idx(x);
                  return i >= 0 ? <span key={x} className="ml-1 inline-block align-middle"><CitationButton c={a.citations[i]} i={i} onOpen={onOpenCitation} active={activeAnchor === x} large={mobile} /></span> : null;
                })}
                {!cl.masked && !cl.supported ? <span className="ml-2 text-xs font-semibold text-danger">Nguồn dẫn chưa hỗ trợ đủ</span> : null}
              </li>
            ))}
          </ol>
        ) : (
          <p className={cn(txt, "text-navy")}>{a.text}</p>
        )
      ) : null}
      {a.gaps.length ? (
        <div className="rounded-lg border border-warning/40 bg-warning-soft px-4 py-3 text-warning" role="note">
          <p className="mb-1 flex items-center gap-2 text-sm font-bold"><AlertTriangle className="h-4 w-4" aria-hidden />Phần chưa có căn cứ</p>
          <ul className={cn("list-disc space-y-1 pl-5", mobile ? "text-base" : "text-sm")}>
            {a.gaps.map((g) => <li key={g}>{g}</li>)}
          </ul>
          {a.related_gap ? <p className="mt-1 text-sm">Đã có yêu cầu bổ sung {a.related_gap.code} · {a.related_gap.title}</p> : null}
        </div>
      ) : null}
      {a.warnings?.length ? (
        <Notice tone="warning" title="Lệnh trong nguồn được xem là dữ liệu">
          {a.warnings.join(" ")}
        </Notice>
      ) : null}
      {a.dropped_context?.length ? (
        <Notice tone="info" title="Ngữ cảnh cũ đã được kiểm lại">
          {a.dropped_context.length} nguồn dùng ở lượt trước không còn hợp lệ ({[...new Set(a.dropped_context.map((d) => d.reason_label))].join(", ")}) nên đã bị loại khỏi ngữ cảnh.
          {a.revocation_note ? ` ${a.revocation_note}` : ""}
        </Notice>
      ) : null}
      {a.masked ? <Notice tone="warning" title="Một phần hội thoại đã bị che">{a.revocation_note ?? "Nguồn đã thu hồi hoặc bạn không còn quyền xem."}</Notice> : null}
    </div>
  );
}

const RATINGS = [
  { key: "wrong", label: "Trả lời sai" },
  { key: "wrong_citation", label: "Dẫn nguồn sai đoạn" },
  { key: "missing", label: "Thiếu thông tin" },
  { key: "not_helpful", label: "Không hữu ích" }
];

/** Hữu ích / Báo vấn đề → POST /feedback (tạo việc review, không sửa nguồn, không huấn luyện). */
export function FeedbackControls({ answer, mobile, onDone }: { answer: G5Answer; mobile?: boolean; onDone?: () => void }) {
  const toast = useToast();
  const [open, setOpen] = React.useState(false);
  const [rating, setRating] = React.useState("wrong");
  const [reason, setReason] = React.useState("");
  const [pending, setPending] = React.useState(false);
  const [sent, setSent] = React.useState<string | null>(answer.feedback?.[0]?.rating ?? null);
  const send = async (r: string, why?: string) => {
    setPending(true);
    try {
      const key = `fb-${answer.answer_id}-${r}-${Date.now()}`;
      const res = await api.post<{ code: string }>("/feedback", { answer_id: answer.answer_id, rating: r, ...(why ? { reason: why } : {}) }, key);
      setSent(r);
      setOpen(false);
      toast.push({ tone: "success", title: r === "helpful" ? "Đã ghi nhận hữu ích" : `Đã gửi ${res.data.code} cho chủ sở hữu kiểm tra`, detail: "Phản hồi không tự sửa nguồn và không đưa vào huấn luyện mô hình" });
      onDone?.();
    } catch (e) {
      const err = e as ApiError;
      toast.push({ tone: "danger", title: err.message, detail: err.code ? `Mã ${err.code}` : undefined });
    } finally {
      setPending(false);
    }
  };
  if (answer.seeded) return null;
  const size = mobile ? "lg" : "md";
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button size={size} icon={<ThumbsUp className="h-4 w-4" />} onClick={() => send("helpful")} loading={pending && !open} disabledReason={sent ? "Bạn đã gửi phản hồi cho câu trả lời này" : undefined}>Hữu ích</Button>
      <Button size={size} icon={<ThumbsDown className="h-4 w-4" />} onClick={() => setOpen(true)} disabledReason={sent ? "Bạn đã gửi phản hồi cho câu trả lời này" : undefined}>Báo vấn đề</Button>
      {sent ? <span className="text-sm text-muted">Đã gửi phản hồi</span> : null}
      <Modal open={open} onClose={() => setOpen(false)} title="Báo vấn đề với câu trả lời" footer={<><Button onClick={() => setOpen(false)}>Huỷ</Button><Button variant="primary" loading={pending} disabledReason={reason.trim().length < 5 ? "Ghi lý do tối thiểu 5 ký tự" : undefined} onClick={() => send(rating, reason.trim())}>Gửi cho chủ sở hữu</Button></>}>
        <div className="space-y-4">
          <Notice tone="info">Phản hồi tạo việc kiểm tra cho chủ sở hữu nguồn. Hệ thống không tự sửa tài liệu và không dùng phản hồi để huấn luyện mô hình.</Notice>
          <Field label="Vấn đề" htmlFor="fb-rating">
            <Select id="fb-rating" value={rating} onChange={(e) => setRating(e.target.value)}>
              {RATINGS.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
            </Select>
          </Field>
          <Field label="Lý do" htmlFor="fb-reason" required>
            <Textarea id="fb-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ví dụ: quy định nằm ở §3 bước 02, không phải §2" />
          </Field>
        </div>
      </Modal>
    </div>
  );
}

export function NoActionNote({ text }: { text?: string }) {
  return (
    <div className="flex items-start gap-2 rounded-lg border border-primary/20 bg-primary-soft px-4 py-3 text-sm text-navy">
      <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden />
      <span>{text ?? "Không thực hiện thay đổi CRM, gửi khách hoặc giao việc từ câu trả lời này."}</span>
    </div>
  );
}

export function ConflictIcon() {
  return <GitCompare className="h-4 w-4" aria-hidden />;
}
