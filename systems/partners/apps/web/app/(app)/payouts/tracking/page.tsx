"use client";
/**
 * M26 · Theo dõi kết quả chi trả: 4 thẻ số (Đã chi xác minh, đợt chưa gửi, Đang gửi, Chưa rõ kết quả), bảng "Theo dõi nguồn thanh toán"
 * (Tham chiếu | Đối tác | Số tiền | Tình trạng), thẻ "Khi có lệnh chưa rõ kết quả". Nút chính "Đối chiếu trạng thái" (tra cứu App 05
 * theo external_ref). Timeout không retry trả tiền mù: gửi lại luôn tra cứu trước; dòng thành công không gửi lại.
 */
import * as React from "react";
import Link from "next/link";
import { RefreshCw, RotateCcw, Search } from "lucide-react";
import { Button, Notice, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { Money, NotConnected, RiskConfirm, SimpleTable, StatTile, TimeText } from "@/components/common";
import { ActionError, G5Card, LINE_TONE, Tag, useOfflineReason, type Gate } from "@/components/g5-ui";
import { api, useAction, useApi } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";

interface Attempt { code: string; payout_line_id: string | null; external_ref: string; provider_ref: string | null; status: string; status_label: string; gross_minor: string; deductions_minor: string | null; fees_minor: string | null; net_minor: string | null; partner_code: string; batch_code: string | null; created_at: string; result_at: string | null; note: string | null }
interface Line { id: string; status: string; status_label: string; external_ref: string | null; gross_minor: string; net_minor: string | null; attempts: number; source_version: number; last_error: string | null; version: number; updated_at: string; partner_code: string; batch_code: string; batch_state: string }
interface Pending { id: string; code: string; state: string; state_label: string; gross_minor: string; net_minor: string | null; partners: string[] | null }
interface Tracking {
  metrics: { paid_verified_gross_minor: string; paid_verified_net_minor: string; paid_verified_partners: string[]; pending_batches: Pending[]; sending_count: number; unknown_count: number; failed_count: number };
  attempts: Attempt[];
  lines: Line[];
  integration: { status: string; sandbox: boolean; last_success_at: string | null } | null;
  can: { query: Gate; retry: Gate; simulate: Gate };
}

export default function PayoutTrackingPage() {
  const toast = useToast();
  const state = useApi<Tracking>("/payout-tracking");
  const offline = useOfflineReason();
  const [retry, setRetry] = React.useState<Line | null>(null);
  useRealtime(["payout.updated"], () => state.reload());
  const queryAll = useAction(async (key: string) => {
    const lines = (state.data?.lines ?? []).filter((l) => l.external_ref && ["sent", "processing", "unknown"].includes(l.status));
    let changed = 0;
    for (const [i, l] of lines.entries()) {
      const r = await api.post<{ status: string; lookup: { found: boolean } }>(`/payout-lines/${l.id}/query`, {}, `${key}-${i}`);
      if (r.data.status.toLowerCase() !== l.status) changed++;
    }
    toast.push({ tone: "info", title: `Đã tra cứu ${lines.length} dòng theo external_ref`, detail: changed ? `${changed} dòng cập nhật trạng thái` : "Không có thay đổi" });
    state.reload();
  }, { silent: true });
  const queryOne = useAction(async (key: string, l: Line) => {
    const r = await api.post<{ status: string; lookup: { found: boolean; external_state: string | null } }>(`/payout-lines/${l.id}/query`, {}, key);
    toast.push({ tone: "info", title: `${l.external_ref}: ${r.data.lookup.found ? `App 05 có (${r.data.lookup.external_state})` : "App 05 chưa nhận"}`, detail: `Trạng thái dòng: ${r.data.status}` });
    state.reload();
  }, { silent: true });
  const doRetry = useAction(async (key: string) => {
    const l = retry!;
    const r = await api.post<{ status: string; result: { action: string } }>(`/payout-lines/${l.id}/retry`, { expected_version: l.version }, key);
    const a = r.data.result.action;
    toast.push({ tone: "success", title: a === "reconciled_without_resend" ? "App 05 đã có yêu cầu: không tạo lệnh mới" : a === "resent_same_external_ref" ? "Gửi lại cùng external_ref" : "Tạo lần gửi mới sau thất bại chắc chắn", detail: `Trạng thái: ${r.data.status}` });
    setRetry(null);
    state.reload();
  }, { silent: true });
  const simulate = useAction(async (key: string, l: Line, status: "succeeded" | "failed") => {
    await api.post("/sandbox/app05/payout-result", { external_ref: l.external_ref, status }, key);
    toast.push({ tone: "info", title: `Mô phỏng App 05 gửi callback có chữ ký: ${status === "succeeded" ? "thành công" : "thất bại"}`, detail: "Xử lý nền; Đã chi chỉ ghi khi kết quả khớp số tiền" });
    setTimeout(() => state.reload(), 1200);
  }, { silent: true });
  const err = queryAll.error ?? queryOne.error ?? doRetry.error ?? simulate.error;
  return (
    <div>
      <PageHeader
        code="M26"
        title="Theo dõi kết quả chi trả"
        subtitle="External ref · Theo phạm vi được cấp"
        breadcrumb={[{ href: "/payouts", label: "Chi trả" }, { href: "/payouts/tracking", label: "Theo dõi kết quả" }]}
        actions={<Button variant="primary" size="lg" icon={<RefreshCw className="h-4 w-4" />} loading={queryAll.pending} onClick={() => queryAll.run()} disabledReason={!state.data ? "Đang tải" : offline ?? (!state.data.can.query.allowed ? state.data.can.query.reason : state.data.lines.some((l) => ["sent", "processing", "unknown"].includes(l.status)) ? null : "Không có dòng đang chờ kết quả")} className="w-full md:w-64">Đối chiếu trạng thái</Button>}
      />
      <ApiState state={state}>
        {(d) => {
          const first = d.metrics.pending_batches[0] ?? null;
          const rows = [
            ...d.attempts.map((a) => [a.code, a.partner_code, a.net_minor === null ? <span key="n">Net chưa xác định</span> : <Money key="n" minor={a.net_minor} />, <Tag key="s" tone={a.status === "demo_confirmed" || a.status === "succeeded" ? "success" : LINE_TONE[a.status] ?? "neutral"}>{a.status_label}</Tag>]),
            ...d.metrics.pending_batches.map((b) => [<Link key="c" href={`/payouts/${b.code}`} className="text-primary hover:underline">{b.code}</Link>, (b.partners ?? []).join(" và "), b.net_minor === null ? <span key="n">Net chưa xác định</span> : <Money key="n" minor={b.net_minor} />, <Tag key="s" tone="warning">Chưa gửi</Tag>])
          ];
          return (
            <div className="space-y-5">
              <MetaBar meta={state.meta} onRefresh={state.reload} />
              {d.integration && d.integration.status !== "connected" ? <NotConnected what="App 05" sandbox={d.integration.sandbox} lastSync={d.integration.last_success_at} reason="Lệnh chi đi qua adapter mô phỏng trong ứng dụng; không chuyển tiền thật." /> : null}
              <ActionError error={err} onReload={() => { queryAll.setError(null); queryOne.setError(null); doRetry.setError(null); simulate.setError(null); state.reload(); }} />
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
                <StatTile label="Đã chi xác minh" value={<Money minor={d.metrics.paid_verified_gross_minor} />} hint={d.metrics.paid_verified_partners.length ? `Khoản đã xác minh của ${d.metrics.paid_verified_partners.join(", ")}` : "Chưa có khoản xác minh"} tone="good" />
                <StatTile label={first ? first.code : "Đợt chưa gửi"} value={first ? first.state_label.split(",")[0] : "Không có"} hint={first ? "Chưa gửi App 05" : "Không có đợt chi chờ gửi"} href={first ? `/payouts/${first.code}` : undefined} />
                <StatTile label="Đang gửi" value={d.metrics.sending_count} hint="Theo dữ liệu hiện tại" />
                <StatTile label="Chưa rõ kết quả" value={d.metrics.unknown_count} hint="Không tạo giao dịch giả" tone={d.metrics.unknown_count ? "warn" : "neutral"} />
              </div>
              <G5Card title="Theo dõi nguồn thanh toán">
                {rows.length ? <SimpleTable caption="Theo dõi nguồn thanh toán" head={["Tham chiếu", "Đối tác", "Số tiền", "Tình trạng"]} rows={rows} /> : <p className="text-sm text-muted">Chưa có lệnh chi nào trong phạm vi.</p>}
              </G5Card>
              <G5Card title="Khi có lệnh chưa rõ kết quả">
                <p className="text-lg font-bold text-navy">Giữ khoản reserved → truy vấn theo external_ref → xác minh trước khi thử lại</p>
                <p className="mt-2 text-sm text-muted">Không dùng phản hồi HTTP hoặc nút bấm thành công để ghi Đã chi.</p>
              </G5Card>
              <G5Card title="Dòng chi đang xử lý" subtitle="Đã gửi, đang xử lý, chưa rõ kết quả hoặc thất bại chắc chắn">
                {d.lines.length ? (
                  <ul className="space-y-3">
                    {d.lines.map((l) => (
                      <li key={l.id} className="rounded-lg border border-border p-4">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="font-bold text-navy">{l.batch_code} · {l.partner_code}</p>
                          <Tag tone={LINE_TONE[l.status] ?? "neutral"}>{l.status_label}</Tag>
                        </div>
                        <p className="mt-1 break-all font-mono text-sm text-navy">{l.external_ref ?? "Chưa có external_ref"}</p>
                        <p className="mt-1 text-sm text-muted">Gross <Money minor={l.gross_minor} /> · Net <Money minor={l.net_minor} /> · lần gửi {l.attempts} · phiên bản nguồn v{l.source_version} · cập nhật <TimeText iso={l.updated_at} /></p>
                        {l.last_error ? <p className="mt-1 text-sm text-warning">{l.last_error}</p> : null}
                        <div className="mt-3 flex flex-wrap gap-2">
                          <Button size="sm" icon={<Search className="h-4 w-4" />} loading={queryOne.pending} onClick={() => queryOne.run(l)} disabledReason={offline ?? (!d.can.query.allowed ? d.can.query.reason : l.external_ref && l.status !== "failed" ? null : "Dòng không chờ kết quả")}>Tra cứu App 05</Button>
                          <Button size="sm" icon={<RotateCcw className="h-4 w-4" />} onClick={() => setRetry(l)} disabledReason={offline ?? (!d.can.retry.allowed ? d.can.retry.reason : ["unknown", "failed"].includes(l.status) ? null : "Chỉ gửi lại dòng chưa rõ (sau tra cứu) hoặc thất bại chắc chắn")}>Gửi lại</Button>
                          {d.can.simulate.allowed && ["sent", "processing", "unknown"].includes(l.status) ? (
                            <>
                              <Button size="sm" variant="ghost" onClick={() => simulate.run(l, "succeeded")} disabledReason={offline}>Mô phỏng App 05: thành công</Button>
                              <Button size="sm" variant="ghost" onClick={() => simulate.run(l, "failed")} disabledReason={offline}>Mô phỏng App 05: thất bại</Button>
                            </>
                          ) : null}
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : <p className="text-sm text-muted">Không có dòng chi đang chờ kết quả.</p>}
              </G5Card>
              <RiskConfirm
                open={Boolean(retry)}
                onClose={() => setRetry(null)}
                onConfirm={() => doRetry.run()}
                loading={doRetry.pending}
                title="Gửi lại dòng chi"
                confirmLabel={retry?.status === "failed" ? "Tạo lần gửi mới" : "Tra cứu rồi xử lý"}
                items={retry ? [{ label: "Dòng", value: `${retry.batch_code} · ${retry.partner_code}` }, { label: "External ref", value: retry.external_ref ?? "Chưa có" }, { label: "Gross / Net", value: <span><Money minor={retry.gross_minor} /> / <Money minor={retry.net_minor} /></span> }, { label: "Trạng thái", value: retry.status_label }] : []}
                note={<Notice tone="info">{retry?.status === "failed" ? "App 05 đã xác nhận thất bại: hệ thống tra cứu lại mã cũ, giữ lại số dư và tạo external_ref mới cho lần gửi này. Dòng đã thành công không bị gửi lại." : "Hệ thống tra cứu theo external_ref trước. App 05 đã nhận thì chỉ đối chiếu, không tạo lệnh mới; chưa nhận thì gửi lại với CÙNG external_ref."}</Notice>}
              />
            </div>
          );
        }}
      </ApiState>
    </div>
  );
}
