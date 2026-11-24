"use client";
/** Danh sách chính sách hoa hồng theo mã và phiên bản (lối vào M08). */
import Link from "next/link";
import { DataTable, EmptyState, type Column } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { TimeText } from "@/components/common";
import { Badge, G2Card, POLICY_TONE, bpsLabel, type PolicyRule } from "@/components/g2-ui";
import { useApi } from "@/lib/api";

interface Row { id: string; policy_code: string; version: number; label: string; program_code: string; state: string; state_label: string; rule_json: PolicyRule; effective_from: string | null; effective_to: string | null; demo_only: boolean }

export default function PoliciesPage() {
  const state = useApi<Row[]>("/policies");
  const columns: Column<Row>[] = [
    { key: "label", header: "Phiên bản", cell: (r) => <Link href={`/policies/${r.policy_code}?v=${r.id}`} className="font-bold text-navy hover:text-primary">{r.label}</Link> },
    { key: "program", header: "Chương trình", cell: (r) => r.program_code },
    { key: "rate", header: "Tỷ lệ", cell: (r) => `${bpsLabel(r.rule_json.rate_bps)}${r.demo_only ? " · ví dụ" : ""}` },
    { key: "range", header: "Hiệu lực", cell: (r) => (r.effective_from ? <span><TimeText iso={r.effective_from} />{r.effective_to ? <> đến <TimeText iso={r.effective_to} /></> : null}</span> : <span className="text-muted">Chưa phát hành</span>) },
    { key: "state", header: "Trạng thái", cell: (r) => <Badge label={r.state_label} tone={POLICY_TONE[r.state]} /> }
  ];
  return (
    <div>
      <PageHeader code="M08" title="Chính sách hoa hồng" subtitle="Phiên bản · Theo phạm vi được cấp" breadcrumb={[{ href: "/programs", label: "Chương trình" }, { href: "/policies", label: "Chính sách" }]} />
      <ApiState state={state}>
        {(rows) => (
          <G2Card title="Phiên bản chính sách">
            <DataTable columns={columns} rows={rows} rowKey={(r) => r.id} caption="Phiên bản chính sách hoa hồng" empty={<EmptyState title="Chưa có chính sách" />} mobileCard={(r) => (
              <div className="space-y-1">
                <Link href={`/policies/${r.policy_code}?v=${r.id}`} className="font-bold text-navy">{r.label}</Link>
                <p className="text-muted">{r.program_code} · {bpsLabel(r.rule_json.rate_bps)} · {r.state_label}</p>
              </div>
            )} />
            <div className="mt-3"><MetaBar meta={state.meta} onRefresh={state.reload} /></div>
          </G2Card>
        )}
      </ApiState>
    </div>
  );
}
