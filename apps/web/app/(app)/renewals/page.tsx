"use client";
/**
 * M25 Tái mua và gia hạn: ngày hết hạn, quyền lợi, tín hiệu nhu cầu, lịch sử hỗ trợ, cơ hội mới, tránh liên hệ.
 * Tái mua tạo cơ hội MỚI gắn cơ hội gốc (POST /renewals); không tăng giá trị cơ hội cũ. Kiểm tra từ chối liên hệ và sự cố hỗ trợ.
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CheckCircle2, RefreshCcw, ShieldAlert } from "lucide-react";
import { Button, Card, DataTable, Field, Input, Notice, Select, StatusBadge, Textarea, useToast, type Column } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { EmptyHint, Money, StatTile, type MemberLite } from "@/components/common";
import { api, useAction, useApi, useUrlState } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";
import { dmy } from "@/lib/format";
import { CHANNELS, PURPOSES, fieldErr, fromLocalInput } from "@/components/g2-common";

interface Item {
  id: string; customer: { id: string; code: string; display_name: string; kind_label: string; owner: MemberLite | null; link: string }; product: { id: string; name: string }; benefits: string[]; starts_on: string | null; ends_on: string; days_left: number; status: string; source_system: string;
  original_opportunity: { id: string; code: string; name: string; agreed_amount: string | null; currency: string; closed_at: string | null; link: string } | null; original_hidden: boolean;
  renewal_opportunity: { id: string; code: string; amount: string | null; link: string } | null;
  signals: { key: string; label: string; tone: "info" | "warning" | "success" }[];
  support: { open: { id: string; code: string; subject: string; severity: string; status: string; blocks_upsell: boolean }[]; resolved_count: number; blocked: boolean; state: "blocked" | "supporting" | "stable" };
  contact_check: { contact_id: string | null; phone_care: { allowed: boolean; reason: string | null; consent_status: string }; email_marketing: { allowed: boolean; reason: string | null; consent_status: string } };
  action: { key: string; label: string; disabled_reason: string | null };
}
interface Data { items: Item[]; summary: { total: number; blocked: number; ready: number; with_renewal: number; expired: number }; window: { from: string; to: string; today: string } }
interface Ref { products: { id: string; name: string; price: string | null }[] }

const SUPPORT_UI: Record<string, { label: string; tone: "danger" | "info" | "success" }> = { blocked: { label: "Yêu cầu đang mở", tone: "danger" }, supporting: { label: "Đang hỗ trợ", tone: "info" }, stable: { label: "Ổn định", tone: "success" } };

function nextMorning(today: string): string {
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return `${d.toISOString().slice(0, 10)}T09:00`;
}

export default function RenewalsPage() {
  const router = useRouter();
  const toast = useToast();
  const { can, session } = useSession();
  const [f, setF] = useUrlState({ window: "90", owner: "all", sel: "" });
  const state = useApi<Data>(session?.current && can("customer.read") ? `/renewals?window_days=${f.window}&owner=${f.owner}` : null);
  const ref = useApi<Ref>("/reference");
  useRealtime(["customer.updated", "opportunity.updated"], () => state.reload());
  const sel = state.data?.items.find((i) => i.id === f.sel) ?? state.data?.items.find((i) => i.action.key === "create_renewal") ?? state.data?.items[0] ?? null;
  const [form, setForm] = React.useState({ product_id: "", amount: "", reason: "", next_action: "Gọi tư vấn gia hạn", due: "", channel: "phone", purpose: "care" });
  React.useEffect(() => {
    if (!sel) return;
    const price = ref.data?.products.find((p) => p.id === sel.product.id)?.price;
    setForm((x) => ({ ...x, product_id: sel.product.id, amount: price ? String(Number(price)) : "", reason: `Gia hạn ${sel.product.name} trước ${dmy(sel.ends_on)}`, due: x.due || nextMorning(state.data?.window.today ?? sel.ends_on) }));
  }, [sel?.id, ref.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const create = useAction(async (key) => {
    const r = await api.post<{ opportunity_id: string; code: string }>("/renewals", { original_opportunity_id: sel!.original_opportunity!.id, product_id: form.product_id, reason: form.reason, amount: form.amount || null, next_action: form.next_action, next_action_due_at: fromLocalInput(form.due), contact_channel: form.channel, contact_purpose: form.purpose }, key);
    toast.push({ tone: "success", title: `Đã tạo cơ hội tái mua ${r.data.code}`, detail: "Cơ hội gốc giữ nguyên, không đổi giá trị." });
    state.reload();
    router.push(`/opportunities/${r.data.opportunity_id}`);
  }, { silent: true });

  if (session?.current && !can("customer.read")) return <div><PageHeader code="M25" title="Tái mua và gia hạn" /><Notice tone="warning" title="Vai trò của bạn không có quyền xem hồ sơ khách hàng" /></div>;

  const columns: Column<Item>[] = [
    { key: "customer", header: "Khách", sticky: true, cell: (r) => <span><Link href={r.customer.link} className="font-semibold text-navy hover:text-primary">{r.customer.display_name}</Link><span className="block text-xs text-muted">{r.customer.code} · {r.customer.owner?.display_name ?? "Chưa có người phụ trách"}</span></span> },
    { key: "product", header: "Quyền lợi", cell: (r) => <span><span className="block text-navy">{r.product.name}</span><span className="text-xs text-muted">hết hạn {dmy(r.ends_on)}</span></span> },
    { key: "signals", header: "Tín hiệu", cell: (r) => <span className="flex max-w-[260px] flex-col gap-1">{r.signals.map((s) => <StatusBadge key={s.key} tone={s.tone}>{s.label}</StatusBadge>)}</span> },
    { key: "origin", header: "Giao dịch gốc", cell: (r) => r.original_opportunity ? <Link href={r.original_opportunity.link} className="text-primary hover:underline">{r.original_opportunity.code}</Link> : <span className="text-xs text-muted">{r.original_hidden ? "Ngoài phạm vi của bạn" : "Chưa có trong CRM"}</span> },
    { key: "support", header: "CSKH", cell: (r) => <StatusBadge tone={SUPPORT_UI[r.support.state].tone}>{SUPPORT_UI[r.support.state].label}</StatusBadge> },
    { key: "action", header: "Hành động", cell: (r) => r.renewal_opportunity ? <Link href={r.renewal_opportunity.link} className="text-sm text-primary hover:underline">Kiểm tra {r.renewal_opportunity.code}</Link> : <span className={`text-sm ${r.action.disabled_reason ? "text-muted" : "font-semibold text-navy"}`} title={r.action.disabled_reason ?? undefined}>{r.action.label}</span> }
  ];

  return (
    <div>
      <PageHeader code="M25" title="Tái mua và gia hạn" subtitle="Ngày hết hạn · Theo quyền và phạm vi được cấp" actions={
        <Button variant="primary" icon={<RefreshCcw className="h-4 w-4" />} loading={create.pending} disabledReason={!sel ? "Chọn khách trong danh sách" : sel.action.key !== "create_renewal" ? sel.action.disabled_reason ?? "Không đủ điều kiện" : !can("opportunity.edit") ? "Bạn không có quyền tạo cơ hội" : form.reason.trim().length < 5 ? "Nhập lý do tái mua" : !form.due ? "Chọn hạn bước tiếp" : null} onClick={() => create.run()}>Tạo cơ hội tái mua</Button>
      } />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Select aria-label="Khoảng thời gian" className="w-auto" value={f.window} onChange={(e) => setF({ window: e.target.value })}><option value="30">Hết hạn trong 30 ngày</option><option value="60">Hết hạn trong 60 ngày</option><option value="90">Hết hạn trong 90 ngày</option><option value="180">Hết hạn trong 180 ngày</option></Select>
        <Select aria-label="Người phụ trách" className="w-auto" value={f.owner} onChange={(e) => setF({ owner: e.target.value })}><option value="all">Mọi khách tôi được xem</option><option value="me">Khách tôi phụ trách</option></Select>
      </div>
      <ApiState state={state}>
        {(d) => (
          <div className="space-y-5">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <StatTile label="Cần xem xét" value={d.summary.total} hint={`${dmy(d.window.from)} đến ${dmy(d.window.to)}`} />
              <StatTile label="Sẵn sàng tạo cơ hội" value={d.summary.ready} tone="good" icon={<CheckCircle2 className="h-5 w-5" />} />
              <StatTile label="Bị chặn do hỗ trợ" value={d.summary.blocked} tone={d.summary.blocked ? "warn" : "neutral"} icon={<ShieldAlert className="h-5 w-5" />} />
              <StatTile label="Đã có cơ hội tái mua" value={d.summary.with_renewal} />
            </div>
            <MetaBar meta={state.meta} onRefresh={state.reload} />
            <Card title="Khách cần xem xét tái mua" bodyClassName="p-0 sm:p-5">
              <DataTable caption="Khách cần xem xét tái mua" columns={columns} rows={d.items} rowKey={(r) => r.id} onRowClick={(r) => setF({ sel: r.id })} selected={sel ? [sel.id] : []}
                empty={<EmptyHint icon={<RefreshCcw className="h-6 w-6" />} title="Không có quyền lợi sắp hết hạn trong phạm vi bạn được xem" />}
                mobileCard={(r) => <div><p className="font-semibold text-navy">{r.customer.display_name}</p><p className="text-sm text-muted">{r.product.name} · hết hạn {dmy(r.ends_on)}</p><div className="mt-1 flex flex-wrap gap-1"><StatusBadge tone={SUPPORT_UI[r.support.state].tone}>{SUPPORT_UI[r.support.state].label}</StatusBadge><StatusBadge tone="neutral">{r.action.label}</StatusBadge></div></div>} />
            </Card>
            {sel ? (
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                <Card title="Tạo cơ hội có liên kết" subtitle={`${sel.customer.display_name} · ${sel.product.name}`}>
                  <Notice tone="info">Mỗi nhu cầu mới là một cơ hội mới gắn giao dịch gốc{sel.original_opportunity ? ` ${sel.original_opportunity.code}` : ""}. Không tăng giá trị cơ hội cũ.</Notice>
                  {sel.action.disabled_reason ? <div className="mt-3"><Notice tone="warning" title={sel.action.label}>{sel.action.disabled_reason}</Notice></div> : null}
                  {create.error ? <div className="mt-3"><Notice tone="danger" title={create.error.message}>{create.error.code === "CONTACT_SUPPRESSED" ? "Chọn kênh/mục đích khách cho phép." : null}</Notice></div> : null}
                  <div className="mt-4 grid gap-4 sm:grid-cols-2">
                    <Field label="Sản phẩm" htmlFor="rn-prd" error={fieldErr(create.error?.fieldErrors, "product_id")}><Select id="rn-prd" value={form.product_id} onChange={(e) => { const p = ref.data?.products.find((x) => x.id === e.target.value); setForm({ ...form, product_id: e.target.value, amount: p?.price ? String(Number(p.price)) : form.amount }); }}>{(ref.data?.products ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
                    <Field label="Giá trị kỳ vọng trước thuế" htmlFor="rn-amt" hint="Mặc định giá niêm yết hiện hành" error={fieldErr(create.error?.fieldErrors, "amount")}><Input id="rn-amt" inputMode="decimal" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value.replace(/[^\d.]/g, "") })} /></Field>
                    <Field label="Bước tiếp" htmlFor="rn-next" required error={fieldErr(create.error?.fieldErrors, "next_action")}><Input id="rn-next" value={form.next_action} onChange={(e) => setForm({ ...form, next_action: e.target.value })} /></Field>
                    <Field label="Hạn bước tiếp" htmlFor="rn-due" required error={fieldErr(create.error?.fieldErrors, "next_action_due_at")}><Input id="rn-due" type="datetime-local" value={form.due} onChange={(e) => setForm({ ...form, due: e.target.value })} /></Field>
                    <Field label="Kênh liên hệ dự kiến" htmlFor="rn-ch"><Select id="rn-ch" value={form.channel} onChange={(e) => setForm({ ...form, channel: e.target.value })}>{CHANNELS.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}</Select></Field>
                    <Field label="Mục đích" htmlFor="rn-pu"><Select id="rn-pu" value={form.purpose} onChange={(e) => setForm({ ...form, purpose: e.target.value })}>{PURPOSES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}</Select></Field>
                  </div>
                  <Field label="Lý do / nhu cầu" htmlFor="rn-reason" className="mt-4" required error={fieldErr(create.error?.fieldErrors, "reason")}><Textarea id="rn-reason" rows={2} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} /></Field>
                  {sel.original_opportunity ? <p className="mt-3 text-xs text-muted">Giao dịch gốc {sel.original_opportunity.code}: <Money value={sel.original_opportunity.agreed_amount} currency={sel.original_opportunity.currency} /> (giữ nguyên)</p> : null}
                </Card>
                <Card title="Kiểm tra trước khi liên hệ">
                  <ul className="divide-y divide-border">
                    <li className="py-3"><p className="font-semibold text-navy">Quyền liên hệ theo kênh và mục đích</p><p className="text-xs text-muted">Bắt buộc kiểm tra lại lúc gửi</p>
                      <div className="mt-2 flex flex-wrap gap-2 text-sm">
                        <span>Gọi chăm sóc: <StatusBadge tone={sel.contact_check.phone_care.allowed ? "success" : "danger"} title={sel.contact_check.phone_care.reason ?? undefined}>{sel.contact_check.phone_care.allowed ? "Được phép" : "Không được phép"}</StatusBadge></span>
                        <span>Email tiếp thị: <StatusBadge tone={sel.contact_check.email_marketing.allowed ? "success" : "danger"} title={sel.contact_check.email_marketing.reason ?? undefined}>{sel.contact_check.email_marketing.allowed ? "Được phép" : "Không được phép"}</StatusBadge></span>
                      </div>
                      {!sel.contact_check.email_marketing.allowed && sel.contact_check.email_marketing.reason ? <p className="mt-1 text-xs text-muted">{sel.contact_check.email_marketing.reason}</p> : null}
                    </li>
                    <li className="py-3"><p className="font-semibold text-navy">Sự cố khách hàng chưa xử lý</p><p className="text-xs text-muted">Theo chính sách CSKH</p>
                      {sel.support.open.length ? <ul className="mt-2 space-y-1 text-sm">{sel.support.open.map((s) => <li key={s.id}>{s.code} · {s.subject} {s.blocks_upsell ? <StatusBadge tone="danger">Chặn bán thêm</StatusBadge> : <StatusBadge tone="info">Không chặn</StatusBadge>}</li>)}</ul> : <p className="mt-2 text-sm text-success">Không có sự cố đang mở{sel.support.resolved_count ? ` · đã xử lý ${sel.support.resolved_count} yêu cầu` : ""}</p>}
                    </li>
                    <li className="py-3"><p className="font-semibold text-navy">Quyền lợi</p><p className="text-sm text-text">{sel.product.name}: {sel.starts_on ? dmy(sel.starts_on) : "?"} đến {dmy(sel.ends_on)} · nguồn {sel.source_system}</p>{sel.benefits.length ? <p className="text-xs text-muted">{sel.benefits.join(" · ")}</p> : null}</li>
                  </ul>
                </Card>
              </div>
            ) : null}
          </div>
        )}
      </ApiState>
    </div>
  );
}
