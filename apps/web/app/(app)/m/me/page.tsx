"use client";
/** Trang Cá nhân trên điện thoại: lối vào góp tri thức (M38), báo lỗi (M40), duyệt (M39), đăng xuất. Đổi tài khoản xoá dữ liệu phiên trước. */
import Link from "next/link";
import { BookOpenCheck, ClipboardCheck, FilePlus2, LogOut, MessageSquareWarning } from "lucide-react";
import { Card } from "@taki/design-system";
import { PageHeader } from "@/components/page";
import { Avatar } from "@/components/common";
import { api } from "@/lib/api";
import { useSession } from "@/lib/session";

export default function MobileMePage() {
  const { session } = useSession();
  const me = session?.current?.member;
  const logout = async () => {
    try {
      for (const k of Object.keys(window.localStorage)) if (k.startsWith("taki_kos_")) window.localStorage.removeItem(k);
    } catch {
      /* bộ nhớ cục bộ không khả dụng */
    }
    await api.post("/auth/logout", {});
    window.location.href = "/login";
  };
  const items = [
    { href: "/m/capture", label: "Góp tri thức từ thực tế", icon: FilePlus2 },
    { href: "/m/issue", label: "Báo lỗi và yêu cầu cập nhật", icon: MessageSquareWarning },
    { href: "/approvals", label: "Tài liệu chờ tôi duyệt", icon: ClipboardCheck },
    { href: "/reading", label: "Đợt đọc được giao", icon: BookOpenCheck }
  ];
  return (
    <div className="mx-auto max-w-md">
      <PageHeader title="Cá nhân" subtitle="Phạm vi theo vai trò; mọi thao tác kiểm quyền ở máy chủ" />
      {me ? (
        <Card className="mb-4 flex items-center gap-3 p-4">
          <Avatar member={me} size={48} />
          <div className="min-w-0">
            <p className="truncate text-lg font-bold text-navy">{me.full_name}</p>
            <p className="truncate text-sm text-muted">{me.title ?? ""}{session?.current?.role_labels.length ? ` · ${session.current.role_labels.join(", ")}` : ""}</p>
          </div>
        </Card>
      ) : null}
      <Card className="divide-y divide-border p-0">
        {items.map((i) => (
          <Link key={i.href} href={i.href} className="flex min-h-[56px] items-center gap-3 px-4 text-base text-navy hover:bg-subtle">
            <i.icon className="h-5 w-5 text-primary" aria-hidden />
            {i.label}
          </Link>
        ))}
        <button type="button" onClick={logout} className="flex min-h-[56px] w-full items-center gap-3 px-4 text-left text-base text-danger hover:bg-danger-soft">
          <LogOut className="h-5 w-5" aria-hidden />
          Đăng xuất (xoá dữ liệu phiên trên máy)
        </button>
      </Card>
    </div>
  );
}
