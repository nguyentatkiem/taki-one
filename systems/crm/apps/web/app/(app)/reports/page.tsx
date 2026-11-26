"use client";
/**
 * Trung tâm báo cáo: thẻ dẫn tới M02, M26, M27, M28 theo quyền + từ điển chỉ số (đặc tả mục 13). Danh mục và định nghĩa lấy từ API.
 */
import Link from "next/link";
import { ArrowRight, BarChart3, BookOpen, Lock } from "lucide-react";
import { Card, StatusBadge } from "@taki/design-system";
import { ApiState, PageHeader } from "@/components/page";
import { useApi } from "@/lib/api";

interface Catalog {
  level: string;
  reports: { key: string; code: string; title: string; href: string; description: string; allowed: boolean; reason: string | null }[];
  definitions: { key: string; label: string; formula: string; na: string; source: string }[];
  notes: string[];
  default_timezone: string;
  definition_version: string;
}

export default function ReportsPage() {
  const st = useApi<Catalog>("/reports/catalog");
  return (
    <div className="mx-auto max-w-[1280px]">
      <PageHeader code="Báo cáo" title="Trung tâm báo cáo" subtitle="Mỗi chỉ số truy về được dữ liệu nguồn, cùng bộ lọc, timezone và thời điểm cập nhật" />
      <ApiState state={st}>
        {(c) => (
          <div className="space-y-6">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {c.reports.map((r) => (
                <section key={r.key} className="flex flex-col rounded-xl border border-border bg-surface p-5 shadow-card">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <span className="grid h-11 w-11 place-items-center rounded-lg bg-primary-soft text-primary"><BarChart3 className="h-5 w-5" aria-hidden /></span>
                      <div>
                        <p className="text-xs font-bold uppercase tracking-wide text-primary">{r.code}</p>
                        <h2 className="text-lg font-bold text-navy">{r.title}</h2>
                      </div>
                    </div>
                    {r.allowed ? <StatusBadge tone="success">Được xem</StatusBadge> : <StatusBadge tone="neutral" icon={<Lock className="h-3 w-3" aria-hidden />}>Không có quyền</StatusBadge>}
                  </div>
                  <p className="mt-3 flex-1 text-sm text-text">{r.description}</p>
                  {r.allowed ? (
                    <Link href={r.href} className="mt-4 inline-flex h-11 w-fit items-center gap-2 rounded-md bg-primary px-4 text-sm font-semibold text-white hover:bg-primary-strong">Mở báo cáo<ArrowRight className="h-4 w-4" aria-hidden /></Link>
                  ) : (
                    <p className="mt-4 text-sm text-muted">{r.reason}</p>
                  )}
                </section>
              ))}
            </div>
            <Card title="Từ điển chỉ số" subtitle={`Phiên bản định nghĩa ${c.definition_version} · timezone mặc định ${c.default_timezone}`} icon={<BookOpen className="h-4 w-4" />}>
              <dl className="grid grid-cols-1 gap-x-8 gap-y-5 lg:grid-cols-2">
                {c.definitions.map((d) => (
                  <div key={d.key}>
                    <dt className="font-semibold text-navy">{d.label}</dt>
                    <dd className="mt-0.5 text-sm text-text">{d.formula}</dd>
                    <dd className="mt-0.5 text-xs text-muted">Thiếu dữ liệu: {d.na} · Nguồn: {d.source}</dd>
                  </div>
                ))}
              </dl>
            </Card>
            <ul className="space-y-1 text-sm text-muted">{c.notes.map((n) => <li key={n}>• {n}</li>)}</ul>
          </div>
        )}
      </ApiState>
    </div>
  );
}
