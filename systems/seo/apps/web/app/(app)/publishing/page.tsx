"use client";
/**
 * Danh sách changeset xuất bản (/publishing) · nhóm G3. Trạng thái changeset, lệnh và bước xác minh tách riêng:
 * CMS đã nhận chưa phải đã đăng. Tạo changeset mới từ nội dung đã qua duyệt cuối.
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { FilePlus2 } from "lucide-react";
import { Button, Card, DataTable, EmptyState, Field, Modal, Notice, Select, StateBadge, StatusBadge, type Column } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { OP_LABEL, ProblemNotice, RISK_LABEL, RISK_TONE } from "@/components/g3-shared";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { dateTime } from "@/lib/format";
import { useSession } from "@/lib/session";

interface Item { id: string; operation: string; title: string; risk: string; status: string; content_id: string | null; content_title: string | null; created_by_name: string; created_by_type: string; updated_at: string; scope_urls: string[]; restore_of: string | null; command_state: string | null; verification_state: string | null; remote_id: string | null; approvals: number }
interface Data { items: Item[]; counts: Record<string, number> }
interface Candidate { content_id: string; title: string; target_url: string; author: string | null; revision_no: number; operation: string; remote_id: string | null; changeset: Record<string, unknown> | null }

const STATUSES = ["draft", "preflight_failed", "awaiting_approval", "approved", "queued", "executing", "unknown", "reconciling", "succeeded", "manual_review", "failed", "cancelled", "invalidated"];

export default function PublishingListPage() {
  const router = useRouter();
  const { can } = useSession();
  const [f, setF] = useUrlState({ status: "" });
  const state = useApi<Data>(`/publishing${qs({ status: f.status })}`);
  const [open, setOpen] = React.useState(false);
  const cands = useApi<Candidate[]>(open ? "/publishing/candidates" : null);
  const create = useAction(async (key, c: Candidate) => {
    const r = c.changeset ? await api.post<{ id: string }>("/changesets", c.changeset, key) : await api.post<{ id: string }>("/publishing/from-content", { content_id: c.content_id }, key);
    router.push(`/publishing/${r.data.id}`);
    return r;
  });
  const columns: Column<Item>[] = [
    { key: "title", header: "Changeset", sticky: true, cell: (c) => <div className="min-w-[200px]"><Link href={`/publishing/${c.id}`} onClick={(e) => e.stopPropagation()} className="font-semibold text-primary hover:underline">{c.title}</Link><p className="text-xs text-muted">{OP_LABEL[c.operation] ?? c.operation}{c.restore_of ? " · khôi phục" : ""}</p></div> },
    { key: "risk", header: "Rủi ro", cell: (c) => <StatusBadge tone={RISK_TONE[c.risk]}>{RISK_LABEL[c.risk] ?? c.risk}</StatusBadge> },
    { key: "status", header: "Changeset", cell: (c) => <StateBadge state={c.status} /> },
    { key: "command", header: "Lệnh CMS", cell: (c) => (c.command_state ? <StateBadge state={c.command_state} /> : <span className="text-muted">Chưa gửi</span>) },
    { key: "verify", header: "Xác minh", cell: (c) => (c.verification_state === "published_verified" ? <StateBadge state="published_verified" /> : c.command_state === "succeeded" ? <StatusBadge tone="pending">CMS đã nhận, chờ xác minh</StatusBadge> : <span className="text-muted">Chưa</span>) },
    { key: "approvals", header: "Duyệt khớp hash", align: "right", hideable: true, cell: (c) => c.approvals },
    { key: "by", header: "Người tạo", hideable: true, cell: (c) => `${c.created_by_name}${c.created_by_type === "agent" ? " (agent)" : ""}` },
    { key: "updated", header: "Cập nhật", hideable: true, cell: (c) => dateTime(c.updated_at) }
  ];
  return (
    <div className="space-y-5">
      <PageHeader title="Xuất bản CMS" subtitle="Changeset qua preflight, duyệt theo hash, lệnh idempotent và bước xác minh. Timeout là chưa biết kết quả." actions={<Button variant="primary" icon={<FilePlus2 className="h-4 w-4" />} disabledReason={can("publish.request") ? null : "Cần quyền tạo yêu cầu xuất bản"} onClick={() => setOpen(true)}>Tạo changeset từ bài đã duyệt</Button>} />
      <MetaBar meta={state.meta} onRefresh={state.reload} />
      <Card>
        <Field label="Trạng thái changeset" htmlFor="pb-status" className="w-full sm:w-64">
          <Select id="pb-status" value={f.status} onChange={(e) => setF({ status: e.target.value || null })}>
            <option value="">Tất cả</option>
            {STATUSES.map((s) => <option key={s} value={s}>{s}{state.data?.counts[s] !== undefined ? ` (${state.data.counts[s]})` : ""}</option>)}
          </Select>
        </Field>
      </Card>
      <ApiState state={state}>
        {(d) => (
          <DataTable columns={columns} rows={d.items} rowKey={(c) => c.id} onRowClick={(c) => router.push(`/publishing/${c.id}`)} caption="Danh sách changeset" empty={<EmptyState title="Chưa có changeset" description="Tạo changeset từ bài đã qua duyệt cuối." />} footer={{ total: d.items.length, source: "Action gateway" }}
            mobileCard={(c) => <div className="space-y-1"><p className="font-semibold text-navy">{c.title}</p><div className="flex flex-wrap gap-1.5"><StateBadge state={c.status} />{c.command_state ? <StateBadge state={c.command_state} /> : null}</div></div>} />
        )}
      </ApiState>
      <Modal open={open} onClose={() => setOpen(false)} size="lg" title="Tạo changeset từ nội dung đã duyệt">
        <div className="space-y-3">
          <ProblemNotice error={create.error} />
          <Notice tone="info">Chỉ bài có bản hiện tại đã qua duyệt cuối. Payload (tiêu đề, slug, hash thân bài, tác giả) lấy từ revision đã duyệt; risk và hash do server tính.</Notice>
          <ApiState state={cands}>
            {(list) => list.length ? (
              <ul className="space-y-2">
                {list.map((c) => (
                  <li key={c.content_id} className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border p-3">
                    <span className="min-w-0"><span className="block font-semibold text-navy">{c.title}</span><span className="block break-all text-xs text-muted">{c.target_url} · revision {c.revision_no} · {c.author ?? "thiếu tác giả"}</span><span className="text-xs">{OP_LABEL[c.operation]}{c.remote_id ? ` (remote ${c.remote_id})` : ""}</span></span>
                    <Button variant="primary" size="sm" loading={create.pending} onClick={() => create.run(c)}>Tạo changeset</Button>
                  </li>
                ))}
              </ul>
            ) : <EmptyState title="Không có bài sẵn sàng" description="Bài cần qua duyệt cuối ở màn Kiểm duyệt và chưa có changeset mở." action={<Link href="/reviews" className="text-sm font-semibold text-primary">Mở Kiểm duyệt</Link>} />}
          </ApiState>
        </div>
      </Modal>
    </div>
  );
}
