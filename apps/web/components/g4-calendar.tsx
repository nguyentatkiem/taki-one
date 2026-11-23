"use client";
/**
 * M15 lịch tuần (máy tính), M37 lịch ngày (điện thoại) và khung chi tiết hoạt động đang chọn.
 * Giờ hiển thị theo múi giờ người xem (server trả local theo tz); bấm ô trống để tạo lịch hẹn tại giờ đó.
 */
import * as React from "react";
import Link from "next/link";
import { CalendarX2, Clock, ExternalLink, RefreshCcw } from "lucide-react";
import { AuditTimeline, Button, KeyValue, Notice, StatusBadge, cn } from "@taki/design-system";
import { AvatarStack, PersonLabel, SourceRef } from "./common";
import { NoteEditor, OutcomeForm } from "./g4-activity-forms";
import { ActivityStatus, KindIcon, fmtDayMonth, splitLocal, tzLabel, weekdayShort, type ActivityItem } from "./g4-shared";

const HOUR_PX = 56;

function minutesOf(t: string): number {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
}

function chipClass(a: ActivityItem, selected: boolean): string {
  const base = a.status === "cancelled" ? "border-border bg-subtle text-muted line-through" : a.status === "done" ? "border-success/30 bg-success-soft text-navy" : a.overdue ? "border-danger/40 bg-danger-soft text-navy" : "border-primary/30 bg-primary-soft text-navy";
  return cn("rounded-md border px-2 py-1 text-left text-xs leading-snug transition-shadow focus-visible:outline-2 focus-visible:outline-primary", base, selected && "ring-2 ring-primary");
}

function customerLabel(a: ActivityItem): string {
  return a.customer?.name ?? a.lead?.name ?? a.contact?.name ?? "Nội bộ";
}

