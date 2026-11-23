"use client";
/**
 * M21 Lịch làm việc: tabs Lịch của tôi / Lịch nhóm / Lịch công ty, điều hướng ngày/tuần/tháng theo múi giờ người xem,
 * lưới giờ có khối sự kiện và đường "bây giờ"; cột phải Công việc đến hạn + Lịch hôm nay. Điện thoại: danh sách theo ngày.
 * Lịch nhóm chỉ hiện "Bận" cho lịch riêng tư hoặc cuộc họp mình không được mời (máy chủ đã ẩn tên).
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CalendarDays, CheckSquare, ChevronLeft, ChevronRight, Clock, Lock, MapPin, Plus, Square, Trash2, Video } from "lucide-react";
import { Button, Card, Checkbox, Field, Input, Modal, Notice, Select, SegmentedControl, Tabs, cn, useToast } from "@taki/design-system";
import { api, useAction, useApi, useUrlState, qs } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useRealtime } from "@/lib/realtime";
import { ApiState, PageHeader } from "./page";
import { Avatar, EmptyHint, type MemberLite } from "./common";
import { TimezoneSelect, dmyOf, localDate, localHm, localMinutes, toUtcIso, useServerClock } from "./g4-common";

interface CalItem {
  key: string;
  id: string;
  kind: "meeting" | "event" | "task" | "busy";
  title: string;
  start_at: string;
  end_at: string;
  all_day: boolean;
  status: string | null;
  status_label: string | null;
  response: string | null;
  response_label: string | null;
  color: string;
  location: string | null;
  online: boolean | null;
  href: string | null;
  is_private: boolean;
  owner_id: string | null;
  occurrence_index: number;
  is_host: boolean;
}
interface DueTask { id: string; code: string; title: string; due_at: string; status: string; priority: string; overdue: boolean; href: string }
interface CalendarData {
  view: "day" | "week" | "month";
  scope: "me" | "team" | "company";
  date: string;
  tz: string;
  gmt: string;
  label: string;
  prev: string;
  next: string;
  today: string;
  now: string;
  days: { date: string; label: string; is_today: boolean; in_month: boolean }[];
  items: CalItem[];
  team: { member: MemberLite | null; items: CalItem[] }[] | null;
  due_tasks: DueTask[];
  today_items: CalItem[];
}

const WD_SHORT = ["CN", "Thứ Hai", "Thứ Ba", "Thứ Tư", "Thứ Năm", "Thứ Sáu", "Thứ Bảy"];
const wdOf = (date: string) => WD_SHORT[new Date(`${date}T00:00:00Z`).getUTCDay()].replace("CN", "Chủ nhật");

/** Màu khối theo loại (luôn kèm nhãn chữ, không chỉ dựa vào màu). */
const COLOR: Record<string, string> = {
  meeting: "border-l-primary bg-primary-soft text-navy",
  tentative: "border-l-primary border border-dashed border-primary/50 bg-surface text-navy",
  declined: "border-l-border-strong bg-subtle text-muted line-through",
  cancelled: "border-l-danger bg-danger-soft text-danger line-through",
  ended: "border-l-border-strong bg-subtle text-muted",
  focus: "border-l-ai bg-ai-soft text-ai",
  personal: "border-l-cyan bg-cyan-soft text-cyan",
  private: "border-l-cyan bg-cyan-soft text-cyan",
  leave: "border-l-warning bg-warning-soft text-warning",
  external: "border-l-success bg-success-soft text-success",
  company: "border-l-purple bg-ai-soft text-purple",
  busy: "border-l-border-strong bg-subtle text-muted",
  task: "border-l-warning bg-warning-soft text-warning",
  overdue: "border-l-danger bg-danger-soft text-danger"
};
const KIND_LABEL: Record<string, string> = { meeting: "Cuộc họp", tentative: "Chưa phản hồi", declined: "Đã từ chối", cancelled: "Đã huỷ", ended: "Đã kết thúc", focus: "Tập trung", personal: "Cá nhân", private: "Riêng tư", leave: "Nghỉ", external: "Bên ngoài", company: "Công ty", busy: "Bận", task: "Hạn việc", overdue: "Quá hạn" };

