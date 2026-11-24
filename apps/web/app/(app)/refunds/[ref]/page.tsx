"use client";
/**
 * M20 · Hoàn huỷ và thu hồi: thẻ "REF-004 · Hoàn một phần O-004" (nguồn, trạng thái, tiền hoàn đủ điều kiện, hoa hồng gốc, bảng
 * Trước hoàn | Điều chỉnh | Sau hoàn, hộp cảnh báo vàng) và thẻ "Ảnh hưởng số dư" (đối tác, đã chi dòng này, Reverse, còn khả dụng dòng).
 */
import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Eye } from "lucide-react";
import { Button, Notice } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { Money, NoteBox, SimpleTable } from "@/components/common";
import { BlockTag, EntryType, G4Card, KVRows, bucketLabel, type RefundDetail } from "@/components/g4-ui";
import { useApi } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";

function ReadField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="mb-2 text-[15px] text-muted">{label}</p>
      <div className="flex min-h-11 items-center rounded-lg border border-border-strong bg-surface px-3 text-[15px] text-navy">{children}</div>
    </div>
  );
}

export default function RefundDetailPage() {
  const { ref } = useParams<{ ref: string }>();
  const state = useApi<RefundDetail>(`/refunds/${encodeURIComponent(ref)}`);
  const [focus, setFocus] = React.useState(false);
  useRealtime(["commission.updated"], () => state.reload());
  const show = () => {
    setFocus(true);
    document.getElementById("anh-huong")?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  return (
    <div>
      <PageHeader
        code="M20"
        title="Hoàn hủy và thu hồi"
        subtitle="Refund · Theo phạm vi được cấp"
        breadcrumb={[{ href: "/refunds", label: "Hoàn hủy" }, { href: `/refunds/${ref}`, label: ref }]}
        actions={<Button variant="primary" size="lg" icon={<Eye className="h-4 w-4" />} onClick={show} disabledReason={state.data && !state.data.pending ? null : "Khoản hoàn chưa áp dụng vào sổ"} className="w-full md:w-60">Xem ảnh hưởng</Button>}
      />
      <ApiState state={state}>
        {(d) => {
          if (d.pending) {
            return (
              <div className="space-y-4">
                <Notice tone="warning" title={`${d.refund_ref}: ${d.status.label}`}>Sự kiện hoàn {d.source.event_id} (phiên bản {d.source.version}) của {d.order_ids.join(", ")} tới trước sự kiện nguồn cần có. Hệ thống giữ lại để xử lý theo đúng thứ tự, không bỏ qua khoản hoàn.</Notice>
                <MetaBar meta={state.meta} onRefresh={state.reload} />
              </div>
            );
          }
          const partners = [...new Set(d.lines.map((l) => l.partner?.code ?? "Chưa có người hưởng"))].join(", ");
          const t = d.totals!;
          return (
            <div className="space-y-5">
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
                <G4Card title={`${d.refund_ref} · ${d.kind === "full" ? "Hoàn toàn bộ" : "Hoàn một phần"} ${d.order_ids.join(", ")}`} className="lg:col-span-2">
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <ReadField label="Nguồn">{d.source.label}</ReadField>
                    <ReadField label="Trạng thái">{d.status.label}</ReadField>
                    <ReadField label="Tiền hoàn đủ điều kiện"><Money minor={d.total_refund_minor} /></ReadField>
                    <ReadField label="Hoa hồng gốc"><Money minor={t.before_target_minor} /></ReadField>
                  </div>
                  <div className="mt-8">
                    <SimpleTable caption="Điều chỉnh hoa hồng do hoàn" head={["Trước hoàn", "Điều chỉnh", "Sau hoàn"]} rows={[[<Money key="b" minor={t.before_target_minor} />, <Money key="a" minor={t.adjustment_minor} />, <Money key="c" minor={t.after_target_minor} />]]} />
                  </div>
                  <div className="mt-8">
                    <NoteBox tone="warning">Hoàn sau khi đã chi sẽ tạo khoản cần thu hồi hoặc bù trừ theo chính sách. Không tự rút tiền đối tác.</NoteBox>
                  </div>
                </G4Card>
                <G4Card title="Ảnh hưởng số dư">
                  <KVRows
                    rows={[
                      { label: "Đối tác", value: partners },
                      { label: "Đã chi dòng này", value: <Money minor={t.paid_line_minor} /> },
                      { label: "Reverse", value: <Money minor={t.reverse_minor} /> },
                      ...(t.recover_minor !== "0" ? [{ label: "Phải thu hồi", value: <Money minor={t.recover_minor} /> }] : []),
                      ...(t.blocked_reserved_minor !== "0" ? [{ label: "Chạm khoản đang giữ cho lệnh chi", value: <Money minor={t.blocked_reserved_minor} /> }] : []),
                      { label: "Còn khả dụng dòng", value: <Money minor={t.available_line_minor} /> }
                    ]}
                  />
                  <div className="mt-8">
                    {d.lines.every((l) => l.source_matched) ? <BlockTag tone="success">Có nguồn đối chiếu</BlockTag> : d.status.key === "exception" ? <BlockTag tone="danger">Ngoại lệ cần xác minh</BlockTag> : <BlockTag tone="warning">Chưa phát sinh bút toán</BlockTag>}
                  </div>
                </G4Card>
              </div>

              <G4Card id="anh-huong" title="Ảnh hưởng theo dòng hàng" subtitle={`Sự kiện ${d.source.event_id} · phiên bản nguồn ${d.source.version}`} className={focus ? "ring-2 ring-primary" : undefined}>
                <div className="space-y-6">
                  {d.lines.map((l) => (
                    <div key={l.line_id} className="space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="font-bold text-navy">
                          <Link href={`/orders/${l.order_id}/calculation?line=${l.line_id}`} className="hover:text-primary">{l.line_id}</Link> · {l.partner ? `${l.partner.code} ${l.partner.name}` : "Chưa có người hưởng"}
                        </p>
                        <span className="text-sm text-muted">{l.status.label}</span>
                      </div>
                      <p className="text-sm text-muted">
                        E <Money minor={l.eligible_minor} /> · C <Money minor={l.collected_minor} /> · Hoàn lũy kế <Money minor={l.refunded_total_minor} /> · Hoàn lần này <Money minor={l.refund_minor} />
                      </p>
                      {l.entries.length ? (
                        <SimpleTable
                          caption={`Bút toán của ${l.line_id} do ${d.refund_ref}`}
                          head={["Bút toán", "Loại", "Số tiền", "Bucket", "Kỳ"]}
                          rows={l.entries.map((e) => [e.code, <EntryType key="t" e={e} />, <Money key="m" minor={e.amount_minor} />, [bucketLabel(e.from_bucket), bucketLabel(e.to_bucket)].filter(Boolean).join(" → "), `${e.period_code}${e.period_of_origin ? ` (kỳ gốc ${e.period_of_origin})` : ""}`])}
                        />
                      ) : null}
                      {l.recoverables.map((r) => (
                        <NoteBox key={r.code} tone="warning">{r.code}: phải thu hồi <Money minor={r.amount_minor} /> · chờ quyết định thu hồi hoặc bù trừ kỳ sau theo thoả thuận. Số đã chi lịch sử giữ nguyên <Money minor={l.paid_line_minor} />.</NoteBox>
                      ))}
                      {l.exceptions.map((x) => <NoteBox key={x.code} tone="warning">{x.code}: {x.note}</NoteBox>)}
                    </div>
                  ))}
                </div>
              </G4Card>
              <MetaBar meta={state.meta} onRefresh={state.reload} />
            </div>
          );
        }}
      </ApiState>
    </div>
  );
}
