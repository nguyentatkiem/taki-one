"use client";
/**
 * M23 Công nợ và tuổi nợ (máy tính) · M39 Công nợ và nhắc thu (điện thoại, cùng route). Nhóm tuổi nợ tính từ hạn TỪNG ĐỢT và số dư
 * tại ngày chốt (DEMO-A 23/11/2026: chưa đến hạn 80, quá hạn 8–30 ngày 30, tổng 110). Không gọi toàn bộ dư nợ là quá hạn.
 * Tranh chấp hiển thị riêng, không tự giảm nợ. Sales chỉ thấy đơn mình (máy chủ lọc).
 */
import * as React from "react";
import Link from "next/link";
import { BellRing, ListFilter } from "lucide-react";
import { Button, Card, Input, Select } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { DatasetBadge, Money, NoteBox, SearchBox } from "@/components/common";
import { CardLine, CheckCard, Chip, LinkButton, Rows, Tile, trieu } from "@/components/g4-ui";
import { qs, useApi, useUrlState } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";
import { dmy, money } from "@/lib/format";

interface Row { key: string; order_id: string; order_code: string; customer: string; owner: { display_name: string } | null; installment_id: string; installment_label: string | null; due_date: string | null; amount: string; allocated_net: string; remaining: string; bucket: string; bucket_label: string; overdue: boolean; days_overdue: number | null; due_label: string; dispute: { code: string; amount: string; status: string; pause_reminders: boolean } | null; reminder: { code: string; status: string; status_label: string } | null }
interface ArData {
  as_of: string; dataset: string; timezone: string; scope_note: string;
  summary: { receivable: string; not_due: string; overdue: string; no_due: string; overdue_orders: string[]; overdue_order_count: number; credit: string; disputed: { amount: string; orders: string[]; items: { code: string; order_code: string | null; amount: string; status: string; pause_reminders: boolean }[]; note: string } };
  buckets: { key: string; label: string; amount: string; orders: string[]; installments: number; overdue: boolean }[];
  rows: Row[]; total_rows: number;
  customers: { customer_id: string; customer: string; receivable: string; overdue: string; orders: { order_id: string; order_code: string; receivable: string; overdue: string; not_due: string; no_due: string }[] }[];
  rules: string[];
}

const BUCKET_TONE: Record<string, string> = { not_due: "info", no_due: "pending", d1_7: "warning", d8_30: "danger", d31_60: "danger", d60p: "danger" };

