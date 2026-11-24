"use client";
/**
 * M31 Quyền, bảo mật và nhật ký: vai trò, phạm vi, kế thừa, ma trận quyền, chính sách phân loại; "Xem quyền hiệu lực" (deny ưu tiên,
 * kèm lý do; admin hệ thống không mặc định xem tài liệu mật); grant (cấp/thu hồi, tăng epoch); nhật ký; lưu giữ (giữ pháp lý, yêu cầu xoá);
 * runbook vận hành (AI retrieval, kết nối, traffic), sao lưu và diễn tập khôi phục.
 */
import * as React from "react";
import { useRouter } from "next/navigation";
import { KeyRound, PlugZap } from "lucide-react";
import { Button, Tabs } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { AclInspector, RolesPanel, type PermissionsData } from "@/components/g6-acl";
import { AuditPanel } from "@/components/g6-audit";
import { RetentionPanel } from "@/components/g6-retention";
import { OpsPanel } from "@/components/g6-ops";
import { useApi, useUrlState } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";

type Tab = "roles" | "inspect" | "audit" | "retention" | "ops";
const TABS: { key: Tab; label: string }[] = [
  { key: "roles", label: "Vai trò và phạm vi" },
  { key: "inspect", label: "Quyền hiệu lực" },
  { key: "audit", label: "Nhật ký" },
  { key: "retention", label: "Lưu giữ và xoá" },
  { key: "ops", label: "Vận hành" }
];

export default function PermissionsPage() {
  const router = useRouter();
  const state = useApi<PermissionsData>("/admin/permissions");
  const [s, set] = useUrlState({ tab: "roles" });
  useRealtime(["document.updated", "resync"], () => state.reload());
  const tab = (TABS.some((t) => t.key === s.tab) ? s.tab : "roles") as Tab;
  return (
    <div>
      <PageHeader
        code="M31"
        title="Quyền, bảo mật và nhật ký"
        subtitle="Vai trò · Theo quyền được cấp"
        actions={
          <>
            <Button size="lg" className="w-full md:w-auto" icon={<PlugZap className="h-4 w-4" />} onClick={() => router.push("/admin/integrations")}>Kết nối và đồng bộ</Button>
            <Button variant="primary" size="lg" className="w-full md:w-auto md:min-w-[260px]" icon={<KeyRound className="h-4 w-4" />} disabledReason={state.data && !state.data.capabilities.inspect ? "Cần quyền xem quyền hiệu lực (acl.inspect)" : null} onClick={() => set({ tab: "inspect" })}>Xem quyền hiệu lực</Button>
          </>
        }
      />
      <ApiState state={state} skeletonRows={8}>
        {(d) => (
          <div className="space-y-5">
            <Tabs tabs={TABS.map((t) => ({ key: t.key, label: t.label }))} value={tab} onChange={(v) => set({ tab: v === "roles" ? null : v })} />
            {tab === "roles" ? <RolesPanel d={d} /> : null}
            {tab === "inspect" ? <AclInspector d={d} /> : null}
            {tab === "audit" ? <AuditPanel allowed={d.capabilities.audit} /> : null}
            {tab === "retention" ? <RetentionPanel /> : null}
            {tab === "ops" ? <OpsPanel /> : null}
            <MetaBar meta={state.meta} onRefresh={state.reload} label="Cấu hình quyền tính lúc" />
          </div>
        )}
      </ApiState>
    </div>
  );
}
