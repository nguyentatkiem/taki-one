"use client";
/**
 * Danh sách Brief nội dung (/briefs) · nhóm G3. Lọc theo trạng thái (lưu URL), độ sẵn sàng (giá trị riêng,
 * nguồn), tạo brief mới. Brief chưa duyệt không được chuyển thành nội dung hay lịch xuất bản.
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { FilePlus2 } from "lucide-react";
import { Button, Card, DataTable, EmptyState, Field, Input, Modal, Select, StatusBadge, type Column } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { BRIEF_STATUS_LABEL, BRIEF_STATUS_TONE, INTENT_LABEL, ProblemNotice } from "@/components/g3-shared";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { dateTime } from "@/lib/format";
import { useSession } from "@/lib/session";

interface BriefItem { id: string; site_id: string; title: string; intent: string; status: string; revision: number; owner_name: string | null; expert_name: string | null; approved_by_name: string | null; approved_at: string | null; updated_at: string; content_count: number; evidence_count: number; ready: boolean; missing: string[]; target_url: string | null }
interface BriefList { items: BriefItem[]; counts: Record<string, number> }

export default function BriefsPage() {
  const router = useRouter();
  const { session, can } = useSession();
  const [f, setF] = useUrlState({ status: "", q: "", topic_id: "" });
  const [search, setSearch] = React.useState(f.q);
  const state = useApi<BriefList>(`/briefs${qs({ status: f.status, q: f.q })}`);
  const [open, setOpen] = React.useState(false);
  const sites = session?.current?.sites ?? [];
  const [form, setForm] = React.useState<{ title: string; intent: string; site_id: string; cluster_id: string | null; target_url: string | null; audience: string | null; topic: string | null }>({ title: "", intent: "informational", site_id: "", cluster_id: null, target_url: null, audience: null, topic: null });
  // S10 mở /briefs?topic_id=...: điền sẵn form tạo brief từ chủ đề (vẫn cần người dùng xác nhận)
  const prefill = useApi<{ topic_id: string; title: string; intent: string | null; site_id: string; cluster_id: string | null; target_url: string | null; audience: string | null }>(f.topic_id && can("brief.manage") ? `/briefs/prefill${qs({ topic_id: f.topic_id })}` : null);
  React.useEffect(() => {
    const t = prefill.data;
    if (!t) return;
    setForm({ title: t.title, intent: t.intent ?? "informational", site_id: t.site_id, cluster_id: t.cluster_id, target_url: t.target_url, audience: t.audience, topic: t.title });
    setOpen(true);
  }, [prefill.data]);
  const create = useAction(async (key) => api.post<{ id: string }>("/briefs", { title: form.title.trim(), intent: form.intent, site_id: form.site_id || sites[0]?.id, ...(form.cluster_id ? { cluster_id: form.cluster_id } : {}), ...(form.target_url && /^https?:\/\//.test(form.target_url) ? { target_url: form.target_url } : {}), ...(form.audience ? { audience: form.audience } : {}) }, key));
  const columns: Column<BriefItem>[] = [
    { key: "title", header: "Brief", sticky: true, cell: (b) => <Link href={`/briefs/${b.id}`} className="font-semibold text-primary hover:underline">{b.title}</Link> },
    { key: "status", header: "Trạng thái", cell: (b) => <StatusBadge tone={BRIEF_STATUS_TONE[b.status] ?? "neutral"}>{BRIEF_STATUS_LABEL[b.status] ?? b.status}</StatusBadge> },
    { key: "intent", header: "Ý định", cell: (b) => INTENT_LABEL[b.intent] ?? b.intent },
    { key: "ready", header: "Sẵn sàng duyệt", cell: (b) => (b.ready ? <StatusBadge tone="success">Đủ mục bắt buộc</StatusBadge> : <span className="text-xs text-warning">Thiếu: {b.missing.join(", ")}</span>) },
    { key: "evidence", header: "Nguồn", align: "right", cell: (b) => b.evidence_count },
    { key: "owner", header: "Người chịu trách nhiệm", hideable: true, cell: (b) => b.owner_name ?? "N/A" },
    { key: "expert", header: "Chuyên gia", hideable: true, cell: (b) => b.expert_name ?? <span className="text-muted">Chưa chọn</span> },
    { key: "rev", header: "Revision", align: "right", hideable: true, cell: (b) => `r${b.revision}` },
    { key: "content", header: "Nội dung", align: "right", hideable: true, cell: (b) => b.content_count },
    { key: "updated", header: "Cập nhật", hideable: true, cell: (b) => dateTime(b.updated_at) }
  ];
  return (
    <div className="space-y-5">
      <PageHeader
        title="Brief nội dung"
        subtitle="Brief theo ý định, câu hỏi người đọc, giá trị riêng và nguồn. Chỉ brief đã duyệt mới được viết thành bài."
        actions={<Button variant="primary" icon={<FilePlus2 className="h-4 w-4" />} disabledReason={can("brief.manage") ? null : "Cần quyền quản lý brief"} onClick={() => { setForm({ title: "", intent: "informational", site_id: sites[0]?.id ?? "", cluster_id: null, target_url: null, audience: null, topic: null }); setOpen(true); }}>Tạo brief</Button>}
      />
      <MetaBar meta={state.meta} onRefresh={state.reload} />
      <Card>
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Trạng thái" htmlFor="bf-status" className="w-full sm:w-48">
            <Select id="bf-status" value={f.status} onChange={(e) => setF({ status: e.target.value || null })}>
              <option value="">Tất cả</option>
              {Object.entries(BRIEF_STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}{state.data?.counts[k] !== undefined ? ` (${state.data.counts[k]})` : ""}</option>)}
            </Select>
          </Field>
          <form className="flex w-full items-end gap-2 sm:w-auto" onSubmit={(e) => { e.preventDefault(); setF({ q: search.trim() || null }); }}>
            <Field label="Tìm theo tiêu đề" htmlFor="bf-q" className="flex-1 sm:w-72">
              <Input id="bf-q" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Ví dụ: AI Agent" />
            </Field>
            <Button type="submit">Lọc</Button>
          </form>
        </div>
      </Card>
      <ApiState state={state}>
        {(d) => (
          <DataTable
            columns={columns}
            rows={d.items}
            rowKey={(b) => b.id}
            caption="Danh sách brief"
            onRowClick={(b) => router.push(`/briefs/${b.id}`)}
            empty={<EmptyState title="Chưa có brief trong bộ lọc" description="Tạo brief từ cơ hội SEO hoặc từ màn làm mới nội dung." />}
            footer={{ total: d.items.length, source: "Brief và revision bất biến" }}
            mobileCard={(b) => (
              <div className="space-y-1">
                <p className="font-semibold text-navy">{b.title}</p>
                <div className="flex flex-wrap gap-2 text-xs"><StatusBadge tone={BRIEF_STATUS_TONE[b.status] ?? "neutral"}>{BRIEF_STATUS_LABEL[b.status] ?? b.status}</StatusBadge><span className="text-muted">{INTENT_LABEL[b.intent]}</span></div>
                {!b.ready ? <p className="text-xs text-warning">Thiếu: {b.missing.join(", ")}</p> : null}
              </div>
            )}
          />
        )}
      </ApiState>
      <Modal
        open={open}
        onClose={() => { setOpen(false); if (f.topic_id) setF({ topic_id: null }); }}
        title="Tạo brief mới"
        footer={<>
          <Button onClick={() => setOpen(false)}>Huỷ</Button>
          <Button variant="primary" loading={create.pending} disabledReason={form.title.trim().length < 3 ? "Nhập tiêu đề ít nhất 3 ký tự" : null} onClick={async () => { const r = await create.run(); if (r) router.push(`/briefs/${r.data.id}`); }}>Tạo và mở brief</Button>
        </>}
      >
        <div className="space-y-4">
          <ProblemNotice error={create.error ?? prefill.error} />
          {form.topic ? <p className="rounded-md bg-primary-soft px-3 py-2 text-sm text-navy">Tạo từ chủ đề "{form.topic}"{form.target_url ? `, URL đích ${form.target_url}` : ""}. Kiểm tra lại trước khi tạo.</p> : null}
          <Field label="Tiêu đề làm việc" required htmlFor="nb-title" hint="Sau khi tạo, bổ sung người đọc, câu hỏi, outline có lý do, giá trị riêng và nguồn.">
            <Input id="nb-title" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
          </Field>
          <Field label="Ý định tìm kiếm" required htmlFor="nb-intent">
            <Select id="nb-intent" value={form.intent} onChange={(e) => setForm({ ...form, intent: e.target.value })}>
              {Object.entries(INTENT_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </Select>
          </Field>
          {sites.length > 1 ? (
            <Field label="Website" htmlFor="nb-site">
              <Select id="nb-site" value={form.site_id} onChange={(e) => setForm({ ...form, site_id: e.target.value })}>
                {sites.map((s) => <option key={s.id} value={s.id}>{s.domain}</option>)}
              </Select>
            </Field>
          ) : null}
        </div>
      </Modal>
    </div>
  );
}
