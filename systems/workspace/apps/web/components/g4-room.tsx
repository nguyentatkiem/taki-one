"use client";
/**
 * M23 Phòng họp trực tuyến (+ bố cục điện thoại M37): camera/micro của chính mình bằng getUserMedia, chia sẻ màn hình bằng
 * getDisplayMedia; người khác hiển thị ô ảnh đại diện với trạng thái mic/cam từ server (thời gian thực). Ngăn phải:
 * Người tham dự | Chat (API tin nhắn G1 trên hội thoại kind 'meeting'). Thanh điều khiển: micro, camera, chia sẻ, giơ tay,
 * phản ứng, Khác (chỉ âm thanh, ghi hình, kết thúc), Rời cuộc họp. Âm thanh/hình ảnh người khác cần SFU (chưa kết nối).
 */
import * as React from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import {
  ArrowLeft, Hand, Headphones, Info, Loader2, MessageSquare, Mic, MicOff, MonitorUp, MoreHorizontal, PhoneOff, Radio, ScreenShareOff, Send, Smile, Square, Users, Video, VideoOff, Wifi, WifiOff
} from "lucide-react";
import { Button, ConfirmDialog, Drawer, Modal, Notice, cn, useToast } from "@taki/design-system";
import { api, ApiError, newIdempotencyKey, useAction, useApi } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useOnline, useRealtime, useRealtimeStatus } from "@/lib/realtime";
import { useChrome } from "./shell";
import { ApiState } from "./page";
import { Avatar, FileChip, useFiles, type MemberLite } from "./common";
import { RESPONSE_LABEL, VideoPreview, clockText, useServerClock, type Participant, type RoomView } from "./g4-common";

const EMOJIS = ["👍", "👏", "❤️", "😄", "🎉", "🤔"] as const;

interface FloatReaction { key: number; emoji: string; name: string }

export function G4RoomPage() {
  useChrome({ fullBleed: true, mobileTopBar: false, mobileBottomTabs: false });
  const params = useParams<{ id: string }>();
  const id = params.id;
  const state = useApi<RoomView>(`/meetings/${id}/room`);
  const [reactions, setReactions] = React.useState<FloatReaction[]>([]);
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  useRealtime(["meeting.updated", "resync"], (e) => {
    if (e.type === "meeting.updated" && e.data.meeting_id !== id) return;
    if (e.data.kind === "reaction") {
      const key = Date.now() + Math.random();
      setReactions((x) => [...x.slice(-6), { key, emoji: String(e.data.emoji), name: String(e.data.name ?? "") }]);
      setTimeout(() => setReactions((x) => x.filter((r) => r.key !== key)), 3500);
      return;
    }
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => state.reload(), 150);
  });
  return (
    <div className="taki-fill flex h-[100dvh] flex-col bg-bg md:h-[calc(100dvh-56px)]">
      <ApiState state={state} skeletonRows={8}>
        {(r) => (r.me?.state === "in_room" ? <Room r={r} reload={state.reload} reactions={reactions} /> : <Gate r={r} />)}
      </ApiState>
    </div>
  );
}

