"use client";
/**
 * G3 · thành phần dùng chung cho Pipeline (M12), Chi tiết cơ hội (M13/M36), Chốt (M22), Cấu hình (M14).
 * Kiểu dữ liệu bám đúng response của apps/api/src/routes/modules/g3-*.ts. Máy chủ luôn là nơi kiểm tiêu chí, quyền và phiên bản;
 * giao diện chỉ hiển thị gợi ý trước (thiếu gì) và hiện lại kết quả máy chủ trả về.
 */
import * as React from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, Check, Search } from "lucide-react";
import { Button, Field, Input, Modal, Notice, Select, StatusBadge, Textarea, cn, type Tone } from "@taki/design-system";
import { MissingList, VersionConflict } from "@/components/common";
import { api, useApi, useAction, ApiError, qs } from "@/lib/api";
import { useSession } from "@/lib/session";
import { dmy, dueHint, localDateOf, money, timeOf } from "@/lib/format";

// ---------------------------------------------------------------- Kiểu dữ liệu

export interface MemberV { id: string; display_name: string; full_name: string; title: string | null; team_id: string | null; team_name: string | null; avatar_color: string | null; avatar_url: string | null; status: string }
export interface Crit { key: string; label: string }
export interface Risk { key: string; label: string }
export interface StageV { id: string; key: string; name: string; position: number; probability: string; is_won: boolean; is_lost: boolean; active: boolean; entry_criteria: Crit[] }

export interface Collection {
  state: string;
  label: string;
  read_only: true;
  source: string;
  order: { id: string; external_order_id: string | null; status: string; order_total: string | null; currency: string; due_date: string | null } | null;
  payment: { gross_received: string; refunded: string; net_received: string; outstanding: string | null; as_of: string | null; incomplete: boolean } | null;
}

export interface BoardItem {
  id: string; code: string; name: string; status: "open" | "won" | "lost"; status_label: string; display_status: { key: string; label: string; tone: string }; version: number;
  customer: { id: string; code: string; display_name: string; kind: string } | null; customer_name: string | null; product: { id: string; name: string } | null;
  amount: string | null; agreed_amount: string | null; currency: string; probability: string | null; weighted_amount: string | null;
  expected_close_date: string | null; closed_at: string | null; close_reason_code: string | null;
  stage_id: string; stage_name: string | null; stage_position: number | null; stage_age_days: number | null; age_days: number | null;
  next_action: string | null; next_action_due_at: string | null; owner: MemberV | null; risks: Risk[];
  quote: { quote_id: string; code: string; version_no: number; status: string; status_label: string; pending_version_no: number | null } | null;
  next_stage: { id: string; name: string; missing: Crit[] } | null; gates: Record<string, Crit[]>;
}
export interface BoardColumn extends StageV { count: number; total_amount: string; weighted_amount: string | null; items: BoardItem[] }
export interface BoardHead {
  pipeline: { id: string; name: string; kind: string; code: string; require_next_action: boolean; config_version: number };
  pipelines: { id: string; name: string; kind: string; code: string }[];
  period: { key: string; label: string; from: string; to: string };
  owners: MemberV[];
  totals: { open_count: number; open_amount: string; weighted_amount: string; won_count: number; won_amount: string; lost_count: number; missing_amount_count: number; currency: string };
}
export interface BoardData extends BoardHead { view: "board"; columns: BoardColumn[] }
export interface ListData extends BoardHead { view: "list"; rows: BoardItem[]; sort: string }

export interface Closure { id: string; outcome: "won" | "lost" | "reopened"; amount: string | null; currency: string; reason_code: string | null; reason_label: string | null; note: string | null; competitor: string | null; evidence: any; opportunity_version: number; closed_by: MemberV | null; closed_at: string; valid: boolean }

