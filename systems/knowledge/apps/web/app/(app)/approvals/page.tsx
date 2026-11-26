"use client";
/**
 * M12 Hàng chờ phê duyệt: chỉ việc trong quyền (người duyệt, người gửi, chủ sở hữu, uỷ quyền còn hạn); hash, hạn, người soạn, người duyệt.
 * "Mở bản cần duyệt" mở đúng bản theo hash (ảnh chụp bất biến), so với bản hiện hành, quyết định gửi kèm hash đang xem.
 * Chính sách/SOP cần người duyệt khác tác giả (máy chủ kiểm); quản trị kỹ thuật không tự có quyền duyệt.
 */
import * as React from "react";
import Link from "next/link";
import { ClipboardCheck } from "lucide-react";
import { Button, Card, Drawer, LoadingBlock, Notice, SegmentedControl, Select } from "@taki/design-system";
import { APPROVAL_STATE } from "@taki/contracts";
import { ApiState, PageHeader } from "@/components/page";
import { DemoDataBadge, EmptyHint, HashText, NoteBox, SearchBox, StateChip, TimeText } from "@/components/common";
import { ApprovalBody, DecisionPanel, ExtLink, type ApprovalDetailT, type ApprovalRowT } from "@/components/g2-common";
import { qs, useApi, useUrlState } from "@/lib/api";
import { dueHint } from "@/lib/format";
import { useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";

interface ListT {
  items: ApprovalRowT[];
  counts: { todo: number; mine: number; all: number; pending: number };
  view: "todo" | "mine" | "all";
  state: string;
}

export default function ApprovalsPage() {
  const { session, can } = useSession();
  const [url, setUrl] = useUrlState({ view: "", state: "", q: "", open: "", cursor: "" });
  const [q, setQ] = React.useState(url.q);
  React.useEffect(() => {
    const t = setTimeout(() => { if (q !== url.q) setUrl({ q: q || null, cursor: null }); }, 300);
    return () => clearTimeout(t);
  }, [q, url.q, setUrl]);
  const st = useApi<ListT>(`/approvals${qs({ view: url.view || null, state: url.state || null, q: url.q || null, cursor: url.cursor || null, limit: 25 })}`);
  useRealtime(["approval.updated", "version.updated", "resync"], () => st.reload());
  const now = session?.now ?? new Date().toISOString();
  const firstTodo = st.data?.items.find((i) => i.can_decide) ?? null;
  return (
    <div>
      <PageHeader
        code="M12"
        title="Hàng chờ phê duyệt"
        subtitle="Yêu cầu · Theo quyền được cấp"
        badges={<DemoDataBadge show={Boolean(session?.current?.tenant.is_demo)} />}
        actions={<Button variant="primary" className="w-full md:w-auto" onClick={() => firstTodo && setUrl({ open: firstTodo.id })} disabledReason={!can("approval.decide") ? "Vai trò của bạn không có quyền duyệt" : firstTodo ? null : "Không có yêu cầu nào đang chờ bạn quyết định"}>Mở bản cần duyệt</Button>}
      />
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <SegmentedControl
          label="Phạm vi"
          value={(url.view || st.data?.view || "todo") as "todo" | "mine" | "all"}
          onChange={(v) => setUrl({ view: v, cursor: null, state: null })}
          options={[
            { key: "todo", label: `Cần tôi duyệt${st.data ? ` (${st.data.counts.todo})` : ""}` },
            { key: "mine", label: `Tôi gửi${st.data ? ` (${st.data.counts.mine})` : ""}` },
            { key: "all", label: `Tất cả phạm vi${st.data ? ` (${st.data.counts.all})` : ""}` }
          ]}
        />
        <label className="flex flex-col text-sm font-semibold text-navy">
          Theo trạng thái
          <Select aria-label="Lọc theo trạng thái" className="mt-1 w-56" value={url.state || st.data?.state || ""} onChange={(e) => setUrl({ state: e.target.value, cursor: null })}>
            <option value="pending">Chờ duyệt</option>
            <option value="stale">Hết hiệu lực (nội dung đã đổi)</option>
            <option value="decided">Đã quyết định</option>
            <option value="all">Tất cả trạng thái</option>
          </Select>
        </label>
        <SearchBox className="w-full md:w-72" value={q} onChange={setQ} placeholder="Tìm theo mã, tên tài liệu…" label="Tìm yêu cầu duyệt" />
      </div>
      <Card title="Nội dung và tình trạng hiện tại">
        <ApiState state={st} skeletonRows={4}>
          {(data) =>
            data.items.length ? (
              <>
                <div className="hidden overflow-x-auto md:block">
                  <table className="w-full min-w-[760px] text-left text-sm">
                    <caption className="sr-only">Yêu cầu phê duyệt trong quyền của bạn</caption>
                    <thead>
                      <tr className="bg-table-head text-muted">
                        <th scope="col" className="px-4 py-3 font-semibold">Nội dung</th>
                        <th scope="col" className="px-4 py-3 font-semibold">Người soạn</th>
                        <th scope="col" className="px-4 py-3 font-semibold">Người duyệt</th>
                        <th scope="col" className="px-4 py-3 font-semibold">Hash</th>
                        <th scope="col" className="px-4 py-3 font-semibold">Hạn</th>
                        <th scope="col" className="px-4 py-3 font-semibold">Trạng thái</th>
                        <th scope="col" className="px-4 py-3"><span className="sr-only">Thao tác</span></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {data.items.map((a) => {
                        const due = dueHint(a.due_at, now);
                        return (
                          <tr key={a.id} className={url.open === a.id ? "bg-primary-soft/40" : undefined}>
                            <td className="px-4 py-4 align-top"><p className="font-semibold text-navy">{a.title}</p><p className="text-xs text-muted">{a.code} · {a.object_label}</p></td>
                            <td className="px-4 py-4 align-top">{a.author?.display_name ?? "Chưa xác định"}</td>
                            <td className="px-4 py-4 align-top">{a.reviewers.map((r) => r.title ?? r.display_name).join(", ")}</td>
                            <td className="px-4 py-4 align-top"><HashText hash={a.content_hash} label="" /></td>
                            <td className="px-4 py-4 align-top">{a.due_at ? <><TimeText iso={a.due_at} />{due ? <span className={`block text-xs ${due.tone === "danger" ? "text-danger" : due.tone === "warning" ? "text-warning" : "text-muted"}`}>{due.text}</span> : null}</> : <span className="text-muted">Chưa đặt hạn</span>}</td>
                            <td className="px-4 py-4 align-top"><StateChip map={APPROVAL_STATE} value={a.stale && a.state === "pending" ? "stale" : a.state} /></td>
                            <td className="px-4 py-4 text-right align-top"><Button size="sm" variant={a.can_decide ? "primary" : "secondary"} onClick={() => setUrl({ open: a.id })}>{a.can_decide ? "Mở bản cần duyệt" : "Xem"}</Button></td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <ul className="space-y-3 md:hidden">
                  {data.items.map((a) => (
                    <li key={a.id}>
                      <button type="button" onClick={() => setUrl({ open: a.id })} className="w-full rounded-lg border border-border p-4 text-left">
                        <p className="font-semibold text-navy">{a.title}</p>
                        <p className="mt-1 text-sm text-muted">{a.code} · {a.author?.display_name ?? "Chưa xác định"} → {a.reviewers.map((r) => r.display_name).join(", ")}</p>
                        <div className="mt-2 flex flex-wrap items-center gap-2"><StateChip map={APPROVAL_STATE} value={a.stale && a.state === "pending" ? "stale" : a.state} /><HashText hash={a.content_hash} label="" /></div>
                      </button>
                    </li>
                  ))}
                </ul>
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm text-muted">
                  <span>{st.page?.total ?? data.items.length} yêu cầu trong quyền của bạn</span>
                  <span className="flex gap-2">
                    <Button size="sm" onClick={() => setUrl({ cursor: null })} disabledReason={url.cursor ? null : "Đang ở trang đầu"}>Trang đầu</Button>
                    <Button size="sm" onClick={() => st.page?.next_cursor && setUrl({ cursor: st.page.next_cursor })} disabledReason={st.page?.next_cursor ? null : "Không còn trang sau"}>Trang sau</Button>
                  </span>
                </div>
              </>
            ) : (
              <EmptyHint icon={<ClipboardCheck className="h-5 w-5" />} title="Không có yêu cầu trong bộ lọc này" description="Chỉ hiện yêu cầu bạn gửi, được giao duyệt hoặc thuộc tài liệu bạn sở hữu." />
            )
          }
        </ApiState>
        <div className="mt-5"><NoteBox>Đọc đúng phiên bản, kiểm tra thay đổi và nguồn trước khi quyết định. Bản đã sửa cần được xem lại.</NoteBox></div>
      </Card>
      <Drawer open={Boolean(url.open)} onClose={() => setUrl({ open: null })} title="Bản cần duyệt" width={720}>
        {url.open ? <ApprovalDrawer id={url.open} onChanged={() => st.reload()} onOpen={(nid) => setUrl({ open: nid })} /> : null}
      </Drawer>
    </div>
  );
}

function ApprovalDrawer({ id, onChanged, onOpen }: { id: string; onChanged: () => void; onOpen: (id: string) => void }) {
  const st = useApi<ApprovalDetailT>(`/approvals/${encodeURIComponent(id)}`);
  useRealtime(["approval.updated", "version.updated"], () => st.reload());
  if (st.error) return <Notice tone="danger" title={st.error.status === 404 ? "Không tìm thấy yêu cầu trong phạm vi của bạn" : st.error.message}>{st.error.requestId ? `Mã yêu cầu ${st.error.requestId}` : null}</Notice>;
  if (st.loading || !st.data) return <LoadingBlock rows={6} />;
  const d = st.data;
  const a = d.approval;
  return (
    <div className="space-y-5">
      <div>
        <p className="text-lg font-bold text-navy">{a.title}</p>
        <p className="text-sm text-muted">{a.code} · Người soạn {a.author?.display_name ?? "chưa xác định"} · Người duyệt {a.reviewers.map((r) => r.display_name).join(", ")}</p>
        {a.summary ? <p className="mt-1 text-sm text-text">{a.summary}</p> : null}
      </div>
      {st.meta?.warnings?.map((w) => <Notice key={w} tone="warning">{w}</Notice>)}
      {d.newer ? <Button size="sm" onClick={() => onOpen(d.newer!.id)}>Mở yêu cầu mới {d.newer.code}</Button> : null}
      <ApprovalBody d={d} />
      {a.document && a.version ? (
        <div className="flex flex-wrap gap-4 text-sm">
          <ExtLink href={`/documents/${a.document.id}/compare?${new URLSearchParams({ ...(d.base ? { a: d.base.id } : {}), b: a.version.id, b_hash: a.content_hash }).toString()}`}>So sánh đầy đủ</ExtLink>
          <ExtLink href={`/documents/${a.document.id}`}>Mở tài liệu</ExtLink>
          <ExtLink href={`/m/approve/${a.id}`}>Mở trên di động</ExtLink>
        </div>
      ) : a.link ? <Link href={a.link} className="text-sm font-semibold text-primary hover:underline">Mở đối tượng cần duyệt</Link> : null}
      <section className="rounded-lg border border-border p-4">
        <h3 className="mb-3 text-sm font-bold text-navy">Quyết định</h3>
        <DecisionPanel detail={d} onDecided={() => { st.reload(); onChanged(); }} onReload={() => { st.reload(); onChanged(); }} />
      </section>
    </div>
  );
}