function Gate({ r }: { r: RoomView }) {
  return (
    <div className="m-auto w-full max-w-lg p-4">
      <div className="rounded-lg border border-border bg-surface p-6 text-center shadow-card">
        <span className="mx-auto mb-3 grid h-12 w-12 place-items-center rounded-full bg-primary-soft text-primary"><Video className="h-6 w-6" aria-hidden /></span>
        <h1 className="text-lg font-bold text-navy">{r.meeting.title}</h1>
        <p className="mt-1 text-sm text-muted">{r.meeting.local.text}</p>
        {r.join.open ? (
          <>
            <p className="mt-4 text-sm text-text">{r.me?.state === "waiting" ? "Bạn đang ở sảnh chờ, chờ người chủ trì cho vào." : "Bạn chưa vào phòng. Kiểm tra micro, camera ở sảnh chờ trước khi vào."}</p>
            <Link href={`/meetings/${r.meeting.id}/lobby`} className="mt-4 inline-flex h-11 items-center justify-center gap-2 rounded-md bg-primary px-5 text-sm font-semibold text-white hover:bg-primary-strong">Vào sảnh chờ</Link>
          </>
        ) : (
          <>
            <Notice tone={r.meeting.status === "cancelled" ? "danger" : "info"} className="mt-4 text-left">{r.join.reason}</Notice>
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              <Link href={`/meetings/${r.meeting.id}`} className="inline-flex h-10 items-center rounded-md border border-border-strong px-4 text-sm font-semibold text-navy hover:bg-subtle">Xem cuộc họp</Link>
              {r.meeting.status === "ended" ? <Link href={`/meetings/${r.meeting.id}/minutes`} className="inline-flex h-10 items-center rounded-md bg-primary px-4 text-sm font-semibold text-white hover:bg-primary-strong">Xem biên bản</Link> : null}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/** Lấy track thật cho micro/camera của chính mình theo trạng thái bật/tắt. */
function useLocalTrack(kind: "audio" | "video", on: boolean, onFail: (msg: string) => void) {
  const [stream, setStream] = React.useState<MediaStream | null>(null);
  const failRef = React.useRef(onFail);
  failRef.current = onFail;
  React.useEffect(() => {
    let alive = true;
    let s: MediaStream | null = null;
    if (on) {
      if (!navigator.mediaDevices?.getUserMedia) failRef.current("Trình duyệt không hỗ trợ truy cập thiết bị");
      else
        navigator.mediaDevices
          .getUserMedia(kind === "audio" ? { audio: true } : { video: { width: { ideal: 1280 }, height: { ideal: 720 } } })
          .then((x) => {
            if (!alive) { x.getTracks().forEach((t) => t.stop()); return; }
            s = x;
            setStream(x);
          })
          .catch((e: Error) => failRef.current(e?.name === "NotAllowedError" ? `Chưa được cấp quyền ${kind === "audio" ? "micro" : "camera"}` : `Không mở được ${kind === "audio" ? "micro" : "camera"}`));
    }
    return () => {
      alive = false;
      s?.getTracks().forEach((t) => t.stop());
      setStream(null);
    };
  }, [kind, on]);
  return stream;
}

function useLevel(stream: MediaStream | null): number {
  const [level, setLevel] = React.useState(0);
  React.useEffect(() => {
    if (!stream || !stream.getAudioTracks().length) { setLevel(0); return; }
    let raf = 0;
    let ctx: AudioContext | null = null;
    try {
      const C = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      ctx = new C();
      const an = ctx.createAnalyser();
      an.fftSize = 256;
      ctx.createMediaStreamSource(stream).connect(an);
      const buf = new Uint8Array(an.fftSize);
      let last = 0;
      const loop = (t: number) => {
        an.getByteTimeDomainData(buf);
        let sum = 0;
        for (const v of buf) sum += ((v - 128) / 128) ** 2;
        if (t - last > 120) { last = t; setLevel(Math.min(1, Math.sqrt(sum / buf.length) * 4)); }
        raf = requestAnimationFrame(loop);
      };
      raf = requestAnimationFrame(loop);
    } catch {
      /* bỏ qua */
    }
    return () => { cancelAnimationFrame(raf); void ctx?.close().catch(() => undefined); };
  }, [stream]);
  return level;
}

function Room({ r, reload, reactions }: { r: RoomView; reload: () => void; reactions: FloatReaction[] }) {
  const router = useRouter();
  const toast = useToast();
  const { me: meProfile } = useSession();
  const online = useOnline();
  const rt = useRealtimeStatus();
  const now = useServerClock(r.server_now);
  const me = r.me!;
  const id = r.meeting.id;
  const [panel, setPanel] = React.useState<"people" | "chat">("people");
  const [mobilePanel, setMobilePanel] = React.useState(false);
  const [moreOpen, setMoreOpen] = React.useState(false);
  const [reactOpen, setReactOpen] = React.useState(false);
  const [infoOpen, setInfoOpen] = React.useState(false);
  const [confirm, setConfirm] = React.useState<null | "record_on" | "record_off" | "end">(null);
  const [screen, setScreen] = React.useState<MediaStream | null>(null);
  const [unread, setUnread] = React.useState(0);

  const setState = useAction(async (key: string, patch: Record<string, boolean>) => api.post(`/meetings/${id}/room/state`, patch, key));
  const fail = React.useCallback((msg: string) => {
    toast.push({ tone: "warning", title: msg, detail: "Đã tắt thiết bị trên trạng thái phòng" });
    void api.post(`/meetings/${id}/room/state`, msg.includes("micro") ? { mic_on: false } : { cam_on: false }, newIdempotencyKey("st")).then(reload).catch(() => undefined);
  }, [id, reload, toast]);
  const mic = useLocalTrack("audio", me.mic_on, fail);
  const cam = useLocalTrack("video", me.cam_on && !me.audio_only, fail);
  const level = useLevel(mic);

  const toggle = async (patch: Record<string, boolean>) => { if (await setState.run(patch)) reload(); };
  const react = useAction(async (key: string, emoji: string) => api.post(`/meetings/${id}/react`, { emoji }, key));
  const present = useAction(async (key: string, on: boolean) => api.post(`/meetings/${id}/present`, { on }, key));
  const record = useAction(async (key: string, on: boolean) => api.post(`/meetings/${id}/recording`, { on }, key));
  const end = useAction(async (key: string) => api.post(`/meetings/${id}/end`, { expected_version: r.meeting.version }, key));
  const leave = useAction(async (key: string) => api.post(`/meetings/${id}/leave`, {}, key));

  const stopShare = React.useCallback(async (notify = true) => {
    setScreen((s) => { s?.getTracks().forEach((t) => t.stop()); return null; });
    if (notify) { await present.run(false); reload(); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reload]);
  const startShare = async () => {
    if (!navigator.mediaDevices?.getDisplayMedia) { toast.push({ tone: "warning", title: "Trình duyệt không hỗ trợ chia sẻ màn hình" }); return; }
    try {
      const s = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      s.getVideoTracks()[0]?.addEventListener("ended", () => void stopShare(true));
      if (!(await present.run(true))) { s.getTracks().forEach((t) => t.stop()); return; }
      setScreen(s);
      reload();
    } catch (e) {
      if ((e as Error)?.name !== "NotAllowedError") toast.push({ tone: "warning", title: "Không bắt đầu được chia sẻ màn hình" });
    }
  };
  // Người khác bắt đầu trình bày → dừng luồng màn hình của mình
  React.useEffect(() => {
    if (screen && r.presenter && r.presenter.member_id !== meProfile?.id) void stopShare(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [r.presenter?.member_id]);
  React.useEffect(() => () => { screen?.getTracks().forEach((t) => t.stop()); }, [screen]);

  // Thông báo khi bắt đầu ghi hình trong lúc đang ở phòng
  const prevRec = React.useRef(r.recording.on);
  React.useEffect(() => {
    if (!prevRec.current && r.recording.on) toast.push({ tone: "warning", title: "Cuộc họp bắt đầu được ghi hình", detail: r.recording.by ? `Người bật: ${r.recording.by.display_name}` : undefined });
    prevRec.current = r.recording.on;
  }, [r.recording.on, r.recording.by, toast]);

  const inRoom = r.participants.filter((p) => p.in_room);
  const waiting = r.participants.filter((p) => p.waiting);
  const elapsedFrom = r.recording.on && r.recording.started_at ? r.recording.started_at : r.meeting.started_at;
  const elapsed = elapsedFrom ? clockText(now - Date.parse(elapsedFrom)) : "00:00:00";
  const weak = !online || rt === "offline";
  const shareReason = !me.can_present ? "Chủ trì chưa cấp quyền trình bày cho bạn" : null;
  const iPresent = r.presenter?.member_id === meProfile?.id;

  const doLeave = async () => {
    screen?.getTracks().forEach((t) => t.stop());
    if (await leave.run()) router.push(`/meetings/${id}`);
  };

  const sidePanel = (
    <SidePanel r={r} panel={panel} setPanel={(p) => { setPanel(p); if (p === "chat") setUnread(0); }} onUnread={() => setUnread((n) => (panel === "chat" ? 0 : n + 1))} unread={unread} reload={reload} />
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Thanh trên */}
      <header className="flex items-center gap-2 border-b border-border bg-surface px-2 py-2 sm:px-4">
        <Link href={`/meetings/${id}`} className="grid h-11 w-11 shrink-0 place-items-center rounded-md hover:bg-subtle" aria-label="Quay lại trang cuộc họp"><ArrowLeft className="h-5 w-5" /></Link>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-[15px] font-bold text-navy sm:text-lg">{r.meeting.title}</h1>
          <p className="flex flex-wrap items-center gap-x-2 text-[12px] text-muted sm:text-[13px]">
            {r.recording.on ? <span className="flex items-center gap-1 font-semibold text-danger"><span className="h-2 w-2 animate-pulse rounded-full bg-danger" aria-hidden />Đang ghi hình</span> : <span>{r.meeting.status_label}</span>}
            <span className="tabular-nums" aria-label="Thời lượng">{elapsed}</span>
            <span>· {inRoom.length} người trong phòng</span>
            <span className={cn("hidden items-center gap-1 sm:flex", weak ? "text-warning" : "text-success")}>{weak ? <WifiOff className="h-3.5 w-3.5" aria-hidden /> : <Wifi className="h-3.5 w-3.5" aria-hidden />}{weak ? "Đang kết nối lại" : "Kết nối ổn định"}</span>
          </p>
        </div>
        <button type="button" onClick={() => setMobilePanel(true)} className="relative grid h-11 w-11 place-items-center rounded-md hover:bg-subtle lg:hidden" aria-label={`Người tham dự và chat (${inRoom.length})`}>
          <Users className="h-5 w-5" />
          {waiting.length || unread ? <span className="absolute right-1.5 top-1.5 h-2.5 w-2.5 rounded-full bg-danger" aria-hidden /> : null}
        </button>
        <button type="button" onClick={() => setInfoOpen(true)} className="grid h-11 w-11 place-items-center rounded-md hover:bg-subtle" aria-label="Thông tin cuộc họp"><Info className="h-5 w-5" /></button>
      </header>
      {weak ? (
        <div role="status" className="flex flex-wrap items-center gap-2 bg-warning-soft px-4 py-2 text-sm text-warning">
          <WifiOff className="h-4 w-4" aria-hidden />Mạng yếu hoặc mất kết nối: đang kết nối lại.
          {!me.audio_only ? <button type="button" className="font-semibold underline" onClick={() => void toggle({ audio_only: true })}>Chuyển sang chỉ âm thanh</button> : null}
        </div>
      ) : null}
      {r.recording.on ? <p className="bg-danger-soft px-4 py-1.5 text-[13px] text-danger"><Radio className="mr-1.5 inline h-3.5 w-3.5" aria-hidden />Cuộc họp đang được ghi hình và ghi âm{r.recording.by ? ` (bật bởi ${r.recording.by.display_name})` : ""}. Mọi người tham dự đã được thông báo.</p> : null}

      <div className="flex min-h-0 flex-1">
        {/* Sân khấu */}
        <main className="relative flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-y-auto p-2 sm:gap-3 sm:p-3">
          {r.presenter ? (
            <section aria-label="Vùng trình bày" className="relative min-h-[220px] flex-1 overflow-hidden rounded-lg bg-navy">
              {iPresent && screen ? (
                <VideoPreview stream={screen} mirrored={false} className="object-contain" label="Màn hình bạn đang chia sẻ" />
              ) : (
                <div className="grid h-full min-h-[220px] place-items-center p-6 text-center text-white">
                  <div>
                    <MonitorUp className="mx-auto mb-2 h-10 w-10 opacity-80" aria-hidden />
                    <p className="text-lg font-semibold">{r.presenter.member?.display_name ?? "Một người"} đang trình bày màn hình</p>
                    <p className="mt-1 text-sm text-white/75">{iPresent ? "Luồng màn hình đã dừng trên máy này. Bấm Chia sẻ màn hình để chia sẻ lại." : "Hình ảnh màn hình chia sẻ cần hạ tầng media (SFU) chưa kết nối trong bản demo."}</p>
                  </div>
                </div>
              )}
              <span className="absolute bottom-2 left-2 rounded bg-black/55 px-2 py-0.5 text-xs text-white">{r.presenter.member?.display_name} đang trình bày màn hình</span>
            </section>
          ) : null}
          <ul className={cn("grid gap-2 sm:gap-3", r.presenter ? "grid-cols-2 sm:grid-cols-4 xl:grid-cols-5" : "grid-cols-2 lg:grid-cols-3")} aria-label="Người trong phòng">
            {orderTiles(inRoom, meProfile?.id ?? "").slice(0, r.presenter ? 5 : 9).map((p) => (
              <li key={p.member_id}><Tile p={p} isMe={p.member_id === meProfile?.id} cam={p.member_id === meProfile?.id ? cam : null} level={p.member_id === meProfile?.id ? level : 0} small={Boolean(r.presenter)} /></li>
            ))}
            {inRoom.length > (r.presenter ? 5 : 9) ? (
              <li className="grid aspect-video place-items-center rounded-lg bg-navy/85 text-white"><span className="text-center"><Users className="mx-auto h-6 w-6" aria-hidden /><span className="text-sm font-semibold">+{inRoom.length - (r.presenter ? 5 : 9)} người khác</span></span></li>
            ) : null}
          </ul>
          <Notice tone="info" className="text-[13px]">{r.media.note}</Notice>
          <div className="pointer-events-none absolute bottom-4 left-4 flex flex-col gap-1" aria-live="polite">
            {reactions.map((x) => <span key={x.key} className="w-max rounded-full bg-surface/95 px-3 py-1 text-sm shadow-card">{x.emoji} <span className="text-muted">{x.name}</span></span>)}
          </div>
        </main>
        <aside className="hidden w-[340px] shrink-0 border-l border-border bg-surface lg:flex lg:flex-col">{sidePanel}</aside>
      </div>

      {/* Thanh điều khiển */}
      <nav aria-label="Điều khiển cuộc họp" className="border-t border-border bg-navy px-2 pb-[max(8px,env(safe-area-inset-bottom))] pt-2 text-white sm:px-4">
        <ul className="mx-auto flex max-w-4xl items-stretch justify-between gap-1 sm:justify-center sm:gap-2">
          <Ctrl label={me.mic_on ? "Tắt micro" : "Bật micro"} short={me.mic_on ? "Tắt mic" : "Bật mic"} active={me.mic_on} onClick={() => void toggle({ mic_on: !me.mic_on })} icon={me.mic_on ? <Mic className="h-5 w-5" /> : <MicOff className="h-5 w-5" />} />
          <Ctrl label={me.cam_on ? "Tắt camera" : "Bật camera"} short={me.cam_on ? "Tắt camera" : "Bật camera"} active={me.cam_on && !me.audio_only} disabledReason={me.audio_only ? "Đang ở chế độ chỉ âm thanh" : null} onClick={() => void toggle({ cam_on: !me.cam_on })} icon={me.cam_on && !me.audio_only ? <Video className="h-5 w-5" /> : <VideoOff className="h-5 w-5" />} />
          <Ctrl label={iPresent ? "Dừng chia sẻ màn hình" : "Chia sẻ màn hình"} short={iPresent ? "Dừng chia sẻ" : "Chia sẻ"} active={iPresent} disabledReason={iPresent ? null : shareReason} onClick={() => void (iPresent ? stopShare(true) : startShare())} icon={iPresent ? <ScreenShareOff className="h-5 w-5" /> : <MonitorUp className="h-5 w-5" />} />
          <Ctrl className="hidden sm:flex" label={me.hand_raised ? "Hạ tay" : "Giơ tay"} short={me.hand_raised ? "Hạ tay" : "Giơ tay"} active={me.hand_raised} onClick={() => void toggle({ hand_raised: !me.hand_raised })} icon={<Hand className="h-5 w-5" />} />
          <li className="relative hidden sm:block">
            <CtrlButton label="Phản ứng" short="Phản ứng" onClick={() => setReactOpen((x) => !x)} icon={<Smile className="h-5 w-5" />} expanded={reactOpen} />
            {reactOpen ? (
              <div role="menu" className="absolute bottom-full left-1/2 mb-2 flex -translate-x-1/2 gap-1 rounded-full bg-surface p-1.5 shadow-lg">
                {EMOJIS.map((e) => <button key={e} type="button" role="menuitem" className="grid h-10 w-10 place-items-center rounded-full text-xl hover:bg-subtle" aria-label={`Gửi phản ứng ${e}`} onClick={() => { setReactOpen(false); void react.run(e); }}>{e}</button>)}
              </div>
            ) : null}
          </li>
          <li className="relative">
            <CtrlButton label="Khác" short="Khác" onClick={() => setMoreOpen((x) => !x)} icon={<MoreHorizontal className="h-5 w-5" />} expanded={moreOpen} />
            {moreOpen ? (
              <div role="menu" className="absolute bottom-full right-0 z-30 mb-2 w-64 rounded-lg border border-border bg-surface p-1 text-sm text-text shadow-lg sm:left-1/2 sm:right-auto sm:-translate-x-1/2">
                <MenuItem icon={<Hand className="h-4 w-4" />} className="sm:hidden" onClick={() => { setMoreOpen(false); void toggle({ hand_raised: !me.hand_raised }); }}>{me.hand_raised ? "Hạ tay" : "Giơ tay"}</MenuItem>
                <div className="flex gap-1 px-2 py-1.5 sm:hidden">{EMOJIS.map((e) => <button key={e} type="button" className="grid h-9 w-9 place-items-center rounded-full text-lg hover:bg-subtle" aria-label={`Gửi phản ứng ${e}`} onClick={() => { setMoreOpen(false); void react.run(e); }}>{e}</button>)}</div>
                <MenuItem icon={<Headphones className="h-4 w-4" />} onClick={() => { setMoreOpen(false); void toggle({ audio_only: !me.audio_only }); }}>{me.audio_only ? "Tắt chế độ chỉ âm thanh" : "Chế độ chỉ âm thanh (mạng yếu)"}</MenuItem>
                <MenuItem icon={<MessageSquare className="h-4 w-4" />} className="lg:hidden" onClick={() => { setMoreOpen(false); setPanel("chat"); setMobilePanel(true); }}>Chat{unread ? ` (${unread} mới)` : ""}</MenuItem>
                <MenuItem icon={<Users className="h-4 w-4" />} className="lg:hidden" onClick={() => { setMoreOpen(false); setPanel("people"); setMobilePanel(true); }}>Người tham dự ({inRoom.length})</MenuItem>
                {r.can_record ? <MenuItem icon={<Radio className="h-4 w-4 text-danger" />} onClick={() => { setMoreOpen(false); setConfirm(r.recording.on ? "record_off" : "record_on"); }}>{r.recording.on ? "Tắt ghi hình" : "Bật ghi hình"}</MenuItem> : <p className="px-3 py-2 text-xs text-muted">Chỉ chủ trì hoặc người có quyền ghi hình mới bật ghi hình.</p>}
                {r.is_host ? <p className="px-3 pt-1 text-xs text-muted">Quyền trình bày: cấp ở ngăn Người tham dự.</p> : null}
                <MenuItem icon={<Info className="h-4 w-4" />} onClick={() => { setMoreOpen(false); setInfoOpen(true); }}>Thông tin cuộc họp</MenuItem>
                {r.is_host ? <MenuItem icon={<Square className="h-4 w-4 text-danger" />} onClick={() => { setMoreOpen(false); setConfirm("end"); }}>Kết thúc cuộc họp cho mọi người</MenuItem> : null}
              </div>
            ) : null}
          </li>
          <li className="flex">
            <button type="button" onClick={() => void doLeave()} disabled={leave.pending} className="flex min-h-[52px] flex-col items-center justify-center gap-0.5 rounded-lg bg-danger px-3 text-[11px] font-semibold text-white hover:brightness-95 sm:flex-row sm:gap-2 sm:px-5 sm:text-sm" aria-label="Rời cuộc họp">
              {leave.pending ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden /> : <PhoneOff className="h-5 w-5" aria-hidden />}
              <span>Rời cuộc họp</span>
            </button>
          </li>
        </ul>
      </nav>

      <Drawer open={mobilePanel} onClose={() => setMobilePanel(false)} title={panel === "chat" ? "Chat cuộc họp" : "Người tham dự"} width={420}>
        <div className="-mx-5 -my-4 flex h-[calc(100dvh-80px)] flex-col">{sidePanel}</div>
      </Drawer>
      <InfoModal r={r} open={infoOpen} onClose={() => setInfoOpen(false)} />
      <ConfirmDialog open={confirm === "record_on"} onClose={() => setConfirm(null)} title="Bật ghi hình cuộc họp?" confirmLabel="Bật ghi hình" tone="danger" loading={record.pending}
        description="Mọi người trong phòng sẽ thấy thông báo đang ghi hình; người vào sau phải xác nhận trước khi vào. Bản ghi và transcript chỉ người tham dự được xem theo chính sách lưu trữ."
        onConfirm={async () => { if (await record.run(true)) { setConfirm(null); reload(); } }} />
      <ConfirmDialog open={confirm === "record_off"} onClose={() => setConfirm(null)} title="Tắt ghi hình?" confirmLabel="Tắt ghi hình" loading={record.pending} description="Bản ghi đến thời điểm này được giữ theo chính sách lưu trữ." onConfirm={async () => { if (await record.run(false)) { setConfirm(null); reload(); } }} />
      <ConfirmDialog open={confirm === "end"} onClose={() => setConfirm(null)} title="Kết thúc cuộc họp cho mọi người?" confirmLabel="Kết thúc cuộc họp" tone="danger" loading={end.pending}
        description="Mọi người sẽ rời phòng; ghi hình (nếu có) dừng lại. Sau đó bạn có thể lập biên bản."
        onConfirm={async () => { screen?.getTracks().forEach((t) => t.stop()); if (await end.run()) router.push(`/meetings/${id}/minutes`); }} />
    </div>
  );
}

function orderTiles(list: Participant[], meId: string): Participant[] {
  return [...list].sort((a, b) => Number(b.member_id === meId) - Number(a.member_id === meId) || Number(b.presenting) - Number(a.presenting) || Number(Boolean(b.hand_raised_at)) - Number(Boolean(a.hand_raised_at)));
}

function Tile({ p, isMe, cam, level, small }: { p: Participant; isMe: boolean; cam: MediaStream | null; level: number; small?: boolean }) {
  const showVideo = isMe && cam && p.cam_on;
  return (
    <div className={cn("relative aspect-video overflow-hidden rounded-lg bg-navy text-white", isMe && level > 0.08 && p.mic_on ? "ring-2 ring-success" : "", p.hand_raised_at && "ring-2 ring-warning")}>
      {showVideo ? <VideoPreview stream={cam} label="Camera của bạn" /> : (
        <div className="grid h-full place-items-center">
          <span className="flex flex-col items-center gap-1">
            <Avatar member={p.member} size={small ? 40 : 64} />
            {!isMe && p.cam_on ? <span className="rounded bg-white/15 px-1.5 text-[11px] text-white/85">Camera bật (cần SFU để xem)</span> : null}
            {p.audio_only ? <span className="rounded bg-white/15 px-1.5 text-[11px] text-white/85">Chỉ âm thanh</span> : null}
          </span>
        </div>
      )}
      <span className="absolute bottom-1.5 left-1.5 flex max-w-[85%] items-center gap-1 rounded bg-black/55 px-1.5 py-0.5 text-[12px]">
        {p.mic_on ? <Mic className="h-3.5 w-3.5 shrink-0" aria-label="Micro bật" /> : <MicOff className="h-3.5 w-3.5 shrink-0 text-danger-soft" aria-label="Micro tắt" />}
        <span className="truncate">{p.member?.display_name}{isMe ? " (Bạn)" : ""}</span>
      </span>
      <span className="absolute right-1.5 top-1.5 flex gap-1">
        {p.is_host ? <span className="rounded bg-primary px-1.5 text-[11px] font-semibold">Chủ trì</span> : null}
        {p.hand_raised_at ? <span className="grid h-6 w-6 place-items-center rounded-full bg-warning" title="Đang giơ tay"><Hand className="h-3.5 w-3.5" aria-label="Đang giơ tay" /></span> : null}
        {p.presenting ? <span className="grid h-6 w-6 place-items-center rounded-full bg-success" title="Đang trình bày"><MonitorUp className="h-3.5 w-3.5" aria-label="Đang trình bày" /></span> : null}
      </span>
    </div>
  );
}

function CtrlButton({ label, short, onClick, icon, active, disabledReason, expanded }: { label: string; short: string; onClick: () => void; icon: React.ReactNode; active?: boolean; disabledReason?: string | null; expanded?: boolean }) {
  return (
    <span className="group/ctl relative flex">
      <button type="button" onClick={onClick} disabled={Boolean(disabledReason)} aria-label={label} aria-pressed={active === undefined ? undefined : active} aria-expanded={expanded} title={disabledReason ?? label}
        className={cn("flex min-h-[52px] min-w-[56px] flex-col items-center justify-center gap-0.5 rounded-lg px-2 text-[11px] font-medium hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-50 sm:min-w-[72px] sm:text-[12px]", active && "bg-white/15")}>
        {icon}
        <span className="whitespace-nowrap">{short}</span>
      </button>
      {disabledReason ? <span role="tooltip" className="pointer-events-none absolute bottom-full left-1/2 z-40 mb-1 hidden w-max max-w-[220px] -translate-x-1/2 rounded-md bg-surface px-2 py-1 text-xs text-navy shadow group-hover/ctl:block group-focus-within/ctl:block">{disabledReason}</span> : null}
    </span>
  );
}

function Ctrl(props: { label: string; short: string; onClick: () => void; icon: React.ReactNode; active?: boolean; disabledReason?: string | null; className?: string }) {
  return <li className={cn("flex", props.className)}><CtrlButton {...props} /></li>;
}

function MenuItem({ icon, children, onClick, className }: { icon: React.ReactNode; children: React.ReactNode; onClick: () => void; className?: string }) {
  return <button type="button" role="menuitem" onClick={onClick} className={cn("flex min-h-[44px] w-full items-center gap-2.5 rounded-md px-3 text-left hover:bg-subtle", className)}>{icon}<span>{children}</span></button>;
}

function SidePanel({ r, panel, setPanel, unread, onUnread, reload }: { r: RoomView; panel: "people" | "chat"; setPanel: (p: "people" | "chat") => void; unread: number; onUnread: () => void; reload: () => void }) {
  const inRoom = r.participants.filter((p) => p.in_room).length;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div role="tablist" className="flex border-b border-border">
        {([["people", `Người tham dự (${inRoom})`], ["chat", `Chat${unread ? ` (${unread})` : ""}`]] as const).map(([k, l]) => (
          <button key={k} type="button" role="tab" aria-selected={panel === k} onClick={() => setPanel(k)} className={cn("h-12 flex-1 border-b-2 text-sm font-semibold", panel === k ? "border-primary text-primary" : "border-transparent text-muted hover:text-navy")}>{l}</button>
        ))}
      </div>
      <div className={cn("min-h-0 flex-1 flex-col", panel === "people" ? "flex" : "hidden")}><People r={r} reload={reload} /></div>
      <div className={cn("min-h-0 flex-1 flex-col", panel === "chat" ? "flex" : "hidden")}><RoomChat conversationId={r.room_conversation_id} onIncoming={onUnread} /></div>
    </div>
  );
}

function People({ r, reload }: { r: RoomView; reload: () => void }) {
  const { me } = useSession();
  const toast = useToast();
  const admit = useAction(async (key: string, body: Record<string, unknown>) => api.post(`/meetings/${r.meeting.id}/admit`, body, key));
  const perm = useAction(async (key: string, memberId: string, can: boolean) => api.post(`/meetings/${r.meeting.id}/permissions`, { member_id: memberId, can_present: can }, key));
  const waiting = r.participants.filter((p) => p.waiting);
  const inRoom = r.participants.filter((p) => p.in_room);
  const absent = r.participants.filter((p) => !p.in_room && !p.waiting);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-3">
      {waiting.length ? (
        <section className="mb-4 rounded-md border border-warning/40 bg-warning-soft p-2.5" aria-label="Đang chờ vào phòng">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <p className="text-sm font-semibold text-warning">Đang chờ ở sảnh ({waiting.length})</p>
            {r.is_host && waiting.length > 1 ? <Button size="sm" variant="primary" loading={admit.pending} onClick={async () => { if (await admit.run({ all: true })) { toast.push({ tone: "success", title: "Đã cho tất cả vào phòng" }); reload(); } }}>Cho tất cả vào</Button> : null}
          </div>
          <ul className="space-y-1.5">
            {waiting.map((p) => (
              <li key={p.member_id} className="flex items-center gap-2 text-sm">
                <Avatar member={p.member} size={28} />
                <span className="min-w-0 flex-1 truncate font-medium text-navy">{p.member?.display_name}</span>
                {r.is_host ? <Button size="sm" loading={admit.pending} onClick={async () => { if (await admit.run({ member_id: p.member_id })) reload(); }}>Cho vào</Button> : <span className="text-xs text-muted">Chờ chủ trì</span>}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted">Trong phòng ({inRoom.length})</p>
      <ul className="mb-4 space-y-1">
        {inRoom.map((p) => (
          <li key={p.member_id} className="flex items-center gap-2 rounded-md px-1.5 py-1.5 hover:bg-subtle">
            <Avatar member={p.member} size={32} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium text-navy">{p.member?.display_name}{p.member_id === me?.id ? " (Bạn)" : ""}</span>
              <span className="block truncate text-[12px] text-muted">{[p.is_host ? "Chủ trì" : null, p.presenting ? "Đang trình bày" : p.can_present && !p.is_host ? "Được trình bày" : null, p.audio_only ? "Chỉ âm thanh" : null].filter(Boolean).join(" · ") || p.member?.title}</span>
            </span>
            {p.hand_raised_at ? <Hand className="h-4 w-4 text-warning" aria-label="Đang giơ tay" /> : null}
            {p.mic_on ? <Mic className="h-4 w-4 text-success" aria-label="Micro bật" /> : <MicOff className="h-4 w-4 text-muted" aria-label="Micro tắt" />}
            {p.cam_on ? <Video className="h-4 w-4 text-success" aria-label="Camera bật" /> : <VideoOff className="h-4 w-4 text-muted" aria-label="Camera tắt" />}
            {r.is_host && !p.is_host ? (
              <button type="button" disabled={perm.pending} onClick={async () => { if (await perm.run(p.member_id, !p.can_present)) { toast.push({ tone: "success", title: p.can_present ? `Đã thu quyền trình bày của ${p.member?.display_name}` : `Đã cấp quyền trình bày cho ${p.member?.display_name}` }); reload(); } }}
                className={cn("rounded-md border px-2 py-1 text-[11px] font-semibold", p.can_present ? "border-border-strong text-muted hover:bg-subtle" : "border-primary text-primary hover:bg-primary-soft")} aria-label={p.can_present ? `Thu quyền trình bày của ${p.member?.display_name}` : `Cấp quyền trình bày cho ${p.member?.display_name}`}>
                {p.can_present ? "Thu quyền" : "Cho trình bày"}
              </button>
            ) : null}
          </li>
        ))}
      </ul>
      {absent.length ? (
        <>
          <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted">Chưa vào phòng ({absent.length})</p>
          <ul className="space-y-1">
            {absent.map((p) => (
              <li key={p.member_id} className="flex items-center gap-2 px-1.5 py-1 text-sm">
                <Avatar member={p.member} size={28} />
                <span className="min-w-0 flex-1 truncate text-text">{p.member?.display_name}</span>
                <span className={cn("text-[12px]", p.response === "declined" ? "text-danger" : p.response === "accepted" ? "text-success" : "text-muted")}>{RESPONSE_LABEL[p.response] ?? p.response}</span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}

interface ChatMsg { id: string; seq: number; sender?: MemberLite | null; sender_member_id?: string | null; body: string | null; created_at: string; kind?: string; status?: string | null; mine?: boolean; recalled?: boolean }

/** Chat của phòng họp: dùng API tin nhắn của G1 trên hội thoại kind 'meeting'. Nội dung hiển thị dạng văn bản thuần. */
function RoomChat({ conversationId, onIncoming }: { conversationId: string | null; onIncoming: () => void }) {
  const { me } = useSession();
  const state = useApi<{ items: ChatMsg[]; has_more: boolean }>(conversationId ? `/conversations/${conversationId}/messages?limit=60` : null);
  const [text, setText] = React.useState("");
  const listRef = React.useRef<HTMLOListElement>(null);
  useRealtime(["message.created", "message.updated", "resync"], (e) => {
    if (e.type !== "resync" && e.data.conversation_id !== conversationId) return;
    state.reload();
    if (e.type === "message.created" && e.data.sender_member_id && e.data.sender_member_id !== me?.id) onIncoming();
  });
  const send = useAction(async (key: string, body: string) => api.post(`/conversations/${conversationId}/messages`, { client_msg_id: newIdempotencyKey("cm"), body }, key));
  const items = [...(state.data?.items ?? [])].sort((a, b) => Number(a.seq) - Number(b.seq));
  React.useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [items.length]);
  if (!conversationId) return <p className="p-4 text-sm text-muted">Chat của phòng họp sẽ mở khi có người vào phòng.</p>;
  const err = state.error as ApiError | null;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {err ? (
        <div className="p-4 text-sm"><Notice tone="warning" title="Chưa tải được chat">{err.message} (mã {err.code}).</Notice><Button size="sm" className="mt-2" onClick={state.reload}>Thử lại</Button></div>
      ) : (
        <ol ref={listRef} className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3" aria-live="polite" aria-label="Tin nhắn trong cuộc họp">
          {state.loading && !state.data ? <li className="text-sm text-muted">Đang tải tin nhắn…</li> : null}
          {items.map((m) => {
            const system = m.kind === "system" || !(m.sender ?? m.sender_member_id);
            const mine = m.mine ?? (m.sender?.id ?? m.sender_member_id) === me?.id;
            if (system) return <li key={m.id} className="text-center text-[12px] text-muted">{m.body}</li>;
            return (
              <li key={m.id} className={cn("flex gap-2", mine && "flex-row-reverse")}>
                {!mine ? <Avatar member={m.sender ?? null} size={28} /> : null}
                <div className={cn("max-w-[80%] rounded-lg px-3 py-2 text-sm", mine ? "bg-primary-soft text-navy" : "bg-subtle text-text")}>
                  {!mine ? <p className="text-[12px] font-semibold text-navy">{m.sender?.display_name}</p> : null}
                  <p className={cn("whitespace-pre-wrap break-words", m.body === null && "italic text-muted")}>{m.body ?? "Tin nhắn đã được thu hồi"}</p>
                  <p className="mt-0.5 text-right text-[11px] text-muted">{new Date(m.created_at).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" })}</p>
                </div>
              </li>
            );
          })}
          {!state.loading && !items.length ? <li className="text-center text-sm text-muted">Chưa có tin nhắn trong cuộc họp.</li> : null}
        </ol>
      )}
      <form className="flex items-center gap-2 border-t border-border p-2" onSubmit={async (e) => { e.preventDefault(); const b = text.trim(); if (!b) return; if (await send.run(b)) { setText(""); state.reload(); } }}>
        <label htmlFor="room-chat" className="sr-only">Nhập tin nhắn</label>
        <input id="room-chat" value={text} onChange={(e) => setText(e.target.value)} maxLength={4000} placeholder="Nhập tin nhắn…" className="h-11 min-w-0 flex-1 rounded-md border border-border-strong px-3 text-sm focus:border-primary focus:outline-none" />
        <Button type="submit" variant="primary" icon={<Send className="h-4 w-4" />} loading={send.pending} disabledReason={!text.trim() ? "Nhập nội dung" : null} aria-label="Gửi tin nhắn">Gửi</Button>
      </form>
    </div>
  );
}

function InfoModal({ r, open, onClose }: { r: RoomView; open: boolean; onClose: () => void }) {
  const { files } = useFiles(open ? r.meeting.file_ids : []);
  return (
    <Modal open={open} onClose={onClose} title="Thông tin cuộc họp" size="md">
      <div className="space-y-3 text-sm">
        <p className="font-semibold text-navy">{r.meeting.title}</p>
        <p>{r.meeting.local.text}</p>
        <p className="text-muted">{r.meeting.location ?? "Phòng họp trực tuyến TAKI"}{r.meeting.organizer ? ` · Chủ trì: ${r.meeting.organizer.display_name}` : ""}</p>
        {r.meeting.agenda.length ? <ol className="list-decimal space-y-1 pl-5">{r.meeting.agenda.map((a, i) => <li key={i}>{a}</li>)}</ol> : null}
        {files.map((f) => <FileChip key={f.id} file={f} />)}
        <Notice tone="info">{r.media.note}</Notice>
      </div>
    </Modal>
  );
}
