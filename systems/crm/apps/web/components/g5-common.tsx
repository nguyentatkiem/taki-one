"use client";
/**
 * Thành phần dùng chung của nhóm G5 (thương mại): kiểu dữ liệu API, thanh điều hướng phụ, thẻ tổng hợp giá trị báo giá,
 * khung quyết định phê duyệt (M21 máy tính + M39 điện thoại). Số liệu luôn lấy từ API; null hiển thị "Chưa có dữ liệu".
 */
import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { CheckCircle2, FileText, Package, ReceiptText, ShieldCheck, Tag, XCircle } from "lucide-react";
import { ApprovalDiff, AuditTimeline, Button, Card, ConfirmDialog, KeyValue, Notice, Select, cn, useToast } from "@taki/design-system";
import { Money, PersonLabel, StatusPill, type MemberLite } from "@/components/common";
import { ApiState } from "@/components/page";
import { api, newIdempotencyKey, useAction, useApi, type ApiError } from "@/lib/api";
import { dmy, timeOf } from "@/lib/format";
import { useRealtime } from "@/lib/realtime";
import { useBadges } from "@/components/shell";

// ---------------------------------------------------------------- Kiểu dữ liệu

export interface QuoteLine { id: string; line_no: number; product_id: string; product_version: number; product_name: string; unit: string | null; quantity: string | null; unit_price: string | null; line_discount_pct: string | null; line_discount_amount: string | null; line_subtotal: string | null; line_discount: string | null; order_discount_alloc: string | null; line_net: string | null; tax_state: string; tax_rate: string | null; line_tax: string | null }

export interface QuoteVersion {
  id: string; quote_id: string; version_no: number; status: string; status_label: string; currency: string; order_discount_pct: string | null; order_discount_amount: string | null; subtotal: string | null; discount_total: string | null; discount_pct: string | null;
  net_before_tax: string | null; tax_state: string; tax_amount: string | null; total: string | null; valid_until: string | null; payment_terms: string | null; terms: string | null; discount_reason: string | null; approval_tier: string; approval_tier_label: string; content_hash: string;
  prepared_by: string; submitted_at: string | null; approved_at: string | null; issued_at: string | null; issued_by: string | null; accepted_at: string | null; acceptance_evidence: { kind?: string; note?: string } | null; cancelled_reason: string | null; supersedes_version_id: string | null; created_at: string | null; updated_at: string | null; version: number;
  lines?: QuoteLine[]; approvals?: string[]; expired_due?: boolean;
}

export interface Approval {
  id: string; object_type: string; object_id: string; quote_id: string | null; opportunity_id: string | null; entity_version: number; content_hash: string | null; tier: string; tier_label: string; title: string; summary: Record<string, unknown>; reason: string | null;
  requested_by: string; requested_at: string | null; approver_member_ids: string[]; status: string; status_label: string; decided_by: string | null; decided_at: string | null; decision_reason: string | null; invalidated_reason: string | null; due_at: string | null; version: number;
}

export interface PolicyTier { max_pct: string; approver: string; label: string }
export interface Policy { id: string | null; version: number | null; tiers: PolicyTier[]; is_illustrative: boolean; fallback: boolean }

export interface PaymentDto {
  order_link_id: string; source: string | null; source_label: string | null; order_total: string | null; order_total_source: string | null; currency: string; gross_received: string | null; refunded: string | null; net_received: string | null; outstanding: string | null;
  due_date: string | null; overdue: boolean; cancelled: boolean; aggregate_version: number | null; as_of: string | null; gaps: number[]; completeness: "complete" | "partial" | "no_data"; collection: string; collection_label: string; missing_reason: string | null;
}

export interface Connector { key: string; name: string; status: string; last_sync_at: string | null; last_error: string | null; note: string | null }

// ---------------------------------------------------------------- Gọi lệnh

/**
 * Gửi lệnh POST có Idempotency-Key (một khoá mỗi lần bấm, khoá nút khi đang gửi), báo lỗi bằng toast kèm mã,
 * trả lỗi về cho nơi gọi để hiển thị cạnh trường (field_errors) hoặc danh sách còn thiếu (safe_context.missing).
 */
