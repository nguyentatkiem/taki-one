"use client";
/**
 * M03 Bàn làm việc của tôi (máy tính) + M33 Mobile bàn làm việc (điện thoại, cùng route).
 * Chỉ bản ghi được giao hoặc được chia sẻ cho bạn. Nhận lead gọi POST /api/v1/leads/:id/accept (compare-and-swap của G1).
 * Hoàn thành một việc không tự đánh dấu cơ hội thắng. Điện thoại: thao tác một tay, vùng chạm ≥ 44px, không hiện danh sách đội.
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CalendarDays, CheckCircle2, ChevronRight, Hand, PlayCircle, Users } from "lucide-react";
import { Button, Card, EmptyState, KeyValue, Notice, StatusBadge, Tabs, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { useBadges } from "@/components/shell";
import { KpiTile, hm, moneyText, pctText, toneOf, type Risk } from "@/components/g6-report";
import { api, useAction, useApi } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { dmy, weekdayName } from "@/lib/format";
import { useSession } from "@/lib/session";

interface WorkItem { key: string; type: string; id: string; code: string | null; title: string; subtitle: string; due_at: string | null; tone: string; badge: string; action: { kind: "accept" | "open"; label: string; href: string; lead_id?: string; expected_version?: number } }
interface Workspace {
  date: string;
  timezone: string;
  stats: { leads_to_accept: number; leads_to_accept_breached: number; appointments_today: number; appointment_times: string[]; tasks_due: number; tasks_overdue: number; my_open_opportunities: number; my_open_amount: string; currency: string };
  rhythm: { done: number; total: number; remaining: number; support: { id: string; label: string; detail: string; href: string }[] };
  personal: { closed_revenue: string; closed_count: number; target: string | null; target_reason: string | null; attainment: number | null; currency: string; period: string };
  priority: WorkItem[];
  leads_to_accept: { id: string; code: string; full_name: string | null; org_name: string | null; source: string; accept_due_at: string | null; sla: string; score: number | null; version: number; href: string }[];
  queue: { id: string; code: string; full_name: string | null; queue_reason: string | null; received_at: string; href: string }[];
  appointments: { id: string; kind: string; subject: string; start_at: string; end_at: string | null; location: string | null; status: string; customer_name: string | null; opportunity_code: string | null; workspace_sync_state: string | null; href: string }[];
  upcoming: { id: string; kind: string; subject: string; start_at: string; customer_name: string | null; location: string | null; href: string }[];
  opportunities: { id: string; code: string; name: string; customer_name: string; stage_name: string; next_action: string | null; next_action_due_at: string | null; risks: Risk[]; shared: boolean; href: string }[];
  overdue_tasks: { id: string; subject: string; due_at: string; code: string | null; customer_name: string | null; href: string }[];
  follow_ups: { id: string; type: string; code: string | null; title: string | null; due_at: string | null; name: string | null; href: string }[];
  team: { leads_unaccepted: number; overdue_tasks: number; queue: number } | null;
  scope_note: string;
}

type Tab = "priority" | "leads" | "tasks" | "follow";

function dateLabel(date: string): string {
  const [y, m, d] = date.split("-");
  return `${weekdayName(date)}, ${Number(d)} tháng ${Number(m)} năm ${y}`;
}

export default function WorkspacePage() {
  const st = useApi<Workspace>("/workspace");
  const router = useRouter();
  const toast = useToast();
  const { refresh } = useBadges();
  const { can } = useSession();
  const [tab, setTab] = React.useState<Tab>("priority");
  useRealtime(["lead.updated", "lead.assigned", "activity.updated", "opportunity.updated", "approval.updated", "quote.updated"], () => st.reload());
  const accept = useAction(async (key: string, lead: { id: string; version: number }) => api.post<{ id: string; version: number }>(`/leads/${lead.id}/accept`, { expected_version: lead.version }, key));
  const onAccept = async (lead: { id: string; version: number; code?: string | null }) => {
    const r = await accept.run(lead);
    if (r) toast.push({ tone: "success", title: "Đã nhận lead", detail: lead.code ? `${lead.code} đã thuộc về bạn. Liên hệ đầu trong hạn SLA.` : undefined });
    st.reload();
    refresh();
  };
  const canAccept = can("lead.accept");

  const ItemRow = ({ i, mobile }: { i: WorkItem; mobile?: boolean }) => (
    <li className={mobile ? "flex min-h-[64px] items-center gap-3 py-3" : "flex items-start justify-between gap-3 py-3.5"}>
      <span aria-hidden className={`mt-1.5 h-2.5 w-2.5 shrink-0 self-start rounded-full ${i.tone === "danger" ? "bg-danger" : i.tone === "warning" ? "bg-warning" : "bg-primary"}`} />
      <div className="min-w-0 flex-1">
        <Link href={i.action.href} className={`block font-semibold text-navy hover:text-primary hover:underline ${mobile ? "text-[17px]" : ""}`}>{i.title}</Link>
        <p className={`text-muted ${mobile ? "text-base" : "text-[13px]"}`}>{i.subtitle}</p>
      </div>
      {i.action.kind === "accept" && i.action.lead_id ? (
        <Button size={mobile ? "lg" : "sm"} variant="primary" className={mobile ? "min-h-11" : undefined} icon={<Hand className="h-4 w-4" />} loading={accept.pending} disabledReason={canAccept ? null : "Bạn không có quyền nhận lead"} onClick={() => onAccept({ id: i.action.lead_id!, version: i.action.expected_version ?? 1, code: i.code })}>
          {mobile ? "Nhận" : i.action.label}
        </Button>
      ) : (
        <Link href={i.action.href} className={mobile ? "grid h-11 w-11 shrink-0 place-items-center rounded-full text-muted hover:bg-subtle" : "shrink-0"} aria-label={`${i.action.label}: ${i.title}`}>
          {mobile ? <ChevronRight className="h-5 w-5" aria-hidden /> : <StatusBadge tone={toneOf(i.tone)}>{i.badge}</StatusBadge>}
        </Link>
      )}
    </li>
  );

  return (
    <div className="mx-auto max-w-[1280px]">
      <ApiState state={st}>
        {(d) => {
          const first = d.priority[0] ?? null;
          const firstLead = d.leads_to_accept[0] ?? null;
          const apptText = d.stats.appointment_times.length ? d.stats.appointment_times.map((t) => hm(t)).join(" và ") : "Không có lịch hôm nay";
          const tasks = d.priority.filter((i) => i.type === "activity" || i.type === "appointment" || i.type === "opportunity");
          const tabItems: Record<Tab, WorkItem[]> = { priority: d.priority, leads: d.priority.filter((i) => i.type === "lead" || i.type === "queue"), tasks, follow: d.priority.filter((i) => i.type === "follow_up") };
          return (
            <>
              {/* ---------------- M33 điện thoại ---------------- */}
              <div className="space-y-4 md:hidden">
                <div>
                  <p className="text-[13px] font-bold uppercase tracking-wide text-primary">M33 · Sales di động</p>
                  <h1 className="mt-1 text-[28px] font-extrabold text-navy">Bàn làm việc</h1>
                  <p className="text-base text-muted">{dateLabel(d.date)}</p>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <Link href={firstLead ? firstLead.href : "/leads"} className="block min-h-[44px] rounded-xl border border-border bg-surface p-4 shadow-card">
                    <span className="block text-base text-muted">Lead cần nhận</span>
                    <span className="mt-1 block text-[32px] font-extrabold text-navy">{d.stats.leads_to_accept}</span>
                    <span className={`block text-base ${d.stats.leads_to_accept_breached ? "text-danger" : "text-muted"}`}>{d.stats.leads_to_accept_breached ? `${d.stats.leads_to_accept_breached} quá hạn nhận` : "Còn trong hạn"}</span>
                  </Link>
                  <Link href="/activities" className="block min-h-[44px] rounded-xl border border-border bg-surface p-4 shadow-card">
                    <span className="block text-base text-muted">Việc đến hạn</span>
                    <span className="mt-1 block text-[32px] font-extrabold text-navy">{d.stats.tasks_due}</span>
                    <span className={`block text-base ${d.stats.tasks_overdue ? "text-danger" : "text-muted"}`}>{d.stats.tasks_overdue ? `${d.stats.tasks_overdue} việc quá hạn` : "Không có việc quá hạn"}</span>
                  </Link>
                </div>
                <Button variant="primary" size="lg" className="w-full min-h-12 text-base" icon={<PlayCircle className="h-5 w-5" />} disabledReason={firstLead ? (canAccept ? null : "Bạn không có quyền nhận lead") : "Không có lead mới cần nhận"} onClick={() => firstLead && onAccept({ id: firstLead.id, version: firstLead.version, code: firstLead.code })} loading={accept.pending}>
                  {firstLead ? `Xử lý lead mới · ${firstLead.code}` : "Xử lý lead mới"}
                </Button>
                <section className="rounded-xl border border-border bg-surface p-4 shadow-card">
                  <h2 className="text-[20px] font-bold text-navy">Ưu tiên hôm nay</h2>
                  {d.priority.length ? <ul className="mt-1 divide-y divide-border">{d.priority.slice(0, 6).map((i) => <ItemRow key={i.key} i={i} mobile />)}</ul> : <p className="py-4 text-base text-muted">Không còn việc ưu tiên hôm nay.</p>}
                </section>
                <section className="rounded-xl border border-border bg-surface p-4 shadow-card">
                  <h2 className="text-[20px] font-bold text-navy">Cuộc hẹn sắp tới</h2>
                  {d.upcoming.length ? (
                    <ul className="mt-2 space-y-2">
                      {d.upcoming.slice(0, 3).map((a) => <li key={a.id} className="text-[17px] font-semibold text-navy">{hm(a.start_at)} · {a.customer_name ?? a.subject}<span className="block text-base font-normal text-muted">{dmy(a.start_at)}{a.location ? ` · ${a.location}` : ""}</span></li>)}
                    </ul>
                  ) : <p className="py-2 text-base text-muted">Chưa có cuộc hẹn sắp tới.</p>}
                  <Link href="/activities" className="mt-4 flex min-h-12 items-center justify-center rounded-lg bg-primary text-base font-semibold text-white hover:bg-primary-strong">Xem lịch</Link>
                </section>
                <section className="rounded-xl border border-border bg-surface p-4 shadow-card">
                  <h2 className="text-[18px] font-bold text-navy">Chỉ số cá nhân tháng này</h2>
                  <p className="mt-1 text-base text-text">Doanh số chốt {moneyText(d.personal.closed_revenue, d.personal.currency)}{d.personal.target ? ` / mục tiêu ${moneyText(d.personal.target, d.personal.currency)} (${pctText(d.personal.attainment)})` : ""}</p>
                  {d.personal.target_reason ? <p className="text-base text-muted">{d.personal.target_reason}</p> : null}
                </section>
              </div>

              {/* ---------------- M03 máy tính ---------------- */}
              <div className="hidden md:block">
                <PageHeader code="M03" title="Bàn làm việc của tôi" subtitle={`${dateLabel(d.date)} · ${d.scope_note}`} actions={<Button variant="primary" size="lg" icon={<PlayCircle className="h-4 w-4" />} disabledReason={first ? null : "Không còn việc cần xử lý"} onClick={() => first && router.push(first.action.href)}>Bắt đầu xử lý</Button>} />
                <div className="space-y-5">
                  <MetaBar meta={st.meta} onRefresh={st.reload} label="Cập nhật lúc" />
                  <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
                    <KpiTile label="Lead cần nhận" value={String(d.stats.leads_to_accept)} sub={d.stats.leads_to_accept_breached ? `${d.stats.leads_to_accept_breached} lead quá hạn nhận` : "Còn trong hạn nhận"} tone={d.stats.leads_to_accept_breached ? "bad" : "neutral"} onOpen={() => setTab("leads")} openLabel="Xem lead mới" />
                    <KpiTile label="Cuộc hẹn hôm nay" value={String(d.stats.appointments_today)} sub={apptText} onOpen={() => router.push("/activities")} openLabel="Mở lịch" />
                    <KpiTile label="Việc đến hạn" value={String(d.stats.tasks_due)} sub={d.stats.tasks_overdue ? `${d.stats.tasks_overdue} việc quá hạn` : "Không có việc quá hạn"} tone={d.stats.tasks_overdue ? "warn" : "neutral"} onOpen={() => setTab("tasks")} openLabel="Xem việc của tôi" />
                    <KpiTile label="Cơ hội của tôi" value={String(d.stats.my_open_opportunities)} sub={`${moneyText(d.stats.my_open_amount, d.stats.currency)} trước thuế`} onOpen={() => router.push("/pipeline")} openLabel="Mở pipeline" />
                  </div>
                  <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
                    <Card className="lg:col-span-2" title="Hàng đợi làm việc">
                      <Tabs<Tab> value={tab} onChange={setTab} tabs={[
                        { key: "priority", label: "Ưu tiên", badge: <span className="text-xs text-muted">{tabItems.priority.length}</span> },
                        { key: "leads", label: "Lead mới", badge: <span className="text-xs text-muted">{tabItems.leads.length}</span> },
                        { key: "tasks", label: "Việc của tôi", badge: <span className="text-xs text-muted">{tabItems.tasks.length}</span> },
                        { key: "follow", label: "Nhắc follow-up", badge: <span className="text-xs text-muted">{tabItems.follow.length}</span> }
                      ]} />
                      {tabItems[tab].length ? <ul className="divide-y divide-border">{tabItems[tab].map((i) => <ItemRow key={i.key} i={i} />)}</ul> : <div className="pt-4"><EmptyState title="Không có mục nào" description="Mục được giao hoặc chia sẻ cho bạn sẽ xuất hiện ở đây." icon={<CheckCircle2 className="h-8 w-8" aria-hidden />} /></div>}
                    </Card>
                    <div className="space-y-5">
                      <Card title="Nhịp làm việc">
                        <KeyValue items={[
                          { label: "Đã hoàn thành hôm nay", value: `${d.rhythm.done} / ${d.rhythm.total} việc` },
                          { label: "Việc còn lại", value: d.rhythm.remaining },
                          { label: "Cần hỗ trợ", value: d.rhythm.support.length ? <span className="flex flex-col items-end gap-0.5">{d.rhythm.support.map((s) => <Link key={s.id} href={s.href} className="text-primary hover:underline" title={s.detail}>{s.label}</Link>)}</span> : "Không có" },
                          { label: "Doanh số chốt tháng này", value: moneyText(d.personal.closed_revenue, d.personal.currency) },
                          { label: "Mục tiêu tháng", value: d.personal.target ? `${moneyText(d.personal.target, d.personal.currency)} · ${pctText(d.personal.attainment)}` : d.personal.target_reason ?? "Chưa có dữ liệu" }
                        ]} />
                        <Notice className="mt-4">Ưu tiên việc quá hạn rồi đến lead mới theo SLA. Hoàn thành một việc không tự đổi trạng thái cơ hội.</Notice>
                        <div className="mt-4"><Link href="/activities" className="inline-flex h-10 items-center gap-2 rounded-md border border-border-strong px-4 text-sm font-semibold text-navy hover:bg-subtle"><CalendarDays className="h-4 w-4" aria-hidden />Xem lịch hôm nay</Link></div>
                      </Card>
                      {d.team ? (
                        <Card title="Đội của bạn (số đếm)" icon={<Users className="h-4 w-4" />}>
                          <KeyValue items={[{ label: "Lead đội chưa nhận", value: d.team.leads_unaccepted }, { label: "Lead hàng chờ chưa chia", value: d.team.queue }, { label: "Việc quá hạn của đội", value: d.team.overdue_tasks }]} />
                          <div className="mt-3 flex flex-wrap gap-3 text-sm"><Link href="/reports/team" className="text-primary hover:underline">Hiệu suất đội</Link><Link href="/leads/routing" className="text-primary hover:underline">Chia lead</Link></div>
                        </Card>
                      ) : null}
                    </div>
                  </div>
                </div>
              </div>
            </>
          );
        }}
      </ApiState>
    </div>
  );
}
