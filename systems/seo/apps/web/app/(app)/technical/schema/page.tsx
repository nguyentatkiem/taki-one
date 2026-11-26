"use client";
/**
 * S27 Schema và dữ liệu có cấu trúc (/technical/schema, docs/spec/ui/SEO_27.jpg).
 * Sinh bản nháp từ dữ kiện hiển thị; validate tách cú pháp / nội dung (so với dữ kiện hiển thị) / điều kiện hiển thị.
 * Không thêm rating/review không có trên trang; markup hợp lệ không bảo đảm kết quả nâng cao. Sửa JSON-LD có
 * expected_version; tạo changeset schema.patch qua gateway (không tự áp dụng).
 */
import * as React from "react";
import Link from "next/link";
import { CheckCircle2, Code2, GitCompare, Plus, Save, ShieldCheck, Trash2, Upload, Wand2, XCircle } from "lucide-react";
import { Button, Card, EmptyState, Field, Input, MetricCard, Modal, Notice, Select, StatusBadge, Textarea, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { ChangesetNotice, SiteSelect, useSiteParam } from "@/components/g4-shared";
import { api, useAction, useApi, type ApiError } from "@/lib/api";
import { dateTime } from "@/lib/format";
import { useSession } from "@/lib/session";

type Facts = Record<string, string | number | null>;
interface Validation { type: string | null; syntax: { ok: boolean; errors: string[] }; semantic: { ok: boolean; mismatches: string[] }; eligibility: { status: string; note: string }; compared: { property: string; markup: string | null; visible: string | null; ok: boolean | null }[]; blockers: string[]; publishable: boolean }
interface Draft { id: string; url: string; url_id: string | null; path: string; schema_type: string; json_ld: string; visible_facts: Facts; status: string; template_version: string | null; created_by_name: string; created_at: string; updated_at: string; version: number; changeset_id: string | null; changeset: { id: string; status: string; risk: string } | null; validation: Validation }
interface Data {
  items: Draft[];
  summary: { drafts: number; syntax_ok: number; semantic_blocked: number; publishable: number; types: string[] };
  types: { type: string; generatable: boolean; reason: string | null }[];
  urls: { id: string; url: string; path: string; title: string | null; h1: string | null; page_type: string; suggested_facts: { name: string | null; description: string | null } }[];
  rules: string[];
  can: { edit: boolean; changeset: boolean };
}
const ELIG_LABEL: Record<string, string> = { possible: "Có thể đủ điều kiện", not_applicable: "Không áp dụng", unknown: "Chưa rõ" };
const DEFAULT_FACT_KEYS: Record<string, string[]> = { Course: ["name", "description", "provider"], BlogPosting: ["headline", "author", "datePublished"], Article: ["headline", "author", "datePublished"], Organization: ["name", "url"], Product: ["name", "description", "price", "priceCurrency", "availability"], BreadcrumbList: ["home", "name"] };

function SyntaxChip({ v }: { v: Validation }) {
  return <StatusBadge tone={v.syntax.ok ? "success" : "danger"} icon={v.syntax.ok ? <CheckCircle2 className="h-3.5 w-3.5" /> : <XCircle className="h-3.5 w-3.5" />}>Cú pháp: {v.syntax.ok ? "hợp lệ" : "lỗi"}</StatusBadge>;
}
function SemanticChip({ v }: { v: Validation }) {
  return <StatusBadge tone={v.semantic.ok ? "success" : "danger"}>Nội dung: {v.semantic.ok ? "khớp trang" : "bị chặn"}</StatusBadge>;
}

export default function SchemaPage() {
  const { can } = useSession();
  const toast = useToast();
  const { state, setState, siteId, sites, qsSite } = useSiteParam({ url: "", draft: "" });
  const data = useApi<Data>(`/schema-drafts?${qsSite}`);
  const [text, setText] = React.useState("");
  const [validation, setValidation] = React.useState<Validation | null>(null);
  const [diffOpen, setDiffOpen] = React.useState(false);
  const [created, setCreated] = React.useState<{ changeset_id: string; risk: string; status: string; approval_requirement: { approvers: number; roles: string[]; forbidSelf: boolean }; note: string } | null>(null);
  const [err, setErr] = React.useState<ApiError | null>(null);
  const d = data.data;
  const urlId = state.url || d?.items[0]?.url_id || d?.urls[0]?.id || "";
  const drafts = (d?.items ?? []).filter((x) => x.url_id === urlId);
  const draft = drafts.find((x) => x.id === state.draft) ?? drafts[0] ?? null;
  React.useEffect(() => {
    setText(draft?.json_ld ?? "");
    setValidation(draft?.validation ?? null);
    setErr(null);
  }, [draft?.id, draft?.version]); // eslint-disable-line react-hooks/exhaustive-deps
  const dirty = Boolean(draft) && text !== draft!.json_ld;
  const editDenied = d?.can.edit ? null : "Cần quyền kỹ thuật hoặc tạo changeset để sửa";

  const validate = useAction(async () => {
    setErr(null);
    try {
      const r = await api.post<Validation>("/schema-validations", { json_ld: text, visible_facts: draft?.visible_facts ?? {} });
      setValidation(r.data);
      return r;
    } catch (e) {
      setErr(e as ApiError);
      throw e;
    }
  }, { silent: true });
  const save = useAction(async (key: string) => {
    if (!draft) return null;
    const r = await api.put<{ status: string; version: number; validation: Validation }>(`/schema-drafts/${draft.id}`, { json_ld: text, expected_version: draft.version }, key);
    toast.push({ tone: r.data.status === "valid" ? "success" : "warning", title: r.data.status === "valid" ? "Đã lưu, bản nháp hợp lệ" : "Đã lưu, còn lỗi chặn" });
    data.reload();
    return r;
  });
  const toChangeset = useAction(async (key: string) => {
    if (!draft) return null;
    const r = await api.post<NonNullable<typeof created>>(`/schema-drafts/${draft.id}/changeset`, { expected_version: draft.version }, key);
    setCreated(r.data);
    data.reload();
    return r;
  });

  return (
    <div className="space-y-5">
      <PageHeader
        title="Schema và dữ liệu có cấu trúc"
        subtitle="Sinh và kiểm tra schema từ dữ kiện hiển thị trên trang."
        actions={
          <>
            <SiteSelect value={siteId} sites={sites} onChange={(id) => setState({ site: id, url: null, draft: null })} />
            {d ? (
              <label className="text-sm"><span className="sr-only">Trang</span>
                <Select aria-label="Chọn trang" value={urlId} onChange={(e) => setState({ url: e.target.value, draft: null })} className="h-10 min-w-[240px]">
                  {d.urls.map((u) => <option key={u.id} value={u.id}>{u.path}</option>)}
                </Select>
              </label>
            ) : null}
          </>
        }
      />
      <MetaBar meta={data.meta} onRefresh={data.reload} />
      {created ? <ChangesetNotice result={created} onClose={() => setCreated(null)} /> : null}
      <ApiState state={data}>
        {(d) => {
          const url = d.urls.find((u) => u.id === urlId) ?? null;
          const v = validation ?? draft?.validation ?? null;
          return (
            <>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
                <MetricCard label="Bản nháp schema" value={String(d.summary.drafts)} source={d.summary.types.join(", ") || "Chưa có"} />
                <MetricCard label="Cú pháp hợp lệ" value={`${d.summary.syntax_ok}/${d.summary.drafts}`} source="Kiểm tra @context, @type, thuộc tính bắt buộc" />
                <MetricCard label="Bị chặn vì nội dung" value={String(d.summary.semantic_blocked)} source="Markup khác hoặc không có trên trang" />
                <MetricCard label="Có thể tạo changeset" value={String(d.summary.publishable)} source="Đạt cả cú pháp và nội dung" />
              </div>
              <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
                <Workbench d={d} url={url} siteId={siteId} denied={editDenied} onCreated={(id) => { data.reload(); setState({ draft: id }); }} />
                <Card title="JSON-LD (bản nháp)" subtitle={draft ? `${draft.schema_type} · v${draft.version} · ${draft.created_by_name} · sửa ${dateTime(draft.updated_at)}` : "Chưa có bản nháp cho trang này"}>
                  {drafts.length > 1 ? (
                    <Field label="Bản nháp" htmlFor="sd-pick" className="mb-2">
                      <Select id="sd-pick" value={draft?.id ?? ""} onChange={(e) => setState({ draft: e.target.value })}>{drafts.map((x) => <option key={x.id} value={x.id}>{x.schema_type} · {x.id} ({x.status === "valid" ? "hợp lệ" : "còn lỗi"})</option>)}</Select>
                    </Field>
                  ) : null}
                  {draft ? (
                    <>
                      <label htmlFor="sd-json" className="sr-only">Nội dung JSON-LD</label>
                      <Textarea id="sd-json" value={text} onChange={(e) => setText(e.target.value)} rows={16} spellCheck={false} className="font-mono text-xs" readOnly={Boolean(editDenied)} />
                      {v ? <div className="mt-2 flex flex-wrap items-center gap-2 text-sm"><span className="font-semibold text-navy">Kết quả kiểm tra{dirty && validation === draft.validation ? " (bản đã lưu)" : ""}</span><SyntaxChip v={v} /><SemanticChip v={v} /><StatusBadge tone="info">{ELIG_LABEL[v.eligibility.status] ?? v.eligibility.status}</StatusBadge></div> : null}
                      {draft.changeset ? <p className="mt-2 text-xs text-muted">Changeset <Link className="text-primary hover:underline" href={`/publishing/${draft.changeset.id}`}>{draft.changeset.id}</Link>: {draft.changeset.status}, rủi ro {draft.changeset.risk}</p> : null}
                    </>
                  ) : <EmptyState title="Chưa có bản nháp" description="Chọn loại schema và sinh bản nháp từ dữ kiện hiển thị." icon={<Code2 className="h-6 w-6" />} />}
                </Card>
                <Card title="So sánh với nội dung hiển thị" subtitle="Đối chiếu dữ kiện trong schema và nội dung thật trên trang">
                  {draft && v ? (
                    <>
                      <div className="overflow-x-auto">
                        <table className="w-full text-sm">
                          <caption className="sr-only">Đối chiếu thuộc tính</caption>
                          <thead className="bg-table-head text-left text-navy"><tr><th className="px-2 py-2">Thuộc tính</th><th className="px-2 py-2">Schema</th><th className="px-2 py-2">Hiển thị</th><th className="px-2 py-2"><span className="sr-only">Khớp</span></th></tr></thead>
                          <tbody>
                            {v.compared.map((c) => (
                              <tr key={c.property} className="border-t border-border">
                                <td className="px-2 py-2 font-medium">{c.property}</td>
                                <td className="break-all px-2 py-2">{c.markup ?? "N/A"}</td>
                                <td className="break-all px-2 py-2">{c.visible ?? <span className="text-muted">Không có trên trang</span>}</td>
                                <td className="px-2 py-2">{c.ok === null ? <span className="text-xs text-muted">Chưa đối chiếu</span> : c.ok ? <CheckCircle2 className="h-5 w-5 text-success" aria-label="Khớp" /> : <XCircle className="h-5 w-5 text-danger" aria-label="Không khớp" />}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      {v.blockers.length ? <Notice tone="danger" className="mt-3" title="Lỗi chặn"><ul className="list-inside list-disc">{v.blockers.map((b) => <li key={b}>{b}</li>)}</ul></Notice> : <Notice tone="success" className="mt-3">Không có lỗi chặn. {v.eligibility.note}</Notice>}
                      <p className="mt-2 text-xs text-muted">Dữ kiện hiển thị đã ghi: {Object.entries(draft.visible_facts).map(([k, val]) => `${k} = ${val ?? "N/A"}`).join(" · ") || "không có"}</p>
                    </>
                  ) : <EmptyState title="Chưa có dữ liệu đối chiếu" />}
                </Card>
              </div>

              <Card>
                <div className="flex flex-wrap items-center gap-2">
                  <Button icon={<ShieldCheck className="h-4 w-4" />} loading={validate.pending} onClick={() => void validate.run()} disabledReason={draft ? null : "Chưa có bản nháp"}>Validate</Button>
                  <Button icon={<GitCompare className="h-4 w-4" />} onClick={() => setDiffOpen(true)} disabledReason={!draft ? "Chưa có bản nháp" : null}>Xem diff</Button>
                  <Button icon={<Save className="h-4 w-4" />} loading={save.pending} onClick={() => void save.run()} disabledReason={editDenied ?? (!draft ? "Chưa có bản nháp" : dirty ? null : "Chưa sửa gì")}>Lưu bản sửa</Button>
                  <Button variant="primary" icon={<Upload className="h-4 w-4" />} loading={toChangeset.pending} onClick={() => void toChangeset.run()} disabledReason={!can("publish.request") ? "Cần quyền tạo changeset" : !draft ? "Chưa có bản nháp" : dirty ? "Lưu và validate bản sửa trước" : !draft.validation.publishable ? `Còn lỗi chặn: ${draft.validation.blockers[0] ?? ""}` : draft.changeset && !["cancelled", "failed", "invalidated"].includes(draft.changeset.status) ? `Đã có changeset ${draft.changeset.id}` : null}>Duyệt: tạo changeset</Button>
                  <span className="flex-1" />
                  <Button disabledReason="Xuất bản chỉ qua gateway sau khi changeset được duyệt và thực thi">Xuất bản</Button>
                </div>
                {err ? <Notice tone="danger" className="mt-3" title={err.message}>Mã {err.code}</Notice> : null}
                {toChangeset.error ? <Notice tone="danger" className="mt-3" title={toChangeset.error.message}>Mã {toChangeset.error.code}</Notice> : null}
              </Card>
              <Notice tone="info" title="Lưu ý quan trọng">Schema hợp lệ không bảo đảm kết quả nâng cao (rich result) trên Google. {d.rules.join(". ")}.</Notice>
              <Modal open={diffOpen} onClose={() => setDiffOpen(false)} title="Khác biệt JSON-LD" size="lg">
                {draft ? <LineDiff before={draft.json_ld} after={text} /> : null}
              </Modal>
            </>
          );
        }}
      </ApiState>
    </div>
  );
}

function Workbench({ d, url, siteId, denied, onCreated }: { d: Data; url: Data["urls"][number] | null; siteId: string; denied: string | null; onCreated: (id: string) => void }) {
  const toast = useToast();
  const [type, setType] = React.useState("Course");
  const [facts, setFacts] = React.useState<[string, string][]>([]);
  const [err, setErr] = React.useState<ApiError | null>(null);
  React.useEffect(() => {
    const keys = DEFAULT_FACT_KEYS[type] ?? ["name"];
    setFacts(keys.map((k) => [k, k === "name" ? url?.suggested_facts.name ?? "" : k === "headline" ? url?.h1 ?? url?.title ?? "" : k === "description" ? url?.suggested_facts.description ?? "" : ""]));
    setErr(null);
  }, [type, url?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const gen = useAction(async (key: string) => {
    if (!url) return null;
    setErr(null);
    const visible: Facts = Object.fromEntries(facts.filter(([k]) => k.trim()).map(([k, v]) => [k.trim(), v.trim() === "" ? null : /^\d+(\.\d+)?$/.test(v.trim()) && ["price"].includes(k) ? Number(v) : v.trim()]));
    try {
      const r = await api.post<{ id: string; status: string }>("/schema-drafts", { site_id: siteId, url_id: url.id, schema_type: type, visible_facts: visible }, key);
      toast.push({ tone: r.data.status === "valid" ? "success" : "warning", title: r.data.status === "valid" ? "Đã sinh bản nháp hợp lệ" : "Đã sinh bản nháp, còn lỗi cần bổ sung dữ kiện" });
      onCreated(r.data.id);
      return r;
    } catch (e) {
      setErr(e as ApiError);
      throw e;
    }
  }, { silent: true });
  const t = d.types.find((x) => x.type === type);
  return (
    <Card title="Schema workbench" subtitle="Chọn loại, nhập dữ kiện đang hiển thị trên trang, sinh bản nháp JSON-LD">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Loại schema">
        {d.types.map((x) => (
          <Button key={x.type} size="sm" variant={type === x.type ? "primary" : "secondary"} onClick={() => setType(x.type)} aria-pressed={type === x.type} disabledReason={x.generatable ? null : x.reason}>{x.type}</Button>
        ))}
      </div>
      <p className="mt-3 text-sm font-semibold text-navy">Dữ kiện từ trang {url?.path ?? ""}</p>
      <div className="mt-2 space-y-2">
        {facts.map(([k, v], i) => (
          <div key={i} className="grid grid-cols-[110px_1fr_auto] items-center gap-2">
            <Input aria-label={`Tên dữ kiện ${i + 1}`} value={k} onChange={(e) => setFacts((f) => f.map((x, j) => (j === i ? [e.target.value, x[1]] : x)))} />
            <Input aria-label={`Giá trị ${k || i + 1}`} value={v} onChange={(e) => setFacts((f) => f.map((x, j) => (j === i ? [x[0], e.target.value] : x)))} placeholder="Đúng như hiển thị trên trang" />
            <button type="button" aria-label={`Xoá dữ kiện ${k}`} onClick={() => setFacts((f) => f.filter((_, j) => j !== i))} className="rounded p-1 text-muted hover:text-danger"><Trash2 className="h-4 w-4" /></button>
          </div>
        ))}
        <Button size="sm" variant="ghost" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => setFacts((f) => [...f, ["", ""]])} disabledReason={facts.length >= 30 ? "Tối đa 30 dữ kiện" : null}>Thêm dữ kiện</Button>
      </div>
      <p className="mt-2 text-xs text-muted">Không nhập rating/review nếu trang không hiển thị; hệ thống không bao giờ tự thêm các thuộc tính này.</p>
      <Button variant="primary" className="mt-3 w-full" icon={<Wand2 className="h-4 w-4" />} loading={gen.pending} onClick={() => void gen.run()} disabledReason={denied ?? (!url ? "Chọn trang" : !t?.generatable ? t?.reason ?? "Chưa hỗ trợ" : null)}>Sinh bản nháp</Button>
      {err ? <Notice tone="danger" className="mt-3" title={err.message}>Mã {err.code}{err.fieldErrors ? ` · ${Object.values(err.fieldErrors).join("; ")}` : ""}</Notice> : null}
    </Card>
  );
}

function LineDiff({ before, after }: { before: string; after: string }) {
  const a = before.split("\n");
  const b = after.split("\n");
  const setA = new Set(a);
  const setB = new Set(b);
  if (before === after) return <p className="text-sm text-muted">Không có khác biệt so với bản đã lưu.</p>;
  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
      <div><p className="mb-1 text-xs font-semibold text-navy">Bản đã lưu</p><pre className="max-h-96 overflow-auto rounded border border-border p-2 text-xs">{a.map((l, i) => <div key={i} className={setB.has(l) ? "" : "bg-danger-soft text-danger"}>{setB.has(l) ? "  " : "- "}{l}</div>)}</pre></div>
      <div><p className="mb-1 text-xs font-semibold text-navy">Bản đang sửa</p><pre className="max-h-96 overflow-auto rounded border border-border p-2 text-xs">{b.map((l, i) => <div key={i} className={setA.has(l) ? "" : "bg-success-soft text-success"}>{setA.has(l) ? "  " : "+ "}{l}</div>)}</pre></div>
    </div>
  );
}