export function usePost() {
  const toast = useToast();
  const [pending, setPending] = React.useState(false);
  const busy = React.useRef(false);
  const run = React.useCallback(async <T = Record<string, any>,>(path: string, body: unknown, okTitle?: string): Promise<{ data: T | null; error: ApiError | null }> => {
    if (busy.current) return { data: null, error: null };
    busy.current = true;
    setPending(true);
    try {
      const r = await api.post<T>(path, body, newIdempotencyKey("g5"));
      if (okTitle) toast.push({ tone: "success", title: okTitle });
      return { data: r.data, error: null };
    } catch (e) {
      const err = e as ApiError;
      if (err?.status !== 401) toast.push({ tone: "danger", title: err?.message ?? "Thao tác không thành công", detail: [err?.code && `Mã ${err.code}`, err?.requestId && `Yêu cầu ${err.requestId}`].filter(Boolean).join(" · ") || undefined });
      return { data: null, error: err };
    } finally {
      busy.current = false;
      setPending(false);
    }
  }, [toast]);
  return { run, pending };
}

// ---------------------------------------------------------------- Định dạng

export function pctText(v: string | null | undefined): string {
  if (v === null || v === undefined || v === "") return "0%";
  return `${v.replace(".", ",")}%`;
}

export function dateTimeText(iso: string | null | undefined): string {
  return iso ? `${timeOf(iso)} ${dmy(iso)}` : "Chưa có";
}

const COLLECTION_TONE: Record<string, "success" | "warning" | "danger" | "neutral" | "info"> = { paid: "success", partial: "warning", unpaid: "danger", overpaid: "warning", not_linked: "neutral", no_finance_data: "neutral" };
export function CollectionPill({ p }: { p: Pick<PaymentDto, "collection" | "collection_label"> }) {
  return <StatusPill status={p.collection} label={p.collection_label} tone={COLLECTION_TONE[p.collection] ?? "neutral"} />;
}

const CONNECTOR_TONE: Record<string, "success" | "warning" | "danger" | "neutral" | "pending"> = { connected: "success", evaluating: "pending", not_connected: "neutral", error: "danger", disabled: "neutral" };
const CONNECTOR_LABEL: Record<string, string> = { connected: "Đã kết nối (mô phỏng)", evaluating: "Đang đánh giá", not_connected: "Chưa kết nối", error: "Lỗi kết nối", disabled: "Đã tắt" };
export function ConnectorBadge({ c, label }: { c: Connector | null | undefined; label: string }) {
  if (!c) return <span className="text-xs text-muted">{label}: chưa cấu hình</span>;
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5 text-xs text-muted">
      {label}: <StatusPill status={c.status} label={CONNECTOR_LABEL[c.status] ?? c.status} tone={CONNECTOR_TONE[c.status] ?? "neutral"} />
      {c.last_sync_at ? <span>đồng bộ cuối {dateTimeText(c.last_sync_at)}</span> : null}
    </span>
  );
}

// ---------------------------------------------------------------- Điều hướng phụ của phân hệ Báo giá

const SUBNAV = [
  { href: "/quotes", label: "Báo giá", icon: FileText, match: /^\/quotes/ },
  { href: "/approvals", label: "Duyệt giảm giá", icon: ShieldCheck, match: /^\/approvals/ },
  { href: "/products", label: "Sản phẩm và bảng giá", icon: Tag, match: /^\/products/ },
  { href: "/orders", label: "Đơn hàng và bàn giao", icon: Package, match: /^\/orders/ },
  { href: "/payments", label: "Thanh toán", icon: ReceiptText, match: /^\/payments/ }
];

export function G5SubNav() {
  const path = usePathname() ?? "";
  const { badges } = useBadges();
  return (
    <nav aria-label="Phân hệ thương mại" className="-mt-2 mb-5 flex max-w-full gap-1 overflow-x-auto border-b border-border">
      {SUBNAV.map((s) => {
        const Icon = s.icon;
        const active = s.match.test(path);
        return (
          <Link key={s.href} href={s.href} aria-current={active ? "page" : undefined} className={cn("-mb-px inline-flex min-h-11 items-center gap-1.5 whitespace-nowrap border-b-2 px-3 text-sm font-semibold", active ? "border-primary text-primary" : "border-transparent text-muted hover:text-navy")}>
            <Icon className="h-4 w-4" aria-hidden />
            {s.label}
            {s.href === "/approvals" && badges?.approvals_pending ? <span className="rounded-full bg-danger px-1.5 text-[11px] font-bold leading-5 text-white">{badges.approvals_pending}</span> : null}
          </Link>
        );
      })}
    </nav>
  );
}

// ---------------------------------------------------------------- Tổng hợp giá trị báo giá

