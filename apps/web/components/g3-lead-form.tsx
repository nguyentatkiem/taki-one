"use client";
/**
 * M14 · Đăng ký khách giới thiệu (nhân viên thay đối tác). Máy chủ kiểm membership dùng được, consent và bằng chứng bắt buộc,
 * hash liên hệ để tra trùng (không lưu liên hệ gốc). Lỗi 422 hiển thị cạnh trường và GIỮ nội dung đang nhập.
 * Chi tiết trùng (khách CRM, sales phụ trách, lead của đối tác khác) chỉ hiện cho nhân viên có quyền kiểm tra lead.
 */
import * as React from "react";
import Link from "next/link";
import { RotateCcw, Send } from "lucide-react";
import { Button, Checkbox, Field, Input, Select, StatusBadge, Textarea, useToast } from "@taki/design-system";
import { PageHeader } from "@/components/page";
import { MissingList, NoteBox, PersonLabel, type MemberLite } from "@/components/common";
import { DotList, G3Card, type PartnerLite } from "@/components/g3-ui";
import { api, useAction, useApi, type ApiError } from "@/lib/api";
import { useOnline } from "@/lib/realtime";
import { useSession } from "@/lib/session";
import { dmy } from "@/lib/format";

interface Options {
  memberships: { id: string; code: string; partner: PartnerLite; program: { id: string; code: string; name: string }; state: string; usable: boolean; blocker: { code: string; message: string } | null }[];
  need_options: string[];
  channel_options: string[];
  contact_rule: string;
}

interface CreateResult {
  referral: { id: string; code: string; state: string; state_label: string; public_result: string; public_result_label: string; customer_code: string; partner: PartnerLite | null; membership: string; lead_case: { code: string } | null };
  check: { result: string; reasons: string[]; crm: { display_masked: string; existing_customer: boolean; sales_owner: MemberLite | null } | null; duplicates: { code: string; partner: PartnerLite | null; state: string; state_label: string; protected_until: string | null }[] } | null;
}

const LABELS: Record<string, string> = { membership_id: "Mã đối tác", contact: "Liên hệ", need: "Nhu cầu", channel: "Nguồn giới thiệu", evidence_ref: "Bằng chứng", consent: "Xác nhận mục đích xử lý dữ liệu", occurred_at: "Thời điểm giới thiệu" };

const EMPTY = { membership_id: "", customer_name: "", contact: "", need: "", channel: "", evidence_ref: "", note: "", consent: false };

