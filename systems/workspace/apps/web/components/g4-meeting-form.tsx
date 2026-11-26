"use client";
/**
 * M22 Tạo cuộc họp (bước 1 Thiết lập, bước 2 Sảnh chờ & tham gia). Tự điền người tham gia từ ?conversation= (API thành viên
 * hội thoại của G1) hoặc ?attendees=; người tạo kiểm tra lại danh sách. Cảnh báo trùng giờ theo rảnh/bận (không lộ tên lịch);
 * máy chủ báo trùng → người tạo chọn đổi giờ hoặc vẫn tạo (force).
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, ArrowLeft, Check, Paperclip, Repeat, Users } from "lucide-react";
import { Button, ConfirmDialog, Field, Input, Notice, Select, Textarea, Toggle, cn, useToast } from "@taki/design-system";
import { addDays } from "@taki/domain";
import { api, ApiError, useAction } from "@/lib/api";
import { useSession } from "@/lib/session";
import { DropZone, FileChip, MemberPicker, UploadQueue, useFiles, useUploader, type MemberLite } from "./common";
import { LobbyPanel } from "./g4-lobby";
import { TimezoneSelect, dmyOf, localDate, localHm, toUtcIso, type MeetingDetail } from "./g4-common";

interface Conflict { member: MemberLite | null; busy: { start_at: string; end_at: string; label: string }[] }

function parseAgenda(text: string): string[] {
  return text.split("\n").map((l) => l.replace(/^\s*(\d+[.)]|[-•*])\s*/, "").trim()).filter(Boolean).slice(0, 30);
}

function nextSlot(nowIso: string, tz: string): { date: string; start: string; end: string } {
  const now = Date.parse(nowIso);
  const t = Math.ceil((now + 15 * 60_000) / (30 * 60_000)) * 30 * 60_000;
  const date = localDate(t, tz);
  const start = localHm(t, tz);
  const [h, m] = start.split(":").map(Number);
  const endMin = Math.min(h * 60 + m + 60, 23 * 60 + 59);
  return { date, start, end: `${String(Math.floor(endMin / 60)).padStart(2, "0")}:${String(endMin % 60).padStart(2, "0")}` };
}

