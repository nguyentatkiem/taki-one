"use client";
/**
 * Cấu hình chi (đi kèm M24): khấu trừ thuế/phí theo loại chủ thể, điều kiện chi, quy tắc chứng từ, ngưỡng chi.
 * KHÔNG hardcode thuế, không tự điền: thiếu mục nào thì net "Chưa xác định" và gửi chi bị chặn. Chỉ chủ doanh nghiệp hoặc người duyệt chi
 * xác nhận, cần xác thực lại. Đổi cấu hình làm phê duyệt lệnh chi chưa gửi hết hiệu lực.
 */
import * as React from "react";
import { Save } from "lucide-react";
import { Button, CheckList, Checkbox, Field, Input, Notice, Textarea, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { RiskConfirm, TimeText, useStepUp } from "@/components/common";
import { ActionError, G5Card, useOfflineReason, type Gate, type Person } from "@/components/g5-ui";
import { api, useAction, useApi } from "@/lib/api";

interface Rule { partner_kind: "company" | "collaborator" | "affiliate"; withholding_bps: number; min_gross_minor: string | null; note?: string }
interface Settings { tax_configuration: { source_ref: string; rules: Rule[]; fee_per_line_minor: string } | null; deductions_confirmed: boolean; eligibility_confirmed: boolean; documents_rule: string | null; payout_minimum_minor: string | null; confirmed_by: Person | null; confirmed_at: string | null; note: string | null; version: number }
interface Data { settings: Settings | null; readiness: { ready: boolean; items: { code: string; label: string; ok: boolean; detail: string }[] }; can_edit: Gate }

const KINDS: { key: Rule["partner_kind"]; label: string }[] = [
  { key: "company", label: "Đối tác doanh nghiệp" },
  { key: "collaborator", label: "Cộng tác viên" },
  { key: "affiliate", label: "Affiliate" }
];

interface Form { source_ref: string; rules: Record<string, { bps: string; min: string }>; fee: string; deductions_confirmed: boolean; eligibility_confirmed: boolean; documents_rule: string; minimum: string; note: string }

function toForm(s: Settings | null): Form {
  const rules: Form["rules"] = {};
  for (const k of KINDS) {
    const r = s?.tax_configuration?.rules.find((x) => x.partner_kind === k.key);
    rules[k.key] = { bps: r ? String(r.withholding_bps) : "", min: r?.min_gross_minor ?? "" };
  }
  return { source_ref: s?.tax_configuration?.source_ref ?? "", rules, fee: s?.tax_configuration?.fee_per_line_minor ?? "", deductions_confirmed: Boolean(s?.deductions_confirmed), eligibility_confirmed: Boolean(s?.eligibility_confirmed), documents_rule: s?.documents_rule ?? "", minimum: s?.payout_minimum_minor ?? "", note: s?.note ?? "" };
}

function SettingsForm({ d, reload }: { d: Data; reload: () => void }) {
  const toast = useToast();
  const [f, setF] = React.useState<Form>(() => toForm(d.settings));
  const [confirm, setConfirm] = React.useState(false);
  const stepUp = useStepUp();
  const offline = useOfflineReason();
  const rules = KINDS.filter((k) => f.rules[k.key].bps.trim() !== "").map((k) => ({ partner_kind: k.key, withholding_bps: Number(f.rules[k.key].bps), min_gross_minor: f.rules[k.key].min.trim() || null }));
  const hasTax = Boolean(f.source_ref.trim() && rules.length && f.fee.trim() !== "");
  const bad = rules.some((r) => !Number.isInteger(r.withholding_bps) || r.withholding_bps < 0 || r.withholding_bps > 10000) || [f.fee, f.minimum, ...KINDS.map((k) => f.rules[k.key].min)].some((v) => v.trim() !== "" && !/^\d+$/.test(v.trim()));
  const save = useAction(async (key: string) => {
    const r = await api.put<{ invalidated_batches: string[] }>("/payout-settings", {
      tax_configuration: hasTax ? { source_ref: f.source_ref.trim(), rules, fee_per_line_minor: f.fee.trim() } : null,
      deductions_confirmed: f.deductions_confirmed,
      eligibility_confirmed: f.eligibility_confirmed,
      documents_rule: f.documents_rule.trim() || null,
      payout_minimum_minor: f.minimum.trim() || null,
      note: f.note.trim() || null,
      expected_version: d.settings?.version ?? 1
    }, key);
    toast.push({ tone: "success", title: "Đã lưu cấu hình chi", detail: r.data.invalidated_batches.length ? `Phê duyệt cũ hết hiệu lực: ${r.data.invalidated_batches.join(", ")}` : undefined });
    setConfirm(false);
    reload();
  }, { silent: true });
  const disabled = offline ?? (!d.can_edit.allowed ? d.can_edit.reason : bad ? "Số tiền/bps phải là số nguyên không âm" : f.deductions_confirmed && !hasTax ? "Xác nhận khấu trừ cần nguồn chính sách, tỷ lệ theo loại chủ thể và phí mỗi dòng" : null);
  return (
    <div className="space-y-5">
      <ActionError error={save.error} onReload={() => { save.setError(null); reload(); }} />
      <G5Card title="Khấu trừ và phí" subtitle="Nhập đúng cấu hình đã được bộ phận phụ trách xác nhận. Để trống nghĩa là chưa xác nhận.">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <Field label="Nguồn chính sách / chứng từ xác nhận" htmlFor="tax-src"><Input id="tax-src" value={f.source_ref} onChange={(e) => setF({ ...f, source_ref: e.target.value })} placeholder="Ví dụ: quyết định của bộ phận tài chính" /></Field>
          <Field label="Phí mỗi dòng chi (đồng, số nguyên)" htmlFor="tax-fee"><Input id="tax-fee" inputMode="numeric" value={f.fee} onChange={(e) => setF({ ...f, fee: e.target.value })} /></Field>
        </div>
        <div className="mt-4 overflow-x-auto">
          <table data-taki-table className="w-full min-w-[520px] text-left text-sm">
            <caption className="sr-only">Khấu trừ theo loại chủ thể</caption>
            <thead><tr className="bg-table-head text-muted"><th scope="col" className="px-3 py-2">Loại chủ thể</th><th scope="col" className="px-3 py-2">Khấu trừ (bps, 1000 = 10%)</th><th scope="col" className="px-3 py-2">Áp dụng từ gross (đồng)</th></tr></thead>
            <tbody className="divide-y divide-border">
              {KINDS.map((k) => (
                <tr key={k.key}>
                  <td className="px-3 py-2 font-semibold text-navy">{k.label}</td>
                  <td className="px-3 py-2"><Input aria-label={`Khấu trừ ${k.label}`} inputMode="numeric" value={f.rules[k.key].bps} onChange={(e) => setF({ ...f, rules: { ...f.rules, [k.key]: { ...f.rules[k.key], bps: e.target.value } } })} placeholder="Chưa xác nhận" /></td>
                  <td className="px-3 py-2"><Input aria-label={`Ngưỡng áp dụng ${k.label}`} inputMode="numeric" value={f.rules[k.key].min} onChange={(e) => setF({ ...f, rules: { ...f.rules, [k.key]: { ...f.rules[k.key], min: e.target.value } } })} placeholder="Mọi khoản" /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="mt-4"><Checkbox checked={f.deductions_confirmed} onChange={(v) => setF({ ...f, deductions_confirmed: v })} label="Khấu trừ và phí trên đã được xác nhận" description="Không xác nhận thì net chưa xác định và gửi chi bị chặn" /></div>
      </G5Card>
      <G5Card title="Điều kiện, chứng từ, ngưỡng chi">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <Field label="Quy tắc chứng từ" htmlFor="doc-rule"><Textarea id="doc-rule" rows={3} value={f.documents_rule} onChange={(e) => setF({ ...f, documents_rule: e.target.value })} /></Field>
          <Field label="Ngưỡng chi tối thiểu mỗi dòng (đồng)" htmlFor="min-pay"><Input id="min-pay" inputMode="numeric" value={f.minimum} onChange={(e) => setF({ ...f, minimum: e.target.value })} placeholder="Chưa xác nhận" /></Field>
        </div>
        <div className="mt-4"><Checkbox checked={f.eligibility_confirmed} onChange={(v) => setF({ ...f, eligibility_confirmed: v })} label="Điều kiện chi đã được xác nhận" /></div>
        <Field label="Ghi chú" htmlFor="cfg-note" className="mt-4"><Textarea id="cfg-note" rows={2} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
        <div className="mt-4 flex justify-end"><Button variant="primary" icon={<Save className="h-4 w-4" />} onClick={() => stepUp.ensure(() => setConfirm(true))} disabledReason={disabled}>Lưu cấu hình chi</Button></div>
      </G5Card>
      <RiskConfirm
        open={confirm}
        onClose={() => setConfirm(false)}
        onConfirm={() => save.run()}
        loading={save.pending}
        title="Xác nhận cấu hình chi"
        confirmLabel="Lưu và áp dụng"
        items={[
          { label: "Nguồn", value: f.source_ref || "Chưa xác nhận" },
          { label: "Khấu trừ", value: rules.length ? rules.map((r) => `${KINDS.find((k) => k.key === r.partner_kind)?.label} ${r.withholding_bps} bps`).join("; ") : "Chưa xác nhận" },
          { label: "Phí mỗi dòng", value: f.fee || "Chưa xác nhận" },
          { label: "Ngưỡng chi", value: f.minimum || "Chưa xác nhận" },
          { label: "Xác nhận", value: `${f.deductions_confirmed ? "Khấu trừ đã xác nhận" : "Khấu trừ chưa xác nhận"} · ${f.eligibility_confirmed ? "điều kiện đã xác nhận" : "điều kiện chưa xác nhận"}` }
        ]}
        note={<Notice tone="warning">Lệnh chi đang chờ duyệt hoặc đã duyệt chưa gửi sẽ mất phê duyệt cũ và cần duyệt lại theo net mới.</Notice>}
      />
      {stepUp.dialog}
    </div>
  );
}

export default function PayoutSettingsPage() {
  const state = useApi<Data>("/payout-settings");
  return (
    <div>
      <PageHeader code="M24" title="Cấu hình chi" subtitle="Khấu trừ · Theo phạm vi được cấp" breadcrumb={[{ href: "/payouts", label: "Chi trả" }, { href: "/payouts/settings", label: "Cấu hình chi" }]} />
      <ApiState state={state}>
        {(d) => (
          <div className="space-y-5">
            <MetaBar meta={state.meta} onRefresh={state.reload} />
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
              <div className="lg:col-span-2"><SettingsForm key={d.settings?.version ?? 0} d={d} reload={state.reload} /></div>
              <G5Card title="Mức sẵn sàng gửi chi">
                <CheckList items={d.readiness.items.map((i) => ({ label: i.label, ok: i.ok, detail: i.detail }))} />
                <p className="mt-4 text-sm text-muted">{d.settings?.confirmed_by ? <>Xác nhận gần nhất: {d.settings.confirmed_by.display_name} · <TimeText iso={d.settings.confirmed_at} /> · phiên bản {d.settings.version}</> : "Chưa có người xác nhận"}</p>
                <Notice tone="info" className="mt-4">Paid trong sổ là hoa hồng gộp đã tất toán; tiền thực nhận lấy từ net của từng lần thanh toán.</Notice>
              </G5Card>
            </div>
          </div>
        )}
      </ApiState>
    </div>
  );
}
