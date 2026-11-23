"use client";
/**
 * M24 Nhắc thanh toán (G4). Mẫu, người nhận, kênh, hạn, số dư, giới hạn, điều kiện dừng. Số cần thu đọc lại từ sổ mỗi lần tải.
 * "Xem trước lịch gửi" kiểm tra lại từng nhắc (số dư, tranh chấp, người nhận, quyền liên hệ, tần suất). Gửi là mô phỏng.
 * Không gửi lại tin do thử lại (dedupe_key); khách trả đủ thì dừng chuỗi; tranh chấp mở thì tạm dừng, không xoá nợ (AC30).
 */
import * as React from "react";
import { CalendarClock, PlusCircle } from "lucide-react";
import { Button, Card, Select } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { DatasetBadge, Money, NoteBox, TimeText } from "@/components/common";
import { CreateReminderModal, ReminderCard, ReminderDrawer, SchedulePreviewDrawer, type ReminderView } from "@/components/g4-ar";
import { CardLine, Chip, MoneyOfflineBanner, Rows, useMoneyGuard, Wide } from "@/components/g4-ui";
import { qs, useApi, useUrlState } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";

interface ListData {
  items: ReminderView[];
  policy: { version: number; channels_label: string[]; max_per_week: number; min_days_between: number; quiet_hours: string | null; stop_on_dispute: boolean; stop_on_paid: boolean; auto_enabled: boolean; status_label: string; auto_label: string; approved_by_member: { display_name: string } | null; rules: string[] } | null;
  templates: { key: string; label: string }[];
  can_manage: boolean;
  note: string;
}

