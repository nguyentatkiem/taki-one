"use client";
/**
 * M25 Hoàn tiền và tranh chấp (G4). Giao dịch gốc, tiền khả dụng, lý do, tài khoản nhận (bản che), duyệt, trạng thái.
 * Giữ chỗ số tiền khi hoàn đang xử lý; timeout phải tra soát, không tạo yêu cầu hoàn lần hai. Duyệt hoàn và chuyển tiền là hai bước.
 * RF-205/GATE-001 là fixture tình huống riêng, không cộng DEMO-A. Hoàn ≠ giảm nghĩa vụ (AC26/AC27, giải thích bằng số thật).
 */
import * as React from "react";
import { useRouter } from "next/navigation";
import { FilePlus2, ShieldAlert } from "lucide-react";
import { Button, Card, Select } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { DatasetBadge, Money, NoteBox } from "@/components/common";
import { CreateDisputeModal, CreateRefundModal, DisputeDrawer, ObligationExplain, type DisputeView, type Explain } from "@/components/g4-refunds";
import { CardLine, Chip, MoneyOfflineBanner, Rows, Tile, useMoneyGuard, Wide, trieu } from "@/components/g4-ui";
import { qs, useApi, useUrlState } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";


interface RefundItem { id: string; code: string; dataset: string; source_label: string; amount: string; status: string; status_label: string; status_tone: string; transfer_label: string; reason: string; beneficiary_masked: string; order: { id: string; code: string } | null; receipt: { code: string } | null; requested_by: { display_name: string } | null; approval: { code: string; state: string } | null; reduce_obligation: boolean }
interface ListData {
  refunds: RefundItem[];
  disputes: DisputeView[];
  summary: { reserved: Record<string, string>; succeeded: Record<string, string>; unknown_count: number; pending_approval_count: number; open_disputes: number };
  notes: string[];
  can: { request: boolean; execute: boolean; dispute: boolean };
}

function ExplainFor({ id }: { id: string }) {
  const d = useApi<{ obligation_explain: Explain | null; order: { code: string } | null; code: string }>(`/refunds/${id}`);
  if (!d.data?.obligation_explain) return null;
  return (
    <Card title={`Hoàn và giảm nghĩa vụ là hai nghiệp vụ riêng · ví dụ ${d.data.code}`} subtitle="Tính bằng sổ thật của đơn tại hôm nay">
      <ObligationExplain e={d.data.obligation_explain} orderCode={d.data.order?.code ?? null} />
    </Card>
  );
}

