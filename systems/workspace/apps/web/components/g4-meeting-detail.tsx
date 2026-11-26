"use client";
/**
 * Chi tiết cuộc họp (đích của nút "Xem chương trình" trên thẻ): chương trình, giờ theo múi giờ người xem, người tham dự
 * và phản hồi, tài liệu; người được mời phản hồi Đồng ý/Có thể/Từ chối; chủ trì sửa, huỷ (thu hồi liên kết), kết thúc.
 */
import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { CalendarDays, Clock, FileText, Lock, MapPin, MessageCircle, Pencil, Radio, Repeat, Users, Video, XCircle } from "lucide-react";
import { Button, Card, ConfirmDialog, Field, Input, Modal, Notice, SegmentedControl, Textarea, Toggle, useToast } from "@taki/design-system";
import { addDays } from "@taki/domain";
import { api, ApiError, useAction, useApi } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { ApiState, PageHeader } from "./page";
import { Avatar, FileChip, MemberPicker, useFiles, type MemberLite } from "./common";
import { MeetingStatusBadge, ResponseBadge, TimezoneSelect, dmyOf, localDate, localHm, toUtcIso, type MeetingDetail } from "./g4-common";

export function G4MeetingDetailPage() {
  const params = useParams<{ id: string }>();
  const id = params.id;
  const state = useApi<MeetingDetail>(`/meetings/${id}`);
  useRealtime(["meeting.updated", "resync"], (e) => { if (e.type === "resync" || e.data.meeting_id === id) state.reload(); });
  return (
    <ApiState state={state}>
      {(m) => <Detail m={m} reload={state.reload} />}
    </ApiState>
  );
}

