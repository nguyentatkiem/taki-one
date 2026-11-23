"use client";
/** Mục "Thêm" trên điện thoại: các nhóm còn lại theo quyền (cùng danh sách với thanh bên máy tính). */
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { PageHeader } from "@/components/page";
import { visibleNav } from "@/components/shell";
import { useSession } from "@/lib/session";

export default function MorePage() {
  const { can } = useSession();
  return (
    <>
      <PageHeader title="Thêm" subtitle="Các mục theo quyền được cấp" />
      <ul className="divide-y divide-border rounded-xl border border-border bg-surface">
        {visibleNav(can).map((i) => {
          const Icon = i.icon;
          return (
            <li key={i.href}>
              <Link href={i.href} className="flex min-h-[56px] items-center gap-3 px-4 text-base text-navy">
                <Icon className="h-5 w-5 text-primary" aria-hidden />
                <span className="flex-1">{i.label}</span>
                <ChevronRight className="h-5 w-5 text-muted" aria-hidden />
              </Link>
            </li>
          );
        })}
        <li><Link href="/screens" className="flex min-h-[56px] items-center gap-3 px-4 text-base text-navy"><span className="flex-1">Danh mục 40 màn hình</span><ChevronRight className="h-5 w-5 text-muted" aria-hidden /></Link></li>
      </ul>
    </>
  );
}
