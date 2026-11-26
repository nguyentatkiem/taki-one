"use client";
/**
 * M40 Duyệt hoàn tiền (điện thoại) · hồ sơ hoàn (máy tính), cùng route. Khoản gốc, số hoàn đề xuất, số còn hoàn được (đã trừ giữ chỗ),
 * lý do, người thụ hưởng (bản che, đã xác minh), phê duyệt, thực hiện, trạng thái nhà cung cấp.
 * - Duyệt qua POST /approvals/:id/decisions gắn version + hash của bản đang xem, có xác thực lại. Duyệt không đồng nghĩa đã hoàn.
 * - Thực hiện: người khác người duyệt/người đề nghị, xác thực lại, xem lại khoản gốc/người thụ hưởng/số tiền. Timeout → Chưa rõ,
 *   "Tra soát" trước, không tạo mã hoàn mới; chỉ thực hiện lại cùng mã yêu cầu khi tra cứu không thấy.
 * - Mất mạng: khoá nút, "Đang ngoại tuyến: lệnh tiền không được xếp hàng"; có mạng lại tải trạng thái, xác nhận mới (AC37).
 */
import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Banknote, ChevronDown, ChevronUp, SearchCheck, ShieldCheck, XCircle } from "lucide-react";
import { AuditTimeline, Button, Card, Field, Input, Modal, Notice, useToast } from "@taki/design-system";
import { ROLES } from "@taki/contracts";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { DatasetBadge, Money, NoteBox, RiskConfirm, TimeText, useStepUp } from "@/components/common";
import { ObligationExplain, type Explain } from "@/components/g4-refunds";
import { CheckCard, Chip, DecisionButtons, ErrorBox, MoneyOfflineBanner, useMoneyGuard, type ApprovalLite, Wide } from "@/components/g4-ui";
import { ApiError, api, newIdempotencyKey, useApi } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { dmy, money } from "@/lib/format";

interface Action { allowed: boolean; reason: string | null; retry?: boolean }
interface Refund {
  id: string; code: string; dataset: string; legal_entity_id: string; source_label: string; amount: string; currency: string; reason: string; reduce_obligation: boolean; adjustment_id: string | null;
  receipt: { id: string; code: string; amount: string; txn_date: string; external_id: string; provider: string; gateway_fee: string } | null;
  order: { id: string; code: string; customer: string } | null;
  beneficiary_masked: string; beneficiary_verified: boolean; status: string; status_label: string; status_tone: string; transfer_label: string; provider_kind: string; external_refund_id: string | null; failure_reason: string | null;
  requested_by: { id: string; display_name: string } | null; approved_by: { id: string; display_name: string } | null; executed_by: { id: string; display_name: string } | null;
  executed_at: string | null; completed_at: string | null; last_checked_at: string | null; created_at: string; version: number;
  approval: (ApprovalLite & { approver_roles: string[]; due_at: string | null; decided_at: string | null }) | null;
  provider_request_key: string;
  balance: { captured: string; refunded: string; refund_in_flight: string; refundable: string; unallocated: string } | null;
  pair: { allocated: string; reserved: string; available: string } | null;
  reserved_now: string;
  other_refunds: { id: string; code: string; amount: string; status_label: string }[];
  ledger_entries: { id: string; code: string; amount: string; effective_date: string }[];
  connector_calls: { operation: string; outcome: string; external_id: string | null; error: string | null; at: string }[];
  timeline: { at: string; action: string; summary: string; reason: string | null; actor: string; outcome: string }[];
  obligation_explain: Explain | null;
  actions: { execute: Action; reconcile: Action; cancel: Action; verify_beneficiary: Action };
  notes: string[];
}

const OUTCOME: Record<string, string> = { ok: "Thành công", timeout: "Hết thời gian chờ", error: "Lỗi nhà cung cấp", lookup_found: "Tra cứu: có lệnh", lookup_not_found: "Tra cứu: không thấy lệnh" };

