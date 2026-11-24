"use client";
/**
 * M13 Phát hành và hiệu lực: bản đã duyệt, ngày hiệu lực theo giờ Việt Nam (lưu UTC), phạm vi, bản thay thế (predecessor), "Xem trước phát hành".
 * Phát hành và sẵn sàng AI là hai trạng thái riêng; chỉ đổi con trỏ hiện hành khi đủ điều kiện và nguyên tử (máy chủ).
 * Thu hồi khẩn cấp: xem trước phạm vi ảnh hưởng (bản, hash, người/nhóm đọc được, SOP/đợt đọc/gói agent), bắt buộc lý do; cổng chặn ngay, dọn có đối soát.
 */
import * as React from "react";
import Link from "next/link";
import { ShieldAlert } from "lucide-react";
import { CheckList, Button, Card, ConfirmDialog, Field, Input, Modal, Notice, Select, StatusBadge, useToast } from "@taki/design-system";
import { APPROVAL_STATE, CONTENT_STATE, RELEASE_STATE } from "@taki/contracts";
import { ApiState, PageHeader } from "@/components/page";
import { AiReadyBadge, DemoDataBadge, EmptyHint, HashText, NoteBox, RiskConfirm, StateChip, type MemberLite } from "@/components/common";
import { ImpactPanel, OfflineNote, isoToVnParts, vnDateTime, vnToIso, type ImpactT } from "@/components/g2-common";
import { ApiError, api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { useOnline, useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";

interface Candidate {
  version_id: string;
  label: string;
  content_state: string;
  index_state: string;
  content_hash: string;
  change_reason: string | null;
  approved_at: string | null;
  restored_from_label: string | null;
  author: MemberLite | null;
  document: { id: string; code: string; title: string; type: string; org_unit: { id: string; name: string | null } | null; applies_to: string; owner: MemberLite | null };
  approval: { id: string; code: string; state: string; content_hash: string; matches: boolean } | null;
  predecessor: { id: string; label: string | null } | null;
  scheduled_release: { id: string; code: string; effective_from: string | null } | null;
  ai_forecast: string;
  can_publish: boolean;
  blocked_reasons: string[];
}

interface ReleaseRow {
  id: string;
  code: string;
  state: string;
  version: number;
  document: { id: string; code: string; title: string };
  version_label: string | null;
  effective_from: string | null;
  effective_to: string | null;
  scope: { id: string; name: string }[];
  predecessor_label: string | null;
  released_by: MemberLite | null;
  is_restore: boolean;
  ai_readiness: string | null;
  can_cancel: boolean;
}

interface ReleasesT {
  candidates: Candidate[];
  releases: ReleaseRow[];
  revocable: { document: { id: string; code: string; title: string }; version_id: string; version_label: string | null }[];
  revocations: { id: string; code: string; document: { id: string; code: string | null; title: string | null }; version_label: string | null; scope_label: string; reason: string; kind: string; revoked_at: string | null; revoked_by: MemberLite | null; cleanup: { code: string; state: string | null; items: { key: string; label: string; state: string }[]; reconciliation: Record<string, unknown>; finished_at: string | null } | null }[];
  orgs: { id: string; name: string }[];
  now: string;
}

interface PreviewT {
  ok: boolean;
  checks: { key: string; label: string; ok: boolean; detail: string }[];
  document: { id: string; code: string; title: string };
  version: { id: string; label: string; content_hash: string; index_state: string };
  approval: { id: string; code: string } | null;
  predecessor: { id: string; label: string | null } | null;
  effective_from: string | null;
  effective_local: string | null;
  immediate: boolean;
  scope: { id: string; name: string }[];
  ai_forecast: string;
  impact: ImpactT;
}

interface RevokePreviewT {
  document: { id: string; code: string; title: string; classification: string };
  current_version: { id: string; label: string; content_hash: string; effective_from: string | null } | null;
  access: string[];
  impact: ImpactT;
  cleanup_plan: string[];
  can_revoke: boolean;
  blocked_reasons: string[];
  expected_version: string | null;
}

const CLEAN_STATE: Record<string, string> = { queued: "Chờ chạy", running: "Đang chạy", done: "Hoàn tất", partial: "Còn phần chưa xong", blocked_by_hold: "Bị giữ pháp lý" };

export default function ReleasesPage() {
  const { session, can } = useSession();
  const toast = useToast();
  const online = useOnline();
  const [url, setUrl] = useUrlState({ v: "", revoke: "" });
  const st = useApi<ReleasesT>("/releases");
  useRealtime(["release.updated", "approval.updated", "document.updated", "version.updated", "resync"], () => st.reload());
  const data = st.data;
  const cand = data?.candidates.find((c) => c.version_id === url.v) ?? data?.candidates[0] ?? null;

  // ----- form phát hành (giờ Việt Nam)
  const [date, setDate] = React.useState("");
  const [time, setTime] = React.useState("08:00");
  const [org, setOrg] = React.useState("");
  React.useEffect(() => {
    if (!cand || !data) return;
    const tomorrow = isoToVnParts(new Date(Date.parse(data.now) + 86_400_000).toISOString());
    setDate(tomorrow.date);
    setTime("08:00");
    setOrg(cand.document.org_unit?.id ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cand?.version_id, Boolean(data)]);
  const effIso = vnToIso(date, time);
  const [preview, setPreview] = React.useState<PreviewT | null>(null);
  const [previewErr, setPreviewErr] = React.useState<ApiError | null>(null);
  const [previewing, setPreviewing] = React.useState(false);
  const openPreview = async () => {
    if (!cand || !effIso) return;
    setPreviewing(true);
    setPreviewErr(null);
    try {
      const r = await api.get<PreviewT>(`/releases/preview${qs({ version_id: cand.version_id, effective_from: effIso, predecessor: cand.predecessor?.id ?? "null", organization_ids: org || null })}`);
      setPreview(r.data);
    } catch (e) {
      setPreviewErr(e as ApiError);
    } finally {
      setPreviewing(false);
    }
  };
  const publish = useAction(async (key: string, p: PreviewT) => api.post<{ code: string; state: string; ai_ready: boolean | null; ai_note: string | null; effective_local: string }>("/releases", { version_id: p.version.id, scope: { organization_ids: p.scope.map((s) => s.id) }, effective_from: p.effective_from, predecessor: p.predecessor?.id ?? null }, key));

  // ----- huỷ lịch, thu hồi
  const [cancelRow, setCancelRow] = React.useState<ReleaseRow | null>(null);
  const cancel = useAction(async (key: string, r: ReleaseRow, why: string) => api.post(`/releases/${encodeURIComponent(r.id)}/cancel`, { reason: why, expected_version: r.version }, key));
  const [revokeDoc, setRevokeDoc] = React.useState(url.revoke);
  React.useEffect(() => { if (url.revoke) setRevokeDoc(url.revoke); }, [url.revoke]);
  const rv = useApi<RevokePreviewT>(revokeDoc ? `/documents/${encodeURIComponent(revokeDoc)}/revoke-preview` : null);
  const [revokeOpen, setRevokeOpen] = React.useState(false);
  const revoke = useAction(async (key: string, why: string) => api.post<{ code: string }>(`/documents/${encodeURIComponent(revokeDoc)}/revoke`, { reason: why, scope: {}, expected_version: rv.data?.expected_version }, key));

  const previewReason = !cand ? "Chưa có bản nào chờ phát hành trong quyền của bạn" : !effIso ? "Chọn ngày và giờ hiệu lực" : !online ? "Mất kết nối" : null;
  return (
    <div>
      <PageHeader
        code="M13"
        title="Phát hành và hiệu lực"
        subtitle="Bản đã duyệt · Theo quyền được cấp"
        badges={<DemoDataBadge show={Boolean(session?.current?.tenant.is_demo)} />}
        actions={<Button variant="primary" className="w-full md:w-auto" loading={previewing} onClick={() => void openPreview()} disabledReason={previewReason}>Xem trước phát hành</Button>}
      />
      <OfflineNote />
      <ApiState state={st} skeletonRows={8}>
        {(d) => (
          <div className="space-y-5">
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_380px]">
              <Card title="Thông tin cần xác nhận">
                {!d.candidates.length ? (
                  <EmptyHint title="Không có bản chờ phát hành" description="Chỉ hiện bản đã gửi hoặc đã duyệt của tài liệu bạn biên soạn, duyệt hoặc sở hữu. Bản hẹn ngày không hiện với người chưa có quyền." />
                ) : cand ? (
                  <div className="space-y-4">
                    <Field label="Tài liệu" htmlFor="rel-cand">
                      <Select id="rel-cand" value={cand.version_id} onChange={(e) => setUrl({ v: e.target.value })}>
                        {d.candidates.map((c) => <option key={c.version_id} value={c.version_id}>{c.document.code}/{c.label} · {c.document.title}</option>)}
                      </Select>
                    </Field>
                    <div className="grid gap-4 sm:grid-cols-2">
                      <Field label="Lượt duyệt" htmlFor="rel-apr"><Input id="rel-apr" readOnly value={cand.approval?.state === "approved" && cand.approval.matches ? `${cand.approval.code} · đã duyệt đúng hash` : cand.approval ? `Chưa hoàn tất (${APPROVAL_STATE[cand.approval.state]?.label ?? cand.approval.state})` : "Chưa hoàn tất"} /></Field>
                      <Field label="Thay thế" htmlFor="rel-pred"><Input id="rel-pred" readOnly value={cand.predecessor ? `${cand.document.code} · ${cand.predecessor.label}` : "Chưa có bản hiện hành (phát hành lần đầu)"} /></Field>
                      <Field label="Hiệu lực đề xuất (ngày, giờ Việt Nam)" htmlFor="rel-date"><Input id="rel-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
                      <Field label="Giờ hiệu lực" htmlFor="rel-time" hint="Lưu UTC, hiển thị Asia/Ho_Chi_Minh"><Input id="rel-time" type="time" value={time} onChange={(e) => setTime(e.target.value)} /></Field>
                      <Field label="Phạm vi" htmlFor="rel-scope" hint="Ghi nơi áp dụng; không mở rộng quyền đọc">
                        <Select id="rel-scope" value={org} onChange={(e) => setOrg(e.target.value)}>
                          <option value="">Theo phạm vi tài liệu ({cand.document.applies_to})</option>
                          {d.orgs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                        </Select>
                      </Field>
                      <Field label="AI sử dụng" htmlFor="rel-ai"><Input id="rel-ai" readOnly value={cand.ai_forecast} /></Field>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-sm"><StateChip map={CONTENT_STATE} value={cand.content_state} prefix="Phiên bản" /><HashText hash={cand.content_hash} />{cand.restored_from_label ? <StatusBadge tone="info">Phục hồi từ {cand.restored_from_label}</StatusBadge> : null}</div>
                    {cand.blocked_reasons.length ? (
                      <Notice tone="warning" title="Chưa thể phát hành">{cand.blocked_reasons.join(". ")}. Kiểm tra cả ngày hiệu lực và khả năng tìm kiếm sau phát hành.</Notice>
                    ) : <NoteBox>Đủ điều kiện xem trước. Đã duyệt chưa đồng nghĩa có hiệu lực; có hiệu lực chưa đồng nghĩa AI sẵn sàng.</NoteBox>}
                    {previewErr ? <Notice tone="danger" title={previewErr.message}>Mã {previewErr.code}</Notice> : null}
                    <p className="text-sm"><Link className="font-semibold text-primary hover:underline" href={`/documents/${cand.document.id}/compare?b=${cand.version_id}`}>So sánh với bản hiện hành</Link></p>
                  </div>
                ) : null}
              </Card>
              <Card title="Kiểm tra trước khi tiếp tục">
                <ul className="divide-y divide-border text-sm">
                  {[
                    { t: "Nguồn và chủ sở hữu", s: cand?.document.owner ? `Có người chịu trách nhiệm: ${cand.document.owner.display_name}` : "Chưa có chủ sở hữu" },
                    { t: "Phạm vi nội dung", s: "Không tự mở rộng quyền" },
                    { t: "Phiên bản", s: cand?.predecessor ? `Thay ${cand.predecessor.label}; mọi thay đổi có lịch sử` : "Mọi thay đổi có lịch sử" },
                    { t: "Quyết định", s: "Đúng quyền và đúng bản (máy chủ kiểm lại)" }
                  ].map((x) => (
                    <li key={x.t} className="py-3"><p className="font-semibold text-navy">{x.t}</p><p className="text-muted">{x.s}</p></li>
                  ))}
                </ul>
              </Card>
            </div>

            <Card title="Lịch phát hành và lịch sử" subtitle="Giờ Việt Nam · một bản hiện hành cho mỗi tài liệu và phạm vi">
              {d.releases.length ? (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[760px] text-left text-sm">
                    <caption className="sr-only">Lịch phát hành trong quyền của bạn</caption>
                    <thead><tr className="bg-table-head text-muted"><th scope="col" className="px-4 py-3 font-semibold">Mã</th><th scope="col" className="px-4 py-3 font-semibold">Tài liệu</th><th scope="col" className="px-4 py-3 font-semibold">Hiệu lực</th><th scope="col" className="px-4 py-3 font-semibold">Phạm vi</th><th scope="col" className="px-4 py-3 font-semibold">Trạng thái</th><th scope="col" className="px-4 py-3 font-semibold">AI</th><th scope="col" className="px-4 py-3"><span className="sr-only">Thao tác</span></th></tr></thead>
                    <tbody className="divide-y divide-border">
                      {d.releases.slice(0, 40).map((r) => (
                        <tr key={r.id}>
                          <td className="px-4 py-3 font-semibold text-navy">{r.code}</td>
                          <td className="px-4 py-3"><Link className="font-semibold text-primary hover:underline" href={`/documents/${r.document.id}`}>{r.document.code}/{r.version_label}</Link><span className="block text-xs text-muted">{r.predecessor_label ? `Thay ${r.predecessor_label}` : "Lần đầu"}{r.is_restore ? " · bản phục hồi" : ""}</span></td>
                          <td className="px-4 py-3">{vnDateTime(r.effective_from)}{r.effective_to ? <span className="block text-xs text-muted">đến {vnDateTime(r.effective_to)}</span> : null}</td>
                          <td className="px-4 py-3">{r.scope.map((s) => s.name).join(", ") || "Theo tài liệu"}</td>
                          <td className="px-4 py-3"><StateChip map={RELEASE_STATE} value={r.state} /></td>
                          <td className="px-4 py-3">{r.ai_readiness ? <AiReadyBadge value={r.ai_readiness} /> : <span className="text-muted">Không áp dụng</span>}</td>
                          <td className="px-4 py-3 text-right">{r.state === "scheduled" ? <Button size="sm" onClick={() => setCancelRow(r)} disabledReason={r.can_cancel ? (online ? null : "Mất kết nối") : "Bạn không có quyền huỷ lịch này"}>Huỷ lịch</Button> : null}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : <p className="text-sm text-muted">Chưa có lần phát hành nào trong phạm vi bạn được xem.</p>}
            </Card>

            <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
              <Card title="Thu hồi khẩn cấp" icon={<ShieldAlert className="h-4 w-4" aria-hidden />} subtitle="Chặn ở cổng phục vụ ngay; chỉ mục và cache dọn bằng job nền có đối soát">
                {!can("doc.revoke") ? (
                  <p className="text-sm text-muted">Vai trò của bạn không có quyền thu hồi. Nếu phát hiện rủi ro, hãy báo lỗi để chủ sở hữu quyết định.</p>
                ) : d.revocable.length ? (
                  <div className="space-y-4">
                    <Field label="Tài liệu đang phục vụ" htmlFor="rv-doc">
                      <Select id="rv-doc" value={revokeDoc} onChange={(e) => { setRevokeDoc(e.target.value); setUrl({ revoke: e.target.value || null }); }}>
                        <option value="">Chọn tài liệu</option>
                        {d.revocable.map((x) => <option key={x.document.id} value={x.document.id}>{x.document.code}/{x.version_label} · {x.document.title}</option>)}
                      </Select>
                    </Field>
                    {rv.error ? <Notice tone="danger" title={rv.error.message} /> : null}
                    {rv.data ? (
                      <>
                        <p className="text-sm text-muted">Đang phục vụ: {rv.data.current_version ? `${rv.data.document.code}/${rv.data.current_version.label}` : "không có"} · Người/nhóm đọc được: {rv.data.access.join(", ") || "không xác định"}</p>
                        {rv.data.blocked_reasons.length ? <Notice tone="warning">{rv.data.blocked_reasons.join(". ")}</Notice> : null}
                      </>
                    ) : null}
                    <Button variant="danger" onClick={() => setRevokeOpen(true)} disabledReason={!revokeDoc ? "Chọn tài liệu cần thu hồi" : !rv.data ? "Đang tải phạm vi ảnh hưởng" : !rv.data.can_revoke ? rv.data.blocked_reasons.join(". ") : !online ? "Mất kết nối: không xếp hàng thu hồi" : null}>Xem trước và thu hồi</Button>
                  </div>
                ) : <p className="text-sm text-muted">Không có tài liệu đang phục vụ mà bạn có quyền thu hồi.</p>}
              </Card>
              <Card title="Nhật ký thu hồi và job dọn">
                {d.revocations.length ? (
                  <ul className="space-y-3 text-sm">
                    {d.revocations.slice(0, 10).map((r) => (
                      <li key={r.id} className="rounded-lg border border-border p-3">
                        <p className="font-semibold text-navy">{r.code} · {r.document.code}{r.version_label ? `/${r.version_label}` : ""} · {r.scope_label}</p>
                        <p className="text-muted">{r.reason} · {vnDateTime(r.revoked_at)}{r.revoked_by ? ` · ${r.revoked_by.display_name}` : ""}</p>
                        {r.cleanup ? (
                          <p className="mt-1 text-xs text-muted">{r.cleanup.code}: {CLEAN_STATE[r.cleanup.state ?? ""] ?? r.cleanup.state}{typeof r.cleanup.reconciliation.remaining_chunks === "number" ? ` · chunk còn lại ${r.cleanup.reconciliation.remaining_chunks}` : ""}{r.cleanup.finished_at ? ` · xong ${vnDateTime(r.cleanup.finished_at)}` : ""}</p>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                ) : <p className="text-sm text-muted">Chưa có thu hồi trong phạm vi bạn được xem.</p>}
              </Card>
            </div>
          </div>
        )}
      </ApiState>

      <Modal open={Boolean(preview)} onClose={() => setPreview(null)} title={preview ? `Xem trước phát hành ${preview.document.code}/${preview.version.label}` : ""} size="lg" footer={
        <div className="flex justify-end gap-2">
          <Button onClick={() => setPreview(null)}>Đóng</Button>
          <Button variant="primary" loading={publish.pending} disabledReason={!preview?.ok ? "Còn điều kiện chưa đạt" : !online ? "Mất kết nối: không xếp hàng phát hành" : null} onClick={async () => {
            if (!preview) return;
            const r = await publish.run(preview);
            if (r) {
              toast.push({ tone: r.data.ai_ready === false ? "warning" : "success", title: r.data.state === "current" ? `${r.data.code}: có hiệu lực ngay` : `${r.data.code}: hẹn hiệu lực ${r.data.effective_local}`, detail: r.data.ai_note ?? undefined });
              setPreview(null);
              st.reload();
            }
          }}>{preview?.immediate ? "Phát hành ngay" : "Hẹn phát hành"}</Button>
        </div>
      }>
        {preview ? (
          <div className="space-y-5 text-sm">
            <div className="grid gap-3 sm:grid-cols-2">
              <p><span className="text-muted">Hiệu lực: </span><span className="font-semibold text-navy">{preview.effective_local} (giờ Việt Nam){preview.immediate ? " · ngay" : ""}</span></p>
              <p><span className="text-muted">Thay thế: </span><span className="font-semibold text-navy">{preview.predecessor?.label ?? "Không có"}</span></p>
              <p><span className="text-muted">Phạm vi: </span><span className="font-semibold text-navy">{preview.scope.map((s) => s.name).join(", ") || "Theo tài liệu"}</span></p>
              <p><span className="text-muted">Hash: </span><HashText hash={preview.version.content_hash} /></p>
            </div>
            <CheckList items={preview.checks.map((c) => ({ label: c.label, ok: c.ok, detail: c.detail }))} />
            <Notice tone={preview.version.index_state === "failed" ? "warning" : "info"} title="AI sử dụng">{preview.ai_forecast}</Notice>
            <section>
              <h3 className="mb-2 text-sm font-bold text-navy">Phạm vi ảnh hưởng (đang dùng {preview.predecessor?.label ?? "bản hiện hành"})</h3>
              <ImpactPanel impact={preview.impact} />
            </section>
          </div>
        ) : null}
      </Modal>

      <ConfirmDialog open={Boolean(cancelRow)} onClose={() => setCancelRow(null)} title={`Huỷ lịch ${cancelRow?.code ?? ""}`} description={cancelRow ? `${cancelRow.document.code}/${cancelRow.version_label} sẽ không tự có hiệu lực lúc ${vnDateTime(cancelRow.effective_from)}. Bản hiện hành giữ nguyên.` : ""} confirmLabel="Huỷ lịch phát hành" tone="warning" requireReason loading={cancel.pending} onConfirm={async (why) => { if (!cancelRow) return; const r = await cancel.run(cancelRow, why); if (r) { toast.push({ tone: "success", title: `Đã huỷ ${cancelRow.code}` }); setCancelRow(null); st.reload(); } }} />

      <RiskConfirm
        open={revokeOpen && Boolean(rv.data)}
        onClose={() => setRevokeOpen(false)}
        title={`Thu hồi khẩn cấp ${rv.data?.document.code ?? ""}`}
        tone="danger"
        confirmLabel="Thu hồi ngay"
        requireReason
        loading={revoke.pending}
        items={rv.data ? [
          { label: "Tài liệu", value: `${rv.data.document.code} · ${rv.data.document.title}` },
          { label: "Bản đang phục vụ", value: rv.data.current_version ? `${rv.data.current_version.label} · hiệu lực ${vnDateTime(rv.data.current_version.effective_from)}` : "Không có" },
          { label: "Hash", value: <HashText hash={rv.data.current_version?.content_hash} /> },
          { label: "Người/nhóm đọc được", value: rv.data.access.join(", ") || "Không xác định" },
          { label: "SOP / lượt chạy", value: `${rv.data.impact.sops.length} định nghĩa · ${rv.data.impact.runs.length} lượt chạy mở` },
          { label: "Đợt đọc / gói agent", value: `${rv.data.impact.readings.length} đợt đọc · ${rv.data.impact.bundles.length} gói` },
          { label: "Link tải còn hạn", value: String(rv.data.impact.download_links_active) }
        ] : []}
        note={rv.data ? <ul className="space-y-0.5 text-xs text-muted">{rv.data.cleanup_plan.map((c) => <li key={c}>• {c}</li>)}</ul> : null}
        onConfirm={async (why) => {
          const r = await revoke.run(why);
          if (r) {
            toast.push({ tone: "success", title: `${r.data.code}: đã chặn phục vụ`, detail: "Job dọn chỉ mục và cache chạy nền, có đối soát" });
            setRevokeOpen(false);
            setRevokeDoc("");
            setUrl({ revoke: null });
            st.reload();
          }
        }}
      />
    </div>
  );
}
