"use client";
/**
 * Cổng đối tác · Giới thiệu khách mới (đi kèm M36). Máy chủ hash liên hệ và tra trùng; đối tác CHỈ thấy một trong ba kết quả
 * Có thể tiếp nhận / Cần kiểm tra / Không đủ điều kiện (không thấy người phụ trách, hồ sơ hay tên khách đã có). Lỗi 422 giữ nội dung đang nhập.
 */
import * as React from "react";
import Link from "next/link";
import { Checkbox, ErrorState, Field, Input, LoadingBlock, Select, StatusBadge, Textarea } from "@taki/design-system";
import { MissingList, NoteBox } from "@/components/common";
import { PortalCard, PortalHeader, PortalPrimary } from "@/components/portal-shell";
import { api, useAction, useApi, type ApiError } from "@/lib/api";
import { useOnline } from "@/lib/realtime";

interface Options {
  memberships: { id: string; code: string; program: { code: string; name: string }; usable: boolean; blocker: { code: string; message: string } | null }[];
  need_options: string[];
  channel_options: string[];
}
interface Result { code: string; customer_code: string; public_result: string; public_result_label: string; message: string; received_at: string }

const LABELS: Record<string, string> = { contact: "Liên hệ của khách", need: "Nhu cầu", channel: "Nguồn giới thiệu", evidence_ref: "Bằng chứng", consent: "Xác nhận mục đích xử lý dữ liệu" };
const EMPTY = { membership_id: "", customer_name: "", contact: "", need: "", channel: "", evidence_ref: "", note: "", consent: false };

