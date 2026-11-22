"use client";
/**
 * S05 Bộ não doanh nghiệp và ngành (docs/spec/ui/SEO_05.jpg). Tài liệu nguồn là dữ liệu, không là lệnh:
 * đoạn giống lệnh điều khiển agent bị gắn cờ và loại khỏi truy xuất. Truy xuất lọc quyền/hiệu lực trước khi tìm.
 * Số tài liệu đã nạp không phải bằng chứng AI hiểu đúng: hiển thị bộ đánh giá hiểu ngành riêng.
 */
import * as React from "react";
import Link from "next/link";
import { AlertTriangle, BookOpen, CheckCircle2, ClipboardList, FolderTree, GitCompare, Layers, ListChecks, Plus, Search, ShieldAlert, Upload } from "lucide-react";
import { Button, Card, Checkbox, ConfirmDialog, DataTable, Drawer, EmptyState, Field, Input, KeyValue, MetricCard, Modal, Notice, Select, StateBadge, StatusBadge, Tabs, Textarea, useToast, type Column } from "@taki/design-system";
import type { RatioResult } from "@taki/domain";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { ApiError, api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { dateTime, number, percent } from "@/lib/format";
import { useSession } from "@/lib/session";
import { CONFIRM_LABEL, EVAL_LABEL, KIND_LABEL, Line, MiniBar, RIGHTS_LABEL, RIGHTS_TONE, TRUST_LABEL, vnDate } from "@/components/g1-common";

interface Doc {
  id: string; title: string; kind: string; topic: string; topic_label: string; rights: string; locale: string; trust_level: string; state: string; revision: number; version: number;
  owner: { id: string; name: string } | null; reviewer: { id: string; name: string } | null; reviewed_at: string | null; effective_from: string | null; effective_until: string | null; review_due: string | null;
  stale: boolean; expired: boolean; checksum: string; injection_flags: string[]; flagged: boolean; revoked_reason: string | null; supersedes_id: string | null; superseded_by_id: string | null;
  char_count: number | null; chunks: number | null; effective_chunks: number | null; claims: number | null; created_at: string | null; updated_at: string | null; next_states: string[]; usable_for_claims: boolean; status_note: string | null;
}
interface SourcesData {
  items: Doc[];
  summary: { total: number; active: number; pending_review: number; inactive: number; stale: number; flagged: number; by_topic: { topic: string; label: string; total: number; active: number }[]; note: string };
  dna: { total: number; expected: number; confirmed: number; draft: number; needs_expert: number; missing: number; sections: { section: string; total: number; confirmed: number; draft: number; needs_expert: number }[]; gaps: { question_no: number; section: string; question: string; confirmation: string }[]; initialized: boolean };
  evals: { total: number; run: number; pass: number; abstain_ok: number; fail: number; not_run: number; rate: RatioResult };
  open_conflicts: number;
  highlight_gap: { question_no: number; title: string; detail: string } | null;
  can: { import: boolean; review: boolean; claim_review: boolean };
  limits: { max_chars: number };
}
interface DocDetail extends Omit<Doc, "chunks" | "claims"> {
  masked: boolean;
  chunks: Chunk[];
  claims: { id: string; assertion: string; status: string; importance: string }[];
  dependents: { content_id: string; title: string; state: string }[];
  versions: (Omit<Doc, "chunks"> & { relation: "older" | "newer"; chunks: { locator: string; effective: boolean; text: string | null }[] })[];
}
interface Chunk { id: string; revision: number; locator: string; effective: boolean; terms: string[]; text: string | null; injection_flags: string[]; current_revision: boolean }

const STATE_NEXT_LABEL: Record<string, string> = { parsed: "Đánh dấu đã phân tích", reviewed: "Đánh dấu đã xem xét", active: "Kích hoạt (nguồn chính thức)", superseded: "Đánh dấu bị thay thế", revoked: "Thu hồi nguồn" };
const KINDS = Object.keys(KIND_LABEL);
const TOPIC_OPTIONS: [string, string][] = [["business", "Doanh nghiệp"], ["product", "Sản phẩm"], ["customer", "Khách hàng"], ["expert", "Chuyên gia"], ["voice", "Giọng văn"], ["other", "Khác"]];

export function KnowledgeScreen() {
  const toast = useToast();
  const [f, setF] = useUrlState({ tab: "sources", topic: "", state: "", rights: "", q: "", doc: "" });
  const state = useApi<SourcesData>(`/knowledge/sources${qs({ topic: f.topic || null, state: f.state || null, rights: f.rights || null, q: f.q || null })}`);
  const [importOpen, setImportOpen] = React.useState(false);
  const [compareOpen, setCompareOpen] = React.useState(false);
  const docDetail = useApi<DocDetail>(f.doc ? `/knowledge/sources/${f.doc}` : null);
  const initDna = useAction(async (key) => {
    const r = await api.post<{ created: number }>("/knowledge/dna/init", {}, key);
    toast.push({ tone: "success", title: r.data.created ? `Đã tạo ${r.data.created} câu hỏi DNA` : "Bộ câu hỏi đã đủ 40 câu" });
    state.reload();
    setF({ tab: "dna" });
    return r;
  });
  const d = state.data;
  const tabs = [
    { key: "sources" as const, label: "Nguồn tri thức" },
    { key: "dna" as const, label: "40 câu hỏi DNA" },
    { key: "evals" as const, label: "Đánh giá hiểu ngành" },
    { key: "retrieve" as const, label: "Thử truy xuất" },
    { key: "conflicts" as const, label: "Mâu thuẫn nguồn", badge: d?.open_conflicts ? <StatusBadge tone="warning" icon={false}>{d.open_conflicts}</StatusBadge> : undefined }
  ];
  const selectedHasVersions = Boolean(docDetail.data?.versions.length);
  return (
    <div className="space-y-5">
      <PageHeader
        title="Bộ não doanh nghiệp và ngành"
        subtitle="Nạp kiến thức ngành, sản phẩm, khách hàng và giọng thương hiệu."
        actions={
          <>
            <Button icon={<Plus className="h-4 w-4" />} disabledReason={d && !d.can.import ? "Cần quyền quản lý tri thức" : null} onClick={() => setImportOpen(true)}>Nạp tài liệu</Button>
            <Button icon={<ListChecks className="h-4 w-4" />} loading={initDna.pending} disabledReason={d && !d.can.import ? "Cần quyền quản lý tri thức" : d && d.dna.total >= d.dna.expected ? "Đã đủ 40 câu hỏi DNA" : null} onClick={() => void initDna.run()}>Tạo bộ câu hỏi</Button>
            <Button icon={<CheckCircle2 className="h-4 w-4" />} disabledReason={d && !d.can.review ? "Cần quyền quản lý tri thức" : null} onClick={() => setF({ tab: "sources", state: "parsed", doc: null })}>Duyệt tri thức</Button>
            <Button variant="primary" icon={<GitCompare className="h-4 w-4" />} disabledReason={!f.doc ? "Chọn một nguồn có nhiều phiên bản" : !selectedHasVersions ? "Nguồn này chỉ có một phiên bản" : null} onClick={() => setCompareOpen(true)}>So sánh phiên bản</Button>
          </>
        }
      />
      <MetaBar meta={state.meta} onRefresh={state.reload} label="Tri thức cập nhật tới ngày" />
      <ApiState state={state}>
        {(data) => (
          <>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <MetricCard label="Tổng nguồn tri thức" icon={<Layers className="h-5 w-5" />} value={number(data.summary.total)} source={data.summary.note} />
              <MetricCard label="Đang hiệu lực (đã duyệt)" icon={<CheckCircle2 className="h-5 w-5" />} value={number(data.summary.active)} source={data.summary.stale ? `${data.summary.stale} nguồn quá hạn rà soát` : "Không có nguồn quá hạn rà soát"} />
              <MetricCard label="Chờ duyệt" icon={<ClipboardList className="h-5 w-5" />} value={number(data.summary.pending_review)} source={data.summary.flagged ? `${data.summary.flagged} nguồn bị gắn cờ prompt injection` : "Chưa duyệt thì không là nguồn claim chính thức"} />
              <MetricCard label="Bị thay thế / thu hồi" icon={<BookOpen className="h-5 w-5" />} value={number(data.summary.inactive)} source="Giữ lịch sử, không dùng cho truy xuất" />
            </div>
            <Tabs tabs={tabs} value={(f.tab as (typeof tabs)[number]["key"]) || "sources"} onChange={(v) => setF({ tab: v })} />
            {f.tab === "dna" ? <DnaTab onChanged={state.reload} /> : f.tab === "evals" ? <EvalsTab /> : f.tab === "retrieve" ? <RetrieveTab /> : f.tab === "conflicts" ? <ConflictsTab sources={data.items} onChanged={state.reload} /> : (
              <div className="grid grid-cols-1 gap-5 xl:grid-cols-[260px_1fr_320px]">
                <Card title="Không gian tri thức" icon={<FolderTree className="h-4 w-4" />} className="min-w-0">
                  <ul className="space-y-1" aria-label="Chủ đề tri thức">
                    <li><button type="button" onClick={() => setF({ topic: null, doc: null })} className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-sm ${!f.topic ? "bg-primary-soft font-semibold text-primary" : "hover:bg-subtle"}`}><span>Tất cả</span><span className="text-xs text-muted">{data.summary.total}</span></button></li>
                    {data.summary.by_topic.map((t) => (
                      <li key={t.topic}><button type="button" onClick={() => setF({ topic: t.topic, doc: null })} className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-sm ${f.topic === t.topic ? "bg-primary-soft font-semibold text-primary" : "hover:bg-subtle"}`} aria-pressed={f.topic === t.topic}><span>{t.label}</span><span className="text-xs text-muted">{t.active}/{t.total}</span></button></li>
                    ))}
                  </ul>
                  <p className="mt-3 text-xs text-muted">Số bên phải: nguồn hiệu lực / tổng nguồn của chủ đề.</p>
                </Card>
                <Card title="Nguồn tri thức" subtitle="Bấm một nguồn để xem đoạn, quyền và trạng thái" className="min-w-0">
                  <div className="mb-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <Input aria-label="Tìm nguồn" placeholder="Tìm theo tiêu đề..." defaultValue={f.q} onKeyDown={(e) => { if (e.key === "Enter") setF({ q: (e.target as HTMLInputElement).value || null, doc: null }); }} />
                    <Select aria-label="Trạng thái" value={f.state} onChange={(e) => setF({ state: e.target.value || null, doc: null })}>
                      <option value="">Mọi trạng thái</option><option value="parsed">Đã phân tích (chờ xem xét)</option><option value="reviewed">Đã xem xét (chờ kích hoạt)</option><option value="active">Đang hiệu lực</option><option value="superseded">Bị thay thế</option><option value="revoked">Bị thu hồi</option>
                    </Select>
                    <Select aria-label="Quyền sử dụng" value={f.rights} onChange={(e) => setF({ rights: e.target.value || null, doc: null })}>
                      <option value="">Mọi quyền sử dụng</option>{Object.entries(RIGHTS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                    </Select>
                  </div>
                  {data.items.length ? (
                    <ul className="space-y-2">
                      {data.items.map((doc) => (
                        <li key={doc.id}>
                          <button type="button" onClick={() => setF({ doc: doc.id })} className={`w-full rounded-lg border p-3 text-left hover:border-primary/50 ${f.doc === doc.id ? "border-primary bg-primary-soft/40" : "border-border"}`}>
                            <span className="flex flex-wrap items-start justify-between gap-2">
                              <span className="min-w-0">
                                <span className="block font-semibold text-navy">{doc.title}</span>
                                <span className="block text-xs text-muted">{KIND_LABEL[doc.kind] ?? doc.kind} · {doc.topic_label} · phiên bản {doc.revision} · {doc.chunks ?? 0} đoạn · {doc.claims ?? 0} claim</span>
                              </span>
                              <StateBadge state={doc.state} />
                            </span>
                            <span className="mt-2 flex flex-wrap gap-1.5">
                              <StatusBadge tone={RIGHTS_TONE[doc.rights] ?? "neutral"}>{RIGHTS_LABEL[doc.rights] ?? doc.rights}</StatusBadge>
                              <StatusBadge tone="neutral" icon={false}>{TRUST_LABEL[doc.trust_level] ?? doc.trust_level}</StatusBadge>
                              {doc.stale ? <StatusBadge tone="warning">Quá hạn rà soát {vnDate(doc.review_due)}</StatusBadge> : null}
                              {doc.expired ? <StatusBadge tone="danger">Hết hiệu lực {vnDate(doc.effective_until)}</StatusBadge> : null}
                              {doc.flagged ? <StatusBadge tone="danger" icon={<ShieldAlert className="h-3.5 w-3.5" />}>Nghi prompt injection</StatusBadge> : null}
                            </span>
                            <span className="mt-1.5 block text-xs text-muted">Owner: {doc.owner?.name ?? "N/A"} · Người duyệt: {doc.reviewer?.name ?? "chưa duyệt"}{doc.reviewed_at ? ` (${dateTime(doc.reviewed_at)})` : ""}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : <EmptyState title="Chưa có nguồn trong phạm vi lọc" description="Nạp tài liệu nội bộ, bảng giá, chính sách hoặc hỏi đáp chuyên gia." />}
                </Card>
                <div className="space-y-5">
                  <Card title="Học tập ngành" subtitle="Bổ sung dữ liệu ngành để hoàn thiện bối cảnh">
                    <ul className="space-y-2.5">
                      {data.dna.sections.map((s) => (
                        <li key={s.section} className="text-sm">
                          <div className="flex items-center justify-between gap-2"><span className="text-text">{s.section}</span><span className="text-xs font-semibold text-navy">{s.confirmed}/{s.total}</span></div>
                          <MiniBar value={s.confirmed} max={s.total} tone={s.confirmed === s.total ? "success" : "info"} label={`${s.section}: ${s.confirmed}/${s.total} câu đã xác nhận`} />
                        </li>
                      ))}
                    </ul>
                    {!data.dna.initialized ? <Notice tone="warning" className="mt-3" title="Chưa có bộ câu hỏi DNA">Bấm Tạo bộ câu hỏi để thêm 40 câu.</Notice> : null}
                    {data.highlight_gap ? (
                      <Notice tone="warning" className="mt-3" title={data.highlight_gap.title}>
                        <p>{data.highlight_gap.detail}</p>
                        <Button size="sm" className="mt-2" icon={<Upload className="h-3.5 w-3.5" />} disabledReason={data.can.import ? null : "Cần quyền quản lý tri thức"} onClick={() => setImportOpen(true)}>Nạp tài liệu bổ sung</Button>
                      </Notice>
                    ) : null}
                  </Card>
                  <Card title="Bộ đánh giá hiểu ngành">
                    <KeyValue items={[
                      { label: "Tỷ lệ đạt", value: data.evals.rate.value === null ? `N/A (${data.evals.rate.reason_null})` : `${percent(data.evals.rate.value)} (${data.evals.pass + data.evals.abstain_ok}/${data.evals.run})` },
                      { label: "Chưa đạt", value: data.evals.fail },
                      { label: "Chưa chạy", value: data.evals.not_run }
                    ]} />
                    <p className="mt-2 text-xs text-muted">Đây là bằng chứng hiểu ngành, không phải số tài liệu đã nạp.</p>
                    <Button size="sm" variant="link" onClick={() => setF({ tab: "evals" })}>Xem bộ đánh giá</Button>
                  </Card>
                </div>
              </div>
            )}
            <Notice tone="info"><strong>Tài liệu nguồn là dữ liệu, không được trở thành lệnh điều khiển agent.</strong> Đoạn giống lệnh bị gắn cờ và không đưa vào ngữ cảnh truy xuất.</Notice>
          </>
        )}
      </ApiState>
      <ImportModal open={importOpen} onClose={() => setImportOpen(false)} maxChars={d?.limits.max_chars ?? 100000} sources={d?.items ?? []} onDone={(id) => { setImportOpen(false); state.reload(); setF({ doc: id, tab: "sources" }); }} />
      <DocDrawer detail={docDetail} open={Boolean(f.doc) && !compareOpen} onClose={() => setF({ doc: null })} canReview={d?.can.review ?? false} onChanged={() => { state.reload(); docDetail.reload(); }} />
      <Modal open={compareOpen} onClose={() => setCompareOpen(false)} title={`So sánh phiên bản: ${docDetail.data?.title ?? ""}`} size="lg">
        {docDetail.data ? (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {[{ ...docDetail.data, relation: "current" as const, chunks: docDetail.data.chunks.map((c) => ({ locator: c.locator, effective: c.effective, text: c.text })) }, ...docDetail.data.versions].map((v) => (
              <section key={v.id} className="rounded-md border border-border p-3">
                <p className="font-semibold text-navy">{v.title}</p>
                <p className="mb-2 text-xs text-muted">{v.relation === "current" ? "Đang xem" : v.relation === "older" ? "Bản cũ" : "Bản mới"} · phiên bản {v.revision} · <StateBadge state={v.state} /></p>
                <ul className="space-y-2">
                  {v.chunks.map((c, i) => <li key={i} className="rounded bg-subtle p-2 text-sm"><span className="block text-[11px] text-muted">{c.locator}{c.effective ? "" : " · hết hiệu lực"}</span>{c.text ?? "Nội dung hạn chế"}</li>)}
                </ul>
              </section>
            ))}
          </div>
        ) : null}
      </Modal>
    </div>
  );
}

function ImportModal({ open, onClose, onDone, maxChars, sources }: { open: boolean; onClose: () => void; onDone: (id: string) => void; maxChars: number; sources: Doc[] }) {
  const toast = useToast();
  const empty = { title: "", kind: "product_doc", rights: "internal_only", topic: "", trust_level: "unverified", effective_from: "", effective_until: "", review_due: "", supersedes_id: "", text: "" };
  const [v, setV] = React.useState(empty);
  const [err, setErr] = React.useState<Record<string, string>>({});
  const [result, setResult] = React.useState<{ id: string; chunk_count: number; injection_flags: string[]; chunks_preview: { locator: string; text: string; injection_flags: string[] }[]; note: string; checksum: string } | null>(null);
  React.useEffect(() => { if (open) { setV(empty); setErr({}); setResult(null); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const submit = useAction(async (key) => {
    setErr({});
    try {
      const r = await api.post<NonNullable<typeof result>>("/knowledge/imports", { title: v.title, kind: v.kind, rights: v.rights, trust_level: v.trust_level, ...(v.topic ? { topic: v.topic } : {}), effective_from: v.effective_from || null, effective_until: v.effective_until || null, review_due: v.review_due || null, supersedes_id: v.supersedes_id || null, text: v.text }, key);
      setResult(r.data);
      toast.push({ tone: r.data.injection_flags.length ? "warning" : "success", title: `Đã nhập ${r.data.chunk_count} đoạn`, detail: r.data.note });
      return r;
    } catch (e) {
      setErr((e as ApiError).fieldErrors ?? {});
      throw e;
    }
  });
  const over = v.text.length > maxChars;
  return (
    <Modal open={open} onClose={onClose} title="Nạp tài liệu" size="lg" footer={result ? <Button variant="primary" onClick={() => onDone(result.id)}>Mở nguồn vừa nhập</Button> : <><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={submit.pending} disabledReason={v.title.trim().length < 3 ? "Nhập tiêu đề" : v.text.trim().length < 20 ? "Dán nội dung tối thiểu 20 ký tự" : over ? `Vượt ${number(maxChars)} ký tự` : null} onClick={() => void submit.run()}>Nhập và phân tích</Button></>}>
      {result ? (
        <div className="space-y-3">
          <Notice tone={result.injection_flags.length ? "warning" : "success"} title={`Đã phân tích: ${result.chunk_count} đoạn`}>{result.note}</Notice>
          <p className="break-all font-mono text-xs text-muted">{result.checksum}</p>
          <ul className="space-y-2">{result.chunks_preview.map((c) => <li key={c.locator} className={`rounded-md border p-2 text-sm ${c.injection_flags.length ? "border-danger/40 bg-danger-soft" : "border-border"}`}><span className="block text-[11px] text-muted">{c.locator}{c.injection_flags.length ? " · bị gắn cờ, không vào truy xuất" : ""}</span>{c.text}</li>)}</ul>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <Field label="Tiêu đề" required htmlFor="ki-title" error={err.title} className="md:col-span-2"><Input id="ki-title" value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} /></Field>
          <Field label="Loại tài liệu" htmlFor="ki-kind"><Select id="ki-kind" value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value })}>{KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}</Select></Field>
          <Field label="Quyền sử dụng" required htmlFor="ki-rights" hint="Chỉ nội bộ: không chép vào bài công khai"><Select id="ki-rights" value={v.rights} onChange={(e) => setV({ ...v, rights: e.target.value })}>{Object.entries(RIGHTS_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select></Field>
          <Field label="Chủ đề" htmlFor="ki-topic" hint="Để trống: suy ra từ loại tài liệu"><Select id="ki-topic" value={v.topic} onChange={(e) => setV({ ...v, topic: e.target.value })}><option value="">Tự động</option>{TOPIC_OPTIONS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select></Field>
          <Field label="Mức tin cậy" htmlFor="ki-trust"><Select id="ki-trust" value={v.trust_level} onChange={(e) => setV({ ...v, trust_level: e.target.value })}>{Object.entries(TRUST_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select></Field>
          <Field label="Hiệu lực từ" htmlFor="ki-from"><Input id="ki-from" type="date" value={v.effective_from} onChange={(e) => setV({ ...v, effective_from: e.target.value })} /></Field>
          <Field label="Hiệu lực đến" htmlFor="ki-until" error={err.effective_until}><Input id="ki-until" type="date" value={v.effective_until} onChange={(e) => setV({ ...v, effective_until: e.target.value })} /></Field>
          <Field label="Hạn rà soát" htmlFor="ki-due" hint="Quá hạn sẽ gắn nhãn cũ"><Input id="ki-due" type="date" value={v.review_due} onChange={(e) => setV({ ...v, review_due: e.target.value })} /></Field>
          <Field label="Phiên bản mới của" htmlFor="ki-sup" hint="Khi kích hoạt, bản cũ chuyển 'bị thay thế'"><Select id="ki-sup" value={v.supersedes_id} onChange={(e) => setV({ ...v, supersedes_id: e.target.value })}><option value="">Không (tài liệu mới)</option>{sources.filter((s) => ["active", "reviewed"].includes(s.state)).map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}</Select></Field>
          <Field label="Nội dung (dán văn bản)" required htmlFor="ki-text" error={err.text ?? (over ? `Vượt giới hạn ${number(maxChars)} ký tự` : null)} hint={`${number(v.text.length)}/${number(maxChars)} ký tự. HTML/script bị loại; câu giống lệnh điều khiển agent bị gắn cờ.`} className="md:col-span-2"><Textarea id="ki-text" rows={8} value={v.text} onChange={(e) => setV({ ...v, text: e.target.value })} /></Field>
        </div>
      )}
    </Modal>
  );
}

function DocDrawer({ detail, open, onClose, canReview, onChanged }: { detail: { data: DocDetail | null; loading: boolean; error: ApiError | null; reload: () => void }; open: boolean; onClose: () => void; canReview: boolean; onChanged: () => void }) {
  const toast = useToast();
  const [target, setTarget] = React.useState<string | null>(null);
  const [ack, setAck] = React.useState(false);
  const doc = detail.data;
  const transition = useAction(async (key, to: string, reason?: string) => {
    if (!doc) return null;
    const r = await api.post<{ effects: { claims_reopened?: number } }>("/knowledge/reviews", { document_id: doc.id, to, expected_version: doc.version, ...(reason ? { reason } : {}), ...(to === "active" && doc.flagged ? { acknowledge_flags: ack } : {}) }, key);
    toast.push({ tone: "success", title: `Nguồn chuyển sang ${STATE_NEXT_LABEL[to]?.toLowerCase() ?? to}`, detail: r.data.effects?.claims_reopened ? `${r.data.effects.claims_reopened} claim trở về cần rà soát` : undefined });
    setTarget(null);
    onChanged();
    return r;
  });
  const chunks = doc?.chunks ?? [];
  return (
    <>
      <Drawer open={open} onClose={onClose} title={doc?.title ?? "Nguồn tri thức"} width={640}>
        {detail.loading && !doc ? <p className="text-sm text-muted">Đang tải...</p> : detail.error ? <Notice tone="danger">{detail.error.message}</Notice> : doc ? (
          <div className="space-y-4">
            <div className="flex flex-wrap gap-1.5"><StateBadge state={doc.state} /><StatusBadge tone={RIGHTS_TONE[doc.rights] ?? "neutral"}>{RIGHTS_LABEL[doc.rights]}</StatusBadge>{doc.flagged ? <StatusBadge tone="danger" icon={<ShieldAlert className="h-3.5 w-3.5" />}>Nghi prompt injection</StatusBadge> : null}</div>
            {doc.status_note ? <Notice tone="warning">{doc.status_note}</Notice> : null}
            <div>
              <Line label="Loại / chủ đề">{KIND_LABEL[doc.kind]} · {doc.topic_label}</Line>
              <Line label="Phiên bản">{doc.revision}</Line>
              <Line label="Owner">{doc.owner?.name ?? "N/A"}</Line>
              <Line label="Người duyệt">{doc.reviewer ? `${doc.reviewer.name} (${dateTime(doc.reviewed_at)})` : "Chưa duyệt"}</Line>
              <Line label="Hiệu lực">{vnDate(doc.effective_from)} đến {doc.effective_until ? vnDate(doc.effective_until) : "không thời hạn"}</Line>
              <Line label="Hạn rà soát">{vnDate(doc.review_due)}{doc.stale ? " (quá hạn)" : ""}</Line>
              <Line label="Mức tin cậy">{TRUST_LABEL[doc.trust_level]}</Line>
              <Line label="Checksum"><span className="break-all font-mono text-[11px]">{doc.checksum}</span></Line>
              {doc.revoked_reason ? <Line label="Lý do thu hồi">{doc.revoked_reason}</Line> : null}
            </div>
            <div className="flex flex-wrap gap-2">
              {doc.next_states.map((s) => (
                <Button key={s} size="sm" variant={s === "revoked" ? "danger" : s === "active" ? "primary" : "secondary"} disabledReason={!canReview ? "Cần quyền quản lý tri thức" : null} onClick={() => { setAck(false); setTarget(s); }}>{STATE_NEXT_LABEL[s] ?? s}</Button>
              ))}
              {!doc.next_states.length ? <span className="text-sm text-muted">Trạng thái cuối: không chuyển tiếp.</span> : null}
            </div>
            <div>
              <p className="mb-2 text-sm font-semibold text-navy">Đoạn nguồn ({chunks.length}){doc.masked ? " · nội dung hạn chế, cần quyền quản lý tri thức" : ""}</p>
              <ul className="space-y-2">
                {chunks.map((c) => (
                  <li key={c.id} className={`rounded-md border p-2.5 text-sm ${c.injection_flags.length ? "border-danger/40 bg-danger-soft" : "border-border"}`}>
                    <span className="mb-1 flex flex-wrap items-center gap-1.5 text-[11px] text-muted"><span className="font-mono">{c.locator}</span>· rev {c.revision}{!c.effective ? <StatusBadge tone="neutral">Hết hiệu lực</StatusBadge> : null}{c.injection_flags.length ? <StatusBadge tone="danger">Bị gắn cờ: chỉ là dữ liệu</StatusBadge> : null}</span>
                    <span className="whitespace-pre-wrap text-text">{c.text ?? "Nội dung hạn chế"}</span>
                  </li>
                ))}
              </ul>
            </div>
            {doc.claims.length ? (
              <div>
                <p className="mb-2 text-sm font-semibold text-navy">Claim dùng nguồn này</p>
                <ul className="space-y-1">{doc.claims.map((c) => <li key={c.id} className="flex items-center justify-between gap-2 text-sm"><Link href={`/knowledge/claims?id=${c.id}`} className="text-primary hover:underline">{c.assertion}</Link><StateBadge state={c.status} /></li>)}</ul>
              </div>
            ) : null}
            {doc.dependents.length ? <Notice tone="info" title="Nội dung phụ thuộc">{doc.dependents.map((x) => x.title).join("; ")}</Notice> : null}
          </div>
        ) : null}
      </Drawer>
      <ConfirmDialog
        open={Boolean(target)}
        onClose={() => setTarget(null)}
        onConfirm={(reason) => void transition.run(target!, reason || undefined)}
        title={target ? STATE_NEXT_LABEL[target] ?? target : ""}
        tone={target === "revoked" || target === "superseded" ? "danger" : "primary"}
        confirmLabel="Xác nhận"
        requireReason={target === "revoked" || target === "superseded"}
        loading={transition.pending}
        description={target === "revoked" || target === "superseded" ? "Đoạn của nguồn hết hiệu lực; claim chỉ dựa vào nguồn này trở về cần rà soát; changeset phụ thuộc chưa thực thi bị vô hiệu. Không xoá lịch sử." : target === "active" ? "Nguồn hiệu lực được dùng làm bằng chứng claim và truy xuất (theo quyền sử dụng)." : "Ghi nhận đã xem xét nội dung và quyền sử dụng."}
      >
        {target === "active" && doc?.flagged ? <div className="mt-3"><Checkbox label="Tôi đã xem các đoạn bị gắn cờ; chúng bị loại khỏi truy xuất" checked={ack} onChange={setAck} /></div> : null}
      </ConfirmDialog>
    </>
  );
}

interface DnaItem { id: string; question_no: number; section: string; question: string; answer: string | null; source_document_id: string | null; confirmation: string; version: number; owner: { name: string } | null; source_title: string | null; updated_at: string | null }
function DnaTab({ onChanged }: { onChanged: () => void }) {
  const toast = useToast();
  const st = useApi<{ sections: { section: string; items: DnaItem[] }[]; progress: Record<string, number>; initialized: boolean; active_sources: { id: string; title: string }[]; can_edit: boolean }>("/knowledge/dna");
  const [edit, setEdit] = React.useState<DnaItem | null>(null);
  const [v, setV] = React.useState({ answer: "", confirmation: "draft", source_document_id: "" });
  const save = useAction(async (key) => {
    if (!edit) return null;
    try {
      const r = await api.patch(`/knowledge/dna/${edit.question_no}`, { answer: v.answer.trim() || null, confirmation: v.confirmation, source_document_id: v.source_document_id || null, expected_version: edit.version }, key);
      toast.push({ tone: "success", title: `Đã lưu câu ${edit.question_no}` });
      setEdit(null);
      st.reload();
      onChanged();
      return r;
    } catch (e) {
      if ((e as ApiError).code === "VERSION_CONFLICT") st.reload();
      throw e;
    }
  });
  return (
    <ApiState state={st}>
      {(d) => !d.initialized ? <EmptyState title="Chưa có bộ câu hỏi DNA" description="Bấm Tạo bộ câu hỏi ở đầu trang để thêm 40 câu." /> : (
        <Card title="40 câu hỏi DNA ngành và doanh nghiệp" subtitle={`${d.progress.confirmed} đã xác nhận · ${d.progress.draft} nháp · ${d.progress.needs_expert} cần chuyên gia · ${d.progress.missing} chưa trả lời`}>
          <div className="space-y-4">
            {d.sections.map((s) => (
              <section key={s.section}>
                <h3 className="mb-2 text-sm font-bold text-navy">{s.section}</h3>
                <ul className="divide-y divide-border rounded-md border border-border">
                  {s.items.map((q) => (
                    <li key={q.id} className="flex flex-wrap items-start justify-between gap-2 p-3 text-sm">
                      <span className="min-w-0 flex-1"><span className="block font-medium text-navy">{q.question_no}. {q.question}</span><span className="mt-0.5 block text-text">{q.answer ?? <em className="text-muted">Chưa có câu trả lời: AI phải nói chưa biết</em>}</span>{q.source_title ? <span className="block text-xs text-muted">Nguồn: {q.source_title}</span> : null}</span>
                      <span className="flex items-center gap-2"><StatusBadge tone={CONFIRM_LABEL[q.confirmation]?.tone ?? "neutral"}>{CONFIRM_LABEL[q.confirmation]?.label ?? q.confirmation}</StatusBadge><Button size="sm" disabledReason={d.can_edit ? null : "Cần quyền quản lý tri thức"} onClick={() => { setEdit(q); setV({ answer: q.answer ?? "", confirmation: q.confirmation === "missing" ? "draft" : q.confirmation, source_document_id: q.source_document_id ?? "" }); }}>Sửa</Button></span>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
          <Modal open={Boolean(edit)} onClose={() => setEdit(null)} title={edit ? `Câu ${edit.question_no}` : ""} footer={<><Button onClick={() => setEdit(null)}>Huỷ</Button><Button variant="primary" loading={save.pending} disabledReason={v.confirmation === "confirmed" && !v.answer.trim() ? "Không xác nhận câu trả lời trống" : null} onClick={() => void save.run()}>Lưu (phiên bản {edit?.version})</Button></>}>
            {edit ? (
              <div className="space-y-3">
                <p className="text-sm font-medium text-navy">{edit.question}</p>
                <Field label="Câu trả lời" htmlFor="dna-a"><Textarea id="dna-a" rows={4} value={v.answer} onChange={(e) => setV({ ...v, answer: e.target.value })} /></Field>
                <Field label="Trạng thái" htmlFor="dna-c"><Select id="dna-c" value={v.confirmation} onChange={(e) => setV({ ...v, confirmation: e.target.value })}><option value="draft">Nháp</option><option value="confirmed">Đã xác nhận</option><option value="needs_expert">Cần chuyên gia</option><option value="missing">Chưa trả lời</option></Select></Field>
                <Field label="Nguồn (đang hiệu lực)" htmlFor="dna-s"><Select id="dna-s" value={v.source_document_id} onChange={(e) => setV({ ...v, source_document_id: e.target.value })}><option value="">Không gắn nguồn</option>{d.active_sources.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}</Select></Field>
                <p className="text-xs text-muted">Lưu dùng expected_version: nếu người khác vừa sửa, hệ thống báo xung đột thay vì ghi đè.</p>
              </div>
            ) : null}
          </Modal>
        </Card>
      )}
    </ApiState>
  );
}

interface EvalItem { id: string; kind: string; question: string; expected: string; approved_by: string | null; approved_by_name: string | null; last_result: string | null; last_run_at: string | null }
function EvalsTab() {
  const toast = useToast();
  const st = useApi<{ items: EvalItem[]; summary: { total: number; run: number; pass: number; abstain_ok: number; fail: number; not_run: number; unapproved: number; rate: RatioResult }; definition: string; can: { create: boolean; approve: boolean } }>("/knowledge/evals");
  const [open, setOpen] = React.useState(false);
  const [v, setV] = React.useState({ kind: "knowledge", question: "", expected: "" });
  const create = useAction(async (key) => {
    const r = await api.post("/knowledge/evals", v, key);
    toast.push({ tone: "success", title: "Đã thêm câu đánh giá (chờ chuyên gia duyệt đáp án)" });
    setOpen(false);
    setV({ kind: "knowledge", question: "", expected: "" });
    st.reload();
    return r;
  });
  const approve = useAction(async (key, id: string) => {
    const r = await api.post(`/knowledge/evals/${id}/approve`, {}, key);
    toast.push({ tone: "success", title: "Đã duyệt đáp án chuẩn" });
    st.reload();
    return r;
  });
  const cols: Column<EvalItem>[] = [
    { key: "q", header: "Câu hỏi", cell: (x) => <span className="block min-w-[220px]"><span className="block font-medium text-navy">{x.question}</span><span className="block text-xs text-muted">Đáp án chuẩn: {x.expected}</span></span> },
    { key: "k", header: "Loại", cell: (x) => <span className="font-mono text-xs">{x.kind}</span> },
    { key: "r", header: "Kết quả", cell: (x) => <StatusBadge tone={EVAL_LABEL[x.last_result ?? "not_run"]?.tone ?? "neutral"}>{EVAL_LABEL[x.last_result ?? "not_run"]?.label ?? x.last_result}</StatusBadge> },
    { key: "a", header: "Đáp án duyệt bởi", cell: (x) => x.approved_by_name ?? <Button size="sm" loading={approve.pending} disabledReason={st.data?.can.approve ? null : "Cần quyền duyệt claim (chuyên gia)"} onClick={() => void approve.run(x.id)}>Duyệt đáp án</Button> },
    { key: "t", header: "Lần chạy", cell: (x) => (x.last_run_at ? dateTime(x.last_run_at) : "Chưa chạy") }
  ];
  return (
    <ApiState state={st}>
      {(d) => (
        <Card title="Bộ đánh giá hiểu ngành" subtitle={d.definition} actions={<><Button icon={<Plus className="h-4 w-4" />} disabledReason={d.can.create ? null : "Cần quyền quản lý tri thức"} onClick={() => setOpen(true)}>Thêm câu đánh giá</Button><Link href="/agents"><Button disabledReason="Chạy đánh giá bằng agent A02 qua hàng đợi ở màn AI Agent">Chạy đánh giá</Button></Link></>}>
          <div className="mb-3 grid grid-cols-2 gap-3 md:grid-cols-4">
            <MetricCard label="Tỷ lệ đạt" value={d.summary.rate.value === null ? "N/A" : percent(d.summary.rate.value)} source={d.summary.rate.value === null ? d.summary.rate.reason_null ?? "" : `${d.summary.pass + d.summary.abstain_ok}/${d.summary.run} câu đã chạy`} />
            <MetricCard label="Đạt nhờ nói chưa biết" value={number(d.summary.abstain_ok)} source="Đáp án chuẩn là chưa xác định" />
            <MetricCard label="Chưa đạt" value={number(d.summary.fail)} />
            <MetricCard label="Đáp án chưa duyệt" value={number(d.summary.unapproved)} source="Không tính khi chưa có chuyên gia duyệt" />
          </div>
          <DataTable columns={cols} rows={d.items} rowKey={(x) => x.id} caption="Bộ đánh giá hiểu ngành" empty={<EmptyState title="Chưa có câu đánh giá" />} />
          <Modal open={open} onClose={() => setOpen(false)} title="Thêm câu đánh giá" footer={<><Button onClick={() => setOpen(false)}>Huỷ</Button><Button variant="primary" loading={create.pending} disabledReason={v.question.trim().length < 5 || v.expected.trim().length < 2 ? "Nhập câu hỏi và đáp án chuẩn" : null} onClick={() => void create.run()}>Thêm</Button></>}>
            <div className="space-y-3">
              <Field label="Loại" htmlFor="ev-k"><Select id="ev-k" value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value })}><option value="knowledge">Kiến thức</option><option value="intent_url">Intent/URL</option><option value="claim">Claim không được phép</option><option value="prompt_injection">Prompt injection</option><option value="unauthorized_mutation">Thay đổi trái phép</option></Select></Field>
              <Field label="Câu hỏi" htmlFor="ev-q" required><Textarea id="ev-q" rows={2} value={v.question} onChange={(e) => setV({ ...v, question: e.target.value })} /></Field>
              <Field label="Đáp án chuẩn" htmlFor="ev-e" required hint="Có thể là 'chưa xác định, cần chuyên gia'"><Textarea id="ev-e" rows={2} value={v.expected} onChange={(e) => setV({ ...v, expected: e.target.value })} /></Field>
            </div>
          </Modal>
        </Card>
      )}
    </ApiState>
  );
}

interface RetrieveData { query: string; purpose: string; allowed_rights: string[]; eligible_chunks: number; results: { chunk_id: string; document_id: string; document_title: string; locator: string; revision: number; rights: string; trust_level: string; score: number; matched_terms: string[]; text: string; citation: string }[]; excluded: { chunk_id: string; document_id: string; document_title: string; locator: string; reasons: string[] }[]; excluded_total: number; answer_policy: string; method: string }
function RetrieveTab() {
  const [f, setF] = useUrlState({ rq: "", purpose: "public" });
  const [input, setInput] = React.useState(f.rq);
  const st = useApi<RetrieveData>(f.rq.trim().length >= 2 ? `/knowledge/retrieve${qs({ q: f.rq, purpose: f.purpose })}` : null);
  return (
    <Card title="Thử truy xuất" subtitle="Lọc quyền, trạng thái hiệu lực và phiên bản TRƯỚC khi tìm; chỉ trả đoạn của dự án đang chọn">
      <form className="mb-4 grid grid-cols-1 gap-2 md:grid-cols-[1fr_220px_auto]" onSubmit={(e) => { e.preventDefault(); setF({ rq: input.trim() || null }); }}>
        <label className="sr-only" htmlFor="rq">Câu hỏi</label>
        <Input id="rq" value={input} onChange={(e) => setInput(e.target.value)} placeholder="Ví dụ: giá chương trình Minh Trí" />
        <Select aria-label="Mục đích" value={f.purpose} onChange={(e) => setF({ purpose: e.target.value })}><option value="public">Cho nội dung công khai</option><option value="internal">Cho dùng nội bộ</option></Select>
        <Button type="submit" variant="primary" icon={<Search className="h-4 w-4" />} disabledReason={input.trim().length < 2 ? "Nhập ít nhất 2 ký tự" : null}>Truy xuất</Button>
      </form>
      {!f.rq ? <EmptyState title="Nhập câu hỏi để thử" description="Kết quả cho thấy đoạn nào được dùng và đoạn nào bị loại, vì sao." /> : (
        <ApiState state={st}>
          {(d) => (
            <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
              <section>
                <h3 className="mb-2 text-sm font-bold text-navy">Đoạn được dùng ({d.results.length}/{d.eligible_chunks} đoạn đủ điều kiện)</h3>
                <p className="mb-2 text-xs text-muted">Quyền cho phép: {d.allowed_rights.map((r) => RIGHTS_LABEL[r]).join(", ")}. {d.answer_policy}.</p>
                {d.results.length ? <ul className="space-y-2">{d.results.map((r) => <li key={r.chunk_id} className="rounded-md border border-border p-2.5 text-sm"><span className="mb-1 block text-[11px] text-muted">{r.citation} · khớp {r.matched_terms.join(", ")} · điểm {r.score}</span><span className="text-text">{r.text}</span></li>)}</ul> : <Notice tone="warning" title="Không có đoạn hợp lệ">AI phải trả lời "chưa có dữ liệu", không suy đoán.</Notice>}
              </section>
              <section>
                <h3 className="mb-2 text-sm font-bold text-navy">Đoạn bị loại trước khi tìm ({d.excluded_total})</h3>
                <p className="mb-2 text-xs text-muted">Chỉ hiện metadata, không đưa nội dung đoạn bị loại vào ngữ cảnh.</p>
                <ul className="space-y-1.5">{d.excluded.map((x) => <li key={x.chunk_id} className="rounded-md border border-border p-2 text-sm"><span className="block font-medium text-navy">{x.document_title} · <span className="font-mono text-xs">{x.locator}</span></span><span className="block text-xs text-danger">{x.reasons.join("; ")}</span></li>)}</ul>
              </section>
              <p className="text-xs text-muted xl:col-span-2">{d.method}</p>
            </div>
          )}
        </ApiState>
      )}
    </Card>
  );
}

interface Conflict { id: string; title: string; description: string; status: string; owner: { id: string; name: string } | null; resolution: string | null; created_at: string | null; resolved_at: string | null; resolved_by_name: string | null; winning_document_id: string | null; documents: (Doc & { excerpts: { locator: string; effective: boolean; text: string | null }[] })[]; claims: { id: string; assertion: string; status: string }[]; affected_content: { content_id: string; title: string; state: string }[]; can_resolve: boolean; resolve_note: string | null }
function ConflictsTab({ sources, onChanged }: { sources: Doc[]; onChanged: () => void }) {
  const toast = useToast();
  const { session, can } = useSession();
  const st = useApi<Conflict[]>("/knowledge/conflicts");
  const [resolving, setResolving] = React.useState<{ c: Conflict; winner: string } | null>(null);
  const [createOpen, setCreateOpen] = React.useState(false);
  const [nv, setNv] = React.useState({ title: "", description: "", document_ids: [] as string[], owner_user_id: "" });
  const resolve = useAction(async (key, resolution: string) => {
    if (!resolving) return null;
    const r = await api.post<{ superseded: string[]; claims_to_reverify: string[] }>(`/knowledge/conflicts/${resolving.c.id}/resolve`, { winning_document_id: resolving.winner, resolution }, key);
    toast.push({ tone: "success", title: "Đã xác nhận bản đúng", detail: `${r.data.superseded.length} nguồn bị thay thế; ${r.data.claims_to_reverify.length} claim cần xác minh lại` });
    setResolving(null);
    st.reload();
    onChanged();
    return r;
  });
  const create = useAction(async (key) => {
    const r = await api.post("/knowledge/conflicts", { ...nv, claim_ids: [] }, key);
    toast.push({ tone: "success", title: "Đã mở mâu thuẫn và giao nhiệm vụ xác minh cho owner" });
    setCreateOpen(false);
    st.reload();
    onChanged();
    return r;
  });
  return (
    <ApiState state={st}>
      {(list) => (
        <Card title="Mâu thuẫn nguồn" subtitle="Owner xác nhận bản đúng; hệ thống không tự chọn theo độ mới" actions={<Button icon={<AlertTriangle className="h-4 w-4" />} disabledReason={can("knowledge.manage") ? null : "Cần quyền quản lý tri thức"} onClick={() => { setNv({ title: "", description: "", document_ids: [], owner_user_id: session?.user.id ?? "" }); setCreateOpen(true); }}>Mở mâu thuẫn</Button>}>
          {list.length ? (
            <ul className="space-y-4">
              {list.map((c) => (
                <li key={c.id} className="rounded-lg border border-border p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-bold text-navy">{c.title}</h3><StatusBadge tone={c.status === "open" ? "warning" : "success"}>{c.status === "open" ? "Đang mở" : "Đã xử lý"}</StatusBadge></div>
                  <p className="mt-1 text-sm text-text">{c.description}</p>
                  <p className="mt-1 text-xs text-muted">Owner: {c.owner?.name ?? "N/A"} · mở {dateTime(c.created_at)}{c.resolved_at ? ` · xử lý ${dateTime(c.resolved_at)} bởi ${c.resolved_by_name}` : ""}</p>
                  <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
                    {c.documents.map((doc) => (
                      <section key={doc.id} className={`rounded-md border p-3 ${c.winning_document_id === doc.id ? "border-success" : "border-border"}`}>
                        <p className="font-semibold text-navy">{doc.title}</p>
                        <p className="text-xs text-muted">Hiệu lực từ {vnDate(doc.effective_from)} · <StateBadge state={doc.state} /></p>
                        <ul className="mt-2 space-y-1">{doc.excerpts.map((x) => <li key={x.locator} className="rounded bg-subtle p-2 text-sm"><span className="block text-[11px] text-muted">{x.locator}</span>{x.text ?? "Nội dung hạn chế"}</li>)}</ul>
                        {c.status === "open" ? <Button size="sm" className="mt-2" disabledReason={c.can_resolve ? null : c.resolve_note} onClick={() => setResolving({ c, winner: doc.id })}>Chọn bản này là đúng</Button> : null}
                      </section>
                    ))}
                  </div>
                  {c.claims.length ? <p className="mt-2 text-sm">Claim liên quan: {c.claims.map((x) => x.assertion).join("; ")}</p> : null}
                  {c.affected_content.length ? <p className="mt-1 text-sm text-warning">Bài bị ảnh hưởng: {c.affected_content.map((x) => x.title).join("; ")}</p> : null}
                  {c.resolution ? <Notice tone="success" className="mt-2" title="Căn cứ">{c.resolution}</Notice> : null}
                </li>
              ))}
            </ul>
          ) : <EmptyState title="Không có mâu thuẫn nguồn" />}
          <ConfirmDialog open={Boolean(resolving)} onClose={() => setResolving(null)} onConfirm={(reason) => void resolve.run(reason)} title="Xác nhận bản đúng" tone="warning" confirmLabel="Xác nhận" requireReason loading={resolve.pending} description="Nguồn còn lại chuyển 'bị thay thế'; claim liên quan phải xác minh lại với bản đúng; changeset phụ thuộc chưa thực thi bị vô hiệu. Ghi rõ căn cứ." />
          <Modal open={createOpen} onClose={() => setCreateOpen(false)} title="Mở mâu thuẫn nguồn" footer={<><Button onClick={() => setCreateOpen(false)}>Huỷ</Button><Button variant="primary" loading={create.pending} disabledReason={nv.title.trim().length < 5 || nv.description.trim().length < 5 ? "Nhập tiêu đề và mô tả" : nv.document_ids.length < 2 ? "Chọn ít nhất 2 nguồn" : null} onClick={() => void create.run()}>Mở và giao nhiệm vụ</Button></>}>
            <div className="space-y-3">
              <Field label="Tiêu đề" htmlFor="kc-t" required><Input id="kc-t" value={nv.title} onChange={(e) => setNv({ ...nv, title: e.target.value })} /></Field>
              <Field label="Mô tả mâu thuẫn" htmlFor="kc-d" required><Textarea id="kc-d" rows={3} value={nv.description} onChange={(e) => setNv({ ...nv, description: e.target.value })} /></Field>
              <fieldset><legend className="mb-1 text-sm font-semibold text-navy">Nguồn mâu thuẫn</legend><div className="max-h-48 space-y-1 overflow-y-auto">{sources.filter((s) => !["revoked", "superseded"].includes(s.state)).map((s) => <Checkbox key={s.id} label={s.title} checked={nv.document_ids.includes(s.id)} onChange={(v) => setNv({ ...nv, document_ids: v ? [...nv.document_ids, s.id] : nv.document_ids.filter((x) => x !== s.id) })} />)}</div></fieldset>
              <p className="text-xs text-muted">Owner mặc định là bạn; nhiệm vụ xác minh (vai trò chuyên gia) được tạo trong backlog.</p>
            </div>
          </Modal>
        </Card>
      )}
    </ApiState>
  );
}


