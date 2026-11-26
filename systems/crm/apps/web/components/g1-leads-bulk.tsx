"use client";
/**
 * G1 · thao tác hàng loạt trên lead (M04): chỉ áp dụng cho các dòng đã chọn trên trang hiện tại (không suy ra "chọn toàn bộ").
 * Luôn xem trước số hợp lệ / không hợp lệ + lý do theo quyền TỪNG dòng (máy chủ), rồi mới xác nhận ghi kèm phiên bản đã xem trước.
 */
import * as React from "react";
import { CheckCheck, ListChecks, UserCog, X } from "lucide-react";
import { Button, Field, Modal, Notice, Select, StatusBadge, Textarea, useToast } from "@taki/design-system";
import { MemberPicker, type MemberLite } from "@/components/common";
import { api, useAction, type ApiError } from "@/lib/api";
import { useSession } from "@/lib/session";
import { BULK_STATUS_TARGETS, REASON_REQUIRED, errorText } from "@/components/g1-lead-common";

type Action = "accept" | "assign" | "transition";
interface PreviewRow { id: string; code: string | null; name: string | null; ok: boolean; reason: string | null; version: number | null }
interface Preview { action: Action; valid_count: number; invalid_count: number; valid: PreviewRow[]; invalid: PreviewRow[]; reasons: { reason: string; n: number }[]; versions: Record<string, number>; target: { id: string; display_name: string; open_leads: number; lead_capacity: number } | null }
interface CommitResult { action: Action; ok_count: number; failed_count: number; results: { id: string; code: string | null; ok: boolean; reason: string | null }[] }

const TITLES: Record<Action, string> = { accept: "Nhận các lead đã chọn", assign: "Phân công các lead đã chọn", transition: "Đổi trạng thái các lead đã chọn" };

export function BulkBar({ selectedIds, onClear, onDone }: { selectedIds: string[]; onClear: () => void; onDone: () => void }) {
  const { can } = useSession();
  const [action, setAction] = React.useState<Action | null>(null);
  if (!selectedIds.length) return null;
  return (
    <div className="sticky top-2 z-20 mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-primary/30 bg-primary-soft px-3 py-2 text-sm" role="region" aria-label="Thao tác hàng loạt">
      <span className="font-semibold text-navy">Đã chọn {selectedIds.length} dòng</span>
      <span className="text-xs text-muted">(chỉ áp dụng cho các dòng đã chọn trên trang này)</span>
      <span className="ml-auto flex flex-wrap gap-2">
        <Button size="sm" icon={<CheckCheck className="h-4 w-4" />} onClick={() => setAction("accept")} disabledReason={can("lead.accept") ? null : "Bạn không có quyền nhận lead"}>Nhận lead</Button>
        <Button size="sm" icon={<UserCog className="h-4 w-4" />} onClick={() => setAction("assign")} disabledReason={can("lead.assign") ? null : "Chỉ trưởng nhóm hoặc giám đốc kinh doanh phân công lead"}>Phân công</Button>
        <Button size="sm" icon={<ListChecks className="h-4 w-4" />} onClick={() => setAction("transition")} disabledReason={can("lead.edit") ? null : "Bạn không có quyền sửa lead"}>Đổi trạng thái</Button>
        <Button size="sm" variant="ghost" icon={<X className="h-4 w-4" />} onClick={onClear} aria-label="Bỏ chọn tất cả">Bỏ chọn</Button>
      </span>
      {action ? <BulkDialog action={action} ids={selectedIds} onClose={() => setAction(null)} onDone={() => { setAction(null); onClear(); onDone(); }} /> : null}
    </div>
  );
}

