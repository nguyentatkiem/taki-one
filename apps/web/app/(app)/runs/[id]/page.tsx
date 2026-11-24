"use client";
/**
 * M22 Chạy SOP và bàn giao việc: lượt chạy, phiên bản ghim, bước, bằng chứng, người nhận. "Mở việc ở Workspace" tạo hoặc tra cứu
 * việc theo external_ref (Workspace chưa kết nối thật: mô phỏng). Hoàn thành bước kiểm bằng chứng; chuyển phiên bản cần đề xuất + duyệt.
 * Sửa SOP không đổi lượt chạy đang mở.
 */
import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Ban } from "lucide-react";
import { AuditTimeline, Button, Card, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { DemoDataBadge, HashText, NotConnected, PersonLabel, RiskConfirm, SimpleTable } from "@/components/common";
import { ExceptionChip, ExternalChip, OfflineNote, RunStateChip, type RunDetail } from "@/components/g4-common";
import { MigrationPanel, StepWorkPanel, WorkspaceLookupButton, WorkspaceTaskButton } from "@/components/g4-run";
import { api, useAction, useApi } from "@/lib/api";
import { useOnline, useRealtime } from "@/lib/realtime";
import { dmy, timeOf } from "@/lib/format";

export default function RunPage() {
  const { id } = useParams<{ id: string }>();
  const toast = useToast();
  const online = useOnline();
  const state = useApi<RunDetail>(`/runs/${id}`);
  useRealtime(["run.updated", "sop.updated"], (e) => { if (!e.data?.id || e.data.id === state.data?.run.id || e.type === "sop.updated") state.reload(); });
  const [cancelling, setCancelling] = React.useState(false);
  const cancel = useAction(async (key: string, reason: string) => api.post(`/runs/${id}/cancel`, { reason, expected_revision: state.data!.run.revision }, key));
  const d = state.data;
  return (
    <>
      <PageHeader
        code="M22"
        title="Chạy SOP và bàn giao việc"
        subtitle="Lượt chạy · Theo quyền được cấp"
        breadcrumb={[{ href: "/runs", label: "Lượt chạy" }, { href: `/runs/${id}`, label: d?.run.code ?? "Lượt chạy" }]}
        badges={d ? <><RunStateChip state={d.run.state} /><DemoDataBadge show={d.run.is_demo} /></> : null}
        actions={d ? <WorkspaceTaskButton data={d} onChanged={state.reload} className="w-full md:w-auto" /> : <Button variant="primary" size="lg" disabledReason="Đang tải lượt chạy">Mở việc ở Workspace</Button>}
      />
      <ApiState state={state}>
        {(data) => {
          const cur = data.current;
          const crm = data.evidence_records.filter((e) => e.source_system === "crm").slice(-1)[0] ?? null;
          return (
            <div className="space-y-5">
              <MetaBar meta={state.meta} onRefresh={state.reload} />
              <OfflineNote online={online} what="lệnh hoàn tất bước, mở việc" />
              <Card title="Lượt chạy ghim phiên bản SOP">
                <div className="hidden md:block">
                  <SimpleTable head={["Đối tượng", "Nội dung", "Trạng thái"]} caption="Thông tin lượt chạy" rows={[
                    [data.run.code, <Link key="s" href={`/sops/${data.pinned.sop_definition_id}/design`} className="text-primary hover:underline">{data.pinned.code} / {data.pinned.version_label}</Link>, data.run.state_label],
                    ["Bước hiện tại", cur ? cur.step_title : data.run.outcome_label ?? "Không có", cur ? <PersonLabel key="o" member={cur.owner} sub={cur.role_label} size={26} /> : "Không có"],
                    ["Việc Workspace", cur?.external_id ?? cur?.external_ref ?? "Chưa có", cur ? <span key="w" className="flex flex-wrap items-center gap-2"><ExternalChip state={cur.external_state} /><span className="text-xs text-muted">{data.workspace.label}</span></span> : "Không có"],
                    ["Bằng chứng CRM", crm?.ref ?? "Chưa có", crm ? (crm.is_simulated ? "Dữ liệu mô phỏng" : crm.verify_note) : "Chưa có dữ liệu"]
                  ]} />
                </div>
                <dl className="space-y-3 md:hidden">
                  {[
                    ["Lượt chạy", `${data.run.code} · ${data.pinned.code} / ${data.pinned.version_label} · ${data.run.state_label}`],
                    ["Bước hiện tại", cur ? `${cur.step_title} · ${cur.owner?.display_name ?? cur.role_label}` : data.run.outcome_label ?? "Không có"],
                    ["Việc Workspace", cur ? `${cur.external_id ?? cur.external_ref} · ${cur.external_state_label} · ${data.workspace.label}` : "Không có"],
                    ["Bằng chứng CRM", crm ? `${crm.ref} · Dữ liệu mô phỏng` : "Chưa có"]
                  ].map(([k, v]) => <div key={k}><dt className="text-sm text-muted">{k}</dt><dd className="text-base font-semibold text-navy">{v}</dd></div>)}
                </dl>
                <p className="mt-3 flex flex-wrap items-center gap-2 text-xs text-muted">Định nghĩa ghim <HashText hash={data.pinned.definition_hash} /> · policy {data.run.policy_version} · bắt đầu {data.run.started_at ? `${timeOf(data.run.started_at)} ${dmy(data.run.started_at)}` : "Chưa có"}{data.run.started_by.startsWith("system") ? " · từ CRM (mô phỏng)" : ""}</p>
              </Card>
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                <Card title="Bước đang thực hiện">
                  {cur ? (
                    <>
                      <p className="text-[24px] font-extrabold text-navy">{cur.step_title}</p>
                      <p className="mb-4 mt-1 text-[15px] text-muted">Hoàn tất khi có {cur.step.evidence.map((e) => e.label.toLowerCase()).join(", ") || "đủ checklist"}{cur.step.branches.length ? " và chọn kết quả điều kiện" : ""}.{cur.step.wait_label ? ` ${cur.step.wait_label}.` : ""}</p>
                      <div className="mb-4 flex flex-wrap gap-2"><WorkspaceLookupButton data={data} onChanged={state.reload} /></div>
                    </>
                  ) : null}
                  <StepWorkPanel data={data} onChanged={state.reload} />
                </Card>
                <Card title="Bản SOP mới">
                  <MigrationPanel data={data} onChanged={state.reload} />
                </Card>
              </div>
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                <Card title="Lịch sử bước" subtitle="Mỗi bước có mã tham chiếu Workspace duy nhất theo lượt chạy / bước / lần">
                  <AuditTimeline items={data.executions.map((e) => ({ at: (() => { const x = e.completed_at ?? e.started_at; return x ? `${timeOf(x)} ${dmy(x)}` : "Chưa bắt đầu"; })(), title: <span>{e.step_title}{e.attempt > 1 ? ` (lần ${e.attempt})` : ""} · {e.state_label}</span>, actor: e.completed_by?.display_name ?? e.owner?.display_name ?? null, detail: <span className="text-xs">{[e.branch_label && `Nhánh: ${e.branch_label}`, e.result, `Mã ${e.external_ref}`, e.external_id && `Việc ${e.external_id}`].filter(Boolean).join(" · ")}</span>, tone: e.state === "completed" ? "success" : e.state === "cancelled" ? "neutral" : "pending" }))} />
                </Card>
                <Card title="Bằng chứng và ngoại lệ">
                  {data.evidence_records.length ? (
                    <ul className="divide-y divide-border text-sm">
                      {data.evidence_records.map((e) => (
                        <li key={e.id} className="py-2">
                          <span className="font-semibold text-navy">{e.label}:</span> <span className="break-words text-navy">{e.ref}</span>
                          <span className="block text-xs text-muted">{data.steps.find((s) => s.id === e.step_id)?.title ?? e.step_id} · {e.verify_note}{e.is_simulated ? " · Dữ liệu mô phỏng" : ""}</span>
                        </li>
                      ))}
                    </ul>
                  ) : <p className="text-sm text-muted">Chưa có bằng chứng.</p>}
                  <div className="mt-4 space-y-2">
                    {data.exceptions.map((x) => (
                      <div key={x.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border px-3 py-2 text-sm">
                        <span className="text-navy"><strong>{x.code}</strong> · {x.title} · {x.step_title}</span>
                        <ExceptionChip state={x.status} />
                      </div>
                    ))}
                    <Link href="/sops/exceptions" className="inline-flex min-h-11 items-center text-sm font-semibold text-primary hover:underline">Ngoại lệ và cải tiến SOP</Link>
                  </div>
                  <div className="mt-4"><NotConnected what="Workspace" sandbox={data.workspace.sandbox} lastSync={data.workspace.last_success_at} reason="Việc được tạo ở adapter mô phỏng theo mã tham chiếu; chỉ ACK của hệ đích mới ghi là đã đồng bộ." /></div>
                </Card>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <Button variant="danger" icon={<Ban className="h-4 w-4" />} disabledReason={!online ? "Đang ngoại tuyến" : data.can.cancel.ok ? null : data.can.cancel.reason} onClick={() => setCancelling(true)}>Huỷ lượt chạy</Button>
                <p className="min-w-0 flex-1 basis-60 text-sm text-muted">{data.note}</p>
              </div>
              <RiskConfirm open={cancelling} onClose={() => setCancelling(false)} title={`Huỷ ${data.run.code}`} tone="danger" requireReason confirmLabel="Huỷ lượt chạy" loading={cancel.pending} items={[{ label: "Lượt chạy", value: `${data.run.code} · ${data.pinned.code}/${data.pinned.version_label}` }, { label: "Bước đang làm", value: cur?.step_title ?? "Không có" }, { label: "Việc Workspace", value: cur?.external_id ? `${cur.external_id}: cần xử lý ở Workspace, hệ này không tự huỷ` : "Chưa có" }]} onConfirm={async (reason) => { const r = await cancel.run(reason); if (r) toast.push({ tone: "success", title: `Đã huỷ ${data.run.code}` }); setCancelling(false); state.reload(); }} />
            </div>
          );
        }}
      </ApiState>
    </>
  );
}
