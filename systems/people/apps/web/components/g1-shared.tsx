"use client";
/**
 * Thành phần dùng chung cho các màn G1 (S02-S08): định dạng ngày, nhãn trạng thái tiếng Việt, lỗi theo trường,
 * thông báo xung đột phiên bản, chọn nhân sự theo phạm vi, ô ẩn theo quyền.
 */
import * as React from "react";
import { Lock, RefreshCcw } from "lucide-react";
import { Button, Notice, Select, StatusBadge, type Tone } from "@taki/design-system";
import { useApi, type ApiError } from "@/lib/api";
import { date as fmtDate } from "@/lib/format";

export const d = (v: string | null | undefined) => (v ? fmtDate(v) : "N/A");

/** Lỗi theo trường từ Problem Details (field_errors) + lỗi chung. */
export function useFieldErrors() {
  const [err, setErr] = React.useState<ApiError | null>(null);
  const f = React.useCallback((k: string) => err?.fieldErrors?.[k] ?? null, [err]);
  return { err, setErr, f, clear: () => setErr(null) };
}

export function FormError({ error, onReload }: { error: ApiError | null; onReload?: () => void }) {
  if (!error) return null;
  if (error.code === "VERSION_CONFLICT") return <ConflictNotice error={error} onReload={onReload} />;
  const ctx = error.details as Record<string, unknown> | undefined;
  const conflicts = (ctx?.conflicts as { id: string; from: string; to: string | null; status?: string }[] | undefined) ?? null;
  const cycle = (ctx?.cycle_names as string[] | undefined) ?? null;
  return (
    <Notice tone="danger" title={error.message}>
      <p className="text-xs">Mã {error.code}{error.requestId ? ` · Yêu cầu ${error.requestId}` : ""}</p>
      {conflicts?.length ? (
        <ul className="mt-1 list-disc pl-5 text-xs">
          {conflicts.map((c) => <li key={c.id}>Xung đột với {c.id}: {d(c.from)} - {c.to ? d(c.to) : "không thời hạn"}{c.status ? ` (${c.status})` : ""}</li>)}
        </ul>
      ) : null}
      {cycle?.length ? <p className="mt-1 text-xs">Đường vòng lặp: {cycle.join(" → ")}</p> : null}
    </Notice>
  );
}

/** 409 VERSION_CONFLICT: không ghi đè; yêu cầu tải lại để so sánh trước khi sửa tiếp. */
export function ConflictNotice({ error, onReload }: { error: ApiError; onReload?: () => void }) {
  return (
    <Notice tone="warning" title="Dữ liệu đã thay đổi trong lúc bạn xem">
      <p className="text-sm">{error.message}. Hệ thống không ghi đè; tải lại để xem phiên bản mới{error.currentVersion ? ` (v${error.currentVersion})` : ""} rồi thực hiện lại.</p>
      {onReload ? <Button size="sm" className="mt-2" icon={<RefreshCcw className="h-4 w-4" />} onClick={onReload}>Tải lại để so sánh</Button> : null}
    </Notice>
  );
}

export function Redacted({ label = "Đã ẩn theo quyền" }: { label?: string }) {
  return <span className="inline-flex items-center gap-1 text-muted" title="Máy chủ không gửi dữ liệu này vì bạn không có quyền xem"><Lock className="h-3 w-3" aria-hidden />{label}</span>;
}

const LABELS: Record<string, [string, Tone]> = {
  active: ["Đang làm", "success"], prehire: ["Chờ nhận việc", "info"], exiting: ["Đang nghỉ việc", "warning"], ended: ["Đã nghỉ", "neutral"],
  probation: ["Thử việc", "info"], official: ["Chính thức", "success"], notice: ["Báo trước nghỉ", "warning"],
  pending: ["Chờ duyệt", "warning"], applied: ["Đã áp dụng", "success"], rejected: ["Từ chối", "danger"], stale: ["Mất hiệu lực (cây đã đổi)", "danger"], cancelled: ["Đã huỷ", "neutral"], scheduled: ["Đã lên lịch", "info"],
  todo: ["Chưa làm", "neutral"], in_progress: ["Đang xử lý", "pending"], done: ["Hoàn thành", "success"], blocked: ["Bị chặn", "danger"], not_applicable: ["Không áp dụng", "neutral"], disputed: ["Tranh chấp", "danger"],
  not_started: ["Chưa bắt đầu", "neutral"], pending_review: ["Chờ đánh giá", "warning"], submitted: ["Chờ duyệt quyết định", "warning"], confirmed: ["Đã xác nhận đạt", "success"], extended: ["Gia hạn thử việc", "warning"], not_passed: ["Không đạt", "danger"],
  completed: ["Hoàn tất", "success"], final_pay_pending: ["Chờ quyết toán", "warning"], closed: ["Đã đóng", "neutral"],
  draft: ["Bản nháp", "neutral"], in_review: ["Đang xem xét", "warning"], pending_signature: ["Chờ ký", "warning"], signed: ["Đã ký", "success"], superseded: ["Bị thay thế", "neutral"], terminated: ["Chấm dứt", "neutral"],
  approved: ["Đã duyệt", "info"], effective: ["Đang áp dụng", "success"], invalidated: ["Mất hiệu lực", "danger"], expired: ["Hết hạn", "neutral"],
  not_sent: ["Chưa gửi", "neutral"], sent: ["Đã gửi, chờ xác nhận", "pending"], failed: ["Thất bại", "danger"],
  ok: ["Hợp lệ", "success"], error: ["Lỗi", "danger"], duplicate: ["Trùng hồ sơ", "warning"], committed: ["Đã nhập", "success"], skipped: ["Bỏ qua", "neutral"],
  open: ["Đang mở", "warning"], resolved: ["Đã xử lý", "success"], withdrawn: ["Đã rút", "neutral"], determined: ["Đã xác định", "info"],
  queued: ["Đang xếp hàng", "pending"], ready: ["Sẵn sàng tải", "success"], healthy: ["Ổn định", "success"], not_configured: ["Chưa cấu hình", "danger"]
};

