"use client";
/**
 * S31 SEO địa phương và chi nhánh (/local) · nhóm G5. Ảnh tham chiếu docs/spec/ui/SEO_31.jpg.
 * NAP theo nguồn chuẩn, lưới thứ hạng là mẫu đo theo toạ độ + thời điểm, phản hồi review là nháp có người duyệt.
 * Gửi phản hồi qua API chưa hỗ trợ: nút khoá kèm lý do, chỉ "Đánh dấu đã gửi thủ công". Không tạo review giả.
 */
import * as React from "react";
import { BadgeCheck, CheckCheck, MapPin, MessageSquareReply, Phone, Radar, Send, Sparkles, Star, Store } from "lucide-react";
import { Button, Card, EmptyState, Field, Input, KeyValue, Modal, Notice, Select, StatusBadge, Textarea, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { ModuleOffState, SiteSelect, Stat, isModuleOff, shortUrl, useSiteSelection, type ModuleOff } from "@/components/g5-common";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { dateTime } from "@/lib/format";
import { useSession } from "@/lib/session";

interface Mismatch { field: string; truth_source: string; truth_value: string; other_source: string; other_value: string; observed_at: string }
interface Branch {
  id: string; name: string; address: string; phone: string; hours: string; category: string; service_area: string | null; lat: number | null; lng: number | null; location_page_url: string | null;
  source_of_truth: string; verified: boolean; profile_capability: string; nap_consistency: string; nap_mismatches: Mismatch[]; rating: number | null; review_count: number | null; updated_at: string | null; version: number;
  observations: { id: string; source: string; source_label: string; name: string | null; address: string | null; phone: string | null; hours: string | null; evidence_url: string | null; observed_at: string }[];
  snapshot_queries: { query: string; captured_at: string | null; points: number }[];
}
interface Draft { id: string; branch_id: string; branch_name: string | null; review_excerpt: string; rating: number; draft: string; status: string; created_by: string | null; approved_by: string | null; version: number; review_source: string | null; review_date: string | null; approved_at: string | null; sent_by: string | null; sent_at: string | null; sent_note: string | null }
interface Cap { capability: string; status: string; note: string | null; checked_at: string | null; connection: string | null }
interface LocalData {
  module_enabled: true;
  site: { id: string; domain: string };
  summary: { branches: number; verified: number; nap_consistent: number; nap_mismatch: number; review_count: number | null; review_count_note: string; drafts_pending: number; approved_not_sent: number };
  field_stats: { field: string; label: string; consistent: number; total: number }[];
  branches: Branch[]; review_drafts: Draft[];
  proposals: { id: string; branch_id: string; field: string; field_label: string; current_value: string | null; proposed_value: string; source_ref: string; reason: string; target: string; status: string; created_by: string | null; created_at: string | null }[];
  capabilities: { review_reply_send: Cap; profile_update: Cap };
  profile_connection: { id: string; label: string; status: string; data_through: string | null; limitations: string[] } | null;
  rules: string[];
}
interface Grid { branch: { id: string; name: string }; queries: string[]; query: string | null; top_n: number; points: { id: string; grid_point: string; lat: number; lng: number; position: number | null; status: string; provider: string; captured_at: string | null }[]; stats: { points: number; found: number; outside_top_n: number; errors: number; best: number | null; worst: number | null; avg_found: number | null; avg_note: string } | null; captured_at?: string | null; provider?: string | null; note: string }

const DRAFT_LABEL: Record<string, { t: string; tone: "neutral" | "info" | "success" | "warning" }> = { draft: { t: "Bản nháp (chưa gửi)", tone: "neutral" }, approved: { t: "Đã duyệt, chưa gửi", tone: "info" }, sent_manually: { t: "Đã gửi thủ công", tone: "success" }, discarded: { t: "Đã bỏ", tone: "warning" } };

function Stars({ n }: { n: number }) {
  return <span className="inline-flex" aria-label={`${n} trên 5 sao`}>{[1, 2, 3, 4, 5].map((i) => <Star key={i} className={`h-4 w-4 ${i <= n ? "fill-warning text-warning" : "text-border-strong"}`} aria-hidden />)}</span>;
}

/** Sơ đồ vị trí theo toạ độ (không phải bản đồ nền): chỉ để thấy phân bố chi nhánh. */
function BranchMap({ branches, selected, onSelect }: { branches: Branch[]; selected: string; onSelect: (id: string) => void }) {
  const pts = branches.filter((b) => b.lat !== null && b.lng !== null);
  if (!pts.length) return <EmptyState title="Chưa có toạ độ chi nhánh" />;
  const W = 220;
  const H = 300;
  const y = (lat: number) => 20 + ((23.5 - lat) / (23.5 - 8.4)) * (H - 40);
  const x = (lng: number) => 20 + ((lng - 102) / (110 - 102)) * (W - 40);
  return (
    <figure>
    <svg viewBox={`0 0 ${W} ${H}`} className="mx-auto h-[240px] w-auto" role="img" aria-label={`Vị trí ${pts.length} chi nhánh theo toạ độ: ${pts.map((b) => `${b.name} (${b.lat}, ${b.lng})`).join("; ")}`}>
      <rect x={4} y={4} width={W - 8} height={H - 8} rx={10} fill="var(--color-subtle)" />
      {pts.map((b) => (
        <g key={b.id} onClick={() => onSelect(b.id)} className="cursor-pointer">
          <circle cx={x(b.lng!)} cy={y(b.lat!)} r={selected === b.id ? 9 : 7} fill={b.nap_consistency === "mismatch" ? "var(--color-warning)" : "var(--color-primary)"} stroke="white" strokeWidth={2} />
          <title>{b.name}</title>
        </g>
      ))}
    </svg>
    <figcaption className="mt-1 text-center text-[11px] text-muted">Sơ đồ theo toạ độ, không phải bản đồ nền</figcaption>
    </figure>
  );
}

function cellTone(p: Grid["points"][number]) {
  if (p.status === "error") return "bg-danger-soft text-danger";
  if (p.status === "outside_top_n" || p.position === null) return "bg-subtle text-muted";
  if (p.position <= 3) return "bg-success text-white";
  if (p.position <= 7) return "bg-success-soft text-success";
  return "bg-primary-soft text-primary";
}

export default function LocalPage() {
  const { can } = useSession();
  const toast = useToast();
  const site = useSiteSelection();
  const [f, setF] = useUrlState({ branch: "", query: "", draft: "" });
  const state = useApi<LocalData | ModuleOff>(`/branches${qs({ site_id: site.siteId || null })}`);
  const data = state.data && !isModuleOff(state.data) ? state.data : null;
  const branch = data ? data.branches.find((b) => b.id === f.branch) ?? data.branches[0] : null;
  const grid = useApi<Grid>(branch ? `/local-snapshots${qs({ branch_id: branch.id, query: f.query || null })}` : null);
  const [drafts, setDrafts] = React.useState<Record<string, string>>({});
  const [proposalOpen, setProposalOpen] = React.useState(false);
  const [pf, setPf] = React.useState({ field: "phone", proposed_value: "", source_ref: "", reason: "", target: "local_profile" });
  const [markSent, setMarkSent] = React.useState<Draft | null>(null);
  const [sentNote, setSentNote] = React.useState("");
  const napAct = useAction(async (key: string, siteId: string) => api.post<{ results: { branch_id: string; name: string; state: string }[] }>("/nap-checks", { site_id: siteId }, key));
  const propAct = useAction(async (key: string, body: Record<string, unknown>) => api.post<{ id: string; note: string }>("/local-proposals", body, key));
  const draftAct = useAction(async (key: string, id: string, body: Record<string, unknown>) => api.post<{ status: string }>(`/review-replies/${id}/draft`, body, key));
  const approveAct = useAction(async (key: string, id: string, version: number) => api.post<{ status: string }>(`/review-replies/${id}/approve`, { expected_version: version }, key));
  const sentAct = useAction(async (key: string, id: string, version: number, note: string) => api.post<{ status: string }>(`/review-replies/${id}/mark-sent`, { expected_version: version, note }, key));
  const canManage = can("specialty.manage");
  const denied = canManage ? null : "Cần quyền quản lý SEO chuyên ngành";

  return (
    <div className="space-y-5">
      <PageHeader
        title="SEO địa phương và chi nhánh"
        subtitle="Quản lý thông tin chi nhánh và theo dõi hiện diện địa phương."
        actions={
          <>
            <SiteSelect value={site.siteId} onChange={site.setSiteId} sites={site.sites} />
            {data ? (
              <>
                <Button icon={<CheckCheck className="h-4 w-4" />} loading={napAct.pending} disabledReason={denied}
                  onClick={async () => { const r = await napAct.run(data.site.id); if (r) { const bad = r.data.results.filter((x) => x.state === "mismatch"); toast.push({ tone: bad.length ? "warning" : "success", title: bad.length ? `${bad.length} chi nhánh lệch NAP` : "NAP nhất quán", detail: bad.map((x) => x.name).join("; ") || undefined }); state.reload(); } }}>Đối chiếu NAP</Button>
                <Button variant="primary" icon={<Sparkles className="h-4 w-4" />} disabledReason={denied ?? (branch ? null : "Chưa có chi nhánh")} onClick={() => { const m = branch?.nap_mismatches[0]; setPf({ field: m?.field ?? "phone", proposed_value: m?.truth_value ?? "", source_ref: "", reason: m ? `Lệch với ${m.other_source}` : "", target: "local_profile" }); setProposalOpen(true); }}>Đề xuất cập nhật</Button>
              </>
            ) : null}
          </>
        }
      />
      <MetaBar meta={state.meta} onRefresh={state.reload} />
      <ApiState state={state}>
        {(raw) => {
          if (isModuleOff(raw)) return <ModuleOffState data={raw} />;
          const d = raw;
          const sendCap = d.capabilities.review_reply_send;
          const sendReason = sendCap.status === "supported" ? null : `Gửi phản hồi qua API chưa hỗ trợ (${sendCap.status === "unsupported" ? "không hỗ trợ" : sendCap.status}). ${sendCap.note ?? ""} Gửi trên hồ sơ rồi đánh dấu đã gửi thủ công.`;
          if (!d.branches.length) return <EmptyState title="Chưa có chi nhánh" description="Khai báo chi nhánh thật với nguồn chuẩn (trang location đã duyệt). Hệ thống không tạo chi nhánh hoặc địa chỉ thay bạn." />;
          return (
            <>
              <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
                <Stat label="Chi nhánh đang quản lý" value={d.summary.branches} hint={`${d.summary.verified} đã xác minh hồ sơ`} icon={<Store className="h-5 w-5" />} />
                <Stat label="Nhất quán NAP" value={`${d.summary.nap_consistent}/${d.summary.branches}`} tone={d.summary.nap_mismatch ? "warn" : "good"} hint={d.summary.nap_mismatch ? `${d.summary.nap_mismatch} chi nhánh lệch` : "Không lệch"} icon={<BadgeCheck className="h-5 w-5" />} />
                <Stat label="Phản hồi review chờ xử lý" value={d.summary.drafts_pending + d.summary.approved_not_sent} hint={`${d.summary.drafts_pending} nháp · ${d.summary.approved_not_sent} đã duyệt chưa gửi`} icon={<MessageSquareReply className="h-5 w-5" />} />
                <Stat label="Tổng đánh giá (tham khảo)" value={d.summary.review_count ?? "N/A"} hint={d.summary.review_count_note} icon={<Star className="h-5 w-5" />} />
              </div>
              <div className="grid grid-cols-1 gap-5 xl:grid-cols-5">
                <Card title="Chi nhánh" subtitle="Nguồn chuẩn, xác minh và capability hồ sơ" className="xl:col-span-2">
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-[160px_minmax(0,1fr)]">
                    <BranchMap branches={d.branches} selected={branch?.id ?? ""} onSelect={(id) => setF({ branch: id, query: null })} />
                    <ul className="space-y-2" aria-label="Danh sách chi nhánh">
                      {d.branches.map((b) => (
                        <li key={b.id}>
                          <button type="button" onClick={() => setF({ branch: b.id, query: null })} className={`w-full rounded-md border p-2.5 text-left text-sm ${branch?.id === b.id ? "border-primary bg-primary-soft/50" : "border-border hover:border-primary/50"}`}>
                            <span className="flex items-start gap-1.5 font-semibold text-navy"><MapPin className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden />{b.name}</span>
                            <span className="mt-1 flex flex-wrap gap-1">
                              <StatusBadge tone={b.verified ? "success" : "warning"} icon={false}>{b.verified ? "Đã xác minh" : "Chưa xác minh"}</StatusBadge>
                              <StatusBadge tone={b.nap_consistency === "consistent" ? "success" : b.nap_consistency === "mismatch" ? "warning" : "neutral"} icon={false}>{b.nap_consistency === "consistent" ? "NAP khớp" : b.nap_consistency === "mismatch" ? "NAP lệch" : "NAP chưa rõ"}</StatusBadge>
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                  {branch ? (
                    <div className="mt-4">
                      <KeyValue items={[
                        { label: "Địa chỉ", value: branch.address },
                        { label: "Điện thoại", value: branch.phone },
                        { label: "Giờ mở cửa", value: branch.hours },
                        { label: "Danh mục", value: branch.category },
                        { label: "Khu vực phục vụ", value: branch.service_area ?? "Chưa khai báo" },
                        { label: "Toạ độ", value: branch.lat !== null ? `${branch.lat}, ${branch.lng}` : "N/A" },
                        { label: "Trang location", value: branch.location_page_url ? <a href={branch.location_page_url} target="_blank" rel="noreferrer" className="text-primary hover:underline">{shortUrl(branch.location_page_url)}</a> : "Chưa có" },
                        { label: "Nguồn chuẩn", value: branch.source_of_truth },
                        { label: "Capability hồ sơ", value: branch.profile_capability === "supported" ? "Đọc được" : branch.profile_capability === "unknown" ? "Chưa xác minh" : branch.profile_capability },
                        { label: "Đánh giá (tham khảo)", value: branch.rating !== null ? `${String(branch.rating).replace(".", ",")} · ${branch.review_count} lượt` : "N/A" }
                      ]} />
                    </div>
                  ) : null}
                </Card>
                <div className="space-y-5 xl:col-span-3">
                  <Card title="Nhất quán NAP toàn hệ thống" subtitle="So nguồn chuẩn với trang location và hồ sơ địa phương">
                    <table className="w-full text-sm">
                      <caption className="sr-only">Nhất quán NAP theo trường</caption>
                      <thead className="bg-table-head text-left text-navy"><tr><th className="px-3 py-2">Trường NAP</th><th className="px-3 py-2 text-right">Chi nhánh nhất quán</th><th className="px-3 py-2 text-right">Tỷ lệ</th></tr></thead>
                      <tbody>
                        {d.field_stats.map((s) => (
                          <tr key={s.field} className="border-t border-border">
                            <td className="px-3 py-2">{s.label}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{s.consistent} / {s.total}</td>
                            <td className="px-3 py-2 text-right"><StatusBadge tone={s.consistent === s.total ? "success" : "warning"} icon={false}>{s.total ? `${Math.round((s.consistent / s.total) * 1000) / 10}%`.replace(".", ",") : "N/A"}</StatusBadge></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {d.branches.flatMap((b) => b.nap_mismatches.map((m, i) => (
                      <Notice key={`${b.id}-${i}`} tone="warning" className="mt-3" title={`${b.name}: lệch ${m.field === "phone" ? "số điện thoại" : m.field}`}>
                        <span className="inline-flex items-center gap-1"><Phone className="h-3.5 w-3.5" aria-hidden />Nguồn chuẩn ({m.truth_source}): <b>{m.truth_value}</b></span><br />
                        Nguồn khác ({m.other_source}): <b>{m.other_value}</b> · quan sát {dateTime(m.observed_at)}
                      </Notice>
                    )))}
                    {d.proposals.length ? (
                      <div className="mt-3">
                        <p className="text-sm font-semibold text-navy">Đề xuất cập nhật (không tự gửi)</p>
                        <ul className="mt-1 space-y-1 text-sm">{d.proposals.map((p) => <li key={p.id} className="rounded border border-border px-2 py-1.5">{p.field_label}: {p.current_value ?? "trống"} → <b>{p.proposed_value}</b> · {p.target === "local_profile" ? "hồ sơ địa phương" : "trang location"} · <StatusBadge tone="info" icon={false}>{p.status === "proposed" ? "Đề xuất" : p.status}</StatusBadge><span className="block text-xs text-muted">Nguồn: {p.source_ref} · {p.created_by ?? ""}</span></li>)}</ul>
                      </div>
                    ) : null}
                  </Card>
                  <Card id="reviews" title="Quản lý review (soạn phản hồi)" subtitle="Phản hồi trung thực; người có quyền duyệt và tự gửi" actions={<StatusBadge tone="info">Bản nháp, hệ thống không tự gửi</StatusBadge>}>
                    {d.review_drafts.length ? (
                      <ul className="space-y-4">
                        {d.review_drafts.map((r) => {
                          const text = drafts[r.id] ?? r.draft;
                          const dirty = text !== r.draft;
                          return (
                            <li key={r.id} className="grid grid-cols-1 gap-3 rounded-md border border-border p-3 md:grid-cols-2">
                              <div className="text-sm">
                                <p className="font-semibold text-navy">Khách hàng ẩn danh</p>
                                <p className="text-xs text-muted">{r.review_date?.split("-").reverse().join("/") ?? ""} · {r.branch_name}</p>
                                <Stars n={r.rating} />
                                <p className="mt-1">{r.review_excerpt}</p>
                                <p className="mt-1 text-xs text-muted">Nguồn: {r.review_source ?? "chưa rõ"}</p>
                                <div className="mt-2"><StatusBadge tone={DRAFT_LABEL[r.status]?.tone ?? "neutral"}>{DRAFT_LABEL[r.status]?.t ?? r.status}</StatusBadge></div>
                                {r.status === "sent_manually" ? <p className="mt-1 text-xs text-muted">Gửi bởi {r.sent_by} · {r.sent_at ? dateTime(r.sent_at) : ""} · {r.sent_note}</p> : r.approved_by ? <p className="mt-1 text-xs text-muted">Duyệt bởi {r.approved_by}</p> : null}
                              </div>
                              <div className="space-y-2">
                                <Field label="Phản hồi (bản nháp)" htmlFor={`rr-${r.id}`}>
                                  <Textarea id={`rr-${r.id}`} rows={4} value={text} disabled={r.status === "sent_manually" || !canManage} onChange={(e) => setDrafts({ ...drafts, [r.id]: e.target.value })} />
                                </Field>
                                <div className="flex flex-wrap gap-2">
                                  <Button size="sm" loading={draftAct.pending} disabledReason={denied ?? (r.status === "sent_manually" ? "Đã gửi, không sửa" : !dirty ? "Chưa có thay đổi" : text.trim().length < 20 ? "Tối thiểu 20 ký tự" : null)}
                                    onClick={async () => { const x = await draftAct.run(r.id, { draft: text.trim(), expected_version: r.version }); if (x) { toast.push({ tone: "success", title: "Đã lưu nháp", detail: r.status === "approved" ? "Bản duyệt trước mất hiệu lực, cần duyệt lại" : undefined }); setDrafts((s) => { const n = { ...s }; delete n[r.id]; return n; }); state.reload(); } }}>Lưu nháp</Button>
                                  <Button size="sm" variant="primary" loading={approveAct.pending} disabledReason={denied ?? (r.status !== "draft" ? "Chỉ duyệt bản nháp" : dirty ? "Lưu nháp trước khi duyệt" : null)}
                                    onClick={async () => { const x = await approveAct.run(r.id, r.version); if (x) { toast.push({ tone: "success", title: "Đã duyệt nội dung phản hồi (chưa gửi)" }); state.reload(); } }}>Duyệt</Button>
                                  <Button size="sm" icon={<Send className="h-4 w-4" />} disabledReason={sendReason}>Gửi qua API</Button>
                                  <Button size="sm" disabledReason={denied ?? (r.status !== "approved" ? "Chỉ đánh dấu cho bản đã duyệt" : null)} onClick={() => { setMarkSent(r); setSentNote(""); }}>Đánh dấu đã gửi thủ công</Button>
                                </div>
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    ) : <EmptyState title="Chưa có review cần phản hồi" description="Review đọc từ hồ sơ được phép truy cập; hệ thống không tạo review." />}
                  </Card>
                </div>
              </div>
              <div className="grid grid-cols-1 gap-5 xl:grid-cols-5">
                <Card title="Hiện diện địa phương (mẫu đo theo toạ độ)" subtitle={branch ? branch.name : ""} className="xl:col-span-3"
                  actions={grid.data?.queries.length ? (
                    <Select aria-label="Truy vấn" value={grid.data.query ?? ""} onChange={(e) => setF({ query: e.target.value })}>{grid.data.queries.map((q) => <option key={q} value={q}>{q}</option>)}</Select>
                  ) : null}>
                  <ApiState state={grid} skeletonRows={4}>
                    {(g) => g.points.length && g.stats ? (
                      <div className="grid grid-cols-1 gap-4 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
                        <div>
                          <div className="grid grid-cols-3 gap-1.5" role="grid" aria-label={`Lưới 3x3 truy vấn "${g.query}"`}>
                            {[...g.points].sort((a, b) => a.grid_point.localeCompare(b.grid_point)).map((p) => (
                              <div key={p.id} role="gridcell" className={`flex h-16 flex-col items-center justify-center rounded-md text-center ${cellTone(p)}`} title={`${p.grid_point} (${p.lat}, ${p.lng})`}>
                                <span className="text-lg font-bold tabular-nums">{p.status === "found" ? `#${p.position}` : p.status === "error" ? "Lỗi" : `>${g.top_n}`}</span>
                                <span className="text-[10px] opacity-80">{p.grid_point}</span>
                              </div>
                            ))}
                          </div>
                          <p className="mt-2 text-xs text-muted">{g.note}. Nguồn {g.provider} · {g.captured_at ? dateTime(g.captured_at) : ""}.</p>
                        </div>
                        <KeyValue items={[
                          { label: "Truy vấn", value: g.query },
                          { label: "Điểm tìm thấy", value: `${g.stats.found}/${g.stats.points}` },
                          { label: `Ngoài top ${g.top_n}`, value: g.stats.outside_top_n },
                          { label: "Điểm lỗi", value: g.stats.errors },
                          { label: "Cao nhất / thấp nhất", value: g.stats.best === null ? "N/A" : `#${g.stats.best} / #${g.stats.worst}` },
                          { label: "TB điểm tìm thấy", value: g.stats.avg_found === null ? "N/A" : `#${String(g.stats.avg_found).replace(".", ",")}` }
                        ]} />
                      </div>
                    ) : <EmptyState title="Chưa có mẫu đo lưới cho chi nhánh này" description="Mẫu đo cần toạ độ và thời điểm; chưa có provider lưới cho chi nhánh này." />}
                  </ApiState>
                </Card>
                <Card title="Hành động nhanh" className="xl:col-span-2">
                  <div className="grid grid-cols-2 gap-2">
                    <Button icon={<CheckCheck className="h-4 w-4" />} disabledReason={denied} loading={napAct.pending} onClick={async () => { const r = await napAct.run(d.site.id); if (r) { toast.push({ tone: "success", title: "Đã đối chiếu NAP" }); state.reload(); } }}>Đối chiếu NAP</Button>
                    <Button icon={<Sparkles className="h-4 w-4" />} disabledReason={denied} onClick={() => setProposalOpen(true)}>Đề xuất cập nhật</Button>
                    <Button icon={<MessageSquareReply className="h-4 w-4" />} onClick={() => document.getElementById("reviews")?.scrollIntoView({ behavior: "smooth" })}>Xem review</Button>
                    <Button icon={<Radar className="h-4 w-4" />} disabledReason="Lên lịch đo lưới định kỳ cần provider lưới bản đồ có license; chưa cấu hình">Theo dõi</Button>
                  </div>
                  <Notice tone="warning" className="mt-4" title="Lưu ý quan trọng">Không tạo đánh giá giả; quyền API và phạm vi hồ sơ phải được kiểm tra. {d.profile_connection ? `Kết nối: ${d.profile_connection.label} (${d.profile_connection.status === "connected" ? "đã kết nối" : d.profile_connection.status}). ${d.profile_connection.limitations.join(" ")}` : "Chưa kết nối hồ sơ địa phương."}</Notice>
                  <ul className="mt-3 list-disc space-y-0.5 pl-5 text-xs text-muted">{d.rules.map((r) => <li key={r}>{r}</li>)}</ul>
                </Card>
              </div>

              <Modal open={proposalOpen && Boolean(branch)} onClose={() => setProposalOpen(false)} size="md" title={branch ? `Đề xuất cập nhật: ${branch.name}` : ""}
                footer={<><Button onClick={() => setProposalOpen(false)}>Huỷ</Button><span className="w-3" /><Button variant="primary" loading={propAct.pending}
                  disabledReason={pf.proposed_value.trim().length < 2 ? "Nhập giá trị đề xuất" : pf.source_ref.trim().length < 5 ? "Ghi nguồn được duyệt (bắt buộc, nhất là giờ mở cửa)" : pf.reason.trim().length < 5 ? "Ghi lý do" : null}
                  onClick={async () => { if (!branch) return; const r = await propAct.run({ branch_id: branch.id, field: pf.field, proposed_value: pf.proposed_value.trim(), source_ref: pf.source_ref.trim(), reason: pf.reason.trim(), target: pf.target, expected_version: branch.version }); if (r) { toast.push({ tone: "success", title: "Đã lưu đề xuất", detail: r.data.note }); setProposalOpen(false); state.reload(); } }}>Lưu đề xuất</Button></>}>
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    <Field label="Trường" htmlFor="lp-field"><Select id="lp-field" value={pf.field} onChange={(e) => setPf({ ...pf, field: e.target.value })}><option value="name">Tên</option><option value="address">Địa chỉ</option><option value="phone">Điện thoại</option><option value="hours">Giờ mở cửa</option><option value="service_area">Khu vực phục vụ</option><option value="category">Danh mục</option></Select></Field>
                    <Field label="Áp dụng cho" htmlFor="lp-target"><Select id="lp-target" value={pf.target} onChange={(e) => setPf({ ...pf, target: e.target.value })}><option value="local_profile">Hồ sơ địa phương</option><option value="website_location_page">Trang location</option></Select></Field>
                  </div>
                  <Field label="Giá trị đề xuất" htmlFor="lp-val" required><Input id="lp-val" value={pf.proposed_value} onChange={(e) => setPf({ ...pf, proposed_value: e.target.value })} /></Field>
                  <Field label="Nguồn được duyệt" htmlFor="lp-src" required hint="Ví dụ: trang location đã duyệt, xác nhận của quản lý chi nhánh"><Input id="lp-src" value={pf.source_ref} onChange={(e) => setPf({ ...pf, source_ref: e.target.value })} /></Field>
                  <Field label="Lý do" htmlFor="lp-reason" required><Textarea id="lp-reason" rows={2} value={pf.reason} onChange={(e) => setPf({ ...pf, reason: e.target.value })} /></Field>
                  <Notice tone="info">Đề xuất chỉ được lưu. {d.capabilities.profile_update.status === "supported" ? "" : "API cập nhật hồ sơ chưa xác minh nên hệ thống không tự gửi; "}người có quyền cập nhật hồ sơ hoặc trang location qua changeset có duyệt.</Notice>
                </div>
              </Modal>

              <Modal open={Boolean(markSent)} onClose={() => setMarkSent(null)} size="sm" title="Đánh dấu đã gửi thủ công"
                footer={<><Button onClick={() => setMarkSent(null)}>Huỷ</Button><span className="w-3" /><Button variant="primary" loading={sentAct.pending} disabledReason={sentNote.trim().length < 5 ? "Ghi nơi và cách đã gửi" : null}
                  onClick={async () => { if (!markSent) return; const r = await sentAct.run(markSent.id, markSent.version, sentNote.trim()); if (r) { toast.push({ tone: "success", title: "Đã đánh dấu đã gửi thủ công" }); setMarkSent(null); state.reload(); } }}>Xác nhận</Button></>}>
                <p className="text-sm">Xác nhận bạn đã tự gửi phản hồi này trên hồ sơ doanh nghiệp. Hệ thống chỉ ghi nhận, không gửi.</p>
                <Field label="Ghi chú" htmlFor="ms-note" className="mt-3"><Input id="ms-note" value={sentNote} onChange={(e) => setSentNote(e.target.value)} placeholder="Ví dụ: gửi trên giao diện hồ sơ lúc 10:15" /></Field>
              </Modal>
            </>
          );
        }}
      </ApiState>
    </div>
  );
}
