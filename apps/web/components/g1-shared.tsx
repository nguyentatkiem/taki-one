"use client";
/**
 * Thành phần dùng chung của nhóm G1 (kho và nhập nguồn): kiểu dữ liệu API, các bước xử lý có mã tác vụ, bộ lọc dạng chip,
 * phân trang theo cursor, cảnh báo quyền thực tế. Màu trạng thái luôn kèm chữ.
 */
import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Check, Circle, Loader2, MinusCircle, ShieldAlert, XCircle } from "lucide-react";
import { StatusBadge, cn } from "@taki/design-system";
import { IMPORT_STATE, STEP_STATE, type Tone } from "@taki/contracts";
import type { MemberLite } from "@/components/common";
import { useSession } from "@/lib/session";

// ---------------------------------------------------------------- kiểu dữ liệu

export interface LibraryItem {
  id: string;
  code: string;
  title: string;
  type: string;
  type_label: string;
  classification: string;
  classification_label: string;
  labels: string[];
  space: { id: string; code: string; name: string } | null;
  org_unit: { id: string; name: string | null } | null;
  owner: MemberLite | null;
  applies_to: string;
  display_version: { id: string; label: string; content_state: string; content_label: string; processing_state: string; index_state: string; effective_from: string | null; effective_to: string | null };
  axes: { content_state: string; processing_state: string; index_state: string; review_state: string | null };
  review_due_at: string | null;
  review_state: string;
  effective_state: "in_effect" | "scheduled" | "ended" | "not_effective";
  ai_readiness: string;
  serving_blocked: boolean;
  pending_version: { id: string; label: string; content_state: string; processing_state: string } | null;
  collections: { id: string; name: string }[];
  updated_at: string | null;
}

export interface LibraryData {
  view: "published" | "working" | "all";
  items: LibraryItem[];
  facets: Record<string, Record<string, number>>;
  filter_options: { owners: { id: string; display_name: string }[]; orgs: { id: string; name: string | null }[]; spaces: { id: string; name: string }[]; types: { key: string; label: string }[] };
  create: { allowed: boolean; reason: string | null; spaces: { id: string; code: string; name: string; default_classification: string }[] };
  today: string;
}

export interface ImportStepView {
  key: string;
  label: string;
  state: string;
  task_id: string;
  note?: string | null;
  at?: string | null;
}

export interface ImportItem {
  id: string;
  code: string;
  name: string;
  source_kind: string;
  source_label: string;
  source_ref: string | null;
  file_name: string | null;
  mime_declared: string | null;
  mime_detected: string | null;
  size_bytes: number | null;
  sha256: string | null;
  classification: string;
  classification_label: string;
  owner: MemberLite | null;
  checker: MemberLite | null;
  created_by: MemberLite | null;
  space: { id: string; name: string } | null;
  state: string;
  steps: ImportStepView[];
  reason: string | null;
  document: { id: string | null; code: string | null; title: string | null; hidden_reason?: string } | null;
  version: { id: string; label: string; content_state: string; processing_state: string } | null;
  gaps_open: number;
  gaps_total: number;
  duplicates: { id: string; code: string; status: string; match_kind: string }[];
  created_at: string | null;
  updated_at: string | null;
  row_version: number;
  needs_attention: boolean;
  actions: { cancel: { allowed: boolean; reason: string | null }; retry: { allowed: boolean; reason: string | null }; open_ocr: boolean };
}

// ---------------------------------------------------------------- trạng thái

export function ImportStateChip({ state }: { state: string }) {
  const d = IMPORT_STATE[state] ?? { label: state, tone: "neutral" as Tone };
  return <StatusBadge tone={d.tone}>{d.label}</StatusBadge>;
}

const STEP_ICON: Record<string, React.ReactNode> = {
  done: <Check className="h-3.5 w-3.5" aria-hidden />,
  failed: <XCircle className="h-3.5 w-3.5" aria-hidden />,
  blocked: <ShieldAlert className="h-3.5 w-3.5" aria-hidden />,
  running: <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />,
  skipped: <MinusCircle className="h-3.5 w-3.5" aria-hidden />,
  pending: <Circle className="h-3.5 w-3.5" aria-hidden />
};

const STEP_CLASS: Record<string, string> = {
  done: "border-success/30 bg-success-soft text-success",
  failed: "border-danger/30 bg-danger-soft text-danger",
  blocked: "border-warning/40 bg-warning-soft text-warning",
  running: "border-primary/30 bg-primary-soft text-primary",
  skipped: "border-border bg-subtle text-muted",
  pending: "border-border bg-surface text-muted"
};

/** Chuỗi bước xử lý (Tiếp nhận → Quét → Trích xuất → OCR → Trùng → Chỉ mục), mỗi bước có mã tác vụ. */
export function StepTrack({ steps, compact }: { steps: ImportStepView[]; compact?: boolean }) {
  return (
    <ol className={cn("flex flex-wrap gap-1.5", compact ? "" : "gap-2")} aria-label="Các bước xử lý">
      {steps.map((s) => {
        const lbl = STEP_STATE[s.state]?.label ?? s.state;
        return (
          <li key={s.key} title={`${s.label}: ${lbl}${s.note ? ` · ${s.note}` : ""} · Mã tác vụ ${s.task_id}`} className={cn("inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-semibold", STEP_CLASS[s.state] ?? STEP_CLASS.pending)}>
            {STEP_ICON[s.state] ?? STEP_ICON.pending}
            <span>{s.label}</span>
            {compact ? <span className="sr-only">: {lbl}</span> : <span className="font-normal">· {lbl}</span>}
          </li>
        );
      })}
    </ol>
  );
}

