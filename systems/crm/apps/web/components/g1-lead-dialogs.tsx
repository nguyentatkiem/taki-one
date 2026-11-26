"use client";
/**
 * G1 · hộp thoại thao tác trên một lead (M05): nhận lead (compare-and-swap, người sau thấy chủ mới), phân công/chuyển chủ có lý do,
 * sửa thông tin (expected_version, 409 không ghi đè), cập nhật qualification ("Chưa biết" hợp lệ), đổi trạng thái theo máy trạng thái,
 * bỏ qua gợi ý trùng, hợp nhất có so sánh trường + chọn giá trị xung đột + số quan hệ bị ảnh hưởng.
 */
import * as React from "react";
import { ArrowLeftRight, CheckCircle2, GitMerge } from "lucide-react";
import { Button, Checkbox, Field, Input, Modal, Notice, Select, StatusBadge, Textarea, useToast } from "@taki/design-system";
import { MemberPicker, MissingList, VersionConflict, type MemberLite } from "@/components/common";
import { api, useAction, type ApiError } from "@/lib/api";
import { isoToLocalInput, localInputToIso, REASON_REQUIRED, useLeadReference, type LeadDetail } from "@/components/g1-lead-common";

function ErrorNotice({ err, onReload }: { err: ApiError | null; onReload?: () => void }) {
  if (!err) return null;
  if (err.code === "VERSION_CONFLICT" && onReload) return <VersionConflict onReload={onReload} />;
  return <Notice tone="danger">{err.message}{err.requestId ? <span className="block text-xs text-muted">Mã yêu cầu {err.requestId}</span> : null}</Notice>;
}

// ---------------------------------------------------------------- Nhận lead

export function AcceptLeadButton({ lead, onDone, fullWidth }: { lead: LeadDetail; onDone: () => void; fullWidth?: boolean }) {
  const toast = useToast();
  const [msg, setMsg] = React.useState<string | null>(null);
  const act = useAction(async (key: string) => api.post<{ version: number; claimed: boolean; already_accepted: boolean }>(`/leads/${lead.id}/accept`, { expected_version: lead.version }, key), { silent: true });
  React.useEffect(() => {
    const e = act.error;
    if (!e) return;
    const owner = (e.details as { owner?: { display_name?: string } } | undefined)?.owner?.display_name;
    setMsg(owner ? `Lead đã có người nhận: ${owner}. Không có hai chủ sở hữu; tải lại để xem chủ mới.` : e.message);
  }, [act.error]);
  return (
    <span className={fullWidth ? "block w-full" : "inline-block"}>
      <Button variant="primary" className={fullWidth ? "w-full" : undefined} icon={<CheckCircle2 className="h-4 w-4" />} loading={act.pending}
        onClick={async () => {
          setMsg(null);
          const r = await act.run();
          if (r) {
            toast.push({ tone: "success", title: r.data.already_accepted ? "Bạn đã nhận lead này trước đó" : r.data.claimed ? `Đã nhận ${lead.code} từ hàng chờ` : `Đã nhận lead ${lead.code}` });
            onDone();
          }
        }}>
        Nhận lead
      </Button>
      {msg ? <span className="mt-1.5 block text-sm text-danger" role="alert">{msg} <button type="button" className="text-primary underline" onClick={onDone}>Tải lại</button></span> : null}
    </span>
  );
}

// ---------------------------------------------------------------- Phân công / chuyển chủ

