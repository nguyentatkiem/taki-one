"use client";
/**
 * S14 Brief nội dung chuyên sâu (/briefs/:id) · nhóm G3 (docs/spec/ui/SEO_14.jpg).
 * Trái: outline có lý do và nguồn theo mục. Giữa: người đọc, ý định, câu hỏi, giá trị riêng, chuyên gia.
 * Phải: checklist sẵn sàng, nguồn, CTA, URL đích, link nội bộ, tiêu chí hoàn thành, gợi ý AI (chỉ là đề xuất).
 * Mỗi lần lưu tạo revision bất biến (expected_version). Người viết không tự duyệt.
 */
import * as React from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { ArrowDown, ArrowUp, CheckCircle2, FilePlus2, Plus, Save, Send, Sparkles, Trash2 } from "lucide-react";
import { AIResponse, Button, Card, CheckList, Field, Input, KeyValue, Modal, Notice, Select, StateBadge, StatusBadge, Textarea, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { BRIEF_STATUS_LABEL, BRIEF_STATUS_TONE, CONTENT_TYPE_LABEL, INTENT_LABEL, JobStatus, ProblemNotice, useJobWatcher, useUnsavedGuard } from "@/components/g3-shared";
import { api, useAction, useApi } from "@/lib/api";
import { dateTime } from "@/lib/format";

interface Outline { heading: string; reason: string; source_ids?: string[] }
interface Evidence { snapshot_id: string; locator?: string; source_version?: string }
interface BriefRow {
  id: string; site_id: string; title: string; locale: string; audience: string; intent: string; target_url: string | null; unique_value: string; questions: string[]; outline: Outline[]; cta: string | null;
  evidence_refs: Evidence[]; internal_links: string[]; acceptance: string[]; owner_user_id: string | null; expert_user_id: string | null; primary_keyword_id: string | null; cluster_id: string | null;
  status: string; approved_at: string | null; approved_hash: string | null; revision: number; version: number; updated_at: string;
}
interface Doc { id: string; title: string; rights: string; state: string; kind: string }
interface Detail {
  brief: BriefRow; approved_revision: number | null;
  readiness: { ok: boolean; items: { key: string; label: string; ok: boolean; hard: boolean; detail: string | null }[]; missing: string[]; warnings: string[] };
  evidence: (Evidence & { document: Doc | null })[]; sources: Doc[];
  revisions: { id: string; revision: number; hash: string; author_name: string; created_at: string; is_approved: boolean }[];
  contents: { id: string; title: string; slug: string; state: string }[];
  ai_suggestions: { id: string; status: string; output: { summary?: string; evidence_refs?: Evidence[]; missing_inputs?: string[]; assumptions?: string[]; confidence_basis?: string } | null; stop_reason: string | null; created_at: string; created_by_name: string }[];
  keyword: { text: string; volume_point: number | null } | null; cluster: { name: string } | null;
  keywords: { id: string; text: string }[]; clusters: { id: string; name: string }[];
  members: { id: string; name: string; roles: string[] }[];
  names: { owner: string | null; expert: string | null; approved_by: string | null };
  can: { edit: boolean; submit: boolean; approve: boolean; approve_reason: string | null; create_content: boolean; ai: boolean };
}

type Form = Pick<BriefRow, "title" | "audience" | "intent" | "target_url" | "unique_value" | "questions" | "outline" | "cta" | "evidence_refs" | "internal_links" | "acceptance" | "owner_user_id" | "expert_user_id" | "primary_keyword_id" | "cluster_id">;

function toForm(b: BriefRow): Form {
  return { title: b.title, audience: b.audience ?? "", intent: b.intent, target_url: b.target_url, unique_value: b.unique_value ?? "", questions: b.questions ?? [], outline: b.outline ?? [], cta: b.cta, evidence_refs: b.evidence_refs ?? [], internal_links: b.internal_links ?? [], acceptance: b.acceptance ?? [], owner_user_id: b.owner_user_id, expert_user_id: b.expert_user_id, primary_keyword_id: b.primary_keyword_id, cluster_id: b.cluster_id };
}

function slugify(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").replace(/Đ/g, "d").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80);
}

/** Danh sách chuỗi có thêm/xoá từng dòng. */
function StringList({ id, label, values, onChange, placeholder, disabled, hint }: { id: string; label: string; values: string[]; onChange: (v: string[]) => void; placeholder: string; disabled: boolean; hint?: string }) {
  const [draft, setDraft] = React.useState("");
  return (
    <Field label={label} htmlFor={id} hint={hint}>
      <ul className="mb-2 space-y-1.5">
        {values.map((v, i) => (
          <li key={i} className="flex items-start gap-2 rounded-md border border-border px-2.5 py-1.5 text-sm">
            <span className="min-w-0 flex-1 break-words">{v}</span>
            <button type="button" disabled={disabled} onClick={() => onChange(values.filter((_, j) => j !== i))} className="rounded p-0.5 text-muted hover:text-danger disabled:opacity-40" aria-label={`Xoá "${v}"`}><Trash2 className="h-4 w-4" /></button>
          </li>
        ))}
        {!values.length ? <li className="text-xs text-muted">Chưa có mục nào</li> : null}
      </ul>
      <div className="flex gap-2">
        <Input id={id} value={draft} disabled={disabled} placeholder={placeholder} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && draft.trim()) { e.preventDefault(); onChange([...values, draft.trim()]); setDraft(""); } }} />
        <Button size="md" disabledReason={disabled ? "Không có quyền sửa" : !draft.trim() ? "Nhập nội dung trước" : null} onClick={() => { onChange([...values, draft.trim()]); setDraft(""); }} aria-label={`Thêm vào ${label}`} icon={<Plus className="h-4 w-4" />}>Thêm</Button>
      </div>
    </Field>
  );
}

