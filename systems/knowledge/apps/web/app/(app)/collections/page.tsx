"use client";
/**
 * M04 Không gian và bộ sưu tập: bộ sưu tập chỉ TỔ CHỨC nội dung. Số tài liệu mỗi bộ chỉ tính tài liệu người xem đọc được.
 * Thêm tài liệu vào bộ không mở rộng quyền: máy chủ trả "quyền thực tế" và cảnh báo khi tài liệu hẹp hơn đối tượng của bộ (AC05).
 */
import * as React from "react";
import Link from "next/link";
import { FolderPlus, Layers, Plus, ShieldAlert, Trash2 } from "lucide-react";
import { Button, Card, DataTable, Drawer, EmptyState, Field, Input, Modal, Notice, Select, StatusBadge, Textarea, useToast, type Column } from "@taki/design-system";
import { CONTENT_STATE } from "@taki/contracts";
import { ApiState, PageHeader } from "@/components/page";
import { ClassificationBadge, NoteBox, PersonLabel, SearchBox, type MemberLite } from "@/components/common";
import { FilterChip, KhoTabs } from "@/components/g1-shared";
import { api, useAction, useApi, useUrlState } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";

interface CollectionRow { id: string; code: string; name: string; description: string | null; audience_label: string | null; labels: string[]; version: number; visible_count: number; current_count: number; types: { type: string; label: string; count: number }[]; restricted_visible: number }
interface SpaceRow { id: string; code: string; name: string; description: string | null; default_classification: string; owner: MemberLite | null; inherited_permissions: { subject: string; subject_type: string; action: string; effect: string }[] | null; inherited_permissions_reason: string | null; collections: CollectionRow[] }
interface CollectionsData { spaces: SpaceRow[]; can_manage: boolean }
interface CollectionDetail { id: string; code: string; name: string; description: string | null; audience_label: string | null; version: number; space: { id: string; code: string; name: string }; can_manage: boolean; items: { document_id: string; code: string; title: string; type_label: string; classification: string; owner: MemberLite | null; current_version: { id: string; label: string; content_state: string } | null; access_note: string | null }[] }
interface AddResult { added: boolean; acl_changed: boolean; collection_version: number; access: { classification: string; readers_count: number; collection_audience_count: number; audience_without_access: number; narrower_than_collection: boolean; warning: string | null } }

const ACTION_LABEL: Record<string, string> = { read: "Đọc", edit: "Biên soạn", submit: "Gửi duyệt", review: "Duyệt", publish: "Phát hành", revoke: "Thu hồi", export: "Xuất", manage: "Quản lý" };

function summaryOf(c: CollectionRow): string {
  if (!c.visible_count) return "Chưa có tài liệu bạn được xem";
  if (c.types.length === 1) return `${c.visible_count} ${c.types[0].label.toLowerCase()}${c.current_count ? ` · ${c.current_count} hiện hành` : ""}`;
  return `${c.visible_count} tài liệu${c.current_count ? ` · ${c.current_count} hiện hành` : ""}`;
}

