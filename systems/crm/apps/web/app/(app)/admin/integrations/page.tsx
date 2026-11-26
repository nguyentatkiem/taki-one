"use client";
/**
 * M32 Kết nối và nhật ký hệ thống: Workspace, Ads, tài chính, đào tạo, webhook, hàng đợi lỗi, audit, sao lưu.
 * Kiểm tra kết nối là MÔ PHỎNG (không gọi bên ngoài); kết nối chưa có ghi "Chưa kết nối" + thời điểm đồng bộ cuối, không số giả.
 * Webhook xác minh chữ ký, chống replay và trùng; lỗi lưu hàng đợi có quyền xem và phát lại được kiểm soát.
 */
import * as React from "react";
import { PlugZap, RefreshCw } from "lucide-react";
import { Button, Card, Notice, StatusBadge, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { EmptyHint } from "@/components/common";
import { AlertsCard, AuditCard, BackupsCard, QueuesCard, WebhooksCard } from "@/components/g7-ops";
import { api, useAction, useApi } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";
import { dmy, timeOf } from "@/lib/format";

interface Integration {
  id: string; key: string; name: string; category: string; role_label: string; status: string; status_label: string; simulated: boolean; capabilities: Record<string, unknown>; has_secret: boolean;
  last_sync_at: string | null; last_error: string | null; last_error_at: string | null; affected_records: number; owner: { display_name: string } | null; note: string | null;
  last_check: { at: string; by: string | null; ok?: boolean; message?: string } | null;
  webhook: { source: string; failed: number; processed: number; last_received_at: string | null } | null;
}
interface TestResult { id: string; name: string; ok: boolean; state: string; message: string }

const TONE: Record<string, "success" | "warning" | "danger" | "neutral" | "info"> = { connected: "warning", not_connected: "neutral", evaluating: "info", error: "danger", disabled: "neutral" };
const at = (iso: string | null | undefined) => (iso ? `${timeOf(iso)} ${dmy(iso)}` : "Chưa có");

export default function IntegrationsPage() {
  const { can, canAny } = useSession();
  const toast = useToast();
  const allowed = canAny("admin.integrations", "audit.read", "webhook.replay");
  const st = useApi<Integration[]>(allowed ? "/admin/integrations" : null);
  const [results, setResults] = React.useState<Record<string, TestResult>>({});
  useRealtime(["integration.updated"], () => st.reload());
  const test = useAction(async (key: string, id: string) => {
    const r = await api.post<TestResult[]>(`/admin/integrations/${id}/test`, {}, key);
    setResults((x) => ({ ...x, ...Object.fromEntries(r.data.map((t) => [t.id, t])) }));
    const ok = r.data.filter((t) => t.ok).length;
    toast.push({ tone: ok === r.data.length ? "success" : "warning", title: `Kiểm tra ${r.data.length} kết nối: ${ok} phản hồi bình thường`, detail: "Kiểm tra mô phỏng, không gọi hệ thống bên ngoài" });
    st.reload();
  });
  if (!allowed) {
    return (
      <div className="mx-auto max-w-[1400px]">
        <PageHeader code="M32" title="Kết nối và nhật ký hệ thống" subtitle="Workspace · Theo quyền và phạm vi được cấp" />
        <Notice tone="warning" title="Bạn không có quyền xem kết nối và nhật ký">Quản trị kết nối thuộc quản trị kỹ thuật; nhật ký cần quyền xem audit.</Notice>
      </div>
    );
  }
  return (
    <div className="mx-auto max-w-[1440px]">
      <PageHeader
        code="M32"
        title="Kết nối và nhật ký hệ thống"
        subtitle="Workspace · Theo quyền và phạm vi được cấp"
        actions={<Button variant="primary" size="lg" icon={<PlugZap className="h-4 w-4" />} loading={test.pending} disabledReason={can("admin.integrations") ? null : "Cần quyền quản trị kết nối"} onClick={() => void test.run("all")}>Kiểm tra kết nối</Button>}
      />
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_400px]">
        <Card title="Kết nối hệ điều hành" subtitle="Trạng thái, đồng bộ cuối, lỗi và bản ghi bị ảnh hưởng">
          <ApiState state={st}>
            {(rows) => rows.length ? (
              <ul className="divide-y divide-border">
                {rows.map((i) => {
                  const r = results[i.id];
                  return (
                    <li key={i.id} className="flex flex-wrap items-start justify-between gap-3 py-3.5">
                      <div className="min-w-0 flex-1">
                        <p className="flex flex-wrap items-center gap-2"><span className="font-semibold text-navy">{i.name}</span><StatusBadge tone={TONE[i.status] ?? "neutral"}>{i.status === "connected" ? "Mô phỏng" : i.status_label}</StatusBadge></p>
                        <p className="text-sm text-text">{i.role_label}</p>
                        <p className="text-xs text-muted">
                          {i.status === "connected" ? `Đồng bộ cuối ${at(i.last_sync_at)}` : i.status === "not_connected" ? `Chưa kết nối${i.last_sync_at ? ` · đồng bộ cuối ${at(i.last_sync_at)}` : ""}` : i.status_label}
                          {i.affected_records ? ` · ${i.affected_records} bản ghi bị ảnh hưởng` : ""}
                          {i.owner ? ` · phụ trách ${i.owner.display_name}` : ""}
                        </p>
                        {i.last_error ? <p className="text-xs text-danger">Lỗi {at(i.last_error_at)}: {i.last_error}</p> : null}
                        {i.note ? <p className="text-xs text-muted">{i.note}</p> : null}
                        {i.webhook ? <p className="text-xs text-muted">Webhook {i.webhook.source}: {i.webhook.processed} đã xử lý · {i.webhook.failed} lỗi · nhận cuối {at(i.webhook.last_received_at)}</p> : null}
                        {r ? <p className={r.ok ? "text-xs text-success" : "text-xs text-warning"}>Vừa kiểm tra: {r.message}</p> : i.last_check ? <p className="text-xs text-muted">Kiểm tra gần nhất {at(i.last_check.at)}{i.last_check.message ? `: ${i.last_check.message}` : ""}</p> : null}
                      </div>
                      <Button size="sm" icon={<RefreshCw className="h-3.5 w-3.5" />} loading={test.pending} disabledReason={can("admin.integrations") ? null : "Cần quyền quản trị kết nối"} onClick={() => void test.run(i.id)}>Kiểm tra</Button>
                    </li>
                  );
                })}
              </ul>
            ) : <EmptyHint title="Chưa cấu hình kết nối" />}
          </ApiState>
          <Notice tone="info" className="mt-3">Kết nối "Mô phỏng" chỉ dùng cho dữ liệu demo; chưa phải kết nối thật với hệ thống bên ngoài. Bí mật lưu ở secret manager, không hiển thị.</Notice>
        </Card>
        <div className="space-y-5">
          <QueuesCard />
          <AlertsCard />
        </div>
      </div>
      <div className="mt-5 grid grid-cols-1 gap-5 xl:grid-cols-2">
        <WebhooksCard onChanged={() => st.reload()} />
        {canAny("admin.backup", "audit.read") ? <BackupsCard /> : null}
      </div>
      {can("audit.read") ? <div className="mt-5"><AuditCard /></div> : null}
      <div className="mt-4"><MetaBar meta={st.meta} onRefresh={st.reload} /></div>
    </div>
  );
}
