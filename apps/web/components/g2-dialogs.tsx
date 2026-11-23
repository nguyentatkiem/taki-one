"use client";
/**
 * Hộp thoại nhóm G2: tạo khách (gợi ý trùng), sửa hồ sơ (xung đột phiên bản), tạo cơ hội (gọi API G3), chia sẻ (API G7),
 * tạo việc chăm sóc (API G4, giữ nháp khi mất mạng), ghi quyền liên hệ, yêu cầu dữ liệu cá nhân, hợp nhất có so sánh trường,
 * thêm người liên hệ doanh nghiệp (liên kết người đã có), gọi nhanh có xác nhận rõ.
 */
import * as React from "react";
import { useRouter } from "next/navigation";
import { Phone, Search, Trash2, UserPlus } from "lucide-react";
import { Button, Checkbox, ConfirmDialog, Field, Input, Modal, Notice, Select, StatusBadge, Textarea, useToast } from "@taki/design-system";
import { api, ApiError, useAction, useApi } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useOnline } from "@/lib/realtime";
import { dmy } from "@/lib/format";
import { MemberPicker, VersionConflict, type MemberLite } from "./common";
import { CHANNELS, CONSENT_STATUSES, PURPOSES, ROLE_OPTIONS, fieldErr, fromLocalInput, useDraft, type Contact360, type Customer360 } from "./g2-common";

interface RefData { pipelines: { id: string; name: string; kind: string; stages: { id: string; name: string; is_won: boolean; is_lost: boolean }[] }[]; products: { id: string; name: string; segment: string; price: string | null; currency: string | null; tax_state: string | null }[]; today: string }

function ErrorNotice({ error }: { error: ApiError | null }) {
  if (!error || error.status === 409 && error.code === "VERSION_CONFLICT") return null;
  return <Notice tone="danger" title={error.message}>{error.code ? `Mã ${error.code}${error.requestId ? ` · yêu cầu ${error.requestId}` : ""}` : null}</Notice>;
}

function tomorrowAt9(nowIso?: string): string {
  const base = nowIso ? Date.parse(nowIso) : Date.now();
  const d = new Date(base + 86_400_000 + 7 * 3600_000);
  return `${d.toISOString().slice(0, 10)}T09:00`;
}