const HOUR_PX = 52;

function itemSuffix(it: CalItem): string {
  if (it.color === "cancelled") return " (Đã huỷ)";
  if (it.color === "tentative" && it.response === "pending") return " (Chưa phản hồi)";
  if (it.color === "declined") return " (Đã từ chối)";
  return "";
}

/** Xếp khối chồng giờ thành các cột song song. */
function layoutDay(items: CalItem[], tz: string): { it: CalItem; top: number; end: number; lane: number; lanes: number }[] {
  const rows = items.map((it) => {
    const s = localMinutes(it.start_at, tz);
    const sameDay = localDate(it.end_at, tz) === localDate(it.start_at, tz);
    const e = sameDay ? Math.max(s + 15, localMinutes(it.end_at, tz)) : 24 * 60;
    return { it, top: s, end: e, lane: 0, lanes: 1 };
  }).sort((a, b) => a.top - b.top || b.end - a.end);
  let cluster: typeof rows = [];
  let clusterEnd = -1;
  const flush = () => {
    const lanesEnd: number[] = [];
    for (const r of cluster) {
      let l = lanesEnd.findIndex((x) => x <= r.top);
      if (l < 0) { l = lanesEnd.length; lanesEnd.push(r.end); } else lanesEnd[l] = r.end;
      r.lane = l;
    }
    for (const r of cluster) r.lanes = lanesEnd.length;
    cluster = [];
  };
  for (const r of rows) {
    if (r.top >= clusterEnd && cluster.length) flush();
    cluster.push(r);
    clusterEnd = Math.max(clusterEnd, r.end);
  }
  if (cluster.length) flush();
  return rows;
}

function itemsOnDay(items: CalItem[], date: string, tz: string) {
  return items.filter((it) => localDate(it.start_at, tz) === date || (localDate(it.start_at, tz) < date && localDate(it.end_at, tz) >= date && !it.all_day));
}

