"use client";
/**
 * M05 Chi tiết lead: hồ sơ, nhu cầu và hành trình, điểm + lý do + dữ liệu thiếu, đồng ý liên hệ, bước tiếp, SLA.
 * Hành động chính "Chuyển thành cơ hội": tạo hoặc liên kết khách hàng và cơ hội trong một giao dịch; thử lại trả cùng kết quả.
 * Ngoài phạm vi → 404 không lộ bản ghi có tồn tại.
 */
import * as React from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { ArrowRightCircle } from "lucide-react";
import { Button, Notice } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { StatusPill } from "@/components/common";
import { ConvertDialog } from "@/components/g1-lead-convert";
import { JourneyCard, PriorityCard, ProfileCard } from "@/components/g1-lead-detail-panels";
import type { LeadDetail } from "@/components/g1-lead-common";
import { useApi } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";

export default function LeadDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const id = String(params?.id ?? "");
  const state = useApi<LeadDetail>(id ? `/leads/${encodeURIComponent(id)}` : null);
  useRealtime(["lead.updated", "lead.assigned", "resync"], (e) => {
    const evId = e.data?.id as string | undefined;
    if (!evId || evId === id) state.reload();
  });
  const [convert, setConvert] = React.useState(false);
  const l = state.data;
  const convertReason = !l ? "Đang tải" : l.status === "converted" ? "Lead đã chuyển đổi" : !l.can.convert ? (l.can.edit ? (!l.owner ? "Cần người phụ trách trước khi chuyển đổi" : `Lead ở trạng thái "${l.status_label}" chưa chuyển đổi được`) : "Bạn chỉ có quyền xem lead này") : null;

  return (
    <div>
      <PageHeader
        code="M05"
        title={l ? l.display_name : "Chi tiết lead"}
        breadcrumb={[{ href: "/leads", label: "Lead" }, { href: `/leads/${id}`, label: l?.code ?? "Chi tiết" }]}
        badges={l ? <StatusPill status={l.status} label={l.status_label} /> : null}
        actions={
          l?.conversion?.opportunity?.id ? (
            <Link href={`/opportunities/${l.conversion.opportunity.id}`} className="inline-flex h-10 items-center gap-1.5 rounded-md bg-primary px-4 text-sm font-semibold text-white hover:bg-primary-strong">
              <ArrowRightCircle className="h-4 w-4" aria-hidden />Mở cơ hội {l.conversion.opportunity.code}
            </Link>
          ) : (
            <Button variant="primary" icon={<ArrowRightCircle className="h-4 w-4" />} onClick={() => setConvert(true)} disabledReason={convertReason}>Chuyển thành cơ hội</Button>
          )
        }
      />
      <ApiState state={state} skeletonRows={10}>
        {(d) => (
          <div className="space-y-4">
            {d.status === "merged" && d.merged_into_id ? (
              <Notice tone="info" title="Lead đã được hợp nhất">Hồ sơ chính: <Link className="text-primary hover:underline" href={`/leads/${d.merged_into_id}`}>mở lead chính</Link>. Lịch sử của lead này được giữ nguyên.</Notice>
            ) : null}
            {d.conversion ? (
              <Notice tone="success" title="Lead đã chuyển đổi">
                {d.conversion.customer?.visible && d.conversion.customer.id ? <>Khách hàng <Link className="font-semibold text-primary hover:underline" href={`/customers/${d.conversion.customer.id}`}>{d.conversion.customer.code} {d.conversion.customer.name}</Link>. </> : d.conversion.customer ? "Khách hàng nằm ngoài phạm vi của bạn. " : null}
                {d.conversion.opportunity?.visible && d.conversion.opportunity.id ? <>Cơ hội <Link className="font-semibold text-primary hover:underline" href={`/opportunities/${d.conversion.opportunity.id}`}>{d.conversion.opportunity.code} {d.conversion.opportunity.name}</Link>.</> : d.conversion.opportunity ? "Cơ hội nằm ngoài phạm vi của bạn." : "Chưa tạo cơ hội."}
              </Notice>
            ) : null}
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,0.95fr)_minmax(0,1.5fr)_minmax(0,1fr)]">
              <ProfileCard lead={d} onChanged={state.reload} />
              <JourneyCard lead={d} onChanged={state.reload} onMerged={(pid) => (pid === d.id ? state.reload() : router.push(`/leads/${pid}`))} />
              <PriorityCard lead={d} onChanged={state.reload} />
            </div>
            <MetaBar meta={state.meta} onRefresh={state.reload} />
          </div>
        )}
      </ApiState>
      {convert && l ? <ConvertDialog leadId={l.id} open={convert} onClose={() => setConvert(false)} onDone={() => state.reload()} /> : null}
    </div>
  );
}
