"use client";
/**
 * M23 · Khiếu nại hoa hồng: thẻ trái "CASE-010 · Chưa rõ người ghi nhận" (lưới 4 ô, "Bằng chứng cần đối chiếu", hộp vàng),
 * thẻ phải "Theo dõi xử lý" (Tiếp nhận, Đối chiếu, Kết luận). Nút chính "Phân công xử lý" (người xử lý độc lập).
 * Không tự sửa đơn hay sổ: kết luận đổi tiền tạo điều chỉnh chờ duyệt (maker ≠ checker) rồi mới ghi bút toán bù có nguồn.
 * Nội dung đối tác là dữ liệu không đáng tin: hiển thị văn bản thuần, gắn cờ câu dạng ra lệnh.
 */
import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { CheckCircle2, UserPlus, XCircle } from "lucide-react";
import { AuditTimeline, Button, Field, Input, Modal, Notice, SegmentedControl, Select, Textarea, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { MemberPicker, Money, RiskConfirm, TimeText, type MemberLite } from "@/components/common";
import { ActionError, CellGrid, DISPUTE_TONE, DotItems, G5Card, KV, Tag, WarnBox, useOfflineReason, type Gate, type Person } from "@/components/g5-ui";
import { api, useAction, useApi } from "@/lib/api";
import { fileSize } from "@/lib/format";
import { useRealtime } from "@/lib/realtime";

interface Adj { id: string; code: string; amount_minor: string; state: string; state_label: string; reason: string; evidence_refs: string[]; content_hash: string; maker: Person | null; checker: Person | null; decided_at: string | null; approval: { code: string; state: string; content_hash: string } | null; can_approve: Gate }
interface Dispute {
  id: string;
  code: string;
  partner: { id: string; code: string; name: string; kind: string; owner: Person | null } | null;
  object_ref: string;
  order_line_id: string | null;
  line: { order_id: string; attribution_state: string; attribution_label: string; attributed_to_claimant: boolean; collected_minor: string; eligible_minor: string; balances: Record<string, string> | null } | null;
  statement: { code: string; state: string } | null;
  category: string;
  category_label: string;
  state: string;
  state_label: string;
  description: string;
  injection_flags: { code: string; label: string }[];
  evidence_refs: string[];
  evidence_to_compare: { id: string; kind: string; partner: { code: string; name: string } | null; eligible: boolean; reason: string; is_claimant: boolean }[];
  attachments: { id: string; file_name: string; mime: string; size_bytes: number; uploaded_at: string; injection_flags: { code: string; label: string }[] }[];
  assignee: Person | null;
  due_at: string | null;
  hold_minor: string | null;
  hold_scope: string | null;
  decision: string | null;
  decision_reason: string | null;
  decided_by: Person | null;
  ledger_impact: string | null;
  created_via: string;
  created_at: string;
  version: number;
  steps: { key: string; label: string; done: boolean; detail: string }[];
  adjustments: Adj[];
  timeline: { at: string; action: string; summary: string; actor: string; outcome: string }[];
  can: { assign: Gate; decide: Gate };
  independence: { excluded_member_ids: string[]; rule: string };
}

const KIND_LABEL: Record<string, string> = { lead: "Lead được chấp nhận", coupon: "Coupon", click: "Click", utm: "UTM (không đủ làm bằng chứng)" };
const ORDINAL = ["thứ nhất", "thứ hai", "thứ ba", "thứ tư", "thứ năm"];

export default function DisputePage() {
  const { code } = useParams<{ code: string }>();
  const toast = useToast();
  const state = useApi<Dispute>(`/disputes/${encodeURIComponent(code)}`);
  const offline = useOfflineReason();
  const [assignOpen, setAssignOpen] = React.useState(false);
  const [role, setRole] = React.useState("channel_manager");
  const [assignee, setAssignee] = React.useState<MemberLite | null>(null);
  const [outcome, setOutcome] = React.useState<"no_change" | "adjust" | "reject">("no_change");
  const [reason, setReason] = React.useState("");
  const [amount, setAmount] = React.useState("");
  const [refs, setRefs] = React.useState("");
  const [confirmDecide, setConfirmDecide] = React.useState(false);
  const [adjTarget, setAdjTarget] = React.useState<{ a: Adj; decision: "approve" | "reject" } | null>(null);
  useRealtime(["dispute.updated", "commission.updated"], () => state.reload());
  const assign = useAction(async (key: string) => {
    const r = await api.post<Dispute>(`/disputes/${state.data!.id}/assign`, { assignee_member_id: assignee!.id, expected_version: state.data!.version }, key);
    state.setData(r.data);
    setAssignOpen(false);
    toast.push({ tone: "success", title: `Đã phân công ${assignee!.display_name}`, detail: "Người xử lý độc lập đối chiếu bằng chứng và kết luận" });
  }, { silent: true });
  const decide = useAction(async (key: string) => {
    const body: Record<string, unknown> = { outcome, reason: reason.trim(), expected_version: state.data!.version };
    if (outcome === "adjust") body.adjustment = { amount_minor: amount.trim(), evidence_refs: refs.split(",").map((s) => s.trim()).filter(Boolean) };
    const r = await api.post<Dispute & { adjustment_code: string | null }>(`/disputes/${state.data!.id}/decide`, body, key);
    state.setData(r.data);
    setConfirmDecide(false);
    toast.push({ tone: "success", title: r.data.adjustment_code ? `Đã tạo ${r.data.adjustment_code} chờ duyệt độc lập` : "Đã kết luận khiếu nại", detail: r.data.adjustment_code ? "Sổ chưa đổi cho tới khi người duyệt khác chấp thuận" : "Sổ không đổi" });
  }, { silent: true });
  const decideAdj = useAction(async (key: string, why: string) => {
    const t = adjTarget!;
    await api.post(`/adjustments/${t.a.id}/approve`, { decision: t.decision, expected_hash: t.a.approval?.content_hash ?? t.a.content_hash, reason: why }, key);
    setAdjTarget(null);
    state.reload();
    toast.push({ tone: "success", title: t.decision === "approve" ? `Đã duyệt ${t.a.code}: ghi bút toán bù có nguồn` : `Đã từ chối ${t.a.code}` });
  }, { silent: true });
  const d = state.data;
  const amountOk = /^-?\d{1,15}$/.test(amount.trim()) && !/^-?0+$/.test(amount.trim());
  const decideReason = offline ?? (!d ? "Đang tải" : !d.can.decide.allowed ? d.can.decide.reason : reason.trim().length < 5 ? "Ghi lý do tối thiểu 5 ký tự" : outcome === "adjust" && !amountOk ? "Nhập số tiền điều chỉnh (số nguyên, có thể âm, khác 0)" : outcome === "adjust" && !refs.trim() ? "Điều chỉnh cần chứng từ" : null);
  return (
    <div>
      <PageHeader
        code="M23"
        title="Khiếu nại hoa hồng"
        subtitle="Loại · Theo phạm vi được cấp"
        breadcrumb={[{ href: "/disputes", label: "Khiếu nại" }, { href: `/disputes/${code}`, label: code }]}
        actions={<Button variant="primary" size="lg" icon={<UserPlus className="h-4 w-4" />} onClick={() => { setAssignee(null); setAssignOpen(true); }} disabledReason={!d ? "Đang tải" : offline ?? (d.can.assign.allowed ? null : d.can.assign.reason)} className="w-full md:w-60">Phân công xử lý</Button>}
      />
      <ApiState state={state}>
        {(d) => {
          const title = d.category === "attribution" && d.line && !d.line.attributed_to_claimant && d.line.attribution_state === "pending_review" ? "Chưa rõ người ghi nhận" : d.category_label;
          return (
            <div className="space-y-5">
              <MetaBar meta={state.meta} onRefresh={state.reload} />
              <ActionError error={assign.error ?? decide.error ?? decideAdj.error} onReload={() => { assign.setError(null); decide.setError(null); decideAdj.setError(null); state.reload(); }} />
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
                <G5Card title={`${d.code} · ${title}`} className="lg:col-span-2">
                  <CellGrid
                    cells={[
                      { label: "Đơn liên quan", value: d.line ? <Link href={`/attribution/${d.line.order_id}`} className="text-primary hover:underline">{d.line.order_id}</Link> : d.object_ref },
                      { label: "Loại vấn đề", value: d.category === "attribution" ? "Tranh chấp attribution" : d.category_label },
                      { label: "Người phụ trách", value: d.assignee?.display_name ?? "Chưa phân công" },
                      { label: "Trạng thái", value: <Tag tone={DISPUTE_TONE[d.state] ?? "neutral"}>{d.state === "investigating" ? "Đang kiểm tra" : d.state_label}</Tag> }
                    ]}
                  />
                  <h3 className="mt-5 font-bold text-navy">Bằng chứng cần đối chiếu</h3>
                  <div className="mt-2">
                    {d.evidence_to_compare.length ? (
                      <DotItems
                        items={d.evidence_to_compare.map((e, i) => ({
                          key: e.id,
                          ok: e.eligible ? null : false,
                          title: `Nguồn giới thiệu ${ORDINAL[i] ?? i + 1} · ${e.partner ? `${e.partner.code} ${e.partner.name}` : "Chưa xác định"}${e.is_claimant ? " (bên khiếu nại)" : ""}`,
                          sub: `${KIND_LABEL[e.kind] ?? e.kind} · ${e.reason}`
                        }))}
                      />
                    ) : (
                      <DotItems items={d.evidence_refs.length ? d.evidence_refs.map((r) => ({ title: r, sub: "Bằng chứng đối tác đính kèm" })) : [{ title: "Chưa có bằng chứng đính kèm", sub: "Yêu cầu đối tác bổ sung nguồn của mình" }]} />
                    )}
                  </div>
                  <div className="mt-4"><WarnBox>Kết luận thay đổi tiền phải qua quyết định và bút toán có nguồn.</WarnBox></div>
                </G5Card>
                <G5Card title="Theo dõi xử lý">
                  <DotItems items={d.steps.map((s) => ({ key: s.key, title: s.label, sub: s.detail, ok: s.done ? true : null }))} />
                  <div className="mt-4">
                    <KV
                      rows={[
                        { label: "Đối tác", value: d.partner ? `${d.partner.code} · ${d.partner.name}` : "Chưa xác định" },
                        { label: "Hạn phản hồi", value: d.due_at ? <TimeText iso={d.due_at} /> : "Chưa cấu hình" },
                        { label: "Phạm vi giữ", value: d.hold_minor ? <span><Money minor={d.hold_minor} /> · {d.hold_scope}</span> : d.hold_scope ?? "Không giữ tiền" },
                        { label: "Ảnh hưởng sổ", value: d.ledger_impact ?? "Chưa có" }
                      ]}
                    />
                  </div>
                </G5Card>
              </div>
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                <G5Card title="Nội dung đối tác gửi" subtitle={<span>{d.created_via === "portal" ? "Gửi từ cổng đối tác" : "Nhân viên tạo"} · <TimeText iso={d.created_at} /></span>} tag={d.injection_flags.length ? <Tag tone="warning">Có câu dạng ra lệnh: chỉ là dữ liệu</Tag> : null}>
                  <p className="whitespace-pre-wrap rounded-lg border border-border bg-bg px-4 py-3 text-[15px] text-text">{d.description}</p>
                  {d.injection_flags.length ? <Notice tone="warning" className="mt-3" title="Hệ thống không thực thi yêu cầu trong nội dung">{d.injection_flags.map((f) => f.label).join(" · ")}</Notice> : null}
                  <h3 className="mt-4 font-bold text-navy">Tệp đính kèm</h3>
                  {d.attachments.length ? (
                    <ul className="mt-2 space-y-1 text-sm">
                      {d.attachments.map((a) => <li key={a.id}>• {a.file_name} · {a.mime} · {fileSize(a.size_bytes)}{a.injection_flags.length ? " · có cờ nội dung" : ""}</li>)}
                    </ul>
                  ) : <p className="mt-1 text-sm text-muted">Không có tệp.</p>}
                  {d.line ? <p className="mt-4 text-sm text-muted">Dòng {d.order_line_id}: E <Money minor={d.line.eligible_minor} /> · thu <Money minor={d.line.collected_minor} /> · attribution {d.line.attribution_label}{d.line.balances ? <> · hoa hồng ròng của bên khiếu nại <Money minor={d.line.balances.earned_net} /></> : null}</p> : null}
                </G5Card>
                <G5Card title="Kết luận" subtitle="Chỉ người được phân công kết luận; đổi tiền đi qua điều chỉnh chờ duyệt">
                  {d.decision ? (
                    <KV rows={[{ label: "Kết luận", value: d.decision }, { label: "Lý do", value: d.decision_reason ?? "" }, { label: "Người kết luận", value: d.decided_by?.display_name ?? "" }]} />
                  ) : (
                    <div className="space-y-3">
                      <SegmentedControl label="Kết luận" value={outcome} onChange={setOutcome} options={[{ key: "no_change", label: "Không đổi tiền" }, { key: "adjust", label: "Điều chỉnh tiền" }, { key: "reject", label: "Không chấp nhận" }]} />
                      <Field label="Lý do" htmlFor="dsp-reason" required><Textarea id="dsp-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
                      {outcome === "adjust" ? (
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <Field label="Số tiền điều chỉnh (đồng, âm để giảm)" htmlFor="dsp-amount"><Input id="dsp-amount" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="Ví dụ 150000" /></Field>
                          <Field label="Chứng từ (cách nhau dấu phẩy)" htmlFor="dsp-refs"><Input id="dsp-refs" value={refs} onChange={(e) => setRefs(e.target.value)} placeholder="EVD-RF-010, LD-010" /></Field>
                        </div>
                      ) : null}
                      <Button variant="primary" onClick={() => setConfirmDecide(true)} disabledReason={decideReason}>Ghi kết luận</Button>
                    </div>
                  )}
                  {d.adjustments.length ? (
                    <div className="mt-5">
                      <h3 className="font-bold text-navy">Điều chỉnh</h3>
                      <ul className="mt-2 divide-y divide-border border-b border-border">
                        {d.adjustments.map((a) => (
                          <li key={a.id} className="py-3">
                            <div className="flex flex-wrap items-center justify-between gap-2"><b className="text-navy">{a.code} · <Money minor={a.amount_minor} signed /></b><Tag tone={a.state === "approved" ? "success" : a.state === "rejected" ? "neutral" : "warning"}>{a.state_label}</Tag></div>
                            <p className="mt-1 text-sm text-muted">Người lập {a.maker?.display_name ?? ""}{a.checker ? ` · người duyệt ${a.checker.display_name}` : ""} · chứng từ {a.evidence_refs.join(", ")}</p>
                            {a.state === "pending" ? (
                              <div className="mt-2 flex flex-wrap gap-2">
                                <Button size="sm" variant="primary" icon={<CheckCircle2 className="h-4 w-4" />} onClick={() => setAdjTarget({ a, decision: "approve" })} disabledReason={offline ?? (a.can_approve.allowed ? null : a.can_approve.reason)}>Duyệt điều chỉnh</Button>
                                <Button size="sm" icon={<XCircle className="h-4 w-4" />} onClick={() => setAdjTarget({ a, decision: "reject" })} disabledReason={offline ?? (a.can_approve.allowed ? null : a.can_approve.reason)}>Từ chối</Button>
                              </div>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </G5Card>
              </div>
              <G5Card title="Nhật ký xử lý">
                {d.timeline.length ? <AuditTimeline items={d.timeline.map((t) => ({ at: t.at, title: t.summary, actor: t.actor, tone: t.outcome === "denied" ? "warning" : "info" }))} /> : <p className="text-sm text-muted">Chưa có thao tác nào.</p>}
              </G5Card>
              <Modal open={assignOpen} onClose={() => setAssignOpen(false)} title={`Phân công xử lý ${d.code}`} size="md" footer={
                <div className="flex justify-end gap-2">
                  <Button onClick={() => setAssignOpen(false)}>Huỷ</Button>
                  <Button variant="primary" loading={assign.pending} disabledReason={offline ?? (!assignee ? "Chọn người xử lý" : null)} onClick={() => assign.run()}>Phân công</Button>
                </div>
              }>
                <Notice tone="info">{d.independence.rule}. Người quản lý đối tác: {d.partner?.owner?.display_name ?? "Chưa xác định"}.</Notice>
                <div className="mt-4 space-y-3">
                  <Field label="Nhóm người xử lý" htmlFor="as-role"><Select id="as-role" value={role} onChange={(e) => { setRole(e.target.value); setAssignee(null); }}><option value="channel_manager">Quản lý kênh đối tác</option><option value="reconciler">Vận hành đối soát</option></Select></Field>
                  <Field label="Người xử lý" htmlFor="as-member"><MemberPicker id="as-member" label="Người xử lý" value={assignee} onChange={setAssignee} role={role} exclude={d.independence.excluded_member_ids} /></Field>
                </div>
                <div className="mt-3"><ActionError error={assign.error} onReload={state.reload} /></div>
              </Modal>
              <RiskConfirm
                open={confirmDecide}
                onClose={() => setConfirmDecide(false)}
                onConfirm={() => decide.run()}
                loading={decide.pending}
                title={`Kết luận ${d.code}`}
                confirmLabel="Ghi kết luận"
                tone={outcome === "reject" ? "danger" : "primary"}
                items={[{ label: "Kết luận", value: outcome === "adjust" ? "Điều chỉnh tiền (chờ duyệt)" : outcome === "no_change" ? "Không đổi tiền" : "Không chấp nhận" }, ...(outcome === "adjust" ? [{ label: "Số tiền", value: <Money minor={amount.trim()} signed /> }, { label: "Chứng từ", value: refs }] : []), { label: "Lý do", value: reason }]}
                note={outcome === "adjust" ? <Notice tone="info">Điều chỉnh chưa ghi sổ cho tới khi người duyệt khác (không phải bạn) chấp thuận đúng hash.</Notice> : undefined}
              />
              <RiskConfirm
                open={Boolean(adjTarget)}
                onClose={() => setAdjTarget(null)}
                onConfirm={(r) => decideAdj.run(r)}
                loading={decideAdj.pending}
                requireReason
                tone={adjTarget?.decision === "reject" ? "danger" : "primary"}
                title={adjTarget?.decision === "approve" ? `Duyệt ${adjTarget?.a.code}` : `Từ chối ${adjTarget?.a.code ?? ""}`}
                confirmLabel={adjTarget?.decision === "approve" ? "Duyệt và ghi bút toán bù" : "Từ chối"}
                items={adjTarget ? [{ label: "Số tiền", value: <Money minor={adjTarget.a.amount_minor} signed /> }, { label: "Đối tác", value: d.partner ? `${d.partner.code} · ${d.partner.name}` : "" }, { label: "Người lập", value: adjTarget.a.maker?.display_name ?? "" }, { label: "Hash", value: (adjTarget.a.approval?.content_hash ?? adjTarget.a.content_hash).replace(/^sha256:/, "").slice(0, 12) }] : []}
              />
            </div>
          );
        }}
      </ApiState>
    </div>
  );
}
