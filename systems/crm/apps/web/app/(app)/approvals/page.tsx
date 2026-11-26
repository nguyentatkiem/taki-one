"use client";
/**
 * M21 Duyệt giảm giá và ngoại lệ: danh sách (chờ tôi duyệt / tôi đề nghị / lịch sử) + chi tiết phiên bản hiện hành.
 * Người đề nghị không tự duyệt; quyết định gắn đúng phiên bản; xác nhận trước khi gửi. Trên điện thoại mở /approvals/[id] (M39).
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CheckCircle2, Inbox } from "lucide-react";
import { Button, Card, Tabs, cn } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { EmptyHint, Money, StatusPill, type MemberLite } from "@/components/common";
import { ApprovalDecisionPanel, G5SubNav, dateTimeText, pctText, type Approval } from "@/components/g5-common";
import { useApi, useUrlState } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";

type View = "to_decide" | "requested" | "history" | "all";
interface Row extends Approval { object_label: string; quote_code: string | null; version_no: number | null; customer_name: string | null; opportunity_code: string | null; requested_by_member: MemberLite | null; decided_by_member: MemberLite | null; approvers: MemberLite[]; can_decide: boolean }
interface ListData { items: Row[]; counts: Record<View | "requested_pending", number>; view: View }

export default function ApprovalsPage() {
  const router = useRouter();
  const [url, setUrl] = useUrlState({ view: "to_decide", id: "" });
  const state = useApi<ListData>(`/approvals?view=${url.view}`);
  const [trigger, setTrigger] = React.useState(0);
  useRealtime(["approval.updated", "badge.changed"], () => state.reload());
  const items = state.data?.items ?? [];
  const selected = url.id || items[0]?.id || "";
  const sel = items.find((x) => x.id === selected);
  const open = (r: Row) => {
    if (typeof window !== "undefined" && window.matchMedia("(max-width: 1023px)").matches) router.push(`/approvals/${r.id}`);
    else setUrl({ id: r.id });
  };
  return (
    <div className="mx-auto max-w-[1400px]">
      <PageHeader
        code="M21"
        title="Duyệt giảm giá và ngoại lệ"
        subtitle="Báo giá · Theo quyền và phạm vi được cấp"
        actions={<Button variant="primary" size="lg" icon={<CheckCircle2 className="h-4 w-4" />} disabledReason={!sel ? "Chọn một yêu cầu" : sel.can_decide ? null : "Yêu cầu đang chọn không chờ bạn quyết định"} onClick={() => setTrigger((x) => x + 1)}>Duyệt phiên bản</Button>}
      />
      <G5SubNav />
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,420px)_minmax(0,1fr)]">
        <Card bodyClassName="p-0">
          <div className="px-4 pt-3">
            <Tabs<View>
              value={url.view as View}
              onChange={(v) => setUrl({ view: v, id: null })}
              tabs={[
                { key: "to_decide", label: "Chờ tôi duyệt", badge: state.data?.counts.to_decide ? <span className="rounded-full bg-danger px-1.5 text-[11px] font-bold text-white">{state.data.counts.to_decide}</span> : undefined },
                { key: "requested", label: "Tôi đề nghị" },
                { key: "history", label: "Lịch sử" },
                { key: "all", label: "Tất cả" }
              ]}
            />
          </div>
          <ApiState state={state}>
            {(d) =>
              d.items.length ? (
                <ul className="divide-y divide-border" aria-label="Danh sách yêu cầu duyệt">
                  {d.items.map((r) => (
                    <li key={r.id}>
                      <button type="button" onClick={() => open(r)} aria-current={r.id === selected ? "true" : undefined} className={cn("flex w-full min-h-16 flex-col gap-1 px-4 py-3 text-left hover:bg-subtle", r.id === selected && "lg:bg-primary-soft/60")}>
                        <span className="flex items-center justify-between gap-2">
                          <span className="truncate font-semibold text-navy">{r.quote_code ? `${r.quote_code} / v${r.version_no}` : r.object_label}</span>
                          <StatusPill status={r.status} label={r.status_label} />
                        </span>
                        <span className="truncate text-sm text-text">{r.customer_name ?? r.title}</span>
                        <span className="flex flex-wrap items-center gap-x-3 text-xs text-muted">
                          {r.summary.discount_pct !== undefined ? <span>Giảm {pctText(String(r.summary.discount_pct))}</span> : null}
                          {r.summary.net_before_tax ? <span>Trước thuế <Money value={String(r.summary.net_before_tax)} /></span> : null}
                          {r.summary.proposed_price ? <span>Đề xuất <Money value={String(r.summary.proposed_price)} /></span> : null}
                          <span>{r.requested_by_member?.display_name ?? r.requested_by} · {dateTimeText(r.requested_at)}</span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <EmptyHint icon={<Inbox className="h-6 w-6" />} title={url.view === "to_decide" ? "Không có yêu cầu chờ bạn duyệt" : "Chưa có yêu cầu"} description="Yêu cầu giảm giá vượt hạn mức và đề xuất giá sẽ hiện ở đây theo phạm vi của bạn." />
              )
            }
          </ApiState>
          <div className="border-t border-border px-4 py-2"><MetaBar meta={state.meta} onRefresh={state.reload} /></div>
        </Card>
        <div className="hidden min-w-0 lg:block">
          {selected ? <ApprovalDecisionPanel key={selected} id={selected} trigger={trigger} onChanged={state.reload} /> : <Card><EmptyHint title="Chọn một yêu cầu để xem nội dung phiên bản" /></Card>}
          {selected ? <p className="mt-3 text-right text-sm"><Link className="text-primary hover:underline" href={`/approvals/${selected}`}>Mở trang riêng (dùng trên điện thoại)</Link></p> : null}
        </div>
      </div>
    </div>
  );
}
