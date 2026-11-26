"use client";
/**
 * M32 Kết nối và đồng bộ: Google Drive / SharePoint, Workspace, CRM / App 05, People, LMS, Agent Runtime, Web. Chiều đồng bộ, watermark,
 * lỗi, quyền, thu hồi. Chưa cấu hình ghi "Chưa kết nối" kèm nhãn mô phỏng; secret không bao giờ hiển thị. Tạm dừng/tiếp tục theo runbook.
 */
import * as React from "react";
import { useRouter } from "next/navigation";
import { KeyRound, PlugZap, Settings2 } from "lucide-react";
import { Button, Card, Drawer, KeyValue, Notice, StatusBadge, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { EmptyHint, NoteBox, RiskConfirm, TimeText, type MemberLite } from "@/components/common";
import { api, useAction, useApi } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";

interface Integration {
  id: string;
  kind: string;
  name: string;
  direction: string;
  purpose: string;
  status: string;
  status_label: string;
  connection_label: string;
  is_simulated: boolean;
  provider_name: string | null;
  secret_configured: boolean;
  secret_note: string;
  sandbox_enabled: boolean;
  capabilities: Record<string, boolean>;
  watermark: string | null;
  watermark_note: string;
  last_success_at: string | null;
  last_error: string | null;
  owner: MemberLite | null;
  note: string | null;
  permissions: string | null;
  revocation: string | null;
  paused: { at: string | null; by: MemberLite | null; reason: string | null; by_flag: boolean; from_status: string | null } | null;
  version: number;
  updated_at: string | null;
  sources: { total: number; access_lost: number; items: { id: string; remote_file_id: string; remote_revision: string; remote_title: string; access_state: string; document_code: string; last_synced_revision: string | null; last_synced_at: string | null; has_candidate: boolean; last_error: string | null }[] };
  recent_calls: { operation: string; outcome: string; error: string | null; at: string | null }[] | null;
}
interface Data { items: Integration[]; connectors_flag: boolean; can_manage: boolean; note: string }

function statusTone(i: Integration): "warning" | "neutral" | "success" | "danger" | "info" {
  if (i.status === "paused") return "warning";
  if (i.status === "connected") return "success";
  if (i.status === "error" || i.status === "degraded") return "danger";
  return "neutral";
}

export default function IntegrationsPage() {
  const toast = useToast();
  const router = useRouter();
  const state = useApi<Data>("/admin/integrations");
  useRealtime(["integration.updated", "resync"], () => state.reload());
  const [selected, setSelected] = React.useState<string | null>(null);
  const [op, setOp] = React.useState<"pause" | "resume" | null>(null);
  const act = useAction(async (key: string, kind: string, o: "pause" | "resume", version: number, reason: string) => api.post<{ status_label: string }>(`/admin/integrations/${kind}/${o}`, { reason, expected_version: version }, key));
  const items = state.data?.items ?? [];
  const cur = items.find((i) => i.kind === selected) ?? null;
  return (
    <div>
      <PageHeader
        code="M32"
        title="Kết nối và đồng bộ"
        subtitle="Nguồn · Theo quyền được cấp"
        actions={
          <>
            <Button size="lg" className="w-full md:w-auto" icon={<KeyRound className="h-4 w-4" />} onClick={() => router.push("/admin/permissions")}>Quyền và nhật ký</Button>
            <Button variant="primary" size="lg" className="w-full md:w-auto md:min-w-[260px]" icon={<Settings2 className="h-4 w-4" />} disabledReason={items.length ? null : "Đang tải danh sách kết nối"} onClick={() => setSelected(selected ?? items[0]?.kind ?? null)}>Xem cấu hình kết nối</Button>
          </>
        }
      />
      <ApiState state={state} skeletonRows={6}>
        {(d) => (
          <div className="space-y-5">
            {!d.connectors_flag ? <Notice tone="danger" title="Runbook đang dừng toàn bộ kết nối">Mọi lời gọi ra ngoài bị chặn cho tới khi admin kỹ thuật mở lại cờ Kết nối.</Notice> : null}
            <Card title="Nội dung và tình trạng hiện tại" bodyClassName="p-0">
              {d.items.length ? (
                <>
                  <div className="hidden overflow-x-auto md:block">
                    <table className="w-full text-left text-sm">
                      <thead><tr className="bg-table-head text-muted"><th className="px-5 py-3">Nội dung</th><th className="px-5 py-3">Phiên bản / phạm vi</th><th className="px-5 py-3">Trạng thái</th><th className="px-5 py-3"><span className="sr-only">Thao tác</span></th></tr></thead>
                      <tbody className="divide-y divide-border">
                        {d.items.map((i) => (
                          <tr key={i.id}>
                            <td className="px-5 py-4"><span className="font-semibold text-navy">{i.name}</span><span className="block text-xs text-muted">{i.direction}</span></td>
                            <td className="px-5 py-4 text-navy">{i.purpose}<span className="block text-xs text-muted">Watermark: {i.watermark ?? "chưa có"}{i.last_error ? ` · Lỗi: ${i.last_error}` : ""}</span></td>
                            <td className="px-5 py-4"><StatusBadge tone={statusTone(i)}>{i.status === "paused" ? "Tạm dừng" : i.connection_label}</StatusBadge></td>
                            <td className="px-5 py-4 text-right"><Button size="sm" variant="ghost" onClick={() => setSelected(i.kind)}>Xem cấu hình</Button></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <ul className="divide-y divide-border md:hidden">
                    {d.items.map((i) => (
                      <li key={i.id}>
                        <button type="button" onClick={() => setSelected(i.kind)} className="flex min-h-[64px] w-full items-center justify-between gap-3 px-4 py-3 text-left">
                          <span className="min-w-0"><span className="block font-semibold text-navy">{i.name}</span><span className="block text-sm text-muted">{i.purpose}</span></span>
                          <StatusBadge tone={statusTone(i)}>{i.status === "paused" ? "Tạm dừng" : i.status_label}</StatusBadge>
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              ) : <EmptyHint icon={<PlugZap className="h-6 w-6" />} title="Chưa có kết nối nào được khai báo" />}
            </Card>
            <NoteBox>{d.note}</NoteBox>
            <MetaBar meta={state.meta} onRefresh={state.reload} label="Trạng thái tính lúc" />
          </div>
        )}
      </ApiState>

      <Drawer
        open={Boolean(cur)}
        onClose={() => setSelected(null)}
        title={cur ? `Cấu hình: ${cur.name}` : ""}
        width={600}
        footer={cur ? (
          cur.status === "paused"
            ? <Button variant="primary" disabledReason={!state.data?.can_manage ? "Chỉ admin kỹ thuật thao tác kết nối" : cur.paused?.by_flag && !state.data?.connectors_flag ? "Runbook đang dừng toàn bộ kết nối" : null} onClick={() => setOp("resume")}>Tiếp tục kết nối</Button>
            : <Button variant="warning" disabledReason={!state.data?.can_manage ? "Chỉ admin kỹ thuật thao tác kết nối" : null} onClick={() => setOp("pause")}>Tạm dừng kết nối</Button>
        ) : null}
      >
        {cur ? (
          <div className="space-y-4">
            <div className="flex flex-wrap gap-2"><StatusBadge tone={statusTone(cur)}>{cur.status_label}</StatusBadge>{cur.is_simulated ? <StatusBadge tone="info">Đang dùng mô phỏng, không phải kết nối thật</StatusBadge> : null}</div>
            <KeyValue items={[
              { label: "Chiều đồng bộ", value: cur.direction },
              { label: "Mục đích", value: cur.purpose },
              { label: "Nhà cung cấp", value: cur.provider_name ?? "Chưa chọn" },
              { label: "Bí mật", value: cur.secret_note },
              { label: "Watermark", value: `${cur.watermark ?? "Chưa có"} · ${cur.watermark_note}` },
              { label: "Đồng bộ thành công cuối", value: cur.last_success_at ? <TimeText iso={cur.last_success_at} /> : "Chưa từng" },
              { label: "Lỗi gần nhất", value: cur.last_error ?? "Không có" },
              { label: "Quyền", value: cur.permissions ?? "Chưa mô tả" },
              { label: "Thu hồi", value: cur.revocation ?? "Chưa mô tả" },
              { label: "Người phụ trách", value: cur.owner?.display_name ?? "Chưa gán" },
              { label: "Khả năng", value: Object.keys(cur.capabilities ?? {}).filter((k) => cur.capabilities[k]).join(", ") || "Chưa khai báo" }
            ]} />
            {cur.paused ? <Notice tone="warning" title="Đang tạm dừng">{cur.paused.by_flag ? "Bị runbook dừng toàn bộ kết nối. " : ""}{cur.paused.reason ?? ""} · {cur.paused.by?.display_name ?? ""} · <TimeText iso={cur.paused.at} /></Notice> : null}
            <section>
              <h3 className="mb-1 font-bold text-navy">Nguồn đồng bộ ({cur.sources.total}{cur.sources.access_lost ? `, ${cur.sources.access_lost} mất quyền` : ""})</h3>
              {cur.sources.items.length ? (
                <ul className="divide-y divide-border text-sm">
                  {cur.sources.items.map((s) => <li key={s.id} className="py-2"><span className="font-semibold text-navy">{s.remote_title}</span><span className="block text-xs text-muted">{s.remote_file_id} · bản {s.remote_revision} · đã đồng bộ {s.last_synced_revision ?? "chưa"} · {s.document_code} · {s.access_state === "ok" ? "còn quyền" : "MẤT QUYỀN: chặn phục vụ"}{s.has_candidate ? " · có bản ứng viên chờ duyệt" : ""}</span></li>)}
                </ul>
              ) : <p className="text-sm text-muted">{cur.sources.total ? "Có nguồn nhưng thuộc tài liệu ngoài quyền đọc của bạn" : "Chưa có nguồn đồng bộ"}</p>}
            </section>
            {cur.recent_calls ? (
              <section>
                <h3 className="mb-1 font-bold text-navy">Lời gọi gần đây (mô phỏng)</h3>
                {cur.recent_calls.length ? <ul className="space-y-1 text-sm">{cur.recent_calls.map((c, k) => <li key={k} className="flex flex-wrap gap-2"><span className="text-navy">{c.operation}</span><StatusBadge tone={c.outcome === "ok" || c.outcome === "lookup_found" ? "success" : c.outcome === "timeout" ? "warning" : "danger"}>{c.outcome}</StatusBadge><span className="text-xs text-muted"><TimeText iso={c.at} /></span></li>)}</ul> : <p className="text-sm text-muted">Chưa có lời gọi</p>}
              </section>
            ) : null}
            {cur.note ? <NoteBox>{cur.note}</NoteBox> : null}
          </div>
        ) : null}
      </Drawer>
      <RiskConfirm
        open={Boolean(op && cur)}
        onClose={() => setOp(null)}
        title={op === "pause" ? "Tạm dừng kết nối" : "Tiếp tục kết nối"}
        tone={op === "pause" ? "danger" : "primary"}
        requireReason
        loading={act.pending}
        items={cur ? [
          { label: "Kết nối", value: cur.name },
          { label: "Trạng thái hiện tại", value: cur.status_label },
          { label: "Sau thao tác", value: op === "pause" ? "Tạm dừng: mọi lời gọi qua kết nối này bị chặn" : `Trở về ${cur.paused?.from_status === "not_connected" || !cur.paused?.from_status ? "Chưa kết nối (không tự thành đã kết nối)" : cur.paused.from_status}` }
        ] : []}
        onConfirm={async (reason) => {
          if (!cur || !op) return;
          const r = await act.run(cur.kind, op, cur.version, reason);
          if (r) { setOp(null); toast.push({ tone: "success", title: `${cur.name}: ${r.data.status_label}` }); state.reload(); }
        }}
      />
    </div>
  );
}