export function G4CalendarScreen() {
  const { me } = useSession();
  const router = useRouter();
  const [st, setSt] = useUrlState({ view: "week", date: "", scope: "me", tz: "" });
  const tz = st.tz || me?.timezone || "Asia/Ho_Chi_Minh";
  const path = `/calendar${qs({ view: st.view, date: st.date || null, scope: st.scope, tz })}`;
  const state = useApi<CalendarData>(me ? path : null);
  useRealtime(["meeting.updated", "task.updated", "resync"], () => state.reload());
  const [openEvent, setOpenEvent] = React.useState<CalItem | null>(null);
  const [addOpen, setAddOpen] = React.useState(false);
  const view = (st.view as CalendarData["view"]) || "week";
  const scope = (st.scope as CalendarData["scope"]) || "me";
  const teamMonth = scope === "team" && view === "month";

  const onItem = (it: CalItem) => {
    if (it.kind === "meeting" || it.kind === "task") { if (it.href) router.push(it.href); return; }
    setOpenEvent(it);
  };

  return (
    <div>
      <PageHeader
        title="Lịch làm việc"
        subtitle="Cuộc họp, việc đến hạn và sự kiện theo múi giờ của bạn"
        actions={
          <>
            <TimezoneSelect value={tz} onChange={(v) => setSt({ tz: v === me?.timezone ? null : v })} compact label="Múi giờ hiển thị" />
            <Button icon={<Plus className="h-4 w-4" />} onClick={() => setAddOpen(true)}>Sự kiện cá nhân</Button>
            <Link href="/meetings/new" className="inline-flex h-10 items-center gap-2 rounded-md bg-primary px-4 text-sm font-semibold text-white hover:bg-primary-strong"><Plus className="h-4 w-4" aria-hidden />Tạo lịch</Link>
          </>
        }
      />
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <Tabs tabs={[{ key: "me", label: "Lịch của tôi" }, { key: "team", label: "Lịch nhóm" }, { key: "company", label: "Lịch công ty" }]} value={scope} onChange={(v) => setSt({ scope: v === "me" ? null : v })} />
      </div>
      <ApiState state={state} skeletonRows={10}>
        {(d) => (
          <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_300px]">
            <section className="min-w-0 rounded-lg border border-border bg-surface shadow-card" aria-label="Lịch">
              <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-3 sm:px-4">
                <button type="button" onClick={() => setSt({ date: d.prev })} className="grid h-10 w-10 place-items-center rounded-md border border-border-strong hover:bg-subtle" aria-label="Kỳ trước"><ChevronLeft className="h-4 w-4" /></button>
                <button type="button" onClick={() => setSt({ date: d.next })} className="grid h-10 w-10 place-items-center rounded-md border border-border-strong hover:bg-subtle" aria-label="Kỳ sau"><ChevronRight className="h-4 w-4" /></button>
                <h2 className="min-w-0 flex-1 truncate px-1 text-base font-bold text-navy sm:text-lg" aria-live="polite">{d.label}</h2>
                <Button size="sm" onClick={() => setSt({ date: null })} disabledReason={d.days.some((x) => x.is_today) ? "Đang xem kỳ có hôm nay" : null}>Hôm nay</Button>
                <SegmentedControl label="Kiểu xem" options={[{ key: "day", label: "Ngày" }, { key: "week", label: "Tuần" }, { key: "month", label: "Tháng" }]} value={view} onChange={(v) => setSt({ view: v === "week" ? null : v })} />
              </div>
              <Legend scope={scope} />
              {teamMonth ? <div className="px-4 pt-3"><Notice tone="info">Lịch nhóm hiển thị theo ngày hoặc tuần; đang hiển thị tuần đầu của tháng.</Notice></div> : null}
              {scope === "team" && d.team ? (
                <TeamMatrix data={d} days={teamMonth ? d.days.slice(0, 7) : d.days} onItem={onItem} />
              ) : view === "month" ? (
                <MonthGrid data={d} onItem={onItem} onDay={(date) => setSt({ view: "day", date })} />
              ) : (
                <>
                  <div className="hidden md:block"><TimeGrid data={d} onItem={onItem} /></div>
                  <div className="md:hidden"><AgendaList data={d} onItem={onItem} /></div>
                </>
              )}
            </section>
            <aside className="space-y-5">
              <DueTasks tasks={d.due_tasks} tz={d.tz} now={d.now} />
              <TodayList data={d} onItem={onItem} />
            </aside>
          </div>
        )}
      </ApiState>
      <EventModal item={openEvent} tz={tz} onClose={() => setOpenEvent(null)} onDeleted={() => { setOpenEvent(null); state.reload(); }} />
      <AddEventModal open={addOpen} tz={tz} defaultDate={state.data?.today ?? null} onClose={() => setAddOpen(false)} onCreated={() => { setAddOpen(false); state.reload(); }} />
    </div>
  );
}

function Legend({ scope }: { scope: string }) {
  const keys = scope === "team" ? ["meeting", "busy", "focus", "leave", "external"] : scope === "company" ? ["company", "meeting"] : ["meeting", "tentative", "focus", "private", "task", "cancelled"];
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 border-b border-border px-4 py-2 text-xs text-muted" aria-label="Chú thích màu">
      {keys.map((k) => (
        <li key={k} className="flex items-center gap-1.5"><span className={cn("h-3 w-3 rounded-sm border-l-4", COLOR[k])} aria-hidden />{KIND_LABEL[k]}</li>
      ))}
    </ul>
  );
}

