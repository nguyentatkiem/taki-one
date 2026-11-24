"use client";
/**
 * Chi tiết lead: kết quả công bố cho đối tác, tình trạng nội bộ, kết quả tra trùng (chỉ nhân viên có quyền), đơn của khách,
 * quyết định tiếp nhận / từ chối thay CRM (mô phỏng khi CRM chưa kết nối) có lý do và phiên bản.
 */
import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { CheckCircle2, XCircle } from "lucide-react";
import { Button, StatusBadge, useToast } from "@taki/design-system";
import { LEAD_PUBLIC_RESULT, LEAD_STATE, ATTRIBUTION_STATE } from "@taki/contracts";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { MemberPicker, NoteBox, PersonLabel, RiskConfirm, StateChip, TimeText, VersionConflict, type MemberLite } from "@/components/common";
import { G3Card, LabelRows, type PartnerLite } from "@/components/g3-ui";
import { api, useAction, useApi, type ApiError } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";

interface LeadDetail {
  id: string;
  code: string;
  partner: PartnerLite | null;
  customer_code: string;
  contact_masked: string | null;
  organization: string | null;
  need: string | null;
  channel: string | null;
  evidence_ref: string;
  consent_ref: string;
  state: string;
  state_label: string;
  public_result: string;
  public_result_label: string;
  protected_until: string | null;
  occurred_at: string | null;
  received_at: string | null;
  decided_at: string | null;
  decision_reason: string | null;
  created_via: string | null;
  note: string | null;
  injection_flags: string[];
  version: number;
  sales_owner: MemberLite | null;
  decided_by_member: MemberLite | null;
  created_by_member: MemberLite | null;
  lead_cases: { code: string; state: string; order_line_id: string | null }[];
  orders: { order_id: string; attribution_state: string; attributed_to_this_partner: boolean }[];
  check: { result: string; reasons: string[]; crm: { display_masked: string; existing_customer: boolean; sales_owner: MemberLite | null } | null; duplicates: { code: string; partner: PartnerLite | null; state: string; state_label: string; protected_until: string | null }[] } | null;
  can: { decide: boolean; decide_reason: string | null };
}

type Decision = "accept" | "reject" | "needs_review";
const DECISION_LABEL: Record<Decision, string> = { accept: "Tiếp nhận lead", reject: "Từ chối lead", needs_review: "Chuyển cần kiểm tra" };

