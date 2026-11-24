"use client";
/**
 * M24 Xác nhận đã đọc và đào tạo: đối tượng, phiên bản, hạn; ĐÃ MỞ, ĐÃ XÁC NHẬN, ĐẠT KIỂM TRA là ba cột độc lập, luôn kèm tử/mẫu số
 * trong quyền người xem. LMS chưa kết nối: ghi "Chưa kết nối", không hiển thị đạt khoá học. Bản sửa trọng yếu tạo đợt xác nhận mới.
 * Nhân viên chỉ thấy trạng thái của chính mình.
 */
import * as React from "react";
import Link from "next/link";
import { BookOpenCheck, Plus, Users } from "lucide-react";
import { Button, Card, EmptyState, StatusBadge } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { DemoDataBadge, NoteBox, NotConnected, SimpleTable, StatTile } from "@/components/common";
import { RatioText, ReadingChip, type Ratio } from "@/components/g4-common";
import { CreateAssignmentModal, PeopleDrawer } from "@/components/g4-reading";
import { useApi, useUrlState } from "@/lib/api";
import { useOnline, useRealtime } from "@/lib/realtime";
import { dmy, dueHint, pct, timeOf } from "@/lib/format";
import { useSession } from "@/lib/session";

interface ReadingItem {
  id: string;
  code: string;
  title: string;
  document: { id: string; code: string; title: string };
  version: { id: string; label: string | null; state: string | null };
  due_at: string | null;
  mandatory: boolean;
  requires_assessment: boolean;
  assessment: { id: string; code: string; title: string; pass_score: number; max_attempts: number; state: string } | null;
  state: string;
  state_label: string;
  reason: string | null;
  supersedes: { id: string; code: string | null } | null;
  superseded_by: { id: string; code: string } | null;
  lms_sync_state: string;
  is_demo: boolean;
  created_at: string | null;
  stats: { assigned: number; opened: Ratio; acknowledged: Ratio; passed: Ratio; not_acknowledged: Ratio; definitions: Record<string, string> } | null;
  stats_hidden_reason: string | null;
  my: { state: string; state_label: string; opened_at: string | null; acknowledged_at: string | null; assessment: { attempts: number; best_score: number | null; passed: boolean | null } | null } | null;
}

interface ReadingData {
  items: ReadingItem[];
  manager: boolean;
  can_assign: boolean;
  lms: { status: string; label: string; sandbox: boolean; last_success_at: string | null; note: string | null };
}

const at = (iso: string | null) => (iso ? `${timeOf(iso)} ${dmy(iso)}` : null);