export function G4MeetingCreate() {
  const { me, session } = useSession();
  const router = useRouter();
  const toast = useToast();
  const tzDefault = me?.timezone ?? "Asia/Ho_Chi_Minh";
  const [title, setTitle] = React.useState("");
  const [people, setPeople] = React.useState<MemberLite[]>([]);
  const [group, setGroup] = React.useState<{ id: string; name: string; count: number } | null>(null);
  const [tz, setTz] = React.useState(tzDefault);
  const [date, setDate] = React.useState("");
  const [start, setStart] = React.useState("09:00");
  const [end, setEnd] = React.useState("10:00");
  const [repeat, setRepeat] = React.useState(false);
  const [recurrence, setRecurrence] = React.useState("weekly");
  const [location, setLocation] = React.useState("");
  const [online, setOnline] = React.useState(true);
  const [agenda, setAgenda] = React.useState("");
  const [lobby, setLobby] = React.useState(true);
  const [fileIds, setFileIds] = React.useState<string[]>([]);
  const [conflicts, setConflicts] = React.useState<Conflict[]>([]);
  const [serverConflicts, setServerConflicts] = React.useState<Conflict[] | null>(null);
  const [created, setCreated] = React.useState<MeetingDetail | null>(null);
  const [prefillNote, setPrefillNote] = React.useState<string | null>(null);
  const [touched, setTouched] = React.useState(false);
  const fileInput = React.useRef<HTMLInputElement>(null);
  const uploader = useUploader({ context_type: "meeting", onDone: (fid) => setFileIds((x) => (x.includes(fid) ? x : [...x, fid])) });
  const { files } = useFiles(fileIds);

  // Điền sẵn từ query: ?conversation=, ?attendees=, ?date=, ?start=, ?title=
  React.useEffect(() => {
    if (!session?.now || !me) return;
    const sp = new URLSearchParams(window.location.search);
    const slot = nextSlot(session.now, tzDefault);
    const qDate = sp.get("date");
    const qStart = sp.get("start");
    setDate(qDate && /^\d{4}-\d{2}-\d{2}$/.test(qDate) ? qDate : slot.date);
    if (qStart && /^\d{2}:\d{2}$/.test(qStart)) {
      setStart(qStart);
      const [h, m] = qStart.split(":").map(Number);
      const e = Math.min(h * 60 + m + 60, 23 * 60 + 59);
      setEnd(`${String(Math.floor(e / 60)).padStart(2, "0")}:${String(e % 60).padStart(2, "0")}`);
    } else {
      setStart(slot.start);
      setEnd(slot.end);
    }
    if (sp.get("title")) setTitle(sp.get("title")!.slice(0, 200));
    const conv = sp.get("conversation");
    const att = sp.get("attendees");
    if (conv) {
      void (async () => {
        try {
          const r = await api.get<unknown>(`/conversations/${encodeURIComponent(conv)}/members`);
          const raw = r.data as any;
          const list: any[] = Array.isArray(raw) ? raw : raw?.items ?? raw?.members ?? [];
          const ms: MemberLite[] = list.map((x) => x?.member ?? x).filter((x) => x?.id && x.id !== me.id && x.status !== "offboarded");
          setPeople((cur) => [...cur, ...ms.filter((m) => !cur.some((c) => c.id === m.id))]);
          let name = "hội thoại";
          try { name = ((await api.get<any>(`/conversations/${encodeURIComponent(conv)}`)).data?.name as string) || name; } catch { /* tên không bắt buộc */ }
          setGroup({ id: conv, name, count: ms.length });
          setPrefillNote(`Đã thêm ${ms.length} người từ ${name}. Kiểm tra lại danh sách trước khi tạo.`);
        } catch (e) {
          setPrefillNote(`Không tải được thành viên hội thoại (${(e as ApiError).message}). Thêm người tham dự thủ công.`);
        }
      })();
    } else if (att) {
      void api.get<MemberLite[]>(`/members/lookup?ids=${encodeURIComponent(att)}`).then((r) => setPeople(r.data.filter((m) => m.id !== me.id))).catch(() => undefined);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.now, me?.id]);

  const startIso = date && start ? toUtcIso(date, start, tz) : null;
  const endIso = date && end ? toUtcIso(end <= start ? addDays(date, 1) : date, end, tz) : null;
  const overnight = Boolean(date && end && start && end <= start);

  // Cảnh báo trùng giờ (rảnh/bận) khi đổi người hoặc giờ
  React.useEffect(() => {
    if (!startIso || !endIso || !people.length || Date.parse(endIso) <= Date.parse(startIso)) { setConflicts([]); return; }
    const ids = [me?.id, ...people.map((p) => p.id)].filter(Boolean).join(",");
    const t = setTimeout(() => {
      api.get<{ members: { member: MemberLite | null; busy: Conflict["busy"] }[] }>(`/calendar/freebusy?member_ids=${encodeURIComponent(ids)}&from=${encodeURIComponent(startIso)}&to=${encodeURIComponent(endIso)}`)
        .then((r) => setConflicts(r.data.members.filter((m) => m.busy.length)))
        .catch(() => setConflicts([]));
    }, 450);
    return () => clearTimeout(t);
  }, [startIso, endIso, people, me?.id]);

  const body = (force: boolean) => ({
    title: title.trim(), start_at: startIso, end_at: endIso, timezone: tz, attendee_member_ids: people.map((p) => p.id), agenda: parseAgenda(agenda), location: location.trim() || null, online,
    recurrence: repeat ? recurrence : "none", lobby_enabled: lobby, file_ids: fileIds, source_conversation_id: group?.id ?? null, ...(force ? { force: true } : {})
  });
  const create = useAction(async (key: string, force: boolean) => api.post<MeetingDetail>("/meetings", body(force), key), { silent: true });
  const errors = {
    title: title.trim().length < 3 ? "Tiêu đề tối thiểu 3 ký tự" : null,
    people: !people.length ? "Chọn ít nhất một người tham dự" : null,
    time: !date ? "Chọn ngày họp" : !startIso || !endIso ? "Chọn giờ" : Date.parse(endIso) - Date.parse(startIso) > 12 * 3_600_000 ? "Cuộc họp dài tối đa 12 giờ" : session?.now && Date.parse(endIso) <= Date.parse(session.now) ? "Thời gian đã qua" : null
  };
  const invalid = errors.title ?? errors.people ?? errors.time;
  const uploading = uploader.items.some((i) => ["hashing", "uploading", "completing"].includes(i.state));

  const submit = async (force: boolean) => {
    setTouched(true);
    if (invalid) return;
    const r = await create.run(force);
    if (r) {
      setCreated(r.data);
      setServerConflicts(null);
      toast.push({ tone: "success", title: "Đã tạo cuộc họp", detail: r.meta?.warnings?.[0] ?? "Người được mời đã nhận thông báo" });
      return;
    }
  };
  React.useEffect(() => {
    const e = create.error;
    if (!e) return;
    const ctx = e.details as { reason?: string; conflicts?: Conflict[] } | undefined;
    if (e.status === 409 && ctx?.reason === "schedule_conflict") setServerConflicts(ctx.conflicts ?? []);
    else toast.push({ tone: "danger", title: e.message, detail: e.requestId ? `Mã ${e.code} · Yêu cầu ${e.requestId}` : `Mã ${e.code}` });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [create.error]);

  const step = created ? 2 : 1;
  const dateText = date ? `${["Chủ nhật", "Thứ Hai", "Thứ Ba", "Thứ Tư", "Thứ Năm", "Thứ Sáu", "Thứ Bảy"][new Date(`${date}T00:00:00Z`).getUTCDay()]}, ${dmyOf(date)}` : "Chưa chọn ngày";
  const timeText = created ? `${created.local.start} - ${created.local.end} (${created.local.gmt})` : `${start} - ${end}${overnight ? " (hôm sau)" : ""} (${tz === tzDefault ? "giờ của bạn" : tz})`;

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <button type="button" onClick={() => router.back()} className="grid h-10 w-10 place-items-center rounded-md hover:bg-subtle" aria-label="Quay lại"><ArrowLeft className="h-5 w-5" /></button>
        <h1 className="text-[26px] font-extrabold text-navy">Tạo cuộc họp</h1>
      </div>
      <ol className="mb-5 flex flex-wrap items-center gap-3 text-sm" aria-label="Các bước">
        {[{ n: 1, t: "Thiết lập cuộc họp" }, { n: 2, t: "Sảnh chờ & tham gia" }].map((s) => (
          <li key={s.n} className={cn("flex items-center gap-2", step === s.n ? "font-semibold text-primary" : step > s.n ? "text-success" : "text-muted")} aria-current={step === s.n ? "step" : undefined}>
            <span className={cn("grid h-7 w-7 place-items-center rounded-full border text-[13px] font-bold", step === s.n ? "border-primary bg-primary text-white" : step > s.n ? "border-success bg-success text-white" : "border-border-strong")}>{step > s.n ? <Check className="h-4 w-4" aria-hidden /> : s.n}</span>
            {s.t}
          </li>
        ))}
      </ol>
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,440px)]">
        <section className="rounded-lg border border-border bg-surface p-5 shadow-card" aria-label="Thiết lập cuộc họp">
          {created ? (
            <div className="space-y-4">
              <Notice tone="success" title="Đã tạo cuộc họp">
                {created.title} · {created.local.text}. {created.counts.total - 1} người được mời đã nhận thông báo{created.source_conversation ? " và thẻ cuộc họp đã đăng vào hội thoại" : ""}.
              </Notice>
              <div className="flex flex-wrap gap-2">
                <Link href={`/meetings/${created.id}`} className="inline-flex h-10 items-center rounded-md border border-border-strong px-4 text-sm font-semibold text-navy hover:bg-subtle">Xem chương trình</Link>
                <Link href="/calendar" className="inline-flex h-10 items-center rounded-md border border-border-strong px-4 text-sm font-semibold text-navy hover:bg-subtle">Về lịch</Link>
                {created.source_conversation ? <Link href={`/chat/${created.source_conversation.id}`} className="inline-flex h-10 items-center rounded-md border border-border-strong px-4 text-sm font-semibold text-navy hover:bg-subtle">Mở hội thoại</Link> : null}
              </div>
            </div>
          ) : (
            <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void submit(false); }} noValidate>
              <Field label="Tiêu đề cuộc họp" htmlFor="m-title" required error={touched ? errors.title : null}>
                <Input id="m-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder="Ví dụ: Triển khai chiến dịch Tết 2027 - Marketing" invalid={touched && Boolean(errors.title)} />
              </Field>
              <Field label={`Người tham dự (${people.length})`} htmlFor="m-people" required error={touched ? errors.people : null}>
                <MemberPicker id="m-people" multiple value={people} onChange={setPeople} exclude={me ? [me.id] : []} invalid={touched && Boolean(errors.people)} label="Thêm người tham dự" placeholder="Tìm theo tên, email…" />
              </Field>
              {group ? (
                <div className="flex flex-wrap items-center gap-2 text-[13px]">
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-primary-soft px-2.5 py-1 font-medium text-navy"><Users className="h-3.5 w-3.5" aria-hidden />{group.name} ({group.count})</span>
                  <button type="button" className="text-primary hover:underline" onClick={() => { setGroup(null); setPeople([]); setPrefillNote(null); }}>Bỏ cả nhóm</button>
                </div>
              ) : null}
              {prefillNote ? <p className="text-xs text-muted">{prefillNote}</p> : null}
              <Field label="Thời gian" htmlFor="m-date" required error={touched ? errors.time : null}>
                <div className="flex flex-wrap items-center gap-2">
                  <Input id="m-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} className="w-auto" aria-label="Ngày họp" />
                  <Input type="time" value={start} onChange={(e) => setStart(e.target.value)} className="w-[110px]" aria-label="Giờ bắt đầu" step={300} />
                  <span aria-hidden>-</span>
                  <Input type="time" value={end} onChange={(e) => setEnd(e.target.value)} className="w-[110px]" aria-label="Giờ kết thúc" step={300} />
                  <TimezoneSelect value={tz} onChange={setTz} compact label="Múi giờ cuộc họp" />
                </div>
              </Field>
              {overnight ? <p className="-mt-2 text-xs text-warning">Giờ kết thúc sớm hơn giờ bắt đầu: cuộc họp kéo sang ngày hôm sau.</p> : null}
              {conflicts.length ? (
                <div role="status" className="rounded-md border border-warning/30 bg-warning-soft px-3 py-2 text-sm text-warning">
                  <p className="flex items-center gap-1.5 font-semibold"><AlertTriangle className="h-4 w-4" aria-hidden />Trùng giờ với lịch của {conflicts.length} người</p>
                  <ul className="mt-1 space-y-0.5 text-[13px] text-text">
                    {conflicts.slice(0, 6).map((c) => <li key={c.member?.id}>{c.member?.display_name}: {c.busy.map((b) => `${b.label} ${localHm(b.start_at, tz)}-${localHm(b.end_at, tz)}`).join(", ")}</li>)}
                  </ul>
                  <p className="mt-1 text-xs text-muted">Lịch riêng tư của người khác chỉ hiện là Bận. Bạn có thể đổi giờ hoặc vẫn tạo.</p>
                </div>
              ) : null}
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-2 text-sm font-medium text-navy"><input type="checkbox" checked={repeat} onChange={(e) => setRepeat(e.target.checked)} className="h-4 w-4 accent-[var(--color-primary)]" />Lặp lại</label>
                {repeat ? (
                  <Select aria-label="Kiểu lặp lại" value={recurrence} onChange={(e) => setRecurrence(e.target.value)} className="h-9 w-auto text-[13px]">
                    <option value="daily">Hằng ngày</option>
                    <option value="weekly">Hằng tuần</option>
                    <option value="monthly">Hằng tháng</option>
                  </Select>
                ) : null}
                {repeat ? <span className="flex items-center gap-1 text-xs text-muted"><Repeat className="h-3.5 w-3.5" aria-hidden />Lịch lặp hiển thị trên lịch của mọi người tham dự</span> : null}
              </div>
              <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
                <Field label="Địa điểm" htmlFor="m-loc"><Input id="m-loc" value={location} onChange={(e) => setLocation(e.target.value)} placeholder={online ? "Phòng họp trực tuyến TAKI" : "Phòng họp, địa chỉ"} maxLength={200} /></Field>
                <label className="flex h-10 items-center gap-2 text-sm font-medium text-navy"><Toggle checked={online} onChange={setOnline} label="Họp trực tuyến" />Họp trực tuyến</label>
              </div>
              <Field label="Nội dung cuộc họp (Agenda)" htmlFor="m-agenda" hint="Mỗi dòng một mục">
                <Textarea id="m-agenda" rows={4} value={agenda} onChange={(e) => setAgenda(e.target.value)} placeholder={"1. Cập nhật tiến độ\n2. Thảo luận kế hoạch\n3. Phân công đầu việc"} />
              </Field>
              <div>
                <p className="mb-1.5 flex items-center gap-2 text-sm font-semibold text-navy"><Paperclip className="h-4 w-4 text-primary" aria-hidden />Đính kèm tài liệu ({files.length})</p>
                <DropZone onFiles={(f) => uploader.add(f)} className="rounded-md border border-dashed border-border-strong p-3">
                  <div className="flex flex-wrap items-center gap-2 text-sm text-muted">
                    <Button size="sm" onClick={() => fileInput.current?.click()} icon={<Paperclip className="h-4 w-4" />}>Chọn tệp</Button>
                    hoặc kéo thả tệp vào đây
                    <input ref={fileInput} type="file" multiple className="hidden" aria-label="Chọn tệp đính kèm" onChange={(e) => { if (e.target.files?.length) uploader.add(e.target.files); e.target.value = ""; }} />
                  </div>
                </DropZone>
                <div className="mt-2 space-y-2">
                  {files.map((f) => <FileChip key={f.id} file={f} onRemove={() => setFileIds((x) => x.filter((y) => y !== f.id))} />)}
                  <UploadQueue uploader={uploader} title="Đang tải tài liệu" />
                </div>
              </div>
              <div className="flex justify-end gap-2 border-t border-border pt-4">
                <Button onClick={() => router.push("/calendar")}>Huỷ</Button>
                <Button type="submit" variant="primary" loading={create.pending} disabledReason={uploading ? "Đợi tài liệu tải xong" : touched && invalid ? invalid : null}>Tạo cuộc họp</Button>
              </div>
            </form>
          )}
        </section>
        <LobbyPanel meetingId={created?.id ?? null} preview={{ title: created?.title ?? title, dateText: created ? `${created.local.weekday}, ${dmyOf(created.local.date)}` : dateText, timeText, count: created ? created.counts.total : people.length + 1 }} lobbyEnabled={created ? created.lobby_enabled : lobby} onLobbyToggle={created ? undefined : setLobby} />
      </div>
      <ConfirmDialog
        open={Boolean(serverConflicts)}
        onClose={() => setServerConflicts(null)}
        onConfirm={() => void submit(true)}
        title="Trùng giờ với lịch khác"
        confirmLabel="Vẫn tạo cuộc họp"
        tone="warning"
        loading={create.pending}
        description={<p>Khung giờ này trùng với lịch của {serverConflicts?.length ?? 0} người. Bạn có thể đổi giờ hoặc vẫn tạo; người được mời sẽ tự phản hồi.</p>}
      >
        <ul className="mt-3 max-h-48 space-y-1 overflow-y-auto text-sm">
          {(serverConflicts ?? []).map((c) => <li key={c.member?.id}><span className="font-semibold text-navy">{c.member?.display_name}</span>: {c.busy.map((b) => `${b.label} ${localHm(b.start_at, tz)}-${localHm(b.end_at, tz)}`).join(", ")}</li>)}
        </ul>
      </ConfirmDialog>
    </div>
  );
}
