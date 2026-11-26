"use client";
/**
 * M25 · Phê duyệt lệnh chi: thẻ trái "PB-001 · Chưa vào hàng duyệt" (nhãn cam, Gross, Net, Profile snapshot, Approval hash, Người lập,
 * hộp vàng), thẻ phải "Phê duyệt theo phiên bản" (3 bước). Nút chính "Xem nội dung duyệt".
 * Duyệt đúng hash, người lập không tự duyệt (máy chủ chặn), cần xác thực lại; thay tài khoản/net/dòng sau duyệt → duyệt lại.
 * Gửi App 05 (tài chính): HTTP tiếp nhận chỉ là Đã gửi, không phải Đã chi.
 */
import * as React from "react";
import { useParams } from "next/navigation";
import { CheckCircle2, Eye, Send, XCircle } from "lucide-react";
import { Button, Notice, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { HashText, Money, RiskConfirm, useStepUp } from "@/components/common";
import { ApprovalHistory, BatchLinesCard } from "@/components/g5-batch";
import { ActionError, G5Card, HashShort, KV, LinkButton, Steps, Tag, WarnBox, reviewTag, useOfflineReason, type BatchView } from "@/components/g5-ui";
import { api, useAction, useApi } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";

type Mode = "approve" | "reject" | "dispatch" | null;

export default function PayoutReviewPage() {
  const { code } = useParams<{ code: string }>();
  const toast = useToast();
  const state = useApi<BatchView>(`/payout-batches/${encodeURIComponent(code)}`);
  const [mode, setMode] = React.useState<Mode>(null);
  const [show, setShow] = React.useState(false);
  const offline = useOfflineReason();
  const stepUp = useStepUp();
  useRealtime(["payout.updated"], () => state.reload());
  const act = useAction(async (key: string, reason: string) => {
    const b = state.data!;
    const pending = b.approvals.find((a) => a.state === "pending");
    if (mode === "approve" || mode === "reject") {
      const r = await api.post<BatchView>(`/payout-batches/${b.id}/approve`, { expected_hash: pending?.content_hash ?? b.content_hash, decision: mode, reason }, key);
      state.setData(r.data);
      toast.push({ tone: "success", title: mode === "approve" ? `Đã duyệt ${b.code} theo hash` : `Đã từ chối ${b.code}`, detail: mode === "approve" ? "Tài chính gửi App 05 với đúng hash đã duyệt" : "Số dư đã giữ được giải phóng" });
    } else if (mode === "dispatch") {
      const r = await api.post<BatchView & { dispatch_results: { external_ref: string; outcome: string; status: string }[] }>(`/payout-batches/${b.id}/dispatch`, { expected_hash: b.approved_hash }, key);
      state.setData(r.data);
      const unknown = r.data.dispatch_results.filter((x) => x.status === "unknown").length;
      toast.push({ tone: unknown ? "warning" : "success", title: unknown ? `${unknown} dòng chưa rõ kết quả` : "App 05 đã tiếp nhận", detail: unknown ? "Giữ reservation; tra cứu theo external_ref trước khi gửi lại" : "Đã gửi, chưa phải Đã chi; chờ kết quả đã đối chiếu" });
    }
    setMode(null);
  }, { silent: true });
  const openContent = () => {
    setShow(true);
    setTimeout(() => document.getElementById("noi-dung-duyet")?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  };
  return (
    <div>
      <PageHeader
        code="M25"
        title="Phê duyệt lệnh chi"
        subtitle="Hash · Theo phạm vi được cấp"
        breadcrumb={[{ href: "/payouts", label: "Chi trả" }, { href: `/payouts/${code}`, label: code }, { href: `/payouts/${code}/review`, label: "Duyệt" }]}
        actions={<Button variant="primary" size="lg" icon={<Eye className="h-4 w-4" />} onClick={openContent} disabledReason={state.data ? null : "Đang tải"} className="w-full md:w-64">Xem nội dung duyệt</Button>}
      />
      <ApiState state={state}>
        {(b) => {
          const tag = reviewTag(b);
          const pending = b.approvals.find((a) => a.state === "pending") ?? null;
          const submitted = !["draft", "ready"].includes(b.state);
          const profileText = submitted ? b.lines.map((l) => `${l.partner.code} v${l.profile_version ?? "?"}`).join(" · ") : "Chưa xác nhận";
          const title = ["draft", "ready"].includes(b.state) ? "Chưa vào hàng duyệt" : b.state === "in_review" ? (pending ? "Chờ duyệt theo hash" : "Cần gửi duyệt lại") : b.state_label;
          return (
            <div className="space-y-5">
              <MetaBar meta={state.meta} onRefresh={state.reload} />
              <ActionError error={act.error} onReload={() => { act.setError(null); state.reload(); }} />
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
                <G5Card title={`${b.code} · ${title}`} tag={<Tag tone={tag.tone}>{tag.label}</Tag>} className="lg:col-span-2">
                  <KV
                    rows={[
                      { label: "Gross", value: <Money minor={b.gross_minor} /> },
                      { label: "Net", value: <Money minor={b.net_minor} /> },
                      { label: "Profile snapshot", value: profileText },
                      { label: "Approval hash", value: pending ? <HashShort hash={pending.content_hash} /> : b.approved_hash ? <HashShort hash={b.approved_hash} /> : <span>Chưa tạo</span> },
                      { label: "Người lập", value: b.maker?.display_name ?? "Chưa xác định" },
                      ...(b.approver ? [{ label: "Người duyệt", value: b.approver.display_name }] : [])
                    ]}
                  />
                  <div className="mt-4">
                    {["draft", "ready"].includes(b.state) ? (
                      <WarnBox>Hoàn thiện điều kiện, reserve nguyên tử và chốt hash trước khi gửi người duyệt.</WarnBox>
                    ) : b.state === "in_review" && !pending ? (
                      <WarnBox>{b.approval_invalidated_reason ?? "Phê duyệt cũ hết hiệu lực"}. Người lập cần gửi duyệt lại trên nội dung mới.</WarnBox>
                    ) : (
                      <WarnBox>Người lập không tự duyệt. Thay tài khoản, net hoặc dòng chi sau khi duyệt làm phê duyệt hết hiệu lực.</WarnBox>
                    )}
                  </div>
                </G5Card>
                <G5Card title="Phê duyệt theo phiên bản">
                  <Steps
                    items={[
                      { title: "Kiểm từng khoản", sub: "Nguồn số và điều kiện", done: submitted },
                      { title: "Chốt hồ sơ nhận tiền", sub: "Tài khoản và phiên bản", done: submitted && !b.blocking.some((x) => x.code.startsWith("profile_")) },
                      { title: "Duyệt độc lập", sub: "Thay dữ liệu cần duyệt lại", done: ["approved", "sending", "closed", "exception"].includes(b.state) }
                    ]}
                  />
                  <div className="mt-4 flex flex-wrap gap-2">
                    <Button variant="primary" icon={<CheckCircle2 className="h-4 w-4" />} onClick={() => stepUp.ensure(() => setMode("approve"))} disabledReason={offline ?? (b.can.approve.allowed ? null : b.can.approve.reason)}>Duyệt</Button>
                    <Button variant="secondary" icon={<XCircle className="h-4 w-4" />} onClick={() => stepUp.ensure(() => setMode("reject"))} disabledReason={offline ?? (b.can.approve.allowed ? null : b.can.approve.reason)}>Từ chối</Button>
                    <Button variant="secondary" icon={<Send className="h-4 w-4" />} onClick={() => setMode("dispatch")} disabledReason={offline ?? (b.can.dispatch.allowed ? null : b.can.dispatch.reason)}>Gửi App 05</Button>
                  </div>
                  <p className="mt-3 text-sm text-muted"><LinkButton href="/payouts/tracking" variant="ghost">Theo dõi kết quả chi trả</LinkButton></p>
                </G5Card>
              </div>
              {show ? (
                <div id="noi-dung-duyet" className="space-y-5">
                  <G5Card title="Nội dung duyệt" subtitle="Đúng bản được gửi duyệt: dòng chi, hồ sơ nhận tiền đã che, gross, khấu trừ, phí, net, currency">
                    <KV
                      rows={[
                        { label: "Hash hiện tại", value: <HashText hash={b.content_hash} /> },
                        { label: "Hash đã duyệt", value: <HashText hash={b.approved_hash} /> },
                        { label: "Currency", value: b.currency },
                        { label: "Gross · khấu trừ · phí · net", value: <span><Money minor={b.gross_minor} /> · <Money minor={b.deductions_minor} /> · <Money minor={b.fees_minor} /> · <Money minor={b.net_minor} /></span> },
                        { label: "Cấu hình chi", value: b.settings.ready ? `Đã xác nhận (phiên bản ${b.settings.version})` : "Chưa xác nhận đủ" }
                      ]}
                    />
                  </G5Card>
                  <BatchLinesCard b={b} />
                  <G5Card title="Lịch sử phê duyệt"><ApprovalHistory b={b} /></G5Card>
                </div>
              ) : null}
              <RiskConfirm
                open={mode === "approve" || mode === "reject"}
                onClose={() => setMode(null)}
                onConfirm={(r) => act.run(r)}
                loading={act.pending}
                requireReason
                tone={mode === "reject" ? "danger" : "primary"}
                title={mode === "approve" ? `Duyệt ${b.code}` : `Từ chối ${b.code}`}
                confirmLabel={mode === "approve" ? "Duyệt đúng hash này" : "Từ chối và giải phóng số giữ"}
                items={[
                  { label: "Hash", value: <HashText hash={pending?.content_hash ?? b.content_hash} /> },
                  { label: "Gross / Net", value: <span><Money minor={b.gross_minor} /> / <Money minor={b.net_minor} /></span> },
                  { label: "Người nhận", value: b.lines.map((l) => `${l.partner.code} v${l.profile_version ?? "?"}${l.profile ? ` ${l.profile.account_masked}` : ""}`).join(", ") },
                  { label: "Người lập", value: b.maker?.display_name ?? "Chưa xác định" }
                ]}
              />
              <RiskConfirm
                open={mode === "dispatch"}
                onClose={() => setMode(null)}
                onConfirm={(r) => act.run(r)}
                loading={act.pending}
                title={`Gửi ${b.code} sang App 05`}
                confirmLabel="Gửi yêu cầu chi"
                items={[
                  { label: "Số dòng", value: `${b.lines.filter((l) => l.status === "reserved").length} dòng đã giữ` },
                  { label: "Gross / Net", value: <span><Money minor={b.gross_minor} /> / <Money minor={b.net_minor} /></span> },
                  { label: "Hash đã duyệt", value: <HashText hash={b.approved_hash} /> },
                  { label: "Người duyệt", value: b.approver?.display_name ?? "Chưa xác định" }
                ]}
                note={<Notice tone="info">Mỗi dòng có external_ref riêng, lưu trước khi gọi. App 05 tiếp nhận chỉ là Đã gửi; Đã chi chỉ ghi khi có kết quả thành công đã đối chiếu. Hết thời gian chờ thì giữ reservation và tra cứu trước khi gửi lại.</Notice>}
              />
              {stepUp.dialog}
            </div>
          );
        }}
      </ApiState>
    </div>
  );
}
