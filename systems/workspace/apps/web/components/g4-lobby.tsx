"use client";
/**
 * Sảnh chờ (M22 bước 2, /meetings/[id]/lobby, M37): kiểm tra micro/camera thật, chọn bật thiết bị khi vào,
 * thông báo ghi hình phải xác nhận trước khi vào, chờ chủ trì cho vào (thời gian thực), rồi vào phòng họp.
 */
import * as React from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { CalendarDays, Clock, Loader2, Radio, Users, Video } from "lucide-react";
import { Button, Checkbox, Notice, Toggle, cn, useToast } from "@taki/design-system";
import { api, ApiError, newIdempotencyKey, useAction, useApi } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { ApiState, PageHeader } from "./page";
import { Avatar, FileChip, useFiles } from "./common";
import { CheckAgainButton, DevicePanel, deviceForApi, dmyOf, useDeviceCheck, type RoomView } from "./g4-common";

export interface LobbyPreview { title: string; dateText: string; timeText: string; count: number }

/** Khối sảnh chờ dùng chung. meetingId = null: cuộc họp chưa tạo (bước 1), nút Tham gia khoá kèm lý do. */
export function LobbyPanel({ meetingId, preview, lobbyEnabled, onLobbyToggle, lobbyToggleReason }: { meetingId: string | null; preview: LobbyPreview; lobbyEnabled: boolean; onLobbyToggle?: (v: boolean) => void; lobbyToggleReason?: string | null }) {
  const router = useRouter();
  const toast = useToast();
  const dev = useDeviceCheck();
  const room = useApi<RoomView>(meetingId ? `/meetings/${meetingId}/room` : null);
  const [micOn, setMicOn] = React.useState(true);
  const [camOn, setCamOn] = React.useState(true);
  const [audioOnly, setAudioOnly] = React.useState(false);
  const [ack, setAck] = React.useState(false);
  const [waiting, setWaiting] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  const joining = React.useRef(false);
  React.useEffect(() => {
    void dev.run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useRealtime(["meeting.updated", "resync"], (e) => {
    if (!meetingId || (e.type === "meeting.updated" && e.data.meeting_id !== meetingId)) return;
    room.reload();
  });
  const r = room.data;
  const recordingOn = Boolean(r?.recording.on && !r.me?.recording_acknowledged);
  const prefs = () => ({ mic_on: micOn && dev.micStatus === "ok", cam_on: !audioOnly && camOn && dev.camStatus === "ok", audio_only: audioOnly });

  const doJoin = React.useCallback(async () => {
    if (!meetingId || joining.current) return;
    joining.current = true;
    try {
      await api.post(`/meetings/${meetingId}/join`, { acknowledge_recording: ack || undefined, ...prefs() }, newIdempotencyKey("join"));
      dev.stop();
      router.push(`/meetings/${meetingId}/room`);
    } catch (e) {
      const x = e as ApiError;
      const reason = (x.details as { reason?: string } | undefined)?.reason;
      if (reason === "waiting_lobby") setWaiting(true);
      else if (reason === "recording_ack_required") { setErr("Cuộc họp vừa bật ghi hình. Đọc thông báo và xác nhận trước khi vào."); room.reload(); }
      else setErr(x.message);
    } finally {
      joining.current = false;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [meetingId, ack, micOn, camOn, audioOnly, dev.micStatus, dev.camStatus]);

  const enter = useAction(async (key: string) => {
    setErr(null);
    const lob = await api.post<RoomView>(`/meetings/${meetingId}/lobby`, { device: { mic: deviceForApi(dev.micStatus), camera: deviceForApi(dev.camStatus), mic_label: dev.mics.find((m) => m.deviceId === dev.micId)?.label ?? null, camera_label: dev.cams.find((m) => m.deviceId === dev.camId)?.label ?? null }, ...prefs() }, key);
    if (lob.data.me?.state === "waiting") { setWaiting(true); room.reload(); return "waiting"; }
    await doJoin();
    return "joined";
  }, { silent: true });

  // Đang chờ: chủ trì cho vào → tự vào phòng
  React.useEffect(() => {
    if (waiting && r?.me?.state === "ready") { setWaiting(false); toast.push({ tone: "success", title: "Chủ trì đã cho bạn vào phòng" }); void doJoin(); }
    if (r?.me?.state === "in_room" && waiting) setWaiting(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [r?.me?.state, waiting]);

  React.useEffect(() => {
    if (enter.error) setErr(enter.error.message);
  }, [enter.error]);

  const closedReason = r && !r.join.open ? r.join.reason : null;
  const joinReason = !meetingId ? "Tạo cuộc họp trước khi tham gia" : room.loading && !r ? "Đang tải trạng thái phòng" : closedReason ? closedReason : waiting ? "Đang chờ người chủ trì cho vào" : recordingOn && !ack ? "Xác nhận đã biết cuộc họp đang ghi hình" : r?.me?.state === "in_room" ? null : null;
  const waitingList = r?.is_host ? r.participants.filter((p) => p.waiting) : [];

  return (
    <section aria-label="Sảnh chờ cuộc họp" className="rounded-lg border border-border bg-surface shadow-card">
      <header className="flex items-start gap-3 border-b border-border px-5 py-4">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-primary-soft text-primary"><Users className="h-5 w-5" aria-hidden /></span>
        <div>
          <h2 className="text-lg font-bold text-navy">Sảnh chờ cuộc họp</h2>
          <p className="text-[13px] text-muted">Người tham gia vào sảnh chờ và được chủ trì cho phép vào phòng họp.</p>
        </div>
      </header>
      <div className="space-y-4 px-5 py-4">
        <div className="space-y-1.5">
          <p className="text-[17px] font-bold text-navy">{preview.title || "Cuộc họp chưa đặt tên"}</p>
          <p className="flex items-center gap-2 text-sm text-text"><CalendarDays className="h-4 w-4 text-muted" aria-hidden />{preview.dateText}</p>
          <p className="flex items-center gap-2 text-sm text-text"><Clock className="h-4 w-4 text-muted" aria-hidden />{preview.timeText}</p>
          <p className="flex items-center gap-2 text-sm text-text"><Users className="h-4 w-4 text-muted" aria-hidden />{preview.count} người tham dự</p>
        </div>
        <div className="flex items-center justify-between gap-3 rounded-md bg-success-soft/70 px-3 py-2.5">
          <span className="text-sm font-semibold text-navy">Bật sảnh chờ</span>
          {onLobbyToggle ? <Toggle checked={lobbyEnabled} onChange={onLobbyToggle} label="Bật sảnh chờ" disabled={Boolean(lobbyToggleReason)} disabledReason={lobbyToggleReason ?? undefined} /> : <span className="text-sm font-semibold text-success">{lobbyEnabled ? "Đang bật" : "Đang tắt"}</span>}
        </div>
        {closedReason ? <Notice tone="warning" title="Không thể tham gia">{closedReason}</Notice> : null}
        <div>
          <h3 className="mb-2 text-sm font-bold text-navy">Kiểm tra thiết bị của bạn</h3>
          <DevicePanel dev={dev} />
        </div>
        <fieldset className="space-y-2 rounded-md border border-border p-3">
          <legend className="px-1 text-xs font-semibold text-muted">Khi vào phòng</legend>
          <Checkbox label="Bật micro" checked={micOn && dev.micStatus === "ok"} disabled={dev.micStatus !== "ok"} onChange={setMicOn} />
          <Checkbox label="Bật camera" checked={camOn && !audioOnly && dev.camStatus === "ok"} disabled={dev.camStatus !== "ok" || audioOnly} onChange={setCamOn} />
          <Checkbox label="Chế độ chỉ âm thanh" description="Dùng khi mạng yếu: tắt hình, giữ tiếng." checked={audioOnly} onChange={setAudioOnly} />
        </fieldset>
        {r?.recording.on && r.recording.notice && !r.me?.recording_acknowledged ? (
          <div className="rounded-md border border-danger/30 bg-danger-soft p-3">
            <p className="mb-1 flex items-center gap-2 text-sm font-bold text-danger"><Radio className="h-4 w-4" aria-hidden />Cuộc họp đang được ghi hình</p>
            <p className="mb-2 text-sm text-text">{r.recording.notice.text}{r.recording.notice.by ? ` Người bật: ${r.recording.notice.by}.` : ""}</p>
            <Checkbox label="Tôi đã hiểu cuộc họp đang được ghi hình" checked={ack} onChange={setAck} />
          </div>
        ) : null}
        {waiting ? (
          <p role="status" className="flex items-center gap-2 rounded-md bg-primary-soft px-3 py-2 text-sm font-medium text-primary"><Loader2 className="h-4 w-4 animate-spin" aria-hidden />Đang chờ người chủ trì cho bạn vào phòng. Trang tự vào khi được duyệt.</p>
        ) : null}
        {err ? <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">{err}</p> : null}
        {waitingList.length ? (
          <div className="rounded-md border border-border p-3">
            <p className="mb-2 text-sm font-semibold text-navy">Đang chờ vào phòng ({waitingList.length})</p>
            <ul className="space-y-1.5">{waitingList.map((p) => <li key={p.member_id} className="flex items-center gap-2 text-sm"><Avatar member={p.member} size={24} />{p.member?.display_name}</li>)}</ul>
            <p className="mt-2 text-xs text-muted">Vào phòng để cho từng người vào ở ngăn Người tham dự.</p>
          </div>
        ) : null}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-[auto_1fr]">
          <CheckAgainButton dev={dev} />
          {r?.me?.state === "in_room" ? (
            <Link href={`/meetings/${meetingId}/room`} className="inline-flex h-12 items-center justify-center gap-2 rounded-md bg-primary px-5 text-[15px] font-semibold text-white hover:bg-primary-strong"><Video className="h-5 w-5" aria-hidden />Quay lại phòng họp</Link>
          ) : (
            <Button variant="primary" size="lg" icon={<Video className="h-5 w-5" />} loading={enter.pending} disabledReason={joinReason} onClick={() => void enter.run()}>Tham gia ngay</Button>
          )}
        </div>
      </div>
    </section>
  );
}

/** Trang sảnh chờ riêng: /meetings/[id]/lobby. */
export function G4LobbyPage() {
  const params = useParams<{ id: string }>();
  const id = params.id;
  const state = useApi<RoomView>(`/meetings/${id}/room`);
  return (
    <div>
      <PageHeader title="Sảnh chờ" breadcrumb={[{ href: `/meetings/${id}`, label: "Cuộc họp" }, { href: `/meetings/${id}/lobby`, label: "Sảnh chờ" }]} />
      <ApiState state={state}>
        {(r) => <LobbyLayout id={id} r={r} />}
      </ApiState>
    </div>
  );
}

function LobbyLayout({ id, r }: { id: string; r: RoomView }) {
  const { files } = useFiles(r.meeting.file_ids);
  const toast = useToast();
  const toggle = useAction(async (key: string, v: boolean) => {
    const cur = await api.get<{ version: number }>(`/meetings/${id}`);
    return api.patch(`/meetings/${id}`, { expected_version: cur.data.version, lobby_enabled: v }, key);
  });
  const [lobby, setLobby] = React.useState(r.meeting.lobby_enabled);
  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,460px)]">
      <section className="rounded-lg border border-border bg-surface p-5 shadow-card">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted">{r.meeting.status_label}</p>
        <h2 className="mt-1 text-xl font-extrabold text-navy">{r.meeting.title}</h2>
        <p className="mt-2 text-sm text-text">{r.meeting.local.text}</p>
        <p className="text-sm text-muted">{r.meeting.location ?? (r.meeting.online ? "Phòng họp trực tuyến TAKI" : "")}{r.meeting.organizer ? ` · Chủ trì: ${r.meeting.organizer.display_name}` : ""}</p>
        {r.meeting.agenda.length ? (
          <div className="mt-4">
            <h3 className="mb-2 text-sm font-bold text-navy">Nội dung cuộc họp</h3>
            <ol className="space-y-1.5">{r.meeting.agenda.map((a, i) => <li key={i} className="flex gap-2 text-sm"><span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-primary-soft text-xs font-bold text-primary">{i + 1}</span><span className="pt-0.5">{a}</span></li>)}</ol>
          </div>
        ) : null}
        {files.length ? <div className="mt-4 space-y-2"><h3 className="text-sm font-bold text-navy">Tài liệu ({files.length})</h3>{files.map((f) => <FileChip key={f.id} file={f} />)}</div> : null}
        <div className="mt-4 flex flex-wrap items-center gap-2 text-sm text-muted">
          <Users className="h-4 w-4" aria-hidden />{r.counts.in_room} người trong phòng · {r.counts.invited} người được mời
        </div>
        <p className={cn("mt-4 text-xs text-muted")}>{r.media.note}</p>
      </section>
      <LobbyPanel
        meetingId={id}
        preview={{ title: r.meeting.title, dateText: `${r.meeting.local.weekday}, ${dmyOf(r.meeting.local.date)}`, timeText: `${r.meeting.local.start} - ${r.meeting.local.end} (${r.meeting.local.gmt})`, count: r.counts.invited }}
        lobbyEnabled={lobby}
        onLobbyToggle={r.is_host ? async (v) => { setLobby(v); if (await toggle.run(v)) toast.push({ tone: "success", title: v ? "Đã bật sảnh chờ" : "Đã tắt sảnh chờ" }); else setLobby(!v); } : undefined}
        lobbyToggleReason={r.meeting.status !== "scheduled" ? "Chỉ đổi khi cuộc họp chưa bắt đầu" : null}
      />
    </div>
  );
}