function Block({ it, tz, onItem, style, compact }: { it: CalItem; tz: string; onItem: (it: CalItem) => void; style?: React.CSSProperties; compact?: boolean }) {
  const time = it.all_day ? `Hạn ${localHm(it.start_at, tz)}` : `${localHm(it.start_at, tz)} - ${localHm(it.end_at, tz)}`;
  const label = `${it.title}${itemSuffix(it)}, ${time}${it.location ? `, ${it.location}` : ""}`;
  return (
    <button type="button" onClick={() => onItem(it)} style={style} aria-label={label} title={label}
      className={cn("overflow-hidden rounded-md border-l-4 px-1.5 py-1 text-left text-[12px] leading-tight shadow-sm transition hover:brightness-95 focus-visible:outline-2 focus-visible:outline-primary", COLOR[it.color] ?? COLOR.meeting, compact ? "" : "absolute")}>
      <span className="flex items-center gap-1 font-semibold">
        {it.is_private && it.kind !== "busy" ? <Lock className="h-3 w-3 shrink-0" aria-hidden /> : null}
        {it.kind === "meeting" && it.online ? <Video className="h-3 w-3 shrink-0" aria-hidden /> : null}
        <span className="truncate">{it.title}</span>
      </span>
      <span className="block truncate opacity-80">{time}{itemSuffix(it)}</span>
    </button>
  );
}

