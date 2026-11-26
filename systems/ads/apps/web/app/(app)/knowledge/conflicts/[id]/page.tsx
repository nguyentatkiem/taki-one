"use client";
/**
 * S24 Giải quyết mâu thuẫn tri thức (UI_24). So sánh hai nguồn (giá trị, ngày hiệu lực, file gốc, đoạn nguồn, người cung cấp),
 * chọn thông tin đúng + lý do + ngày áp dụng, xử lý nguồn còn lại; lưu tạo phiên bản và cảnh báo mẫu phụ thuộc kiểm tra lại.
 * Không cho giữ hai mức giá cùng khoảng hiệu lực cho cùng SKU khi không có điều kiện phân biệt.
 */
import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { AlertTriangle, CalendarDays, CheckCircle2, Clock, ExternalLink, FileText, GitCompareArrows, Hash, Layers, Mail, Paperclip, Phone, Plus, Scale, ShieldCheck, Tag, User } from "lucide-react";
import { AuditTimeline, Button, Card, Field, Input, KeyValue, LineChart, Modal, Notice, StatusBadge, Textarea, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { CONFLICT_TONE, ClaimStatusBadge, DocumentDrawer, fmtBytes, fmtDay, useToday, type ClaimItem } from "@/components/groupA";
import { api, useAction, useApi, type ApiError } from "@/lib/api";
import { dateTime, money, moneyFull } from "@/lib/format";
import { useSession } from "@/lib/session";

interface ConflictClaim extends ClaimItem {
  label: string;
  document: null | { id: string; title: string; mime: string; type_label: string; size_bytes: number; state: string; source_uri: string | null; effective_from: string | null; expires_at: string | null; revoked_at: string | null; created_at: string; has_file: boolean; uploaded_by: { name: string; email: string; phone_masked: string | null } | null };
}
interface ConflictDetail {
  id: string; subject: string; impact_scope: string; state: string; state_label: string; severity_label: string; created_at: string; updated_at: string; version: number;
  resolution: null | { chosen_claim_id: string; chosen_value: string; other_action: string; reason: string; effective_at: string; distinction: string | null; product_version_id: string | null; alert_id: string | null };
  resolved_by_name: string | null; resolved_at: string | null; today: string;
  claims: ConflictClaim[];
  product: null | { id: string; name: string; sku: string; price_minor: string; currency: string; current_version: number; versions: { id: string; version_no: number; effective_at: string; price_minor: string | null; reason: string | null; verified_by_name: string | null; created_at: string }[] };
  impact: { creatives: { version_id: string; creative_id: string; name: string; version_no: number; is_current: boolean; state: string; creative_status: string; uses_claims: string[] }[]; offers: { id: string; name: string; status: string; start_at: string; end_at: string; uses_claims: string[] }[]; blocks_publish: boolean };
  timeline: { at: string | null; title: string; detail: string; actor: string | null; done: boolean }[];
  can_resolve_reason: string | null;
  can_request_info_reason: string | null;
}

const VERSION_STATE: Record<string, string> = { draft: "Nháp", in_review: "Chờ duyệt", approved: "Đã duyệt", rejected: "Bị từ chối" };
const OFFER_STATUS: Record<string, string> = { draft: "Nháp", active: "Đã phát hành", expired: "Hết hạn", archived: "Lưu trữ" };
const ACTION_LABEL: Record<string, string> = { expire: "Nguồn còn lại hết hiệu lực từ ngày áp dụng", reject: "Từ chối nguồn còn lại", keep_both: "Giữ cả hai với điều kiện phân biệt" };

function errMsg(e: ApiError | null) {
  if (!e) return null;
  const fe = e.fieldErrors ? Object.values(e.fieldErrors).join("; ") : "";
  return fe && !e.message.includes(fe) ? `${e.message} (${fe})` : e.message;
}

export default function ConflictPage() {
  const { id } = useParams<{ id: string }>();
  const state = useApi<ConflictDetail>(`/knowledge/conflicts/${id}`);
  const { can } = useSession();
  const [doc, setDoc] = React.useState<string | null>(null);
  return (
    <>
      <PageHeader
        title="Giải quyết mâu thuẫn tri thức"
        breadcrumb={[{ href: "/knowledge", label: "Bộ não doanh nghiệp" }, { href: `/knowledge/conflicts/${id}`, label: `Mâu thuẫn ${id}` }]}
        badges={state.data ? <StatusBadge tone={CONFLICT_TONE[state.data.state] ?? "neutral"}>{state.data.state_label}</StatusBadge> : null}
        actions={<span className="inline-flex h-10 items-center gap-2 rounded-md border border-border-strong bg-surface px-3 text-sm"><User className="h-4 w-4 text-muted" aria-hidden />Vai trò: <b className="text-navy">{can("knowledge.verify") ? "Người xác minh" : "Chỉ xem"}</b></span>}
      />
      <div className="mb-3"><MetaBar meta={state.meta} onRefresh={state.reload} /></div>
      <ApiState state={state} skeletonRows={10}>
        {(d) => <ConflictBody d={d} reload={state.reload} openDoc={setDoc} />}
      </ApiState>
      <DocumentDrawer docId={doc} onClose={() => setDoc(null)} />
    </>
  );
}

function ConflictBody({ d, reload, openDoc }: { d: ConflictDetail; reload: () => void; openDoc: (id: string) => void }) {
  const toast = useToast();
  const today = useToday();
  const [chosen, setChosen] = React.useState<string>("");
  const [action, setAction] = React.useState<"expire" | "reject" | "keep_both">("expire");
  const [effective, setEffective] = React.useState(d.today || today);
  const [reason, setReason] = React.useState("");
  const [distinction, setDistinction] = React.useState("");
  const [infoOpen, setInfoOpen] = React.useState(false);
  const chosenClaim = d.claims.find((c) => c.id === chosen) ?? null;
  const resolve = useAction(async (key: string) => (await api.post<{ product_version_id: string | null; alert_id: string | null; dependent_creatives: number; dependent_offers: number }>(`/knowledge/conflicts/${d.id}/resolve`, { version: d.version, chosen_claim_id: chosen, reason: reason.trim(), effective_at: effective, other_action: action, distinction: action === "keep_both" ? distinction.trim() : undefined }, key)).data);
  const resolved = d.state === "resolved";
  const outOfRange = chosenClaim && (effective < (chosenClaim.valid_from ?? "") || (chosenClaim.valid_until !== null && effective > chosenClaim.valid_until));
  const why = d.can_resolve_reason ?? (!chosen ? "Chọn thông tin đúng" : !effective ? "Chọn ngày áp dụng" : outOfRange ? "Ngày áp dụng nằm ngoài khoảng hiệu lực của nguồn được chọn" : reason.trim().length < 10 ? "Lý do lựa chọn tối thiểu 10 ký tự" : action === "keep_both" && distinction.trim().length < 10 ? "Giữ cả hai mức giá cùng khoảng hiệu lực cần điều kiện phân biệt (tối thiểu 10 ký tự)" : null);
  const amounts = d.claims.filter((c) => c.amount_minor);
  const priceChart = amounts.length >= 2 ? buildPriceChart(d.claims, d.today) : null;

  return (
    <div className="space-y-5">
      <Card bodyClassName="p-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-5">
          <Summary icon={<Tag className="h-5 w-5" />} label="Chủ đề tri thức" value={d.subject} wide />
          <Summary icon={<Layers className="h-5 w-5" />} label="Trạng thái" value={<StatusBadge tone={CONFLICT_TONE[d.state] ?? "neutral"}>{d.state_label}</StatusBadge>} />
          <Summary icon={<CalendarDays className="h-5 w-5" />} label="Ngày phát hiện" value={dateTime(d.created_at)} />
          <Summary icon={<GitCompareArrows className="h-5 w-5" />} label="Mức độ" value={<StatusBadge tone={resolved ? "neutral" : "danger"}>{d.severity_label}</StatusBadge>} />
          <Summary icon={<Hash className="h-5 w-5" />} label="Mã mâu thuẫn" value={d.id} />
        </div>
        <p className="mt-3 text-xs text-muted">Phạm vi ảnh hưởng: {d.impact_scope}</p>
      </Card>

      {d.impact.blocks_publish ? <Notice tone="danger" title="Đang chặn xuất bản nội dung phụ thuộc">Mẫu quảng cáo và ưu đãi dùng các claim này không thể xuất bản cho tới khi mâu thuẫn được giải quyết. Báo cáo không bị ảnh hưởng.</Notice> : null}

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
        <Card className="xl:col-span-2" title="So sánh các nguồn thông tin" icon={<Scale className="h-5 w-5" />}>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {d.claims.map((c) => (
              <section key={c.id} aria-label={c.label} className={`rounded-lg border p-4 ${chosen === c.id ? "border-primary ring-2 ring-primary/20" : "border-border"}`}>
                <header className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="flex items-center gap-2 font-bold text-navy"><FileText className="h-5 w-5 text-primary" aria-hidden />{c.label}</h3>
                  <ClaimStatusBadge status={c.status} />
                </header>
                <dl className="mt-3 space-y-3 text-sm">
                  <div className="flex items-center justify-between gap-3">
                    <dt className="text-muted">Giá trị</dt>
                    <dd className="rounded-md bg-danger-soft px-3 py-1.5 text-xl font-bold text-danger tabular-nums">{c.amount_minor ? money(c.amount_minor) : c.value}</dd>
                  </div>
                  {c.amount_minor ? <div className="flex justify-between gap-3"><dt className="text-muted">Giá đầy đủ</dt><dd className="font-semibold">{moneyFull(c.amount_minor)}</dd></div> : null}
                  <div className="flex justify-between gap-3"><dt className="text-muted">Ngày hiệu lực</dt><dd className="text-right font-semibold">{fmtDay(c.valid_from)}{c.valid_until ? ` → ${fmtDay(c.valid_until)}` : " trở đi"}</dd></div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-muted">File gốc</dt>
                    <dd className="text-right">
                      {c.document ? <><span className="inline-flex items-center gap-1 font-semibold text-primary"><Paperclip className="h-3.5 w-3.5" aria-hidden />{c.document.title}</span><span className="block text-xs text-muted">{c.document.type_label} · {fmtBytes(c.document.size_bytes)}{c.document.revoked_at ? " · đã thu hồi" : ""}</span></> : "Không tìm thấy"}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-3"><dt className="text-muted">Đoạn nguồn</dt><dd className="max-w-[240px] text-right text-[13px]">{c.source_span}</dd></div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-muted">Người cung cấp</dt>
                    <dd className="text-right text-[13px]">
                      {c.document?.uploaded_by ? (
                        <>
                          <span className="flex items-center justify-end gap-1.5 font-semibold text-navy"><User className="h-3.5 w-3.5" aria-hidden />{c.document.uploaded_by.name}</span>
                          <span className="flex items-center justify-end gap-1.5 text-muted"><Mail className="h-3.5 w-3.5" aria-hidden />{c.document.uploaded_by.email}</span>
                          {c.document.uploaded_by.phone_masked ? <span className="flex items-center justify-end gap-1.5 text-muted"><Phone className="h-3.5 w-3.5" aria-hidden />{c.document.uploaded_by.phone_masked}</span> : null}
                        </>
                      ) : "Không rõ"}
                    </dd>
                  </div>
                  {c.condition_note ? <div className="flex justify-between gap-3"><dt className="text-muted">Điều kiện</dt><dd className="text-right">{c.condition_note}</dd></div> : null}
                </dl>
                <div className="mt-4 [&>span]:flex [&>span]:w-full"><Button className="w-full" icon={<ExternalLink className="h-4 w-4" />} onClick={() => c.document && openDoc(c.document.id)} disabledReason={c.document ? null : "Không tìm thấy tài liệu nguồn"}>Mở nguồn</Button></div>
              </section>
            ))}
          </div>
        </Card>

        <Card title="Xác minh và xử lý" icon={<ShieldCheck className="h-5 w-5" />}>
          {resolved && d.resolution ? (
            <div className="space-y-3 text-sm">
              <Notice tone="success" title="Đã giải quyết và lưu phiên bản">Chọn {d.resolution.chosen_value}, áp dụng từ {fmtDay(d.resolution.effective_at)}.</Notice>
              <KeyValue items={[
                { label: "Người xác minh", value: d.resolved_by_name ?? "N/A" },
                { label: "Thời điểm", value: dateTime(d.resolved_at) },
                { label: "Nguồn còn lại", value: ACTION_LABEL[d.resolution.other_action] ?? d.resolution.other_action },
                ...(d.resolution.distinction ? [{ label: "Điều kiện phân biệt", value: d.resolution.distinction }] : []),
                { label: "Phiên bản giá mới", value: d.resolution.product_version_id ?? "Không áp dụng" }
              ]} />
              <p className="rounded-md bg-subtle px-3 py-2">Lý do: {d.resolution.reason}</p>
              {d.resolution.alert_id ? <Link href={`/alerts?id=${d.resolution.alert_id}`} className="font-semibold text-primary hover:underline">Xem cảnh báo kiểm tra lại mẫu phụ thuộc</Link> : null}
            </div>
          ) : (
            <form className="space-y-4" onSubmit={(e) => e.preventDefault()}>
              {d.state === "needs_info" ? <Notice tone="warning">Đã yêu cầu bổ sung thông tin. Vẫn có thể xác nhận khi đã đủ căn cứ.</Notice> : null}
              <fieldset>
                <legend className="mb-2 text-sm font-semibold text-navy">Chọn thông tin đúng</legend>
                <div className="space-y-2">
                  {d.claims.map((c) => (
                    <label key={c.id} className={`flex cursor-pointer items-center gap-3 rounded-md border px-3 py-2.5 text-sm ${chosen === c.id ? "border-primary bg-primary-soft" : "border-border"}`}>
                      <input type="radio" name="chosen" value={c.id} checked={chosen === c.id} onChange={() => setChosen(c.id)} className="h-4 w-4 accent-[var(--color-primary)]" disabled={Boolean(d.can_resolve_reason)} />
                      <span>Sử dụng <b>{c.amount_minor ? money(c.amount_minor) : c.value}</b> ({c.label})</span>
                    </label>
                  ))}
                </div>
              </fieldset>
              <fieldset>
                <legend className="mb-2 text-sm font-semibold text-navy">Xử lý nguồn còn lại</legend>
                <div className="space-y-1.5 text-sm">
                  {(["expire", "reject", "keep_both"] as const).map((k) => (
                    <label key={k} className="flex items-center gap-2"><input type="radio" name="action" checked={action === k} onChange={() => setAction(k)} className="h-4 w-4 accent-[var(--color-primary)]" disabled={Boolean(d.can_resolve_reason)} />{ACTION_LABEL[k]}</label>
                  ))}
                </div>
              </fieldset>
              {action === "keep_both" ? (
                <Field label="Điều kiện phân biệt" required htmlFor="cf-dist" hint="Ví dụ: 5,9 triệu cho học viên cũ đăng ký lại, 6 triệu cho khách mới" error={resolve.error?.fieldErrors?.distinction}>
                  <Textarea id="cf-dist" rows={2} maxLength={300} value={distinction} onChange={(e) => setDistinction(e.target.value)} />
                </Field>
              ) : null}
              <Field label="Ngày áp dụng" required htmlFor="cf-eff" hint={chosenClaim ? `Trong khoảng ${fmtDay(chosenClaim.valid_from)}${chosenClaim.valid_until ? ` đến ${fmtDay(chosenClaim.valid_until)}` : " trở đi"}` : undefined} error={resolve.error?.fieldErrors?.effective_at}>
                <Input id="cf-eff" type="date" value={effective} onChange={(e) => setEffective(e.target.value)} disabled={Boolean(d.can_resolve_reason)} />
              </Field>
              <Field label="Lý do lựa chọn" required htmlFor="cf-reason" hint={`${reason.length}/300`} error={resolve.error?.fieldErrors?.reason}>
                <Textarea id="cf-reason" rows={4} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} disabled={Boolean(d.can_resolve_reason)} />
              </Field>
              {resolve.error ? <Notice tone="danger">{errMsg(resolve.error)}</Notice> : null}
              <div className="[&>span]:flex [&>span]:w-full"><Button type="button" variant="primary" className="w-full" icon={<CheckCircle2 className="h-4 w-4" />} loading={resolve.pending} disabledReason={why} onClick={async () => {
                const r = await resolve.run();
                if (r) {
                  toast.push({ tone: "success", title: "Đã xác nhận nguồn và lưu phiên bản", detail: `${r.product_version_id ? "Tạo phiên bản giá sản phẩm mới. " : ""}${r.dependent_creatives + r.dependent_offers ? `${r.dependent_creatives} mẫu và ${r.dependent_offers} ưu đãi phụ thuộc được đánh dấu cần kiểm tra lại.` : ""}` });
                  reload();
                }
              }}>Xác nhận nguồn và lưu phiên bản</Button></div>
              <div className="[&>span]:flex [&>span]:w-full"><Button type="button" className="w-full" icon={<Plus className="h-4 w-4" />} onClick={() => setInfoOpen(true)} disabledReason={d.can_request_info_reason}>Yêu cầu bổ sung</Button></div>
              <p className="text-xs text-muted">Lưu sẽ tạo phiên bản mới cho claim (lịch sử cũ giữ nguyên), tạo phiên bản giá sản phẩm nếu là giá, và tạo cảnh báo để mẫu phụ thuộc kiểm tra lại.</p>
            </form>
          )}
        </Card>
      </div>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
        <Card title="Lịch sử biến động giá (theo nguồn)" icon={<Clock className="h-5 w-5" />} subtitle="Mỗi đường là một nguồn, kéo dài trong khoảng hiệu lực của nguồn đó">
          {priceChart ? (
            <LineChart height={220} labels={priceChart.labels} yLabel="Triệu đồng" yFormat={(v) => (v / 1_000_000).toLocaleString("vi-VN", { maximumFractionDigits: 2 })} series={priceChart.series} summary={priceChart.summary} />
          ) : <p className="text-sm text-muted">Mâu thuẫn này không phải về giá nên không có biểu đồ giá.</p>}
          {d.product ? (
            <div className="mt-4">
              <p className="mb-2 text-sm font-semibold text-navy">Phiên bản giá {d.product.name} ({d.product.sku}) · hiện tại {money(d.product.price_minor)}</p>
              <ul className="space-y-1.5 text-[13px]">
                {d.product.versions.map((v) => (
                  <li key={v.id} className="flex flex-wrap justify-between gap-2 border-b border-border pb-1.5">
                    <span><b className={v.version_no === d.product!.current_version ? "text-primary" : "text-navy"}>v{v.version_no}</b> · {v.price_minor ? money(v.price_minor) : "N/A"} từ {dateTime(v.effective_at)}</span>
                    <span className="text-muted">{v.reason}{v.verified_by_name ? ` · ${v.verified_by_name}` : ""}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </Card>
        <div className="space-y-5">
          <Card title="Tác động" icon={<AlertTriangle className="h-5 w-5" />} subtitle="Nội dung đang dùng các claim trong mâu thuẫn">
            {d.impact.creatives.length || d.impact.offers.length ? (
              <ul className="space-y-2 text-sm">
                {d.impact.creatives.map((c) => (
                  <li key={c.version_id} className="flex flex-wrap items-center justify-between gap-2">
                    <Link href={`/creatives/${c.creative_id}`} className="font-semibold text-navy hover:text-primary">Mẫu {c.name} · v{c.version_no}{c.is_current ? "" : " (phiên bản cũ)"}</Link>
                    <span className="flex items-center gap-1.5 text-xs text-muted">dùng {c.uses_claims.join(", ")}<StatusBadge tone={c.state === "approved" ? "success" : c.state === "rejected" ? "danger" : "pending"}>{VERSION_STATE[c.state] ?? c.state}</StatusBadge></span>
                  </li>
                ))}
                {d.impact.offers.map((o) => (
                  <li key={o.id} className="flex flex-wrap items-center justify-between gap-2">
                    <Link href={`/products`} className="font-semibold text-navy hover:text-primary">Ưu đãi {o.name}</Link>
                    <span className="text-xs text-muted">{OFFER_STATUS[o.status] ?? o.status} · đến {dateTime(o.end_at)}</span>
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-muted">Chưa có mẫu quảng cáo hay ưu đãi nào dùng các claim này.</p>}
          </Card>
          <Card title="Dòng thời gian nguồn gốc tri thức" icon={<Clock className="h-5 w-5" />}>
            <AuditTimeline items={d.timeline.map((t) => ({ at: t.at ? dateTime(t.at) : "Chưa thực hiện", title: t.title, actor: t.actor ?? undefined, detail: t.detail, tone: !t.done ? "warning" : t.title.includes("mâu thuẫn") ? "danger" : t.title.includes("giải quyết") ? "success" : undefined }))} />
          </Card>
        </div>
      </div>
      <RequestInfoModal open={infoOpen} conflict={d} onClose={() => setInfoOpen(false)} onDone={() => { setInfoOpen(false); toast.push({ tone: "success", title: "Đã gửi yêu cầu bổ sung", detail: "Mâu thuẫn chuyển sang trạng thái chờ bổ sung thông tin." }); reload(); }} />
    </div>
  );
}

function Summary({ icon, label, value, wide }: { icon: React.ReactNode; label: string; value: React.ReactNode; wide?: boolean }) {
  return (
    <div className={`flex min-w-0 items-start gap-3 ${wide ? "sm:col-span-2 xl:col-span-1" : ""}`}>
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary-soft text-primary">{icon}</span>
      <div className="min-w-0">
        <p className="text-xs text-muted">{label}</p>
        <div className="mt-0.5 break-words text-sm font-bold text-navy">{value}</div>
      </div>
    </div>
  );
}

function buildPriceChart(claims: ConflictClaim[], today: string) {
  const priced = claims.filter((c) => c.amount_minor && c.valid_from);
  const dates = [...new Set([...priced.map((c) => c.valid_from!), today])].sort();
  const labels = dates.map((x) => `${x.slice(8, 10)}/${x.slice(5, 7)}`);
  const colors = ["#0176D3", "#14B8C4", "#6F4BC3", "#A15C00"];
  const series = priced.map((c, i) => ({
    key: c.id,
    label: `${c.label} (${money(c.amount_minor)})`,
    color: colors[i % colors.length],
    values: dates.map((dt) => (dt >= c.valid_from! && (!c.valid_until || dt <= c.valid_until) ? Number(c.amount_minor) : null))
  }));
  const summary = priced.map((c) => `${c.label}: ${money(c.amount_minor)} từ ${fmtDay(c.valid_from)}${c.valid_until ? ` đến ${fmtDay(c.valid_until)}` : ""}`).join("; ");
  return { labels, series, summary };
}

function RequestInfoModal({ open, conflict, onClose, onDone }: { open: boolean; conflict: ConflictDetail; onClose: () => void; onDone: () => void }) {
  const [msg, setMsg] = React.useState("");
  React.useEffect(() => { if (open) setMsg(""); }, [open]);
  const act = useAction(async (key: string) => (await api.post(`/knowledge/conflicts/${conflict.id}/request-info`, { version: conflict.version, message: msg.trim() }, key)).data);
  return (
    <Modal open={open} onClose={onClose} size="sm" title="Yêu cầu bổ sung thông tin" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={msg.trim().length < 5 ? "Nhập nội dung tối thiểu 5 ký tự" : null} onClick={async () => { const r = await act.run(); if (r) onDone(); }}>Gửi yêu cầu</Button></>}>
      <div className="space-y-3">
        <p className="text-sm">Ghi rõ cần bổ sung gì (ví dụ bảng giá có chữ ký, ngày phê duyệt). Yêu cầu được ghi vào nhật ký mâu thuẫn.</p>
        {act.error ? <Notice tone="danger">{errMsg(act.error)}</Notice> : null}
        <Field label="Nội dung yêu cầu" required htmlFor="ri-msg"><Textarea id="ri-msg" rows={3} maxLength={300} value={msg} onChange={(e) => setMsg(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}
