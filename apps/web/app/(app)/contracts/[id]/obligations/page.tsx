"use client";
/**
 * M15 Phụ lục và nghĩa vụ: phụ lục (mã PL-xxx-nn, phiên bản + luồng duyệt/ký riêng, tham chiếu bản gốc), mốc/nghĩa vụ có hạn,
 * chủ trì, trạng thái, bằng chứng. Phụ lục không sửa file đã ký của bản gốc; chữ ký phụ lục KHÔNG tự cập nhật số tiền
 * (trạng thái điều chỉnh đơn hiển thị riêng).
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { FilePlus2, Plus } from "lucide-react";
import { Button, Drawer, Field, Input, Modal, Select, StatusBadge, Textarea, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { MemberPicker, Money, NoteBox, type MemberLite } from "@/components/common";
import { ActionError, ContractNav, ControlledDoc, ItemTable, Panel, useContractId, type AmendmentOut, type CanFlags, type ContractDetail, type DocumentOut, type ObligationOut, type VersionOut } from "@/components/g2-shared";
import { api, useAction, useApi } from "@/lib/api";
import { dmy } from "@/lib/format";
import { useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";

interface OblView {
  contract: ContractDetail["contract"];
  customer: ContractDetail["customer"];
  orders: ContractDetail["orders"];
  parent: ContractDetail["parent"];
  amendments: (AmendmentOut & { adjustment: { id: string; code: string; status: string; delta: string | null } | null })[];
  adjustments: ContractDetail["adjustments"];
  order_adjustments: { id: string; code: string; kind: string; delta: string | null; status: string; amendment_contract_id: string | null }[];
  obligations: ObligationOut[];
  untracked_from_content: { key: string; title: string; due_date: string | null; owner: string | null }[];
  signed_version: VersionOut | null;
  signed_document: DocumentOut | null;
  can: CanFlags;
}

const ADJ_STATE: Record<string, string> = { draft: "nháp", pending_approval: "chờ duyệt", approved: "đã duyệt", rejected: "bị từ chối", withdrawn: "đã rút" };
const STATUSES = [["preparing", "Đang chuẩn bị"], ["not_due", "Chưa tới hạn"], ["due", "Đến hạn"], ["done", "Đã hoàn thành"], ["waived", "Miễn thực hiện"]] as const;

export default function ObligationsPage() {
  const id = useContractId();
  const router = useRouter();
  const toast = useToast();
  const { can } = useSession();
  const state = useApi<OblView>(`/contracts/${encodeURIComponent(id)}/obligations`);
  useRealtime(["contract.updated", "signature.updated", "resync"], () => state.reload());
  const [amendOpen, setAmendOpen] = React.useState(false);
  const [am, setAm] = React.useState({ description: "", delta: "", adj: "" });
  const [edit, setEdit] = React.useState<ObligationOut | "new" | null>(null);
  const [f, setF] = React.useState({ key: "", title: "", due_date: "", owner_label: "", status: "not_due", evidence_ref: "" });
  const [owner, setOwner] = React.useState<MemberLite | null>(null);
  const amend = useAction(async (key: string, cid: string) => api.post<{ id: string; code: string }>(`/contracts/${cid}/amendments`, { description: am.description.trim(), ...(am.delta.trim() ? { delta: am.delta.trim() } : {}), ...(am.adj ? { order_adjustment_id: am.adj } : {}) }, key));
  const saveObl = useAction(async (key: string, cid: string, o: ObligationOut | "new") =>
    o === "new"
      ? api.post<ObligationOut>(`/contracts/${cid}/obligations`, { ...(f.key ? { key: f.key } : {}), title: f.title, due_date: f.due_date || null, owner_label: f.owner_label, owner_member_id: owner?.id ?? null, status: f.status, evidence_ref: f.evidence_ref || null }, key)
      : api.patch<ObligationOut>(`/contracts/${cid}/obligations/${o.id}`, can("contract.draft") ? { expected_version: o.version, title: f.title, due_date: f.due_date || null, owner_label: f.owner_label, owner_member_id: owner?.id ?? null, status: f.status, evidence_ref: f.evidence_ref || null } : { expected_version: o.version, status: f.status, evidence_ref: f.evidence_ref || null }, key)
  );
  const openEdit = (o: ObligationOut | "new", preset?: { key: string; title: string; due_date: string | null; owner: string | null }) => {
    if (o === "new") setF({ key: preset?.key ?? "", title: preset?.title ?? "", due_date: preset?.due_date ?? "", owner_label: preset?.owner ?? "", status: "not_due", evidence_ref: "" });
    else setF({ key: o.key, title: o.title, due_date: o.due_date ?? "", owner_label: o.owner_label ?? "", status: o.status, evidence_ref: o.evidence_ref ?? "" });
    setOwner(o === "new" ? null : o.owner);
    saveObl.setError(null);
    setEdit(o);
  };

  return (
    <ApiState state={state}>
      {(d) => {
        const c = d.contract;
        const opsOnly = !can("contract.draft");
        return (
          <>
            <PageHeader
              code="M15"
              title="Phụ lục và nghĩa vụ"
              subtitle="Phạm vi · Phạm vi được cấp quyền"
              breadcrumb={[{ href: "/contracts", label: "Hợp đồng" }, { href: `/contracts/${c.id}`, label: c.code }, { href: `/contracts/${c.id}/obligations`, label: "Phụ lục và nghĩa vụ" }]}
              actions={<Button variant="primary" size="lg" className="w-full md:w-auto md:min-w-[280px]" icon={<FilePlus2 className="h-4 w-4" />} disabledReason={d.can.amend ? null : d.can.amend_reason} onClick={() => { setAm({ description: "", delta: "", adj: "" }); amend.setError(null); setAmendOpen(true); }}>Tạo phụ lục</Button>}
            />
            <ContractNav id={c.id} />
            <MetaBar meta={state.meta} onRefresh={state.reload} />
            <div className="mt-4 grid grid-cols-1 gap-5 lg:grid-cols-[1fr_440px]">
              <div className="min-w-0 space-y-5">
                <Panel title={`${c.kind === "amendment" ? "Phụ lục" : "Hợp đồng"} ${c.code}${c.kind === "contract" ? " và phụ lục" : ""}`} actions={d.can.manage_obligations && !opsOnly ? <Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => openEdit("new")}>Thêm nghĩa vụ</Button> : null}>
                  <ItemTable
                    head={["Hạng mục", "Nội dung", "Trạng thái"]}
                    caption="Phụ lục, mốc và nghĩa vụ"
                    rows={[
                      ...d.amendments.map((a) => ({
                        key: a.id,
                        a: <Link href={`/contracts/${a.id}`} className="text-primary hover:underline">{a.code}</Link>,
                        b: <span>{a.title.replace(/^Phụ lục:\s*/, "").replace(/ - HD-\d+$/, "")}{a.total ? <span className="block text-xs text-muted">Giá trị thay đổi <Money value={a.total} /></span> : null}{a.adjustment ? <span className="block text-xs text-muted">Điều chỉnh đơn {a.adjustment.code}: {ADJ_STATE[a.adjustment.status] ?? a.adjustment.status}</span> : <span className="block text-xs text-muted">Chưa liên kết điều chỉnh đơn: số tiền chưa đổi</span>}</span>,
                        c: <StatusBadge tone={a.legal_status === "signed" ? "success" : "pending"}>{a.legal_status === "signed" ? "Đã ký" : a.legal_status_label ?? a.legal_status}</StatusBadge>,
                        onClick: () => router.push(`/contracts/${a.id}`)
                      })),
                      ...d.obligations.map((o) => ({
                        key: o.id,
                        a: o.title,
                        b: <span>{o.due_date ? dmy(o.due_date) : "Chưa có hạn"} · {o.owner_label ?? "Chưa phân công"}{o.owner ? <span className="block text-xs text-muted">Chủ trì: {o.owner.display_name}</span> : null}{o.evidence_ref ? <span className="block text-xs text-muted">Bằng chứng: {o.evidence_ref}</span> : null}</span>,
                        c: <StatusBadge tone={o.display_tone}>{o.display_label}</StatusBadge>,
                        onClick: d.can.manage_obligations ? () => openEdit(o) : undefined
                      }))
                    ]}
                  />
                  {!d.amendments.length && !d.obligations.length ? <p className="mt-3 text-sm text-muted">Chưa có phụ lục hoặc nghĩa vụ được theo dõi.</p> : null}
                  {d.untracked_from_content.length ? (
                    <div className="mt-4 rounded-lg border border-border p-3 text-sm">
                      <p className="font-semibold text-navy">Mốc trong nội dung hợp đồng chưa theo dõi</p>
                      <ul className="mt-2 space-y-1">
                        {d.untracked_from_content.map((o) => (
                          <li key={o.key} className="flex flex-wrap items-center gap-2">
                            <span>{o.title} · {dmy(o.due_date)} · {o.owner ?? "chưa phân công"}</span>
                            {!opsOnly ? <Button size="sm" variant="link" onClick={() => openEdit("new", o)}>Theo dõi</Button> : null}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </Panel>
                {c.kind === "amendment" ? (
                  <Panel title="Điều chỉnh đơn liên kết">
                    <NoteBox tone="warning">Chữ ký phụ lục không tự suy ra đã cập nhật số tiền. Nghĩa vụ đơn chỉ đổi khi điều chỉnh đơn được duyệt và lịch thu mới có hiệu lực.</NoteBox>
                    <ul className="mt-3 space-y-1 text-sm">
                      {d.adjustments.length ? d.adjustments.map((a) => <li key={a.id}>{a.code} · <Money value={a.delta} /> · {ADJ_STATE[a.status] ?? a.status}</li>) : <li className="text-muted">Chưa liên kết điều chỉnh đơn</li>}
                    </ul>
                  </Panel>
                ) : null}
              </div>
              <Panel title="Tài liệu và bằng chứng">
                <ControlledDoc code={c.code} version={d.signed_version?.version} hash={d.signed_version?.content_hash} documentHash={d.signed_document?.sha256 ?? d.signed_version?.document_hash} locked={Boolean(d.signed_version)} doc={d.signed_document} />
                <div className="mt-4"><NoteBox>Mỗi nghĩa vụ có người phụ trách và ngày hạn. Phụ lục đã ký được lưu cùng hợp đồng gốc; file bản gốc đã ký giữ nguyên, không bị ghi đè.</NoteBox></div>
                {!d.signed_version ? <p className="mt-3 text-xs text-muted">Chưa có bản ký đủ: tài liệu đã khoá sẽ hiển thị sau khi hoàn tất ký.</p> : null}
              </Panel>
            </div>

            <Modal open={amendOpen} onClose={() => setAmendOpen(false)} title={`Tạo phụ lục cho ${c.code}`} size="md" footer={
              <div className="flex justify-end gap-2">
                <Button onClick={() => setAmendOpen(false)}>Huỷ</Button>
                <Button variant="primary" loading={amend.pending} disabledReason={am.description.trim().length < 5 ? "Mô tả phạm vi thay đổi (tối thiểu 5 ký tự)" : null} onClick={async () => { const r = await amend.run(c.id); if (r) { toast.push({ tone: "success", title: `Đã tạo ${r.data.code} (nháp)`, detail: "Phụ lục có phiên bản và luồng duyệt, ký riêng" }); setAmendOpen(false); router.push(`/contracts/${r.data.id}/editor`); } }}>Tạo phụ lục nháp</Button>
              </div>
            }>
              <div className="space-y-4">
                <Field label="Phạm vi thay đổi" htmlFor="am-desc" required><Textarea id="am-desc" rows={3} value={am.description} onChange={(e) => setAm({ ...am, description: e.target.value })} placeholder="Ví dụ: Giảm phạm vi 1 gói hỗ trợ triển khai" /></Field>
                <Field label="Liên kết điều chỉnh đơn (nếu có)" htmlFor="am-adj" hint="Số tiền của đơn chỉ đổi khi điều chỉnh được duyệt">
                  <Select id="am-adj" value={am.adj} onChange={(e) => setAm({ ...am, adj: e.target.value })}>
                    <option value="">Không liên kết</option>
                    {d.order_adjustments.filter((a) => !a.amendment_contract_id).map((a) => <option key={a.id} value={a.id}>{a.code} · {a.delta} · {ADJ_STATE[a.status] ?? a.status}</option>)}
                  </Select>
                </Field>
                <Field label="Giá trị thay đổi (đ, âm là giảm)" htmlFor="am-delta" hint={am.adj ? "Lấy theo điều chỉnh liên kết" : "Để trống nếu phụ lục không đổi giá trị"}>
                  <Input id="am-delta" inputMode="numeric" value={am.delta} disabled={Boolean(am.adj)} onChange={(e) => setAm({ ...am, delta: e.target.value.replace(/[^\d-]/g, "") })} />
                </Field>
                <NoteBox>Phụ lục là tài liệu riêng có phiên bản, duyệt và ký riêng, tham chiếu {c.code} bản đã ký. Bản gốc không bị sửa.</NoteBox>
                <ActionError error={amend.error} />
              </div>
            </Modal>

            <Drawer open={Boolean(edit)} onClose={() => setEdit(null)} title={edit === "new" ? "Thêm nghĩa vụ" : "Cập nhật nghĩa vụ"} footer={
              <div className="flex justify-end gap-2">
                <Button onClick={() => setEdit(null)}>Huỷ</Button>
                <Button variant="primary" loading={saveObl.pending} disabledReason={!f.title.trim() || !f.owner_label.trim() ? "Cần tên và đơn vị chủ trì" : f.status === "done" && !f.evidence_ref.trim() ? "Hoàn thành cần bằng chứng" : null} onClick={async () => { if (!edit) return; const r = await saveObl.run(c.id, edit); if (r) { toast.push({ tone: "success", title: "Đã lưu nghĩa vụ" }); setEdit(null); state.reload(); } }}>Lưu</Button>
              </div>
            }>
              <div className="space-y-4">
                {opsOnly ? <NoteBox>Vận hành cập nhật trạng thái và bằng chứng; hạn, chủ trì do người soạn hợp đồng quản lý.</NoteBox> : null}
                <Field label="Nghĩa vụ / mốc" htmlFor="ob-title" required><Input id="ob-title" value={f.title} disabled={opsOnly} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
                <Field label="Hạn" htmlFor="ob-due"><Input id="ob-due" type="date" value={f.due_date} disabled={opsOnly} onChange={(e) => setF({ ...f, due_date: e.target.value })} /></Field>
                <Field label="Đơn vị chủ trì" htmlFor="ob-owner" required><Input id="ob-owner" value={f.owner_label} disabled={opsOnly} onChange={(e) => setF({ ...f, owner_label: e.target.value })} placeholder="Vận hành, Khách hàng, Tài chính…" /></Field>
                {!opsOnly ? <Field label="Người phụ trách"><MemberPicker value={owner} onChange={setOwner} label="Người phụ trách" /></Field> : null}
                <Field label="Trạng thái" htmlFor="ob-status"><Select id="ob-status" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>{STATUSES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select></Field>
                <Field label="Bằng chứng" htmlFor="ob-ev" hint="Bắt buộc khi hoàn thành (biên bản, email xác nhận…)"><Input id="ob-ev" value={f.evidence_ref} onChange={(e) => setF({ ...f, evidence_ref: e.target.value })} /></Field>
                <ActionError error={saveObl.error} onReload={() => { setEdit(null); state.reload(); }} />
              </div>
            </Drawer>
          </>
        );
      }}
    </ApiState>
  );
}
