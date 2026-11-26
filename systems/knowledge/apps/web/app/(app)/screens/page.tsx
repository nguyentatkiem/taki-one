"use client";
/** Danh mục 40 màn hình (đặc tả mục 22) với đường dẫn mở trực tiếp; M33-M40 là màn điện thoại (route /m/...) dùng cùng API và quyền. */
import Link from "next/link";
import { Card, StatusBadge } from "@taki/design-system";
import { PageHeader } from "@/components/page";
import { SCREENS } from "@/lib/screens";

export default function ScreensPage() {
  return (
    <>
      <PageHeader title="Danh mục 40 màn hình" subtitle="32 màn máy tính và 8 màn điện thoại; màn điện thoại mở tốt nhất ở bề ngang dưới 768px" />
      <Card>
        <ul className="divide-y divide-border">
          {SCREENS.map((s) => (
            <li key={s.code} className="flex flex-wrap items-center gap-3 py-3">
              <span className="w-12 font-mono text-sm font-bold text-primary">{s.code}</span>
              <Link href={s.path} className="min-w-0 flex-1 font-semibold text-navy hover:text-primary">{s.title}</Link>
              <span className="text-sm text-muted">{s.cta}</span>
              <StatusBadge tone={s.device === "mobile" ? "pending" : "neutral"}>{s.device === "mobile" ? "Điện thoại" : "Máy tính"}</StatusBadge>
            </li>
          ))}
        </ul>
      </Card>
    </>
  );
}