export default function BriefDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const toast = useToast();
  const state = useApi<Detail>(`/briefs/${id}`);
  const [form, setForm] = React.useState<Form | null>(null);
  const [baseVersion, setBaseVersion] = React.useState<number | null>(null);
  React.useEffect(() => {
    if (state.data && (baseVersion === null || state.data.brief.version !== baseVersion)) {
      setForm(toForm(state.data.brief));
      setBaseVersion(state.data.brief.version);
    }
  }, [state.data, baseVersion]);
  const dirty = Boolean(form && state.data && JSON.stringify(form) !== JSON.stringify(toForm(state.data.brief)));
  useUnsavedGuard(dirty);
  const [approveOpen, setApproveOpen] = React.useState(false);
  const [comment, setComment] = React.useState("");
  const [contentOpen, setContentOpen] = React.useState(false);
  const [cform, setCform] = React.useState({ slug: "", title: "", content_type: "article", author_user_id: "" });
  const [srcPick, setSrcPick] = React.useState("");
  const [srcLoc, setSrcLoc] = React.useState("");
  const { job, watch } = useJobWatcher();

  const save = useAction(async (key) => {
    const f = form!;
    const body: Record<string, unknown> = { expected_version: state.data!.brief.version, ...f };
    if (!f.owner_user_id) delete body.owner_user_id;
    const r = await api.post<{ unchanged: boolean; revision: number; reapproval_required?: boolean }>(`/briefs/${id}/revisions`, body, key);
    toast.push({ tone: "success", title: r.data.unchanged ? "Không có thay đổi" : `Đã lưu revision ${r.data.revision}`, detail: r.data.reapproval_required ? "Brief đã sửa sau duyệt: quay về nháp, cần duyệt lại" : undefined });
    setBaseVersion(null);
    state.reload();
    return r;
  });
  const submit = useAction(async (key) => {
    const r = await api.post(`/briefs/${id}/submit`, { expected_version: state.data!.brief.version }, key);
    toast.push({ tone: "success", title: "Đã gửi duyệt brief" });
    setBaseVersion(null);
    state.reload();
    return r;
  });
  const decide = useAction(async (key, decision: "approve" | "request_changes") => {
    const r = await api.post(`/briefs/${id}/approval`, { decision, expected_version: state.data!.brief.version, comment: comment.trim() || undefined }, key);
    toast.push({ tone: "success", title: decision === "approve" ? "Đã duyệt brief (khoá bản cho người viết)" : "Đã yêu cầu sửa brief" });
    setApproveOpen(false);
    setBaseVersion(null);
    state.reload();
    return r;
  });
  const createContent = useAction(async (key) => {
    const r = await api.post<{ id: string }>(`/briefs/${id}/content`, { slug: cform.slug, title: cform.title.trim() || undefined, content_type: cform.content_type, author_user_id: cform.author_user_id || undefined }, key);
    toast.push({ tone: "success", title: "Đã tạo bài từ brief đã duyệt" });
    router.push(`/content/${r.data.id}/edit`);
    return r;
  });
  const runAi = useAction(async (key) => {
    const d = state.data!;
    const r = await api.post<{ run_id: string; job_id: string }>("/agent-runs", { agent_code: "A06", mission: `Gợi ý brief ${id}: ${d.brief.title}`.slice(0, 480), site_id: d.brief.site_id, input_snapshot_ids: d.brief.evidence_refs.map((e) => e.snapshot_id).slice(0, 20), facts: { brief_id: id, intent: d.brief.intent, audience: d.brief.audience, questions: d.brief.questions }, terms: d.brief.title.slice(0, 200) }, key);
    watch(r.data.job_id, () => state.reload());
    return r;
  });

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => (f ? { ...f, [k]: v } : f));

  return (
    <div className="space-y-5">
      <ApiState state={state}>
        {(d) => {
          const b = d.brief;
          const f = form ?? toForm(b);
          const ro = !d.can.edit;
          const docOf = (sid: string) => d.sources.find((s) => s.id === sid);
          return (
            <>
              <PageHeader
                title={b.title}
                breadcrumb={[{ href: "/briefs", label: "Brief nội dung" }, { href: `/briefs/${b.id}`, label: `Revision ${b.revision}` }]}
                badges={<>
                  <StatusBadge tone={BRIEF_STATUS_TONE[b.status] ?? "neutral"}>{BRIEF_STATUS_LABEL[b.status] ?? b.status}</StatusBadge>
                  {d.approved_revision && d.approved_revision !== b.revision ? <StatusBadge tone="warning">Bản đã duyệt: r{d.approved_revision}</StatusBadge> : null}
                  {dirty ? <StatusBadge tone="warning">Chưa lưu</StatusBadge> : null}
                </>}
                actions={<>
                  <Button icon={<Sparkles className="h-4 w-4 text-ai" />} loading={runAi.pending} disabledReason={!d.can.ai ? "Cần quyền chạy agent (SEO Lead, Content Strategist)" : job && !["done", "failed", "error", "timeout"].includes(job.status) ? "AI đang chạy" : null} onClick={() => runAi.run()}>AI gợi ý brief</Button>
                  <Button icon={<Save className="h-4 w-4" />} variant={dirty ? "primary" : "secondary"} loading={save.pending} disabledReason={ro ? "Cần quyền quản lý brief" : !dirty ? "Chưa có thay đổi" : null} onClick={() => save.run()}>Lưu revision</Button>
                  <Button icon={<Send className="h-4 w-4" />} loading={submit.pending} disabledReason={!d.can.submit ? (b.status === "in_review" ? "Đang chờ duyệt" : b.status === "approved" ? "Brief đã duyệt" : "Cần quyền quản lý brief") : dirty ? "Lưu thay đổi trước khi gửi duyệt" : !d.readiness.ok ? `Thiếu: ${d.readiness.missing.join(", ")}` : null} onClick={() => submit.run()}>Gửi duyệt</Button>
                  <Button variant="primary" icon={<CheckCircle2 className="h-4 w-4" />} disabledReason={d.can.approve ? null : d.can.approve_reason ?? "Không duyệt được"} onClick={() => { setComment(""); setApproveOpen(true); }}>Duyệt brief</Button>
                  <Button icon={<FilePlus2 className="h-4 w-4" />} disabledReason={!d.can.create_content ? (b.status !== "approved" ? "Chỉ tạo bài từ brief đã duyệt" : "Cần quyền viết nội dung") : null} onClick={() => { setCform({ slug: slugify(b.title), title: b.title, content_type: "article", author_user_id: d.members.find((m) => m.roles.includes("writer"))?.id ?? "" }); setContentOpen(true); }}>Tạo nội dung</Button>
                </>}
              />
              <MetaBar meta={state.meta} onRefresh={() => { setBaseVersion(null); state.reload(); }} />
              <ProblemNotice error={save.error ?? submit.error ?? runAi.error} />
              {!d.readiness.ok ? (
                <Notice tone="warning" title="Cần bổ sung trước khi duyệt">
                  {d.readiness.missing.join(", ")}. Brief phải có giá trị riêng và nguồn dự kiến; không chỉ chép H2 đối thủ.
                </Notice>
              ) : null}

              <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
                {/* Outline */}
                <div className="space-y-5 xl:col-span-3">
                  <Card title="Outline" subtitle="Mỗi mục có lý do và nguồn">
                    <ol className="space-y-3">
                      {f.outline.map((o, i) => (
                        <li key={i} className="rounded-md border border-border p-2.5">
                          <div className="flex items-center gap-1">
                            <span className="text-xs font-bold text-muted">H2</span>
                            <Input aria-label={`Tiêu đề mục ${i + 1}`} value={o.heading} disabled={ro} onChange={(e) => set("outline", f.outline.map((x, j) => (j === i ? { ...x, heading: e.target.value } : x)))} className="h-8" />
                          </div>
                          <Textarea aria-label={`Lý do mục ${i + 1}`} rows={2} value={o.reason} disabled={ro} placeholder="Vì sao mục này có mặt (ý định, câu hỏi, giá trị riêng)" onChange={(e) => set("outline", f.outline.map((x, j) => (j === i ? { ...x, reason: e.target.value } : x)))} className="mt-1.5 text-xs" />
                          <Select aria-label={`Nguồn cho mục ${i + 1}`} value="" disabled={ro} onChange={(e) => e.target.value && set("outline", f.outline.map((x, j) => (j === i ? { ...x, source_ids: [...new Set([...(x.source_ids ?? []), e.target.value])] } : x)))} className="mt-1.5 h-8 text-xs">
                            <option value="">+ Gắn nguồn cho mục này</option>
                            {d.sources.filter((s) => s.state === "active").map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
                          </Select>
                          {(o.source_ids ?? []).length ? (
                            <div className="mt-1.5 flex flex-wrap gap-1">
                              {(o.source_ids ?? []).map((sid) => (
                                <button key={sid} type="button" disabled={ro} onClick={() => set("outline", f.outline.map((x, j) => (j === i ? { ...x, source_ids: (x.source_ids ?? []).filter((y) => y !== sid) } : x)))} className="rounded border border-border bg-subtle px-1.5 py-0.5 text-[11px] text-muted hover:text-danger" aria-label={`Bỏ nguồn ${docOf(sid)?.title ?? sid}`}>{docOf(sid)?.title ?? sid} ×</button>
                              ))}
                            </div>
                          ) : null}
                          <div className="mt-1.5 flex justify-end gap-1">
                            <button type="button" disabled={ro || i === 0} onClick={() => { const n = [...f.outline]; [n[i - 1], n[i]] = [n[i], n[i - 1]]; set("outline", n); }} className="rounded p-1 text-muted hover:bg-subtle disabled:opacity-30" aria-label="Chuyển lên"><ArrowUp className="h-4 w-4" /></button>
                            <button type="button" disabled={ro || i === f.outline.length - 1} onClick={() => { const n = [...f.outline]; [n[i + 1], n[i]] = [n[i], n[i + 1]]; set("outline", n); }} className="rounded p-1 text-muted hover:bg-subtle disabled:opacity-30" aria-label="Chuyển xuống"><ArrowDown className="h-4 w-4" /></button>
                            <button type="button" disabled={ro} onClick={() => set("outline", f.outline.filter((_, j) => j !== i))} className="rounded p-1 text-muted hover:text-danger disabled:opacity-30" aria-label="Xoá mục"><Trash2 className="h-4 w-4" /></button>
                          </div>
                        </li>
                      ))}
                    </ol>
                    {!f.outline.length ? <p className="text-sm text-muted">Chưa có outline. Thêm mục theo câu hỏi của người đọc.</p> : null}
                    <Button className="mt-3" size="sm" icon={<Plus className="h-4 w-4" />} disabledReason={ro ? "Cần quyền quản lý brief" : null} onClick={() => set("outline", [...f.outline, { heading: "Mục mới", reason: "" }])}>Thêm mục</Button>
                  </Card>
                  <Card title="Bối cảnh">
                    <KeyValue items={[
                      { label: "Từ khoá chính", value: d.keyword ? `${d.keyword.text}${d.keyword.volume_point !== null ? ` (~${d.keyword.volume_point.toLocaleString("vi-VN")})` : " (chưa có volume)"}` : "Chưa gắn" },
                      { label: "Cụm chủ đề", value: d.cluster?.name ?? "Chưa gắn" },
                      { label: "Người chịu trách nhiệm", value: d.names.owner ?? "N/A" },
                      { label: "Duyệt bởi", value: d.names.approved_by ? `${d.names.approved_by} · ${dateTime(b.approved_at)}` : "Chưa duyệt" }
                    ]} />
                  </Card>
                </div>

                {/* Trung tâm */}
                <div className="space-y-5 xl:col-span-6">
                  <Card title="Người đọc và ý định">
                    <div className="space-y-4">
                      <Field label="Tiêu đề làm việc" required htmlFor="b-title"><Input id="b-title" value={f.title} disabled={ro} onChange={(e) => set("title", e.target.value)} /></Field>
                      <Field label="Người đọc mục tiêu" required htmlFor="b-aud" hint="Ai tìm, ở giai đoạn nào, cần quyết định gì"><Textarea id="b-aud" rows={2} value={f.audience} disabled={ro} onChange={(e) => set("audience", e.target.value)} /></Field>
                      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                        <Field label="Ý định tìm kiếm (search job)" required htmlFor="b-intent" hint={b.status === "approved" ? "Đổi ý định sau duyệt tạo revision mới, cần duyệt lại" : undefined}>
                          <Select id="b-intent" value={f.intent} disabled={ro} onChange={(e) => set("intent", e.target.value)}>
                            {Object.entries(INTENT_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                          </Select>
                        </Field>
                        <Field label="Từ khoá chính" htmlFor="b-kw">
                          <Select id="b-kw" value={f.primary_keyword_id ?? ""} disabled={ro} onChange={(e) => set("primary_keyword_id", e.target.value || null)}>
                            <option value="">Chưa gắn</option>
                            {d.keywords.map((k) => <option key={k.id} value={k.id}>{k.text}</option>)}
                          </Select>
                        </Field>
                      </div>
                    </div>
                  </Card>
                  <Card title="Câu hỏi người đọc cần được giải đáp">
                    <StringList id="b-q" label="Câu hỏi" values={f.questions} onChange={(v) => set("questions", v)} placeholder="Ví dụ: Nên bắt đầu từ quy trình nào?" disabled={ro} />
                  </Card>
                  <Card title="Giá trị riêng" subtitle="Điều chỉ doanh nghiệp này nói được: trải nghiệm, dữ liệu, ví dụ thật">
                    <Field label="Giá trị riêng (differentiator)" required htmlFor="b-uv" error={(f.unique_value ?? "").trim().length > 0 && f.unique_value.trim().length < 20 ? "Ghi cụ thể hơn (ít nhất 20 ký tự)" : null} hint="Không dùng H2 của đối thủ làm giá trị riêng; ví dụ thật cần chuyên gia xác nhận">
                      <Textarea id="b-uv" rows={4} value={f.unique_value} disabled={ro} onChange={(e) => set("unique_value", e.target.value)} />
                    </Field>
                    {(f.unique_value ?? "").trim().length < 20 ? <p className="mt-2 rounded-md bg-warning-soft px-3 py-2 text-sm font-semibold text-warning">Cần bổ sung ví dụ thực tế hoặc dữ liệu riêng</p> : null}
                  </Card>
                  <Card title="Chuyên gia và người chịu trách nhiệm">
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <Field label="Người chịu trách nhiệm" htmlFor="b-owner">
                        <Select id="b-owner" value={f.owner_user_id ?? ""} disabled={ro} onChange={(e) => set("owner_user_id", e.target.value || null)}>
                          {d.members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                        </Select>
                      </Field>
                      <Field label="Chuyên gia duyệt nội dung" htmlFor="b-expert" hint="Nội dung cần trải nghiệm thật phải có chuyên gia, không giả mạo">
                        <Select id="b-expert" value={f.expert_user_id ?? ""} disabled={ro} onChange={(e) => set("expert_user_id", e.target.value || null)}>
                          <option value="">Chưa chọn</option>
                          {d.members.filter((m) => m.roles.some((r) => ["subject_expert", "seo_lead", "owner"].includes(r))).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                        </Select>
                      </Field>
                    </div>
                  </Card>
                  <Card title="Lịch sử revision" subtitle="Revision bất biến; bản đã duyệt được đánh dấu">
                    <ul className="divide-y divide-border">
                      {d.revisions.map((r) => (
                        <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                          <span><span className="font-semibold text-navy">r{r.revision}</span> · {r.author_name} · {dateTime(r.created_at)}</span>
                          <span className="flex items-center gap-2"><code className="text-[11px] text-muted">{r.hash.slice(0, 19)}…</code>{r.is_approved ? <StatusBadge tone="success">Đã duyệt</StatusBadge> : null}</span>
                        </li>
                      ))}
                    </ul>
                    {d.contents.length ? (
                      <div className="mt-3 border-t border-border pt-3">
                        <p className="mb-1 text-xs font-semibold text-muted">Nội dung tạo từ brief</p>
                        <ul className="space-y-1 text-sm">{d.contents.map((c) => <li key={c.id} className="flex items-center justify-between gap-2"><Link href={`/content/${c.id}/edit`} className="text-primary hover:underline">{c.title}</Link><StateBadge state={c.state} /></li>)}</ul>
                      </div>
                    ) : null}
                  </Card>
                </div>

                {/* Phải */}
                <div className="space-y-5 xl:col-span-3">
                  <Card title="Checklist sẵn sàng">
                    <CheckList items={d.readiness.items.map((i) => ({ label: `${i.label}${i.hard ? "" : " (khuyến nghị)"}`, ok: i.ok || !i.hard, detail: i.ok ? undefined : i.detail ?? undefined }))} />
                  </Card>
                  <Card title="Nguồn dự kiến" subtitle="Tài liệu trong Bộ não; nguồn thu hồi không dùng được">
                    <ul className="space-y-2">
                      {f.evidence_refs.map((e, i) => {
                        const doc = docOf(e.snapshot_id);
                        return (
                          <li key={`${e.snapshot_id}-${i}`} className="rounded-md border border-border px-2.5 py-2 text-sm">
                            <div className="flex items-start justify-between gap-2">
                              <span className="min-w-0"><span className="block font-semibold text-navy">{doc?.title ?? e.snapshot_id}</span><span className="text-xs text-muted">{e.locator ?? "Cả tài liệu"}{doc ? ` · ${doc.rights === "public" ? "công khai" : "nội bộ"}` : " · không tồn tại"}</span></span>
                              <button type="button" disabled={ro} onClick={() => set("evidence_refs", f.evidence_refs.filter((_, j) => j !== i))} className="rounded p-0.5 text-muted hover:text-danger disabled:opacity-40" aria-label="Bỏ nguồn"><Trash2 className="h-4 w-4" /></button>
                            </div>
                            {doc && doc.state !== "active" ? <StateBadge state={doc.state} /> : null}
                          </li>
                        );
                      })}
                    </ul>
                    <div className="mt-3 space-y-2">
                      <Select aria-label="Chọn tài liệu nguồn" value={srcPick} disabled={ro} onChange={(e) => setSrcPick(e.target.value)}>
                        <option value="">Chọn tài liệu…</option>
                        {d.sources.map((s) => <option key={s.id} value={s.id} disabled={["revoked", "superseded"].includes(s.state)}>{s.title}{s.state !== "active" ? ` (${s.state})` : ""}</option>)}
                      </Select>
                      <div className="flex gap-2">
                        <Input aria-label="Vị trí trong tài liệu" placeholder="Vị trí (trang, mục)" value={srcLoc} disabled={ro} onChange={(e) => setSrcLoc(e.target.value)} />
                        <Button disabledReason={ro ? "Không có quyền sửa" : !srcPick ? "Chọn tài liệu" : null} onClick={() => { set("evidence_refs", [...f.evidence_refs, { snapshot_id: srcPick, ...(srcLoc.trim() ? { locator: srcLoc.trim() } : {}) }]); setSrcPick(""); setSrcLoc(""); }}>Gắn</Button>
                      </div>
                    </div>
                  </Card>
                  <Card title="CTA, URL đích, link nội bộ">
                    <div className="space-y-4">
                      <Field label="CTA" required htmlFor="b-cta"><Input id="b-cta" value={f.cta ?? ""} disabled={ro} onChange={(e) => set("cta", e.target.value || null)} /></Field>
                      <Field label="URL đích" htmlFor="b-url" hint="Để trống: tạo từ slug khi viết"><Input id="b-url" type="url" value={f.target_url ?? ""} disabled={ro} onChange={(e) => set("target_url", e.target.value || null)} /></Field>
                      <StringList id="b-links" label="Link nội bộ cần có" values={f.internal_links} onChange={(v) => set("internal_links", v)} placeholder="https://…" disabled={ro} />
                    </div>
                  </Card>
                  <Card title="Tiêu chí hoàn thành">
                    <StringList id="b-acc" label="Tiêu chí" values={f.acceptance} onChange={(v) => set("acceptance", v)} placeholder="Ví dụ: Có ví dụ thật được chuyên gia duyệt" disabled={ro} />
                  </Card>
                  <Card title="Gợi ý AI (A06)" subtitle="Chỉ là đề xuất; không tự ghi đè brief">
                    <JobStatus job={job} label="A06 Content Architect" />
                    {d.ai_suggestions.length ? d.ai_suggestions.slice(0, 2).map((s) => (
                      <AIResponse key={s.id} className="mt-2" hypothesis sources={(s.output?.evidence_refs ?? []).map((e) => ({ label: docOf(e.snapshot_id)?.title ?? e.snapshot_id, ref: `${s.id}-${e.snapshot_id}`, onOpen: () => { if (!ro && !f.evidence_refs.some((x) => x.snapshot_id === e.snapshot_id)) set("evidence_refs", [...f.evidence_refs, { snapshot_id: e.snapshot_id, ...(e.locator ? { locator: e.locator } : {}) }]); } }))}>
                        <p className="text-xs text-muted">{dateTime(s.created_at)} · {s.created_by_name} · <StateBadge state={s.status === "completed" ? "completed" : s.status} /></p>
                        <p className="mt-1">{s.output?.summary ?? s.stop_reason ?? "Chưa có kết quả"}</p>
                        {s.output?.missing_inputs?.length ? <p className="mt-1 text-xs text-warning">Còn thiếu: {s.output.missing_inputs.join("; ")}</p> : null}
                        {s.output?.evidence_refs?.length && !ro ? <p className="mt-1 text-xs text-muted">Bấm vào nguồn để thêm vào form (vẫn cần Lưu).</p> : null}
                      </AIResponse>
                    )) : <p className="text-sm text-muted">Chưa có gợi ý. AI chỉ đề xuất khung và nguồn; người dùng quyết định.</p>}
                  </Card>
                </div>
              </div>

              <Modal open={approveOpen} onClose={() => setApproveOpen(false)} title={`Duyệt brief revision ${b.revision}`} footer={<>
                <Button onClick={() => setApproveOpen(false)}>Huỷ</Button>
                <Button variant="warning" loading={decide.pending} disabledReason={comment.trim().length < 5 ? "Ghi rõ cần sửa gì (ít nhất 5 ký tự)" : null} onClick={() => decide.run("request_changes")}>Yêu cầu sửa</Button>
                <Button variant="primary" loading={decide.pending} disabledReason={!d.readiness.ok ? `Thiếu: ${d.readiness.missing.join(", ")}` : dirty ? "Có thay đổi chưa lưu" : null} onClick={() => decide.run("approve")}>Duyệt brief</Button>
              </>}>
                <div className="space-y-4">
                  <ProblemNotice error={decide.error} />
                  <p className="text-sm">Duyệt khoá revision {b.revision} cho người viết. Sửa brief sau khi duyệt sẽ tạo revision mới và cần duyệt lại.</p>
                  <CheckList items={d.readiness.items.filter((i) => i.hard).map((i) => ({ label: i.label, ok: i.ok, detail: i.detail ?? undefined }))} />
                  <Field label="Nhận xét" htmlFor="b-cmt"><Textarea id="b-cmt" rows={3} value={comment} onChange={(e) => setComment(e.target.value)} /></Field>
                </div>
              </Modal>
              <Modal open={contentOpen} onClose={() => setContentOpen(false)} title="Tạo nội dung từ brief đã duyệt" footer={<>
                <Button onClick={() => setContentOpen(false)}>Huỷ</Button>
                <Button variant="primary" loading={createContent.pending} disabledReason={!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(cform.slug) ? "Slug chỉ gồm chữ thường không dấu, số và dấu gạch nối" : null} onClick={() => createContent.run()}>Tạo và mở trình biên tập</Button>
              </>}>
                <div className="space-y-4">
                  <ProblemNotice error={createContent.error} />
                  <Field label="Tiêu đề" htmlFor="c-title"><Input id="c-title" value={cform.title} onChange={(e) => setCform({ ...cform, title: e.target.value })} /></Field>
                  <Field label="Slug" required htmlFor="c-slug" hint="URL đích: /blog/<slug>/ trên website của brief"><Input id="c-slug" value={cform.slug} onChange={(e) => setCform({ ...cform, slug: e.target.value })} /></Field>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <Field label="Loại trang" htmlFor="c-type"><Select id="c-type" value={cform.content_type} onChange={(e) => setCform({ ...cform, content_type: e.target.value })}>{Object.entries(CONTENT_TYPE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
                    <Field label="Tác giả thật" htmlFor="c-author" hint="Không dùng tài khoản AI làm tác giả"><Select id="c-author" value={cform.author_user_id} onChange={(e) => setCform({ ...cform, author_user_id: e.target.value })}><option value="">Tôi</option>{d.members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field>
                  </div>
                </div>
              </Modal>
            </>
          );
        }}
      </ApiState>
    </div>
  );
}
