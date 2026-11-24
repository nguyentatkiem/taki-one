"use client";
/**
 * M31 · lưu giữ: giữ pháp lý, yêu cầu xoá (trạng thái phục vụ và bytes TÁCH BIỆT, AC38), thu hồi và job dọn có đối soát.
 * Thao tác cần xác nhận phạm vi ảnh hưởng + lý do; máy chủ kiểm quyền retention.manage và quyền đọc tài liệu.
 */
import * as React from "react";
import { Button, Card, Field, Select, StatusBadge, useToast } from "@taki/design-system";
import { ApiState } from "./page";
import { EmptyHint, NoteBox, RiskConfirm, TimeText, type MemberLite } from "./common";
import { api, useAction, useApi } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";

interface RetentionData {
  documents: { id: string; code: string; title: string; classification: string; classification_label: string; lifecycle: string; legal_hold: boolean; serving_blocked: boolean; version: number }[];
  legal_holds: { id: string; document: { id: string; code: string; title: string }; reason: string; active: boolean; placed_by: MemberLite | null; placed_at: string; released_by: MemberLite | null; released_at: string | null }[];
  deletion_requests: { id: string; code: string; document: { id: string; code: string; title: string }; reason: string; serving_state: string; serving_label: string; bytes_state: string; bytes_label: string; hold_id: string | null; requested_by: MemberLite | null; requested_at: string; purge_job: { code: string; state: string; items: { key: string; label: string; state: string; note?: string }[]; reconciliation: Record<string, unknown>; finished_at: string | null } | null }[];
  revocations: { id: string; code: string; document: { id: string; code: string; title: string }; kind: string; kind_label: string; reason: string; epoch: number; revoked_by: MemberLite | null; revoked_at: string; cleanup: { code: string; state: string; reconciliation: Record<string, unknown> } | null }[];
  can_manage: boolean;
  rules: string[];
}

const JOB_LABEL: Record<string, string> = { queued: "Chờ chạy", running: "Đang chạy", done: "Hoàn tất", partial: "Chưa hoàn tất (xem đối soát)", blocked_by_hold: "Bị chặn vì giữ pháp lý" };

type Op = "hold" | "release" | "delete";

