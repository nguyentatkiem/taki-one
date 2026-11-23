"use client";
/**
 * M37 Mobile họp: danh sách lịch họp sắp tới của tôi theo ngày (nút Tham gia khi phòng mở), tab Đã qua có biên bản.
 * Dùng chung cho máy tính (/meetings).
 */
import * as React from "react";
import Link from "next/link";
import { CalendarDays, Clock, FileText, MapPin, Plus, Radio, Users, Video } from "lucide-react";
import { Tabs, cn } from "@taki/design-system";
import { useApi, useUrlState } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useRealtime } from "@/lib/realtime";
import { ApiState, PageHeader } from "./page";
import { EmptyHint, type MemberLite } from "./common";
import { MeetingStatusBadge, ResponseBadge, dmyOf, localDate, type LocalTime } from "./g4-common";

interface MeetingItem {
  id: string;
  title: string;
  status: string;
  status_label: string;
  start_at: string;
  end_at: string;
  local: LocalTime;
  duration_minutes: number;
  my_response: string;
  is_host: boolean;
  organizer: MemberLite | null;
  attendee_count: number;
  location: string | null;
  online: boolean;
  lobby_enabled: boolean;
  recording_enabled: boolean;
  join: { open: boolean; reason: string | null };
  minutes_status: string | null;
  cancelled_reason: string | null;
}

function dayTitle(date: string, today: string): string {
  const diff = Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
  const wd = ["Chủ nhật", "Thứ Hai", "Thứ Ba", "Thứ Tư", "Thứ Năm", "Thứ Sáu", "Thứ Bảy"][new Date(`${date}T00:00:00Z`).getUTCDay()];
  if (diff === 0) return `Hôm nay, ${dmyOf(date)}`;
  if (diff === 1) return `Ngày mai, ${dmyOf(date)}`;
  if (diff === -1) return `Hôm qua, ${dmyOf(date)}`;
  return `${wd}, ${dmyOf(date)}`;
}

export function G4MeetingList() {
  const { session, me } = useSession();
  const [st, setSt] = useUrlState({ range: "upcoming" });
  const state = useApi<{ range: string; tz: string; items: MeetingItem[] }>(`/meetings?range=${st.range}`);
  useRealtime(["meeting.updated", "resync"], () => state.reload());
  const tz = me?.timezone ?? "Asia/Ho_Chi_Minh";
  const today = session?.now ? localDate(session.now, tz) : "";
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        title="Cuộc họp"
        subtitle="Lịch họp của bạn theo múi giờ của bạn"
        actions={<>
          <Link href="/calendar" className="inline-flex h-11 items-center gap-2 rounded-md border border-border-strong px-4 text-sm font-semibold text-navy hover:bg-subtle"><CalendarDays className="h-4 w-4" aria-hidden />Lịch</Link>
          <Link href="/meetings/new" className="inline-flex h-11 items-center gap-2 rounded-md bg-primary px-4 text-sm font-semibold text-white hover:bg-primary-strong"><Plus className="h-4 w-4" aria-hidden />Tạo cuộc họp</Link>
        </>}
      />
      <Tabs className="mb-4" tabs={[{ key: "upcoming", label: "Sắp tới" }, { key: "past", label: "Đã qua" }]} value={st.range as "upcoming" | "past"} onChange={(v) => setSt({ range: v === "upcoming" ? null : v })} />
      <ApiState state={state}>
        {(d) => {
          if (!d.items.length) return <EmptyHint icon={<CalendarDays className="h-6 w-6" />} title={st.range === "past" ? "Chưa có cuộc họp đã qua" : "Không có cuộc họp sắp tới"} description="Tạo cuộc họp mới hoặc mở lịch để xem tuần làm việc." action={<Link href="/meetings/new" className="mt-2 inline-flex h-11 items-center rounded-md bg-primary px-4 text-sm font-semibold text-white">Tạo cuộc họp</Link>} />;
          const groups = new Map<string, MeetingItem[]>();
          for (const it of d.items) {
            const k = it.local.date;
            if (!groups.has(k)) groups.set(k, []);
            groups.get(k)!.push(it);
          }
          return (
            <div className="space-y-5">
              {[...groups.entries()].map(([date, items]) => (
                <section key={date} aria-label={dayTitle(date, today)}>
                  <h2 className={cn("mb-2 text-sm font-bold", date === today ? "text-primary" : "text-navy")}>{dayTitle(date, today)}</h2>
                  <ul className="space-y-2.5">
                    {items.map((m) => <li key={m.id}><MeetingRow m={m} /></li>)}
                  </ul>
                </section>
              ))}
            </div>
          );
        }}
      </ApiState>
    </div>
  );
}

