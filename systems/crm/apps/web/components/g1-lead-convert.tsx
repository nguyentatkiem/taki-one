"use client";
/**
 * G1 · M05 hộp thoại "Chuyển thành cơ hội": tạo hoặc liên kết người liên hệ, doanh nghiệp (lead doanh nghiệp) và cơ hội trong MỘT giao dịch.
 * Gửi một lần với Idempotency-Key; gửi lại (mất mạng, hết thời gian chờ) trả đúng các ID đã tạo, không tạo bản sao (AC05).
 * Khách đang có cơ hội mở cùng sản phẩm: gợi ý nối vào; nhu cầu độc lập vẫn được tạo cơ hội thứ hai (AC24).
 */
import * as React from "react";
import Link from "next/link";
import { ArrowRightCircle, CheckCircle2 } from "lucide-react";
import { Button, Field, Input, Modal, Notice, Select, StatusBadge } from "@taki/design-system";
import { Money, type MemberLite } from "@/components/common";
import { api, useAction, useApi, type ApiError } from "@/lib/api";
import { isoToLocalInput, localInputToIso } from "@/components/g1-lead-common";

interface Preview {
  lead: { id: string; code: string; kind: string; name: string | null; org_name: string | null; status: string; version: number; converted: boolean };
  can_convert: boolean;
  blocked_reason: string | null;
  matching_contacts: { id: string; name: string; customer_id: string; customer_code: string; customer_name: string; phone_shared: boolean }[];
  matching_accounts: { id: string; name: string; legal_name: string; customer_id: string; customer_code: string }[];
  open_opportunities: { id: string; code: string; name: string; customer_id: string; amount: string | null; same_product: boolean; owner: MemberLite | null }[];
  suggestion: string | null;
  pipelines: { id: string; code: string; name: string; kind: string }[];
  defaults: { pipeline_id: string | null; name: string; amount: string | null; next_action: string | null; next_action_due_at: string | null; account_mode: "create" | "none" };
}
interface Result { lead_id: string; customer_id: string; contact_id: string; account_id: string | null; opportunity_id: string | null; customer_code?: string | null; opportunity_code?: string | null; already_converted: boolean }

function Radio({ name, value, checked, onChange, label, hint, disabled }: { name: string; value: string; checked: boolean; onChange: (v: string) => void; label: React.ReactNode; hint?: React.ReactNode; disabled?: boolean }) {
  return (
    <label className={`flex min-h-11 items-start gap-2.5 rounded-md border px-3 py-2 text-sm ${checked ? "border-primary bg-primary-soft" : "border-border"} ${disabled ? "opacity-60" : "cursor-pointer"}`}>
      <input type="radio" name={name} value={value} checked={checked} disabled={disabled} onChange={() => onChange(value)} className="mt-0.5 h-4 w-4 accent-[var(--color-primary)]" />
      <span><span className="font-medium text-navy">{label}</span>{hint ? <span className="block text-xs text-muted">{hint}</span> : null}</span>
    </label>
  );
}

