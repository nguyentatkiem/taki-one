"use client";
/**
 * G1 · Thêm lead (M04/M34): kiểm liên hệ hợp lệ, gợi ý trùng trong cùng doanh nghiệp ngay khi nhập (chỉ bản ghi đọc được,
 * phần ngoài quyền chỉ hiện số lượng), máy chủ chặn DUPLICATE_SUSPECTED cho tới khi người tạo xác nhận; sau khi lưu máy chủ chạy chia lead.
 */
import * as React from "react";
import { UserPlus } from "lucide-react";
import { Button, Checkbox, Field, Input, Modal, Notice, SegmentedControl, Select, Textarea, useToast } from "@taki/design-system";
import { api, useAction, type ApiError } from "@/lib/api";
import { useSession } from "@/lib/session";
import { DuplicateList, localInputToIso, useLeadReference, type DupCandidate } from "@/components/g1-lead-common";

interface Created { id: string; code: string; status: string; owner_id: string | null; queued: boolean; queue_reason: string | null; version: number; duplicates_recorded: number }

const EMPTY = { kind: "b2c" as "b2c" | "b2b", full_name: "", org_name: "", title: "", phone: "", email: "", region: "", source: "manual", product_interest: "", need: "", campaign_id: "", next_action: "", next_action_due_at: "" };
const SOURCES = [
  { key: "manual", label: "Nhập tay" },
  { key: "referral", label: "Giới thiệu" },
  { key: "event", label: "Sự kiện" },
  { key: "affiliate", label: "Đối tác giới thiệu" }
];
const DRAFT_KEY = "taki_crm_draft:lead_new";

