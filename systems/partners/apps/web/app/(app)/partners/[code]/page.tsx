"use client";
/** M05 · Hồ sơ đối tác 360: membership, thoả thuận, đơn, số dư (từ partner_balances), việc cần hoàn tất, lịch sử. */
import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { FileText } from "lucide-react";
import { AuditTimeline, Button, EmptyState, StatusBadge, Tabs } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { Money, MoneyShort, NoteBox, PersonLabel, SimpleTable, StatTile, TimeText } from "@/components/common";
import { DotItems, G1Card, KVRows, ShortHash, type Partner360 } from "@/components/g1-shared";
import { MembershipActions } from "@/components/g1-membership-actions";
import { InviteDialog } from "@/components/g1-invite-dialog";
import { useApi } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useRealtime } from "@/lib/realtime";

type Tab = "overview" | "membership" | "history";

function joinVi(list: string[]): string {
  if (list.length <= 1) return list[0] ?? "";
  return `${list.slice(0, -1).join(", ")} và ${list[list.length - 1]}`;
}

export default function Partner360Page() {
  const { code } = useParams<{ code: string }>();
  const { can, session } = useSession();
  const state = useApi<Partner360>(`/partners/${encodeURIComponent(code)}`);
  const refs = useApi<{ programs: { id: string; code: string; name: string; state: string }[]; today: string }>("/reference");
  const [tab, setTab] = React.useState<Tab>("overview");
  const [invite, setInvite] = React.useState(false);
  useRealtime(["partner.updated", "commission.updated", "statement.updated"], () => state.reload());
  const today = refs.data?.today ?? session?.now?.slice(0, 10) ?? "";
  const stmt = state.data?.statements[0] ?? null;
  return (
    <div>
      <PageHeader
        code="M05"
        title="Hồ sơ đối tác 360"
        subtitle="Membership · Theo phạm vi được cấp"
        breadcrumb={[{ href: "/partners", label: "Đối tác" }, { href: `/partners/${code}`, label: code }]}
        actions={
          stmt ? (
            <Link href={`/statements/${stmt.code}`} className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-md bg-primary px-5 text-[15px] font-semibold text-white hover:bg-primary-strong sm:w-auto"><FileText className="h-4 w-4" aria-hidden />Xem bảng kê</Link>
          ) : (
            <Button variant="primary" size="lg" className="w-full sm:w-auto" icon={<FileText className="h-4 w-4" />} disabledReason={!can("statement.read") ? "Cần quyền xem bảng kê" : state.data ? "Đối tác chưa có bảng kê trong kỳ" : "Đang tải"}>Xem bảng kê</Button>
          )
        }
      />
      <ApiState state={state}>
        {(d) => {
          const b = d.balances;
          const programs = d.memberships.map((m) => m.program.code);
          const live = d.memberships.filter((m) => m.state !== "terminated");
          return (
            <div className="space-y-5">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
                <StatTile label={`${d.partner.code} · ${d.partner.name}`} value={d.partner.kind_short} hint={<StatusBadge tone={d.partner.status_tone}>{d.partner.status_label}</StatusBadge>} />
                <StatTile label="Earn ròng" value={b ? <MoneyShort minor={b.net_earned} /> : "Không có quyền"} hint={b ? (d.earn_orders.length ? joinVi(d.earn_orders) : "Chưa có bút toán Earn") : d.balances_reason} />
                <StatTile label="Khả dụng" value={b ? <Money minor={b.available} /> : "Không có quyền"} hint={b ? <>Đang giữ <Money minor={b.holding} /></> : d.balances_reason} />
                <StatTile label="Đã chi" value={b ? <Money minor={b.paid} /> : "Không có quyền"} hint={b ? <>Reserved <Money minor={b.reserved} /></> : d.balances_reason} />
              </div>

              <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
                <G1Card title="Quan hệ hợp tác" className="lg:col-span-2">
                  <Tabs<Tab> tabs={[{ key: "overview", label: "Tổng quan" }, { key: "membership", label: "Membership", badge: live.length ? <span className="text-xs text-muted">{live.length}</span> : undefined }, { key: "history", label: "Lịch sử" }]} value={tab} onChange={setTab} className="mb-2" />
                  {tab === "overview" ? (
                    <KVRows items={[
                      { label: "Chương trình", value: programs.length ? programs.join(", ") : "Chưa có membership" },
                      { label: "Chính sách", value: live.map((m) => m.policy ? `${m.policy.code} / v${m.policy.version}` : `${m.program.code}: Chưa có chính sách hiệu lực`).join(", ") || "Chưa xác định" },
                      {
                        label: "Thỏa thuận",
                        value: live.length ? (
                          <span className="flex flex-wrap items-center gap-2">
                            {[...new Map(live.map((m) => [m.agreement_code, m])).values()].map((m) => (
                              <span key={m.agreement_code} className="inline-flex flex-wrap items-center gap-1.5">
                                <Link href={`/agreements/${m.agreement_code}?partner=${d.partner.code}`} className="hover:text-primary">{m.agreement_code} / v{m.agreement_version_accepted ?? m.agreement_version_required}</Link>
                                {m.needs_acceptance ? <StatusBadge tone="warning">Cần chấp thuận v{m.agreement_version_required}</StatusBadge> : null}
                              </span>
                            ))}
                          </span>
                        ) : "Chưa có"
                      },
                      { label: "Người phụ trách", value: d.partner.owner?.display_name ?? "Chưa phân công" },
                      { label: "Tài khoản nhận tiền", value: d.payout_profile.label },
                      { label: "Kênh hoạt động", value: d.partner.channels.length ? d.partner.channels.join(", ") : "Chưa khai báo" }
                    ]} />
                  ) : tab === "membership" ? (
                    d.memberships.length ? (
                      <ul className="space-y-4">
                        {d.memberships.map((m) => (
                          <li key={m.id} className="rounded-lg border border-border p-4">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <p className="font-bold text-navy">{m.code} · {m.program.code} {m.program.name}</p>
                              <StatusBadge tone={m.state_tone}>{m.state_label}</StatusBadge>
                            </div>
                            <dl className="mt-3 grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
                              <div><dt className="text-muted">Điều khoản</dt><dd className="font-semibold text-navy">{m.agreement_code} yêu cầu v{m.agreement_version_required} · đã chấp thuận {m.agreement_version_accepted ? `v${m.agreement_version_accepted}` : "chưa"}</dd></div>
                              <div><dt className="text-muted">Hiệu lực</dt><dd className="font-semibold text-navy">{m.valid_from ? <TimeText iso={m.valid_from} /> : "Chưa bắt đầu"}{m.valid_to ? <> đến <TimeText iso={m.valid_to} /></> : null}</dd></div>
                              <div><dt className="text-muted">Chính sách</dt><dd className="font-semibold text-navy">{m.policy ? `${m.policy.code} / v${m.policy.version}${m.policy.demo_only ? " (mô phỏng)" : ""}` : "Chưa có chính sách hiệu lực"}</dd></div>
                              <div><dt className="text-muted">Người phụ trách</dt><dd>{m.owner ? <PersonLabel member={m.owner} size={24} /> : "Chưa phân công"}</dd></div>
                            </dl>
                            {m.state_reason ? <p className="mt-2 text-sm text-muted">Lý do gần nhất: {m.state_reason}</p> : null}
                            {m.blocker && m.state !== "terminated" ? <div className="mt-3"><NoteBox tone="warning">Hoạt động mới đang bị chặn: {m.blocker.message}</NoteBox></div> : null}
                            <div className="mt-3">
                              {d.can.manage_membership ? <MembershipActions m={m} today={today} onDone={state.reload} /> : <p className="text-sm text-muted">Bạn chỉ có quyền xem membership.</p>}
                            </div>
                          </li>
                        ))}
                      </ul>
                    ) : <EmptyState title="Chưa có membership" description="Mời đối tác vào chương trình để tạo membership." />
                  ) : (
                    d.history.length ? <AuditTimeline items={d.history.map((h) => ({ at: h.at, title: h.title, actor: h.actor ?? undefined, detail: h.detail ?? undefined, tone: h.kind === "agreement" ? "success" : h.kind === "membership" ? "info" : "neutral" }))} /> : <EmptyState title="Chưa có lịch sử" />
                  )}
                  {d.can.invite ? (
                    <div className="mt-4 flex justify-end">
                      <Button size="sm" onClick={() => setInvite(true)} disabledReason={d.partner.status === "terminated" ? "Đối tác đã chấm dứt" : null}>Mời vào chương trình khác</Button>
                    </div>
                  ) : null}
                </G1Card>

                <G1Card title="Việc cần hoàn tất">
                  <DotItems items={d.todos.map((t) => ({ key: t.key, title: t.title, detail: t.detail, href: t.href, tone: t.tone === "warning" ? "warning" : "info" }))} empty={<p className="text-sm text-muted">Không có việc tồn đọng trong phạm vi bạn được xem.</p>} />
                </G1Card>
              </div>

              <G1Card title="Đơn được ghi nhận" actions={d.orders_reason ? null : <span className="text-sm text-muted">{d.orders.length} dòng</span>}>
                {d.orders_reason ? <p className="text-sm text-muted">{d.orders_reason}</p> : d.orders.length ? (
                  <SimpleTable
                    caption="Đơn được ghi nhận cho đối tác"
                    head={b ? ["Đơn", "Khách", "Giá trị đủ điều kiện", "Đã thu", "Hoàn", "Ghi nhận", "Giữ", "Khả dụng", "Đã chi"] : ["Đơn", "Khách", "Giá trị đủ điều kiện", "Đã thu", "Hoàn", "Ghi nhận"]}
                    rows={d.orders.map((o) => [
                      <Link key="o" href={`/orders/${o.order_id}/calculation`} className="hover:text-primary">{o.order_id}{o.order_status === "cancelled" ? " (huỷ)" : ""}</Link>,
                      o.customer_code,
                      <Money key="e" minor={o.eligible} />,
                      <Money key="c" minor={o.collected} />,
                      <Money key="r" minor={o.refunded} />,
                      o.attribution_label,
                      ...(b ? [<Money key="h" minor={o.holding ?? "0"} />, <Money key="a" minor={o.available ?? "0"} />, <Money key="p" minor={o.paid ?? "0"} />] : [])
                    ])}
                  />
                ) : <EmptyState title="Chưa có đơn được ghi nhận" />}
              </G1Card>

              <G1Card title="Chấp thuận điều khoản">
                {d.acceptances.length ? (
                  <SimpleTable
                    caption="Bằng chứng chấp thuận điều khoản"
                    head={["Phiên bản", "Hash", "Thời điểm", "Người chấp thuận", "Bằng chứng"]}
                    rows={d.acceptances.map((a) => [`${a.code} v${a.version}`, <ShortHash key="h" hash={a.content_hash} />, <TimeText key="t" iso={a.accepted_at} />, a.actor ?? "Chưa xác định", <span key="e" className="break-all text-xs">{a.evidence_ref}</span>])}
                  />
                ) : <p className="text-sm text-muted">Chưa có bằng chứng chấp thuận điều khoản.</p>}
              </G1Card>

              <MetaBar meta={state.meta} onRefresh={state.reload} />
              <InviteDialog open={invite} onClose={() => setInvite(false)} onDone={() => state.reload()} partners={[{ id: d.partner.id, code: d.partner.code, name: d.partner.name, programs: live.map((m) => m.program.code) }]} programs={refs.data?.programs ?? []} presetPartner={d.partner.id} />
            </div>
          );
        }}
      </ApiState>
    </div>
  );
}
