"use client";
/**
 * S29 SEO đa ngôn ngữ và thị trường (/international) · nhóm G5. Ảnh tham chiếu docs/spec/ui/SEO_29.jpg.
 * Ma trận locale theo nhóm trang, sơ đồ hreflang (return link thiếu tô cảnh báo), duyệt bản địa hoá có
 * người duyệt thuật ngữ/tiền tệ/ví dụ/CTA. Không canonical mọi ngôn ngữ về bản gốc; không tạo bản dịch hàng loạt.
 */
import * as React from "react";
import { ArrowLeftRight, ArrowRight, CheckCircle2, Globe2, Languages, Link2, ShieldCheck, TriangleAlert, UserCheck } from "lucide-react";
import { Button, Card, CheckList, Checkbox, DataTable, EmptyState, Field, KeyValue, Modal, Notice, Select, StateBadge, StatusBadge, Textarea, useToast, type Column } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { BoolMark, ModuleOffState, SiteSelect, Stat, isModuleOff, shortUrl, useSiteSelection, type ModuleOff } from "@/components/g5-common";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { dateTime } from "@/lib/format";
import { useSession } from "@/lib/session";

interface Page {
  id: string; locale: string; url: string; http_status: number | null; canonical: string | null; canonical_self: boolean | null; alternates: { hreflang: string; href: string }[];
  translation_status: string; reviewer: { id: string; name: string | null } | null; checks: { glossary_ok: boolean | null; currency_ok: boolean | null; cta_localized: boolean | null; examples_ok: boolean | null };
  review_note: string | null; reviewed_at: string | null; updated_at: string | null; version: number; returns_from: string[];
}
interface Group { group_key: string; label: string; status: "ok" | "warnings" | "issues"; tag_count: number; issues: { url: string; issue: string; severity: string; affected_pair: { locale: string; url: string }[] }[]; affected_urls: string[]; pages: Page[] }
interface Review extends Page { group_key: string; group_label: string; source_url: string | null }
interface IntlData {
  module_enabled: true;
  site: { id: string; domain: string };
  locales: { id: string; locale: string; market: string | null; path_prefix: string; currency: string; is_default: boolean; status: string; pages: number }[];
  summary: { locales: number; groups: number; groups_ok: number; groups_with_issues: number; pages: number; approved: number; needs_review: number; high_issues: number };
  groups: Group[];
  reviews: Review[];
  reviewers: { id: string; name: string; roles: string[] }[];
  related_issues: { id: string; title: string; url: string | null; status: string; severity: string }[];
  last_validation: { id: string; pairs_checked: number; issues: unknown[]; basis: string; checked_by: string | null; checked_at: string | null } | null;
  basis: { crawl_run_id: string; finished_at: string | null } | null;
  rules: string[];
}

const TR_LABEL: Record<string, string> = { source: "Bản gốc", machine_draft: "Dịch máy, chưa duyệt", in_review: "Chờ người duyệt", approved: "Đã duyệt", outdated: "Cần cập nhật" };
const TR_TONE: Record<string, "success" | "warning" | "danger" | "info" | "neutral"> = { source: "neutral", machine_draft: "danger", in_review: "warning", approved: "success", outdated: "warning" };
const GROUP_TONE = { ok: "success", warnings: "info", issues: "warning" } as const;
const GROUP_TEXT = { ok: "Đầy đủ", warnings: "Lưu ý nhỏ", issues: "Thiếu tương hỗ / lỗi" } as const;

