"use client";
/**
 * M12 Trung tâm phê duyệt: hộp "Chờ tôi duyệt" (kể cả uỷ quyền còn hiệu lực) / "Tôi đề nghị" / "Tất cả trong quyền",
 * lọc trạng thái, loại, tháng; loại yêu cầu, phiên bản/giá trị, người đề nghị, trạng thái chờ theo vai trò, lý do không được duyệt, quá hạn.
 * Người đề nghị không tự duyệt; bản cũ không duyệt từ thông báo (quyết định luôn ở màn chi tiết, gửi đúng version + hash).
 */
import * as React from "react";
import { useRouter } from "next/navigation";
import { ClipboardCheck } from "lucide-react";
import { Button, Card, DataTable, Field, Select, StatusBadge, Tabs, type Column } from "@taki/design-system";
import { ApiState, PageHeader } from "@/components/page";
import { DatasetBadge, EmptyHint, NoteBox, PersonLabel, SearchBox } from "@/components/common";
import { ValueCell, type ApprovalItem } from "@/components/g6-approval";
import { qs, useApi, useUrlState } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { dmy, timeOf } from "@/lib/format";

interface ListData {
  items: ApprovalItem[];
  counts: { to_me: number; mine: number; all: number; overdue: number };
  types: { type: string; label: string; handler_ready: boolean }[];
}

const STATES = [
  { key: "pending", label: "Chờ duyệt" },
  { key: "all", label: "Tất cả trạng thái" },
  { key: "approved", label: "Đã duyệt" },
  { key: "rejected", label: "Từ chối" },
  { key: "changes_requested", label: "Yêu cầu sửa" },
  { key: "expired", label: "Hết hiệu lực" },
  { key: "withdrawn", label: "Đã rút" }
];

function monthOptions(): { key: string; label: string }[] {
  const out = [{ key: "", label: "Mọi tháng" }];
  const base = new Date(Date.UTC(2026, 10, 1));
  for (let i = 0; i < 6; i++) {
    const d = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() - i, 1));
    const k = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
    out.push({ key: k, label: `Tháng ${d.getUTCMonth() + 1}/${d.getUTCFullYear()}` });
  }
  return out;
}

