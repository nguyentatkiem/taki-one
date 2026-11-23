"use client";
/**
 * M10 Doanh nghiệp và người liên hệ: pháp nhân, ngành, quy mô, vai trò mua hàng, người quyết định, chi nhánh, quan hệ có thời hạn.
 * Một người thuộc nhiều doanh nghiệp qua quan hệ có thời hạn; không nhân bản danh tính. Hành động chính: Thêm người liên hệ.
 */
import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Building2, Pencil, UserPlus } from "lucide-react";
import { Button, Card, DataTable, Field, Input, KeyValue, Modal, Notice, Select, StatusBadge, Textarea, useToast, type Column } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { EmptyHint, VersionConflict, type MemberLite } from "@/components/common";
import { api, useAction, useApi } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { dmy } from "@/lib/format";
import { REL_STATE, ROLE_OPTIONS, fieldErr } from "@/components/g2-common";
import { AddAccountContactDialog } from "@/components/g2-dialogs";

interface Rel { id: string; account_id: string; account_name: string; is_this_account: boolean; contact: { id: string; display_name: string; title: string | null; email: string | null; phone: string | null; contact_masked: boolean; verified: boolean; phone_shared: boolean; version: number }; role: string; role_label: string; is_primary: boolean; valid_from: string | null; valid_to: string | null; state: "active" | "expired" | "upcoming"; note: string | null; version: number; owner: MemberLite | null; decision_maker_on: { id: string; code: string }[]; other_relations: { id: string; account_id: string; account_name: string; role_label: string; valid_from: string | null; valid_to: string | null; state: "active" | "expired" | "upcoming"; customer_id: string; link: string }[] }
interface AccountView {
  account: { id: string; legal_name: string; short_name: string | null; tax_code: string | null; industry: string | null; size_band: string | null; website: string | null; address: string | null; version: number };
  customer: { id: string; code: string; display_name: string; lifecycle: string; owner: MemberLite | null; link: string };
  parent: { id: string; name: string; link: string } | null;
  branches: { id: string; name: string; address: string | null; link: string }[];
  relations: Rel[];
  opportunities: { id: string; code: string; name: string; status: string; amount: string | null; currency: string; link: string }[];
  decision_makers: string[];
  can: { edit: boolean; add_contact: boolean };
}

function EditAccount({ v, open, onClose, onSaved }: { v: AccountView; open: boolean; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const a = v.account;
  const [f, setF] = React.useState({ legal_name: a.legal_name, short_name: a.short_name ?? "", tax_code: a.tax_code ?? "", industry: a.industry ?? "", size_band: a.size_band ?? "", website: a.website ?? "", address: a.address ?? "" });
  const save = useAction(async (key) => {
    await api.patch(`/accounts/${a.id}`, { expected_version: a.version, legal_name: f.legal_name, short_name: f.short_name || null, tax_code: f.tax_code || null, industry: f.industry || null, size_band: f.size_band || null, website: f.website || null, address: f.address || null }, key);
    toast.push({ tone: "success", title: "Đã lưu thông tin doanh nghiệp" });
    onSaved();
    onClose();
  }, { silent: true });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <Modal open={open} onClose={onClose} title="Sửa thông tin doanh nghiệp" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={save.pending} onClick={() => save.run()}>Lưu</Button></>}>
      <div className="space-y-4">
        {save.error?.code === "VERSION_CONFLICT" ? <VersionConflict onReload={() => { onSaved(); onClose(); }} /> : save.error ? <Notice tone="danger" title={save.error.message} /> : null}
        <Field label="Tên pháp nhân" htmlFor="ea-legal" error={fieldErr(save.error?.fieldErrors, "legal_name")}><Input id="ea-legal" value={f.legal_name} onChange={set("legal_name")} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Tên ngắn" htmlFor="ea-short"><Input id="ea-short" value={f.short_name} onChange={set("short_name")} /></Field>
          <Field label="Mã số thuế" htmlFor="ea-tax"><Input id="ea-tax" value={f.tax_code} onChange={set("tax_code")} /></Field>
          <Field label="Ngành" htmlFor="ea-ind"><Input id="ea-ind" value={f.industry} onChange={set("industry")} /></Field>
          <Field label="Quy mô" htmlFor="ea-size"><Input id="ea-size" value={f.size_band} onChange={set("size_band")} placeholder="50-200" /></Field>
          <Field label="Website" htmlFor="ea-web"><Input id="ea-web" value={f.website} onChange={set("website")} /></Field>
          <Field label="Địa chỉ" htmlFor="ea-addr"><Input id="ea-addr" value={f.address} onChange={set("address")} /></Field>
        </div>
      </div>
    </Modal>
  );
}