export function TotalsCard({ v, quoteCode, title = "Tổng hợp giá trị", preview, children }: { v: Pick<QuoteVersion, "subtotal" | "discount_total" | "discount_pct" | "net_before_tax" | "tax_state" | "tax_amount" | "total" | "currency" | "version_no">; quoteCode: string; title?: string; preview?: boolean; children?: React.ReactNode }) {
  return (
    <Card title={title} subtitle={preview ? "Tính thử trên trình duyệt; máy chủ tính lại khi lưu (nguồn chuẩn)" : undefined}>
      <KeyValue
        items={[
          { label: "Giá niêm yết (trước giảm)", value: <Money value={v.subtotal} currency={v.currency} /> },
          { label: `Giảm ${pctText(v.discount_pct)}`, value: <Money value={v.discount_total && v.discount_total !== "0" ? `-${v.discount_total}` : "0"} currency={v.currency} /> },
          { label: "Trước thuế", value: <Money value={v.net_before_tax} currency={v.currency} /> },
          { label: "Thuế", value: v.tax_state === "configured" ? <Money value={v.tax_amount} currency={v.currency} /> : <span className="text-warning">Chưa cấu hình thuế</span> },
          { label: "Tổng thanh toán", value: v.tax_state === "configured" ? <Money value={v.total} currency={v.currency} /> : <span className="text-muted">Chưa xác định (thiếu thuế)</span> },
          { label: "Phiên bản", value: `${quoteCode} / v${v.version_no}` }
        ]}
      />
      {children ? <div className="mt-4 space-y-3">{children}</div> : null}
    </Card>
  );
}