export default function RemindersPage() {
  const { session } = useSession();
  const [f, setF] = useUrlState({ status: "all", id: "", preview: "" });
  const state = useApi<ListData>(`/reminders${qs({ status: f.status })}`);
  const orders = useApi<{ rows: { order_id: string; order_code: string; customer: string }[] }>("/receivables");
  const guard = useMoneyGuard(state.reload);
  const [create, setCreate] = React.useState(false);
  useRealtime(["reminder.updated", "dispute.updated", "allocation.updated", "approval.updated", "resync"], () => state.reload());
  const orderOptions = React.useMemo(() => {
    const m = new Map<string, { id: string; code: string; customer: string }>();
    for (const r of orders.data?.rows ?? []) m.set(r.order_id, { id: r.order_id, code: r.order_code, customer: r.customer });
    return [...m.values()].sort((a, b) => a.code.localeCompare(b.code));
  }, [orders.data]);
  return (
    <>
      <PageHeader
        code="M24"
        title="Nhắc thanh toán"
        subtitle="Mẫu · Phạm vi được cấp quyền"
        breadcrumb={[{ href: "/receivables", label: "Công nợ" }, { href: "/receivables/reminders", label: "Nhắc thanh toán" }]}
        actions={
          <>
            <Button icon={<PlusCircle className="h-5 w-5" />} size="lg" className="w-full sm:w-auto" disabledReason={state.data && !state.data.can_manage ? "Cần quyền quản lý nhắc thu (Tài chính)" : guard.offlineReason ?? (orderOptions.length ? null : "Không có đơn còn nợ trong phạm vi")} onClick={() => setCreate(true)}>Lập nhắc</Button>
            <Wide><Button variant="primary" size="lg" className="w-full" icon={<CalendarClock className="h-5 w-5" />} disabledReason={guard.offlineReason} onClick={() => setF({ preview: "1" })}>Xem trước lịch gửi</Button></Wide>
          </>
        }
      />
      <MoneyOfflineBanner online={guard.online} reconnected={guard.reconnected} onDismiss={guard.dismiss} />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <label className="sr-only" htmlFor="rm-st">Trạng thái</label>
        <Select id="rm-st" className="h-11 w-full sm:w-auto" value={f.status} onChange={(e) => setF({ status: e.target.value })}>
          <option value="all">Tất cả trạng thái</option>
          <option value="open">Đang mở (nháp, chờ duyệt, đã lên lịch, tạm dừng)</option>
          <option value="sent">Đã gửi</option>
          <option value="stopped">Đã dừng</option>
        </Select>
        <div className="ml-auto"><MetaBar meta={state.meta} onRefresh={state.reload} /></div>
      </div>
      <ApiState state={state}>
        {(d) => (
          <div className="space-y-5">
            <Card title="Xem trước các việc nhắc thu" subtitle="Số cần thu đọc lại từ sổ tại thời điểm tải">
              <Rows
                caption="Việc nhắc thu"
                head={["Đơn", "Số cần thu", "Tình trạng", "Lịch nhắc"]}
                align={["left", "right", "left", "left"]}
                rows={[
                  ...d.items.map((r) => ({
                    key: r.id,
                    onClick: () => setF({ id: r.id }),
                    highlight: r.id === f.id,
                    cells: [
                      <span key="o">{r.order.code}<span className="block text-xs font-normal text-muted">{r.code} · {r.order.customer} · {r.template_label}</span>{r.dataset !== "DEMO-A" ? <DatasetBadge dataset={r.dataset} /> : null}</span>,
                      <Money key="m" value={r.remaining_now} />,
                      <span key="t">{r.due_label ?? "Chưa rõ"}<span className="block text-xs text-muted">{r.channel_label} · {r.recipient?.name ?? "chưa có người nhận"}</span></span>,
                      <span key="s"><Chip tone={r.status_tone}>{r.status_label}</Chip><span className="mt-1 block text-xs text-muted">{r.status === "sent" ? <>Gửi <TimeText iso={r.sent_at} /></> : <>Dự kiến <TimeText iso={r.scheduled_at} /></>}</span>{r.pause_reason ? <span className="mt-1 block text-xs text-warning">{r.pause_reason}</span> : r.live && !r.live.sendable && ["scheduled", "pending_approval", "draft"].includes(r.status) ? <span className="mt-1 block text-xs text-warning">{r.live.block_reason}</span> : null}</span>
                    ],
                    card: <ReminderCard r={r} />
                  })),
                  ...(d.policy
                    ? [{
                        key: "policy",
                        cells: ["Quy tắc kênh", "Theo quyền liên hệ", "Giới hạn tần suất", <Chip key="p" tone={d.policy.approved_by_member ? "success" : "warning"}>{d.policy.status_label}</Chip>],
                        card: (
                          <>
                            <p className="font-bold text-navy">Quy tắc kênh</p>
                            <CardLine label="Kênh">Theo quyền liên hệ</CardLine>
                            <CardLine label="Tần suất">Tối đa {d.policy.max_per_week} lần/tuần</CardLine>
                            <CardLine label="Trạng thái">{d.policy.status_label}</CardLine>
                          </>
                        )
                      }]
                    : [])
                ]}
              />
              <div className="mt-5"><NoteBox>Kiểm tra số còn phải thu và người nhận trước khi gửi. Tạm dừng nhắc với hồ sơ đang tranh chấp.</NoteBox></div>
            </Card>
            {d.policy ? (
              <Card title={`Chính sách nhắc phiên bản ${d.policy.version}`} subtitle={`${d.policy.status_label}${d.policy.approved_by_member ? ` · duyệt bởi ${d.policy.approved_by_member.display_name}` : ""} · kênh ${d.policy.channels_label.join(", ")}`}>
                <ul className="list-disc space-y-1 pl-5 text-[15px] text-navy">{d.policy.rules.map((x) => <li key={x}>{x}</li>)}</ul>
                <p className="mt-3 text-sm text-muted">{d.policy.auto_label}. Nút dừng: tạm dừng/dừng từng nhắc, hoặc lệnh dừng tự động hoá của quản trị. {d.note}</p>
              </Card>
            ) : <NoteBox tone="warning">Chưa có chính sách nhắc được duyệt: chưa gửi được nhắc nào.</NoteBox>}
            <SchedulePreviewDrawer open={f.preview === "1"} onClose={() => setF({ preview: null })} reminders={d.items} />
            <CreateReminderModal open={create} onClose={() => setCreate(false)} orders={orderOptions} templates={d.templates} nowIso={session?.now ?? new Date().toISOString()} onCreated={(id) => { state.reload(); setF({ id }); }} />
          </div>
        )}
      </ApiState>
      <ReminderDrawer id={f.id || null} onClose={() => setF({ id: null })} onChanged={state.reload} offlineReason={guard.offlineReason} />
    </>
  );
}
