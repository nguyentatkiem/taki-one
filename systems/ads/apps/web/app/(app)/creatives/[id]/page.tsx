"use client";
/**
 * S29 Soạn và duyệt mẫu quảng cáo (UI_29). Editor trái, xem trước theo kênh (mô phỏng), checklist claim/quyền/ưu đãi,
 * lịch sử phiên bản. Sửa luôn tạo phiên bản nháp mới; phiên bản đã duyệt bất biến; duyệt đúng content hash,
 * người duyệt khác người tạo; preflight lỗi thì không duyệt được.
 */
import * as React from "react";
import { useParams, useRouter } from "next/navigation";
import { Check, Copy, Eye, FileClock, History, Megaphone, RefreshCw, Save, Send, ShieldCheck, UserRound, X } from "lucide-react";
import { Button, Card, Checkbox, ConfirmDialog, Field, Input, Notice, PlatformIcon, Select, StatusBadge, Textarea, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { api, useAction, useApi } from "@/lib/api";
import { dateTime, money, number, percent } from "@/lib/format";
import { useSession } from "@/lib/session";
import { AdPreview, CreativeStatusBadge, PreflightList, charCount, type CreativeDetail, type VersionContent } from "@/components/groupF";

const CTAS = ["Đăng ký tư vấn", "Đăng ký ngay", "Đăng ký", "Tìm hiểu thêm", "Xem chương trình", "Nhận ưu đãi"];
const PLATFORM_TABS = [{ key: "meta", label: "Meta" }, { key: "tiktok", label: "TikTok" }, { key: "google", label: "Google" }];

interface EditorState { content: VersionContent; asset_ids: string[]; claim_ids: string[]; offer_id: string | null }

function fromVersion(d: CreativeDetail, no?: number): EditorState {
  const v = d.versions.find((x) => x.version_no === (no ?? d.current_version)) ?? d.versions[0];
  return { content: { headline: v.content.headline, body: v.content.body, cta: v.content.cta, landing_url: v.content.landing_url, description: v.content.description ?? "" }, asset_ids: [...v.asset_ids], claim_ids: [...v.claim_ids], offer_id: v.offer_id };
}

function same(a: EditorState, b: EditorState) {
  return JSON.stringify({ ...a, content: { ...a.content, description: a.content.description ?? "" } }) === JSON.stringify({ ...b, content: { ...b.content, description: b.content.description ?? "" } });
}

function Counter({ n, limit, label }: { n: number; limit: number | null; label?: string }) {
  if (!limit) return <span className="text-xs text-muted">{n} ký tự{label ? ` · ${label}` : ""}</span>;
  return <span className={`text-xs ${n > limit ? "font-semibold text-danger" : "text-muted"}`}>{n}/{limit}{label ? ` · ${label}` : ""}</span>;
}

export default function CreativeDetailPage() {
  const { id } = useParams<{ id: string }>();
  const state = useApi<CreativeDetail>(`/creatives/${id}`);
  return (
    <ApiState state={state} skeletonRows={12}>
      {(d) => <Editor key={`${d.id}-${d.version}`} d={d} reload={state.reload} meta={state.meta} />}
    </ApiState>
  );
}

function Editor({ d, reload, meta }: { d: CreativeDetail; reload: () => void; meta: Parameters<typeof MetaBar>[0]["meta"] }) {
  const router = useRouter();
  const toast = useToast();
  const { session } = useSession();
  const [tab, setTab] = React.useState<string>(d.platforms[0] ?? "meta");
  const [viewNo, setViewNo] = React.useState<number>(d.current_version);
  const [ed, setEd] = React.useState<EditorState>(() => fromVersion(d));
  const [reject, setReject] = React.useState(false);
  const [approveOpen, setApproveOpen] = React.useState(false);
  const base = React.useMemo(() => fromVersion(d), [d]);
  const viewing = viewNo !== d.current_version;
  const shown = viewing ? fromVersion(d, viewNo) : ed;
  const dirty = !viewing && !same(ed, base);
  const cur = d.current_version_detail;
  const lim = d.limits[tab];
  const readOnly = viewing || Boolean(d.can.edit_reason);
  const set = (patch: Partial<VersionContent>) => setEd((e) => ({ ...e, content: { ...e.content, ...patch } }));

  const save = useAction(async (key: string) => {
    const body: Record<string, unknown> = { version: d.version };
    (["headline", "body", "cta", "landing_url", "description"] as const).forEach((k) => {
      if ((ed.content[k] ?? "") !== (base.content[k] ?? "")) body[k] = ed.content[k] ?? "";
    });
    if (JSON.stringify(ed.asset_ids) !== JSON.stringify(base.asset_ids)) body.asset_ids = ed.asset_ids;
    if (JSON.stringify(ed.claim_ids) !== JSON.stringify(base.claim_ids)) body.claim_ids = ed.claim_ids;
    if (ed.offer_id !== base.offer_id) body.offer_id = ed.offer_id;
    return (await api.patch<{ version_no: number }>(`/creatives/${d.id}`, body, key)).data;
  });
  const submit = useAction(async (key: string) => (await api.post<{ blocking: { label: string }[] }>(`/creatives/${d.id}/submit`, { version_no: d.current_version }, key)).data);
  const approve = useAction(async (key: string) => (await api.post(`/creatives/${d.id}/approve`, { version_no: d.current_version, content_hash: cur!.content_hash }, key)).data);
  const rej = useAction(async (key: string, reason: string) => (await api.post(`/creatives/${d.id}/reject`, { version_no: d.current_version, reason }, key)).data);
  const variant = useAction(async (key: string) => (await api.post<{ id: string }>("/creatives", {
    name: `${d.name} (biến thể)`.slice(0, 160), product_id: d.product_id, format: d.format, hook_tag: d.hook_tag ?? undefined, message_tag: d.message_tag ?? undefined, platforms: d.platforms,
    headline: ed.content.headline, body: ed.content.body, cta: ed.content.cta, landing_url: ed.content.landing_url, description: ed.content.description || undefined,
    asset_ids: ed.asset_ids, claim_ids: ed.claim_ids, offer_id: ed.offer_id, thumbnail_style: { kicker: d.thumbnail_style.kicker ?? "", title: (d.thumbnail_style.title ?? ed.content.headline).slice(0, 80), sub: d.thumbnail_style.sub ?? "", tone: d.thumbnail_style.tone ?? "blue" }, source: { copy_of: d.id }
  }, key)).data);

  const errors = d.checks.filter((c) => !c.ok && c.severity === "error");
  const headParts = tab === "google" ? shown.content.headline.split("|").map((s) => s.trim()) : [shown.content.headline];
  const headMax = Math.max(...headParts.map(charCount));
  const roles = session?.current?.role_labels?.join(", ") ?? "";

  return (
    <>
      <PageHeader
        title="Soạn và duyệt mẫu quảng cáo"
        breadcrumb={[{ href: "/creatives", label: "Xưởng nội dung" }, { href: `/creatives/${d.id}`, label: d.name }]}
        badges={<CreativeStatusBadge status={d.status} label={d.status_label} />}
        actions={<span className="inline-flex items-center gap-2 rounded-md border border-border bg-surface px-3 py-2 text-sm"><UserRound className="h-4 w-4 text-muted" aria-hidden />Vai trò: <b className="text-navy">{roles || "N/A"}</b></span>}
      />
      <MetaBar meta={meta} onRefresh={reload} />
      <Card className="mt-3">
        <div className="grid grid-cols-1 gap-4 text-sm sm:grid-cols-2 xl:grid-cols-5">
          <div className="flex items-center gap-3 xl:col-span-2"><span className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary-soft text-primary"><Megaphone className="h-5 w-5" aria-hidden /></span><div><p className="text-xs text-muted">Mẫu quảng cáo</p><p className="font-bold text-navy">{d.name}</p></div></div>
          <div><p className="text-xs text-muted">Sản phẩm</p><p className="font-semibold text-navy">{d.product_name ?? "N/A"}</p></div>
          <div><p className="text-xs text-muted">Hook · thông điệp</p><p className="font-semibold text-navy">{d.hook_tag ?? "N/A"} · {d.message_tag ?? "N/A"}</p></div>
          <div><p className="text-xs text-muted">Phiên bản</p><p className="font-semibold text-navy">v{d.current_version} hiện tại{d.approved_version ? ` · bản duyệt v${d.approved_version}` : " · chưa có bản duyệt"}</p></div>
        </div>
        {d.metrics.has_data ? <p className="mt-3 text-xs text-muted">Hiệu quả (số liệu mẫu): CTR {percent(d.metrics.ctr, 2)} · Lead đạt {number(d.metrics.qualified_leads)} · Chi tiêu {money(d.metrics.spend_minor)} · Chi phí lead đạt {money(d.metrics.cost_per_qualified_lead_minor)}</p> : null}
      </Card>
      {viewing ? <Notice tone="info" className="mt-4" title={`Đang xem phiên bản v${viewNo} (chỉ đọc)`}>Phiên bản cũ không sửa được. Chọn phiên bản hiện tại để soạn phiên bản mới.</Notice> : null}
      {d.can.edit_reason && !viewing ? <Notice tone="info" className="mt-4">{d.can.edit_reason}. Bạn vẫn xem được nội dung, xem trước và kết quả kiểm tra.</Notice> : null}
      <div className="mt-4 grid grid-cols-1 gap-5 xl:grid-cols-3">
        <Card bodyClassName="p-0">
          <div role="tablist" aria-label="Kênh" data-taki-tabs className="flex border-b border-border">
            {PLATFORM_TABS.map((t) => (
              <button key={t.key} role="tab" type="button" data-taki-tab aria-selected={tab === t.key} onClick={() => setTab(t.key)} className={`-mb-px flex flex-1 items-center justify-center gap-2 border-b-2 px-3 py-3 text-sm font-semibold ${tab === t.key ? "border-primary text-primary" : "border-transparent text-muted hover:text-navy"}`}>
                <PlatformIcon provider={t.key} size={18} />{t.label}{!d.platforms.includes(t.key) ? <span className="text-[10px] font-normal text-muted">(chưa gắn)</span> : null}
              </button>
            ))}
          </div>
          <div className="space-y-4 p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-bold text-navy">Soạn nội dung quảng cáo ({lim.label})</h2>
              <Button size="sm" icon={<Copy className="h-3.5 w-3.5" />} loading={variant.pending} disabledReason={d.can.variant_reason ?? (viewing ? "Chọn phiên bản hiện tại" : null)} onClick={async () => {
                const r = await variant.run();
                if (r) { toast.push({ tone: "success", title: "Đã tạo biến thể nháp" }); router.push(`/creatives/${r.id}`); }
                else if (variant.error) toast.push({ tone: "danger", title: "Không tạo được biến thể", detail: variant.error.message });
              }}>Tạo biến thể</Button>
            </div>
            <Field label={<>Tiêu đề <span className="font-normal text-muted">(bắt buộc{tab === "google" ? ", tách nhiều tiêu đề bằng |" : ""})</span></>} htmlFor="f-head">
              <Input id="f-head" value={shown.content.headline} readOnly={readOnly} onChange={(e) => set({ headline: e.target.value })} invalid={Boolean(lim.headline && headMax > lim.headline)} />
              <div className="mt-1 text-right"><Counter n={headMax} limit={lim.headline} label={lim.headline ? undefined : "kênh này không dùng tiêu đề"} /></div>
            </Field>
            <Field label="Nội dung chính" htmlFor="f-body">
              <Textarea id="f-body" rows={4} value={shown.content.body} readOnly={readOnly} onChange={(e) => set({ body: e.target.value })} invalid={charCount(shown.content.body) > lim.body} />
              <div className="mt-1 text-right"><Counter n={charCount(shown.content.body)} limit={lim.body} /></div>
            </Field>
            <Field label={<>Mô tả ngắn <span className="font-normal text-muted">(tuỳ chọn)</span></>} htmlFor="f-desc">
              <Input id="f-desc" value={shown.content.description ?? ""} readOnly={readOnly} onChange={(e) => set({ description: e.target.value })} />
              <div className="mt-1 text-right"><Counter n={charCount(shown.content.description)} limit={lim.description} /></div>
            </Field>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="CTA" htmlFor="f-cta">
                <Select id="f-cta" value={shown.content.cta} disabled={readOnly} onChange={(e) => set({ cta: e.target.value })}>
                  {[...new Set([shown.content.cta, ...CTAS])].map((c) => <option key={c}>{c}</option>)}
                </Select>
              </Field>
              <Field label="URL trang đích" htmlFor="f-url"><Input id="f-url" value={shown.content.landing_url} readOnly={readOnly} onChange={(e) => set({ landing_url: e.target.value })} /></Field>
            </div>
            <fieldset>
              <legend className="mb-1 text-sm font-semibold text-navy">Tài sản (media)</legend>
              <div className="max-h-40 space-y-1.5 overflow-y-auto rounded-md border border-border p-2">
                {d.assets_catalog.map((a) => (
                  <Checkbox key={a.id} checked={shown.asset_ids.includes(a.id)} disabled={readOnly} onChange={(v) => setEd((e) => ({ ...e, asset_ids: v ? [...e.asset_ids, a.id] : e.asset_ids.filter((x) => x !== a.id) }))} label={a.name} description={`${a.kind === "video" ? "Video" : a.kind === "audio" ? "Âm thanh" : "Ảnh"} · ${a.rights_note}${a.scan_state !== "clean" ? ` · quét: ${a.scan_state}` : ""}`} />
                ))}
              </div>
            </fieldset>
            <fieldset>
              <legend className="mb-1 text-sm font-semibold text-navy">Claim viện dẫn</legend>
              <div className="max-h-44 space-y-1.5 overflow-y-auto rounded-md border border-border p-2">
                {d.claims_catalog.map((c) => (
                  <Checkbox key={c.id} checked={shown.claim_ids.includes(c.id)} disabled={readOnly} onChange={(v) => setEd((e) => ({ ...e, claim_ids: v ? [...e.claim_ids, c.id] : e.claim_ids.filter((x) => x !== c.id) }))} label={c.value} description={`${c.subject} · ${c.note}`} />
                ))}
              </div>
            </fieldset>
            <Field label="Ưu đãi" htmlFor="f-offer" hint="Ưu đãi hết hạn không dùng cho nội dung mới">
              <Select id="f-offer" value={shown.offer_id ?? ""} disabled={readOnly} onChange={(e) => setEd((x) => ({ ...x, offer_id: e.target.value || null }))}>
                <option value="">Không dùng ưu đãi</option>
                {d.offers_catalog.map((o) => <option key={o.id} value={o.id} disabled={!o.usable && o.id !== shown.offer_id}>{o.name} ({o.note})</option>)}
              </Select>
            </Field>
            <div className="flex flex-wrap justify-end gap-2">
              <Button disabledReason={dirty ? null : "Chưa có thay đổi"} onClick={() => setEd(base)} icon={<X className="h-4 w-4" />}>Huỷ thay đổi</Button>
              <Button variant="primary" icon={<Save className="h-4 w-4" />} loading={save.pending} disabledReason={d.can.edit_reason ?? (viewing ? "Đang xem phiên bản cũ" : !dirty ? "Chưa có thay đổi" : null)} onClick={async () => {
                const r = await save.run();
                if (r) { toast.push({ tone: "success", title: `Đã tạo phiên bản v${r.version_no} (bản nháp)`, detail: "Phiên bản đã duyệt giữ nguyên, bản mới cần gửi duyệt" }); reload(); }
                else if (save.error) toast.push({ tone: "danger", title: "Không lưu được", detail: save.error.message });
              }}>Lưu phiên bản mới</Button>
            </div>
            {save.error?.fieldErrors ? <Notice tone="danger">{Object.values(save.error.fieldErrors).join("; ")}</Notice> : null}
          </div>
        </Card>
        <Card title="Xem trước quảng cáo" icon={<Eye className="h-5 w-5" />} subtitle="Bố cục mô phỏng, không giống tuyệt đối mọi vị trí hiển thị">
          <AdPreview platform={tab} content={shown.content} style={d.thumbnail_style} format={d.format} durationS={d.asset?.duration_s} brand={d.product_name ?? "TAKI"} />
          <p className="mt-3 text-xs text-muted">{d.limits_note}</p>
          {d.usage.length ? (
            <div className="mt-4 border-t border-border pt-3">
              <p className="text-sm font-semibold text-navy">Đang dùng ở {d.usage.length} quảng cáo</p>
              <ul className="mt-1 space-y-1 text-xs text-muted">
                {d.usage.slice(0, 5).map((u) => <li key={u.id} className="flex items-center gap-1.5"><PlatformIcon provider={u.provider} size={14} />{u.campaign_name} · {u.name}</li>)}
              </ul>
            </div>
          ) : null}
        </Card>
        <Card title="Kiểm tra claim" icon={<ShieldCheck className="h-5 w-5" />} subtitle={`Kiểm tra phiên bản hiện tại v${d.current_version}${dirty ? " (chưa gồm thay đổi chưa lưu)" : ""}`}>
          <PreflightList checks={d.checks} />
          <div className={`mt-3 flex items-start gap-3 rounded-lg border px-4 py-3 ${errors.length ? "border-danger/30 bg-danger-soft" : "border-success/30 bg-success-soft"}`}>
            {errors.length ? <X className="mt-0.5 h-6 w-6 text-danger" aria-hidden /> : <Check className="mt-0.5 h-6 w-6 text-success" aria-hidden />}
            <div>
              <p className={`font-semibold ${errors.length ? "text-danger" : "text-success"}`}>{errors.length ? `${errors.length} mục chặn duyệt` : "Tất cả claim và quyền hợp lệ"}</p>
              <p className="text-xs text-muted">{d.check_summary.warnings ? `${d.check_summary.warnings} cảnh báo cần xem. ` : ""}Bộ lọc nội bộ sơ bộ, không thay xét duyệt của nền tảng.</p>
            </div>
          </div>
          <Button className="mt-3 w-full" variant="primary" icon={<RefreshCw className="h-4 w-4" />} onClick={reload}>Kiểm tra lại</Button>
        </Card>
      </div>
      <Card
        className="mt-5"
        title="Lịch sử phiên bản"
        icon={<History className="h-5 w-5" />}
        subtitle={d.four_eyes_note}
        actions={
          <>
            <Button icon={<Send className="h-4 w-4" />} loading={submit.pending} disabledReason={dirty ? "Lưu thay đổi trước khi gửi duyệt" : d.can.submit_reason} onClick={async () => {
              const r = await submit.run();
              if (r) { toast.push({ tone: r.blocking.length ? "warning" : "success", title: "Đã gửi duyệt", detail: r.blocking.length ? `Còn ${r.blocking.length} lỗi chặn: người duyệt sẽ không duyệt được tới khi sửa` : undefined }); reload(); }
              else if (submit.error) toast.push({ tone: "danger", title: "Không gửi duyệt được", detail: submit.error.message });
            }}>Gửi duyệt</Button>
            <Button variant="danger" icon={<X className="h-4 w-4" />} disabledReason={d.can.reject_reason} onClick={() => setReject(true)}>Từ chối</Button>
            <Button variant="primary" icon={<Check className="h-4 w-4" />} disabledReason={dirty ? "Có thay đổi chưa lưu" : d.can.approve_reason} onClick={() => setApproveOpen(true)}>Duyệt phiên bản</Button>
          </>
        }
      >
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-sm">
            <thead className="bg-table-head text-left text-navy">
              <tr><th className="px-3 py-2">Phiên bản</th><th className="px-3 py-2">Cập nhật</th><th className="px-3 py-2">Người thực hiện</th><th className="px-3 py-2">Thay đổi chính</th><th className="px-3 py-2">Kết quả kiểm tra</th><th className="px-3 py-2">Trạng thái</th></tr>
            </thead>
            <tbody className="divide-y divide-border">
              {d.versions.map((v) => (
                <tr key={v.id} className={viewNo === v.version_no ? "bg-primary-soft/50" : undefined}>
                  <td className="px-3 py-2">
                    <label className="inline-flex items-center gap-2">
                      <input type="radio" name="ver" checked={viewNo === v.version_no} onChange={() => setViewNo(v.version_no)} className="accent-[var(--color-primary)]" />
                      <b>v{v.version_no}</b>{v.is_current ? <StatusBadge tone="info" icon={false}>hiện tại</StatusBadge> : null}{v.is_approved_version ? <StatusBadge tone="success" icon={false}>bản duyệt</StatusBadge> : null}
                    </label>
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">{dateTime(v.created_at)}</td>
                  <td className="px-3 py-2">{v.created_by_name ?? v.created_by}{v.approved_by_name ? <span className="block text-xs text-muted">Duyệt: {v.approved_by_name} · {dateTime(v.approved_at)}</span> : null}</td>
                  <td className="px-3 py-2">{v.changes.join("; ")}<span className="block font-mono text-[11px] text-muted" title="Content hash">#{v.content_hash.slice(0, 12)}</span></td>
                  <td className="px-3 py-2">{v.check_summary.ok ? <span className="inline-flex items-center gap-1 text-success"><Check className="h-4 w-4" aria-hidden />Hợp lệ</span> : <span className="inline-flex items-center gap-1 text-danger"><X className="h-4 w-4" aria-hidden />{v.check_summary.errors} lỗi</span>}{v.check_summary.warnings ? <span className="block text-xs text-warning">{v.check_summary.warnings} cảnh báo</span> : null}</td>
                  <td className="px-3 py-2"><CreativeStatusBadge status={v.state} label={v.state_label} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-2 inline-flex items-center gap-1 text-xs text-muted"><FileClock className="h-3.5 w-3.5" aria-hidden />Phiên bản đã duyệt không bị ghi đè; sửa bất kỳ ký tự nào cũng tạo phiên bản nháp mới cần duyệt lại.</p>
      </Card>
      <ConfirmDialog
        open={approveOpen}
        onClose={() => setApproveOpen(false)}
        title={`Duyệt phiên bản v${d.current_version}`}
        confirmLabel="Duyệt phiên bản này"
        loading={approve.pending}
        description={<div className="space-y-2"><p>Phê duyệt gắn với mã nội dung <code className="rounded bg-subtle px-1">#{cur?.content_hash.slice(0, 12)}</code>. Nếu nội dung đổi sau khi duyệt, phê duyệt này không áp dụng cho bản mới.</p>{d.check_summary.warnings ? <Notice tone="warning">{d.check_summary.warnings} cảnh báo cần lưu ý (ví dụ con số chưa có nguồn).</Notice> : null}</div>}
        onConfirm={async () => {
          const r = await approve.run();
          setApproveOpen(false);
          if (r) { toast.push({ tone: "success", title: `Đã duyệt v${d.current_version}` }); reload(); }
          else if (approve.error) toast.push({ tone: "danger", title: "Không duyệt được", detail: approve.error.message });
        }}
      />
      <ConfirmDialog
        open={reject}
        onClose={() => setReject(false)}
        title={`Từ chối phiên bản v${d.current_version}`}
        confirmLabel="Từ chối"
        tone="danger"
        requireReason
        loading={rej.pending}
        onConfirm={async (reason) => {
          const r = await rej.run(reason);
          setReject(false);
          if (r) { toast.push({ tone: "info", title: "Đã từ chối phiên bản" }); reload(); }
          else if (rej.error) toast.push({ tone: "danger", title: "Không từ chối được", detail: rej.error.message });
        }}
      />
    </>
  );
}