export function WeekCalendar({ days, items, today, tz, selectedId, onSelect, onSlot }: { days: string[]; items: ActivityItem[]; today: string; tz: string; selectedId: string | null; onSelect: (a: ActivityItem) => void; onSlot: (date: string, time: string) => void }) {
  const timed = items.filter((i) => i.start_at && i.local.start);
  const untimed = items.filter((i) => !i.start_at);
  const visibleDays = days.filter((d, idx) => idx < 5 || items.some((i) => i.local.start?.date === d));
  let fromH = 8;
  let toH = 18;
  for (const i of timed) {
    fromH = Math.min(fromH, Math.floor(minutesOf(i.local.start!.time) / 60));
    const endT = i.local.end?.date === i.local.start!.date ? minutesOf(i.local.end.time) : minutesOf(i.local.start!.time) + 30;
    toH = Math.max(toH, Math.ceil(endT / 60));
  }
  toH = Math.min(24, Math.max(toH, fromH + 4));
  const hours = Array.from({ length: toH - fromH }, (_, k) => fromH + k);
  const height = hours.length * HOUR_PX;
  const lanesFor = (list: ActivityItem[]) => {
    const sorted = [...list].sort((a, b) => minutesOf(a.local.start!.time) - minutesOf(b.local.start!.time));
    const laneEnd: number[] = [];
    const lane = new Map<string, number>();
    for (const a of sorted) {
      const s = minutesOf(a.local.start!.time);
      const e = Math.max(s + 20, a.local.end?.date === a.local.start!.date ? minutesOf(a.local.end.time) : s + (a.duration_minutes ?? 30));
      let l = laneEnd.findIndex((x) => x <= s);
      if (l < 0) { l = laneEnd.length; laneEnd.push(e); } else laneEnd[l] = e;
      lane.set(a.id, l);
    }
    return { lane, count: Math.max(1, laneEnd.length) };
  };
  return (
    <div className="overflow-x-auto">
      <div className="min-w-[640px]">
        <div className="grid" style={{ gridTemplateColumns: `56px repeat(${visibleDays.length}, minmax(0, 1fr))` }}>
          <div />
          {visibleDays.map((d) => (
            <div key={d} className={cn("border-b border-l border-border px-3 py-2 text-sm font-semibold", d === today ? "bg-primary-soft text-primary" : "bg-subtle text-navy")}>
              {weekdayShort(d)} · {fmtDayMonth(d)}
            </div>
          ))}
          <div className="border-b border-border py-1 pr-2 text-right text-[11px] text-muted">Việc</div>
          {visibleDays.map((d) => {
            const list = untimed.filter((i) => (i.local.start ? i.local.start.date : splitLocal(i.done_at ?? i.created_at, tz).date) === d);
            return (
              <div key={d} className="min-h-[36px] space-y-1 border-b border-l border-border p-1">
                {list.map((a) => (
                  <button key={a.id} type="button" onClick={() => onSelect(a)} className={cn(chipClass(a, a.id === selectedId), "flex w-full items-center gap-1")} aria-label={`${a.kind_label} ${a.subject}${a.local.start ? ` hạn ${a.local.start.time}` : ""}`}>
                    <KindIcon kind={a.kind} className="h-3 w-3 shrink-0" />
                    <span className="truncate">{a.local.start ? `${a.local.start.time} · ` : ""}{a.subject}</span>
                  </button>
                ))}
              </div>
            );
          })}
        </div>
        <div className="grid" style={{ gridTemplateColumns: `56px repeat(${visibleDays.length}, minmax(0, 1fr))` }}>
          <div className="relative" style={{ height }}>
            {hours.map((h, k) => (
              <span key={h} className="absolute right-2 text-[11px] text-muted" style={{ top: k * HOUR_PX + 2 }}>{String(h).padStart(2, "0")}:00</span>
            ))}
          </div>
          {visibleDays.map((d) => {
            const list = timed.filter((i) => i.local.start!.date === d);
            const { lane, count } = lanesFor(list);
            return (
              <div key={d} className="relative border-l border-border" style={{ height }}>
                {hours.map((h, k) => (
                  <button key={h} type="button" aria-label={`Tạo lịch hẹn ${weekdayShort(d)} ${fmtDayMonth(d)} lúc ${String(h).padStart(2, "0")}:00`} onClick={() => onSlot(d, `${String(h).padStart(2, "0")}:00`)} className="absolute inset-x-0 border-b border-border/70 hover:bg-primary-soft/30 focus-visible:bg-primary-soft/40 focus-visible:outline-none" style={{ top: k * HOUR_PX, height: HOUR_PX }} />
                ))}
                {list.map((a) => {
                  const s = minutesOf(a.local.start!.time);
                  const e = a.local.end && a.local.end.date === d ? minutesOf(a.local.end.time) : s + (a.duration_minutes ?? 30);
                  const top = ((s - fromH * 60) / 60) * HOUR_PX;
                  const h = Math.max(26, ((e - s) / 60) * HOUR_PX - 2);
                  const l = lane.get(a.id) ?? 0;
                  return (
                    <button key={a.id} type="button" onClick={() => onSelect(a)} className={cn(chipClass(a, a.id === selectedId), "absolute overflow-hidden")} style={{ top: top + 1, height: h, left: `calc(${(l / count) * 100}% + 3px)`, width: `calc(${100 / count}% - 6px)` }} aria-label={`${a.local.start!.time} ${a.kind_label} ${a.subject}, ${a.status_label}`}>
                      <span className="flex items-center gap-1 font-semibold"><KindIcon kind={a.kind} className="h-3 w-3 shrink-0" />{a.local.start!.time} · {customerLabel(a)}</span>
                      {h > 30 ? <span className="block truncate">{a.subject}{a.duration_minutes ? ` · ${a.duration_minutes} phút` : ""}</span> : null}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/** M37: lịch ngày dạng danh sách, vùng chạm lớn. */
export function DayAgenda({ items, selectedId, onSelect, now }: { items: ActivityItem[]; selectedId: string | null; onSelect: (a: ActivityItem) => void; now: string }) {
  if (!items.length) return <p className="py-6 text-center text-base text-muted">Không có lịch trong ngày này.</p>;
  return (
    <ul className="divide-y divide-border">
      {items.map((a) => {
        const upcoming = a.status === "planned" && (a.start_at ?? a.due_at ?? "") > now;
        return (
          <li key={a.id}>
            <button type="button" onClick={() => onSelect(a)} className={cn("flex min-h-[56px] w-full items-start gap-3 px-1 py-3 text-left", a.id === selectedId && "bg-primary-soft/50")} aria-current={a.id === selectedId ? "true" : undefined}>
              <span className={cn("mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full", a.status === "done" ? "bg-success" : a.status === "cancelled" ? "bg-border-strong" : a.overdue ? "bg-danger" : "bg-primary")} aria-hidden />
              <span className="min-w-0 flex-1">
                <span className="block text-base font-bold text-navy">{a.local.start?.time ?? "--:--"} · {customerLabel(a)}</span>
                <span className="block text-[15px] text-muted">{a.kind_label}{a.duration_minutes ? ` ${a.duration_minutes} phút` : ""} · {a.status === "done" ? "Đã xong" : a.status === "cancelled" ? "Đã huỷ" : a.overdue ? "Quá hạn" : upcoming ? "Sắp tới" : "Đang diễn ra"}</span>
                <span className="block truncate text-sm text-muted">{a.subject}</span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export function ActivityDetailPanel({ activity, tz, outcomes, onChanged, onReload, onReschedule, onCancel, compact }: { activity: ActivityItem; tz: string; outcomes: Record<string, Record<string, string>>; onChanged: (a: ActivityItem) => void; onReload: () => void; onReschedule: () => void; onCancel: () => void; compact?: boolean }) {
  const a = activity;
  const start = a.local.start;
  const end = a.local.end;
  const planned = a.status === "planned";
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge tone="info" icon={<KindIcon kind={a.kind} className="h-3 w-3" />}>{a.kind_label}</StatusBadge>
        <ActivityStatus a={a} />
        {a.is_private ? <StatusBadge tone="neutral">Riêng tư</StatusBadge> : null}
        {a.event_id ? <StatusBadge tone="neutral">Workspace: {a.workspace_sync_state === "not_connected" ? "chưa kết nối" : a.workspace_sync_label}</StatusBadge> : null}
      </div>
      <h2 className="text-xl font-extrabold text-navy">{a.subject}</h2>
      <KeyValue items={[
        { label: "Thời gian", value: start ? `${fmtDayMonth(start.date)} · ${start.time}${end && a.start_at ? ` - ${end.time}` : ""}` : "Chưa đặt" },
        ...(a.duration_minutes ? [{ label: "Thời lượng", value: `${a.duration_minutes} phút` }] : []),
        { label: "Phụ trách", value: <PersonLabel member={a.owner} size={24} /> },
        ...(a.participants.length ? [{ label: "Người tham gia", value: <AvatarStack members={a.participants} /> }] : []),
        ...(a.external_attendees.length ? [{ label: "Khách tham dự", value: a.external_attendees.map((x) => x.name).join(", ") }] : []),
        { label: "Múi giờ", value: `${tzLabel(a.timezone)}${a.timezone !== tz ? ` (đang xem theo ${tzLabel(tz)})` : ""}` },
        ...(a.opportunity ? [{ label: "Cơ hội liên kết", value: <SourceRef href={a.opportunity.link} code={a.opportunity.code ?? ""} label={a.opportunity.stage_name ?? undefined} /> }] : []),
        ...(a.customer ? [{ label: "Khách hàng", value: <SourceRef href={a.customer.link} code={a.customer.code ?? ""} label={a.customer.name ?? undefined} /> }] : []),
        ...(a.lead ? [{ label: "Lead", value: <SourceRef href={a.lead.link} code={a.lead.code ?? ""} label={a.lead.name ?? undefined} /> }] : []),
        ...(a.location ? [{ label: "Địa điểm", value: a.location }] : []),
        ...(a.reminder_minutes ? [{ label: "Nhắc trước", value: a.reminder_minutes >= 60 ? `${a.reminder_minutes / 60} giờ` : `${a.reminder_minutes} phút` }] : [])
      ]} />
      {a.event_id && a.workspace_sync_state === "not_connected" ? <Notice tone="info">Lịch lưu trong CRM (mã {a.event_id}). Workspace chưa kết nối nên không gửi lời mời hay đồng bộ ra ngoài.</Notice> : null}
      {a.cancel_reason ? <Notice tone="neutral" title="Lý do huỷ">{a.cancel_reason}</Notice> : null}
      {a.body ? <div className="rounded-lg bg-subtle p-3 text-sm whitespace-pre-wrap text-text">{a.body}</div> : null}
      {a.status === "done" ? (
        <KeyValue items={[
          { label: "Kết quả", value: <span>{a.outcome_label}{a.attempt_only ? <span className="block text-xs font-normal text-warning">Nỗ lực liên hệ, chưa trao đổi được với khách</span> : null}</span> },
          ...(a.next_step ? [{ label: "Bước tiếp", value: `${a.next_step}${a.next_step_due_at ? ` · ${fmtDayMonth(splitLocal(a.next_step_due_at, tz).date)} ${splitLocal(a.next_step_due_at, tz).time}` : ""}` }] : [])
        ]} />
      ) : null}
      {planned ? (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" icon={<RefreshCcw className="h-3.5 w-3.5" />} disabledReason={!a.can_edit ? "Bạn chỉ có quyền xem" : null} onClick={onReschedule}>Đổi lịch</Button>
          <Button size="sm" variant="ghost" icon={<CalendarX2 className="h-3.5 w-3.5" />} disabledReason={!a.can_edit ? "Bạn chỉ có quyền xem" : null} onClick={onCancel}>Huỷ lịch</Button>
          {a.kind === "call" ? <Link href={`/calls?id=${a.id}`} className="inline-flex h-8 items-center gap-1 rounded-md px-3 text-[13px] font-semibold text-primary hover:underline"><ExternalLink className="h-3.5 w-3.5" aria-hidden />Mở màn cuộc gọi</Link> : null}
        </div>
      ) : null}
      {planned && outcomes[a.kind] ? (
        <div className="rounded-lg border border-border p-3">
          <p className="mb-2 flex items-center gap-1.5 text-sm font-bold text-navy"><Clock className="h-4 w-4" aria-hidden />Lưu kết quả</p>
          <OutcomeForm activity={a} outcomes={outcomes[a.kind]} tz={tz} onSaved={onChanged} onReload={onReload} large={compact} />
        </div>
      ) : null}
      {!planned && a.status !== "cancelled" ? <NoteEditor activity={a} onSaved={onChanged} onReload={onReload} /> : null}
      {a.history?.length ? (
        <details className="rounded-lg border border-border p-3">
          <summary className="cursor-pointer text-sm font-semibold text-navy">Lịch sử thay đổi ({a.history.length})</summary>
          <div className="mt-3">
            <AuditTimeline items={a.history.map((h) => ({ at: `${fmtDayMonth(splitLocal(h.at, tz).date)} ${splitLocal(h.at, tz).time}`, title: h.summary, actor: h.actor_name ?? undefined, detail: [h.reason, h.before?.start_at ? `Trước: ${splitLocal(h.before.start_at, tz).date.split("-").reverse().join("/")} ${splitLocal(h.before.start_at, tz).time}` : null].filter(Boolean).join(" · ") || undefined }))} />
          </div>
        </details>
      ) : null}
    </div>
  );
}
