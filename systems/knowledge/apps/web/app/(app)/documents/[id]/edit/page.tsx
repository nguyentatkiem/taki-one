"use client";
/**
 * M10 Biên soạn và cộng tác: tự lưu nháp có revision/ETag (base_revision), xung đột không ghi đè im lặng (giữ cả hai nháp để đối chiếu),
 * bình luận theo mục §, nguồn dẫn, gửi duyệt chọn người duyệt (máy chủ kiểm grant review + tách người soạn), rút gửi duyệt, tạo bản nháp mới.
 * AI chỉ được đề xuất nội dung; tính năng soạn bằng AI chưa bật. Mất mạng: không lưu nội dung tài liệu xuống máy (chính sách chỉ giữ ghi chú).
 */
import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { CheckCircle2, CloudOff, Loader2, MessageSquare, Sparkles } from "lucide-react";
import { Button, Card, Checkbox, ConfirmDialog, Field, Input, Modal, Notice, Select, StatusBadge, Tabs, Textarea, useToast } from "@taki/design-system";
import { APPROVAL_STATE } from "@taki/contracts";
import { ApiState, PageHeader } from "@/components/page";
import { CitationChip, DemoDataBadge, EmptyHint, HashText, MissingList, StateChip, TimeText, VersionAxes, type MemberLite } from "@/components/common";
import { DocText, MissingMeta, SourceDrawer, sectionsOfText, stateLabel, vnToIso, type DocSummaryT, type VersionMetaT } from "@/components/g2-common";
import { ApiError, api, apiFetch, newIdempotencyKey, useAction, useApi } from "@/lib/api";
import { useOnline, useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";

interface DraftT {
  document: DocSummaryT;
  working: (VersionMetaT & { content: string; etag: string }) | null;
  base: { id: string; label: string; content_hash: string; content_state: string } | null;
  can_create: boolean;
  permissions: { edit: boolean; submit: boolean };
  revisions: { id: string; revision: number; base_revision: number; outcome: string; saved_by: MemberLite | null; saved_at: string; content_hash: string; content: string | null; length: number }[];
  comments: { id: string; section: string | null; body: string; author: MemberLite | null; resolved: boolean; created_at: string; version_id: string }[];
  approvals: { id: string; code: string; state: string; content_hash: string; matches_current: boolean; reviewers: MemberLite[]; requested_by: MemberLite | null; created_at: string; due_at: string | null; decision_reason: string | null }[];
  anchors: { id: string; section_path: string; section_title: string | null; page: number | null; version_label: string | null }[];
  sources: { id: string; kind: string; connector: string | null; file_name: string | null; remote_revision: string | null; created_at: string }[];
  missing_metadata: { key: string; label: string }[];
  policy: { require_separate_author: boolean; reviewer_roles: string[]; require_step_up: boolean };
  suggested_reviewers: MemberLite[];
  contributors: MemberLite[];
  ai_assist: { enabled: boolean; note: string };
}

type SaveStatus = "saved" | "dirty" | "saving" | "conflict" | "error";

export default function DocumentEditPage() {
  const { id } = useParams<{ id: string }>();
  const st = useApi<DraftT>(`/documents/${encodeURIComponent(id)}/draft`);
  const { session } = useSession();
  const toast = useToast();
  const online = useOnline();
  const d = st.data;
  const w = d?.working ?? null;

  // ----- trạng thái trình soạn (khởi tạo theo phiên bản đang biên soạn)
  const [text, setText] = React.useState("");
  const [reason, setReason] = React.useState("");
  const [saved, setSaved] = React.useState<{ text: string; reason: string; revision: number; hash: string } | null>(null);
  const [status, setStatus] = React.useState<SaveStatus>("saved");
  const [conflict, setConflict] = React.useState<{ current: number | null; mine: string; message: string } | null>(null);
  const [saveError, setSaveError] = React.useState<ApiError | null>(null);
  const [unlockReview, setUnlockReview] = React.useState(false);
  const [tab, setTab] = React.useState<"content" | "comments" | "sources" | "preview">("content");
  const initFor = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!w || initFor.current === w.id) return;
    initFor.current = w.id;
    setText(w.content);
    setReason(w.change_reason ?? "");
    setSaved({ text: w.content, reason: w.change_reason ?? "", revision: w.revision, hash: w.content_hash });
    setStatus("saved");
    setConflict(null);
  }, [w]);

  // Người khác lưu: tải lại siêu dữ liệu (không đè nội dung đang gõ; xung đột sẽ báo khi lưu)
  useRealtime(["version.updated", "approval.updated", "resync"], (e) => {
    if (e.type === "resync" || e.data?.document_id === id || e.data?.id === w?.id) st.reload();
  });

  const editableState = Boolean(w && ["draft", "rejected"].includes(w.content_state)) || Boolean(w && w.content_state === "in_review" && unlockReview);
  const canEdit = Boolean(d?.permissions.edit && w && w.processing_state === "ready" && editableState);
  const dirty = Boolean(saved && (text !== saved.text || reason.trim() !== (saved.reason ?? "").trim()));

  const save = React.useCallback(async () => {
    if (!w || !saved || !online) return;
    const body: Record<string, unknown> = { content: text, base_revision: saved.revision };
    if (reason.trim() && reason.trim() !== (saved.reason ?? "").trim()) body.change_reason = reason.trim();
    setStatus("saving");
    setSaveError(null);
    try {
      const r = await apiFetch<{ revision: number; content_hash: string; content_state: string; stale_approvals: number }>(`/documents/${encodeURIComponent(id)}/draft`, { method: "PUT", body: JSON.stringify(body), idempotencyKey: newIdempotencyKey("draft") });
      setSaved({ text: body.content as string, reason: (body.change_reason as string | undefined) ?? saved.reason, revision: r.data.revision, hash: r.data.content_hash });
      setStatus("saved");
      if (r.data.stale_approvals) toast.push({ tone: "warning", title: "Lượt duyệt cũ đã hết hiệu lực", detail: "Bản đã về nháp; cần gửi duyệt lại với hash mới" });
      st.reload();
    } catch (e) {
      const err = e as ApiError;
      if (err.status === 409 && err.code === "VERSION_CONFLICT") {
        setConflict({ current: err.currentVersion ?? null, mine: text, message: err.message });
        setStatus("conflict");
        st.reload();
      } else {
        setSaveError(err);
        setStatus("error");
      }
    }
  }, [w, saved, online, text, reason, id, toast, st]);

  // Tự lưu sau 1,5 giây ngừng gõ (không tự lưu khi xung đột, lỗi, mất mạng)
  React.useEffect(() => {
    if (!canEdit || !dirty || !online || status === "conflict" || status === "saving" || status === "error") return;
    setStatus("dirty");
    const t = setTimeout(() => void save(), 1500);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, reason, canEdit, online, status === "conflict", status === "error", status === "saving"]);

  React.useEffect(() => {
    const h = (e: BeforeUnloadEvent) => { if (dirty) e.preventDefault(); };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty]);

  const loadLatest = async () => {
    try {
      const r = await api.get<DraftT>(`/documents/${encodeURIComponent(id)}/draft`);
      const lw = r.data.working;
      if (lw) {
        setText(lw.content);
        setSaved({ text: lw.content, reason: lw.change_reason ?? "", revision: lw.revision, hash: lw.content_hash });
        setStatus("saved");
      }
      st.reload();
    } catch (e) {
      toast.push({ tone: "danger", title: (e as ApiError).message });
    }
  };

  // ----- lệnh
  const [submitOpen, setSubmitOpen] = React.useState(false);
  const [withdrawOpen, setWithdrawOpen] = React.useState(false);
  const [createOpen, setCreateOpen] = React.useState(false);
  const [unlockOpen, setUnlockOpen] = React.useState(false);
  const withdraw = useAction(async (key: string, why: string) => api.post(`/versions/${encodeURIComponent(w!.id)}/withdraw`, { reason: why }, key));
  const submitReason = !d ? "Đang tải" : !w ? "Chưa có bản nháp" : !d.permissions.submit ? "Bạn không có quyền gửi duyệt tài liệu này" : w.content_state === "in_review" && !unlockReview ? "Bản đã được gửi duyệt" : !online ? "Mất kết nối" : dirty || status === "saving" ? "Đang có thay đổi chưa lưu; đợi tự lưu xong" : status === "conflict" ? "Xử lý xung đột nháp trước" : d.missing_metadata.length ? `Thiếu: ${d.missing_metadata.map((m) => m.label).join(", ")}` : w.content_state !== "draft" ? `Chỉ gửi duyệt bản nháp (đang ${stateLabel(w.content_state).toLowerCase()})` : null;

  return (
    <div>
      <PageHeader
        code="M10"
        title="Biên soạn và cộng tác"
        subtitle="Nội dung · Theo quyền được cấp"
        breadcrumb={[{ href: "/library", label: "Kho tài liệu" }, { href: `/documents/${id}`, label: d?.document.code ?? "Tài liệu" }, { href: `/documents/${id}/edit`, label: "Biên soạn" }]}
        badges={<DemoDataBadge show={Boolean(session?.current?.tenant.is_demo)} />}
        actions={
          w?.content_state === "in_review" && !unlockReview ? (
            <Button variant="secondary" className="w-full md:w-auto" onClick={() => setWithdrawOpen(true)} disabledReason={!d?.permissions.submit ? "Bạn không có quyền rút gửi duyệt" : !online ? "Mất kết nối" : null}>Rút gửi duyệt</Button>
          ) : (
            <Button variant="primary" className="w-full md:w-auto" onClick={() => setSubmitOpen(true)} disabledReason={submitReason}>Gửi duyệt</Button>
          )
        }
      />
      <ApiState state={st} skeletonRows={10}>
        {(data) => {
          if (!data.working) {
            return (
              <Card>
                <EmptyHint
                  title="Chưa có bản đang biên soạn"
                  description={data.base ? `Bản hiện hành là ${data.base.label}. Tạo bản nháp mới để sửa; bản hiện hành giữ nguyên cho tới khi bản mới được duyệt và phát hành.` : "Tài liệu chưa có bản hiện hành."}
                  action={<Button variant="primary" onClick={() => setCreateOpen(true)} disabledReason={data.can_create ? (data.base ? null : "Chưa có bản hiện hành làm gốc") : "Bạn không có quyền biên soạn tài liệu này"}>Tạo bản nháp từ {data.base?.label ?? "bản hiện hành"}</Button>}
                />
              </Card>
            );
          }
          const wk = data.working;
          const sections = sectionsOfText(text);
          return (
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_360px]">
              <Card title={`${data.document.title} · ${wk.label} · ${stateLabel(wk.content_state)}`}>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Tiêu đề" htmlFor="ed-title"><Input id="ed-title" value={data.document.title} readOnly /></Field>
                  <Field label="Mã tài liệu" htmlFor="ed-code"><Input id="ed-code" value={`${data.document.code} · phiên bản ${wk.label}`} readOnly /></Field>
                  <Field label="Phiên bản" htmlFor="ed-ver"><Input id="ed-ver" value={`${wk.label} · ${wk.content_state === "draft" ? "bản nháp đang biên soạn" : stateLabel(wk.content_state).toLowerCase()}`} readOnly /></Field>
                  <Field label="Chủ sở hữu" htmlFor="ed-owner"><Input id="ed-owner" value={data.document.owner?.title ?? data.document.owner?.display_name ?? "Chưa xác định"} readOnly /></Field>
                </div>
                <div className="mt-3"><VersionAxes axes={{ content_state: wk.content_state, processing_state: wk.processing_state, index_state: wk.index_state }} /></div>
                <Tabs className="mt-5" value={tab} onChange={setTab} tabs={[{ key: "content", label: "Nội dung" }, { key: "preview", label: "Xem trước" }, { key: "comments", label: "Bình luận", badge: data.comments.filter((c) => !c.resolved).length ? <StatusBadge tone="info" icon={false}>{data.comments.filter((c) => !c.resolved).length}</StatusBadge> : undefined }, { key: "sources", label: "Nguồn" }]} />
                <div className="pt-4">
                  {tab === "content" ? (
                    <div className="space-y-3">
                      {wk.content_state === "in_review" && !unlockReview ? (
                        <Notice tone="info" title="Bản đang chờ duyệt (đã khoá để người duyệt xem đúng hash)">
                          Sửa bây giờ sẽ làm lượt duyệt hiện tại hết hiệu lực và đưa bản về nháp.{" "}
                          <Button size="sm" variant="link" onClick={() => setUnlockOpen(true)} disabledReason={data.permissions.edit ? null : "Bạn không có quyền biên soạn"}>Sửa bản chờ duyệt</Button>
                        </Notice>
                      ) : null}
                      {wk.processing_state !== "ready" ? <Notice tone="warning" title="Chưa biên soạn được">Bản đang chờ kiểm tra trích xuất/OCR. <Link className="font-semibold text-primary hover:underline" href="/imports">Mở hàng đợi nạp nguồn</Link></Notice> : null}
                      {!data.permissions.edit ? <Notice tone="info">Bạn chỉ có quyền xem bản đang biên soạn.</Notice> : null}
                      {conflict ? (
                        <div role="alert" className="space-y-3 rounded-lg border border-warning bg-warning-soft p-4 text-sm">
                          <p className="font-semibold text-warning">{conflict.message}</p>
                          <p className="text-text">Bản của bạn đã được lưu trong lịch sử với nhãn xung đột. Tải bản mới nhất rồi chép phần cần giữ từ ô bên dưới; hệ thống không tự ghép.</p>
                          <Field label="Bản của bạn (đã giữ để đối chiếu)" htmlFor="ed-mine"><Textarea id="ed-mine" rows={6} value={conflict.mine} readOnly className="font-mono text-xs" /></Field>
                          <div className="flex flex-wrap gap-2">
                            <Button variant="primary" size="sm" onClick={() => void loadLatest()}>Tải bản mới nhất (revision {conflict.current ?? "mới"})</Button>
                            <Button size="sm" onClick={() => setConflict(null)} disabledReason={status === "conflict" ? "Tải bản mới nhất trước khi tiếp tục" : null}>Đóng bản đối chiếu</Button>
                          </div>
                        </div>
                      ) : null}
                      <Field label="Lý do thay đổi" htmlFor="ed-reason" hint="Bắt buộc trước khi gửi duyệt">
                        <Input id="ed-reason" value={reason} onChange={(e) => setReason(e.target.value)} readOnly={!canEdit || status === "conflict"} />
                      </Field>
                      <Field label="Nội dung (Markdown: ## §n Tên mục)" htmlFor="ed-content">
                        <Textarea id="ed-content" rows={22} value={text} onChange={(e) => setText(e.target.value)} readOnly={!canEdit || status === "conflict"} className="font-mono text-[13px] leading-relaxed" spellCheck={false} />
                      </Field>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                        <SaveBadge status={status} online={online} revision={saved?.revision ?? wk.revision} error={saveError} onRetry={() => { setStatus("dirty"); void save(); }} />
                        <span className="inline-flex items-center gap-2 rounded-md bg-warning-soft px-2 py-1 text-xs font-bold uppercase text-warning"><Sparkles className="h-3.5 w-3.5" aria-hidden />Nội dung đề xuất bởi AI: chưa bật</span>
                      </div>
                      <Button size="sm" variant="ghost" icon={<Sparkles className="h-4 w-4" />} disabledReason={data.ai_assist.note}>AI đề xuất đoạn</Button>
                    </div>
                  ) : tab === "preview" ? (
                    <div className="rounded-lg border border-border p-5"><DocText content={text} /></div>
                  ) : tab === "comments" ? (
                    <Comments docId={id} versionId={wk.id} items={data.comments} sections={sections} onChange={st.reload} />
                  ) : (
                    <SourcesTab data={data} />
                  )}
                </div>
              </Card>

              <div className="min-w-0 space-y-5">
                <Card title="Cộng tác và kiểm tra">
                  <ul className="divide-y divide-border text-sm">
                    <li className="py-3">
                      <p className="font-semibold text-navy">Tự lưu nháp</p>
                      <p className="text-muted">Revision {String(saved?.revision ?? wk.revision).padStart(2, "0")} · {wk.effective_from ? "đã phát hành" : "chưa phát hành"}</p>
                      <HashText hash={saved?.hash ?? wk.content_hash} />
                    </li>
                    {data.revisions.slice(0, 4).map((r) => (
                      <li key={r.id} className="py-3">
                        <p className="font-semibold text-navy">{r.saved_by?.display_name ?? "Chưa rõ"}{r.outcome === "conflict" ? <StatusBadge tone="warning" className="ml-2">Xung đột, đã giữ</StatusBadge> : null}</p>
                        <p className="text-muted">{r.outcome === "conflict" ? `Sửa từ revision ${r.base_revision}, không ghi đè revision ${r.revision}` : `Lưu revision ${r.revision}`} · <TimeText iso={r.saved_at} /></p>
                        {r.outcome === "conflict" && r.content ? (
                          <details className="mt-1"><summary className="cursor-pointer text-xs font-semibold text-primary">Xem bản bị xung đột</summary><pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap rounded bg-subtle p-2 text-xs">{r.content}</pre></details>
                        ) : null}
                      </li>
                    ))}
                    {data.comments.filter((c) => !c.resolved).slice(0, 2).map((c) => (
                      <li key={c.id} className="py-3">
                        <p className="font-semibold text-navy">{c.author?.title ?? c.author?.display_name}</p>
                        <p className="text-muted">{c.body}</p>
                      </li>
                    ))}
                    <li className="py-3">
                      <p className="font-semibold text-navy">Nguồn liên quan</p>
                      <p className="text-muted">{data.base ? `${data.document.code} ${data.base.label} (hiện hành)` : "Chưa có bản hiện hành"}{wk.restored_from_version_id ? " · bản phục hồi từ phiên bản cũ" : ""}</p>
                    </li>
                    {data.approvals.slice(0, 3).map((a) => (
                      <li key={a.id} className="py-3">
                        <div className="flex flex-wrap items-center gap-2"><span className="font-semibold text-navy">{a.code}</span><StateChip map={APPROVAL_STATE} value={a.state} /></div>
                        <p className="text-muted">{a.reviewers.map((r) => r.display_name).join(", ")} · {a.matches_current ? "đúng hash hiện tại" : "hash khác bản hiện tại"}</p>
                        {a.decision_reason ? <p className="text-xs text-muted">Lý do: {a.decision_reason}</p> : null}
                      </li>
                    ))}
                  </ul>
                  {data.missing_metadata.length ? <div className="mt-3"><MissingMeta items={data.missing_metadata} /></div> : null}
                  <p className="mt-3 text-xs text-muted">{data.policy.require_separate_author ? "Chính sách: người duyệt phải khác người soạn và có grant duyệt." : "Chính sách: người có grant duyệt được duyệt."}</p>
                </Card>
              </div>
            </div>
          );
        }}
      </ApiState>

      {d && w ? <SubmitDialog open={submitOpen} onClose={() => setSubmitOpen(false)} doc={d} working={w} hash={saved?.hash ?? w.content_hash} revision={saved?.revision ?? w.revision} onDone={() => { setSubmitOpen(false); st.reload(); }} /> : null}
      <ConfirmDialog open={withdrawOpen} onClose={() => setWithdrawOpen(false)} title={`Rút gửi duyệt ${d?.document.code ?? ""}/${w?.label ?? ""}`} description="Lượt duyệt đang chờ chuyển sang Đã rút (giữ lịch sử); bản trở về nháp." confirmLabel="Rút gửi duyệt" tone="warning" requireReason loading={withdraw.pending} onConfirm={async (why) => { const r = await withdraw.run(why); if (r) { setWithdrawOpen(false); setUnlockReview(false); toast.push({ tone: "success", title: "Đã rút gửi duyệt" }); st.reload(); } }} />
      <ConfirmDialog open={unlockOpen} onClose={() => setUnlockOpen(false)} title="Sửa bản đang chờ duyệt?" description="Khi lưu thay đổi, lượt duyệt hiện tại hết hiệu lực (người duyệt phải xem lại bản mới) và bản trở về nháp." confirmLabel="Sửa và làm hết hiệu lực lượt duyệt" tone="warning" onConfirm={() => { setUnlockReview(true); setUnlockOpen(false); }} />
      {d ? <CreateDraftDialog open={createOpen} onClose={() => setCreateOpen(false)} docId={id} baseLabel={d.base?.label ?? null} onDone={() => { setCreateOpen(false); initFor.current = null; st.reload(); }} /> : null}
    </div>
  );
}