export function G1Badge({ state, label }: { state: string; label?: string }) {
  const [l, tone] = LABELS[state] ?? [state, "neutral" as Tone];
  return <StatusBadge tone={tone}>{label ?? l}</StatusBadge>;
}

export const stateLabel = (s: string) => LABELS[s]?.[0] ?? s;

export const EMP_TYPE_LABEL: Record<string, string> = { full_time: "Toàn thời gian", part_time: "Bán thời gian", intern: "Thực tập", contractor: "Khoán", collaborator: "Cộng tác viên" };

export interface DirEntry { employment_id: string; employee_code: string; full_name: string; unit_id: string | null; unit_name: string | null; position_title: string | null; status: string }

/** Chọn nhân sự trong phạm vi (danh bạ rút gọn, không trường nhạy cảm). */
export function EmployeeSelect({ id, value, onChange, filter, invalid, placeholder = "Chọn nhân sự" }: { id: string; value: string; onChange: (v: string) => void; filter?: (e: DirEntry) => boolean; invalid?: boolean; placeholder?: string }) {
  const dir = useApi<DirEntry[]>("/directory");
  const rows = (dir.data ?? []).filter((e) => (filter ? filter(e) : true));
  return (
    <Select id={id} value={value} onChange={(e) => onChange(e.target.value)} invalid={invalid} disabled={dir.loading}>
      <option value="">{dir.loading ? "Đang tải danh bạ" : placeholder}</option>
      {rows.map((e) => <option key={e.employment_id} value={e.employment_id}>{e.employee_code} · {e.full_name}{e.unit_name ? ` · ${e.unit_name}` : ""}</option>)}
    </Select>
  );
}

export interface RefUnit { id: string; code: string; kind: string; name: string; parent_id: string | null; cost_center: string | null }
export interface RefPosition { id: string; code: string; title: string; unit_id: string; job_family: string; grade: string | null }
export interface Reference { units: RefUnit[]; positions: RefPosition[]; locations: { id: string; code: string; name: string }[]; today: string }

export function useReference() {
  return useApi<Reference>("/reference");
}

/** Vị trí hợp lệ cho đơn vị: thuộc đơn vị hoặc đơn vị cha. */
export function positionsFor(ref: Reference | null, unitId: string): RefPosition[] {
  if (!ref || !unitId) return [];
  const chain: string[] = [];
  let u = ref.units.find((x) => x.id === unitId);
  for (let i = 0; u && i < 20; i++) {
    chain.push(u.id);
    u = u.parent_id ? ref.units.find((x) => x.id === u!.parent_id) : undefined;
  }
  return ref.positions.filter((p) => chain.includes(p.unit_id));
}

/** Bước tiến trình ngang (dùng cho tổ chức, hợp đồng, nghỉ việc). */
export function Steps({ steps }: { steps: { key: string; label: string; sub?: React.ReactNode; state: "done" | "current" | "todo" }[] }) {
  return (
    <ol className="grid gap-3" style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }} aria-label="Tiến trình">
      {steps.map((s, i) => (
        <li key={s.key} className="relative flex flex-col items-center text-center">
          {i > 0 ? <span aria-hidden className={`absolute right-1/2 top-3 h-0.5 w-full ${s.state === "todo" ? "bg-border" : "bg-success"}`} /> : null}
          <span className={`relative z-[1] flex h-6 w-6 items-center justify-center rounded-full border-2 text-[11px] font-bold ${s.state === "done" ? "border-success bg-success text-white" : s.state === "current" ? "border-primary bg-surface text-primary" : "border-border-strong bg-surface text-muted"}`} aria-hidden>
            {s.state === "done" ? "✓" : i + 1}
          </span>
          <span className={`mt-1.5 text-xs font-semibold ${s.state === "current" ? "text-primary" : "text-navy"}`}>{s.label}</span>
          {s.sub ? <span className="text-[11px] text-muted">{s.sub}</span> : null}
          <span className="sr-only">{s.state === "done" ? "đã xong" : s.state === "current" ? "đang ở bước này" : "chưa tới"}</span>
        </li>
      ))}
    </ol>
  );
}

export function RuleNote({ children, tone = "info" }: { children: React.ReactNode; tone?: Tone }) {
  return <Notice tone={tone} className="mt-5">{children}</Notice>;
}
