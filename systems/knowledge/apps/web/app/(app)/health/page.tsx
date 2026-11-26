"use client";
/**
 * M30 Sức khỏe kho và rà soát: tỷ lệ hiện hành + chỉ mục sẵn sàng, cần rà soát trong nhóm hiện hành, chờ duyệt, lỗi nhập, chưa có owner,
 * trùng, lỗi OCR, câu hỏi chưa trả lời, thời gian duyệt, lượt dùng. Mọi tỷ lệ có tử/mẫu số theo quyền + thời điểm (GET /health/repository).
 */
import * as React from "react";
import Link from "next/link";
import { ListChecks } from "lucide-react";
import { Button, Card, Drawer, StatusBadge } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { DemoDataBadge, EmptyHint, NoteBox, SimpleTable } from "@/components/common";
import { NumberTile, ratioText, type HealthData } from "@/components/g6-common";
import { useApi } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";

export default function HealthPage() {
  const state = useApi<HealthData>("/health/repository");
  const [open, setOpen] = React.useState(false);
  useRealtime(["document.updated", "version.updated", "release.updated", "import.updated", "resync"], () => state.reload());
  const d = state.data;
  return (
    <div>
      <PageHeader
        code="M30"
        title="Sức khỏe kho và rà soát"
        subtitle="Độ mới · Theo quyền được cấp"
        actions={<Button variant="primary" size="lg" className="w-full md:w-auto md:min-w-[260px]" icon={<ListChecks className="h-4 w-4" />} disabledReason={d ? null : "Đang tải số liệu"} onClick={() => setOpen(true)}>Mở danh sách cần rà</Button>}
      />
      <ApiState state={state} skeletonRows={8}>
        {(d) => {
          const m = Object.fromEntries(d.metrics.map((x) => [x.key, x]));
          const gapsOpen = m.gaps_open;
          return (
            <div className="space-y-5">
              <section aria-label="Chỉ số chính" className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
                <NumberTile label="Hiện hành / tổng bản" value={`${m.current_ai_ready.numerator} / ${m.current_ai_ready.denominator}`} hint={`${ratioText(m.current_ai_ready.ratio, m.current_ai_ready.null_reason)} · cùng phạm vi${d.demo ? " demo" : ""}`} />
                <NumberTile label="Rà soát trong hiện hành" value={`${m.review_due.numerator} / ${m.review_due.denominator}`} hint={m.review_due.items.join(", ") || "Không có tài liệu đến hạn"} tone={m.review_due.numerator ? "warn" : "neutral"} onClick={() => setOpen(true)} />
                <NumberTile label="Nhập liệu lỗi" value={m.ingestion_error.numerator} hint={m.ingestion_error.items.join(", ") || "Không có lỗi nhập trong phạm vi"} tone={m.ingestion_error.numerator ? "bad" : "neutral"} href="/imports" />
                <NumberTile label="Câu hỏi còn thiếu" value={gapsOpen.numerator} hint={d.gaps.length ? d.gaps.slice(0, 2).map((g) => `${g.code} · ${g.status_label.toLowerCase()}`).join("; ") : gapsOpen.null_reason ?? "Không có"} href="/feedback" />
              </section>

              <Card title={<span className="flex flex-wrap items-center gap-2">Chất lượng kho {d.demo ? <DemoDataBadge /> : null}</span>} subtitle={d.scope.label}>
                <div className="hidden md:block">
                  <SimpleTable
                    caption="Chỉ số chất lượng kho có tử số, mẫu số và phạm vi"
                    head={["Chỉ số", "Mẫu số / phạm vi", "Kết quả"]}
                    rows={d.metrics.map((x) => [
                      <span key="l">{x.label}{x.note ? <span className="mt-0.5 block text-xs font-normal text-muted">{x.note}</span> : null}</span>,
                      x.denominator > 0 ? `${x.numerator} / ${x.denominator} ${x.unit}` : <span className="text-muted">{x.null_reason}</span>,
                      <span key="r">{x.denominator > 0 ? ratioText(x.ratio) : "Chưa có dữ liệu"}{x.items.length ? <span className="block text-xs text-muted">{x.items.join(", ")}</span> : null}</span>
                    ])}
                  />
                </div>
                <ul className="divide-y divide-border md:hidden">
                  {d.metrics.map((x) => (
                    <li key={x.key} className="py-3">
                      <p className="font-semibold text-navy">{x.label}</p>
                      <p className="text-sm text-muted">{x.denominator > 0 ? `${x.numerator} / ${x.denominator} ${x.unit} · ${ratioText(x.ratio)}` : x.null_reason}</p>
                      {x.items.length ? <p className="text-xs text-muted">{x.items.join(", ")}</p> : null}
                    </li>
                  ))}
                </ul>
                <div className="mt-4"><NoteBox>{d.note}</NoteBox></div>
              </Card>

              <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
                <Card title="Độ mới của bản hiện hành" subtitle={`${d.freshness.of_current} tài liệu hiện hành`}>
                  <dl className="divide-y divide-border text-sm">
                    {(["not_due", "due", "overdue", "unknown"] as const).map((k) => (
                      <div key={k} className="flex items-center justify-between py-2.5">
                        <dt className="text-muted">{d.freshness.labels[k]?.label ?? k}</dt>
                        <dd className="font-semibold tabular-nums text-navy">{d.freshness[k]} / {d.freshness.of_current}</dd>
                      </div>
                    ))}
                  </dl>
                </Card>
                <Card title="Thời gian duyệt" subtitle="Đo từ lượt duyệt đã quyết định trong phạm vi">
                  {d.approval_time.decided ? (
                    <dl className="divide-y divide-border text-sm">
                      <div className="flex justify-between py-2.5"><dt className="text-muted">Số lượt đã quyết định</dt><dd className="font-semibold text-navy">{d.approval_time.decided}</dd></div>
                      <div className="flex justify-between py-2.5"><dt className="text-muted">Trung bình</dt><dd className="font-semibold text-navy">{d.approval_time.avg_hours?.toLocaleString("vi-VN")} giờ</dd></div>
                      <div className="flex justify-between py-2.5"><dt className="text-muted">Trung vị</dt><dd className="font-semibold text-navy">{d.approval_time.median_hours?.toLocaleString("vi-VN")} giờ</dd></div>
                    </dl>
                  ) : (
                    <p className="text-sm text-muted">{d.approval_time.null_reason}</p>
                  )}
                </Card>
                <Card title="Lượt dùng" subtitle={`${d.usage.window_days} ngày gần nhất · ${d.usage.views} lượt xem`}>
                  {d.usage.by_document.length ? (
                    <ul className="divide-y divide-border text-sm">
                      {d.usage.by_document.slice(0, 5).map((u) => (
                        <li key={u.document_id} className="flex justify-between gap-3 py-2.5"><span className="truncate text-navy">{u.code} · {u.title}</span><span className="shrink-0 tabular-nums text-muted">{u.views} lượt · {u.viewers} người</span></li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-sm text-muted">Chưa có lượt xem trong phạm vi</p>
                  )}
                  <p className="mt-3 text-xs text-warning">{d.usage.note}</p>
                </Card>
              </div>
              <MetaBar meta={state.meta} onRefresh={state.reload} label="Snapshot lúc" />
            </div>
          );
        }}
      </ApiState>
      <Drawer open={open} onClose={() => setOpen(false)} title="Danh sách cần rà">
        {d?.review_queue.length ? (
          <ul className="divide-y divide-border">
            {d.review_queue.map((r, i) => (
              <li key={`${r.document_id}-${r.reason}-${i}`} className="py-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Link href={r.href} className="font-semibold text-navy hover:text-primary hover:underline">{r.code} · {r.title}</Link>
                  <StatusBadge tone={r.reason === "overdue" || r.reason === "ingestion_error" || r.reason === "index_failed" ? "danger" : "warning"}>{r.reason_label}</StatusBadge>
                </div>
                <p className="mt-1 text-sm text-muted">{r.detail}</p>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyHint title="Không có tài liệu cần rà trong phạm vi" description="Danh sách gồm bản hiện hành đến hạn rà soát, lỗi nhập liệu, chưa có chủ sở hữu và chỉ mục chưa sẵn sàng." />
        )}
        <p className="mt-4 text-xs text-muted">Đến hạn rà soát là cảnh báo; tài liệu vẫn hiện hành cho tới khi chủ sở hữu xử lý, không tự thành đã duyệt.</p>
      </Drawer>
    </div>
  );
}
