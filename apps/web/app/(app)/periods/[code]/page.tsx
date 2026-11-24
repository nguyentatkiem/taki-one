"use client";
/**
 * M21 · Kỳ đối soát: 4 thẻ (kỳ mẫu + timezone, đối tác có Earn, hoa hồng ròng sau hoàn, ngoại lệ nguồn), "Bảng kiểm đối soát"
 * (Earn − Reverse, Holding + Available + Paid, Reserved, batch nháp không thay số dư), ngoại lệ, sự kiện muộn với kỳ gốc, bảng kê; mở kỳ, chốt kỳ.
 */
import * as React from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { CalendarPlus, Lock } from "lucide-react";
import { Button, Notice, StatusBadge } from "@taki/design-system";
import { PERIOD_STATE } from "@taki/contracts";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { Money, MoneyShort, NoteBox, SimpleTable, StatTile, TimeText } from "@/components/common";
import { G4Card, joinMoney, periodLabel, STATEMENT_TAG } from "@/components/g4-ui";
import { ClosePeriodDialog, OpenPeriodDialog, type PeriodDetail } from "@/components/g4-period";
import { useApi } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useRealtime } from "@/lib/realtime";

const KIND: Record<string, string> = { risk_review: "Kiểm tra rủi ro", attribution_pending: "Tranh chấp attribution", pending_data: "Thiếu phân bổ" };

