"use client";
/**
 * S06 Nguồn, bằng chứng và claim (docs/spec/ui/SEO_06.jpg). Chọn claim mở đoạn nguồn + locator; "Chấp nhận phiên bản"
 * chỉ áp cho claim và version đang chọn; claim quan trọng thiếu bằng chứng hiệu lực chặn xuất bản theo policy.
 * Thu hồi claim cho xem nội dung/brief phụ thuộc trước khi xác nhận. Mâu thuẫn do owner xác nhận, không tự chọn bên.
 */
import * as React from "react";
import Link from "next/link";
import { CheckCircle2, ExternalLink, Layers, Link2, Plus, Search, ShieldAlert, ShieldX, UserCheck } from "lucide-react";
import { AuditTimeline, Button, Card, ConfirmDialog, EmptyState, Field, Input, MetricCard, Modal, Notice, Select, StateBadge, StatusBadge, Textarea, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { ApiError, api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { dateTime, number } from "@/lib/format";
import { RIGHTS_LABEL, RIGHTS_TONE, vnDate } from "@/components/g1-common";

interface Evidence { id: string; document_id: string; document_title: string; document_state: string; rights: string; trust_level: string; chunk_id: string | null; locator: string; source_revision: number; document_revision: number; excerpt: string | null; usable: boolean; unusable_reason: string | null; added_by: string; created_at: string | null }
interface Claim {
  id: string; assertion: string; category: string; importance: string; status: string; effective_status: string; version: number; valid_until: string | null; expired: boolean;
  created_by: { id: string; name: string; type: string }; reviewer: { id: string; name: string } | null; reviewed_at: string | null; created_at: string | null; updated_at: string | null;
  evidence: Evidence[]; usable_evidence: number;
  dependents: { content_id: string | null; content_title: string | null; content_state: string | null; target_url: string | null; brief_id: string | null; brief_title: string | null; block_id: string | null }[];
  open_conflicts: { id: string; title: string }[]; blocks_publish: boolean; publish_note: string | null;
  reviews: { id: string; decision: string; note: string | null; reviewer_name: string; reviewer_type: string; claim_version: number; from_status: string | null; to_status: string | null; created_at: string | null }[];
  verify_blockers: string[]; can: { verify: boolean; dispute: boolean; request_expert: boolean; revoke: boolean; add_evidence: boolean };
}
interface Data { items: Claim[]; summary: { total: number; verified: number; needs_review: number; revoked: number; blocking_claims: number; blocked_content: number; open_conflicts: number }; policy: string; can: { create: boolean; review: boolean } }
interface Hit { chunk_id: string; document_title: string; locator: string; revision: number; rights: string; text: string; citation: string }

const DECISION_LABEL: Record<string, string> = { created: "Tạo claim", verify: "Xác minh", dispute: "Đánh dấu tranh chấp", request_expert: "Yêu cầu chuyên gia", revoke: "Thu hồi", evidence_added: "Gắn bằng chứng", reopen: "Mở lại rà soát" };
const STATUS_OPTIONS: [string, string][] = [["", "Tất cả trạng thái"], ["needs_evidence", "Thiếu bằng chứng"], ["disputed", "Mâu thuẫn"], ["verified", "Đã xác minh"], ["expired", "Hết hạn"], ["revoked", "Thu hồi"], ["draft", "Nháp"]];

export function ClaimsScreen() {
  const toast = useToast();
  const [f, setF] = useUrlState({ status: "", importance: "", q: "", id: "" });
  const state = useApi<Data>(`/claims${qs({ status: f.status || null, importance: f.importance || null, q: f.q || null })}`);
  const [qInput, setQInput] = React.useState(f.q);
  React.useEffect(() => { const h = setTimeout(() => { if (qInput !== f.q) setF({ q: qInput || null, id: null }); }, 350); return () => clearTimeout(h); }, [qInput, f.q, setF]);
  const items = state.data?.items ?? [];
  const sel = items.find((c) => c.id === f.id) ?? items[0] ?? null;
  const [note, setNote] = React.useState("");
  const [validUntil, setValidUntil] = React.useState("");
  const [revokeOpen, setRevokeOpen] = React.useState(false);
  const [evOpen, setEvOpen] = React.useState(false);
  const [createOpen, setCreateOpen] = React.useState(false);
  React.useEffect(() => { setNote(""); setValidUntil(sel?.valid_until ?? ""); }, [sel?.id, sel?.version, sel?.valid_until]);

  const review = useAction(async (key, decision: string, extra: Record<string, unknown> = {}) => {
    if (!sel) return null;
    try {
      const r = await api.post<{ status: string; work_item_id?: string }>(`/claims/${sel.id}/review`, { decision, expected_version: sel.version, ...(note.trim() ? { note: note.trim() } : {}), ...extra }, key);
      toast.push({ tone: "success", title: decision === "verify" ? `Đã xác minh claim (phiên bản ${sel.version})` : decision === "revoke" ? "Đã thu hồi claim" : decision === "dispute" ? "Đã đánh dấu tranh chấp" : "Đã giao chuyên gia xác minh", detail: decision === "verify" ? "Chỉ áp cho claim này; claim khác thiếu bằng chứng vẫn chặn bài" : decision === "revoke" ? "Changeset phụ thuộc chưa thực thi sẽ bị vô hiệu" : r.data.work_item_id ? `Nhiệm vụ ${r.data.work_item_id}` : undefined });
      setRevokeOpen(false);
      state.reload();
      return r;
    } catch (e) {
      if ((e as ApiError).code === "VERSION_CONFLICT") state.reload();
      throw e;
    }
  });

  return (
    <div className="space-y-5">
      <PageHeader
        title="Nguồn, bằng chứng và claim"
        breadcrumb={[{ href: "/knowledge", label: "Bộ não SEO" }, { href: "/knowledge/claims", label: "Nguồn, bằng chứng và claim" }]}
        actions={<Button variant="primary" icon={<Plus className="h-4 w-4" />} disabledReason={state.data && !state.data.can.create ? "Cần quyền quản lý tri thức hoặc duyệt claim" : null} onClick={() => setCreateOpen(true)}>Tạo claim</Button>}
      />
      <MetaBar meta={state.meta} onRefresh={state.reload} label="Trạng thái claim tính đến" />
      <ApiState state={state}>
        {(d) => (
          <>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <MetricCard label="Tổng số claim" icon={<Layers className="h-5 w-5" />} value={number(d.summary.total)} source={d.summary.revoked ? `${d.summary.revoked} đã thu hồi` : undefined} />
              <MetricCard label="Có nguồn (đã xác minh)" icon={<CheckCircle2 className="h-5 w-5" />} value={number(d.summary.verified)} />
              <MetricCard label="Cần xác minh" icon={<Search className="h-5 w-5" />} value={number(d.summary.needs_review)} source={d.summary.open_conflicts ? `${d.summary.open_conflicts} mâu thuẫn nguồn đang mở` : undefined} />
              <MetricCard label="Nội dung bị chặn xuất bản" icon={<ShieldAlert className="h-5 w-5" />} value={number(d.summary.blocked_content)} source={`${d.summary.blocking_claims} claim quan trọng chưa xác minh`} />
            </div>
            <Notice tone="danger" title="Policy">{d.policy}.</Notice>
            <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
              <Card title={`Danh sách claim (${d.items.length})`} className="min-w-0">
                <div className="mb-3 grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-1 2xl:grid-cols-2">
                  <label className="sr-only" htmlFor="cl-q">Tìm claim</label>
                  <Input id="cl-q" placeholder="Tìm claim..." value={qInput} onChange={(e) => setQInput(e.target.value)} />
                  <Select aria-label="Trạng thái claim" value={f.status} onChange={(e) => setF({ status: e.target.value || null, id: null })}>{STATUS_OPTIONS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select>
                  <Select aria-label="Mức độ" value={f.importance} onChange={(e) => setF({ importance: e.target.value || null, id: null })}><option value="">Mọi mức độ</option><option value="high">Quan trọng</option><option value="normal">Thường</option></Select>
                </div>
                {d.items.length ? (
                  <ul className="space-y-2" aria-label="Claim">
                    {d.items.map((c) => (
                      <li key={c.id}>
                        <button type="button" onClick={() => setF({ id: c.id })} aria-pressed={sel?.id === c.id} className={`w-full rounded-lg border p-3 text-left hover:border-primary/50 ${sel?.id === c.id ? "border-primary bg-primary-soft/40" : "border-border"}`}>
                          <span className="flex items-start justify-between gap-2"><span className="font-semibold text-navy">{c.assertion}</span><StateBadge state={c.effective_status} label={c.effective_status === "verified" ? "Có nguồn" : c.effective_status === "needs_evidence" ? "Cần xác minh" : undefined} /></span>
                          <span className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted">Mức độ: {c.importance === "high" ? "Quan trọng" : "Thường"} · v{c.version} · {c.category}{c.blocks_publish ? <StatusBadge tone="danger" icon={<ShieldX className="h-3 w-3" />}>Chặn xuất bản</StatusBadge> : null}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : <EmptyState title="Không có claim trong phạm vi lọc" />}
              </Card>

              <Card title="Đối chiếu nguồn và bằng chứng" className="min-w-0">
                {sel ? (
                  <div className="space-y-3">
                    <div className="rounded-lg bg-primary-soft p-3">
                      <p className="font-semibold text-navy">Claim: {sel.assertion}</p>
                      <p className="text-xs text-muted">Mức độ: {sel.importance === "high" ? "Quan trọng" : "Thường"} · Phiên bản: v{sel.version} · Hiệu lực tới {vnDate(sel.valid_until)}{sel.expired ? " (đã hết hạn)" : ""} · Tạo bởi {sel.created_by.name}{sel.created_by.type === "agent" ? " (agent)" : ""}</p>
                    </div>
                    <div className="flex items-center justify-between gap-2"><p className="text-sm font-semibold text-navy">Trích đoạn nguồn ({sel.evidence.length})</p><StatusBadge tone={sel.usable_evidence ? "success" : "danger"}>{sel.usable_evidence} bằng chứng hiệu lực</StatusBadge></div>
                    {sel.evidence.length ? (
                      <ul className="space-y-2">
                        {sel.evidence.map((e) => (
                          <li key={e.id} className={`rounded-md border p-3 text-sm ${e.usable ? "border-border" : "border-warning/40 bg-warning-soft"}`}>
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-semibold text-navy">{e.document_title}</span>
                              <Link href={`/knowledge?doc=${e.document_id}`} className="inline-flex items-center gap-1 text-xs font-semibold text-primary">Mở nguồn <ExternalLink className="h-3 w-3" aria-hidden /></Link>
                            </div>
                            <p className="text-[11px] text-muted"><span className="font-mono">{e.locator}</span> · phiên bản nguồn {e.source_revision}{e.source_revision !== e.document_revision ? ` (hiện tại ${e.document_revision})` : ""} · <StatusBadge tone={RIGHTS_TONE[e.rights] ?? "neutral"}>{RIGHTS_LABEL[e.rights] ?? e.rights}</StatusBadge> · gắn bởi {e.added_by}</p>
                            <blockquote className="mt-1.5 rounded bg-subtle p-2 text-text">{e.excerpt ?? "Nội dung hạn chế"}</blockquote>
                            {!e.usable ? <p className="mt-1 text-xs font-semibold text-warning">Không tính là bằng chứng hiệu lực: {e.unusable_reason}</p> : null}
                          </li>
                        ))}
                      </ul>
                    ) : <Notice tone="warning" title="Chưa có bằng chứng">Claim chưa gắn đoạn nguồn nào.</Notice>}
                    <div>
                      <p className="mb-1 text-sm font-semibold text-navy">Nội dung và brief phụ thuộc ({sel.dependents.length})</p>
                      {sel.dependents.length ? (
                        <ul className="space-y-1 text-sm">
                          {sel.dependents.map((x, i) => <li key={i} className="flex flex-wrap items-center justify-between gap-2"><span>{x.content_title ?? x.brief_title ?? "N/A"}{x.block_id ? <span className="text-xs text-muted"> · khối {x.block_id}</span> : null}</span>{x.content_state ? <StateBadge state={x.content_state} /> : null}</li>)}
                        </ul>
                      ) : <p className="text-sm text-muted">Chưa có nội dung dùng claim này.</p>}
                      {sel.publish_note ? <p className="mt-1 text-xs font-semibold text-danger">{sel.publish_note}</p> : null}
                    </div>
                    {sel.open_conflicts.length ? <Notice tone="warning" title="Đang có mâu thuẫn nguồn">{sel.open_conflicts.map((k) => k.title).join("; ")}. <Link className="font-semibold text-primary" href="/knowledge?tab=conflicts">Mở mâu thuẫn</Link></Notice> : null}
                  </div>
                ) : <EmptyState title="Chọn một claim" />}
              </Card>

              <Card title="Quyết định của người duyệt" icon={<UserCheck className="h-4 w-4" />} className="min-w-0">
                {sel ? (
                  <div className="space-y-3">
                    {sel.verify_blockers.length ? (
                      <Notice tone="warning" title="Chưa thể chấp nhận phiên bản này">
                        <ul className="list-disc pl-5">{sel.verify_blockers.map((b) => <li key={b}>{b}</li>)}</ul>
                      </Notice>
                    ) : <Notice tone="success" title="Đủ điều kiện xác minh">{sel.usable_evidence} bằng chứng từ nguồn đang hiệu lực.</Notice>}
                    <Field label="Ghi chú" htmlFor="cl-note" hint="Bắt buộc khi đánh dấu tranh chấp"><Textarea id="cl-note" rows={3} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
                    <Field label="Hiệu lực claim tới" htmlFor="cl-valid" hint="Claim có thời hạn phải rà soát lại"><Input id="cl-valid" type="date" value={validUntil} onChange={(e) => setValidUntil(e.target.value)} /></Field>
                    <Button variant="primary" className="w-full" icon={<Link2 className="h-4 w-4" />} disabledReason={sel.can.add_evidence ? null : "Cần quyền quản lý tri thức hoặc duyệt claim"} onClick={() => setEvOpen(true)}>Gắn bằng chứng</Button>
                    <Button className="w-full" icon={<UserCheck className="h-4 w-4" />} loading={review.pending} disabledReason={sel.can.request_expert ? null : "Không có quyền hoặc claim đã thu hồi"} onClick={() => void review.run("request_expert")}>Yêu cầu chuyên gia</Button>
                    <Button className="w-full" icon={<CheckCircle2 className="h-4 w-4" />} loading={review.pending} disabledReason={sel.can.verify ? null : sel.verify_blockers[0] ?? "Không đủ điều kiện"} onClick={() => void review.run("verify", validUntil ? { valid_until: validUntil } : {})}>Chấp nhận phiên bản v{sel.version}</Button>
                    <div className="grid grid-cols-2 gap-2">
                      <Button size="sm" disabledReason={!sel.can.dispute ? "Không có quyền hoặc đã tranh chấp" : note.trim().length < 5 ? "Ghi chú điểm mâu thuẫn trước" : null} onClick={() => void review.run("dispute")}>Đánh dấu tranh chấp</Button>
                      <Button size="sm" variant="danger" disabledReason={sel.can.revoke ? null : "Không có quyền hoặc đã thu hồi"} onClick={() => setRevokeOpen(true)}>Thu hồi claim</Button>
                    </div>
                    {sel.reviews.length ? (
                      <div>
                        <p className="mb-2 text-sm font-semibold text-navy">Lịch sử quyết định</p>
                        <AuditTimeline items={[...sel.reviews].reverse().map((r) => ({ at: dateTime(r.created_at), title: `${DECISION_LABEL[r.decision] ?? r.decision} (v${r.claim_version})`, actor: `${r.reviewer_name}${r.reviewer_type === "agent" ? " (agent)" : ""}`, detail: r.note ?? undefined, tone: r.decision === "verify" ? "success" : r.decision === "revoke" ? "danger" : r.decision === "dispute" || r.decision === "reopen" ? "warning" : "info" }))} />
                      </div>
                    ) : null}
                  </div>
                ) : <EmptyState title="Chọn một claim để duyệt" />}
              </Card>
            </div>
          </>
        )}
      </ApiState>

      <ConfirmDialog
        open={revokeOpen}
        onClose={() => setRevokeOpen(false)}
        onConfirm={(reason) => void review.run("revoke", { reason })}
        title="Thu hồi claim"
        tone="danger"
        confirmLabel="Thu hồi claim"
        requireReason
        loading={review.pending}
        description={sel ? (
          <div className="space-y-2">
            <p>"{sel.assertion}" chuyển sang thu hồi. Changeset phụ thuộc chưa thực thi bị vô hiệu và tạo cảnh báo. Không xoá lịch sử.</p>
            <p className="font-semibold">Phụ thuộc bị ảnh hưởng ({sel.dependents.length}):</p>
            <ul className="list-disc pl-5">{sel.dependents.length ? sel.dependents.map((x, i) => <li key={i}>{x.content_title ?? x.brief_title ?? "N/A"}</li>) : <li>Không có</li>}</ul>
          </div>
        ) : null}
      />
      <EvidenceModal open={evOpen} claim={sel} onClose={() => setEvOpen(false)} onDone={() => { setEvOpen(false); state.reload(); }} />
      <CreateClaimModal open={createOpen} onClose={() => setCreateOpen(false)} onDone={(id) => { setCreateOpen(false); state.reload(); setF({ id }); }} />
    </div>
  );
}

function EvidenceModal({ open, claim, onClose, onDone }: { open: boolean; claim: Claim | null; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [q, setQ] = React.useState("");
  const [query, setQuery] = React.useState<string | null>(null);
  const [pick, setPick] = React.useState<string | null>(null);
  React.useEffect(() => { if (open && claim) { setQ(claim.assertion.slice(0, 80)); setQuery(claim.assertion.slice(0, 80)); setPick(null); } }, [open, claim]);
  const hits = useApi<{ results: Hit[]; excluded_total: number; answer_policy: string }>(open && query && query.length >= 2 ? `/knowledge/retrieve${qs({ q: query, purpose: "internal", limit: 10 })}` : null);
  const attach = useAction(async (key) => {
    if (!claim || !pick) return null;
    const r = await api.post<{ usable: boolean }>(`/claims/${claim.id}/evidence`, { chunk_id: pick, expected_version: claim.version }, key);
    toast.push({ tone: "success", title: "Đã gắn bằng chứng", detail: r.data.usable ? "Nguồn đang hiệu lực: có thể xác minh claim" : "Nguồn chưa kích hoạt: chưa đủ để xác minh" });
    onDone();
    return r;
  });
  return (
    <Modal open={open} onClose={onClose} title="Gắn bằng chứng" size="lg" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={attach.pending} disabledReason={!pick ? "Chọn một đoạn nguồn" : null} onClick={() => void attach.run()}>Gắn đoạn đã chọn</Button></>}>
      <form className="mb-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); setQuery(q.trim()); setPick(null); }}>
        <label className="sr-only" htmlFor="ev-q">Tìm đoạn nguồn</label>
        <Input id="ev-q" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Tìm trong nguồn đang hiệu lực" />
        <Button type="submit" icon={<Search className="h-4 w-4" />} disabledReason={q.trim().length < 2 ? "Nhập ít nhất 2 ký tự" : null}>Tìm</Button>
      </form>
      <p className="mb-2 text-xs text-muted">Chỉ tìm trong nguồn đang hiệu lực, đúng phiên bản, không bị gắn cờ prompt injection (đã lọc trước khi tìm).</p>
      {query ? (
        <ApiState state={hits}>
          {(h) => h.results.length ? (
            <ul className="space-y-2" role="radiogroup" aria-label="Đoạn nguồn">
              {h.results.map((r) => (
                <li key={r.chunk_id}>
                  <label className={`block cursor-pointer rounded-md border p-2.5 text-sm ${pick === r.chunk_id ? "border-primary bg-primary-soft/40" : "border-border"}`}>
                    <input type="radio" name="ev-pick" className="mr-2 accent-[var(--color-primary)]" checked={pick === r.chunk_id} onChange={() => setPick(r.chunk_id)} />
                    <span className="text-[11px] text-muted">{r.citation} · {RIGHTS_LABEL[r.rights]}</span>
                    <span className="mt-1 block text-text">{r.text}</span>
                  </label>
                </li>
              ))}
            </ul>
          ) : <EmptyState title="Không có đoạn phù hợp" description={h.answer_policy} />}
        </ApiState>
      ) : null}
    </Modal>
  );
}

function CreateClaimModal({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: (id: string) => void }) {
  const toast = useToast();
  const [v, setV] = React.useState({ assertion: "", category: "Sản phẩm", importance: "high", valid_until: "" });
  React.useEffect(() => { if (open) setV({ assertion: "", category: "Sản phẩm", importance: "high", valid_until: "" }); }, [open]);
  const create = useAction(async (key) => {
    const r = await api.post<{ id: string }>("/claims", { assertion: v.assertion, category: v.category, importance: v.importance, valid_until: v.valid_until || null }, key);
    toast.push({ tone: "success", title: "Đã tạo claim", detail: "Gắn bằng chứng và nhờ người khác có quyền chuyên gia xác minh" });
    onDone(r.data.id);
    return r;
  });
  return (
    <Modal open={open} onClose={onClose} title="Tạo claim" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={create.pending} disabledReason={v.assertion.trim().length < 5 ? "Nhập phát biểu tối thiểu 5 ký tự" : null} onClick={() => void create.run()}>Tạo</Button></>}>
      <div className="space-y-3">
        <Field label="Phát biểu (claim)" required htmlFor="cc-a"><Textarea id="cc-a" rows={3} value={v.assertion} onChange={(e) => setV({ ...v, assertion: e.target.value })} /></Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Field label="Nhóm" htmlFor="cc-c"><Input id="cc-c" value={v.category} onChange={(e) => setV({ ...v, category: e.target.value })} /></Field>
          <Field label="Mức độ" htmlFor="cc-i"><Select id="cc-i" value={v.importance} onChange={(e) => setV({ ...v, importance: e.target.value })}><option value="high">Quan trọng</option><option value="normal">Thường</option></Select></Field>
          <Field label="Hiệu lực tới" htmlFor="cc-v"><Input id="cc-v" type="date" value={v.valid_until} onChange={(e) => setV({ ...v, valid_until: e.target.value })} /></Field>
        </div>
        <p className="text-xs text-muted">Claim mới ở trạng thái thiếu bằng chứng; người tạo không tự xác minh.</p>
      </div>
    </Modal>
  );
}
