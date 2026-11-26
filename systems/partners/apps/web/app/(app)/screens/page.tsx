"use client";
/** Danh mục 40 màn hình (đặc tả mục 18): mở nhanh từng màn; M33-M40 là cổng đối tác (cần đăng nhập tài khoản đối tác). */
import Link from "next/link";
import { Card, StatusBadge } from "@taki/design-system";
import { PageHeader } from "@/components/page";
import { SCREENS } from "@/lib/screens";

export default function ScreensPage() {
  return (
    <div>
      <PageHeader code="" title="Danh mục 40 màn hình" subtitle="M01-M32 cho nhân viên trên máy tính · M33-M40 cổng đối tác trên điện thoại (phiên đối tác riêng)" />
      <Card>
        <ul className="divide-y divide-border">
          {SCREENS.map((s) => (
            <li key={s.code} className="flex flex-wrap items-center gap-3 py-3">
              <span className="w-12 font-bold text-primary">{s.code}</span>
              <Link href={s.path} className="min-w-0 flex-1 font-semibold text-navy hover:text-primary">{s.title}</Link>
              <span className="text-sm text-muted">{s.path}</span>
              <StatusBadge tone={s.device === "mobile" ? "info" : "neutral"}>{s.device === "mobile" ? "Cổng đối tác" : "Máy tính"}</StatusBadge>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