export function StaffLeadForm() {
  const toast = useToast();
  const online = useOnline();
  const { canAny } = useSession();
  const opts = useApi<Options>("/referrals/options");
  const [form, setForm] = React.useState(EMPTY);
  const [err, setErr] = React.useState<ApiError | null>(null);
  const [result, setResult] = React.useState<CreateResult | null>(null);
  const o = opts.data;
  // Giá trị mặc định khi tải xong danh mục: membership dùng được đầu tiên, gợi ý nhu cầu/kênh đầu tiên
  React.useEffect(() => {
    if (!o) return;
    setForm((f) => ({
      ...f,
      membership_id: f.membership_id || (o.memberships.find((m) => m.usable) ?? o.memberships[0])?.id || "",
      need: f.need || o.need_options[0] || "",
      channel: f.channel || o.channel_options[0] || ""
    }));
  }, [o]);
  const set = <K extends keyof typeof EMPTY>(k: K, v: (typeof EMPTY)[K]) => setForm((f) => ({ ...f, [k]: v }));
  const fe = err?.fieldErrors ?? {};
  const selected = o?.memberships.find((m) => m.id === form.membership_id) ?? null;
  const allowed = canAny("lead.create", "lead.review");

  const submit = useAction(async (key: string) => {
    setErr(null);
    try {
      const body: Record<string, unknown> = { membership_id: form.membership_id, need: form.need.trim(), channel: form.channel.trim(), consent: form.consent };
      if (form.contact.trim()) body.contact = form.contact.trim();
      if (form.customer_name.trim()) body.customer_name = form.customer_name.trim();
      if (form.evidence_ref.trim()) body.evidence_ref = form.evidence_ref.trim();
      if (form.note.trim()) body.note = form.note.trim();
      const r = await api.post<CreateResult>("/referrals", body, key);
      setResult(r.data);
      toast.push({ tone: "success", title: `Đã gửi kiểm tra ${r.data.referral.code}`, detail: `Kết quả: ${r.data.referral.public_result_label}` });
    } catch (e) {
      setErr(e as ApiError);
      throw e;
    }
  }, { silent: true });

  const missing = [
    !form.membership_id && "Mã đối tác",
    !form.contact.trim() && "Liên hệ",
    !form.need.trim() && "Nhu cầu",
    !form.channel.trim() && "Nguồn giới thiệu",
    !form.evidence_ref.trim() && "Bằng chứng"
  ].filter(Boolean) as string[];
  const blocked = !allowed ? "Bạn không có quyền đăng ký lead thay đối tác" : !online ? "Đang ngoại tuyến: cần có mạng để gửi kiểm tra" : selected && !selected.usable ? selected.blocker?.message ?? "Membership chưa dùng được" : result ? "Đã gửi; bấm Nhập lead khác để tiếp tục" : null;

  const reset = () => {
    setResult(null);
    setErr(null);
    setForm((f) => ({ ...EMPTY, membership_id: f.membership_id, need: o?.need_options[0] ?? "", channel: o?.channel_options[0] ?? "" }));
  };

  return (
    <div>
      <PageHeader
        code="M14"
        title="Đăng ký khách giới thiệu"
        subtitle="Liên hệ · Theo phạm vi được cấp"
        breadcrumb={[{ href: "/leads", label: "Lead và ghi nhận" }, { href: "/leads/new", label: "Đăng ký khách giới thiệu" }]}
        actions={<Button type="submit" form="g3-lead-form" variant="primary" size="lg" className="w-full sm:w-auto" icon={<Send className="h-4 w-4" />} loading={submit.pending} disabledReason={blocked}>Gửi kiểm tra lead</Button>}
      />
      {opts.error ? (
        opts.error.status === 403 ? <NoteBox tone="warning">Bạn không có quyền đăng ký lead thay đối tác.</NoteBox> : <NoteBox tone="warning">Không tải được danh mục ({opts.error.code}). <button type="button" className="font-semibold underline" onClick={opts.reload}>Thử lại</button></NoteBox>
      ) : null}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <G3Card title="Khách hàng được giới thiệu" className="lg:col-span-2">
          <form id="g3-lead-form" className="grid grid-cols-1 gap-x-5 gap-y-4 md:grid-cols-2" onSubmit={(e) => { e.preventDefault(); if (!blocked) submit.run(); }}>
            <Field label="Mã đối tác" htmlFor="ld-membership" required error={fe.membership_id}>
              <Select id="ld-membership" className="h-11 text-[15px]" value={form.membership_id} onChange={(e) => set("membership_id", e.target.value)} disabled={!o || Boolean(result)} invalid={Boolean(fe.membership_id)}>
                {!o ? <option value="">Đang tải…</option> : o.memberships.length ? null : <option value="">Không có đối tác trong phạm vi</option>}
                {o?.memberships.map((m) => <option key={m.id} value={m.id}>{m.partner.code} · {m.partner.name}{o.memberships.filter((x) => x.partner.id === m.partner.id).length > 1 ? ` · ${m.program.code}` : ""}{m.usable ? "" : " (chưa dùng được)"}</option>)}
              </Select>
            </Field>
            <Field label="Tên khách" htmlFor="ld-name" error={fe.customer_name} hint="Khách hoặc tổ chức; chỉ nhân viên có quyền xem">
              <Input id="ld-name" className="h-11 text-[15px]" placeholder="Chưa nhập" autoComplete="off" value={form.customer_name} onChange={(e) => set("customer_name", e.target.value)} disabled={Boolean(result)} />
            </Field>
            <Field label="Liên hệ" htmlFor="ld-contact" required error={fe.contact} hint={fe.contact ? undefined : o?.contact_rule ?? "Số điện thoại hoặc email"}>
              <Input id="ld-contact" className="h-11 text-[15px]" placeholder="Chưa nhập" autoComplete="off" inputMode="email" value={form.contact} onChange={(e) => set("contact", e.target.value)} invalid={Boolean(fe.contact)} disabled={Boolean(result)} />
            </Field>
            <Field label="Nhu cầu" htmlFor="ld-need" required error={fe.need}>
              <Input id="ld-need" className="h-11 text-[15px]" list="ld-need-options" placeholder="Chưa nhập" value={form.need} onChange={(e) => set("need", e.target.value)} invalid={Boolean(fe.need)} disabled={Boolean(result)} />
              <datalist id="ld-need-options">{o?.need_options.map((n) => <option key={n} value={n} />)}</datalist>
            </Field>
            <Field label="Nguồn giới thiệu" htmlFor="ld-channel" required error={fe.channel}>
              <Select id="ld-channel" className="h-11 text-[15px]" value={form.channel} onChange={(e) => set("channel", e.target.value)} invalid={Boolean(fe.channel)} disabled={Boolean(result)}>
                {!o ? <option value="">Đang tải…</option> : null}
                {o?.channel_options.map((c) => <option key={c} value={c}>{c}</option>)}
              </Select>
            </Field>
            <Field label="Bằng chứng" htmlFor="ld-evidence" required error={fe.evidence_ref} hint={fe.evidence_ref ? undefined : "Mã biên bản, ảnh chụp trao đổi hoặc tài liệu nguồn"}>
              <Input id="ld-evidence" className="h-11 text-[15px]" placeholder="Chưa đính kèm" value={form.evidence_ref} onChange={(e) => set("evidence_ref", e.target.value)} invalid={Boolean(fe.evidence_ref)} disabled={Boolean(result)} />
            </Field>
            <Field label="Nội dung bổ sung" htmlFor="ld-note" className="md:col-span-2" hint="Văn bản thuần; nội dung lạ được gắn cờ, không thực thi">
              <Textarea id="ld-note" rows={4} className="text-[15px]" placeholder="Nhập thông tin và nguồn để người phụ trách kiểm tra." value={form.note} onChange={(e) => set("note", e.target.value)} disabled={Boolean(result)} />
            </Field>
            <div className="md:col-span-2">
              <Checkbox label="Xác nhận thông tin và mục đích xử lý dữ liệu" checked={form.consent} onChange={(v) => set("consent", v)} disabled={Boolean(result)} description={fe.consent ? <span className="font-medium text-danger">{fe.consent}</span> : "Bắt buộc trước khi gửi; lưu tham chiếu chấp thuận làm bằng chứng"} />
            </div>
          </form>
          {err ? (
            Object.keys(fe).length ? (
              <div className="mt-4"><MissingList title={err.message} items={Object.entries(fe).map(([k, v]) => ({ key: k, label: LABELS[k] ?? k, detail: v }))} /></div>
            ) : (
              <div className="mt-4"><NoteBox tone="warning">{err.message}{err.code ? ` (mã ${err.code})` : ""}</NoteBox></div>
            )
          ) : null}
        </G3Card>

        <G3Card title="Kiểm tra trước khi gửi">
          {result ? (
            <div className="mb-5 space-y-3 rounded-lg border border-border p-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-lg font-bold text-navy">{result.referral.code}</span>
                <StatusBadge tone={result.referral.public_result === "receivable" ? "success" : result.referral.public_result === "needs_check" ? "warning" : "neutral"}>{result.referral.public_result_label}</StatusBadge>
              </div>
              <p className="text-sm text-muted">{result.referral.partner ? `${result.referral.partner.code} · ${result.referral.partner.name} · ` : ""}{result.referral.state_label}</p>
              {result.check ? (
                <div className="space-y-2 text-sm">
                  {result.check.reasons.length ? <ul className="list-disc space-y-1 pl-5 text-navy">{result.check.reasons.map((r) => <li key={r}>{r}</li>)}</ul> : <p className="text-navy">Không phát hiện trùng trong CRM mô phỏng và lead còn hiệu lực.</p>}
                  {result.check.crm ? (
                    <div className="rounded-md bg-subtle px-3 py-2">
                      <p className="text-muted">Khách CRM {result.check.crm.display_masked}{result.check.crm.existing_customer ? " · đã là khách" : ""}</p>
                      <div className="mt-1"><PersonLabel member={result.check.crm.sales_owner} sub="Sales phụ trách (khác đối tác được hưởng)" size={26} /></div>
                    </div>
                  ) : null}
                  {result.check.duplicates.map((d) => <p key={d.code} className="text-navy">Lead {d.code} · {d.partner?.code ?? "?"} · {d.state_label}{d.protected_until ? ` · bảo vệ tới ${dmy(d.protected_until)}` : ""}</p>)}
                  {result.referral.lead_case ? <p><Link href={`/lead-cases/${result.referral.lead_case.code}`} className="font-semibold text-primary hover:underline">Mở hồ sơ {result.referral.lead_case.code}</Link></p> : null}
                </div>
              ) : null}
              <div className="flex flex-wrap gap-2">
                <Link href={`/leads/${result.referral.code}`} className="inline-flex h-10 items-center rounded-md border border-border-strong px-4 text-sm font-semibold text-navy hover:bg-subtle">Xem lead</Link>
                <Button icon={<RotateCcw className="h-4 w-4" />} onClick={reset}>Nhập lead khác</Button>
              </div>
            </div>
          ) : null}
          <DotList items={[
            { key: "req", title: "Thông tin bắt buộc", detail: missing.length ? "Còn trường chưa hoàn thiện" : "Đã nhập đủ trường bắt buộc", tone: missing.length ? "warning" : "success" },
            { key: "consent", title: "Quyền liên hệ", detail: form.consent ? "Đã xác nhận mục đích xử lý dữ liệu" : "Chưa xác nhận", tone: form.consent ? "success" : "warning" },
            { key: "src", title: "Bằng chứng nguồn", detail: form.evidence_ref.trim() ? "Đã có tham chiếu; cần kiểm tra trước tiếp nhận" : "Cần kiểm tra trước tiếp nhận", tone: "info" },
            ...(selected && !selected.usable ? [{ key: "mb", title: "Membership", detail: selected.blocker?.message ?? "Chưa dùng được", tone: "warning" as const }] : [])
          ]} />
          <div className="mt-4">
            <NoteBox tone="warning">Lưu nháp để hoàn thiện. Chưa kích hoạt hợp tác hoặc tạo lead được chấp nhận.</NoteBox>
          </div>
        </G3Card>
      </div>
    </div>
  );
}
