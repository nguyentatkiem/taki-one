"use client";
/**
 * M15 · Xử lý trùng và tranh chấp lead: bảng nguồn đề nghị (Claim A/B), cảnh báo chưa đủ căn cứ, "Hướng xử lý" gồm đối chiếu nguồn,
 * phân công độc lập (không giao người đang tranh chấp, máy chủ kiểm lại) và ghi quyết định (lý do + revision). Không gộp khách,
 * không đổi người hưởng chỉ vì điện thoại trùng. Dữ liệu liên hệ chỉ bản che cho nhân viên có quyền.
 */
import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { FileSearch, Gavel, UserCheck } from "lucide-react";
import { Button, Drawer, Field, StatusBadge, Textarea, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { MemberPicker, Money, NoteBox, PersonLabel, RiskConfirm, SimpleTable, TimeText, VersionConflict, type MemberLite } from "@/components/common";
import { DotList, G3Card, LabelRows, type LeadCaseData } from "@/components/g3-ui";
import { api, useAction, useApi, type ApiError } from "@/lib/api";
import { useOnline, useRealtime } from "@/lib/realtime";

const OUTCOME: Record<string, { label: string; tone: "warning" | "success" | "neutral" }> = { pending: { label: "Cần kiểm tra", tone: "warning" }, winner: { label: "Được ghi nhận", tone: "success" }, not_selected: { label: "Không được chọn", tone: "neutral" } };
const COUNT = ["Không", "Một", "Hai", "Ba", "Bốn", "Năm"];

export default function LeadCasePage() {
  const { code } = useParams<{ code: string }>();
  const toast = useToast();
  const online = useOnline();
  const state = useApi<LeadCaseData>(`/lead-cases/${encodeURIComponent(code)}`);
  const [drawer, setDrawer] = React.useState(false);
  const [reviewer, setReviewer] = React.useState<MemberLite | null>(null);
  const [choice, setChoice] = React.useState<string>("");
  const [reason, setReason] = React.useState("");
  const [confirm, setConfirm] = React.useState(false);
  const [err, setErr] = React.useState<ApiError | null>(null);
  useRealtime(["lead.updated", "attribution.updated"], () => state.reload());

  const assign = useAction(async (key: string) => {
    const d = state.data!;
    setErr(null);
    try {
      const r = await api.post<{ reviewer: MemberLite }>(`/lead-cases/${d.code}/assign`, { reviewer_member_id: reviewer!.id, expected_version: d.version }, key);
      toast.push({ tone: "success", title: `Đã phân công ${r.data.reviewer?.display_name ?? ""} xét ${d.code}` });
      setReviewer(null);
      state.reload();
    } catch (e) {
      setErr(e as ApiError);
      throw e;
    }
  }, { silent: true });

  const decide = useAction(async (key: string) => {
    const d = state.data!;
    setErr(null);
    try {
      const body = choice === "none" ? { decision: "no_attribution", reason: reason.trim(), expected_version: d.version } : { decision: "award", winner_referral: choice, reason: reason.trim(), expected_version: d.version };
      const r = await api.post<{ code: string; attribution: { order_id: string; revision: number; entries: { code: string; type: string; amount_minor: string }[] } | null }>(`/lead-cases/${d.code}/decisions`, body, key);
      toast.push({ tone: "success", title: `Đã ghi quyết định ${r.data.code}`, detail: r.data.attribution ? `${r.data.attribution.order_id} revision ${r.data.attribution.revision}${r.data.attribution.entries.length ? ` · ${r.data.attribution.entries.map((e) => `${e.code} ${e.type}`).join(", ")}` : ""}` : undefined });
      setConfirm(false);
      setReason("");
      state.reload();
    } catch (e) {
      setErr(e as ApiError);
      setConfirm(false);
      throw e;
    }
  }, { silent: true });

  return (
    <ApiState state={state}>
      {(d) => {
        const chosen = d.claims.find((c) => c.referral.code === choice);
        const decideBlock = !d.can.decide ? d.can.decide_reason : !online ? "Đang ngoại tuyến: quyết định cần có mạng" : !choice ? "Chọn nguồn được ghi nhận hoặc không ghi nhận" : reason.trim().length < 5 ? "Ghi lý do tối thiểu 5 ký tự" : null;
        return (
          <div>
            <PageHeader
              code="M15"
              title="Xử lý trùng và tranh chấp lead"
              subtitle="Lead · Theo phạm vi được cấp"
              breadcrumb={[{ href: "/leads?tab=cases", label: "Trùng và tranh chấp" }, { href: `/lead-cases/${d.code}`, label: d.code }]}
              badges={<StatusBadge tone={d.state === "open" ? "warning" : "success"}>{d.state === "open" ? "Đang mở" : "Đã quyết định"}</StatusBadge>}
              actions={<Button variant="primary" size="lg" className="w-full sm:w-auto" icon={<FileSearch className="h-4 w-4" />} onClick={() => setDrawer(true)}>Xem bằng chứng</Button>}
            />
            {err ? <div className="mb-4">{err.status === 409 && (err.code === "VERSION_CONFLICT" || err.code === "ALREADY_DECIDED") ? <VersionConflict onReload={() => { setErr(null); state.reload(); }} message={err.message} /> : <NoteBox tone="warning">{err.message} (mã {err.code})</NoteBox>}</div> : null}
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
              <G3Card title={`${d.code} · ${COUNT[d.claims.length] ?? d.claims.length} nguồn đề nghị`} className="lg:col-span-2">
                <SimpleTable
                  caption={`Nguồn đề nghị của ${d.code}`}
                  head={["Nguồn", "Bằng chứng", "Tình trạng"]}
                  rows={d.claims.map((c) => [
                    <span key="a">{c.label}<span className="block text-xs font-normal text-muted">{c.partner ? `${c.partner.code} · ${c.partner.name}` : ""}</span></span>,
                    <span key="b">{c.comparison}<span className="block text-xs text-muted">{c.priority_note} · {c.referral.code} · <TimeText iso={c.referral.occurred_at} /></span></span>,
                    <StatusBadge key="c" tone={OUTCOME[c.outcome].tone}>{OUTCOME[c.outcome].label}</StatusBadge>
                  ])}
                />
                <div className="mt-6">
                  {d.state === "open" ? (
                    <NoteBox tone="warning">
                      Chưa đủ căn cứ chọn người được ghi nhận.{d.order ? <> Đơn {d.order.order_id} {d.order.earned_net === "0" ? "chưa phát sinh Earn." : <>đã ghi <Money minor={d.order.earned_net} />.</>}</> : " Hồ sơ chưa gắn đơn."}
                    </NoteBox>
                  ) : (
                    <NoteBox tone="info">
                      Đã quyết định {d.decision === "award" ? `ghi nhận ${d.winner_referral_code ?? ""}` : "không ghi nhận nguồn nào"}{d.attribution_revision ? ` · attribution revision ${d.attribution_revision}` : ""}{d.decided_at ? <> · <TimeText iso={d.decided_at} /></> : null}. Lý do: {d.decision_reason}
                    </NoteBox>
                  )}
                </div>
                <p className="mt-8 text-[15px] text-muted">{d.contact_note}</p>
              </G3Card>

              <G3Card title="Hướng xử lý">
                <DotList items={[
                  {
                    key: "compare",
                    title: "Đối chiếu nguồn",
                    detail: "Thời điểm, điều khoản, bằng chứng",
                    extra: <p className="text-xs text-muted">{d.policy ? `${d.policy.label}${d.policy.lead_protection_days !== null ? ` · bảo vệ lead ${d.policy.lead_protection_days} ngày (demo)` : ""}` : "Chưa ghim policy"}{d.order ? <> · <Link className="text-primary hover:underline" href={`/attribution/${d.order.order_id}`}>Dòng thời gian {d.order.order_id}</Link></> : null}</p>
                  },
                  {
                    key: "assign",
                    title: "Phân công độc lập",
                    detail: d.reviewer ? <>Đã giao {d.reviewer.display_name}{d.assigned_by ? ` · bởi ${d.assigned_by.display_name}` : ""}</> : "Không giao người đang tranh chấp",
                    tone: d.reviewer ? "success" : "info",
                    extra: d.can.assign ? (
                      <div className="space-y-2">
                        <MemberPicker value={reviewer} onChange={setReviewer} role="channel_manager" label="Người xét độc lập" placeholder={d.reviewer ? "Đổi người xét…" : "Chọn người xét…"} exclude={d.conflicts.map((c) => c.member_id)} />
                        <Button size="sm" icon={<UserCheck className="h-4 w-4" />} loading={assign.pending} disabledReason={!reviewer ? "Chọn người xét" : !online ? "Đang ngoại tuyến" : null} onClick={() => assign.run()}>Phân công</Button>
                        {d.conflicts.length ? <p className="text-xs text-muted">Không giao: {d.conflicts.map((c) => c.reason).join("; ")}</p> : null}
                      </div>
                    ) : null
                  },
                  {
                    key: "decide",
                    title: "Ghi quyết định",
                    detail: d.state === "open" ? "Lý do và revision được lưu" : `Đã lưu${d.attribution_revision ? ` · revision ${d.attribution_revision}` : ""}`,
                    tone: d.state === "open" ? "info" : "success",
                    extra: d.state === "open" ? (
                      d.can.decide ? (
                        <div className="space-y-3">
                          <fieldset className="space-y-2">
                            <legend className="sr-only">Nguồn được ghi nhận</legend>
                            {d.claims.map((c) => (
                              <label key={c.referral.code} className="flex min-h-11 items-center gap-2 rounded-md border border-border px-3 text-sm">
                                <input type="radio" name="winner" value={c.referral.code} checked={choice === c.referral.code} onChange={() => setChoice(c.referral.code)} className="h-4 w-4 accent-[var(--color-primary)]" />
                                <span>{c.label} · {c.partner?.code} · {c.referral.code}</span>
                              </label>
                            ))}
                            <label className="flex min-h-11 items-center gap-2 rounded-md border border-border px-3 text-sm">
                              <input type="radio" name="winner" value="none" checked={choice === "none"} onChange={() => setChoice("none")} className="h-4 w-4 accent-[var(--color-primary)]" />
                              <span>Không ghi nhận nguồn nào</span>
                            </label>
                          </fieldset>
                          <Field label="Lý do" htmlFor="lc-reason" required>
                            <Textarea id="lc-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Căn cứ đối chiếu: thời điểm, điều khoản, bằng chứng" />
                          </Field>
                          <Button variant="primary" icon={<Gavel className="h-4 w-4" />} disabledReason={decideBlock} onClick={() => setConfirm(true)}>Ghi quyết định</Button>
                        </div>
                      ) : <p className="text-xs text-muted">{d.can.decide_reason}</p>
                    ) : null
                  }
                ]} />
              </G3Card>
            </div>
            <div className="mt-4"><MetaBar meta={state.meta} onRefresh={state.reload} /></div>

            <RiskConfirm
              open={confirm}
              onClose={() => setConfirm(false)}
              onConfirm={() => decide.run()}
              loading={decide.pending}
              title={`Ghi quyết định ${d.code}`}
              confirmLabel="Ghi quyết định"
              items={[
                { label: "Kết luận", value: chosen ? `Ghi nhận ${chosen.referral.code} · ${chosen.partner?.code} · ${chosen.partner?.name}` : "Không ghi nhận nguồn nào" },
                { label: "Đơn", value: d.order ? `${d.order.order_id} · revision hiện tại ${d.order.attribution_revision ?? 0}` : "Chưa gắn đơn" },
                { label: "Phiên bản hồ sơ", value: `v${d.version}` },
                { label: "Lý do", value: <span className="font-normal">{reason}</span> }
              ]}
              note={<NoteBox tone="warning">Quyết định tạo revision attribution mới; nếu có tiền thu, hoa hồng ghi qua sổ cho người được chọn. Không gộp khách và không sửa lead của bên còn lại.</NoteBox>}
            />

            <Drawer open={drawer} onClose={() => setDrawer(false)} title={`Bằng chứng ${d.code}`}>
              <div className="space-y-5">
                <p className="text-sm text-muted">{d.signal}{d.protection_note ? ` · ${d.protection_note}` : ""}</p>
                {d.claims.map((c) => (
                  <section key={c.referral.code} className="rounded-lg border border-border p-4">
                    <p className="font-bold text-navy">{c.label} · {c.referral.code}</p>
                    <LabelRows rows={[
                      { label: "Đối tác", value: c.partner ? `${c.partner.code} · ${c.partner.name}` : "?" },
                      { label: "Tình trạng lead", value: c.referral.state_label },
                      { label: "Thời điểm giới thiệu", value: <TimeText iso={c.referral.occurred_at} /> },
                      { label: "Máy chủ nhận", value: <TimeText iso={c.referral.received_at} /> },
                      { label: "Bảo vệ tới", value: c.referral.protected_until ? <TimeText iso={c.referral.protected_until} /> : "Chưa tiếp nhận" },
                      { label: "Tại xác nhận đơn", value: c.protected_at_confirmation === null ? "Chưa gắn đơn" : c.protected_at_confirmation ? "Còn bảo vệ" : "Không còn bảo vệ" },
                      { label: "Bằng chứng", value: c.referral.evidence_ref },
                      { label: "Chấp thuận", value: c.referral.consent_ref },
                      { label: "Nhu cầu / nguồn", value: `${c.referral.need ?? ""} · ${c.referral.channel ?? ""}` },
                      ...(d.can.view_contact ? [{ label: "Liên hệ (che)", value: c.referral.contact_masked ?? "Không có" }] : [])
                    ]} />
                  </section>
                ))}
                {d.reviewer ? <PersonLabel member={d.reviewer} sub="Người xét độc lập" /> : null}
                {d.order ? <Link href={`/attribution/${d.order.order_id}`} className="inline-flex h-11 items-center rounded-md border border-border-strong px-4 text-sm font-semibold text-navy hover:bg-subtle">Mở dòng thời gian {d.order.order_id}</Link> : null}
              </div>
            </Drawer>
          </div>
        );
      }}
    </ApiState>
  );
}
