"use client";
/**
 * S16 Kiểm duyệt và chất lượng bài (/reviews/:id, id = content id) · nhóm G3 (docs/spec/ui/SEO_16.jpg).
 * Ma trận cổng chất lượng (chạy lại bằng code), diff bản trước/bản hiện tại, claim và nguồn, quyết định theo giai đoạn.
 * Approval gắn revision + body_hash; còn blocker thì nút duyệt khoá. Trên điện thoại: chứng cứ hiển thị trước nút duyệt.
 */
import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { CheckCircle2, MessageSquareWarning, PlayCircle, XCircle } from "lucide-react";
import { Button, Card, EmptyState, Field, KeyValue, Modal, Notice, Select, StateBadge, StatusBadge, Textarea, cn, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { BlockDiffList, BodyView, GateList, GateSummary, ProblemNotice, RIGHTS_LABEL, RIGHTS_TONE, STAGE_LABEL, type ContentBody, type Gate } from "@/components/g3-shared";
import { api, useAction, useApi } from "@/lib/api";
import { dateTime } from "@/lib/format";

interface Detail {
  content: { id: string; title: string; slug: string; state: string; target_url: string; author: string | null; expert_name: string | null; reviewer_name: string | null; version: number; meta_title: string | null; meta_description: string | null; quality_score: number | null };
  site: { id: string; domain: string };
  revision: { id: string; revision_no: number; body: ContentBody; body_hash: string; created_at: string; source: string; word_count: number } | null;
  base_revision: { id: string; revision_no: number; label: string } | null;
  diff: { block_id: string; kind: "added" | "removed" | "changed"; before?: string; after?: string }[];
  brief: { id: string; title: string; status: string; intent: string; unique_value: string; questions: string[]; acceptance: string[] } | null;
  checks: { gates: (Gate & { checked_at: string })[]; blocked: boolean; score: number; ran_at: string } | null;
  older_check_rows: number;
  live: { gates: Gate[]; summary: { blocked: boolean; blockers: Gate[]; warnings: Gate[]; score: number } } | null;
  claims: { id: string; assertion: string; status: string; importance: string; block_ids: string[]; evidence: { document_id: string; title: string | null; rights: string | null; state: string | null; locator: string | null }[] }[];
  assets: { usage_id: string; filename: string; block_id: string | null; rights_status: string; problem: string | null; alt_text: string | null; decorative: boolean }[];
  similar: { content_id: string; title: string; similarity: number }[];
  approvals: { id: string; stage: string; stage_label: string; decision: string; state: string; comment: string | null; block_id: string | null; reviewer_name: string; created_at: string; expires_at: string | null; valid_for_current: boolean; body_hash: string }[];
  stages: { stage: string; label: string; approved: boolean; approved_by: string | null; can_approve: boolean; reason: string | null }[];
  next_stage: string | null;
  can: { run_checks: boolean; request_changes: boolean; request_changes_reason: string | null };
  approval_ttl_days: number;
}

export default function ReviewDetailPage() {
  const { id } = useParams<{ id: string }>();
  const toast = useToast();
  const state = useApi<Detail>(`/reviews/${id}`);
  const [approveStage, setApproveStage] = React.useState<string | null>(null);
  const [changes, setChanges] = React.useState<{ decision: "request_changes" | "reject"; stage: string; block_id: string; comment: string } | null>(null);
  const [highlight, setHighlight] = React.useState<Set<string>>(new Set());

  const runChecks = useAction(async (key) => {
    const r = await api.post<{ blocked: boolean; score: number }>(`/reviews/${id}/checks`, {}, key);
    toast.push({ tone: r.data.blocked ? "warning" : "success", title: r.data.blocked ? "Còn lỗi chặn" : "Không có lỗi chặn", detail: `Điểm nội bộ ${r.data.score}/100 (không phải điểm Google)` });
    state.reload();
    return r;
  });
  const decide = useAction(async (key, body: Record<string, unknown>) => {
    const d = state.data!;
    const r = await api.post<{ state: string }>(`/reviews/${id}/decisions`, { ...body, expected_revision_id: d.revision!.id, expected_body_hash: d.revision!.body_hash }, key);
    toast.push({ tone: "success", title: body.decision === "approve" ? `Đã duyệt ${STAGE_LABEL[String(body.stage)]}` : body.decision === "reject" ? "Đã từ chối" : "Đã yêu cầu sửa", detail: `Trạng thái bài: ${r.data.state}` });
    setApproveStage(null);
    setChanges(null);
    state.reload();
    return r;
  });

  return (
    <div className="space-y-5">
      <ApiState state={state}>
        {(d) => {
          const gates = d.live?.gates ?? [];
          const blockers = d.live?.summary.blockers ?? [];
          const stageDef = d.stages.find((s) => s.stage === approveStage);
          return (
            <>
              <PageHeader
                title={d.content.title}
                breadcrumb={[{ href: "/reviews", label: "Kiểm duyệt" }, { href: `/reviews/${id}`, label: d.revision ? `Revision ${d.revision.revision_no}` : "Chưa có revision" }]}
                badges={<StateBadge state={d.content.state} />}
                actions={<>
                  <Link href={`/content/${id}/edit`} className="text-sm font-semibold text-primary hover:underline">Mở trình biên tập</Link>
                  <Button icon={<PlayCircle className="h-4 w-4" />} loading={runChecks.pending} disabledReason={d.can.run_checks ? (d.revision ? null : "Bài chưa có revision") : "Cần quyền kiểm duyệt hoặc gửi duyệt"} onClick={() => runChecks.run()}>Chạy kiểm tra</Button>
                </>}
              />
              <MetaBar meta={state.meta} onRefresh={state.reload} />
              <ProblemNotice error={runChecks.error} />
              <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
                <div className="min-w-0 space-y-5 xl:col-span-8">
                  <Card title="Ma trận chất lượng" subtitle="Điểm kiểm tra nội bộ, không phải điểm Google. Không dùng AI detector." actions={d.live ? <GateSummary score={d.live.summary.score} blockers={blockers.length} warnings={d.live.summary.warnings.length} /> : null}>
                    {d.checks ? <p className="mb-3 text-xs text-muted">Lần kiểm tra đã lưu cho revision này: {dateTime(d.checks.ran_at)}. Danh sách dưới tính lại theo dữ liệu hiện tại (claim, quyền ảnh có thể đã đổi).</p> : <Notice tone="warning" className="mb-3">Chưa chạy kiểm tra cho revision hiện tại{d.older_check_rows ? " (có kết quả của revision cũ, không dùng cho bản này)" : ""}. Bấm Chạy kiểm tra để lưu kết quả trước khi duyệt.</Notice>}
                    {gates.length ? <GateList gates={gates} /> : <EmptyState title="Chưa có revision để kiểm tra" />}
                  </Card>
                  <Card title="Khác biệt nội dung" subtitle={d.base_revision ? `${d.base_revision.label} (revision ${d.base_revision.revision_no}) → bản đang duyệt (revision ${d.revision?.revision_no})` : "Bản đầu tiên: xem toàn bài"}>
                    {d.base_revision ? <BlockDiffList diff={d.diff} /> : d.revision ? <BodyView body={d.revision.body} highlight={highlight} /> : null}
                  </Card>
                  <Card title="Claim và bằng chứng">
                    {d.claims.length ? (
                      <ul className="space-y-2">
                        {d.claims.map((c) => (
                          <li key={c.id} className={cn("rounded-md border p-3 text-sm", ["revoked", "needs_evidence", "disputed", "expired"].includes(c.status) ? "border-danger/40 bg-danger-soft/30" : "border-border")}>
                            <div className="flex flex-wrap items-center gap-2"><StateBadge state={c.status} />{c.importance === "high" ? <StatusBadge tone="warning">Quan trọng</StatusBadge> : null}<button type="button" className="text-xs text-primary hover:underline" onClick={() => setHighlight(new Set(c.block_ids))}>Block {c.block_ids.join(", ") || "N/A"}</button></div>
                            <p className="mt-1 font-semibold text-navy">{c.assertion}</p>
                            {c.evidence.length ? <ul className="mt-1 space-y-0.5 text-xs text-muted">{c.evidence.map((e) => <li key={e.document_id}>{e.title ?? e.document_id} · {e.locator ?? "N/A"} · {e.rights === "public" ? "công khai" : "nội bộ"}{e.state && e.state !== "active" ? ` · ${e.state}` : ""}</li>)}</ul> : <p className="mt-1 text-xs text-danger">Chưa có bằng chứng</p>}
                          </li>
                        ))}
                      </ul>
                    ) : <p className="text-sm text-muted">Bài không gắn claim nào.</p>}
                  </Card>
                  <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                    <Card title="Ảnh và quyền sử dụng">
                      {d.assets.length ? <ul className="space-y-1.5 text-sm">{d.assets.map((a) => <li key={a.usage_id} className="flex flex-wrap items-center justify-between gap-2"><span className="min-w-0 break-all">{a.filename}{a.block_id ? ` · ${a.block_id}` : ""}{!a.decorative && !a.alt_text ? <span className="block text-xs text-warning">Thiếu alt</span> : null}</span><StatusBadge tone={RIGHTS_TONE[a.rights_status] ?? "neutral"}>{a.problem ?? RIGHTS_LABEL[a.rights_status]}</StatusBadge></li>)}</ul> : <p className="text-sm text-muted">Không dùng ảnh.</p>}
                    </Card>
                    <Card title="Trùng lặp nội bộ" subtitle="Shingle 5 từ với bài cùng site">
                      {d.similar.length ? <ul className="space-y-1 text-sm">{d.similar.map((s) => <li key={s.content_id} className="flex justify-between gap-2"><span className="truncate">{s.title}</span><span className="tabular-nums text-muted">{Math.round(s.similarity * 100)}%</span></li>)}</ul> : <p className="text-sm text-muted">Không có đoạn trùng.</p>}
                    </Card>
                  </div>
                </div>

                <div className="space-y-5 xl:col-span-4">
                  <Card title="Quyết định theo giai đoạn" subtitle={d.revision ? `Gắn revision ${d.revision.revision_no} · ${d.revision.body_hash.slice(0, 19)}…` : undefined}>
                    {blockers.length ? <Notice tone="danger" className="mb-3" title={`${blockers.length} lỗi chặn`}>Xử lý từng lỗi trước khi duyệt: {blockers.map((b) => b.label).join(", ")}.</Notice> : null}
                    <ol className="space-y-2">
                      {d.stages.map((s) => (
                        <li key={s.stage} className="rounded-md border border-border p-3">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-sm font-semibold text-navy">{s.label}</span>
                            {s.approved ? <StatusBadge tone="success">Đã duyệt{ s.approved_by ? `: ${s.approved_by}` : ""}</StatusBadge> : <StatusBadge tone="neutral">Chưa duyệt</StatusBadge>}
                          </div>
                          {!s.approved ? <Button className="mt-2 w-full" variant={s.stage === d.next_stage ? "primary" : "secondary"} size="sm" icon={<CheckCircle2 className="h-4 w-4" />} disabledReason={s.can_approve ? null : s.reason} onClick={() => setApproveStage(s.stage)}>Duyệt phiên bản ({s.label})</Button> : null}
                        </li>
                      ))}
                    </ol>
                    <div className="mt-3 grid grid-cols-2 gap-2">
                      <Button icon={<MessageSquareWarning className="h-4 w-4" />} variant="primary" disabledReason={d.can.request_changes ? null : d.can.request_changes_reason} onClick={() => setChanges({ decision: "request_changes", stage: d.next_stage ?? "editorial", block_id: "", comment: "" })}>Yêu cầu sửa</Button>
                      <Button icon={<XCircle className="h-4 w-4" />} variant="danger" disabledReason={d.can.request_changes ? null : d.can.request_changes_reason} onClick={() => setChanges({ decision: "reject", stage: d.next_stage ?? "editorial", block_id: "", comment: "" })}>Từ chối</Button>
                    </div>
                    <p className="mt-2 text-xs text-muted">Approval hết hạn sau {d.approval_ttl_days} ngày; sửa nội dung sau khi duyệt làm approval mất hiệu lực.</p>
                  </Card>
                  <Card title="Thông tin bài">
                    <KeyValue items={[
                      { label: "Tác giả", value: d.content.author ?? "Thiếu" },
                      { label: "Chuyên gia", value: d.content.expert_name ?? "Không yêu cầu" },
                      { label: "URL", value: <span className="break-all">{d.content.target_url}</span> },
                      { label: "Brief", value: d.brief ? <Link href={`/briefs/${d.brief.id}`} className="text-primary hover:underline">{d.brief.status === "approved" ? "Đã duyệt" : "Chưa duyệt"}</Link> : "Không có" }
                    ]} />
                  </Card>
                  <Card title="Lịch sử quyết định">
                    {d.approvals.length ? (
                      <ul className="space-y-2 text-sm">
                        {[...d.approvals].reverse().map((a) => (
                          <li key={a.id} className="rounded-md border border-border p-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-2"><span className="font-semibold text-navy">{a.stage_label}</span><StateBadge state={a.state} /></div>
                            <p className="text-xs text-muted">{a.reviewer_name} · {dateTime(a.created_at)}{a.block_id ? ` · block ${a.block_id}` : ""}</p>
                            {a.comment ? <p className="mt-1 text-xs">{a.comment}</p> : null}
                            {a.decision === "approve" ? <p className={cn("mt-1 text-xs", a.valid_for_current ? "text-success" : "text-muted")}>{a.valid_for_current ? "Khớp bản hiện tại" : "Không áp dụng cho bản hiện tại"}</p> : null}
                          </li>
                        ))}
                      </ul>
                    ) : <p className="text-sm text-muted">Chưa có quyết định.</p>}
                  </Card>
                </div>
              </div>

              <Modal open={Boolean(approveStage)} onClose={() => setApproveStage(null)} title={`Duyệt ${stageDef?.label ?? ""}`} footer={<>
                <Button onClick={() => setApproveStage(null)}>Huỷ</Button>
                <Button variant="primary" loading={decide.pending} disabledReason={blockers.length ? "Còn lỗi chặn" : stageDef?.reason ?? null} onClick={() => decide.run({ stage: approveStage, decision: "approve" })}>Duyệt revision {d.revision?.revision_no}</Button>
              </>}>
                <div className="space-y-3 text-sm">
                  <ProblemNotice error={decide.error} />
                  <KeyValue items={[
                    { label: "Đối tượng", value: d.content.title },
                    { label: "Revision / hash", value: `${d.revision?.revision_no} · ${d.revision?.body_hash.slice(0, 23)}…` },
                    { label: "Phạm vi", value: <span className="break-all">{d.content.target_url}</span> },
                    { label: "Thay đổi so với bản trước", value: d.base_revision ? `${d.diff.length} block` : "Bản đầu tiên" },
                    { label: "Lỗi chặn", value: blockers.length ? blockers.map((b) => b.label).join(", ") : "Không có" }
                  ]} />
                  <Notice tone="info">Hệ quả: approval gắn đúng nội dung này (hash), hết hạn sau {d.approval_ttl_days} ngày. {approveStage === "final" ? "Duyệt cuối cho phép tạo changeset xuất bản qua gateway (vẫn cần preflight và duyệt changeset)." : "Bài chưa được xuất bản ở bước này."}</Notice>
                </div>
              </Modal>
              <Modal open={Boolean(changes)} onClose={() => setChanges(null)} title={changes?.decision === "reject" ? "Từ chối phiên bản" : "Yêu cầu sửa"} footer={<>
                <Button onClick={() => setChanges(null)}>Huỷ</Button>
                <Button variant={changes?.decision === "reject" ? "danger" : "primary"} loading={decide.pending} disabledReason={(changes?.comment.trim().length ?? 0) < 5 ? "Ghi rõ cần sửa gì (ít nhất 5 ký tự)" : null} onClick={() => changes && decide.run({ stage: changes.stage, decision: changes.decision, comment: changes.comment.trim(), ...(changes.block_id ? { block_id: changes.block_id } : {}) })}>{changes?.decision === "reject" ? "Từ chối" : "Gửi yêu cầu sửa"}</Button>
              </>}>
                {changes ? (
                  <div className="space-y-3">
                    <ProblemNotice error={decide.error} />
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <Field label="Giai đoạn" htmlFor="ch-stage"><Select id="ch-stage" value={changes.stage} onChange={(e) => setChanges({ ...changes, stage: e.target.value })}>{d.stages.map((s) => <option key={s.stage} value={s.stage}>{s.label}</option>)}</Select></Field>
                      <Field label="Gắn vào đoạn" htmlFor="ch-block"><Select id="ch-block" value={changes.block_id} onChange={(e) => setChanges({ ...changes, block_id: e.target.value })}><option value="">Cả bài</option>{d.revision?.body.blocks.map((b) => <option key={b.id} value={b.id}>{b.id}: {b.text.slice(0, 40)}</option>)}</Select></Field>
                    </div>
                    <Field label="Nhận xét" required htmlFor="ch-cmt"><Textarea id="ch-cmt" rows={4} value={changes.comment} onChange={(e) => setChanges({ ...changes, comment: e.target.value })} /></Field>
                  </div>
                ) : null}
              </Modal>
            </>
          );
        }}
      </ApiState>
    </div>
  );
}