export default function RefundsPage() {
  const router = useRouter();
  const [f, setF] = useUrlState({ status: "all", dataset: "all", dispute: "" });
  const state = useApi<ListData>(`/refunds${qs({ status: f.status, dataset: f.dataset })}`);
  const orders = useApi<{ rows: { order_id: string; order_code: string; customer: string }[] }>(state.data?.can.dispute ? "/receivables" : null);
  const guard = useMoneyGuard(state.reload);
  const [create, setCreate] = React.useState(false);
  const [newDispute, setNewDispute] = React.useState(false);
  const { can } = useSession();
  useRealtime(["refund.updated", "dispute.updated", "approval.updated", "allocation.updated", "resync"], () => state.reload());
  const orderOptions = React.useMemo(() => {
    const m = new Map<string, { id: string; code: string; customer: string }>();
    for (const r of orders.data?.rows ?? []) m.set(r.order_id, { id: r.order_id, code: r.order_code, customer: r.customer });
    return [...m.values()];
  }, [orders.data]);
  return (
    <>
      <PageHeader
        code="M25"
        title="Hoàn tiền và tranh chấp"
        subtitle="Giao dịch gốc · Phạm vi được cấp quyền"
        actions={
          <>
            <Wide><Button size="lg" className="w-full" icon={<ShieldAlert className="h-5 w-5" />} disabledReason={!state.data?.can.dispute ? "Cần quyền xử lý tranh chấp hoặc đề nghị điều chỉnh đơn" : guard.offlineReason} onClick={() => setNewDispute(true)}>Mở tranh chấp</Button></Wide>
            <Wide><Button variant="primary" size="lg" className="w-full" icon={<FilePlus2 className="h-5 w-5" />} disabledReason={!can("refund.request") ? "Cần quyền đề nghị hoàn" : guard.offlineReason} onClick={() => setCreate(true)}>Mở hồ sơ hoàn</Button></Wide>
          </>
        }
      />
      <MoneyOfflineBanner online={guard.online} reconnected={guard.reconnected} onDismiss={guard.dismiss} />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <label className="sr-only" htmlFor="rf-st">Trạng thái</label>
        <Select id="rf-st" className="h-11 w-full sm:w-auto" value={f.status} onChange={(e) => setF({ status: e.target.value })}>
          <option value="all">Tất cả trạng thái</option>
          <option value="open">Chưa kết thúc (chờ duyệt, đã duyệt, đang xử lý, chưa rõ, thất bại)</option>
          <option value="pending_approval">Chờ duyệt</option>
          <option value="unknown">Chưa rõ kết quả</option>
          <option value="succeeded">Đã hoàn</option>
        </Select>
        <label className="sr-only" htmlFor="rf-ds">Phạm vi dữ liệu</label>
        <Select id="rf-ds" className="h-11 w-full sm:w-auto" value={f.dataset} onChange={(e) => setF({ dataset: e.target.value })}>
          <option value="all">Mọi phạm vi trong quyền</option>
          <option value="DEMO-A">Bộ DEMO-A</option>
          <option value="SCENARIO">Tình huống riêng</option>
          <option value="LIVE">Dữ liệu thật</option>
        </Select>
        <div className="ml-auto"><MetaBar meta={state.meta} onRefresh={state.reload} /></div>
      </div>
      <ApiState state={state}>
        {(d) => {
          const scenario = d.refunds.find((r) => r.dataset === "SCENARIO");
          const example = d.refunds.find((r) => r.reduce_obligation && r.status === "succeeded" && r.order) ?? d.refunds.find((r) => r.order);
          return (
            <div className="space-y-5">
              <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
                <Tile label="Đang giữ chỗ (DEMO-A)" value={trieu(d.summary.reserved["DEMO-A"])} hint="Chờ duyệt, đã duyệt, đang xử lý, chưa rõ" />
                <Tile label="Đã hoàn (DEMO-A)" value={trieu(d.summary.succeeded["DEMO-A"])} hint="Nhà cung cấp xác nhận" />
                <Tile label="Chờ duyệt" value={`${d.summary.pending_approval_count} hồ sơ`} hint="Duyệt không đồng nghĩa đã hoàn" />
                <Tile label="Chưa rõ kết quả" value={`${d.summary.unknown_count} hồ sơ`} hint="Tra soát trước khi thử lại" tone={d.summary.unknown_count ? "warn" : "neutral"} />
              </div>
              <Card title={scenario ? `${scenario.code} là fixture riêng · Không cộng DEMO-A` : "Hồ sơ hoàn và tranh chấp"} subtitle={`${d.refunds.length} hồ sơ hoàn · ${d.disputes.length} tranh chấp`}>
                <Rows
                  caption="Hồ sơ hoàn và tranh chấp"
                  head={["Hồ sơ", "Nguồn", "Số tiền", "Trạng thái"]}
                  align={["left", "left", "right", "left"]}
                  rows={[
                    ...d.refunds.map((r) => ({
                      key: r.id,
                      href: `/refunds/${r.id}`,
                      onClick: () => router.push(`/refunds/${r.id}`),
                      cells: [
                        <span key="c">{r.code}{r.dataset === "SCENARIO" ? <span className="mt-1 block"><DatasetBadge dataset="SCENARIO" /></span> : null}</span>,
                        <span key="s">{r.source_label}<span className="block text-xs text-muted">{r.reason}</span></span>,
                        <Money key="m" value={r.amount} />,
                        <span key="t"><Chip tone={r.status_tone}>{r.status_label}</Chip><span className="mt-1 block text-xs text-muted">{r.transfer_label}</span></span>
                      ],
                      card: (
                        <>
                          <div className="flex items-center justify-between gap-2"><p className="font-bold text-navy">{r.code}</p><Chip tone={r.status_tone}>{r.status_label}</Chip></div>
                          <CardLine label="Nguồn">{r.source_label}</CardLine>
                          <CardLine label="Số tiền" strong><Money value={r.amount} /></CardLine>
                          <CardLine label="Chuyển tiền">{r.transfer_label}</CardLine>
                          {r.dataset === "SCENARIO" ? <div className="mt-1"><DatasetBadge dataset="SCENARIO" /></div> : null}
                        </>
                      )
                    })),
                    ...d.disputes.map((x) => ({
                      key: x.id,
                      onClick: () => setF({ dispute: x.id }),
                      cells: [x.code, <span key="s">{x.source_label}<span className="block text-xs text-muted">{x.pause_reminders ? "Tạm dừng nhắc · " : ""}không tự giảm nợ</span></span>, <Money key="m" value={x.amount} />, <Chip key="t" tone={x.status_tone}>{x.status_label}</Chip>],
                      card: (
                        <>
                          <div className="flex items-center justify-between gap-2"><p className="font-bold text-navy">{x.code}</p><Chip tone={x.status_tone}>{x.status_label}</Chip></div>
                          <CardLine label="Nguồn">{x.source_label}</CardLine>
                          <CardLine label="Số tiền" strong><Money value={x.amount} /></CardLine>
                        </>
                      )
                    }))
                  ]}
                  empty={<p className="py-6 text-center text-[15px] text-muted">Không có hồ sơ trong bộ lọc.</p>}
                />
                <div className="mt-5"><NoteBox>{d.notes[0]}</NoteBox></div>
              </Card>
              {example ? <ExplainFor id={example.id} /> : null}
              <CreateRefundModal open={create} onClose={() => setCreate(false)} offlineReason={guard.offlineReason} onCreated={(id) => router.push(`/refunds/${id}`)} />
              <CreateDisputeModal open={newDispute} onClose={() => setNewDispute(false)} orders={orderOptions} onCreated={(id) => { state.reload(); setF({ dispute: id }); }} />
            </div>
          );
        }}
      </ApiState>
      <DisputeDrawer id={f.dispute || null} onClose={() => setF({ dispute: null })} onChanged={state.reload} offlineReason={guard.offlineReason} />
    </>
  );
}