// ---------------------------------------------------------------- Tạo khách hàng (gợi ý trùng, không tự gộp)
export function CreateCustomerDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const [f, setF] = React.useState({ kind: "person", display_name: "", region: "", contact_name: "", phone: "", email: "", title: "", legal_name: "", tax_code: "", industry: "" });
  const [cands, setCands] = React.useState<any[] | null>(null);
  React.useEffect(() => { if (open) setCands(null); }, [open]);
  const save = useAction(async (key, confirm: boolean) => {
    const body: Record<string, unknown> = { kind: f.kind, display_name: f.display_name, region: f.region || null, contact: { display_name: f.contact_name || undefined, phone: f.phone || null, email: f.email || null, title: f.title || null }, confirm_duplicates: confirm || undefined };
    if (f.kind === "organization") body.account = { legal_name: f.legal_name || undefined, tax_code: f.tax_code || null, industry: f.industry || null };
    try {
      const r = await api.post<{ id: string; code: string }>("/customers", body, key);
      toast.push({ tone: "success", title: `Đã tạo khách hàng ${r.data.code}` });
      onClose();
      router.push(`/customers/${r.data.id}`);
    } catch (e) {
      const err = e as ApiError;
      if (err.code === "DUPLICATE_SUSPECTED") { setCands((err.details?.candidates as any[]) ?? []); return; }
      throw e;
    }
  }, { silent: true });
  const fe = save.error?.fieldErrors;
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF((x) => ({ ...x, [k]: e.target.value }));
  return (
    <Modal open={open} onClose={onClose} title="Tạo khách hàng" size="lg" footer={<>
      <Button onClick={onClose}>Huỷ</Button>
      {cands ? <Button variant="warning" loading={save.pending} onClick={() => save.run(true)}>Vẫn tạo hồ sơ riêng</Button> : <Button variant="primary" loading={save.pending} disabledReason={f.display_name.trim().length < 2 ? "Nhập tên khách hàng" : f.kind === "organization" && f.contact_name.trim().length < 2 ? "Nhập họ tên người liên hệ của doanh nghiệp" : !f.phone.trim() && !f.email.trim() ? "Cần ít nhất một số điện thoại hoặc email" : null} onClick={() => save.run(false)}>Kiểm tra và tạo</Button>}
    </>}>
      <div className="space-y-4">
        <ErrorNotice error={save.error && save.error.code !== "DUPLICATE_SUSPECTED" ? save.error : null} />
        {cands ? (
          <Notice tone="warning" title="Có hồ sơ có thể trùng trong phạm vi của bạn">
            <p className="mb-2">Hệ thống chỉ gợi ý, không tự hợp nhất. Điện thoại dùng chung (gia đình, tổng đài) không đủ để coi là cùng một người.</p>
            <ul className="space-y-1">
              {cands.map((c, i) => (
                <li key={`${c.customer_id}-${i}`} className="flex flex-wrap items-center gap-2">
                  <a className="font-semibold text-primary hover:underline" href={c.link}>{c.code} · {c.display_name}</a>
                  <span className="text-xs text-muted">trùng {c.match_on === "phone" ? "điện thoại" : c.match_on === "email" ? "email" : "mã số thuế"}{c.contact_name ? ` với ${c.contact_name}` : ""}</span>
                  {c.shared_contact ? <StatusBadge tone="warning">Có thể là số dùng chung</StatusBadge> : null}
                </li>
              ))}
            </ul>
          </Notice>
        ) : null}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Loại khách" htmlFor="cc-kind"><Select id="cc-kind" value={f.kind} onChange={set("kind")}><option value="person">Cá nhân</option><option value="organization">Doanh nghiệp</option></Select></Field>
          <Field label="Tên hiển thị" htmlFor="cc-name" required error={fieldErr(fe, "display_name")}><Input id="cc-name" value={f.display_name} onChange={set("display_name")} invalid={Boolean(fieldErr(fe, "display_name"))} /></Field>
          <Field label="Khu vực" htmlFor="cc-region"><Input id="cc-region" value={f.region} onChange={set("region")} placeholder="Hà Nội" /></Field>
          {f.kind === "organization" ? <Field label="Tên pháp nhân" htmlFor="cc-legal"><Input id="cc-legal" value={f.legal_name} onChange={set("legal_name")} /></Field> : null}
          {f.kind === "organization" ? <Field label="Mã số thuế" htmlFor="cc-tax"><Input id="cc-tax" value={f.tax_code} onChange={set("tax_code")} /></Field> : null}
          {f.kind === "organization" ? <Field label="Ngành" htmlFor="cc-ind"><Input id="cc-ind" value={f.industry} onChange={set("industry")} /></Field> : null}
        </div>
        <fieldset className="rounded-lg border border-border p-4">
          <legend className="px-1 text-sm font-semibold text-navy">Người liên hệ (ít nhất một điện thoại hoặc email hợp lệ)</legend>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Họ tên" htmlFor="cc-cname" required={f.kind === "organization"} error={fieldErr(fe, "contact.display_name")} hint={f.kind === "person" ? "Để trống sẽ dùng tên hiển thị" : undefined}><Input id="cc-cname" value={f.contact_name} onChange={set("contact_name")} /></Field>
            <Field label="Chức danh" htmlFor="cc-title"><Input id="cc-title" value={f.title} onChange={set("title")} /></Field>
            <Field label="Điện thoại" htmlFor="cc-phone" error={fieldErr(fe, "contact.phone")}><Input id="cc-phone" inputMode="tel" value={f.phone} onChange={set("phone")} invalid={Boolean(fieldErr(fe, "contact.phone"))} placeholder="0912 345 678" /></Field>
            <Field label="Email" htmlFor="cc-email" error={fieldErr(fe, "contact.email")}><Input id="cc-email" type="email" value={f.email} onChange={set("email")} invalid={Boolean(fieldErr(fe, "contact.email"))} /></Field>
          </div>
        </fieldset>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- Sửa hồ sơ (expected_version; 409 → tải bản mới)
export function EditCustomerDialog({ data, open, onClose, onSaved }: { data: Customer360; open: boolean; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const { session } = useSession();
  const c = data.customer;
  const [f, setF] = React.useState({ display_name: c.display_name, region: c.region ?? "", tags: c.tags.join(", "), lifecycle: c.lifecycle, segment: c.segment ?? "", reason: "" });
  const [owner, setOwner] = React.useState<MemberLite[]>(c.owner ? [c.owner] : []);
  React.useEffect(() => { if (open) { setF({ display_name: c.display_name, region: c.region ?? "", tags: c.tags.join(", "), lifecycle: c.lifecycle, segment: c.segment ?? "", reason: "" }); setOwner(c.owner ? [c.owner] : []); } }, [open, c]);
  const canReassign = session?.current?.scope === "team" || session?.current?.scope === "tenant";
  const save = useAction(async (key) => {
    const ownerChanged = owner[0] && owner[0].id !== c.owner?.id;
    await api.patch(`/customers/${c.id}`, { expected_version: c.version, display_name: f.display_name, region: f.region || null, tags: f.tags.split(",").map((s) => s.trim()).filter(Boolean), lifecycle: f.lifecycle, segment: f.segment || null, ...(ownerChanged ? { owner_id: owner[0].id, reason: f.reason } : {}) }, key);
    toast.push({ tone: "success", title: "Đã lưu hồ sơ khách hàng" });
    onSaved();
    onClose();
  }, { silent: true });
  const fe = save.error?.fieldErrors;
  return (
    <Modal open={open} onClose={onClose} title={`Sửa hồ sơ ${c.code}`} footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={save.pending} onClick={() => save.run()}>Lưu</Button></>}>
      <div className="space-y-4">
        {save.error?.code === "VERSION_CONFLICT" ? <VersionConflict onReload={() => { onSaved(); onClose(); }} /> : <ErrorNotice error={save.error} />}
        <Field label="Tên hiển thị" htmlFor="ec-name" error={fieldErr(fe, "display_name")}><Input id="ec-name" value={f.display_name} onChange={(e) => setF({ ...f, display_name: e.target.value })} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Khu vực" htmlFor="ec-region"><Input id="ec-region" value={f.region} onChange={(e) => setF({ ...f, region: e.target.value })} /></Field>
          <Field label="Vòng đời" htmlFor="ec-life"><Select id="ec-life" value={f.lifecycle} onChange={(e) => setF({ ...f, lifecycle: e.target.value })}><option value="prospect">Khách tiềm năng</option><option value="customer">Khách hiện hữu</option><option value="former">Khách cũ</option></Select></Field>
          <Field label="Nhóm khách" htmlFor="ec-seg"><Select id="ec-seg" value={f.segment} onChange={(e) => setF({ ...f, segment: e.target.value })}><option value="">Chưa xác định</option><option value="B2B">Doanh nghiệp (B2B)</option><option value="B2C">Cá nhân (B2C)</option></Select></Field>
          <Field label="Thẻ (phân cách dấu phẩy)" htmlFor="ec-tags"><Input id="ec-tags" value={f.tags} onChange={(e) => setF({ ...f, tags: e.target.value })} /></Field>
        </div>
        <Field label="Người phụ trách" hint={canReassign ? "Đổi người phụ trách cần lý do và được ghi lịch sử" : "Chỉ trưởng nhóm hoặc giám đốc được đổi người phụ trách"}>
          {canReassign ? <MemberPicker value={owner} onChange={setOwner} label="Người phụ trách" /> : <p className="text-sm text-navy">{c.owner?.display_name ?? "Chưa xác định"}</p>}
        </Field>
        {canReassign && owner[0] && owner[0].id !== c.owner?.id ? <Field label="Lý do đổi người phụ trách" htmlFor="ec-reason" required error={fieldErr(fe, "reason")}><Textarea id="ec-reason" rows={2} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field> : null}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- Tạo cơ hội từ hồ sơ (POST /opportunities của G3)
export function CreateOpportunityDialog({ data, open, onClose, nowIso }: { data: Customer360; open: boolean; onClose: () => void; nowIso?: string }) {
  const router = useRouter();
  const toast = useToast();
  const ref = useApi<RefData>(open ? "/reference" : null);
  const c = data.customer;
  const [f, setF] = React.useState({ pipeline_id: "", product: "", name: "", amount: "", expected_close_date: "", next_action: "", due: tomorrowAt9(nowIso), contact_id: data.contacts.find((x) => x.is_primary)?.id ?? data.contacts[0]?.id ?? "" });
  React.useEffect(() => {
    if (!ref.data || f.pipeline_id) return;
    const pl = ref.data.pipelines.find((p) => p.kind === (c.kind === "organization" ? "b2b" : "b2c")) ?? ref.data.pipelines[0];
    if (pl) setF((x) => ({ ...x, pipeline_id: pl.id }));
  }, [ref.data, f.pipeline_id, c.kind]);
  const products = (ref.data?.products ?? []).filter((p) => p.segment === "both" || p.segment === (c.kind === "organization" ? "b2b" : "b2c"));
  const pickProduct = (id: string) => {
    const p = products.find((x) => x.id === id);
    setF((x) => ({ ...x, product: id, amount: p?.price ? String(Number(p.price)) : x.amount, name: x.name || (p?.name ?? "") }));
  };
  const save = useAction(async (key) => {
    const r = await api.post<{ id: string; code?: string }>("/opportunities", { customer_id: c.id, pipeline_id: f.pipeline_id, name: f.name, product_interest: f.product || null, amount: f.amount ? String(f.amount) : null, expected_close_date: f.expected_close_date || null, next_action: f.next_action, next_action_due_at: f.due ? fromLocalInput(f.due) : null, contact_id: f.contact_id || null, account_id: c.account_id }, key);
    toast.push({ tone: "success", title: `Đã tạo cơ hội${r.data?.code ? ` ${r.data.code}` : ""}` });
    onClose();
    if (r.data?.id) router.push(`/opportunities/${r.data.id}`);
  }, { silent: true });
  const fe = save.error?.fieldErrors;
  const notReady = save.error?.status === 404 ? "API tạo cơ hội (nhóm Pipeline) chưa sẵn sàng" : null;
  return (
    <Modal open={open} onClose={onClose} title={`Tạo cơ hội cho ${c.display_name}`} size="lg" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={save.pending} disabledReason={!f.pipeline_id ? "Chọn pipeline" : !f.name.trim() ? "Nhập tên cơ hội" : !f.next_action.trim() ? "Cơ hội mở phải có bước tiếp và hạn" : null} onClick={() => save.run()}>Tạo cơ hội</Button></>}>
      <div className="space-y-4">
        {notReady ? <Notice tone="warning" title={notReady} /> : <ErrorNotice error={save.error} />}
        {data.upsell_blocked ? <Notice tone="warning" title="Khách đang có sự cố hỗ trợ chặn bán thêm">Kiểm tra với CSKH trước khi mở nhu cầu mới.</Notice> : null}
        <p className="text-sm text-muted">Mỗi nhu cầu độc lập là một cơ hội riêng trên cùng hồ sơ; không tạo người liên hệ mới.</p>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Pipeline" htmlFor="co-pl" required error={fieldErr(fe, "pipeline_id")}><Select id="co-pl" value={f.pipeline_id} onChange={(e) => setF({ ...f, pipeline_id: e.target.value })}>{(ref.data?.pipelines ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
          <Field label="Sản phẩm quan tâm" htmlFor="co-prd" error={fieldErr(fe, "product_interest")}><Select id="co-prd" value={f.product} onChange={(e) => pickProduct(e.target.value)}><option value="">Chưa chọn</option>{products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
          <Field label="Tên cơ hội" htmlFor="co-name" required error={fieldErr(fe, "name")}><Input id="co-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field label="Giá trị kỳ vọng trước thuế (VND)" htmlFor="co-amt" error={fieldErr(fe, "amount")}><Input id="co-amt" inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value.replace(/[^\d.]/g, "") })} /></Field>
          <Field label="Ngày dự kiến chốt" htmlFor="co-close" error={fieldErr(fe, "expected_close_date")}><Input id="co-close" type="date" value={f.expected_close_date} onChange={(e) => setF({ ...f, expected_close_date: e.target.value })} /></Field>
          <Field label="Người liên hệ" htmlFor="co-ct"><Select id="co-ct" value={f.contact_id} onChange={(e) => setF({ ...f, contact_id: e.target.value })}><option value="">Chưa chọn</option>{data.contacts.map((x) => <option key={x.id} value={x.id}>{x.display_name}{x.title ? ` · ${x.title}` : ""}</option>)}</Select></Field>
          <Field label="Bước tiếp" htmlFor="co-next" required error={fieldErr(fe, "next_action")}><Input id="co-next" value={f.next_action} onChange={(e) => setF({ ...f, next_action: e.target.value })} placeholder="Gọi xác minh nhu cầu" /></Field>
          <Field label="Hạn bước tiếp" htmlFor="co-due" required error={fieldErr(fe, "next_action_due_at")}><Input id="co-due" type="datetime-local" value={f.due} onChange={(e) => setF({ ...f, due: e.target.value })} /></Field>
        </div>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- Chia sẻ hồ sơ (API G7; thu hồi có hiệu lực ngay)
interface ShareRow { id: string; member_id: string | null; team_id: string | null; member?: MemberLite | null; access: string; reason: string; expires_at: string | null; revoked_at: string | null; granted_at?: string }
export function ShareDialog({ objectType, objectId, open, onClose }: { objectType: "customer" | "lead" | "opportunity"; objectId: string; open: boolean; onClose: () => void }) {
  const toast = useToast();
  const list = useApi<ShareRow[]>(open ? `/shares?object_type=${objectType}&object_id=${encodeURIComponent(objectId)}` : null);
  const [who, setWho] = React.useState<MemberLite[]>([]);
  const [access, setAccess] = React.useState("read");
  const [reason, setReason] = React.useState("");
  const [expires, setExpires] = React.useState("");
  const [revoking, setRevoking] = React.useState<ShareRow | null>(null);
  const grant = useAction(async (key) => {
    await api.post("/shares", { object_type: objectType, object_id: objectId, member_id: who[0]?.id, access, reason, expires_at: expires ? fromLocalInput(`${expires}T23:59`) : undefined }, key);
    toast.push({ tone: "success", title: `Đã chia sẻ cho ${who[0]?.display_name}` });
    setWho([]); setReason(""); setExpires("");
    list.reload();
  }, { silent: true });
  const revoke = useAction(async (key, id: string, why: string) => {
    await api.post(`/shares/${id}/revoke`, { reason: why }, key);
    toast.push({ tone: "success", title: "Đã thu hồi quyền; có hiệu lực ngay ở tìm kiếm, xuất dữ liệu và AI" });
    setRevoking(null);
    list.reload();
  });
  const unavailable = list.error?.status === 404;
  const rows = (Array.isArray(list.data) ? list.data : []).filter((r) => !r.revoked_at);
  return (
    <Modal open={open} onClose={onClose} title="Chia sẻ hồ sơ" footer={<><Button onClick={onClose}>Đóng</Button><Button variant="primary" loading={grant.pending} disabledReason={unavailable ? "Chức năng chia sẻ chưa sẵn sàng" : !who.length ? "Chọn người nhận" : reason.trim().length < 3 ? "Nhập lý do chia sẻ" : null} onClick={() => grant.run()}>Chia sẻ</Button></>}>
      <div className="space-y-4">
        {unavailable ? <Notice tone="warning" title="Chức năng chia sẻ (Quản trị) chưa sẵn sàng">Thử lại sau khi phân hệ quản trị bật API chia sẻ.</Notice> : <ErrorNotice error={grant.error ?? (list.error && !unavailable ? list.error : null)} />}
        <p className="text-sm text-muted">Người nhận chỉ đọc/sửa đúng hồ sơ này trong thời hạn. Thu hồi có hiệu lực ngay cho API, tìm kiếm, xuất dữ liệu và trợ lý AI.</p>
        <Field label="Người nhận"><MemberPicker value={who} onChange={setWho} label="Người nhận chia sẻ" /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Quyền" htmlFor="sh-acc"><Select id="sh-acc" value={access} onChange={(e) => setAccess(e.target.value)}><option value="read">Chỉ xem</option><option value="edit">Xem và sửa</option></Select></Field>
          <Field label="Hết hạn (tuỳ chọn)" htmlFor="sh-exp"><Input id="sh-exp" type="date" value={expires} onChange={(e) => setExpires(e.target.value)} /></Field>
        </div>
        <Field label="Lý do" htmlFor="sh-reason" required error={fieldErr(grant.error?.fieldErrors, "reason")}><Textarea id="sh-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        {rows.length ? (
          <div>
            <p className="mb-1 text-sm font-semibold text-navy">Đang được chia sẻ</p>
            <ul className="divide-y divide-border rounded-lg border border-border">
              {rows.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                  <span><span className="font-semibold text-navy">{r.member?.display_name ?? r.member_id ?? r.team_id}</span> · {r.access === "edit" ? "xem và sửa" : "chỉ xem"}{r.expires_at ? ` · hết hạn ${dmy(r.expires_at)}` : ""}<span className="block text-xs text-muted">{r.reason}</span></span>
                  <Button size="sm" variant="danger" icon={<Trash2 className="h-3.5 w-3.5" />} onClick={() => setRevoking(r)}>Thu hồi</Button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
      <ConfirmDialog open={Boolean(revoking)} onClose={() => setRevoking(null)} title="Thu hồi quyền chia sẻ" description="Người nhận sẽ mất quyền ngay lập tức, kể cả trong tìm kiếm, bản xuất và trợ lý AI." confirmLabel="Thu hồi" tone="danger" requireReason loading={revoke.pending} onConfirm={(why) => revoking && revoke.run(revoking.id, why)} />
    </Modal>
  );
}

// ---------------------------------------------------------------- Tạo việc chăm sóc (POST /activities kind task của G4)
export function CareTaskDialog({ data, open, onClose, nowIso }: { data: Customer360; open: boolean; onClose: () => void; nowIso?: string }) {
  const toast = useToast();
  const online = useOnline();
  const c = data.customer;
  const firstOpen = data.opportunities.find((o) => o.status === "open");
  const [f, setF, clear] = useDraft(`care-task:${c.id}`, { subject: `Chăm sóc ${c.display_name}`, body: "", due: tomorrowAt9(nowIso), contact_id: data.contacts.find((x) => x.is_primary)?.id ?? data.contacts[0]?.id ?? "", opportunity_id: firstOpen?.id ?? "" });
  const save = useAction(async (key) => {
    await api.post("/activities", { kind: "task", subject: f.subject, body: f.body || undefined, customer_id: c.id, contact_id: f.contact_id || undefined, opportunity_id: f.opportunity_id || undefined, due_at: fromLocalInput(f.due), timezone: "Asia/Ho_Chi_Minh" }, key);
    clear();
    toast.push({ tone: "success", title: "Đã tạo việc chăm sóc" });
    onClose();
  }, { silent: true });
  const fe = save.error?.fieldErrors;
  return (
    <Modal open={open} onClose={onClose} title="Tạo việc chăm sóc" footer={<><Button onClick={onClose}>Đóng</Button><Button variant="primary" size="lg" loading={save.pending} disabledReason={!online ? "Đang mất mạng: nháp được giữ trên máy, chưa lưu" : f.subject.trim().length < 3 ? "Nhập nội dung việc" : null} onClick={() => save.run()}>Lưu việc</Button></>}>
      <div className="space-y-4">
        {!online ? <Notice tone="warning" title="Mất kết nối: bản nháp chưa lưu">Nội dung được giữ trên thiết bị này. Khi có mạng, bấm Lưu việc để gửi lên máy chủ.</Notice> : null}
        {save.error?.status === 404 ? <Notice tone="warning" title="API hoạt động (nhóm Hoạt động) chưa sẵn sàng">Bản nháp vẫn được giữ trên máy.</Notice> : <ErrorNotice error={save.error} />}
        <Field label="Việc cần làm" htmlFor="ct-subj" required error={fieldErr(fe, "subject")}><Input id="ct-subj" className="text-base" value={f.subject} onChange={(e) => setF((x) => ({ ...x, subject: e.target.value }))} /></Field>
        <Field label="Hạn" htmlFor="ct-due" required error={fieldErr(fe, "due_at")}><Input id="ct-due" type="datetime-local" className="text-base" value={f.due} onChange={(e) => setF((x) => ({ ...x, due: e.target.value }))} /></Field>
        <Field label="Người liên hệ" htmlFor="ct-con"><Select id="ct-con" className="text-base" value={f.contact_id} onChange={(e) => setF((x) => ({ ...x, contact_id: e.target.value }))}><option value="">Không chọn</option>{data.contacts.map((x) => <option key={x.id} value={x.id}>{x.display_name}</option>)}</Select></Field>
        <Field label="Gắn cơ hội" htmlFor="ct-opp"><Select id="ct-opp" className="text-base" value={f.opportunity_id} onChange={(e) => setF((x) => ({ ...x, opportunity_id: e.target.value }))}><option value="">Không gắn</option>{data.opportunities.filter((o) => o.status === "open").map((o) => <option key={o.id} value={o.id}>{o.code} · {o.name}</option>)}</Select></Field>
        <Field label="Ghi chú" htmlFor="ct-body"><Textarea id="ct-body" className="text-base" rows={3} value={f.body} onChange={(e) => setF((x) => ({ ...x, body: e.target.value }))} /></Field>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- Gọi nhanh: xác nhận rõ trước khi mở tel:
export function QuickCall({ contact, size = "lg", className }: { contact: Contact360 | null | undefined; size?: "sm" | "md" | "lg"; className?: string }) {
  const [open, setOpen] = React.useState(false);
  const phoneCheck = contact?.contactability.find((x) => x.channel === "phone" && x.purpose === "care");
  const reason = !contact ? "Chưa có người liên hệ" : contact.contact_masked ? "Số điện thoại đã được che theo quyền của bạn" : !contact.phone ? "Người liên hệ chưa có số điện thoại" : !contact.callable ? phoneCheck?.reason ?? "Khách không cho phép gọi chăm sóc" : null;
  return (
    <>
      <Button size={size} className={className} icon={<Phone className="h-4 w-4" />} disabledReason={reason} onClick={() => setOpen(true)}>Gọi nhanh</Button>
      <ConfirmDialog open={open} onClose={() => setOpen(false)} title="Xác nhận gọi khách" confirmLabel="Gọi ngay" onConfirm={() => { setOpen(false); window.location.href = `tel:${contact!.phone}`; }}
        description={<div className="space-y-1.5 text-[15px]"><p>Gọi <strong>{contact?.display_name}</strong> qua số <strong className="tabular-nums">{contact?.phone}</strong>?</p><p className="text-sm text-muted">Mục đích: chăm sóc. Quyền liên hệ: {phoneCheck?.consent_status === "granted" ? "khách đã đồng ý" : "chưa có xác nhận đồng ý, trao đổi đúng mục đích"}. Ghi kết quả cuộc gọi sau khi gọi.</p></div>} />
    </>
  );
}

// ---------------------------------------------------------------- Quyền liên hệ (rút lại → máy chủ thêm danh sách chặn trước)
export function ConsentDialog({ data, open, onClose, onSaved }: { data: Customer360; open: boolean; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [f, setF] = React.useState({ contact_id: data.contacts.find((x) => x.is_primary)?.id ?? "", channel: "email", purpose: "marketing", status: "withdrawn", source: "", text_version: "", note: "" });
  const save = useAction(async (key) => {
    const r = await api.post<{ suppression_id: string | null }>(`/customers/${data.customer.id}/consents`, { contact_id: f.contact_id || null, channel: f.channel, purpose: f.purpose, status: f.status, source: f.source, text_version: f.text_version || null, note: f.note || null }, key);
    toast.push({ tone: "success", title: r.data.suppression_id ? "Đã ghi nhận và thêm danh sách chặn" : "Đã ghi nhận quyền liên hệ", detail: r.meta?.warnings?.join(" · ") || undefined });
    onSaved();
    onClose();
  }, { silent: true });
  const fe = save.error?.fieldErrors;
  const revoke = f.status === "withdrawn" || f.status === "denied";
  return (
    <Modal open={open} onClose={onClose} title="Ghi nhận quyền liên hệ" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant={revoke ? "danger" : "primary"} loading={save.pending} disabledReason={f.source.trim().length < 3 ? "Nhập nguồn xác nhận" : null} onClick={() => save.run()}>{revoke ? "Ghi nhận từ chối" : "Ghi nhận"}</Button></>}>
      <div className="space-y-4">
        <ErrorNotice error={save.error} />
        {revoke ? <Notice tone="warning" title="Khách từ chối hoặc rút lại">Hệ thống thêm danh sách chặn trước, mọi việc gửi đã lên lịch sẽ bị chặn ngay trước khi gửi. Từ chối tiếp thị không đồng nghĩa từ chối tin giao dịch.</Notice> : null}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Người liên hệ" htmlFor="cs-con"><Select id="cs-con" value={f.contact_id} onChange={(e) => setF({ ...f, contact_id: e.target.value })}><option value="">Toàn bộ khách hàng</option>{data.contacts.map((x) => <option key={x.id} value={x.id}>{x.display_name}</option>)}</Select></Field>
          <Field label="Kênh" htmlFor="cs-ch"><Select id="cs-ch" value={f.channel} onChange={(e) => setF({ ...f, channel: e.target.value })}>{CHANNELS.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}</Select></Field>
          <Field label="Mục đích" htmlFor="cs-pu"><Select id="cs-pu" value={f.purpose} onChange={(e) => setF({ ...f, purpose: e.target.value })}>{PURPOSES.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}</Select></Field>
          <Field label="Trạng thái" htmlFor="cs-st"><Select id="cs-st" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>{CONSENT_STATUSES.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}</Select></Field>
          <Field label="Nguồn xác nhận" htmlFor="cs-src" required error={fieldErr(fe, "source")}><Input id="cs-src" value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })} placeholder="Khách trả lời email ngày..." /></Field>
          <Field label="Phiên bản văn bản đồng ý" htmlFor="cs-tv"><Input id="cs-tv" value={f.text_version} onChange={(e) => setF({ ...f, text_version: e.target.value })} placeholder="consent-v2" /></Field>
        </div>
        <Field label="Ghi chú" htmlFor="cs-note"><Textarea id="cs-note" rows={2} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- Yêu cầu dữ liệu cá nhân
export function DataRequestDialog({ customerId, open, onClose, onSaved }: { customerId: string; open: boolean; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [f, setF] = React.useState({ kind: "export", requested_via: "", note: "" });
  const save = useAction(async (key) => {
    const r = await api.post(`/customers/${customerId}/data-requests`, { kind: f.kind, requested_via: f.requested_via, note: f.note || null }, key);
    toast.push({ tone: "success", title: "Đã tiếp nhận yêu cầu dữ liệu", detail: r.meta?.warnings?.[0] });
    onSaved();
    onClose();
  }, { silent: true });
  return (
    <Modal open={open} onClose={onClose} title="Tiếp nhận yêu cầu dữ liệu cá nhân" size="sm" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={save.pending} disabledReason={f.requested_via.trim().length < 3 ? "Nhập kênh khách gửi yêu cầu" : null} onClick={() => save.run()}>Tiếp nhận</Button></>}>
      <div className="space-y-4">
        <ErrorNotice error={save.error} />
        <p className="text-sm text-muted">Yêu cầu đi vào quy trình có người chịu trách nhiệm và kiểm tra danh tính. Hệ thống không tự xoá dữ liệu; hạn lưu theo chính sách của doanh nghiệp.</p>
        <Field label="Loại yêu cầu" htmlFor="dr-kind"><Select id="dr-kind" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="export">Xuất dữ liệu</option><option value="correct">Sửa dữ liệu</option><option value="delete">Xoá dữ liệu</option></Select></Field>
        <Field label="Kênh tiếp nhận" htmlFor="dr-via" required><Input id="dr-via" value={f.requested_via} onChange={(e) => setF({ ...f, requested_via: e.target.value })} placeholder="Email khách gửi CSKH" /></Field>
        <Field label="Ghi chú" htmlFor="dr-note"><Textarea id="dr-note" rows={2} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- Hợp nhất có so sánh trường
interface MergePreview { primary: { id: string; code: string; display_name: string; version: number }; merged: { id: string; code: string; display_name: string; version: number }; fields: { key: string; label: string; primary: unknown; merged: unknown; conflict: boolean }[]; affected: Record<string, number>; shared_contact: boolean; kind_mismatch: boolean; rules: string[] }
const AFFECTED_LABELS: Record<string, string> = { opportunities: "Cơ hội", activities: "Hoạt động", quotes: "Báo giá", inbox_threads: "Hội thoại", consents: "Đồng ý liên hệ", suppressions: "Danh sách chặn", contacts: "Người liên hệ", accounts: "Doanh nghiệp", segment_members: "Phân khúc", entitlements: "Quyền lợi", support_cases: "Yêu cầu hỗ trợ", handoffs: "Bàn giao", order_links: "Đơn hàng", data_requests: "Yêu cầu dữ liệu", sequence_enrollments: "Chuỗi chăm sóc", touchpoints: "Điểm chạm marketing", record_shares_kept: "Chia sẻ giữ trên hồ sơ cũ" };
export function MergeDialog({ primaryId, mergedId, open, onClose, onMerged, candidateId }: { primaryId: string; mergedId: string; open: boolean; onClose: () => void; onMerged: (id: string) => void; candidateId?: string }) {
  const toast = useToast();
  const pv = useApi<MergePreview>(open ? `/customers/merge/preview?primary_id=${primaryId}&merged_id=${mergedId}` : null);
  const [choices, setChoices] = React.useState<Record<string, string>>({});
  const [ack, setAck] = React.useState(false);
  const [reason, setReason] = React.useState("");
  const save = useAction(async (key) => {
    const d = pv.data!;
    await api.post("/customers/merge", { primary_id: primaryId, merged_id: mergedId, reason, candidate_id: candidateId, acknowledge_shared_contact: ack || undefined, expected_versions: { primary: d.primary.version, merged: d.merged.version }, field_choices: choices }, key);
    toast.push({ tone: "success", title: `Đã hợp nhất ${d.merged.code} vào ${d.primary.code}` });
    onMerged(primaryId);
    onClose();
  }, { silent: true });
  const d = pv.data;
  return (
    <Modal open={open} onClose={onClose} title="So sánh và hợp nhất hồ sơ" size="lg" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="danger" loading={save.pending} disabledReason={!d ? "Đang tải so sánh" : d.kind_mismatch ? "Không hợp nhất cá nhân với doanh nghiệp" : d.shared_contact && !ack ? "Xác nhận đã kiểm tra số dùng chung" : reason.trim().length < 5 ? "Nhập lý do hợp nhất" : null} onClick={() => save.run()}>Hợp nhất</Button></>}>
      {pv.error ? <ErrorNotice error={pv.error} /> : !d ? <p className="text-sm text-muted">Đang tải so sánh…</p> : (
        <div className="space-y-4">
          {save.error?.code === "VERSION_CONFLICT" ? <VersionConflict onReload={() => pv.reload()} /> : <ErrorNotice error={save.error} />}
          <div className="overflow-x-auto rounded-lg border border-border">
            <table className="w-full text-sm">
              <thead className="bg-table-head"><tr><th className="px-3 py-2 text-left">Trường</th><th className="px-3 py-2 text-left">Hồ sơ chính {d.primary.code}</th><th className="px-3 py-2 text-left">Hồ sơ gộp vào {d.merged.code}</th></tr></thead>
              <tbody>
                {d.fields.map((fl) => (
                  <tr key={fl.key} className="border-t border-border">
                    <td className="px-3 py-2 font-semibold text-navy">{fl.label}{fl.conflict ? <span className="ml-1 text-xs text-warning">(khác nhau)</span> : null}</td>
                    {(["primary", "merged"] as const).map((side) => (
                      <td key={side} className="px-3 py-2">
                        <label className="flex items-center gap-2">
                          <input type="radio" name={`mg-${fl.key}`} disabled={!fl.conflict} checked={(choices[fl.key] ?? "primary") === side} onChange={() => setChoices((c) => ({ ...c, [fl.key]: side }))} />
                          <span>{String(fl[side] ?? "Trống")}</span>
                        </label>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div>
            <p className="mb-1 text-sm font-semibold text-navy">Quan hệ sẽ chuyển sang hồ sơ chính</p>
            <ul className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-3">
              {Object.entries(d.affected).filter(([, n]) => n > 0).map(([k, n]) => <li key={k}><span className="text-muted">{AFFECTED_LABELS[k] ?? k}:</span> <strong className="tabular-nums">{n}</strong></li>)}
            </ul>
          </div>
          <ul className="list-disc space-y-0.5 pl-5 text-xs text-muted">{d.rules.map((r) => <li key={r}>{r}</li>)}</ul>
          {d.shared_contact ? <Checkbox label="Tôi đã kiểm tra đây là cùng một người, không chỉ dùng chung số điện thoại" checked={ack} onChange={setAck} /> : null}
          <Field label="Lý do hợp nhất" htmlFor="mg-reason" required><Textarea id="mg-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        </div>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------- Thêm người liên hệ doanh nghiệp (liên kết người đã có hoặc tạo mới)
export function AddAccountContactDialog({ accountId, open, onClose, onSaved }: { accountId: string; open: boolean; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [mode, setMode] = React.useState<"link" | "new">("link");
  const [q, setQ] = React.useState("");
  const [found, setFound] = React.useState<{ id: string; display_name: string; title: string | null; email: string | null; phone: string | null; customers: { id: string; display_name: string }[] }[]>([]);
  const [picked, setPicked] = React.useState<string>("");
  const [f, setF] = React.useState({ display_name: "", phone: "", email: "", title: "", role: "user", valid_from: "", valid_to: "", is_primary: false, note: "" });
  const [cands, setCands] = React.useState<any[] | null>(null);
  React.useEffect(() => {
    if (!open || mode !== "link" || q.trim().length < 2) { setFound([]); return; }
    const t = setTimeout(() => api.get<any[]>(`/contacts?q=${encodeURIComponent(q.trim())}`).then((r) => setFound(r.data)).catch(() => setFound([])), 200);
    return () => clearTimeout(t);
  }, [q, open, mode]);
  const save = useAction(async (key, confirm: boolean) => {
    const base = { role: f.role, is_primary: f.is_primary || undefined, valid_from: f.valid_from || null, valid_to: f.valid_to || null, note: f.note || null };
    const body = mode === "link" ? { ...base, contact_id: picked } : { ...base, contact: { display_name: f.display_name, phone: f.phone || null, email: f.email || null, title: f.title || null }, confirm_duplicates: confirm || undefined };
    try {
      const r = await api.post<{ created_contact: boolean }>(`/accounts/${accountId}/contacts`, body, key);
      toast.push({ tone: "success", title: r.data.created_contact ? "Đã thêm người liên hệ mới" : "Đã liên kết người liên hệ đã có (không nhân bản danh tính)" });
      onSaved();
      onClose();
    } catch (e) {
      const err = e as ApiError;
      if (err.code === "DUPLICATE_SUSPECTED") { setCands((err.details?.candidates as any[]) ?? []); return; }
      throw e;
    }
  }, { silent: true });
  const fe = save.error?.fieldErrors;
  return (
    <Modal open={open} onClose={onClose} title="Thêm người liên hệ" size="lg" footer={<><Button onClick={onClose}>Huỷ</Button>{cands && mode === "new" ? <Button variant="warning" loading={save.pending} onClick={() => save.run(true)}>Vẫn tạo người mới</Button> : null}<Button variant="primary" icon={<UserPlus className="h-4 w-4" />} loading={save.pending} disabledReason={mode === "link" && !picked ? "Chọn người liên hệ đã có" : mode === "new" && f.display_name.trim().length < 2 ? "Nhập họ tên" : null} onClick={() => save.run(false)}>{mode === "link" ? "Liên kết" : "Thêm"}</Button></>}>
      <div className="space-y-4">
        <ErrorNotice error={save.error && save.error.code !== "DUPLICATE_SUSPECTED" ? save.error : null} />
        <div role="radiogroup" aria-label="Cách thêm" className="inline-flex rounded-md border border-border-strong p-0.5">
          {(["link", "new"] as const).map((m) => <button key={m} type="button" role="radio" aria-checked={mode === m} onClick={() => { setMode(m); setCands(null); }} className={`rounded px-3 py-1.5 text-[13px] font-semibold ${mode === m ? "bg-primary text-white" : "text-muted"}`}>{m === "link" ? "Liên kết người đã có" : "Tạo người mới"}</button>)}
        </div>
        {mode === "link" ? (
          <div className="space-y-2">
            <div className="relative"><Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden /><Input aria-label="Tìm người liên hệ" className="pl-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Tìm theo tên, email, số điện thoại" /></div>
            <ul className="max-h-56 divide-y divide-border overflow-y-auto rounded-lg border border-border">
              {found.length ? found.map((c) => (
                <li key={c.id}><label className="flex cursor-pointer items-start gap-2 px-3 py-2 text-sm hover:bg-subtle"><input type="radio" name="pick-contact" checked={picked === c.id} onChange={() => setPicked(c.id)} className="mt-1" /><span><span className="font-semibold text-navy">{c.display_name}</span>{c.title ? ` · ${c.title}` : ""}<span className="block text-xs text-muted">{[c.phone, c.email].filter(Boolean).join(" · ")} · {c.customers.map((x) => x.display_name).join(", ")}</span></span></label></li>
              )) : <li className="px-3 py-3 text-sm text-muted">{q.trim().length < 2 ? "Nhập ít nhất 2 ký tự" : "Không tìm thấy người liên hệ trong phạm vi của bạn"}</li>}
            </ul>
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2">
            {cands ? <div className="sm:col-span-2"><Notice tone="warning" title="Có người liên hệ cùng điện thoại hoặc email">Nếu là cùng một người, chuyển sang “Liên kết người đã có”. {cands.map((c) => c.contact_name).join(", ")}{cands.some((c) => c.shared_contact) ? " (có thể là số dùng chung)" : ""}</Notice></div> : null}
            <Field label="Họ tên" htmlFor="ac-name" required error={fieldErr(fe, "contact.display_name")}><Input id="ac-name" value={f.display_name} onChange={(e) => setF({ ...f, display_name: e.target.value })} /></Field>
            <Field label="Chức danh" htmlFor="ac-title"><Input id="ac-title" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
            <Field label="Điện thoại" htmlFor="ac-phone" error={fieldErr(fe, "contact.phone")}><Input id="ac-phone" inputMode="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
            <Field label="Email" htmlFor="ac-email" error={fieldErr(fe, "contact.email")}><Input id="ac-email" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
          </div>
        )}
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Vai trò mua hàng" htmlFor="ac-role"><Select id="ac-role" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>{ROLE_OPTIONS.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}</Select></Field>
          <Field label="Hiệu lực từ" htmlFor="ac-from"><Input id="ac-from" type="date" value={f.valid_from} onChange={(e) => setF({ ...f, valid_from: e.target.value })} /></Field>
          <Field label="Đến (tuỳ chọn)" htmlFor="ac-to" error={fieldErr(fe, "valid_to")}><Input id="ac-to" type="date" value={f.valid_to} onChange={(e) => setF({ ...f, valid_to: e.target.value })} /></Field>
        </div>
        <Checkbox label="Đầu mối chính của doanh nghiệp" checked={f.is_primary} onChange={(v) => setF({ ...f, is_primary: v })} />
      </div>
    </Modal>
  );
}

