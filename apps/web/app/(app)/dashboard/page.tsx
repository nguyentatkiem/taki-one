"use client";
/**
 * M01 Trung tâm tri thức: thẻ số liệu (hiện hành, chờ duyệt, đến hạn rà soát, bộ kiểm thử AI), biểu đồ vòng đời theo quyền và
 * thời điểm chốt, khối "Cần chú ý", "Đường đi của tri thức". Mọi số liệu từ GET /dashboard; rà soát là thuộc tính chồng lấp.
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, ClipboardCheck, FileCog, Inbox, Sparkles } from "lucide-react";
import { Button, Card, Notice } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { DemoDataBadge } from "@/components/common";
import { AttentionList, LifecycleBars, NumberTile, ratioText, type DashboardData } from "@/components/g6-common";
import { useApi } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";

const STEP_ICON = [Inbox, FileCog, ClipboardCheck, Sparkles];

export default function DashboardPage() {
  const router = useRouter();
  const state = useApi<DashboardData>("/dashboard");
  useRealtime(["document.updated", "version.updated", "release.updated", "approval.updated", "import.updated", "eval.updated", "resync"], () => state.reload());
  return (
    <div>
      <PageHeader
        code="M01"
        title="Trung tâm tri thức"
        subtitle="Tài liệu hiện hành · Theo quyền được cấp"
        actions={<Button variant="primary" size="lg" className="w-full md:w-auto md:min-w-[260px]" onClick={() => router.push("/my-work")} icon={<ArrowRight className="h-4 w-4" />}>Xem việc cần xử lý</Button>}
      />
      <ApiState state={state} skeletonRows={8}>
        {(d) => (
          <div className="space-y-5">
            {!d.flags.ai_retrieval ? <Notice tone="danger" title="AI retrieval đang tắt theo runbook">Hỏi AI và gói agent không nhận nguồn cho tới khi admin kỹ thuật mở lại.</Notice> : null}
            <section aria-label="Chỉ số chính" className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <NumberTile label="Tài liệu hiện hành" value={d.cards.current.count} hint={`${d.cards.current.hint}${d.demo ? " · DEMO-K" : ""}`} href="/library" />
              <NumberTile label="Bản chờ duyệt" value={d.cards.pending_review.count} hint={d.cards.pending_review.hint} href="/approvals" />
              <NumberTile label="Đến hạn rà soát" value={d.cards.review_due.count} hint={d.cards.review_due.hint} tone={d.cards.review_due.overdue ? "bad" : d.cards.review_due.count ? "warn" : "neutral"} href="/health" />
              <NumberTile
                label="Bộ kiểm thử AI"
                value={`${d.cards.eval.cases} ca`}
                hint={d.cards.eval.score !== null ? `${d.cards.eval.passed}/${d.cards.eval.total_measured} ca đạt (${ratioText(d.cards.eval.score)}) · lần ${d.cards.eval.last_run?.code ?? ""}${d.cards.eval.gate_passed === null ? "" : d.cards.eval.gate_passed ? " · đạt ngưỡng chốt trước" : " · chưa đạt ngưỡng"}` : d.cards.eval.state === "not_run" ? "Chưa chạy · chưa có điểm" : `Lần ${d.cards.eval.last_run?.code ?? ""} · ${d.cards.eval.null_reason ?? "chưa có kết quả đo"}`}
                href="/eval"
              />
            </section>

            <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
              <Card title={`Vòng đời kho tri thức · ${d.lifecycle.total} phiên bản`} subtitle={`${d.lifecycle.documents} tài liệu · ${d.scope.label}`} actions={d.demo ? <DemoDataBadge /> : null}>
                <LifecycleBars buckets={d.lifecycle.buckets} total={d.lifecycle.total} />
                <p className="mt-4 text-xs text-muted">{d.lifecycle.note}</p>
              </Card>
              <Card title="Cần chú ý" subtitle={d.attention_total > d.attention.length ? `${d.attention.length}/${d.attention_total} mục ưu tiên` : undefined} bodyClassName="px-5 py-1">
                <AttentionList items={d.attention} />
              </Card>
            </div>

            <Card title="Đường đi của tri thức">
              <ol className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-4">
                {d.path.map((p, i) => {
                  const Icon = STEP_ICON[i] ?? Inbox;
                  return (
                    <li key={p.step}>
                      <Link href={p.href} className="flex items-start gap-3 rounded-lg p-2 hover:bg-subtle focus-visible:outline-2 focus-visible:outline-primary">
                        <Icon className="mt-0.5 h-7 w-7 shrink-0 text-primary" aria-hidden />
                        <span className="min-w-0">
                          <span className="block font-bold text-navy">{String(p.step).padStart(2, "0")} · {p.title}</span>
                          <span className="block text-[13px] text-muted">{p.detail}</span>
                          {p.count !== null ? <span className="mt-1 block text-xs font-semibold text-primary">{p.count} {p.count_label}</span> : null}
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ol>
            </Card>
            <MetaBar meta={state.meta} onRefresh={state.reload} label="Số liệu chốt lúc" />
          </div>
        )}
      </ApiState>
    </div>
  );
}
