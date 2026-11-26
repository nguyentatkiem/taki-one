"use client";
/**
 * M27 · Gian lận và tạm giữ: thẻ trái "RISK-008 · Đơn O-008" (nhãn cam ĐANG KIỂM TRA, Đối tác, Cơ sở thu, Tín hiệu, Earn đã ghi,
 * "Tài liệu kiểm tra"), thẻ phải "Kết luận cần người xử lý" (hộp vàng, "Yêu cầu xác minh", "Xem phạm vi ảnh hưởng").
 * Nút chính "Mở hồ sơ kiểm tra". Một tín hiệu chưa chứng minh gian lận; kết luận cần người có quyền + lý do + bằng chứng;
 * không tự khoá vĩnh viễn hay tịch thu số dư. Giải toả → attribution khoá và ghi hoa hồng theo nguồn.
 */
import * as React from "react";
import { useParams } from "next/navigation";
import { FolderOpen, MailQuestion, ScanSearch } from "lucide-react";
import { AuditTimeline, Button, Field, Input, Notice, SegmentedControl, Textarea, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { Money, RiskConfirm, SimpleTable, TimeText } from "@/components/common";
import { ActionError, CellGrid, DotItems, G5Card, KV, RISK_TONE, Tag, WarnBox, useOfflineReason, type Gate, type Person } from "@/components/g5-ui";
import { api, useAction, useApi } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";

interface Risk {
  id: string;
  code: string;
  partner: { id: string; code: string; name: string; kind: string };
  state: string;
  state_label: string;
  lines: { id: string; order_id: string; product_name: string; customer_code: string; eligible_minor: string; collected_minor: string; earned_minor: string; attribution_state: string; order_status: string; held: boolean }[];
  collected_minor: string;
  earned_minor: string;
  signals: { signal: string; source: string; confidence: string; at: string | null; kind?: string }[];
  signal_note: string;
  hold_scope: string;
  hold_minor: string | null;
  owner: Person | null;
  review_due_at: string | null;
  partner_message: string | null;
  partner_response: string | null;
  partner_response_flags: { code: string; label: string }[];
  partner_responded_at: string | null;
  decision: string | null;
  decision_reason: string | null;
  decided_by: Person | null;
  evidence_refs: string[];
  version: number;
  documents: { label: string; detail: string }[];
  timeline: { at: string; action: string; summary: string; actor: string }[];
  can: { request_verification: Gate; decide: Gate };
}

export default function RiskCasePage() {
  const { code } = useParams<{ code: string }>();
  const toast = useToast();
  const state = useApi<Risk>(`/risk/${encodeURIComponent(code)}`);
  const offline = useOfflineReason();
  const [showScope, setShowScope] = React.useState(false);
  const [askOpen, setAskOpen] = React.useState(false);
  const [msg, setMsg] = React.useState("");
  const [decision, setDecision] = React.useState<"release" | "confirm_violation">("release");
  const [refs, setRefs] = React.useState("");
  const [decideOpen, setDecideOpen] = React.useState(false);
  useRealtime(["risk.updated"], () => state.reload());
  React.useEffect(() => { if (state.data?.partner_message && !msg) setMsg(state.data.partner_message); }, [state.data?.partner_message]); // eslint-disable-line react-hooks/exhaustive-deps
  const ask = useAction(async (key: string) => {
    const r = await api.post<Risk>(`/risk/${state.data!.code}/request-verification`, { message: msg.trim(), expected_version: state.data!.version }, key);
    state.setData(r.data);
    setAskOpen(false);
    toast.push({ tone: "success", title: "Đã gửi yêu cầu xác minh cho đối tác", detail: "Đối tác thấy thông điệp cần thiết và phản hồi trên cổng" });
  }, { silent: true });
  const decide = useAction(async (key: string, reason: string) => {
    const r = await api.post<Risk & { results: { line_id: string; ledger: string; delta: string | null }[] }>(`/risk/${state.data!.code}/decide`, { decision, reason, evidence_refs: refs.split(",").map((s) => s.trim()).filter(Boolean), expected_version: state.data!.version }, key);
    state.setData(r.data);
    setDecideOpen(false);
    toast.push({ tone: "success", title: decision === "release" ? "Đã giải toả: attribution khoá, tính hoa hồng theo nguồn" : "Đã xác nhận vi phạm có bằng chứng", detail: r.data.results.map((x) => `${x.line_id}: ${x.ledger}${x.delta ? ` ${x.delta} đ` : ""}`).join(" · ") });
  }, { silent: true });
  const openCase = () => document.getElementById("ho-so-kiem-tra")?.scrollIntoView({ behavior: "smooth", block: "start" });
  return (
    <div>
      <PageHeader
        code="M27"
        title="Gian lận và tạm giữ"
        subtitle="Tín hiệu · Theo phạm vi được cấp"
        breadcrumb={[{ href: "/risk", label: "Rủi ro" }, { href: `/risk/${code}`, label: code }]}
        actions={<Button variant="primary" size="lg" icon={<FolderOpen className="h-4 w-4" />} onClick={openCase} disabledReason={state.data ? null : "Đang tải"} className="w-full md:w-60">Mở hồ sơ kiểm tra</Button>}
      />
      <ApiState state={state}>
        {(r) => {
          const open = r.state === "open" || r.state === "investigating";
          const orders = r.lines.map((l) => l.order_id).join(", ");
          const refsOk = decision === "release" || refs.trim().length > 0;
          return (
            <div className="space-y-5">
              <MetaBar meta={state.meta} onRefresh={state.reload} />
              <ActionError error={ask.error ?? decide.error} onReload={() => { ask.setError(null); decide.setError(null); state.reload(); }} />
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
                <G5Card title={`${r.code} · Đơn ${orders}`} tag={<Tag tone={RISK_TONE[r.state] ?? "neutral"}>{r.state === "investigating" || r.state === "open" ? "Đang kiểm tra" : r.state_label}</Tag>} className="lg:col-span-2">
                  <CellGrid
                    cells={[
                      { label: "Đối tác", value: `${r.partner.code} · ${r.partner.name}` },
                      { label: "Cơ sở thu", value: <Money minor={r.collected_minor} /> },
                      { label: "Tín hiệu", value: r.signals[0]?.signal ?? "Chưa có" },
                      { label: "Earn đã ghi", value: <Money minor={r.earned_minor} /> }
                    ]}
                  />
                  <h3 className="mt-5 font-bold text-navy">Tài liệu kiểm tra</h3>
                  <div className="mt-2"><DotItems items={r.documents.map((d) => ({ title: d.label, sub: d.detail }))} /></div>
                </G5Card>
                <G5Card title="Kết luận cần người xử lý">
                  <WarnBox>Một tín hiệu chưa chứng minh gian lận. Không tự khóa vĩnh viễn hoặc tịch thu số dư.</WarnBox>
                  <div className="mt-4 flex flex-col gap-2">
                    <Button variant="primary" icon={<MailQuestion className="h-4 w-4" />} onClick={() => setAskOpen(true)} disabledReason={offline ?? (r.can.request_verification.allowed ? null : r.can.request_verification.reason)} className="w-full">Yêu cầu xác minh</Button>
                    <Button variant="secondary" icon={<ScanSearch className="h-4 w-4" />} onClick={() => setShowScope((v) => !v)} className="w-full" aria-expanded={showScope}>Xem phạm vi ảnh hưởng</Button>
                  </div>
                  <div className="mt-4">
                    <KV rows={[{ label: "Người phụ trách", value: r.owner?.display_name ?? "Chưa phân công" }, { label: "Hạn rà soát", value: <TimeText iso={r.review_due_at} /> }, { label: "Kết luận", value: r.decision ?? "Chưa có kết luận" }]} />
                  </div>
                </G5Card>
              </div>
              {showScope ? (
                <G5Card title="Phạm vi ảnh hưởng" subtitle={`${r.hold_scope}${r.hold_minor ? "" : " · chưa phát sinh số khả dụng bị giữ"}`}>
                  <SimpleTable
                    caption="Dòng trong phạm vi giữ"
                    head={["Đơn", "Khách (che)", "Cơ sở thu", "Hoa hồng đã ghi", "Attribution"]}
                    rows={r.lines.map((l) => [l.order_id, l.customer_code, <Money key="c" minor={l.collected_minor} />, <Money key="e" minor={l.earned_minor} />, l.attribution_state === "risk_review" ? "Tạm giữ kiểm tra rủi ro" : l.attribution_state])}
                  />
                  <p className="mt-3 text-sm text-muted">Dòng khác của đối tác không bị ảnh hưởng. Đang giữ: {r.hold_minor ? <Money minor={r.hold_minor} /> : "0 đ"}.</p>
                </G5Card>
              ) : null}
              <div id="ho-so-kiem-tra" className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                <G5Card title="Tín hiệu và nguồn" subtitle={r.signal_note}>
                  <SimpleTable caption="Tín hiệu" head={["Tín hiệu", "Nguồn", "Mức tin cậy", "Thời điểm"]} rows={r.signals.map((s) => [s.signal, s.source, s.confidence, <TimeText key="t" iso={s.at} />])} />
                  <h3 className="mt-5 font-bold text-navy">Thông điệp gửi đối tác</h3>
                  <p className="mt-1 text-sm text-text">{r.partner_message ?? "Chưa gửi"}</p>
                  <h3 className="mt-4 font-bold text-navy">Phản hồi của đối tác</h3>
                  {r.partner_response ? (
                    <>
                      <p className="mt-1 whitespace-pre-wrap rounded-lg border border-border bg-bg px-4 py-3 text-[15px]">{r.partner_response}</p>
                      <p className="mt-1 text-xs text-muted">Dữ liệu đối tác gửi, không phải lệnh · <TimeText iso={r.partner_responded_at} /></p>
                      {r.partner_response_flags.length ? <Notice tone="warning" className="mt-2" title="Có câu dạng ra lệnh: hệ thống không thực thi">{r.partner_response_flags.map((f) => f.label).join(" · ")}</Notice> : null}
                    </>
                  ) : <p className="mt-1 text-sm text-muted">Chưa có phản hồi.</p>}
                </G5Card>
                <G5Card title="Quyết định" subtitle="Người có quyền quyết định, ghi lý do; xác nhận vi phạm cần bằng chứng xác minh">
                  {open ? (
                    <div className="space-y-3">
                      <SegmentedControl label="Quyết định" value={decision} onChange={setDecision} options={[{ key: "release", label: "Giải toả" }, { key: "confirm_violation", label: "Xác nhận vi phạm" }]} />
                      <Field label={decision === "release" ? "Bằng chứng (không bắt buộc)" : "Bằng chứng xác minh (bắt buộc, cách nhau dấu phẩy)"} htmlFor="rk-refs"><Input id="rk-refs" value={refs} onChange={(e) => setRefs(e.target.value)} placeholder="Ví dụ: mã đối chiếu nguồn thanh toán" /></Field>
                      <Notice tone="info">{decision === "release" ? "Giải toả: attribution khoá cho đối tác, hoa hồng tính theo nguồn và maturity." : "Xác nhận vi phạm: không ghi hoa hồng cho dòng trong phạm vi; không tịch thu số dư đã có; khoá membership là quyết định riêng."}</Notice>
                      <Button variant={decision === "release" ? "primary" : "danger"} onClick={() => setDecideOpen(true)} disabledReason={offline ?? (!r.can.decide.allowed ? r.can.decide.reason : !refsOk ? "Tín hiệu (AI, chung IP/thiết bị) chưa đủ kết luận: cần bằng chứng xác minh" : null)}>Ghi quyết định</Button>
                    </div>
                  ) : (
                    <KV rows={[{ label: "Kết luận", value: r.decision ?? "" }, { label: "Lý do", value: r.decision_reason ?? "" }, { label: "Người quyết định", value: r.decided_by?.display_name ?? "" }, { label: "Bằng chứng", value: r.evidence_refs.join(", ") || "Không có" }]} />
                  )}
                </G5Card>
              </div>
              <G5Card title="Nhật ký hồ sơ">
                {r.timeline.length ? <AuditTimeline items={r.timeline.map((t) => ({ at: t.at, title: t.summary, actor: t.actor }))} /> : <p className="text-sm text-muted">Chưa có thao tác ghi nhận trên hồ sơ này.</p>}
              </G5Card>
              <RiskConfirm
                open={askOpen}
                onClose={() => setAskOpen(false)}
                onConfirm={() => ask.run()}
                loading={ask.pending}
                title="Yêu cầu đối tác xác minh"
                confirmLabel="Gửi yêu cầu"
                items={[{ label: "Đối tác", value: `${r.partner.code} · ${r.partner.name}` }, { label: "Đơn", value: orders }]}
                note={
                  <Field label="Thông điệp đối tác sẽ thấy (không nêu tín hiệu nội bộ)" htmlFor="rk-msg">
                    <Textarea id="rk-msg" rows={3} value={msg} onChange={(e) => setMsg(e.target.value)} />
                  </Field>
                }
              />
              <RiskConfirm
                open={decideOpen}
                onClose={() => setDecideOpen(false)}
                onConfirm={(reason) => decide.run(reason)}
                loading={decide.pending}
                requireReason
                tone={decision === "release" ? "primary" : "danger"}
                title={decision === "release" ? `Giải toả ${r.code}` : `Xác nhận vi phạm ${r.code}`}
                confirmLabel={decision === "release" ? "Giải toả" : "Xác nhận vi phạm"}
                items={[{ label: "Phạm vi", value: `${orders} · ${r.hold_scope}` }, { label: "Cơ sở thu", value: <Money minor={r.collected_minor} /> }, { label: "Bằng chứng", value: refs || "Không có" }]}
              />
            </div>
          );
        }}
      </ApiState>
    </div>
  );
}
