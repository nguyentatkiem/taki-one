"use client";
/**
 * Tài khoản nhận tiền (G3, AC16): phiên bản hiện hành (chỉ số đã che), đề xuất đổi tài khoản → xác minh độc lập (người khác người đề nghị,
 * xác thực lại) → giám đốc duyệt có MFA (AP-304) → áp dụng; yêu cầu thu đang dùng bản cũ được thay thế/thu hồi.
 * Không bao giờ nhập/lưu/hiển thị số tài khoản đầy đủ: chỉ 4 số cuối + tham chiếu kho bí mật.
 */
import * as React from "react";
import Link from "next/link";
import { BadgeCheck, Landmark, PlusCircle } from "lucide-react";
import { Button, Card, CheckList, Field, Input, Modal, Notice, Select, Textarea, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { NoteBox, TimeText } from "@/components/common";
import { ACCOUNT_TONE, ActionErrorBox, ApprovalDecision, Chip, OfflineBanner, ResponsiveTable, useMoneyAction, useMoneyOnline, useStepUpGuard } from "@/components/g3-money";
import { api, useApi } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";

interface Version {
  id: string;
  version: number;
  bank_name: string;
  account_name: string;
  account_no_masked: string;
  has_secret_ref: boolean;
  is_simulated: boolean;
  status: string;
  status_label: string;
  reason: string | null;
  proposed_by: { display_name: string } | null;
  proposed_at: string | null;
  verification: { method: string | null; note: string | null } | null;
  verified_by: { display_name: string } | null;
  verified_at: string | null;
  approved_by: { display_name: string } | null;
  activated_at: string | null;
  active_requests: number;
  approval: { id: string; code: string; state: string; version: number; content_hash: string; require_step_up: boolean; due_at: string | null; approver_roles: string[]; can_decide: boolean; cannot_decide_reason: string | null } | null;
  can_verify: boolean;
  cannot_verify_reason: string | null;
}

interface Account {
  id: string;
  code: string;
  purpose: string;
  currency: string;
  status: string;
  legal_entity: { id: string; short_name: string };
  current: Version | null;
  open_proposal: Version | null;
  versions: Version[];
  can_propose: boolean;
  cannot_propose_reason: string | null;
}

const METHODS = ["Gọi lại số điện thoại ngân hàng đã đăng ký (không dùng số trong đề nghị)", "Thư xác nhận của ngân hàng gửi trực tiếp", "Đối chiếu trực tiếp tại quầy ngân hàng"];

function VerifyModal({ v, code, open, onClose, onDone }: { v: Version | null; code: string; open: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const step = useStepUpGuard();
  const { offlineReason } = useMoneyOnline();
  const [method, setMethod] = React.useState(METHODS[0]);
  const [note, setNote] = React.useState("");
  const act = useMoneyAction(async (key) => api.post(`/receiving-account-versions/${v!.id}/verify`, { method, note: note.trim() || null }, key));
  if (!v) return null;
  return (
    <Modal open={open} onClose={onClose} title={`Xác minh độc lập ${code} v${v.version}`} footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={offlineReason} onClick={() => step.guard(true, async () => {
      const r = await act.run();
      if (r.ok) {
        toast.push({ tone: "success", title: `Đã xác minh ${code} v${v.version}`, detail: "Giám đốc có thể duyệt áp dụng (cần MFA)" });
        onDone();
        onClose();
      }
      return r;
    })}>Xác nhận đã xác minh</Button></>}>
      <div className="space-y-4">
        <Notice tone="warning">Xác minh qua kênh độc lập với người đề nghị. Người đề nghị không tự xác minh; người xác minh không đồng thời duyệt áp dụng.</Notice>
        <dl className="divide-y divide-border rounded-lg border border-border text-sm">
          <div className="grid grid-cols-[140px_1fr] gap-2 px-3 py-2"><dt className="text-muted">Ngân hàng</dt><dd className="font-semibold text-navy">{v.bank_name}</dd></div>
          <div className="grid grid-cols-[140px_1fr] gap-2 px-3 py-2"><dt className="text-muted">Chủ tài khoản</dt><dd className="font-semibold text-navy">{v.account_name}</dd></div>
          <div className="grid grid-cols-[140px_1fr] gap-2 px-3 py-2"><dt className="text-muted">Số tài khoản</dt><dd className="font-semibold text-navy">{v.account_no_masked}</dd></div>
          <div className="grid grid-cols-[140px_1fr] gap-2 px-3 py-2"><dt className="text-muted">Người đề nghị</dt><dd>{v.proposed_by?.display_name ?? "Chưa rõ"}</dd></div>
        </dl>
        <Field label="Kênh xác minh" htmlFor="vf-method" required>
          <Select id="vf-method" value={method} onChange={(e) => setMethod(e.target.value)}>{METHODS.map((m) => <option key={m} value={m}>{m}</option>)}</Select>
        </Field>
        <Field label="Ghi chú xác minh" htmlFor="vf-note"><Textarea id="vf-note" rows={3} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        <ActionErrorBox error={act.error} onReload={onDone} />
      </div>
      {step.dialog}
    </Modal>
  );
}

function ProposeModal({ account, open, onClose, onDone }: { account: Account | null; open: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const step = useStepUpGuard();
  const { offlineReason } = useMoneyOnline();
  const [bank, setBank] = React.useState("");
  const [name, setName] = React.useState("");
  const [last4, setLast4] = React.useState("");
  const [secret, setSecret] = React.useState("vault://");
  const [reason, setReason] = React.useState("");
  React.useEffect(() => {
    if (open) {
      setBank("");
      setName(account?.current?.account_name ?? "");
      setLast4("");
      setSecret("vault://");
      setReason("");
    }
  }, [open, account]);
  const act = useMoneyAction(async (key) => api.post<{ version: number; approval: { code: string } }>(`/receiving-accounts/${account!.id}/versions`, { bank_name: bank.trim(), account_name: name.trim(), account_no_last4: last4, secret_ref: secret.trim(), reason: reason.trim() }, key));
  if (!account) return null;
  const blocked = bank.trim().length < 2 ? "Nhập tên ngân hàng" : name.trim().length < 2 ? "Nhập tên chủ tài khoản" : !/^\d{4}$/.test(last4) ? "Nhập đúng 4 số cuối" : !/^vault:\/\/[\w./-]{3,}$/.test(secret.trim()) ? "Tham chiếu kho bí mật dạng vault://..." : reason.trim().length < 5 ? "Cần ghi lý do" : offlineReason;
  return (
    <Modal open={open} onClose={onClose} title={`Đề xuất tài khoản nhận mới · ${account.code}`} footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={blocked} onClick={() => step.guard(true, async () => {
      const r = await act.run();
      if (r.ok) {
        toast.push({ tone: "success", title: `Đã đề xuất ${account.code} v${r.data.data.version}`, detail: `Chờ xác minh độc lập, sau đó ${r.data.data.approval.code} cần giám đốc duyệt` });
        onDone();
        onClose();
      }
      return r;
    })}>Gửi đề xuất</Button></>}>
      <div className="space-y-4">
        <Notice tone="info">Ứng dụng không nhận và không lưu số tài khoản đầy đủ. Nhập số đầy đủ trực tiếp vào kho bí mật; ở đây chỉ ghi 4 số cuối và tham chiếu kho.</Notice>
        <Field label="Ngân hàng" htmlFor="pp-bank" required><Input id="pp-bank" value={bank} onChange={(e) => setBank(e.target.value)} /></Field>
        <Field label="Tên chủ tài khoản (người thụ hưởng)" htmlFor="pp-name" required><Input id="pp-name" value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="4 số cuối" htmlFor="pp-last4" required><Input id="pp-last4" inputMode="numeric" maxLength={4} value={last4} onChange={(e) => setLast4(e.target.value.replace(/\D/g, "").slice(0, 4))} /></Field>
          <Field label="Tham chiếu kho bí mật" htmlFor="pp-secret" required><Input id="pp-secret" value={secret} onChange={(e) => setSecret(e.target.value)} /></Field>
        </div>
        <Field label="Lý do đổi tài khoản" htmlFor="pp-reason" required><Textarea id="pp-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <ActionErrorBox error={act.error} onReload={onDone} />
      </div>
      {step.dialog}
    </Modal>
  );
}

export default function AccountsPage() {
  const state = useApi<{ items: Account[]; note: string }>("/receiving-accounts");
  const { online } = useMoneyOnline(state.reload);
  const [verify, setVerify] = React.useState<{ v: Version; code: string } | null>(null);
  const [propose, setPropose] = React.useState<Account | null>(null);
  useRealtime(["approval.updated", "payment_request.updated", "resync"], () => state.reload());
  return (
    <>
      <PageHeader title="Tài khoản nhận tiền" subtitle="Phiên bản, xác minh độc lập và duyệt · Phạm vi pháp nhân" breadcrumb={[{ href: "/payments", label: "Thu tiền" }, { href: "/payments/accounts", label: "Tài khoản nhận" }]} />
      <OfflineBanner online={online} />
      <ApiState state={state}>
        {(d) => (
          <div className="space-y-5">
            <MetaBar meta={state.meta} onRefresh={state.reload} />
            {!d.items.length ? <Card><p className="text-sm text-muted">Tài khoản nhận chỉ hiển thị cho vai trò có phạm vi pháp nhân (tài chính, giám đốc, kế toán).</p></Card> : null}
            {d.items.map((a) => {
              const p = a.open_proposal;
              return (
                <Card key={a.id} icon={<Landmark className="h-5 w-5" />} title={`${a.code} · ${a.purpose}`} subtitle={`${a.legal_entity.short_name} · ${a.currency}`} actions={<Button icon={<PlusCircle className="h-4 w-4" />} disabledReason={a.cannot_propose_reason} onClick={() => setPropose(a)}>Đề xuất tài khoản mới</Button>}>
                  <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                    <section>
                      <h3 className="mb-2 font-semibold text-navy">Đang áp dụng</h3>
                      {a.current ? (
                        <dl className="divide-y divide-border rounded-lg border border-border text-sm">
                          <div className="grid grid-cols-[150px_1fr] gap-2 px-3 py-2"><dt className="text-muted">Phiên bản</dt><dd className="font-semibold text-navy">v{a.current.version} <Chip tone="success">Đang áp dụng</Chip></dd></div>
                          <div className="grid grid-cols-[150px_1fr] gap-2 px-3 py-2"><dt className="text-muted">Ngân hàng</dt><dd>{a.current.bank_name}</dd></div>
                          <div className="grid grid-cols-[150px_1fr] gap-2 px-3 py-2"><dt className="text-muted">Người thụ hưởng</dt><dd>{a.current.account_name}</dd></div>
                          <div className="grid grid-cols-[150px_1fr] gap-2 px-3 py-2"><dt className="text-muted">Số tài khoản</dt><dd className="font-semibold text-navy">{a.current.account_no_masked}{a.current.is_simulated ? " (mô phỏng)" : ""}</dd></div>
                          <div className="grid grid-cols-[150px_1fr] gap-2 px-3 py-2"><dt className="text-muted">Xác minh · duyệt</dt><dd>{a.current.verified_by?.display_name ?? "Chưa rõ"} xác minh{a.current.verification?.method ? ` (${a.current.verification.method})` : ""} · {a.current.approved_by?.display_name ?? "Chưa rõ"} duyệt</dd></div>
                          <div className="grid grid-cols-[150px_1fr] gap-2 px-3 py-2"><dt className="text-muted">Yêu cầu thu đang dùng</dt><dd>{a.current.active_requests}</dd></div>
                        </dl>
                      ) : <p className="text-sm text-muted">Chưa có phiên bản đang áp dụng: không lập được yêu cầu thu.</p>}
                    </section>
                    <section>
                      <h3 className="mb-2 font-semibold text-navy">Đề xuất đang xử lý</h3>
                      {p ? (
                        <div className="space-y-3">
                          <p className="text-sm"><strong className="text-navy">v{p.version}</strong> · {p.bank_name} {p.account_no_masked} · {p.account_name} <Chip tone={ACCOUNT_TONE[p.status]}>{p.status_label}</Chip></p>
                          {p.reason ? <p className="text-sm text-muted">{p.reason}</p> : null}
                          <CheckList items={[
                            { label: "Đề xuất", ok: true, detail: <>{p.proposed_by?.display_name ?? "Chưa rõ"} · <TimeText iso={p.proposed_at} /></> },
                            { label: "Xác minh độc lập", ok: Boolean(p.verified_by), detail: p.verified_by ? <>{p.verified_by.display_name} · {p.verification?.method} · <TimeText iso={p.verified_at} /></> : "Chưa xác minh: chưa duyệt được" },
                            { label: `Giám đốc duyệt có MFA${p.approval ? ` (${p.approval.code})` : ""}`, ok: p.approval?.state === "approved", detail: p.approval ? (p.approval.state === "pending" ? <>Chờ duyệt{p.approval.due_at ? <> · hạn <TimeText iso={p.approval.due_at} /></> : null}</> : p.approval.state) : "Chưa gửi duyệt" },
                            { label: "Áp dụng và thay thế yêu cầu thu cũ", ok: false, detail: `${a.current?.active_requests ?? 0} yêu cầu thu đang dùng bản hiện hành sẽ được thay bằng yêu cầu mới (mã và tham chiếu mới)` }
                          ]} />
                          <div className="flex flex-wrap items-center gap-2">
                            {p.status === "proposed" ? <Button variant="primary" icon={<BadgeCheck className="h-4 w-4" />} disabledReason={p.can_verify ? null : p.cannot_verify_reason} onClick={() => setVerify({ v: p, code: a.code })}>Xác minh độc lập</Button> : null}
                            {p.approval ? <Link href={`/approvals/${p.approval.id}`} className="text-sm font-semibold text-primary hover:underline">Mở {p.approval.code}</Link> : null}
                          </div>
                          {p.approval && p.approval.state === "pending" && p.approval.can_decide ? (
                            <ApprovalDecision
                              approval={p.approval}
                              approveLabel="Duyệt áp dụng"
                              onDone={state.reload}
                              items={[
                                { label: "Tài khoản", value: `${a.code} v${p.version}` },
                                { label: "Ngân hàng · số", value: `${p.bank_name} ${p.account_no_masked}` },
                                { label: "Người thụ hưởng", value: p.account_name },
                                { label: "Xác minh độc lập", value: p.verified_by ? `${p.verified_by.display_name} · ${p.verification?.method ?? ""}` : "CHƯA xác minh (sẽ bị chặn)" },
                                { label: "Yêu cầu thu bị thay thế", value: String(a.current?.active_requests ?? 0) }
                              ]}
                              note={<p className="text-sm text-muted">Cần MFA. Khi áp dụng, yêu cầu thu cũ hết hiệu lực và được thay bằng yêu cầu mới; người lập nhận thông báo gửi lại hướng dẫn cho khách.</p>}
                            />
                          ) : p.approval?.state === "pending" ? <p className="text-sm text-muted">{p.approval.cannot_decide_reason}</p> : null}
                        </div>
                      ) : <p className="text-sm text-muted">Không có đề xuất đang xử lý.</p>}
                    </section>
                  </div>
                  <div className="mt-5">
                    <h3 className="mb-2 font-semibold text-navy">Lịch sử phiên bản</h3>
                    <ResponsiveTable
                      caption={`Phiên bản ${a.code}`}
                      head={["Phiên bản", "Ngân hàng · số", "Trạng thái", "Đề xuất", "Xác minh", "Duyệt · áp dụng"]}
                      rows={a.versions.map((v) => ({
                        key: v.id,
                        cells: [
                          `v${v.version}`,
                          <span key="b">{v.bank_name}<span className="block text-xs text-muted">{v.account_no_masked}</span></span>,
                          <Chip key="s" tone={ACCOUNT_TONE[v.status]}>{v.status_label}</Chip>,
                          <span key="p">{v.proposed_by?.display_name ?? ""}<span className="block text-xs text-muted"><TimeText iso={v.proposed_at} /></span></span>,
                          <span key="v">{v.verified_by?.display_name ?? "Chưa"}{v.verification?.method ? <span className="block text-xs text-muted">{v.verification.method}</span> : null}</span>,
                          <span key="a">{v.approved_by?.display_name ?? "Chưa"}{v.activated_at ? <span className="block text-xs text-muted"><TimeText iso={v.activated_at} /></span> : null}</span>
                        ],
                        card: <div className="space-y-1 text-sm"><div className="flex justify-between gap-2"><span className="font-bold text-navy">v{v.version} · {v.bank_name}</span><Chip tone={ACCOUNT_TONE[v.status]}>{v.status_label}</Chip></div><p>{v.account_no_masked}</p><p className="text-muted">Xác minh: {v.verified_by?.display_name ?? "Chưa"} · Duyệt: {v.approved_by?.display_name ?? "Chưa"}</p></div>
                      }))}
                    />
                  </div>
                </Card>
              );
            })}
            <NoteBox>{d.note} Đổi tài khoản nhận cần: đề xuất, xác minh độc lập bởi người khác, giám đốc duyệt có MFA; yêu cầu thu cũ được thu hồi/thay thế khi áp dụng.</NoteBox>
          </div>
        )}
      </ApiState>
      <VerifyModal v={verify?.v ?? null} code={verify?.code ?? ""} open={Boolean(verify)} onClose={() => setVerify(null)} onDone={state.reload} />
      <ProposeModal account={propose} open={Boolean(propose)} onClose={() => setPropose(null)} onDone={state.reload} />
    </>
  );
}
