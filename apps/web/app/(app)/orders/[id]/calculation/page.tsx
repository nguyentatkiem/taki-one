"use client";
/**
 * M18 · Chi tiết tính hoa hồng: 4 thẻ số (cơ sở thu, hoàn xác nhận, tỷ lệ đã ghim, hoa hồng ròng), "Từng bước tính" (E, C, R, B, Target, Delta)
 * và "Nguồn và bút toán" (snapshot dòng, RCPT, REF, bút toán). Lịch sử lũy kế từng sự kiện cho thấy thu nhiều đợt không tính trùng.
 */
import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ListTree } from "lucide-react";
import { Button, Notice, Select } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { Money, MoneyShort, NoteBox, SimpleTable, StatTile, TimeText } from "@/components/common";
import { DotList, EntryAmount, EntryType, G4Card, KVRows, rateLabel, type Calc } from "@/components/g4-ui";
import { qs, useApi, useUrlState } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";

const KIND: Record<string, string> = { receipt: "Thu", refund: "Hoàn", adjustment: "Điều chỉnh" };

export default function CalculationPage() {
  const { id } = useParams<{ id: string }>();
  const [f, setF] = useUrlState({ line: "" });
  const state = useApi<Calc>(`/orders/${encodeURIComponent(id)}/calculation${qs({ line: f.line })}`);
  const [focus, setFocus] = React.useState(false);
  useRealtime(["commission.updated", "attribution.updated"], () => state.reload());
  const showEntries = () => {
    setFocus(true);
    document.getElementById("but-toan")?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  return (
    <div>
      <PageHeader
        code="M18"
        title="Chi tiết tính hoa hồng"
        subtitle="Dòng hàng · Theo phạm vi được cấp"
        breadcrumb={[{ href: "/orders", label: "Đơn và hoa hồng" }, { href: `/orders/${id}/calculation`, label: id }]}
        actions={<Button variant="primary" size="lg" icon={<ListTree className="h-4 w-4" />} onClick={showEntries} disabledReason={state.data ? null : "Đang tải dữ liệu"} className="w-full md:w-60">Xem bút toán</Button>}
      />
      <ApiState state={state}>
        {(c) => {
          const rate = rateLabel(c.rate_bps);
          const prev = c.last_change?.previous_target ?? null;
          const deltaValue = c.last_change ? c.last_change.delta : c.outstanding_delta_minor;
          const lastEntries = c.entries.filter((e) => c.last_change?.entry_codes.includes(e.code));
          return (
            <div className="space-y-5">
              {(c.order_lines?.length ?? 0) > 1 ? (
                <div className="max-w-sm">
                  <Select aria-label="Chọn dòng hàng" value={f.line || c.line_id} onChange={(e) => setF({ line: e.target.value })} className="h-11">
                    {c.order_lines!.map((l) => <option key={l.id} value={l.id}>{l.id} · {l.product_name}</option>)}
                  </Select>
                </div>
              ) : null}
              {c.blocking ? (
                <Notice tone="warning" title={`Chưa ghi hoa hồng: ${c.state.label}`}>{c.blocking.label}. Đơn chưa thu hoặc chưa đủ bằng chứng không thành hoa hồng đã duyệt.</Notice>
              ) : null}
              {c.exceeds_basis ? <Notice tone="danger" title="Hoàn vượt cơ sở đã thu">Cần xác minh nguồn với App 05; hệ thống không âm thầm bỏ qua khoản hoàn.</Notice> : null}

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
                <StatTile label={`${c.order_id} · Cơ sở thu`} value={<MoneyShort minor={c.collected_capped_minor} />} hint={c.collected_minor === "0" ? "Chưa có tiền thu được phân bổ" : "Đã phân bổ cho dòng đủ điều kiện"} />
                <StatTile label="Hoàn xác nhận" value={<MoneyShort minor={c.refunded_minor} />} hint={c.refunds.length ? `Tham chiếu ${c.refunds.map((r) => r.refund_ref).join(", ")}` : "Chưa có hoàn"} />
                <StatTile label="Tỷ lệ đã ghim" value={rate} hint={c.policy ? `${c.policy.code} v${c.policy.version}${c.policy.demo_only ? " · Mẫu" : ""}` : "Chưa ghim policy"} />
                <StatTile label="Hoa hồng ròng" value={<Money minor={c.target_minor} />} hint={c.refunds.length ? "Target sau hoàn" : "Target lũy kế"} />
              </div>

              <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
                <G4Card title="Từng bước tính" className="lg:col-span-2" actions={<span className="text-sm text-muted">{c.partner ? `${c.partner.code} · ${c.partner.name}` : "Chưa có người hưởng"}</span>}>
                  <KVRows
                    rows={[
                      { label: "E · Giá trị đủ điều kiện", value: <Money minor={c.eligible_minor} /> },
                      { label: "C · Tiền thu đủ điều kiện", value: <Money minor={c.collected_minor} />, hint: c.collected_minor !== c.collected_capped_minor ? `Giới hạn bởi E: tính ${c.collected_capped_minor.replace(/\B(?=(\d{3})+(?!\d))/g, ".")} đ` : undefined },
                      { label: "R · Hoàn đủ điều kiện", value: <Money minor={c.refunded_minor} /> },
                      { label: "B = max(0, min(E,C) − R)", value: <Money minor={c.basis_minor} /> },
                      { label: `Target = B × ${rate}`, value: <Money minor={c.target_minor} /> },
                      { label: `Delta = Target − ${prev !== null ? prev.replace(/\B(?=(\d{3})+(?!\d))/g, ".") : "đã ghi"}`, value: <Money minor={deltaValue} /> }
                    ]}
                  />
                  <div className="mt-4 flex flex-wrap items-center gap-2 text-sm">
                    <span className="text-muted">Đã ghi vào sổ:</span>
                    <span className="font-semibold text-navy"><Money minor={c.recorded_minor} /></span>
                    <span className="text-muted">· Trạng thái:</span>
                    <span className="font-semibold text-navy">{c.state.label}</span>
                    {c.outstanding_delta_minor && c.outstanding_delta_minor !== "0" ? <span className="text-warning">· Còn chênh lệch <Money minor={c.outstanding_delta_minor} /> chưa ghi</span> : null}
                  </div>
                  <p className="mt-2 text-sm text-muted">Maturity: {c.maturity.reason}{c.maturity.note ? ` (${c.maturity.note})` : ""}.</p>
                </G4Card>
                <G4Card title="Nguồn và bút toán">
                  <DotList
                    items={[
                      ...c.sources.map((s) => ({ key: s.code, title: s.code, sub: s.label, href: s.kind === "refund" ? `/refunds/${s.code}` : s.kind === "snapshot" ? `/attribution/${c.order_id}` : null })),
                      ...lastEntries.map((e) => ({ key: e.code, title: e.code, sub: <>{e.type === "Reverse" ? "Đảo" : e.type === "Recover" ? "Phải thu hồi" : "Ghi nhận"} <Money minor={e.amount_minor} /></>, href: `/ledger?order=${c.order_id}` }))
                    ]}
                  />
                </G4Card>
              </div>

              <G4Card title="Lịch sử tính lũy kế" subtitle="Mỗi sự kiện chỉ ghi chênh lệch giữa target mới và số đã ghi; thu nhiều đợt không làm tròn có lợi.">
                {c.steps.length ? (
                  <SimpleTable
                    caption="Từng sự kiện nguồn và chênh lệch"
                    head={["Sự kiện", "Thu lũy kế", "Hoàn lũy kế", "Target", "Chênh lệch", "Bút toán"]}
                    rows={c.steps.map((s) => [
                      <span key="k">{KIND[s.kind]} {s.ref}{s.source_version ? <span className="block text-xs font-normal text-muted">Phiên bản nguồn {s.source_version}{s.at ? <> · <TimeText iso={s.at} /></> : null}</span> : null}</span>,
                      <Money key="c" minor={s.collected_after} />,
                      <Money key="r" minor={s.refunded_after} />,
                      s.exceeds_basis ? <span key="t" className="text-danger">Hoàn vượt cơ sở</span> : <Money key="t" minor={s.target_after} />,
                      <Money key="d" minor={s.posted ? s.posted_delta : s.formula_delta} signed />,
                      s.posted ? <span key="e">{s.entries.map((e) => e.code).join(", ")}</span> : <span key="e" className="text-muted">Chưa ghi{c.blocking ? `: ${c.blocking.label}` : ""}</span>
                    ])}
                  />
                ) : (
                  <p className="text-sm text-muted">Chưa có tiền thu hoặc hoàn được phân bổ cho dòng này.</p>
                )}
              </G4Card>

              <G4Card id="but-toan" title="Bút toán của dòng" subtitle="Bất biến; số dư là projection dựng lại từ bút toán" className={focus ? "ring-2 ring-primary" : undefined} actions={<Link href={`/ledger?order=${c.order_id}`} className="text-sm font-semibold text-primary hover:underline">Mở trong sổ hoa hồng</Link>}>
                {c.entries.length ? (
                  <SimpleTable
                    caption="Bút toán của dòng"
                    head={["Bút toán", "Loại", "Số tiền", "Nguồn", "Kỳ", "Thời điểm"]}
                    rows={c.entries.map((e) => [e.code, <EntryType key="t" e={e} />, <EntryAmount key="a" e={e} />, e.source_ref ?? "Hệ thống", `${e.period_code}${e.period_of_origin ? ` (kỳ gốc ${e.period_of_origin})` : ""}`, <TimeText key="o" iso={e.occurred_at} />])}
                  />
                ) : (
                  <p className="text-sm text-muted">Chưa có bút toán cho dòng này.</p>
                )}
                <div className="mt-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-5">
                  {(["holding", "available", "reserved", "paid", "recoverable"] as const).map((k) => (
                    <div key={k} className="rounded-lg bg-subtle px-3 py-2">
                      <p className="text-muted">{{ holding: "Đang giữ", available: "Khả dụng", reserved: "Đã giữ cho lệnh chi", paid: "Đã chi", recoverable: "Phải thu hồi" }[k]}</p>
                      <p className="font-bold text-navy"><Money minor={c.balances[k]} /></p>
                    </div>
                  ))}
                </div>
              </G4Card>

              {c.exceptions.length || c.recoverables.length ? (
                <G4Card title="Ngoại lệ và khoản phải thu hồi">
                  <ul className="space-y-2 text-sm">
                    {c.exceptions.map((x) => <li key={x.code} className="rounded-lg border border-border px-3 py-2"><span className="font-semibold text-navy">{x.code}</span> · {x.state === "open" ? "Đang mở" : "Đã xử lý"} · {x.note}</li>)}
                    {c.recoverables.map((r) => <li key={r.code} className="rounded-lg border border-warning/40 bg-warning-soft px-3 py-2 text-warning"><span className="font-semibold">{r.code}</span> · <Money minor={r.amount_minor} /> từ {r.refund_ref ?? "hoàn"} · chờ quyết định thu hồi hoặc bù trừ, không tự rút tiền</li>)}
                  </ul>
                </G4Card>
              ) : null}

              <NoteBox>Công thức: B = max(0, min(E, C) − R); Target = làm tròn nửa lên của B × tỷ lệ đã ghim tại thời điểm xác nhận đơn. Tỷ lệ trong policy mẫu là ví dụ thiết kế, chưa phải chính sách đã phê duyệt.</NoteBox>
              <MetaBar meta={state.meta} onRefresh={state.reload} />
            </div>
          );
        }}
      </ApiState>
    </div>
  );
}