export function LinesTable({ lines, currency }: { lines: QuoteLine[]; currency: string }) {
  if (!lines.length) return <p className="py-4 text-sm text-muted">Phiên bản chưa có dòng hàng.</p>;
  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <table className="w-full min-w-[560px] text-sm">
        <caption className="sr-only">Dòng hàng của phiên bản báo giá</caption>
        <thead className="bg-table-head text-left text-navy">
          <tr>
            <th scope="col" className="px-3 py-2.5 font-semibold">Sản phẩm</th>
            <th scope="col" className="px-3 py-2.5 text-right font-semibold">SL</th>
            <th scope="col" className="px-3 py-2.5 text-right font-semibold">Đơn giá</th>
            <th scope="col" className="px-3 py-2.5 text-right font-semibold">Giảm</th>
            <th scope="col" className="px-3 py-2.5 text-right font-semibold">Thành tiền trước thuế</th>
            <th scope="col" className="px-3 py-2.5 text-right font-semibold">Thuế</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => {
            const disc = Number(l.line_discount ?? 0) + Number(l.order_discount_alloc ?? 0);
            return (
              <tr key={l.id} className="border-t border-border">
                <td className="px-3 py-2.5">
                  <span className="font-semibold text-navy">{l.product_name}</span>
                  <span className="block text-xs text-muted">Giá phiên bản v{l.product_version}{l.unit ? ` · ${l.unit}` : ""}</span>
                </td>
                <td className="px-3 py-2.5 text-right tabular-nums">{l.quantity}</td>
                <td className="px-3 py-2.5 text-right"><Money value={l.unit_price} currency={currency} /></td>
                <td className="px-3 py-2.5 text-right">{disc ? <Money value={`-${disc}`} currency={currency} /> : <span className="text-muted">Không</span>}</td>
                <td className="px-3 py-2.5 text-right font-semibold"><Money value={l.line_net} currency={currency} /></td>
                <td className="px-3 py-2.5 text-right">{l.tax_state === "configured" ? `${l.tax_rate ?? "0"}%` : <span className="text-warning">Chưa cấu hình</span>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------- Khung quyết định phê duyệt (M21, M39)

interface ApprovalDetail extends Approval {
  object_label: string;
  is_current: boolean;
  link: string | null;
  can_decide: boolean;
  blocker: { code: string; message: string } | null;
  requested_by_member: MemberLite | null;
  decided_by_member: MemberLite | null;
  approvers: MemberLite[];
  policy: Policy;
  decisions: { id: string; decision: string; reason: string | null; entity_version: number; decided_by: string; decided_at: string; outcome: string; decided_by_member: MemberLite | null }[];
  audit: { action: string; actor_name: string | null; summary: string; reason: string | null; outcome: string; occurred_at: string }[];
  object:
    | { kind: "quote_version"; quote: { id: string; code: string }; customer: { id: string; display_name: string } | null; opportunity: { id: string; code: string; name: string } | null; version: QuoteVersion; lines: QuoteLine[]; is_current_version: boolean; current_version: { id: string; version_no: number; status: string } | null; last_issued: { version_no: number; net_before_tax: string | null; discount_pct: string | null } | null; hash_matches: boolean }
    | { kind: "price_change"; product: { id: string; sku: string; name: string; unit: string } | null; current_price: { price: string; price_version: number; currency: string } | null; proposed_price: string | null; currency: string; effective_from: string | null; status: string; reason: string }
    | null;
}

const DECISION_LABEL: Record<string, string> = { approved: "Duyệt", rejected: "Từ chối", changes_requested: "Yêu cầu sửa" };
const OUTCOME_LABEL: Record<string, string> = { accepted: "Có hiệu lực", rejected_stale: "Không hiệu lực (phiên bản cũ)", rejected_duplicate: "Không hiệu lực (đã có quyết định trước)" };

/** Trạng thái hiển thị: chờ theo cấp (Chờ trưởng nhóm / Chờ giám đốc). */
function pendingLabel(a: Approval): string {
  if (a.status !== "pending") return a.status_label;
  return a.tier === "team_lead" ? "Chờ trưởng nhóm" : a.tier === "sales_director" ? "Chờ giám đốc kinh doanh" : "Chờ duyệt";
}

export function ApprovalDecisionPanel({ id, mobile, trigger, onChanged }: { id: string; mobile?: boolean; trigger?: number; onChanged?: () => void }) {
  const state = useApi<ApprovalDetail>(`/approvals/${id}`);
  const toast = useToast();
  const { refresh } = useBadges();
  const [confirm, setConfirm] = React.useState<null | "approved" | "rejected" | "changes_requested">(null);
  useRealtime(["approval.updated", "quote.updated"], () => state.reload());
  const lastTrigger = React.useRef(trigger ?? 0);
  React.useEffect(() => {
    if (trigger && trigger !== lastTrigger.current) {
      lastTrigger.current = trigger;
      if (state.data?.can_decide) setConfirm("approved");
    }
  }, [trigger, state.data?.can_decide]);
  // Lỗi (ALREADY_DECIDED, APPROVAL_STALE, SEGREGATION_VIOLATION...) được useAction báo bằng toast kèm mã; sau đó tải lại bản mới nhất
  const decide = useAction(async (key: string, decision: string, reason: string, expected: number) => api.post(`/approvals/${id}/decide`, { decision, reason: reason || undefined, expected_version: expected }, key));
  const submit = async (reason: string) => {
    if (!confirm || !state.data) return;
    const label = DECISION_LABEL[confirm];
    const r = await decide.run(confirm, reason, state.data.version);
    setConfirm(null);
    if (r) toast.push({ tone: "success", title: `${label} đã được ghi nhận`, detail: `${state.data.title} · phiên bản ${state.data.entity_version}` });
    state.reload();
    refresh();
    onChanged?.();
  };
  return (
    <ApiState state={state}>
      {(a) => {
        const obj = a.object;
        const qv = obj?.kind === "quote_version" ? obj : null;
        const pc = obj?.kind === "price_change" ? obj : null;
        const headline = qv ? `Giảm ${pctText(qv.version.discount_pct)} cho ${qv.customer?.display_name ?? "khách hàng"}` : pc ? `${pc.product?.name ?? "Sản phẩm"}: đề xuất giá mới` : a.title;
        const blockReason = a.blocker?.message ?? null;
        const buttons = (
          <div className={cn("flex flex-wrap gap-2", mobile && "grid grid-cols-2 gap-3")}>
            {mobile ? null : <Button variant="primary" size={mobile ? "lg" : "md"} icon={<CheckCircle2 className="h-4 w-4" />} disabledReason={blockReason} onClick={() => setConfirm("approved")}>Duyệt phiên bản</Button>}
            <Button size={mobile ? "lg" : "md"} className={mobile ? "w-full" : undefined} disabledReason={blockReason} onClick={() => setConfirm("changes_requested")}>Yêu cầu sửa</Button>
            {mobile ? <Button variant="primary" size="lg" className="w-full" icon={<CheckCircle2 className="h-4 w-4" />} disabledReason={blockReason} onClick={() => setConfirm("approved")}>Duyệt phiên bản</Button> : <Button variant="danger" disabledReason={blockReason} icon={<XCircle className="h-4 w-4" />} onClick={() => setConfirm("rejected")}>Từ chối</Button>}
          </div>
        );
        return (
          <div className="space-y-4">
            <Card title={qv ? `Yêu cầu duyệt ${qv.quote.code} / v${qv.version.version_no}${mobile && qv.customer ? ` · ${qv.customer.display_name}` : ""}` : a.title} subtitle={a.object_label}>
              <div className="flex flex-wrap items-center gap-2">
                <StatusPill status={a.status} label={pendingLabel(a)} />
                {a.status === "pending" && !a.is_current ? <StatusPill status="invalidated" label="Không còn là phiên bản hiện hành" tone="warning" /> : null}
              </div>
              <p className={cn("mt-3 font-extrabold text-navy", mobile ? "text-xl" : "text-2xl")}>{headline}</p>
              <KeyValue
                className="mt-3"
                items={[
                  { label: "Người đề nghị", value: a.requested_by_member ? a.requested_by_member.display_name : a.requested_by },
                  { label: "Gửi lúc", value: dateTimeText(a.requested_at) },
                  { label: "Lý do", value: <span className="whitespace-pre-wrap">{a.reason ?? "Không ghi"}</span> },
                  { label: "Hạn mức", value: a.tier_label },
                  { label: "Người duyệt", value: a.approvers.length ? a.approvers.map((m) => m.display_name).join(", ") : "Tự duyệt theo hạn mức" },
                  ...(a.due_at ? [{ label: "Hạn quyết định", value: dateTimeText(a.due_at) }] : []),
                  ...(a.decided_at && a.status !== "pending" ? [{ label: a.status === "invalidated" ? "Hết hiệu lực lúc" : "Quyết định lúc", value: `${dateTimeText(a.decided_at)}${a.decided_by_member ? ` · ${a.decided_by_member.display_name}` : ""}` }] : [])
                ]}
              />
              {qv ? <Notice tone="info" className="mt-4">Quyết định chỉ có hiệu lực với phiên bản {qv.version.version_no} (mã nội dung {qv.version.content_hash.slice(0, 10)}). Sửa giá, dòng hàng hoặc điều khoản sẽ tạo phiên bản mới và cần duyệt lại.</Notice> : null}
              {a.status === "invalidated" ? <Notice tone="warning" className="mt-3" title="Yêu cầu đã hết hiệu lực">{a.invalidated_reason ?? "Đã có phiên bản mới."} {qv?.current_version ? <>Phiên bản hiện hành: v{qv.current_version.version_no}.</> : null}</Notice> : null}
              {a.decision_reason && a.status !== "pending" && a.status !== "invalidated" ? <Notice tone={a.status === "approved" ? "success" : "warning"} className="mt-3" title="Ghi chú quyết định">{a.decision_reason}</Notice> : null}
              {a.blocker && a.status === "pending" ? <Notice tone="warning" className="mt-3" title="Bạn không quyết định được yêu cầu này">{a.blocker.message}</Notice> : null}
              {!mobile ? <div className="mt-5">{buttons}</div> : null}
            </Card>

            {qv ? (
              <>
                <TotalsCard v={qv.version} quoteCode={qv.quote.code}>
                  {qv.version.tax_state !== "configured" ? <Notice tone="warning">Chưa cấu hình thuế: sau khi duyệt vẫn chưa phát hành được bản thanh toán cuối.</Notice> : <Notice tone="warning">Chưa phát hành. Báo giá chỉ gửi khách sau khi được duyệt và phát hành.</Notice>}
                </TotalsCard>
                {qv.last_issued ? (
                  <Card title="So với bản đã phát hành gần nhất">
                    <ApprovalDiff before={<Money value={qv.last_issued.net_before_tax} />} after={<Money value={qv.version.net_before_tax} />} beforeLabel={`v${qv.last_issued.version_no} · giảm ${pctText(qv.last_issued.discount_pct)}`} afterLabel={`v${qv.version.version_no} · giảm ${pctText(qv.version.discount_pct)}`} note="Giá trước thuế. Hạn mức giảm theo chính sách đang hiệu lực." />
                  </Card>
                ) : null}
                <Card title="Nội dung phiên bản" subtitle={`${qv.opportunity?.code ?? ""} · hiệu lực đến ${dmy(qv.version.valid_until)}`} actions={a.link ? <Link className="text-sm font-semibold text-primary hover:underline" href={a.link}>Mở báo giá</Link> : null}>
                  <LinesTable lines={qv.lines} currency={qv.version.currency} />
                  <KeyValue className="mt-3" items={[{ label: "Điều kiện thanh toán", value: qv.version.payment_terms ?? "Chưa ghi" }, { label: "Điều khoản và phạm vi", value: <span className="whitespace-pre-wrap">{qv.version.terms ?? "Chưa ghi"}</span> }]} />
                </Card>
              </>
            ) : null}

            {pc ? (
              <Card title="Nội dung đề xuất giá" subtitle={pc.product?.sku}>
                <ApprovalDiff before={pc.current_price ? <Money value={pc.current_price.price} currency={pc.current_price.currency} /> : "Chưa có giá"} after={<Money value={pc.proposed_price} currency={pc.currency} />} beforeLabel={pc.current_price ? `Giá hiện hành v${pc.current_price.price_version}` : "Giá hiện hành"} afterLabel={`Đề xuất từ ${dmy(pc.effective_from)}`} note="Duyệt xong tạo phiên bản giá mới; báo giá đã soạn hoặc phát hành giữ giá cũ (snapshot)." />
              </Card>
            ) : null}

            <Card title="Hạn mức giảm giá đang dùng" subtitle={a.policy.is_illustrative ? "Chính sách minh hoạ, cần chủ quy trình duyệt trước dùng thật" : undefined}>
              <ul className="space-y-1.5 text-sm">
                {a.policy.tiers.map((t) => (
                  <li key={t.max_pct} className="flex justify-between gap-3"><span className="text-muted">Giảm đến {pctText(t.max_pct)}</span><span className="font-semibold text-navy">{t.label}</span></li>
                ))}
              </ul>
            </Card>

            <Card title="Lịch sử quyết định">
              {a.decisions.length || a.audit.length ? (
                <AuditTimeline
                  items={[
                    ...a.decisions.map((d) => ({ at: dateTimeText(d.decided_at), title: `${DECISION_LABEL[d.decision] ?? d.decision} · ${OUTCOME_LABEL[d.outcome] ?? d.outcome}`, actor: d.decided_by_member?.display_name ?? d.decided_by, detail: d.reason ?? `Phiên bản ${d.entity_version}`, tone: (d.outcome === "accepted" ? "success" : "warning") as "success" | "warning" })),
                    ...a.audit.filter((x) => x.outcome === "denied" && /SEGREGATION_VIOLATION|SCOPE_DENIED/.test(x.summary)).map((x) => ({ at: dateTimeText(x.occurred_at), title: x.summary, actor: x.actor_name ?? undefined, tone: "danger" as const }))
                  ]}
                />
              ) : (
                <p className="text-sm text-muted">Chưa có quyết định.</p>
              )}
            </Card>

            {mobile ? <div className="sticky bottom-20 z-10 rounded-xl border border-border bg-surface/95 p-3 shadow-card backdrop-blur">{buttons}</div> : null}

            <ConfirmDialog
              open={confirm !== null}
              onClose={() => setConfirm(null)}
              onConfirm={submit}
              loading={decide.pending}
              title={confirm ? `${DECISION_LABEL[confirm]} ${qv ? `${qv.quote.code} / v${qv.version.version_no}` : a.title}?` : ""}
              confirmLabel={confirm ? DECISION_LABEL[confirm] : ""}
              tone={confirm === "rejected" ? "danger" : confirm === "changes_requested" ? "warning" : "primary"}
              requireReason={confirm !== "approved"}
              description={
                qv ? (
                  <div className="space-y-1">
                    <p>Bạn đang quyết định cho đúng phiên bản {qv.version.version_no}: giá niêm yết <Money value={qv.version.subtotal} />, giảm {pctText(qv.version.discount_pct)} (<Money value={qv.version.discount_total} />), trước thuế <Money value={qv.version.net_before_tax} />.</p>
                    <p className="text-muted">Nếu người khác đã quyết định trước, quyết định của bạn sẽ không có hiệu lực.</p>
                  </div>
                ) : (
                  <p>{a.title}</p>
                )
              }
            />
          </div>
        );
      }}
    </ApiState>
  );
}

export function MemberName({ m, fallback }: { m: MemberLite | null | undefined; fallback?: string }) {
  return m ? <PersonLabel member={m} size={26} /> : <span className="text-sm text-muted">{fallback ?? "Chưa chỉ định"}</span>;
}

export { Select };
