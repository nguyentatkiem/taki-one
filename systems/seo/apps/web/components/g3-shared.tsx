"use client";
/**
 * Thành phần dùng chung của nhóm màn G3 (brief, biên tập, kiểm duyệt, media, lịch, xuất bản, kho nội dung, làm mới).
 * Chỉ hiển thị dữ liệu từ API; không tự tính trạng thái "đã đăng".
 */
import * as React from "react";
import { AlertTriangle, CheckCircle2, CircleHelp, XCircle } from "lucide-react";
import { Notice, StatusBadge, cn } from "@taki/design-system";
import { api, type ApiError } from "@/lib/api";

export interface Block { id: string; type: "heading" | "paragraph" | "list" | "quote" | "faq" | "cta"; text: string; claim_ids?: string[] }
export interface ContentBody { blocks: Block[] }
export interface Gate { gate: string; label: string; status: "pass" | "warn" | "block"; detail: string }

export const BLOCK_LABEL: Record<Block["type"], string> = { heading: "Tiêu đề phụ (H2)", paragraph: "Đoạn văn", list: "Danh sách", quote: "Trích dẫn", faq: "Hỏi đáp", cta: "Kêu gọi hành động" };
export const INTENT_LABEL: Record<string, string> = { informational: "Tìm hiểu thông tin", commercial: "Cân nhắc mua", transactional: "Giao dịch", navigational: "Điều hướng", mixed: "Hỗn hợp" };
export const CONTENT_TYPE_LABEL: Record<string, string> = { article: "Bài viết", landing: "Landing", product: "Sản phẩm", category: "Danh mục", location: "Địa điểm", faq: "Hỏi đáp", guide: "Hướng dẫn", comparison: "So sánh" };
export const OP_LABEL: Record<string, string> = { "content.create": "Đăng bài mới", "content.update": "Cập nhật bài", "content.schedule": "Lên lịch đăng", "links.patch": "Sửa link nội bộ", "schema.patch": "Sửa schema", "redirect.patch": "Redirect", "robots.patch": "Robots", "canonical.patch": "Canonical" };
export const RISK_LABEL: Record<string, string> = { low: "Thấp", medium: "Trung bình", high: "Cao", critical: "Nghiêm trọng" };
export const RISK_TONE: Record<string, "success" | "info" | "warning" | "danger"> = { low: "success", medium: "info", high: "warning", critical: "danger" };
export const LICENSE_LABEL: Record<string, string> = { owned: "Tự sở hữu", licensed: "Có hợp đồng", stock: "Ảnh stock", user_generated: "Người dùng gửi", unknown: "Chưa rõ" };
export const RIGHTS_LABEL: Record<string, string> = { cleared: "Đủ quyền", pending: "Thiếu license", restricted: "Hạn chế", expired: "Hết hạn" };
export const RIGHTS_TONE: Record<string, "success" | "warning" | "danger" | "neutral"> = { cleared: "success", pending: "warning", restricted: "danger", expired: "danger" };
export const BRIEF_STATUS_LABEL: Record<string, string> = { draft: "Nháp", in_review: "Chờ duyệt", approved: "Đã duyệt", changes_requested: "Yêu cầu sửa", archived: "Lưu trữ" };
export const BRIEF_STATUS_TONE: Record<string, "neutral" | "warning" | "success" | "danger"> = { draft: "neutral", in_review: "warning", approved: "success", changes_requested: "danger", archived: "neutral" };
export const STAGE_LABEL: Record<string, string> = { factual: "Kiểm chứng dữ kiện", editorial: "Biên tập", expert: "Chuyên gia", final: "Duyệt cuối" };
export const SOURCE_LABEL: Record<string, string> = { user: "Người viết", ai_patch: "Chấp nhận đề xuất AI", restore: "Khôi phục", autosave: "Tự lưu", import: "Nhập" };