/** Danh sách bước chi tiết (ngăn kéo M06): trạng thái, ghi chú, mã tác vụ. */
export function StepList({ steps }: { steps: ImportStepView[] }) {
  return (
    <ol className="space-y-2">
      {steps.map((s) => (
        <li key={s.key} className="rounded-lg border border-border px-3 py-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-navy">{s.label}</span>
            <span className={cn("inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-semibold", STEP_CLASS[s.state] ?? STEP_CLASS.pending)}>
              {STEP_ICON[s.state] ?? STEP_ICON.pending}
              {STEP_STATE[s.state]?.label ?? s.state}
            </span>
          </div>
          {s.note ? <p className="mt-1 text-sm text-text [overflow-wrap:anywhere]">{s.note}</p> : null}
          <p className="mt-1 font-mono text-xs text-muted">Mã tác vụ {s.task_id}</p>
        </li>
      ))}
    </ol>
  );
}

// ---------------------------------------------------------------- bộ lọc, phân trang

/** Bộ lọc dạng chip như ảnh mẫu ("Tất cả phạm vi", "Theo trạng thái", "Chủ sở hữu"): select có nhãn. */
export function FilterChip({ label, value, onChange, options, allLabel }: { label: string; value: string; onChange: (v: string) => void; options: { value: string; label: string; count?: number }[]; allLabel: string }) {
  const id = React.useId();
  return (
    <label htmlFor={id} className={cn("inline-flex h-11 items-center gap-1 rounded-lg border bg-surface pl-3 pr-1 text-sm font-semibold shadow-card md:h-10", value ? "border-primary text-primary" : "border-border text-navy")}>
      <span className="sr-only">{label}</span>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)} className="h-full max-w-[220px] cursor-pointer bg-transparent pr-2 font-semibold outline-none">
        <option value="">{allLabel}</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
            {o.count !== undefined ? ` (${o.count})` : ""}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Phân trang theo cursor: giữ ngăn xếp cursor để quay lại; đổi bộ lọc thì về trang đầu. */
export function useCursorPager(resetKey: string) {
  const [stack, setStack] = React.useState<string[]>([]);
  React.useEffect(() => setStack([]), [resetKey]);
  return {
    cursor: stack.length ? stack[stack.length - 1] : null,
    hasPrev: stack.length > 0,
    next: (c: string | null | undefined) => c && setStack((s) => [...s, c]),
    prev: () => setStack((s) => s.slice(0, -1)),
    page: stack.length + 1
  };
}

// ---------------------------------------------------------------- tiện ích

export function shortHash(h: string | null | undefined): string {
  if (!h) return "Chưa có";
  return `${h.replace(/^sha256:/, "").slice(0, 12)}…`;
}

export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => {
      const s = String(r.result ?? "");
      resolve(s.slice(s.indexOf(",") + 1));
    };
    r.onerror = () => reject(new Error("Không đọc được tệp"));
    r.readAsDataURL(file);
  });
}

export function textToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

export const EFFECTIVE_LABEL: Record<string, string> = { in_effect: "Đang hiệu lực", scheduled: "Hẹn hiệu lực", ended: "Hết hiệu lực", not_effective: "Chưa hiệu lực" };

// ---------------------------------------------------------------- điều hướng trong "Kho tài liệu"

const KHO_TABS: { href: string; label: string; match: RegExp; perms?: string[] }[] = [
  { href: "/library", label: "Thư viện", match: /^\/library/ },
  { href: "/collections", label: "Không gian và bộ sưu tập", match: /^\/collections/ },
  { href: "/imports/new", label: "Nạp tài liệu", match: /^\/imports\/new/, perms: ["import.create"] },
  { href: "/imports", label: "Theo dõi xử lý", match: /^\/imports(?!\/new)/, perms: ["import.create", "import.review", "taxonomy.manage"] },
  { href: "/duplicates", label: "Đối chiếu trùng", match: /^\/duplicates/, perms: ["duplicate.resolve", "import.review"] }
];

/** Thanh chuyển giữa các màn của kho (M03-M08); chỉ hiện mục người dùng có vai trò phù hợp (máy chủ vẫn kiểm quyền). */
export function KhoTabs() {
  const path = usePathname() ?? "";
  const { canAny } = useSession();
  const tabs = KHO_TABS.filter((t) => !t.perms || canAny(...(t.perms as Parameters<typeof canAny>)));
  return (
    <nav aria-label="Các màn của kho tài liệu" className="-mt-2 mb-5 flex max-w-full gap-1 overflow-x-auto border-b border-border">
      {tabs.map((t) => {
        const active = t.match.test(path);
        return (
          <Link key={t.href} href={t.href} aria-current={active ? "page" : undefined} className={cn("-mb-px inline-flex min-h-[44px] items-center whitespace-nowrap border-b-2 px-3 text-sm font-semibold", active ? "border-primary text-primary" : "border-transparent text-muted hover:text-navy")}>
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}
