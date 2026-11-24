"use client";
/**
 * M02 Bàn làm việc của tôi: việc biên soạn, phê duyệt (của tôi gửi đang chờ ai, việc tôi phải duyệt), rà soát đến hạn,
 * lỗi OCR / nhập liệu bị chặn, khoảng trống và phản hồi giao cho tôi, đợt đọc của tôi. Chỉ việc có quyền (GET /my-work).
 * Hạn rà soát là cảnh báo, không tự biến tài liệu thành đã duyệt.
 */
import * as React from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, Inbox } from "lucide-react";
import { Button, Card, Tabs } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { EmptyHint, NoteBox } from "@/components/common";
import { MemberName, NumberTile, WorkRow, type MyWorkData } from "@/components/g6-common";
import { useApi, useUrlState } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";

export default function MyWorkPage() {
  const router = useRouter();
  const state = useApi<MyWorkData>("/my-work");
  const [f, setF] = useUrlState({ group: "all" });
  useRealtime(["approval.updated", "document.updated", "reading.updated", "import.updated", "badge.changed", "resync"], () => state.reload());
  const d = state.data;
  const priority = d?.items.find((i) => i.id === d.priority_item_id) ?? null;
  return (
    <div>
      <PageHeader
        code="M02"
        title="Bàn làm việc của tôi"
        subtitle="Việc biên soạn · Theo quyền được cấp"
        actions={
          <Button variant="primary" size="lg" className="w-full md:w-auto md:min-w-[260px]" icon={<ArrowRight className="h-4 w-4" />} disabledReason={!d ? "Đang tải hàng việc" : priority ? null : "Không có việc nào bạn cần tự xử lý lúc này"} onClick={() => priority && router.push(priority.href)}>
            Mở việc ưu tiên
          </Button>
        }
      />
      <ApiState state={state} skeletonRows={8}>
        {(d) => {
          const groups = [{ key: "all", label: "Tất cả", count: d.items.length }, ...d.groups.filter((g) => g.count > 0)];
          const items = f.group === "all" ? d.items : d.items.filter((i) => i.group === f.group);
          return (
            <div className="space-y-5">
              <section aria-label="Tóm tắt hàng việc" className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
                <NumberTile label="Việc ưu tiên" value={d.counts.total} hint={`Hàng chờ của tôi${d.counts.waiting_on_others ? ` · ${d.counts.waiting_on_others} chờ người khác` : ""}`} />
                <NumberTile label="Cần duyệt" value={d.counts.to_approve} hint="Đúng phạm vi được giao" href="/approvals" />
                <NumberTile label="Rà soát hôm nay" value={d.counts.review_due} hint={d.counts.review_due_codes.length ? d.counts.review_due_codes.join(", ") : "Không có tài liệu đến hạn"} tone={d.counts.review_due ? "warn" : "neutral"} />
                <NumberTile label="Nguồn thiếu" value={d.counts.gaps} hint="Chờ chủ sở hữu" href="/feedback" />
              </section>
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
                <Card title="Công việc cần xử lý" bodyClassName="px-5 pb-2 pt-0">
                  <Tabs tabs={groups.map((g) => ({ key: g.key, label: `${g.label} (${g.count})` }))} value={groups.some((g) => g.key === f.group) ? f.group : "all"} onChange={(v) => setF({ group: v === "all" ? null : v })} className="-mx-5 px-5" />
                  {items.length ? (
                    <ul className="divide-y divide-border">{items.map((i) => <WorkRow key={i.id} item={i} nowIso={d.as_of} />)}</ul>
                  ) : (
                    <EmptyHint icon={<Inbox className="h-6 w-6" />} title="Không có việc trong nhóm này" description="Hàng chờ chỉ hiện việc bạn có quyền xử lý." />
                  )}
                </Card>
                <div className="space-y-5">
                  <Card title="Người chịu trách nhiệm">
                    <dl className="divide-y divide-border">
                      {d.responsibilities.map((r) => (
                        <div key={r.role} className="grid grid-cols-[120px_1fr] gap-3 py-3 text-sm">
                          <dt className="text-muted">{r.role}</dt>
                          <dd className="font-semibold text-navy">
                            <MemberName member={r.member} fallback="Không có việc liên quan" />
                            {r.note ? <span className="block text-xs font-normal text-muted">{r.note}</span> : null}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  </Card>
                  <NoteBox>Mỗi việc mở đúng tài liệu và phiên bản cần xử lý. {d.note}</NoteBox>
                </div>
              </div>
              <MetaBar meta={state.meta} onRefresh={state.reload} label="Hàng việc tính lúc" />
            </div>
          );
        }}
      </ApiState>
    </div>
  );
}
