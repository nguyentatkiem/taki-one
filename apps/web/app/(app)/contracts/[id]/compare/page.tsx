"use client";
/**
 * M11 So sánh phiên bản hợp đồng: điều khoản thêm/sửa/xoá, giá trị, ngày, người ký, người chỉnh; phê duyệt gắn hash nội dung.
 * Thay nội dung sau duyệt vô hiệu hoá duyệt cũ; giữ cả hai bản. "Gửi lại phê duyệt" cho phiên bản hiện hành (nháp).
 */
import * as React from "react";
import Link from "next/link";
import { Send } from "lucide-react";
import { Button, Checkbox, Field, Select, StatusBadge, cn, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { HashText, NoteBox, PersonLabel, TimeText, type MemberLite } from "@/components/common";
import { ActionError, ContractNav, Panel, fmtValue, useContractId, type VersionOut } from "@/components/g2-shared";
import { api, useAction, useApi, useUrlState } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";

interface Side extends VersionOut { approvals: { id: string; code: string; state: string; content_hash: string; hash_matches: boolean; decided_by: MemberLite | null; decided_at: string | null; requested_by: MemberLite | null; created_at: string | null; version: number }[] }
interface CompareOut {
  contract: { id: string; code: string; title: string; kind: string; legal_status: string; legal_status_label: string; current_version_id: string };
  versions: { id: string; version: number; status: string; status_label: string }[];
  from: Side;
  to: Side;
  rows: { key: string; group: string; label: string; before: string | null; after: string | null; changed: boolean; kind: "date" | "money" | "text" }[];
  changed_rows: number;
  clauses: { key: string; title: string; change: "added" | "removed" | "changed" | "unchanged"; before: string | null; after: string | null }[];
  can_resubmit: boolean;
  resubmit_reason: string | null;
  current_edit_version: number;
}

const CHANGE: Record<string, { label: string; tone: "success" | "danger" | "warning" | "neutral" }> = { added: { label: "Thêm", tone: "success" }, removed: { label: "Xoá", tone: "danger" }, changed: { label: "Sửa", tone: "warning" }, unchanged: { label: "Không đổi", tone: "neutral" } };
const AP_STATE: Record<string, string> = { pending: "chờ duyệt", approved: "đã duyệt", rejected: "từ chối", changes_requested: "yêu cầu sửa", expired: "hết hiệu lực", withdrawn: "đã rút" };

function ApprovalLine({ v }: { v: Side }) {
  if (!v.approvals.length) return <p className="text-xs text-muted">Chưa gửi duyệt</p>;
  return (
    <ul className="space-y-1 text-xs">
      {v.approvals.map((a) => (
        <li key={a.id} className="flex flex-wrap items-center gap-1.5">
          <Link href={`/approvals/${a.id}`} className="font-semibold text-primary">{a.code}</Link>
          <span>{AP_STATE[a.state] ?? a.state}</span>
          {a.decided_by ? <span className="text-muted">· {a.decided_by.display_name} <TimeText iso={a.decided_at} /></span> : null}
          <StatusBadge tone={a.hash_matches ? "success" : "danger"}>{a.hash_matches ? "Gắn đúng hash bản này" : "Hash khác"}</StatusBadge>
        </li>
      ))}
    </ul>
  );
}

export default function ContractComparePage() {
  const id = useContractId();
  const toast = useToast();
  const [q, setQ] = useUrlState({ from: "", to: "" });
  const [showAll, setShowAll] = React.useState(false);
  const state = useApi<CompareOut>(`/contracts/${encodeURIComponent(id)}/compare${q.from || q.to ? `?${new URLSearchParams({ ...(q.from ? { from: q.from } : {}), ...(q.to ? { to: q.to } : {}) }).toString()}` : ""}`);
  useRealtime(["contract.updated", "approval.updated", "resync"], () => state.reload());
  const resubmit = useAction(async (key: string, d: CompareOut) => api.post<{ approval: { id: string; code: string } }>(`/contracts/${d.contract.id}/versions/${d.to.id}/submit`, { expected_edit_version: d.current_edit_version }, key));
  return (
    <ApiState state={state}>
      {(d) => {
        const rows = showAll ? d.rows : d.rows.filter((r) => r.changed || r.key === "total");
        const clauses = showAll ? d.clauses : d.clauses.filter((c) => c.change !== "unchanged");
        return (
          <>
            <PageHeader
              code="M11"
              title="So sánh phiên bản hợp đồng"
              subtitle="Điều khoản thêm sửa xoá · Phạm vi được cấp quyền"
              breadcrumb={[{ href: "/contracts", label: "Hợp đồng" }, { href: `/contracts/${d.contract.id}`, label: d.contract.code }, { href: `/contracts/${d.contract.id}/compare`, label: "So sánh" }]}
              actions={<Button variant="primary" size="lg" className="w-full md:w-auto md:min-w-[280px]" icon={<Send className="h-4 w-4" />} loading={resubmit.pending} disabledReason={d.can_resubmit ? null : d.resubmit_reason} onClick={async () => { const r = await resubmit.run(d); if (r) { toast.push({ tone: "success", title: `Đã gửi lại phê duyệt (${r.data.approval.code})`, detail: "Phê duyệt gắn hash của phiên bản đề xuất" }); state.reload(); } }}>Gửi lại phê duyệt</Button>}
            />
            <ContractNav id={d.contract.id} />
            <div className="mb-4 flex flex-wrap items-end gap-3">
              <span className="inline-flex h-10 items-center rounded-md bg-primary-soft px-3 text-sm font-bold text-primary">{d.contract.code} v{d.from.version} → v{d.to.version}</span>
              <Field label="Bản trước" htmlFor="cmp-from" className="w-full sm:w-[200px]">
                <Select id="cmp-from" value={String(d.from.version)} onChange={(e) => setQ({ from: e.target.value })}>
                  {d.versions.map((v) => <option key={v.id} value={v.version}>v{v.version} · {v.status_label}</option>)}
                </Select>
              </Field>
              <Field label="Bản đề xuất" htmlFor="cmp-to" className="w-full sm:w-[200px]">
                <Select id="cmp-to" value={String(d.to.version)} onChange={(e) => setQ({ to: e.target.value })}>
                  {d.versions.map((v) => <option key={v.id} value={v.version}>v{v.version} · {v.status_label}</option>)}
                </Select>
              </Field>
              <div className="pb-2"><Checkbox checked={showAll} onChange={setShowAll} label="Hiện cả mục không đổi" /></div>
              <div className="w-full md:ml-auto md:w-auto"><MetaBar meta={state.meta} onRefresh={state.reload} /></div>
            </div>
            <ActionError error={resubmit.error} onReload={state.reload} />
            <div className="space-y-5">
              <Panel title="So sánh thay đổi cần duyệt">
                <div className="hidden overflow-x-auto md:block">
                  <table className="w-full text-left text-sm">
                    <caption className="sr-only">Thay đổi giữa hai phiên bản</caption>
                    <thead><tr className="bg-table-head text-muted"><th scope="col" className="px-3 py-3 font-semibold">Điều khoản</th><th scope="col" className="px-3 py-3 font-semibold">Bản trước (v{d.from.version})</th><th scope="col" className="px-3 py-3 font-semibold">Bản đề xuất (v{d.to.version})</th></tr></thead>
                    <tbody className="divide-y divide-border">
                      {rows.map((r) => (
                        <tr key={r.key}>
                          <td className="px-3 py-5 font-semibold text-navy">{r.label}</td>
                          <td className="px-3 py-5">{fmtValue(r.before, r.kind)}</td>
                          <td className={cn("px-3 py-5", r.changed && "font-semibold text-primary")}>{r.changed ? fmtValue(r.after, r.kind) : r.key === "total" ? "Không thay đổi" : fmtValue(r.after, r.kind)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <ul className="space-y-2 md:hidden">
                  {rows.map((r) => (
                    <li key={r.key} className="rounded-lg border border-border p-3 text-base">
                      <p className="font-semibold text-navy">{r.label}</p>
                      <p className="text-[15px] text-muted">Trước: {fmtValue(r.before, r.kind)}</p>
                      <p className={cn("text-[15px]", r.changed && "font-semibold text-primary")}>Đề xuất: {r.changed ? fmtValue(r.after, r.kind) : r.key === "total" ? "Không thay đổi" : fmtValue(r.after, r.kind)}</p>
                    </li>
                  ))}
                </ul>
                {!d.changed_rows && !clauses.length ? <p className="mt-3 text-sm text-muted">Hai phiên bản không khác nhau về nội dung.</p> : null}
                <div className="mt-6"><NoteBox tone="warning">Đổi lịch hoặc điều khoản tạo hash mới. Dấu duyệt phiên bản cũ không áp dụng cho phiên bản này; cả hai bản được giữ nguyên.</NoteBox></div>
              </Panel>

              <Panel title={`Điều khoản (${d.clauses.filter((c) => c.change !== "unchanged").length} thay đổi)`}>
                {clauses.length ? (
                  <ul className="space-y-4">
                    {clauses.map((c) => (
                      <li key={c.key} className="rounded-lg border border-border p-4">
                        <p className="flex flex-wrap items-center gap-2 font-semibold text-navy">{c.title}<StatusBadge tone={CHANGE[c.change].tone}>{CHANGE[c.change].label}</StatusBadge></p>
                        <div className="mt-2 grid gap-3 text-sm md:grid-cols-2">
                          <div><p className="text-xs text-muted">Bản trước</p><p className={cn("mt-1 whitespace-pre-line", c.change === "removed" || c.change === "changed" ? "text-danger line-through decoration-danger/40" : "text-text")}>{c.before ?? "Không có"}</p></div>
                          <div><p className="text-xs text-muted">Bản đề xuất</p><p className={cn("mt-1 whitespace-pre-line", c.change === "added" || c.change === "changed" ? "font-medium text-primary" : "text-text")}>{c.after ?? "Đã xoá"}</p></div>
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : <p className="text-sm text-muted">Không có điều khoản thêm, sửa hoặc xoá.</p>}
              </Panel>

              <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
                {[d.from, d.to].map((v, i) => (
                  <Panel key={v.id} title={`${i === 0 ? "Bản trước" : "Bản đề xuất"} · v${v.version}`}>
                    <div className="space-y-2 text-sm">
                      <p><StatusBadge tone={v.status === "signed" ? "success" : v.status === "superseded" ? "neutral" : "pending"}>{v.status_label}</StatusBadge>{v.ai_draft ? <StatusBadge className="ml-1" tone="ai">Có nội dung AI gợi ý</StatusBadge> : null}</p>
                      <p className="flex flex-wrap items-center gap-2"><span className="text-muted">Hash nội dung</span><HashText hash={v.content_hash} label="" /></p>
                      <div className="flex flex-wrap items-center gap-2"><span className="text-muted">Người chỉnh</span><PersonLabel member={v.created_by_member} size={24} sub={<TimeText iso={v.created_at} />} /></div>
                      {v.change_summary ? <p><span className="text-muted">Tóm tắt thay đổi: </span>{v.change_summary}</p> : null}
                      <ApprovalLine v={v} />
                    </div>
                  </Panel>
                ))}
              </div>
            </div>
          </>
        );
      }}
    </ApiState>
  );
}
