"use client";
/**
 * M16 Lịch thu tiền nhiều đợt (G3). Bảng đợt: điều kiện, hạn (hoặc "Chưa xác định hạn"), phải thu, phân bổ ròng theo thác nước FIFO,
 * số dư; tổng các đợt = nghĩa vụ hiện tại; đề xuất lịch mới (kiểm tổng trực tiếp) gửi duyệt; bản chờ duyệt với phần thay đổi;
 * lịch sử phiên bản kèm mapping số đã thu tại lúc chuyển (lịch do điều chỉnh đơn ở G1 cũng hiển thị ở đây).
 */
import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { CalendarPlus, Flag } from "lucide-react";
import { Button, Card } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { DatasetBadge, Money, NoteBox, StatTile, TimeText } from "@/components/common";
import { ApprovalDecision, BUCKET_TONE, CardLine, Chip, OfflineBanner, ResponsiveTable, SCHEDULE_TONE, dadd, useMoneyOnline } from "@/components/g3-money";
import { ScheduleProposalForm, TriggerModal, type ScheduleData, type ScheduleItem } from "@/components/g3-schedule";
import { useApi } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";
import { dmy, money, moneyShort } from "@/lib/format";

function summaryText(d: ScheduleData): string {
  const c = d.current;
  if (!c) return "Đơn chưa có lịch thu đang hiệu lực.";
  const open = c.items.filter((i) => i.remaining && i.remaining !== "0");
  const parts = open.map((i) => `${i.label} còn ${moneyShort(i.remaining)}${i.due_state === "undetermined" ? " (chưa xác định hạn)" : i.days_overdue ? ` (quá hạn ${i.days_overdue} ngày)` : ""}`);
  const head = parts.length ? `${parts.join(". ")}.` : "Các đợt đã thu đủ.";
  return `${head} Tổng các đợt ${moneyShort(c.total)}, ${c.matches_obligation ? "bằng nghĩa vụ hiện tại của đơn" : `lệch ${money(c.diff, d.order.currency)} so với nghĩa vụ hiện tại`}.`;
}

function ItemCard({ i, currency, onTrigger }: { i: ScheduleItem; currency: string; onTrigger?: () => void }) {
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <span className="font-bold text-navy">{i.label}</span>
        {i.bucket_label ? <Chip tone={BUCKET_TONE[i.bucket ?? "not_due"]}>{i.bucket_label}</Chip> : null}
      </div>
      <CardLine label="Điều kiện">{i.trigger_label}</CardLine>
      <CardLine label="Hạn">{i.due_label}</CardLine>
      <CardLine label="Phải thu"><Money value={i.amount} currency={currency} /></CardLine>
      <CardLine label="Đã thu ròng"><Money value={i.allocated_net ?? null} currency={currency} /></CardLine>
      <CardLine label="Còn lại" strong><Money value={i.remaining ?? null} currency={currency} /></CardLine>
      {onTrigger ? <Button size="sm" className="mt-2 h-11 w-full" icon={<Flag className="h-4 w-4" />} onClick={onTrigger}>Ghi nhận mốc</Button> : null}
    </div>
  );
}