function TimeGrid({ data, onItem }: { data: CalendarData; onItem: (it: CalItem) => void }) {
  const tz = data.tz;
  const timed = data.items.filter((i) => !i.all_day);
  const allDay = data.items.filter((i) => i.all_day);
  let startH = 8;
  let endH = 18;
  for (const it of timed) {
    if (!data.days.some((d) => d.date === localDate(it.start_at, tz))) continue;
    startH = Math.min(startH, Math.floor(localMinutes(it.start_at, tz) / 60));
    const sameDay = localDate(it.end_at, tz) === localDate(it.start_at, tz);
    endH = Math.max(endH, sameDay ? Math.ceil(localMinutes(it.end_at, tz) / 60) : 24);
  }
  const hours = Array.from({ length: endH - startH }, (_, i) => startH + i);
  const now = useServerClock(data.now, 60_000);
  const nowDate = localDate(now, tz);
  const nowMin = localMinutes(now, tz);
  const height = hours.length * HOUR_PX;
  const scrollRef = React.useRef<HTMLDivElement>(null);
  return (
    <div className="overflow-x-auto" ref={scrollRef}>
      <div style={{ minWidth: data.days.length > 1 ? 760 : 320 }}>
        <div className="grid border-b border-border" style={{ gridTemplateColumns: `60px repeat(${data.days.length}, minmax(0,1fr))` }}>
          <div className="px-1 py-2 text-center text-[11px] font-semibold text-muted">{data.gmt}</div>
          {data.days.map((d) => (
            <div key={d.date} className={cn("border-l border-border px-1 py-2 text-center", d.is_today && "bg-primary-soft")}>
              <p className={cn("text-[12px] font-semibold", d.is_today ? "text-primary" : "text-navy")}>{wdOf(d.date)}</p>
              <p className={cn("text-[13px]", d.is_today ? "font-bold text-primary" : "text-muted")}>{d.label}</p>
            </div>
          ))}
        </div>
        {allDay.length ? (
          <div className="grid border-b border-border" style={{ gridTemplateColumns: `60px repeat(${data.days.length}, minmax(0,1fr))` }}>
            <div className="px-1 py-1.5 text-center text-[11px] text-muted">Hạn việc</div>
            {data.days.map((d) => (
              <div key={d.date} className="space-y-1 border-l border-border p-1">
                {allDay.filter((it) => localDate(it.start_at, tz) === d.date).map((it) => <Block key={it.key} it={it} tz={tz} onItem={onItem} compact />)}
              </div>
            ))}
          </div>
        ) : null}
        <div className="relative grid" style={{ gridTemplateColumns: `60px repeat(${data.days.length}, minmax(0,1fr))`, height }}>
          <div className="relative">
            {hours.map((h, i) => <span key={h} className="absolute right-2 -translate-y-1/2 text-[11px] tabular-nums text-muted" style={{ top: i * HOUR_PX }}>{i === 0 ? "" : `${String(h).padStart(2, "0")}:00`}</span>)}
          </div>
          {data.days.map((d) => {
            const placed = layoutDay(itemsOnDay(timed, d.date, tz), tz);
            return (
              <div key={d.date} className={cn("relative border-l border-border", d.is_today && "bg-primary-soft/30")}>
                {hours.map((h, i) => <div key={h} className="absolute inset-x-0 border-t border-border/70" style={{ top: i * HOUR_PX }} aria-hidden />)}
                {placed.map(({ it, top, end, lane, lanes }) => {
                  const startDay = localDate(it.start_at, tz) === d.date;
                  const t0 = startDay ? top : 0;
                  const y = Math.max(0, (t0 - startH * 60) * (HOUR_PX / 60));
                  const h = Math.max(24, (Math.min(end, endH * 60) - Math.max(t0, startH * 60)) * (HOUR_PX / 60) - 2);
                  return <Block key={it.key} it={it} tz={tz} onItem={onItem} style={{ top: y + 1, height: h, left: `calc(${(lane / lanes) * 100}% + 2px)`, width: `calc(${100 / lanes}% - 4px)` }} />;
                })}
                {d.date === nowDate && nowMin >= startH * 60 && nowMin <= endH * 60 ? (
                  <div className="pointer-events-none absolute inset-x-0 z-10 flex items-center" style={{ top: (nowMin - startH * 60) * (HOUR_PX / 60) }} aria-label={`Bây giờ ${localHm(now, tz)}`}>
                    <span className="-ml-1 h-2.5 w-2.5 rounded-full bg-danger" />
                    <span className="h-0.5 flex-1 bg-danger" />
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function AgendaList({ data, onItem }: { data: CalendarData; onItem: (it: CalItem) => void }) {
  const tz = data.tz;
  const days = data.days.map((d) => ({ d, items: itemsOnDay(data.items, d.date, tz).sort((a, b) => a.start_at.localeCompare(b.start_at)) }));
  if (!days.some((x) => x.items.length)) return <EmptyHint icon={<CalendarDays className="h-6 w-6" />} title="Chưa có lịch trong khoảng này" description="Bấm Tạo lịch để đặt cuộc họp mới." />;
  return (
    <ol className="divide-y divide-border">
      {days.filter((x) => x.items.length || x.d.is_today).map(({ d, items }) => (
        <li key={d.date} className="px-3 py-3">
          <p className={cn("mb-2 text-sm font-bold", d.is_today ? "text-primary" : "text-navy")}>{d.is_today ? "Hôm nay, " : ""}{wdOf(d.date)} {dmyOf(d.date)}</p>
          {items.length ? (
            <ul className="space-y-2">
              {items.map((it) => <li key={it.key}><Block it={it} tz={tz} onItem={onItem} compact /></li>)}
            </ul>
          ) : <p className="text-sm text-muted">Không có lịch</p>}
        </li>
      ))}
    </ol>
  );
}

function MonthGrid({ data, onItem, onDay }: { data: CalendarData; onItem: (it: CalItem) => void; onDay: (date: string) => void }) {
  const tz = data.tz;
  return (
    <div className="overflow-x-auto">
      <div className="grid min-w-[640px] grid-cols-7">
        {["Thứ Hai", "Thứ Ba", "Thứ Tư", "Thứ Năm", "Thứ Sáu", "Thứ Bảy", "Chủ nhật"].map((w) => <div key={w} className="border-b border-border px-2 py-2 text-center text-[12px] font-semibold text-navy">{w}</div>)}
        {data.days.map((d) => {
          const items = itemsOnDay(data.items, d.date, tz).sort((a, b) => a.start_at.localeCompare(b.start_at));
          return (
            <div key={d.date} className={cn("min-h-[104px] border-b border-l border-border p-1.5", !d.in_month && "bg-subtle/60", d.is_today && "bg-primary-soft/50")}>
              <button type="button" onClick={() => onDay(d.date)} className={cn("mb-1 rounded px-1.5 text-[13px] font-semibold hover:bg-subtle", d.is_today ? "bg-primary text-white hover:bg-primary-strong" : d.in_month ? "text-navy" : "text-muted")} aria-label={`Xem ngày ${dmyOf(d.date)}`}>{Number(d.date.slice(8))}</button>
              <ul className="space-y-0.5">
                {items.slice(0, 3).map((it) => (
                  <li key={it.key}>
                    <button type="button" onClick={() => onItem(it)} className={cn("block w-full truncate rounded border-l-2 px-1 text-left text-[11px]", COLOR[it.color] ?? COLOR.meeting)} title={it.title}>
                      {it.all_day ? "Hạn: " : `${localHm(it.start_at, tz)} `}{it.title}
                    </button>
                  </li>
                ))}
                {items.length > 3 ? <li><button type="button" onClick={() => onDay(d.date)} className="px-1 text-[11px] font-semibold text-primary hover:underline">+{items.length - 3} lịch khác</button></li> : null}
              </ul>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function TeamMatrix({ data, days, onItem }: { data: CalendarData; days: CalendarData["days"]; onItem: (it: CalItem) => void }) {
  const tz = data.tz;
  const team = data.team ?? [];
  return (
    <div className="overflow-x-auto">
      <p className="px-4 pt-3 text-xs text-muted">Lịch nhóm chỉ hiển thị khung giờ bận. Lịch riêng tư và cuộc họp bạn không được mời hiện là "Bận", không hiện tên.</p>
      <table className="mt-2 w-full min-w-[760px] table-fixed border-collapse text-[12px]">
        <caption className="sr-only">Rảnh bận của nhóm theo ngày</caption>
        <thead>
          <tr>
            <th scope="col" className="w-44 border-b border-border px-3 py-2 text-left font-semibold text-navy">Thành viên</th>
            {days.map((d) => <th key={d.date} scope="col" className={cn("border-b border-l border-border px-1 py-2 text-center font-semibold", d.is_today ? "bg-primary-soft text-primary" : "text-navy")}>{wdOf(d.date)}<br /><span className="font-normal text-muted">{d.label}</span></th>)}
          </tr>
        </thead>
        <tbody>
          {team.map((row, ri) => (
            <tr key={row.member?.id ?? `row-${ri}`} className="align-top">
              <th scope="row" className="border-b border-border px-3 py-2 text-left font-normal">
                <span className="flex items-center gap-2"><Avatar member={row.member} size={26} showPresence /><span className="min-w-0"><span className="block truncate font-semibold text-navy">{row.member?.display_name}</span><span className="block truncate text-[11px] text-muted">{row.member?.title}</span></span></span>
              </th>
              {days.map((d) => {
                const items = itemsOnDay(row.items, d.date, tz).sort((a, b) => a.start_at.localeCompare(b.start_at));
                return (
                  <td key={d.date} className={cn("border-b border-l border-border p-1", d.is_today && "bg-primary-soft/30")}>
                    {items.length ? (
                      <ul className="space-y-1">
                        {items.map((it) => (
                          <li key={it.key}>
                            {it.kind === "busy" ? (
                              <span className={cn("block truncate rounded border-l-2 px-1 py-0.5", COLOR.busy)} title={`Bận ${localHm(it.start_at, tz)} - ${localHm(it.end_at, tz)}`}>{localHm(it.start_at, tz)}-{localHm(it.end_at, tz)} Bận</span>
                            ) : (
                              <button type="button" onClick={() => onItem(it)} className={cn("block w-full truncate rounded border-l-2 px-1 py-0.5 text-left", COLOR[it.color] ?? COLOR.meeting)} title={it.title}>{localHm(it.start_at, tz)}-{localHm(it.end_at, tz)} {it.title}</button>
                            )}
                          </li>
                        ))}
                      </ul>
                    ) : <span className="block px-1 py-0.5 text-[11px] text-success">Rảnh</span>}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function DueTasks({ tasks, tz, now }: { tasks: DueTask[]; tz: string; now: string }) {
  const today = localDate(now, tz);
  return (
    <Card title="Công việc đến hạn" icon={<CheckSquare className="h-4 w-4" />} bodyClassName="p-0" actions={<Link href="/tasks" className="text-[13px] font-semibold text-primary hover:underline">Xem tất cả</Link>}>
      {tasks.length ? (
        <ul className="divide-y divide-border">
          {tasks.slice(0, 8).map((t) => {
            const dd = localDate(t.due_at, tz);
            const urgent = t.overdue || dd === today;
            return (
              <li key={t.id}>
                <Link href={t.href} className="flex items-start gap-2.5 px-4 py-2.5 hover:bg-subtle">
                  <Square className="mt-0.5 h-4 w-4 shrink-0 text-muted" aria-hidden />
                  <span className="min-w-0">
                    <span className="block text-sm font-medium text-navy">{t.title}</span>
                    <span className={cn("text-xs", urgent ? "font-semibold text-danger" : "text-muted")}>Hạn: {dmyOf(dd)}{t.overdue ? " (quá hạn)" : dd === today ? " (hôm nay)" : ""}</span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      ) : <p className="px-4 py-5 text-sm text-muted">Không có việc đến hạn trong 7 ngày tới.</p>}
    </Card>
  );
}

function TodayList({ data, onItem }: { data: CalendarData; onItem: (it: CalItem) => void }) {
  const tz = data.tz;
  return (
    <Card title={`Lịch hôm nay (${dmyOf(data.today).slice(0, 5)})`} icon={<Clock className="h-4 w-4" />} bodyClassName="p-0">
      {data.today_items.length ? (
        <ul className="divide-y divide-border">
          {data.today_items.map((it) => (
            <li key={it.key}>
              <button type="button" onClick={() => onItem(it)} className="flex w-full items-start gap-3 px-4 py-2.5 text-left hover:bg-subtle">
                <span className="w-11 shrink-0 text-[13px] font-semibold tabular-nums text-navy">{localHm(it.start_at, tz)}</span>
                <span className="min-w-0">
                  <span className="flex items-center gap-1.5 text-sm font-medium text-navy">{it.kind === "meeting" ? <Video className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden /> : <CalendarDays className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden />}<span className="truncate">{it.title}</span></span>
                  <span className="text-xs text-muted">{localHm(it.start_at, tz)} - {localHm(it.end_at, tz)}{it.location ? ` · ${it.location}` : ""}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : <p className="px-4 py-5 text-sm text-muted">Hôm nay chưa có lịch.</p>}
    </Card>
  );
}

function EventModal({ item, tz, onClose, onDeleted }: { item: CalItem | null; tz: string; onClose: () => void; onDeleted: () => void }) {
  const { me } = useSession();
  const toast = useToast();
  const del = useAction(async (key: string, id: string) => api.del(`/calendar/events/${id}`, key));
  if (!item) return null;
  const mine = item.owner_id === me?.id && item.kind === "event";
  return (
    <Modal open onClose={onClose} title={item.title} size="sm" footer={<>
      {mine ? <Button variant="danger" icon={<Trash2 className="h-4 w-4" />} loading={del.pending} onClick={async () => { if (await del.run(item.id)) { toast.push({ tone: "success", title: "Đã xoá sự kiện" }); onDeleted(); } }}>Xoá sự kiện</Button> : null}
      <Button onClick={onClose}>Đóng</Button>
    </>}>
      <dl className="space-y-2 text-sm">
        <div className="flex gap-2"><dt className="w-24 text-muted">Thời gian</dt><dd>{dmyOf(localDate(item.start_at, tz))}, {localHm(item.start_at, tz)} - {localHm(item.end_at, tz)}</dd></div>
        <div className="flex gap-2"><dt className="w-24 text-muted">Loại</dt><dd>{KIND_LABEL[item.color] ?? item.kind}{item.is_private ? " · Riêng tư (người khác chỉ thấy Bận)" : ""}</dd></div>
        {item.location ? <div className="flex gap-2"><dt className="w-24 text-muted">Địa điểm</dt><dd className="flex items-center gap-1"><MapPin className="h-3.5 w-3.5" aria-hidden />{item.location}</dd></div> : null}
        {item.kind === "busy" ? <p className="text-muted">Lịch của người khác: chỉ hiển thị khung giờ bận, không hiển thị nội dung.</p> : null}
      </dl>
    </Modal>
  );
}

function AddEventModal({ open, tz, defaultDate, onClose, onCreated }: { open: boolean; tz: string; defaultDate: string | null; onClose: () => void; onCreated: () => void }) {
  const toast = useToast();
  const [f, setF] = React.useState({ title: "", date: "", start: "09:00", end: "10:00", kind: "personal", is_private: true, location: "" });
  React.useEffect(() => {
    if (open) setF({ title: "", date: defaultDate ?? "", start: "09:00", end: "10:00", kind: "personal", is_private: true, location: "" });
  }, [open, defaultDate]);
  const save = useAction(async (key: string) => api.post("/calendar/events", { title: f.title.trim(), start_at: toUtcIso(f.date, f.start, tz), end_at: toUtcIso(f.date, f.end, tz), timezone: tz, kind: f.kind, is_private: f.is_private, location: f.location.trim() || null }, key));
  const invalid = !f.title.trim() ? "Nhập tên sự kiện" : !f.date ? "Chọn ngày" : f.end <= f.start ? "Giờ kết thúc phải sau giờ bắt đầu" : null;
  return (
    <Modal open={open} onClose={onClose} title="Thêm sự kiện cá nhân" size="sm" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={save.pending} disabledReason={invalid} onClick={async () => { if (await save.run()) { toast.push({ tone: "success", title: "Đã thêm vào lịch" }); onCreated(); } }}>Lưu</Button></>}>
      <div className="space-y-3">
        <Field label="Tên sự kiện" htmlFor="ev-title" required><Input id="ev-title" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} maxLength={200} /></Field>
        <div className="grid grid-cols-3 gap-2">
          <Field label="Ngày" htmlFor="ev-date" required><Input id="ev-date" type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
          <Field label="Bắt đầu" htmlFor="ev-start"><Input id="ev-start" type="time" value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} /></Field>
          <Field label="Kết thúc" htmlFor="ev-end"><Input id="ev-end" type="time" value={f.end} onChange={(e) => setF({ ...f, end: e.target.value })} /></Field>
        </div>
        <Field label="Loại" htmlFor="ev-kind">
          <Select id="ev-kind" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>
            <option value="personal">Cá nhân</option>
            <option value="focus">Thời gian tập trung</option>
            <option value="leave">Nghỉ</option>
            <option value="external">Làm việc bên ngoài</option>
          </Select>
        </Field>
        <Field label="Địa điểm" htmlFor="ev-loc"><Input id="ev-loc" value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} maxLength={200} /></Field>
        <Checkbox label="Riêng tư" description="Người khác chỉ thấy khung giờ Bận, không thấy tên sự kiện." checked={f.is_private} onChange={(v) => setF({ ...f, is_private: v })} />
        <p className="text-xs text-muted">Giờ theo múi giờ đang chọn ({tz}).</p>
      </div>
    </Modal>
  );
}