export default function ReceivablesPage() {
  const { session } = useSession();
  const today = session?.now ? new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh" }).format(new Date(session.now)) : "";
  const [f, setF] = useUrlState({ as_of: "", dataset: "DEMO-A", bucket: "all", q: "" });
  const state = useApi<ArData>(`/receivables${qs({ as_of: f.as_of || null, dataset: f.dataset, bucket: f.bucket === "all" ? null : f.bucket, q: f.q || null })}`);
  useRealtime(["allocation.updated", "receipt.updated", "refund.updated", "dispute.updated", "reminder.updated", "schedule.updated", "order.updated", "resync"], () => state.reload());
  const listRef = React.useRef<HTMLDivElement>(null);
  const openOverdue = () => {
    setF({ bucket: "overdue" });
    setTimeout(() => listRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  };
  return (
    <>
      <PageHeader
        code="M39"
        title={<><span className="md:hidden">Công nợ và nhắc thu</span><span className="hidden md:inline">Công nợ và tuổi nợ</span></>}
        subtitle={<><span className="md:hidden">Ngày {dmy(state.data?.as_of ?? (f.as_of || today))} · Theo quyền được cấp</span><span className="hidden md:inline">Chưa đến hạn · Phạm vi được cấp quyền</span></>}
        actions={<div className="hidden md:block"><Button variant="primary" size="lg" icon={<ListFilter className="h-5 w-5" />} onClick={openOverdue}>Mở danh sách quá hạn</Button></div>}
      />
      <div className="mb-4 flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-sm text-muted" htmlFor="ar-asof">Ngày chốt
          <Input id="ar-asof" type="date" className="h-11 w-full sm:w-auto" value={f.as_of || state.data?.as_of || today} max="2099-12-31" onChange={(e) => setF({ as_of: e.target.value === today ? null : e.target.value })} />
        </label>
        <label className="flex flex-col gap-1 text-sm text-muted" htmlFor="ar-ds">Phạm vi dữ liệu
          <Select id="ar-ds" className="h-11 w-full sm:w-auto" value={f.dataset} onChange={(e) => setF({ dataset: e.target.value })}>
            <option value="DEMO-A">Bộ DEMO-A</option>
            <option value="SCENARIO">Tình huống riêng</option>
            <option value="LIVE">Dữ liệu thật</option>
          </Select>
        </label>
        <SearchBox className="w-full sm:w-64" value={f.q} onChange={(v) => setF({ q: v })} placeholder="Tìm đơn, khách…" label="Tìm công nợ theo đơn hoặc khách" />
        <div className="ml-auto"><MetaBar meta={state.meta} onRefresh={state.reload} label="Số dư tại ngày chốt" /></div>
      </div>
      <ApiState state={state}>
        {(d) => {
          const overdueRows = d.rows.filter((r) => r.overdue);
          const disputed = d.summary.disputed;
          return (
            <div className="space-y-5">
              {/* M39 · điện thoại */}
              <div className="space-y-4 md:hidden">
                <CheckCard
                  title="Thông tin cần kiểm tra"
                  rows={[
                    ...(f.bucket === "all" || f.bucket === "overdue" ? overdueRows : []).map((r) => ({ key: r.key, label: `${r.order_code} · ${r.customer.replace(/^Công ty /, "")}`, value: `${trieu(r.remaining)} · ${r.due_label.toLowerCase()}` })),
                    { key: "total", label: "Tổng quá hạn", value: money(d.summary.overdue) },
                    { key: "dispute", label: "Đang tranh chấp", value: disputed.items.length ? disputed.items.map((x) => `${x.order_code} · ${x.pause_reminders ? "tạm dừng nhắc" : "đang xem xét"}`).join("; ") : "Không có" }
                  ]}
                />
                <NoteBox>Xem lại số tiền còn thiếu trước khi nhắc. {disputed.orders.length ? `${disputed.orders.join(", ")} đang tranh chấp nên tạm dừng gửi nhắc; nợ không tự giảm.` : ""}</NoteBox>
                <LinkButton href="/receivables/reminders?preview=1" variant="primary" icon={<BellRing className="h-5 w-5" aria-hidden />} className="h-14 w-full text-base">Xem trước nhắc thu</LinkButton>
              </div>

              {/* M23 · máy tính */}
              <div className="hidden grid-cols-2 gap-4 md:grid xl:grid-cols-4">
                <Tile label="Phải thu" value={trieu(d.summary.receivable)} hint={`Tại ${dmy(d.as_of)}`} badge={<DatasetBadge dataset={d.dataset} />} />
                <Tile label="Chưa đến hạn" value={trieu(d.summary.not_due)} hint="Không gọi là quá hạn" />
                <Tile label="Quá hạn" value={trieu(d.summary.overdue)} hint={`${d.summary.overdue_order_count} đơn hàng`} tone={d.summary.overdue !== "0" ? "bad" : "neutral"} />
                <Tile label="Đang tranh chấp" value={trieu(disputed.amount)} hint={disputed.orders.length ? `Một phần ${disputed.orders.join(", ")} · không tự giảm nợ` : "Không có"} tone={disputed.amount !== "0" ? "warn" : "neutral"} />
              </div>

              <Card title="Tuổi nợ theo ngày hạn từng mốc" subtitle={d.scope_note}>
                <Rows
                  caption="Nhóm tuổi nợ"
                  head={["Nhóm tuổi nợ", "Số tiền", "Chi tiết"]}
                  align={["left", "right", "left"]}
                  rows={d.buckets.map((b) => ({
                    key: b.key,
                    onClick: () => { setF({ bucket: b.key }); setTimeout(() => listRef.current?.scrollIntoView({ behavior: "smooth" }), 50); },
                    cells: [b.label, <Money key="m" value={b.amount} />, b.orders.length ? b.orders.join(" + ") : "Không có"],
                    card: (
                      <>
                        <p className="font-bold text-navy">{b.label}</p>
                        <CardLine label="Số tiền" strong><Money value={b.amount} /></CardLine>
                        <CardLine label="Chi tiết">{b.orders.length ? b.orders.join(" + ") : "Không có"}</CardLine>
                      </>
                    )
                  }))}
                  footer={["Tổng phải thu", money(d.summary.receivable), `${d.total_rows} đợt còn nợ`]}
                />
                <div className="mt-4">
                  <NoteBox>
                    {d.buckets.filter((b) => b.overdue && b.amount !== "0").map((b) => `${b.label}: ${d.rows.filter((r) => r.bucket === b.key).map((r) => `${r.order_code} ${trieu(r.remaining)}`).join(" và ")}.`).join(" ") || "Không có khoản quá hạn."} Cùng ngày chốt và cùng bộ lọc với dashboard.
                  </NoteBox>
                </div>
              </Card>

              <div ref={listRef} className="scroll-mt-24">
                <Card
                  title="Danh sách theo đợt"
                  subtitle="Từng đợt còn phải thu: đơn, khách, hạn, tuổi nợ, tranh chấp, nhắc thu"
                  actions={
                    <span className="flex flex-wrap gap-2">
                      <label className="sr-only" htmlFor="ar-bucket">Nhóm tuổi nợ</label>
                      <Select id="ar-bucket" className="h-11" value={f.bucket} onChange={(e) => setF({ bucket: e.target.value })}>
                        <option value="all">Tất cả đợt còn nợ</option>
                        <option value="overdue">Chỉ quá hạn</option>
                        {d.buckets.map((b) => <option key={b.key} value={b.key}>{b.label}</option>)}
                      </Select>
                      <LinkButton href="/receivables/reminders" icon={<BellRing className="h-4 w-4" aria-hidden />}>Nhắc thanh toán</LinkButton>
                    </span>
                  }
                >
                  <Rows
                    caption="Đợt còn phải thu"
                    head={["Đơn · khách", "Đợt · hạn", "Còn phải thu", "Tuổi nợ", "Tranh chấp", "Nhắc thu"]}
                    align={["left", "left", "right", "left", "left", "left"]}
                    rows={d.rows.map((r) => ({
                      key: r.key,
                      cells: [
                        <span key="o"><Link href={`/orders/${r.order_id}`} className="text-primary hover:underline">{r.order_code}</Link><span className="block text-xs font-normal text-muted">{r.customer}{r.owner ? ` · ${r.owner.display_name}` : ""}</span></span>,
                        <span key="i">{r.installment_label}<span className="block text-xs text-muted">Hạn {r.due_date ? dmy(r.due_date) : "chưa xác định"} · gốc {money(r.amount)}</span></span>,
                        <Money key="m" value={r.remaining} strong />,
                        <span key="b"><Chip tone={BUCKET_TONE[r.bucket]}>{r.bucket_label}</Chip><span className="mt-1 block text-xs text-muted">{r.due_label}</span></span>,
                        r.dispute ? <span key="d"><Chip tone="warning">{r.dispute.code}</Chip><span className="block text-xs text-muted">{money(r.dispute.amount)} · không tự giảm nợ</span></span> : "Không",
                        r.reminder ? <Link key="r" href="/receivables/reminders" className="text-primary hover:underline">{r.reminder.code} · {r.reminder.status_label}</Link> : "Chưa có"
                      ],
                      card: (
                        <>
                          <div className="flex items-center justify-between gap-2"><p className="font-bold text-navy">{r.order_code} · {r.customer}</p><Chip tone={BUCKET_TONE[r.bucket]}>{r.bucket_label}</Chip></div>
                          <CardLine label={r.installment_label ?? "Đợt"}>{r.due_label}</CardLine>
                          <CardLine label="Còn phải thu" strong><Money value={r.remaining} /></CardLine>
                          {r.dispute ? <CardLine label="Tranh chấp">{r.dispute.code} · tạm dừng nhắc</CardLine> : null}
                          {r.reminder ? <CardLine label="Nhắc thu">{r.reminder.code} · {r.reminder.status_label}</CardLine> : null}
                        </>
                      )
                    }))}
                    footer={["Tổng theo bộ lọc", "", money(d.rows.reduce((a, r) => (BigInt(a) + BigInt(r.remaining.split(".")[0])).toString(), "0")), `${d.rows.length} đợt`, "", ""]}
                    empty={<p className="py-6 text-center text-[15px] text-muted">Không có đợt còn nợ trong bộ lọc.</p>}
                  />
                </Card>
              </div>

              <Card title="Theo khách hàng" subtitle="Phải thu và quá hạn theo khách, đơn">
                <Rows
                  caption="Công nợ theo khách"
                  head={["Khách", "Phải thu", "Quá hạn", "Đơn"]}
                  align={["left", "right", "right", "left"]}
                  rows={d.customers.map((c) => ({
                    key: c.customer_id,
                    cells: [c.customer, <Money key="r" value={c.receivable} />, <Money key="o" value={c.overdue} />, c.orders.map((o) => `${o.order_code} (${trieu(o.receivable)})`).join(", ")],
                    card: (
                      <>
                        <p className="font-bold text-navy">{c.customer}</p>
                        <CardLine label="Phải thu" strong><Money value={c.receivable} /></CardLine>
                        <CardLine label="Quá hạn"><Money value={c.overdue} /></CardLine>
                        <CardLine label="Đơn">{c.orders.map((o) => o.order_code).join(", ")}</CardLine>
                      </>
                    )
                  }))}
                />
                <ul className="mt-4 list-disc space-y-1 pl-5 text-sm text-muted">{d.rules.map((x) => <li key={x}>{x}</li>)}</ul>
              </Card>
            </div>
          );
        }}
      </ApiState>
    </>
  );
}
