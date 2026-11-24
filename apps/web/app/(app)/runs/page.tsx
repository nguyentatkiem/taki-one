"use client";
/** Danh sách lượt chạy SOP trong quyền (M22): phiên bản ghim, bước hiện tại, người phụ trách, việc Workspace (mô phỏng). */
import * as React from "react";
import Link from "next/link";
import { ListChecks } from "lucide-react";
import { Card, EmptyState, SegmentedControl } from "@taki/design-system";
import { ApiState, PageHeader } from "@/components/page";
import { DemoDataBadge, PersonLabel, type MemberLite } from "@/components/common";
import { ExternalChip, RunStateChip } from "@/components/g4-common";
import { qs, useApi, useUrlState } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { dmy, timeOf } from "@/lib/format";

interface RunItem {
  id: string;
  code: string;
  state: string;
  state_label: string;
  sop: { id: string; code: string; version_label: string; title: string };
  current_step: { id: string; title: string; owner: MemberLite | null } | null;
  owner: MemberLite | null;
  trigger_ref: string;
  outcome_label: string | null;
  workspace: { external_state: string; label: string; external_id: string | null } | null;
  started_at: string | null;
  is_demo: boolean;
}

export default function RunsPage() {
  const [f, setF] = useUrlState({ state: "", mine: "0" });
  const state = useApi<{ items: RunItem[] }>(`/runs${qs({ state: f.state, mine: f.mine === "1" ? "1" : null, limit: 100 })}`);
  useRealtime(["run.updated"], () => state.reload());
  return (
    <>
      <PageHeader code="M22" title="Lượt chạy SOP" subtitle="Mỗi lượt chạy ghim phiên bản SOP từ lúc bắt đầu · Theo quyền được cấp" breadcrumb={[{ href: "/sops", label: "Thư viện SOP" }, { href: "/runs", label: "Lượt chạy" }]} badges={<DemoDataBadge show={(state.data?.items ?? []).some((i) => i.is_demo)} />} />
      <div className="mb-4 flex flex-wrap gap-3">
        <SegmentedControl label="Phạm vi" value={f.mine as "0" | "1"} onChange={(v) => setF({ mine: v === "1" ? "1" : null })} options={[{ key: "0", label: "Tất cả trong quyền" }, { key: "1", label: "Của tôi" }]} />
        <label className="sr-only" htmlFor="run-state">Trạng thái</label>
        <select id="run-state" className="h-11 rounded-lg border border-border bg-surface px-3 text-sm font-semibold text-navy md:h-10" value={f.state} onChange={(e) => setF({ state: e.target.value || null })}>
          <option value="">Mọi trạng thái</option>
          <option value="running">Đang thực hiện</option>
          <option value="waiting">Đang chờ</option>
          <option value="completed">Hoàn tất</option>
          <option value="cancelled">Đã huỷ</option>
        </select>
      </div>
      <Card title="Lượt chạy ghim phiên bản">
        <ApiState state={state}>
          {(d) => d.items.length === 0 ? <EmptyState icon={<ListChecks className="h-8 w-8" aria-hidden />} title="Chưa có lượt chạy trong phạm vi" description="Bắt đầu lượt chạy từ một SOP hiện hành ở Thư viện SOP." /> : (
            <>
              <ul className="divide-y divide-border">
                {d.items.map((r) => (
                  <li key={r.id} className="flex flex-col gap-2 py-3 md:flex-row md:items-center md:gap-4">
                    <Link href={`/runs/${r.id}`} className="min-h-11 font-bold text-navy hover:text-primary md:w-28">{r.code}</Link>
                    <div className="min-w-0 flex-1">
                      <p className="text-navy">{r.sop.code} / {r.sop.version_label} · {r.current_step?.title ?? r.outcome_label ?? "Không còn bước"}</p>
                      <p className="text-sm text-muted">Đối tượng {r.trigger_ref} · bắt đầu {r.started_at ? `${timeOf(r.started_at)} ${dmy(r.started_at)}` : "Chưa có"}</p>
                    </div>
                    <div className="md:w-48"><PersonLabel member={r.current_step?.owner ?? r.owner} size={26} /></div>
                    <div className="flex flex-wrap gap-2 md:w-72 md:justify-end"><RunStateChip state={r.state} />{r.workspace ? <ExternalChip state={r.workspace.external_state} /> : null}</div>
                  </li>
                ))}
              </ul>
              <p className="mt-3 text-xs text-muted">{d.items.length} lượt chạy trong quyền của bạn{state.page?.total !== undefined && state.page?.total !== null ? ` (tổng ${state.page.total})` : ""}. Việc Workspace: chưa đồng bộ thật, mô phỏng.</p>
            </>
          )}
        </ApiState>
      </Card>
    </>
  );
}
