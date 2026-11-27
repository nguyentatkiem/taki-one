"use client";
/**
 * M05 Chi tiết đơn hàng (máy tính) / M35 Mobile chi tiết đơn (cùng route, bề ngang < 768px).
 * Bốn chip trạng thái độc lập (không gộp thành "Hoàn tất"), tab Tổng quan / Dòng hàng / Hợp đồng / Lịch thu / Lịch sử,
 * khối "Tình trạng tiền" bên phải + giải thích còn phải thu (hoàn và giảm nghĩa vụ là hai nghiệp vụ riêng).
 * Hành động theo trạng thái và quyền: Gửi duyệt (nháp), Xác nhận đơn (chờ duyệt, khác người tạo/phụ trách), Tạo yêu cầu thay đổi (đã xác nhận).
 */
import * as React from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { CalendarClock, FilePen, Send, ShieldCheck, Trash2 } from "lucide-react";
import { AuditTimeline, Button, Card, CheckList, Notice, StatusBadge, Tabs, useToast } from "@taki/design-system";
import { CONTRACT_STATUS, EFFECTIVE_STATUS, FULFILLMENT_STATUS, PAYMENT_REQUEST_STATUS } from "@taki/contracts";
import { PageHeader, ApiState, MetaBar } from "@/components/page";
import { DatasetBadge, EmptyHint, FourStatus, HashText, MissingList, Money, NoteBox, PersonLabel, RiskConfirm, SourceRef, StateChip, TimeText } from "@/components/common";
import { ActionError, BUCKET_LABEL, ExplainBox, LinesReadTable, MoneyStatus, ObligationTable, OfflineNotice, SOURCE_OUTCOME, SnapshotBadge, VERSION_KIND, useCachedApi, useNarrow, vndShort, type OrderDetail } from "@/components/g1-orders";
import { api, useAction, useUrlState } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";
import { dmy, money } from "@/lib/format";

type TabKey = "overview" | "lines" | "contracts" | "schedule" | "history";

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <p className="mb-1.5 text-sm text-muted">{label}</p>
      <div className="flex min-h-[44px] items-center rounded-lg border border-border-strong bg-surface px-3 py-2 text-[16px] text-navy">{children}</div>
    </div>
  );
}

function remainingText(d: OrderDetail): string | null {
  const open = d.money.installments.filter((i) => i.remaining !== "0");
  if (!open.length) return d.money.installments.length ? "Các đợt đã thu đủ." : null;
  const overdue = open.filter((i) => i.days_overdue !== null);
  const parts = open.map((i) => `${(i.label ?? `đợt ${i.seq}`).replace(/^Đ/, "đ")} còn ${vndShort(i.remaining)}${i.due_date ? ` (hạn ${dmy(i.due_date).slice(0, 5)}${i.days_overdue ? `, quá ${i.days_overdue} ngày` : ""})` : " (chưa xác định hạn)"}`);
  const head = overdue.length ? `Có ${overdue.length} đợt quá hạn.` : "Các đợt còn lại chưa đến hạn.";
  const body = parts.join("; ");
  return `${head} ${body.charAt(0).toUpperCase()}${body.slice(1)}.`;
}