export interface OppDetail {
  id: string; code: string; name: string; status: "open" | "won" | "lost"; status_label: string; version: number; currency: string;
  amount: string | null; agreed_amount: string | null; expected_close_date: string | null; closed_at: string | null;
  close_reason_code: string | null; close_reason_label: string | null; close_note: string | null; competitor: string | null;
  need: string | null; product_interest: string | null; product: { id: string; name: string; sku: string } | null;
  customer: { id: string; code: string; display_name: string; kind: string } | null;
  contact: { id: string; display_name: string; title: string | null } | null;
  decision_maker: { id: string; display_name: string; title: string | null } | null; decision_maker_state: string | null;
  owner: MemberV | null; team: { id: string; name: string } | null;
  pipeline: { id: string; code: string; name: string; kind: string; require_next_action: boolean; config_version: number } | null;
  stages: (StageV & { is_current: boolean; missing: Crit[] })[];
  stage: { id: string; name: string; probability: string; position: number; entered_at: string | null; age_days: number | null; is_won: boolean; is_lost: boolean } | null;
  age_days: number | null; next_action: string | null; next_action_due_at: string | null;
  next_stage: { id: string; name: string; is_won: boolean; criteria: (Crit & { ok: boolean })[] } | null;
  risks: Risk[];
  quotes: { id: string; code: string; current_version_id: string | null; versions: { id: string; version_no: number; status: string; status_label: string; subtotal: string | null; discount_total: string | null; discount_pct: string | null; net_before_tax: string | null; tax_state: string; total: string | null; valid_until: string | null; approval_tier: string; submitted_at: string | null; issued_at: string | null; accepted_at: string | null }[] }[];
  alerts: { tone: "warning" | "info" | "danger"; text: string; link?: string }[];
  approvals: { id: string; object_type: string; title: string; status: string; status_label: string; requested_at: string; approvers: MemberV[] }[];
  won_evidence: any;
  stage_history: { id: string; from_stage_name: string | null; to_stage_name: string | null; changed_by: MemberV | null; changed_at: string; note: string | null; probability: string | null }[];
  closures: Closure[];
  activities: { id: string; kind: string; kind_label: string; subject: string; body: string | null; status: string; at: string; outcome_note: string | null; owner: MemberV | null; is_private: boolean }[];
  timeline: { at: string; kind: string; title: string; detail: string | null; actor: string | null; tone: string; link?: string }[];
  collection: Collection | null;
  permissions: { edit: boolean; transition: boolean; close: boolean; reopen: boolean; create_quote: boolean; request_won_evidence: boolean; assign: boolean; log_activity: boolean };
  last_customer_reply_at: string | null; created_at: string; updated_at: string;
}

// ---------------------------------------------------------------- Tiện ích

const TONE: Record<string, Tone> = { info: "info", warning: "warning", success: "success", danger: "danger", neutral: "neutral" };

/** Giờ máy chủ (bản demo neo đồng hồ): lệch so với giờ trình duyệt tính từ session.now. */
export function useServerNow(): string {
  const { session } = useSession();
  const offset = React.useMemo(() => (session?.now ? Date.parse(session.now) - Date.now() : 0), [session?.now]);
  return new Date(Date.now() + offset).toISOString();
}

/** ISO → giá trị ô datetime-local theo giờ Việt Nam. */
export function toLocalInput(isoValue: string | null | undefined): string {
  if (!isoValue) return "";
  return `${localDateOf(isoValue)}T${timeOf(isoValue)}`;
}

/** Ô datetime-local (giờ Việt Nam) → ISO UTC. */
export function fromLocalInput(v: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v)) return null;
  return new Date(`${v}:00+07:00`).toISOString();
}

/** "80.000.000" → "80000000". */
export function moneyInput(v: string): string {
  return v.replace(/[^\d]/g, "").replace(/^0+(?=\d)/, "");
}

export function OppStatusPill({ s }: { s: { label: string; tone: string } }) {
  return <StatusBadge tone={TONE[s.tone] ?? "neutral"}>{s.label}</StatusBadge>;
}

export function RiskBadges({ risks, max = 2 }: { risks: Risk[]; max?: number }) {
  if (!risks.length) return null;
  return (
    <span className="flex flex-wrap gap-1">
      {risks.slice(0, max).map((r) => (
        <StatusBadge key={r.key} tone="warning">{r.label}</StatusBadge>
      ))}
      {risks.length > max ? <StatusBadge tone="neutral" title={risks.slice(max).map((r) => r.label).join("; ")}>+{risks.length - max}</StatusBadge> : null}
    </span>
  );
}

export function DueText({ due, nowIso }: { due: string | null; nowIso: string }) {
  if (!due) return <span className="text-danger">Chưa có hạn</span>;
  const h = dueHint(due, nowIso);
  return (
    <span className={cn(h?.tone === "danger" ? "text-danger" : h?.tone === "warning" ? "text-warning" : "text-muted")}>
      {timeOf(due)} {dmy(due)}{h ? ` · ${h.text}` : ""}
    </span>
  );
}

