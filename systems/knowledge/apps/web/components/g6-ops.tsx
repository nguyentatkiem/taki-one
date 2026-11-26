"use client";
/**
 * M31 · vận hành: runbook (tắt AI retrieval, dừng kết nối, đóng/mở traffic, chặn xuất), sao lưu và diễn tập khôi phục (AC39).
 * Thao tác nguy hiểm: xác nhận phạm vi ảnh hưởng + lý do + xác thực lại. Diễn tập ghi từng bước; chỉ ghi số đo được, không tuyên bố đạt RPO/RTO.
 */
import * as React from "react";
import { DatabaseBackup, History, Power } from "lucide-react";
import { Button, Card, Drawer, Notice, StatusBadge, useToast } from "@taki/design-system";
import { ApiState } from "./page";
import { EmptyHint, NoteBox, RiskConfirm, TimeText, useStepUp, type MemberLite } from "./common";
import { api, useAction, useApi } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";

interface OpsData {
  flags: { key: string; label: string; enabled: boolean; reason: string | null; changed_by: MemberLite | null; changed_at: string | null; impact_if_toggled: string }[];
  backups: { id: string; code: string; tables: string[]; row_count: number; journal_seq: number; note: string | null; created_by: MemberLite | null; created_at: string; checksum: string | null; size_bytes: number | null; object_present: boolean }[];
  drills: { id: string; code: string; backup_code: string | null; state: string; traffic_opened: boolean; rpo_measured_minutes: number | null; rto_measured_seconds: number | null; started_by: MemberLite | null; started_at: string; finished_at: string | null; reason: string | null; journal_entries_applied: number | null }[];
  journal: { entries: number; last_seq: number | null; note: string };
  epoch: { epoch: number; changed_at: string | null } | null;
  targets: { rpo_minutes: number | null; rto_seconds: number | null; note: string };
  capabilities: { ops: boolean; step_up_required: boolean };
}

interface Preview { backup: { id: string; code: string; created_at: string; row_count: number; journal_seq: number; object_present: boolean }; age_minutes: number; journal_after_backup: { seq: number; kind: string; code: string | null; document_code: string | null; grant_id: string | null }[]; traffic_open: boolean; impact: string[] }

interface DrillResult { id: string; code: string; state: string; traffic_opened: boolean; failure: string | null; steps: { key: string; label: string; state: string; started_at: string; duration_ms: number; detail: Record<string, unknown>; note?: string | null }[]; measured: { rpo_minutes: number | null; rto_seconds: number | null; note: string } }

const DRILL_STATE: Record<string, { label: string; tone: "success" | "danger" | "pending" }> = { verified: { label: "Các bước kiểm đạt", tone: "success" }, failed: { label: "Dừng, giữ đóng traffic", tone: "danger" }, running: { label: "Đang chạy", tone: "pending" } };

function stepSummary(key: string, d: Record<string, any>): string {
  switch (key) {
    case "restore_tables": return `Khôi phục ${Object.values((d.restored_rows ?? {}) as Record<string, number>).reduce((a, b) => a + b, 0)} dòng; bỏ ${Object.values((d.removed_newer_rows ?? {}) as Record<string, number>).reduce((a, b) => a + b, 0)} dòng mới hơn bản sao lưu`;
    case "apply_journal": return `${d.entries_after_backup ?? 0} mục mới hơn bản sao lưu; áp lại ${d.document_revocations_applied ?? 0} thu hồi tài liệu, ${d.grants_revoked_again ?? 0} grant; epoch ${d.epoch_after ?? ""}`;
    case "verify_pointers": return `${d.pointers_checked ?? 0} con trỏ; ${(d.issues ?? []).length} vấn đề`;
    case "rebuild_index": return `${d.serving ?? 0} thế hệ đang phục vụ; ${(d.failed ?? []).length} lỗi; chunk lạc ${d.stray_chunks ?? 0}`;
    case "verify_gate": return `${d.revoked_documents_checked ?? 0} tài liệu thu hồi được kiểm; ${(d.leaks ?? []).length} rò rỉ`;
    case "verify_backup": return d.problem ? String(d.problem) : `Checksum khớp (${String(d.checksum ?? "").slice(0, 19)}…)`;
    default: return d.traffic ? `Traffic: ${d.traffic === "open" ? "mở" : "đóng"}` : "";
  }
}

