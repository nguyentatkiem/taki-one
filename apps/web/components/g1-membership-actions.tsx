"use client";
/**
 * Thao tác vòng đời membership (M05 tab Membership): Kích hoạt, Tạm khoá, Mở lại, Chấm dứt.
 * Mỗi nút có hành vi thật hoặc lý do khoá từ máy chủ; xác nhận hiển thị phạm vi + lý do bắt buộc. Khoá/chấm dứt không xoá hoa hồng hay lịch sử.
 */
import * as React from "react";
import { Ban, Play, RotateCcw, XCircle } from "lucide-react";
import { Button, Field, Input, useToast } from "@taki/design-system";
import { NoteBox, RiskConfirm, VersionConflict } from "@/components/common";
import type { MembershipView } from "@/components/g1-shared";
import { api, useAction, type ApiError } from "@/lib/api";

type Cmd = "activate" | "suspend" | "reinstate" | "terminate";
const META: Record<Cmd, { label: string; title: string; to: string; variant: "primary" | "warning" | "secondary" | "danger"; icon: React.ReactNode; reason: boolean }> = {
  activate: { label: "Kích hoạt", title: "Kích hoạt membership", to: "Hoạt động", variant: "primary", icon: <Play className="h-4 w-4" />, reason: false },
  suspend: { label: "Tạm khoá", title: "Tạm khoá membership", to: "Tạm khoá", variant: "warning", icon: <Ban className="h-4 w-4" />, reason: true },
  reinstate: { label: "Mở lại", title: "Mở lại membership", to: "Hoạt động", variant: "secondary", icon: <RotateCcw className="h-4 w-4" />, reason: true },
  terminate: { label: "Chấm dứt", title: "Chấm dứt membership", to: "Đã chấm dứt", variant: "danger", icon: <XCircle className="h-4 w-4" />, reason: true }
};

export function MembershipActions({ m, today, onDone }: { m: MembershipView; today: string; onDone: () => void }) {
  const toast = useToast();
  const [cmd, setCmd] = React.useState<Cmd | null>(null);
  const [effective, setEffective] = React.useState(today);
  const [err, setErr] = React.useState<ApiError | null>(null);
  const act = useAction(async (key: string, c: Cmd, reason: string) => {
    setErr(null);
    const body: Record<string, unknown> = { expected_version: m.version };
    if (reason) body.reason = reason;
    if (c === "terminate" && effective) body.effective_on = effective;
    try {
      await api.post(`/memberships/${m.code}/${c}`, body, key);
      toast.push({ tone: "success", title: `${META[c].label} ${m.code}`, detail: c === "suspend" || c === "terminate" ? "Hoa hồng đã phát sinh, bảng kê và lịch sử được giữ nguyên" : undefined });
      setCmd(null);
      onDone();
    } catch (e) {
      setErr(e as ApiError);
      setCmd(null);
      throw e;
    }
  }, { silent: true });
  const shown: Cmd[] = m.state === "invited" || m.state === "pending" ? ["activate", "terminate"] : m.state === "active" ? ["suspend", "terminate"] : m.state === "suspended" ? ["reinstate", "terminate"] : [];
  if (!shown.length) return <p className="text-sm text-muted">Membership đã chấm dứt: không còn thao tác. Lịch sử và nghĩa vụ cũ vẫn được lưu.</p>;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        {shown.map((c) => (
          <Button key={c} size="sm" variant={META[c].variant} icon={META[c].icon} disabledReason={m.actions[c]} onClick={() => { setErr(null); setEffective(today); setCmd(c); }}>{META[c].label}</Button>
        ))}
      </div>
      {err ? (
        err.status === 409 ? <VersionConflict onReload={() => { setErr(null); onDone(); }} message={err.message} /> : <NoteBox tone="warning">{err.message}{err.code ? ` (mã ${err.code})` : ""}</NoteBox>
      ) : null}
      {cmd ? (
        <RiskConfirm
          open
          onClose={() => setCmd(null)}
          title={META[cmd].title}
          tone={cmd === "terminate" ? "danger" : "primary"}
          confirmLabel={META[cmd].label}
          requireReason={META[cmd].reason}
          loading={act.pending}
          onConfirm={(reason) => act.run(cmd, reason)}
          items={[
            { label: "Membership", value: `${m.code} · ${m.program.code}` },
            { label: "Trạng thái", value: `${m.state_label} → ${META[cmd].to}` },
            { label: "Điều khoản", value: `${m.agreement_code} yêu cầu v${m.agreement_version_required} · đã chấp thuận ${m.agreement_version_accepted ? `v${m.agreement_version_accepted}` : "chưa"}` },
            { label: "Phiên bản bản ghi", value: `v${m.version}` }
          ]}
          note={
            <div className="space-y-3">
              {cmd === "terminate" ? (
                <Field label="Ngày chấm dứt hiệu lực" htmlFor="mb-effective" hint="Hôm nay: chấm dứt ngay. Ngày sau: lên lịch, membership vẫn hoạt động tới ngày đó rồi không tạo được hoạt động mới.">
                  <Input id="mb-effective" type="date" min={today} value={effective} onChange={(e) => setEffective(e.target.value)} />
                </Field>
              ) : null}
              <NoteBox tone={cmd === "activate" ? "info" : "warning"}>
                {cmd === "activate"
                  ? "Chỉ kích hoạt khi đối tác đã chấp thuận đúng phiên bản điều khoản đang yêu cầu và chương trình đang hoạt động."
                  : "Chỉ chặn tạo link, lead và ghi nhận mới. Không xoá hoa hồng đã phát sinh, bảng kê hay lịch sử; khoản còn lại xử lý theo thoả thuận."}
              </NoteBox>
            </div>
          }
        />
      ) : null}
    </div>
  );
}