export function AssignDialog({ lead, open, onClose, onDone }: { lead: LeadDetail; open: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [owner, setOwner] = React.useState<MemberLite[]>([]);
  const [reason, setReason] = React.useState("");
  const [moveActs, setMoveActs] = React.useState(true);
  const [overCap, setOverCap] = React.useState(false);
  React.useEffect(() => {
    if (open) { setOwner([]); setReason(""); setMoveActs(true); setOverCap(false); }
  }, [open]);
  const act = useAction(async (key: string) => api.post<{ version: number; transferred_activities: number }>(`/leads/${lead.id}/assign`, { owner_id: owner[0]?.id, reason: reason.trim(), expected_version: lead.version, transfer_open_activities: lead.owner ? moveActs : undefined, allow_over_capacity: overCap || undefined }, key), { silent: true });
  const capacityErr = act.error?.code === "CONFLICT" && (act.error.details as { reason?: string } | undefined)?.reason === "capacity";
  const missing = !owner.length ? "Chọn người nhận" : reason.trim().length < 5 ? "Nhập lý do tối thiểu 5 ký tự" : null;
  return (
    <Modal open={open} onClose={onClose} title={lead.owner ? `Chuyển chủ lead ${lead.code}` : `Phân công lead ${lead.code}`}
      footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" icon={<ArrowLeftRight className="h-4 w-4" />} loading={act.pending} disabledReason={missing}
        onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: `Đã ${lead.owner ? "chuyển" : "phân công"} ${lead.code} cho ${owner[0]?.display_name}`, detail: r.data.transferred_activities ? `Chuyển ${r.data.transferred_activities} việc đang mở` : "Người nhận cần nhận lead trong hạn SLA" }); onDone(); } }}>Xác nhận</Button></>}>
      <div className="space-y-4">
        {lead.owner ? <p className="text-sm text-muted">Đang phụ trách: <span className="font-semibold text-navy">{lead.owner.display_name}</span>. Lịch sử chủ sở hữu được giữ để báo cáo không quy kết quả cũ cho người mới.</p> : null}
        <Field label="Người nhận" htmlFor="g1-assign-owner" required hint="Chỉ người đang nhận lead; máy chủ kiểm tra lại nghỉ phép, khoá, hạn mức và phạm vi đội">
          <MemberPicker id="g1-assign-owner" value={owner} onChange={setOwner} assignable exclude={lead.owner ? [lead.owner.id] : []} label="Chọn người nhận lead" />
        </Field>
        {owner[0]?.on_leave ? <Notice tone="warning">{owner[0].display_name} đang nghỉ phép; máy chủ sẽ từ chối giao lead mới.</Notice> : null}
        <Field label="Lý do" htmlFor="g1-assign-reason" required>
          <Textarea id="g1-assign-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        {lead.owner ? <Checkbox label="Chuyển các việc đang mở của lead cho người nhận" checked={moveActs} onChange={setMoveActs} /> : null}
        {capacityErr ? <Checkbox label="Vẫn giao dù người nhận đã đủ hạn mức" description="Ghi vào nhật ký cùng lý do" checked={overCap} onChange={setOverCap} /> : null}
        <ErrorNotice err={act.error} onReload={onDone} />
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- Sửa thông tin