function HreflangMap({ g }: { g: Group }) {
  const links: { from: Page; to: Page; back: boolean }[] = [];
  for (const a of g.pages)
    for (const b of g.pages)
      if (a.id < b.id) {
        const ab = a.alternates.some((x) => x.href === b.url && x.hreflang !== "x-default");
        const ba = b.alternates.some((x) => x.href === a.url && x.hreflang !== "x-default");
        if (ab || ba) links.push({ from: ab ? a : b, to: ab ? b : a, back: ab && ba });
      }
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {g.pages.map((p) => (
          <div key={p.id} className={`rounded-md border p-3 ${g.affected_urls.includes(p.url) ? "border-warning bg-warning-soft/40" : "border-border"}`}>
            <p className="text-sm font-bold text-navy">{p.locale}</p>
            <p className="truncate text-xs text-muted" title={p.url}>{shortUrl(p.url)}</p>
            <p className="mt-1 text-xs">HTTP {p.http_status ?? "?"} · canonical {p.canonical_self === null ? "chưa rõ" : p.canonical_self ? "tự trỏ" : "trỏ nơi khác"}</p>
            <p className="text-xs">Thẻ: {p.alternates.map((a) => a.hreflang).join(", ") || "không có"}</p>
          </div>
        ))}
      </div>
      <ul className="space-y-1.5 text-sm" aria-label="Liên kết hreflang giữa các locale">
        {links.map((l, i) => (
          <li key={i} className={`flex flex-wrap items-center gap-2 rounded-md px-3 py-2 ${l.back ? "bg-success-soft/60" : "bg-warning-soft/70"}`}>
            <b>{l.from.locale}</b>
            {l.back ? <ArrowLeftRight className="h-4 w-4 text-success" aria-label="tương hỗ" /> : <ArrowRight className="h-4 w-4 text-warning" aria-label="một chiều" />}
            <b>{l.to.locale}</b>
            <span className="text-xs">{l.back ? "Tương hỗ đầy đủ" : `Thiếu return link: ${l.to.locale} không trỏ ngược ${l.from.locale}`}</span>
          </li>
        ))}
        {!links.length ? <li className="text-muted">Chưa có liên kết hreflang giữa các trang trong nhóm</li> : null}
      </ul>
    </div>
  );
}

