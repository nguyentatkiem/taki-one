"use client";
/**
 * M16 · Dòng thời gian ghi nhận: 4 bước (lead → coupon → click → khoá) theo thứ tự ưu tiên của policy đã ghim, bằng chứng đã xét và bị loại,
 * "Kết quả ghi nhận" (người hưởng, cơ chế, cửa sổ demo, revision). "Xem quyết định" mở lịch sử revision, yêu cầu xem xét, bằng chứng đến muộn,
 * ghi coupon sau khoá (chỉ mở xem xét, không đổi người hưởng) và quyết định thủ công (người xét độc lập, expected_revision).
 */
import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Gavel, ListChecks, TicketPercent } from "lucide-react";
import { Button, Drawer, Field, Input, Select, StatusBadge, Textarea, cn, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { NoteBox, PersonLabel, RiskConfirm, TimeText, VersionConflict } from "@/components/common";
import { EligibleBadge, G3Card, LabelRows, StepBadge, kindLabel, type AttributionData, type EvidenceView } from "@/components/g3-ui";
import { api, qs, useAction, useApi, useUrlState, type ApiError } from "@/lib/api";
import { useOnline, useRealtime } from "@/lib/realtime";

function EvidenceLine({ e }: { e: EvidenceView }) {
  return (
    <li className="flex flex-col gap-1 rounded-md bg-subtle px-3 py-2 text-sm sm:flex-row sm:items-start sm:justify-between">
      <span className="min-w-0">
        <span className="font-semibold text-navy">{kindLabel(e.kind)} {e.id}</span>
        {e.partner ? <span className="text-muted"> · {e.partner.code}</span> : null}
        {e.reason ? <span className="block text-xs text-muted">{e.reason}</span> : null}
        {e.occurred_at ? <span className="block text-xs text-muted">Phát sinh <TimeText iso={e.occurred_at} />{e.received_at && e.received_at !== e.occurred_at ? <> · nhận <TimeText iso={e.received_at} /></> : null}</span> : null}
      </span>
      <span className="shrink-0"><EligibleBadge e={e} /></span>
    </li>
  );
}

export default function AttributionPage() {
  const { order } = useParams<{ order: string }>();
  const toast = useToast();
  const online = useOnline();
  const [f, setF] = useUrlState({ line: "" });
  const state = useApi<AttributionData>(`/attribution/${encodeURIComponent(order)}${qs({ line: f.line })}`);
  const [drawer, setDrawer] = React.useState(false);
  const [err, setErr] = React.useState<ApiError | null>(null);
  const [coupon, setCoupon] = React.useState({ code: "", reason: "" });
  const [winner, setWinner] = React.useState<string>("");
  const [refs, setRefs] = React.useState<string[]>([]);
  const [reason, setReason] = React.useState("");
  const [confirm, setConfirm] = React.useState(false);
  const [lateReason, setLateReason] = React.useState("");
  useRealtime(["attribution.updated", "commission.updated", "lead.updated"], () => state.reload());

  const claim = useAction(async (key: string) => {
    const d = state.data!;
    setErr(null);
    try {
      const r = await api.post<{ review: { code: string }; message: string }>(`/orders/${encodeURIComponent(d.order_id)}/coupon-claims`, { coupon_code: coupon.code.trim().toUpperCase(), reason: coupon.reason.trim(), ...(d.lines.length > 1 ? { line_id: d.line.line_id } : {}) }, key);
      toast.push({ tone: "success", title: `Đã mở yêu cầu xem xét ${r.data.review.code}`, detail: r.data.message });
      setCoupon({ code: "", reason: "" });
      state.reload();
    } catch (e) {
      setErr(e as ApiError);
      throw e;
    }
  }, { silent: true });

  const openLate = useAction(async (key: string, evidenceRef: string) => {
    const d = state.data!;
    setErr(null);
    try {
      const r = await api.post<{ review: { code: string } }>(`/orders/${encodeURIComponent(d.order_id)}/attribution-reviews`, { evidence_ref: evidenceRef, reason: lateReason.trim(), ...(d.lines.length > 1 ? { line_id: d.line.line_id } : {}) }, key);
      toast.push({ tone: "success", title: `Đã mở yêu cầu xem xét ${r.data.review.code}`, detail: "Không tự đổi quyết định đã khoá" });
      setLateReason("");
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
      const r = await api.post<{ revision: number; state_label: string; entries: { code: string; type: string }[] }>(`/attributions/${encodeURIComponent(d.line.line_id)}/decisions`, { winner_id: winner === "none" ? null : winner, evidence_refs: refs, reason: reason.trim(), expected_revision: d.can.expected_revision }, key);
      toast.push({ tone: "success", title: `Đã ghi revision ${r.data.revision}: ${r.data.state_label}`, detail: r.data.entries.length ? `Bút toán ${r.data.entries.map((e) => `${e.code} ${e.type}`).join(", ")}` : "Không phát sinh bút toán" });
      setConfirm(false);
      setReason("");
      setRefs([]);
      setWinner("");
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
        const cur = d.current;
        const badgeTone = cur?.state === "locked" ? "success" : cur?.state === "pending_review" || cur?.state === "risk_review" ? "warning" : "neutral";
        const candidate = d.candidates.find((c) => c.partner?.id === winner);
        const decideBlock = !d.can.decide ? d.can.decide_reason : !online ? "Đang ngoại tuyến: quyết định cần có mạng" : !winner ? "Chọn người hưởng hoặc không ghi nhận" : winner !== "none" && !refs.length ? "Chọn ít nhất một bằng chứng của người hưởng" : reason.trim().length < 5 ? "Ghi lý do tối thiểu 5 ký tự" : null;
        return (
          <div>
            <PageHeader
              code="M16"
              title="Dòng thời gian ghi nhận"
              subtitle="Lead · Theo phạm vi được cấp"
              breadcrumb={[{ href: "/orders", label: "Đơn hàng từ đối tác" }, { href: `/orders/${d.order_id}`, label: d.order_id }, { href: `/attribution/${d.order_id}`, label: "Ghi nhận" }]}
              actions={<Button variant="primary" size="lg" className="w-full sm:w-auto" icon={<ListChecks className="h-4 w-4" />} onClick={() => setDrawer(true)}>Xem quyết định</Button>}
            />
            {d.lines.length > 1 ? (
              <div className="mb-4 max-w-xs">
                <Select aria-label="Chọn dòng hàng" className="h-11" value={d.line.line_id} onChange={(e) => setF({ line: e.target.value })}>
                  {d.lines.map((l) => <option key={l.id} value={l.id}>Dòng {l.line_no} · {l.id}</option>)}
                </Select>
              </div>
            ) : null}
            {err ? <div className="mb-4">{err.status === 409 && err.code === "VERSION_CONFLICT" ? <VersionConflict onReload={() => { setErr(null); state.reload(); }} message={err.message} /> : <NoteBox tone="warning">{err.message} (mã {err.code})</NoteBox>}</div> : null}
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
              <G3Card title={`${d.order_id} · Quyết định theo ${d.policy?.label ?? "policy chưa ghim"}`} className="lg:col-span-2">
                <ol className="space-y-4">
                  {d.steps.map((s) => (
                    <li key={s.no} className={cn("rounded-xl border p-4 md:p-5", s.status === "winner" ? "border-primary/40" : s.status === "tie" ? "border-warning/50" : "border-border")}>
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <p className="text-base font-bold text-navy md:text-lg">{s.no} · {s.title}</p>
                        <StepBadge status={s.status} />
                      </div>
                      <p className="mt-2 text-sm text-muted">{s.summary}</p>
                      {s.evidence.length ? <ul className="mt-3 space-y-2">{s.evidence.map((e) => <EvidenceLine key={e.id} e={e} />)}</ul> : null}
                    </li>
                  ))}
                </ol>
              </G3Card>
              <G3Card title="Kết quả ghi nhận">
                {cur ? (
                  <>
                    <StatusBadge tone={badgeTone} icon={false} className="px-2.5 py-1 uppercase">{cur.state_label}{cur.demo ? " · Demo" : ""}</StatusBadge>
                    <div className="mt-4">
                      <LabelRows rows={[
                        { label: "Người hưởng", value: cur.winner ? `${cur.winner.code} · ${cur.winner.name}` : cur.state === "pending_review" ? "Chưa chọn (chờ xem xét)" : "Không có" },
                        { label: "Cơ chế", value: cur.rule_label },
                        { label: "Cửa sổ demo", value: cur.window ?? "Không áp dụng" },
                        { label: "Revision", value: cur.revision }
                      ]} />
                    </div>
                  </>
                ) : <p className="text-sm text-muted">Chưa có quyết định attribution cho dòng này.</p>}
                <div className="mt-6"><NoteBox tone="info">{d.note}</NoteBox></div>
                {d.reviews.some((r) => r.state === "open") ? <p className="mt-3 text-sm font-semibold text-warning">{d.reviews.filter((r) => r.state === "open").length} yêu cầu xem xét đang chờ người xét độc lập</p> : null}
                {d.lead_case ? <p className="mt-2 text-sm">Hồ sơ tranh chấp: <Link href={`/lead-cases/${d.lead_case.code}`} className="font-semibold text-primary hover:underline">{d.lead_case.code}</Link></p> : null}
                <p className="mt-2 text-sm"><Link href={`/orders/${d.order_id}/calculation`} className="text-primary hover:underline">Xem cách tính hoa hồng</Link></p>
              </G3Card>
            </div>
            <div className="mt-4"><MetaBar meta={state.meta} onRefresh={state.reload} /></div>

            <Drawer open={drawer} onClose={() => setDrawer(false)} title={`Quyết định ${d.order_id}`} width={640}>
              <div className="space-y-6">
                <section>
                  <h3 className="mb-2 font-bold text-navy">Lịch sử revision (bất biến)</h3>
                  <ol className="space-y-2">
                    {d.revisions.slice().reverse().map((r) => (
                      <li key={r.revision} className="rounded-lg border border-border p-3 text-sm">
                        <p className="font-semibold text-navy">Revision {r.revision} · {r.state_label} · {r.rule_label}{r.winner ? ` · ${r.winner.code}` : ""}</p>
                        <p className="text-xs text-muted"><TimeText iso={r.decided_at} /> · {r.decided_by?.display_name ?? "Hệ thống"} · {r.evidence_count} bằng chứng đã xét{r.supersedes ? ` · thay revision ${r.supersedes}` : ""}</p>
                        {r.reason ? <p className="mt-1 text-sm text-navy">{r.reason}</p> : null}
                      </li>
                    ))}
                  </ol>
                </section>

                <section>
                  <h3 className="mb-2 font-bold text-navy">Yêu cầu xem xét</h3>
                  {d.reviews.length ? (
                    <ul className="space-y-2">
                      {d.reviews.map((r) => (
                        <li key={r.code} className="rounded-lg border border-border p-3 text-sm">
                          <div className="flex flex-wrap items-center justify-between gap-2"><span className="font-semibold text-navy">{r.code} · đề nghị {r.requested_partner?.code ?? "?"}</span><StatusBadge tone={r.state === "open" ? "warning" : r.state === "resolved" ? "success" : "neutral"}>{r.state === "open" ? "Chờ người xét" : r.outcome ?? r.state}</StatusBadge></div>
                          <p className="mt-1 text-muted">{r.reason}</p>
                          <p className="text-xs text-muted">Bằng chứng: {r.evidence.map((e) => e.id).join(", ")} · mở bởi {r.created_by?.display_name ?? "?"} · <TimeText iso={r.created_at} /></p>
                        </li>
                      ))}
                    </ul>
                  ) : <p className="text-sm text-muted">Chưa có yêu cầu xem xét.</p>}
                </section>

                <section>
                  <h3 className="mb-2 font-bold text-navy">Bằng chứng đến muộn</h3>
                  {d.late_evidence.length ? (
                    <ul className="space-y-2">
                      {d.late_evidence.map((e) => (
                        <li key={e.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3 text-sm">
                          <span>{kindLabel(e.kind)} {e.id} · {e.partner?.code ?? "?"}<span className="block text-xs text-muted">Phát sinh <TimeText iso={e.occurred_at} /> · nhận <TimeText iso={e.received_at} /></span></span>
                          {e.has_review ? <StatusBadge tone="warning">Đã mở xem xét</StatusBadge> : <Button size="sm" loading={openLate.pending} disabledReason={!d.can.claim ? "Cần quyền mở yêu cầu xem xét" : lateReason.trim().length < 5 ? "Ghi lý do bên dưới (tối thiểu 5 ký tự)" : null} onClick={() => openLate.run(e.id)}>Mở yêu cầu xem xét</Button>}
                        </li>
                      ))}
                      <li><Field label="Lý do mở xem xét" htmlFor="late-reason"><Input id="late-reason" value={lateReason} onChange={(e) => setLateReason(e.target.value)} placeholder="Nguồn tới muộn sau khi khoá" /></Field></li>
                    </ul>
                  ) : <p className="text-sm text-muted">Không có bằng chứng đến muộn cho khách của đơn này.</p>}
                </section>

                <section className="rounded-lg border border-border p-4">
                  <h3 className="mb-1 flex items-center gap-2 font-bold text-navy"><TicketPercent className="h-4 w-4" aria-hidden />Ghi coupon gắn sau khoá</h3>
                  <p className="mb-3 text-sm text-muted">Chỉ mở yêu cầu xem xét; không đổi người hưởng đã khoá.</p>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="Mã coupon" htmlFor="cp-code"><Input id="cp-code" value={coupon.code} onChange={(e) => setCoupon((c) => ({ ...c, code: e.target.value }))} placeholder="Ví dụ mã của đối tác" /></Field>
                    <Field label="Lý do" htmlFor="cp-reason"><Input id="cp-reason" value={coupon.reason} onChange={(e) => setCoupon((c) => ({ ...c, reason: e.target.value }))} placeholder="Nguồn thông tin coupon" /></Field>
                  </div>
                  <Button className="mt-3" loading={claim.pending} disabledReason={!d.can.claim ? "Cần quyền mở yêu cầu xem xét" : !online ? "Đang ngoại tuyến" : coupon.code.trim().length < 2 ? "Nhập mã coupon" : coupon.reason.trim().length < 5 ? "Ghi lý do tối thiểu 5 ký tự" : null} onClick={() => claim.run()}>Mở yêu cầu xem xét</Button>
                </section>

                <section className="rounded-lg border border-border p-4">
                  <h3 className="mb-1 flex items-center gap-2 font-bold text-navy"><Gavel className="h-4 w-4" aria-hidden />Quyết định attribution</h3>
                  {d.can.decide ? (
                    <div className="space-y-3">
                      <Field label="Người hưởng" htmlFor="ad-winner">
                        <Select id="ad-winner" className="h-11" value={winner} onChange={(e) => { setWinner(e.target.value); setRefs([]); }}>
                          <option value="">Chọn…</option>
                          {d.candidates.filter((c) => c.partner).map((c) => <option key={c.partner!.id} value={c.partner!.id}>{c.partner!.code} · {c.partner!.name}</option>)}
                          <option value="none">Không ghi nhận (NoAttribution)</option>
                        </Select>
                      </Field>
                      {candidate ? (
                        <fieldset className="space-y-2">
                          <legend className="text-sm font-semibold text-navy">Bằng chứng làm căn cứ</legend>
                          {candidate.evidence.map((e) => (
                            <label key={e.id} className="flex min-h-11 items-start gap-2 rounded-md border border-border px-3 py-2 text-sm">
                              <input type="checkbox" className="mt-1 h-4 w-4 accent-[var(--color-primary)]" checked={refs.includes(e.id)} onChange={() => setRefs((r) => (r.includes(e.id) ? r.filter((x) => x !== e.id) : [...r, e.id]))} />
                              <span>{kindLabel(e.kind)} {e.id}{e.late ? " · đến muộn" : ""}<span className="block text-xs text-muted">{e.reason ?? ""}</span></span>
                            </label>
                          ))}
                        </fieldset>
                      ) : null}
                      <Field label="Lý do" htmlFor="ad-reason" required><Textarea id="ad-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
                      <Button variant="primary" icon={<Gavel className="h-4 w-4" />} disabledReason={decideBlock} onClick={() => setConfirm(true)}>Ghi quyết định</Button>
                    </div>
                  ) : <p className="text-sm text-muted">{d.can.decide_reason}</p>}
                  {d.conflicts.length ? <p className="mt-3 text-xs text-muted">Không độc lập: {d.conflicts.map((c) => `${"display_name" in c.member ? c.member.display_name : c.member.id} (${c.reason})`).join("; ")}</p> : null}
                </section>
                {cur?.decided_by ? <PersonLabel member={cur.decided_by} sub="Người quyết định revision hiện hành" /> : null}
              </div>
            </Drawer>

            <RiskConfirm
              open={confirm}
              onClose={() => setConfirm(false)}
              onConfirm={() => decide.run()}
              loading={decide.pending}
              title={`Quyết định attribution ${d.line.line_id}`}
              confirmLabel="Ghi revision mới"
              items={[
                { label: "Người hưởng", value: winner === "none" ? "Không ghi nhận" : candidate?.partner ? `${candidate.partner.code} · ${candidate.partner.name}` : "?" },
                { label: "Bằng chứng", value: refs.join(", ") || "Không" },
                { label: "Revision", value: `${d.can.expected_revision} → ${d.can.expected_revision + 1}` },
                { label: "Lý do", value: <span className="font-normal">{reason}</span> }
              ]}
              note={<NoteBox tone="warning">Đổi người hưởng sẽ đảo phần đã ghi cho người cũ rồi ghi mới qua sổ; khoản đang giữ cho lệnh chi phải xử lý trước. Một cơ sở doanh thu không trả hai lần.</NoteBox>}
            />
          </div>
        );
      }}
    </ApiState>
  );
}