export function bytesText(n: number | null | undefined): string {
  if (n === null || n === undefined) return "N/A";
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toLocaleString("vi-VN", { maximumFractionDigits: 0 })} KB`;
  return `${(n / 1048576).toLocaleString("vi-VN", { maximumFractionDigits: 1 })} MB`;
}

/** Thông báo lỗi API có mã + mã yêu cầu (không nuốt lỗi). */
export function ProblemNotice({ error, title }: { error: ApiError | null; title?: string }) {
  if (!error) return null;
  return (
    <Notice tone={error.code === "REMOTE_UNKNOWN" ? "warning" : "danger"} title={title ?? error.message}>
      {title ? <span className="block">{error.message}</span> : null}
      <span className="text-xs">Mã {error.code}{error.correlationId ? ` · ${error.correlationId}` : ""}</span>
    </Notice>
  );
}

const GATE_ORDER: Record<string, number> = { block: 0, warn: 1, pass: 2 };

/** Danh sách cổng chất lượng: blocker luôn đứng đầu, không bị che bởi điểm tổng. */
export function GateList({ gates, compact }: { gates: Gate[]; compact?: boolean }) {
  const sorted = [...gates].sort((a, b) => GATE_ORDER[a.status] - GATE_ORDER[b.status]);
  return (
    <ul className="space-y-2">
      {sorted.map((g) => (
        <li key={g.gate} className={cn("flex items-start gap-2.5 rounded-md border px-3 py-2 text-sm", g.status === "block" ? "border-danger/40 bg-danger-soft/40" : g.status === "warn" ? "border-warning/40 bg-warning-soft/40" : "border-border")}>
          {g.status === "pass" ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden /> : g.status === "warn" ? <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden /> : <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-danger" aria-hidden />}
          <span className="min-w-0">
            <span className="font-semibold text-navy">{g.label}</span>{" "}
            <span className="sr-only">{g.status === "pass" ? "đạt" : g.status === "warn" ? "cảnh báo" : "lỗi chặn"}</span>
            {!compact || g.status !== "pass" ? <span className="block break-words text-xs text-muted">{g.detail}</span> : null}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function GateSummary({ score, blockers, warnings }: { score: number | null; blockers: number; warnings: number }) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      {blockers ? <StatusBadge tone="danger">{blockers} lỗi chặn</StatusBadge> : <StatusBadge tone="success">Không có lỗi chặn</StatusBadge>}
      {warnings ? <StatusBadge tone="warning">{warnings} cảnh báo</StatusBadge> : null}
      <span className="text-muted" title="Điểm kiểm tra nội bộ, không phải điểm Google; chỉ hỗ trợ ưu tiên">Điểm nội bộ {score ?? "N/A"}/100</span>
    </div>
  );
}

/** So khác theo từ (LCS) để tô phần thêm/bớt. Giới hạn độ dài để không treo trình duyệt. */
export function wordDiff(a: string, b: string): { text: string; kind: "same" | "add" | "del" }[] {
  const A = a.split(/(\s+)/).filter((x) => x !== "");
  const B = b.split(/(\s+)/).filter((x) => x !== "");
  if (A.length * B.length > 250_000) return [{ text: a, kind: "del" }, { text: b, kind: "add" }];
  const dp: number[][] = Array.from({ length: A.length + 1 }, () => new Array(B.length + 1).fill(0));
  for (let i = A.length - 1; i >= 0; i--) for (let j = B.length - 1; j >= 0; j--) dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out: { text: string; kind: "same" | "add" | "del" }[] = [];
  let i = 0;
  let j = 0;
  const push = (text: string, kind: "same" | "add" | "del") => {
    const last = out[out.length - 1];
    if (last && last.kind === kind) last.text += text;
    else out.push({ text, kind });
  };
  while (i < A.length && j < B.length) {
    if (A[i] === B[j]) { push(A[i], "same"); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { push(A[i], "del"); i++; }
    else { push(B[j], "add"); j++; }
  }
  while (i < A.length) push(A[i++], "del");
  while (j < B.length) push(B[j++], "add");
  return out;
}

/** Trước/sau của một đoạn: cột trái là bản gốc (phần bị bỏ gạch), cột phải là đề xuất (phần thêm tô xanh). */
export function TextDiff({ before, after, beforeLabel = "Đoạn gốc", afterLabel = "Đề xuất (chỉ thay đoạn này)" }: { before: string; after: string; beforeLabel?: string; afterLabel?: string }) {
  const parts = React.useMemo(() => wordDiff(before, after), [before, after]);
  return (
    <div className="grid grid-cols-1 gap-2">
      <div className="rounded-md border border-border bg-subtle/50 p-3">
        <p className="mb-1 text-xs font-semibold text-muted">{beforeLabel}</p>
        <p className="whitespace-pre-wrap text-sm leading-relaxed text-text">
          {parts.filter((p) => p.kind !== "add").map((p, i) => (p.kind === "del" ? <del key={i} className="bg-danger-soft text-danger decoration-danger/60">{p.text}</del> : <span key={i}>{p.text}</span>))}
          {!before ? <span className="italic text-muted">(trống)</span> : null}
        </p>
      </div>
      <div className="rounded-md border border-success/40 bg-success-soft/40 p-3">
        <p className="mb-1 text-xs font-semibold text-success">{afterLabel}</p>
        <p className="whitespace-pre-wrap text-sm leading-relaxed text-text">
          {parts.filter((p) => p.kind !== "del").map((p, i) => (p.kind === "add" ? <ins key={i} className="rounded-sm bg-success-soft font-semibold text-success no-underline">{p.text}</ins> : <span key={i}>{p.text}</span>))}
        </p>
      </div>
    </div>
  );
}

/** Hiển thị thân bài chỉ đọc theo block. */
export function BodyView({ body, highlight }: { body: ContentBody; highlight?: Set<string> }) {
  return (
    <div className="space-y-3">
      {body.blocks.map((b) => (
        <div key={b.id} id={`blk-${b.id}`} className={cn("rounded-md", highlight?.has(b.id) && "bg-warning-soft/60 ring-1 ring-warning/50")}>
          {b.type === "heading" ? <h3 className="text-lg font-bold text-navy">{b.text || <span className="italic text-muted">(tiêu đề trống)</span>}</h3>
            : b.type === "cta" ? <p className="rounded-md border border-primary/30 bg-primary-soft px-3 py-2 text-sm font-semibold text-primary">{b.text}</p>
            : b.type === "quote" ? <blockquote className="border-l-4 border-border-strong pl-3 text-sm italic text-text">{b.text}</blockquote>
            : b.type === "list" ? <ul className="list-disc space-y-1 pl-5 text-sm text-text">{b.text.split(/(?<=[?.!])\s+|\n/).filter(Boolean).map((x, i) => <li key={i}>{x}</li>)}</ul>
            : <p className="whitespace-pre-wrap text-[15px] leading-relaxed text-text">{b.text || <span className="italic text-muted">(đoạn trống)</span>}</p>}
        </div>
      ))}
    </div>
  );
}

/** Diff theo block giữa hai revision (đổi/thêm/bỏ). */
export function BlockDiffList({ diff, emptyText = "Hai bản giống nhau" }: { diff: { block_id: string; kind: "added" | "removed" | "changed"; before?: string; after?: string }[]; emptyText?: string }) {
  if (!diff.length) return <p className="text-sm text-muted">{emptyText}</p>;
  return (
    <ul className="space-y-3">
      {diff.map((d) => (
        <li key={`${d.block_id}-${d.kind}`}>
          <p className="mb-1 text-xs font-semibold text-muted">Block {d.block_id} · {d.kind === "changed" ? "đã sửa" : d.kind === "added" ? "thêm mới" : "đã bỏ"}</p>
          <TextDiff before={d.before ?? ""} after={d.after ?? ""} beforeLabel="Bản cũ" afterLabel="Bản mới" />
        </li>
      ))}
    </ul>
  );
}

/** Theo dõi job 202 tới khi xong (agent, xuất bản). */
export function useJobWatcher() {
  const [state, setState] = React.useState<{ id: string; status: string; error: string | null } | null>(null);
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  React.useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const watch = React.useCallback((jobId: string, onDone: (job: { state: string; result: unknown; last_error: string | null }) => void) => {
    setState({ id: jobId, status: "queued", error: null });
    let tries = 0;
    const tick = async () => {
      tries++;
      try {
        const r = await api.get<{ state: string; result: unknown; last_error: string | null }>(`/jobs/${jobId}`);
        setState({ id: jobId, status: r.data.state, error: r.data.last_error });
        if (["done", "succeeded", "failed", "dead", "cancelled", "invalid_scope", "blocked"].includes(r.data.state)) {
          onDone(r.data);
          return;
        }
      } catch (e) {
        setState({ id: jobId, status: "error", error: (e as ApiError).message });
        return;
      }
      if (tries < 40) timer.current = setTimeout(tick, 1500);
      else setState({ id: jobId, status: "timeout", error: "Job chạy lâu hơn dự kiến; tải lại sau" });
    };
    timer.current = setTimeout(tick, 800);
  }, []);
  return { job: state, watch, reset: () => setState(null) };
}

export function JobStatus({ job, label }: { job: { status: string; error: string | null } | null; label: string }) {
  if (!job) return null;
  const done = ["done", "succeeded"].includes(job.status);
  const bad = ["failed", "dead", "error", "timeout", "invalid_scope", "blocked", "cancelled"].includes(job.status);
  return (
    <p className={cn("flex items-center gap-1.5 text-xs", bad ? "text-danger" : done ? "text-success" : "text-muted")} role="status">
      {bad ? <XCircle className="h-3.5 w-3.5" aria-hidden /> : done ? <CheckCircle2 className="h-3.5 w-3.5" aria-hidden /> : <CircleHelp className="h-3.5 w-3.5 animate-pulse" aria-hidden />}
      {label}: {done ? "xong" : bad ? `không thành công${job.error ? ` (${job.error})` : ""}` : "đang chạy (202, theo dõi job)"}
    </p>
  );
}

/** Cảnh báo rời trang khi còn thay đổi chưa lưu. */
export function useUnsavedGuard(dirty: boolean) {
  React.useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty]);
}

export function fmtLocal(local: string | null | undefined): string {
  if (!local) return "N/A";
  const [d, t] = local.split("T");
  const [y, m, day] = d.split("-");
  return `${day}/${m}/${y} ${t ?? ""}`.trim();
}

export function fmtUtc(iso: string | null | undefined): string {
  if (!iso) return "N/A";
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)} ${iso.slice(11, 16)} UTC`;
}
