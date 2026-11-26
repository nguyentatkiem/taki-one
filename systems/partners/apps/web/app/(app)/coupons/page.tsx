"use client";
/** M13 · Mã ưu đãi và giới thiệu: coupon gắn chương trình + đối tác; giảm giá do App 05 xác nhận; coupon không tự bảo đảm hoa hồng. */
import * as React from "react";
import { Plus } from "lucide-react";
import { Button, DataTable, EmptyState, Field, Input, Modal, Select, Textarea, useToast, type Column } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { MissingList, NoteBox, TimeText } from "@/components/common";
import { Badge, FilterRow, G2Card, fieldError, periodLabel, type LinkOptions } from "@/components/g2-ui";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useRealtime } from "@/lib/realtime";

interface CouponItem { id: string; code: string; partner_code: string; partner_name: string; program_code: string; membership_code: string; discount_label: string; discount_confirmed: boolean; products: string[]; valid_from: string; valid_to: string; usage_limit: number | null; used_count: number; stacking_rule: string | null; conditions: string | null; state: string; status_label: string }
interface CouponsData { items: CouponItem[]; note: string; discount_source: string }
interface Reference { periods: { code: string; state: string }[] }
interface ProgramsData { programs: { id: string; code: string; name: string }[] }

function CreateCoupon({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const opts = useApi<LinkOptions>(open ? "/referral-links/options" : null);
  const [membership, setMembership] = React.useState("");
  const [code, setCode] = React.useState("");
  const [from, setFrom] = React.useState("");
  const [to, setTo] = React.useState("");
  const [limit, setLimit] = React.useState("");
  const [conditions, setConditions] = React.useState("");
  const m = opts.data?.memberships.find((x) => x.id === membership) ?? null;
  const limitN = limit.trim() ? (/^\d{1,7}$/.test(limit.trim()) ? Number(limit.trim()) : -1) : null;
  const create = useAction(async (key: string) => (await api.post<{ code: string; attribution_note: string }>("/coupons", { membership_id: membership, code: code.trim(), valid_from: `${from}T00:00:00+07:00`, valid_to: `${to}T23:59:00+07:00`, ...(limitN ? { usage_limit: limitN } : {}), ...(conditions.trim() ? { conditions: conditions.trim() } : {}) }, key)).data, { silent: true });
  const why = !m ? "Chọn đối tác" : !m.usable ? m.blocker ?? "Membership chưa dùng được" : code.trim().length < 3 ? "Nhập mã 3-24 ký tự" : !from || !to ? "Chọn thời gian hiệu lực" : to < from ? "Hết hạn phải sau ngày bắt đầu" : limitN === -1 ? "Hạn mức là số nguyên" : null;
  return (
    <Modal open={open} onClose={onClose} title="Tạo mã ưu đãi" size="md" footer={
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>Huỷ</Button>
        <Button variant="primary" loading={create.pending} disabledReason={why} onClick={async () => { const r = await create.run(); if (r) { toast.push({ tone: "success", title: `Đã tạo mã ${r.code}`, detail: r.attribution_note }); onDone(); onClose(); } }}>Tạo mã</Button>
      </div>
    }>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Đối tác (membership)" htmlFor="cp-m" required className="sm:col-span-2" error={fieldError(create.error, "membership_id")}>
          <Select id="cp-m" value={membership} onChange={(e) => setMembership(e.target.value)}>
            <option value="">Chọn đối tác</option>
            {(opts.data?.memberships ?? []).map((x) => <option key={x.id} value={x.id}>{x.partner_code} · {x.partner_name} ({x.program_code}){x.usable ? "" : " · chưa dùng được"}</option>)}
          </Select>
        </Field>
        <Field label="Mã" htmlFor="cp-code" required hint="Chữ hoa, số, gạch nối; không chứa số điện thoại hay email" error={fieldError(create.error, "code")}><Input id="cp-code" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} /></Field>
        <Field label="Hạn mức lượt dùng" htmlFor="cp-limit" hint="Để trống = theo App 05"><Input id="cp-limit" inputMode="numeric" value={limit} onChange={(e) => setLimit(e.target.value)} /></Field>
        <Field label="Hiệu lực từ" htmlFor="cp-from" required error={fieldError(create.error, "valid_from")}><Input id="cp-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="Đến hết ngày" htmlFor="cp-to" required error={fieldError(create.error, "valid_to")}><Input id="cp-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        <Field label="Điều kiện áp dụng" htmlFor="cp-cond" className="sm:col-span-2"><Textarea id="cp-cond" rows={2} value={conditions} onChange={(e) => setConditions(e.target.value)} /></Field>
      </div>
      {m && !m.usable ? <div className="mt-3"><MissingList title="Membership chưa dùng được" items={[{ label: m.blocker ?? "Chưa dùng được" }]} /></div> : null}
      {create.error && !create.error.fieldErrors ? <div className="mt-3"><MissingList title="Chưa tạo được mã" items={[{ label: create.error.message }]} /></div> : null}
      <div className="mt-4"><NoteBox tone="warning">Giá và mức giảm do App 05 xác nhận. Coupon giảm giá không tự bảo đảm hoa hồng; không đổi coupon để thay người được ghi nhận sau khi đã khoá attribution.</NoteBox></div>
    </Modal>
  );
}

