"use client";
/**
 * S32 Backlink và quan hệ nội dung (/authority) · nhóm G5. Ảnh tham chiếu docs/spec/ui/SEO_32.jpg.
 * Backlink có provider + license + first/last seen; link mất chỉ kết luận sau recrawl; điểm authority gắn tên
 * nhà cung cấp (không phải chỉ số Google). PR có bằng chứng và bản nháp; không tự gửi email, mua link, disavow.
 */
import * as React from "react";
import { Ban, CheckCircle2, ExternalLink, Handshake, Link2, Mail, RefreshCw, Save, ShieldCheck, Upload } from "lucide-react";
import { Button, Card, DataTable, EmptyState, Field, Input, KeyValue, LineChart, Modal, Notice, Select, StatusBadge, Tabs, Textarea, useToast, type Column } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { SiteSelect, Stat, shortUrl, useSiteSelection } from "@/components/g5-common";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { number, shortDate } from "@/lib/format";
import { useSession } from "@/lib/session";

interface Backlink { id: string; source_url: string; source_domain: string; target_url: string; anchor: string | null; rel: string; provider: string; provider_authority: number | null; authority_label: string; license: string; first_seen: string | null; last_seen: string | null; state: string; state_label: string; counts_as_lost: boolean; recrawl_status: string | null; recrawled_at: string | null; previous_state: string | null; version: number; next_action: string | null }
interface Pr { id: string; title: string; target_publication: string; target_domain: string | null; asset_ref: string | null; rationale: string; outreach_draft: string | null; status: string; owner: string | null; created_at: string | null; version: number; contact_rights: string; evidence: { kind: string; ref: string }[]; provider_authority: number | null; authority_provider: string | null; sent_note: string | null }
interface AuthData {
  site: { id: string; domain: string };
  providers: { name: string; license: string | null }[];
  summary: { total: number; active: number; referring_domains: number; new: number; lost_verified: number; lost_unverified: number; recovered: number; follow: number; last_seen: string | null };
  trend: { date: string; referring_domains: number }[]; trend_note: string;
  items: Backlink[]; pr_opportunities: Pr[];
  disabled_actions: { send_email: string; buy_links: string; disavow: string; import: string };
}

const STATE_TONE: Record<string, "success" | "info" | "warning" | "danger" | "neutral"> = { live: "success", new: "info", lost_unverified: "warning", lost_verified: "danger", recovered: "success" };
const PR_STATUS: Record<string, string> = { idea: "Ý tưởng", draft: "Bản nháp", approved: "Đã duyệt", sent_manually: "Đã gửi thủ công", won: "Thành công", lost: "Không thành" };
const RIGHTS: Record<string, string> = { public_editorial_contact: "Liên hệ biên tập công khai", existing_relationship: "Đã có quan hệ", no_permission: "Không được phép liên hệ", unknown: "Chưa xác minh quyền liên hệ" };
const MAX_DRAFT = 2000;

