"use client";
/**
 * G4 · thành phần dùng chung cho các màn lương/quy tắc/thuế: theo dõi job 202, nhãn trạng thái kỳ, nhãn quy tắc minh hoạ,
 * hiển thị hash rút gọn, nhãn mức độ vấn đề, tải tệp CSV qua API (giữ cookie, không đưa dữ liệu lên URL).
 */
import * as React from "react";
import { Loader2 } from "lucide-react";
import { Notice, StateBadge, StatusBadge, cn } from "@taki/design-system";
import { SEVERITY_LABELS } from "@taki/contracts";
import { api, ApiError } from "@/lib/api";

export interface JobInfo { id: string; state: string; done: boolean; error: string | null; result: Record<string, unknown> | null; updated_at: string | null }

/** Theo dõi job 202: poll /jobs/:id tới khi xong; không báo thành công trước khi job thật sự xong. */
export function useJob(jobId: string | null, onDone?: (j: JobInfo) => void) {
  const [job, setJob] = React.useState<JobInfo | null>(null);
  const cb = React.useRef(onDone);
  cb.current = onDone;
  React.useEffect(() => {
    if (!jobId) {
      setJob(null);
      return;
    }
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      try {
        const r = await api.get<JobInfo>(`/jobs/${jobId}`);
        if (!alive) return;
        setJob(r.data);
        if (r.data.done) {
          cb.current?.(r.data);
          return;
        }
      } catch (e) {
        if (!alive) return;
        setJob({ id: jobId, state: "error", done: true, error: (e as ApiError).message, result: null, updated_at: null });
        return;
      }
      timer = setTimeout(tick, 1500);
    };
    void tick();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [jobId]);
  return job;
}

export function JobBanner({ job, label }: { job: JobInfo | null; label: string }) {
  if (!job) return null;
  if (!job.done) {
    return (
      <div role="status" aria-live="polite" className="flex items-center gap-2 rounded-lg border border-primary/30 bg-primary-soft px-4 py-3 text-sm text-navy">
        <Loader2 className="h-4 w-4 animate-spin text-primary" aria-hidden />
        <span><b>{label}</b> đang xử lý ({job.state === "queued" ? "trong hàng đợi" : "đang chạy"}). Kết quả chỉ hiển thị khi job hoàn tất.</span>
      </div>
    );
  }
  if (job.state === "done") return <Notice tone="success" title={`${label}: đã xong`}>Đã ghi kết quả của job {job.id}.</Notice>;
  return <Notice tone="danger" title={`${label}: không thành công`}>{job.error ?? `Trạng thái ${job.state}`}. Không có kết quả nào được ghi.</Notice>;
}

const RUN_LABEL: Record<string, string> = { draft: "Nháp", calculating: "Đang tính", calculated: "Đã tính", failed: "Lỗi khi tính", checked: "Đã kiểm tra", approved: "Đã duyệt", locked: "Đã khoá", cancelled: "Đã thay thế" };

export function RunStatus({ status, superseded }: { status: string; superseded?: boolean }) {
  if (superseded) return <StateBadge state="superseded" label="Đã có phiên bản mới" />;
  return <StateBadge state={status} label={RUN_LABEL[status] ?? status} />;
}

export function DemoRuleBadge({ show }: { show: boolean }) {
  if (!show) return null;
  return <StatusBadge tone="warning" title="Bộ quy tắc thuế/BH chưa được chuyên viên xác minh">Chưa xác minh, chỉ minh hoạ</StatusBadge>;
}

export function SeverityBadge({ severity }: { severity: string }) {
  return <StatusBadge tone={severity === "blocker" ? "danger" : severity === "warning" ? "warning" : "neutral"}>{SEVERITY_LABELS[severity] ?? severity}</StatusBadge>;
}

export function IssueStatus({ status }: { status: string }) {
  if (status === "accepted_with_reason") return <StatusBadge tone="neutral">Chấp nhận có lý do</StatusBadge>;
  if (status === "resolved") return <StatusBadge tone="success">Đã xử lý</StatusBadge>;
  return <StatusBadge tone="warning">Cần xử lý</StatusBadge>;
}

export function Hash({ value, className }: { value: string | null | undefined; className?: string }) {
  if (!value) return <span className="text-muted">N/A</span>;
  const short = value.length > 22 ? `${value.slice(0, 14)}…${value.slice(-6)}` : value;
  return <code className={cn("rounded bg-subtle px-1.5 py-0.5 font-mono text-[11px] text-navy", className)} title={value}>{short}</code>;
}

export const ISSUE_LABEL: Record<string, string> = {
  NET_NEGATIVE: "Thực lĩnh âm",
  VARIANCE_HIGH: "Chênh lệch lớn so với kỳ trước",
  TIMESHEET_PREVIEW: "Tính trên bảng công chưa khoá",
  TIMESHEET_NOT_LOCKED: "Bảng công chưa khoá (chạy thật)",
  RULE_PACK_UNVERIFIED: "Bộ quy tắc chưa xác minh",
  BANK_MISSING: "Thiếu tài khoản nhận lương",
  VARIABLE_NOT_APPROVED: "Khoản thưởng/biến đổi chưa duyệt",
  INPUT_CHANGED: "Đầu vào đổi sau khi tính",
  STATUTORY_MISSING: "Thiếu hồ sơ thuế/BH",
  COMPONENT_MISSING: "Thiếu thành phần thu nhập",
  TEMPORAL_OVERLAP: "Chồng khoảng hiệu lực",
  SOURCE_INCOMPLETE: "Thiếu dữ liệu công",
  CALENDAR_MISSING: "Thiếu lịch chuẩn",
  POLICY_INVALID: "Chính sách không hợp lệ",
  DUPLICATE_PERSON: "Trùng người trong kỳ",
  MIN_MAX_UNUSUAL: "Giá trị bất thường",
  SNAPSHOT_LOCKED_AVAILABLE: "Đã có bảng công khoá"
};

/** Tải tệp từ API (cookie phiên), tạo blob để lưu; lỗi trả ApiError có mã. */
export async function downloadFile(path: string, fileName: string) {
  const res = await fetch(path, { credentials: "same-origin", cache: "no-store" });
  if (!res.ok) {
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    throw new ApiError(res.status, body, res.headers.get("x-request-id"));
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function Pill({ children, tone = "neutral" }: { children: React.ReactNode; tone?: "neutral" | "info" | "warning" | "danger" | "success" }) {
  return <StatusBadge tone={tone} icon={false}>{children}</StatusBadge>;
}

/** Hiển thị khối số tiền lớn (KPI) có nhãn. */
export function BigMoney({ label, children, icon, tone }: { label: string; children: React.ReactNode; icon?: React.ReactNode; tone?: "default" | "primary" }) {
  return (
    <div className="flex min-w-0 items-start gap-3">
      {icon ? <span className="mt-1 text-primary">{icon}</span> : null}
      <div className="min-w-0">
        <p className="text-sm text-muted">{label}</p>
        <p className={cn("truncate text-2xl font-extrabold tabular-nums md:text-[26px]", tone === "primary" ? "text-primary" : "text-navy")}>{children}</p>
      </div>
    </div>
  );
}
