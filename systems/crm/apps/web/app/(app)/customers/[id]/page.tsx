"use client";
/**
 * M09 Hồ sơ khách hàng 360 (máy tính) và M35 Mobile chi tiết khách hàng (<768px) trên cùng dữ liệu và chính sách:
 * hồ sơ, người liên hệ, dòng thời gian, giao dịch, chăm sóc, quyền liên hệ. Hành động chính: Tạo cơ hội (máy tính),
 * Tạo việc chăm sóc (điện thoại). Gọi nhanh luôn xác nhận rõ trước khi mở tel:. Dữ liệu nhạy cảm che theo quyền ở máy chủ.
 */
import * as React from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { ClipboardList, Mail } from "lucide-react";
import { Button, Card, KeyValue, Notice } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { Avatar, Money } from "@/components/common";
import { useApi, useUrlState } from "@/lib/api";
import { useRealtime, type RtEvent } from "@/lib/realtime";
import { useSession } from "@/lib/session";
import { LifecyclePill, type Customer360 } from "@/components/g2-common";
import { CareTaskDialog, CreateOpportunityDialog, EditCustomerDialog, MergeDialog, QuickCall, ShareDialog } from "@/components/g2-dialogs";
import { CareTab, ConsentTab, ContactsTab, DealsTab, DuplicatesPanel, Timeline } from "@/components/g2-customer360";
import { C360Activity, C360Hero, C360Journey, C360Notices, C360Opportunities, C360Profile, C360Revenue, C360Tasks, type C360Tab } from "@/components/c360-layout";

type TabKey = C360Tab;

