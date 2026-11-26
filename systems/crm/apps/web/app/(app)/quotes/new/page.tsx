"use client";
/**
 * Soạn báo giá mới từ cơ hội (/quotes/new?opportunity=<id>): máy chủ tạo báo giá + phiên bản 1 nháp với giá snapshot từ bảng giá
 * đang hiệu lực, rồi chuyển sang màn soạn M20. Hiện báo giá đã có của cơ hội để tránh tạo trùng.
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { FilePlus2, Columns3 } from "lucide-react";
import { Button, Card, Notice } from "@taki/design-system";
import { ApiState, PageHeader } from "@/components/page";
import { EmptyHint, Money, StatusPill } from "@/components/common";
import { G5SubNav } from "@/components/g5-common";
import { api, useAction, useApi, useUrlState } from "@/lib/api";
import { useSession } from "@/lib/session";

interface Existing { items: { id: string; code: string; opportunity: { id: string; code: string; name: string; status: string }; customer: { name: string }; current: { version_no: number; status: string; net_before_tax: string | null } | null; currency: string }[] }

const STATUS_LABEL: Record<string, string> = { draft: "Nháp", pending_approval: "Chờ duyệt", approved: "Được duyệt", rejected: "Từ chối", changes_requested: "Yêu cầu sửa", issued: "Đã phát hành", accepted: "Khách chấp nhận", expired: "Hết hạn", cancelled: "Đã huỷ", superseded: "Đã thay thế" };

export default function NewQuotePage() {
  const router = useRouter();
  const { can } = useSession();
  const [url] = useUrlState({ opportunity: "" });
  const existing = useApi<Existing>(url.opportunity ? `/quotes?opportunity_id=${encodeURIComponent(url.opportunity)}&limit=50` : null);
  const create = useAction(async (key: string) => (await api.post<{ id: string; code: string }>("/quotes", { opportunity_id: url.opportunity }, key)).data);
  const go = async () => {
    const r = await create.run();
    if (r) router.replace(`/quotes/${r.id}`);
  };
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader code="M20" title="Soạn báo giá" subtitle="Tạo báo giá mới từ cơ hội · Theo quyền và phạm vi được cấp" />
      <G5SubNav />
      {!url.opportunity ? (
        <Card><EmptyHint icon={<Columns3 className="h-6 w-6" />} title="Chưa chọn cơ hội" description="Mở cơ hội ở Pipeline rồi bấm Soạn báo giá." action={<Link href="/pipeline" className="font-semibold text-primary hover:underline">Mở Pipeline</Link>} /></Card>
      ) : (
        <Card title="Tạo báo giá cho cơ hội" subtitle={`Mã cơ hội: ${url.opportunity}`}>
          <ApiState state={existing}>
            {(d) => (
              <div className="space-y-4">
                {d.items.length ? (
                  <>
                    <Notice tone="info" title="Cơ hội đã có báo giá">Mở báo giá hiện có để tạo phiên bản mới thay vì tạo báo giá trùng.</Notice>
                    <ul className="divide-y divide-border rounded-lg border border-border">
                      {d.items.map((q) => (
                        <li key={q.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                          <span><Link href={`/quotes/${q.id}`} className="font-mono font-semibold text-primary hover:underline">{q.code}{q.current ? ` / v${q.current.version_no}` : ""}</Link><span className="block text-sm text-muted">{q.customer.name} · {q.opportunity.code}</span></span>
                          <span className="flex items-center gap-2">{q.current ? <StatusPill status={q.current.status} label={STATUS_LABEL[q.current.status] ?? q.current.status} /> : null}<Money value={q.current?.net_before_tax} currency={q.currency} /></span>
                        </li>
                      ))}
                    </ul>
                  </>
                ) : (
                  <p className="text-sm text-muted">Cơ hội chưa có báo giá trong phạm vi bạn xem được.</p>
                )}
                <p className="text-sm text-text">Phiên bản 1 sẽ ở trạng thái nháp, dòng hàng lấy từ sản phẩm quan tâm của cơ hội với đơn giá theo bảng giá đang hiệu lực. Bạn chỉnh dòng hàng, giảm giá, hiệu lực và điều khoản ở bước tiếp theo.</p>
                <Button variant="primary" size="lg" icon={<FilePlus2 className="h-4 w-4" />} loading={create.pending} disabledReason={can("quote.create") ? null : "Vai trò của bạn không soạn báo giá"} onClick={go}>Tạo báo giá mới</Button>
              </div>
            )}
          </ApiState>
        </Card>
      )}
    </div>
  );
}
