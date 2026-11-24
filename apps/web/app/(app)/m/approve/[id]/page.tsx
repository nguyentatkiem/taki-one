"use client";
/**
 * M39 Duyệt tài liệu trên di động: bản thay đổi, người soạn, hash, quyết định. Quyết định chỉ khi online, đúng hash và quyền hiện tại;
 * mất mạng thì khoá nút (không xếp hàng); có mạng lại thì tải lại và yêu cầu quyết định mới. Có bản mới thì yêu cầu mở bản mới.
 */
import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Card, Notice } from "@taki/design-system";
import { APPROVAL_STATE } from "@taki/contracts";
import { ApiState, PageHeader } from "@/components/page";
import { HashText, NoteBox } from "@/components/common";
import { DecisionPanel, DiffTable, type ApprovalDetailT } from "@/components/g2-common";
import { useApi } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";

export default function MobileApprovePage() {
  const { id } = useParams<{ id: string }>();
  const st = useApi<ApprovalDetailT>(`/approvals/${encodeURIComponent(id)}`);
  useRealtime(["approval.updated", "version.updated", "resync"], () => st.reload());
  const [showDiff, setShowDiff] = React.useState(false);
  return (
    <div className="mx-auto max-w-md text-base">
      <PageHeader code="M39" title="Duyệt tài liệu trên di động" subtitle="Nguồn rõ · Phiên bản đúng · Đúng quyền" />
      <ApiState state={st} skeletonRows={6}>
        {(d) => {
          const a = d.approval;
          const changed = d.diff ? d.diff.sections.filter((s) => s.change !== "unchanged") : [];
          return (
            <div className="space-y-4">
              <Card title="Thông tin đang xem">
                <dl className="space-y-4">
                  <div><dt className="text-sm text-muted">Tài liệu</dt><dd className="text-lg font-bold text-navy">{a.document ? `${a.document.code}/${a.version?.label ?? ""} · ${a.document.title}` : a.title}</dd></div>
                  <div><dt className="text-sm text-muted">Thay đổi</dt><dd className="text-lg font-bold text-navy">{a.summary ?? (changed.length ? changed.map((s) => s.title).join(", ") : "Chưa có tóm tắt")}</dd></div>
                  <div><dt className="text-sm text-muted">Người soạn</dt><dd className="text-lg font-bold text-navy">{a.author?.display_name ?? "Chưa xác định"}</dd></div>
                  <div><dt className="text-sm text-muted">Trạng thái</dt><dd className="text-lg font-bold text-navy">{a.stale && a.state === "pending" ? APPROVAL_STATE.stale.label : APPROVAL_STATE[a.state]?.label ?? a.state}</dd></div>
                  <div><dt className="text-sm text-muted">Hash đang xem</dt><dd><HashText hash={a.content_hash} /></dd></div>
                </dl>
              </Card>
              {st.meta?.warnings?.map((w) => <Notice key={w} tone="warning">{w}</Notice>)}
              {d.newer ? (
                <Link href={`/m/approve/${d.newer.id}`} className="flex min-h-12 w-full items-center justify-center rounded-md border border-primary bg-surface px-4 text-base font-semibold text-primary">Mở bản mới {d.newer.code}</Link>
              ) : null}
              <NoteBox tone="warning">Đọc bản thay đổi trước khi quyết định. Nếu có bản mới, cần tải lại.</NoteBox>
              <button type="button" onClick={() => setShowDiff((x) => !x)} aria-expanded={showDiff} className="flex min-h-12 w-full items-center justify-center rounded-md bg-primary px-4 text-base font-semibold text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
                {showDiff ? "Ẩn bản so sánh" : "Mở bản so sánh"}
              </button>
              {showDiff ? (
                <Card title={d.base ? `So với ${d.base.label} hiện hành` : "Nội dung gửi duyệt"}>
                  {d.diff && d.base ? <DiffTable diff={d.diff} aLabel={`${d.base.label} hiện hành`} bLabel={`${a.version?.label ?? "Bản"} đề xuất`} /> : d.content ? <p className="whitespace-pre-line text-base">{d.content}</p> : <p className="text-muted">Không còn nội dung đúng hash của yêu cầu này.</p>}
                  {a.document && a.version ? <Link href={`/documents/${a.document.id}/compare?${new URLSearchParams({ ...(d.base ? { a: d.base.id } : {}), b: a.version.id, b_hash: a.content_hash }).toString()}`} className="mt-3 inline-flex min-h-11 items-center font-semibold text-primary hover:underline">Mở so sánh đầy đủ</Link> : null}
                </Card>
              ) : null}
              <Card title="Quyết định (chỉ khi có mạng)">
                <DecisionPanel detail={d} mobile onDecided={() => st.reload()} onReload={() => st.reload()} />
              </Card>
            </div>
          );
        }}
      </ApiState>
    </div>
  );
}
