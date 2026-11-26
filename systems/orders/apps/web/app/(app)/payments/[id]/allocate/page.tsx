"use client";
/**
 * M20 Phân bổ tiền vào đơn (G3). Khoản thu + số dư khả dụng, đơn đích (cùng khách nếu đã xác định, pháp nhân, tiền tệ) + còn phải thu,
 * số tiền đề xuất, còn lại sau đề xuất; khối "Kiểm tra số dư". Lưu: máy chủ khoá khoản thu và kiểm tra lại số dư (AC21);
 * người sau nhận số dư mới. Ghi ngay (quyền ghi phân bổ) hoặc gửi trưởng tài chính duyệt (giữ chỗ số dư).
 */
import * as React from "react";
import { useParams, useRouter } from "next/navigation";
import { Save } from "lucide-react";
import { Button, Card, Field, Select, SegmentedControl, Textarea, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { NoteBox, RiskConfirm, SimpleTable } from "@/components/common";
import { ActionErrorBox, MoneyField, OfflineBanner, dsafe, dsub, useMoneyAction, useMoneyOnline } from "@/components/g3-money";
import type { ReceiptDetail, Target } from "@/components/g3-receipts";
import { api, useApi, useUrlState } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";
import { dmy, money } from "@/lib/format";

export default function AllocatePage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const toast = useToast();
  const { can } = useSession();
  const [u] = useUrlState({ order: "" });
  const receipt = useApi<ReceiptDetail>(`/payments/${id}`);
  const targets = useApi<{ receipt: { customer_known: boolean }; orders: Target[]; rule: string }>(`/payments/${id}/allocation-targets`);
  const { online, offlineReason } = useMoneyOnline(() => { receipt.reload(); targets.reload(); });
  const canPost = can("allocation.post");
  const [orderId, setOrderId] = React.useState("");
  const [inst, setInst] = React.useState("");
  const [amount, setAmount] = React.useState("");
  const [reason, setReason] = React.useState("");
  const [mode, setMode] = React.useState<"post" | "propose">(canPost ? "post" : "propose");
  const [confirm, setConfirm] = React.useState(false);
  React.useEffect(() => setMode(canPost ? "post" : "propose"), [canPost]);
  useRealtime(["allocation.updated", "receipt.updated", "resync"], () => { receipt.reload(); targets.reload(); });
  const list = targets.data?.orders ?? [];
  React.useEffect(() => {
    if (u.order && !orderId && list.some((o) => o.id === u.order)) setOrderId(u.order);
  }, [u.order, list, orderId]);
  const target = list.find((o) => o.id === orderId) ?? null;
  const d = receipt.data;
  const available = d?.balance?.available ?? "0";
  React.useEffect(() => {
    if (!target || !d) return;
    const a = dsafe(available);
    const r = dsafe(target.room);
    setAmount((a.lt(r) ? a : r).toFixed(0));
    setInst("");
  }, [orderId]); // eslint-disable-line react-hooks/exhaustive-deps
  const cy = d?.currency ?? "VND";
  const after = dsub(available, amount || "0");
  const act = useMoneyAction(async (key) => api.post<{ allocation: { code: string; status: string }; approval: { code: string } | null; receipt: { available_after: string } }>("/allocations", { receipt_id: id, order_id: orderId, installment_id: inst || null, amount, reason: reason.trim(), mode }, key));
  const blocked = !d ? "Đang tải" : d.status !== "confirmed" ? "Khoản thu chưa xác nhận: số khả dụng bằng 0" : dsafe(available).lte(0) ? "Không còn số dư khả dụng" : !target ? "Chọn đơn nhận phân bổ" : !amount || dsafe(amount).lte(0) ? "Nhập số tiền đề xuất" : dsafe(amount).gt(dsafe(available)) ? `Vượt số dư khả dụng ${money(available, cy)}` : dsafe(amount).gt(dsafe(target.room)) ? `Vượt phần còn phải thu của đơn ${money(target.room, cy)}; phần thừa giữ chưa phân bổ` : reason.trim().length < 5 ? "Cần ghi lý do tối thiểu 5 ký tự" : offlineReason;
  const submit = async () => {
    const r = await act.run();
    setConfirm(false);
    if (r.ok) {
      const x = r.data.data;
      toast.push({ tone: "success", title: x.allocation.status === "posted" ? `Đã ghi phân bổ ${x.allocation.code}` : `Đã lưu đề xuất ${x.allocation.code}, chờ ${x.approval?.code}`, detail: `Số dư khả dụng còn ${money(x.receipt.available_after, cy)}` });
      router.push(`/payments/${id}`);
    } else if (r.error.code === "INSUFFICIENT_AVAILABLE") {
      receipt.reload();
      targets.reload();
    }
  };
  return (
    <>
      <PageHeader
        code="M20"
        title="Phân bổ tiền vào đơn"
        subtitle="Khoản thu · Phạm vi được cấp quyền"
        breadcrumb={d ? [{ href: "/payments", label: "Thu tiền" }, { href: `/payments/${d.id}`, label: d.code }, { href: `/payments/${d.id}/allocate`, label: "Phân bổ" }] : undefined}
        actions={<Button variant="primary" size="lg" className="w-full md:w-auto" icon={<Save className="h-5 w-5" />} disabledReason={!can("allocation.post") && !can("allocation.propose") ? "Cần quyền phân bổ" : blocked} onClick={() => setConfirm(true)}>Lưu đề xuất phân bổ</Button>}
      />
      <OfflineBanner online={online} />
      <ApiState state={receipt}>
        {(d) => (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_400px]">
            <div className="min-w-0 space-y-4">
              <MetaBar meta={receipt.meta} onRefresh={() => { receipt.reload(); targets.reload(); }} />
              <Card title={`Khoản thu ${d.code} · ${d.ledger.some((e) => e.entry_type === "allocate" && e.status === "posted" && !e.reversed) ? "Đã phân bổ một phần" : "Chưa phân bổ"}`} subtitle={`${d.source_label} · ${dmy(d.txn_date)} · ${d.customer_name ?? "Chưa rõ khách"}`}>
                <SimpleTable
                  caption="Kiểm tra trước khi phân bổ"
                  head={["Nội dung", "Số tiền", "Trạng thái"]}
                  rows={[
                    [`Khoản thu ${d.code}`, money(available, cy), "Khả dụng"],
                    [target ? `Đơn ${target.code}` : "Đơn nhận phân bổ", target ? money(target.room, cy) : "Chưa chọn", target ? (target.proposed !== "0" ? `Còn phải thu (đã trừ đề xuất ${money(target.proposed, cy)})` : "Còn phải thu") : "Chọn đơn đã xác minh khách"],
                    ["Đề xuất phân bổ", amount ? money(amount, cy) : "Chưa nhập", "Chưa ghi"],
                    ["Còn lại sau đề xuất", money(dsafe(after).lt(0) ? "0" : after, cy), mode === "post" ? "Sau khi ghi (giữ chưa phân bổ)" : "Chờ duyệt"]
                  ]}
                />
                <div className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-2">
                  <Field label="Đơn nhận phân bổ" htmlFor="al-order" required hint={targets.data?.receipt.customer_known ? "Chỉ đơn của khách đã xác định" : "Khách chưa xác định: chỉ chọn sau khi xác minh"}>
                    <Select id="al-order" value={orderId} onChange={(e) => setOrderId(e.target.value)}>
                      <option value="">Chọn đơn</option>
                      {list.map((o) => <option key={o.id} value={o.id}>{o.code} · {o.customer_name}</option>)}
                    </Select>
                  </Field>
                  <Field label="Số tiền đề xuất" htmlFor="al-amount" required hint={target ? `Tối đa ${money(dsafe(available).lt(dsafe(target.room)) ? available : target.room, cy)}` : undefined}>
                    <MoneyField id="al-amount" value={amount} onChange={setAmount} invalid={Boolean(amount) && (dsafe(amount).gt(dsafe(available)) || (target ? dsafe(amount).gt(dsafe(target.room)) : false))} />
                  </Field>
                  {target && target.installments.length ? (
                    <Field label="Đợt (gợi ý truy vết)" htmlFor="al-inst" hint="Số đã thu theo đợt vẫn tính theo thứ tự hạn">
                      <Select id="al-inst" value={inst} onChange={(e) => setInst(e.target.value)}>
                        <option value="">Tự gợi ý theo thứ tự hạn</option>
                        {target.installments.map((i) => <option key={i.id} value={i.id}>{i.label ?? `Đợt ${i.seq}`} · còn {money(i.remaining, cy)}{i.due_date ? ` · hạn ${dmy(i.due_date)}` : " · chưa xác định hạn"}</option>)}
                      </Select>
                    </Field>
                  ) : null}
                  <div>
                    <p className="mb-1.5 text-sm font-semibold text-navy">Cách lưu</p>
                    <SegmentedControl label="Cách lưu phân bổ" value={mode} onChange={(v) => setMode(v)} options={canPost ? [{ key: "post", label: "Ghi phân bổ ngay" }, { key: "propose", label: "Gửi duyệt" }] : [{ key: "propose", label: "Gửi trưởng tài chính duyệt" }]} />
                  </div>
                  <Field label="Lý do / căn cứ xác minh khách" htmlFor="al-reason" required className="md:col-span-2">
                    <Textarea id="al-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ví dụ: Khách xác nhận bằng email ngày 23/11 khoản 5 triệu thuộc đơn này" />
                  </Field>
                </div>
                <div className="mt-4"><ActionErrorBox error={act.error} currency={cy} onReload={() => { receipt.reload(); targets.reload(); }} /></div>
              </Card>
            </div>
            <div className="min-w-0 space-y-4">
              <Card title="Kiểm tra số dư">
                <p className="text-[34px] font-extrabold leading-none text-primary tabular-nums">{money(available, cy)}</p>
                <p className="mt-2 text-[15px] text-muted">Số dư hiện tại khả dụng</p>
                {d.balance && d.balance.proposed !== "0" ? <p className="mt-1 text-sm text-muted">Đang giữ chỗ cho đề xuất chờ duyệt: {money(d.balance.proposed, cy)}</p> : null}
                <div className="mt-5 space-y-4">
                  <NoteBox tone="warning">Đề xuất chưa được ghi. Sau khi xác nhận, hệ thống kiểm tra lại số dư và khóa giao dịch.</NoteBox>
                  <NoteBox>{targets.data?.rule ?? "Chỉ phân bổ đúng khách hàng, pháp nhân và tiền tệ. Không gán chỉ vì tên gần giống."}</NoteBox>
                </div>
              </Card>
              {d.suggestions.length ? (
                <Card title="Gợi ý theo tham chiếu đã kiểm soát">
                  <ul className="space-y-2 text-sm">
                    {d.suggestions.map((s) => (
                      <li key={s.order_id} className="flex flex-wrap items-center justify-between gap-2">
                        <span><strong className="text-navy">{s.order_code}</strong> · {s.reason}</span>
                        {list.some((o) => o.id === s.order_id) ? <Button size="sm" onClick={() => setOrderId(s.order_id)}>Chọn</Button> : <span className="text-xs text-muted">Không còn phải thu</span>}
                      </li>
                    ))}
                  </ul>
                </Card>
              ) : null}
            </div>
            <RiskConfirm
              open={confirm}
              onClose={() => setConfirm(false)}
              title={mode === "post" ? "Ghi phân bổ" : "Lưu đề xuất phân bổ"}
              confirmLabel={mode === "post" ? "Ghi phân bổ" : "Lưu đề xuất"}
              loading={act.pending}
              items={[
                { label: "Khoản thu", value: `${d.code} · khả dụng ${money(available, cy)}` },
                { label: "Đơn đích", value: target ? `${target.code} · ${target.customer_name}` : "" },
                { label: "Số tiền", value: money(amount, cy) },
                { label: "Còn lại sau đề xuất", value: money(after, cy) },
                { label: "Cách lưu", value: mode === "post" ? "Ghi ngay (khoá khoản thu, kiểm tra lại số dư)" : "Đề xuất giữ chỗ, chờ trưởng tài chính duyệt" }
              ]}
              note={!online ? <p className="text-sm text-warning">Mất kết nối: không gửi lệnh.</p> : undefined}
              onConfirm={() => void submit()}
            />
          </div>
        )}
      </ApiState>
    </>
  );
}
