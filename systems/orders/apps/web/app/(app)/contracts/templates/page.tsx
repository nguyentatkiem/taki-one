"use client";
/**
 * M09 Thư viện mẫu hợp đồng: loại giao dịch, điều khoản (khoá/tuỳ chỉnh), biến, ngôn ngữ, ngày hiệu lực, người duyệt, phiên bản.
 * Mẫu được duyệt và version hoá (người soạn không tự duyệt); sửa mẫu KHÔNG cập nhật hợp đồng đã phát hành.
 */
import * as React from "react";
import Link from "next/link";
import { FilePlus2, Lock, Plus, Send, Trash2 } from "lucide-react";
import { Button, Checkbox, Drawer, Field, Input, Modal, Notice, Select, StatusBadge, Textarea, cn, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { HashText, NoteBox, PersonLabel, TimeText, type MemberLite } from "@/components/common";
import { ActionError, Panel, type Clause, type TemplateVariable } from "@/components/g2-shared";
import { api, useAction, useApi } from "@/lib/api";
import { dmy } from "@/lib/format";
import { useRealtime } from "@/lib/realtime";
import type { Tone } from "@taki/contracts";

interface TVersion {
  id: string;
  version: number;
  status: string;
  status_label: string;
  status_tone: Tone;
  variables: TemplateVariable[];
  clauses: Clause[];
  locked_count: number;
  custom_count: number;
  required_vars: number;
  effective_from: string | null;
  content_hash: string;
  change_note: string | null;
  edit_version: number;
  created_by: MemberLite | null;
  created_at: string | null;
  approved_by: MemberLite | null;
  approved_at: string | null;
  approval: { id: string; code: string; state: string; requested_by: MemberLite | null; decided_by: MemberLite | null; decided_at: string | null; hash_matches: boolean } | null;
  contracts_using: number;
  diff_vs_current: { key: string; title: string; change: string }[];
}
interface Tpl { id: string; code: string; name: string; deal_type: string; applies: string; language: string; language_label: string; owner: MemberLite | null; current_version: TVersion | null; display_version: number | null; display_status: string | null; display_status_label: string | null; working_version_id: string | null; versions: TVersion[] }

const CHANGE: Record<string, string> = { added: "thêm", removed: "xoá", changed: "sửa" };

export default function TemplatesPage() {
  const toast = useToast();
  const state = useApi<{ items: Tpl[]; can_manage: boolean; can_review: boolean }>("/contract-templates");
  useRealtime(["contract.updated", "approval.updated", "resync"], () => state.reload());
  const [sel, setSel] = React.useState<string | null>(null);
  const [newOpen, setNewOpen] = React.useState(false);
  const [nv, setNv] = React.useState({ template: "", note: "" });
  const [editing, setEditing] = React.useState<{ tpl: Tpl; v: TVersion } | null>(null);
  const [form, setForm] = React.useState<{ variables: TemplateVariable[]; clauses: Clause[]; effective_from: string; change_note: string }>({ variables: [], clauses: [], effective_from: "", change_note: "" });
  const create = useAction(async (key: string) => api.post<{ version_id: string; version: number; template: Tpl }>(`/contract-templates/${nv.template}/versions`, { change_note: nv.note.trim() }, key));
  const save = useAction(async (key: string, t: Tpl, v: TVersion) => api.put<Tpl>(`/contract-templates/${t.id}/versions/${v.id}`, { expected_edit_version: v.edit_version, variables: form.variables, clauses: form.clauses, effective_from: form.effective_from || null, change_note: form.change_note.trim() || undefined }, key));
  const submit = useAction(async (key: string, t: Tpl, v: TVersion) => api.post<{ approval: { id: string; code: string } }>(`/contract-templates/${t.id}/versions/${v.id}/submit`, { expected_edit_version: v.edit_version }, key));

  const openEditor = (tpl: Tpl, v: TVersion) => {
    setForm({ variables: JSON.parse(JSON.stringify(v.variables)), clauses: JSON.parse(JSON.stringify(v.clauses)), effective_from: v.effective_from ?? "", change_note: v.change_note ?? "" });
    save.setError(null);
    setEditing({ tpl, v });
  };

  return (
    <>
      <PageHeader
        code="M09"
        title="Thư viện mẫu hợp đồng"
        subtitle="Loại giao dịch · Phạm vi được cấp quyền"
        breadcrumb={[{ href: "/contracts", label: "Hợp đồng" }, { href: "/contracts/templates", label: "Mẫu hợp đồng" }]}
        actions={<Button variant="primary" size="lg" className="w-full md:w-auto md:min-w-[280px]" icon={<FilePlus2 className="h-4 w-4" />} disabledReason={state.data?.can_manage ? null : "Chỉ pháp chế quản lý mẫu hợp đồng"} onClick={() => { setNv({ template: state.data?.items.find((t) => !t.working_version_id)?.id ?? "", note: "" }); create.setError(null); setNewOpen(true); }}>Tạo phiên bản mẫu</Button>}
      />
      <MetaBar meta={state.meta} onRefresh={state.reload} label="Cập nhật" />
      <ApiState state={state}>
        {(d) => {
          const tpl = d.items.find((t) => t.id === sel) ?? null;
          return (
            <div className="mt-4 space-y-5">
              <Panel title="Mẫu nội dung đã kiểm soát">
                <div className="hidden overflow-x-auto md:block">
                  <table className="w-full text-left text-sm">
                    <caption className="sr-only">Thư viện mẫu hợp đồng</caption>
                    <thead><tr className="bg-table-head text-muted">{["Mẫu", "Áp dụng", "Phiên bản", "Trạng thái", "Ngày hiệu lực", "Người duyệt", "Ngôn ngữ"].map((h) => <th key={h} scope="col" className="px-3 py-3 font-semibold">{h}</th>)}</tr></thead>
                    <tbody className="divide-y divide-border">
                      {d.items.map((t) => (
                        <tr key={t.id} onClick={() => setSel(sel === t.id ? null : t.id)} className={cn("cursor-pointer hover:bg-primary-soft/40", sel === t.id && "bg-primary-soft/50")} aria-selected={sel === t.id}>
                          <td className="px-3 py-5"><button type="button" className="text-left font-bold text-navy hover:text-primary" aria-expanded={sel === t.id}>{t.name}</button><span className="block text-xs text-muted">{t.code}</span></td>
                          <td className="px-3 py-5">{t.applies}</td>
                          <td className="px-3 py-5">v{t.display_version}</td>
                          <td className="px-3 py-5"><StatusBadge tone={t.display_status === "approved" ? "success" : t.display_status === "draft" ? "warning" : "pending"}>{t.display_status_label}</StatusBadge></td>
                          <td className="px-3 py-5">{dmy(t.current_version?.effective_from)}</td>
                          <td className="px-3 py-5">{t.current_version?.approved_by?.display_name ?? "Chưa duyệt"}</td>
                          <td className="px-3 py-5">{t.language_label}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <ul className="space-y-2 md:hidden">
                  {d.items.map((t) => (
                    <li key={t.id}>
                      <button type="button" onClick={() => setSel(sel === t.id ? null : t.id)} className={cn("w-full rounded-lg border p-3 text-left text-base", sel === t.id ? "border-primary bg-primary-soft/40" : "border-border")}>
                        <span className="flex items-center justify-between gap-2"><span className="font-bold text-navy">{t.name}</span><span className="text-sm">v{t.display_version}</span></span>
                        <span className="mt-1 block text-[15px] text-muted">{t.applies}</span>
                        <span className="mt-2 block"><StatusBadge tone={t.display_status === "approved" ? "success" : t.display_status === "draft" ? "warning" : "pending"}>{t.display_status_label}</StatusBadge></span>
                      </button>
                    </li>
                  ))}
                </ul>
                <div className="mt-6"><NoteBox>Mẫu được duyệt và version hoá; sửa mẫu không cập nhật hợp đồng đã phát hành (hợp đồng giữ bản chụp nội dung và phiên bản mẫu lúc soạn).</NoteBox></div>
              </Panel>

              {tpl ? (
                <Panel title={`${tpl.name} · các phiên bản`} actions={<span className="text-sm text-muted">Chủ sở hữu: {tpl.owner?.display_name ?? "chưa gán"}</span>}>
                  <div className="space-y-4">
                    {tpl.versions.map((v) => (
                      <article key={v.id} className={cn("rounded-lg border p-4", v.status === "retired" ? "border-border bg-subtle/40" : "border-border")}>
                        <header className="flex flex-wrap items-center gap-2">
                          <h3 className="text-base font-bold text-navy">v{v.version}</h3>
                          <StatusBadge tone={v.status_tone}>{v.status_label}</StatusBadge>
                          <span className="text-xs text-muted">{v.locked_count} điều khoản khoá · {v.custom_count} tuỳ chỉnh · {v.required_vars}/{v.variables.length} biến bắt buộc · hiệu lực {dmy(v.effective_from)}</span>
                          <HashText hash={v.content_hash} label="" />
                          <span className="ml-auto flex flex-wrap gap-2">
                            {v.status === "draft" && d.can_manage ? <Button size="sm" onClick={() => openEditor(tpl, v)}>Sửa nháp</Button> : null}
                            {v.status === "draft" && d.can_manage ? <Button size="sm" variant="primary" icon={<Send className="h-4 w-4" />} loading={submit.pending} disabledReason={v.effective_from ? null : "Đặt ngày hiệu lực trước khi gửi duyệt"} onClick={async () => { const r = await submit.run(tpl, v); if (r) { toast.push({ tone: "success", title: `Đã gửi duyệt mẫu (${r.data.approval.code})`, detail: "Người soạn không tự duyệt" }); state.reload(); } }}>Gửi duyệt</Button> : null}
                            {v.approval && v.approval.state === "pending" ? <Link href={`/approvals/${v.approval.id}`} className="text-sm font-semibold text-primary">{v.approval.code} · chờ duyệt</Link> : null}
                          </span>
                        </header>
                        <p className="mt-1 text-sm text-text">{v.change_note ?? ""}</p>
                        <p className="mt-1 text-xs text-muted">Soạn: {v.created_by?.display_name ?? "?"} · <TimeText iso={v.created_at} />{v.approved_by ? <> · Duyệt: {v.approved_by.display_name} · <TimeText iso={v.approved_at} /></> : null}{v.contracts_using ? ` · ${v.contracts_using} hợp đồng đang dùng bản chụp phiên bản này` : ""}</p>
                        {v.diff_vs_current.length ? <p className="mt-2 text-xs"><span className="font-semibold text-navy">So với bản đang dùng: </span>{v.diff_vs_current.map((x) => `${x.title} (${CHANGE[x.change] ?? x.change})`).join("; ")}</p> : null}
                        <details className="mt-3">
                          <summary className="cursor-pointer text-sm font-semibold text-primary">Điều khoản và biến</summary>
                          <div className="mt-3 grid gap-4 lg:grid-cols-[1fr_320px]">
                            <ul className="space-y-3">
                              {v.clauses.map((c) => (
                                <li key={c.key} className="text-sm">
                                  <p className="flex flex-wrap items-center gap-2 font-semibold text-navy">{c.title}{c.locked ? <StatusBadge tone="neutral" icon={<Lock className="h-3 w-3" aria-hidden />}>Khoá</StatusBadge> : <StatusBadge tone="info">Tuỳ chỉnh</StatusBadge>}</p>
                                  <p className="mt-0.5 text-text">{c.text}</p>
                                </li>
                              ))}
                            </ul>
                            <ul className="space-y-1 rounded-lg border border-border p-3 text-sm">
                              {v.variables.map((x) => <li key={x.key} className="flex justify-between gap-2"><span>{x.label}</span><code className="text-xs text-muted">{x.key}{x.required ? " *" : ""}</code></li>)}
                            </ul>
                          </div>
                        </details>
                      </article>
                    ))}
                  </div>
                </Panel>
              ) : (
                <p className="text-sm text-muted">Chọn một mẫu để xem phiên bản, điều khoản khoá/tuỳ chỉnh và biến.</p>
              )}
            </div>
          );
        }}
      </ApiState>

      <Modal open={newOpen} onClose={() => setNewOpen(false)} title="Tạo phiên bản mẫu" size="md" footer={
        <div className="flex justify-end gap-2">
          <Button onClick={() => setNewOpen(false)}>Huỷ</Button>
          <Button variant="primary" loading={create.pending} disabledReason={!nv.template ? "Chọn mẫu" : nv.note.trim().length < 5 ? "Ghi lý do thay đổi (tối thiểu 5 ký tự)" : null} onClick={async () => { const r = await create.run(); if (r) { setNewOpen(false); setSel(r.data.template.id); state.reload(); const v = r.data.template.versions.find((x) => x.id === r.data.version_id); if (v) openEditor(r.data.template, v); toast.push({ tone: "success", title: `Đã tạo ${r.data.template.name} v${r.data.version} (nháp)` }); } }}>Tạo bản nháp</Button>
        </div>
      }>
        <div className="space-y-4">
          <Field label="Mẫu" htmlFor="nv-tpl" required>
            <Select id="nv-tpl" value={nv.template} onChange={(e) => setNv({ ...nv, template: e.target.value })}>
              <option value="">Chọn mẫu</option>
              {(state.data?.items ?? []).map((t) => <option key={t.id} value={t.id} disabled={Boolean(t.working_version_id)}>{t.name}{t.working_version_id ? " (đang có bản sửa)" : ""}</option>)}
            </Select>
          </Field>
          <Field label="Lý do thay đổi" htmlFor="nv-note" required><Textarea id="nv-note" rows={3} value={nv.note} onChange={(e) => setNv({ ...nv, note: e.target.value })} /></Field>
          <ActionError error={create.error} />
        </div>
      </Modal>

      <Drawer open={Boolean(editing)} onClose={() => setEditing(null)} width={720} title={editing ? `Sửa nháp ${editing.tpl.name} v${editing.v.version}` : ""} footer={
        <div className="flex justify-end gap-2">
          <Button onClick={() => setEditing(null)}>Đóng</Button>
          <Button variant="primary" loading={save.pending} onClick={async () => { if (!editing) return; const r = await save.run(editing.tpl, editing.v); if (r) { toast.push({ tone: "success", title: "Đã lưu nháp mẫu" }); setEditing(null); state.reload(); } }}>Lưu nháp</Button>
        </div>
      }>
        <div className="space-y-5">
          <Notice tone="info" title="Phiên bản mẫu mới chỉ áp cho hợp đồng soạn sau khi được duyệt" />
          <div className="grid gap-4 md:grid-cols-2">
            <Field label="Ngày hiệu lực của mẫu" htmlFor="tf-eff" required><Input id="tf-eff" type="date" value={form.effective_from} onChange={(e) => setForm({ ...form, effective_from: e.target.value })} /></Field>
            <Field label="Ghi chú thay đổi" htmlFor="tf-note"><Input id="tf-note" value={form.change_note} onChange={(e) => setForm({ ...form, change_note: e.target.value })} /></Field>
          </div>
          <section>
            <h3 className="font-bold text-navy">Biến</h3>
            <div className="mt-2 space-y-2">
              {form.variables.map((v, i) => (
                <div key={i} className="grid grid-cols-1 gap-2 md:grid-cols-[1fr_1fr_auto_44px] md:items-center">
                  <Input aria-label="Khoá biến" value={v.key} onChange={(e) => setForm({ ...form, variables: form.variables.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)) })} />
                  <Input aria-label="Nhãn biến" value={v.label} onChange={(e) => setForm({ ...form, variables: form.variables.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)) })} />
                  <Checkbox checked={v.required} onChange={(b) => setForm({ ...form, variables: form.variables.map((x, j) => (j === i ? { ...x, required: b } : x)) })} label="Bắt buộc" />
                  <Button variant="ghost" aria-label={`Bỏ biến ${v.key}`} icon={<Trash2 className="h-4 w-4" />} onClick={() => setForm({ ...form, variables: form.variables.filter((_, j) => j !== i) })} />
                </div>
              ))}
              <Button size="sm" variant="ghost" icon={<Plus className="h-4 w-4" />} onClick={() => setForm({ ...form, variables: [...form.variables, { key: "bien.moi", label: "Biến mới", required: false }] })}>Thêm biến</Button>
            </div>
          </section>
          <section>
            <h3 className="font-bold text-navy">Điều khoản</h3>
            <div className="mt-2 space-y-3">
              {form.clauses.map((c, i) => (
                <div key={i} className="space-y-2 rounded-lg border border-border p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Input aria-label="Tiêu đề" className="min-w-[200px] flex-1 font-semibold" value={c.title} onChange={(e) => setForm({ ...form, clauses: form.clauses.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)) })} />
                    <Checkbox checked={Boolean(c.locked)} onChange={(b) => setForm({ ...form, clauses: form.clauses.map((x, j) => (j === i ? { ...x, locked: b } : x)) })} label="Khoá" />
                    <Button variant="ghost" aria-label={`Bỏ ${c.title}`} icon={<Trash2 className="h-4 w-4" />} onClick={() => setForm({ ...form, clauses: form.clauses.filter((_, j) => j !== i) })} />
                  </div>
                  <Textarea aria-label={`Nội dung ${c.title}`} rows={3} value={c.text} onChange={(e) => setForm({ ...form, clauses: form.clauses.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)) })} />
                  <p className="text-xs text-muted">Khoá: <code>{c.key}</code> · biến dạng {"{{khoa.bien}}"}</p>
                </div>
              ))}
              <Button size="sm" variant="ghost" icon={<Plus className="h-4 w-4" />} onClick={() => setForm({ ...form, clauses: [...form.clauses, { key: `c${form.clauses.length + 1}_moi`, title: `Điều ${form.clauses.length + 1}. Điều khoản mới`, text: "", locked: false }] })}>Thêm điều khoản</Button>
            </div>
          </section>
          <ActionError error={save.error} onReload={() => { setEditing(null); state.reload(); }} />
        </div>
      </Drawer>
    </>
  );
}