function Detail({ m, reload }: { m: MeetingDetail; reload: () => void }) {
  const toast = useToast();
  const { files } = useFiles(m.file_ids);
  const [edit, setEdit] = React.useState(false);
  const [cancelOpen, setCancelOpen] = React.useState(false);
  const [endOpen, setEndOpen] = React.useState(false);
  const respond = useAction(async (key: string, response: string) => api.post(`/meetings/${m.id}/respond`, { response, expected_version: m.version }, key));
  const cancel = useAction(async (key: string, reason: string) => api.post(`/meetings/${m.id}/cancel`, { reason, expected_version: m.version }, key));
  const end = useAction(async (key: string) => api.post(`/meetings/${m.id}/end`, { expected_version: m.version }, key));
  const onRespond = async (v: string) => {
    if (v === m.my_response) return;
    if (await respond.run(v)) toast.push({ tone: "success", title: "Đã gửi phản hồi" });
    reload();
  };
  const groups: [string, string][] = [["accepted", "Đồng ý"], ["tentative", "Có thể"], ["pending", "Chưa phản hồi"], ["declined", "Từ chối"]];
  return (
    <div>
      <PageHeader
        title={m.title}
        breadcrumb={[{ href: "/calendar", label: "Lịch" }, { href: "/meetings", label: "Cuộc họp" }, { href: `/meetings/${m.id}`, label: "Chi tiết" }]}
        badges={<MeetingStatusBadge status={m.status} label={m.status_label} />}
        actions={<>
          {m.can.minutes ? <Link href={`/meetings/${m.id}/minutes`} className="inline-flex h-10 items-center gap-1.5 rounded-md border border-border-strong px-4 text-sm font-semibold text-navy hover:bg-subtle"><FileText className="h-4 w-4" aria-hidden />Biên bản{m.minutes ? ` (${m.minutes.status_label})` : ""}</Link> : null}
          {m.can.edit ? <Button icon={<Pencil className="h-4 w-4" />} onClick={() => setEdit(true)}>Sửa</Button> : null}
          {m.can.cancel ? <Button variant="danger" icon={<XCircle className="h-4 w-4" />} onClick={() => setCancelOpen(true)}>Huỷ cuộc họp</Button> : null}
          {m.is_host && m.status === "live" ? <Button variant="danger" onClick={() => setEndOpen(true)}>Kết thúc</Button> : null}
          {m.join.open ? <Link href={`/meetings/${m.id}/lobby`} className="inline-flex h-10 items-center gap-1.5 rounded-md bg-primary px-4 text-sm font-semibold text-white hover:bg-primary-strong"><Video className="h-4 w-4" aria-hidden />Tham gia</Link> : null}
        </>}
      />
      {m.status === "cancelled" ? <Notice tone="danger" title="Cuộc họp đã huỷ" className="mb-5">{m.cancelled_reason ? `Lý do: ${m.cancelled_reason}. ` : ""}Liên kết tham gia đã bị thu hồi; lịch và thẻ trong chat đã cập nhật.</Notice> : null}
      {m.recording.enabled ? <Notice tone="danger" title="Đang ghi hình" className="mb-5">Cuộc họp đang được ghi hình. Bạn sẽ được yêu cầu xác nhận trước khi vào phòng.</Notice> : null}
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="space-y-5">
          <Card title="Chương trình cuộc họp" icon={<FileText className="h-4 w-4" />}>
            {m.agenda.length ? (
              <ol className="space-y-2">{m.agenda.map((a, i) => <li key={i} className="flex gap-3 text-sm"><span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-primary-soft text-[13px] font-bold text-primary">{i + 1}</span><span className="pt-1 text-text">{a}</span></li>)}</ol>
            ) : <p className="text-sm text-muted">Người chủ trì chưa nhập chương trình.</p>}
          </Card>
          <Card title="Thông tin" icon={<CalendarDays className="h-4 w-4" />}>
            <dl className="grid gap-3 text-sm sm:grid-cols-2">
              <div><dt className="text-muted">Thời gian (giờ của bạn)</dt><dd className="mt-0.5 flex items-center gap-1.5 font-medium text-navy"><Clock className="h-4 w-4 text-muted" aria-hidden />{m.local.text}</dd></div>
              {m.meeting_local ? <div><dt className="text-muted">Theo múi giờ cuộc họp ({m.timezone})</dt><dd className="mt-0.5 font-medium text-navy">{m.meeting_local.text}</dd></div> : null}
              <div><dt className="text-muted">Địa điểm</dt><dd className="mt-0.5 flex items-center gap-1.5 font-medium text-navy">{m.online ? <Video className="h-4 w-4 text-muted" aria-hidden /> : <MapPin className="h-4 w-4 text-muted" aria-hidden />}{m.location ?? (m.online ? "Phòng họp trực tuyến TAKI" : "Chưa ghi")}</dd></div>
              <div><dt className="text-muted">Lặp lại</dt><dd className="mt-0.5 flex items-center gap-1.5 font-medium text-navy"><Repeat className="h-4 w-4 text-muted" aria-hidden />{m.recurrence_label}</dd></div>
              <div><dt className="text-muted">Sảnh chờ</dt><dd className="mt-0.5 flex items-center gap-1.5 font-medium text-navy"><Lock className="h-4 w-4 text-muted" aria-hidden />{m.lobby_enabled ? "Bật: chủ trì cho vào phòng" : "Tắt: vào thẳng phòng"}</dd></div>
              <div><dt className="text-muted">Chủ trì</dt><dd className="mt-0.5 flex items-center gap-1.5 font-medium text-navy"><Avatar member={m.organizer} size={22} />{m.organizer?.full_name}</dd></div>
              {m.source_conversation ? <div><dt className="text-muted">Tạo từ hội thoại</dt><dd className="mt-0.5"><Link href={`/chat/${m.source_conversation.id}`} className="inline-flex items-center gap-1.5 font-medium text-primary hover:underline"><MessageCircle className="h-4 w-4" aria-hidden />{m.source_conversation.name ?? "Hội thoại"}</Link></dd></div> : null}
              {m.recording.has_record ? <div><dt className="text-muted">Ghi hình</dt><dd className="mt-0.5 flex items-center gap-1.5 font-medium text-navy"><Radio className="h-4 w-4 text-danger" aria-hidden />Có bản ghi{m.recording.has_transcript ? " và transcript" : ""}</dd></div> : null}
            </dl>
          </Card>
          <Card title={`Tài liệu (${files.length + m.documents.length})`} icon={<FileText className="h-4 w-4" />}>
            {files.length || m.documents.length ? (
              <div className="space-y-2">
                {files.map((f) => <FileChip key={f.id} file={f} />)}
                {m.documents.map((d) => <Link key={d.id} href={`/documents/${d.id}`} className="flex items-center gap-2 rounded-md border border-border px-3 py-2 text-sm font-medium text-navy hover:bg-subtle"><FileText className="h-4 w-4 text-primary" aria-hidden />{d.title}</Link>)}
              </div>
            ) : <p className="text-sm text-muted">Không có tài liệu đính kèm (hoặc bạn chưa có quyền xem).</p>}
          </Card>
        </div>
        <aside className="space-y-5">
          {m.can.respond ? (
            <Card title="Phản hồi của bạn">
              <SegmentedControl label="Phản hồi lời mời" options={[{ key: "accepted", label: "Đồng ý" }, { key: "tentative", label: "Có thể" }, { key: "declined", label: "Từ chối" }]} value={(m.my_response ?? "pending") as "accepted"} onChange={(v) => void onRespond(v)} />
              <p className="mt-2 text-xs text-muted">{m.my_response === "pending" ? "Bạn chưa phản hồi." : `Bạn đã chọn: ${m.my_response_label}.`}</p>
            </Card>
          ) : null}
          <Card title={`Người tham dự (${m.counts.total})`} icon={<Users className="h-4 w-4" />} bodyClassName="p-0">
            <p className="px-5 pt-3 text-xs text-muted">{m.counts.accepted ?? 0} đồng ý · {m.counts.tentative ?? 0} có thể · {m.counts.declined ?? 0} từ chối · {m.counts.pending ?? 0} chưa phản hồi</p>
            {groups.map(([k, l]) => {
              const list = m.attendees.filter((a) => a.response === k);
              if (!list.length) return null;
              return (
                <div key={k} className="px-5 py-2">
                  <p className="mb-1 text-[12px] font-semibold uppercase tracking-wide text-muted">{l} ({list.length})</p>
                  <ul className="space-y-1.5">
                    {list.map((a) => (
                      <li key={a.member_id} className="flex items-center gap-2 text-sm">
                        <Avatar member={a.member} size={28} showPresence />
                        <span className="min-w-0 flex-1 truncate text-navy">{a.member?.display_name}{a.is_host ? " · Chủ trì" : ""}</span>
                        {a.in_room ? <span className="text-xs font-semibold text-success">Trong phòng</span> : a.waiting ? <span className="text-xs text-warning">Ở sảnh chờ</span> : <ResponseBadge response={a.response} />}
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </Card>
        </aside>
      </div>
      {edit ? <EditModal m={m} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); reload(); }} /> : null}
      <ConfirmDialog open={cancelOpen} onClose={() => setCancelOpen(false)} title="Huỷ cuộc họp?" confirmLabel="Huỷ cuộc họp" tone="danger" requireReason loading={cancel.pending}
        description="Liên kết tham gia bị thu hồi, lịch và thẻ cuộc họp trong chat cập nhật trạng thái Đã huỷ; người tham dự nhận thông báo kèm lý do."
        onConfirm={async (reason) => { if (await cancel.run(reason)) { setCancelOpen(false); toast.push({ tone: "success", title: "Đã huỷ cuộc họp" }); } reload(); }} />
      <ConfirmDialog open={endOpen} onClose={() => setEndOpen(false)} title="Kết thúc cuộc họp cho mọi người?" confirmLabel="Kết thúc" tone="danger" loading={end.pending} description="Mọi người rời phòng, ghi hình (nếu có) dừng lại."
        onConfirm={async () => { if (await end.run()) { setEndOpen(false); toast.push({ tone: "success", title: "Đã kết thúc cuộc họp" }); } reload(); }} />
    </div>
  );
}

function EditModal({ m, onClose, onSaved }: { m: MeetingDetail; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [title, setTitle] = React.useState(m.title);
  const [tz, setTz] = React.useState(m.timezone);
  const [date, setDate] = React.useState(localDate(m.start_at, m.timezone));
  const [start, setStart] = React.useState(localHm(m.start_at, m.timezone));
  const [end, setEnd] = React.useState(localHm(m.end_at, m.timezone));
  const [agenda, setAgenda] = React.useState(m.agenda.map((a, i) => `${i + 1}. ${a}`).join("\n"));
  const [location, setLocation] = React.useState(m.location ?? "");
  const [lobby, setLobby] = React.useState(m.lobby_enabled);
  const [people, setPeople] = React.useState<MemberLite[]>(m.attendees.filter((a) => !a.is_host && a.member).map((a) => a.member!));
  const [conflicts, setConflicts] = React.useState<{ member: MemberLite | null; busy: { start_at: string; end_at: string; label: string }[] }[] | null>(null);
  const save = useAction(async (key: string, force: boolean) => {
    const s = toUtcIso(date, start, tz);
    const e = toUtcIso(end <= start ? addDays(date, 1) : date, end, tz);
    return api.patch(`/meetings/${m.id}`, {
      expected_version: m.version, title: title.trim(), start_at: s, end_at: e, timezone: tz, agenda: agenda.split("\n").map((l) => l.replace(/^\s*(\d+[.)]|[-•*])\s*/, "").trim()).filter(Boolean),
      location: location.trim() || null, lobby_enabled: lobby, attendee_member_ids: people.map((p) => p.id), ...(force ? { force: true } : {})
    }, key);
  }, { silent: true });
  const submit = async (force: boolean) => {
    const r = await save.run(force);
    if (r) { toast.push({ tone: "success", title: "Đã lưu cuộc họp", detail: "Người tham dự nhận thông báo thay đổi" }); onSaved(); }
  };
  React.useEffect(() => {
    const e = save.error as ApiError | null;
    if (!e) return;
    const ctx = e.details as { reason?: string; conflicts?: typeof conflicts } | undefined;
    if (e.status === 409 && ctx?.reason === "schedule_conflict") setConflicts(ctx.conflicts ?? []);
    else toast.push({ tone: "danger", title: e.message, detail: `Mã ${e.code}` });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [save.error]);
  const invalid = title.trim().length < 3 ? "Tiêu đề tối thiểu 3 ký tự" : !people.length ? "Chọn ít nhất một người tham dự" : !date ? "Chọn ngày" : null;
  return (
    <Modal open onClose={onClose} title="Sửa cuộc họp" size="lg" footer={<><Button onClick={onClose}>Đóng</Button><Button variant="primary" loading={save.pending} disabledReason={invalid} onClick={() => void submit(false)}>Lưu thay đổi</Button></>}>
      <div className="space-y-3">
        <Field label="Tiêu đề" htmlFor="e-title" required><Input id="e-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} /></Field>
        <Field label={`Người tham dự (${people.length})`} htmlFor="e-people" required><MemberPicker id="e-people" multiple value={people} onChange={setPeople} label="Người tham dự" /></Field>
        <Field label="Thời gian" htmlFor="e-date" required hint="Đổi giờ: mọi người cần phản hồi lại; thẻ cũ trong chat sẽ được làm mới.">
          <div className="flex flex-wrap items-center gap-2">
            <Input id="e-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} className="w-auto" />
            <Input type="time" aria-label="Giờ bắt đầu" value={start} onChange={(e) => setStart(e.target.value)} className="w-[110px]" />
            <span aria-hidden>-</span>
            <Input type="time" aria-label="Giờ kết thúc" value={end} onChange={(e) => setEnd(e.target.value)} className="w-[110px]" />
            <TimezoneSelect value={tz} onChange={setTz} compact />
          </div>
        </Field>
        <Field label="Địa điểm" htmlFor="e-loc"><Input id="e-loc" value={location} onChange={(e) => setLocation(e.target.value)} maxLength={200} /></Field>
        <Field label="Nội dung cuộc họp" htmlFor="e-agenda" hint="Mỗi dòng một mục"><Textarea id="e-agenda" rows={4} value={agenda} onChange={(e) => setAgenda(e.target.value)} /></Field>
        <label className="flex items-center gap-2 text-sm font-medium text-navy"><Toggle checked={lobby} onChange={setLobby} label="Bật sảnh chờ" />Bật sảnh chờ</label>
        <p className="text-xs text-muted">Hiện tại: {dmyOf(localDate(m.start_at, m.timezone))} {localHm(m.start_at, m.timezone)} - {localHm(m.end_at, m.timezone)}</p>
      </div>
      <ConfirmDialog open={Boolean(conflicts)} onClose={() => setConflicts(null)} title="Trùng giờ với lịch khác" confirmLabel="Vẫn lưu" tone="warning" loading={save.pending}
        description={`Giờ mới trùng với lịch của ${conflicts?.length ?? 0} người (lịch riêng tư chỉ hiện Bận).`} onConfirm={() => { setConflicts(null); void submit(true); }}>
        <ul className="mt-2 space-y-1 text-sm">{(conflicts ?? []).map((c) => <li key={c.member?.id}><b>{c.member?.display_name}</b>: {c.busy.map((b) => `${b.label} ${localHm(b.start_at, tz)}-${localHm(b.end_at, tz)}`).join(", ")}</li>)}</ul>
      </ConfirmDialog>
    </Modal>
  );
}