export function RetentionPanel() {
  const toast = useToast();
  const state = useApi<RetentionData>("/admin/retention");
  useRealtime(["document.updated", "resync"], () => state.reload());
  const [docId, setDocId] = React.useState("");
  const [op, setOp] = React.useState<Op | null>(null);
  const act = useAction(async (key: string, kind: Op, id: string, reason: string) => {
    const path = kind === "hold" ? `/documents/${id}/legal-hold` : kind === "release" ? `/documents/${id}/legal-hold/release` : `/documents/${id}/delete-request`;
    return api.post<Record<string, any>>(path, { reason, acknowledge_impact: true }, key);
  });
  return (
    <ApiState state={state}>
      {(d) => {
        const doc = d.documents.find((x) => x.id === docId) ?? null;
        const activeHold = doc ? d.legal_holds.find((h) => h.document.id === doc.id && h.active) : null;
        const openDel = doc ? d.deletion_requests.find((x) => x.document.id === doc.id && x.serving_state === "hidden" && x.bytes_state !== "purged") : null;
        return (
          <div className="space-y-5">
            <Card title="Thao tác lưu giữ" subtitle="Thu hồi khỏi phục vụ, xoá mềm, xoá vật lý, giữ pháp lý và hết hạn bản sao lưu là các trạng thái tách biệt">
              <div className="grid grid-cols-1 gap-3 md:grid-cols-[2fr_auto_auto_auto] md:items-end">
                <Field label="Tài liệu (trong quyền đọc của bạn)" htmlFor="rt-doc">
                  <Select id="rt-doc" value={docId} onChange={(e) => setDocId(e.target.value)}>
                    <option value="">Chọn tài liệu</option>
                    {d.documents.map((x) => <option key={x.id} value={x.id}>{x.code} · {x.title}{x.legal_hold ? " (đang giữ pháp lý)" : ""}</option>)}
                  </Select>
                </Field>
                <Button disabledReason={!d.can_manage ? "Cần vai trò pháp chế / bảo vệ dữ liệu" : !doc ? "Chọn tài liệu" : activeHold ? "Tài liệu đang được giữ pháp lý" : null} onClick={() => setOp("hold")}>Đặt giữ pháp lý</Button>
                <Button disabledReason={!d.can_manage ? "Cần vai trò pháp chế / bảo vệ dữ liệu" : !doc ? "Chọn tài liệu" : !activeHold ? "Tài liệu không có giữ pháp lý" : null} onClick={() => setOp("release")}>Gỡ giữ</Button>
                <Button variant="danger" disabledReason={!d.can_manage ? "Cần vai trò pháp chế / bảo vệ dữ liệu" : !doc ? "Chọn tài liệu" : openDel ? `Đã có yêu cầu xoá ${openDel.code}` : null} onClick={() => setOp("delete")}>Yêu cầu xoá</Button>
              </div>
              <ul className="mt-4 space-y-1 text-xs text-muted">{d.rules.map((r) => <li key={r}>• {r}</li>)}</ul>
            </Card>

            <Card title="Yêu cầu xoá" subtitle="Trạng thái phục vụ và trạng thái bytes ghi riêng">
              {d.deletion_requests.length ? (
                <ul className="divide-y divide-border">
                  {d.deletion_requests.map((x) => (
                    <li key={x.id} className="py-3 text-sm">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-navy">{x.code} · {x.document.code} {x.document.title}</span>
                        <StatusBadge tone={x.serving_state === "hidden" ? "danger" : "success"}>Phục vụ: {x.serving_label}</StatusBadge>
                        <StatusBadge tone={x.bytes_state === "held" ? "warning" : x.bytes_state === "purged" ? "neutral" : "pending"}>Bytes: {x.bytes_label}</StatusBadge>
                      </div>
                      <p className="mt-1 text-muted">{x.reason} · {x.requested_by?.display_name ?? "Không rõ"} · <TimeText iso={x.requested_at} /></p>
                      {x.purge_job ? (
                        <div className="mt-2 rounded-md bg-subtle px-3 py-2 text-xs">
                          <p className="font-semibold text-navy">Job xoá vật lý {x.purge_job.code}: {JOB_LABEL[x.purge_job.state] ?? x.purge_job.state}</p>
                          <ul className="mt-1 grid grid-cols-1 gap-0.5 md:grid-cols-2">{x.purge_job.items.map((i) => <li key={i.key}>{i.label}: {i.state === "done" ? "xong" : i.state === "none" ? "không có" : i.state === "pending" ? "chưa xong" : "chờ"}{i.note ? ` (${i.note})` : ""}</li>)}</ul>
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : <EmptyHint title="Chưa có yêu cầu xoá trong phạm vi" />}
            </Card>

            <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
              <Card title="Giữ pháp lý">
                {d.legal_holds.length ? (
                  <ul className="divide-y divide-border text-sm">
                    {d.legal_holds.map((h) => (
                      <li key={h.id} className="py-2.5">
                        <div className="flex flex-wrap items-center gap-2"><span className="font-semibold text-navy">{h.document.code} · {h.document.title}</span><StatusBadge tone={h.active ? "warning" : "neutral"}>{h.active ? "Đang giữ" : "Đã gỡ"}</StatusBadge></div>
                        <p className="text-muted">{h.reason} · {h.placed_by?.display_name ?? ""} · <TimeText iso={h.placed_at} /></p>
                      </li>
                    ))}
                  </ul>
                ) : <EmptyHint title="Không có giữ pháp lý trong phạm vi" />}
              </Card>
              <Card title="Thu hồi khỏi phục vụ" subtitle="Nhật ký thu hồi chặn cổng phục vụ trước khi dọn chỉ mục">
                {d.revocations.length ? (
                  <ul className="divide-y divide-border text-sm">
                    {d.revocations.map((r) => (
                      <li key={r.id} className="py-2.5">
                        <div className="flex flex-wrap items-center gap-2"><span className="font-semibold text-navy">{r.code} · {r.document.code}</span><StatusBadge tone="danger">{r.kind_label}</StatusBadge>{r.cleanup ? <StatusBadge tone={r.cleanup.state === "done" ? "success" : "pending"}>Dọn {r.cleanup.code}: {JOB_LABEL[r.cleanup.state] ?? r.cleanup.state}</StatusBadge> : null}</div>
                        <p className="text-muted">{r.reason} · epoch {r.epoch} · <TimeText iso={r.revoked_at} /></p>
                      </li>
                    ))}
                  </ul>
                ) : <EmptyHint title="Chưa có thu hồi trong phạm vi" />}
              </Card>
            </div>
            <NoteBox>Bản sao lưu cũ hết hạn theo chính sách sao lưu; khôi phục luôn áp lại nhật ký thu hồi nên tài liệu đã ẩn không quay lại phục vụ.</NoteBox>

            <RiskConfirm
              open={Boolean(op && doc)}
              onClose={() => setOp(null)}
              title={op === "hold" ? "Đặt giữ pháp lý" : op === "release" ? "Gỡ giữ pháp lý" : "Yêu cầu xoá tài liệu"}
              tone={op === "delete" ? "danger" : "primary"}
              requireReason
              loading={act.pending}
              items={doc ? [
                { label: "Tài liệu", value: `${doc.code} · ${doc.title}` },
                { label: "Mức bảo mật", value: doc.classification_label },
                { label: "Giữ pháp lý", value: activeHold ? "Đang giữ" : "Không" },
                ...(op === "delete" ? [
                  { label: "Phục vụ", value: "Ẩn ngay khỏi tìm kiếm, hỏi AI, gói agent và link tải (tăng epoch quyền)" },
                  { label: "Bytes", value: activeHold ? "Giữ nguyên theo giữ pháp lý, KHÔNG xoá" : "Lên lịch xoá vật lý; job kiểm giữ pháp lý ngay trước khi xoá" }
                ] : op === "hold" ? [{ label: "Ảnh hưởng", value: "Chặn mọi xoá vật lý đang lên lịch cho tài liệu này" }] : [{ label: "Ảnh hưởng", value: "Bytes giữ nguyên; muốn xoá cần yêu cầu xoá mới có lý do" }])
              ] : []}
              onConfirm={async (reason) => {
                if (!op || !doc) return;
                const r = await act.run(op, doc.id, reason);
                if (r) {
                  setOp(null);
                  toast.push({ tone: "success", title: op === "delete" ? `Đã ghi ${r.data.code}: ${r.data.serving_label.toLowerCase()}` : op === "hold" ? "Đã đặt giữ pháp lý" : "Đã gỡ giữ pháp lý", detail: op === "delete" ? `Bytes: ${r.data.bytes_label}` : undefined });
                  state.reload();
                }
              }}
            />
          </div>
        );
      }}
    </ApiState>
  );
}
