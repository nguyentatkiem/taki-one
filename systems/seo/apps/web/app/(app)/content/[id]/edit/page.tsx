"use client";
/**
 * S15 Trình biên tập AI (/content/:id/edit) · nhóm G3 (docs/spec/ui/SEO_15.jpg).
 * Trái: outline + thông tin brief. Giữa: editor theo block, tab Nội dung/Nguồn/SEO/Phiên bản.
 * Phải: trợ lý AI với patch đề xuất (trước/sau, lý do, nguồn); chấp nhận một patch chỉ sửa đúng block đó.
 * Autosave có debounce, gửi base_revision_id; xung đột mở so sánh, không ghi đè im lặng. Hoàn tác = revision mới.
 */
import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowDown, ArrowUp, Check, ChevronLeft, ChevronRight, History, Plus, RotateCcw, Save, Send, Sparkles, Trash2, Wand2, X } from "lucide-react";
import { Button, Card, EmptyState, Field, Input, KeyValue, Modal, Notice, Select, StateBadge, StatusBadge, Tabs, Textarea, cn, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { BLOCK_LABEL, BlockDiffList, GateList, GateSummary, INTENT_LABEL, JobStatus, ProblemNotice, RIGHTS_LABEL, RIGHTS_TONE, SOURCE_LABEL, TextDiff, useJobWatcher, useUnsavedGuard, type Block, type ContentBody, type Gate } from "@/components/g3-shared";
import { api, ApiError, newIdempotencyKey, useAction, useApi } from "@/lib/api";
import { dateTime } from "@/lib/format";

interface Patch { id: string; block_id: string; base_revision_id: string; before_text: string; after_text: string; rationale: string; source: "ai" | "user"; agent_run_id: string | null; status: string; created_by_name: string; decided_by_name: string | null; created_at: string; decided_at: string | null; citations: { chunk_id: string; claim_id?: string; chunk: { title: string; locator: string; text: string; rights: string } | null }[] }
interface Revision { id: string; revision_no: number; base_revision_id: string | null; body: ContentBody; body_hash: string; title: string; slug: string; meta_title: string | null; meta_description: string | null; author_id: string; source: string; rationale: string | null; created_at: string; word_count: number }
interface Detail {
  content: { id: string; title: string; slug: string; state: string; target_url: string; author_display: string | null; meta_title: string | null; meta_description: string | null; cta: string | null; version: number; updated_at: string; content_type: string; locale: string; expert_name: string | null; reviewer_name: string | null; approved_revision_id: string | null; published_revision_id: string | null };
  site: { id: string; domain: string; timezone: string };
  revision: Revision | null;
  revisions: { id: string; revision_no: number; source: string; author_name: string; created_at: string; rationale: string | null; body_hash: string; is_current: boolean; is_approved: boolean; is_published: boolean }[];
  brief: { id: string; title: string; status: string; intent: string; audience: string; unique_value: string; questions: string[]; outline: { heading: string; reason: string }[]; cta: string | null; approved_hash: string | null; revision: number } | null;
  keyword: { text: string; intent: string | null; volume_point: number | null } | null;
  cluster: string | null;
  patches: Patch[];
  quality: { gates: Gate[]; summary: { blocked: boolean; blockers: Gate[]; warnings: Gate[]; score: number }; note: string } | null;
  claims: { id: string; assertion: string; status: string; importance: string; block_ids: string[]; evidence: { document_id: string; title: string | null; rights: string | null; locator: string | null }[] }[];
  assets: { usage_id: string; asset_id: string; filename: string; block_id: string | null; rights_status: string; problem: string | null; alt_text: string | null; decorative: boolean }[];
  sources: { id: string; document_id: string; locator: string; text: string; title: string }[];
  url: { normalized_url: string; http_status: number | null; indexability: string; index_state: string } | null;
  schedule: { local_datetime: string; timezone: string; state: string } | null;
  approvals: { required: string[]; next: string | null; valid_stages: string[] };
  can: { edit: boolean; edit_reason: string | null; submit: boolean; submit_reason: string | null; ai_rewrite: boolean; ai_rewrite_reason: string | null; decide_patch: boolean; propose_patch: boolean };
}
interface Draft { title: string; slug: string; meta_title: string; meta_description: string; cta: string; blocks: Block[] }

function draftOf(d: Detail): Draft {
  const r = d.revision;
  return { title: r?.title ?? d.content.title, slug: r?.slug ?? d.content.slug, meta_title: d.content.meta_title ?? "", meta_description: d.content.meta_description ?? "", cta: d.content.cta ?? "", blocks: r?.body.blocks ?? [] };
}
const same = (a: Draft | null, b: Draft | null) => JSON.stringify(a) === JSON.stringify(b);
let blockSeq = 0;
function newBlockId(blocks: Block[]): string {
  let n = blocks.length + 1;
  while (blocks.some((b) => b.id === `b${n}`)) n++;
  blockSeq++;
  return `b${n}`;
}

type Tab = "content" | "sources" | "seo" | "versions";

export default function ContentEditorPage() {
  const { id } = useParams<{ id: string }>();
  const toast = useToast();
  const state = useApi<Detail>(`/content/${id}`);
  const [draft, setDraft] = React.useState<Draft | null>(null);
  const [saved, setSaved] = React.useState<Draft | null>(null);
  const [baseRev, setBaseRev] = React.useState<string | null>(null);
  const [tab, setTab] = React.useState<Tab>("content");
  const [sel, setSel] = React.useState<string | null>(null);
  const [patchIdx, setPatchIdx] = React.useState(0);
  const [saveState, setSaveState] = React.useState<{ kind: "idle" | "saving" | "saved" | "error"; at?: string; msg?: string }>({ kind: "idle" });
  const [conflict, setConflict] = React.useState<{ current_revision_id: string; current_revision_no: number | null; current_body: ContentBody | null; current_title: string | null } | null>(null);
  const [viewRev, setViewRev] = React.useState<string | null>(null);
  const { job, watch } = useJobWatcher();
  const dirty = Boolean(draft && saved && !same(draft, saved));
  useUnsavedGuard(dirty);
  const savingRef = React.useRef(false);

  // Nạp bản máy chủ khi không có thay đổi đang gõ
  React.useEffect(() => {
    const d = state.data;
    if (!d) return;
    if (!draft || !dirty || d.revision?.id !== baseRev) {
      if (!dirty || !draft) {
        const fresh = draftOf(d);
        setDraft(fresh);
        setSaved(fresh);
      } else {
        setSaved(draftOf(d));
      }
      setBaseRev(d.revision?.id ?? null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.data]);

  const doSave = React.useCallback(async (source: "user" | "autosave", baseOverride?: string) => {
    const d = state.data;
    if (!d || !draft || savingRef.current) return null;
    savingRef.current = true;
    setSaveState({ kind: "saving" });
    const sent = draft;
    try {
      const key = newIdempotencyKey();
      const r = await api.post<{ unchanged: boolean; revision_id: string; revision_no: number; invalidated_approvals?: number; stale_patches?: number }>(`/content/${id}/revisions`, { base_revision_id: baseOverride ?? baseRev, body: { blocks: sent.blocks }, title: sent.title, slug: sent.slug, meta_title: sent.meta_title || null, meta_description: sent.meta_description || null, cta: sent.cta || null, source }, key);
      setSaved(sent);
      setBaseRev(r.data.revision_id);
      setSaveState({ kind: "saved", at: new Date().toISOString() });
      if (source === "user") toast.push({ tone: "success", title: r.data.unchanged ? "Không có thay đổi" : `Đã lưu revision ${r.data.revision_no}`, detail: r.data.invalidated_approvals ? `${r.data.invalidated_approvals} phê duyệt cũ mất hiệu lực: cần duyệt lại` : r.data.stale_patches ? `${r.data.stale_patches} đề xuất AI cần áp lại trên bản mới` : undefined });
      state.reload();
      return r;
    } catch (e) {
      const err = e as ApiError;
      if (err.code === "VERSION_CONFLICT" && err.details?.current_revision_id) {
        setConflict(err.details as never);
        setSaveState({ kind: "error", msg: "Xung đột phiên bản: mở so sánh" });
      } else {
        setSaveState({ kind: "error", msg: `${err.message} (${err.code})` });
        if (source === "user") toast.push({ tone: "danger", title: err.message, detail: `Mã ${err.code}` });
      }
      return null;
    } finally {
      savingRef.current = false;
    }
  }, [state, draft, baseRev, id, toast]);

  // Autosave debounce 3 giây
  React.useEffect(() => {
    if (!dirty || conflict || !state.data?.can.edit) return;
    const t = setTimeout(() => { void doSave("autosave"); }, 3000);
    return () => clearTimeout(t);
  }, [draft, dirty, conflict, state.data?.can.edit, doSave]);

  const submit = useAction(async (key) => {
    const r = await api.post(`/content/${id}/submit`, { expected_version: state.data!.content.version }, key);
    toast.push({ tone: "success", title: "Đã gửi duyệt", detail: "Bài chuyển sang kiểm chứng dữ kiện" });
    state.reload();
    return r;
  });
  const accept = useAction(async (key, pid: string) => {
    const r = await api.post<{ revision_no: number; stale_patches: number }>(`/content-patches/${pid}/accept`, {}, key);
    toast.push({ tone: "success", title: `Đã áp đề xuất → revision ${r.data.revision_no}`, detail: "Chỉ block được chọn thay đổi" });
    state.reload();
    return r;
  });
  const reject = useAction(async (key, pid: string) => {
    const r = await api.post(`/content-patches/${pid}/reject`, {}, key);
    state.reload();
    return r;
  });
  const rebase = useAction(async (key, pid: string) => {
    const r = await api.post(`/content-patches/${pid}/rebase`, {}, key);
    toast.push({ tone: "success", title: "Đã áp lại đề xuất trên bản hiện tại" });
    state.reload();
    return r;
  });
  const restore = useAction(async (key, revId: string) => {
    const r = await api.post<{ revision_no: number; restored_from: number }>(`/content/${id}/restore`, { revision_id: revId, base_revision_id: baseRev }, key);
    toast.push({ tone: "success", title: `Đã khôi phục nội dung revision ${r.data.restored_from} thành revision ${r.data.revision_no}`, detail: "Lịch sử giữ nguyên" });
    setViewRev(null);
    setDraft(null);
    state.reload();
    return r;
  });
  const rewrite = useAction(async (key, block: Block) => {
    const r = await api.post<{ run_id: string; job_id: string }>("/agent-runs", { agent_code: "A07", mission: `Viết lại đoạn ${block.id} của ${id}`, site_id: state.data!.site.id, facts: { block: { id: block.id, text: block.text }, content_id: id }, terms: block.text.slice(0, 190) }, key);
    const runId = r.data.run_id;
    const base = baseRev;
    watch(r.data.job_id, async (j) => {
      if (j.state !== "done" && j.state !== "succeeded") return;
      try {
        await api.post("/content-patches", { content_id: id, block_id: block.id, base_revision_id: base, agent_run_id: runId }, newIdempotencyKey());
        toast.push({ tone: "success", title: "AI đã đề xuất sửa đoạn", detail: "Xem trước/sau và nguồn ở panel Trợ lý AI" });
      } catch (e) {
        const err = e as ApiError;
        toast.push({ tone: "warning", title: err.message, detail: `Mã ${err.code}` });
      }
      state.reload();
    });
    return r;
  });
  const revDetail = useApi<{ revision: Revision; diff_to_current: { block_id: string; kind: "added" | "removed" | "changed"; before?: string; after?: string }[]; author_name: string | null }>(viewRev ? `/content/${id}/revisions/${viewRev}` : null);

  const setBlock = (bid: string, patch: Partial<Block>) => setDraft((d) => (d ? { ...d, blocks: d.blocks.map((b) => (b.id === bid ? { ...b, ...patch } : b)) } : d));

  return (
    <div className="space-y-5 pb-24">
      <ApiState state={state}>
        {(d) => {
          const f = draft ?? draftOf(d);
          const ro = !d.can.edit;
          const proposed = d.patches.filter((p) => p.status === "proposed");
          const stale = d.patches.filter((p) => p.status === "stale");
          const cur = proposed[Math.min(patchIdx, Math.max(0, proposed.length - 1))];
          const selBlock = f.blocks.find((b) => b.id === sel) ?? null;
          const aiBusy = Boolean(job && !["done", "succeeded", "failed", "dead", "error", "timeout", "blocked", "cancelled", "invalid_scope"].includes(job.status));
          const rewriteReason = !d.can.ai_rewrite ? d.can.ai_rewrite_reason : ro ? d.can.edit_reason : !selBlock ? "Chọn một đoạn trong bài trước" : dirty ? "Lưu thay đổi đang gõ trước (AI đề xuất trên bản đã lưu)" : !selBlock.text.trim() ? "Đoạn đang trống: viết nháp trước" : aiBusy ? "AI đang chạy" : null;
          return (
            <>
              <PageHeader
                title="Trình biên tập AI"
                breadcrumb={[{ href: "/content", label: "Kho nội dung" }, { href: `/content/${id}/edit`, label: d.content.title }]}
                badges={<>
                  <StateBadge state={d.content.state} />
                  <StatusBadge tone="neutral">{d.site.domain}</StatusBadge>
                  {d.revision ? <StatusBadge tone="info">Revision {d.revision.revision_no}</StatusBadge> : null}
                </>}
                actions={<Link href={`/reviews/${id}`} className="text-sm font-semibold text-primary hover:underline">Mở kiểm duyệt</Link>}
              />
              <Notice tone="info" title="Lưu ý quan trọng">Không ghi đè toàn bài khi AI sửa một đoạn; giữ tác giả thật và nguồn. Không có quota số từ hay điểm AI detector.</Notice>
              <MetaBar meta={state.meta} onRefresh={state.reload} />
              {ro ? <Notice tone="warning" title="Chỉ xem">{d.can.edit_reason}</Notice> : null}
              <ProblemNotice error={submit.error ?? accept.error ?? rebase.error ?? restore.error ?? rewrite.error} />

              <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
                {/* Outline + brief */}
                <div className="space-y-5 xl:col-span-3">
                  <Card title="Outline" subtitle="Bấm để tới đoạn">
                    <ol className="space-y-1">
                      <li><span className="flex items-center justify-between rounded-md bg-primary-soft px-2 py-1.5 text-sm font-semibold text-navy"><span className="truncate">{f.title}</span><span className="text-xs text-muted">H1</span></span></li>
                      {f.blocks.filter((b) => b.type === "heading").map((b) => (
                        <li key={b.id}>
                          <button type="button" onClick={() => { setSel(b.id); setTab("content"); document.getElementById(`ed-${b.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" }); }} className={cn("flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-subtle", sel === b.id && "bg-subtle font-semibold")}>
                            <span className="truncate">{b.text || "(trống)"}</span><span className="text-xs text-muted">H2</span>
                          </button>
                        </li>
                      ))}
                    </ol>
                  </Card>
                  <Card title="Thông tin brief">
                    {d.brief ? (
                      <div className="space-y-3 text-sm">
                        <KeyValue items={[
                          { label: "Brief", value: <Link href={`/briefs/${d.brief.id}`} className="text-primary hover:underline">r{d.brief.revision}</Link> },
                          { label: "Trạng thái", value: <StatusBadge tone={d.brief.status === "approved" ? "success" : "warning"}>{d.brief.status === "approved" ? "Đã duyệt" : "Chưa duyệt"}</StatusBadge> },
                          { label: "Ý định", value: INTENT_LABEL[d.brief.intent] ?? d.brief.intent },
                          { label: "Từ khoá chính", value: d.keyword?.text ?? "N/A" },
                          { label: "Cụm chủ đề", value: d.cluster ?? "N/A" }
                        ]} />
                        <div><p className="text-xs font-semibold text-muted">Giá trị riêng</p><p className="text-sm">{d.brief.unique_value || <span className="text-warning">Chưa có</span>}</p></div>
                        {d.brief.questions.length ? <div><p className="text-xs font-semibold text-muted">Câu hỏi cần trả lời</p><ul className="list-disc pl-4 text-sm">{d.brief.questions.map((q) => <li key={q}>{q}</li>)}</ul></div> : null}
                        <p className="text-xs text-muted">Độ dài theo nhiệm vụ người đọc, không có quota số từ để lên hạng.</p>
                      </div>
                    ) : <EmptyState title="Bài chưa gắn brief" description="Gắn brief để đối chiếu ý định và giá trị riêng." />}
                  </Card>
                </div>

                {/* Editor */}
                <div className="min-w-0 xl:col-span-6">
                  <Card bodyClassName="p-0">
                    <Tabs<Tab> className="px-4" value={tab} onChange={setTab} tabs={[{ key: "content", label: "Nội dung" }, { key: "sources", label: "Nguồn", badge: d.claims.length ? <StatusBadge tone="neutral">{d.claims.length}</StatusBadge> : undefined }, { key: "seo", label: "SEO", badge: d.quality?.summary.blockers.length ? <StatusBadge tone="danger">{d.quality.summary.blockers.length}</StatusBadge> : undefined }, { key: "versions", label: "Phiên bản" }]} />
                    <div className="p-4 sm:p-5">
                      {tab === "content" ? (
                        <div className="space-y-4">
                          <Field label="Tiêu đề" htmlFor="ed-title"><Input id="ed-title" value={f.title} disabled={ro} onChange={(e) => setDraft({ ...f, title: e.target.value })} className="text-lg font-bold" /></Field>
                          {f.blocks.map((b, i) => {
                            const claimInfo = (b.claim_ids ?? []).map((c) => d.claims.find((x) => x.id === c)).filter(Boolean) as Detail["claims"];
                            const hasPatch = proposed.some((p) => p.block_id === b.id);
                            const asset = d.assets.filter((a) => a.block_id === b.id);
                            return (
                              <div key={b.id} id={`ed-${b.id}`} onFocus={() => setSel(b.id)} onClick={() => setSel(b.id)} className={cn("rounded-lg border p-3 transition-colors", sel === b.id ? "border-primary bg-primary-soft/30" : "border-border", hasPatch && "ring-1 ring-ai/40")}>
                                <div className="mb-2 flex flex-wrap items-center gap-2">
                                  <Select aria-label={`Loại block ${b.id}`} value={b.type} disabled={ro} onChange={(e) => setBlock(b.id, { type: e.target.value as Block["type"] })} className="h-8 w-auto text-xs">
                                    {Object.entries(BLOCK_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                                  </Select>
                                  <span className="text-xs text-muted">{b.id}</span>
                                  {hasPatch ? <StatusBadge tone="ai">Có đề xuất AI</StatusBadge> : null}
                                  {claimInfo.map((c) => <StateBadge key={c.id} state={c.status} label={`Claim: ${c.status === "verified" ? "đã xác minh" : c.status}`} />)}
                                  {asset.map((a) => <StatusBadge key={a.usage_id} tone={a.problem ? "danger" : "success"}>Ảnh {a.filename}{a.problem ? `: ${a.problem}` : ""}</StatusBadge>)}
                                  <span className="ml-auto flex gap-1">
                                    <button type="button" disabled={ro || i === 0} onClick={() => { const n = [...f.blocks]; [n[i - 1], n[i]] = [n[i], n[i - 1]]; setDraft({ ...f, blocks: n }); }} className="rounded p-1 text-muted hover:bg-subtle disabled:opacity-30" aria-label="Chuyển đoạn lên"><ArrowUp className="h-4 w-4" /></button>
                                    <button type="button" disabled={ro || i === f.blocks.length - 1} onClick={() => { const n = [...f.blocks]; [n[i + 1], n[i]] = [n[i], n[i + 1]]; setDraft({ ...f, blocks: n }); }} className="rounded p-1 text-muted hover:bg-subtle disabled:opacity-30" aria-label="Chuyển đoạn xuống"><ArrowDown className="h-4 w-4" /></button>
                                    <button type="button" disabled={ro || f.blocks.length <= 1} onClick={() => setDraft({ ...f, blocks: f.blocks.filter((x) => x.id !== b.id) })} className="rounded p-1 text-muted hover:text-danger disabled:opacity-30" aria-label="Xoá đoạn"><Trash2 className="h-4 w-4" /></button>
                                  </span>
                                </div>
                                <Textarea aria-label={`Nội dung ${BLOCK_LABEL[b.type]} ${b.id}`} value={b.text} disabled={ro} rows={b.type === "heading" ? 1 : Math.min(10, Math.max(3, Math.ceil(b.text.length / 90)))} onChange={(e) => setBlock(b.id, { text: e.target.value })} className={cn("leading-relaxed", b.type === "heading" ? "text-base font-bold text-navy" : "text-[15px]")} />
                              </div>
                            );
                          })}
                          <Button size="sm" icon={<Plus className="h-4 w-4" />} disabledReason={ro ? d.can.edit_reason : null} onClick={() => { const nid = newBlockId(f.blocks); setDraft({ ...f, blocks: [...f.blocks, { id: nid, type: "paragraph", text: "" }] }); setSel(nid); }}>Thêm đoạn</Button>
                          <p className="border-t border-border pt-3 text-xs text-muted">Tác giả: {d.content.author_display ?? "Chưa có tác giả thật"} · Cập nhật {dateTime(d.content.updated_at)} · URL: {d.content.target_url}</p>
                        </div>
                      ) : tab === "sources" ? (
                        <div className="space-y-5">
                          <section>
                            <h3 className="mb-2 text-sm font-bold text-navy">Claim trong bài</h3>
                            {d.claims.length ? (
                              <ul className="space-y-2">
                                {d.claims.map((c) => (
                                  <li key={c.id} className="rounded-md border border-border p-3 text-sm">
                                    <div className="flex flex-wrap items-center gap-2"><StateBadge state={c.status} />{c.importance === "high" ? <StatusBadge tone="warning">Quan trọng</StatusBadge> : null}<span className="text-xs text-muted">Block {c.block_ids.join(", ") || "N/A"}</span></div>
                                    <p className="mt-1 font-semibold text-navy">{c.assertion}</p>
                                    {c.evidence.length ? <ul className="mt-1 text-xs text-muted">{c.evidence.map((e) => <li key={e.document_id}>{e.title ?? e.document_id} · {e.locator ?? "N/A"} · {e.rights === "public" ? "công khai" : "nội bộ"}</li>)}</ul> : <p className="mt-1 text-xs text-danger">Chưa có bằng chứng</p>}
                                  </li>
                                ))}
                              </ul>
                            ) : <p className="text-sm text-muted">Bài chưa gắn claim nào.</p>}
                          </section>
                          <section>
                            <h3 className="mb-2 text-sm font-bold text-navy">Nguồn công khai được phép trích</h3>
                            <ul className="space-y-2">
                              {d.sources.map((s) => <li key={s.id} className="rounded-md border border-border p-3 text-sm"><p className="text-xs font-semibold text-muted">{s.title} · {s.locator}</p><p>{s.text}</p></li>)}
                            </ul>
                          </section>
                          <section>
                            <h3 className="mb-2 text-sm font-bold text-navy">Ảnh trong bài</h3>
                            {d.assets.length ? <ul className="space-y-1.5 text-sm">{d.assets.map((a) => <li key={a.usage_id} className="flex flex-wrap items-center justify-between gap-2"><span>{a.filename} · block {a.block_id ?? "N/A"}</span><StatusBadge tone={RIGHTS_TONE[a.rights_status] ?? "neutral"}>{a.problem ?? RIGHTS_LABEL[a.rights_status]}</StatusBadge></li>)}</ul> : <p className="text-sm text-muted">Chưa dùng ảnh. Gắn ảnh ở Thư viện media.</p>}
                            <Link href="/assets" className="mt-2 inline-block text-sm text-primary hover:underline">Mở thư viện media</Link>
                          </section>
                        </div>
                      ) : tab === "seo" ? (
                        <div className="space-y-4">
                          <Field label="Slug" htmlFor="ed-slug" hint={d.content.published_revision_id ? "Bài đã đăng: đổi slug cần quy trình redirect riêng" : "Chữ thường không dấu, số, dấu gạch nối"}><Input id="ed-slug" value={f.slug} disabled={ro || Boolean(d.content.published_revision_id)} onChange={(e) => setDraft({ ...f, slug: e.target.value })} /></Field>
                          <Field label="Tiêu đề meta" htmlFor="ed-mt" hint={`${f.meta_title.length} ký tự · hướng dẫn hiển thị, không phải quota`}><Input id="ed-mt" value={f.meta_title} disabled={ro} onChange={(e) => setDraft({ ...f, meta_title: e.target.value })} /></Field>
                          <Field label="Meta description" htmlFor="ed-md" hint={`${f.meta_description.length} ký tự · CMS có thể không ghi trường này nếu plugin SEO chưa xác minh`}><Textarea id="ed-md" rows={3} value={f.meta_description} disabled={ro} onChange={(e) => setDraft({ ...f, meta_description: e.target.value })} /></Field>
                          <Field label="CTA" htmlFor="ed-cta"><Input id="ed-cta" value={f.cta} disabled={ro} onChange={(e) => setDraft({ ...f, cta: e.target.value })} /></Field>
                          <div>
                            <div className="mb-2 flex flex-wrap items-center justify-between gap-2"><h3 className="text-sm font-bold text-navy">Cổng chất lượng (bản đã lưu)</h3>{d.quality ? <GateSummary score={d.quality.summary.score} blockers={d.quality.summary.blockers.length} warnings={d.quality.summary.warnings.length} /> : null}</div>
                            {d.quality ? <GateList gates={d.quality.gates} /> : <p className="text-sm text-muted">Chưa có revision để kiểm tra.</p>}
                            <p className="mt-2 text-xs text-muted">{d.quality?.note}</p>
                          </div>
                          {d.url ? <KeyValue items={[{ label: "URL", value: d.url.normalized_url }, { label: "HTTP", value: d.url.http_status ?? "Chưa kiểm tra" }, { label: "Indexability", value: d.url.indexability }, { label: "Index", value: d.url.index_state }]} /> : null}
                        </div>
                      ) : (
                        <div className="space-y-2">
                          <p className="text-xs text-muted">Revision bất biến. Khôi phục tạo một revision mới với nội dung cũ; không sửa lịch sử.</p>
                          <ul className="divide-y divide-border">
                            {d.revisions.map((r) => (
                              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                                <span className="min-w-0">
                                  <span className="font-semibold text-navy">Revision {r.revision_no}</span> · {SOURCE_LABEL[r.source] ?? r.source} · {r.author_name} · {dateTime(r.created_at)}
                                  {r.rationale ? <span className="block truncate text-xs text-muted">{r.rationale}</span> : null}
                                </span>
                                <span className="flex flex-wrap items-center gap-1.5">
                                  {r.is_current ? <StatusBadge tone="info">Hiện tại</StatusBadge> : null}
                                  {r.is_approved ? <StatusBadge tone="success">Đã duyệt</StatusBadge> : null}
                                  {r.is_published ? <StatusBadge tone="success">Đang đăng</StatusBadge> : null}
                                  {!r.is_current ? <Button size="sm" icon={<History className="h-4 w-4" />} onClick={() => setViewRev(r.id)}>Xem so sánh</Button> : null}
                                </span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  </Card>
                </div>

                {/* Trợ lý AI */}
                <div className="space-y-5 xl:col-span-3">
                  <Card title={<span className="flex items-center gap-2"><Sparkles className="h-4 w-4 text-ai" aria-hidden />Trợ lý AI</span>} subtitle="Đề xuất theo từng đoạn, có nguồn">
                    {cur ? (
                      <div className="space-y-3">
                        <div className="flex items-center justify-between rounded-md bg-ai-soft/60 px-2 py-1.5">
                          <span className="text-sm font-semibold text-navy">Gợi ý chỉnh sửa ({Math.min(patchIdx, proposed.length - 1) + 1}/{proposed.length})</span>
                          <span className="flex gap-1">
                            <button type="button" onClick={() => setPatchIdx((i) => Math.max(0, i - 1))} disabled={patchIdx === 0} className="rounded p-1 hover:bg-surface disabled:opacity-30" aria-label="Đề xuất trước"><ChevronLeft className="h-4 w-4" /></button>
                            <button type="button" onClick={() => setPatchIdx((i) => Math.min(proposed.length - 1, i + 1))} disabled={patchIdx >= proposed.length - 1} className="rounded p-1 hover:bg-surface disabled:opacity-30" aria-label="Đề xuất sau"><ChevronRight className="h-4 w-4" /></button>
                          </span>
                        </div>
                        <p className="text-sm text-text">{cur.rationale}</p>
                        <p className="text-xs text-muted">Block {cur.block_id} · {cur.source === "ai" ? "AI (A07)" : "Người dùng"} · {cur.created_by_name}</p>
                        <TextDiff before={cur.before_text} after={cur.after_text} />
                        {cur.citations.length ? (
                          <div>
                            <p className="text-xs font-semibold text-muted">Nguồn trích</p>
                            <ul className="mt-1 space-y-1">{cur.citations.map((c) => <li key={c.chunk_id} className="rounded border border-border px-2 py-1 text-xs"><span className="font-semibold">{c.chunk?.title ?? c.chunk_id}</span> · {c.chunk?.locator}{c.claim_id ? ` · claim ${c.claim_id}` : ""}<span className="block text-muted">{c.chunk?.text}</span></li>)}</ul>
                          </div>
                        ) : <p className="text-xs text-warning">Đề xuất không có nguồn trích: kiểm tra kỹ trước khi nhận</p>}
                        <div className="grid grid-cols-2 gap-2">
                          <Button variant="primary" icon={<Check className="h-4 w-4" />} loading={accept.pending} disabledReason={!d.can.decide_patch ? d.can.edit_reason ?? "Cần quyền sửa nội dung" : dirty ? "Lưu thay đổi đang gõ trước khi áp đề xuất" : cur.base_revision_id !== baseRev ? "Đề xuất dựa trên bản cũ" : null} onClick={() => accept.run(cur.id)}>Chấp nhận diff</Button>
                          <Button variant="danger" icon={<X className="h-4 w-4" />} loading={reject.pending} disabledReason={!d.can.decide_patch ? d.can.edit_reason ?? "Cần quyền sửa nội dung" : null} onClick={() => reject.run(cur.id)}>Từ chối</Button>
                        </div>
                      </div>
                    ) : <p className="text-sm text-muted">Chưa có đề xuất đang chờ. Chọn một đoạn và bấm Viết lại đoạn.</p>}
                    {stale.length ? (
                      <div className="mt-4 border-t border-border pt-3">
                        <p className="mb-1 text-xs font-semibold text-warning">Đề xuất dựa trên bản cũ ({stale.length})</p>
                        <ul className="space-y-1.5">
                          {stale.map((p) => (
                            <li key={p.id} className="flex items-center justify-between gap-2 text-xs">
                              <span className="truncate">Block {p.block_id}: {p.rationale}</span>
                              <span className="flex shrink-0 gap-1">
                                <Button size="sm" loading={rebase.pending} disabledReason={!d.can.decide_patch ? "Cần quyền sửa nội dung" : dirty ? "Lưu trước" : null} onClick={() => rebase.run(p.id)}>Áp lại</Button>
                                <Button size="sm" variant="ghost" onClick={() => reject.run(p.id)} disabledReason={!d.can.decide_patch ? "Cần quyền sửa nội dung" : null}>Bỏ</Button>
                              </span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : null}
                  </Card>
                  <Card title="Viết lại đoạn" subtitle={selBlock ? `Đoạn ${selBlock.id}: ${BLOCK_LABEL[selBlock.type]}` : "Chọn một đoạn trong bài"}>
                    <p className="text-xs text-muted">A07 chỉ dùng nguồn công khai còn hiệu lực; kết quả là đề xuất, không tự ghi vào bài.</p>
                    <Button className="mt-2" icon={<Wand2 className="h-4 w-4 text-ai" />} loading={rewrite.pending} disabledReason={rewriteReason} onClick={() => selBlock && rewrite.run(selBlock)}>Viết lại đoạn</Button>
                    <div className="mt-2"><JobStatus job={job} label="A07 Writer" /></div>
                  </Card>
                  <Card title="Duyệt">
                    <KeyValue items={[{ label: "Giai đoạn cần", value: d.approvals.required.map((s) => (d.approvals.valid_stages.includes(s) ? `✓ ${s}` : s)).join(" → ") }, { label: "Chuyên gia", value: d.content.expert_name ?? "Chưa giao" }, { label: "Lịch", value: d.schedule ? `${d.schedule.local_datetime.replace("T", " ")} ${d.schedule.timezone}` : "Chưa có" }]} />
                  </Card>
                </div>
              </div>

              {/* Thanh hành động dưới */}
              <div className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-surface/95 px-4 py-3 backdrop-blur lg:left-[240px]">
                <div className="mx-auto flex max-w-[1400px] flex-wrap items-center justify-between gap-2">
                  <p className={cn("text-sm", saveState.kind === "error" ? "text-danger" : "text-muted")} role="status">
                    {saveState.kind === "saving" ? "Đang lưu…" : saveState.kind === "error" ? saveState.msg : dirty ? "Có thay đổi chưa lưu (tự lưu sau 3 giây)" : saveState.kind === "saved" ? `Tự động lưu lúc ${new Date(saveState.at!).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" })}` : `Bản đã lưu: revision ${d.revision?.revision_no ?? "N/A"}`}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button icon={<Wand2 className="h-4 w-4" />} loading={rewrite.pending} disabledReason={rewriteReason} onClick={() => selBlock && rewrite.run(selBlock)}>Viết từng đoạn</Button>
                    <Button icon={<Save className="h-4 w-4" />} loading={saveState.kind === "saving"} disabledReason={ro ? d.can.edit_reason : !dirty ? "Chưa có thay đổi" : conflict ? "Đang có xung đột phiên bản" : null} onClick={() => void doSave("user")}>Lưu</Button>
                    <Button variant="primary" icon={<Send className="h-4 w-4" />} loading={submit.pending} disabledReason={!d.can.submit ? d.can.submit_reason : dirty ? "Lưu thay đổi trước khi gửi duyệt" : null} onClick={() => submit.run()}>Gửi duyệt</Button>
                  </div>
                </div>
              </div>

              <Modal open={Boolean(conflict)} onClose={() => setConflict(null)} size="lg" title="Xung đột phiên bản: so sánh trước khi lưu" footer={<>
                <Button icon={<RotateCcw className="h-4 w-4" />} onClick={() => { setConflict(null); setDraft(null); setSaved(null); state.reload(); }}>Dùng bản mới (bỏ thay đổi của tôi)</Button>
                <Button variant="warning" onClick={() => { const c = conflict!; setConflict(null); setBaseRev(c.current_revision_id); void doSave("user", c.current_revision_id); }}>Áp thay đổi của tôi lên bản mới</Button>
              </>}>
                {conflict ? (
                  <div className="space-y-3">
                    <Notice tone="warning">Người khác vừa lưu revision {conflict.current_revision_no ?? "mới"}. Hệ thống không ghi đè im lặng: xem khác biệt giữa bản mới (trái) và bản của bạn (phải) rồi chọn.</Notice>
                    <BlockDiffList diff={(() => {
                      const a = conflict.current_body?.blocks ?? [];
                      const b = f.blocks;
                      const out: { block_id: string; kind: "added" | "removed" | "changed"; before?: string; after?: string }[] = [];
                      for (const x of a) { const y = b.find((z) => z.id === x.id); if (!y) out.push({ block_id: x.id, kind: "removed", before: x.text }); else if (y.text !== x.text) out.push({ block_id: x.id, kind: "changed", before: x.text, after: y.text }); }
                      for (const y of b) if (!a.some((x) => x.id === y.id)) out.push({ block_id: y.id, kind: "added", after: y.text });
                      return out;
                    })()} emptyText="Nội dung thân bài giống nhau; khác biệt ở tiêu đề/meta" />
                  </div>
                ) : null}
              </Modal>
              <Modal open={Boolean(viewRev)} onClose={() => setViewRev(null)} size="lg" title={revDetail.data ? `Revision ${revDetail.data.revision.revision_no} so với bản hiện tại` : "Đang tải"} footer={<>
                <Button onClick={() => setViewRev(null)}>Đóng</Button>
                <Button variant="primary" icon={<RotateCcw className="h-4 w-4" />} loading={restore.pending} disabledReason={ro ? d.can.edit_reason : dirty ? "Lưu thay đổi đang gõ trước" : null} onClick={() => viewRev && restore.run(viewRev)}>Khôi phục bản này (tạo revision mới)</Button>
              </>}>
                <ApiState state={revDetail}>{(r) => (
                  <div className="space-y-2">
                    <p className="text-xs text-muted">{SOURCE_LABEL[r.revision.source] ?? r.revision.source} · {r.author_name} · {dateTime(r.revision.created_at)} · {r.revision.body_hash.slice(0, 19)}…</p>
                    <BlockDiffList diff={r.diff_to_current} />
                  </div>
                )}</ApiState>
              </Modal>
            </>
          );
        }}
      </ApiState>
    </div>
  );
}