function CreateCollectionModal({ open, onClose, spaces, onCreated }: { open: boolean; onClose: () => void; spaces: SpaceRow[]; onCreated: () => void }) {
  const toast = useToast();
  const [space, setSpace] = React.useState("");
  const [name, setName] = React.useState("");
  const [desc, setDesc] = React.useState("");
  const [audience, setAudience] = React.useState("");
  React.useEffect(() => { if (open) { setSpace(spaces[0]?.id ?? ""); setName(""); setDesc(""); setAudience(""); } }, [open, spaces]);
  const act = useAction(async (key: string) => api.post<{ id: string; code: string }>("/collections", { space_id: space, name: name.trim(), ...(desc.trim() ? { description: desc.trim() } : {}), ...(audience.trim() ? { audience_label: audience.trim() } : {}) }, key));
  return (
    <Modal open={open} onClose={onClose} title="Tạo bộ sưu tập" size="md" footer={
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>Huỷ</Button>
        <Button variant="primary" loading={act.pending} disabledReason={name.trim().length < 3 ? "Tên tối thiểu 3 ký tự" : !space ? "Chọn không gian" : null} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: `Đã tạo bộ ${r.data.code}`, detail: "Bộ sưu tập không cấp quyền xem" }); onCreated(); onClose(); } }}>Tạo bộ sưu tập</Button>
      </div>
    }>
      <div className="space-y-4">
        <Notice tone="info">Bộ sưu tập chỉ tổ chức nội dung. Người xem bộ chỉ thấy tài liệu họ đã có quyền đọc.</Notice>
        <Field label="Không gian" htmlFor="col-space" required>
          <Select id="col-space" value={space} onChange={(e) => setSpace(e.target.value)}>{spaces.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select>
        </Field>
        <Field label="Tên bộ sưu tập" htmlFor="col-name" required error={act.error?.fieldErrors?.name}>
          <Input id="col-name" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Đối tượng dự kiến" htmlFor="col-aud" hint="Chỉ là nhãn mô tả, không cấp quyền">
          <Input id="col-aud" value={audience} onChange={(e) => setAudience(e.target.value)} placeholder="Ví dụ: Đội Sales" />
        </Field>
        <Field label="Mô tả" htmlFor="col-desc">
          <Textarea id="col-desc" rows={3} value={desc} onChange={(e) => setDesc(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

function CollectionDrawer({ id, onClose, onChanged }: { id: string | null; onClose: () => void; onChanged: () => void }) {
  const toast = useToast();
  const state = useApi<CollectionDetail>(id ? `/collections/${id}` : null);
  const [q, setQ] = React.useState("");
  const [suggest, setSuggest] = React.useState<{ id: string; code: string; title: string; classification: string }[]>([]);
  const [result, setResult] = React.useState<AddResult | null>(null);
  React.useEffect(() => { setResult(null); setQ(""); }, [id]);
  React.useEffect(() => {
    if (!id || !state.data?.can_manage) return;
    const t = setTimeout(() => { api.get<typeof suggest>(`/library/suggest?q=${encodeURIComponent(q)}`).then((r) => setSuggest(r.data)).catch(() => setSuggest([])); }, 200);
    return () => clearTimeout(t);
  }, [q, id, state.data?.can_manage]);
  const add = useAction(async (key: string, docId: string) => api.post<AddResult>(`/collections/${id}/items`, { document_id: docId, expected_version: state.data!.version }, key));
  const remove = useAction(async (key: string, docId: string) => api.post(`/collections/${id}/items/remove`, { document_id: docId, expected_version: state.data!.version }, key));
  const inSet = new Set(state.data?.items.map((i) => i.document_id) ?? []);
  return (
    <Drawer open={Boolean(id)} onClose={onClose} title={state.data ? `${state.data.name} · ${state.data.space.name}` : "Bộ sưu tập"} width={560}>
      <ApiState state={state}>
        {(d) => (
          <div className="space-y-5">
            {d.description ? <p className="text-sm text-text">{d.description}</p> : null}
            <div className="flex flex-wrap gap-2 text-sm">
              <StatusBadge tone="neutral">Mã {d.code}</StatusBadge>
              <StatusBadge tone="info">Đối tượng: {d.audience_label ?? "Chưa ghi"}</StatusBadge>
            </div>
            {result ? (
              <Notice tone={result.access.narrower_than_collection ? "warning" : "success"} title={result.added ? "Đã thêm vào bộ, quyền tài liệu giữ nguyên" : "Tài liệu đã có trong bộ"}>
                {result.access.warning ?? `Mọi người xem được bộ này đều đã có quyền đọc tài liệu (${result.access.readers_count} người).`}
              </Notice>
            ) : null}
            <section>
              <h3 className="mb-2 font-bold text-navy">Tài liệu bạn được xem trong bộ ({d.items.length})</h3>
              {d.items.length ? (
                <ul className="divide-y divide-border rounded-lg border border-border">
                  {d.items.map((i) => (
                    <li key={i.document_id} className="flex items-start justify-between gap-3 px-3 py-3">
                      <div className="min-w-0">
                        <Link href={`/documents/${i.document_id}`} className="font-semibold text-navy hover:text-primary">{i.code} · {i.title}</Link>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted">
                          <span>{i.type_label}</span>
                          <ClassificationBadge value={i.classification} />
                          {i.current_version ? <span>{i.current_version.label} · {CONTENT_STATE[i.current_version.content_state]?.label ?? i.current_version.content_state}</span> : <span>Chưa có bản hiện hành</span>}
                        </div>
                        {i.access_note ? <p className="mt-1 flex items-start gap-1 text-xs text-warning"><ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />{i.access_note}</p> : null}
                      </div>
                      {d.can_manage ? <Button size="sm" variant="ghost" aria-label={`Bỏ ${i.code} khỏi bộ`} icon={<Trash2 className="h-4 w-4" />} loading={remove.pending} onClick={async () => { const r = await remove.run(i.document_id); if (r) { toast.push({ tone: "success", title: `Đã bỏ ${i.code} khỏi bộ`, detail: "Tài liệu và quyền giữ nguyên" }); state.reload(); onChanged(); } }}>Bỏ khỏi bộ</Button> : null}
                    </li>
                  ))}
                </ul>
              ) : <EmptyState title="Chưa có tài liệu bạn được xem" description="Bộ có thể chứa tài liệu ngoài quyền của bạn; hệ thống không hiển thị hay đếm các tài liệu đó." />}
            </section>
            {d.can_manage ? (
              <section className="space-y-2">
                <h3 className="font-bold text-navy">Thêm tài liệu vào bộ</h3>
                <SearchBox value={q} onChange={setQ} placeholder="Tìm tài liệu bạn được xem" label="Tìm tài liệu để thêm" />
                <ul className="max-h-64 divide-y divide-border overflow-y-auto rounded-lg border border-border">
                  {suggest.filter((s) => !inSet.has(s.id)).map((s) => (
                    <li key={s.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                      <span className="min-w-0"><span className="font-semibold text-navy">{s.code}</span> · {s.title} {s.classification !== "internal" ? <ClassificationBadge value={s.classification} /> : null}</span>
                      <Button size="sm" icon={<Plus className="h-4 w-4" />} loading={add.pending} onClick={async () => { const r = await add.run(s.id); if (r) { setResult(r.data); state.reload(); onChanged(); } }}>Thêm</Button>
                    </li>
                  ))}
                  {!suggest.filter((s) => !inSet.has(s.id)).length ? <li className="px-3 py-3 text-sm text-muted">Không có tài liệu phù hợp</li> : null}
                </ul>
                <p className="text-xs text-muted">Thêm vào bộ không đổi quyền: hệ thống báo số người thực sự đọc được tài liệu.</p>
              </section>
            ) : null}
          </div>
        )}
      </ApiState>
    </Drawer>
  );
}

export default function CollectionsPage() {
  const [f, setF] = useUrlState({ space: "", q: "", open: "" });
  const state = useApi<CollectionsData>("/collections");
  useRealtime(["document.updated"], () => state.reload());
  const [creating, setCreating] = React.useState(false);
  const rows = (state.data?.spaces ?? []).filter((s) => !f.space || s.id === f.space).flatMap((s) => s.collections.map((c) => ({ ...c, space: s }))).filter((c) => !f.q || `${c.name} ${c.description ?? ""}`.toLowerCase().includes(f.q.toLowerCase()));
  type Row = (typeof rows)[number];
  const columns: Column<Row>[] = [
    { key: "name", header: "Nội dung", cell: (r) => <div className="min-w-[200px]"><p className="font-bold text-navy">{r.name}</p><p className="text-xs text-muted">{r.space.name}{r.description ? ` · ${r.description}` : ""}</p></div> },
    { key: "count", header: "Phiên bản / phạm vi", cell: (r) => <span className="text-sm">{summaryOf(r)}{r.restricted_visible ? <span className="ml-1 text-xs text-warning">({r.restricted_visible} mức Hạn chế)</span> : null}</span> },
    { key: "audience", header: "Trạng thái", cell: (r) => <span className="text-sm text-navy">{r.audience_label ?? "Chưa ghi đối tượng"}</span> }
  ];
  return (
    <>
      <PageHeader code="M04" title="Không gian và bộ sưu tập" subtitle="Không gian · Theo quyền được cấp" actions={
        <Button variant="primary" size="lg" className="w-full md:w-auto" icon={<FolderPlus className="h-4 w-4" />} disabledReason={!state.data ? "Đang tải" : state.data.can_manage ? null : "Chỉ quản trị tri thức được tạo bộ sưu tập"} onClick={() => setCreating(true)}>Tạo bộ sưu tập</Button>
      } />
      <KhoTabs />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <FilterChip label="Không gian" allLabel="Tất cả phạm vi" value={f.space} onChange={(v) => setF({ space: v })} options={(state.data?.spaces ?? []).map((s) => ({ value: s.id, label: s.name, count: s.collections.length }))} />
        <SearchBox className="w-full md:ml-auto md:w-72" value={f.q} onChange={(v) => setF({ q: v })} placeholder="Tìm bộ sưu tập" label="Tìm bộ sưu tập" />
      </div>
      <ApiState state={state}>
        {(d) => (
          <div className="space-y-5">
            <Card title="Nội dung và tình trạng hiện tại" subtitle="Số tài liệu chỉ tính tài liệu bạn được phép xem">
              <DataTable columns={columns} rows={rows} rowKey={(r) => r.id} onRowClick={(r) => setF({ open: r.id })} caption="Bộ sưu tập theo không gian"
                empty={<EmptyState icon={<Layers className="h-6 w-6" />} title="Chưa có bộ sưu tập trong phạm vi lọc" />}
                mobileCard={(r) => <div><p className="text-base font-bold text-navy">{r.name}</p><p className="text-sm text-muted">{r.space.name} · {summaryOf(r)}</p><p className="text-sm text-navy">{r.audience_label ?? ""}</p></div>} />
              <div className="mt-5"><NoteBox>Một tài liệu có thể nằm trong nhiều bộ sưu tập. Quyền đọc vẫn theo phạm vi được cấp cho từng tài liệu.</NoteBox></div>
            </Card>
            <Card title="Không gian và quyền kế thừa" subtitle="Quyền cấp ở không gian áp cho tài liệu trong không gian; mức Hạn chế/Mật cần grant trực tiếp trên tài liệu">
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                {d.spaces.filter((s) => !f.space || s.id === f.space).map((s) => (
                  <div key={s.id} className="rounded-lg border border-border p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="font-bold text-navy">{s.name} <span className="font-normal text-muted">· {s.code}</span></p>
                      <ClassificationBadge value={s.default_classification} />
                    </div>
                    {s.description ? <p className="mt-1 text-sm text-muted">{s.description}</p> : null}
                    <div className="mt-2">{s.owner ? <PersonLabel member={s.owner} sub="Chủ không gian" size={28} /> : <span className="text-sm text-warning">Chưa có chủ không gian</span>}</div>
                    {s.inherited_permissions ? (
                      <ul className="mt-3 flex flex-wrap gap-1.5">
                        {s.inherited_permissions.map((g, i) => <li key={i}><StatusBadge tone={g.effect === "deny" ? "danger" : "neutral"}>{g.effect === "deny" ? "Chặn" : ACTION_LABEL[g.action] ?? g.action}: {g.subject}</StatusBadge></li>)}
                        {!s.inherited_permissions.length ? <li className="text-sm text-muted">Chưa có quyền cấp ở không gian</li> : null}
                      </ul>
                    ) : <p className="mt-3 text-sm text-muted">{s.inherited_permissions_reason}</p>}
                  </div>
                ))}
              </div>
            </Card>
          </div>
        )}
      </ApiState>
      {state.data ? <CreateCollectionModal open={creating} onClose={() => setCreating(false)} spaces={state.data.spaces} onCreated={() => state.reload()} /> : null}
      <CollectionDrawer id={f.open || null} onClose={() => setF({ open: null })} onChanged={() => state.reload()} />
    </>
  );
}