export function AddLeadModal({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (c: Created) => void }) {
  const { can } = useSession();
  const toast = useToast();
  const ref = useLeadReference();
  const [f, setF] = React.useState(EMPTY);
  const [assignMe, setAssignMe] = React.useState(false);
  const [confirmDup, setConfirmDup] = React.useState(false);
  const [fieldErr, setFieldErr] = React.useState<Record<string, string>>({});
  const [formErr, setFormErr] = React.useState<string | null>(null);
  const [dupHint, setDupHint] = React.useState<{ candidates: DupCandidate[]; hidden: number; total: number } | null>(null);
  const [serverDup, setServerDup] = React.useState<{ candidates: DupCandidate[]; hidden: number; total: number } | null>(null);

  // Giữ bản nháp khi lỡ đóng hoặc mất mạng (không coi là đã lưu)
  React.useEffect(() => {
    if (!open) return;
    try {
      const raw = window.localStorage.getItem(DRAFT_KEY);
      if (raw) setF({ ...EMPTY, ...JSON.parse(raw) });
    } catch {
      /* bỏ qua */
    }
    setFieldErr({});
    setFormErr(null);
    setServerDup(null);
    setConfirmDup(false);
  }, [open]);
  React.useEffect(() => {
    if (!open) return;
    try {
      window.localStorage.setItem(DRAFT_KEY, JSON.stringify(f));
    } catch {
      /* bỏ qua */
    }
  }, [f, open]);

  // Gợi ý trùng trực tiếp khi nhập điện thoại hoặc email
  React.useEffect(() => {
    if (!open) return;
    const phone = f.phone.trim();
    const email = f.email.trim();
    if (phone.replace(/\D/g, "").length < 9 && !email.includes("@")) {
      setDupHint(null);
      return;
    }
    const t = setTimeout(() => {
      api.post<{ candidates: DupCandidate[]; hidden_count: number; total: number; field_errors: Record<string, string> }>("/leads/check-duplicates", { phone: phone || null, email: email || null })
        .then((r) => setDupHint({ candidates: r.data.candidates, hidden: r.data.hidden_count, total: r.data.total }))
        .catch(() => setDupHint(null));
    }, 450);
    return () => clearTimeout(t);
  }, [f.phone, f.email, open]);

  const set = (k: keyof typeof EMPTY) => (v: string) => {
    setF((x) => ({ ...x, [k]: v }));
    setFieldErr((e) => {
      const { [k]: _drop, ...rest } = e;
      return rest;
    });
    if (k === "phone" || k === "email") {
      setServerDup(null);
      setConfirmDup(false);
    }
  };

  const action = useAction(async (key: string) => {
    const body = {
      kind: f.kind,
      full_name: f.full_name.trim() || null,
      org_name: f.org_name.trim() || null,
      title: f.title.trim() || null,
      phone: f.phone.trim() || null,
      email: f.email.trim() || null,
      region: f.region.trim() || null,
      source: f.source,
      need: f.need.trim() || null,
      product_interest: f.product_interest || null,
      campaign_id: f.campaign_id || null,
      next_action: f.next_action.trim() || null,
      next_action_due_at: localInputToIso(f.next_action_due_at),
      confirm_not_duplicate: confirmDup || undefined,
      assign_to_me: assignMe || undefined
    };
    return api.post<Created>("/leads", body, key);
  }, { silent: true });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormErr(null);
    const local: Record<string, string> = {};
    if (!f.full_name.trim() && !f.org_name.trim()) local.full_name = "Cần họ tên hoặc tên tổ chức";
    if (f.kind === "b2b" && !f.org_name.trim()) local.org_name = "Bắt buộc với lead doanh nghiệp";
    if (!f.phone.trim() && !f.email.trim()) local.phone = "Cần điện thoại hoặc email";
    if (Object.keys(local).length) {
      setFieldErr(local);
      return;
    }
    const r = await action.run();
    if (r) {
      try {
        window.localStorage.removeItem(DRAFT_KEY);
      } catch {
        /* bỏ qua */
      }
      setF(EMPTY);
      setAssignMe(false);
      toast.push({ tone: "success", title: `Đã tạo lead ${r.data.code}`, detail: r.data.queued ? `Vào hàng chờ: ${r.data.queue_reason ?? "chưa có người đủ điều kiện nhận"}` : r.data.owner_id ? "Đã chia cho người phụ trách theo quy tắc" : undefined });
      onCreated(r.data);
      return;
    }
  };

  React.useEffect(() => {
    const err = action.error as ApiError | null;
    if (!err) return;
    if (err.code === "DUPLICATE_SUSPECTED") {
      const d = (err.details ?? {}) as { candidates?: DupCandidate[]; hidden_count?: number; total?: number };
      setServerDup({ candidates: d.candidates ?? [], hidden: d.hidden_count ?? 0, total: d.total ?? 0 });
      setFormErr(err.message);
    } else if (err.fieldErrors) {
      setFieldErr(err.fieldErrors);
      setFormErr(err.message);
    } else setFormErr(`${err.message}${err.requestId ? ` (mã yêu cầu ${err.requestId})` : ""}`);
  }, [action.error]);

  const products = ref.data?.products ?? [];
  const campaigns = ref.data?.campaigns ?? [];
  const blockedByDup = Boolean(serverDup) && !confirmDup;

  return (
    <Modal open={open} onClose={onClose} title="Thêm lead" size="lg"
      footer={
        <>
          <Button onClick={onClose}>Đóng</Button>
          <Button variant="primary" type="submit" form="g1-add-lead" icon={<UserPlus className="h-4 w-4" />} loading={action.pending} disabledReason={blockedByDup ? "Xác nhận đã kiểm tra gợi ý trùng trước khi lưu" : null}>
            Lưu lead
          </Button>
        </>
      }>
      <form id="g1-add-lead" onSubmit={submit} className="space-y-4" noValidate>
        <SegmentedControl label="Loại lead" value={f.kind} onChange={(v) => set("kind")(v)} options={[{ key: "b2c", label: "Khách cá nhân" }, { key: "b2b", label: "Khách doanh nghiệp" }]} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Họ tên người liên hệ" htmlFor="g1-name" error={fieldErr.full_name} required={f.kind === "b2c"}>
            <Input id="g1-name" value={f.full_name} onChange={(e) => set("full_name")(e.target.value)} invalid={Boolean(fieldErr.full_name)} autoComplete="off" />
          </Field>
          <Field label="Tổ chức" htmlFor="g1-org" error={fieldErr.org_name} required={f.kind === "b2b"}>
            <Input id="g1-org" value={f.org_name} onChange={(e) => set("org_name")(e.target.value)} invalid={Boolean(fieldErr.org_name)} />
          </Field>
          <Field label="Điện thoại" htmlFor="g1-phone" error={fieldErr.phone} hint="Có mã quốc gia nếu không phải số Việt Nam">
            <Input id="g1-phone" inputMode="tel" value={f.phone} onChange={(e) => set("phone")(e.target.value)} invalid={Boolean(fieldErr.phone)} />
          </Field>
          <Field label="Email" htmlFor="g1-email" error={fieldErr.email}>
            <Input id="g1-email" type="email" value={f.email} onChange={(e) => set("email")(e.target.value)} invalid={Boolean(fieldErr.email)} />
          </Field>
          <Field label="Chức danh" htmlFor="g1-title">
            <Input id="g1-title" value={f.title} onChange={(e) => set("title")(e.target.value)} />
          </Field>
          <Field label="Địa bàn" htmlFor="g1-region">
            <Input id="g1-region" value={f.region} onChange={(e) => set("region")(e.target.value)} />
          </Field>
          <Field label="Nguồn" htmlFor="g1-source">
            <Select id="g1-source" value={f.source} onChange={(e) => set("source")(e.target.value)}>
              {SOURCES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
            </Select>
          </Field>
          <Field label="Sản phẩm quan tâm" htmlFor="g1-product" error={fieldErr.product_interest}>
            <Select id="g1-product" value={f.product_interest} onChange={(e) => set("product_interest")(e.target.value)}>
              <option value="">Chưa xác định</option>
              {products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          </Field>
          <Field label="Chiến dịch ghi nhận" htmlFor="g1-campaign" error={fieldErr.campaign_id}>
            <Select id="g1-campaign" value={f.campaign_id} onChange={(e) => set("campaign_id")(e.target.value)}>
              <option value="">Không gắn chiến dịch</option>
              {campaigns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </Field>
        </div>
        <Field label="Nhu cầu" htmlFor="g1-need" hint="Ghi đúng lời khách nếu đã biết; chưa biết thì để trống">
          <Textarea id="g1-need" rows={2} value={f.need} onChange={(e) => set("need")(e.target.value)} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Bước tiếp" htmlFor="g1-next">
            <Input id="g1-next" value={f.next_action} onChange={(e) => set("next_action")(e.target.value)} />
          </Field>
          <Field label="Hạn bước tiếp" htmlFor="g1-next-due" error={fieldErr.next_action_due_at}>
            <Input id="g1-next-due" type="datetime-local" value={f.next_action_due_at} onChange={(e) => set("next_action_due_at")(e.target.value)} />
          </Field>
        </div>
        {can("lead.accept") ? <Checkbox label="Tự nhận lead này" description="Lead của chính bạn tìm được; nếu bỏ chọn, hệ thống chia theo quy tắc của đội" checked={assignMe} onChange={setAssignMe} /> : null}

        {dupHint && dupHint.total > 0 && !serverDup ? (
          <Notice tone="warning" title="Có thể trùng với bản ghi đã có trong doanh nghiệp">
            <DuplicateList candidates={dupHint.candidates} hidden={dupHint.hidden} />
          </Notice>
        ) : null}
        {serverDup ? (
          <Notice tone="warning" title="Máy chủ phát hiện khả năng trùng">
            <DuplicateList candidates={serverDup.candidates} hidden={serverDup.hidden} />
            <p className="mt-2 text-xs">Điện thoại dùng chung (gia đình, tổng đài) không đủ để hợp nhất. Hệ thống không tự hợp nhất; nếu vẫn tạo, gợi ý trùng được ghi lại để trưởng nhóm xem xét.</p>
            <div className="mt-2"><Checkbox label="Tôi đã kiểm tra, vẫn tạo lead mới" checked={confirmDup} onChange={setConfirmDup} /></div>
          </Notice>
        ) : null}
        {formErr && !serverDup ? <Notice tone="danger">{formErr}</Notice> : null}
      </form>
    </Modal>
  );
}