function SaveBadge({ status, online, revision, error, onRetry }: { status: SaveStatus; online: boolean; revision: number; error: ApiError | null; onRetry: () => void }) {
  if (!online) return <span className="inline-flex items-center gap-1 text-warning"><CloudOff className="h-4 w-4" aria-hidden />Mất kết nối: thay đổi chưa lưu (không lưu nội dung tài liệu xuống máy)</span>;
  if (status === "saving") return <span className="inline-flex items-center gap-1 text-muted"><Loader2 className="h-4 w-4 animate-spin" aria-hidden />Đang lưu…</span>;
  if (status === "dirty") return <span className="text-muted">Có thay đổi chưa lưu · tự lưu sau khi ngừng gõ</span>;
  if (status === "conflict") return <span className="font-semibold text-warning">Xung đột: chưa lưu, không ghi đè</span>;
  if (status === "error") return <span className="inline-flex flex-wrap items-center gap-2 text-danger">Lưu lỗi: {error?.message}{error?.requestId ? ` (mã ${error.requestId})` : ""}<Button size="sm" onClick={onRetry}>Thử lại</Button></span>;
  return <span className="inline-flex items-center gap-1 text-success"><CheckCircle2 className="h-4 w-4" aria-hidden />Đã lưu revision {revision}</span>;
}

