"use client";
/** Danh mục 40 màn hình theo đặc tả mục 21 (32 máy tính, 8 điện thoại), kèm đường dẫn mẫu để rà soát nghiệm thu. */
import Link from "next/link";
import { Monitor, Smartphone } from "lucide-react";
import { Card } from "@taki/design-system";
import { PageHeader } from "@/components/page";
import { SCREENS } from "@/lib/screens";

export default function ScreensPage() {
  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Danh mục 40 màn hình" subtitle="M01-M32 máy tính, M33-M40 điện thoại. Màn điện thoại dùng cùng đường dẫn, hiển thị bố cục điện thoại khi mở ở khung hẹp (dưới 768px)." />
      <Card>
        <ul className="divide-y divide-border">
          {SCREENS.map((s) => (
            <li key={s.code} className="flex flex-wrap items-center gap-3 py-2.5">
              <span className="w-12 font-mono text-sm font-bold text-primary">{s.code}</span>
              {s.device === "mobile" ? <Smartphone className="h-4 w-4 text-muted" aria-label="Điện thoại" /> : <Monitor className="h-4 w-4 text-muted" aria-label="Máy tính" />}
              <Link href={s.path} className="min-w-0 flex-1 font-semibold text-navy hover:text-primary hover:underline">{s.title}</Link>
              <span className="text-xs text-muted">Hành động chính: {s.cta}</span>
              <code className="hidden text-xs text-muted md:inline">{decodeURIComponent(s.path)}</code>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