function BulkDialog({ action, ids, onClose, onDone }: { action: Action; ids: string[]; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [owner, setOwner] = React.useState<MemberLite[]>([]);
  const [to, setTo] = React.useState("nurturing");
  const [reason, setReason] = React.useState("");
  const [preview, setPreview] = React.useState<Preview | null>(null);
  const [previewErr, setPreviewErr] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [result, setResult] = React.useState<CommitResult | null>(null);
  const params = action === "assign" ? { owner_id: owner[0]?.id, reason: reason.trim() || undefined } : action === "transition" ? { to, reason: reason.trim() || undefined } : {};
  const paramsKey = JSON.stringify(params);
  React.useEffect(() => setPreview(null), [paramsKey]);

  const needReason = action === "assign" || (action === "transition" && REASON_REQUIRED.has(to));
  const missing = action === "assign" && !owner.length ? "Chọn người nhận" : needReason && reason.trim().length < 5 ? "Nhập lý do tối thiểu 5 ký tự" : null;

  const runPreview = async () => {
    setLoading(true);
    setPreviewErr(null);
    try {
      const r = await api.post<Preview>("/leads/bulk/preview", { action, ids, params });
      setPreview(r.data);
    } catch (e) {
      setPreviewErr(errorText(e as ApiError));
    } finally {
      setLoading(false);
    }
  };
  const commit = useAction(async (key: string) => api.post<CommitResult>("/leads/bulk/commit", { action, ids, params, versions: preview?.versions ?? {} }, key));
  const doCommit = async () => {
    const r = await commit.run();
    if (r) {
      setResult(r.data);
      toast.push({ tone: r.data.failed_count ? "warning" : "success", title: `Đã thực hiện ${r.data.ok_count} dòng`, detail: r.data.failed_count ? `${r.data.failed_count} dòng không thực hiện (xem lý do)` : undefined });
    }
  };

  return (
    <Modal open onClose={result ? onDone : onClose} title={TITLES[action]} size="lg"
      footer={result ? <Button variant="primary" onClick={onDone}>Xong</Button> : (
        <>
          <Button onClick={onClose}>Huỷ</Button>
          {!preview ? (
            <Button variant="primary" loading={loading} onClick={runPreview} disabledReason={missing}>Xem trước</Button>
          ) : (
            <Button variant="primary" loading={commit.pending} onClick={doCommit} disabledReason={preview.valid_count ? null : "Không có dòng hợp lệ để thực hiện"}>Xác nhận {preview.valid_count} dòng hợp lệ</Button>
          )}
        </>
      )}>
      <div className="space-y-4">
        <p className="text-sm text-muted">Áp dụng cho {ids.length} dòng đã chọn trên trang hiện tại. Máy chủ kiểm tra quyền và trạng thái từng dòng trước khi thực hiện.</p>
        {!result ? (
          <>
            {action === "assign" ? (
              <Field label="Người nhận" htmlFor="g1-bulk-owner" required>
                <MemberPicker id="g1-bulk-owner" value={owner} onChange={setOwner} assignable label="Chọn người nhận lead" />
              </Field>
            ) : null}
            {action === "transition" ? (
              <Field label="Trạng thái mới" htmlFor="g1-bulk-to">
                <Select id="g1-bulk-to" value={to} onChange={(e) => setTo(e.target.value)}>
                  {BULK_STATUS_TARGETS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
                </Select>
              </Field>
            ) : null}
            {action !== "accept" ? (
              <Field label="Lý do" htmlFor="g1-bulk-reason" required={needReason} hint="Lưu vào lịch sử chủ sở hữu và nhật ký">
                <Textarea id="g1-bulk-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
              </Field>
            ) : null}
            {previewErr ? <Notice tone="danger">{previewErr}</Notice> : null}
            {preview ? <PreviewView p={preview} /> : null}
          </>
        ) : (
          <ResultView r={result} />
        )}
      </div>
    </Modal>
  );
}

function PreviewView({ p }: { p: Preview }) {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <StatusBadge tone="success">Hợp lệ: {p.valid_count}</StatusBadge>
        <StatusBadge tone={p.invalid_count ? "danger" : "neutral"}>Không hợp lệ: {p.invalid_count}</StatusBadge>
        {p.target ? <StatusBadge tone="info">{p.target.display_name}: đang có {p.target.open_leads}/{p.target.lead_capacity} lead mở</StatusBadge> : null}
      </div>
      {p.reasons.length ? (
        <div>
          <p className="text-sm font-semibold text-navy">Lý do không hợp lệ</p>
          <ul className="mt-1 space-y-0.5 text-sm">
            {p.reasons.map((r) => <li key={r.reason} className="text-danger">{r.reason}: {r.n} dòng</li>)}
          </ul>
        </div>
      ) : null}
      <div className="max-h-64 overflow-y-auto rounded-md border border-border">
        <table className="w-full text-sm">
          <caption className="sr-only">Kết quả xem trước từng dòng</caption>
          <thead className="bg-table-head"><tr><th scope="col" className="px-3 py-2 text-left">Lead</th><th scope="col" className="px-3 py-2 text-left">Kết quả</th></tr></thead>
          <tbody>
            {[...p.valid, ...p.invalid].map((r) => (
              <tr key={r.id} className="border-t border-border">
                <td className="px-3 py-2">{r.code ? <><span className="font-mono text-xs">{r.code}</span> {r.name}</> : <span className="text-muted">Bản ghi ngoài phạm vi</span>}</td>
                <td className="px-3 py-2">{r.ok ? <StatusBadge tone="success">Sẽ thực hiện</StatusBadge> : <span className="text-danger">{r.reason}</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function ResultView({ r }: { r: CommitResult }) {
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <StatusBadge tone="success">Thành công: {r.ok_count}</StatusBadge>
        <StatusBadge tone={r.failed_count ? "danger" : "neutral"}>Không thực hiện: {r.failed_count}</StatusBadge>
      </div>
      <ul className="max-h-64 space-y-1 overflow-y-auto text-sm">
        {r.results.map((x) => (
          <li key={x.id} className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs">{x.code ?? "Ngoài phạm vi"}</span>
            {x.ok ? <StatusBadge tone="success">Đã thực hiện</StatusBadge> : <span className="text-danger">{x.reason}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}
