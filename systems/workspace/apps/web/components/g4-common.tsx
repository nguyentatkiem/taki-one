"use client";
/**
 * Thành phần dùng chung của nhóm G4 (lịch, cuộc họp, sảnh chờ, phòng họp, biên bản): kiểu dữ liệu API, chọn múi giờ,
 * quy đổi giờ địa phương ↔ UTC, kiểm tra thiết bị THẬT (getUserMedia/enumerateDevices), nhãn trạng thái.
 */
import * as React from "react";
import { AlertTriangle, Camera, CheckCircle2, Loader2, Mic, RotateCcw, XCircle } from "lucide-react";
import { Button, Select, StatusBadge, cn } from "@taki/design-system";
import { localParts, localToUtc, offsetMinutes } from "@taki/domain";
import type { MemberLite } from "./common";

// ---------------------------------------------------------------- Kiểu dữ liệu API

export interface LocalTime { tz: string; gmt: string; date: string; weekday: string; start: string; end: string; end_date: string; text: string; short: string }

export interface AttendeeView { member: MemberLite | null; member_id: string; response: string; response_label: string; required: boolean; is_host: boolean; can_present: boolean; in_room: boolean; waiting: boolean }

export interface MeetingDetail {
  id: string;
  title: string;
  status: "scheduled" | "live" | "ended" | "cancelled";
  status_label: string;
  version: number;
  start_at: string;
  end_at: string;
  timezone: string;
  local: LocalTime;
  meeting_local: LocalTime | null;
  duration_minutes: number;
  agenda: string[];
  location: string | null;
  online: boolean;
  recurrence: string;
  recurrence_label: string;
  lobby_enabled: boolean;
  organizer: MemberLite | null;
  is_host: boolean;
  my_response: string | null;
  my_response_label: string | null;
  attendees: AttendeeView[];
  counts: Record<string, number>;
  file_ids: string[];
  documents: { id: string; title: string }[];
  source_conversation: { id: string; name: string | null; kind: string } | null;
  room_conversation_id: string | null;
  recording: { enabled: boolean; started_at: string | null; has_record: boolean; has_transcript: boolean };
  join: { open: boolean; reason: string | null; url: string | null };
  cancelled_reason: string | null;
  started_at: string | null;
  ended_at: string | null;
  minutes: { status: string; status_label: string; version: number } | null;
  can: { edit: boolean; cancel: boolean; end: boolean; respond: boolean; record: boolean; minutes: boolean };
  server_now: string;
}

export interface Participant {
  member: MemberLite | null;
  member_id: string;
  is_host: boolean;
  response: string;
  in_room: boolean;
  waiting: boolean;
  mic_on: boolean;
  cam_on: boolean;
  audio_only: boolean;
  hand_raised_at: string | null;
  presenting: boolean;
  can_present: boolean;
  joined_at: string | null;
}

export interface RoomView {
  meeting: { id: string; title: string; status: string; status_label: string; version: number; start_at: string; end_at: string; local: LocalTime; agenda: string[]; location: string | null; online: boolean; lobby_enabled: boolean; organizer: MemberLite | null; started_at: string | null; file_ids: string[] };
  join: { open: boolean; reason: string | null };
  is_host: boolean;
  can_record: boolean;
  me: { state: "in_room" | "waiting" | "ready" | "lobby_required" | "not_invited"; mic_on: boolean; cam_on: boolean; audio_only: boolean; hand_raised: boolean; presenting: boolean; can_present: boolean; recording_acknowledged: boolean; lobby_at: string | null; admitted: boolean } | null;
  recording: { on: boolean; started_at: string | null; by: MemberLite | null; notice: { started_at: string | null; by: string | null; text: string } | null };
  participants: Participant[];
  counts: { invited: number; in_room: number; waiting: number; hands: number };
  presenter: { member_id: string; member: MemberLite | null } | null;
  room_conversation_id: string | null;
  media: { sfu_connected: boolean; note: string };
  server_now: string;
}

// ---------------------------------------------------------------- Múi giờ

export const TZ_CHOICES: { tz: string; city: string }[] = [
  { tz: "Asia/Ho_Chi_Minh", city: "Hà Nội" },
  { tz: "Asia/Bangkok", city: "Bangkok" },
  { tz: "Asia/Singapore", city: "Singapore" },
  { tz: "Asia/Shanghai", city: "Thượng Hải" },
  { tz: "Asia/Tokyo", city: "Tokyo" },
  { tz: "Asia/Seoul", city: "Seoul" },
  { tz: "Australia/Sydney", city: "Sydney" },
  { tz: "Asia/Dubai", city: "Dubai" },
  { tz: "Europe/London", city: "London" },
  { tz: "Europe/Paris", city: "Paris" },
  { tz: "America/New_York", city: "New York" },
  { tz: "America/Los_Angeles", city: "Los Angeles" },
  { tz: "UTC", city: "UTC" }
];

