"use client";
/**
 * S15 Chấm công di động: vị trí chỉ lấy khi bấm Vào ca/Ra ca (nêu mục đích trước), máy chủ tự tính vùng;
 * từ chối GPS / sai số lớn / mất mạng → vẫn ghi nhận và chuyển chờ xác minh, không kết luận gian lận;
 * hàng đợi ngoại tuyến giữ client_event_id, gửi lại nhiều lần được máy chủ dedupe, hiển thị "chờ đồng bộ" tới khi máy chủ xác nhận.
 * Sinh trắc học tắt; không theo dõi vị trí nền.
 */
import * as React from "react";
import Link from "next/link";
import { CalendarDays, Clock, Fingerprint, History, List, LogIn, LogOut, MapPin, MessageSquareText, Pencil, QrCode, RefreshCw, ShieldCheck, WifiOff } from "lucide-react";
import { Button, Card, DataTable, EmptyState, Field, Input, Modal, Notice, Select, StatusBadge, Textarea, Toggle, useToast, cn, type Column } from "@taki/design-system";
import { ApiState, MetaBar } from "@/components/page";
import { ApiError, api, newIdempotencyKey, useApi } from "@/lib/api";
import { useSession } from "@/lib/session";
import { date as fmtDate, dateTime, timeOf } from "@/lib/format";
import { GeofenceBadge, ProofBadge, fieldErr, isoVn, useServerClock } from "./g2-shared";

interface Site { id: string; code: string; name: string; radius_m: number | null; has_geofence: boolean; is_home: boolean; demo_location: { latitude: number; longitude: number; accuracy_m: number } | null }
interface Recent { id: string; occurred_at: string; received_at: string; business_date: string; direction: string; source: string; site_name: string | null; accuracy_m: number | null; distance_m: number | null; radius_m: number | null; geofence_result: string | null; proof_state: string; proof_label: string; review_reasons: string[]; offline: boolean; explanation: { id: string; status: string } | null }
interface SitesData {
  employee: { employment_id: string; employee_code: string; full_name: string; home_site_id: string | null; home_site_name: string | null };
  sites: Site[];
  policy: { version: string; purpose: string; continuous_tracking: boolean; biometric_enabled: boolean; accuracy_threshold_m: number; max_offline_hours: number; no_fraud_conclusion: string; qr: { available: boolean; reason: string } };
  today: { date: string; shift: { name: string; start_local: string; end_local: string } | null; events: Recent[]; next_action: "in" | "out" };
  recent: Recent[];
  needs_review: Recent[];
  explanations: { id: string; event_id: string | null; business_date: string; kind: string; kind_label: string; reason: string; status: string; created_at: string; decision_reason: string | null }[];
}
interface ServerResult { event_id: string; duplicate: boolean; proof_state: string; proof_label: string; geofence: { result: string | null; distance_m: number | null; accuracy_m: number | null; radius_m: number | null; threshold_m: number }; review_reasons: string[]; message: string; occurred_at: string }
interface QueueItem { client_event_id: string; idem: string; payload: Record<string, unknown>; state: "queued" | "sending" | "confirmed" | "failed"; queued_at: number; direction: "in" | "out"; server?: ServerResult; error?: string }

function vnWeekday(ms: number): string {
  const d = new Date(ms + 7 * 3_600_000).getUTCDay();
  return d === 0 ? "Chủ nhật" : `Thứ ${["", "Hai", "Ba", "Tư", "Năm", "Sáu", "Bảy"][d]}`;
}

const QKEY = (emp: string) => `taki_clock_queue_v1_${emp}`;

function loadQueue(emp: string): QueueItem[] {
  try {
    const raw = window.localStorage.getItem(QKEY(emp));
    const list = raw ? (JSON.parse(raw) as QueueItem[]) : [];
    // bỏ bản ghi đã được máy chủ xác nhận quá 1 ngày
    return list.filter((x) => x.state !== "confirmed" || Date.now() - x.queued_at < 86_400_000).map((x) => (x.state === "sending" ? { ...x, state: "queued" } : x));
  } catch {
    return [];
  }
}

