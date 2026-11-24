"use client";
/**
 * M36 Checklist công việc (điện thoại): lượt chạy, bước, bằng chứng, trạng thái. Lưu nháp checklist KHÁC hoàn thành bước;
 * dữ liệu cũ (revision lệch) hoặc thiếu bằng chứng chặn hoàn tất. "Mở bước tiếp" hoàn tất bước hiện tại rồi mở bước sau.
 * Ngoại tuyến: chỉ giữ ghi chú nháp trên máy (theo chính sách), không xếp hàng lệnh.
 */
import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Card, Field, Textarea } from "@taki/design-system";
import { ApiState, PageHeader } from "@/components/page";
import { DemoDataBadge, useOfflineDraft } from "@/components/common";
import { ExternalChip, OfflineNote, RunStateChip, type RunDetail } from "@/components/g4-common";
import { StepWorkPanel } from "@/components/g4-run";
import { useApi } from "@/lib/api";
import { useOnline, useRealtime } from "@/lib/realtime";

export default function MobileChecklistPage() {
  const { id } = useParams<{ id: string }>();
  const online = useOnline();
  const state = useApi<RunDetail>(`/runs/${id}`);
  useRealtime(["run.updated"], (e) => { if (!e.data?.id || e.data.id === state.data?.run.id) state.reload(); });
  const [note, setNote, clearNote] = useOfflineDraft(`m36:${id}`);
  return (
    <div className="mx-auto max-w-md">
      <PageHeader code="M36" title="Checklist công việc" subtitle="Nguồn rõ · Phiên bản đúng · Đúng quyền" />
      <ApiState state={state}>
        {(data) => {
          const cur = data.current;
          const missing = cur ? [...cur.missing_checklist.map((m) => m.label), ...cur.missing_evidence.map((m) => m.label)] : [];
          return (
            <div className="space-y-4 text-base">
              <OfflineNote online={online} what="lưu nháp, hoàn tất bước" />
              <Card className="rounded-2xl">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <h2 className="text-xl font-bold text-navy">{data.run.code} · Checklist {data.pinned.version_label}</h2>
                  <RunStateChip state={data.run.state} />
                </div>
                <p className="mt-1 text-muted">{data.pinned.code} · {cur ? cur.step_title : data.run.outcome_label ?? "Không còn bước"}</p>
                {cur ? <p className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted">Việc Workspace <ExternalChip state={cur.external_state} /> {data.workspace.label}</p> : null}
                <DemoDataBadge show={data.run.is_demo} />
                <div className="mt-4">
                  <StepWorkPanel data={data} onChanged={state.reload} mobile />
                </div>
              </Card>
              {missing.length ? (
                <div role="status" className="rounded-xl border border-warning/40 bg-warning-soft px-4 py-3 text-warning">Còn thiếu {missing.map((m) => m.toLowerCase()).join(", ")}. Lưu nháp trước khi bổ sung bằng chứng; dấu tích không thay bằng chứng.</div>
              ) : null}
              <Card className="rounded-2xl">
                <Field label="Ghi chú nháp (chỉ lưu trên máy này)" htmlFor="m36-note" hint="Không chứa dữ liệu liên hệ của khách; không tự gửi khi có mạng">
                  <Textarea id="m36-note" rows={3} className="text-base" value={note} onChange={(e) => setNote(e.target.value)} />
                </Field>
                {note ? <button type="button" onClick={clearNote} className="mt-2 min-h-11 text-sm font-semibold text-primary">Xoá ghi chú nháp</button> : null}
              </Card>
              <Link href={`/runs/${data.run.id}`} className="flex min-h-12 items-center justify-center rounded-xl border border-border bg-surface font-semibold text-primary">Xem chi tiết lượt chạy</Link>
            </div>
          );
        }}
      </ApiState>
    </div>
  );
}