export function DrillSteps({ r }: { r: DrillResult }) {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2"><span className="font-bold text-navy">{r.code}</span><StatusBadge tone={DRILL_STATE[r.state]?.tone ?? "pending"}>{DRILL_STATE[r.state]?.label ?? r.state}</StatusBadge><StatusBadge tone={r.traffic_opened ? "success" : "danger"}>{r.traffic_opened ? "Đã mở traffic" : "Traffic đang đóng"}</StatusBadge></div>
      {r.failure ? <Notice tone="danger" title="Diễn tập dừng">{r.failure}</Notice> : null}
      <ol className="space-y-2">
        {r.steps.map((s, i) => (
          <li key={s.key} className="rounded-lg border border-border px-3 py-2 text-sm">
            <div className="flex flex-wrap items-center gap-2"><span className="font-semibold text-navy">{i + 1}. {s.label}</span><StatusBadge tone={s.state === "done" ? "success" : s.state === "failed" ? "danger" : "neutral"}>{s.state === "done" ? "Xong" : s.state === "failed" ? "Lỗi" : "Bỏ qua"}</StatusBadge><span className="text-xs text-muted">{s.duration_ms} ms</span></div>
            <p className="mt-0.5 text-muted">{stepSummary(s.key, s.detail as Record<string, any>)}</p>
            {s.note ? <p className="mt-0.5 text-xs text-warning">{s.note}</p> : null}
          </li>
        ))}
      </ol>
      <dl className="grid grid-cols-2 gap-3 rounded-lg bg-subtle p-3 text-sm">
        <div><dt className="text-muted">RPO đo được</dt><dd className="font-semibold text-navy">{r.measured.rpo_minutes ?? "Chưa đo"} phút</dd></div>
        <div><dt className="text-muted">RTO đo được</dt><dd className="font-semibold text-navy">{r.measured.rto_seconds ?? "Chưa đo"} giây</dd></div>
      </dl>
      <p className="text-xs text-muted">{r.measured.note}</p>
    </div>
  );
}

