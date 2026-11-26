"use client";
/** M10 · Chiến dịch đối tác: chương trình, sản phẩm, landing được phép, nhóm đối tác, lịch, người phụ trách; tài nguyên đi cùng; tình trạng triển khai. */
import * as React from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { FileText, FolderOpen, Image as ImageIcon, PlayCircle } from "lucide-react";
import { Button, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { NoteBox, VersionConflict } from "@/components/common";
import { Badge, DotItems, FieldBox, G2Card } from "@/components/g2-ui";
import { api, useAction, useApi } from "@/lib/api";
import { useSession } from "@/lib/session";

interface CampaignView {
  id: string;
  code: string;
  name: string;
  state: string;
  state_label: string;
  version: number;
  program: { id: string; code: string; name: string; state: string };
  products_label: string;
  landing: { code: string; title: string; url: string; host: string; allowed: boolean; state: string } | null;
  audience: string | null;
  schedule_label: string;
  owner: { display_name: string } | null;
  asset_groups: { key: string; title: string; count: number; active: number; status: string }[];
  deployment: { key: string; label: string; detail: string; ok: boolean; value: string }[];
  measurement: { links: number; clicks_valid: number; clicks_invalid: number; tracking_gaps: number; orders_attributed: number; leads: number | null; leads_reason: string };
  simulated: boolean;
}

export default function CampaignPage() {
  const params = useParams<{ code: string }>();
  const code = decodeURIComponent(String(params.code ?? ""));
  const router = useRouter();
  const toast = useToast();
  const { can } = useSession();
  const state = useApi<CampaignView>(`/campaigns/${encodeURIComponent(code)}`);
  const activate = useAction(async (key: string, version: number) => api.post(`/campaigns/${encodeURIComponent(code)}/activate`, { expected_version: version }, key));
  const d = state.data;
  return (
    <div>
      <PageHeader
        code="M10"
        title="Chiến dịch đối tác"
        subtitle="Landing · Theo phạm vi được cấp"
        breadcrumb={[{ href: "/campaigns", label: "Chiến dịch" }, { href: `/campaigns/${code}`, label: code }]}
        actions={
          <>
            {d && d.state !== "active" ? <Button loading={activate.pending} disabledReason={can("campaign.manage") ? null : "Cần quyền quản lý chiến dịch"} onClick={async () => { if (await activate.run(d.version)) { toast.push({ tone: "success", title: `Đã mở ${d.code}` }); state.reload(); } }}>Mở chiến dịch</Button> : null}
            <Button variant="primary" size="lg" icon={<FolderOpen className="h-4 w-4" />} onClick={() => router.push(`/assets?campaign=${encodeURIComponent(code)}`)} className="w-full sm:w-auto">Mở tài nguyên</Button>
          </>
        }
      />
      {activate.error?.status === 409 ? <div className="mb-4"><VersionConflict onReload={() => { activate.setError(null); state.reload(); }} message={activate.error.message} /></div> : null}
      {activate.error?.status === 422 ? <div className="mb-4"><NoteBox tone="warning">{activate.error.message}</NoteBox></div> : null}
      <ApiState state={state}>
        {(c) => (
          <div className="space-y-5">
            <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
              <G2Card title={`${c.code} · ${c.name}`} actions={<Badge label={c.state_label} tone={c.state === "active" ? "success" : "warning"} />}>
                <div className="grid grid-cols-1 gap-x-5 gap-y-4 sm:grid-cols-2">
                  <FieldBox label="Chương trình"><Link href={`/programs?open=${c.program.code}`} className="hover:text-primary">{c.program.code}</Link></FieldBox>
                  <FieldBox label="Sản phẩm">{c.products_label}</FieldBox>
                  <FieldBox label="Landing page">{c.landing ? c.landing.host : "Chưa chọn"}</FieldBox>
                  <FieldBox label="Nhóm đối tác">{c.audience ?? "Chưa xác định"}</FieldBox>
                  <FieldBox label="Ngày bắt đầu">{c.schedule_label}</FieldBox>
                  <FieldBox label="Người phụ trách">{c.owner?.display_name ?? "Chưa phân công"}</FieldBox>
                </div>
                <div className="mt-6 rounded-xl border border-border p-4">
                  <h3 className="mb-2 font-bold text-navy">Tài nguyên đi cùng chiến dịch</h3>
                  <ul className="divide-y divide-border">
                    {c.asset_groups.map((g) => (
                      <li key={g.key} className="flex items-start gap-3 py-3">
                        <span aria-hidden className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-primary-soft text-primary">{g.key === "text" ? <FileText className="h-5 w-5" /> : <ImageIcon className="h-5 w-5" />}</span>
                        <div className="min-w-0">
                          <p className="font-semibold text-navy">{g.title}</p>
                          <p className="text-sm text-muted">{g.status} · {g.active}/{g.count} còn hiệu lực</p>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              </G2Card>
              <G2Card title="Tình trạng triển khai">
                {c.simulated ? <NoteBox tone="warning">Bản mô phỏng. Landing và các kết nối chưa được triển khai thật.</NoteBox> : null}
                <div className="mt-3">
                  <DotItems items={c.deployment.map((x) => ({ key: x.key, title: x.label, tone: x.ok ? "info" : "warning", detail: <><span className="block">{x.detail}</span><span className="block text-navy">{x.value}</span></> }))} />
                </div>
                <div className="mt-2 rounded-lg bg-subtle px-3 py-2 text-sm text-muted">
                  <p className="flex items-center gap-2"><PlayCircle className="h-4 w-4" aria-hidden />Click không phải người mua. Lead: {c.measurement.leads ?? c.measurement.leads_reason}.</p>
                </div>
              </G2Card>
            </div>
            <MetaBar meta={state.meta} onRefresh={state.reload} />
          </div>
        )}
      </ApiState>
    </div>
  );
}