export default function PeriodDetailPage() {
  const { code } = useParams<{ code: string }>();
  const router = useRouter();
  const { can } = useSession();
  const state = useApi<PeriodDetail>(`/periods/${encodeURIComponent(code)}`);
  const [openNew, setOpenNew] = React.useState(false);
  const [closing, setClosing] = React.useState(false);
  useRealtime(["statement.updated", "commission.updated"], () => state.reload());
  const d = state.data;
  const nextExists = Boolean(d?.next_period && d.next_period.code === d.next_code);
  return (
    <div>
      <PageHeader
        code="M21"
        title="Kỳ đối soát"
        subtitle="Cut off · Theo phạm vi được cấp"
        breadcrumb={[{ href: "/periods", label: "Kỳ đối soát" }, { href: `/periods/${code}`, label: periodLabel(code) }]}
        badges={d ? <StatusBadge tone={PERIOD_STATE[d.period.state]?.tone ?? "neutral"}>{PERIOD_STATE[d.period.state]?.label ?? d.period.state}</StatusBadge> : null}
        actions={
          <>
            <Button icon={<Lock className="h-4 w-4" />} onClick={() => setClosing(true)} disabledReason={!d ? "Đang tải" : !can("period.manage") ? "Cần quyền quản lý kỳ đối soát" : d.period.state !== "open" ? "Kỳ đã chốt" : null}>Chốt kỳ</Button>
            <Button variant="primary" size="lg" icon={<CalendarPlus className="h-4 w-4" />} onClick={() => setOpenNew(true)} disabledReason={!d ? "Đang tải" : !can("period.manage") ? "Cần quyền quản lý kỳ đối soát" : nextExists ? `Kỳ ${periodLabel(d.next_code)} đã mở` : null} className="w-full md:w-60">Mở kỳ đối soát</Button>
          </>
        }
      />
      <ApiState state={state}>
        {(p) => {
          const orders = [...new Set(p.source_exceptions.map((x) => x.order_id))];
          return (
            <div className="space-y-5">
              {p.period.state === "finalized" ? <Notice tone="info" title={`Kỳ đã chốt lúc ${new Date(p.period.finalized_at!).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" })}${p.period.finalized_by_name ? ` bởi ${p.period.finalized_by_name}` : ""}`}>Kỳ không nhận bút toán mới; sự kiện tới muộn ghi vào kỳ mở kế tiếp kèm kỳ gốc.</Notice> : null}
              {!p.projection.ok ? <Notice tone="danger" title="Projection số dư lệch so với sổ">{p.projection.mismatches} chỉ số lệch. Kiểm tra trong Sổ hoa hồng trước khi chốt.</Notice> : null}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
                <StatTile label="Kỳ mẫu" value={periodLabel(p.period.code)} hint={p.period.timezone} />
                <StatTile label="Đối tác có Earn" value={p.partners_with_earn.length} hint={p.partners_with_earn.map((x) => x.code).join(", ") || "Chưa có"} />
                <StatTile label="Hoa hồng ròng" value={<MoneyShort minor={p.totals.net} />} hint={<>Sau hoàn <Money minor={p.totals.reverse} /></>} />
                <StatTile label="Ngoại lệ nguồn" value={`${orders.length} đơn`} hint={orders.length ? orders.join(" và ") : "Không có"} tone={orders.length ? "warn" : "neutral"} />
              </div>

              <G4Card title="Bảng kiểm đối soát">
                <SimpleTable
                  caption="Bảng kiểm đối soát kỳ"
                  head={["Hạng mục", "Số đối chiếu", "Kết quả"]}
                  rows={p.checks.map((c) => [
                    <span key="l">{c.label}{!c.ok ? <span className="block text-xs font-normal text-danger">Không khớp</span> : null}</span>,
                    c.key === "earn_reverse" ? joinMoney(c.parts, " − ") : c.key === "buckets" ? (c.label.includes("Phải thu hồi") ? `${joinMoney(c.parts.slice(0, -1), " + ")} − ${joinMoney(c.parts.slice(-1), "")}` : joinMoney(c.parts, " + ")) : c.key === "reserved" ? (c.note ?? "") : (c.note?.split(" · ")[0] ?? ""),
                    c.key.startsWith("draft_batch") ? (c.ok ? "Không thay số dư" : c.note) : <Money key="r" minor={c.result_minor} />
                  ])}
                />
                <div className="mt-6">
                  <NoteBox>Cut off và kỳ chốt phải cấu hình trước phát hành bảng kê.{orders.length ? ` ${orders.length === 2 ? "Hai" : orders.length} đơn đang kiểm tra chưa được đưa vào Earn.` : ""} Dựng lại từ sổ {p.projection.ok ? "khớp" : "lệch"} projection số dư.</NoteBox>
                </div>
              </G4Card>

              <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                <G4Card title="Ngoại lệ nguồn" subtitle="Có tiền thu nhưng chưa đủ điều kiện ghi hoa hồng">
                  {p.source_exceptions.length || p.open_exceptions.length ? (
                    <ul className="space-y-2 text-sm">
                      {p.source_exceptions.map((x) => (
                        <li key={x.line_id} className="rounded-lg border border-border px-3 py-2">
                          <Link href={`/orders/${x.order_id}/calculation`} className="font-semibold text-navy hover:text-primary">{x.order_id}</Link> · {KIND[x.code] ?? x.code}{x.partner_code ? ` · ${x.partner_code}` : ""} · thu <Money minor={x.collected_minor} />
                          <span className="block text-muted">{x.label}{x.refs.length ? ` (${x.refs.join(", ")})` : ""}</span>
                        </li>
                      ))}
                      {p.open_exceptions.map((x) => <li key={x.code} className="rounded-lg border border-warning/40 bg-warning-soft px-3 py-2 text-warning">{x.code} · {x.order_id ?? "Không gắn đơn"} · {x.note}</li>)}
                    </ul>
                  ) : (
                    <p className="text-sm text-muted">Không có ngoại lệ nguồn trong kỳ.</p>
                  )}
                  {p.inbox_pending.length ? <p className="mt-3 text-sm text-warning">{p.inbox_pending.length} sự kiện nguồn chưa xử lý xong: {p.inbox_pending.map((x) => `${x.event_type} ${x.aggregate_id} v${x.aggregate_version}`).join(", ")}</p> : null}
                </G4Card>
                <G4Card title="Sự kiện tới muộn" subtitle="Ghi kỳ mở kèm kỳ gốc; không sửa kỳ đã chốt">
                  {p.late_entries.length || p.late_elsewhere.length ? (
                    <ul className="space-y-2 text-sm">
                      {p.late_entries.map((e) => <li key={e.code} className="rounded-lg border border-border px-3 py-2"><span className="font-semibold text-navy">{e.code}</span> · {e.type} <Money minor={e.amount_minor} /> · {e.order_id ?? ""} · kỳ gốc {periodLabel(e.period_of_origin)}</li>)}
                      {p.late_elsewhere.map((e) => <li key={e.code} className="rounded-lg border border-border px-3 py-2"><span className="font-semibold text-navy">{e.code}</span> · {e.type} <Money minor={e.amount_minor} /> · phát sinh trong kỳ này, đã ghi sang kỳ {periodLabel(e.period_code)}</li>)}
                    </ul>
                  ) : (
                    <p className="text-sm text-muted">Chưa có sự kiện tới muộn.</p>
                  )}
                </G4Card>
              </div>

              <G4Card title="Bảng kê trong kỳ" actions={<Link href={`/statements?period=${p.period.code}`} className="text-sm font-semibold text-primary hover:underline">Mở danh sách bảng kê</Link>}>
                {p.statements.length ? (
                  <SimpleTable
                    caption="Bảng kê trong kỳ"
                    head={["Bảng kê", "Đối tác", "Trạng thái", "Revision"]}
                    rows={p.statements.map((s) => [<Link key="c" href={`/statements/${s.code}`} className="hover:text-primary">{s.code}</Link>, `${s.partner_code} · ${s.partner_name}`, STATEMENT_TAG[s.state] ?? s.state, String(s.revision)])}
                  />
                ) : (
                  <p className="text-sm text-muted">Chưa lập bảng kê cho kỳ này.</p>
                )}
                <p className="mt-3 text-sm text-muted">Cut-off <TimeText iso={p.period.cut_off} /> · {p.totals.entries} bút toán trong kỳ · Release <Money minor={p.totals.release} /> · Settle <Money minor={p.totals.settle} /></p>
              </G4Card>
              <MetaBar meta={state.meta} onRefresh={state.reload} />
              <ClosePeriodDialog open={closing} onClose={() => setClosing(false)} detail={p} onDone={() => state.reload()} />
            </div>
          );
        }}
      </ApiState>
      <OpenPeriodDialog open={openNew} onClose={() => setOpenNew(false)} suggested={d?.next_code ?? null} onDone={(c) => router.push(`/periods/${c}`)} />
    </div>
  );
}