export default function ReadingPage() {
  const online = useOnline();
  const { session } = useSession();
  const now = session?.now ?? new Date().toISOString();
  const state = useApi<ReadingData>("/reading");
  useRealtime(["reading.updated"], () => state.reload());
  const [u, setU] = useUrlState({ a: "" });
  const [drawer, setDrawer] = React.useState(false);
  const [creating, setCreating] = React.useState(false);
  const items = state.data?.items ?? [];
  const sel = items.find((i) => i.id === u.a) ?? items.find((i) => i.state === "active") ?? items[0] ?? null;
  const manager = Boolean(state.data?.manager);
  return (
    <>
      <PageHeader
        code="M24"
        title="Xác nhận đã đọc và đào tạo"
        subtitle="Đối tượng · Theo quyền được cấp"
        badges={<DemoDataBadge show={items.some((i) => i.is_demo)} />}
        actions={<>
          {state.data?.can_assign ? <Button icon={<Plus className="h-4 w-4" />} disabledReason={!online ? "Đang ngoại tuyến" : null} onClick={() => setCreating(true)}>Tạo đợt đọc</Button> : null}
          <Button variant="primary" size="lg" className="w-full md:w-auto" icon={<Users className="h-4 w-4" />} disabledReason={!sel ? "Chưa có đợt đọc trong phạm vi" : !manager ? "Chỉ người có quyền báo cáo đào tạo xem danh sách người" : null} onClick={() => setDrawer(true)}>Xem người chưa hoàn tất</Button>
        </>}
      />
      <ApiState state={state}>
        {(d) => d.items.length === 0 ? (
          <EmptyState icon={<BookOpenCheck className="h-8 w-8" aria-hidden />} title="Chưa có đợt đọc trong phạm vi" description={d.manager ? "Tạo đợt đọc cho phiên bản hiện hành của tài liệu." : "Bạn chưa được giao đọc tài liệu nào."} />
        ) : (
          <div className="space-y-5">
            <MetaBar meta={state.meta} onRefresh={state.reload} />
            {d.items.length > 1 ? (
              <div className="flex flex-wrap gap-2" role="group" aria-label="Chọn đợt đọc">
                {d.items.map((i) => (
                  <button key={i.id} type="button" onClick={() => setU({ a: i.id })} aria-pressed={sel?.id === i.id} className={`inline-flex min-h-11 items-center gap-2 rounded-lg border px-3 text-sm font-semibold ${sel?.id === i.id ? "border-primary bg-primary-soft text-primary" : "border-border bg-surface text-navy"}`}>
                    {i.code} · {i.document.code} {i.version.label}
                    <StatusBadge tone={i.state === "active" ? "pending" : "neutral"}>{i.state_label}</StatusBadge>
                  </button>
                ))}
              </div>
            ) : null}
            {sel ? (
              <>
                {sel.superseded_by ? <NoteBox tone="warning">Đợt {sel.code} đã được thay bằng {sel.superseded_by.code} cho bản mới (thay đổi trọng yếu). Xác nhận của {sel.version.label} được giữ trong lịch sử.</NoteBox> : null}
                {sel.supersedes ? <NoteBox>{sel.reason ?? `Đợt mới thay ${sel.supersedes.code}`}.</NoteBox> : null}
                {manager && sel.stats ? (
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                    <StatTile label="Người được giao" value={sel.stats.assigned} hint={`Đợt ${sel.code}`} />
                    <StatTile label="Xác nhận đã đọc" value={`${sel.stats.acknowledged.n} / ${sel.stats.acknowledged.d}`} hint={`${pct(sel.stats.acknowledged.rate)} · đúng version`} tone="good" />
                    <StatTile label="Đạt kiểm tra" value={sel.stats.passed.n === null ? "Không yêu cầu" : `${sel.stats.passed.n} / ${sel.stats.passed.d}`} hint={sel.stats.passed.n === null ? sel.stats.passed.reason ?? "" : `${pct(sel.stats.passed.rate)} người được giao`} />
                    <StatTile label="Chưa xác nhận" value={sel.stats.not_acknowledged.n ?? 0} hint="Chưa tính đã đọc" tone={sel.stats.not_acknowledged.n ? "warn" : "neutral"} />
                  </div>
                ) : null}
                <Card title={manager ? "Theo dõi học và xác nhận riêng biệt" : "Đợt đọc của tôi"} subtitle={`${sel.title} · hạn ${sel.due_at ? at(sel.due_at) : "chưa đặt"}${sel.due_at && sel.state === "active" ? ` (${dueHint(sel.due_at, now)?.text ?? ""})` : ""}`}>
                  {manager && sel.stats ? (
                    <>
                      <div className="hidden md:block">
                        <SimpleTable head={["Nội dung", "Số lượng / phạm vi", "Kết quả"]} caption="Ba sự kiện độc lập của đợt đọc" rows={[
                          [`Đợt ${sel.code} · ${sel.document.title} ${sel.version.label ?? ""}`, `${sel.stats.assigned} người được giao`, sel.is_demo ? "Demo" : sel.state_label],
                          ["Đã mở tài liệu", <RatioText key="o" r={sel.stats.opened} showRate={false} />, <span key="o2" className="text-muted">{pct(sel.stats.opened.rate)} · không tính là đã đọc</span>],
                          ["Xác nhận đã đọc", <RatioText key="a" r={sel.stats.acknowledged} showRate={false} />, pct(sel.stats.acknowledged.rate)],
                          ["Đạt bài kiểm tra", <RatioText key="p" r={sel.stats.passed} showRate={false} />, sel.stats.passed.rate === null ? sel.stats.passed.reason : pct(sel.stats.passed.rate)],
                          ["Chưa xác nhận", <RatioText key="n" r={sel.stats.not_acknowledged} showRate={false} />, sel.stats.not_acknowledged.n ? "Cần nhắc" : "Đủ"]
                        ]} />
                      </div>
                      <dl className="space-y-3 md:hidden">
                        {[["Đã mở tài liệu", sel.stats.opened, "không tính là đã đọc"], ["Xác nhận đã đọc", sel.stats.acknowledged, "đúng version"], ["Đạt bài kiểm tra", sel.stats.passed, ""], ["Chưa xác nhận", sel.stats.not_acknowledged, "cần nhắc"]].map(([k, r, note]) => (
                          <div key={k as string} className="rounded-lg border border-border p-3"><dt className="text-sm text-muted">{k as string}</dt><dd className="text-lg font-bold text-navy"><RatioText r={r as Ratio} /></dd>{note ? <dd className="text-sm text-muted">{note as string}</dd> : null}</div>
                        ))}
                      </dl>
                    </>
                  ) : sel.my ? (
                    <dl className="grid gap-3 sm:grid-cols-3">
                      <div className="rounded-lg border border-border p-3"><dt className="text-sm text-muted">Đã mở</dt><dd className="font-semibold text-navy">{at(sel.my.opened_at) ?? "Chưa mở"}</dd></div>
                      <div className="rounded-lg border border-border p-3"><dt className="text-sm text-muted">Đã xác nhận</dt><dd className="font-semibold text-navy">{at(sel.my.acknowledged_at) ?? "Chưa xác nhận"}</dd></div>
                      <div className="rounded-lg border border-border p-3"><dt className="text-sm text-muted">Bài kiểm tra</dt><dd className="font-semibold text-navy">{!sel.my.assessment ? "Không yêu cầu" : sel.my.assessment.passed ? `Đạt (${sel.my.assessment.best_score})` : sel.my.assessment.attempts ? `Chưa đạt (${sel.my.assessment.best_score})` : "Chưa làm"}</dd></div>
                    </dl>
                  ) : <p className="text-sm text-muted">{sel.stats_hidden_reason}</p>}
                  {sel.my && sel.state === "active" ? <Link href={`/m/read/${sel.id}`} className="mt-4 inline-flex min-h-11 items-center rounded-lg bg-primary px-4 font-semibold text-white hover:bg-primary-strong">{sel.my.acknowledged_at ? "Xem lại tài liệu" : "Đọc và xác nhận"}</Link> : null}
                  <div className="mt-5"><NoteBox>Lượt mở tài liệu, xác nhận đã đọc và đạt bài kiểm tra là ba sự kiện độc lập. {sel.stats?.definitions?.passed ?? ""}</NoteBox></div>
                </Card>
              </>
            ) : null}
            <Card title="Các đợt đọc trong quyền">
              <ul className="divide-y divide-border">
                {d.items.map((i) => (
                  <li key={i.id} className="flex flex-col gap-1 py-3 md:flex-row md:items-center md:gap-4">
                    <button type="button" onClick={() => setU({ a: i.id })} className="min-h-11 text-left font-bold text-navy hover:text-primary md:w-28">{i.code}</button>
                    <div className="min-w-0 flex-1">
                      <p className="text-navy">{i.document.code} · {i.document.title} · {i.version.label}</p>
                      <p className="text-sm text-muted">Hạn {i.due_at ? at(i.due_at) : "chưa đặt"}{i.requires_assessment ? ` · bài kiểm tra ${i.assessment?.code ?? ""}` : " · không yêu cầu bài kiểm tra"}</p>
                    </div>
                    {i.stats ? <span className="text-sm text-navy md:w-56">Xác nhận <RatioText r={i.stats.acknowledged} /></span> : i.my ? <span className="md:w-56"><ReadingChip state={i.my.state} /></span> : null}
                    <StatusBadge tone={i.state === "active" ? "pending" : "neutral"}>{i.state_label}</StatusBadge>
                  </li>
                ))}
              </ul>
            </Card>
            <NotConnected what="LMS" sandbox={d.lms.sandbox} lastSync={d.lms.last_success_at} reason={d.lms.note} />
          </div>
        )}
      </ApiState>
      <PeopleDrawer assignmentId={sel?.id ?? null} open={drawer} onClose={() => setDrawer(false)} />
      <CreateAssignmentModal open={creating} onClose={() => setCreating(false)} onDone={(id) => { state.reload(); setU({ a: id }); }} />
    </>
  );
}