export function EditLeadDialog({ lead, open, onClose, onDone }: { lead: LeadDetail; open: boolean; onClose: () => void; onDone: () => void }) {
  const ref = useLeadReference();
  const toast = useToast();
  const init = React.useCallback(() => ({
    full_name: lead.full_name ?? "", org_name: lead.org_name ?? "", title: lead.title ?? "", phone: lead.contact_masked ? "" : lead.phone_raw ?? lead.phone ?? "", email: lead.contact_masked ? "" : lead.email ?? "",
    region: lead.region ?? "", need: lead.need ?? "", product_interest: lead.product?.id ?? "", campaign_id: lead.campaign?.id ?? "", next_action: lead.next_action ?? "", next_action_due_at: isoToLocalInput(lead.next_action_due_at), attribution_reason: ""
  }), [lead]);
  const [f, setF] = React.useState(init);
  React.useEffect(() => { if (open) setF(init()); }, [open, init]);
  const set = (k: keyof ReturnType<typeof init>) => (v: string) => setF((x) => ({ ...x, [k]: v }));
  const campaignChanged = (f.campaign_id || null) !== (lead.campaign?.id ?? null);
  const act = useAction(async (key: string) => {
    const body: Record<string, unknown> = { expected_version: lead.version };
    const put = (k: string, v: string | null, orig: string | null) => { if ((v ?? "") !== (orig ?? "")) body[k] = v || null; };
    put("full_name", f.full_name.trim(), lead.full_name);
    put("org_name", f.org_name.trim(), lead.org_name);
    put("title", f.title.trim(), lead.title);
    if (!lead.contact_masked) {
      put("phone", f.phone.trim(), lead.phone_raw ?? lead.phone);
      put("email", f.email.trim(), lead.email);
    }
    put("region", f.region.trim(), lead.region);
    put("need", f.need.trim(), lead.need);
    put("product_interest", f.product_interest, lead.product?.id ?? null);
    put("next_action", f.next_action.trim(), lead.next_action);
    if (f.next_action_due_at !== isoToLocalInput(lead.next_action_due_at)) body.next_action_due_at = localInputToIso(f.next_action_due_at);
    if (campaignChanged) { body.campaign_id = f.campaign_id || null; body.attribution_reason = f.attribution_reason.trim(); }
    return api.patch<{ version: number; status: string; routed: { owner_id: string | null; queued: boolean } | null }>(`/leads/${lead.id}`, body, key);
  }, { silent: true });
  const fe = act.error?.fieldErrors ?? {};
  return (
    <Modal open={open} onClose={onClose} title={`Sửa lead ${lead.code}`} size="lg"
      footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={campaignChanged && f.attribution_reason.trim().length < 5 ? "Đổi chiến dịch cần lý do" : null}
        onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: "Đã lưu thay đổi", detail: r.data.routed ? (r.data.routed.owner_id ? "Lead đủ liên hệ, đã chạy chia lead" : "Lead đủ liên hệ, vào hàng chờ") : undefined }); onDone(); } }}>Lưu</Button></>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Họ tên" htmlFor="g1-e-name" error={fe.full_name}><Input id="g1-e-name" value={f.full_name} onChange={(e) => set("full_name")(e.target.value)} /></Field>
        <Field label="Tổ chức" htmlFor="g1-e-org" error={fe.org_name}><Input id="g1-e-org" value={f.org_name} onChange={(e) => set("org_name")(e.target.value)} /></Field>
        <Field label="Điện thoại" htmlFor="g1-e-phone" error={fe.phone} hint={lead.contact_masked ? "Liên hệ đã che theo quyền, không sửa được" : undefined}><Input id="g1-e-phone" inputMode="tel" value={f.phone} disabled={lead.contact_masked} onChange={(e) => set("phone")(e.target.value)} invalid={Boolean(fe.phone)} /></Field>
        <Field label="Email" htmlFor="g1-e-email" error={fe.email}><Input id="g1-e-email" type="email" value={f.email} disabled={lead.contact_masked} onChange={(e) => set("email")(e.target.value)} invalid={Boolean(fe.email)} /></Field>
        <Field label="Chức danh" htmlFor="g1-e-title"><Input id="g1-e-title" value={f.title} onChange={(e) => set("title")(e.target.value)} /></Field>
        <Field label="Địa bàn" htmlFor="g1-e-region"><Input id="g1-e-region" value={f.region} onChange={(e) => set("region")(e.target.value)} /></Field>
        <Field label="Sản phẩm quan tâm" htmlFor="g1-e-product" error={fe.product_interest}>
          <Select id="g1-e-product" value={f.product_interest} onChange={(e) => set("product_interest")(e.target.value)}>
            <option value="">Chưa xác định</option>
            {(ref.data?.products ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </Field>
        <Field label="Chiến dịch ghi nhận" htmlFor="g1-e-campaign">
          <Select id="g1-e-campaign" value={f.campaign_id} onChange={(e) => set("campaign_id")(e.target.value)}>
            <option value="">Không gắn chiến dịch</option>
            {(ref.data?.campaigns ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </Field>
        {campaignChanged ? <Field className="sm:col-span-2" label="Lý do đổi chiến dịch" htmlFor="g1-e-attr" required error={fe.attribution_reason} hint="Lưu vào lịch sử attribution, không sửa nguồn chỉ để đổi người được ghi nhận"><Textarea id="g1-e-attr" rows={2} value={f.attribution_reason} onChange={(e) => set("attribution_reason")(e.target.value)} /></Field> : null}
        <Field className="sm:col-span-2" label="Nhu cầu" htmlFor="g1-e-need"><Textarea id="g1-e-need" rows={2} value={f.need} onChange={(e) => set("need")(e.target.value)} /></Field>
        <Field label="Bước tiếp" htmlFor="g1-e-next"><Input id="g1-e-next" value={f.next_action} onChange={(e) => set("next_action")(e.target.value)} /></Field>
        <Field label="Hạn bước tiếp" htmlFor="g1-e-due" error={fe.next_action_due_at}><Input id="g1-e-due" type="datetime-local" value={f.next_action_due_at} onChange={(e) => set("next_action_due_at")(e.target.value)} /></Field>
        <div className="sm:col-span-2"><ErrorNotice err={act.error} onReload={() => { onDone(); }} /></div>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- Qualification

export function QualificationDialog({ lead, open, onClose, onDone }: { lead: LeadDetail; open: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const init = React.useCallback(() => Object.fromEntries(lead.qualification.map((q) => [q.key, q.value ?? ""])) as Record<string, string>, [lead]);
  const [v, setV] = React.useState<Record<string, string>>(init);
  React.useEffect(() => { if (open) setV(init()); }, [open, init]);
  const act = useAction(async (key: string) => api.patch(`/leads/${lead.id}`, { expected_version: lead.version, qualification: v }, key), { silent: true });
  return (
    <Modal open={open} onClose={onClose} title="Cập nhật thông tin xác minh"
      footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: "Đã lưu thông tin xác minh", detail: "Điểm lead được tính lại theo quy tắc hiện hành" }); onDone(); } }}>Lưu</Button></>}>
      <div className="space-y-4">
        <Notice tone="info">"Chưa biết" là trạng thái hợp lệ. Không nhập dữ liệu giả; ngân sách và người quyết định chỉ ghi khi khách đã cung cấp.</Notice>
        {lead.qualification.map((q) => {
          const unknown = v[q.key] === "unknown";
          return (
            <div key={q.key} className="space-y-1.5">
              <Field label={q.label} htmlFor={`g1-q-${q.key}`}>
                {q.key === "decision_role" ? (
                  <Select id={`g1-q-${q.key}`} value={unknown ? "" : v[q.key] ?? ""} disabled={unknown} onChange={(e) => setV((x) => ({ ...x, [q.key]: e.target.value }))}>
                    <option value="">Chưa ghi</option>
                    <option value="decision_maker">Người quyết định</option>
                    <option value="influencer">Người ảnh hưởng</option>
                    <option value="user">Người sử dụng</option>
                  </Select>
                ) : q.key === "company_size" ? (
                  <Select id={`g1-q-${q.key}`} value={unknown ? "" : v[q.key] ?? ""} disabled={unknown} onChange={(e) => setV((x) => ({ ...x, [q.key]: e.target.value }))}>
                    <option value="">Chưa ghi</option>
                    {["1-10", "10-50", "50-200", "200+"].map((s) => <option key={s} value={s}>{s} nhân sự</option>)}
                  </Select>
                ) : (
                  <Input id={`g1-q-${q.key}`} value={unknown ? "" : v[q.key] ?? ""} disabled={unknown} onChange={(e) => setV((x) => ({ ...x, [q.key]: e.target.value }))} />
                )}
              </Field>
              <Checkbox label="Chưa biết (khách chưa cung cấp)" checked={unknown} onChange={(c) => setV((x) => ({ ...x, [q.key]: c ? "unknown" : "" }))} />
            </div>
          );
        })}
        <ErrorNotice err={act.error} onReload={onDone} />
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- Đổi trạng thái

export function TransitionDialog({ lead, open, onClose, onDone }: { lead: LeadDetail; open: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const ref = useLeadReference();
  const [to, setTo] = React.useState(lead.transitions[0]?.to ?? "");
  const [reason, setReason] = React.useState("");
  const [need, setNeed] = React.useState(lead.need ?? "");
  const [product, setProduct] = React.useState(lead.product?.id ?? "");
  const [next, setNext] = React.useState(lead.next_action ?? "");
  const [due, setDue] = React.useState(isoToLocalInput(lead.next_action_due_at));
  React.useEffect(() => {
    if (!open) return;
    setTo(lead.transitions.find((t) => t.to === "qualified")?.to ?? lead.transitions[0]?.to ?? "");
    setReason(""); setNeed(lead.need ?? ""); setProduct(lead.product?.id ?? ""); setNext(lead.next_action ?? ""); setDue(isoToLocalInput(lead.next_action_due_at));
  }, [open, lead]);
  const act = useAction(async (key: string) => {
    const body: Record<string, unknown> = { to, expected_version: lead.version };
    if (reason.trim()) body.reason = reason.trim();
    if (to === "qualified") {
      body.need = need.trim() || null;
      body.product_interest = product || null;
      body.next_action = next.trim() || null;
      body.next_action_due_at = localInputToIso(due);
    }
    return api.post<{ status: string }>(`/leads/${lead.id}/transition`, body, key);
  }, { silent: true });
  const missing = (act.error?.details as { missing?: { key: string; label: string }[] } | undefined)?.missing ?? [];
  const fe = act.error?.fieldErrors ?? {};
  const label = lead.transitions.find((t) => t.to === to)?.label ?? to;
  const blocked = !to ? "Chọn trạng thái" : REASON_REQUIRED.has(to) && reason.trim().length < 5 ? "Nhập lý do tối thiểu 5 ký tự" : null;
  return (
    <Modal open={open} onClose={onClose} title={`Đổi trạng thái lead ${lead.code}`}
      footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={blocked} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: `Đã chuyển sang "${label}"` }); onDone(); } }}>Xác nhận</Button></>}>
      <div className="space-y-4">
        <Field label="Trạng thái mới" htmlFor="g1-t-to">
          <Select id="g1-t-to" value={to} onChange={(e) => setTo(e.target.value)}>
            {lead.transitions.map((t) => <option key={t.to} value={t.to}>{t.label}</option>)}
          </Select>
        </Field>
        {to === "qualified" ? (
          <>
            <Notice tone="info" title="Đủ điều kiện cần nhu cầu, sản phẩm quan tâm, người phụ trách và bước tiếp có hạn">
              {lead.qualified_missing.length ? <MissingList items={lead.qualified_missing} /> : "Lead đã có đủ thông tin bắt buộc."}
            </Notice>
            <Field label="Nhu cầu" htmlFor="g1-t-need" required error={fe.need}><Textarea id="g1-t-need" rows={2} value={need} onChange={(e) => setNeed(e.target.value)} invalid={Boolean(fe.need)} /></Field>
            <Field label="Sản phẩm quan tâm" htmlFor="g1-t-product" required error={fe.product_interest}>
              <Select id="g1-t-product" value={product} onChange={(e) => setProduct(e.target.value)} invalid={Boolean(fe.product_interest)}>
                <option value="">Chưa xác định</option>
                {(ref.data?.products ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Bước tiếp" htmlFor="g1-t-next" required error={fe.next_action}><Input id="g1-t-next" value={next} onChange={(e) => setNext(e.target.value)} invalid={Boolean(fe.next_action)} /></Field>
              <Field label="Hạn bước tiếp" htmlFor="g1-t-due" required error={fe.next_action_due_at}><Input id="g1-t-due" type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} invalid={Boolean(fe.next_action_due_at)} /></Field>
            </div>
            {!lead.owner ? <Notice tone="warning">Lead chưa có người phụ trách; cần phân công trước khi đánh dấu đủ điều kiện.</Notice> : null}
          </>
        ) : null}
        <Field label="Lý do" htmlFor="g1-t-reason" required={REASON_REQUIRED.has(to)} error={fe.reason}>
          <Textarea id="g1-t-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        {missing.length ? <Notice tone="danger" title="Máy chủ báo còn thiếu"><MissingList items={missing} /></Notice> : <ErrorNotice err={act.error} onReload={onDone} />}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- Bỏ qua gợi ý trùng

export function DismissDuplicateDialog({ dupId, open, onClose, onDone }: { dupId: string | null; open: boolean; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = React.useState("");
  React.useEffect(() => { if (open) setReason(""); }, [open]);
  const act = useAction(async (key: string) => api.post(`/leads/duplicates/${dupId}/dismiss`, { reason: reason.trim() }, key));
  return (
    <Modal open={open} onClose={onClose} title="Giữ riêng hai bản ghi" size="sm"
      footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={reason.trim().length < 5 ? "Nhập lý do tối thiểu 5 ký tự" : null} onClick={async () => { const r = await act.run(); if (r) onDone(); }}>Xác nhận không trùng</Button></>}>
      <Field label="Lý do" htmlFor="g1-dismiss-reason" required hint="Ví dụ: hai người trong gia đình dùng chung số điện thoại">
        <Textarea id="g1-dismiss-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
      </Field>
    </Modal>
  );
}

// ---------------------------------------------------------------- Hợp nhất

interface MergePreview {
  primary: { id: string; code: string; name: string; status: string; status_label: string; owner: MemberLite | null; received_at: string | null; version: number; score: number | null };
  merged: MergePreview["primary"];
  fields: { field: string; label: string; primary: string | null; merged: string | null; conflict: boolean; default_choice: "primary" | "merged" }[];
  conflicts: number;
  affected: Record<string, number>;
  note: string;
}
const AFFECTED_LABELS: Record<string, string> = { activities: "Hoạt động", owner_history: "Lịch sử chủ sở hữu", lead_events: "Lịch sử nhận sự kiện", consents: "Đồng ý liên hệ", touchpoints: "Điểm chạm marketing", inbox_threads: "Hội thoại hộp thư" };

export function MergeDialog({ leadId, otherId, open, onClose, onDone }: { leadId: string; otherId: string; open: boolean; onClose: () => void; onDone: (primaryId: string) => void }) {
  const toast = useToast();
  const [primaryId, setPrimaryId] = React.useState(leadId);
  const mergedId = primaryId === leadId ? otherId : leadId;
  const [p, setP] = React.useState<MergePreview | null>(null);
  const [err, setErr] = React.useState<ApiError | null>(null);
  const [choices, setChoices] = React.useState<Record<string, "primary" | "merged">>({});
  const [reason, setReason] = React.useState("");
  const [tick, setTick] = React.useState(0);
  React.useEffect(() => { if (open) { setPrimaryId(leadId); setReason(""); } }, [open, leadId]);
  React.useEffect(() => {
    if (!open) return;
    setP(null);
    setErr(null);
    api.post<MergePreview>("/leads/merge/preview", { primary_id: primaryId, merged_id: mergedId })
      .then((r) => { setP(r.data); setChoices(Object.fromEntries(r.data.fields.filter((f) => f.default_choice === "merged" || f.conflict).map((f) => [f.field, f.default_choice]))); })
      .catch((e) => setErr(e as ApiError));
  }, [open, primaryId, mergedId, tick]);
  const act = useAction(async (key: string) => api.post<{ primary_id: string }>("/leads/merge", { primary_id: primaryId, merged_id: mergedId, field_choices: choices, reason: reason.trim(), expected_versions: { primary: p?.primary.version, merged: p?.merged.version } }, key), { silent: true });
  return (
    <Modal open={open} onClose={onClose} title="Hợp nhất lead trùng" size="lg"
      footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" icon={<GitMerge className="h-4 w-4" />} loading={act.pending} disabledReason={!p ? "Đang tải so sánh" : reason.trim().length < 5 ? "Nhập lý do tối thiểu 5 ký tự" : null}
        onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: `Đã hợp nhất ${p?.merged.code} vào ${p?.primary.code}` }); onDone(r.data.primary_id); } }}>Hợp nhất</Button></>}>
      {err ? <ErrorNotice err={err} /> : !p ? <p className="text-sm text-muted" role="status">Đang tải so sánh trường…</p> : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span>Hồ sơ chính: <span className="font-semibold text-navy">{p.primary.code} {p.primary.name}</span></span>
            <Button size="sm" variant="ghost" icon={<ArrowLeftRight className="h-4 w-4" />} onClick={() => setPrimaryId(mergedId)}>Đổi hồ sơ chính</Button>
          </div>
          <div className="overflow-x-auto rounded-md border border-border">
            <table className="w-full min-w-[520px] text-sm">
              <caption className="sr-only">So sánh trường hai lead</caption>
              <thead className="bg-table-head">
                <tr><th scope="col" className="px-3 py-2 text-left">Trường</th><th scope="col" className="px-3 py-2 text-left">{p.primary.code} (chính)</th><th scope="col" className="px-3 py-2 text-left">{p.merged.code}</th></tr>
              </thead>
              <tbody>
                {p.fields.map((f) => (
                  <tr key={f.field} className="border-t border-border">
                    <th scope="row" className="px-3 py-2 text-left font-medium text-navy">{f.label}{f.conflict ? <StatusBadge tone="warning" className="ml-2">Xung đột</StatusBadge> : null}</th>
                    {(["primary", "merged"] as const).map((side) => (
                      <td key={side} className="px-3 py-2">
                        <label className="flex items-start gap-2">
                          <input type="radio" name={`mf-${f.field}`} className="mt-1 h-4 w-4 accent-[var(--color-primary)]" checked={(choices[f.field] ?? "primary") === side} disabled={(side === "primary" ? f.primary : f.merged) === null} onChange={() => setChoices((c) => ({ ...c, [f.field]: side }))} />
                          <span className={(side === "primary" ? f.primary : f.merged) === null ? "text-muted" : ""}>{(side === "primary" ? f.primary : f.merged) ?? "Trống"}</span>
                        </label>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div>
            <p className="text-sm font-semibold text-navy">Quan hệ của {p.merged.code} được giữ nguyên (không xoá)</p>
            <ul className="mt-1 grid grid-cols-2 gap-1 text-sm sm:grid-cols-3">
              {Object.entries(p.affected).map(([k, n]) => <li key={k}>{AFFECTED_LABELS[k] ?? k}: <span className="font-semibold tabular-nums">{n}</span></li>)}
            </ul>
          </div>
          <Notice tone="info">{p.note}</Notice>
          <Field label="Lý do hợp nhất" htmlFor="g1-merge-reason" required><Textarea id="g1-merge-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          <ErrorNotice err={act.error} onReload={() => setTick((x) => x + 1)} />
        </div>
      )}
    </Modal>
  );
}