export function gmtOf(tz: string, at: number = Date.now()): string {
  let off = 0;
  try {
    off = offsetMinutes(at, tz);
  } catch {
    off = 0;
  }
  const a = Math.abs(off);
  return `GMT${off >= 0 ? "+" : "-"}${Math.floor(a / 60)}${a % 60 ? `:${String(a % 60).padStart(2, "0")}` : ""}`;
}

export function tzLabel(tz: string, at?: number): string {
  const c = TZ_CHOICES.find((x) => x.tz === tz);
  return `${gmtOf(tz, at)} (${c?.city ?? tz})`;
}

export function TimezoneSelect({ value, onChange, id, label = "Múi giờ", className, compact }: { value: string; onChange: (tz: string) => void; id?: string; label?: string; className?: string; compact?: boolean }) {
  const list = TZ_CHOICES.some((c) => c.tz === value) ? TZ_CHOICES : [{ tz: value, city: value }, ...TZ_CHOICES];
  return (
    <Select id={id} aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} className={cn(compact ? "h-9 w-auto text-[13px]" : "", className)}>
      {list.map((c) => (
        <option key={c.tz} value={c.tz}>{tzLabel(c.tz)}</option>
      ))}
    </Select>
  );
}

/** Ngày + giờ địa phương của múi giờ → ISO UTC. */
export function toUtcIso(date: string, hhmm: string, tz: string): string {
  return new Date(localToUtc(date, hhmm, tz)).toISOString();
}

export function localDate(iso: string | number, tz: string): string {
  return localParts(typeof iso === "number" ? iso : new Date(iso), tz).date;
}