export default function ApprovalsPage() {
  const router = useRouter();
  const [f, setF] = useUrlState({ box: "to_me", state: "pending", type: "", month: "", q: "" });
  const state = useApi<ListData>(`/approval-center/items${qs({ box: f.box, state: f.state, type: f.type || null, month: f.month || null, q: f.q || null })}`, { pollMs: 30000 });
  useRealtime(["approval.updated", "resync"], () => state.reload());
  const first = state.data?.items.find((x) => x.can_decide);
  const columns: Column<ApprovalItem>[] = [
    { key: "code", header: "Yêu cầu", sticky: true, cell: (a) => <span className="font-bold text-navy">{a.code}{a.overdue ? <StatusBadge tone="danger" className="ml-2">Quá hạn</StatusBadge> : null}</span> },
    { key: "title", header: "Nội dung", cell: (a) => <span><span className="block font-semibold text-navy">{a.title}</span><span className="block text-xs text-muted">{a.type_label}{a.object_code ? ` · ${a.object_code}` : ""}</span></span> },
    { key: "value", header: "Giá trị / phiên bản", align: "right", cell: (a) => <ValueCell a={a} /> },
    { key: "requester", header: "Người đề nghị", hideable: true, cell: (a) => <PersonLabel member={a.requested_by_member} size={26} sub={a.created_at ? `${dmy(a.created_at)} ${timeOf(a.created_at)}` : undefined} /> },
    { key: "due", header: "Hạn", hideable: true, cell: (a) => (a.due_at ? <span className={a.overdue ? "font-semibold text-danger" : ""}>{timeOf(a.due_at)} {dmy(a.due_at)}</span> : <span className="text-muted">Không hạn</span>) },
    { key: "state", header: "Trạng thái", cell: (a) => (
      <span className="block max-w-[240px]">
        <StatusBadge tone={a.state === "pending" ? (a.wait_label === "Cần xác minh" ? "warning" : "pending") : a.state === "approved" ? "success" : a.state === "rejected" ? "danger" : "neutral"}>{a.wait_label}</StatusBadge>
        {a.state === "pending" ? <span className="mt-1 block text-xs text-muted">{a.can_decide ? (a.via_delegation ? "Bạn duyệt theo uỷ quyền" : "Bạn có quyền quyết định") : a.mine ? "Bạn là người đề nghị: không tự duyệt" : a.cannot_decide_reason}</span> : null}
        <span className="mt-1 inline-block"><DatasetBadge dataset={a.dataset === "SCENARIO" ? "SCENARIO" : null} /></span>
      </span>
    ) }
  ];
  return (
    <>
      <PageHeader code="M12" title="Trung tâm phê duyệt" subtitle="Loại yêu cầu · Phạm vi được cấp quyền" actions={<Button variant="primary" size="lg" className="w-full md:w-auto md:min-w-[260px]" icon={<ClipboardCheck className="h-4 w-4" />} disabledReason={first ? null : "Không có yêu cầu nào bạn được quyết định"} onClick={() => first && router.push(`/approvals/${first.id}`)}>Mở yêu cầu duyệt</Button>} />
      <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:flex lg:flex-wrap lg:items-end">
        <Field label="Trạng thái" htmlFor="ap-state" className="lg:w-48">
          <Select id="ap-state" value={f.state} onChange={(e) => setF({ state: e.target.value })}>{STATES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</Select>
        </Field>
        <Field label="Loại yêu cầu" htmlFor="ap-type" className="lg:w-56">
          <Select id="ap-type" value={f.type} onChange={(e) => setF({ type: e.target.value || null })}>
            <option value="">Tất cả loại</option>
            {(state.data?.types ?? []).map((t) => <option key={t.type} value={t.type}>{t.label}</option>)}
          </Select>
        </Field>
        <Field label="Tháng tạo" htmlFor="ap-month" className="lg:w-44">
          <Select id="ap-month" value={f.month} onChange={(e) => setF({ month: e.target.value || null })}>{monthOptions().map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}</Select>
        </Field>
        <SearchBox className="lg:w-72" value={f.q} onChange={(v) => setF({ q: v || null })} placeholder="Tìm mã AP, đơn, hợp đồng…" label="Tìm yêu cầu duyệt" />
        {state.meta?.as_of ? <p className="text-sm text-muted lg:ml-auto">Cập nhật {dmy(state.meta.as_of)} · {timeOf(state.meta.as_of)}</p> : null}
      </div>
      <Tabs
        className="mb-4"
        tabs={[
          { key: "to_me", label: "Chờ tôi duyệt", badge: <StatusBadge tone="info">{state.data?.counts.to_me ?? 0}</StatusBadge> },
          { key: "mine", label: "Tôi đề nghị", badge: <StatusBadge tone="neutral">{state.data?.counts.mine ?? 0}</StatusBadge> },
          { key: "all", label: "Tất cả trong quyền", badge: <StatusBadge tone="neutral">{state.data?.counts.all ?? 0}</StatusBadge> }
        ]}
        value={f.box as "to_me" | "mine" | "all"}
        onChange={(v) => setF({ box: v })}
      />
      <ApiState state={state}>
        {(d) => (
          <Card title="Hàng chờ theo quyền phê duyệt" subtitle={d.counts.overdue ? `${d.counts.overdue} yêu cầu quá hạn trong quyền` : undefined}>
            <DataTable
              columns={columns}
              rows={d.items}
              rowKey={(a) => a.id}
              onRowClick={(a) => router.push(`/approvals/${a.id}`)}
              caption="Danh sách yêu cầu phê duyệt"
              empty={<EmptyHint title="Không có yêu cầu trong hộp này" description="Đổi hộp hoặc bộ lọc để xem yêu cầu khác trong quyền." />}
              footer={{ total: d.items.length, source: "approval_requests (lọc theo quyền)", asOf: state.meta?.as_of ? `${dmy(state.meta.as_of)} ${timeOf(state.meta.as_of)}` : null }}
              mobileCard={(a) => (
                <div className="space-y-1.5">
                  <div className="flex items-start justify-between gap-2"><span className="text-base font-bold text-navy">{a.code}</span><StatusBadge tone={a.overdue ? "danger" : "pending"}>{a.overdue ? "Quá hạn" : a.wait_label}</StatusBadge></div>
                  <p className="text-base text-navy">{a.title}</p>
                  <p className="text-sm text-muted"><ValueCell a={a} /> · {a.requested_by_member?.display_name ?? ""}</p>
                  {a.state === "pending" && !a.can_decide ? <p className="text-sm text-muted">{a.mine ? "Bạn là người đề nghị: không tự duyệt" : a.cannot_decide_reason}</p> : null}
                </div>
              )}
            />
            <div className="mt-6"><NoteBox>Người đề nghị không tự duyệt thay đổi tiền/ngoại lệ. Bản cũ không được duyệt từ thông báo Workspace: mở yêu cầu để xem đúng phiên bản và hash trước khi quyết định.</NoteBox></div>
          </Card>
        )}
      </ApiState>
    </>
  );
}
