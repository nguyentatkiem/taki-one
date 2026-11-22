"use client";
/**
 * Hàng đợi kiểm duyệt (/reviews) · nhóm G3. Bài đang kiểm chứng dữ kiện, biên tập duyệt hoặc được yêu cầu sửa;
 * mỗi dòng có số lỗi chặn của lần kiểm tra gần nhất cho revision hiện tại và giai đoạn duyệt tiếp theo.
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Card, DataTable, EmptyState, Field, Select, StateBadge, StatusBadge, type Column } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { STAGE_LABEL } from "@/components/g3-shared";
import { qs, useApi, useUrlState } from "@/lib/api";
import { dateTime } from "@/lib/format";

interface Item { id: string; title: string; state: string; author: string | null; revision_no: number | null; updated_at: string; quality_score: number | null; expert_name: string | null; reviewer_name: string | null; checks_ran: boolean; blockers: number; warnings: number; valid_stages: string[]; next_stage: string | null }
interface Data { items: Item[]; counts: Record<string, number> }

const STATES: [string, string][] = [["", "Đang chờ xử lý"], ["factual_review", "Kiểm chứng dữ kiện"], ["editorial_review", "Biên tập duyệt"], ["changes_requested", "Yêu cầu sửa"], ["approved", "Đã duyệt"]];

export default function ReviewsPage() {
  const router = useRouter();
  const [f, setF] = useUrlState({ state: "" });
  const state = useApi<Data>(`/reviews${qs({ state: f.state })}`);
  const columns: Column<Item>[] = [
    { key: "title", header: "Bài", sticky: true, cell: (r) => <Link href={`/reviews/${r.id}`} onClick={(e) => e.stopPropagation()} className="font-semibold text-primary hover:underline">{r.title}</Link> },
    { key: "state", header: "Trạng thái", cell: (r) => <StateBadge state={r.state} /> },
    { key: "rev", header: "Revision", align: "right", cell: (r) => r.revision_no ?? "N/A" },
    { key: "checks", header: "Kiểm tra", cell: (r) => (!r.checks_ran ? <StatusBadge tone="neutral">Chưa chạy cho bản này</StatusBadge> : r.blockers ? <StatusBadge tone="danger">{r.blockers} lỗi chặn</StatusBadge> : <StatusBadge tone="success">Không lỗi chặn{r.warnings ? ` · ${r.warnings} cảnh báo` : ""}</StatusBadge>) },
    { key: "next", header: "Giai đoạn tiếp", cell: (r) => (r.next_stage ? STAGE_LABEL[r.next_stage] : "Đã đủ duyệt") },
    { key: "author", header: "Tác giả", hideable: true, cell: (r) => r.author ?? "N/A" },
    { key: "expert", header: "Chuyên gia", hideable: true, cell: (r) => r.expert_name ?? "Không yêu cầu" },
    { key: "updated", header: "Cập nhật", hideable: true, cell: (r) => dateTime(r.updated_at) }
  ];
  return (
    <div className="space-y-5">
      <PageHeader title="Kiểm duyệt và chất lượng bài" subtitle="Cổng chất lượng theo revision; blocker không bị che bởi điểm tổng. Điểm kiểm tra nội bộ, không phải điểm Google." />
      <MetaBar meta={state.meta} onRefresh={state.reload} />
      <Card>
        <Field label="Trạng thái" htmlFor="rv-state" className="w-full sm:w-64">
          <Select id="rv-state" value={f.state} onChange={(e) => setF({ state: e.target.value || null })}>
            {STATES.map(([k, v]) => <option key={k} value={k}>{v}{k && state.data?.counts[k] !== undefined ? ` (${state.data.counts[k]})` : ""}</option>)}
          </Select>
        </Field>
      </Card>
      <ApiState state={state}>
        {(d) => (
          <DataTable
            columns={columns}
            rows={d.items}
            rowKey={(r) => r.id}
            caption="Hàng đợi kiểm duyệt"
            onRowClick={(r) => router.push(`/reviews/${r.id}`)}
            empty={<EmptyState title="Không có bài chờ duyệt" description="Bài được gửi duyệt từ trình biên tập sẽ xuất hiện ở đây." />}
            footer={{ total: d.items.length, source: "review_checks theo revision hiện tại" }}
            mobileCard={(r) => (
              <div className="space-y-1">
                <p className="font-semibold text-navy">{r.title}</p>
                <div className="flex flex-wrap gap-2"><StateBadge state={r.state} />{r.blockers ? <StatusBadge tone="danger">{r.blockers} lỗi chặn</StatusBadge> : null}</div>
                <p className="text-xs text-muted">Tiếp: {r.next_stage ? STAGE_LABEL[r.next_stage] : "Đã đủ duyệt"}</p>
              </div>
            )}
          />
        )}
      </ApiState>
    </div>
  );
}