function EditRelation({ rel, open, onClose, onSaved, canEdit }: { rel: Rel; open: boolean; onClose: () => void; onSaved: () => void; canEdit: boolean }) {
  const toast = useToast();
  const [f, setF] = React.useState({ role: rel.role, valid_from: rel.valid_from ?? "", valid_to: rel.valid_to ?? "", note: rel.note ?? "", is_primary: rel.is_primary });
  React.useEffect(() => setF({ role: rel.role, valid_from: rel.valid_from ?? "", valid_to: rel.valid_to ?? "", note: rel.note ?? "", is_primary: rel.is_primary }), [rel]);
  const save = useAction(async (key) => {
    await api.patch(`/account-contacts/${rel.id}`, { expected_version: rel.version, role: f.role, is_primary: f.is_primary, valid_from: f.valid_from || null, valid_to: f.valid_to || null, note: f.note || null }, key);
    toast.push({ tone: "success", title: "Đã cập nhật quan hệ" });
    onSaved();
    onClose();
  }, { silent: true });
  return (
    <Modal open={open} onClose={onClose} title={`Quan hệ của ${rel.contact.display_name}`} footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={save.pending} disabledReason={canEdit ? null : "Bạn chỉ có quyền xem"} onClick={() => save.run()}>Lưu</Button></>}>
      <div className="space-y-4">
        {save.error?.code === "VERSION_CONFLICT" ? <VersionConflict onReload={() => { onSaved(); onClose(); }} /> : save.error ? <Notice tone="danger" title={save.error.message} /> : null}
        <p className="text-sm text-muted">Kết thúc quan hệ bằng ngày hết hiệu lực để giữ lịch sử; không xoá người liên hệ.</p>
        <Field label="Vai trò mua hàng" htmlFor="er-role"><Select id="er-role" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>{ROLE_OPTIONS.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}</Select></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Hiệu lực từ" htmlFor="er-from"><Input id="er-from" type="date" value={f.valid_from} onChange={(e) => setF({ ...f, valid_from: e.target.value })} /></Field>
          <Field label="Đến" htmlFor="er-to" error={fieldErr(save.error?.fieldErrors, "valid_to")}><Input id="er-to" type="date" value={f.valid_to} onChange={(e) => setF({ ...f, valid_to: e.target.value })} /></Field>
        </div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.is_primary} onChange={(e) => setF({ ...f, is_primary: e.target.checked })} className="h-4 w-4 accent-[var(--color-primary)]" />Đầu mối chính</label>
        <Field label="Ghi chú" htmlFor="er-note"><Textarea id="er-note" rows={2} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
      </div>
    </Modal>
  );
}