export function CollectionText({ c }: { c: Collection | null }) {
  if (!c) return <span className="text-muted" title="Trường đã được ẩn theo quyền của bạn">Đã ẩn theo quyền</span>;
  const tone = c.state === "paid" ? "text-success" : c.state === "partial" ? "text-warning" : c.state === "overpaid" || c.state === "needs_reconcile" ? "text-danger" : "text-navy";
  return <span className={tone} title={`${c.source}${c.payment?.as_of ? ` · cập nhật ${dmy(c.payment.as_of)} ${timeOf(c.payment.as_of)}` : ""}`}>{c.label}</span>;
}

/** Lỗi máy chủ → thông điệp + danh sách thiếu + xung đột phiên bản. */
export function ServerProblem({ error, onReload }: { error: ApiError | null; onReload?: () => void }) {
  if (!error) return null;
  if (error.code === "VERSION_CONFLICT") {
    const latest = (error.details as any)?.latest;
    return (
      <div className="space-y-2">
        <VersionConflict onReload={() => onReload?.()} message={`${error.message}${latest?.next_action ? ` Bước tiếp hiện tại: "${latest.next_action}"${latest.next_action_due_at ? ` (hạn ${timeOf(latest.next_action_due_at)} ${dmy(latest.next_action_due_at)})` : ""}.` : ""}`} />
      </div>
    );
  }
  const missing = ((error.details as any)?.missing ?? []) as Crit[];
  return (
    <Notice tone="danger" title={error.code === "STAGE_GATE_FAILED" ? "Chưa đủ điều kiện chuyển giai đoạn" : error.code === "WON_EVIDENCE_REQUIRED" ? "Chưa đủ điều kiện chốt thắng" : "Máy chủ từ chối thao tác"}>
      {error.message}
      {missing.length ? <MissingList items={missing} /> : null}
      {error.requestId ? <span className="mt-1 block text-xs text-muted">Mã yêu cầu {error.requestId}</span> : null}
    </Notice>
  );
}

// ---------------------------------------------------------------- Chuyển giai đoạn (bàn phím / di động)

export interface TransitionTarget { id: string; code: string; name: string; version: number; stage_id: string; status: string; stages: (StageV & { missing?: Crit[] })[] }

/**
 * Hộp chọn giai đoạn: cách thay thế kéo thả bằng bàn phím/chạm. Điều kiện thiếu hiển thị trước (gợi ý), máy chủ kiểm lại khi xác nhận.
 * Thắng/Mất mở màn chốt (M22). Xung đột phiên bản: hiển thị bản mới, người dùng tải lại rồi xác nhận lại.
 */
