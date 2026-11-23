"use client";
/**
 * Trung tâm quản trị: thẻ dẫn tới M30 (Agent), M31 (vai trò, phân quyền), M32 (kết nối, nhật ký) và màn cấu hình của nhóm khác
 * (pipeline, chia lead, chấm điểm, sản phẩm/bảng giá) theo quyền. Số liệu tóm tắt chỉ trả phần người xem có quyền.
 */
import * as React from "react";
import Link from "next/link";
import type { Permission } from "@taki/contracts";
import { Bot, ChevronRight, Columns3, Gauge, PlugZap, Route, ShieldCheck, Tags } from "lucide-react";
import { Card, Notice } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { useApi } from "@/lib/api";
import { useSession } from "@/lib/session";
import { dmy, timeOf } from "@/lib/format";

interface Overview {
  agents?: { total: number; enabled: number; testing: number; draft: number; pending: number; freezes: number; tenant_frozen: boolean };
  roles?: { members_active: number; members_inactive: number; pending_handover_leads: number; pending_handover_opportunities: number; active_shares: number };
  integrations?: { connected: number; not_connected: number; error: number; evaluating: number; failed_webhooks: number; open_alerts: number; high_alerts: number; last_backup_at: string | null };
  exports?: { running: number; ready: number };
}

interface Tile { href: string; code?: string; title: string; desc: string; icon: React.ComponentType<{ className?: string }>; perms: Permission[]; stats?: (o: Overview) => string[] }

const TILES: Tile[] = [
  { href: "/agents", code: "M30", title: "AI Agent và tự động hoá", desc: "Trigger, công cụ, quyền, giới hạn, phiên bản, lịch sử chạy, nút Dừng", icon: Bot, perms: ["agent.propose", "agent.approve", "agent.configure", "automation.stop", "ai.use"],
    stats: (o) => (o.agents ? [`${o.agents.enabled}/${o.agents.total} đang bật`, `${o.agents.testing} thử nghiệm`, o.agents.pending ? `${o.agents.pending} đề xuất chờ duyệt` : "", o.agents.tenant_frozen ? "Đang dừng toàn bộ" : o.agents.freezes ? `${o.agents.freezes} lệnh dừng` : ""].filter(Boolean) : []) },
  { href: "/admin/roles", code: "M31", title: "Vai trò và phân quyền", desc: "Vai trò, đội, phạm vi bản ghi, trường nhạy cảm, xuất dữ liệu, chia sẻ, nghỉ việc", icon: ShieldCheck, perms: ["admin.roles", "admin.security", "member.offboard", "audit.read", "data.export"],
    stats: (o) => (o.roles ? [`${o.roles.members_active} thành viên hoạt động`, `${o.roles.active_shares} chia sẻ còn hiệu lực`, o.roles.pending_handover_leads + o.roles.pending_handover_opportunities ? `${o.roles.pending_handover_leads} lead, ${o.roles.pending_handover_opportunities} cơ hội của người đã nghỉ cần bàn giao` : ""].filter(Boolean) : o.exports ? [`${o.exports.ready} tệp xuất sẵn sàng`] : []) },
  { href: "/admin/integrations", code: "M32", title: "Kết nối và nhật ký hệ thống", desc: "Workspace, Ads, tài chính, đào tạo, webhook, hàng đợi lỗi, audit, sao lưu", icon: PlugZap, perms: ["admin.integrations", "audit.read", "webhook.replay", "admin.backup"],
    stats: (o) => (o.integrations ? [`${o.integrations.connected} kết nối mô phỏng`, `${o.integrations.not_connected} chưa kết nối`, o.integrations.failed_webhooks ? `${o.integrations.failed_webhooks} webhook lỗi` : "", o.integrations.open_alerts ? `${o.integrations.open_alerts} cảnh báo mở` : "", o.integrations.last_backup_at ? `Sao lưu cuối ${timeOf(o.integrations.last_backup_at)} ${dmy(o.integrations.last_backup_at)}` : "Chưa có sao lưu"].filter(Boolean) : []) },
  { href: "/pipeline/settings", code: "M14", title: "Cấu hình pipeline", desc: "Giai đoạn, xác suất quy ước, tiêu chí vào giai đoạn, phiên bản cấu hình", icon: Columns3, perms: ["pipeline.configure"] },
  { href: "/leads/routing", code: "M07", title: "Chia lead và SLA", desc: "Quy tắc chia, hạn mức nhận, người trực hàng chờ, lịch làm việc", icon: Route, perms: ["routing.manage", "lead.assign"] },
  { href: "/leads/scoring", code: "M08", title: "Chấm điểm lead", desc: "Bộ quy tắc điểm ưu tiên (không phải xác suất mua), phiên bản", icon: Gauge, perms: ["scoring.manage"] },
  { href: "/products", code: "M19", title: "Sản phẩm và bảng giá", desc: "Danh mục chuẩn, phiên bản giá, đề xuất đổi giá có duyệt, chính sách giảm", icon: Tags, perms: ["price.propose", "price.approve", "discount_policy.manage"] }
];

export default function AdminHubPage() {
  const { canAny } = useSession();
  const st = useApi<Overview>("/admin/overview");
  const tiles = TILES.filter((t) => canAny(...t.perms));
  return (
    <div className="mx-auto max-w-[1400px]">
      <PageHeader code="Quản trị" title="Trung tâm quản trị" subtitle="Cấu hình · Theo quyền và phạm vi được cấp" />
      {!tiles.length ? (
        <Notice tone="warning" title="Bạn chưa có quyền quản trị">Liên hệ quản trị viên để được cấp vai trò phù hợp.</Notice>
      ) : (
        <ApiState state={st}>
          {(o) => (
            <>
              <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
                {tiles.map((t) => {
                  const Icon = t.icon;
                  const stats = t.stats?.(o) ?? [];
                  return (
                    <Link key={t.href} href={t.href} className="group block focus-visible:outline-2 focus-visible:outline-primary">
                      <Card className="h-full transition-colors group-hover:border-primary">
                        <div className="flex items-start gap-3">
                          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-primary-soft text-primary"><Icon className="h-5 w-5" aria-hidden /></span>
                          <div className="min-w-0 flex-1">
                            {t.code ? <p className="text-xs font-bold uppercase tracking-wide text-primary">{t.code}</p> : null}
                            <p className="text-lg font-bold text-navy">{t.title}</p>
                            <p className="mt-1 text-sm text-muted">{t.desc}</p>
                            {stats.length ? <ul className="mt-3 space-y-0.5 text-sm text-text">{stats.map((s) => <li key={s}>• {s}</li>)}</ul> : null}
                          </div>
                          <ChevronRight className="h-5 w-5 shrink-0 text-muted group-hover:text-primary" aria-hidden />
                        </div>
                      </Card>
                    </Link>
                  );
                })}
              </div>
              <div className="mt-4"><MetaBar meta={st.meta} onRefresh={st.reload} /></div>
            </>
          )}
        </ApiState>
      )}
    </div>
  );
}
