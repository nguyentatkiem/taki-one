"use client";
/**
 * M24 · Lập đợt chi trả: thẻ trái "PB-001 · Đợt chi nháp" (bảng Đối tác | Gross đề nghị | Tình trạng + tổng gross, khấu trừ/phí/bù trừ,
 * net dự kiến, reserved), thẻ phải "Điều kiện chi" (hộp vàng CHƯA THỂ GỬI CHI + 3 mục). Nút chính "Kiểm tra điều kiện".
 * Batch nháp KHÔNG giữ số dư; gửi duyệt mới reserve nguyên tử và chốt hash. Khấu trừ chưa xác nhận → không gửi được.
 */
import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ClipboardCheck, Send, XCircle } from "lucide-react";
import { Button, Notice, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { HashText, Money, RiskConfirm } from "@/components/common";
import { ApprovalHistory, BatchLinesCard, BatchSummaryCard } from "@/components/g5-batch";
import { ActionError, DotItems, G5Card, LinkButton, WarnBox, useOfflineReason, type BatchView } from "@/components/g5-ui";
import { api, useAction, useApi } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";

export default function PayoutBatchPage() {
  const { code } = useParams<{ code: string }>();
  const toast = useToast();
  const state = useApi<BatchView>(`/payout-batches/${encodeURIComponent(code)}`);
  const [mode, setMode] = React.useState<"submit" | "cancel" | null>(null);
  const offline = useOfflineReason();
  useRealtime(["payout.updated"], () => state.reload());
  const check = useAction(async (key: string) => {
    const r = await api.post<BatchView>(`/payout-batches/${state.data!.id}/check`, { expected_version: state.data!.version }, key);
    state.setData(r.data);
    toast.push(r.data.blocking.length ? { tone: "warning", title: "Chưa đủ điều kiện gửi duyệt", detail: `${r.data.blocking.length} mục cần xử lý` } : { tone: "success", title: "Đủ điều kiện gửi duyệt" });
  }, { silent: true });
  const act = useAction(async (key: string, reason: string) => {
    const b = state.data!;
    if (mode === "submit") {
      const r = await api.post<BatchView & { approval_code: string }>(`/payout-batches/${b.id}/submit`, { expected_hash: b.submit_hash, profile_versions: Object.fromEntries(b.lines.filter((l) => !["succeeded", "cancelled"].includes(l.status)).map((l) => [l.partner.code, l.current_profile_version ?? 0])) }, key);
      toast.push({ tone: "success", title: `Đã gửi duyệt ${b.code} (${r.data.approval_code})`, detail: "Số dư đã giữ nguyên tử; người duyệt độc lập xem đúng hash" });
      state.setData(r.data);
    } else if (mode === "cancel") {
      const r = await api.post<BatchView>(`/payout-batches/${b.id}/cancel`, { expected_version: b.version, reason }, key);
      toast.push({ tone: "success", title: `Đã huỷ ${b.code}`, detail: "Số đã giữ (nếu có) được giải phóng" });
      state.setData(r.data);
    }
    setMode(null);
  }, { silent: true });
  const b = state.data;
  return (
    <div>
      <PageHeader
        code="M24"
        title="Lập đợt chi trả"
        subtitle="Khoản đủ chi · Theo phạm vi được cấp"
        breadcrumb={[{ href: "/payouts", label: "Chi trả" }, { href: `/payouts/${code}`, label: code }]}
        actions={<Button variant="primary" size="lg" icon={<ClipboardCheck className="h-4 w-4" />} loading={check.pending} disabledReason={!b ? "Đang tải" : offline ?? (b.can.check.allowed ? null : b.can.check.reason)} onClick={() => check.run()} className="w-full md:w-64">Kiểm tra điều kiện</Button>}
      />
      <ApiState state={state}>
        {(b) => {
          const itemBlocks = b.submit_blocking.filter((x) => ["item_on_hold", "available_changed", "below_minimum", "line_hold", "statement_disputed", "statement_superseded", "net_negative"].includes(x.code));
          const profBlocks = b.submit_blocking.filter((x) => x.code.startsWith("profile_"));
          const cfgBlocks = b.submit_blocking.filter((x) => !x.line_id);
          return (
            <div className="space-y-5">
              <MetaBar meta={state.meta} onRefresh={state.reload} />
              {b.approval_invalidated_reason ? <Notice tone="warning" title="Phê duyệt cũ đã hết hiệu lực">{b.approval_invalidated_reason}. Gửi duyệt lại sau khi đủ điều kiện.</Notice> : null}
              {b.historical ? <Notice tone="info" title="Bản ghi lịch sử mẫu">Gross và net đã chốt theo chứng cứ mẫu; không dùng làm khấu trừ mặc định cho đợt chi mới.</Notice> : null}
              <ActionError error={check.error ?? act.error} onReload={() => { check.setError(null); act.setError(null); state.reload(); }} />
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
                <BatchSummaryCard b={b} />
                <G5Card title="Điều kiện chi">
                  {b.submit_blocking.length && ["draft", "ready", "in_review"].includes(b.state) ? (
                    <WarnBox title="Chưa thể gửi chi">Cần xác nhận khấu trừ, điều kiện và hồ sơ nhận tiền.</WarnBox>
                  ) : ["draft", "ready"].includes(b.state) ? (
                    <Notice tone="success" title="Đủ điều kiện gửi duyệt">Gửi duyệt sẽ giữ số dư nguyên tử và chốt hash.</Notice>
                  ) : null}
                  <div className="mt-4">
                    <DotItems
                      items={[
                        { title: "Khoản đủ điều kiện", sub: itemBlocks.length ? itemBlocks.map((x) => x.label).join("; ") : cfgBlocks.length ? `Kiểm tra từng dòng · ${cfgBlocks.map((x) => x.label).join("; ")}` : "Kiểm tra từng dòng: đạt", ok: !itemBlocks.length && !cfgBlocks.length },
                        { title: "Tài khoản người nhận", sub: profBlocks.length ? profBlocks.map((x) => x.label).join("; ") : "Xác minh phiên bản: đạt", ok: !profBlocks.length },
                        { title: "Tách lập và duyệt", sub: `Bắt buộc trước khi gửi · người lập ${b.maker?.display_name ?? "Chưa xác định"} không tự duyệt`, ok: null }
                      ]}
                    />
                  </div>
                  <div className="mt-4 flex flex-wrap gap-2">
                    <Button variant="primary" icon={<Send className="h-4 w-4" />} onClick={() => setMode("submit")} disabledReason={offline ?? (b.can.submit.allowed ? null : b.can.submit.reason)}>Gửi duyệt</Button>
                    <LinkButton href={`/payouts/${b.code}/review`}>Xem nội dung duyệt</LinkButton>
                    <Button variant="ghost" icon={<XCircle className="h-4 w-4" />} onClick={() => setMode("cancel")} disabledReason={offline ?? (b.can.cancel.allowed ? null : b.can.cancel.reason)}>Huỷ đợt</Button>
                  </div>
                  <p className="mt-3 text-sm text-muted">Cấu hình chi: <Link href="/payouts/settings" className="text-primary hover:underline">{b.settings.ready ? "đã xác nhận" : "chưa xác nhận đủ"}</Link> · <Link href="/payouts/profiles" className="text-primary hover:underline">Xác minh tài khoản</Link></p>
                </G5Card>
              </div>
              <BatchLinesCard b={b} />
              <G5Card title="Lịch sử gửi duyệt">
                <ApprovalHistory b={b} />
              </G5Card>
              <RiskConfirm
                open={mode === "submit"}
                onClose={() => setMode(null)}
                onConfirm={(r) => act.run(r)}
                loading={act.pending}
                title={`Gửi duyệt ${b.code}`}
                confirmLabel="Giữ số dư và gửi duyệt"
                items={[
                  { label: "Gross", value: <Money minor={b.gross_minor} /> },
                  { label: "Khấu trừ / phí", value: <span><Money minor={b.deductions_minor} /> / <Money minor={b.fees_minor} /></span> },
                  { label: "Net", value: <Money minor={b.net_minor} /> },
                  { label: "Người nhận", value: b.lines.map((l) => `${l.partner.code} v${l.current_profile_version ?? "?"}`).join(", ") },
                  { label: "Hash nội dung", value: <HashText hash={b.submit_hash} /> }
                ]}
                note={<Notice tone="info">Số dư khả dụng của các dòng sẽ chuyển sang Reserved trong một giao dịch. Nếu số dư đã được giữ cho lệnh khác, cả đợt không giữ dòng nào.</Notice>}
              />
              <RiskConfirm open={mode === "cancel"} onClose={() => setMode(null)} onConfirm={(r) => act.run(r)} loading={act.pending} tone="danger" requireReason title={`Huỷ ${b.code}`} confirmLabel="Huỷ đợt chi" items={[{ label: "Gross", value: <Money minor={b.gross_minor} /> }, { label: "Đang giữ", value: <Money minor={b.reserved_minor} /> }]} />
            </div>
          );
        }}
      </ApiState>
    </div>
  );
}