function getPosition(): Promise<{ loc: { latitude: number; longitude: number; accuracy_m: number } | null; status: "granted" | "denied" | "unavailable" }> {
  return new Promise((resolve) => {
    if (typeof navigator === "undefined" || !navigator.geolocation) return resolve({ loc: null, status: "unavailable" });
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ loc: { latitude: p.coords.latitude, longitude: p.coords.longitude, accuracy_m: Math.round(p.coords.accuracy) }, status: "granted" }),
      (e) => resolve({ loc: null, status: e.code === 1 ? "denied" : "unavailable" }),
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 0 }
    );
  });
}

function ExplanationDialog({ open, onClose, candidates, preselect, today, onDone }: { open: boolean; onClose: () => void; candidates: Recent[]; preselect: string | null; today: string; onDone: () => void }) {
  const toast = useToast();
  const [f, setF] = React.useState({ event_id: "", business_date: today, kind: "location_unverified", reason: "", time: "" });
  const [err, setErr] = React.useState<ApiError | null>(null);
  const [pending, setPending] = React.useState(false);
  React.useEffect(() => { if (open) { setF({ event_id: preselect ?? candidates[0]?.id ?? "", business_date: today, kind: "location_unverified", reason: "", time: "" }); setErr(null); } }, [open, preselect, candidates, today]);
  const submit = async () => {
    setPending(true);
    setErr(null);
    try {
      const dateForTime = f.event_id ? candidates.find((c) => c.id === f.event_id)?.business_date ?? f.business_date : f.business_date;
      await api.post("/clock-explanations", { event_id: f.event_id || null, business_date: f.event_id ? undefined : f.business_date, kind: f.kind, reason: f.reason, proposed_time: f.time ? `${dateForTime}T${f.time}:00+07:00` : null }, newIdempotencyKey("cex"));
      toast.push({ tone: "success", title: "Đã gửi giải trình", detail: "Quản lý trực tiếp sẽ xem xét; đây không phải quy trình xử lý vi phạm." });
      onDone();
      onClose();
    } catch (e) {
      setErr(e as ApiError);
    } finally {
      setPending(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title="Gửi giải trình chấm công" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={pending} disabledReason={f.reason.trim().length < 10 ? "Nội dung giải trình tối thiểu 10 ký tự" : null} onClick={() => void submit()}>Gửi giải trình</Button></>}>
      <div className="space-y-4">
        <Field label="Lần chấm cần giải trình" htmlFor="cx-ev" error={fieldErr(err, "event_id")}>
          <Select id="cx-ev" value={f.event_id} onChange={(e) => setF((x) => ({ ...x, event_id: e.target.value }))}>
            <option value="">Không có lần chấm (giải trình theo ngày)</option>
            {candidates.map((c) => <option key={c.id} value={c.id}>{fmtDate(c.business_date)} {timeOf(c.occurred_at)} · {c.direction === "out" ? "Ra ca" : "Vào ca"} · {c.proof_label}</option>)}
          </Select>
        </Field>
        {!f.event_id ? <Field label="Ngày công" htmlFor="cx-date" required error={fieldErr(err, "business_date")}><Input id="cx-date" type="date" max={today} value={f.business_date} onChange={(e) => setF((x) => ({ ...x, business_date: e.target.value }))} /></Field> : null}
        <Field label="Lý do" htmlFor="cx-kind" required>
          <Select id="cx-kind" value={f.kind} onChange={(e) => setF((x) => ({ ...x, kind: e.target.value }))}>
            <option value="location_unverified">Vị trí chưa xác minh được (từ chối GPS, sai số lớn)</option>
            <option value="offline">Chấm khi mất mạng</option>
            <option value="device_issue">Thiết bị hoặc ứng dụng lỗi</option>
            <option value="other">Lý do khác</option>
          </Select>
        </Field>
        <Field label="Nội dung giải trình" htmlFor="cx-reason" required error={fieldErr(err, "reason")}><Textarea id="cx-reason" rows={3} value={f.reason} onChange={(e) => setF((x) => ({ ...x, reason: e.target.value }))} /></Field>
        <Field label="Giờ thực tế (nếu khác giờ đã ghi)" htmlFor="cx-time" hint="Tuỳ chọn, giờ Việt Nam" error={fieldErr(err, "proposed_time")}><Input id="cx-time" type="time" value={f.time} onChange={(e) => setF((x) => ({ ...x, time: e.target.value }))} /></Field>
        {err && !err.fieldErrors ? <Notice tone="danger" title={err.message}>Mã {err.code}</Notice> : null}
        <p className="text-xs text-muted">Thiếu hẳn giờ vào/ra trên bảng công thì dùng <Link href="/attendance/exceptions" className="text-primary hover:underline">đề nghị sửa công</Link>.</p>
      </div>
    </Modal>
  );
}

const historyCols: Column<Recent>[] = [
  { key: "date", header: "Ngày", cell: (r) => <span className="inline-flex items-center gap-1"><CalendarDays className="h-4 w-4 text-muted" aria-hidden />{fmtDate(r.business_date)}</span> },
  { key: "dir", header: "Loại", cell: (r) => (r.direction === "out" ? "Ra ca" : r.direction === "in" ? "Vào ca" : "Không rõ") },
  { key: "time", header: "Thời gian", cell: (r) => timeOf(r.occurred_at) },
  { key: "site", header: "Vị trí ghi nhận", cell: (r) => <span className="inline-flex items-center gap-1"><MapPin className="h-4 w-4 text-muted" aria-hidden />{r.source === "mobile" ? r.site_name ?? "N/A" : "Máy chấm công"}</span> },
  { key: "acc", header: "Sai số GPS", cell: (r) => (r.accuracy_m === null ? "N/A" : `${r.accuracy_m} m`) },
  { key: "proof", header: "Trạng thái", cell: (r) => <ProofBadge state={r.proof_state} /> }
];

export function ClockScreen() {
  const toast = useToast();
  const { session } = useSession();
  const state = useApi<SitesData>("/clock-sites");
  const clock = useServerClock();
  const [siteId, setSiteId] = React.useState<string>("");
  const [queue, setQueue] = React.useState<QueueItem[]>([]);
  const [simOffline, setSimOffline] = React.useState(false);
  const [demoLoc, setDemoLoc] = React.useState(false);
  const [phase, setPhase] = React.useState<"idle" | "locating" | "sending">("idle");
  const [last, setLast] = React.useState<{ geo: string | null; accuracy: number | null; text: string; tone: "success" | "warning" | "danger" | "info" } | null>(null);
  const [explain, setExplain] = React.useState<{ open: boolean; event: string | null }>({ open: false, event: null });
  const emp = state.data?.employee.employment_id ?? null;
  const isDemo = Boolean(session?.current?.tenant.is_demo);

  React.useEffect(() => { if (emp) setQueue(loadQueue(emp)); }, [emp]);
  React.useEffect(() => { if (state.data && !siteId) setSiteId(state.data.employee.home_site_id ?? state.data.sites[0]?.id ?? ""); }, [state.data, siteId]);
  const persist = React.useCallback((next: QueueItem[]) => {
    setQueue(next);
    if (emp) try { window.localStorage.setItem(QKEY(emp), JSON.stringify(next)); } catch { /* bộ nhớ trình duyệt bị chặn: hàng đợi chỉ giữ trong phiên */ }
  }, [emp]);
  const queueRef = React.useRef(queue);
  queueRef.current = queue;
  const update = React.useCallback((id: string, patch: Partial<QueueItem>) => {
    persist(queueRef.current.map((x) => (x.client_event_id === id ? { ...x, ...patch } : x)));
  }, [persist]);

  const offlineNow = () => simOffline || (typeof navigator !== "undefined" && navigator.onLine === false);

  const send = React.useCallback(async (item: QueueItem) => {
    update(item.client_event_id, { state: "sending", error: undefined });
    try {
      const r = await api.post<ServerResult>("/clock-events", item.payload, item.idem);
      update(item.client_event_id, { state: "confirmed", server: r.data });
      setLast({ geo: r.data.geofence.result, accuracy: r.data.geofence.accuracy_m, text: r.data.message, tone: r.data.proof_state === "verified" ? "success" : "warning" });
      state.reload();
    } catch (e) {
      if (e instanceof ApiError) {
        update(item.client_event_id, { state: "failed", error: `${e.message} (mã ${e.code})` });
        setLast({ geo: null, accuracy: null, text: e.message, tone: "danger" });
      } else {
        // Không tới được máy chủ: giữ trong hàng đợi, đánh dấu ngoại tuyến; client_event_id giữ nguyên nên gửi lại không tạo trùng
        update(item.client_event_id, { state: "queued", idem: newIdempotencyKey("clk"), payload: { ...item.payload, offline: true, client_queued_at: item.payload.client_queued_at ?? item.payload.occurred_at } });
        setLast({ geo: null, accuracy: null, text: "Chưa gửi được tới máy chủ; lần chấm nằm trong hàng đợi, chưa được xác nhận.", tone: "warning" });
      }
    }
  }, [state, update]);

  const flush = React.useCallback(async () => {
    if (offlineNow()) return;
    for (const it of queueRef.current.filter((x) => x.state === "queued")) await send(it); // eslint-disable-line no-await-in-loop
  }, [send, simOffline]); // eslint-disable-line react-hooks/exhaustive-deps

  React.useEffect(() => {
    const h = () => void flush();
    window.addEventListener("online", h);
    return () => window.removeEventListener("online", h);
  }, [flush]);

  const doClock = async (direction: "in" | "out") => {
    const d = state.data;
    if (!d) return;
    const site = d.sites.find((s) => s.id === siteId);
    if (!site) return;
    setPhase("locating");
    setLast({ geo: null, accuracy: null, text: "Đang lấy vị trí một lần cho lần chấm này...", tone: "info" });
    const pos = demoLoc && site.demo_location ? { loc: site.demo_location, status: "granted" as const } : await getPosition();
    const offline = offlineNow();
    const occurred = isoVn(Date.now() + clock.skew);
    const item: QueueItem = {
      client_event_id: (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`),
      idem: newIdempotencyKey("clk"),
      direction,
      queued_at: Date.now(),
      state: "queued",
      payload: { occurred_at: occurred, timezone: "Asia/Ho_Chi_Minh", site_id: site.id, direction: direction === "in" ? "IN" : "OUT", source: "mobile", location: pos.loc, location_status: pos.status, ...(offline ? { offline: true, client_queued_at: occurred } : {}) }
    };
    item.payload.client_event_id = item.client_event_id;
    persist([item, ...queueRef.current]);
    if (offline) {
      setPhase("idle");
      setLast({ geo: null, accuracy: pos.loc?.accuracy_m ?? null, text: "Đang ngoại tuyến: lần chấm được lưu trên máy, chờ đồng bộ. Máy chủ chưa xác nhận.", tone: "warning" });
      toast.push({ tone: "warning", title: "Đã lưu vào hàng đợi ngoại tuyến", detail: "Chưa được máy chủ xác nhận" });
      return;
    }
    setPhase("sending");
    await send(item);
    setPhase("idle");
  };

  return (
    <ApiState state={state}>
      {(d) => {
        const site = d.sites.find((s) => s.id === siteId) ?? d.sites[0];
        const pendingQ = queue.filter((x) => x.state !== "confirmed");
        const now = new Date(clock.now);
        const nowIso = now.toISOString();
        const busy = phase !== "idle";
        return (
          <div className="space-y-4">
            <MetaBar meta={state.meta} onRefresh={state.reload} />
            <div className="grid grid-cols-1 gap-5 xl:grid-cols-[400px_minmax(0,1fr)]">
              <section aria-label="Chấm công trên điện thoại" className="mx-auto w-full max-w-[400px] xl:rounded-[44px] xl:border-[10px] xl:border-navy xl:shadow-xl">
                <div className="overflow-hidden rounded-lg border border-border bg-surface xl:rounded-[34px] xl:border-0">
                  <div className="flex items-center justify-between px-6 pb-1 pt-3 text-xs font-semibold text-navy"><span>{timeOf(nowIso)}</span><span className="hidden h-5 w-24 rounded-full bg-navy xl:block" aria-hidden /><span aria-hidden>●●●</span></div>
                  <div className="space-y-4 p-4">
                    <div className="text-center">
                      <p className="flex items-center justify-center gap-2 font-bold text-navy"><span className="rounded bg-primary px-1.5 font-black text-white">T</span>TAKI PEOPLE OS</p>
                      <p className="mt-2 text-xl font-extrabold text-navy">Chấm công di động</p>
                      <p className="text-sm text-muted">Điểm danh tại nơi làm việc được phép</p>
                    </div>
                    <div className="flex items-center gap-3 rounded-lg bg-success-soft p-3">
                      <span className="flex h-10 w-10 items-center justify-center rounded-full bg-surface text-success" aria-hidden><ShieldCheck className="h-5 w-5" /></span>
                      <div className="min-w-0 text-sm"><p className="font-bold text-navy">{d.employee.employee_code}</p><p className="truncate text-muted">{d.employee.full_name}</p></div>
                    </div>
                    {d.sites.length > 1 ? (
                      <Field label="Nơi làm việc" htmlFor="ck-site"><Select id="ck-site" value={site?.id ?? ""} onChange={(e) => setSiteId(e.target.value)}>{d.sites.map((s) => <option key={s.id} value={s.id}>{s.name}{s.is_home ? " (nơi làm việc chính)" : ""}</option>)}</Select></Field>
                    ) : null}
                    <div className="rounded-lg border border-border p-4 text-center">
                      <p className="text-sm text-muted">{vnWeekday(now.getTime())}, {fmtDate(nowIso)}</p>
                      <p className="my-1 text-5xl font-extrabold tabular-nums text-navy" aria-live="off">{timeOf(nowIso)}</p>
                      {last?.geo ? <GeofenceBadge result={last.geo} /> : <StatusBadge tone="neutral" icon={<MapPin className="h-3.5 w-3.5" />}>Chưa lấy vị trí</StatusBadge>}
                      <p className="mt-2 text-xs text-muted">{d.today.shift ? `Ca hôm nay ${d.today.shift.start_local} - ${d.today.shift.end_local}` : "Hôm nay không có ca theo lịch đã công bố"}</p>
                    </div>
                    <ul className="space-y-1.5 rounded-lg bg-subtle p-3 text-sm">
                      <li className="flex justify-between gap-2"><span className="text-muted">Nơi làm việc</span><b className="text-navy">{site?.name ?? "N/A"}</b></li>
                      <li className="flex justify-between gap-2"><span className="text-muted">Sai số GPS lần chấm gần nhất</span><b className="text-navy">{last?.accuracy !== null && last?.accuracy !== undefined ? `${last.accuracy} m` : "N/A"}</b></li>
                      <li className="flex justify-between gap-2"><span className="text-muted">Bán kính khu vực</span><b className="text-navy">{site?.radius_m ? `${site.radius_m} m` : "Chưa cấu hình"}</b></li>
                    </ul>
                    <p className="text-xs text-muted">{d.policy.purpose}</p>
                    <div className="space-y-2">
                      <Button size="lg" variant={d.today.next_action === "in" ? "primary" : "secondary"} className="w-full" icon={<LogIn className="h-5 w-5" />} loading={busy && phase === "locating"} disabledReason={busy ? "Đang xử lý lần chấm trước" : site ? null : "Chưa có điểm làm việc"} onClick={() => void doClock("in")}>Vào ca</Button>
                      <Button size="lg" variant={d.today.next_action === "out" ? "primary" : "secondary"} className="w-full" icon={<LogOut className="h-5 w-5" />} disabledReason={busy ? "Đang xử lý lần chấm trước" : site ? null : "Chưa có điểm làm việc"} onClick={() => void doClock("out")}>Ra ca</Button>
                      <Button size="lg" variant="secondary" className="w-full" icon={<MessageSquareText className="h-5 w-5" />} onClick={() => setExplain({ open: true, event: d.needs_review[0]?.id ?? null })}>Gửi giải trình</Button>
                    </div>
                    <div aria-live="polite" className="min-h-[1.5rem]">{last ? <Notice tone={last.tone}>{last.text}</Notice> : null}</div>
                    {isDemo ? <Toggle checked={demoLoc} onChange={setDemoLoc} label="Dùng vị trí minh hoạ tại văn phòng (chỉ dữ liệu minh hoạ)" /> : null}
                  </div>
                </div>
              </section>
              <div className="min-w-0 space-y-5">
                <Card title="Chính sách vị trí và kiểm soát chấm công" icon={<MapPin className="h-5 w-5" />} actions={<StatusBadge tone="info" icon={<Fingerprint className="h-3.5 w-3.5" />}>Không dùng sinh trắc học</StatusBadge>}>
                  <div className="grid grid-cols-1 gap-4 lg:grid-cols-[220px_minmax(0,1fr)]">
                    <svg viewBox="0 0 220 160" role="img" aria-label={`Sơ đồ vùng chấm công bán kính ${site?.radius_m ?? "chưa cấu hình"} mét`} className="w-full rounded-lg bg-primary-soft">
                      <path d="M0 40 H220 M0 110 H220 M60 0 V160 M150 0 V160" stroke="currentColor" className="text-border" strokeWidth="6" />
                      <circle cx="110" cy="80" r="55" fill="currentColor" className="text-primary" fillOpacity="0.15" stroke="currentColor" strokeDasharray="5 4" strokeWidth="2" />
                      <circle cx="110" cy="76" r="7" fill="currentColor" className="text-primary" />
                      <text x="110" y="128" textAnchor="middle" fontSize="12" className="fill-current text-navy">Bán kính {site?.radius_m ?? "?"} m</text>
                    </svg>
                    <ul className="divide-y divide-border text-sm">
                      <li className="flex justify-between gap-2 py-2"><span>Nơi làm việc</span><b className="text-navy">{site?.name ?? "N/A"}</b></li>
                      <li className="flex justify-between gap-2 py-2"><span>Bán kính khu vực (geofence)</span><b className="text-navy">{site?.radius_m ? `${site.radius_m} m` : "Chưa cấu hình"}</b></li>
                      <li className="flex justify-between gap-2 py-2"><span>Ngưỡng sai số GPS</span><b className="text-navy">{d.policy.accuracy_threshold_m} m</b></li>
                      <li className="flex justify-between gap-2 bg-primary-soft/50 px-1 py-2"><span>Ghi nhận vị trí</span><b className="text-navy">Chỉ tại thời điểm chấm công</b></li>
                      <li className="flex justify-between gap-2 py-2"><span>Theo dõi vị trí liên tục</span><StatusBadge tone="neutral" icon={false}>{d.policy.continuous_tracking ? "Có" : "Không"}</StatusBadge></li>
                      <li className="flex justify-between gap-2 py-2"><span>Sinh trắc học (vân tay/khuôn mặt)</span><StatusBadge tone="neutral" icon={false}>{d.policy.biometric_enabled ? "Có" : "Không sử dụng (mặc định)"}</StatusBadge></li>
                    </ul>
                  </div>
                  <Notice tone="info" className="mt-4" title="Quy tắc hệ thống">Không theo dõi vị trí liên tục; vùng được máy chủ tính từ toạ độ, sai số và bán kính. {d.policy.no_fraud_conclusion}</Notice>
                </Card>
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  <div className="flex items-start gap-3 rounded-lg border border-border bg-surface p-4">
                    <QrCode className="h-8 w-8 shrink-0 text-success" aria-hidden />
                    <div className="min-w-0 flex-1"><p className="font-bold text-navy">Phương án thay thế: Quét QR</p><p className="text-sm text-muted">Dùng khi không xác định được vị trí hoặc ngoài khu vực cho phép.</p>
                      <Button size="sm" variant="secondary" className="mt-2" disabledReason={d.policy.qr.available ? null : d.policy.qr.reason}>Quét mã QR</Button></div>
                  </div>
                  <div className="flex items-start gap-3 rounded-lg border border-border bg-surface p-4">
                    <Pencil className="h-8 w-8 shrink-0 text-primary" aria-hidden />
                    <div className="min-w-0 flex-1"><p className="font-bold text-navy">Phương án thay thế: Chỉnh sửa giờ</p><p className="text-sm text-muted">Gửi đề nghị điều chỉnh giờ chấm công (kèm lý do, minh chứng).</p>
                      <Link href="/attendance/exceptions" className="mt-2 inline-block text-sm font-semibold text-primary hover:underline">Mở đề nghị sửa công</Link></div>
                  </div>
                </div>
                <Card title="Hàng đợi chấm công (ngoại tuyến)" icon={<List className="h-5 w-5" />} actions={<><StatusBadge tone={pendingQ.length ? "warning" : "neutral"}>Đang chờ: {pendingQ.filter((x) => x.state !== "failed").length}</StatusBadge><Button size="sm" variant="secondary" icon={<RefreshCw className="h-4 w-4" />} disabledReason={offlineNow() ? "Đang ngoại tuyến" : pendingQ.some((x) => x.state === "queued") ? null : "Không có lần chấm chờ gửi"} onClick={() => void flush()}>Gửi lại</Button></>}>
                  <div className="mb-3"><Toggle checked={simOffline} onChange={(v) => { setSimOffline(v); if (!v) setTimeout(() => void flush(), 0); }} label="Giả lập mất mạng (thử luồng ngoại tuyến)" /></div>
                  {queue.length ? (
                    <ul className="space-y-2 text-sm">
                      {queue.slice(0, 8).map((x) => (
                        <li key={x.client_event_id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border p-2">
                          <span className="inline-flex items-center gap-2">{x.state === "queued" ? <WifiOff className="h-4 w-4 text-warning" aria-hidden /> : <Clock className="h-4 w-4 text-muted" aria-hidden />}{dateTime(String(x.payload.occurred_at))} · {x.direction === "in" ? "Vào ca" : "Ra ca"}</span>
                          <span className="flex flex-wrap items-center gap-2">
                            {x.state === "confirmed" && x.server ? <><StatusBadge tone="success">Máy chủ đã xác nhận{x.server.duplicate ? " (đã có trước)" : ""}</StatusBadge><ProofBadge state={x.server.proof_state} /></> : x.state === "failed" ? <StatusBadge tone="danger" title={x.error}>Bị từ chối: {x.error}</StatusBadge> : <ProofBadge state={x.state === "sending" ? "sending" : "queued"} />}
                            {x.state === "confirmed" && x.server?.proof_state === "needs_review" ? <Button size="sm" variant="secondary" onClick={() => setExplain({ open: true, event: x.server!.event_id })}>Gửi giải trình</Button> : null}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : <EmptyState title="Không có lần chấm nào trong hàng đợi" description="Khi mất mạng, lần chấm được lưu tại đây với mã riêng và tự gửi lại khi có mạng." />}
                </Card>
                <Card title="Lịch sử chấm công gần đây" icon={<History className="h-5 w-5" />}>
                  <DataTable<Recent> columns={historyCols} rows={d.recent.slice(0, 20)} rowKey={(r) => r.id} dense empty={<EmptyState title="Chưa có lần chấm nào trong 14 ngày" />} mobileCard={(r) => <div className="flex items-center justify-between gap-2 text-sm"><span>{fmtDate(r.business_date)} · {r.direction === "out" ? "Ra" : "Vào"} {timeOf(r.occurred_at)}</span><ProofBadge state={r.proof_state} /></div>} />
                </Card>
                <Card id="giai-trinh" title="Giải trình của tôi" icon={<MessageSquareText className="h-5 w-5" />} actions={<Button size="sm" variant="secondary" onClick={() => setExplain({ open: true, event: d.needs_review[0]?.id ?? null })}>Gửi giải trình</Button>}>
                  {d.needs_review.length ? <Notice tone="warning" title={`${d.needs_review.length} lần chấm đang chờ xác minh vị trí`}>Bạn có thể gửi giải trình; đây không phải kết luận vi phạm.</Notice> : null}
                  {d.explanations.length ? (
                    <ul className="mt-3 space-y-2 text-sm">{d.explanations.map((x) => <li key={x.id} className="rounded-md border border-border p-2"><span className="flex justify-between gap-2"><b className="text-navy">{fmtDate(x.business_date)} · {x.kind_label}</b><StatusBadge tone={x.status === "accepted" ? "success" : x.status === "rejected" ? "danger" : "warning"}>{x.status === "accepted" ? "Được chấp nhận" : x.status === "rejected" ? "Chưa được chấp nhận" : "Đang chờ quản lý"}</StatusBadge></span><span className="block text-xs text-muted">{x.reason}{x.decision_reason ? ` · Phản hồi: ${x.decision_reason}` : ""}</span></li>)}</ul>
                  ) : <p className="mt-3 text-sm text-muted">Chưa có giải trình nào.</p>}
                </Card>
              </div>
            </div>
            <ExplanationDialog open={explain.open} onClose={() => setExplain({ open: false, event: null })} candidates={d.needs_review} preselect={explain.event} today={d.today.date} onDone={state.reload} />
          </div>
        );
      }}
    </ApiState>
  );
}