export default function PortalNewReferralPage() {
  const online = useOnline();
  const opts = useApi<Options>("/portal/referrals/options");
  const [form, setForm] = React.useState(EMPTY);
  const [err, setErr] = React.useState<ApiError | null>(null);
  const [result, setResult] = React.useState<Result | null>(null);
  const o = opts.data;
  React.useEffect(() => {
    if (!o) return;
    setForm((f) => ({ ...f, membership_id: f.membership_id || (o.memberships.find((m) => m.usable) ?? o.memberships[0])?.id || "", need: f.need || o.need_options[0] || "", channel: f.channel || o.channel_options[0] || "" }));
  }, [o]);
  const set = <K extends keyof typeof EMPTY>(k: K, v: (typeof EMPTY)[K]) => setForm((f) => ({ ...f, [k]: v }));
  const fe = err?.fieldErrors ?? {};
  const selected = o?.memberships.find((m) => m.id === form.membership_id) ?? null;

  const submit = useAction(async (key: string) => {
    setErr(null);
    try {
      const body: Record<string, unknown> = { membership_id: form.membership_id || undefined, need: form.need.trim(), channel: form.channel.trim(), consent: form.consent };
      if (form.contact.trim()) body.contact = form.contact.trim();
      if (form.customer_name.trim()) body.customer_name = form.customer_name.trim();
      if (form.evidence_ref.trim()) body.evidence_ref = form.evidence_ref.trim();
      if (form.note.trim()) body.note = form.note.trim();
      const r = await api.post<Result>("/portal/referrals", body, key);
      setResult(r.data);
      setForm((f) => ({ ...EMPTY, membership_id: f.membership_id, need: f.need, channel: f.channel }));
    } catch (e) {
      setErr(e as ApiError);
      throw e;
    }
  }, { silent: true });

  const blocked = !online ? "Đang ngoại tuyến: cần có mạng để gửi" : selected && !selected.usable ? selected.blocker?.message ?? "Membership chưa dùng được" : null;

  return (
    <div>
      <PortalHeader code="M36" title="Giới thiệu khách mới" />
      {opts.error ? (
        <ErrorState message={opts.error.message} code={opts.error.code} requestId={opts.error.requestId} onRetry={opts.reload} />
      ) : !o ? (
        <PortalCard><LoadingBlock rows={5} /></PortalCard>
      ) : (
        <>
          {result ? (
            <PortalCard className="mb-5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[20px] font-bold text-navy">{result.code} · {result.customer_code}</span>
                <StatusBadge tone={result.public_result === "receivable" ? "success" : result.public_result === "needs_check" ? "warning" : "neutral"}>{result.public_result_label}</StatusBadge>
              </div>
              <p className="mt-2 text-base text-navy">{result.message}</p>
              <Link href="/p/referrals" className="mt-3 inline-flex min-h-11 items-center text-base font-semibold text-primary">Xem khách đã giới thiệu</Link>
            </PortalCard>
          ) : null}
          <PortalCard>
            <h2 className="text-[22px] font-bold text-navy">Khách hàng được giới thiệu</h2>
            <form id="p-lead-form" className="mt-4 space-y-4" onSubmit={(e) => { e.preventDefault(); if (!blocked) submit.run(); }}>
              {o.memberships.length > 1 ? (
                <Field label="Chương trình" htmlFor="pl-mb" required>
                  <Select id="pl-mb" className="h-12 text-base" value={form.membership_id} onChange={(e) => set("membership_id", e.target.value)}>
                    {o.memberships.map((m) => <option key={m.id} value={m.id}>{m.program.code} · {m.program.name}{m.usable ? "" : " (chưa dùng được)"}</option>)}
                  </Select>
                </Field>
              ) : null}
              <Field label="Tên khách hoặc tổ chức" htmlFor="pl-name">
                <Input id="pl-name" className="h-12 text-base" placeholder="Chưa nhập" autoComplete="off" value={form.customer_name} onChange={(e) => set("customer_name", e.target.value)} />
              </Field>
              <Field label="Liên hệ của khách" htmlFor="pl-contact" required error={fe.contact} hint={fe.contact ? undefined : "Số điện thoại hoặc email; chỉ dùng để kiểm tra trùng"}>
                <Input id="pl-contact" className="h-12 text-base" placeholder="Chưa nhập" autoComplete="off" inputMode="email" value={form.contact} onChange={(e) => set("contact", e.target.value)} invalid={Boolean(fe.contact)} />
              </Field>
              <Field label="Nhu cầu" htmlFor="pl-need" required error={fe.need}>
                <Input id="pl-need" className="h-12 text-base" list="pl-need-options" value={form.need} onChange={(e) => set("need", e.target.value)} invalid={Boolean(fe.need)} />
                <datalist id="pl-need-options">{o.need_options.map((n) => <option key={n} value={n} />)}</datalist>
              </Field>
              <Field label="Nguồn giới thiệu" htmlFor="pl-channel" required error={fe.channel}>
                <Select id="pl-channel" className="h-12 text-base" value={form.channel} onChange={(e) => set("channel", e.target.value)} invalid={Boolean(fe.channel)}>
                  {o.channel_options.map((c) => <option key={c} value={c}>{c}</option>)}
                </Select>
              </Field>
              <Field label="Bằng chứng" htmlFor="pl-evidence" required error={fe.evidence_ref} hint={fe.evidence_ref ? undefined : "Mã biên bản, ảnh chụp trao đổi hoặc tài liệu"}>
                <Input id="pl-evidence" className="h-12 text-base" placeholder="Chưa đính kèm" value={form.evidence_ref} onChange={(e) => set("evidence_ref", e.target.value)} invalid={Boolean(fe.evidence_ref)} />
              </Field>
              <Field label="Nội dung bổ sung" htmlFor="pl-note">
                <Textarea id="pl-note" rows={3} className="text-base" placeholder="Nhập thông tin và nguồn để người phụ trách kiểm tra." value={form.note} onChange={(e) => set("note", e.target.value)} />
              </Field>
              <Checkbox label="Tôi xác nhận thông tin và mục đích xử lý dữ liệu" checked={form.consent} onChange={(v) => set("consent", v)} description={fe.consent ? <span className="font-medium text-danger">{fe.consent}</span> : undefined} />
            </form>
            {err ? (
              <div className="mt-4">{Object.keys(fe).length ? <MissingList title={err.message} items={Object.entries(fe).map(([k, v]) => ({ key: k, label: LABELS[k] ?? k, detail: v }))} /> : <NoteBox tone="warning">{err.message}</NoteBox>}</div>
            ) : null}
          </PortalCard>
          <div className="mt-6"><NoteBox tone="warning"><span className="text-base">Gửi kiểm tra chưa phải lead được chấp nhận. Bạn chỉ nhận kết quả tiếp nhận; thông tin khách đã có trong hệ thống không được hiển thị.</span></NoteBox></div>
          <PortalPrimary type="submit" form="p-lead-form" loading={submit.pending} disabledReason={blocked}>Gửi kiểm tra lead</PortalPrimary>
        </>
      )}
    </div>
  );
}