function MeetingRow({ m }: { m: MeetingItem }) {
  const live = m.status === "live";
  return (
    <article className={cn("rounded-lg border bg-surface p-3.5 shadow-card sm:p-4", live ? "border-danger/40" : "border-border", m.status === "cancelled" && "opacity-80")}>
      <div className="flex items-start gap-3">
        <div className="w-14 shrink-0 text-center">
          <p className="text-base font-extrabold tabular-nums text-navy">{m.local.start}</p>
          <p className="text-[12px] tabular-nums text-muted">{m.local.end}</p>
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <Link href={`/meetings/${m.id}`} className={cn("min-w-0 text-[15px] font-bold text-navy hover:underline", m.status === "cancelled" && "line-through")}>{m.title}</Link>
            {m.status !== "scheduled" || m.status_label !== "Sắp diễn ra" ? <MeetingStatusBadge status={m.status} label={m.status_label} /> : null}
            {m.recording_enabled ? <span className="inline-flex items-center gap-1 text-xs font-semibold text-danger"><Radio className="h-3.5 w-3.5" aria-hidden />Đang ghi hình</span> : null}
          </div>
          <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[13px] text-muted">
            <li className="flex items-center gap-1"><Clock className="h-3.5 w-3.5" aria-hidden />{m.local.start} - {m.local.end} ({m.local.gmt}) · {m.duration_minutes} phút</li>
            <li className="flex items-center gap-1">{m.online ? <Video className="h-3.5 w-3.5" aria-hidden /> : <MapPin className="h-3.5 w-3.5" aria-hidden />}{m.location ?? (m.online ? "Phòng họp trực tuyến TAKI" : "Chưa ghi địa điểm")}</li>
            <li className="flex items-center gap-1"><Users className="h-3.5 w-3.5" aria-hidden />{m.attendee_count} người</li>
          </ul>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-[13px]">
            {m.is_host ? <span className="rounded-full bg-primary-soft px-2 py-0.5 text-xs font-semibold text-primary">Bạn chủ trì</span> : <ResponseBadge response={m.my_response} />}
            {m.status === "cancelled" && m.cancelled_reason ? <span className="text-xs text-danger">Lý do huỷ: {m.cancelled_reason}</span> : null}
          </div>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap justify-end gap-2">
        {m.minutes_status ? <Link href={`/meetings/${m.id}/minutes`} className="inline-flex h-11 items-center gap-1.5 rounded-md border border-border-strong px-4 text-sm font-semibold text-navy hover:bg-subtle"><FileText className="h-4 w-4" aria-hidden />Biên bản</Link> : null}
        <Link href={`/meetings/${m.id}`} className="inline-flex h-11 items-center rounded-md border border-border-strong px-4 text-sm font-semibold text-navy hover:bg-subtle">Chi tiết</Link>
        {m.join.open ? <Link href={`/meetings/${m.id}/lobby`} className={cn("inline-flex h-11 items-center gap-1.5 rounded-md px-5 text-sm font-semibold text-white", live ? "bg-danger hover:brightness-95" : "bg-primary hover:bg-primary-strong")}><Video className="h-4 w-4" aria-hidden />Tham gia</Link> : null}
      </div>
    </article>
  );
}
