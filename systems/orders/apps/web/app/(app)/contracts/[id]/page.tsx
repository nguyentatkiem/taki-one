"use client";
/**
 * Tổng quan hợp đồng: thông tin, phiên bản (hash, người chỉnh, phê duyệt gắn hash), yêu cầu ký, phụ lục, tài liệu, nhật ký.
 * Đặt hiệu lực là bước riêng sau khi ký đủ (pháp chế, có lý do): ký đủ KHÔNG tự bằng đang hiệu lực.
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CalendarCheck2, FileSignature, GitCompare, PenLine } from "lucide-react";
import { AuditTimeline, Button, Field, Input, KeyValue, Notice, StatusBadge, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { HashText, Money, NoteBox, PersonLabel, RiskConfirm, SimpleTable, TimeText } from "@/components/common";
import { ActionError, ContractNav, DocButton, LegalChips, Panel, useContractId, type ContractDetail } from "@/components/g2-shared";
import { api, useAction, useApi } from "@/lib/api";
import { dmy } from "@/lib/format";
import { useRealtime } from "@/lib/realtime";

export default function ContractOverviewPage() {
  const id = useContractId();
  const router = useRouter();
  const state = useApi<ContractDetail>(`/contracts/${encodeURIComponent(id)}`);
  useRealtime(["contract.updated", "signature.updated", "approval.updated", "resync"], () => state.reload());
  const toast = useToast();
  const [open, setOpen] = React.useState(false);
  const [date, setDate] = React.useState("");
  const eff = useAction(async (key: string, reason: string, c: ContractDetail) => api.post<ContractDetail>(`/contracts/${c.contract.id}/effective`, { effective_from: date, reason, expected_version: c.contract.version }, key));

  return (
    <ApiState state={state}>
      {(d) => {
        const c = d.contract;
        const cur = d.current;
        const renderDoc = d.documents.find((x) => x.object_id === cur?.id && x.kind === "contract_render") ?? null;
        const signedEnv = d.envelopes.find((e) => e.status === "completed" && e.contract_version_id === c.signed_version_id) ?? null;
        const signedDoc = signedEnv ? d.documents.find((x) => x.object_id === signedEnv.id && x.kind === "signed_file" && !x.quarantined) ?? null : null;
        return (
          <>
            <PageHeader
              code="M08"
              title={`${c.code} · ${d.customer?.display_name ?? ""}`}
              subtitle={c.title}
              breadcrumb={[{ href: "/contracts", label: "Hợp đồng" }, ...(d.parent ? [{ href: `/contracts/${d.parent.id}`, label: d.parent.code }] : []), { href: `/contracts/${c.id}`, label: c.code }]}
              badges={<LegalChips legal={c.legal_status} detail={c.legal_detail} effective={c.effective_status} effectiveFrom={c.effective_from} />}
              actions={
                <>
                  <Button icon={<PenLine className="h-4 w-4" />} onClick={() => router.push(`/contracts/${c.id}/editor`)}>Soạn và kiểm tra</Button>
                  <Button icon={<GitCompare className="h-4 w-4" />} onClick={() => router.push(`/contracts/${c.id}/compare`)}>So sánh</Button>
                  <Button variant="primary" icon={<FileSignature className="h-4 w-4" />} onClick={() => router.push(`/contracts/${c.id}/${d.envelopes.length ? "signing" : "signing/setup"}`)}>{d.envelopes.length ? "Theo dõi ký" : "Thiết lập ký"}</Button>
                </>
              }
            />
            <ContractNav id={c.id} />
            <MetaBar meta={state.meta} onRefresh={state.reload} />
            <div className="mt-4 grid grid-cols-1 gap-5 lg:grid-cols-[1fr_400px]">
              <div className="min-w-0 space-y-5">
                <Panel title="Thông tin hợp đồng">
                  <KeyValue
                    items={[
                      { label: "Loại", value: c.kind === "amendment" ? `Phụ lục của ${d.parent?.code ?? ""}` : "Hợp đồng" },
                      { label: "Khách hàng", value: d.customer ? `${d.customer.display_name} (${d.customer.code})` : "Chưa có" },
                      { label: "Đơn liên kết", value: <span className="flex flex-wrap justify-end gap-2">{d.orders.map((o) => <Link key={o.id} href={`/orders/${o.id}`} className="text-primary hover:underline">{o.code}</Link>)}</span> },
                      { label: "Mẫu", value: d.template ? `${d.template.name} v${d.template.version}` : "Không theo mẫu" },
                      { label: "Phiên bản hiện hành", value: cur ? `v${cur.version} · ${cur.status_label}` : "Chưa có" },
                      { label: "Giá trị", value: <Money value={cur?.content.total ?? null} /> },
                      { label: "Người phụ trách", value: <PersonLabel member={c.owner} size={24} /> },
                      { label: "Điều kiện hiệu lực", value: c.effective_rule?.text ?? "Chưa ghi" },
                      { label: "Ngày hiệu lực", value: c.effective_status === "effective" ? dmy(c.effective_from) : "Chưa hiệu lực" }
                    ]}
                  />
                </Panel>
                <Panel title="Các phiên bản" actions={<Link href={`/contracts/${c.id}/compare`} className="text-sm font-semibold text-primary">So sánh phiên bản</Link>}>
                  <SimpleTable
                    head={["Phiên bản", "Trạng thái", "Hash nội dung", "Người chỉnh · thời điểm", "Phê duyệt"]}
                    rows={d.versions.map((v) => [
                      `v${v.version}`,
                      <span key="s" className="flex flex-wrap items-center gap-1"><StatusBadge tone={v.status === "signed" ? "success" : v.status === "superseded" ? "neutral" : v.status === "draft" ? "neutral" : "pending"}>{v.status_label}</StatusBadge>{v.ai_draft ? <StatusBadge tone="ai">Có nội dung AI gợi ý</StatusBadge> : null}</span>,
                      <HashText key="h" hash={v.content_hash} label="" />,
                      <span key="w" className="text-xs">{v.created_by_member?.display_name ?? "Hệ thống"} · <TimeText iso={v.created_at} /></span>,
                      v.approval_code ? <Link key="a" href={`/approvals/${v.approval_id}`} className="text-primary hover:underline">{v.approval_code} · {v.approval_state === "approved" ? "đã duyệt" : v.approval_state === "pending" ? "chờ duyệt" : v.approval_state === "expired" ? "hết hiệu lực" : v.approval_state ?? ""}</Link> : <span className="text-muted">Chưa gửi</span>
                    ])}
                  />
                </Panel>
                <Panel title="Yêu cầu ký">
                  {d.envelopes.length ? (
                    <SimpleTable
                      head={["Yêu cầu", "Bản", "Phương thức", "Trạng thái", "Người ký"]}
                      rows={d.envelopes.map((e) => [
                        <Link key="l" href={`/contracts/${c.id}/signing`} className="text-primary hover:underline">{e.external_id ?? e.id}</Link>,
                        `v${e.version_number ?? ""}`,
                        e.method_label,
                        <StatusBadge key="s" tone={e.status_tone}>{e.status_label}</StatusBadge>,
                        <span key="n" className="text-xs">{e.signers.map((s) => `${s.name} (${s.status_label})`).join(" · ")}</span>
                      ])}
                    />
                  ) : (
                    <p className="text-sm text-muted">Chưa có yêu cầu ký. Chỉ bản đã duyệt mới được gửi ký.</p>
                  )}
                </Panel>
                {c.kind === "contract" ? (
                  <Panel title="Phụ lục" actions={<Link href={`/contracts/${c.id}/obligations`} className="text-sm font-semibold text-primary">Phụ lục và nghĩa vụ</Link>}>
                    {d.amendments.length ? (
                      <ul className="divide-y divide-border">
                        {d.amendments.map((a) => (
                          <li key={a.id} className="flex flex-wrap items-center gap-2 py-2.5">
                            <Link href={`/contracts/${a.id}`} className="font-semibold text-primary">{a.code}</Link>
                            <span className="min-w-0 flex-1 truncate text-sm text-navy">{a.title}</span>
                            <Money value={a.total} short />
                            <LegalChips legal={a.legal_status} effective={a.effective_status} compact />
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="text-sm text-muted">Chưa có phụ lục.</p>
                    )}
                  </Panel>
                ) : (
                  <Panel title="Điều chỉnh liên kết">
                    <NoteBox tone="warning">Chữ ký phụ lục không tự suy ra đã cập nhật số tiền của đơn. Số tiền chỉ đổi khi điều chỉnh đơn được duyệt.</NoteBox>
                    <ul className="mt-3 space-y-1 text-sm">
                      {d.adjustments.length ? d.adjustments.map((a) => <li key={a.id}>{a.code} · <Money value={a.delta} /> · {a.status === "approved" ? "đã duyệt" : a.status === "pending_approval" ? "chờ duyệt" : a.status}</li>) : <li className="text-muted">Chưa liên kết điều chỉnh đơn</li>}
                    </ul>
                  </Panel>
                )}
              </div>
              <div className="min-w-0 space-y-5">
                <Panel title="Hiệu lực">
                  <p className="text-sm text-text">Ký đủ <strong>không</strong> tự đồng nghĩa đang hiệu lực. Điều kiện: {c.effective_rule?.text ?? "chưa ghi"}.</p>
                  <div className="mt-3"><LegalChips legal={c.legal_status} detail={c.legal_detail} effective={c.effective_status} effectiveFrom={c.effective_from} /></div>
                  {c.effective_status === "effective" ? <p className="mt-2 text-xs text-muted">Đặt bởi {c.effective_set_by_member?.display_name ?? "chưa rõ"} · <TimeText iso={c.effective_set_at} /></p> : null}
                  <div className="mt-4">
                    <Button variant="primary" className="w-full" icon={<CalendarCheck2 className="h-4 w-4" />} disabledReason={d.can.set_effective ? null : d.can.set_effective_reason} onClick={() => { setDate(""); setOpen(true); }}>Đặt hiệu lực</Button>
                  </div>
                  <ActionError error={eff.error} onReload={state.reload} />
                </Panel>
                <Panel title="Tài liệu">
                  <ul className="space-y-3 text-sm">
                    <li className="flex flex-wrap items-center justify-between gap-2"><span>Bản kết xuất v{cur?.version}</span><DocButton doc={renderDoc} label="Mở" /></li>
                    <li className="flex flex-wrap items-center justify-between gap-2"><span>Bản đã ký</span><DocButton doc={signedDoc} label="Mở" /></li>
                    {d.documents.filter((x) => x.quarantined).map((x) => <li key={x.id}><Notice tone="danger" title="Tệp ký bị cách ly">{x.file_name} · hash không khớp bản đã duyệt</Notice></li>)}
                  </ul>
                  <p className="mt-3 text-xs text-muted">Bản kết xuất mô phỏng, không có giá trị pháp lý. Link tải hiệu lực 5 phút, quyền kiểm tra lại mỗi lần tải.</p>
                </Panel>
                <Panel title="Nhật ký">
                  {d.timeline.length ? <AuditTimeline items={d.timeline.slice(0, 15).map((t) => ({ at: `${dmy(t.at)} ${new Date(t.at).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Ho_Chi_Minh" })}`, title: t.summary, actor: t.actor_name ?? undefined, detail: t.reason ?? undefined, tone: t.outcome === "denied" ? "danger" : undefined }))} /> : <p className="text-sm text-muted">Chưa có nhật ký.</p>}
                </Panel>
              </div>
            </div>
            <RiskConfirm
              open={open}
              onClose={() => setOpen(false)}
              title={`Đặt hiệu lực ${c.code}`}
              requireReason
              loading={eff.pending}
              confirmLabel="Đặt hiệu lực"
              items={[
                { label: "Hợp đồng", value: `${c.code} · bản đã ký v${d.versions.find((v) => v.id === c.signed_version_id)?.version ?? ""}` },
                { label: "Hash bản đã ký", value: <HashText hash={d.versions.find((v) => v.id === c.signed_version_id)?.content_hash} label="" /> },
                { label: "Điều kiện", value: c.effective_rule?.text ?? "Chưa ghi" }
              ]}
              note={
                <Field label="Ngày hiệu lực" htmlFor="eff-date" required>
                  <Input id="eff-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
                </Field>
              }
              onConfirm={async (reason) => {
                if (!date) {
                  toast.push({ tone: "warning", title: "Chọn ngày hiệu lực" });
                  return;
                }
                const r = await eff.run(reason, d);
                if (r) {
                  setOpen(false);
                  toast.push({ tone: "success", title: `${c.code} đang hiệu lực từ ${dmy(date)}` });
                  state.reload();
                }
              }}
            />
          </>
        );
      }}
    </ApiState>
  );
}
