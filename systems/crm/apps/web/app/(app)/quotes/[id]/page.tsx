"use client";
/**
 * M20 Soạn báo giá: khách hàng, dòng hàng, số lượng, đơn giá snapshot, giảm giá, thuế cấu hình (hoặc "Chưa cấu hình thuế"),
 * hiệu lực, điều khoản; lịch sử phiên bản; Gửi duyệt / Phát hành / Ghi nhận khách chấp nhận / Tạo link xem.
 * Sửa sau duyệt tạo phiên bản mới và cần duyệt lại; phiên bản đã phát hành và khách đã chấp nhận là bất biến.
 */
import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { CheckCircle2, Copy, FilePenLine, Link2, Send, Stamp, XCircle } from "lucide-react";
import { Button, Card, ConfirmDialog, Field, KeyValue, Modal, Notice, Select, Textarea, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { Money, PersonLabel, StatusPill, type MemberLite } from "@/components/common";
import { G5SubNav, LinesTable, TotalsCard, dateTimeText, pctText, type Approval, type Policy, type QuoteVersion } from "@/components/g5-common";
import { QuoteEditor, type CatalogItem } from "@/components/g5-quote-editor";
import { api, useAction, useApi, useUrlState } from "@/lib/api";
import { dmy } from "@/lib/format";
import { useRealtime } from "@/lib/realtime";

interface Detail {
  id: string; code: string; currency: string; current_version_id: string | null; version: number; owner: MemberLite | null;
  customer: { id: string; code: string; display_name: string } | null;
  opportunity: { id: string; code: string; name: string; status: string; stage_name: string | null; amount: string | null; expected_close_date: string | null; owner: MemberLite | null };
  versions: QuoteVersion[];
  approvals: (Approval & { decisions: { id: string; decision: string; reason: string | null; decided_by: string; decided_at: string; outcome: string }[] })[];
  share_links: { id: string; quote_version_id: string; created_by: string; created_at: string; expires_at: string; revoked_at: string | null; view_count: number; active: boolean }[];
  members: Record<string, MemberLite>;
  policy: Policy; catalog: CatalogItem[]; access: "read" | "edit";
  actions: { can_edit: boolean; new_version_reason: string | null; submit_reason: string | null; issue_reason: string | null; accept_reason: string | null; share_reason: string | null };
  today: string;
}

function statusNotice(v: QuoteVersion): { tone: "info" | "warning" | "success"; text: string } {
  const tax = v.tax_state === "configured" ? "" : " và xác định thuế";
  switch (v.status) {
    case "draft": return { tone: "info", text: `Nháp, chưa gửi duyệt. Mức giảm ${pctText(v.discount_pct)}: ${v.approval_tier_label}.` };
    case "pending_approval": return { tone: "warning", text: `Chưa phát hành. Cần duyệt giảm giá${tax}.` };
    case "approved": return v.tax_state === "configured" ? { tone: "success", text: "Đã được duyệt. Có thể phát hành cho khách." } : { tone: "warning", text: "Đã duyệt nhưng chưa cấu hình thuế: chặn phát hành bản thanh toán cuối." };
    case "changes_requested": return { tone: "warning", text: "Người duyệt yêu cầu sửa. Tạo phiên bản mới để gửi duyệt lại." };
    case "rejected": return { tone: "warning", text: "Đã bị từ chối. Tạo phiên bản mới nếu cần đề xuất lại." };
    case "issued": return { tone: "info", text: "Đã phát hành, bất biến. Điều chỉnh bằng phiên bản thay thế." };
    case "accepted": return { tone: "success", text: "Khách đã chấp nhận. Báo giá giữ bất biến." };
    default: return { tone: "info", text: v.status_label };
  }
}

export default function QuoteDetailPage() {
  const params = useParams<{ id: string }>();
  const id = params.id;
  const toast = useToast();
  const state = useApi<Detail>(`/quotes/${id}`);
  const [url, setUrl] = useUrlState({ version: "", edit: "" });
  const [dialog, setDialog] = React.useState<null | "issue" | "accept" | "share" | "cancel">(null);
  const [evidence, setEvidence] = React.useState({ kind: "customer_email", note: "" });
  const [hours, setHours] = React.useState("72");
  const [shared, setShared] = React.useState<{ url: string; expires_at: string } | null>(null);
  useRealtime(["quote.updated", "approval.updated"], () => { if (!url.edit) state.reload(); });

  const post = useAction(async (key: string, path: string, body: unknown) => (await api.post<Record<string, any>>(path, body, key)).data);
  const run = async (path: string, body: unknown, ok: string) => {
    const r = await post.run(path, body);
    if (r) toast.push({ tone: "success", title: ok });
    state.reload();
    return r;
  };

  return (
    <ApiState state={state}>
      {(d) => {
        const current = d.versions.find((v) => v.id === d.current_version_id) ?? d.versions[0] ?? null;
        const shown = d.versions.find((v) => v.id === url.version) ?? current;
        const issued = d.versions.find((v) => v.status === "issued") ?? null;
        const shareTarget = d.versions.find((v) => v.status === "accepted") ?? issued;
        const editing = url.edit === "1" && d.actions.can_edit;
        const notice = shown ? statusNotice(shown) : null;
        const approvalsOf = (vid: string) => d.approvals.filter((a) => a.object_id === vid);
        const member = (mid: string | null | undefined) => (mid ? d.members[mid] ?? null : null);
        return (
          <div className="mx-auto max-w-[1400px]">
            <PageHeader
              code="M20"
              title="Soạn báo giá"
              subtitle={`${d.customer?.display_name ?? "Khách hàng"} · Theo quyền và phạm vi được cấp`}
              badges={shown ? <StatusPill status={shown.status} label={shown.status_label} /> : null}
              actions={
                <>
                  <Button icon={<FilePenLine className="h-4 w-4" />} disabledReason={editing ? "Đang soạn phiên bản mới" : d.actions.new_version_reason} onClick={() => setUrl({ edit: "1" })}>Soạn phiên bản mới</Button>
                  <Button variant="primary" size="lg" icon={<Send className="h-4 w-4" />} loading={post.pending} disabledReason={editing ? "Lưu phiên bản trước khi gửi duyệt" : d.actions.submit_reason} onClick={() => current && run(`/quote-versions/${current.id}/submit`, { expected_version: current.version }, "Đã gửi duyệt báo giá")}>Gửi duyệt báo giá</Button>
                </>
              }
            />
            <G5SubNav />
            {editing ? (
              <QuoteEditor quoteId={d.id} quoteCode={d.code} quoteVersion={d.version} currency={d.currency} base={current} catalog={d.catalog} policy={d.policy} today={d.today} onCancel={() => { setUrl({ edit: null }); state.reload(); }} onSaved={(vid) => { toast.push({ tone: "success", title: "Đã lưu phiên bản mới", detail: "Yêu cầu duyệt chờ của bản cũ (nếu có) đã hết hiệu lực" }); setUrl({ edit: null, version: vid }); state.reload(); }} />
            ) : shown ? (
              <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_380px]">
                <div className="min-w-0 space-y-5">
                  <Card title={`${d.code} · Phiên bản ${shown.version_no}`} subtitle={shown.id !== current?.id ? `Đang xem phiên bản cũ; bản hiện hành là v${current?.version_no}` : undefined} actions={<StatusPill status={shown.status} label={shown.status_label} />}>
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <KeyValue items={[{ label: "Khách hàng", value: d.customer ? <Link className="text-primary hover:underline" href={`/customers/${d.customer.id}`}>{d.customer.display_name}</Link> : "Chưa xác định" }, { label: "Tiền tệ", value: shown.currency }]} />
                      <KeyValue items={[{ label: "Cơ hội", value: <Link className="text-primary hover:underline" href={`/opportunities/${d.opportunity.id}`}>{d.opportunity.code}</Link> }, { label: "Hiệu lực dự kiến", value: <span>{dmy(shown.valid_until)}{shown.expired_due ? <span className="ml-1 text-warning">(đã quá hạn)</span> : null}</span> }]} />
                    </div>
                    <div className="mt-5"><LinesTable lines={shown.lines ?? []} currency={shown.currency} /></div>
                    {Number(shown.order_discount_pct ?? 0) || Number(shown.order_discount_amount ?? 0) ? <p className="mt-2 text-sm text-muted">Giảm toàn đơn: {shown.order_discount_pct ? pctText(shown.order_discount_pct) : <Money value={shown.order_discount_amount} currency={shown.currency} />} (tính sau giảm theo dòng, phân bổ về các dòng)</p> : null}
                    <h3 className="mt-5 text-sm font-semibold text-muted">Điều kiện thanh toán</h3>
                    <p className="mt-1 rounded-lg border border-border px-4 py-3 text-[15px]">{shown.payment_terms ?? "Chưa ghi"}</p>
                    <h3 className="mt-4 text-sm font-semibold text-muted">Điều kiện và phạm vi</h3>
                    <p className="mt-1 min-h-20 whitespace-pre-wrap rounded-lg border border-border px-4 py-3 text-[15px]">{shown.terms ?? "Chưa ghi"}</p>
                    {shown.discount_reason ? <p className="mt-3 text-sm"><span className="text-muted">Lý do giảm giá: </span>{shown.discount_reason}</p> : null}
                    {shown.acceptance_evidence ? <Notice tone="success" className="mt-3" title="Bằng chứng khách chấp nhận">{shown.acceptance_evidence.note} · {dateTimeText(shown.accepted_at)}</Notice> : null}
                  </Card>

                  <Card title="Lịch sử phiên bản" subtitle="Phiên bản đã phát hành và đã chấp nhận là bất biến">
                    <ul className="divide-y divide-border">
                      {d.versions.map((v) => (
                        <li key={v.id} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
                          <button type="button" onClick={() => setUrl({ version: v.id === current?.id ? null : v.id })} className="min-h-11 text-left" aria-current={v.id === shown.id ? "true" : undefined}>
                            <span className="font-semibold text-navy">v{v.version_no}{v.id === current?.id ? " (hiện hành)" : ""}</span>
                            <span className="block text-xs text-muted">{member(v.prepared_by)?.display_name ?? v.prepared_by} · {dateTimeText(v.created_at)}</span>
                          </button>
                          <span className="flex flex-wrap items-center gap-3 text-sm">
                            <span>Trước thuế <Money value={v.net_before_tax} currency={v.currency} /></span>
                            <span className="text-muted">giảm {pctText(v.discount_pct)}</span>
                            <StatusPill status={v.status} label={v.status_label} />
                          </span>
                        </li>
                      ))}
                    </ul>
                  </Card>
                </div>

                <div className="min-w-0 space-y-5">
                  <TotalsCard v={shown} quoteCode={d.code}>
                    {notice ? <Notice tone={notice.tone}>{notice.text}</Notice> : null}
                    <div className="flex flex-col gap-2">
                      <Button variant="primary" icon={<Stamp className="h-4 w-4" />} className="w-full" disabledReason={d.actions.issue_reason} onClick={() => setDialog("issue")}>Phát hành cho khách</Button>
                      <Button icon={<CheckCircle2 className="h-4 w-4" />} className="w-full" disabledReason={d.actions.accept_reason} onClick={() => setDialog("accept")}>Ghi nhận khách chấp nhận</Button>
                      <Button icon={<Link2 className="h-4 w-4" />} className="w-full" disabledReason={d.actions.share_reason} onClick={() => { setShared(null); setDialog("share"); }}>Tạo link xem cho khách</Button>
                      <Button variant="ghost" icon={<XCircle className="h-4 w-4" />} className="w-full" disabledReason={d.access !== "edit" ? "Bạn chỉ có quyền xem" : current && ["draft", "pending_approval", "approved", "rejected", "changes_requested", "issued"].includes(current.status) ? null : "Phiên bản hiện hành không huỷ được"} onClick={() => setDialog("cancel")}>Huỷ phiên bản hiện hành</Button>
                    </div>
                  </TotalsCard>

                  <Card title="Phê duyệt của phiên bản">
                    {approvalsOf(shown.id).length ? (
                      <ul className="space-y-3">
                        {approvalsOf(shown.id).map((a) => (
                          <li key={a.id} className="rounded-lg border border-border p-3 text-sm">
                            <span className="flex items-center justify-between gap-2"><span className="font-semibold text-navy">{a.tier_label}</span><StatusPill status={a.status} label={a.status_label} /></span>
                            <span className="block text-xs text-muted">Đề nghị: {member(a.requested_by)?.display_name ?? a.requested_by} · {dateTimeText(a.requested_at)}</span>
                            {a.approver_member_ids.length ? <span className="block text-xs text-muted">Người duyệt: {a.approver_member_ids.map((m) => member(m)?.display_name ?? m).join(", ")}</span> : null}
                            {a.decision_reason ? <span className="block text-xs">{a.decision_reason}</span> : null}
                            {a.invalidated_reason ? <span className="block text-xs text-warning">{a.invalidated_reason}</span> : null}
                            <Link href={`/approvals/${a.id}`} className="mt-1 inline-block text-xs font-semibold text-primary hover:underline">Mở yêu cầu duyệt</Link>
                          </li>
                        ))}
                      </ul>
                    ) : <p className="text-sm text-muted">Phiên bản chưa gửi duyệt.</p>}
                  </Card>

                  {d.access === "edit" ? (
                    <Card title="Link xem đã tạo" subtitle="Token chỉ hiện một lần; hệ thống lưu mã băm">
                      {d.share_links.length ? (
                        <ul className="space-y-2 text-sm">
                          {d.share_links.map((l) => (
                            <li key={l.id} className="flex items-center justify-between gap-2">
                              <span>v{d.versions.find((v) => v.id === l.quote_version_id)?.version_no} · hết hạn {dateTimeText(l.expires_at)}<span className="block text-xs text-muted">{l.view_count} lượt xem{l.revoked_at ? " · đã thu hồi" : ""}</span></span>
                              <Button size="sm" variant="ghost" disabledReason={l.active ? null : "Link đã hết hạn hoặc thu hồi"} onClick={() => run(`/quote-share-links/${l.id}/revoke`, {}, "Đã thu hồi link")}>Thu hồi</Button>
                            </li>
                          ))}
                        </ul>
                      ) : <p className="text-sm text-muted">Chưa tạo link.</p>}
                    </Card>
                  ) : null}

                  <Card title="Cơ hội">
                    <KeyValue items={[{ label: "Cơ hội", value: `${d.opportunity.code} · ${d.opportunity.name}` }, { label: "Giai đoạn", value: d.opportunity.stage_name ?? "Chưa rõ" }, { label: "Giá trị dự kiến", value: <Money value={d.opportunity.amount} currency={d.currency} /> }, { label: "Người phụ trách", value: <PersonLabel member={d.opportunity.owner} size={24} /> }]} />
                  </Card>
                  <MetaBar meta={state.meta} onRefresh={state.reload} />
                </div>
              </div>
            ) : (
              <Card><p className="text-sm text-muted">Báo giá chưa có phiên bản.</p></Card>
            )}

            <ConfirmDialog open={dialog === "issue"} onClose={() => setDialog(null)} loading={post.pending} title={`Phát hành ${d.code} / v${current?.version_no}?`} confirmLabel="Phát hành" description={<p>Sau phát hành, phiên bản là bất biến và được gửi cho khách. {issued && issued.id !== current?.id ? `Bản đã phát hành trước (v${issued.version_no}) sẽ được thay thế.` : ""} Tổng thanh toán: <Money value={current?.total} currency={d.currency} />.</p>} onConfirm={async () => { if (current) await run(`/quote-versions/${current.id}/issue`, { expected_version: current.version }, "Đã phát hành báo giá"); setDialog(null); }} />
            <ConfirmDialog open={dialog === "cancel"} onClose={() => setDialog(null)} loading={post.pending} title={`Huỷ ${d.code} / v${current?.version_no}?`} confirmLabel="Huỷ phiên bản" tone="danger" requireReason description="Yêu cầu duyệt đang chờ của phiên bản này sẽ hết hiệu lực. Lịch sử được giữ." onConfirm={async (reason) => { if (current) await run(`/quote-versions/${current.id}/cancel`, { reason, expected_version: current.version }, "Đã huỷ phiên bản"); setDialog(null); }} />
            <Modal open={dialog === "accept"} onClose={() => setDialog(null)} title={`Ghi nhận khách chấp nhận ${d.code}${issued ? ` / v${issued.version_no}` : ""}`} footer={<><Button onClick={() => setDialog(null)}>Huỷ</Button><Button variant="primary" loading={post.pending} disabledReason={evidence.note.trim().length < 5 ? "Ghi bằng chứng ít nhất 5 ký tự" : null} onClick={async () => { if (issued) { const r = await run(`/quote-versions/${issued.id}/accept`, { evidence_kind: evidence.kind, evidence_note: evidence.note, expected_version: issued.version }, "Đã ghi nhận khách chấp nhận"); if (r) setDialog(null); } }}>Ghi nhận</Button></>}>
              <div className="space-y-4">
                <Notice tone="warning">Sau khi ghi nhận, báo giá giữ bất biến. Đây là căn cứ chốt thắng ở màn chốt cơ hội.</Notice>
                <Field label="Loại bằng chứng" htmlFor="ev-kind">
                  <Select id="ev-kind" value={evidence.kind} onChange={(e) => setEvidence({ ...evidence, kind: e.target.value })}>
                    <option value="customer_email">Email xác nhận của khách</option>
                    <option value="signed_document">Văn bản đã ký</option>
                    <option value="customer_portal">Khách xác nhận trên cổng</option>
                    <option value="verbal_confirmed">Xác nhận qua điện thoại (đã ghi chú)</option>
                  </Select>
                </Field>
                <Field label="Mô tả bằng chứng" htmlFor="ev-note" required>
                  <Textarea id="ev-note" rows={3} value={evidence.note} onChange={(e) => setEvidence({ ...evidence, note: e.target.value })} />
                </Field>
              </div>
            </Modal>
            <Modal open={dialog === "share"} onClose={() => setDialog(null)} title={`Link xem ${d.code}${shareTarget ? ` / v${shareTarget.version_no}` : ""}`} footer={<Button onClick={() => setDialog(null)}>Đóng</Button>}>
              {shared ? (
                <div className="space-y-3">
                  <Notice tone="warning">Link chỉ hiển thị một lần. Hết hạn {dateTimeText(shared.expires_at)}; có thể thu hồi bất kỳ lúc nào.</Notice>
                  <div className="flex items-center gap-2">
                    <input readOnly aria-label="Đường dẫn xem báo giá" value={shared.url} className="h-10 min-w-0 flex-1 rounded-md border border-border-strong px-3 text-sm" />
                    <Button icon={<Copy className="h-4 w-4" />} onClick={() => { void navigator.clipboard?.writeText(shared.url); toast.push({ tone: "success", title: "Đã sao chép link" }); }}>Sao chép</Button>
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  <p className="text-sm">Khách xem nội dung tối thiểu của phiên bản đã phát hành (dòng hàng, giá, hiệu lực, điều khoản). Không lộ thông tin nội bộ.</p>
                  <Field label="Thời hạn link" htmlFor="share-hours">
                    <Select id="share-hours" value={hours} onChange={(e) => setHours(e.target.value)}>
                      <option value="24">24 giờ</option>
                      <option value="72">3 ngày</option>
                      <option value="168">7 ngày</option>
                    </Select>
                  </Field>
                  <Button variant="primary" loading={post.pending} disabledReason={shareTarget ? null : "Chưa có phiên bản đã phát hành"} onClick={async () => { if (!shareTarget) return; const r = await run(`/quote-versions/${shareTarget.id}/share-links`, { expires_in_hours: Number(hours) }, "Đã tạo link xem"); if (r) setShared({ url: `${window.location.origin}${r.url}`, expires_at: r.expires_at }); }}>Tạo link</Button>
                </div>
              )}
            </Modal>
          </div>
        );
      }}
    </ApiState>
  );
}