export default function RefundDetailPage() {
  const { id } = useParams<{ id: string }>();
  const toast = useToast();
  const step = useStepUp();
  const state = useApi<Refund>(`/refunds/${id}`);
  const guard = useMoneyGuard(state.reload);
  const [more, setMore] = React.useState(false);
  const [mode, setMode] = React.useState<"execute" | "cancel" | null>(null);
  const [verify, setVerify] = React.useState(false);
  const [vm, setVm] = React.useState({ method: "", ref: "" });
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<ApiError | null>(null);
  useRealtime(["refund.updated", "approval.updated", "resync"], (e) => { if (!e.data?.id || e.data.id === id || e.type !== "refund.updated") state.reload(); });
  React.useEffect(() => { if (!guard.online) setMode(null); }, [guard.online]);
  const r = state.data;
  const run = async (path: string, payload: Record<string, unknown>, onOk: (data: any) => void) => {
    setPending(true);
    setError(null);
    try {
      const x = await api.post<any>(path, payload, newIdempotencyKey("rf"));
      onOk(x.data);
      setMode(null);
      setVerify(false);
      state.reload();
    } catch (e) {
      const err = e instanceof ApiError ? e : new ApiError(0, { detail: "Mất kết nối: không chắc lệnh đã tới máy chủ. Khi có mạng, trang tải lại trạng thái; kiểm tra trước khi xác nhận lại." }, null);
      if (err.code === "STEP_UP_REQUIRED") { setMode(null); step.ensure(() => setMode("execute")); } else setError(err);
    } finally {
      setPending(false);
    }
  };
  const execute = () => r && run(`/refund-requests/${r.id}/execute`, { expected_version: r.version }, (d) => toast.push({ tone: d.outcome === "succeeded" ? "success" : "warning", title: d.outcome === "succeeded" ? `${r.code}: nhà cung cấp xác nhận đã hoàn` : d.outcome === "unknown" ? `${r.code}: kết quả chưa rõ` : `${r.code}: hoàn thất bại`, detail: d.message }));
  const reconcile = () => r && run(`/refund-requests/${r.id}/reconcile`, {}, (d) => toast.push({ tone: d.outcome === "succeeded" ? "success" : "info", title: `Tra soát ${r.code}`, detail: d.message }));
  const reviewItems = r ? [
    { label: "Khoản gốc", value: r.receipt ? `${r.receipt.code} · ${money(r.receipt.amount)} · ${r.receipt.external_id}` : "Chưa rõ" },
    { label: "Đơn", value: r.order ? `${r.order.code} · ${r.order.customer}` : "Phần chưa phân bổ" },
    { label: "Người thụ hưởng", value: `${r.beneficiary_masked} · ${r.beneficiary_verified ? "đã xác minh" : "CHƯA xác minh"}` },
    { label: "Số tiền hoàn", value: money(r.amount) },
    { label: "Lý do", value: r.reason }
  ] : [];
  return (
    <>
      <PageHeader
        code="M40"
        title={<><span className="md:hidden">Duyệt hoàn tiền</span><span className="hidden md:inline">Hồ sơ hoàn {r?.code ?? ""}</span></>}
        subtitle={<><span className="md:hidden">Ngày {r ? dmy(r.created_at) : ""} · Theo quyền được cấp</span><span className="hidden md:inline">Giao dịch gốc · số còn hoàn được · phê duyệt · thực hiện</span></>}
        breadcrumb={[{ href: "/refunds", label: "Hoàn tiền" }, { href: `/refunds/${id}`, label: r?.code ?? "Hồ sơ" }]}
        badges={r ? <span className="flex flex-wrap gap-2"><Chip tone={r.status_tone}>{r.status_label}</Chip><DatasetBadge dataset={r.dataset} /></span> : null}
      />
      <MoneyOfflineBanner online={guard.online} reconnected={guard.reconnected} onDismiss={guard.dismiss} />
      <ApiState state={state}>
        {(d) => (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_380px]">
            <div className="min-w-0 space-y-5">
              <CheckCard
                title="Thông tin cần kiểm tra"
                rows={[
                  { label: d.code, value: d.dataset === "SCENARIO" ? "Yêu cầu demo riêng" : d.source_label },
                  { label: "Số tiền đề xuất", value: money(d.amount) },
                  { label: "Trạng thái", value: d.status_label },
                  { label: "Kết quả chuyển tiền", value: d.transfer_label }
                ]}
              />
              <NoteBox tone="warning">Đọc bằng chứng và thông tin người nhận trước khi duyệt. Duyệt xong chưa đồng nghĩa tiền đã được hoàn.</NoteBox>
              {d.status === "unknown" ? <Notice tone="warning" title="Kết quả chưa rõ">{d.failure_reason} Bấm Tra soát để kiểm tra với nhà cung cấp theo mã yêu cầu; không gửi lệnh mới.</Notice> : null}
              {d.status === "failed" ? <Notice tone={d.actions.execute.retry ? "info" : "danger"} title={d.actions.execute.retry ? "Có thể thực hiện lại với cùng mã yêu cầu" : "Hoàn thất bại"}>{d.failure_reason}</Notice> : null}
              <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
                <div className="w-full md:hidden"><Button variant="secondary" size="lg" className="w-full" icon={more ? <ChevronUp className="h-5 w-5" /> : <ChevronDown className="h-5 w-5" />} onClick={() => setMore((x) => !x)}>{more ? "Thu gọn hồ sơ hoàn" : "Xem hồ sơ hoàn"}</Button></div>
              </div>
              {d.approval?.state === "pending" ? (
                <section className="rounded-xl border border-primary/30 bg-primary-soft p-4">
                  <p className="mb-1 text-[15px] font-semibold text-navy">Yêu cầu {d.approval.code} chờ duyệt{d.approval.due_at ? <> · hạn <TimeText iso={d.approval.due_at} /></> : null}</p>
                  <p className="mb-3 text-sm text-muted">Người duyệt theo hạn mức ({d.approval.approver_roles.map((k) => ROLES[k]?.label ?? k).join(", ")}), khác người đề nghị, xác thực lại trước khi duyệt.</p>
                  <DecisionButtons approval={d.approval} items={reviewItems} offlineReason={guard.offlineReason} approveLabel="Duyệt hoàn" size="lg" full note={<NoteBox tone="warning">Duyệt không đồng nghĩa đã hoàn: một người khác thực hiện chuyển tiền sau khi kiểm tra nguồn.</NoteBox>} onDone={state.reload} />
                </section>
              ) : null}
              <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
                <Wide><Button variant="primary" size="lg" className="w-full" icon={<Banknote className="h-5 w-5" />} disabledReason={guard.offlineReason ?? (d.actions.execute.allowed ? null : d.actions.execute.reason)} onClick={() => step.ensure(() => setMode("execute"))}>{d.actions.execute.retry ? "Thực hiện lại (cùng mã yêu cầu)" : "Thực hiện hoàn"}</Button></Wide>
                <Wide><Button size="lg" className="w-full" icon={<SearchCheck className="h-5 w-5" />} loading={pending && !mode} disabledReason={guard.offlineReason ?? (d.actions.reconcile.allowed ? null : d.actions.reconcile.reason)} onClick={reconcile}>Tra soát</Button></Wide>
                <Wide><Button size="lg" className="w-full" icon={<ShieldCheck className="h-5 w-5" />} disabledReason={guard.offlineReason ?? (d.actions.verify_beneficiary.allowed ? null : d.actions.verify_beneficiary.reason)} onClick={() => setVerify(true)}>Xác minh người thụ hưởng</Button></Wide>
                <Wide><Button variant="ghost" size="lg" className="w-full" icon={<XCircle className="h-5 w-5" />} disabledReason={guard.offlineReason ?? (d.actions.cancel.allowed ? null : d.actions.cancel.reason)} onClick={() => setMode("cancel")}>Huỷ hồ sơ</Button></Wide>
              </div>
              <ErrorBox error={error} onReload={state.reload} />
              <div className={more ? "space-y-5" : "hidden space-y-5 md:block"}>
                <Card title="Khoản gốc và số còn hoàn được">
                  <dl className="divide-y divide-border text-[15px]">
                    {[
                      ["Khoản thu gốc", d.receipt ? <Link key="r" className="text-primary hover:underline" href={`/payments/${d.receipt.id}`}>{d.receipt.code}</Link> : "Chưa rõ"],
                      ["Giao dịch nguồn", d.receipt ? `${d.receipt.external_id} · ${d.receipt.provider} · ${dmy(d.receipt.txn_date)}` : ""],
                      ["Số khách đã trả", d.receipt ? <Money key="a" value={d.receipt.amount} /> : ""],
                      ...(d.receipt && d.receipt.gateway_fee !== "0" ? [["Phí cổng (không trừ vào số khách trả)", <Money key="f" value={d.receipt.gateway_fee} />]] : []),
                      ["Đã hoàn thành công", d.balance ? <Money key="b" value={d.balance.refunded} /> : ""],
                      ["Đang giữ chỗ (gồm hồ sơ này)", d.balance ? <Money key="c" value={d.balance.refund_in_flight} /> : ""],
                      ["Số còn hoàn được", d.balance ? <Money key="e" value={d.balance.refundable} strong /> : ""],
                      ...(d.pair ? [["Đã phân bổ vào đơn (trừ giữ chỗ)", <Money key="p" value={d.pair.available} />]] : []),
                      ["Đơn", d.order ? <Link key="o" className="text-primary hover:underline" href={`/orders/${d.order.id}`}>{d.order.code} · {d.order.customer}</Link> : "Phần chưa phân bổ"]
                    ].map(([l, v], i) => <div key={i} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] gap-3 py-2.5"><dt className="text-muted">{l}</dt><dd className="min-w-0 break-words text-right font-semibold text-navy">{v}</dd></div>)}
                  </dl>
                </Card>
                <Card title="Lý do và người thụ hưởng">
                  <dl className="divide-y divide-border text-[15px]">
                    {[
                      ["Lý do", d.reason],
                      ["Tài khoản nhận (bản che)", d.beneficiary_masked],
                      ["Xác minh", d.beneficiary_verified ? "Đã xác minh" : "Chưa xác minh độc lập: chưa thực hiện được"],
                      ["Giảm nghĩa vụ", d.reduce_obligation ? (d.adjustment_id ? "Có điều chỉnh đơn liên kết" : "Đề nghị; cần điều chỉnh đơn có duyệt riêng") : "Không"]
                    ].map(([l, v], i) => <div key={i} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] gap-3 py-2.5"><dt className="text-muted">{l}</dt><dd className="min-w-0 break-words text-right font-semibold text-navy">{v}</dd></div>)}
                  </dl>
                  {d.reduce_obligation && !d.adjustment_id && d.order ? <p className="mt-3 text-sm"><Link className="font-semibold text-primary hover:underline" href={`/orders/${d.order.id}/changes`}>Lập điều chỉnh giảm nghĩa vụ cho {d.order.code}</Link></p> : null}
                </Card>
                {d.obligation_explain ? <ObligationExplain e={d.obligation_explain} orderCode={d.order?.code ?? null} /> : null}
                <Card title="Nhật ký hồ sơ">
                  <AuditTimeline items={d.timeline.map((t) => ({ at: t.at, title: t.summary, actor: t.actor, detail: t.reason ?? undefined, tone: t.outcome === "denied" ? "danger" : undefined }))} />
                </Card>
              </div>
            </div>
            <aside className={more ? "space-y-5" : "hidden space-y-5 md:block"}>
              <Card title="Tách người">
                <dl className="space-y-2 text-[15px]">
                  <div className="flex justify-between gap-2"><dt className="text-muted">Người đề nghị</dt><dd className="font-semibold text-navy">{d.requested_by?.display_name ?? "?"}</dd></div>
                  <div className="flex justify-between gap-2"><dt className="text-muted">Người duyệt</dt><dd className="font-semibold text-navy">{d.approved_by?.display_name ?? (d.approval?.state === "pending" ? "Chờ duyệt" : "Chưa có")}</dd></div>
                  <div className="flex justify-between gap-2"><dt className="text-muted">Người thực hiện</dt><dd className="font-semibold text-navy">{d.executed_by?.display_name ?? "Chưa thực hiện"}</dd></div>
                </dl>
                <p className="mt-2 text-xs text-muted">Ba người khác nhau; người duyệt không tự chuyển tiền.</p>
              </Card>
              <Card title="Nhà cung cấp">
                <dl className="space-y-2 text-[15px]">
                  <div className="flex justify-between gap-2"><dt className="text-muted">Kênh</dt><dd className="font-semibold text-navy">{d.provider_kind === "gateway" ? "Cổng thu (mô phỏng)" : "Ngân hàng (mô phỏng)"}</dd></div>
                  <div className="flex justify-between gap-2"><dt className="text-muted">Mã yêu cầu</dt><dd className="break-all font-mono text-xs text-navy">{d.provider_request_key}</dd></div>
                  <div className="flex justify-between gap-2"><dt className="text-muted">Mã hoàn</dt><dd className="font-semibold text-navy">{d.external_refund_id ?? "Chưa có"}</dd></div>
                  <div className="flex justify-between gap-2"><dt className="text-muted">Kiểm tra cuối</dt><dd className="text-navy">{d.last_checked_at ? <TimeText iso={d.last_checked_at} /> : "Chưa có"}</dd></div>
                </dl>
                {d.connector_calls.length ? (
                  <ul className="mt-3 space-y-1 border-t border-border pt-3 text-sm">
                    {d.connector_calls.map((c, i) => <li key={i}><TimeText iso={c.at} /> · {c.operation} · <strong>{OUTCOME[c.outcome] ?? c.outcome}</strong>{c.external_id ? ` · ${c.external_id}` : ""}</li>)}
                  </ul>
                ) : <p className="mt-3 text-sm text-muted">Chưa gửi lệnh tới nhà cung cấp.</p>}
                <p className="mt-2 text-xs text-muted">Chưa kết nối thật · đang dùng mô phỏng. Không chuyển tiền thật.</p>
              </Card>
              {d.ledger_entries.length ? (
                <Card title="Bút toán hoàn">
                  <ul className="space-y-1 text-[15px]">{d.ledger_entries.map((e) => <li key={e.id} className="flex justify-between gap-2"><span>{e.code} · {dmy(e.effective_date)}</span><Money value={`-${e.amount}`} /></li>)}</ul>
                </Card>
              ) : null}
              {d.other_refunds.length ? (
                <Card title="Hồ sơ hoàn khác cùng khoản thu">
                  <ul className="space-y-1 text-[15px]">{d.other_refunds.map((o) => <li key={o.id}><Link className="text-primary hover:underline" href={`/refunds/${o.id}`}>{o.code}</Link> · {money(o.amount)} · {o.status_label}</li>)}</ul>
                </Card>
              ) : null}
            </aside>
            <RiskConfirm
              open={mode === "execute"}
              onClose={() => setMode(null)}
              title={d.actions.execute.retry ? `Thực hiện lại ${d.code} (cùng mã yêu cầu)` : `Thực hiện hoàn ${d.code}`}
              items={[...reviewItems, { label: "Mã yêu cầu", value: d.provider_request_key }, { label: "Người duyệt", value: d.approved_by?.display_name ?? "?" }]}
              confirmLabel="Gửi lệnh hoàn (mô phỏng)"
              loading={pending}
              note={<NoteBox tone="warning">Nếu hết thời gian chờ, hồ sơ ở trạng thái Chưa rõ kết quả: tra soát trước, không tạo mã hoàn mới. Lệnh không tự gửi lại khi mất mạng.</NoteBox>}
              onConfirm={execute}
            />
            <RiskConfirm open={mode === "cancel"} onClose={() => setMode(null)} title={`Huỷ ${d.code}`} tone="danger" requireReason loading={pending} confirmLabel="Huỷ hồ sơ" items={[{ label: "Số tiền giữ chỗ được giải phóng", value: money(d.reserved_now) }]} onConfirm={(reason) => run(`/refund-requests/${d.id}/cancel`, { reason, expected_version: d.version }, () => toast.push({ tone: "success", title: `Đã huỷ ${d.code}` }))} />
            <Modal open={verify} onClose={() => setVerify(false)} title="Xác minh độc lập người thụ hưởng" size="md" footer={<div className="flex justify-end gap-2"><Button onClick={() => setVerify(false)}>Huỷ</Button><Button variant="primary" loading={pending} disabledReason={vm.method.trim().length < 5 || vm.ref.trim().length < 3 ? "Nhập cách xác minh và tham chiếu bằng chứng" : null} onClick={() => run(`/refund-requests/${d.id}/verify-beneficiary`, { method: vm.method.trim(), evidence_ref: vm.ref.trim() }, () => toast.push({ tone: "success", title: "Đã ghi xác minh người thụ hưởng" }))}>Ghi xác minh</Button></div>}>
              <p className="mb-3 text-[15px] text-navy">{d.beneficiary_masked}</p>
              <Field label="Cách xác minh" htmlFor="vb-m" hint="Ví dụ: gọi lại số đã đăng ký của khách, đối chiếu chứng từ"><Input id="vb-m" value={vm.method} onChange={(e) => setVm({ ...vm, method: e.target.value })} /></Field>
              <Field label="Tham chiếu bằng chứng" htmlFor="vb-r" className="mt-3"><Input id="vb-r" value={vm.ref} onChange={(e) => setVm({ ...vm, ref: e.target.value })} /></Field>
            </Modal>
          </div>
        )}
      </ApiState>
      <div className="mt-4"><MetaBar meta={state.meta} onRefresh={state.reload} /></div>
      {step.dialog}
    </>
  );
}
