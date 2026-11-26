"use client";
/**
 * Tài khoản nhận tiền (phía nhân viên, đi kèm M39): chỉ người có quyền riêng xem bản che (•••• 4821); admin kỹ thuật bị chặn (AC03).
 * Xác minh độc lập: người xác minh khác người đề nghị, cần xác thực lại; lệnh chi cũ giữ phiên bản đã chốt và phải duyệt lại.
 */
import * as React from "react";
import { ShieldCheck, XCircle } from "lucide-react";
import { Button, EmptyState, Notice, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { RiskConfirm, TimeText, useStepUp } from "@/components/common";
import { ActionError, G5Card, Tag, useOfflineReason, type Gate, type MaskedProfile, type Person } from "@/components/g5-ui";
import { api, useAction, useApi } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";

type Version = MaskedProfile & { state_label: string; partner_id: string; version: number; requested_by: Person | null; verified_by: Person | null; can_verify: Gate };
interface Item { partner: { id: string; code: string; name: string; kind: string }; current: (MaskedProfile & { state_label: string }) | null; versions: Version[] }

const TONE: Record<string, "success" | "warning" | "danger" | "neutral"> = { verified: "success", pending_verification: "warning", rejected: "danger", superseded: "neutral" };

export default function PayoutProfilesPage() {
  const toast = useToast();
  const state = useApi<Item[]>("/payout-profiles");
  const [target, setTarget] = React.useState<{ v: Version; partner: Item["partner"]; decision: "verify" | "reject" } | null>(null);
  const stepUp = useStepUp();
  const offline = useOfflineReason();
  useRealtime(["payout.updated"], () => state.reload());
  const act = useAction(async (key: string, reason: string) => {
    const t = target!;
    await api.post(`/payout-profiles/${t.v.id}/verify`, { decision: t.decision, reason, expected_version: t.v.version }, key);
    toast.push({ tone: "success", title: t.decision === "verify" ? `Đã xác minh ${t.partner.code} v${t.v.profile_version}` : `Đã từ chối ${t.partner.code} v${t.v.profile_version}`, detail: "Lệnh chi chưa gửi liên quan cần người lập gửi duyệt lại" });
    setTarget(null);
    state.reload();
  }, { silent: true });
  return (
    <div>
      <PageHeader code="M39" title="Tài khoản nhận tiền" subtitle="Xác minh độc lập · Theo phạm vi được cấp" breadcrumb={[{ href: "/payouts", label: "Chi trả" }, { href: "/payouts/profiles", label: "Tài khoản nhận tiền" }]} />
      <ApiState state={state}>
        {(items) => (
          <div className="space-y-5">
            <MetaBar meta={state.meta} onRefresh={state.reload} />
            <Notice tone="info">Số tài khoản được mã hoá; giao diện chỉ hiện đuôi 4 số và tên người thụ hưởng. Nhật ký chỉ lưu dấu vân tay, không lưu số đầy đủ.</Notice>
            <ActionError error={act.error} onReload={() => { act.setError(null); state.reload(); }} />
            {items.length ? items.map((it) => (
              <G5Card key={it.partner.id} title={`${it.partner.code} · ${it.partner.name}`} tag={it.current ? <Tag tone={TONE[it.current.state] ?? "neutral"}>{it.current.state_label}</Tag> : <Tag tone="neutral">Chưa có hồ sơ</Tag>}>
                {it.versions.length ? (
                  <ul className="divide-y divide-border border-b border-border">
                    {it.versions.map((v) => (
                      <li key={v.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                        <div className="min-w-0">
                          <p className="font-bold text-navy">v{v.profile_version} · {v.account_masked} · {v.account_holder}</p>
                          <p className="text-sm text-muted">{v.bank_name} · đề nghị bởi {v.requested_by?.display_name ?? "Chưa xác định"} · <TimeText iso={v.requested_at} />{v.verified_by ? <> · {v.state === "verified" ? "xác minh" : "quyết định"} bởi {v.verified_by.display_name}</> : null}{v.decision_reason ? ` · ${v.decision_reason}` : ""}</p>
                          {v.cooldown_until ? <p className="text-sm text-warning">Thời gian chờ tới <TimeText iso={v.cooldown_until} /></p> : null}
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <Tag tone={TONE[v.state] ?? "neutral"}>{v.state_label}</Tag>
                          {v.state === "pending_verification" ? (
                            <>
                              <Button size="sm" variant="primary" icon={<ShieldCheck className="h-4 w-4" />} onClick={() => stepUp.ensure(() => setTarget({ v, partner: it.partner, decision: "verify" }))} disabledReason={offline ?? (v.can_verify.allowed ? null : v.can_verify.reason)}>Xác minh</Button>
                              <Button size="sm" icon={<XCircle className="h-4 w-4" />} onClick={() => stepUp.ensure(() => setTarget({ v, partner: it.partner, decision: "reject" }))} disabledReason={offline ?? (v.can_verify.allowed ? null : v.can_verify.reason)}>Từ chối</Button>
                            </>
                          ) : null}
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : <p className="text-sm text-muted">Đối tác chưa gửi hồ sơ nhận tiền.</p>}
              </G5Card>
            )) : <EmptyState title="Chưa có đối tác trong phạm vi" />}
          </div>
        )}
      </ApiState>
      <RiskConfirm
        open={Boolean(target)}
        onClose={() => setTarget(null)}
        onConfirm={(r) => act.run(r)}
        loading={act.pending}
        requireReason
        tone={target?.decision === "reject" ? "danger" : "primary"}
        title={target?.decision === "verify" ? "Xác minh độc lập tài khoản nhận tiền" : "Từ chối hồ sơ nhận tiền"}
        confirmLabel={target?.decision === "verify" ? "Xác minh" : "Từ chối"}
        items={target ? [{ label: "Đối tác", value: `${target.partner.code} · ${target.partner.name}` }, { label: "Tài khoản", value: `${target.v.account_masked} · ${target.v.account_holder}` }, { label: "Phiên bản", value: `v${target.v.profile_version}` }, { label: "Người đề nghị", value: target.v.requested_by?.display_name ?? "Chưa xác định" }] : []}
        note={<Notice tone="info">Ghi rõ cách đối chiếu (chứng từ chủ tài khoản, kênh xác nhận độc lập). Hồ sơ mới không tự áp dụng cho lệnh chi đã chốt.</Notice>}
      />
      {stepUp.dialog}
    </div>
  );
}
