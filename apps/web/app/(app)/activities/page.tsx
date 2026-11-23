"use client";
/**
 * M15 Lịch hẹn và hoạt động (máy tính: lịch tuần) / M37 Mobile lịch và kết quả gọi (<768px: lịch ngày + lưu kết quả).
 * Mở sẵn biểu mẫu: ?new=meeting&opportunity=<id>, ?new=1&lead=<id>, ?new=call&customer=<id>; chọn hoạt động: ?id=<id>.
 */
import * as React from "react";
import Link from "next/link";
import { CalendarPlus, ChevronLeft, ChevronRight, Phone } from "lucide-react";
import { Button, Card, Field, Select } from "@taki/design-system";
import type { ResponseMeta } from "@taki/contracts";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { EmptyHint, MemberPicker, type MemberLite } from "@/components/common";
import { ActivityDetailPanel, DayAgenda, WeekCalendar } from "@/components/g4-calendar";
import { ActivityFormModal, CancelActivityDialog, RescheduleModal, type NewActivityInit } from "@/components/g4-activity-forms";
import { ActivityStatus, KindIcon, OfflineBanner, TZ_OPTIONS, addDays, fmtDayMonth, longDate, useIsMobile, type ActivityItem, type Connector } from "@/components/g4-shared";
import { qs, useApi, useUrlState } from "@/lib/api";
import { useOnline, useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";

interface ListData {
  range: { view: string; from: string; to: string; days: string[]; tz: string };
  today: string;
  now: string;
  items: ActivityItem[];
  overdue: ActivityItem[];
  counts: { total: number; planned: number; done: number; cancelled: number; overdue: number; by_kind: Record<string, number> };
  workspace: Connector;
  outcomes: Record<string, Record<string, string>>;
  kinds: Record<string, string>;
}

function weekLabel(from: string, to: string): string {
  const [y1, m1, d1] = from.split("-").map(Number);
  const [y2, m2, d2] = to.split("-").map(Number);
  if (m1 === m2 && y1 === y2) return `Tuần ${d1} - ${d2} tháng ${m1} năm ${y1}`;
  return `Tuần ${d1}/${m1} - ${d2}/${m2}/${y2}`;
}

export default function ActivitiesPage() {
  const mobile = useIsMobile();
  const online = useOnline();
  const { session, can } = useSession();
  const [url, setUrl] = useUrlState({ date: "", tz: "", participant: "", kind: "", id: "", new: "", opportunity: "", lead: "", customer: "" });
  const tz = url.tz || session?.current?.member.timezone || "Asia/Ho_Chi_Minh";
  const view = mobile ? "day" : "week";
  const [person, setPerson] = React.useState<MemberLite[]>([]);
  const path = session ? `/activities${qs({ view, date: url.date || null, tz, participant: url.participant || null, kind: url.kind || null })}` : null;
  const state = useApi<ListData>(path);
  const detail = useApi<ActivityItem>(url.id ? `/activities/${url.id}${qs({ tz })}` : null);
  useRealtime(["activity.updated", "resync"], () => {
    state.reload();
    if (url.id) detail.reload();
  });
  const [reschedule, setReschedule] = React.useState<ActivityItem | null>(null);
  const [cancel, setCancel] = React.useState<ActivityItem | null>(null);
  const [slot, setSlot] = React.useState<NewActivityInit | null>(null);

  const newInit = React.useMemo<NewActivityInit | null>(() => {
    if (!url.new) return null;
    const kind = (["meeting", "call", "task", "note"].includes(url.new) ? url.new : url.lead ? "call" : "meeting") as NewActivityInit["kind"];
    return { kind, opportunity_id: url.opportunity || null, lead_id: url.lead || null, customer_id: url.customer || null };
  }, [url.new, url.opportunity, url.lead, url.customer]);
  const formInit = slot ?? newInit;
  const closeForm = () => {
    setSlot(null);
    if (url.new) setUrl({ new: null, opportunity: null, lead: null, customer: null });
  };
  const select = (a: ActivityItem) => setUrl({ id: a.id });
  const changed = (a: ActivityItem) => {
    setUrl({ id: a.id });
    state.reload();
    detail.reload();
  };
  const canUse = can("activity.use");
  const data = state.data;
  const base = url.date || data?.today || "";
  const shift = (n: number) => setUrl({ date: addDays(base, n), id: null });
  const selected = detail.data ?? null;

  const header = (
    <PageHeader
      code={mobile ? "M37 · SALES DI ĐỘNG" : "M15"}
      title={mobile ? "Lịch và kết quả gọi" : "Lịch hẹn và hoạt động"}
      subtitle={mobile ? (data ? longDate(data.range.from) : null) : "Ngày tuần · Theo quyền và phạm vi được cấp"}
      actions={canUse ? (
        <>
          {!mobile ? <Link href="/calls" className="inline-flex h-10 items-center gap-2 rounded-md border border-border-strong bg-surface px-4 text-sm font-semibold text-navy hover:bg-subtle"><Phone className="h-4 w-4" aria-hidden />Cuộc gọi</Link> : null}
          <Button variant="primary" icon={<CalendarPlus className="h-4 w-4" />} onClick={() => setSlot({ kind: "meeting", date: base || undefined })}>Tạo lịch hẹn</Button>
        </>
      ) : null}
    />
  );

  if (session && !canUse) {
    return (
      <div>
        {header}
        <Card><EmptyHint title="Bạn không có quyền dùng lịch hoạt động bán hàng" description="Hoạt động khách hàng chỉ hiển thị cho vai trò được giao xử lý khách." /></Card>
      </div>
    );
  }

  const outcomes = data?.outcomes ?? {};
  const panel = (a: ActivityItem) => (
    <ActivityDetailPanel activity={a} tz={tz} outcomes={outcomes} compact={mobile} onChanged={changed} onReload={() => { detail.reload(); state.reload(); }} onReschedule={() => setReschedule(a)} onCancel={() => setCancel(a)} />
  );

  return (
    <div>
      {header}
      <div className="mb-4 space-y-3">
        <OfflineBanner online={online} />
        <div className="flex flex-wrap items-end gap-3">
          <div className="flex items-center gap-1">
            <Button variant="secondary" size={mobile ? "lg" : "md"} aria-label={mobile ? "Ngày trước" : "Tuần trước"} icon={<ChevronLeft className="h-4 w-4" />} onClick={() => shift(mobile ? -1 : -7)} />
            <Button variant="secondary" size={mobile ? "lg" : "md"} onClick={() => setUrl({ date: null, id: null })}>Hôm nay</Button>
            <Button variant="secondary" size={mobile ? "lg" : "md"} aria-label={mobile ? "Ngày sau" : "Tuần sau"} icon={<ChevronRight className="h-4 w-4" />} onClick={() => shift(mobile ? 1 : 7)} />
          </div>
          <Field label="Múi giờ hiển thị" htmlFor="g4-view-tz" className="w-52">
            <Select id="g4-view-tz" value={tz} onChange={(e) => setUrl({ tz: e.target.value })}>
              {TZ_OPTIONS.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
            </Select>
          </Field>
          {!mobile ? (
            <>
              <Field label="Người" htmlFor="g4-view-who" className="w-48">
                <Select id="g4-view-who" value={url.participant === "me" ? "me" : url.participant ? "member" : ""} onChange={(e) => { setPerson([]); setUrl({ participant: e.target.value === "me" ? "me" : null }); }}>
                  <option value="">Tất cả trong phạm vi</option>
                  <option value="me">Của tôi</option>
                  {url.participant && url.participant !== "me" ? <option value="member">{person[0]?.display_name ?? "Người đã chọn"}</option> : null}
                </Select>
              </Field>
              <div className="w-56">
                <MemberPicker value={person} onChange={(v) => { setPerson(v); setUrl({ participant: v[0]?.id ?? null }); }} label="Lọc theo người tham gia" placeholder="Lọc theo người tham gia" />
              </div>
              <Field label="Loại" htmlFor="g4-view-kind" className="w-40">
                <Select id="g4-view-kind" value={url.kind} onChange={(e) => setUrl({ kind: e.target.value || null })}>
                  <option value="">Tất cả</option>
                  {Object.entries(data?.kinds ?? {}).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </Select>
              </Field>
            </>
          ) : null}
        </div>
        <MetaBar meta={state.meta as ResponseMeta | null} onRefresh={state.reload} label="Lịch tính đến" />
      </div>
      <ApiState state={state}>
        {(d) => mobile ? (
          <div className="space-y-4">
            <Card title="Lịch hôm nay" subtitle={longDate(d.range.from)}>
              <DayAgenda items={d.items} selectedId={url.id || null} onSelect={select} now={d.now} />
            </Card>
            {selected ? <Card title={selected.kind === "call" ? "Kết quả cuộc gọi" : "Kết quả và ghi chú"}>{panel(selected)}</Card> : d.items.length ? <p className="text-center text-base text-muted">Chọn một lịch để ghi kết quả.</p> : null}
            {d.overdue.length ? (
              <Card title="Việc quá hạn">
                <ul className="divide-y divide-border">
                  {d.overdue.map((a) => (
                    <li key={a.id}><button type="button" onClick={() => select(a)} className="flex min-h-[52px] w-full items-center gap-2 py-2 text-left text-base"><KindIcon kind={a.kind} /><span className="min-w-0 flex-1 truncate">{a.subject}</span><ActivityStatus a={a} /></button></li>
                  ))}
                </ul>
              </Card>
            ) : null}
          </div>
        ) : (
          <div className="space-y-5">
            <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_380px]">
              <Card title={weekLabel(d.range.from, d.range.to)} subtitle={`${d.counts.total} hoạt động · ${d.counts.planned} đã lên lịch · ${d.counts.done} đã xong`}>
                {d.items.length ? null : <p className="mb-3 text-sm text-muted">Tuần này chưa có hoạt động trong phạm vi bạn xem. Bấm vào ô giờ để tạo lịch hẹn.</p>}
                <WeekCalendar days={d.range.days} items={d.items} today={d.today} tz={tz} selectedId={url.id || null} onSelect={select} onSlot={(date, time) => setSlot({ kind: "meeting", date, time })} />
              </Card>
              <Card title="Cuộc hẹn đang chọn">
                {url.id ? <ApiState state={detail} skeletonRows={4}>{(a) => panel(a)}</ApiState> : <EmptyHint title="Chọn một hoạt động" description="Bấm vào lịch để xem chi tiết, đổi lịch, huỷ hoặc lưu kết quả." />}
              </Card>
            </div>
            <Card title="Việc quá hạn" subtitle="Hoạt động đã đến hạn nhưng chưa có kết quả">
              {d.overdue.length ? (
                <ul className="divide-y divide-border">
                  {d.overdue.map((a) => (
                    <li key={a.id}>
                      <button type="button" onClick={() => select(a)} className="flex w-full flex-wrap items-center gap-3 py-2.5 text-left hover:bg-subtle">
                        <KindIcon kind={a.kind} className="text-muted" />
                        <span className="min-w-0 flex-1 text-sm font-semibold text-navy">{a.subject}</span>
                        <span className="text-sm text-muted">{a.customer?.name ?? a.lead?.name ?? ""}</span>
                        <span className="text-sm text-muted">{a.local.start ? `${fmtDayMonth(a.local.start.date)} ${a.local.start.time}` : ""}</span>
                        <span className="text-sm text-muted">{a.owner?.display_name}</span>
                        <ActivityStatus a={a} />
                      </button>
                    </li>
                  ))}
                </ul>
              ) : <p className="text-sm text-muted">Không có việc quá hạn.</p>}
            </Card>
          </div>
        )}
      </ApiState>
      {formInit && data ? <ActivityFormModal open init={formInit} tz={tz} today={data.today} onClose={closeForm} onCreated={(a) => { closeForm(); changed(a); }} /> : null}
      {reschedule ? <RescheduleModal activity={reschedule} tz={tz} onClose={() => { setReschedule(null); detail.reload(); }} onDone={(a) => { setReschedule(null); changed(a); }} /> : null}
      <CancelActivityDialog activity={cancel} onClose={() => setCancel(null)} onDone={(a) => { setCancel(null); changed(a); }} />
    </div>
  );
}