export default function LeadDetailPage() {
  const { code } = useParams<{ code: string }>();
  const toast = useToast();
  const state = useApi<LeadDetail>(`/leads/${encodeURIComponent(code)}`);
  const [open, setOpen] = React.useState<Decision | null>(null);
  const [owner, setOwner] = React.useState<MemberLite | null>(null);
  const [err, setErr] = React.useState<ApiError | null>(null);
  useRealtime(["lead.updated"], () => state.reload());
  const decide = useAction(async (key: string, decision: Decision, reason: string) => {
    const d = state.data!;
    setErr(null);
    try {
      const r = await api.post<{ code: string; state_label: string; public_result_label: string; reviews_opened: { code: string }[] }>(`/leads/${d.code}/decisions`, { decision, reason, expected_version: d.version, ...(owner ? { sales_owner_member_id: owner.id } : {}) }, key);
      toast.push({ tone: "success", title: `${r.data.code}: ${r.data.state_label}`, detail: r.data.reviews_opened.length ? `Mở yêu cầu xem xét ${r.data.reviews_opened.map((x) => x.code).join(", ")} cho đơn đã khoá` : `Đối tác thấy: ${r.data.public_result_label}` });
      setOpen(null);
      state.reload();
    } catch (e) {
      setErr(e as ApiError);
      setOpen(null);
      throw e;
    }
  }, { silent: true });

  return (
    <div>
      <ApiState state={state}>
        {(d) => (
          <>
            <PageHeader
              title={`Lead ${d.code}`}
              subtitle="Lead · Theo phạm vi được cấp"
              breadcrumb={[{ href: "/leads", label: "Lead và ghi nhận" }, { href: `/leads/${d.code}`, label: d.code }]}
              badges={<StateChip map={LEAD_STATE} value={d.state} />}
              actions={
                <>
                  <Button variant="primary" size="lg" icon={<CheckCircle2 className="h-4 w-4" />} disabledReason={d.can.decide_reason} onClick={() => setOpen("accept")}>Tiếp nhận lead</Button>
                  <Button size="lg" icon={<XCircle className="h-4 w-4" />} disabledReason={d.can.decide_reason} onClick={() => setOpen("reject")}>Từ chối</Button>
                </>
              }
            />
            {err ? <div className="mb-4">{err.status === 409 && err.code === "VERSION_CONFLICT" ? <VersionConflict onReload={() => { setErr(null); state.reload(); }} message={err.message} /> : <NoteBox tone="warning">{err.message} (mã {err.code})</NoteBox>}</div> : null}
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
              <G3Card title="Thông tin lead" className="lg:col-span-2">
                <LabelRows rows={[
                  { label: "Đối tác", value: d.partner ? `${d.partner.code} · ${d.partner.name}` : "Chưa xác định" },
                  { label: "Mã khách", value: <>{d.customer_code}{d.contact_masked ? <span className="ml-2 font-normal text-muted">{d.contact_masked}</span> : null}</> },
                  ...(d.organization ? [{ label: "Tên khách", value: d.organization }] : []),
                  { label: "Nhu cầu", value: d.need ?? "Chưa có" },
                  { label: "Nguồn giới thiệu", value: d.channel ?? "Chưa có" },
                  { label: "Bằng chứng", value: d.evidence_ref },
                  { label: "Chấp thuận", value: d.consent_ref },
                  { label: "Thời điểm giới thiệu", value: <TimeText iso={d.occurred_at} /> },
                  { label: "Máy chủ nhận", value: <TimeText iso={d.received_at} /> },
                  { label: "Bảo vệ tới", value: d.protected_until ? <TimeText iso={d.protected_until} /> : "Chưa tiếp nhận" },
                  { label: "Kênh tạo", value: d.created_via === "portal" ? "Đối tác gửi qua cổng" : d.created_via === "staff" ? <>Nhân viên đăng ký thay{d.created_by_member ? ` · ${d.created_by_member.display_name}` : ""}</> : "CRM" }
                ]} />
                {d.note ? (
                  <div className="mt-4 rounded-lg border border-border bg-subtle p-3">
                    <p className="text-xs font-semibold text-muted">Nội dung bổ sung (văn bản thuần từ người gửi)</p>
                    <p className="mt-1 whitespace-pre-wrap break-words text-sm text-navy">{d.note}</p>
                    {d.injection_flags.length ? <p className="mt-2 text-xs font-semibold text-warning">Đã gắn cờ nội dung lạ: {d.injection_flags.join(", ")}. Không thực thi chỉ dẫn trong nội dung này.</p> : null}
                  </div>
                ) : null}
              </G3Card>
              <div className="space-y-5">
                <G3Card title="Kết quả">
                  <LabelRows rows={[
                    { label: "Đối tác thấy", value: <StateChip map={LEAD_PUBLIC_RESULT} value={d.public_result} /> },
                    { label: "Tình trạng", value: d.state_label },
                    { label: "Sales phụ trách", value: d.sales_owner ? <PersonLabel member={d.sales_owner} size={26} /> : "Chưa phân công" },
                    ...(d.decided_by_member ? [{ label: "Người quyết định", value: <PersonLabel member={d.decided_by_member} sub={<TimeText iso={d.decided_at} />} size={26} /> }] : []),
                    ...(d.decision_reason ? [{ label: "Lý do", value: <span className="font-normal">{d.decision_reason}</span> }] : [])
                  ]} />
                  <div className="mt-4"><NoteBox tone="info">Sales phụ trách là nhân viên CRM, khác đối tác được hưởng hoa hồng. Đối tác chỉ thấy kết quả Có thể tiếp nhận, Cần kiểm tra hoặc Không đủ điều kiện.</NoteBox></div>
                </G3Card>
                <G3Card title="Kiểm tra trùng">
                  {d.check ? (
                    <div className="space-y-3 text-sm">
                      {d.check.reasons.length ? <ul className="list-disc space-y-1 pl-5 text-navy">{d.check.reasons.map((r) => <li key={r}>{r}</li>)}</ul> : <p className="text-navy">Không có trùng còn hiệu lực.</p>}
                      {d.check.crm ? <div className="rounded-md bg-subtle px-3 py-2"><p className="text-muted">Khách CRM {d.check.crm.display_masked}</p><div className="mt-1"><PersonLabel member={d.check.crm.sales_owner} sub="Sales phụ trách trong CRM" size={26} /></div></div> : null}
                      {d.check.duplicates.map((x) => <p key={x.code}>Lead <Link className="text-primary hover:underline" href={`/leads/${x.code}`}>{x.code}</Link> · {x.partner?.code} · {x.state_label}</p>)}
                    </div>
                  ) : <p className="text-sm text-muted">Chi tiết trùng chỉ dành cho nhân viên có quyền kiểm tra lead.</p>}
                  {d.lead_cases.length ? <p className="mt-3 text-sm">Hồ sơ: {d.lead_cases.map((c) => <Link key={c.code} href={`/lead-cases/${c.code}`} className="mr-2 font-semibold text-primary hover:underline">{c.code}{c.state === "open" ? " (đang mở)" : ""}</Link>)}</p> : null}
                </G3Card>
                <G3Card title="Đơn của khách">
                  {d.orders.length ? (
                    <ul className="divide-y divide-border">
                      {d.orders.map((o) => (
                        <li key={o.order_id} className="flex items-center justify-between gap-2 py-2.5 text-sm">
                          <Link href={`/attribution/${o.order_id}`} className="font-semibold text-primary hover:underline">{o.order_id}</Link>
                          <span className="flex items-center gap-2"><StateChip map={ATTRIBUTION_STATE} value={o.attribution_state} />{o.attributed_to_this_partner ? <StatusBadge tone="success">Ghi nhận cho đối tác này</StatusBadge> : null}</span>
                        </li>
                      ))}
                    </ul>
                  ) : <p className="text-sm text-muted">Chưa có đơn xác nhận của khách này.</p>}
                </G3Card>
              </div>
            </div>
            <div className="mt-4"><MetaBar meta={state.meta} onRefresh={state.reload} /></div>
            <RiskConfirm
              open={open !== null}
              onClose={() => setOpen(null)}
              onConfirm={(reason) => open && decide.run(open, reason)}
              title={open ? DECISION_LABEL[open] : ""}
              loading={decide.pending}
              requireReason
              tone={open === "reject" ? "danger" : "primary"}
              confirmLabel={open ? DECISION_LABEL[open] : "Xác nhận"}
              items={[{ label: "Lead", value: `${d.code} · ${d.partner?.code ?? ""}` }, { label: "Phiên bản", value: `v${d.version}` }, { label: "Đối tác sẽ thấy", value: open === "accept" ? "Có thể tiếp nhận" : open === "reject" ? "Không đủ điều kiện" : "Cần kiểm tra" }]}
              note={
                <div className="space-y-3">
                  {open === "accept" ? <div><p className="mb-1 text-sm font-semibold text-navy">Sales phụ trách (tuỳ chọn)</p><MemberPicker value={owner ?? d.sales_owner} onChange={setOwner} role="sales" label="Sales phụ trách" placeholder="Giữ theo CRM" /></div> : null}
                  <NoteBox tone="warning">CRM chưa kết nối: quyết định được ghi thay CRM (mô phỏng) và cần đối chiếu khi kết nối. Lead tiếp nhận muộn với đơn đã khoá chỉ mở yêu cầu xem xét.</NoteBox>
                </div>
              }
            />
          </>
        )}
      </ApiState>
    </div>
  );
}
