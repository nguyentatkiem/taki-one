"use client";
/**
 * Xuất dữ liệu (hợp đồng "G7 → xuất dữ liệu", AC29): quyền riêng data.export + xác thực lại; job chạy với quyền TẠI LÚC CHẠY;
 * link tải ngắn hạn, khi tải máy chủ kiểm tra lại quyền và loại bản ghi đã mất quyền.
 * ExportButton dùng được ở danh sách lead/khách/cơ hội của nhóm khác (ẩn nếu thiếu quyền data.export).
 */
import * as React from "react";
import { Download, FileDown, Link2, RefreshCw } from "lucide-react";
import { Button, Card, Field, Notice, Select, StatusBadge, useToast } from "@taki/design-system";
import { ApiState } from "@/components/page";
import { EmptyHint, useStepUp } from "@/components/common";
import { api, useAction, useApi } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";
import { dmy, timeOf } from "@/lib/format";

export interface ExportRow { id: string; kind: string; kind_label: string; filters: Record<string, string>; status: string; row_count: number | null; excluded_count: number | null; scope: string | null; expires_at: string | null; download_count: number; created_at: string; finished_at: string | null; error: string | null; download_url: string | null }

const STATUS: Record<string, { label: string; tone: "success" | "warning" | "danger" | "neutral" | "info" }> = { queued: { label: "Chờ chạy", tone: "info" }, running: { label: "Đang chạy", tone: "info" }, ready: { label: "Sẵn sàng tải", tone: "success" }, failed: { label: "Lỗi", tone: "danger" }, expired: { label: "Link hết hạn", tone: "neutral" }, revoked: { label: "Đã thu hồi", tone: "neutral" } };
const SCOPE: Record<string, string> = { own: "bản ghi được giao/chia sẻ", team: "đội phụ trách", tenant: "toàn doanh nghiệp được cấp", shared_only: "được chia sẻ", none: "không có quyền nội dung" };

/** Nút "Xuất" cho danh sách: tạo job xuất theo bộ lọc hiện tại (máy chủ áp quyền tại lúc chạy). */
export function ExportButton({ kind, filters = {}, label = "Xuất" }: { kind: "leads" | "customers" | "opportunities"; filters?: Record<string, string>; label?: string }) {
  const { can } = useSession();
  const toast = useToast();
  const stepUp = useStepUp();
  const act = useAction(async (key: string) => {
    const r = await api.post<{ export_id: string }>("/exports", { kind, filters }, key);
    toast.push({ tone: "success", title: "Đã tạo yêu cầu xuất", detail: "Tệp chỉ gồm bản ghi bạn có quyền tại lúc chạy; xem ở Quản trị > Vai trò > Xuất dữ liệu" });
    return r.data;
  });
  if (!can("data.export")) return null;
  return (
    <>
      <Button icon={<FileDown className="h-4 w-4" />} loading={act.pending} onClick={() => stepUp.ensure(() => void act.run())}>{label}</Button>
      {stepUp.dialog}
    </>
  );
}

export function ExportsPanel() {
  const { can } = useSession();
  const toast = useToast();
  const stepUp = useStepUp();
  const st = useApi<ExportRow[]>("/exports", { pollMs: 5000 });
  const [kind, setKind] = React.useState<"leads" | "customers" | "opportunities">("customers");
  useRealtime(["export.updated"], () => st.reload());
  const create = useAction(async (key: string) => {
    await api.post("/exports", { kind, filters: {} }, key);
    toast.push({ tone: "success", title: "Đã tạo yêu cầu xuất", detail: "Job chạy nền với quyền của bạn tại lúc chạy" });
    st.reload();
  });
  const relink = useAction(async (key: string, id: string) => {
    await api.post(`/exports/${id}/link`, {}, key);
    toast.push({ tone: "success", title: "Đã cấp link tải mới" });
    st.reload();
  });
  if (!can("data.export")) return <Notice tone="warning" title="Bạn chưa có quyền xuất dữ liệu">Xuất dữ liệu là quyền riêng, có audit người xuất, phạm vi và số dòng.</Notice>;
  return (
    <Card title="Xuất dữ liệu" subtitle="Chỉ bản ghi có quyền tại lúc chạy · link tải ngắn hạn · có audit">
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <Field label="Loại dữ liệu" htmlFor="g7-export-kind" className="w-56">
          <Select id="g7-export-kind" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
            <option value="customers">Khách hàng</option>
            <option value="opportunities">Cơ hội</option>
            <option value="leads">Lead</option>
          </Select>
        </Field>
        <Button variant="primary" icon={<FileDown className="h-4 w-4" />} loading={create.pending} onClick={() => stepUp.ensure(() => void create.run())}>Tạo tệp xuất</Button>
      </div>
      <ApiState state={st} skeletonRows={3}>
        {(rows) => rows.length ? (
          <ul className="divide-y divide-border">
            {rows.map((r) => {
              const s = STATUS[r.status] ?? { label: r.status, tone: "neutral" as const };
              return (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-2 font-semibold text-navy">{r.kind_label}<StatusBadge tone={s.tone}>{s.label}</StatusBadge></p>
                    <p className="text-sm text-muted">
                      {timeOf(r.created_at)} {dmy(r.created_at)}
                      {r.row_count !== null ? ` · ${r.row_count} dòng` : ""}
                      {r.scope ? ` · phạm vi ${SCOPE[r.scope] ?? r.scope}` : ""}
                      {r.expires_at && r.status === "ready" ? ` · link hết hạn ${timeOf(r.expires_at)}` : ""}
                      {` · đã tải ${r.download_count} lần`}
                    </p>
                    {r.error ? <p className="text-sm text-danger">{r.error}</p> : null}
                  </div>
                  <div className="flex gap-2">
                    {r.download_url ? <a href={r.download_url} className="inline-flex h-10 items-center gap-2 rounded-md border border-border-strong bg-surface px-4 text-sm font-semibold text-navy hover:bg-subtle"><Download className="h-4 w-4" aria-hidden />Tải CSV</a> : null}
                    <Button size="sm" icon={r.status === "expired" ? <Link2 className="h-3.5 w-3.5" /> : <RefreshCw className="h-3.5 w-3.5" />} loading={relink.pending} disabledReason={r.status !== "expired" ? (r.status === "ready" ? "Link còn hạn" : "Tệp chưa sẵn sàng") : null} onClick={() => stepUp.ensure(() => void relink.run(r.id))}>Cấp link mới</Button>
                  </div>
                </li>
              );
            })}
          </ul>
        ) : <EmptyHint title="Chưa có tệp xuất" description="Tạo tệp xuất; khi tải, máy chủ kiểm tra lại quyền và loại bản ghi đã mất quyền." />}
      </ApiState>
      {stepUp.dialog}
    </Card>
  );
}