export default function AccountPage() {
  const { id } = useParams<{ id: string }>();
  const state = useApi<AccountView>(`/accounts/${id}`);
  useRealtime(["customer.updated"], () => state.reload());
  const [selected, setSelected] = React.useState<string | null>(null);
  const [add, setAdd] = React.useState(false);
  const [edit, setEdit] = React.useState(false);
  const [editRel, setEditRel] = React.useState<Rel | null>(null);
  return (
    <ApiState state={state} skeletonRows={8}>
      {(v) => {
        const sel = v.relations.find((r) => r.id === selected) ?? v.relations.find((r) => r.is_this_account && r.is_primary) ?? v.relations[0] ?? null;
        const columns: Column<Rel>[] = [
          { key: "account", header: "Doanh nghiệp", cell: (r) => <span className="font-semibold text-navy">{r.account_name}{!r.is_this_account ? <span className="block text-xs font-normal text-muted">chi nhánh/công ty liên quan</span> : null}</span> },
          { key: "contact", header: "Người liên hệ", cell: (r) => <span><span className="block text-navy">{r.contact.display_name}</span><span className="block text-xs text-muted">{r.contact.title ?? ""}{r.contact.phone ? ` · ${r.contact.phone}` : ""}</span></span> },
          { key: "role", header: "Vai trò", cell: (r) => <span>{r.role_label}{r.is_primary ? <span className="block text-xs text-primary">Đầu mối chính</span> : null}{r.decision_maker_on.length ? <span className="block text-xs text-muted">Quyết định {r.decision_maker_on.map((o) => o.code).join(", ")}</span> : null}</span> },
          { key: "state", header: "Quan hệ", cell: (r) => <span className="flex flex-wrap gap-1"><StatusBadge tone={REL_STATE[r.state].tone}>{REL_STATE[r.state].label}</StatusBadge>{r.contact.verified ? <StatusBadge tone="success">Đã xác minh</StatusBadge> : <StatusBadge tone="warning">Đang xác minh</StatusBadge>}</span> },
          { key: "owner", header: "Phụ trách", cell: (r) => r.owner?.display_name ?? <span className="text-muted">Chưa xác định</span> }
        ];
        return (
          <div>
            <PageHeader code="M10" title="Doanh nghiệp và người liên hệ" subtitle="Pháp nhân · Theo quyền và phạm vi được cấp" breadcrumb={[{ href: v.customer.link, label: `${v.customer.code} ${v.customer.display_name}` }, { href: `/accounts/${v.account.id}`, label: v.account.short_name ?? v.account.legal_name }]}
              actions={<>
                <Button icon={<Pencil className="h-4 w-4" />} disabledReason={v.can.edit ? null : "Bạn chỉ có quyền xem"} onClick={() => setEdit(true)}>Sửa doanh nghiệp</Button>
                <Button variant="primary" icon={<UserPlus className="h-4 w-4" />} disabledReason={v.can.add_contact ? null : "Cần quyền sửa hồ sơ khách hàng"} onClick={() => setAdd(true)}>Thêm người liên hệ</Button>
              </>} />
            <div className="mb-4"><MetaBar meta={state.meta} onRefresh={state.reload} /></div>
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_360px]">
              <Card title="Tổ chức và vai trò mua hàng" subtitle={v.decision_makers.length ? `Người quyết định: ${v.decision_makers.join(", ")}` : "Chưa xác định người quyết định"}>
                <DataTable caption="Quan hệ người liên hệ" columns={columns} rows={v.relations} rowKey={(r) => r.id} onRowClick={(r) => setSelected(r.id)}
                  empty={<EmptyHint title="Chưa có người liên hệ" description="Thêm người liên hệ hoặc liên kết người đã có." />}
                  mobileCard={(r) => <div><p className="font-semibold text-navy">{r.contact.display_name}</p><p className="text-sm text-muted">{r.account_name} · {r.role_label}</p><StatusBadge tone={REL_STATE[r.state].tone}>{REL_STATE[r.state].label}</StatusBadge></div>} />
              </Card>
              <Card title="Pháp nhân" icon={<Building2 className="h-5 w-5" />}>
                <KeyValue items={[
                  { label: "Tên pháp nhân", value: v.account.legal_name },
                  { label: "Mã số thuế", value: v.account.tax_code ?? "Chưa có" },
                  { label: "Ngành", value: v.account.industry ?? "Chưa có" },
                  { label: "Quy mô", value: v.account.size_band ?? "Chưa có" },
                  { label: "Địa chỉ", value: v.account.address ?? "Chưa có" },
                  { label: "Công ty mẹ", value: v.parent ? <Link href={v.parent.link} className="text-primary hover:underline">{v.parent.name}</Link> : "Không" },
                  { label: "Chi nhánh", value: v.branches.length ? <span className="flex flex-col items-end">{v.branches.map((b) => <Link key={b.id} href={b.link} className="text-primary hover:underline">{b.name}</Link>)}</span> : "Không" },
                  { label: "Cơ hội đọc được", value: v.opportunities.length ? <span className="flex flex-col items-end">{v.opportunities.map((o) => <Link key={o.id} href={o.link} className="text-primary hover:underline">{o.code}</Link>)}</span> : "Không" }
                ]} />
              </Card>
            </div>
            <div className="mt-5 grid grid-cols-1 gap-5 lg:grid-cols-2">
              <Card title="Quan hệ đang chọn" actions={sel ? <Button size="sm" disabledReason={v.can.edit ? null : "Bạn chỉ có quyền xem"} onClick={() => setEditRel(sel)}>Sửa vai trò, thời hạn</Button> : null}>
                {sel ? (
                  <KeyValue items={[
                    { label: "Contact / Account", value: <span className="font-mono text-xs">{sel.contact.id} / {sel.account_id}</span> },
                    { label: "Hiệu lực", value: `${sel.valid_from ? `Từ ${dmy(sel.valid_from)}` : "Không giới hạn đầu"}${sel.valid_to ? ` đến ${dmy(sel.valid_to)}` : ""}` },
                    { label: "Vai trò", value: sel.role_label },
                    { label: "Liên hệ", value: <span className="tabular-nums">{[sel.contact.phone, sel.contact.email].filter(Boolean).join(" · ") || "Chưa có"}{sel.contact.contact_masked ? " (đã che)" : ""}</span> },
                    ...(sel.note ? [{ label: "Ghi chú", value: sel.note }] : [])
                  ]} />
                ) : <EmptyHint title="Chọn một dòng để xem quan hệ" />}
              </Card>
              <Card title="Một danh tính · Nhiều quan hệ">
                <Notice tone="info">Một người có thể có vai trò tại nhiều tổ chức. Dùng quan hệ có thời hạn, không nhân bản người.</Notice>
                {sel ? (
                  <div className="mt-3 space-y-2">
                    {sel.other_relations.length ? sel.other_relations.map((o) => (
                      <Link key={o.id} href={o.link} className="flex items-center justify-between rounded-md border border-border px-3 py-2 text-sm hover:border-primary">
                        <span><span className="font-semibold text-navy">{o.account_name}</span> · {o.role_label}<span className="block text-xs text-muted">{o.valid_from ? `Từ ${dmy(o.valid_from)}` : ""}{o.valid_to ? ` đến ${dmy(o.valid_to)}` : ""}</span></span>
                        <StatusBadge tone={REL_STATE[o.state].tone}>{REL_STATE[o.state].label}</StatusBadge>
                      </Link>
                    )) : <p className="text-sm text-muted">{sel.contact.display_name} chưa có quan hệ với doanh nghiệp khác trong phạm vi bạn được xem.</p>}
                  </div>
                ) : null}
                <Link href={v.customer.link} className="mt-4 inline-flex h-10 items-center rounded-md border border-border-strong px-4 text-sm font-semibold text-navy hover:bg-subtle">Xem hồ sơ 360</Link>
              </Card>
            </div>
            <AddAccountContactDialog accountId={v.account.id} open={add} onClose={() => setAdd(false)} onSaved={state.reload} />
            {edit ? <EditAccount v={v} open onClose={() => setEdit(false)} onSaved={state.reload} /> : null}
            {editRel ? <EditRelation rel={editRel} open canEdit={v.can.edit} onClose={() => setEditRel(null)} onSaved={state.reload} /> : null}
          </div>
        );
      }}
    </ApiState>
  );
}

