"use client";
/**
 * M04 · Thẩm định và phê duyệt: bằng chứng, tín hiệu trùng (chỉ để xem xét), điều khoản, quyết định ĐÚNG revision đang xem.
 * Có revision mới → 409, yêu cầu tải lại (AC05). Hồ sơ nhạy cảm: người lập không tự quyết định. Duyệt hồ sơ ≠ kích hoạt.
 */
import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ClipboardCheck, Eye, Pencil, RefreshCw } from "lucide-react";
import { AuditTimeline, Button, Drawer, Field, Modal, StatusBadge, Textarea, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { NoteBox, SimpleTable, TimeText, VersionConflict } from "@/components/common";
import { DotItems, FieldBox, G1Card, KVRows, ShortHash, type ApplicationDetail } from "@/components/g1-shared";
import { api, useAction, useApi, type ApiError } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";

type Decision = "approve" | "request_info" | "reject";
const DECISIONS: { key: Decision; label: string; hint: string }[] = [
  { key: "approve", label: "Duyệt hồ sơ", hint: "Tạo đối tác Chờ kích hoạt và membership Chờ điều kiện; CHƯA hoạt động cho tới khi chấp thuận điều khoản và kích hoạt" },
  { key: "request_info", label: "Yêu cầu bổ sung", hint: "Trả hồ sơ cho người gửi bổ sung; lý do được gửi kèm" },
  { key: "reject", label: "Từ chối", hint: "Kết thúc hồ sơ; không tạo đối tác hay membership" }
];

interface Terms { code: string; version: number; title: string; content_hash: string; effective_from: string | null }

function DecisionDialog({ open, onClose, a, preset, onDone }: { open: boolean; onClose: () => void; a: ApplicationDetail; preset: Decision | null; onDone: (r: { partner: { code: string } | null; membership: { code: string; state: string } | null; blockers: string[]; note: string | null }) => void }) {
  const toast = useToast();
  const firstAllowed = (preset && !a.allowed_decisions[preset] ? preset : DECISIONS.find((d) => !a.allowed_decisions[d.key])?.key) ?? null;
  const [decision, setDecision] = React.useState<Decision | null>(firstAllowed);
  const [reason, setReason] = React.useState("");
  const [err, setErr] = React.useState<ApiError | null>(null);
  const terms = useApi<Terms | null>(open ? `/applications/${a.code}/terms` : null);
  React.useEffect(() => {
    if (open) {
      setDecision(firstAllowed);
      setReason("");
      setErr(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const act = useAction(async (key: string) => {
    setErr(null);
    try {
      const r = await api.post<{ partner: { code: string } | null; membership: { code: string; state: string } | null; blockers: string[]; note: string | null }>(`/applications/${a.code}/decisions`, { decision, expected_revision: a.revision, reason: reason.trim() }, key);
      toast.push({ tone: "success", title: `${DECISIONS.find((d) => d.key === decision)?.label} ${a.code}`, detail: `Quyết định trên revision ${a.revision}` });
      onDone(r.data);
      onClose();
    } catch (e) {
      setErr(e as ApiError);
      throw e;
    }
  }, { silent: true });
  const blocked = !decision ? "Không có quyết định nào được phép cho bạn" : a.allowed_decisions[decision] ?? (reason.trim().length < 5 ? "Cần ghi lý do tối thiểu 5 ký tự" : null);
  return (
    <Modal open={open} onClose={onClose} title={`Quyết định hồ sơ ${a.code}`} size="md" footer={
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>Huỷ</Button>
        <Button variant={decision === "reject" ? "danger" : "primary"} loading={act.pending} disabledReason={blocked} onClick={() => act.run()}>Xác nhận quyết định</Button>
      </div>
    }>
      <div className="space-y-4">
        <dl className="divide-y divide-border rounded-lg border border-border text-sm">
          <div className="grid grid-cols-[140px_1fr] gap-3 px-4 py-2.5"><dt className="text-muted">Bản đang xem</dt><dd className="font-semibold text-navy">Revision {a.revision} · <ShortHash hash={a.current_hash} /></dd></div>
          <div className="grid grid-cols-[140px_1fr] gap-3 px-4 py-2.5"><dt className="text-muted">Người đề nghị</dt><dd className="font-semibold text-navy">{a.requester_label}</dd></div>
          <div className="grid grid-cols-[140px_1fr] gap-3 px-4 py-2.5"><dt className="text-muted">Điều khoản áp dụng</dt><dd className="font-semibold text-navy">{terms.loading ? "Đang tải" : terms.data ? <>{terms.data.code} v{terms.data.version} · <ShortHash hash={terms.data.content_hash} /></> : "Chương trình chưa có thoả thuận hiệu lực"}</dd></div>
        </dl>
        <fieldset className="space-y-2">
          <legend className="mb-1 text-sm font-semibold text-navy">Quyết định</legend>
          {DECISIONS.map((d) => {
            const why = a.allowed_decisions[d.key];
            return (
              <label key={d.key} className={`flex min-h-11 items-start gap-3 rounded-lg border px-3 py-2.5 ${why ? "cursor-not-allowed opacity-60" : "cursor-pointer"} ${decision === d.key ? "border-primary bg-primary-soft" : "border-border-strong"}`}>
                <input type="radio" name="decision" className="mt-1 accent-[var(--color-primary)]" disabled={Boolean(why)} checked={decision === d.key} onChange={() => setDecision(d.key)} />
                <span>
                  <span className="block font-semibold text-navy">{d.label}</span>
                  <span className="block text-sm text-muted">{why ?? d.hint}</span>
                </span>
              </label>
            );
          })}
        </fieldset>
        <Field label="Lý do" htmlFor="dec-reason" required>
          <Textarea id="dec-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        {err ? err.status === 409 ? <VersionConflict onReload={() => window.location.reload()} message={err.message} /> : <NoteBox tone="warning">{err.message}{err.code ? ` (mã ${err.code})` : ""}</NoteBox> : null}
        <NoteBox>Chỉ quyết định trên bản đang xem. Có thay đổi mới thì cần tải lại hồ sơ.</NoteBox>
      </div>
    </Modal>
  );
}

export default function ApplicationReviewPage() {
  const { code } = useParams<{ code: string }>();
  const state = useApi<ApplicationDetail>(`/applications/${encodeURIComponent(code)}`);
  const [dialog, setDialog] = React.useState<{ open: boolean; preset: Decision | null }>({ open: false, preset: null });
  const [evidence, setEvidence] = React.useState(false);
  const [changed, setChanged] = React.useState(false);
  const [result, setResult] = React.useState<{ partner: { code: string } | null; membership: { code: string; state: string } | null; blockers: string[]; note: string | null } | null>(null);
  useRealtime(["application.updated"], (e) => {
    const id = (e as { data?: { id?: string } }).data?.id;
    if (state.data && (!id || id === state.data.id)) setChanged(true);
  });
  const reload = () => {
    setChanged(false);
    state.reload();
  };
  const d = state.data;
  const anyAllowed = d ? DECISIONS.some((x) => !d.allowed_decisions[x.key]) : false;
  return (
    <div>
      <PageHeader
        code="M04"
        title="Thẩm định và phê duyệt"
        subtitle="Bằng chứng · Theo phạm vi được cấp"
        breadcrumb={[{ href: "/applications", label: "Hồ sơ đăng ký" }, { href: `/applications/${code}`, label: code }]}
        actions={
          <>
            {d?.can_edit ? <Link href={`/applications/${d.code}/edit`} className="inline-flex h-10 items-center gap-2 rounded-md border border-border-strong bg-surface px-4 text-sm font-semibold text-navy hover:bg-subtle"><Pencil className="h-4 w-4" aria-hidden />Sửa hồ sơ</Link> : null}
            <Button variant="primary" size="lg" className="w-full sm:w-auto" icon={<ClipboardCheck className="h-4 w-4" />} disabledReason={!d ? "Đang tải hồ sơ" : changed ? "Hồ sơ vừa thay đổi; tải lại trước khi quyết định" : anyAllowed ? null : d.allowed_decisions.approve ?? "Không có quyết định nào được phép"} onClick={() => setDialog({ open: true, preset: null })}>Mở hồ sơ duyệt</Button>
          </>
        }
      />
      {changed ? (
        <div role="status" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-warning/40 bg-warning-soft px-4 py-3 text-sm text-warning">
          <span>Hồ sơ vừa có thay đổi ở nơi khác. Bạn đang xem bản cũ; tải lại để xem revision mới trước khi quyết định.</span>
          <Button size="sm" icon={<RefreshCw className="h-4 w-4" />} onClick={reload}>Tải lại hồ sơ</Button>
        </div>
      ) : null}
      {result ? (
        <div className="mb-4">
          <NoteBox tone={result.blockers.length ? "warning" : "info"}>
            {result.note ?? "Đã ghi quyết định."}
            {result.partner ? <> Đối tác <Link href={`/partners/${result.partner.code}`} className="font-semibold underline">{result.partner.code}</Link>{result.membership ? ` · membership ${result.membership.code} ${result.membership.state === "pending" ? "Chờ điều kiện" : result.membership.state}` : ""}.</> : null}
            {result.blockers.length ? <span className="mt-1 block">{result.blockers.join(" · ")}</span> : null}
          </NoteBox>
        </div>
      ) : null}
      <ApiState state={state}>
        {(a) => (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
            <G1Card title={`Hồ sơ ${a.code} · Revision ${a.revision}`} className="lg:col-span-2">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <FieldBox label="Loại">{a.partner_type_label}</FieldBox>
                <FieldBox label="Kênh">{a.channel ?? <span className="text-muted">Chưa khai báo</span>}</FieldBox>
                <FieldBox label="Chương trình">{a.program?.code ?? <span className="text-muted">Chưa chọn</span>}</FieldBox>
                <FieldBox label="Trạng thái">{a.state_label}</FieldBox>
              </div>
              <div className="mt-6">
                <DotItems items={a.checks.map((c, i) => ({ key: c.key ?? String(i), title: c.label, detail: c.detail, tone: c.ok ? "success" : "info" }))} />
              </div>
              <dl className="mt-4 grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
                <div><dt className="text-muted">Tên chủ thể</dt><dd className="font-semibold text-navy">{a.applicant_name ?? "Chưa nhập"}{a.sensitive ? <StatusBadge tone="warning" className="ml-2">Nhạy cảm</StatusBadge> : null}</dd></div>
                <div><dt className="text-muted">Liên hệ (đã che)</dt><dd className="font-semibold text-navy">{a.contact_masked ?? (a.partner ? `Theo hồ sơ ${a.partner.code}` : "Chưa nhập")}</dd></div>
                <div><dt className="text-muted">Chấp thuận mục đích xử lý dữ liệu</dt><dd className="font-semibold text-navy">{a.consent ? <>Đã xác nhận · <TimeText iso={a.consent_at} /></> : "Chưa xác nhận"}</dd></div>
                <div><dt className="text-muted">Nguồn hồ sơ</dt><dd className="font-semibold text-navy">{a.source_label}</dd></div>
                {a.purpose ? <div className="sm:col-span-2"><dt className="text-muted">Nội dung bổ sung (dữ liệu người gửi, hiển thị nguyên văn)</dt><dd className="whitespace-pre-wrap break-words text-navy">{a.purpose}</dd></div> : null}
                {a.info_request ? <div className="sm:col-span-2"><dt className="text-muted">Yêu cầu bổ sung gần nhất</dt><dd className="text-navy">{a.info_request}</dd></div> : null}
              </dl>
              {a.duplicate_signals.length ? (
                <div className="mt-4">
                  <NoteBox tone="warning">
                    <p className="font-semibold">Tín hiệu trùng cần xem xét (không tự gộp chủ thể hay mở quyền)</p>
                    <ul className="mt-1 list-disc pl-5">{a.duplicate_signals.map((s, i) => <li key={i}>{s.signal}: {s.detail}{s.source ? ` · ${s.source}` : ""}</li>)}</ul>
                  </NoteBox>
                </div>
              ) : null}
              {a.membership ? (
                <div className="mt-4"><NoteBox>Membership {a.membership.code}: {a.membership.state_label} · {a.membership.agreement_code} yêu cầu v{a.membership.agreement_version_required}, đã chấp thuận {a.membership.agreement_version_accepted ? `v${a.membership.agreement_version_accepted}` : "chưa"}. {a.partner ? <Link href={`/partners/${a.partner.code}`} className="font-semibold underline">Mở hồ sơ {a.partner.code}</Link> : null}</NoteBox></div>
              ) : null}
            </G1Card>

            <G1Card title="Quyết định thẩm định">
              <StatusBadge tone={a.state_tone} className="uppercase">{a.state_label}</StatusBadge>
              <div className="mt-4">
                <KVRows items={[
                  { label: "Người đề nghị", value: a.requester_label },
                  { label: "Reviewer", value: a.reviewer?.display_name ?? "Chưa phân công" },
                  { label: "Phiên bản", value: `Revision ${a.revision}` }
                ]} />
              </div>
              {a.decision_reason ? <p className="mt-3 text-sm text-muted">Quyết định gần nhất{a.decided_at ? <> (<TimeText iso={a.decided_at} />)</> : null}: {a.decision_reason}</p> : null}
              <div className="mt-6"><NoteBox>Chỉ quyết định trên bản đang xem. Có thay đổi mới thì cần tải lại hồ sơ.</NoteBox></div>
              <div className="mt-6 space-y-3">
                <Button variant="primary" className="w-full justify-start" disabledReason={changed ? "Hồ sơ vừa thay đổi; tải lại trước khi quyết định" : a.allowed_decisions.request_info} onClick={() => setDialog({ open: true, preset: "request_info" })}>Yêu cầu bổ sung</Button>
                <Button className="w-full justify-start" icon={<Eye className="h-4 w-4" />} onClick={() => setEvidence(true)}>Xem bằng chứng</Button>
              </div>
            </G1Card>

            <div className="lg:col-span-3"><MetaBar meta={state.meta} onRefresh={reload} /></div>

            <DecisionDialog open={dialog.open} preset={dialog.preset} onClose={() => setDialog({ open: false, preset: null })} a={a} onDone={(r) => { setResult(r); reload(); }} />
            <Drawer open={evidence} onClose={() => setEvidence(false)} title={`Bằng chứng ${a.code}`} width={640}>
              <div className="space-y-6">
                <section>
                  <h3 className="mb-2 font-bold text-navy">Các revision (bất biến)</h3>
                  <SimpleTable caption="Các revision của hồ sơ" head={["Revision", "Hash", "Người lưu", "Thời điểm"]} rows={a.revisions.map((r) => [`Revision ${r.revision}${r.revision === a.revision ? " (đang xem)" : ""}`, <ShortHash key="h" hash={r.content_hash} />, r.actor?.display_name ?? "Chưa xác định", <TimeText key="t" iso={r.created_at} />])} />
                </section>
                <section>
                  <h3 className="mb-2 font-bold text-navy">Kiểm tra trùng</h3>
                  {a.duplicate_signals.length ? <ul className="list-disc space-y-1 pl-5 text-sm">{a.duplicate_signals.map((s, i) => <li key={i}>{s.signal}: {s.detail}</li>)}</ul> : <p className="text-sm text-muted">{a.state === "draft" ? "Chưa có kết luận (kiểm khi gửi thẩm định)." : "Không phát hiện tín hiệu trùng."}</p>}
                </section>
                <section>
                  <h3 className="mb-2 font-bold text-navy">Nhật ký</h3>
                  {a.history.length ? <AuditTimeline items={a.history.map((h) => ({ at: h.occurred_at, title: h.summary, actor: h.actor_name ?? undefined, detail: h.reason ?? undefined, tone: h.outcome === "denied" ? "danger" : "info" }))} /> : <p className="text-sm text-muted">Chưa có nhật ký.</p>}
                </section>
              </div>
            </Drawer>
          </div>
        )}
      </ApiState>
    </div>
  );
}