export default function CouponsPage() {
  const { can } = useSession();
  const [f, setF] = useUrlState({ program: "", month: "", state: "" });
  const state = useApi<CouponsData>(`/coupons${qs(f)}`);
  const ref = useApi<Reference>("/reference");
  const programs = useApi<ProgramsData>("/programs");
  const [creating, setCreating] = React.useState(false);
  useRealtime(["partner.updated"], () => state.reload());
  const columns: Column<CouponItem>[] = [
    { key: "code", header: "Mã", cell: (c) => <span className="font-bold text-navy">{c.code}</span> },
    { key: "partner", header: "Đối tác", cell: (c) => c.partner_code },
    { key: "rule", header: "Quy tắc giảm giá", cell: (c) => c.discount_label },
    { key: "valid", header: "Hiệu lực", cell: (c) => <span className="text-sm"><TimeText iso={c.valid_from} withDate /> đến <TimeText iso={c.valid_to} /></span> },
    { key: "usage", header: "Đã dùng", align: "right", cell: (c) => `${c.used_count}${c.usage_limit ? ` / ${c.usage_limit}` : ""}` },
    { key: "state", header: "Tình trạng", cell: (c) => <Badge label={c.status_label} tone={c.state === "active" ? (c.discount_confirmed ? "success" : "info") : "warning"} /> }
  ];
  return (
    <div>
      <PageHeader code="M13" title="Mã ưu đãi và giới thiệu" subtitle="Coupon · Theo phạm vi được cấp" actions={<Button variant="primary" size="lg" icon={<Plus className="h-4 w-4" />} onClick={() => setCreating(true)} disabledReason={can("coupon.manage") ? null : "Cần quyền quản lý coupon"} className="w-full sm:w-auto">Tạo mã</Button>} />
      <FilterRow>
        <Select aria-label="Lọc chương trình" value={f.program} onChange={(e) => setF({ program: e.target.value || null })} className="h-11 font-semibold lg:w-auto">
          <option value="">Tất cả chương trình</option>
          {(programs.data?.programs ?? []).map((p) => <option key={p.id} value={p.code}>{p.code} · {p.name}</option>)}
        </Select>
        <Select aria-label="Lọc theo tháng hiệu lực" value={f.month} onChange={(e) => setF({ month: e.target.value || null })} className="h-11 font-semibold lg:w-auto">
          <option value="">Mọi tháng</option>
          {(ref.data?.periods ?? []).map((p) => <option key={p.code} value={p.code}>{periodLabel(p.code)}</option>)}
        </Select>
        <Select aria-label="Lọc theo trạng thái" value={f.state} onChange={(e) => setF({ state: e.target.value || null })} className="h-11 font-semibold lg:w-auto">
          <option value="">Theo trạng thái</option>
          <option value="active">Đang dùng</option>
          <option value="paused">Tạm dừng</option>
          <option value="expired">Hết hạn</option>
          <option value="blocked">Bị khoá</option>
        </Select>
      </FilterRow>
      <ApiState state={state}>
        {(d) => (
          <G2Card title="Mã ưu đãi và giới thiệu" actions={<span className="text-sm text-muted">Giảm giá: {d.discount_source}</span>}>
            <DataTable columns={columns} rows={d.items} rowKey={(c) => c.id} caption="Mã ưu đãi trong phạm vi" empty={<EmptyState title="Chưa có mã phù hợp bộ lọc" />} mobileCard={(c) => (
              <div className="space-y-1"><div className="flex justify-between gap-2"><span className="font-bold text-navy">{c.code} · {c.partner_code}</span><Badge label={c.status_label} tone="info" /></div><p className="text-muted">{c.discount_label}</p></div>
            )} />
            <div className="mt-6"><NoteBox>{d.note}</NoteBox></div>
            <div className="mt-3"><MetaBar meta={state.meta} onRefresh={state.reload} /></div>
          </G2Card>
        )}
      </ApiState>
      <CreateCoupon open={creating} onClose={() => setCreating(false)} onDone={() => state.reload()} />
    </div>
  );
}