function Comments({ docId, versionId, items, sections, onChange }: { docId: string; versionId: string; items: DraftT["comments"]; sections: { path: string; title: string }[]; onChange: () => void }) {
  const [section, setSection] = React.useState("");
  const [body, setBody] = React.useState("");
  const online = useOnline();
  const add = useAction(async (key: string) => api.post(`/documents/${encodeURIComponent(docId)}/comments`, { version_id: versionId, ...(section ? { section } : {}), body: body.trim() }, key));
  const resolve = useAction(async (key: string, cid: string) => api.post(`/documents/${encodeURIComponent(docId)}/comments/${encodeURIComponent(cid)}/resolve`, {}, key));
  return (
    <div className="space-y-4">
      {items.length ? (
        <ul className="space-y-3">
          {items.map((c) => (
            <li key={c.id} className={`rounded-lg border p-3 text-sm ${c.resolved ? "border-border bg-subtle/50" : "border-border"}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-navy">{c.author?.display_name ?? "Chưa rõ"}{c.section ? <span className="font-normal text-muted"> · {c.section}</span> : null}</span>
                <span className="text-xs text-muted"><TimeText iso={c.created_at} /></span>
              </div>
              <p className="mt-1 whitespace-pre-line text-text">{c.body}</p>
              {c.resolved ? <StatusBadge tone="success" className="mt-2">Đã xử lý</StatusBadge> : <Button size="sm" variant="link" className="mt-1" onClick={async () => { if (await resolve.run(c.id)) onChange(); }} disabledReason={online ? null : "Mất kết nối"}>Đánh dấu đã xử lý</Button>}
            </li>
          ))}
        </ul>
      ) : <EmptyHint icon={<MessageSquare className="h-5 w-5" />} title="Chưa có bình luận" description="Bình luận gắn theo mục § giúp người duyệt đối chiếu đúng chỗ." />}
      <div className="space-y-3 rounded-lg border border-border p-4">
        <Field label="Mục" htmlFor="cm-section">
          <Select id="cm-section" value={section} onChange={(e) => setSection(e.target.value)}>
            <option value="">Cả tài liệu</option>
            {sections.map((s) => <option key={s.path} value={s.path}>{s.title}</option>)}
          </Select>
        </Field>
        <Field label="Bình luận" htmlFor="cm-body"><Textarea id="cm-body" rows={3} value={body} onChange={(e) => setBody(e.target.value)} /></Field>
        <Button variant="primary" size="sm" loading={add.pending} disabledReason={!online ? "Mất kết nối" : body.trim().length < 2 ? "Nhập nội dung bình luận" : null} onClick={async () => { if (await add.run()) { setBody(""); onChange(); } }}>Thêm bình luận</Button>
      </div>
    </div>
  );
}

function SourcesTab({ data }: { data: DraftT }) {
  const [anchor, setAnchor] = React.useState<string | null>(null);
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">Nguồn dẫn từ bản hiện hành {data.base?.label ?? ""}: mở nguồn kiểm lại quyền và phiên bản mỗi lần.</p>
      {data.anchors.length ? (
        <div className="flex flex-wrap gap-2">
          {data.anchors.map((a) => <CitationChip key={a.id} code={data.document.code} version={a.version_label ?? ""} section={a.section_title ?? a.section_path} anchorId={a.id} onOpen={setAnchor} />)}
        </div>
      ) : <p className="text-sm text-muted">Bản hiện hành chưa có neo nguồn (chưa lập chỉ mục) hoặc chưa có bản hiện hành.</p>}
      {data.sources.length ? (
        <ul className="space-y-1 text-sm text-muted">{data.sources.map((s) => <li key={s.id}>{s.kind}{s.file_name ? ` · ${s.file_name}` : ""}{s.connector ? ` · ${s.connector}` : ""}{s.remote_revision ? ` · bản ${s.remote_revision}` : ""}</li>)}</ul>
      ) : null}
      <SourceDrawer anchorId={anchor} onClose={() => setAnchor(null)} />
    </div>
  );
}

function SubmitDialog({ open, onClose, doc, working, hash, revision, onDone }: { open: boolean; onClose: () => void; doc: DraftT; working: NonNullable<DraftT["working"]>; hash: string; revision: number; onDone: () => void }) {
  const toast = useToast();
  const [picked, setPicked] = React.useState<string[]>([]);
  const [dueDate, setDueDate] = React.useState("");
  const [dueTime, setDueTime] = React.useState("17:00");
  const [summary, setSummary] = React.useState("");
  React.useEffect(() => { if (open) { setPicked(doc.suggested_reviewers.slice(0, 1).map((m) => m.id)); setDueDate(""); setSummary(""); } }, [open, doc.suggested_reviewers]);
  const dueIso = dueDate ? vnToIso(dueDate, dueTime) : null;
  const submit = useAction(async (key: string) => api.post<{ approval_code: string }>(`/versions/${encodeURIComponent(working.id)}/submit`, { content_hash: hash, reviewers: picked, ...(dueIso ? { due_at: dueIso } : {}), ...(summary.trim() ? { summary: summary.trim() } : {}) }, key), { silent: true });
  const err = submit.error;
  const missing = (err?.details?.missing as { key: string; label: string }[] | undefined) ?? [];
  return (
    <Modal open={open} onClose={onClose} title={`Gửi duyệt ${doc.document.code}/${working.label}`} size="md" footer={
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>Huỷ</Button>
        <Button variant="primary" loading={submit.pending} disabledReason={!picked.length ? "Chọn ít nhất một người duyệt" : dueDate && !dueIso ? "Hạn duyệt chưa hợp lệ" : null} onClick={async () => { const r = await submit.run(); if (r) { toast.push({ tone: "success", title: `Đã gửi duyệt (${r.data.approval_code})`, detail: "Phiên bản đã khoá nội dung theo hash" }); onDone(); } }}>Gửi duyệt</Button>
      </div>
    }>
      <div className="space-y-4 text-sm">
        <p className="text-muted">Gửi đúng bản revision {revision} · <HashText hash={hash} />. Sau khi gửi, sửa nội dung sẽ làm lượt duyệt hết hiệu lực.</p>
        <fieldset className="space-y-2">
          <legend className="mb-1 font-semibold text-navy">Người duyệt (có grant duyệt, khác người soạn)</legend>
          {doc.suggested_reviewers.length ? doc.suggested_reviewers.map((m) => (
            <Checkbox key={m.id} label={`${m.display_name}${m.title ? ` · ${m.title}` : ""}`} checked={picked.includes(m.id)} onChange={(on) => setPicked((p) => (on ? [...p, m.id] : p.filter((x) => x !== m.id)))} />
          )) : <Notice tone="warning">Chưa có người duyệt hợp lệ (có grant duyệt và khác người soạn). Liên hệ chủ sở hữu để cấp quyền duyệt.</Notice>}
        </fieldset>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Hạn duyệt (giờ Việt Nam)" htmlFor="sub-date" hint="Không bắt buộc"><Input id="sub-date" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} /></Field>
          <Field label="Giờ" htmlFor="sub-time"><Input id="sub-time" type="time" value={dueTime} onChange={(e) => setDueTime(e.target.value)} /></Field>
        </div>
        <Field label="Tóm tắt thay đổi cho người duyệt" htmlFor="sub-summary" hint={`Mặc định dùng lý do thay đổi: ${working.change_reason ?? "chưa có"}`}><Textarea id="sub-summary" rows={2} value={summary} onChange={(e) => setSummary(e.target.value)} /></Field>
        {err ? (missing.length ? <MissingList items={missing} title={err.message} /> : <Notice tone="danger" title={err.message}>Mã {err.code}{err.requestId ? ` · Yêu cầu ${err.requestId}` : ""}{err.fieldErrors ? ` · ${Object.values(err.fieldErrors).join("; ")}` : ""}</Notice>) : null}
      </div>
    </Modal>
  );
}

function CreateDraftDialog({ open, onClose, docId, baseLabel, onDone }: { open: boolean; onClose: () => void; docId: string; baseLabel: string | null; onDone: () => void }) {
  const toast = useToast();
  const create = useAction(async (key: string, why: string) => api.post<{ label: string }>(`/documents/${encodeURIComponent(docId)}/versions`, { change_reason: why }, key));
  return (
    <ConfirmDialog open={open} onClose={onClose} title={`Tạo bản nháp mới từ ${baseLabel ?? "bản hiện hành"}`} description="Bản hiện hành giữ nguyên và tiếp tục phục vụ cho tới khi bản mới được duyệt và phát hành. Ghi lý do thay đổi." confirmLabel="Tạo bản nháp" requireReason loading={create.pending} onConfirm={async (why) => { const r = await create.run(why); if (r) { toast.push({ tone: "success", title: `Đã tạo bản nháp ${r.data.label}` }); onDone(); } }} />
  );
}