export default function SchedulePage() {
  const { id } = useParams<{ id: string }>();
  const { session } = useSession();
  const state = useApi<ScheduleData>(`/orders/${id}/schedule`);
  const { online } = useMoneyOnline(state.reload);
  const [propose, setPropose] = React.useState(false);
  const [trigger, setTrigger] = React.useState<ScheduleItem | null>(null);
  useRealtime(["schedule.updated", "allocation.updated", "order.updated", "approval.updated", "resync"], (e: any) => {
    if (!e?.data?.order_id || e.data.order_id === id || e.data.id === id || e.type !== "schedule.updated") state.reload();
  });
  const d = state.data;
  return (
    <>
      <PageHeader
        code="M16"
        title="Lịch thu tiền nhiều đợt"
        subtitle={d ? `${d.order.code} · ${d.order.customer_name} · Phạm vi được cấp quyền` : "Đợt · Phạm vi được cấp quyền"}
        breadcrumb={d ? [{ href: `/orders/${d.order.id}`, label: d.order.code }, { href: `/orders/${d.order.id}/schedule`, label: "Lịch thu" }] : undefined}
        badges={d ? <DatasetBadge dataset={d.order.dataset} /> : null}
        actions={d ? <Button variant="primary" size="lg" className="w-full md:w-auto" icon={<CalendarPlus className="h-5 w-5" />} disabledReason={!d.permissions.can_propose ? d.permissions.can_propose_reason : !online ? "Mất kết nối: không gửi đề xuất" : null} onClick={() => setPropose(true)}>Đề xuất lịch mới</Button> : null}
      />
      <OfflineBanner online={online} />
      <ApiState state={state}>
        {(d) => {
          const cur = d.current;
          const cy = d.order.currency;
          return (
            <div className="space-y-5">
              <MetaBar meta={state.meta} onRefresh={state.reload} />
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-5">
                <StatTile label={`Đơn ${d.order.code}`} value={moneyShort(d.ledger.obligation)} hint={d.ledger.adjustments_down !== "0" || d.ledger.adjustments_up !== "0" ? "Sau điều chỉnh" : "Nghĩa vụ hiện tại"} href={`/orders/${d.order.id}`} />
                <StatTile label="Đã phân bổ ròng" value={moneyShort(d.ledger.net_allocated)} hint={d.ledger.refunded !== "0" ? `Sau hoàn ${moneyShort(d.ledger.refunded)}` : "Thu ròng phân bổ vào đơn"} />
                <StatTile label="Còn phải thu" value={moneyShort(d.ledger.receivable)} tone={d.aging.overdue !== "0" ? "bad" : "neutral"} hint={d.aging.overdue !== "0" ? `Quá hạn ${moneyShort(d.aging.overdue)}` : d.aging.no_due !== "0" ? `Chưa xác định hạn ${moneyShort(d.aging.no_due)}` : d.ledger.receivable === "0" ? "Đã thu đủ" : "Chưa đến hạn"} />
                <StatTile label="Phiên bản lịch" value={cur ? `v${cur.version}` : "Chưa có"} hint={cur ? (cur.approved_by ? "Đã duyệt" : cur.mapping?.rule ? "Áp dụng theo quy tắc" : "Đang hiệu lực") : "Chưa lập lịch"} />
              </div>

              <Card title={d.ledger.adjustments_down !== "0" ? "Lịch thu tiền sau điều chỉnh" : "Lịch thu tiền đang hiệu lực"} subtitle={cur ? `v${cur.version}${cur.reason ? ` · ${cur.reason}` : ""}` : undefined} actions={cur ? <Chip tone="success">Đang hiệu lực</Chip> : null}>
                {cur ? (
                  <div className="space-y-4">
                    <ResponsiveTable
                      caption={`Các đợt thu của ${d.order.code}`}
                      head={["Đợt thu", "Điều kiện", "Ngày đến hạn", "Nghĩa vụ", "Đã thu ròng", "Còn lại", "Trạng thái"]}
                      align={["left", "left", "left", "right", "right", "right", "left"]}
                      rows={cur.items.map((i) => {
                        const canTrig = d.permissions.can_trigger && i.trigger_kind !== "date" && !i.trigger_met_at;
                        return {
                          key: i.id,
                          cells: [
                            <span key="l">{i.label}{cur.has_sub_milestones ? <span className="block text-xs font-normal text-muted">Nhóm {i.group_no}</span> : null}</span>,
                            <span key="t">{i.trigger_label}{i.trigger_ref ? <span className="block text-xs text-muted">{i.trigger_ref}</span> : null}{i.trigger_met_at ? <span className="block text-xs text-muted">Mốc đạt <TimeText iso={i.trigger_met_at} /></span> : null}</span>,
                            <span key="d" className={i.due_state === "undetermined" ? "font-semibold text-warning" : ""}>{i.due_label}{i.due_rule ? <span className="block text-xs font-normal text-muted">{i.due_rule}</span> : null}</span>,
                            <Money key="a" value={i.amount} currency={cy} />,
                            <Money key="n" value={i.allocated_net ?? null} currency={cy} />,
                            <Money key="r" value={i.remaining ?? null} currency={cy} strong />,
                            <div key="s" className="flex flex-col items-start gap-2">
                              <Chip tone={BUCKET_TONE[i.bucket ?? "not_due"]}>{i.bucket_label}</Chip>
                              {canTrig ? <Button size="sm" icon={<Flag className="h-4 w-4" />} onClick={() => setTrigger(i)}>Ghi nhận mốc</Button> : null}
                            </div>
                          ],
                          card: <ItemCard i={i} currency={cy} onTrigger={canTrig ? () => setTrigger(i) : undefined} />
                        };
                      })}
                      footer={["Tổng các đợt", "", "", money(cur.total, cy), money(dadd(...cur.items.map((i) => i.allocated_net)), cy), money(dadd(...cur.items.map((i) => i.remaining)), cy), cur.matches_obligation ? "Khớp nghĩa vụ" : `Lệch ${money(cur.diff, cy)}`]}
                    />
                    {cur.has_sub_milestones ? (
                      <div className="rounded-lg border border-border p-3 text-sm">
                        <p className="mb-2 font-semibold text-navy">Nhóm đợt và tiểu mốc</p>
                        <ul className="space-y-1">
                          {cur.groups.map((g) => (
                            <li key={g.group_no} className="flex flex-wrap justify-between gap-2"><span>{g.label}{g.count > 1 ? ` (${g.count} tiểu mốc)` : ""}</span><span className="tabular-nums text-muted">Phải thu {money(g.amount, cy)} · Đã thu ròng {money(g.allocated_net, cy)} · Còn {money(g.remaining, cy)}</span></li>
                          ))}
                        </ul>
                      </div>
                    ) : null}
                    <NoteBox>{summaryText(d)} Số đã thu theo đợt tính bằng thứ tự hạn (FIFO) từ thu ròng phân bổ của đơn; đợt chưa có hạn không tính vào quá hạn.</NoteBox>
                  </div>
                ) : (
                  <p className="text-sm text-muted">Đơn chưa có lịch thu đang hiệu lực. Lịch được lập sau khi đơn xác nhận.</p>
                )}
              </Card>

              {d.pending ? (
                <Card title={`Đề xuất lịch v${d.pending.version} · chờ duyệt${d.pending.approval ? ` ${d.pending.approval.code}` : ""}`} subtitle={d.pending.reason ?? undefined} actions={<Chip tone="pending">Chờ duyệt</Chip>}>
                  <div className="space-y-4">
                    <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm text-muted">
                      <span>Đề nghị: {d.pending.created_by?.display_name ?? "Chưa rõ"} · <TimeText iso={d.pending.created_at} /></span>
                      {d.pending.approval?.due_at ? <span className={d.pending.approval.overdue ? "font-semibold text-danger" : ""}>Hạn duyệt: <TimeText iso={d.pending.approval.due_at} /></span> : null}
                      <span>Tổng {money(d.pending.total, cy)} · {d.pending.total_matches_obligation ? "bằng nghĩa vụ hiện tại" : "không còn khớp nghĩa vụ hiện tại"}</span>
                    </div>
                    <ResponsiveTable
                      caption="So sánh lịch hiện hành và đề xuất"
                      head={["Đợt", "Hiện hành", "Đề xuất", "Thu ròng dự kiến", "Còn lại dự kiến"]}
                      align={["left", "left", "left", "right", "right"]}
                      rows={d.pending.items.map((i) => ({
                        key: i.id,
                        highlight: i.changed,
                        cells: [
                          <span key="l">{i.label}{i.changed ? <span className="ml-2"><Chip tone="warning">Thay đổi</Chip></span> : null}</span>,
                          <span key="b">{i.before ? `${money(i.before.amount, cy)} · ${i.before.due_date ? dmy(i.before.due_date) : "Chưa xác định hạn"}` : "Đợt mới"}</span>,
                          <span key="a" className="font-semibold text-navy">{money(i.amount, cy)} · {i.due_label}</span>,
                          <Money key="p" value={i.projected_allocated_net ?? null} currency={cy} />,
                          <Money key="r" value={i.projected_remaining ?? null} currency={cy} />
                        ],
                        card: (
                          <div className="space-y-1">
                            <div className="flex justify-between gap-2"><span className="font-bold text-navy">{i.label}</span>{i.changed ? <Chip tone="warning">Thay đổi</Chip> : null}</div>
                            <CardLine label="Hiện hành">{i.before ? `${money(i.before.amount, cy)} · ${i.before.due_date ? dmy(i.before.due_date) : "Chưa xác định hạn"}` : "Đợt mới"}</CardLine>
                            <CardLine label="Đề xuất" strong>{money(i.amount, cy)} · {i.due_label}</CardLine>
                            <CardLine label="Thu ròng dự kiến"><Money value={i.projected_allocated_net ?? null} currency={cy} /></CardLine>
                          </div>
                        )
                      }))}
                    />
                    {d.pending.removed.length ? <p className="text-sm text-warning">Bỏ khỏi lịch: {d.pending.removed.map((r) => `${r.label} (${money(r.amount, cy)})`).join(", ")}</p> : null}
                    {d.pending.approval ? (
                      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
                        <Link href={`/approvals/${d.pending.approval.id}`} className="text-sm font-semibold text-primary hover:underline">Mở phê duyệt {d.pending.approval.code}</Link>
                        <ApprovalDecision
                          approval={{ ...d.pending.approval }}
                          approveLabel="Duyệt lịch"
                          onDone={state.reload}
                          items={[
                            { label: "Đơn", value: `${d.order.code} · ${d.order.customer_name}` },
                            { label: "Phiên bản", value: `Lịch v${d.pending.version} thay v${cur?.version ?? "?"}` },
                            { label: "Tổng các đợt", value: money(d.pending.total, cy) },
                            { label: "Thay đổi", value: d.pending.items.filter((i) => i.changed).map((i) => `${i.label}: ${money(i.amount, cy)}, ${i.due_label}`).join("; ") || "Không có" }
                          ]}
                          note={<p className="text-sm text-muted">Duyệt gắn đúng phiên bản và nội dung đang xem. Thu ròng hiện tại {money(d.ledger.net_allocated, cy)} áp lại theo thứ tự hạn; không ghi lại bút toán.</p>}
                        />
                      </div>
                    ) : null}
                  </div>
                </Card>
              ) : null}

              <Card title="Các phiên bản lịch" subtitle="Lịch cũ giữ nguyên để báo cáo tại thời điểm; mapping ghi số đã thu lúc chuyển lịch">
                <ol className="space-y-3">
                  {d.versions.map((v) => (
                    <li key={v.id} className="rounded-lg border border-border p-3">
                      <details>
                        <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2">
                          <span className="font-bold text-navy">v{v.version}</span>
                          <Chip tone={SCHEDULE_TONE[v.status]}>{v.status_label}</Chip>
                          <span className="text-sm tabular-nums text-navy">{money(v.total, d.order.currency)}</span>
                          {v.adjustment_code ? <Chip tone="info">Theo {v.adjustment_code}</Chip> : null}
                          {v.approval ? <Link href={`/approvals/${v.approval.id}`} className="text-sm font-semibold text-primary hover:underline">{v.approval.code}</Link> : null}
                          <span className="ml-auto text-xs text-muted">Xem các đợt</span>
                        </summary>
                        <div className="mt-3 space-y-2 text-sm">
                          {v.reason ? <p className="text-text">{v.reason}</p> : null}
                          <div className="flex flex-wrap gap-x-6 gap-y-1 text-muted">
                            <span>Lập: {v.created_by?.display_name ?? "Chưa rõ"} · <TimeText iso={v.created_at} /></span>
                            {v.activated_at ? <span>Hiệu lực: <TimeText iso={v.activated_at} />{v.approved_by ? ` · duyệt bởi ${v.approved_by.display_name}` : ""}</span> : null}
                            {v.mapping?.allocated_net_at_switch ? <span>Thu ròng lúc chuyển: {money(v.mapping.allocated_net_at_switch, d.order.currency)} (thác nước FIFO{v.mapping.from_version ? `, từ v${v.mapping.from_version}` : ""})</span> : null}
                            {v.superseded_by_version ? <span>Thay bởi v{v.superseded_by_version}</span> : null}
                          </div>
                          <ul className="divide-y divide-border rounded-md border border-border">
                            {v.items.map((i) => (
                              <li key={i.id} className="flex flex-wrap justify-between gap-2 px-3 py-2"><span>{i.label} · {i.trigger_label}</span><span className="tabular-nums">{money(i.amount, d.order.currency)} · {i.due_label}</span></li>
                            ))}
                          </ul>
                        </div>
                      </details>
                    </li>
                  ))}
                </ol>
                {d.adjustments.length ? (
                  <div className="mt-4 border-t border-border pt-3 text-sm">
                    <p className="font-semibold text-navy">Điều chỉnh nghĩa vụ của đơn</p>
                    <ul className="mt-1 space-y-1 text-muted">
                      {d.adjustments.map((a) => <li key={a.id}>{a.code}: {money(a.delta, d.order.currency)} · {a.status === "approved" ? "đã duyệt" : a.status === "pending_approval" ? "chờ duyệt" : a.status} · {a.reason}</li>)}
                    </ul>
                  </div>
                ) : null}
              </Card>
              <ScheduleProposalForm data={d} open={propose} onClose={() => setPropose(false)} onDone={state.reload} />
              <TriggerModal item={trigger} orderCode={d.order.code} open={Boolean(trigger)} onClose={() => setTrigger(null)} onDone={state.reload} nowIso={session?.now ?? new Date().toISOString()} />
            </div>
          );
        }}
      </ApiState>
    </>
  );
}