export function ConvertDialog({ leadId, open, onClose, onDone }: { leadId: string; open: boolean; onClose: () => void; onDone: () => void }) {
  const pv = useApi<Preview>(open ? `/leads/${leadId}/convert-preview` : null);
  const [contactMode, setContactMode] = React.useState<"create" | "link">("create");
  const [contactId, setContactId] = React.useState("");
  const [accountMode, setAccountMode] = React.useState<"create" | "link" | "none">("none");
  const [accountId, setAccountId] = React.useState("");
  const [oppMode, setOppMode] = React.useState<"new" | "link" | "none">("new");
  const [linkOpp, setLinkOpp] = React.useState("");
  const [pipeline, setPipeline] = React.useState("");
  const [name, setName] = React.useState("");
  const [amount, setAmount] = React.useState("");
  const [close, setClose] = React.useState("");
  const [next, setNext] = React.useState("");
  const [due, setDue] = React.useState("");
  const [result, setResult] = React.useState<Result | null>(null);

  React.useEffect(() => {
    const d = pv.data;
    if (!d || !open) return;
    setResult(null);
    setContactMode(d.matching_contacts.length ? "link" : "create");
    setContactId(d.matching_contacts[0]?.id ?? "");
    setAccountMode(d.matching_accounts.length ? "link" : d.defaults.account_mode);
    setAccountId(d.matching_accounts[0]?.id ?? "");
    const same = d.open_opportunities.find((o) => o.same_product);
    setOppMode(same ? "link" : "new");
    setLinkOpp(same?.id ?? d.open_opportunities[0]?.id ?? "");
    setPipeline(d.defaults.pipeline_id ?? d.pipelines[0]?.id ?? "");
    setName(d.defaults.name);
    setAmount(d.defaults.amount ?? "");
    setClose("");
    setNext(d.defaults.next_action ?? "");
    setDue(isoToLocalInput(d.defaults.next_action_due_at));
  }, [pv.data, open]);

  const act = useAction(async (key: string) => {
    const d = pv.data!;
    const body: Record<string, unknown> = {
      contact: contactMode === "link" ? { mode: "link", contact_id: contactId } : { mode: "create" },
      account: accountMode === "link" ? { mode: "link", account_id: accountId } : { mode: accountMode },
      expected_version: d.lead.version
    };
    if (oppMode === "new") body.opportunity = { create: true, pipeline_id: pipeline, name: name.trim(), amount: amount.trim() || null, expected_close_date: close || null, next_action: next.trim(), next_action_due_at: localInputToIso(due) ?? undefined };
    else if (oppMode === "link") body.opportunity = { create: false, link_opportunity_id: linkOpp };
    else body.opportunity = { create: false };
    return api.post<Result>(`/leads/${leadId}/convert`, body, key);
  }, { silent: true });

  const d = pv.data;
  const fe = act.error?.fieldErrors ?? {};
  const blocked = !d ? "Đang tải" : !d.can_convert && !d.lead.converted ? d.blocked_reason ?? "Chưa chuyển đổi được" : contactMode === "link" && !contactId ? "Chọn người liên hệ" : accountMode === "link" && !accountId ? "Chọn doanh nghiệp" : oppMode === "new" && (!pipeline || name.trim().length < 2 || !next.trim() || !due) ? "Cơ hội mới cần pipeline, tên, bước tiếp và hạn" : oppMode === "new" && amount.trim() && !/^\d{1,15}(\.\d{1,2})?$/.test(amount.trim()) ? "Giá trị là chuỗi số, không dấu chấm phân cách" : oppMode === "link" && !linkOpp ? "Chọn cơ hội để nối" : null;

  const submit = async () => {
    const r = await act.run();
    if (r) { setResult(r.data); onDone(); }
  };

  return (
    <Modal open={open} onClose={onClose} title="Chuyển lead thành cơ hội" size="lg"
      footer={result ? <Button variant="primary" onClick={onClose}>Đóng</Button> : <><Button onClick={onClose}>Huỷ</Button><Button variant="primary" icon={<ArrowRightCircle className="h-4 w-4" />} loading={act.pending} disabledReason={blocked} onClick={submit}>Chuyển đổi</Button></>}>
      {pv.error ? <Notice tone="danger">{pv.error.message}</Notice> : !d ? <p className="text-sm text-muted" role="status">Đang tải gợi ý chuyển đổi…</p> : result ? (
        <div className="space-y-3">
          <Notice tone="success" title={result.already_converted ? "Lead đã được chuyển đổi trước đó" : "Đã chuyển đổi trong một giao dịch"}>
            {result.already_converted ? "Yêu cầu gửi lại trả đúng các bản ghi đã tạo; không tạo bản sao." : "Khách hàng, người liên hệ và cơ hội đã được tạo hoặc liên kết."}
          </Notice>
          <ul className="space-y-1.5 text-sm">
            <li className="flex items-center gap-2"><CheckCircle2 className="h-4 w-4 text-success" aria-hidden />Khách hàng: <Link className="font-semibold text-primary hover:underline" href={`/customers/${result.customer_id}`}>{result.customer_code ?? "Mở hồ sơ khách"}</Link></li>
            {result.opportunity_id ? <li className="flex items-center gap-2"><CheckCircle2 className="h-4 w-4 text-success" aria-hidden />Cơ hội: <Link className="font-semibold text-primary hover:underline" href={`/opportunities/${result.opportunity_id}`}>{result.opportunity_code ?? "Mở cơ hội"}</Link></li> : <li className="text-muted">Không tạo cơ hội (có thể tạo sau từ hồ sơ khách)</li>}
          </ul>
        </div>
      ) : (
        <div className="space-y-5">
          {!d.can_convert ? <Notice tone="warning">{d.blocked_reason}</Notice> : null}
          <p className="text-sm text-muted">Lead <span className="font-mono">{d.lead.code}</span> {d.lead.name}. Các bước dưới đây ghi trong một giao dịch: lỗi ở bất kỳ bước nào sẽ không tạo dở dang.</p>

          <fieldset className="space-y-2">
            <legend className="mb-1 text-sm font-bold text-navy">1. Người liên hệ</legend>
            <Radio name="cv-contact" value="create" checked={contactMode === "create"} onChange={() => setContactMode("create")} label="Tạo người liên hệ mới từ lead" />
            <Radio name="cv-contact" value="link" checked={contactMode === "link"} disabled={!d.matching_contacts.length} onChange={() => setContactMode("link")} label="Liên kết người liên hệ đã có" hint={d.matching_contacts.length ? "Khớp điện thoại hoặc email, trong phạm vi bạn được xem" : "Không có người liên hệ khớp trong phạm vi của bạn"} />
            {contactMode === "link" ? (
              <Select aria-label="Người liên hệ để liên kết" value={contactId} onChange={(e) => setContactId(e.target.value)}>
                {d.matching_contacts.map((c) => <option key={c.id} value={c.id}>{c.name} · {c.customer_code} {c.customer_name}{c.phone_shared ? " (số dùng chung)" : ""}</option>)}
              </Select>
            ) : null}
          </fieldset>

          {d.lead.kind === "b2b" || d.matching_accounts.length ? (
            <fieldset className="space-y-2">
              <legend className="mb-1 text-sm font-bold text-navy">2. Doanh nghiệp</legend>
              <Radio name="cv-acc" value="create" checked={accountMode === "create"} disabled={!d.lead.org_name} onChange={() => setAccountMode("create")} label={`Tạo doanh nghiệp mới${d.lead.org_name ? `: ${d.lead.org_name}` : ""}`} hint={d.lead.org_name ? undefined : "Lead chưa có tên tổ chức"} />
              <Radio name="cv-acc" value="link" checked={accountMode === "link"} disabled={!d.matching_accounts.length} onChange={() => setAccountMode("link")} label="Liên kết doanh nghiệp đã có" />
              {accountMode === "link" ? (
                <Select aria-label="Doanh nghiệp để liên kết" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
                  {d.matching_accounts.map((a) => <option key={a.id} value={a.id}>{a.name} · {a.customer_code}</option>)}
                </Select>
              ) : null}
              <Radio name="cv-acc" value="none" checked={accountMode === "none"} onChange={() => setAccountMode("none")} label="Không gắn doanh nghiệp (khách cá nhân)" />
            </fieldset>
          ) : null}

          <fieldset className="space-y-2">
            <legend className="mb-1 text-sm font-bold text-navy">{d.lead.kind === "b2b" || d.matching_accounts.length ? "3" : "2"}. Cơ hội</legend>
            {d.suggestion ? <Notice tone="info">{d.suggestion}</Notice> : null}
            <Radio name="cv-opp" value="new" checked={oppMode === "new"} onChange={() => setOppMode("new")} label="Tạo cơ hội mới" hint="Khách có hai nhu cầu độc lập vẫn có thể có hai cơ hội" />
            <Radio name="cv-opp" value="link" checked={oppMode === "link"} disabled={!d.open_opportunities.length} onChange={() => setOppMode("link")} label="Nối vào cơ hội đang mở" hint={d.open_opportunities.length ? undefined : "Không có cơ hội đang mở của khách trong phạm vi của bạn"} />
            {oppMode === "link" ? (
              <ul className="space-y-1.5">
                {d.open_opportunities.map((o) => (
                  <li key={o.id}>
                    <Radio name="cv-opp-link" value={o.id} checked={linkOpp === o.id} onChange={setLinkOpp} label={<>{o.code} {o.name} {o.same_product ? <StatusBadge tone="info" className="ml-1">Cùng sản phẩm</StatusBadge> : null}</>} hint={<><Money value={o.amount} /> {o.owner ? `· ${o.owner.display_name}` : ""}</>} />
                  </li>
                ))}
              </ul>
            ) : null}
            <Radio name="cv-opp" value="none" checked={oppMode === "none"} onChange={() => setOppMode("none")} label="Chưa tạo cơ hội" hint="Nhu cầu chưa đủ rõ; chỉ tạo khách hàng và người liên hệ" />
            {oppMode === "new" ? (
              <div className="grid gap-3 rounded-md border border-border p-3 sm:grid-cols-2">
                <Field label="Pipeline" htmlFor="cv-pl" required error={fe["opportunity.pipeline_id"]}>
                  <Select id="cv-pl" value={pipeline} onChange={(e) => setPipeline(e.target.value)}>
                    {d.pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </Select>
                </Field>
                <Field label="Tên cơ hội" htmlFor="cv-name" required error={fe["opportunity.name"]}><Input id="cv-name" value={name} onChange={(e) => setName(e.target.value)} /></Field>
                <Field label="Giá trị dự kiến (VND, trước thuế)" htmlFor="cv-amount" hint="Chuỗi số, ví dụ theo giá niêm yết hiện hành" error={fe["opportunity.amount"]}><Input id="cv-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))} /></Field>
                <Field label="Ngày chốt dự kiến" htmlFor="cv-close"><Input id="cv-close" type="date" value={close} onChange={(e) => setClose(e.target.value)} /></Field>
                <Field label="Bước tiếp" htmlFor="cv-next" required error={fe["opportunity.next_action"]}><Input id="cv-next" value={next} onChange={(e) => setNext(e.target.value)} /></Field>
                <Field label="Hạn bước tiếp" htmlFor="cv-due" required error={fe["opportunity.next_action_due_at"]}><Input id="cv-due" type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} /></Field>
              </div>
            ) : null}
          </fieldset>
          {act.error ? <Notice tone="danger">{(act.error as ApiError).message}{act.error.requestId ? <span className="block text-xs text-muted">Mã yêu cầu {act.error.requestId}</span> : null}</Notice> : null}
        </div>
      )}
    </Modal>
  );
}
