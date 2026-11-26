"use client";
/**
 * M16 Hồ sơ DNA và bằng chứng: tuyên bố, mã, nguồn (mở qua GET /source/:anchor_id; che khi ngoài quyền), phạm vi, hiệu lực, xác nhận, rà soát.
 * "Đề nghị cập nhật" không sửa tuyên bố: kèm xem trước ảnh hưởng tới SOP, mẫu nội dung, gói agent (không sửa hàng loạt).
 * Xác nhận: chủ sở hữu DNA + xác thực lại + nguồn/bằng chứng. Mâu thuẫn chuyển hàng xử lý của chủ sở hữu.
 */
import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { FilePlus2, GitCompareArrows, PencilLine, ShieldCheck, XCircle } from "lucide-react";
import { AuditTimeline, Button, Card, ConfirmDialog, Field, Input, KeyValue, Modal, Notice, Select, Textarea, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { DemoDataBadge, MissingList, NoteBox, PersonLabel, RiskConfirm, TimeText, VersionConflict, useStepUp, type MemberLite } from "@/components/common";
import { AnchorPicker, ConflictList, ImpactPanel, LabelChip, SourceDrawer, SourceLine, type AnswerView, type ConflictView, type Labelled, type StatementView } from "@/components/g3-dna";
import { api, useAction, useApi, type ApiError } from "@/lib/api";
import { useOnline, useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";
import { dmy } from "@/lib/format";

type Allow = { allowed: boolean; reason: string | null };
interface ChangeRequestView { id: string; code: string; kind: string; proposed_claim: string | null; reason: string; evidence: string | null; impact_total: number | null; status: Labelled; owner: MemberLite | null; requested_by: MemberLite | null; decided_by: MemberLite | null; decided_at: string | null; decision_reason: string | null; result_statement_id: string | null; created_at: string; version: number; can_decide: boolean }
interface StatementDetail {
  statement: StatementView;
  effective: { from: string | null; review_due_at: string | null; review_overdue: boolean; label: string };
  conflicts: ConflictView[];
  change_requests: ChangeRequestView[];
  answers: AnswerView[];
  successors: { id: string; code: string; status: Labelled }[];
  history: { id: string; actor_name: string | null; action: string; summary: string; reason: string | null; outcome: string; occurred_at: string }[] | null;
  actions: Record<"verify" | "reject" | "add_evidence" | "change_request" | "report_conflict", Allow>;
  verification_missing: { key: string; label: string }[];
  demo_note: string | null;
}

const KIND_LABEL: Record<string, string> = { update: "Cập nhật nội dung", clarify: "Làm rõ phạm vi/diễn đạt", retire: "Ngừng dùng" };

function addDaysIso(d: string, n: number) {
  return new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

export default function StatementPage() {
  const { id } = useParams<{ id: string }>();
  const toast = useToast();
  const online = useOnline();
  const { session } = useSession();
  const state = useApi<StatementDetail>(`/dna/statements/${encodeURIComponent(id)}`);
  useRealtime(["dna.updated", "resync"], () => state.reload());
  const { ensure, dialog } = useStepUp();
  const [src, setSrc] = React.useState<string | null>(null);
  const [modal, setModal] = React.useState<null | "change" | "verify" | "evidence" | "conflict" | "reject">(null);
  const [stale, setStale] = React.useState(false);
  const [err, setErr] = React.useState<ApiError | null>(null);
  // Đề nghị cập nhật
  const [kind, setKind] = React.useState("update");
  const [proposed, setProposed] = React.useState("");
  const [reason, setReason] = React.useState("");
  // Bằng chứng
  const [evidence, setEvidence] = React.useState("");
  const [anchor, setAnchor] = React.useState("");
  // Xác nhận
  const today = (session?.now ?? new Date().toISOString()).slice(0, 10);
  const [due, setDue] = React.useState(addDaysIso(today, 180));
  // Đồng hồ demo lấy từ phiên: đặt lại hạn rà soát mặc định (180 ngày) khi phiên tải xong
  React.useEffect(() => { setDue(addDaysIso(today, 180)); }, [today]);
  // Báo mâu thuẫn
  const [other, setOther] = React.useState("");
  const [note, setNote] = React.useState("");
  const d = state.data;
  const peers = useApi<StatementView[]>(modal === "conflict" && d ? `/dna/statements?pillar=${encodeURIComponent(d.statement.pillar)}&limit=200` : null);

  const close = () => { setModal(null); setErr(null); };
  const handle = (e: ApiError | null) => {
    if (!e) return;
    if (e.code === "VERSION_CONFLICT") setStale(true);
    setErr(e);
  };
  const changeReq = useAction(async (key: string) => api.post(`/dna/statements/${d!.statement.id}/change-request`, { kind, proposed_claim: proposed.trim() || undefined, reason: reason.trim() }, key), { silent: true });
  const verify = useAction(async (key: string, note: string) => api.post<{ status: Labelled; conflict?: { id: string; code: string } }>(`/dna/statements/${d!.statement.id}/verify`, { expected_version: d!.statement.version, review_due_at: due, note: note || undefined }, key), { silent: true });
  const addEv = useAction(async (key: string) => api.post(`/dna/statements/${d!.statement.id}/evidence`, { evidence: evidence.trim() || undefined, source_anchor_id: anchor || undefined, expected_version: d!.statement.version }, key), { silent: true });
  const report = useAction(async (key: string) => api.post(`/conflicts`, { topic: `${d!.statement.field_label ?? d!.statement.pillar_name ?? "DNA"} · ${d!.statement.scope_label}`, scope_label: d!.statement.scope_label, statement_ids: [d!.statement.id, other], note: note.trim() }, key), { silent: true });
  const reject = useAction(async (key: string, r: string) => api.post(`/dna/statements/${d!.statement.id}/reject`, { reason: r, expected_version: d!.statement.version }, key), { silent: true });
  const decide = useAction(async (key: string, cr: ChangeRequestView, decision: "accept" | "reject", r: string) => api.post<{ new_statement: { id: string; code: string } | null }>(`/dna/change-requests/${cr.id}/decide`, { decision, reason: r, expected_version: cr.version }, key), { silent: true });
  const [decideFor, setDecideFor] = React.useState<{ cr: ChangeRequestView; decision: "accept" | "reject" } | null>(null);
  React.useEffect(() => handle(changeReq.error), [changeReq.error]);
  React.useEffect(() => handle(verify.error), [verify.error]);
  React.useEffect(() => handle(addEv.error), [addEv.error]);
  React.useEffect(() => handle(report.error), [report.error]);
  React.useEffect(() => handle(reject.error), [reject.error]);
  React.useEffect(() => { if (decide.error) toast.push({ tone: "danger", title: decide.error.message, detail: `Mã ${decide.error.code}` }); }, [decide.error, toast]);

  const done = (title: string, detail?: string) => { toast.push({ tone: "success", title, detail }); close(); state.reload(); };
  const offline = online ? null : "Mất mạng: không xếp hàng thao tác, thử lại khi có mạng";

  return (
    <>
      <PageHeader
        code="M16"
        title="Hồ sơ DNA và bằng chứng"
        subtitle="Tuyên bố · Theo quyền được cấp"
        breadcrumb={[{ href: "/dna", label: "DNA doanh nghiệp" }, ...(d ? [{ href: `/dna/pillars/${d.statement.pillar}`, label: d.statement.pillar_name ?? d.statement.pillar }, { href: `/dna/statements/${d.statement.id}`, label: d.statement.code }] : [])]}
        badges={<DemoDataBadge show={Boolean(session?.current?.tenant.is_demo)} />}
        actions={d ? (
          <>
            <Button icon={<ShieldCheck className="h-4 w-4" />} disabledReason={offline ?? (d.actions.verify.allowed ? null : d.actions.verify.reason)} onClick={() => ensure(() => setModal("verify"))}>Xác nhận</Button>
            <Button variant="primary" className="w-full md:w-auto" icon={<PencilLine className="h-4 w-4" />} disabledReason={offline ?? (d.actions.change_request.allowed ? null : d.actions.change_request.reason)} onClick={() => { setKind("update"); setProposed(d.statement.claim); setReason(""); setModal("change"); }}>Đề nghị cập nhật</Button>
          </>
        ) : null}
      />
      <ApiState state={state}>
        {(d) => {
          const s = d.statement;
          return (
            <div className="space-y-5">
              {stale ? <VersionConflict onReload={() => { setStale(false); state.reload(); }} message="Tuyên bố đã thay đổi sau khi bạn mở. Thao tác chưa được ghi; tải bản mới rồi quyết định lại." /> : null}
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_400px]">
                <Card title="Tuyên bố DNA đang xem" actions={<LabelChip v={s.status} />}>
                  <KeyValue items={[
                    { label: "Tuyên bố", value: <span className="text-base">{s.claim}</span> },
                    { label: "Mã", value: s.code },
                    { label: "Nguồn", value: <SourceLine source={s.source} onOpen={setSrc} empty={s.evidence ? "Chưa gắn tài liệu" : "Chưa có nguồn"} /> },
                    { label: "Bằng chứng", value: s.evidence_masked ? "Đã che theo quyền" : s.evidence ?? "Chưa bổ sung" },
                    { label: "Áp dụng", value: <>{s.scope_label}{s.layer_name ? <span className="block text-xs font-normal text-muted">Tầng {s.layer_name}{s.field_label ? ` · trường ${s.field_label}` : ""}</span> : null}</> },
                    { label: "Trụ cột · câu hỏi", value: <>{s.pillar_name}{s.question ? <span className="block text-xs font-normal text-muted">{s.question}</span> : null}</> },
                    { label: "Hiệu lực", value: s.status.key === "verified" ? <>Từ <TimeText iso={s.verified_at} withDate={true} />{s.source?.visible && s.source.version_effective_from ? <span className="block text-xs font-normal text-muted">Nguồn hiệu lực từ {dmy(s.source.version_effective_from)}</span> : null}</> : d.effective.label },
                    { label: "Xác nhận", value: s.verified_by ? <span className="inline-flex flex-col items-end">{s.verified_by.display_name} · {s.verified_by.title ?? "Chủ sở hữu DNA"}<span className="text-xs font-normal text-muted"><TimeText iso={s.verified_at} /></span></span> : "Chưa xác nhận" },
                    { label: "Rà soát", value: s.review_due_at ? <span className={s.review_overdue ? "text-warning" : ""}>Trước {dmy(s.review_due_at)}{s.review_overdue ? " · đến hạn" : ""}</span> : "Chưa đặt" },
                    { label: "Chủ sở hữu", value: s.owner?.display_name ?? "Chưa xác định" },
                    { label: "Nguồn gốc", value: s.origin_label },
                    { label: "Tình trạng", value: s.status.label }
                  ]} />
                  {d.verification_missing.length && s.status.key === "pending_verification" ? <div className="mt-4"><MissingList title="Chưa xác nhận được" items={d.verification_missing} /></div> : null}
                  {s.supersedes ? <p className="mt-3 text-sm text-muted">Thay thế có khai báo: <Link className="font-semibold text-primary hover:underline" href={`/dna/statements/${s.supersedes.id}`}>{s.supersedes.code}</Link></p> : null}
                  {d.successors.length ? <p className="mt-2 text-sm text-muted">Bản đề xuất thay thế: {d.successors.map((x, i) => <React.Fragment key={x.id}>{i ? ", " : ""}<Link className="font-semibold text-primary hover:underline" href={`/dna/statements/${x.id}`}>{x.code}</Link> ({x.status.label})</React.Fragment>)}</p> : null}
                  <div className="mt-4 flex flex-wrap gap-2">
                    <Button size="sm" icon={<FilePlus2 className="h-4 w-4" />} disabledReason={offline ?? (d.actions.add_evidence.allowed ? null : d.actions.add_evidence.reason)} onClick={() => { setEvidence(""); setAnchor(""); setModal("evidence"); }}>Bổ sung bằng chứng</Button>
                    <Button size="sm" icon={<GitCompareArrows className="h-4 w-4" />} disabledReason={offline ?? (d.actions.report_conflict.allowed ? null : d.actions.report_conflict.reason)} onClick={() => { setOther(""); setNote(""); setModal("conflict"); }}>Báo mâu thuẫn</Button>
                    <Button size="sm" variant="ghost" icon={<XCircle className="h-4 w-4" />} disabledReason={offline ?? (d.actions.reject.allowed ? null : d.actions.reject.reason)} onClick={() => setModal("reject")}>Từ chối</Button>
                  </div>
                  {d.demo_note ? <div className="mt-5"><NoteBox>{d.demo_note}</NoteBox></div> : null}
                </Card>
                <Card title="Nguồn và phần phụ thuộc" subtitle="Xem trước, không tự sửa hàng loạt">
                  <div className="mb-4">
                    <p className="text-xs font-semibold uppercase tracking-wide text-muted">Nguồn</p>
                    <div className="mt-1"><SourceLine source={s.source} onOpen={setSrc} /></div>
                    {s.source?.visible ? <p className="mt-1 text-xs text-muted">{s.source.document_title}{s.source.section ? ` · ${s.source.section}` : ""}</p> : null}
                  </div>
                  <ImpactPanel statementId={s.id} compact />
                </Card>
              </div>

              {d.conflicts.length ? (
                <Card title="Mâu thuẫn liên quan" subtitle="Chuyển chủ sở hữu xử lý; không chọn nguồn chỉ vì mới hơn">
                  <ConflictList items={d.conflicts} onChanged={state.reload} />
                </Card>
              ) : null}

              <Card title="Đề nghị cập nhật" subtitle="Chủ sở hữu rà soát từng phần phụ thuộc trước khi quyết định">
                {d.change_requests.length ? (
                  <ul className="divide-y divide-border">
                    {d.change_requests.map((c) => (
                      <li key={c.id} className="flex flex-col gap-2 py-3 md:flex-row md:items-start md:justify-between">
                        <div className="min-w-0">
                          <p className="flex flex-wrap items-center gap-2 text-sm"><b className="text-navy">{c.code}</b><span className="text-muted">{KIND_LABEL[c.kind] ?? c.kind}</span><LabelChip v={c.status} /></p>
                          {c.proposed_claim ? <p className="mt-1 text-[15px] text-text [overflow-wrap:anywhere]">{c.proposed_claim}</p> : null}
                          <p className="mt-1 text-xs text-muted">Lý do: {c.reason} · {c.requested_by?.display_name ?? ""} · <TimeText iso={c.created_at} />{c.impact_total !== null ? ` · ${c.impact_total} đối tượng phụ thuộc lúc đề nghị` : ""}</p>
                          {c.decision_reason ? <p className="text-xs text-muted">Quyết định: {c.decision_reason}{c.result_statement_id ? <> · <Link className="text-primary hover:underline" href={`/dna/statements/${c.result_statement_id}`}>tuyên bố mới</Link></> : null}</p> : null}
                        </div>
                        {c.status.key === "open" ? (
                          <div className="flex shrink-0 gap-2">
                            <Button size="sm" disabledReason={c.can_decide ? offline : "Chỉ chủ sở hữu tuyên bố hoặc người quản lý DNA"} onClick={() => setDecideFor({ cr: c, decision: "reject" })}>Không chấp nhận</Button>
                            <Button size="sm" variant="primary" disabledReason={c.can_decide ? offline : "Chỉ chủ sở hữu tuyên bố hoặc người quản lý DNA"} onClick={() => setDecideFor({ cr: c, decision: "accept" })}>Chấp nhận</Button>
                          </div>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                ) : <p className="text-sm text-muted">Chưa có đề nghị cập nhật.</p>}
              </Card>

              {d.answers.length ? (
                <Card title="Câu trả lời phỏng vấn gốc" subtitle="Lời nói cá nhân chỉ là nháp; không tự thành chính sách">
                  <ul className="divide-y divide-border">{d.answers.map((a) => <li key={a.id} className="py-2.5 text-sm"><p className="text-text">{a.answer}</p><p className="text-xs text-muted">{a.answered_by?.display_name} · <TimeText iso={a.created_at} /> · {a.status.label}</p></li>)}</ul>
                </Card>
              ) : null}

              {d.history ? (
                <Card title="Lịch sử">
                  {d.history.length ? <AuditTimeline items={d.history.map((h) => ({ at: `${dmy(h.occurred_at)}`, title: h.summary, actor: h.actor_name ?? undefined, detail: h.reason ?? undefined, tone: h.outcome === "denied" ? "danger" : undefined }))} /> : <p className="text-sm text-muted">Chưa có sự kiện được ghi sau khi khởi tạo dữ liệu.</p>}
                </Card>
              ) : null}
              <MetaBar meta={state.meta} onRefresh={state.reload} />

              <Modal open={modal === "change"} onClose={close} title={`Đề nghị cập nhật ${s.code}`} size="lg" footer={
                <div className="flex justify-end gap-2"><Button onClick={close}>Huỷ</Button><Button variant="primary" loading={changeReq.pending} disabledReason={reason.trim().length < 5 ? "Ghi lý do tối thiểu 5 ký tự" : kind === "update" && proposed.trim().length < 5 ? "Nhập nội dung đề xuất" : offline} onClick={async () => { const r = await changeReq.run(); if (r) done("Đã gửi đề nghị cập nhật", "Tuyên bố chưa thay đổi; chủ sở hữu rà soát phần phụ thuộc"); }}>Gửi đề nghị</Button></div>
              }>
                <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
                  <div className="space-y-4">
                    <Field label="Loại đề nghị" htmlFor="cr-kind"><Select id="cr-kind" value={kind} onChange={(e) => setKind(e.target.value)}>{Object.entries(KIND_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
                    <Field label="Nội dung đề xuất" htmlFor="cr-claim" error={err?.fieldErrors?.proposed_claim}><Textarea id="cr-claim" rows={4} value={proposed} onChange={(e) => setProposed(e.target.value)} /></Field>
                    <Field label="Lý do" htmlFor="cr-reason" required error={err?.fieldErrors?.reason}><Textarea id="cr-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
                    <NoteBox>Đề nghị không sửa tuyên bố. Nếu được chấp nhận, bản mới ở trạng thái Chờ xác minh và cần chủ sở hữu DNA xác nhận.</NoteBox>
                  </div>
                  <div><p className="mb-2 text-sm font-bold text-navy">Ảnh hưởng nếu cập nhật</p><ImpactPanel statementId={s.id} /></div>
                </div>
              </Modal>

              <RiskConfirm open={modal === "verify"} onClose={close} loading={verify.pending} title={`Xác nhận ${s.code}`} confirmLabel="Xác nhận tuyên bố"
                items={[{ label: "Tuyên bố", value: s.claim }, { label: "Nguồn", value: s.source?.label ?? (s.evidence ? "Bằng chứng văn bản" : "Chưa có") }, { label: "Phạm vi", value: s.scope_label }, { label: "Phiên bản bản ghi", value: `v${s.version}` }]}
                note={<div className="space-y-3"><Field label="Rà soát trước ngày" htmlFor="verify-due"><Input id="verify-due" type="date" value={due} min={addDaysIso(today, 1)} onChange={(e) => setDue(e.target.value)} /></Field><p className="text-xs text-muted">Hai tuyên bố cùng trường, tầng và phạm vi mà khác nội dung sẽ chuyển Mâu thuẫn cho chủ sở hữu, không tự chọn bản mới hơn.</p>{err ? <MissingList title={err.message} items={(err.details?.missing as { key: string; label: string }[] | undefined) ?? [{ label: `Mã ${err.code}` }]} /> : null}</div>}
                onConfirm={async (n) => { const r = await verify.run(n); if (r) { if (r.data.status.key === "conflict") { toast.push({ tone: "warning", title: `Chưa xác nhận: ${s.code} mâu thuẫn`, detail: `Đã chuyển ${r.data.conflict?.code ?? ""} cho chủ sở hữu` }); close(); state.reload(); } else done(`Đã xác nhận ${s.code}`); } }} />

              <Modal open={modal === "evidence"} onClose={close} title={`Bổ sung bằng chứng cho ${s.code}`} size="md" footer={
                <div className="flex justify-end gap-2"><Button onClick={close}>Huỷ</Button><Button variant="primary" loading={addEv.pending} disabledReason={!evidence.trim() && !anchor ? "Nhập bằng chứng hoặc chọn nguồn" : offline} onClick={async () => { const r = await addEv.run(); if (r) done("Đã bổ sung bằng chứng"); }}>Lưu bằng chứng</Button></div>
              }>
                <div className="space-y-4">
                  <Field label="Nguồn tài liệu hiện hành" htmlFor="ev-anchor" error={err?.fieldErrors?.source_anchor_id}><AnchorPicker id="ev-anchor" value={anchor} onChange={setAnchor} /></Field>
                  <Field label="Bằng chứng văn bản" htmlFor="ev-text" error={err?.fieldErrors?.evidence}><Textarea id="ev-text" rows={3} value={evidence} onChange={(e) => setEvidence(e.target.value)} /></Field>
                  {err && !err.fieldErrors ? <Notice tone="danger" title={err.message}>Mã {err.code}</Notice> : null}
                </div>
              </Modal>

              <Modal open={modal === "conflict"} onClose={close} title={`Báo mâu thuẫn với ${s.code}`} size="md" footer={
                <div className="flex justify-end gap-2"><Button onClick={close}>Huỷ</Button><Button variant="primary" loading={report.pending} disabledReason={!other ? "Chọn tuyên bố mâu thuẫn" : note.trim().length < 5 ? "Ghi lý do tối thiểu 5 ký tự" : offline} onClick={async () => { const r = await report.run(); if (r) done("Đã ghi nhận mâu thuẫn", "Chủ sở hữu sẽ quyết định; không tự chọn bản mới hơn"); }}>Ghi nhận mâu thuẫn</Button></div>
              }>
                <div className="space-y-4">
                  <Field label="Tuyên bố mâu thuẫn (cùng trụ cột)" htmlFor="cf-other">
                    <Select id="cf-other" value={other} onChange={(e) => setOther(e.target.value)}>
                      <option value="">Chọn tuyên bố</option>
                      {(peers.data ?? []).filter((x) => x.id !== s.id && ["verified", "pending_verification", "conflict"].includes(x.status.key)).map((x) => <option key={x.id} value={x.id}>{x.code} · {x.claim.slice(0, 80)}</option>)}
                    </Select>
                  </Field>
                  <Field label="Mô tả mâu thuẫn" htmlFor="cf-note" required><Textarea id="cf-note" rows={3} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
                  {err ? <Notice tone="danger" title={err.message}>Mã {err.code}</Notice> : null}
                </div>
              </Modal>

              <ConfirmDialog open={modal === "reject"} onClose={close} title={`Từ chối ${s.code}`} confirmLabel="Từ chối tuyên bố" tone="danger" requireReason loading={reject.pending} description="Tuyên bố bị từ chối không là nguồn DNA. Câu trả lời phỏng vấn gốc giữ nguyên trong lịch sử."
                onConfirm={async (r) => { const x = await reject.run(r); if (x) done(`Đã từ chối ${s.code}`); }} />

              <ConfirmDialog open={Boolean(decideFor)} onClose={() => setDecideFor(null)} title={decideFor?.decision === "accept" ? `Chấp nhận ${decideFor?.cr.code}` : `Không chấp nhận ${decideFor?.cr.code ?? ""}`} confirmLabel={decideFor?.decision === "accept" ? "Chấp nhận" : "Không chấp nhận"} requireReason loading={decide.pending}
                description={decideFor?.decision === "accept" ? (decideFor.cr.kind === "retire" ? "Tuyên bố sẽ ngừng dùng (cần quyền xác nhận DNA và xác thực lại)." : decideFor.cr.proposed_claim ? "Tạo tuyên bố mới Chờ xác minh, khai báo thay thế tuyên bố này. Tuyên bố hiện hành giữ nguyên tới khi bản mới được xác nhận." : "Ghi nhận đề nghị làm rõ; không đổi tuyên bố.") : "Đề nghị được đóng, tuyên bố giữ nguyên."}
                onConfirm={(r) => {
                  const target = decideFor;
                  if (!target) return;
                  const go = async () => { const x = await decide.run(target.cr, target.decision, r); if (x) { setDecideFor(null); toast.push({ tone: "success", title: target.decision === "accept" ? `Đã chấp nhận ${target.cr.code}` : `Đã đóng ${target.cr.code}`, detail: x.data.new_statement ? `Tạo ${x.data.new_statement.code} chờ xác minh` : undefined }); state.reload(); } };
                  if (target.decision === "accept" && target.cr.kind === "retire") ensure(() => void go()); else void go();
                }} />
            </div>
          );
        }}
      </ApiState>
      <SourceDrawer anchorId={src} onClose={() => setSrc(null)} />
      {dialog}
    </>
  );
}
