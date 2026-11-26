"use client";
/**
 * M09 Đọc tài liệu có nguồn: nội dung theo mục §, phiên bản, hiệu lực, chủ sở hữu, nguồn, rà soát tiếp, lượt duyệt, lịch sử phát hành, sẵn sàng AI.
 * Mở nguồn kiểm lại quyền + phiên bản qua cổng (GET /source/:anchor_id). Bản không hiện hành có cảnh báo rõ, không gọi là hiện hành.
 * Mở tài liệu chỉ ghi sự kiện xem (KHÔNG phải xác nhận đã đọc). "Đề nghị chỉnh sửa" tạo yêu cầu cho chủ sở hữu, không sửa trực tiếp.
 */
import * as React from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { GitCompare, History, PencilLine, RotateCcw } from "lucide-react";
import { Button, Card, ConfirmDialog, KeyValue, Modal, Notice, StatusBadge, useToast } from "@taki/design-system";
import { APPROVAL_STATE, CLASSIFICATION, CONTENT_STATE, DOC_TYPE, RELEASE_STATE } from "@taki/contracts";
import { ApiState, PageHeader } from "@/components/page";
import { AiReadyBadge, ClassificationBadge, DemoDataBadge, HashText, NoteBox, StateChip, VersionAxes, type MemberLite } from "@/components/common";
import { ChangeRequestForm, DocText, OpenSourceButton, SourceDrawer, stateLabel, vnDate, vnDateTime, type ChangeRequestResultT, type DocSummaryT, type SectionRefT, type VersionMetaT } from "@/components/g2-common";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { useOnline, useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";

interface ReaderT {
  document: DocSummaryT;
  version: (VersionMetaT & { content: string | null; content_withheld_reason: string | null; anchors: { id: string; section_path: string; section_title: string | null; page: number | null }[]; sections: SectionRefT[]; is_current: boolean; ai_readiness: string }) | null;
  no_version_reason: string | null;
  versions: { id: string; label: string; version_no: number; content_state: string; effective_from: string | null; effective_to: string | null; author: MemberLite | null; is_viewing: boolean; is_current: boolean }[];
  approvals: { id: string; code: string; state: string; content_hash: string; version_label: string | null; requested_by: MemberLite | null; reviewers: MemberLite[]; decided_by: MemberLite | null; decided_at: string | null; created_at: string; decision_reason: string | null }[];
  releases: { id: string; code: string; version_label: string | null; state: string; effective_from: string | null; effective_to: string | null; scope: { id: string; name: string }[]; predecessor_label: string | null; released_by: MemberLite | null; is_restore: boolean }[];
  sources: { id: string; kind: string; connector: string | null; file_name: string | null; mime: string | null; remote_revision: string | null; created_at: string | null; access_lost_at: string | null; tombstoned_at: string | null }[];
  revocations: { code: string; version_label: string | null; reason: string; kind: string; revoked_at: string | null }[];
  working_version: { id: string; label: string; content_state: string; revision: number } | null;
  open_change_requests: number;
  actions: Record<string, boolean>;
  view_recorded: boolean;
}

const SOURCE_KIND: Record<string, string> = { upload: "Tệp tải lên", url: "Trang web", connector: "Kết nối nguồn", contribution: "Góp tri thức", manual: "Soạn trực tiếp" };

export default function DocumentReaderPage() {
  const { id } = useParams<{ id: string }>();
  const [url, setUrl] = useUrlState({ version: "" });
  const st = useApi<ReaderT>(`/documents/${encodeURIComponent(id)}${qs({ version: url.version || null })}`);
  useRealtime(["document.updated", "version.updated", "release.updated", "resync"], (e) => {
    if (e.type === "resync" || !e.data?.id || e.data.id === id || e.data.document_id === id || e.data.id === st.data?.version?.id) st.reload();
  });
  const { session } = useSession();
  const [anchor, setAnchor] = React.useState<string | null>(null);
  const [crOpen, setCrOpen] = React.useState(false);
  const [created, setCreated] = React.useState<ChangeRequestResultT | null>(null);
  const [restoreOpen, setRestoreOpen] = React.useState(false);
  const router = useRouter();
  const toast = useToast();
  const online = useOnline();
  const d = st.data;
  // Phục hồi bản cũ (AC19): tạo phiên bản MỚI mang nội dung bản cũ, phải gửi duyệt và phát hành lại; không xoá lịch sử, không hạ số
  const restore = useAction(async (key: string, why: string) => api.post<{ label: string }>(`/documents/${encodeURIComponent(id)}/restore-version`, { from_version_id: d!.version!.id, reason: why }, key));
  const crReason = !d ? "Đang tải tài liệu" : !d.actions.request_change ? "Vai trò của bạn không gửi được đề nghị" : !d.version ? "Tài liệu chưa có phiên bản để đề nghị" : null;
  return (
    <div>
      <PageHeader
        code="M09"
        title="Đọc tài liệu có nguồn"
        subtitle="Nội dung · Theo quyền được cấp"
        breadcrumb={[{ href: "/library", label: "Kho tài liệu" }, { href: `/documents/${id}`, label: d?.document.code ?? "Tài liệu" }]}
        badges={<DemoDataBadge show={Boolean(session?.current?.tenant.is_demo)} />}
        actions={
          <>
            {d?.actions.see_working ? (
              <>
                <Link href={`/documents/${id}/compare`} className="inline-flex h-10 items-center gap-2 rounded-md border border-border-strong bg-surface px-4 text-sm font-semibold text-navy hover:bg-subtle"><GitCompare className="h-4 w-4" aria-hidden />So sánh phiên bản</Link>
                {d.actions.edit_draft ? <Link href={`/documents/${id}/edit`} className="inline-flex h-10 items-center gap-2 rounded-md border border-border-strong bg-surface px-4 text-sm font-semibold text-navy hover:bg-subtle"><PencilLine className="h-4 w-4" aria-hidden />Biên soạn</Link> : null}
              </>
            ) : null}
            <Button variant="primary" className="w-full md:w-auto" onClick={() => { setCreated(null); setCrOpen(true); }} disabledReason={crReason}>Đề nghị chỉnh sửa</Button>
          </>
        }
      />
      <ApiState state={st} skeletonRows={10}>
        {(data) => {
          const v = data.version;
          return (
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_380px]">
              <div className="min-w-0 space-y-5">
                <Card title={v?.is_current ? "Nội dung hiện hành" : v ? `Nội dung phiên bản ${v.label}` : "Nội dung"}>
                  {st.meta?.warnings?.length ? (
                    <div className="mb-4 space-y-2">
                      {st.meta.warnings.map((w) => <Notice key={w} tone={/KHÔNG phải bản hiện hành|thu hồi|chặn/.test(w) ? "warning" : "info"}>{w}</Notice>)}
                    </div>
                  ) : null}
                  {v && ["superseded", "archived"].includes(v.content_state) && data.actions.edit_draft ? (
                    <div className="mb-4">
                      <Button size="sm" icon={<RotateCcw className="h-4 w-4" />} onClick={() => setRestoreOpen(true)} disabledReason={data.working_version ? `Đang có bản ${data.working_version.label} đang biên soạn; xử lý bản đó trước` : !online ? "Mất kết nối" : null}>Phục hồi nội dung {v.label} thành bản mới</Button>
                    </div>
                  ) : null}
                  {!v ? (
                    <p className="py-8 text-center text-sm text-muted">{data.no_version_reason}</p>
                  ) : (
                    <div className="rounded-lg border border-border p-5 md:p-6">
                      <h2 className="text-xl font-extrabold uppercase text-navy">{data.document.title}</h2>
                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        <StatusBadge tone={v.is_current ? "success" : "warning"}>{data.document.code} · {v.label} · {v.is_current ? "Hiện hành" : stateLabel(v.content_state)}</StatusBadge>
                        <VersionAxes axes={{ content_state: v.content_state, processing_state: v.processing_state, index_state: v.index_state, review_state: data.document.review_state }} />
                      </div>
                      <div className="mt-5">
                        {v.content === null ? (
                          <Notice tone="danger" title="Nội dung không hiển thị">{v.content_withheld_reason}</Notice>
                        ) : (
                          <DocText content={v.content.replace(/^#\s+.*\n?/, "")} onSection={(path) => <OpenSourceButton anchorId={v.sections.find((s) => s.path === path)?.anchor_id ?? null} onOpen={setAnchor} />} />
                        )}
                      </div>
                    </div>
                  )}
                  {data.view_recorded ? <p className="mt-3 text-xs text-muted">Đã ghi lượt xem. Lượt xem KHÔNG phải xác nhận đã đọc hay kết quả kiểm tra.</p> : null}
                </Card>

                <Card title="Lịch sử phát hành" subtitle="Một bản hiện hành cho mỗi tài liệu và phạm vi; giờ Việt Nam">
                  {data.releases.length ? (
                    <ul className="divide-y divide-border">
                      {data.releases.map((r) => (
                        <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
                          <span className="min-w-0">
                            <span className="font-semibold text-navy">{r.code} · {r.version_label}</span>
                            <span className="block text-muted">Từ {vnDateTime(r.effective_from)}{r.effective_to ? ` đến ${vnDateTime(r.effective_to)}` : ""}{r.scope.length ? ` · ${r.scope.map((s) => s.name).join(", ")}` : ""}{r.predecessor_label ? ` · thay ${r.predecessor_label}` : ""}{r.is_restore ? " · bản phục hồi" : ""}</span>
                          </span>
                          <StateChip map={RELEASE_STATE} value={r.state} />
                        </li>
                      ))}
                    </ul>
                  ) : <p className="text-sm text-muted">Chưa có lần phát hành nào trong phạm vi bạn được xem.</p>}
                </Card>
              </div>

              <div className="min-w-0 space-y-5">
                <Card title="Thông tin tài liệu">
                  <KeyValue
                    items={[
                      { label: data.document.code, value: data.document.title },
                      { label: "Loại", value: DOC_TYPE[data.document.type] ?? data.document.type },
                      { label: "Phiên bản", value: v ? `${v.label} · ${v.is_current ? "hiện hành" : stateLabel(v.content_state).toLowerCase()}` : "Chưa có" },
                      { label: "Chủ sở hữu", value: data.document.owner ? `${data.document.owner.title ?? data.document.owner.display_name}` : "Chưa xác định" },
                      { label: "Hiệu lực", value: v?.effective_from ? `${vnDate(v.effective_from)}${v.effective_to ? ` đến ${vnDate(v.effective_to)}` : ""}` : "Chưa có hiệu lực" },
                      { label: "Rà soát tiếp", value: vnDate(data.document.review_due_at) },
                      { label: "Phạm vi áp dụng", value: data.document.applies_to },
                      { label: "Mức bảo mật", value: <ClassificationBadge value={data.document.classification} /> },
                      { label: "AI sử dụng", value: v ? <AiReadyBadge value={v.ai_readiness} /> : "Không cấp cho AI" },
                      { label: "Người soạn", value: v?.author?.display_name ?? "Chưa xác định" },
                      { label: "Hash", value: v ? <HashText hash={v.content_hash} /> : "Chưa có" }
                    ]}
                  />
                  <div className="mt-4"><NoteBox>Mở nguồn gốc và lịch sử trước khi đề nghị thay đổi. {CLASSIFICATION[data.document.classification]?.label ? `Mức ${CLASSIFICATION[data.document.classification].label.toLowerCase()}: quyền đọc theo ACL tài liệu.` : ""}</NoteBox></div>
                  {data.open_change_requests ? <p className="mt-3 text-xs text-muted">Đang có {data.open_change_requests} đề nghị chỉnh sửa chưa xử lý trong phạm vi bạn được xem.</p> : null}
                </Card>

                <Card title="Phiên bản" icon={<History className="h-4 w-4" aria-hidden />}>
                  <ul className="space-y-2">
                    {data.versions.map((x) => (
                      <li key={x.id}>
                        <button type="button" onClick={() => setUrl({ version: x.is_current ? null : x.id })} aria-current={x.is_viewing ? "true" : undefined} className={`flex min-h-11 w-full flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-sm ${x.is_viewing ? "border-primary bg-primary-soft" : "border-border hover:bg-subtle"}`}>
                          <span className="font-semibold text-navy">{x.label}{x.author ? <span className="font-normal text-muted"> · {x.author.display_name}</span> : null}</span>
                          <StateChip map={CONTENT_STATE} value={x.content_state} />
                        </button>
                      </li>
                    ))}
                  </ul>
                  {data.working_version && !data.versions.some((x) => x.id === data.working_version!.id && x.is_viewing) ? <p className="mt-2 text-xs text-muted">Bản đang biên soạn: {data.working_version.label} ({stateLabel(data.working_version.content_state).toLowerCase()}, revision {data.working_version.revision}).</p> : null}
                </Card>

                <Card title="Lượt duyệt">
                  {data.approvals.length ? (
                    <ul className="space-y-3 text-sm">
                      {data.approvals.map((a) => (
                        <li key={a.id} className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2"><span className="font-semibold text-navy">{a.code} · {a.version_label}</span><StateChip map={APPROVAL_STATE} value={a.state} /></div>
                          <p className="text-xs text-muted">{a.decided_by ? `${a.decided_by.display_name} · ${vnDateTime(a.decided_at)}` : `Chờ ${a.reviewers.map((r) => r.display_name).join(", ")}`} · <HashText hash={a.content_hash} /></p>
                        </li>
                      ))}
                    </ul>
                  ) : <p className="text-sm text-muted">Chưa có lượt duyệt trong phạm vi bạn được xem.</p>}
                </Card>

                <Card title="Nguồn gốc">
                  <p className="text-sm text-navy">{data.document.origin}</p>
                  {data.sources.length ? (
                    <ul className="mt-2 space-y-1 text-sm">
                      {data.sources.map((s) => <li key={s.id} className="text-muted">{SOURCE_KIND[s.kind] ?? s.kind}{s.file_name ? ` · ${s.file_name}` : ""}{s.remote_revision ? ` · bản ${s.remote_revision}` : ""}{s.access_lost_at ? " · mất quyền nguồn" : ""}</li>)}
                    </ul>
                  ) : null}
                  {data.revocations.length ? (
                    <div className="mt-3 space-y-1">
                      {data.revocations.map((r) => <Notice key={r.code} tone="danger" title={`${r.code} · thu hồi ${r.version_label ?? "toàn tài liệu"}`}>{r.reason} · {vnDateTime(r.revoked_at)}</Notice>)}
                    </div>
                  ) : null}
                </Card>
              </div>
            </div>
          );
        }}
      </ApiState>
      <SourceDrawer anchorId={anchor} onClose={() => setAnchor(null)} />
      <ConfirmDialog open={restoreOpen} onClose={() => setRestoreOpen(false)} title={`Phục hồi nội dung ${d?.version?.label ?? ""}`} description="Tạo phiên bản MỚI mang nội dung bản này. Bản mới phải gửi duyệt và phát hành lại; lịch sử, lượt duyệt cũ và số phiên bản được giữ nguyên." confirmLabel="Tạo bản phục hồi" requireReason loading={restore.pending} onConfirm={async (why) => { const r = await restore.run(why); if (r) { setRestoreOpen(false); toast.push({ tone: "success", title: `Đã tạo ${r.data.label} từ nội dung cũ`, detail: "Mở trang biên soạn để gửi duyệt" }); router.push(`/documents/${id}/edit`); } }} />
      <Modal open={crOpen} onClose={() => setCrOpen(false)} title={`Đề nghị chỉnh sửa ${d?.document.code ?? ""} · ${d?.version?.label ?? ""}`} size="md">
        {created ? (
          <div className="space-y-3 text-sm">
            <Notice tone="success" title={`Đã tạo ${created.code}`}>Chuyển {created.owner?.display_name ?? "chủ sở hữu"} xem xét. Bản hiện hành chưa bị sửa.{created.revoke_decision_by_owner ? " Mức ảnh hưởng cao: chủ sở hữu quyết định có thu hồi hay không." : ""}</Notice>
            <div className="flex justify-end"><Button onClick={() => setCrOpen(false)}>Đóng</Button></div>
          </div>
        ) : d?.version ? (
          <ChangeRequestForm documentId={d.document.id} versionId={d.version.id} sections={d.version.sections} channel="web" onCreated={(r) => { setCreated(r); st.reload(); }} />
        ) : null}
      </Modal>
    </div>
  );
}