export function localHm(iso: string | number, tz: string): string {
  const p = localParts(typeof iso === "number" ? iso : new Date(iso), tz);
  return `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
}

export function localMinutes(iso: string | number, tz: string): number {
  return localParts(typeof iso === "number" ? iso : new Date(iso), tz).minutes;
}

export function dmyOf(date: string): string {
  return date.split("-").reverse().join("/");
}

export function clockText(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(s / 3600)).padStart(2, "0")}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

/** Đồng hồ máy chủ (đồng hồ demo): lệch so với máy người dùng được bù theo server_now. */
export function useServerClock(serverNow: string | null | undefined, tickMs = 1000): number {
  const offset = React.useRef(0);
  React.useEffect(() => {
    if (serverNow) offset.current = Date.parse(serverNow) - Date.now();
  }, [serverNow]);
  const [now, setNow] = React.useState(() => (serverNow ? Date.parse(serverNow) : Date.now()));
  React.useEffect(() => {
    const t = setInterval(() => setNow(Date.now() + offset.current), tickMs);
    setNow(Date.now() + offset.current);
    return () => clearInterval(t);
  }, [tickMs, serverNow]);
  return now;
}

// ---------------------------------------------------------------- Nhãn

export const RESPONSE_TONE: Record<string, "success" | "warning" | "danger" | "neutral" | "pending"> = { accepted: "success", tentative: "warning", declined: "danger", pending: "pending" };
export const RESPONSE_LABEL: Record<string, string> = { accepted: "Đồng ý", tentative: "Có thể", declined: "Từ chối", pending: "Chưa phản hồi" };

export function MeetingStatusBadge({ status, label }: { status: string; label: string }) {
  const tone = status === "live" ? "danger" : status === "cancelled" ? "danger" : status === "ended" ? "neutral" : "info";
  return <StatusBadge tone={tone}>{label}</StatusBadge>;
}

export function ResponseBadge({ response }: { response: string }) {
  return <StatusBadge tone={RESPONSE_TONE[response] ?? "neutral"}>{RESPONSE_LABEL[response] ?? response}</StatusBadge>;
}

// ---------------------------------------------------------------- Kiểm tra thiết bị THẬT

export type DevStatus = "idle" | "checking" | "ok" | "denied" | "missing" | "error";

export interface DeviceCheck {
  supported: boolean;
  mics: { deviceId: string; label: string }[];
  cams: { deviceId: string; label: string }[];
  micId: string;
  camId: string;
  micStatus: DevStatus;
  camStatus: DevStatus;
  level: number;
  stream: MediaStream | null;
  error: string | null;
}

function statusOfError(e: unknown): DevStatus {
  const n = (e as { name?: string })?.name ?? "";
  if (n === "NotAllowedError" || n === "SecurityError" || n === "PermissionDeniedError") return "denied";
  if (n === "NotFoundError" || n === "OverconstrainedError" || n === "DevicesNotFoundError") return "missing";
  return "error";
}

/**
 * Kiểm tra micro/camera bằng getUserMedia + enumerateDevices: xin quyền riêng từng thiết bị, đo mức âm bằng AnalyserNode,
 * trả stream để xem trước camera. Dừng toàn bộ track khi rời trang.
 */
export function useDeviceCheck() {
  const [st, setSt] = React.useState<DeviceCheck>({ supported: true, mics: [], cams: [], micId: "", camId: "", micStatus: "idle", camStatus: "idle", level: 0, stream: null, error: null });
  const streamRef = React.useRef<MediaStream | null>(null);
  const audioCtx = React.useRef<AudioContext | null>(null);
  const raf = React.useRef<number | null>(null);
  const idsRef = React.useRef({ micId: "", camId: "" });

  const stop = React.useCallback(() => {
    if (raf.current) cancelAnimationFrame(raf.current);
    raf.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    void audioCtx.current?.close().catch(() => undefined);
    audioCtx.current = null;
  }, []);

  const run = React.useCallback(async (ids?: { micId?: string; camId?: string }) => {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setSt((s) => ({ ...s, supported: false, micStatus: "error", camStatus: "error", error: "Trình duyệt không hỗ trợ truy cập micro/camera (cần HTTPS hoặc localhost)" }));
      return;
    }
    stop();
    const micId = ids?.micId ?? idsRef.current.micId;
    const camId = ids?.camId ?? idsRef.current.camId;
    idsRef.current = { micId, camId };
    setSt((s) => ({ ...s, micId, camId, micStatus: "checking", camStatus: "checking", level: 0, stream: null, error: null }));
    const out = new MediaStream();
    let micStatus: DevStatus = "error";
    let camStatus: DevStatus = "error";
    try {
      const a = await navigator.mediaDevices.getUserMedia({ audio: micId ? { deviceId: { exact: micId } } : true });
      a.getAudioTracks().forEach((t) => out.addTrack(t));
      micStatus = "ok";
    } catch (e) {
      micStatus = statusOfError(e);
    }
    try {
      const v = await navigator.mediaDevices.getUserMedia({ video: camId ? { deviceId: { exact: camId }, width: { ideal: 1280 }, height: { ideal: 720 } } : { width: { ideal: 1280 }, height: { ideal: 720 } } });
      v.getVideoTracks().forEach((t) => out.addTrack(t));
      camStatus = "ok";
    } catch (e) {
      camStatus = statusOfError(e);
    }
    streamRef.current = out;
    let mics: DeviceCheck["mics"] = [];
    let cams: DeviceCheck["cams"] = [];
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      mics = list.filter((d) => d.kind === "audioinput").map((d, i) => ({ deviceId: d.deviceId, label: d.label || `Micro ${i + 1}` }));
      cams = list.filter((d) => d.kind === "videoinput").map((d, i) => ({ deviceId: d.deviceId, label: d.label || `Camera ${i + 1}` }));
    } catch {
      /* bỏ qua */
    }
    const curMic = out.getAudioTracks()[0]?.getSettings().deviceId ?? micId;
    const curCam = out.getVideoTracks()[0]?.getSettings().deviceId ?? camId;
    idsRef.current = { micId: curMic ?? "", camId: curCam ?? "" };
    setSt((s) => ({ ...s, supported: true, mics, cams, micId: curMic ?? "", camId: curCam ?? "", micStatus, camStatus, stream: out }));
    if (micStatus === "ok") {
      try {
        const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        const ctx = new Ctx();
        audioCtx.current = ctx;
        const src = ctx.createMediaStreamSource(new MediaStream(out.getAudioTracks()));
        const an = ctx.createAnalyser();
        an.fftSize = 512;
        src.connect(an);
        const buf = new Uint8Array(an.fftSize);
        let last = 0;
        const loop = (t: number) => {
          an.getByteTimeDomainData(buf);
          let sum = 0;
          for (const v of buf) sum += ((v - 128) / 128) ** 2;
          const rms = Math.sqrt(sum / buf.length);
          if (t - last > 90) {
            last = t;
            setSt((s) => ({ ...s, level: Math.min(1, rms * 4) }));
          }
          raf.current = requestAnimationFrame(loop);
        };
        raf.current = requestAnimationFrame(loop);
      } catch {
        /* Không đo được mức âm: vẫn coi micro hoạt động */
      }
    }
  }, [stop]);

  React.useEffect(() => () => stop(), [stop]);
  return { ...st, run, stop, setMic: (id: string) => run({ micId: id }), setCam: (id: string) => run({ camId: id }) };
}

export function deviceForApi(s: DevStatus): "ok" | "denied" | "missing" | "error" | "unknown" {
  return s === "ok" || s === "denied" || s === "missing" || s === "error" ? s : "unknown";
}

const DEV_TEXT: Record<DevStatus, string> = { idle: "Chưa kiểm tra", checking: "Đang kiểm tra…", ok: "hoạt động tốt", denied: "chưa được cấp quyền", missing: "không tìm thấy thiết bị", error: "gặp lỗi" };

export function VideoPreview({ stream, mirrored = true, className, label }: { stream: MediaStream | null; mirrored?: boolean; className?: string; label: string }) {
  const ref = React.useRef<HTMLVideoElement>(null);
  React.useEffect(() => {
    if (ref.current) ref.current.srcObject = stream && stream.getVideoTracks().length ? stream : null;
  }, [stream]);
  return <video ref={ref} aria-label={label} autoPlay muted playsInline className={cn("h-full w-full object-cover", mirrored && "-scale-x-100", className)} />;
}

/** Khối kiểm tra thiết bị (sảnh chờ M22, trang sảnh chờ, M37). */
export function DevicePanel({ dev, compact }: { dev: ReturnType<typeof useDeviceCheck>; compact?: boolean }) {
  const hasVideo = Boolean(dev.stream?.getVideoTracks().length);
  return (
    <div className="space-y-3">
      {!dev.supported ? (
        <p className="flex items-start gap-2 rounded-md bg-warning-soft px-3 py-2 text-sm text-warning"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />{dev.error}</p>
      ) : null}
      <div className={cn("grid gap-3", compact ? "" : "sm:grid-cols-[1fr_168px]")}>
        <div className="min-w-0 space-y-2">
          <label className="flex items-center gap-2 text-sm">
            <Mic className="h-4 w-4 shrink-0 text-muted" aria-hidden />
            <span className="w-16 shrink-0 text-muted">Micro:</span>
            <Select aria-label="Chọn micro" value={dev.micId} onChange={(e) => void dev.setMic(e.target.value)} disabled={!dev.mics.length} className="h-9 text-[13px]">
              {dev.mics.length ? dev.mics.map((m) => <option key={m.deviceId} value={m.deviceId}>{m.label}</option>) : <option value="">Chưa có micro</option>}
            </Select>
          </label>
          <div className="flex items-center gap-2 pl-6" aria-label="Mức âm micro">
            <span className="w-16 shrink-0 text-xs text-muted">Mức âm</span>
            <div className="flex h-2 flex-1 gap-0.5" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(dev.level * 100)} aria-label="Mức âm thanh thu được">
              {Array.from({ length: 16 }, (_, i) => (
                <span key={i} className={cn("flex-1 rounded-sm", dev.level * 16 > i ? "bg-primary" : "bg-subtle")} />
              ))}
            </div>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <Camera className="h-4 w-4 shrink-0 text-muted" aria-hidden />
            <span className="w-16 shrink-0 text-muted">Camera:</span>
            <Select aria-label="Chọn camera" value={dev.camId} onChange={(e) => void dev.setCam(e.target.value)} disabled={!dev.cams.length} className="h-9 text-[13px]">
              {dev.cams.length ? dev.cams.map((m) => <option key={m.deviceId} value={m.deviceId}>{m.label}</option>) : <option value="">Chưa có camera</option>}
            </Select>
          </label>
        </div>
        <div className={cn("relative overflow-hidden rounded-lg bg-navy", compact ? "aspect-video" : "aspect-video sm:aspect-[4/3]")}>
          {hasVideo ? <VideoPreview stream={dev.stream} label="Xem trước camera của bạn" /> : (
            <div className="grid h-full place-items-center px-2 text-center text-xs text-white/80">{dev.camStatus === "checking" ? "Đang mở camera…" : "Chưa có hình từ camera"}</div>
          )}
        </div>
      </div>
      <ul className="space-y-1.5 text-sm">
        {([["Micro", dev.micStatus], ["Camera", dev.camStatus]] as const).map(([name, s]) => (
          <li key={name} className={cn("flex items-center gap-2", s === "ok" ? "text-success" : s === "checking" || s === "idle" ? "text-muted" : "text-warning")}>
            {s === "ok" ? <CheckCircle2 className="h-4 w-4" aria-hidden /> : s === "checking" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : s === "idle" ? <RotateCcw className="h-4 w-4" aria-hidden /> : <XCircle className="h-4 w-4" aria-hidden />}
            <span className="text-text">{name} {DEV_TEXT[s]}</span>
          </li>
        ))}
      </ul>
      {dev.micStatus === "denied" || dev.camStatus === "denied" ? <p className="text-xs text-muted">Cấp quyền micro/camera trong thanh địa chỉ của trình duyệt rồi bấm Kiểm tra lại. Bạn vẫn có thể vào phòng ở chế độ chỉ âm thanh hoặc tắt thiết bị.</p> : null}
    </div>
  );
}

export function CheckAgainButton({ dev }: { dev: ReturnType<typeof useDeviceCheck> }) {
  return <Button icon={<RotateCcw className="h-4 w-4" />} loading={dev.micStatus === "checking" || dev.camStatus === "checking"} onClick={() => void dev.run()}>Kiểm tra lại</Button>;
}
