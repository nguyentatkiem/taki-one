"use client";
/** Danh mục thỏa thuận hợp tác (mở M06 từng mã): phiên bản hiện hành, hash, số membership cần chấp thuận lại trong phạm vi. */
import Link from "next/link";
import { EmptyState, StatusBadge } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { SimpleTable, TimeText } from "@/components/common";
import { G1Card, ShortHash } from "@/components/g1-shared";
import { useApi } from "@/lib/api";

interface Item { code: string; program_code: string | null; title: string; current_version: number; state: string; content_hash: string; effective_from: string | null; versions: number; memberships_pending_acceptance: number }

export default function AgreementsPage() {
  const state = useApi<Item[]>("/agreements");
  return (
    <div>
      <PageHeader code="M06" title="Thỏa thuận hợp tác" subtitle="Điều khoản · Theo phạm vi được cấp" breadcrumb={[{ href: "/partners", label: "Đối tác" }, { href: "/agreements", label: "Thỏa thuận" }]} />
      <ApiState state={state}>
        {(rows) => (
          <G1Card title="Danh mục thỏa thuận">
            {rows.length ? (
              <SimpleTable
                caption="Danh mục thỏa thuận"
                head={["Thỏa thuận", "Chương trình", "Phiên bản hiện hành", "Hash", "Hiệu lực từ", "Cần chấp thuận lại"]}
                rows={rows.map((r) => [
                  <Link key="c" href={`/agreements/${r.code}`} className="hover:text-primary">{r.code} · {r.title}</Link>,
                  r.program_code ?? "Chưa gắn",
                  `v${r.current_version} (${r.versions} phiên bản)`,
                  <ShortHash key="h" hash={r.content_hash} />,
                  r.effective_from ? <TimeText key="t" iso={r.effective_from} /> : "Chưa xác định",
                  r.memberships_pending_acceptance ? <StatusBadge key="p" tone="warning">{r.memberships_pending_acceptance} membership</StatusBadge> : <span key="n" className="text-muted">Không có</span>
                ])}
              />
            ) : <EmptyState title="Chưa có thỏa thuận" description="Phát hành thỏa thuận cho chương trình trước khi mời đối tác." />}
            <div className="mt-3"><MetaBar meta={state.meta} onRefresh={state.reload} /></div>
          </G1Card>
        )}
      </ApiState>
    </div>
  );
}
