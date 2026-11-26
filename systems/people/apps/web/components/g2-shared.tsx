"use client";
/**
 * Thành phần dùng chung của nhóm G2 (cổng nhân viên, phê duyệt, chấm công): theo dõi job 202, đồng hồ theo máy chủ,
 * nhãn hướng vào/ra, trạng thái xác minh vị trí, khung điện thoại 390px cho bản xem trước di động.
 */
import * as React from "react";
import { StatusBadge, cn, type Tone } from "@taki/design-system";
import { api } from "@/lib/api";
import { useSession } from "@/lib/session";

export interface JobState {
  id: string;
  state: string;
  done: boolean;
  error: string | null;
  result: any;
}

/** Theo dõi job 202 tới khi kết thúc (không báo thành công khi job còn chạy). */
export function useJobPoll(jobId: string | null, onDone?: (j: JobState) => void, intervalMs = 1500) {
  const [job, setJob] = React.useState<JobState | null>(null);
  const cb = React.useRef(onDone);
  cb.current = onDone;
  React.useEffect(() => {
    if (!jobId) {
      setJob(null);
      return;
    }
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = async () => {
      try {
        const r = await api.get<JobState>(`/jobs/${jobId}`);
        if (!alive) return;
        setJob(r.data);
        if (r.data.done) {
          cb.current?.(r.data);
          return;
        }
      } catch {
        if (!alive) return;
      }
      timer = setTimeout(tick, intervalMs);
    };
    void tick();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [jobId, intervalMs]);
  return job;
}

/**
 * Đồng hồ theo máy chủ: bản minh hoạ neo thời gian nghiệp vụ (02/12/2026); thời điểm chấm công gửi lên lấy theo
 * đồng hồ máy chủ đã đồng bộ lúc tải phiên để không lệch ngày nghiệp vụ.
 */
export function useServerClock(tickMs = 1000) {
  const { session } = useSession();
  const skew = React.useMemo(() => (session?.now ? Date.parse(session.now) - Date.now() : 0), [session?.now]);
  const [now, setNow] = React.useState(() => Date.now() + skew);
  React.useEffect(() => {
    setNow(Date.now() + skew);
    const t = setInterval(() => setNow(Date.now() + skew), tickMs);
    return () => clearInterval(t);
  }, [skew, tickMs]);
  const nowIso = React.useCallback(() => new Date(Date.now() + skew).toISOString(), [skew]);
  return { now, nowIso, skew };
}

/** ISO kèm offset +07:00 (giờ địa phương Việt Nam) cho trường occurred_at. */
export function isoVn(ms: number): string {
  const d = new Date(ms + 7 * 3_600_000);
  return `${d.toISOString().slice(0, 19)}+07:00`;
}

export function DirectionBadge({ direction }: { direction: string }) {
  if (direction === "in") return <StatusBadge tone="success" icon={false}>VÀO</StatusBadge>;
  if (direction === "out") return <StatusBadge tone="danger" icon={false}>RA</StatusBadge>;
  return <StatusBadge tone="neutral" icon={false} title="Thiết bị không ghi hướng vào/ra">KHÔNG RÕ</StatusBadge>;
}

const PROOF: Record<string, { tone: Tone; label: string }> = {
  verified: { tone: "success", label: "Đã ghi nhận" },
  needs_review: { tone: "warning", label: "Chờ xác minh" },
  explanation_submitted: { tone: "pending", label: "Đã gửi giải trình" },
  explanation_accepted: { tone: "success", label: "Giải trình được chấp nhận" },
  explanation_rejected: { tone: "danger", label: "Giải trình chưa được chấp nhận" },
  recorded: { tone: "neutral", label: "Đã ghi nhận" },
  device: { tone: "neutral", label: "Từ máy chấm công" },
  queued: { tone: "pending", label: "Chờ đồng bộ" },
  sending: { tone: "pending", label: "Đang gửi" }
};

export function ProofBadge({ state }: { state: string | null | undefined }) {
  if (!state) return <span className="text-muted">N/A</span>;
  const p = PROOF[state] ?? { tone: "neutral" as Tone, label: state };
  return <StatusBadge tone={p.tone}>{p.label}</StatusBadge>;
}

const GEO: Record<string, { tone: Tone; label: string }> = {
  inside: { tone: "success", label: "Trong khu vực cho phép" },
  outside: { tone: "warning", label: "Ngoài bán kính (cần xác minh)" },
  uncertain: { tone: "warning", label: "Chưa xác định được (cần xác minh)" },
  not_collected: { tone: "neutral", label: "Không lấy vị trí" }
};

export function GeofenceBadge({ result }: { result: string | null | undefined }) {
  if (!result) return <span className="text-muted">N/A</span>;
  const g = GEO[result] ?? { tone: "neutral" as Tone, label: result };
  return <StatusBadge tone={g.tone}>{g.label}</StatusBadge>;
}

/** Khung điện thoại 390px cho bản xem trước di động trên màn hình rộng. */
export function PhoneFrame({ children, time, className, label = "Bản xem trước trên điện thoại" }: { children: React.ReactNode; time?: string; className?: string; label?: string }) {
  return (
    <figure aria-label={label} className={cn("mx-auto w-full max-w-[390px] rounded-[44px] border-[10px] border-navy bg-navy shadow-xl", className)}>
      <div className="overflow-hidden rounded-[34px] bg-bg">
        <div className="flex items-center justify-between bg-surface px-6 pb-1 pt-3 text-xs font-semibold text-navy">
          <span>{time ?? ""}</span>
          <span className="h-5 w-24 rounded-full bg-navy" aria-hidden />
          <span aria-hidden>●●●</span>
        </div>
        {children}
      </div>
    </figure>
  );
}

export function shortId(id: string | null | undefined, n = 8): string {
  if (!id) return "";
  const tail = id.split("_").pop() ?? id;
  return tail.slice(-n).toUpperCase();
}

/** Lỗi theo trường từ ApiError (422) để hiển thị dưới từng ô nhập. */
export function fieldErr(err: { fieldErrors?: Record<string, string> } | null | undefined, key: string): string | null {
  return err?.fieldErrors?.[key] ?? null;
}

export const WEEKDAY_SHORT = ["CN", "T2", "T3", "T4", "T5", "T6", "T7"];
