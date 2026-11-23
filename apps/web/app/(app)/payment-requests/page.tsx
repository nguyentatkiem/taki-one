"use client";
/**
 * M17 Yêu cầu thanh toán (G3). Danh sách theo quyền đơn: mã, khách/đợt, số tiền, trạng thái (Quá hạn theo đợt; có tranh chấp thì
 * không gắn nhãn quá hạn), tham chiếu, tài khoản nhận (bản che), hiệu lực. Tạo yêu cầu thu, thu hồi, thay thế (phiên bản mới).
 * Ghi rõ: yêu cầu thu không phải giao dịch đã thu.
 */
import * as React from "react";
import Link from "next/link";
import { FilePlus2, RefreshCw, Undo2 } from "lucide-react";
import { Button, Card, Select, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { DatasetBadge, Money, NoteBox, RiskConfirm, SearchBox, TimeText } from "@/components/common";
import { ActionErrorBox, CardLine, Chip, OfflineBanner, PR_TONE, ResponsiveTable, useMoneyAction, useMoneyOnline } from "@/components/g3-money";
import { CreateRequestDrawer, ReplaceRequestModal, type PrItem } from "@/components/g3-requests";
import { api, qs, useApi, useUrlState } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { dmy, money, moneyShort } from "@/lib/format";

interface ListData {
  items: PrItem[];
  counts: Record<string, number>;
  totals: { count: number; amount: string; note: string };
  dataset: string;
  can_create: boolean;
}

const STATUS_OPTS = [
  { key: "all", label: "Tất cả trạng thái" },
  { key: "active", label: "Đang hiệu lực" },
  { key: "overdue", label: "Quá hạn" },
  { key: "fulfilled", label: "Đã thanh toán" },
  { key: "expired", label: "Hết hạn" },
  { key: "revoked", label: "Đã thu hồi" },
  { key: "superseded", label: "Đã thay thế" }
];

function lowerFirst(s: string): string {
  return s ? s.charAt(0).toLocaleLowerCase("vi") + s.slice(1) : s;
}

function StatusCell({ p }: { p: PrItem }) {
  return (
    <div className="flex flex-col items-start gap-1">
      <Chip tone={PR_TONE[p.display_status]}>{p.display_label}{p.display_status === "overdue" && p.overdue_days ? ` ${p.overdue_days} ngày` : ""}</Chip>
      {p.dispute ? <span className="text-xs text-warning">Tranh chấp {p.dispute.code} ({moneyShort(p.dispute.amount)}): tạm dừng nhắc</span> : null}
      {p.covered_by_ledger ? <span className="text-xs text-success">Các đợt đã thu đủ theo sổ</span> : null}
      {p.account_outdated && p.status === "active" ? <span className="text-xs text-danger">Tài khoản nhận đã đổi: cần thay thế</span> : null}
      {p.superseded_by ? <span className="text-xs text-muted">Thay bởi {p.superseded_by}</span> : null}
      {p.supersedes ? <span className="text-xs text-muted">Thay cho {p.supersedes}</span> : null}
    </div>
  );
}

export default function PaymentRequestsPage() {
  const toast = useToast();
  const [f, setF] = useUrlState({ status: "all", dataset: "DEMO-A", q: "", order: "" });
  const path = `/payment-requests${qs({ status: f.status, dataset: f.dataset, q: f.q || null, order_id: f.order || null })}`;
  const state = useApi<ListData>(path);
  const { online, offlineReason } = useMoneyOnline(state.reload);
  const [create, setCreate] = React.useState(false);
  const [replace, setReplace] = React.useState<PrItem | null>(null);
  const [revoke, setRevoke] = React.useState<PrItem | null>(null);
  useRealtime(["payment_request.updated", "allocation.updated", "schedule.updated", "resync"], () => state.reload());
  const revokeAct = useMoneyAction(async (key, p: PrItem, reason: string) => api.post(`/payment-requests/${p.id}/revoke`, { reason, expected_version: p.version }, key));
  return (
    <>
      <PageHeader
        code="M17"
        title="Yêu cầu thanh toán"
        subtitle="Đơn · Phạm vi được cấp quyền"
        actions={<Button variant="primary" size="lg" className="w-full md:w-auto" icon={<FilePlus2 className="h-5 w-5" />} disabledReason={state.data && !state.data.can_create ? "Cần quyền tạo yêu cầu thu" : offlineReason} onClick={() => setCreate(true)}>Tạo yêu cầu thu</Button>}
      />
      <OfflineBanner online={online} />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <label className="sr-only" htmlFor="pr-status">Trạng thái</label>
        <Select id="pr-status" className="h-11 w-full sm:w-auto" value={f.status} onChange={(e) => setF({ status: e.target.value })}>
          {STATUS_OPTS.map((o) => <option key={o.key} value={o.key}>{o.label}{state.data && o.key !== "all" && state.data.counts[o.key] ? ` (${state.data.counts[o.key]})` : ""}</option>)}
        </Select>
        <label className="sr-only" htmlFor="pr-ds">Phạm vi dữ liệu</label>
        <Select id="pr-ds" className="h-11 w-full sm:w-auto" value={f.dataset} onChange={(e) => setF({ dataset: e.target.value })}>
          <option value="DEMO-A">Bộ DEMO-A</option>
          <option value="SCENARIO">Tình huống riêng</option>
          <option value="LIVE">Dữ liệu thật</option>
          <option value="all">Mọi phạm vi</option>
        </Select>
        <SearchBox className="w-full sm:w-64" value={f.q} onChange={(v) => setF({ q: v })} placeholder="Mã yêu cầu, đơn, tham chiếu" />
        {f.order ? <Button size="sm" variant="ghost" onClick={() => setF({ order: null })}>Bỏ lọc đơn {f.order}</Button> : null}
        <span className="ml-auto hidden text-sm text-muted md:inline">{state.meta?.as_of ? <>Cập nhật <TimeText iso={state.meta.as_of} /></> : null}</span>
      </div>
      <ApiState state={state}>
        {(d) => (
          <div className="space-y-4">
            <MetaBar meta={state.meta} onRefresh={state.reload} />
            <Card title="Yêu cầu thu tiền" subtitle={`${d.totals.count} yêu cầu · Tổng ${money(d.totals.amount)} (không phải số đã thu)`} actions={<DatasetBadge dataset={d.dataset === "all" ? null : d.dataset} />}>
              <ResponsiveTable
                caption="Danh sách yêu cầu thu"
                head={["Yêu cầu", "Khách / đợt", "Số tiền", "Trạng thái", "Tham chiếu · tài khoản nhận", "Hiệu lực", ""]}
                align={["left", "left", "right", "left", "left", "left", "left"]}
                empty={<p className="py-6 text-center text-sm text-muted">Chưa có yêu cầu thu trong bộ lọc này</p>}
                rows={d.items.map((p) => {
                  const actions = (
                    <div className="flex flex-wrap gap-2">
                      {p.can_replace ? <Button size="sm" icon={<RefreshCw className="h-4 w-4" />} disabledReason={offlineReason} onClick={() => setReplace(p)}>Thay thế</Button> : null}
                      {p.can_revoke ? <Button size="sm" variant="ghost" icon={<Undo2 className="h-4 w-4" />} disabledReason={offlineReason} onClick={() => setRevoke(p)}>Thu hồi</Button> : null}
                    </div>
                  );
                  return {
                    key: p.id,
                    highlight: p.display_status === "overdue",
                    cells: [
                      <span key="c">{p.code}<span className="block text-xs font-normal text-muted"><Link href={`/orders/${p.order.id}/schedule`} className="hover:text-primary">{p.order.code}</Link></span></span>,
                      <span key="k">{p.customer_name} · {lowerFirst(p.installments_label)}</span>,
                      <Money key="a" value={p.amount} currency={p.currency} strong />,
                      <StatusCell key="s" p={p} />,
                      <span key="r" className="text-sm"><span className="font-mono text-xs text-navy">{p.reference}</span>{p.receiving_account ? <span className="block text-xs text-muted">{p.receiving_account.account_code} v{p.receiving_account.version} · {p.receiving_account.account_no_masked}</span> : null}<span className="block text-xs text-muted">{p.channels.map((c) => c.label).join(", ")}</span></span>,
                      <span key="e" className="text-sm">{p.expires_at ? dmy(p.expires_at) : "Chưa đặt"}{p.revoke_reason ? <span className="block text-xs text-muted">{p.revoke_reason}</span> : null}</span>,
                      actions
                    ],
                    card: (
                      <div className="space-y-1">
                        <div className="flex items-start justify-between gap-2"><span className="font-bold text-navy">{p.code}</span><StatusCell p={p} /></div>
                        <CardLine label="Khách / đợt">{p.customer_name} · {lowerFirst(p.installments_label)}</CardLine>
                        <CardLine label="Số tiền" strong><Money value={p.amount} currency={p.currency} /></CardLine>
                        <CardLine label="Tham chiếu"><span className="font-mono text-sm">{p.reference}</span></CardLine>
                        <CardLine label="Hiệu lực">{p.expires_at ? dmy(p.expires_at) : "Chưa đặt"}</CardLine>
                        {p.can_replace || p.can_revoke ? <div className="pt-2">{actions}</div> : null}
                      </div>
                    )
                  };
                })}
              />
              <div className="mt-5">
                <NoteBox>Yêu cầu thu không phải giao dịch đã thu. Thay số tiền/tài khoản phải tạo phiên bản và thu hồi liên kết cũ.</NoteBox>
              </div>
            </Card>
          </div>
        )}
      </ApiState>
      <CreateRequestDrawer open={create} onClose={() => setCreate(false)} onDone={state.reload} dataset={f.dataset === "all" ? "all" : f.dataset} presetOrder={f.order || null} />
      <ReplaceRequestModal pr={replace} open={Boolean(replace)} onClose={() => setReplace(null)} onDone={state.reload} />
      <RiskConfirm
        open={Boolean(revoke)}
        onClose={() => { setRevoke(null); revokeAct.setError(null); }}
        title={revoke ? `Thu hồi ${revoke.code}` : "Thu hồi"}
        tone="danger"
        requireReason
        confirmLabel="Thu hồi yêu cầu"
        loading={revokeAct.pending}
        items={revoke ? [
          { label: "Khách / đơn", value: `${revoke.customer_name} · ${revoke.order.code}` },
          { label: "Số tiền", value: money(revoke.amount, revoke.currency) },
          { label: "Tham chiếu", value: revoke.reference },
          { label: "Tài khoản nhận", value: revoke.receiving_account ? `${revoke.receiving_account.bank_name} ${revoke.receiving_account.account_no_masked}` : "Không rõ" }
        ] : []}
        note={<div className="space-y-2"><p className="text-sm text-muted">Liên kết/QR của yêu cầu này hết hiệu lực. Tiền khách đã chuyển (nếu có) vẫn được xử lý theo giao dịch nguồn.</p><ActionErrorBox error={revokeAct.error} onReload={state.reload} /></div>}
        onConfirm={async (reason) => {
          if (!revoke) return;
          const r = await revokeAct.run(revoke, reason);
          if (r.ok) {
            toast.push({ tone: "success", title: `Đã thu hồi ${revoke.code}` });
            setRevoke(null);
            state.reload();
          }
        }}
      />
    </>
  );
}