export default function InternationalPage() {
  const { can } = useSession();
  const toast = useToast();
  const site = useSiteSelection();
  const [f, setF] = useUrlState({ group: "", review: "" });
  const state = useApi<IntlData | ModuleOff>(`/locales${qs({ site_id: site.siteId || null })}`);
  const [modal, setModal] = React.useState<null | "assign" | "approve" | "changes">(null);
  const [checks, setChecks] = React.useState({ glossary_ok: false, currency_ok: false, cta_localized: false, examples_ok: false });
  const [reviewer, setReviewer] = React.useState("");
  const [note, setNote] = React.useState("");
  const validate = useAction(async (key: string, siteId: string) => api.post<{ issues: { severity: string }[]; pairs_checked: number }>("/locale-validations", { site_id: siteId }, key));
  const review = useAction(async (key: string, body: Record<string, unknown>) => api.post<{ translation_status: string }>("/localization-reviews", body, key));
  const canManage = can("specialty.manage");
  const canValidate = can("specialty.manage") || can("technical.run");

  return (
    <div className="space-y-5">
      <PageHeader
        title="SEO đa ngôn ngữ và thị trường"
        subtitle="Quản lý locale, hreflang và nội dung bản địa hoá theo từng thị trường."
        actions={<SiteSelect value={site.siteId} onChange={site.setSiteId} sites={site.sites} />}
      />
      <MetaBar meta={state.meta} onRefresh={state.reload} />
      <ApiState state={state}>
        {(raw) => {
          if (isModuleOff(raw)) return <ModuleOffState data={raw} />;
          const d = raw;
          const group = d.groups.find((g) => g.group_key === f.group) ?? d.groups.find((g) => g.status === "issues") ?? d.groups[0];
          const rv = d.reviews.find((r) => r.id === f.review) ?? d.reviews.find((r) => r.translation_status === "in_review") ?? d.reviews[0];
          const locs = d.locales.map((l) => l.locale);
          const openModal = (m: "assign" | "approve" | "changes", r: Review) => {
            setF({ review: r.id });
            setChecks({ glossary_ok: Boolean(r.checks.glossary_ok), currency_ok: Boolean(r.checks.currency_ok), cta_localized: Boolean(r.checks.cta_localized), examples_ok: Boolean(r.checks.examples_ok) });
            setReviewer(r.reviewer?.id ?? "");
            setNote("");
            setModal(m);
          };
          const matrixCols: Column<Group>[] = [
            { key: "label", header: "Cặp trang (cùng chủ đề)", sticky: true, cell: (g) => <span className="font-semibold text-navy">{g.label}</span> },
            ...locs.map((loc) => ({ key: loc, header: loc, align: "center" as const, cell: (g: Group) => { const p = g.pages.find((x) => x.locale === loc); return !p ? <span className="text-xs text-muted">Chưa có trang</span> : p.http_status !== 200 ? <StatusBadge tone="danger" icon={false}>HTTP {p.http_status}</StatusBadge> : <CheckCircle2 className="mx-auto h-4 w-4 text-success" aria-label="Có trang, HTTP 200" />; } })),
            { key: "tags", header: "Hreflang", align: "center", cell: (g) => `${g.tag_count} thẻ` },
            { key: "status", header: "Tương hỗ", cell: (g) => <StatusBadge tone={GROUP_TONE[g.status]}>{GROUP_TEXT[g.status]}</StatusBadge> }
          ];
          const reviewCols: Column<Review>[] = [
            { key: "page", header: "Trang (locale)", cell: (r) => <span className="block max-w-[220px]"><span className="font-semibold text-navy">{r.locale}</span> <span className="block truncate text-xs text-muted">{shortUrl(r.url)}</span></span> },
            { key: "checks", header: "Thuật ngữ / tiền tệ / ví dụ / CTA", cell: (r) => <span className="flex flex-wrap gap-x-3 gap-y-1"><BoolMark value={r.checks.glossary_ok} yes="Thuật ngữ" no="Thuật ngữ" unknown="Thuật ngữ?" /><BoolMark value={r.checks.currency_ok} yes="Tiền tệ" no="Tiền tệ" unknown="Tiền tệ?" /><BoolMark value={r.checks.examples_ok} yes="Ví dụ" no="Ví dụ" unknown="Ví dụ?" /><BoolMark value={r.checks.cta_localized} yes="CTA" no="CTA" unknown="CTA?" /></span> },
            { key: "status", header: "Trạng thái", cell: (r) => <StatusBadge tone={TR_TONE[r.translation_status] ?? "neutral"}>{TR_LABEL[r.translation_status] ?? r.translation_status}</StatusBadge> },
            { key: "reviewer", header: "Người duyệt", hideable: true, cell: (r) => r.reviewer?.name ?? <span className="text-muted">Chưa giao</span> },
            { key: "act", header: "Hành động", cell: (r) => (
              <span className="flex flex-wrap gap-1.5" onClick={(e) => e.stopPropagation()}>
                <Button size="sm" variant="primary" disabledReason={!canManage ? "Cần quyền quản lý SEO chuyên ngành" : r.translation_status !== "in_review" ? "Giao người duyệt địa phương trước khi duyệt" : null} onClick={() => openModal("approve", r)}>Duyệt</Button>
                <Button size="sm" disabledReason={!canManage ? "Cần quyền quản lý SEO chuyên ngành" : r.translation_status === "approved" ? "Bản đã duyệt" : null} onClick={() => openModal("assign", r)}>Giao</Button>
              </span>
            ) }
          ];
          return (
            <>
              <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
                <Stat label="Số locale đang quản lý" value={d.summary.locales} hint={locs.join(", ")} icon={<Globe2 className="h-5 w-5" />} />
                <Stat label="Nhóm trang có hreflang" value={d.summary.groups} hint={`${d.summary.pages} URL`} icon={<Link2 className="h-5 w-5" />} />
                <Stat label="Tương hỗ hợp lệ" value={d.summary.groups_ok} tone="good" hint={`${d.summary.groups ? Math.round((d.summary.groups_ok / d.summary.groups) * 100) : 0}% số nhóm`} icon={<CheckCircle2 className="h-5 w-5" />} />
                <Stat label="Thiếu tương hỗ / lỗi" value={d.summary.groups_with_issues} tone={d.summary.groups_with_issues ? "warn" : "neutral"} hint={`${d.summary.high_issues} vấn đề mức cao`} icon={<TriangleAlert className="h-5 w-5" />} />
              </div>
              <div className="grid grid-cols-1 gap-5 xl:grid-cols-5">
                <Card title="Phạm vi thị trường và locale" className="xl:col-span-3">
                  <DataTable rows={d.locales} rowKey={(l) => l.id} caption="Locale của website" columns={[
                    { key: "locale", header: "Locale", cell: (l) => <span className="font-semibold text-navy">{l.locale}{l.is_default ? <StatusBadge tone="info" icon={false} className="ml-2">Mặc định</StatusBadge> : null}</span> },
                    { key: "market", header: "Thị trường", cell: (l) => l.market ?? <span className="text-muted">Chưa khai báo</span> },
                    { key: "prefix", header: "Thư mục", cell: (l) => <code className="text-xs">{l.path_prefix}</code> },
                    { key: "currency", header: "Tiền tệ", cell: (l) => l.currency },
                    { key: "pages", header: "Trang theo dõi", align: "right", cell: (l) => l.pages },
                    { key: "status", header: "Trạng thái", cell: (l) => <StateBadge state={l.status} label={l.status === "active" ? "Đang hoạt động" : undefined} /> }
                  ]} mobileCard={(l) => <p className="text-sm"><b>{l.locale}</b> · {l.market ?? "chưa khai báo"} · {l.path_prefix} · {l.currency}</p>} />
                </Card>
                <Card title="Sơ đồ hreflang" subtitle={group ? group.label : "Chọn nhóm trang"} className="xl:col-span-2">
                  {group ? <HreflangMap g={group} /> : <EmptyState title="Chưa có cặp trang" description="Chạy crawl để thu thẻ hreflang của các locale." />}
                </Card>
              </div>
              <Card title="Ma trận SEO đa ngôn ngữ (trang và hreflang)" subtitle="Bấm một dòng để mở cặp URL và return link">
                <DataTable columns={matrixCols} rows={d.groups} rowKey={(g) => g.group_key} caption="Ma trận locale theo nhóm trang" onRowClick={(g) => setF({ group: g.group_key })}
                  footer={{ total: d.groups.length, source: d.basis ? `Quan sát crawl ${d.basis.crawl_run_id}` : "Chưa có crawl", asOf: d.basis?.finished_at ? dateTime(d.basis.finished_at) : null }}
                  mobileCard={(g) => <div className="text-sm"><p className="font-semibold text-navy">{g.label}</p><StatusBadge tone={GROUP_TONE[g.status]}>{GROUP_TEXT[g.status]}</StatusBadge></div>} />
                {group?.issues.length ? (
                  <div className="mt-4 space-y-2">
                    <p className="text-sm font-semibold text-navy">Vấn đề của nhóm "{group.label}"</p>
                    {group.issues.map((i, k) => (
                      <Notice key={k} tone={i.severity === "high" ? "warning" : "info"} title={i.issue}>
                        Trang: {shortUrl(i.url)} · Cặp bị ảnh hưởng: {i.affected_pair.map((p) => `${p.locale} ${shortUrl(p.url)}`).join(" ↔ ")}
                      </Notice>
                    ))}
                    {d.related_issues.length ? <p className="text-xs text-muted">Issue kỹ thuật liên quan: {d.related_issues.map((x) => `${x.title} (${x.status})`).join("; ")}</p> : null}
                  </div>
                ) : null}
              </Card>
              <div className="grid grid-cols-1 gap-5 xl:grid-cols-5">
                <Card title="Duyệt bản địa hoá nội dung" subtitle="Người duyệt địa phương kiểm thuật ngữ, tiền tệ, ví dụ và CTA; không duyệt bản chỉ dịch máy" className="xl:col-span-3">
                  <DataTable columns={reviewCols} rows={d.reviews} rowKey={(r) => r.id} caption="Bản địa hoá chờ duyệt" onRowClick={(r) => setF({ review: r.id })}
                    empty={<EmptyState title="Không có bản địa hoá cần duyệt" />}
                    mobileCard={(r) => (
                      <div className="space-y-1.5 text-sm">
                        <p className="font-semibold text-navy">{r.locale} · {shortUrl(r.url)}</p>
                        <StatusBadge tone={TR_TONE[r.translation_status] ?? "neutral"}>{TR_LABEL[r.translation_status]}</StatusBadge>
                        <div className="flex gap-2"><Button size="sm" variant="primary" disabledReason={!canManage ? "Cần quyền quản lý SEO chuyên ngành" : r.translation_status !== "in_review" ? "Giao người duyệt trước" : null} onClick={(e) => { e.stopPropagation(); openModal("approve", r); }}>Duyệt</Button></div>
                      </div>
                    )} />
                  {rv?.review_note ? <p className="mt-3 text-xs text-muted">Ghi chú gần nhất ({rv.locale}): {rv.review_note}</p> : null}
                </Card>
                <Card title="Kiểm tra và triển khai" className="xl:col-span-2">
                  <CheckList items={d.rules.map((r) => ({ label: r, ok: true }))} />
                  <div className="mt-4 flex flex-col gap-2">
                    <Button variant="primary" icon={<ShieldCheck className="h-4 w-4" />} loading={validate.pending} disabledReason={canValidate ? null : "Cần quyền chạy kiểm tra kỹ thuật"}
                      onClick={async () => {
                        const r = await validate.run(d.site.id);
                        if (r) { toast.push({ tone: "success", title: `Đã kiểm tra ${r.data.pairs_checked} trang`, detail: `${r.data.issues.filter((i) => i.severity === "high").length} vấn đề mức cao` }); state.reload(); }
                      }}>Kiểm tra tương hỗ</Button>
                    <Button icon={<Languages className="h-4 w-4" />} disabledReason={!canManage ? "Cần quyền quản lý SEO chuyên ngành" : !rv ? "Chưa có bản địa hoá" : rv.translation_status === "approved" ? "Bản đang chọn đã duyệt" : null} onClick={() => rv && openModal("assign", rv)}>Giao bản địa hoá</Button>
                    <Button icon={<UserCheck className="h-4 w-4" />} disabledReason={!canManage ? "Cần quyền quản lý SEO chuyên ngành" : !rv || rv.translation_status !== "in_review" ? "Chọn bản đang chờ người duyệt" : null} onClick={() => rv && openModal("approve", rv)}>Duyệt</Button>
                  </div>
                  {d.last_validation ? <p className="mt-3 text-xs text-muted">Lần kiểm tra gần nhất: {d.last_validation.checked_at ? dateTime(d.last_validation.checked_at) : ""} · {d.last_validation.checked_by ?? ""} · {d.last_validation.pairs_checked} trang. {d.last_validation.basis}</p> : null}
                </Card>
              </div>

              <Modal open={modal !== null && Boolean(rv)} onClose={() => setModal(null)} size="md"
                title={modal === "assign" ? "Giao người duyệt bản địa hoá" : modal === "changes" ? "Yêu cầu sửa bản địa hoá" : "Duyệt bản địa hoá"}
                footer={rv ? <>
                  <Button onClick={() => setModal(null)}>Huỷ</Button><span className="w-3" />
                  {modal === "approve" ? <Button onClick={() => setModal("changes")}>Yêu cầu sửa</Button> : null}<span className="w-3" />
                  <Button variant="primary" loading={review.pending}
                    disabledReason={modal === "assign" && !reviewer ? "Chọn người duyệt" : modal === "approve" && !Object.values(checks).every(Boolean) ? "Cần đạt đủ 4 tiêu chí; không duyệt bản chỉ dịch máy" : modal === "approve" && rv.http_status !== 200 ? `URL đang trả HTTP ${rv.http_status}` : modal === "changes" && note.trim().length < 5 ? "Ghi rõ điểm cần sửa" : null}
                    onClick={async () => {
                      const action = modal === "changes" ? "request_changes" : modal;
                      const r = await review.run({ pair_id: rv.id, action, expected_version: rv.version, ...(modal === "assign" ? { reviewer_user_id: reviewer } : { checks }), ...(note.trim() ? { note: note.trim() } : {}) });
                      if (r) { toast.push({ tone: "success", title: `Đã cập nhật: ${TR_LABEL[r.data.translation_status] ?? r.data.translation_status}` }); setModal(null); state.reload(); }
                    }}>{modal === "assign" ? "Giao" : modal === "changes" ? "Gửi yêu cầu sửa" : "Duyệt"}</Button>
                </> : null}>
                {rv ? (
                  <div className="space-y-3 text-sm">
                    <KeyValue items={[
                      { label: "Trang bản địa hoá", value: <a href={rv.url} target="_blank" rel="noreferrer" className="text-primary hover:underline">{shortUrl(rv.url)}</a> },
                      { label: "Bản gốc", value: rv.source_url ? shortUrl(rv.source_url) : "Chưa rõ" },
                      { label: "Nhóm", value: rv.group_label },
                      { label: "Trạng thái", value: TR_LABEL[rv.translation_status] ?? rv.translation_status },
                      { label: "HTTP / canonical", value: `${rv.http_status ?? "?"} · ${rv.canonical_self ? "tự trỏ" : "trỏ nơi khác"}` },
                      { label: "Phiên bản", value: rv.version }
                    ]} />
                    {modal === "assign" ? (
                      <Field label="Người duyệt địa phương" htmlFor="intl-reviewer" required>
                        <Select id="intl-reviewer" value={reviewer} onChange={(e) => setReviewer(e.target.value)}>
                          <option value="">Chọn thành viên</option>
                          {d.reviewers.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                        </Select>
                      </Field>
                    ) : null}
                    {modal === "approve" || modal === "changes" ? (
                      <div className="space-y-2">
                        <Checkbox label="Thuật ngữ theo glossary của thị trường" checked={checks.glossary_ok} onChange={(v) => setChecks({ ...checks, glossary_ok: v })} />
                        <Checkbox label="Tiền tệ, giá và đơn vị đúng thị trường" checked={checks.currency_ok} onChange={(v) => setChecks({ ...checks, currency_ok: v })} />
                        <Checkbox label="Ví dụ phù hợp người đọc địa phương" checked={checks.examples_ok} onChange={(v) => setChecks({ ...checks, examples_ok: v })} />
                        <Checkbox label="CTA bản địa (không dịch máy)" checked={checks.cta_localized} onChange={(v) => setChecks({ ...checks, cta_localized: v })} />
                      </div>
                    ) : null}
                    <Field label={modal === "changes" ? "Điểm cần sửa" : "Ghi chú"} htmlFor="intl-note">
                      <Textarea id="intl-note" rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
                    </Field>
                    <Notice tone="info">Duyệt chỉ đổi trạng thái bản địa hoá trong hệ thống. Thay đổi trên website (thẻ hreflang, nội dung) đi qua changeset có duyệt. Không canonical bản dịch về bản gốc để chữa thiếu hreflang.</Notice>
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