export default function OrderDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const toast = useToast();
  const narrow = useNarrow();
  const { can } = useSession();
  const [u, setU] = useUrlState({ tab: "overview" });
  const tab = (["overview", "lines", "contracts", "schedule", "history"].includes(u.tab) ? u.tab : "overview") as TabKey;
  const { state, cached, offline } = useCachedApi<OrderDetail>(`/orders/${encodeURIComponent(id)}`, "order");
  useRealtime(["order.updated", "approval.updated", "allocation.updated", "schedule.updated", "contract.updated", "refund.updated", "fulfillment.updated", "resync"], (e: any) => {
    if (!e?.data?.id || e.data.id === state.data?.id || e.type !== "order.updated") state.reload();
  });
  const [dialog, setDialog] = React.useState<null | "submit" | "confirm" | "cancel">(null);

  const submit = useAction(async (key, d: OrderDetail) => api.post(`/orders/${d.id}/submit`, { expected_version: d.version }, key));
  const confirm = useAction(async (key, d: OrderDetail) => api.post(`/orders/${d.id}/confirm`, { expected_version: d.version }, key));
  const cancel = useAction(async (key, d: OrderDetail, reason: string) => api.post(`/orders/${d.id}/cancel`, { expected_version: d.version, reason }, key));
  const lastError = submit.error ?? confirm.error ?? cancel.error;

  const data = state.data ?? cached?.data ?? null;
  const run = async (kind: "submit" | "confirm" | "cancel", d: OrderDetail, reason: string) => {
    const r = kind === "submit" ? await submit.run(d) : kind === "confirm" ? await confirm.run(d) : await cancel.run(d, reason);
    setDialog(null);
    if (r) {
      toast.push({ tone: "success", title: kind === "submit" ? `Đã gửi duyệt xác nhận ${d.code}` : kind === "confirm" ? `Đã xác nhận ${d.code}` : `Đã huỷ ${d.code}`, detail: kind === "confirm" ? "Đơn lưu snapshot bất biến kèm hash" : kind === "submit" ? "Người duyệt theo chính sách đã được thông báo" : "Có lý do và audit" });
      state.reload();
    }
  };

  return (
    <ApiState state={{ ...state, data, error: cached ? null : state.error, loading: cached ? false : state.loading }}>
      {(d) => {
        const confirmed = ["confirmed", "closed"].includes(d.status);
        const customerShort = (d.customer.display_name ?? d.buyer.display_name ?? "").replace(/^Công ty\s+/i, "");
        const mainContract = d.contracts.find((c) => c.kind === "contract") ?? null;
        const amendments = d.contracts.filter((c) => c.kind === "amendment");
        const primary = confirmed ? (
          <Button variant="primary" size="lg" className="min-h-[44px] w-full md:w-auto" icon={<FilePen className="h-4 w-4" />} disabledReason={d.status === "closed" ? "Đơn đã đóng" : d.actions.adjust} onClick={() => router.push(`/orders/${d.id}/changes`)}>Tạo yêu cầu thay đổi</Button>
        ) : d.status === "draft" ? (
          <Button variant="primary" size="lg" className="min-h-[44px] w-full md:w-auto" icon={<Send className="h-4 w-4" />} disabledReason={d.actions.submit} loading={submit.pending} onClick={() => setDialog("submit")}>Gửi duyệt</Button>
        ) : d.status === "pending_approval" ? (
          <Button variant="primary" size="lg" className="min-h-[44px] w-full md:w-auto" icon={<ShieldCheck className="h-4 w-4" />} disabledReason={d.actions.confirm} loading={confirm.pending} onClick={() => setDialog("confirm")}>Xác nhận đơn</Button>
        ) : null;
        const tabs: { key: TabKey; label: string }[] = [
          { key: "overview", label: "Tổng quan" },
          { key: "lines", label: "Dòng hàng" },
          { key: "contracts", label: "Hợp đồng" },
          { key: "schedule", label: "Lịch thu" },
          { key: "history", label: "Lịch sử" }
        ];
        const remain = remainingText(d);
        return (
          <>
            <PageHeader
              code={narrow ? "M35" : "M05"}
              title={<><span className="hidden md:inline">Chi tiết đơn hàng</span><span className="md:hidden">Chi tiết đơn</span></>}
              subtitle={<><span className="hidden md:inline">Bốn trạng thái · Phạm vi được cấp quyền</span><span className="md:hidden">Ngày {dmy(d.money.as_of)} · Theo quyền được cấp</span></>}
              breadcrumb={[{ href: "/orders", label: "Đơn hàng" }, { href: `/orders/${d.id}`, label: d.code }]}
              badges={d.dataset !== "DEMO-A" ? <DatasetBadge dataset={d.dataset} /> : null}
              actions={<div className="hidden w-full md:flex md:w-auto md:gap-2">{d.status === "draft" ? <Button size="lg" className="min-h-[44px]" onClick={() => router.push(`/orders/${d.id}/lines`)}>Sửa dòng hàng</Button> : null}{primary}</div>}
            />
            <div className="space-y-4">
              {cached ? <OfflineNotice at={cached.at} /> : offline ? <OfflineNotice at={new Date().toISOString()} /> : null}
              <FourStatus axes={{ status: d.axes.status, contract_status: d.axes.contract_status, effective_status: d.axes.effective_status, payment_status: d.axes.payment_status, fulfillment_status: d.axes.fulfillment_status }} />
              <ActionError error={lastError} onReload={state.reload} />
              {d.status === "cancelled" ? <Notice tone="danger" title={`Đơn đã huỷ`}>{d.cancel_reason}</Notice> : null}
              {d.pending_confirm ? (
                <Notice tone="info" title={`Chờ duyệt xác nhận ${d.pending_confirm.code}`}>
                  Gửi bởi {d.pending_confirm.requested_by?.display_name ?? "không rõ"} · phiên bản {d.pending_confirm.object_version} · <HashText hash={d.pending_confirm.content_hash} />.{" "}
                  {d.pending_confirm.can_decide ? "Bạn có thể xác nhận đơn này." : d.pending_confirm.cannot_decide_reason}{" "}
                  <Link href={`/approvals/${d.pending_confirm.id}`} className="font-semibold text-primary underline">Mở yêu cầu duyệt</Link>
                </Notice>
              ) : null}

              {/* M35: điện thoại */}
              <div className="space-y-4 md:hidden">
                <Card title={<span className="text-[20px]">{d.code} · {customerShort}</span>}>
                  <div className="text-[16px]"><MoneyStatus d={d} compact /></div>
                </Card>
                {remain ? <NoteBox><span className="text-[16px]">{remain}</span></NoteBox> : null}
                {confirmed ? <Button variant="primary" size="lg" className="min-h-[44px] w-full text-[16px]" icon={<CalendarClock className="h-5 w-5" />} onClick={() => router.push(`/orders/${d.id}/schedule`)}>Xem lịch thu</Button> : primary}
                {confirmed && !d.actions.adjust ? <Button size="lg" className="min-h-[44px] w-full text-[16px]" onClick={() => router.push(`/orders/${d.id}/changes`)}>Tạo yêu cầu thay đổi</Button> : null}
              </div>

              <Tabs tabs={tabs} value={tab} onChange={(k) => setU({ tab: k === "overview" ? null : k })} className="[&_button]:min-h-[44px] [&_button]:text-base md:[&_button]:min-h-0 md:[&_button]:text-sm" />

              <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_400px]">
                <div className="min-w-0 space-y-5">
                  {tab === "overview" ? (
                    <>
                      <Card title={`${d.code} · ${d.customer.display_name ?? ""}`} actions={<SnapshotBadge d={d} />}>
                        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                          <Field label="Hợp đồng">{mainContract ? <Link className="font-semibold text-primary hover:underline" href={`/contracts/${mainContract.id}`}>{mainContract.code}{mainContract.version ? ` v${mainContract.version}` : ""}</Link> : d.contract_required ? <span className="text-warning">Chưa có hợp đồng</span> : "Không yêu cầu hợp đồng riêng"}</Field>
                          <Field label="Phụ lục">{amendments.length ? amendments.map((a, i) => <React.Fragment key={a.id}>{i ? ", " : ""}<Link className="font-semibold text-primary hover:underline" href={`/contracts/${a.id}`}>{a.code}</Link></React.Fragment>) : <span className="text-muted">Chưa có</span>}</Field>
                          <Field label="Người phụ trách"><PersonLabel member={d.owner} size={26} /></Field>
                          <Field label="Nguồn">{d.source.system === "crm" ? `CRM · ${d.source.opportunity_ref ?? ""} / ${d.source.quote_ref ?? ""} v${d.source.quote_version ?? ""}` : d.source.system}</Field>
                          <Field label="Pháp nhân bán">{d.legal_entity.short_name ?? d.legal_entity.id}</Field>
                          <Field label="Người mua">{d.buyer.legal_name ?? "Chưa có"}{d.buyer.contract_email || d.buyer.invoice_email ? <span className="ml-1 text-sm text-muted">· {d.buyer.contract_email ?? d.buyer.invoice_email}</span> : null}</Field>
                          {d.payer ? <Field label="Người trả tiền">{d.payer.name}{d.payer.relation ? ` · ${d.payer.relation}` : ""}</Field> : null}
                          <Field label="Mã giới thiệu đối tác"><PartnerRefField d={d} onSaved={() => location.reload()} /></Field>
                        </div>
                        <div className="mt-6">
                          {confirmed ? <ObligationTable d={d} /> : (
                            <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-2 rounded-lg border border-border p-4 text-[16px] md:text-sm">
                              <dt className="text-muted">Tạm tính sau giảm</dt><dd className="text-right"><Money value={d.totals.subtotal} currency={d.currency} /></dd>
                              <dt className="text-muted">Thuế</dt><dd className="text-right">{d.totals.tax_total === null ? <span className="text-warning">Cần kế toán xác định</span> : <Money value={d.totals.tax_total} currency={d.currency} />}</dd>
                              <dt className="font-semibold text-navy">Tổng đơn nháp</dt><dd className="text-right">{d.totals.total === null ? <span className="font-semibold text-warning">Chưa xác định</span> : <Money value={d.totals.total} currency={d.currency} strong />}</dd>
                            </dl>
                          )}
                        </div>
                        {d.readiness ? (
                          <div className="mt-4">
                            {d.readiness.ok ? <Notice tone="success" title="Đủ điều kiện gửi duyệt/xác nhận">Báo giá {d.readiness.quote?.code} v{d.readiness.quote?.version} còn hiệu lực tới {dmy(d.readiness.quote?.valid_until)}, thuế đủ, tổng dòng khớp tổng đơn, người mua đủ thông tin.</Notice> : <MissingList title="Chưa đủ điều kiện xác nhận" items={d.readiness.issues.map((i) => ({ key: i.key, label: i.label, detail: i.detail }))} />}
                          </div>
                        ) : null}
                        {d.status === "draft" || d.status === "pending_approval" ? (
                          <div className="mt-4 flex flex-col gap-2 sm:flex-row">
                            {d.status === "draft" ? <Button size="lg" className="min-h-[44px]" onClick={() => router.push(`/orders/${d.id}/lines`)}>Sửa dòng hàng</Button> : null}
                            <Button size="lg" className="min-h-[44px]" variant="ghost" icon={<Trash2 className="h-4 w-4" />} disabledReason={d.actions.cancel} onClick={() => setDialog("cancel")}>Huỷ đơn</Button>
                          </div>
                        ) : null}
                      </Card>
                      <Card title="Bàn giao" subtitle="Cổng có phiên bản: hợp đồng hiệu lực, đủ tiền quy định, không giữ do tranh chấp, người nhận đủ" actions={<Link href={`/handoff?order=${d.id}`} className="text-sm font-semibold text-primary hover:underline">Mở bàn giao</Link>}>
                        <CheckList items={d.axes.gates.map((g) => ({ label: g.label, ok: g.ok, detail: g.detail.replace(/(\d{7,})/g, (m) => money(m)) }))} />
                        {d.axes.fulfillment ? <p className="mt-3 text-sm text-muted">Yêu cầu bàn giao {d.axes.fulfillment.code}: <StateChip map={FULFILLMENT_STATUS} value={d.axes.fulfillment.status} /></p> : null}
                      </Card>
                    </>
                  ) : null}

                  {tab === "lines" ? (
                    <Card title="Dòng hàng và quyền lợi" actions={<Link href={`/orders/${d.id}/lines`} className="text-sm font-semibold text-primary hover:underline">{d.status === "draft" ? "Sửa dòng hàng" : "Mở trang dòng hàng"}</Link>}>
                      <LinesReadTable lines={d.lines} currency={d.currency} />
                      <p className="mt-3 text-sm text-muted">Giảm toàn đơn {money(d.totals.order_discount, d.currency)} phân bổ xuống dòng theo phần dư lớn nhất. Tổng đơn {money(d.totals.total, d.currency)}{d.totals.reconciled ? " khớp tổng dòng." : " CHƯA khớp tổng dòng: lưu lại dòng hàng."}</p>
                    </Card>
                  ) : null}

                  {tab === "contracts" ? (
                    <Card title="Hồ sơ hợp đồng" subtitle="Ký đủ và đang hiệu lực là hai trạng thái riêng">
                      {d.contracts.length ? (
                        <ul className="divide-y divide-border">
                          {d.contracts.map((c) => (
                            <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                              <div className="min-w-0">
                                <Link href={`/contracts/${c.id}`} className="text-[16px] font-bold text-navy hover:text-primary">{c.code}{c.version ? ` v${c.version}` : ""}</Link>
                                <p className="text-sm text-muted">{c.kind === "amendment" ? "Phụ lục" : "Hợp đồng"} · {c.title}</p>
                              </div>
                              <div className="flex flex-wrap gap-2">
                                <StateChip map={CONTRACT_STATUS} value={c.version_status ?? c.legal_status} />
                                <StateChip map={EFFECTIVE_STATUS} value={c.effective_status} />
                                {c.effective_from ? <StatusBadge tone="neutral">Hiệu lực từ {dmy(c.effective_from)}</StatusBadge> : null}
                              </div>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <EmptyHint title={d.contract_required ? "Chưa có hợp đồng cho đơn này" : "Đơn không yêu cầu hợp đồng riêng"} description={d.contract_required ? "Soạn hợp đồng từ mẫu đã duyệt; nội dung gắn với đơn và lịch thu." : "Theo chính sách B2C của đơn."} action={d.contract_required ? <Button variant="primary" disabledReason={can("contract.draft") ? (confirmed || d.status === "pending_approval" ? null : "Xác nhận đơn trước khi soạn hợp đồng") : "Bạn không có quyền soạn hợp đồng"} onClick={() => router.push(`/contracts/new?order=${d.id}`)}>Soạn hợp đồng</Button> : null} />
                      )}
                    </Card>
                  ) : null}

                  {tab === "schedule" ? (
                    <Card title={d.money.schedule_version ? `Lịch thu đang hiệu lực v${d.money.schedule_version}` : "Lịch thu"} actions={<Link href={`/orders/${d.id}/schedule`} className="text-sm font-semibold text-primary hover:underline">Xem lịch thu</Link>}>
                      {d.money.installments.length ? (
                        <div className="overflow-x-auto">
                          <table className="w-full min-w-[560px] text-left text-sm">
                            <caption className="sr-only">Các đợt thu và phần đã phân bổ ròng</caption>
                            <thead><tr className="bg-table-head text-muted">{["Đợt", "Hạn", "Phải thu", "Đã phân bổ ròng", "Còn lại", "Tình trạng"].map((h, i) => <th key={h} scope="col" className={`px-3 py-3 font-semibold ${i >= 2 && i <= 4 ? "text-right" : ""}`}>{h}</th>)}</tr></thead>
                            <tbody className="divide-y divide-border">
                              {d.money.installments.map((i) => (
                                <tr key={i.id}>
                                  <td className="px-3 py-3 font-semibold text-navy">{i.label ?? `Đợt ${i.seq}`}</td>
                                  <td className="px-3 py-3">{i.due_date ? dmy(i.due_date) : "Chưa xác định hạn"}</td>
                                  <td className="px-3 py-3 text-right tabular-nums">{money(i.amount, d.currency)}</td>
                                  <td className="px-3 py-3 text-right tabular-nums">{money(i.allocated_net, d.currency)}</td>
                                  <td className="px-3 py-3 text-right font-semibold tabular-nums text-navy">{money(i.remaining, d.currency)}</td>
                                  <td className="px-3 py-3"><StatusBadge tone={BUCKET_LABEL[i.bucket]?.tone ?? "neutral"}>{i.bucket.startsWith("d") && i.days_overdue ? `Quá hạn ${i.days_overdue} ngày` : BUCKET_LABEL[i.bucket]?.label ?? i.bucket}</StatusBadge></td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      ) : <EmptyHint title={confirmed ? "Chưa có lịch thu đang hiệu lực" : "Lịch thu lập sau khi đơn được xác nhận"} description="Tổng các đợt phải bằng nghĩa vụ hiện tại của đơn." />}
                      <p className="mt-3 text-sm text-muted">Số đã thu theo đợt tính bằng thác nước: thu ròng phân bổ áp lên các đợt theo thứ tự hạn.</p>
                      {d.payment_requests.length ? (
                        <>
                          <h3 className="mt-5 text-sm font-bold text-navy">Yêu cầu thanh toán</h3>
                          <ul className="mt-2 divide-y divide-border rounded-lg border border-border">
                            {d.payment_requests.map((p) => (
                              <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-sm">
                                <span><span className="font-semibold text-navy">{p.code}</span> · {p.reference}</span>
                                <span className="flex items-center gap-2"><Money value={p.amount} currency={d.currency} /><StateChip map={PAYMENT_REQUEST_STATUS} value={p.status} /></span>
                              </li>
                            ))}
                          </ul>
                          <p className="mt-2 text-xs text-muted">Yêu cầu thu không phải tiền đã thu.</p>
                        </>
                      ) : null}
                    </Card>
                  ) : null}

                  {tab === "history" ? (
                    <>
                      <Card title="Phiên bản đơn (snapshot bất biến)">
                        {d.versions.length ? (
                          <ul className="divide-y divide-border">
                            {d.versions.map((v) => (
                              <li key={v.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
                                <span className="font-semibold text-navy">v{v.version} · {VERSION_KIND[v.kind] ?? v.kind}{v.reason ? <span className="font-normal text-muted"> · {v.reason}</span> : null}</span>
                                <span className="flex flex-wrap items-center gap-3"><HashText hash={v.content_hash} /><span className="text-muted">{v.created_by?.display_name ?? ""} · <TimeText iso={v.created_at} /></span></span>
                              </li>
                            ))}
                          </ul>
                        ) : <p className="text-sm text-muted">Đơn nháp chưa có snapshot; snapshot lưu khi xác nhận.</p>}
                      </Card>
                      <Card title="Nhật ký nhận nguồn CRM" subtitle="Gửi lại cùng sự kiện trả cùng đơn, giữ log nhận lặp">
                        <ul className="divide-y divide-border text-sm">
                          {d.source.receipts.map((r) => (
                            <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                              <StatusBadge tone={r.outcome === "created" ? "success" : r.outcome === "replayed" ? "info" : "warning"}>{SOURCE_OUTCOME[r.outcome] ?? r.outcome}</StatusBadge>
                              <span className="text-muted">{r.received_by?.display_name ?? "Hệ thống"} · <TimeText iso={r.received_at} /></span>
                            </li>
                          ))}
                        </ul>
                        <div className="mt-2"><SourceRef code={d.source.source_key} label="khoá nguồn" /></div>
                      </Card>
                      <Card title="Lịch sử thao tác">
                        {d.timeline.length ? <AuditTimeline items={d.timeline.map((e) => ({ at: e.at, title: e.summary, actor: e.actor, detail: e.reason ? `Lý do: ${e.reason}` : undefined, tone: e.outcome === "denied" ? "danger" : "info" }))} /> : <p className="text-sm text-muted">Chưa có thao tác.</p>}
                      </Card>
                    </>
                  ) : null}
                </div>

                <aside className={tab === "overview" ? "hidden min-w-0 space-y-5 md:block" : "min-w-0 space-y-5"}>
                  <Card title="Tình trạng tiền" subtitle={`Tính tới ngày ${dmy(d.money.as_of)}`}>
                    <MoneyStatus d={d} />
                    <div className="mt-4"><NoteBox>Hợp đồng, thanh toán và bàn giao có trạng thái độc lập.</NoteBox></div>
                  </Card>
                  {confirmed ? <ExplainBox d={d} /> : null}
                  {d.money.next_due ? <p className="text-sm text-muted">Đợt kế tiếp: <Money value={d.money.next_due.amount} currency={d.currency} /> hạn {dmy(d.money.next_due.date)}.</p> : null}
                </aside>
              </div>
              <MetaBar meta={state.meta} onRefresh={state.reload} />
            </div>

            <RiskConfirm
              open={dialog === "submit"}
              onClose={() => setDialog(null)}
              loading={submit.pending}
              title={`Gửi duyệt xác nhận ${d.code}`}
              confirmLabel="Gửi duyệt"
              items={[{ label: "Khách hàng", value: d.customer.display_name ?? "" }, { label: "Tổng đơn", value: money(d.totals.total, d.currency) }, { label: "Báo giá", value: `${d.source.quote_ref ?? "Không có"} v${d.source.quote_version ?? ""}` }, { label: "Phiên bản", value: `v${d.version}` }, { label: "Người duyệt", value: "Trưởng nhóm Sales hoặc Trưởng tài chính theo chính sách" }]}
              note={<p className="text-sm text-muted">Sau khi gửi, đơn khoá sửa; người duyệt nhìn đúng nội dung theo hash. Rút yêu cầu để sửa tiếp.</p>}
              onConfirm={() => run("submit", d, "")}
            />
            <RiskConfirm
              open={dialog === "confirm"}
              onClose={() => setDialog(null)}
              loading={confirm.pending}
              title={`Xác nhận đơn ${d.code}`}
              confirmLabel="Xác nhận đơn"
              items={[{ label: "Khách hàng", value: d.buyer.legal_name ?? d.customer.display_name ?? "" }, { label: "Tổng thanh toán", value: money(d.totals.total, d.currency) }, { label: "Bản được duyệt", value: d.pending_confirm ? <HashText hash={d.pending_confirm.content_hash} label={`v${d.pending_confirm.object_version}`} /> : "Không có yêu cầu đang chờ" }, { label: "Người đề nghị", value: d.pending_confirm?.requested_by?.display_name ?? "Không rõ" }]}
              note={<p className="text-sm text-muted">Xác nhận lưu snapshot bất biến; sau đó thay đổi tiền, số lượng, phạm vi phải qua yêu cầu điều chỉnh có duyệt.</p>}
              onConfirm={() => run("confirm", d, "")}
            />
            <RiskConfirm
              open={dialog === "cancel"}
              onClose={() => setDialog(null)}
              loading={cancel.pending}
              tone="danger"
              requireReason
              title={`Huỷ đơn ${d.code}`}
              confirmLabel="Huỷ đơn"
              items={[{ label: "Trạng thái", value: d.status_label ?? d.status }, { label: "Giá trị", value: money(d.totals.total, d.currency) }, { label: "Khoản thu/phân bổ", value: "Chưa có (đơn đã có tiền không huỷ được)" }]}
              onConfirm={(reason) => run("cancel", d, reason)}
            />
          </>
        );
      }}
    </ApiState>
  );
}

/** Mã giới thiệu đối tác: sửa được khi đơn còn nháp (PATCH /orders/:id), sau xác nhận chỉ đọc vì đã gửi sang hệ Đối tác. */
function PartnerRefField({ d, onSaved }: { d: OrderDetail & { partner_ref?: string | null }; onSaved: () => void }) {
  const [v, setV] = React.useState(d.partner_ref ?? "");
  const [editing, setEditing] = React.useState(false);
  const save = useAction(async (key, value: string) => api.patch(`/orders/${d.id}`, { expected_version: d.version, partner_ref: value.trim() ? value.trim() : null }, key));
  if (d.status !== "draft") return <span>{d.partner_ref ?? <span className="text-muted">Không có</span>}</span>;
  if (!editing) return <span className="inline-flex flex-wrap items-center gap-2">{d.partner_ref ?? <span className="text-muted">Không có</span>}<button type="button" className="text-sm font-semibold text-primary hover:underline" onClick={() => setEditing(true)}>Sửa</button></span>;
  return (
    <span className="flex flex-wrap items-center gap-2">
      <input aria-label="Mã giới thiệu đối tác" value={v} onChange={(e) => setV(e.target.value)} maxLength={60} className="h-10 w-48 rounded-lg border border-border bg-white px-2 text-sm" placeholder="Coupon hoặc mã link" />
      <Button size="sm" variant="primary" onClick={async () => { if (await save.run(v)) { setEditing(false); onSaved(); } }}>Lưu</Button>
      <Button size="sm" onClick={() => { setV(d.partner_ref ?? ""); setEditing(false); }}>Huỷ</Button>
    </span>
  );
}
