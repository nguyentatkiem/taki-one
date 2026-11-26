"use client";
/**
 * M35 Đọc và xác nhận SOP (điện thoại): nguồn, phiên bản, nội dung ĐÚNG phiên bản được giao (đọc qua API đợt đọc, kiểm quyền),
 * đợt giao. "Xác nhận đã đọc" chỉ cho phiên bản đang hiển thị và đợt còn hiệu lực. Mở trang tạo sự kiện xem, KHÔNG phải xác nhận.
 * Ngoại tuyến: không xếp hàng xác nhận, không tự phát lại trên bản mới.
 */
import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { CheckCircle2 } from "lucide-react";
import { Button, Card, StatusBadge, useToast } from "@taki/design-system";
import { ApiState, PageHeader } from "@/components/page";
import { NoteBox, VersionConflict } from "@/components/common";
import { OfflineNote, PlainDoc } from "@/components/g4-common";
import { QuizCard, type AssignmentDetail } from "@/components/g4-reading";
import { api, newIdempotencyKey, useAction, useApi } from "@/lib/api";
import { useOnline, useRealtime } from "@/lib/realtime";
import { dmy, timeOf } from "@/lib/format";

const at = (iso: string | null) => (iso ? `${timeOf(iso)} ${dmy(iso)}` : "");

export default function MobileReadPage() {
  const { id } = useParams<{ id: string }>();
  const toast = useToast();
  const online = useOnline();
  const state = useApi<AssignmentDetail>(`/reading-assignments/${id}?content=1&channel=mobile`);
  useRealtime(["reading.updated"], (e) => { if (e.data?.id === state.data?.assignment.id) state.reload(); });
  const [conflict, setConflict] = React.useState<string | null>(null);
  const ack = useAction(async (key: string, versionId: string) => api.post<{ already: boolean; acknowledged_at: string; note?: string }>(`/reading-assignments/${id}/ack`, { document_version_id: versionId, nonce: newIdempotencyKey("ack"), channel: "mobile" }, key), { silent: true });
  React.useEffect(() => {
    const e = ack.error;
    if (!e) return;
    if (e.code === "VERSION_CONFLICT" || e.code === "CONFLICT") setConflict(e.message);
    else toast.push({ tone: "danger", title: e.message, detail: e.code });
  }, [ack.error, toast]);
  const d = state.data;
  return (
    <div className="mx-auto max-w-md">
      <PageHeader code="M35" title="Đọc và xác nhận SOP" subtitle="Nguồn rõ · Phiên bản đúng · Đúng quyền" />
      <ApiState state={state}>
        {(data) => (
          <div className="space-y-4 text-base">
            <OfflineNote online={online} what="xác nhận đã đọc" />
            {conflict ? <VersionConflict message={`${conflict}. Xác nhận chưa được ghi.`} onReload={() => { setConflict(null); state.reload(); }} /> : null}
            {data.version && !data.version.is_current ? (
              <div role="alert" className="rounded-lg border border-warning/40 bg-warning-soft px-4 py-3 text-warning">
                Phiên bản {data.version.label} không còn hiện hành.{data.assignment.superseded_by ? <> Đã có đợt <Link href={`/m/read/${data.assignment.superseded_by.id}`} className="font-semibold underline">{data.assignment.superseded_by.code}</Link> cho bản mới.</> : null}
              </div>
            ) : null}
            <Card className="rounded-2xl">
              <h2 className="text-xl font-bold text-navy">{data.document.title} · {data.version?.label ?? ""}</h2>
              <p className="mt-2"><StatusBadge tone={data.version?.is_current ? "success" : "warning"}>{data.document.code} · {data.version?.is_current ? "Hiện hành" : "Không còn hiện hành"}</StatusBadge></p>
              <div className="mt-4">
                {data.content ? <PlainDoc text={data.content} /> : <p className="text-muted">{state.meta?.warnings?.[0] ?? "Không hiển thị nội dung"}</p>}
              </div>
              <p className="mt-3 text-sm text-muted">{data.content_note}</p>
            </Card>
            <Card className="rounded-2xl">
              <dl className="space-y-2">
                <div className="flex justify-between gap-3"><dt className="text-muted">Đợt giao</dt><dd className="font-semibold text-navy">{data.assignment.code} · {data.assignment.state_label}</dd></div>
                <div className="flex justify-between gap-3"><dt className="text-muted">Hạn</dt><dd className="font-semibold text-navy">{data.assignment.due_at ? at(data.assignment.due_at) : "Chưa đặt"}</dd></div>
                <div className="flex justify-between gap-3"><dt className="text-muted">Tình trạng</dt><dd className="font-semibold text-navy">{data.my?.acknowledged_at ? `Đã xác nhận ${at(data.my.acknowledged_at)}` : data.my ? "Chưa xác nhận" : "Không thuộc đợt"}</dd></div>
              </dl>
              {data.history.length ? (
                <div className="mt-3 border-t border-border pt-3">
                  <p className="text-sm font-semibold text-navy">Lịch sử xác nhận của bạn</p>
                  <ul className="mt-1 space-y-1 text-sm text-muted">{data.history.map((h) => <li key={`${h.assignment_id}-${h.version_id}`}>{h.assignment_code} · {h.version_label} · {at(h.acknowledged_at)}</li>)}</ul>
                </div>
              ) : null}
            </Card>
            <NoteBox>Xác nhận áp dụng cho đúng bản {data.version?.label ?? ""} đang đọc. Không thay thế bài kiểm tra.</NoteBox>
            {data.my?.acknowledged_at ? (
              <p className="flex min-h-12 items-center justify-center gap-2 rounded-xl border border-success/30 bg-success-soft px-4 font-semibold text-success"><CheckCircle2 className="h-5 w-5" aria-hidden />Đã xác nhận đọc {data.version?.label}</p>
            ) : (
              <Button variant="primary" size="lg" className="min-h-12 w-full text-base" loading={ack.pending} disabledReason={!online ? "Đang ngoại tuyến: không xếp hàng xác nhận, có mạng hãy tải lại rồi xác nhận" : !data.version || !data.content ? "Chưa hiển thị nội dung bản được giao" : data.can_ack.reason} onClick={async () => {
                const r = await ack.run(data.version!.id);
                if (r) { toast.push({ tone: "success", title: r.data.already ? "Bạn đã xác nhận trước đó" : "Đã xác nhận đã đọc", detail: "Xác nhận không thay bài kiểm tra" }); state.reload(); }
              }}>Xác nhận đã đọc</Button>
            )}
            {data.assessment && data.my?.acknowledged_at ? <QuizCard detail={data} online={online} onDone={state.reload} /> : data.assessment ? <p className="text-sm text-muted">Bài kiểm tra {data.assessment.code} mở sau khi xác nhận đọc; đây là sự kiện riêng.</p> : null}
          </div>
        )}
      </ApiState>
    </div>
  );
}
