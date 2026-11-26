"use client";
/**
 * M14 Theo dõi ký và bằng chứng: envelope ID, từng người ký + thời điểm, bản tài liệu + "Hash khớp", bằng chứng hoàn tất, lỗi.
 * Chỉ đánh dấu ký đủ sau đối chiếu bản và đủ người ký. Callback muộn không phục hồi bản đã thu hồi.
 * "Kiểm tra trạng thái" tra soát theo mã yêu cầu (Chưa rõ → tra cứu trước, gửi lại CÙNG mã khi nhà cung cấp chưa nhận).
 * Khối "Mô phỏng" (chỉ môi trường demo) gửi sự kiện qua đường webhook thật để dựng diễn tiến ký.
 */
import * as React from "react";
import Link from "next/link";
import { FlaskConical, RefreshCw, RotateCcw, Search, XCircle } from "lucide-react";
import { Button, Notice, StatusBadge, cn, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { HashText, NoteBox, RiskConfirm, TimeText } from "@/components/common";
import { ActionError, ContractNav, ControlledDoc, DocButton, EVENT_OUTCOME, EVENT_TYPE, EVIDENCE_STATUS, ItemTable, Panel, roleLabel, useContractId, type EnvelopeOut, type SigningView } from "@/components/g2-shared";
import { api, useAction, useApi } from "@/lib/api";
import { dm, timeOf } from "@/lib/format";
import { useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";

interface CheckOut { found: boolean; provider_state: string | null; external_id: string | null; adopted: boolean; status: string; status_label: string; can_retry: boolean; message: string; detail: SigningView }

function signerState(s: EnvelopeOut["signers"][number], env: EnvelopeOut) {
  if (s.status === "signed") return <span className="font-semibold text-success">{dm(s.signed_at)} · {timeOf(s.signed_at)}</span>;
  if (s.status === "declined") return <span className="text-danger">Từ chối{s.decline_reason ? `: ${s.decline_reason}` : ""}</span>;
  return <span>{env.deadline ? `Hạn ${dm(env.deadline)}` : "Chưa có hạn"}</span>;
}

export default function SigningTrackPage() {
  const id = useContractId();
  const toast = useToast();
  const { can } = useSession();
  const state = useApi<SigningView>(`/contracts/${encodeURIComponent(id)}/signing`);
  const [lastCheck, setLastCheck] = React.useState<CheckOut | null>(null);
  const [voidOpen, setVoidOpen] = React.useState(false);
  useRealtime(["signature.updated", "contract.updated", "resync"], () => state.reload());
  const check = useAction(async (key: string, envId: string) => api.post<CheckOut>(`/signature-envelopes/${envId}/check`, {}, key));
  const retry = useAction(async (key: string, envId: string) => api.post<{ outcome: string; request_key: string; detail: SigningView }>(`/signature-envelopes/${envId}/retry`, {}, key));
  const voidAct = useAction(async (key: string, envId: string, reason: string) => api.post<SigningView>(`/signature-envelopes/${envId}/void`, { reason }, key));
  const sim = useAction(async (key: string, envId: string, body: Record<string, unknown>) => api.post<{ delivered: { event_id: string; type: string; http_status: number }[]; note: string }>(`/signature-envelopes/${envId}/simulate`, body, key));

  const simulate = async (envId: string, body: Record<string, unknown>, label: string) => {
    const r = await sim.run(envId, body);
    if (r) {
      toast.push({ tone: "info", title: `Mô phỏng: ${label}`, detail: `${r.data.delivered.length} sự kiện đã vào hàng chờ webhook; tự cập nhật khi xử lý xong` });
      window.setTimeout(() => state.reload(), 1500);
      window.setTimeout(() => state.reload(), 4000);
    }
  };

  return (
    <ApiState state={state}>
      {(d) => {
        const c = d.contract;
        const env = d.active_envelope ?? d.latest_envelope;
        const v = env ? d.versions.find((x) => x.id === env.contract_version_id) ?? null : null;
        const doc = v ? d.documents.find((x) => x.object_id === v.id && x.kind === "contract_render") ?? null : null;
        const signedDoc = env ? d.documents.find((x) => x.object_id === env.id && x.kind === "signed_file" && !x.quarantined) ?? null : null;
        const quarantined = env ? d.documents.filter((x) => x.object_id === env.id && x.quarantined) : [];
        const valid = env?.evidence.find((x) => x.verification_status === "valid") ?? null;
        const hashOk = env && v ? env.content_hash === v.content_hash && (v.approved_hash === v.content_hash) : false;
        const unknown = env && (env.status === "unknown" || env.status === "creating");
        const pending = env ? env.signers.filter((s) => s.status !== "signed") : [];
        const message = !env
          ? "Chưa có yêu cầu ký."
          : env.status === "completed"
            ? c.effective_status === "effective"
              ? "Đã ký đủ, bằng chứng hợp lệ và hợp đồng đang hiệu lực."
              : "Đã ký đủ, bằng chứng hợp lệ. Hiệu lực là bước riêng: pháp chế đặt ngày hiệu lực theo điều kiện."
            : env.status === "voided"
              ? `Đã thu hồi${env.void_reason ? ` (${env.void_reason})` : ""}. Callback đến muộn chỉ được lưu, không khôi phục bản này.`
              : unknown
                ? "Chưa rõ kết quả tạo yêu cầu ký. Tra soát theo mã yêu cầu trước khi gửi lại; không tạo bộ ký thứ hai."
                : pending.length && env.signers.some((s) => s.status === "signed")
                  ? `${env.signers.filter((s) => s.status === "signed").map((s) => (s.party_role === "seller" ? "Bên bán" : "Bên mua")).join(", ")} đã ký. Đang chờ ${pending.map((s) => (s.party_role === "buyer" ? "bên mua" : "bên bán")).join(", ")} ký đúng phiên bản để hoàn tất hồ sơ.`
                  : `Đang chờ người ký (${env.status_label}).`;
        return (
          <>
            <PageHeader
              code="M14"
              title="Theo dõi ký và bằng chứng"
              subtitle="Envelope ID · Phạm vi được cấp quyền"
              breadcrumb={[{ href: "/contracts", label: "Hợp đồng" }, { href: `/contracts/${c.id}`, label: c.code }, { href: `/contracts/${c.id}/signing`, label: "Theo dõi ký" }]}
              actions={<Button variant="primary" size="lg" className="w-full md:w-auto md:min-w-[280px]" icon={<Search className="h-4 w-4" />} loading={check.pending} disabledReason={!env ? "Chưa có yêu cầu ký" : !can("signature.send") && !can("signature.verify") ? "Chỉ pháp chế tra soát yêu cầu ký" : null} onClick={async () => { if (!env) return; const r = await check.run(env.id); if (r) { setLastCheck(r.data); state.setData(r.data.detail); toast.push({ tone: r.data.adopted || r.data.found ? "success" : "warning", title: r.data.message }); } }}>Kiểm tra trạng thái</Button>}
            />
            <ContractNav id={c.id} />
            <MetaBar meta={state.meta} onRefresh={state.reload} />
            <ActionError error={check.error ?? retry.error ?? voidAct.error ?? sim.error} onReload={state.reload} />
            {!env ? (
              <Notice tone="info" title="Chưa có yêu cầu ký" className="mt-3"><Link className="font-semibold text-primary" href={`/contracts/${c.id}/signing/setup`}>Thiết lập luồng ký</Link> từ bản đã duyệt.</Notice>
            ) : null}
            {unknown ? (
              <Notice tone="warning" title="Chưa rõ kết quả · cần tra soát" className="mt-3">
                <span className="block">Mã yêu cầu <code className="rounded bg-subtle px-1">{env!.provider_request_key}</code>. Bấm Kiểm tra trạng thái để tra cứu ở nhà cung cấp.</span>
                <Button className="mt-2" size="sm" icon={<RotateCcw className="h-4 w-4" />} loading={retry.pending} disabledReason={lastCheck?.can_retry ? null : "Tra soát trước: chỉ gửi lại khi nhà cung cấp xác nhận chưa nhận yêu cầu"} onClick={async () => { const r = await retry.run(env!.id); if (r) { state.setData(r.data.detail); setLastCheck(null); toast.push({ tone: r.data.outcome === "ok" || r.data.outcome === "found" ? "success" : "warning", title: r.data.outcome === "ok" ? "Đã gửi lại với cùng mã yêu cầu" : r.data.outcome === "found" ? "Tra soát thấy yêu cầu đã tạo" : "Vẫn chưa rõ kết quả" }); } }}>Gửi lại cùng mã yêu cầu</Button>
              </Notice>
            ) : null}
            <div className="mt-4 grid grid-cols-1 gap-5 lg:grid-cols-[1fr_440px]">
              <div className="min-w-0 space-y-5">
                <Panel title={`Luồng ký ${c.code}`} actions={env ? <StatusBadge tone={env.status_tone}>{env.status_label}</StatusBadge> : null}>
                  {env ? (
                    <>
                      <p className="mb-3 text-sm text-muted">Envelope ID <span className="font-mono font-semibold text-navy">{env.external_id ?? "chưa có (đang tra soát)"}</span> · {env.method_label} · gửi <TimeText iso={env.sent_at} /></p>
                      <ItemTable
                        head={["Hạng mục", "Nội dung", "Trạng thái"]}
                        caption="Người ký, tài liệu và bằng chứng"
                        rows={[
                          ...env.signers.map((s) => ({ key: s.id, a: roleLabel(s.party_role), b: <span><span className={cn(s.status === "signed" ? "text-success" : s.status === "declined" ? "text-danger" : "text-navy")}>{s.status_label}</span><span className="block text-xs text-muted">{s.name}{s.title ? ` · ${s.title}` : ""}</span></span>, c: signerState(s, env) })),
                          { key: "doc", a: "Bản tài liệu", b: `${c.code} v${v?.version ?? ""}`, c: <StatusBadge tone={hashOk ? "success" : "danger"}>{hashOk ? "Hash khớp" : "Hash không khớp bản duyệt"}</StatusBadge> },
                          { key: "ev", a: "Bằng chứng hoàn tất", b: valid ? <span className="text-success">Hợp lệ · <TimeText iso={valid.verified_at} /></span> : env.evidence.length ? EVIDENCE_STATUS[env.evidence[0].verification_status]?.label ?? env.evidence[0].verification_status : "Chưa có", c: valid ? <StatusBadge tone="success">Đã ký đủ</StatusBadge> : <span>Chưa ký đủ</span> }
                        ]}
                      />
                      {env.active ? (
                        <div className="mt-4 flex flex-wrap gap-2">
                          <Button variant="danger" size="sm" icon={<XCircle className="h-4 w-4" />} disabledReason={can("signature.send") ? (unknown ? "Tra soát trước khi thu hồi" : null) : "Chỉ pháp chế thu hồi yêu cầu ký"} onClick={() => setVoidOpen(true)}>Thu hồi yêu cầu ký</Button>
                        </div>
                      ) : null}
                    </>
                  ) : (
                    <p className="text-sm text-muted">Chưa có yêu cầu ký.</p>
                  )}
                </Panel>

                {env ? (
                  <Panel title="Sự kiện từ nhà cung cấp và lỗi">
                    {env.events.length ? (
                      <ul className="divide-y divide-border">
                        {env.events.map((e) => (
                          <li key={e.id} className="flex flex-wrap items-start gap-2 py-3 text-sm">
                            <StatusBadge tone={EVENT_OUTCOME[e.outcome]?.tone ?? "neutral"}>{EVENT_OUTCOME[e.outcome]?.label ?? e.outcome}</StatusBadge>
                            <span className="font-semibold text-navy">{EVENT_TYPE[e.event_type] ?? e.event_type}</span>
                            <span className="text-muted"><TimeText iso={e.received_at} /></span>
                            {e.note ? <span className="w-full text-xs text-muted">{e.note}</span> : null}
                          </li>
                        ))}
                      </ul>
                    ) : <p className="text-sm text-muted">Chưa có sự kiện ký.</p>}
                    {quarantined.length ? <Notice tone="danger" title="Tệp ký bị cách ly" className="mt-3">Hash tệp ký không khớp bản đã duyệt. Pháp chế đã nhận việc kiểm tra; không ghi bằng chứng hợp lệ.</Notice> : null}
                  </Panel>
                ) : null}

                {env && d.simulate_enabled && (env.active || env.status === "voided") ? (
                  <Panel title={<span className="flex items-center gap-2"><FlaskConical className="h-5 w-5 text-warning" aria-hidden />Mô phỏng diễn tiến ký (môi trường demo)</span>}>
                    <p className="mb-3 text-sm text-muted">Gửi sự kiện mô phỏng qua đường webhook có chữ ký như nhà cung cấp thật. Không có người ký thật, không có giá trị pháp lý.</p>
                    <div className="flex flex-wrap gap-2">
                      {pending.filter((s) => s.status !== "declined").map((s) => (
                        <Button key={s.id} size="sm" variant="warning" loading={sim.pending} onClick={() => simulate(env.id, { action: "sign", signer_seq: s.seq }, `${s.name} ký`)}>Mô phỏng: {s.name} ký</Button>
                      ))}
                      <Button size="sm" variant="secondary" loading={sim.pending} onClick={() => simulate(env.id, { action: "complete" }, "báo hoàn tất")}>Mô phỏng: báo hoàn tất{pending.length ? " (đang thiếu người ký)" : ""}</Button>
                      <Button size="sm" variant="secondary" loading={sim.pending} onClick={() => simulate(env.id, { action: "complete", tamper_hash: true }, "tệp ký sai hash")}>Mô phỏng: tệp ký sai hash</Button>
                      {pending.length ? <Button size="sm" variant="secondary" loading={sim.pending} onClick={() => simulate(env.id, { action: "decline", signer_seq: pending[0].seq }, `${pending[0].name} từ chối`)}>Mô phỏng: {pending[0].name} từ chối</Button> : null}
                    </div>
                    {env.status === "voided" ? <p className="mt-2 text-xs text-muted">Yêu cầu đã thu hồi: sự kiện mô phỏng sẽ được lưu với kết quả "Đã thu hồi: chỉ lưu".</p> : null}
                  </Panel>
                ) : null}

                {d.envelopes.length > 1 ? (
                  <Panel title="Các yêu cầu ký trước">
                    <ul className="divide-y divide-border text-sm">
                      {d.envelopes.filter((e) => e.id !== env?.id).map((e) => (
                        <li key={e.id} className="flex flex-wrap items-center gap-2 py-2.5">
                          <span className="font-mono text-navy">{e.external_id ?? e.id}</span>
                          <span>v{e.version_number}</span>
                          <StatusBadge tone={e.status_tone}>{e.status_label}</StatusBadge>
                          {e.void_reason ? <span className="w-full text-xs text-muted">Lý do: {e.void_reason}</span> : null}
                        </li>
                      ))}
                    </ul>
                  </Panel>
                ) : null}
              </div>

              <Panel title="Tài liệu và bằng chứng">
                <ControlledDoc code={c.code} version={v?.version} hash={v?.content_hash} documentHash={env?.document_hash} locked={Boolean(v?.hash_locked)} doc={doc} />
                <div className="mt-4"><NoteBox>{message}</NoteBox></div>
                {valid ? (
                  <div className="mt-4 space-y-2 text-sm">
                    <p className="font-semibold text-navy">Bằng chứng hoàn tất</p>
                    <p className="flex flex-wrap items-center gap-2"><span className="text-muted">Hash tệp ký</span><HashText hash={valid.document_hash} label="" /><StatusBadge tone="success">Khớp bản duyệt</StatusBadge></p>
                    <p className="text-xs text-muted">{valid.evidence_ref}</p>
                    <DocButton doc={signedDoc} label="Mở bản đã ký" />
                  </div>
                ) : null}
                {c.legal_status === "signed" && c.effective_status !== "effective" ? (
                  <div className="mt-4"><Notice tone="warning" title="Đã ký đủ · chưa hiệu lực"><Link className="font-semibold text-primary" href={`/contracts/${c.id}`}>Đặt hiệu lực</Link> theo điều kiện: {c.effective_rule?.text ?? "chưa ghi"}.</Notice></div>
                ) : null}
                {env ? (
                  <div className="mt-4 flex flex-wrap items-center gap-2 text-xs text-muted">
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden />Tra soát lần cuối <TimeText iso={env.last_checked_at} /> · mã yêu cầu <code className="rounded bg-subtle px-1">{env.provider_request_key}</code>
                  </div>
                ) : null}
                <p className="mt-3 text-xs text-muted">{d.integration.label}</p>
              </Panel>
            </div>

            <RiskConfirm
              open={voidOpen}
              onClose={() => setVoidOpen(false)}
              tone="danger"
              title="Thu hồi yêu cầu ký"
              confirmLabel="Thu hồi"
              requireReason
              loading={voidAct.pending}
              items={env ? [
                { label: "Yêu cầu ký", value: env.external_id ?? env.id },
                { label: "Tài liệu", value: `${c.code} v${v?.version ?? ""}` },
                { label: "Người ký", value: env.signers.map((s) => `${s.name} (${s.status_label})`).join(" · ") }
              ] : []}
              note={<NoteBox tone="warning">Phiên bản đang ký chuyển sang Đã thu hồi; muốn ký lại phải tạo phiên bản mới và duyệt lại. Callback đến muộn chỉ được lưu.</NoteBox>}
              onConfirm={async (reason) => {
                if (!env) return;
                const r = await voidAct.run(env.id, reason);
                setVoidOpen(false);
                if (r) {
                  state.setData(r.data);
                  toast.push({ tone: "success", title: "Đã thu hồi yêu cầu ký" });
                }
              }}
            />
          </>
        );
      }}
    </ApiState>
  );
}