function longDate(iso: string | undefined): string {
  if (!iso) return "";
  return new Intl.DateTimeFormat("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(new Date(iso));
}

export default function CustomerDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { session } = useSession();
  const state = useApi<Customer360>(`/customers/${id}`);
  useRealtime(["customer.updated", "opportunity.updated", "activity.updated", "handoff.updated", "payment.updated"], (e: RtEvent) => { if (e.type !== "customer.updated" || !e.data?.id || e.data.id === id) state.reload(); });
  const [url, setUrl] = useUrlState({ tab: "overview" });
  const tab = (url.tab as TabKey) || "overview";
  const [dialog, setDialog] = React.useState<null | "opp" | "share" | "task" | "edit">(null);
  const [merge, setMerge] = React.useState<{ other: string; candidate: string } | null>(null);
  const nowIso = session?.now;

  return (
    <ApiState state={state} skeletonRows={10}>
      {(d) => {
        const c = d.customer;
        const primary = d.contacts.find((x) => x.is_primary) ?? d.contacts[0] ?? null;
        const allowedPhones = d.contacts.filter((x) => x.callable);
        const recentOpen = d.focus;
        const aiHref = `/assistant?context=customer:${c.id}`;
        return (
          <>
            {/* ---------------- M35 điện thoại (<768px) ---------------- */}
            <div className="mx-auto max-w-md space-y-4 md:hidden">
              <PageHeader code="M35 · SALES DI ĐỘNG" title="Chi tiết khách hàng" subtitle={longDate(nowIso)} />
              {c.is_test ? <Notice tone="warning" title="Bản ghi kiểm thử" /> : null}
              <Card>
                <h2 className="text-[20px] font-bold text-navy">{c.display_name}</h2>
                <p className="text-[15px] text-muted">{c.code} · <LifecyclePill value={c.lifecycle} labelText={c.lifecycle_label} /></p>
                {primary ? (
                  <div className="mt-4 flex items-center gap-3">
                    <Avatar member={{ display_name: primary.display_name, full_name: primary.display_name, avatar_color: "#1260E8" }} size={56} />
                    <div className="min-w-0"><p className="text-[18px] font-semibold text-navy">{primary.display_name}</p><p className="text-[15px] text-muted">{primary.title ?? "Người liên hệ"}</p></div>
                  </div>
                ) : null}
                <KeyValue className="mt-3 text-base" items={[
                  { label: "Liên hệ được phép", value: allowedPhones.length ? <span className="block space-y-0.5">{allowedPhones.map((x) => <span key={x.id} className="block tabular-nums">{x.phone}</span>)}</span> : <span className="text-muted">{d.contacts.some((x) => x.contact_masked) ? "Đã che theo quyền" : "Không có số được phép gọi"}</span> },
                  { label: "Phụ trách", value: c.owner?.display_name ?? "Chưa xác định" },
                  { label: "Cơ hội mới", value: recentOpen ? <Link href={recentOpen.link} className="text-primary"><Money value={recentOpen.amount} currency={recentOpen.currency} short /> · {recentOpen.code}</Link> : "Chưa có" }
                ]} />
              </Card>
              <Card title="Hoạt động gần đây">
                <Timeline customerId={c.id} compact max={3} />
              </Card>
              {d.upsell_blocked ? <Notice tone="warning" title="Khách có sự cố hỗ trợ đang mở">Ưu tiên xử lý hỗ trợ trước khi tư vấn bán thêm.</Notice> : null}
              <div className="space-y-3 pb-4">
                <QuickCall contact={allowedPhones[0] ?? primary} className="h-12 w-full text-base" />
                <Button variant="primary" size="lg" className="h-12 w-full text-base" icon={<ClipboardList className="h-5 w-5" />} disabledReason={d.can.create_task ? null : "Bạn không có quyền tạo việc"} onClick={() => setDialog("task")}>Tạo việc chăm sóc</Button>
                <div className="grid grid-cols-2 gap-3">
                  <Link href={`/inbox?customer=${c.id}`} className={`grid h-12 place-items-center rounded-md border border-border-strong text-base font-semibold text-navy ${d.can.open_inbox ? "" : "pointer-events-none opacity-50"}`} aria-disabled={!d.can.open_inbox}>Mở hộp thư</Link>
                  <Link href={aiHref} className={`grid h-12 place-items-center rounded-md border border-border-strong text-base font-semibold text-ai ${d.can.ask_ai ? "" : "pointer-events-none opacity-50"}`} aria-disabled={!d.can.ask_ai}>Hỏi AI</Link>
                </div>
              </div>
            </div>

            {/* ---------------- M09 máy tính: bố cục TAKI ONE C03 ---------------- */}
            <div className="hidden md:block">
              <C360Hero d={d} tab={tab} onTab={(v) => setUrl({ tab: v === "overview" ? null : v })} onTask={() => setDialog("task")} onOpp={() => setDialog("opp")} onShare={() => setDialog("share")} onEdit={() => setDialog("edit")} aiHref={aiHref} />
              <C360Notices d={d} />
              {tab === "overview" ? (
                <div className="grid grid-cols-1 gap-5 lg:grid-cols-[310px_minmax(0,1fr)_320px] 2xl:grid-cols-[330px_minmax(0,1fr)_360px]">
                  <C360Profile d={d} onFull={() => setUrl({ tab: "contacts" })} actions={<>{d.can.open_inbox ? <Link href={`/inbox?customer=${c.id}`} className="inline-flex h-10 items-center justify-center gap-2 rounded-md border border-border-strong px-3 text-sm font-semibold text-navy hover:bg-subtle"><Mail className="h-4 w-4" aria-hidden />Mở hộp thư</Link> : <Button disabledReason="Bạn không có quyền đọc hộp thư">Mở hộp thư</Button>}<QuickCall contact={allowedPhones[0] ?? primary} size="md" /></>} />
                  <div className="min-w-0 space-y-5">
                    <C360Journey d={d} />
                    <C360Activity d={d} onAll={() => setUrl({ tab: "activity" })} />
                    <C360Opportunities d={d} onNew={() => setDialog("opp")} />
                  </div>
                  <div className="space-y-5">
                    <C360Revenue d={d} />
                    <C360Tasks d={d} nowIso={nowIso} onCreate={() => setDialog("task")} />
                    <DuplicatesPanel data={d} onMerge={(other, candidate) => setMerge({ other, candidate })} />
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-5 lg:grid-cols-[310px_minmax(0,1fr)] 2xl:grid-cols-[330px_minmax(0,1fr)]">
                  <C360Profile d={d} onFull={() => setUrl({ tab: "contacts" })} actions={<>{d.can.open_inbox ? <Link href={`/inbox?customer=${c.id}`} className="inline-flex h-10 items-center justify-center gap-2 rounded-md border border-border-strong px-3 text-sm font-semibold text-navy hover:bg-subtle"><Mail className="h-4 w-4" aria-hidden />Mở hộp thư</Link> : <Button disabledReason="Bạn không có quyền đọc hộp thư">Mở hộp thư</Button>}<QuickCall contact={allowedPhones[0] ?? primary} size="md" /></>} />
                  <Card bodyClassName="p-5">
                    {tab === "activity" ? (
                      <div className="space-y-4">
                        <Notice tone="info">Mỗi dữ liệu có nguồn và được hiển thị theo quyền truy cập. Ghi chú riêng của người khác không xuất hiện.</Notice>
                        <Timeline customerId={c.id} />
                      </div>
                    ) : tab === "contacts" ? <ContactsTab data={d} /> : tab === "deals" ? <DealsTab data={d} /> : tab === "care" ? <CareTab data={d} /> : <ConsentTab data={d} onChanged={state.reload} />}
                  </Card>
                </div>
              )}
              <div className="mt-4"><MetaBar meta={state.meta} onRefresh={state.reload} /></div>
            </div>

            {dialog === "opp" ? <CreateOpportunityDialog data={d} open onClose={() => setDialog(null)} nowIso={nowIso} /> : null}
            {dialog === "share" ? <ShareDialog objectType="customer" objectId={c.id} open onClose={() => setDialog(null)} /> : null}
            {dialog === "task" ? <CareTaskDialog data={d} open onClose={() => setDialog(null)} nowIso={nowIso} /> : null}
            {dialog === "edit" ? <EditCustomerDialog data={d} open onClose={() => setDialog(null)} onSaved={state.reload} /> : null}
            {merge ? <MergeDialog primaryId={c.id} mergedId={merge.other} candidateId={merge.candidate} open onClose={() => setMerge(null)} onMerged={(pid) => { state.reload(); router.replace(`/customers/${pid}`); }} /> : null}
          </>
        );
      }}
    </ApiState>
  );
}
