"use client";
/**
 * S03 Bộ não doanh nghiệp (UI_03). Thư viện tài liệu, mức hoàn thiện tri thức (có định nghĩa), claim chờ xác minh,
 * mâu thuẫn (mở S24), lịch sử cập nhật, nạp tài liệu, tìm kiến thức (tạo nội dung / tra lịch sử), xác minh, thu hồi nguồn.
 * Trạng thái extracting/indexed không đồng nghĩa đã xác minh.
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, BookOpenCheck, CheckCircle2, Filter, FolderOpen, History, Info, Layers, RefreshCw, RotateCcw, Search, ShieldCheck, Undo2, Upload, Wrench } from "lucide-react";
import { Button, Card, DataTable, Field, Input, MetricCard, Modal, Notice, RingProgress, SegmentedControl, Select, StatusBadge, Tabs, Textarea, useToast, type Column, type Tone } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { CONFLICT_TONE, ClaimStatusBadge, DocTypeIcon, DocumentDrawer, LockedNote, fileToBase64, fmtBytes, fmtDay, useToday, type ClaimItem } from "@/components/groupA";
import { api, qs, useAction, useApi, useUrlState, type ApiError } from "@/lib/api";
import { dateTime, number, percent } from "@/lib/format";

interface DocRow {
  id: string; title: string; mime: string; type: string; type_label: string; size_bytes: number; state: string; status: { code: string; label: string; tone: Tone }; claims: Record<string, number>;
  source_uri: string | null; product_id: string | null; product_name: string | null; effective_from: string | null; expires_at: string | null; uploaded_by_name: string | null; revoked_at: string | null; created_at: string; updated_at: string; version: number;
}
interface KnowledgeData {
  items: DocRow[];
  type_counts: Record<string, number>;
  summary: { total_documents: number; verified_claims: number; open_conflicts: number; updated_this_month: number; completeness: { ratio: number | null; numerator: number; denominator: number; definition_vi: string; breakdown: Record<string, number> } };
  claims: ClaimItem[];
  recent_verified: ClaimItem[];
  conflicts: { id: string; subject: string; impact_scope: string; state: string; state_label: string; sources: number; claim_ids: string[]; created_at: string; resolved_at: string | null }[];
  history: { at: string; kind: string; label: string; summary: string; actor: string | null; object_id: string }[];
  products: { id: string; name: string; sku: string }[];
  upload_policy: { allowed: { mime: string; type: string; label: string; ext: string[] }[]; max_bytes: number };
  can: { upload: boolean; revoke: boolean; verify: boolean; resolve: boolean };
}
interface SearchData { purpose: string; items: { kind: string; id: string; document_id: string; document_title: string; subject: string | null; text: string; source_span: string | null; valid_from: string | null; valid_until: string | null; labels: string[]; usable_for_creative: boolean; exclusion_reasons: string[] }[]; excluded_count: number; excluded: { id: string; kind: string; reasons: string[] }[]; rule_vi: string }

const FILTERS = { type: "", state: "", product: "", q: "", sort: "", doc: "" };
const TYPE_TABS = [{ key: "all", label: "Tất cả" }, { key: "docx", label: "Word" }, { key: "pdf", label: "PDF" }, { key: "xlsx", label: "Excel" }, { key: "other_text", label: "TXT, CSV, MD" }];
const HISTORY_ICON: Record<string, React.ReactNode> = { create: <CheckCircle2 className="h-4 w-4 text-success" aria-hidden />, update: <RefreshCw className="h-4 w-4 text-primary" aria-hidden />, verify: <ShieldCheck className="h-4 w-4 text-success" aria-hidden />, revoke: <Undo2 className="h-4 w-4 text-danger" aria-hidden /> };

function errMsg(e: ApiError | null) {
  if (!e) return null;
  const fe = e.fieldErrors ? Object.values(e.fieldErrors).join("; ") : "";
  return fe && !e.message.includes(fe) ? `${e.message} (${fe})` : e.message;
}

export default function KnowledgePage() {
  const router = useRouter();
  const toast = useToast();
  const [raw, setF] = useUrlState(FILTERS);
  const f = { ...FILTERS, ...raw };
  const [qInput, setQInput] = React.useState(f.q);
  React.useEffect(() => {
    const h = setTimeout(() => { if (qInput.trim() !== f.q) setF({ q: qInput.trim() || null }); }, 350);
    return () => clearTimeout(h);
  }, [qInput, f.q, setF]);
  const apiType = f.type === "other_text" ? "" : f.type;
  const state = useApi<KnowledgeData>(`/knowledge/documents${qs({ type: apiType, state: f.state, product_id: f.product, q: f.q, sort: f.sort, limit: 50 })}`);
  const [upload, setUpload] = React.useState(false);
  const [verify, setVerify] = React.useState<ClaimItem | null>(null);
  const [revoke, setRevoke] = React.useState<null | { id: string; title: string; version: number } | "pick">(null);
  const [defOpen, setDefOpen] = React.useState(false);
  const [reloadKey, setReloadKey] = React.useState(0);
  const d = state.data;
  const firstOpen = d?.conflicts.find((c) => c.state !== "resolved");
  const refresh = () => { state.reload(); setReloadKey((k) => k + 1); };
  const rows = d ? (f.type === "other_text" ? d.items.filter((x) => ["txt", "csv", "md"].includes(x.type)) : d.items) : [];

  const cols: Column<DocRow>[] = [
    { key: "title", header: "Tên tài liệu", sortable: true, sticky: true, cell: (r) => (
      <div className="flex min-w-[230px] items-center gap-2.5">
        <DocTypeIcon type={r.type} />
        <div className="min-w-0">
          <button type="button" onClick={(e) => { e.stopPropagation(); setF({ doc: r.id }); }} className="block max-w-[320px] truncate text-left font-semibold text-navy hover:text-primary">{r.title}</button>
          <p className="text-xs text-muted">{fmtBytes(r.size_bytes)}{r.product_name ? ` · ${r.product_name}` : ""}</p>
        </div>
      </div>
    ) },
    { key: "type", header: "Loại", cell: (r) => r.type_label },
    { key: "source", header: "Nguồn", hideable: true, cell: (r) => <span className="text-[13px]">{r.uploaded_by_name ?? "N/A"}{r.source_uri ? <span className="block max-w-[180px] truncate text-xs text-muted" title={r.source_uri}>{r.source_uri}</span> : null}</span> },
    { key: "valid", header: "Hiệu lực", hideable: true, cell: (r) => <span className="whitespace-nowrap text-xs">{fmtDay(r.effective_from)}{r.expires_at ? ` → ${fmtDay(r.expires_at)}` : ""}</span> },
    { key: "updated_at", header: "Lần cập nhật", sortable: true, cell: (r) => <span className="whitespace-nowrap text-[13px]">{dateTime(r.updated_at)}</span> },
    { key: "claims", header: "Claim", hideable: true, align: "right", cell: (r) => <span className="text-xs tabular-nums">{r.claims.verified ?? 0}/{r.claims.total ?? 0} đã xác minh</span> },
    { key: "status", header: "Trạng thái", cell: (r) => <StatusBadge tone={r.status.tone}>{r.status.label}</StatusBadge> }
  ];

  const pending = d ? d.claims.filter((c) => c.status.code === "unverified" || c.status.code === "conflict") : [];

  return (
    <>
      <PageHeader
        title="Bộ não doanh nghiệp"
        subtitle="Tập trung tri thức, xác minh nguồn, phát hiện và xử lý mâu thuẫn, luôn cập nhật và sẵn sàng cho AI."
        actions={<Button variant="primary" icon={<Upload className="h-4 w-4" />} onClick={() => setUpload(true)} disabledReason={!d ? "Đang tải" : d.can.upload ? null : "Nạp tài liệu cần quyền quản lý tri thức"}>Nạp tài liệu</Button>}
      />
      <div className="mb-3"><MetaBar meta={state.meta} onRefresh={refresh} /></div>
      <ApiState state={state} skeletonRows={10}>
        {(d) => (
          <div className="space-y-5">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <MetricCard label="Tổng tài liệu" value={number(d.summary.total_documents)} icon={<Layers className="h-6 w-6" />} source="Thư viện tài liệu" footnote={<p className="mt-1 text-xs text-muted">Trong phạm vi bạn được xem</p>} />
              <MetricCard label="Tri thức đã xác minh" value={number(d.summary.verified_claims)} icon={<BookOpenCheck className="h-6 w-6" />} footnote={<p className="mt-1 text-xs text-muted">Claim đã xác minh và còn hiệu lực</p>} definition={{ formula: "Số claim có trạng thái đã xác minh, trong khoảng hiệu lực, nguồn chưa thu hồi", source: "knowledge_claims", asOf: null }} />
              <MetricCard label="Mâu thuẫn cần xử lý" value={number(d.summary.open_conflicts)} icon={<AlertTriangle className="h-6 w-6" />} footnote={<p className="mt-1 text-xs text-muted">Đang mở hoặc chờ bổ sung</p>} />
              <MetricCard label="Cập nhật trong tháng" value={number(d.summary.updated_this_month)} icon={<RefreshCw className="h-6 w-6" />} footnote={<p className="mt-1 text-xs text-muted">Tài liệu nạp hoặc sửa trong tháng hiện tại</p>} />
            </div>

            <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
              <Card className="xl:col-span-2" title="Thư viện tài liệu" icon={<FolderOpen className="h-5 w-5" />} actions={
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
                    <label htmlFor="kn-q" className="sr-only">Tìm tài liệu theo tiêu đề hoặc nội dung</label>
                    <Input id="kn-q" className="w-64 pl-9" placeholder="Tìm theo tiêu đề, nội dung" value={qInput} onChange={(e) => setQInput(e.target.value)} />
                  </div>
                  <Filter className="h-4 w-4 text-muted" aria-hidden />
                  <label htmlFor="kn-state" className="sr-only">Trạng thái</label>
                  <Select id="kn-state" className="w-44" value={f.state} onChange={(e) => setF({ state: e.target.value })}>
                    <option value="">Mọi trạng thái</option>
                    <option value="processing">Đang xử lý</option>
                    <option value="indexed">Đã lập chỉ mục, chưa duyệt</option>
                    <option value="verifying">Đang xác minh</option>
                    <option value="verified">Đã xác minh</option>
                    <option value="conflict">Có mâu thuẫn</option>
                    <option value="expired">Hết hiệu lực</option>
                    <option value="revoked">Đã thu hồi</option>
                  </Select>
                  <label htmlFor="kn-product" className="sr-only">Sản phẩm</label>
                  <Select id="kn-product" className="w-48" value={f.product} onChange={(e) => setF({ product: e.target.value })}>
                    <option value="">Mọi sản phẩm</option>
                    {d.products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </Select>
                </div>
              }>
                <Tabs className="mb-3" value={f.type || "all"} onChange={(v) => setF({ type: v === "all" ? null : v })} tabs={TYPE_TABS.map((t) => ({ key: t.key, label: t.label, badge: <span className="rounded-full bg-subtle px-1.5 text-xs text-muted">{t.key === "all" ? d.type_counts.all ?? 0 : t.key === "other_text" ? (d.type_counts.txt ?? 0) + (d.type_counts.csv ?? 0) + (d.type_counts.md ?? 0) : d.type_counts[t.key] ?? 0}</span> }))} />
                <DataTable
                  columns={cols}
                  rows={rows}
                  rowKey={(r) => r.id}
                  sort={f.sort}
                  onSortChange={(s) => setF({ sort: s })}
                  onRowClick={(r) => setF({ doc: r.id })}
                  footer={{ total: state.page?.total ?? rows.length, source: "Thư viện tri thức", asOf: state.meta?.data_as_of ? dateTime(state.meta.data_as_of) : null }}
                  empty={<div className="py-8 text-center text-sm text-muted">Không có tài liệu khớp bộ lọc. {d.can.upload ? <button type="button" className="font-semibold text-primary hover:underline" onClick={() => setUpload(true)}>Nạp tài liệu</button> : null}</div>}
                  mobileCard={(r) => (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2"><span className="flex items-center gap-2"><DocTypeIcon type={r.type} /><b className="text-navy">{r.title}</b></span></div>
                      <div className="flex items-center justify-between gap-2 text-xs text-muted"><span>{r.type_label} · {dateTime(r.updated_at)}</span><StatusBadge tone={r.status.tone}>{r.status.label}</StatusBadge></div>
                    </div>
                  )}
                />
              </Card>

              <div className="space-y-5">
                <Card title="Mức hoàn thiện tri thức" icon={<ShieldCheck className="h-5 w-5" />} actions={<button type="button" onClick={() => setDefOpen(true)} className="rounded p-1 text-muted hover:text-primary" aria-label="Định nghĩa mức hoàn thiện tri thức"><Info className="h-4 w-4" /></button>}>
                  <div className="flex flex-wrap items-center gap-5">
                    <RingProgress value={d.summary.completeness.ratio} label="Mức hoàn thiện tri thức" sublabel="Sẵn sàng" size={140} />
                    <dl className="min-w-[160px] flex-1 space-y-2 text-sm">
                      <div className="flex justify-between gap-2"><dt className="text-muted">Tri thức đã sẵn sàng</dt><dd className="font-bold text-navy">{number(d.summary.completeness.breakdown.verified)}</dd></div>
                      <div className="flex justify-between gap-2"><dt className="text-muted">Chờ xác minh</dt><dd className="font-bold text-navy">{number(d.summary.completeness.breakdown.unverified)}</dd></div>
                      <div className="flex justify-between gap-2"><dt className="text-muted">Có mâu thuẫn</dt><dd className="font-bold text-danger">{number(d.summary.completeness.breakdown.conflict)}</dd></div>
                      <div className="flex justify-between gap-2"><dt className="text-muted">Hết hiệu lực / bị từ chối</dt><dd className="font-bold text-navy">{number((d.summary.completeness.breakdown.expired ?? 0) + (d.summary.completeness.breakdown.rejected ?? 0) + (d.summary.completeness.breakdown.revoked ?? 0))}</dd></div>
                    </dl>
                  </div>
                  <p className="mt-3 rounded-md bg-primary-soft px-3 py-2 text-[13px] text-navy">{number(d.summary.completeness.numerator)} / {number(d.summary.completeness.denominator)} claim còn hiệu lực đã được xác minh ({percent(d.summary.completeness.ratio)}).</p>
                </Card>
                <Card title="Tri thức đã xác minh gần nhất" icon={<BookOpenCheck className="h-5 w-5" />}>
                  {d.recent_verified.length ? (
                    <ul className="space-y-3">
                      {d.recent_verified.map((c) => (
                        <li key={c.id} className="rounded-lg border border-success/25 bg-success-soft/40 p-3 text-sm">
                          <p className="font-semibold text-navy">{c.subject}</p>
                          <p className="text-text">{c.value}</p>
                          <p className="mt-1 text-xs text-muted">Nguồn: {c.document_title} · {c.source_span}{c.reviewer_name ? ` · xác minh bởi ${c.reviewer_name}` : ""}{c.reviewed_at ? ` lúc ${dateTime(c.reviewed_at)}` : ""}</p>
                        </li>
                      ))}
                    </ul>
                  ) : <p className="text-sm text-muted">Chưa có tri thức nào được xác minh.</p>}
                </Card>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
              <KnowledgeSearch products={d.products} />
              <Card className="xl:col-span-2" title={`Claim chờ xử lý (${pending.length})`} icon={<Wrench className="h-5 w-5" />} subtitle="Claim chưa xác minh cần ngày hiệu lực khi xác minh; claim mâu thuẫn xử lý tại màn Giải quyết mâu thuẫn">
                {pending.length ? (
                  <ul className="divide-y divide-border">
                    {pending.slice(0, 8).map((c) => {
                      const conflict = d.conflicts.find((x) => x.state !== "resolved" && x.claim_ids.includes(c.id)) ?? d.conflicts.find((x) => x.state !== "resolved");
                      return (
                        <li key={c.id} className="flex flex-wrap items-start justify-between gap-3 py-2.5">
                          <div className="min-w-0 flex-1 text-sm">
                            <p className="font-semibold text-navy">{c.subject}: <span className="font-normal text-text">{c.value}</span></p>
                            <p className="text-xs text-muted">{c.document_title} · {c.source_span} · hiệu lực {fmtDay(c.valid_from)}{c.valid_until ? ` đến ${fmtDay(c.valid_until)}` : ""}</p>
                          </div>
                          <div className="flex items-center gap-2">
                            <ClaimStatusBadge status={c.status} />
                            {c.status.code === "conflict" ? (
                              <Button size="sm" onClick={() => conflict && router.push(`/knowledge/conflicts/${conflict.id}`)} disabledReason={conflict ? null : "Không tìm thấy mâu thuẫn đang mở"}>Giải quyết</Button>
                            ) : (
                              <Button size="sm" onClick={() => setVerify(c)} disabledReason={d.can.verify ? null : "Cần quyền xác minh tri thức"}>Xác minh</Button>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                ) : <p className="text-sm text-muted">Không có claim nào chờ xử lý.</p>}
              </Card>
            </div>

            <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
              <Card title="Trạng thái mâu thuẫn" icon={<AlertTriangle className="h-5 w-5" />} actions={<Button variant="primary" size="sm" onClick={() => firstOpen && router.push(`/knowledge/conflicts/${firstOpen.id}`)} disabledReason={firstOpen ? null : "Không có mâu thuẫn đang mở"}>Giải quyết mâu thuẫn</Button>} bodyClassName="p-3">
                {d.conflicts.length ? (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead className="bg-table-head text-left text-navy"><tr><th scope="col" className="px-3 py-2.5 font-semibold">Nội dung mâu thuẫn</th><th scope="col" className="px-3 py-2.5 font-semibold">Phạm vi ảnh hưởng</th><th scope="col" className="px-3 py-2.5 font-semibold">Nguồn liên quan</th><th scope="col" className="px-3 py-2.5 font-semibold">Trạng thái</th></tr></thead>
                      <tbody>
                        {d.conflicts.map((c) => (
                          <tr key={c.id} className="border-t border-border">
                            <td className="px-3 py-2.5"><Link href={`/knowledge/conflicts/${c.id}`} className="font-semibold text-navy hover:text-primary">{c.subject}</Link><span className="block text-xs text-muted">Phát hiện {dateTime(c.created_at)}</span></td>
                            <td className="max-w-[220px] px-3 py-2.5 text-xs text-muted">{c.impact_scope}</td>
                            <td className="px-3 py-2.5"><Link href={`/knowledge/conflicts/${c.id}`} className="text-primary underline">{c.sources} nguồn</Link></td>
                            <td className="px-3 py-2.5"><StatusBadge tone={CONFLICT_TONE[c.state] ?? "neutral"}>{c.state_label}</StatusBadge></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : <p className="px-2 py-4 text-sm text-muted">Chưa phát hiện mâu thuẫn tri thức nào.</p>}
              </Card>
              <Card title="Lịch sử cập nhật" icon={<History className="h-5 w-5" />} actions={<Button size="sm" icon={<RotateCcw className="h-4 w-4" />} onClick={() => setRevoke("pick")} disabledReason={d.can.revoke ? null : "Thu hồi nguồn cần quyền quản lý tri thức"}>Thu hồi nguồn</Button>} bodyClassName="p-3">
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-table-head text-left text-navy"><tr><th scope="col" className="px-3 py-2.5 font-semibold">Thời gian</th><th scope="col" className="px-3 py-2.5 font-semibold">Loại</th><th scope="col" className="px-3 py-2.5 font-semibold">Nội dung</th><th scope="col" className="px-3 py-2.5 font-semibold">Người thực hiện</th></tr></thead>
                    <tbody>
                      {d.history.slice(0, 10).map((h, i) => (
                        <tr key={`${h.object_id}-${i}`} className="border-t border-border">
                          <td className="whitespace-nowrap px-3 py-2 text-[13px]">{dateTime(h.at)}</td>
                          <td className="whitespace-nowrap px-3 py-2"><span className="inline-flex items-center gap-1.5 text-[13px] font-semibold">{HISTORY_ICON[h.kind]}{h.label}</span></td>
                          <td className="max-w-[260px] truncate px-3 py-2 text-[13px]" title={h.summary}>{h.summary}</td>
                          <td className="whitespace-nowrap px-3 py-2 text-[13px] text-muted">{h.actor ?? "Hệ thống"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {!d.history.length ? <p className="px-2 py-4 text-sm text-muted">Chưa có cập nhật.</p> : null}
                </div>
              </Card>
            </div>

            <Modal open={defOpen} onClose={() => setDefOpen(false)} title="Định nghĩa: mức hoàn thiện tri thức" size="sm">
              <p className="text-sm text-text">{d.summary.completeness.definition_vi}</p>
              <p className="mt-3 text-sm">Hiện tại: {number(d.summary.completeness.numerator)} / {number(d.summary.completeness.denominator)} = <b>{percent(d.summary.completeness.ratio)}</b>.</p>
            </Modal>
            <UploadModal open={upload} onClose={() => setUpload(false)} data={d} onDone={(id, warnings, indexed) => { setUpload(false); toast.push({ tone: warnings.length ? "warning" : "success", title: indexed ? "Đã nạp và lập chỉ mục, chưa xác minh" : "Đã nạp tài liệu", detail: warnings.join(" ") || "Claim mới cần người xác minh trước khi dùng tạo nội dung." }); refresh(); setF({ doc: id }); }} />
            <RevokeModal target={revoke} docs={d.items.filter((x) => !x.revoked_at)} onClose={() => setRevoke(null)} onDone={(n) => { setRevoke(null); toast.push({ tone: "success", title: "Đã thu hồi nguồn", detail: `${n} claim hết hiệu lực từ hôm nay; lịch sử vẫn giữ nguyên.` }); refresh(); }} />
          </div>
        )}
      </ApiState>
      <DocumentDrawer docId={f.doc || null} reloadKey={reloadKey} onClose={() => setF({ doc: null })} onVerify={(c) => setVerify(c)} onRevoke={(x) => setRevoke(x)} />
      <VerifyModal claim={verify} onClose={() => setVerify(null)} onDone={(reviewed) => { setVerify(null); toast.push({ tone: "success", title: "Đã xác minh claim", detail: reviewed ? "Mọi claim của tài liệu đã xác minh, tài liệu chuyển sang Đã duyệt." : undefined }); refresh(); }} />
    </>
  );
}

function KnowledgeSearch({ products }: { products: { id: string; name: string }[] }) {
  const [q, setQ] = React.useState("");
  const [purpose, setPurpose] = React.useState<"creative" | "history">("creative");
  const [product, setProduct] = React.useState("");
  const [submitted, setSubmitted] = React.useState<string | null>(null);
  const state = useApi<SearchData>(submitted && submitted.length >= 2 ? `/knowledge/search${qs({ q: submitted, purpose, product_id: product })}` : null);
  return (
    <Card title="Tìm kiến thức" icon={<Search className="h-5 w-5" />} subtitle="Luôn lọc theo doanh nghiệp đang chọn">
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); setSubmitted(q.trim()); }}>
        <SegmentedControl label="Mục đích tìm kiếm" value={purpose} onChange={(v) => setPurpose(v)} options={[{ key: "creative", label: "Tạo nội dung" }, { key: "history", label: "Tra lịch sử" }]} />
        <div className="flex gap-2">
          <label htmlFor="ks-q" className="sr-only">Từ khoá</label>
          <Input id="ks-q" placeholder="Ví dụ: giá, ưu đãi, hỗ trợ" value={q} onChange={(e) => setQ(e.target.value)} />
          <Button type="submit" variant="primary" disabledReason={q.trim().length < 2 ? "Nhập ít nhất 2 ký tự" : null}>Tìm</Button>
        </div>
        <label htmlFor="ks-p" className="sr-only">Sản phẩm</label>
        <Select id="ks-p" value={product} onChange={(e) => setProduct(e.target.value)}><option value="">Mọi sản phẩm</option>{products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select>
      </form>
      <div className="mt-3 max-h-[420px] space-y-2 overflow-y-auto">
        {!submitted ? <p className="text-xs text-muted">Chế độ Tạo nội dung chỉ trả thông tin đã xác minh còn hiệu lực. Chế độ Tra lịch sử trả cả thông tin cũ kèm nhãn.</p> : state.loading ? <p className="text-sm text-muted">Đang tìm...</p> : state.error ? <Notice tone="danger">{state.error.message}</Notice> : state.data ? (
          <>
            <p className="text-xs text-muted">{state.data.rule_vi}</p>
            {state.data.items.map((it) => (
              <div key={`${it.kind}-${it.id}`} className="rounded-lg border border-border p-2.5 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-muted">{it.kind === "claim" ? "Claim" : "Đoạn tài liệu"} · {it.document_title}</span>
                  <span className="flex flex-wrap gap-1">{it.labels.map((l) => <StatusBadge key={l} tone={it.usable_for_creative ? "success" : "warning"} icon={false}>{l}</StatusBadge>)}</span>
                </div>
                {it.subject ? <p className="mt-1 font-semibold text-navy">{it.subject}</p> : null}
                <p className="line-clamp-3 text-text">{it.text}</p>
                {it.exclusion_reasons.length ? <p className="mt-1 text-xs text-warning">{it.exclusion_reasons.join("; ")}</p> : null}
              </div>
            ))}
            {!state.data.items.length ? <p className="text-sm text-muted">Không có kết quả dùng được.</p> : null}
            {state.data.excluded_count ? <LockedNote>{state.data.excluded_count} kết quả bị loại khỏi tạo nội dung (hết hạn, chưa xác minh, mâu thuẫn hoặc nguồn đã thu hồi). Chuyển sang Tra lịch sử để xem.</LockedNote> : null}
          </>
        ) : null}
      </div>
    </Card>
  );
}

function UploadModal({ open, onClose, data, onDone }: { open: boolean; onClose: () => void; data: KnowledgeData; onDone: (id: string, warnings: string[], indexed: boolean) => void }) {
  const today = useToday();
  const [file, setFile] = React.useState<File | null>(null);
  const [title, setTitle] = React.useState("");
  const [product, setProduct] = React.useState("");
  const [from, setFrom] = React.useState(today);
  const [until, setUntil] = React.useState("");
  const [url, setUrl] = React.useState("");
  const [localErr, setLocalErr] = React.useState<string | null>(null);
  React.useEffect(() => { if (open) { setFile(null); setTitle(""); setProduct(""); setFrom(today); setUntil(""); setUrl(""); setLocalErr(null); } }, [open, today]);
  const exts = data.upload_policy.allowed.flatMap((a) => a.ext.map((e) => `.${e}`));
  const mimeOf = (f: File) => {
    const ext = f.name.split(".").pop()?.toLowerCase() ?? "";
    return data.upload_policy.allowed.find((a) => a.ext.includes(ext))?.mime ?? null;
  };
  const act = useAction(async (key: string) => {
    const content = await fileToBase64(file!);
    return (await api.post<{ id: string; state: string; warnings: string[] }>("/knowledge/documents", { title: title.trim(), mime: mimeOf(file!), content_base64: content, source_url: url.trim() || null, product_id: product || null, effective_from: from, expires_at: until || null }, key)).data;
  });
  const pick = (f: File | null) => {
    setLocalErr(null);
    setFile(null);
    if (!f) return;
    if (!mimeOf(f)) return setLocalErr(`Loại file không được phép. Chỉ nhận ${exts.join(", ")}.`);
    if (f.size > data.upload_policy.max_bytes) return setLocalErr(`File vượt giới hạn ${fmtBytes(data.upload_policy.max_bytes)} của chính sách nguồn.`);
    if (f.size === 0) return setLocalErr("File rỗng.");
    setFile(f);
    if (!title) setTitle(f.name);
  };
  const why = !file ? "Chọn file hợp lệ" : title.trim().length < 3 ? "Tên tài liệu tối thiểu 3 ký tự" : !from ? "Chọn ngày bắt đầu hiệu lực" : until && until <= from ? "Ngày hết hiệu lực phải sau ngày bắt đầu" : null;
  return (
    <Modal open={open} onClose={onClose} title="Nạp tài liệu" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" icon={<Upload className="h-4 w-4" />} loading={act.pending} disabledReason={why} onClick={async () => { const r = await act.run(); if (r) onDone(r.id, r.warnings, r.state === "indexed"); }}>Nạp và lập chỉ mục</Button></>}>
      <div className="space-y-4">
        <Notice tone="info">File đi qua các bước: tải lên, quét định dạng, trích xuất, lập chỉ mục. Lập chỉ mục xong vẫn chưa phải đã xác minh. Câu dạng chỉ dẫn trong tài liệu chỉ được lưu như nội dung, không được thực thi.</Notice>
        {localErr ? <Notice tone="danger">{localErr}</Notice> : null}
        {act.error ? <Notice tone="danger">{errMsg(act.error)}</Notice> : null}
        <Field label="File" required htmlFor="up-file" hint={`${exts.join(", ")} · tối đa ${fmtBytes(data.upload_policy.max_bytes)}`}>
          <input id="up-file" type="file" accept={exts.join(",")} onChange={(e) => pick(e.target.files?.[0] ?? null)} className="block w-full text-sm file:mr-3 file:rounded-md file:border file:border-border-strong file:bg-surface file:px-3 file:py-2 file:text-sm file:font-semibold file:text-navy" />
        </Field>
        <Field label="Tên tài liệu" required htmlFor="up-title" error={act.error?.fieldErrors?.title}><Input id="up-title" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field label="Sản phẩm liên quan" htmlFor="up-product" hint="Nếu chọn, câu nói về giá trong tài liệu được tạo thành claim chờ xác minh và đối chiếu mâu thuẫn"><Select id="up-product" value={product} onChange={(e) => setProduct(e.target.value)}><option value="">Dùng chung</option>{data.products.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.sku})</option>)}</Select></Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Hiệu lực từ" required htmlFor="up-from" error={act.error?.fieldErrors?.effective_from}><Input id="up-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label="Hết hiệu lực" htmlFor="up-until" error={act.error?.fieldErrors?.expires_at}><Input id="up-until" type="date" value={until} onChange={(e) => setUntil(e.target.value)} /></Field>
        </div>
        <Field label="URL nguồn" htmlFor="up-url" hint="Chỉ lưu làm tham chiếu; địa chỉ nội bộ, localhost, metadata bị chặn" error={act.error?.fieldErrors?.source_url}><Input id="up-url" type="url" placeholder="https://" value={url} onChange={(e) => setUrl(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

function VerifyModal({ claim, onClose, onDone }: { claim: ClaimItem | null; onClose: () => void; onDone: (docReviewed: boolean) => void }) {
  const today = useToday();
  const [from, setFrom] = React.useState("");
  const [until, setUntil] = React.useState("");
  const [note, setNote] = React.useState("");
  React.useEffect(() => { if (claim) { setFrom(claim.valid_from ?? today); setUntil(claim.valid_until ?? ""); setNote(""); } }, [claim, today]);
  const act = useAction(async (key: string) => (await api.post<{ document_reviewed: boolean }>(`/knowledge/claims/${claim!.id}/verify`, { version: claim!.version, valid_from: from, valid_until: until || null, note: note.trim() || undefined }, key)).data);
  const why = !from ? "Claim cần ngày bắt đầu hiệu lực" : until && until < from ? "Ngày kết thúc phải sau ngày bắt đầu" : until && until < today ? "Khoảng hiệu lực đã qua" : null;
  return (
    <Modal open={Boolean(claim)} onClose={onClose} size="sm" title="Xác minh claim" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={why} onClick={async () => { const r = await act.run(); if (r) onDone(r.document_reviewed); }}>Xác minh</Button></>}>
      {claim ? (
        <div className="space-y-4">
          <div className="rounded-lg bg-subtle p-3 text-sm">
            <p className="font-semibold text-navy">{claim.subject}</p>
            <p>{claim.value}</p>
            <p className="mt-1 text-xs text-muted">{claim.document_title} · {claim.source_span}</p>
          </div>
          {act.error ? <Notice tone="danger">{errMsg(act.error)}</Notice> : null}
          <div className="grid grid-cols-2 gap-3">
            <Field label="Hiệu lực từ" required htmlFor="vf-from" error={act.error?.fieldErrors?.valid_from}><Input id="vf-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
            <Field label="Đến ngày" htmlFor="vf-until" error={act.error?.fieldErrors?.valid_until}><Input id="vf-until" type="date" value={until} onChange={(e) => setUntil(e.target.value)} /></Field>
          </div>
          <Field label="Ghi chú xác minh" htmlFor="vf-note"><Textarea id="vf-note" rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        </div>
      ) : null}
    </Modal>
  );
}

function RevokeModal({ target, docs, onClose, onDone }: { target: null | "pick" | { id: string; title: string; version: number }; docs: DocRow[]; onClose: () => void; onDone: (claimsExpired: number) => void }) {
  const [docId, setDocId] = React.useState("");
  const [reason, setReason] = React.useState("");
  React.useEffect(() => { if (target) { setDocId(target === "pick" ? "" : target.id); setReason(""); } }, [target]);
  const chosen = target && target !== "pick" ? target : docs.find((x) => x.id === docId) ?? null;
  const act = useAction(async (key: string) => (await api.post<{ claims_expired: number }>(`/knowledge/documents/${chosen!.id}/revoke`, { version: chosen!.version, reason: reason.trim() }, key)).data);
  const why = !chosen ? "Chọn tài liệu cần thu hồi" : reason.trim().length < 5 ? "Nhập lý do ít nhất 5 ký tự" : null;
  return (
    <Modal open={Boolean(target)} onClose={onClose} size="sm" title="Thu hồi nguồn" footer={<><Button onClick={onClose}>Huỷ</Button><span className="w-4" /><Button variant="danger" loading={act.pending} disabledReason={why} onClick={async () => { const r = await act.run(); if (r) onDone(r.claims_expired); }}>Thu hồi nguồn</Button></>}>
      <div className="space-y-4">
        <Notice tone="warning">Claim đang dùng được của nguồn sẽ hết hiệu lực từ hôm nay và không còn được dùng tạo nội dung mới. Lịch sử và file gốc vẫn được giữ để giải thích quảng cáo đã phát hành.</Notice>
        {act.error ? <Notice tone="danger">{errMsg(act.error)}</Notice> : null}
        {target === "pick" ? (
          <Field label="Tài liệu" required htmlFor="rv-doc"><Select id="rv-doc" value={docId} onChange={(e) => setDocId(e.target.value)}><option value="">Chọn tài liệu</option>{docs.map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}</Select></Field>
        ) : chosen ? <p className="text-sm">Tài liệu: <b>{chosen.title}</b></p> : null}
        <Field label="Lý do" required htmlFor="rv-reason"><Textarea id="rv-reason" rows={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}