export function OpsPanel() {
  const toast = useToast();
  const state = useApi<OpsData>("/admin/ops");
  useRealtime(["integration.updated", "resync"], () => state.reload());
  const step = useStepUp();
  const [flag, setFlag] = React.useState<OpsData["flags"][number] | null>(null);
  const [preview, setPreview] = React.useState<Preview | null>(null);
  const [result, setResult] = React.useState<DrillResult | null>(null);
  const [previewErr, setPreviewErr] = React.useState<string | null>(null);
  const toggle = useAction(async (key: string, k: string, enabled: boolean, reason: string) => api.post<{ impact: string; integrations_affected: number }>(`/admin/flags/${k}`, { enabled, reason, acknowledge_impact: true }, key));
  const backup = useAction(async (key: string) => api.post<{ code: string; row_count: number; journal_seq: number }>("/admin/backups", { note: "Tạo từ màn Quyền, bảo mật và nhật ký" }, key));
  const drill = useAction(async (key: string, backupId: string, reason: string) => api.post<DrillResult>("/admin/restore-drills", { backup_id: backupId, reason, acknowledge_impact: true }, key));
  const openPreview = async (id: string) => {
    setPreviewErr(null);
    try {
      setPreview((await api.get<Preview>(`/admin/restore-drills/preview?backup_id=${encodeURIComponent(id)}`)).data);
    } catch (e) {
      setPreviewErr((e as Error).message);
    }
  };
  const openDrill = async (id: string) => {
    try {
      setResult((await api.get<DrillResult>(`/admin/restore-drills/${encodeURIComponent(id)}`)).data);
    } catch (e) {
      toast.push({ tone: "danger", title: (e as Error).message });
    }
  };
  return (
    <ApiState state={state}>
      {(d) => {
        const noOps = d.capabilities.ops ? null : "Chỉ admin kỹ thuật thực hiện runbook";
        return (
          <div className="space-y-5">
            <Card title="Runbook vận hành" subtitle="Mỗi thao tác cần xác nhận phạm vi ảnh hưởng, lý do và xác thực lại" icon={<Power className="h-5 w-5" />}>
              <ul className="divide-y divide-border">
                {d.flags.map((f) => (
                  <li key={f.key} className="flex flex-col gap-2 py-3 md:flex-row md:items-center md:justify-between">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2"><span className="font-semibold text-navy">{f.label}</span><StatusBadge tone={f.enabled ? "success" : "danger"}>{f.enabled ? "Đang bật" : "Đang tắt"}</StatusBadge></div>
                      <p className="text-xs text-muted">{f.changed_at ? <>Đổi lần cuối <TimeText iso={f.changed_at} /> bởi {f.changed_by?.display_name ?? "hệ thống"}{f.reason ? ` · ${f.reason}` : ""}</> : "Chưa thay đổi"}</p>
                    </div>
                    <Button variant={f.enabled ? "danger" : "primary"} size="sm" disabledReason={noOps} onClick={() => (d.capabilities.step_up_required ? step.ensure(() => setFlag(f)) : setFlag(f))}>{f.enabled ? "Tắt" : "Mở lại"}</Button>
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-xs text-muted">Nhật ký thu hồi ngoài DB: {d.journal.entries} mục{d.journal.last_seq ? ` (số thứ tự cuối ${d.journal.last_seq})` : ""}. {d.journal.note}.</p>
            </Card>

            <Card title="Sao lưu" icon={<DatabaseBackup className="h-5 w-5" />} actions={<Button variant="primary" size="sm" loading={backup.pending} disabledReason={noOps} onClick={async () => { const r = await backup.run(); if (r) { toast.push({ tone: "success", title: `Đã tạo ${r.data.code}`, detail: `${r.data.row_count} dòng · mốc nhật ký ${r.data.journal_seq}` }); state.reload(); } }}>Tạo bản sao lưu</Button>}>
              {d.backups.length ? (
                <ul className="divide-y divide-border text-sm">
                  {d.backups.map((b) => (
                    <li key={b.id} className="flex flex-col gap-2 py-3 md:flex-row md:items-center md:justify-between">
                      <div>
                        <p className="font-semibold text-navy">{b.code} · <TimeText iso={b.created_at} /></p>
                        <p className="text-xs text-muted">{b.row_count} dòng · {b.tables.length} bảng · mốc nhật ký {b.journal_seq} · {b.object_present ? "object có trong kho" : "THIẾU object"}{b.checksum ? ` · ${b.checksum.slice(0, 19)}…` : ""}</p>
                      </div>
                      <Button size="sm" disabledReason={noOps ?? (!b.object_present ? "Không còn object sao lưu" : null)} onClick={() => step.ensure(() => openPreview(b.id))}>Diễn tập khôi phục</Button>
                    </li>
                  ))}
                </ul>
              ) : <EmptyHint title="Chưa có bản sao lưu" description="Tạo bản sao lưu trước khi diễn tập khôi phục." />}
              {previewErr ? <p className="mt-2 text-sm text-danger">{previewErr}</p> : null}
            </Card>

            <Card title="Diễn tập khôi phục" icon={<History className="h-5 w-5" />} subtitle={d.targets.note}>
              {d.drills.length ? (
                <ul className="divide-y divide-border text-sm">
                  {d.drills.map((x) => (
                    <li key={x.id} className="flex flex-col gap-2 py-3 md:flex-row md:items-center md:justify-between">
                      <div>
                        <div className="flex flex-wrap items-center gap-2"><span className="font-semibold text-navy">{x.code}</span><StatusBadge tone={DRILL_STATE[x.state]?.tone ?? "pending"}>{DRILL_STATE[x.state]?.label ?? x.state}</StatusBadge></div>
                        <p className="text-xs text-muted">Từ {x.backup_code ?? "bản sao lưu"} · <TimeText iso={x.started_at} /> · RPO đo {x.rpo_measured_minutes ?? "chưa đo"} phút · RTO đo {x.rto_measured_seconds ?? "chưa đo"} giây · {x.journal_entries_applied ?? 0} mục nhật ký áp lại</p>
                      </div>
                      <Button size="sm" variant="ghost" onClick={() => openDrill(x.id)}>Xem từng bước</Button>
                    </li>
                  ))}
                </ul>
              ) : <EmptyHint title="Chưa có lần diễn tập nào" description="Chưa đo RPO/RTO; không ghi đạt khi chưa thử." />}
            </Card>
            <NoteBox>Khôi phục: đóng traffic → khôi phục bảng từ bản sao lưu → áp nhật ký thu hồi mới nhất → kiểm con trỏ hiện hành → dựng lại chỉ mục đúng thế hệ → kiểm cổng phục vụ → mới mở traffic.</NoteBox>

            <RiskConfirm
              open={Boolean(flag)}
              onClose={() => setFlag(null)}
              title={flag ? `${flag.enabled ? "Tắt" : "Mở lại"} ${flag.label}` : ""}
              tone={flag?.enabled ? "danger" : "primary"}
              requireReason
              loading={toggle.pending}
              items={flag ? [{ label: "Cờ", value: flag.label }, { label: "Trạng thái mới", value: flag.enabled ? "Tắt" : "Bật" }, { label: "Phạm vi ảnh hưởng", value: flag.impact_if_toggled }] : []}
              onConfirm={async (reason) => {
                if (!flag) return;
                const r = await toggle.run(flag.key, !flag.enabled, reason);
                if (r) { setFlag(null); toast.push({ tone: "success", title: `${flag.label}: ${flag.enabled ? "đã tắt" : "đã mở"}`, detail: r.data.integrations_affected ? `${r.data.integrations_affected} kết nối bị ảnh hưởng` : r.data.impact }); state.reload(); }
              }}
            />
            <RiskConfirm
              open={Boolean(preview)}
              onClose={() => setPreview(null)}
              title={preview ? `Diễn tập khôi phục từ ${preview.backup.code}` : ""}
              tone="danger"
              requireReason
              confirmLabel="Bắt đầu khôi phục"
              loading={drill.pending}
              items={preview ? [
                { label: "Bản sao lưu", value: `${preview.backup.code} · ${preview.backup.row_count} dòng · cách đây ${preview.age_minutes} phút` },
                { label: "Nhật ký áp lại", value: preview.journal_after_backup.length ? preview.journal_after_backup.map((e) => e.code ?? (e.kind === "acl_grant_revoked" ? "thu hồi grant" : e.kind)).join(", ") : "Không có mục mới hơn bản sao lưu" },
                { label: "Traffic", value: preview.traffic_open ? "Sẽ đóng trong lúc khôi phục" : "Đang đóng" }
              ] : []}
              note={preview ? <ul className="space-y-1 text-xs text-muted">{preview.impact.map((i) => <li key={i}>• {i}</li>)}</ul> : null}
              onConfirm={async (reason) => {
                if (!preview) return;
                const r = await drill.run(preview.backup.id, reason);
                if (r) { setPreview(null); setResult(r.data); toast.push({ tone: r.data.state === "verified" ? "success" : "danger", title: r.data.state === "verified" ? `${r.data.code}: các bước kiểm đạt, đã mở traffic` : `${r.data.code}: dừng, giữ đóng traffic` }); state.reload(); }
              }}
            />
            <Drawer open={Boolean(result)} onClose={() => setResult(null)} title="Kết quả diễn tập khôi phục" width={620}>
              {result ? <DrillSteps r={result} /> : null}
            </Drawer>
            {step.dialog}
          </div>
        );
      }}
    </ApiState>
  );
}