export function TransitionDialog({ open, onClose, target, onDone, onReload, initialStageId }: { open: boolean; onClose: () => void; target: TransitionTarget | null; onDone: (r: { stage_name: string }) => void; onReload: () => void; initialStageId?: string | null }) {
  const router = useRouter();
  const [choice, setChoice] = React.useState<string | null>(null);
  const [note, setNote] = React.useState("");
  const act = useAction(async (key, t: TransitionTarget, stageId: string, n: string) => (await api.post<{ stage_name: string; version: number }>(`/opportunities/${t.id}/transition`, { to_stage_id: stageId, expected_version: t.version, ...(n.trim() ? { note: n.trim() } : {}) }, key)).data, { silent: true });
  React.useEffect(() => {
    if (open) {
      setChoice(initialStageId ?? null);
      setNote("");
      act.setError(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialStageId, target?.id]);
  if (!target) return null;
  const stages = target.stages.filter((s) => s.active !== false);
  const picked = stages.find((s) => s.id === choice) ?? null;
  const submit = async () => {
    if (!picked) return;
    if (picked.is_won || picked.is_lost) {
      router.push(`/opportunities/${target.id}/close?outcome=${picked.is_won ? "won" : "lost"}`);
      return;
    }
    const r = await act.run(target, picked.id, note);
    if (r) onDone({ stage_name: r.stage_name });
  };
  const conflict = act.error?.code === "VERSION_CONFLICT";
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Cập nhật giai đoạn · ${target.code}`}
      footer={
        <>
          <Button onClick={onClose}>Huỷ</Button>
          {conflict ? (
            <Button variant="primary" onClick={() => { act.setError(null); onReload(); }}>Tải bản mới nhất</Button>
          ) : (
            <Button variant="primary" loading={act.pending} onClick={submit} disabledReason={!picked ? "Chọn giai đoạn đích" : picked.id === target.stage_id ? "Cơ hội đang ở giai đoạn này" : target.status !== "open" ? "Cơ hội đã đóng" : null} icon={<ArrowRight className="h-4 w-4" />}>
              {picked && (picked.is_won || picked.is_lost) ? "Mở màn chốt" : "Xác nhận chuyển"}
            </Button>
          )}
        </>
      }
    >
      <p className="mb-3 text-sm text-muted">{target.name}. Máy chủ kiểm tra lại điều kiện và phiên bản khi xác nhận; thiếu điều kiện thì cơ hội giữ nguyên giai đoạn cũ.</p>
      <fieldset>
        <legend className="sr-only">Chọn giai đoạn đích</legend>
        <ul className="space-y-2">
          {stages.map((s) => {
            const current = s.id === target.stage_id;
            const miss = s.missing ?? [];
            return (
              <li key={s.id}>
                <label className={cn("flex min-h-[48px] cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5", choice === s.id ? "border-primary bg-primary-soft" : "border-border bg-surface", current && "opacity-70")}>
                  <input type="radio" name="g3-stage" className="mt-1 h-4 w-4 accent-[var(--color-primary)]" checked={choice === s.id} disabled={current} onChange={() => setChoice(s.id)} />
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2 text-[15px] font-semibold text-navy">
                      {s.name}
                      <span className="text-xs font-normal text-muted">Quy ước xác suất {s.probability}%</span>
                      {current ? <StatusBadge tone="info">Hiện tại</StatusBadge> : null}
                      {s.is_won || s.is_lost ? <StatusBadge tone="neutral">Qua màn chốt</StatusBadge> : null}
                    </span>
                    {!current && !s.is_lost && miss.length ? (
                      <span className="mt-1 block text-xs text-warning">Có thể còn thiếu: {miss.map((m) => m.label).join("; ")}</span>
                    ) : !current && !s.is_won && !s.is_lost ? (
                      <span className="mt-1 flex items-center gap-1 text-xs text-success"><Check className="h-3 w-3" aria-hidden />Đủ điều kiện theo dữ liệu hiện có</span>
                    ) : null}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      </fieldset>
      {picked && !picked.is_won && !picked.is_lost ? (
        <Field label="Ghi chú chuyển giai đoạn (không bắt buộc)" htmlFor="g3-transition-note" className="mt-3">
          <Input id="g3-transition-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
        </Field>
      ) : null}
      <div className="mt-3"><ServerProblem error={act.error} onReload={() => { act.setError(null); onReload(); }} /></div>
    </Modal>
  );
}

// ---------------------------------------------------------------- Tạo cơ hội

interface Options {
  pipelines: { id: string; name: string; kind: string; require_next_action: boolean; first_stage: { id: string; name: string } | null }[];
  products: { id: string; name: string; sku: string; segment: string; price: string | null; currency: string }[];
  customers: { id: string; code: string; display_name: string; kind: string; account_id: string | null; contacts: { id: string; display_name: string; title: string | null }[] }[];
  assignees: MemberV[];
  me: { id: string; display_name: string };
  can_assign: boolean;
  can_search_customers: boolean;
}

export function CreateOpportunityModal({ open, onClose, defaultPipelineId, presetCustomerId }: { open: boolean; onClose: () => void; defaultPipelineId?: string | null; presetCustomerId?: string | null }) {
  const router = useRouter();
  const [q, setQ] = React.useState("");
  const [dq, setDq] = React.useState("");
  React.useEffect(() => {
    const h = setTimeout(() => setDq(q.trim()), 250);
    return () => clearTimeout(h);
  }, [q]);
  const opts = useApi<Options>(open ? `/opportunities/options${qs({ q: dq || undefined, customer_id: !dq && presetCustomerId ? presetCustomerId : undefined })}` : null);
  const [customer, setCustomer] = React.useState<Options["customers"][number] | null>(null);
  const [form, setForm] = React.useState({ pipeline_id: "", name: "", product_interest: "", amount: "", expected_close_date: "", need: "", next_action: "", next_due: "", contact_id: "", owner_id: "" });
  const set = (k: keyof typeof form, v: string) => setForm((f) => ({ ...f, [k]: v }));
  React.useEffect(() => {
    if (!open) return;
    setCustomer(null);
    setQ("");
    setForm({ pipeline_id: defaultPipelineId ?? "", name: "", product_interest: "", amount: "", expected_close_date: "", need: "", next_action: "", next_due: "", contact_id: "", owner_id: "" });
  }, [open, defaultPipelineId]);
  React.useEffect(() => {
    if (presetCustomerId && !customer && opts.data?.customers.length === 1 && opts.data.customers[0].id === presetCustomerId) setCustomer(opts.data.customers[0]);
  }, [presetCustomerId, customer, opts.data]);
  React.useEffect(() => {
    if (!form.pipeline_id && opts.data?.pipelines.length) set("pipeline_id", opts.data.pipelines[0].id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opts.data]);
  const create = useAction(async (key) => {
    const body = {
      customer_id: customer?.id ?? "",
      pipeline_id: form.pipeline_id,
      name: form.name.trim(),
      product_interest: form.product_interest || null,
      amount: form.amount ? moneyInput(form.amount) : null,
      expected_close_date: form.expected_close_date || null,
      need: form.need.trim() || null,
      next_action: form.next_action.trim() || null,
      next_action_due_at: fromLocalInput(form.next_due),
      contact_id: form.contact_id || null,
      ...(form.owner_id ? { owner_id: form.owner_id } : {})
    };
    return (await api.post<{ id: string; code: string }>("/opportunities", body, key)).data;
  }, { silent: true });
  const fe = create.error?.fieldErrors ?? {};
  const d = opts.data;
  const pl = d?.pipelines.find((p) => p.id === form.pipeline_id);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const r = await create.run();
    if (r) {
      onClose();
      router.push(`/opportunities/${r.id}`);
    }
  };
  const blocked = !customer ? "Chọn khách hàng" : !form.name.trim() ? "Nhập tên cơ hội" : pl?.require_next_action && (!form.next_action.trim() || !form.next_due) ? "Cơ hội mở phải có bước tiếp và hạn" : null;
  return (
    <Modal open={open} onClose={onClose} title="Tạo cơ hội" size="lg" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" type="submit" form="g3-create-opp" loading={create.pending} disabledReason={blocked}>Tạo cơ hội</Button></>}>
      <form id="g3-create-opp" onSubmit={submit} className="space-y-4">
        {opts.error ? <Notice tone="danger" title="Không tải được lựa chọn">{opts.error.message}</Notice> : null}
        <Field label="Khách hàng" required htmlFor="g3-cust-q" error={fe.customer_id ?? (create.error?.status === 404 ? "Khách hàng không có trong phạm vi của bạn" : null)}>
          {customer ? (
            <div className="flex items-center justify-between gap-2 rounded-md border border-border-strong px-3 py-2">
              <span className="min-w-0 truncate text-sm font-semibold text-navy">{customer.display_name} <span className="font-normal text-muted">· {customer.code}</span></span>
              <Button size="sm" variant="ghost" onClick={() => { setCustomer(null); set("contact_id", ""); }}>Đổi</Button>
            </div>
          ) : (
            <div>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
                <Input id="g3-cust-q" className="pl-9" placeholder={d?.can_search_customers === false ? "Bạn không có quyền tìm khách hàng" : "Tìm theo tên, mã khách, email…"} value={q} onChange={(e) => setQ(e.target.value)} disabled={d?.can_search_customers === false} />
              </div>
              {dq ? (
                <ul className="mt-1 max-h-48 overflow-y-auto rounded-md border border-border">
                  {opts.loading ? <li className="px-3 py-2 text-sm text-muted">Đang tìm…</li> : d?.customers.length ? d.customers.map((c) => (
                    <li key={c.id}>
                      <button type="button" className="flex min-h-[44px] w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-subtle" onClick={() => { setCustomer(c); set("contact_id", c.contacts[0]?.id ?? ""); }}>
                        <span className="font-semibold text-navy">{c.display_name}</span>
                        <span className="text-xs text-muted">{c.code} · {c.kind === "organization" ? "Doanh nghiệp" : "Cá nhân"}</span>
                      </button>
                    </li>
                  )) : <li className="px-3 py-2 text-sm text-muted">Không thấy khách trong phạm vi bạn được xem</li>}
                </ul>
              ) : null}
            </div>
          )}
        </Field>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <Field label="Người liên hệ" htmlFor="g3-contact" error={fe.contact_id}>
            <Select id="g3-contact" value={form.contact_id} onChange={(e) => set("contact_id", e.target.value)} disabled={!customer}>
              <option value="">Chưa chọn</option>
              {customer?.contacts.map((c) => <option key={c.id} value={c.id}>{c.display_name}{c.title ? ` · ${c.title}` : ""}</option>)}
            </Select>
          </Field>
          <Field label="Pipeline" required htmlFor="g3-pl" error={fe.pipeline_id} hint={pl?.first_stage ? `Bắt đầu ở giai đoạn "${pl.first_stage.name}"` : undefined}>
            <Select id="g3-pl" value={form.pipeline_id} onChange={(e) => set("pipeline_id", e.target.value)}>
              {d?.pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          </Field>
          <Field label="Tên cơ hội" required htmlFor="g3-name" error={fe.name}>
            <Input id="g3-name" value={form.name} onChange={(e) => set("name", e.target.value)} maxLength={200} invalid={Boolean(fe.name)} />
          </Field>
          <Field label="Sản phẩm quan tâm" htmlFor="g3-prd" error={fe.product_interest}>
            <Select id="g3-prd" value={form.product_interest} onChange={(e) => {
              const p = d?.products.find((x) => x.id === e.target.value);
              setForm((f) => ({ ...f, product_interest: e.target.value, name: f.name || p?.name || "", amount: f.amount || (p?.price ?? "") }));
            }}>
              <option value="">Chưa chọn</option>
              {d?.products.map((p) => <option key={p.id} value={p.id}>{p.name}{p.price ? ` · ${money(p.price, p.currency, { short: true })}` : ""}</option>)}
            </Select>
          </Field>
          <Field label="Giá trị kỳ vọng trước thuế (VND)" htmlFor="g3-amount" error={fe.amount} hint={form.amount ? money(moneyInput(form.amount)) : "Để trống nếu chưa xác định (không tính là 0)"}>
            <Input id="g3-amount" inputMode="numeric" value={form.amount} onChange={(e) => set("amount", e.target.value)} invalid={Boolean(fe.amount)} />
          </Field>
          <Field label="Ngày dự kiến chốt" htmlFor="g3-close" error={fe.expected_close_date}>
            <Input id="g3-close" type="date" value={form.expected_close_date} onChange={(e) => set("expected_close_date", e.target.value)} />
          </Field>
          <Field label="Bước tiếp" required={pl?.require_next_action} htmlFor="g3-next" error={fe.next_action}>
            <Input id="g3-next" value={form.next_action} onChange={(e) => set("next_action", e.target.value)} maxLength={300} invalid={Boolean(fe.next_action)} />
          </Field>
          <Field label="Hạn bước tiếp (giờ Việt Nam)" required={pl?.require_next_action} htmlFor="g3-due" error={fe.next_action_due_at}>
            <Input id="g3-due" type="datetime-local" value={form.next_due} onChange={(e) => set("next_due", e.target.value)} invalid={Boolean(fe.next_action_due_at)} />
          </Field>
          {d?.can_assign ? (
            <Field label="Người phụ trách" htmlFor="g3-owner" error={fe.owner_id}>
              <Select id="g3-owner" value={form.owner_id} onChange={(e) => set("owner_id", e.target.value)}>
                <option value="">Tôi ({d.me.display_name})</option>
                {d.assignees.filter((m) => m.id !== d.me.id).map((m) => <option key={m.id} value={m.id}>{m.display_name}{m.team_name ? ` · ${m.team_name}` : ""}</option>)}
              </Select>
            </Field>
          ) : null}
        </div>
        <Field label="Nhu cầu của khách" htmlFor="g3-need" error={fe.need}>
          <Textarea id="g3-need" rows={2} value={form.need} onChange={(e) => set("need", e.target.value)} maxLength={2000} />
        </Field>
        {create.error && !Object.keys(fe).length ? <ServerProblem error={create.error} /> : null}
      </form>
    </Modal>
  );
}
