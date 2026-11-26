"use client";
/** Mục "Thêm" trên điện thoại (đặc tả mục 4): mở các phân hệ còn lại theo quyền; AI và phê duyệt mở qua đây hoặc liên kết ngữ cảnh. */
import Link from "next/link";
import { BarChart3, Bell, CalendarDays, CheckCircle2, ChevronRight, FileText, LayoutGrid, Settings2, Sparkles, Users } from "lucide-react";
import { Card } from "@taki/design-system";
import type { Permission } from "@taki/contracts";
import { PageHeader } from "@/components/page";
import { useSession } from "@/lib/session";
import { useBadges } from "@/components/shell";

const ITEMS: { href: string; label: string; sub: string; icon: React.ComponentType<{ className?: string }>; perms?: Permission[]; badge?: "approvals_pending" | "activities_overdue" | "notifications" }[] = [
  { href: "/assistant", label: "Trợ lý AI", sub: "Hỏi đáp có nguồn, soạn bản nháp chờ xác nhận", icon: Sparkles, perms: ["ai.use"] },
  { href: "/approvals", label: "Phê duyệt báo giá", sub: "Giảm giá và ngoại lệ chờ bạn quyết định", icon: CheckCircle2, perms: ["quote.approve", "quote.create"], badge: "approvals_pending" },
  { href: "/customers", label: "Khách hàng", sub: "Hồ sơ 360, người liên hệ, quyền liên hệ", icon: Users, perms: ["customer.read"] },
  { href: "/activities", label: "Lịch và kết quả gọi", sub: "Lịch hẹn hôm nay, ghi chú, hạn follow-up", icon: CalendarDays, perms: ["activity.use"], badge: "activities_overdue" },
  { href: "/quotes", label: "Báo giá", sub: "Phiên bản, trạng thái duyệt, phát hành", icon: FileText, perms: ["quote.create", "quote.approve", "payment.read"] },
  { href: "/reports", label: "Báo cáo", sub: "Chỉ số theo phạm vi được cấp", icon: BarChart3, perms: ["report.self", "report.team", "report.org", "report.marketing"] },
  { href: "/notifications", label: "Thông báo", sub: "SLA, phê duyệt, bàn giao", icon: Bell, badge: "notifications" },
  { href: "/admin", label: "Quản trị", sub: "Quyền, kết nối, Agent, cấu hình", icon: Settings2, perms: ["admin.roles", "admin.integrations", "agent.configure", "pipeline.configure", "routing.manage"] },
  { href: "/screens", label: "Danh mục 40 màn hình", sub: "Đường dẫn rà soát nghiệm thu", icon: LayoutGrid }
];

export default function MorePage() {
  const { can } = useSession();
  const { badges } = useBadges();
  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader code="Thêm" title="Thêm" subtitle="Các phân hệ khác theo quyền của bạn" />
      <Card bodyClassName="p-0">
        <ul className="divide-y divide-border">
          {ITEMS.filter((i) => !i.perms || i.perms.some((p) => can(p))).map((i) => {
            const Icon = i.icon;
            const n = i.badge && badges ? badges[i.badge] : 0;
            return (
              <li key={i.href}>
                <Link href={i.href} className="flex min-h-16 items-center gap-3 px-4 py-3 hover:bg-subtle">
                  <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-primary-soft text-primary"><Icon className="h-5 w-5" aria-hidden /></span>
                  <span className="min-w-0 flex-1"><span className="block text-[16px] font-semibold text-navy">{i.label}</span><span className="block text-sm text-muted">{i.sub}</span></span>
                  {n ? <span className="min-w-[22px] rounded-full bg-danger px-1.5 text-center text-xs font-bold leading-[22px] text-white">{n}</span> : null}
                  <ChevronRight className="h-5 w-5 text-muted" aria-hidden />
                </Link>
              </li>
            );
          })}
        </ul>
      </Card>
    </div>
  );
}
