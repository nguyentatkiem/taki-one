"use client";
/** M08 · Quy tắc tính hoa hồng: công thức có phiên bản, phép tính minh hoạ O-004, mô phỏng từng đơn (không ghi sổ), duyệt và phát hành. */
import * as React from "react";
import { useParams } from "next/navigation";
import { FlaskConical } from "lucide-react";
import { Button, EmptyState } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { NoteBox } from "@/components/common";
import { G2Card, type PolicyView, type SimResult } from "@/components/g2-ui";
import { ApprovalInfo, ExampleCard, RuleCard, SimulationTable, VersionActions, VersionTabs } from "@/components/g2-policy";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useRealtime } from "@/lib/realtime";

export default function PolicyPage() {
  const params = useParams<{ code: string }>();
  const code = decodeURIComponent(String(params.code ?? "POL-01"));
  const { can } = useSession();
  const [f, setF] = useUrlState({ v: "", order: "O-004" });
  const state = useApi<PolicyView>(`/policies/${encodeURIComponent(code)}${qs({ order: f.order })}`);
  const [sim, setSim] = React.useState<SimResult | null>(null);
  useRealtime(["policy.updated"], () => state.reload());
  const d = state.data;
  const selectedId = f.v && d?.versions.some((x) => x.id === f.v) ? f.v : d?.selected_id ?? d?.versions[0]?.id ?? "";
  const selected = d?.versions.find((x) => x.id === selectedId) ?? null;
  const simulate = useAction(async (key: string, id: string) => (await api.post<SimResult>(`/policies/${id}/simulate`, {}, key)).data);
  const runSim = async () => {
    if (!selected) return;
    const r = await simulate.run(selected.id);
    if (r) setSim(r);
  };
  React.useEffect(() => setSim(null), [selectedId]);

  return (
    <div>
      <PageHeader
        code="M08"
        title="Quy tắc tính hoa hồng"
        subtitle="Cơ sở · Theo phạm vi được cấp"
        breadcrumb={[{ href: "/programs", label: "Chương trình" }, { href: `/policies/${code}`, label: d ? `${d.code} · ${d.program.code}` : code }]}
        actions={<Button variant="primary" size="lg" icon={<FlaskConical className="h-4 w-4" />} loading={simulate.pending} onClick={runSim} disabledReason={!selected ? "Chưa có phiên bản" : can("order.read") ? null : "Cần quyền xem đơn để mô phỏng"} className="w-full sm:w-auto">Mô phỏng quy tắc</Button>}
      />
      <ApiState state={state}>
        {(view) => !view.versions.length || !selected ? (
          <EmptyState title="Chưa có phiên bản chính sách" />
        ) : (
          <div className="space-y-5">
            <VersionTabs versions={view.versions} value={selected.id} onChange={(id) => setF({ v: id })} />
            <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
              <RuleCard v={selected} />
              <ExampleCard ex={view.example} orderRef={f.order} onOrder={(o) => setF({ order: o })} reason={state.meta?.missing_reasons?.example ?? null} />
            </div>
            <G2Card title="Phiên bản và phê duyệt" actions={<VersionActions view={view} v={selected} onChanged={(id) => { state.reload(); if (id) setF({ v: id }); }} onSimulate={runSim} simulating={simulate.pending} />}>
              <ApprovalInfo v={selected} policy={view.approval_policy} />
              {view.current ? <p className="mt-3 text-sm text-muted">Đang hiệu lực: <b className="text-navy">{view.current.label}</b>. Mỗi đơn ghim phiên bản hiệu lực tại thời điểm xác nhận; phát hành mới không đổi đơn đã ghim.</p> : <p className="mt-3 text-sm text-warning">Chưa có phiên bản hiệu lực tại thời điểm này.</p>}
            </G2Card>
            {sim ? <SimulationTable sim={sim} /> : <NoteBox>Bấm &quot;Mô phỏng quy tắc&quot; để xem từng đơn bị ảnh hưởng nếu dùng phiên bản đang chọn. Mô phỏng không ghi sổ.</NoteBox>}
            <MetaBar meta={state.meta} onRefresh={state.reload} />
          </div>
        )}
      </ApiState>
    </div>
  );
}