export default function AuthorityPage() {
  const { can } = useSession();
  const toast = useToast();
  const site = useSiteSelection();
  const [f, setF] = useUrlState({ tab: "new", pr: "" });
  const state = useApi<AuthData>(`/backlinks${qs({ site_id: site.siteId || null })}`);
  const [draft, setDraft] = React.useState<Record<string, string>>({});
  const [createOpen, setCreateOpen] = React.useState(false);
  const [cf, setCf] = React.useState({ title: "", target_publication: "", target_domain: "", asset_ref: "", rationale: "", outreach_draft: "", contact_rights: "unknown" });
  const [sentFor, setSentFor] = React.useState<Pr | null>(null);
  const [sentNote, setSentNote] = React.useState("");
  const recrawl = useAction(async (key: string, b: Backlink) => api.post<{ state: string; state_label: string; recrawl_status: string }>(`/backlinks/${b.id}/recrawl`, { expected_version: b.version }, key));
  const checkAll = useAction(async (key: string, siteId: string) => api.post<{ checked: number; results: { to: string }[] }>("/backlink-checks", { site_id: siteId }, key));
  const saveDraft = useAction(async (key: string, p: Pr, text: string) => api.patch<{ status: string }>(`/pr-opportunities/${p.id}`, { outreach_draft: text, expected_version: p.version }, key));
  const create = useAction(async (key: string, body: Record<string, unknown>) => api.post<{ id: string }>("/pr-opportunities", body, key));
  const markSent = useAction(async (key: string, p: Pr, note: string) => api.post<{ status: string }>(`/pr-opportunities/${p.id}/mark-sent`, { expected_version: p.version, note }, key));
  const canManage = can("specialty.manage");
  const denied = canManage ? null : "Cần quyền quản lý SEO chuyên ngành";
  const d0 = state.data;
  const pr = d0 ? d0.pr_opportunities.find((x) => x.id === f.pr) ?? d0.pr_opportunities.find((x) => x.status === "draft") ?? d0.pr_opportunities[0] : null;
  const prText = pr ? draft[pr.id] ?? pr.outreach_draft ?? "" : "";

  const doSave = async () => {
    if (!pr) return;
    const r = await saveDraft.run(pr, prText.trim());
    if (r) { toast.push({ tone: "success", title: "Đã lưu bản nháp (chưa gửi)" }); setDraft((s) => { const n = { ...s }; delete n[pr.id]; return n; }); state.reload(); }
  };
  const saveReason = denied ?? (!pr ? "Chọn một cơ hội hợp tác" : ["sent_manually", "won", "lost"].includes(pr.status) ? "Đề xuất đã gửi hoặc đã đóng" : prText.trim().length < 20 ? "Bản nháp tối thiểu 20 ký tự" : prText === (pr.outreach_draft ?? "") ? "Chưa có thay đổi" : null);

  return (
    <div className="space-y-5">
      <PageHeader
        title="Backlink và quan hệ nội dung"
        subtitle="Theo dõi backlink, nhắc thương hiệu và cơ hội hợp tác nội dung."
        actions={
          <>
            <SiteSelect value={site.siteId} onChange={site.setSiteId} sites={site.sites} />
            <Button icon={<Upload className="h-4 w-4" />} disabledReason={d0?.disabled_actions.import ?? "Nhập dữ liệu chưa hỗ trợ"}>Nhập dữ liệu</Button>
            <Button icon={<ShieldCheck className="h-4 w-4" />} loading={checkAll.pending} disabledReason={denied ?? (!d0 ? "Đang tải" : !d0.summary.lost_unverified ? "Không có link chờ xác minh" : null)}
              onClick={async () => { if (!d0) return; const r = await checkAll.run(d0.site.id); if (r) { toast.push({ tone: "success", title: `Đã xác minh ${r.data.checked} link`, detail: `${r.data.results.filter((x) => x.to === "lost_verified").length} mất thật, ${r.data.results.filter((x) => x.to !== "lost_verified").length} vẫn còn` }); state.reload(); } }}>Xác minh link</Button>
            <Button variant="primary" icon={<Handshake className="h-4 w-4" />} disabledReason={denied} onClick={() => { setCf({ title: "", target_publication: "", target_domain: "", asset_ref: "", rationale: "", outreach_draft: "", contact_rights: "unknown" }); setCreateOpen(true); }}>Tạo đề xuất hợp tác</Button>
            <Button icon={<Save className="h-4 w-4" />} loading={saveDraft.pending} disabledReason={saveReason} onClick={doSave}>Lưu draft</Button>
          </>
        }
      />
      <MetaBar meta={state.meta} onRefresh={state.reload} />
      <ApiState state={state}>
        {(d) => {
          const tabRows = d.items.filter((b) => (f.tab === "new" ? b.state === "new" : f.tab === "unverified" ? b.state === "lost_unverified" : f.tab === "lost" ? b.state === "lost_verified" : true));
          const cols: Column<Backlink>[] = [
            { key: "src", header: "URL nguồn", sticky: true, cell: (b) => <a href={b.source_url} target="_blank" rel="noreferrer" className="inline-flex max-w-[240px] items-center gap-1 truncate text-primary hover:underline">{shortUrl(b.source_url)}<ExternalLink className="h-3 w-3 shrink-0" aria-hidden /></a> },
            { key: "target", header: "URL đích (trên website)", cell: (b) => <span className="block max-w-[200px] truncate">{shortUrl(b.target_url)}</span> },
            { key: "auth", header: "Authority (provider)", align: "right", cell: (b) => <span title={b.authority_label}>{b.provider_authority ?? "N/A"}</span> },
            { key: "rel", header: "Loại", cell: (b) => <StatusBadge tone={b.rel === "follow" ? "success" : "neutral"} icon={false}>{b.rel === "follow" ? "Follow" : b.rel}</StatusBadge> },
            { key: "seen", header: "Phát hiện / thấy lần cuối", cell: (b) => <span className="text-xs">{b.first_seen?.split("-").reverse().join("/")} · {b.last_seen?.split("-").reverse().join("/")}</span> },
            { key: "state", header: "Trạng thái", cell: (b) => <span><StatusBadge tone={STATE_TONE[b.state] ?? "neutral"}>{b.state_label}</StatusBadge>{b.recrawl_status ? <span className="mt-0.5 block text-xs text-muted">{b.recrawl_status}</span> : null}</span> },
            { key: "act", header: "", cell: (b) => (b.state === "lost_unverified" || b.state === "lost_verified" ? <Button size="sm" icon={<RefreshCw className="h-3.5 w-3.5" />} loading={recrawl.pending} disabledReason={denied}
                onClick={async () => { const r = await recrawl.run(b); if (r) { toast.push({ tone: r.data.state === "lost_verified" ? "warning" : "success", title: `Recrawl: ${r.data.state_label}`, detail: r.data.recrawl_status }); state.reload(); } }}>Recrawl</Button> : null) }
          ];
          return (
            <>
              <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
                <Stat label="Backlink đang có" value={number(d.summary.active)} hint={`Nguồn: ${d.providers.map((p) => p.name).join(", ") || "chưa có provider"}`} icon={<Link2 className="h-5 w-5" />} />
                <Stat label="Domain giới thiệu" value={number(d.summary.referring_domains)} hint={`${d.summary.follow} link follow`} />
                <Stat label="Chờ xác minh mất" value={d.summary.lost_unverified} tone={d.summary.lost_unverified ? "warn" : "neutral"} hint={`Đã xác nhận mất: ${d.summary.lost_verified}`} />
                <Stat label="Cơ hội hợp tác" value={d.pr_opportunities.length} hint={`${d.pr_opportunities.filter((x) => x.status === "draft").length} bản nháp`} icon={<Handshake className="h-5 w-5" />} />
              </div>
              <div className="grid grid-cols-1 gap-5 xl:grid-cols-5">
                <div className="space-y-5 xl:col-span-3">
                  <Card title="Theo dõi backlink" subtitle={`${d.providers.map((p) => `${p.name} · ${p.license}`).join("; ") || "Chưa có provider"} · thấy lần cuối ${d.summary.last_seen?.split("-").reverse().join("/") ?? "N/A"}`}>
                    {d.trend.length && d.items.length ? (
                      <div className="relative min-w-0 overflow-hidden"><LineChart labels={d.trend.map((x) => shortDate(x.date))} series={[{ key: "rd", label: "Domain giới thiệu", color: "#0176D3", values: d.trend.map((x) => x.referring_domains), area: true }]} yFormat={(v) => number(v)} yLabel="Domain giới thiệu" summary={`Domain giới thiệu theo tuần, từ ${d.trend[0].referring_domains} lên ${d.trend[d.trend.length - 1].referring_domains}`} highlightLast /></div>
                    ) : <EmptyState title="Chưa có dữ liệu backlink" description="Kết nối backlink provider có license để nhập dữ liệu; hệ thống không tự ước đoán." />}
                    <p className="mt-2 text-xs text-muted">{d.trend_note}. Điểm authority là của nhà cung cấp, không phải chỉ số của Google.</p>
                  </Card>
                  <Card title="Biến động liên kết mới / mất" subtitle="Mất link chỉ kết luận sau recrawl trang nguồn">
                    <Tabs className="mb-3" value={(["new", "unverified", "lost", "all"].includes(f.tab) ? f.tab : "new") as "new" | "unverified" | "lost" | "all"} onChange={(v) => setF({ tab: v })}
                      tabs={[{ key: "new", label: `Mới (${d.summary.new})` }, { key: "unverified", label: `Chờ xác minh (${d.summary.lost_unverified})` }, { key: "lost", label: `Đã mất (${d.summary.lost_verified})` }, { key: "all", label: `Tất cả (${d.summary.total})` }]} />
                    <DataTable columns={cols} rows={tabRows} rowKey={(b) => b.id} caption="Backlink" dense
                      empty={<EmptyState title="Không có link trong nhóm này" />}
                      footer={{ total: tabRows.length, source: d.providers.map((p) => p.name).join(", "), asOf: d.summary.last_seen }}
                      mobileCard={(b) => <div className="space-y-1 text-sm"><p className="truncate text-primary">{shortUrl(b.source_url)}</p><p className="truncate text-xs">→ {shortUrl(b.target_url)}</p><StatusBadge tone={STATE_TONE[b.state] ?? "neutral"}>{b.state_label}</StatusBadge>{b.next_action ? <p className="text-xs text-muted">{b.next_action}</p> : null}</div>} />
                  </Card>
                </div>
                <div className="space-y-5 xl:col-span-2">
                  <Card title="Cơ hội Digital PR và hợp tác nội dung" subtitle="Có bằng chứng liên quan; không gửi hàng loạt">
                    {d.pr_opportunities.length ? (
                      <ul className="space-y-2">
                        {d.pr_opportunities.map((x) => (
                          <li key={x.id}>
                            <button type="button" onClick={() => setF({ pr: x.id })} className={`w-full rounded-md border p-3 text-left text-sm ${pr?.id === x.id ? "border-primary bg-primary-soft/40" : "border-border hover:border-primary/50"}`}>
                              <span className="flex items-start justify-between gap-2"><span className="font-semibold text-navy">{x.target_domain ?? x.target_publication}</span>{x.provider_authority !== null ? <StatusBadge tone="info" icon={false} title={`Điểm của ${x.authority_provider}`}>{x.provider_authority}</StatusBadge> : null}</span>
                              <span className="block text-xs text-muted">{x.title}</span>
                              <span className="mt-1 flex flex-wrap gap-1"><StatusBadge tone={x.status === "sent_manually" ? "success" : x.status === "draft" ? "info" : "neutral"} icon={false}>{PR_STATUS[x.status] ?? x.status}</StatusBadge><StatusBadge tone={x.contact_rights === "unknown" || x.contact_rights === "no_permission" ? "warning" : "success"} icon={false}>{RIGHTS[x.contact_rights]}</StatusBadge></span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    ) : <EmptyState title="Chưa có cơ hội hợp tác" />}
                  </Card>
                  <Card title="Bản nháp đề xuất hợp tác" subtitle={pr ? pr.target_publication : "Chọn một cơ hội"}>
                    {pr ? (
                      <div className="space-y-3 text-sm">
                        <KeyValue items={[
                          { label: "Đối tác (domain)", value: pr.target_domain ?? "Chưa có" },
                          { label: "Chủ đề", value: pr.title },
                          { label: "Asset giá trị", value: pr.asset_ref ? shortUrl(pr.asset_ref) : "Chưa có" },
                          { label: "Quyền liên hệ", value: RIGHTS[pr.contact_rights] },
                          { label: "Bằng chứng", value: pr.evidence.map((e) => `${e.kind === "backlink" ? "Backlink" : "Asset"} ${e.kind === "asset" ? shortUrl(e.ref) : e.ref}`).join(", ") || "Chưa có" },
                          { label: "Phụ trách", value: pr.owner ?? "Chưa giao" }
                        ]} />
                        <p className="text-xs text-muted">{pr.rationale}</p>
                        <Field label="Nội dung chính (ngắn)" htmlFor="pr-draft" hint={`${prText.length} / ${MAX_DRAFT}`}>
                          <Textarea id="pr-draft" rows={5} maxLength={MAX_DRAFT} value={prText} disabled={!canManage || ["sent_manually", "won", "lost"].includes(pr.status)} onChange={(e) => setDraft({ ...draft, [pr.id]: e.target.value })} />
                        </Field>
                        {pr.sent_note ? <p className="text-xs text-muted">Ghi nhận gửi: {pr.sent_note}</p> : null}
                        <div className="flex flex-wrap gap-2">
                          <Button variant="primary" icon={<Save className="h-4 w-4" />} loading={saveDraft.pending} disabledReason={saveReason} onClick={doSave}>Lưu bản nháp</Button>
                          <Button icon={<Mail className="h-4 w-4" />} disabledReason={d.disabled_actions.send_email}>Gửi email</Button>
                          <Button icon={<CheckCircle2 className="h-4 w-4" />} disabledReason={denied ?? (!["draft", "approved"].includes(pr.status) || !pr.outreach_draft ? "Cần bản nháp đã lưu" : pr.contact_rights === "unknown" || pr.contact_rights === "no_permission" ? "Chưa xác minh quyền liên hệ với đối tác" : prText !== (pr.outreach_draft ?? "") ? "Lưu bản nháp trước" : null)} onClick={() => { setSentFor(pr); setSentNote(""); }}>Đánh dấu đã gửi thủ công</Button>
                        </div>
                      </div>
                    ) : <EmptyState title="Chưa chọn cơ hội" />}
                  </Card>
                  <Card title="Ngoài phạm vi tự động">
                    <div className="flex flex-wrap gap-2">
                      <Button icon={<Ban className="h-4 w-4" />} disabledReason={d.disabled_actions.buy_links}>Mua link</Button>
                      <Button icon={<Ban className="h-4 w-4" />} disabledReason={d.disabled_actions.disavow}>Disavow</Button>
                    </div>
                    <Notice tone="warning" className="mt-3" title="Lưu ý quan trọng">Không tự động mua link, spam outreach hoặc tự gửi disavow.</Notice>
                  </Card>
                </div>
              </div>

              <Modal open={createOpen} onClose={() => setCreateOpen(false)} size="md" title="Tạo đề xuất hợp tác"
                footer={<><Button onClick={() => setCreateOpen(false)}>Huỷ</Button><span className="w-3" /><Button variant="primary" loading={create.pending}
                  disabledReason={cf.title.trim().length < 5 ? "Nhập chủ đề (tối thiểu 5 ký tự)" : cf.target_publication.trim().length < 2 ? "Nhập ấn phẩm/đối tác" : cf.rationale.trim().length < 10 ? "Ghi lý do và giá trị cho đối tác (tối thiểu 10 ký tự)" : null}
                  onClick={async () => { const body: Record<string, unknown> = { title: cf.title.trim(), target_publication: cf.target_publication.trim(), rationale: cf.rationale.trim(), contact_rights: cf.contact_rights }; if (cf.target_domain.trim()) body.target_domain = cf.target_domain.trim(); if (cf.asset_ref.trim()) body.asset_ref = cf.asset_ref.trim(); if (cf.outreach_draft.trim()) body.outreach_draft = cf.outreach_draft.trim(); const r = await create.run(body); if (r) { toast.push({ tone: "success", title: "Đã tạo đề xuất hợp tác" }); setCreateOpen(false); setF({ pr: r.data.id }); state.reload(); } }}>Tạo</Button></>}>
                <div className="space-y-3">
                  <Field label="Chủ đề đề xuất" htmlFor="pr-title" required><Input id="pr-title" value={cf.title} onChange={(e) => setCf({ ...cf, title: e.target.value })} /></Field>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <Field label="Ấn phẩm / đối tác" htmlFor="pr-pub" required><Input id="pr-pub" value={cf.target_publication} onChange={(e) => setCf({ ...cf, target_publication: e.target.value })} /></Field>
                    <Field label="Domain" htmlFor="pr-dom"><Input id="pr-dom" value={cf.target_domain} onChange={(e) => setCf({ ...cf, target_domain: e.target.value })} /></Field>
                  </div>
                  <Field label="Asset có giá trị (URL)" htmlFor="pr-asset"><Input id="pr-asset" value={cf.asset_ref} onChange={(e) => setCf({ ...cf, asset_ref: e.target.value })} /></Field>
                  <Field label="Lý do, bằng chứng liên quan" htmlFor="pr-why" required><Textarea id="pr-why" rows={2} value={cf.rationale} onChange={(e) => setCf({ ...cf, rationale: e.target.value })} /></Field>
                  <Field label="Quyền liên hệ" htmlFor="pr-rights"><Select id="pr-rights" value={cf.contact_rights} onChange={(e) => setCf({ ...cf, contact_rights: e.target.value })}>{Object.entries(RIGHTS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
                  <Field label="Bản nháp outreach (tuỳ chọn)" htmlFor="pr-out"><Textarea id="pr-out" rows={3} maxLength={MAX_DRAFT} value={cf.outreach_draft} onChange={(e) => setCf({ ...cf, outreach_draft: e.target.value })} /></Field>
                </div>
              </Modal>

              <Modal open={Boolean(sentFor)} onClose={() => setSentFor(null)} size="sm" title="Đánh dấu đã gửi thủ công"
                footer={<><Button onClick={() => setSentFor(null)}>Huỷ</Button><span className="w-3" /><Button variant="primary" loading={markSent.pending} disabledReason={sentNote.trim().length < 5 ? "Ghi kênh và thời điểm đã gửi" : null}
                  onClick={async () => { if (!sentFor) return; const r = await markSent.run(sentFor, sentNote.trim()); if (r) { toast.push({ tone: "success", title: "Đã ghi nhận gửi thủ công" }); setSentFor(null); state.reload(); } }}>Xác nhận</Button></>}>
                <p className="text-sm">Bạn tự gửi từ hộp thư của mình; hệ thống chỉ ghi nhận, không gửi email.</p>
                <Field label="Ghi chú" htmlFor="pr-sent" className="mt-3"><Input id="pr-sent" value={sentNote} onChange={(e) => setSentNote(e.target.value)} placeholder="Ví dụ: gửi email biên tập ngày 30/11" /></Field>
              </Modal>
            </>
          );
        }}
      </ApiState>
    </div>
  );
}
