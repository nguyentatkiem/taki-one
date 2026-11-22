"use client";
/**
 * Kiểu và component dùng chung cho nhóm A: S02 Doanh nghiệp (/organizations), S03 Bộ não doanh nghiệp (/knowledge),
 * S24 Giải quyết mâu thuẫn (/knowledge/conflicts/[id]), S04 Sản phẩm và ưu đãi (/products).
 */
import * as React from "react";
import Link from "next/link";
import { Download, FileSpreadsheet, FileText, FileType, Lock } from "lucide-react";
import { Button, Drawer, KeyValue, LoadingBlock, ErrorState, Notice, StatusBadge, AuditTimeline, cn, type Tone } from "@taki/design-system";
import { formatDate as fmtDateVi, localDate } from "@taki/domain/format";
import { useApi } from "@/lib/api";
import { dateTime, number } from "@/lib/format";
import { useSession } from "@/lib/session";

// ---------------------------------------------------------------- Tiện ích

export function initials(name: string | null | undefined): string {
  if (!name) return "?";
  const parts = name.trim().split(/\s+/);
  return ((parts.length > 1 ? parts[parts.length - 2][0] : "") + parts[parts.length - 1][0]).toUpperCase();
}

export function Avatar({ name, size = 36 }: { name: string | null | undefined; size?: number }) {
  return (
    <span aria-hidden className="inline-flex shrink-0 items-center justify-center rounded-full bg-primary font-bold text-white" style={{ width: size, height: size, fontSize: Math.round(size * 0.36) }}>
      {initials(name)}
    </span>
  );
}

export function fmtBytes(n: number | null | undefined): string {
  if (n === null || n === undefined) return "N/A";
  if (n >= 1_000_000) return `${(n / 1_000_000).toLocaleString("vi-VN", { maximumFractionDigits: 1 })} MB`;
  if (n >= 1_000) return `${(n / 1_000).toLocaleString("vi-VN", { maximumFractionDigits: 0 })} KB`;
  return `${n} byte`;
}

export function fmtDay(ymd: string | null | undefined): string {
  return ymd ? fmtDateVi(ymd) : "Không giới hạn";
}

/** Ngày hôm nay theo timezone doanh nghiệp, lấy từ đồng hồ server (demo clock). */
export function useToday(): string {
  const { session } = useSession();
  const tz = session?.current?.tenant.timezone ?? "Asia/Ho_Chi_Minh";
  return session?.now ? localDate(session.now, tz) : localDate(new Date(), tz);
}

/** Đọc file thành base64 (không có tiền tố data:). */
export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onerror = () => reject(new Error("Không đọc được file"));
    r.onload = () => {
      const s = String(r.result ?? "");
      resolve(s.includes(",") ? s.slice(s.indexOf(",") + 1) : s);
    };
    r.readAsDataURL(file);
  });
}

export function StatTile({ icon, label, value, sub, tone = "neutral" }: { icon?: React.ReactNode; label: string; value: React.ReactNode; sub?: React.ReactNode; tone?: "good" | "bad" | "neutral" }) {
  return (
    <div className="flex min-w-0 gap-3 rounded-lg border border-border bg-surface p-3.5">
      {icon ? <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary-soft text-primary">{icon}</span> : null}
      <div className="min-w-0">
        <p className="truncate text-[13px] text-muted">{label}</p>
        <p className="mt-0.5 truncate text-xl font-bold text-navy tabular-nums">{value}</p>
        {sub ? <p className={cn("mt-0.5 text-xs", tone === "good" ? "text-success" : tone === "bad" ? "text-danger" : "text-muted")}>{sub}</p> : null}
      </div>
    </div>
  );
}

export function changeText(change: number | null | undefined, label = "so với tháng trước"): { text: string; tone: "good" | "bad" | "neutral" } {
  if (change === null || change === undefined) return { text: "Không đủ dữ liệu so sánh", tone: "neutral" };
  const s = `${change > 0 ? "▲ +" : change < 0 ? "▼ " : ""}${(change * 100).toLocaleString("vi-VN", { maximumFractionDigits: 1 })}% ${label}`;
  return { text: s, tone: "neutral" };
}

// ---------------------------------------------------------------- Tri thức: kiểu

export type ToneKey = Tone;

export interface ClaimStatus { code: string; label: string; usable_for_creative: boolean; in_force: boolean; reasons: string[] }
export interface ClaimItem {
  id: string; document_id: string; document_title: string; document_type: string; product_id: string | null; subject: string; claim_key: string; value: string; amount_minor: string | null;
  source_span: string; valid_from: string | null; valid_until: string | null; verification: string; verification_label: string; condition_note: string | null; status: ClaimStatus;
  reviewer_name: string | null; reviewed_at: string | null; version: number;
}

export const CLAIM_TONE: Record<string, Tone> = { ok: "success", revoked: "neutral", rejected: "danger", conflict: "danger", expired: "neutral", not_yet_valid: "info", unverified: "warning" };

export function ClaimStatusBadge({ status }: { status: ClaimStatus }) {
  return <StatusBadge tone={CLAIM_TONE[status.code] ?? "neutral"} title={status.reasons.join("; ") || undefined}>{status.label}</StatusBadge>;
}

export function DocTypeIcon({ type, className }: { type: string; className?: string }) {
  const Ico = type === "xlsx" || type === "csv" ? FileSpreadsheet : type === "pdf" ? FileType : FileText;
  const color = type === "xlsx" || type === "csv" ? "bg-success-soft text-success" : type === "pdf" ? "bg-danger-soft text-danger" : "bg-primary-soft text-primary";
  return (
    <span className={cn("inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md", color, className)} aria-hidden>
      <Ico className="h-4.5 w-4.5" />
    </span>
  );
}

export const CONFLICT_TONE: Record<string, Tone> = { open: "danger", needs_info: "warning", resolved: "success" };

interface DocDetail {
  id: string; title: string; mime: string; type: string; type_label: string; size_bytes: number; checksum: string; state: string; status: { code: string; label: string; tone: Tone };
  source_uri: string | null; product: { id: string; name: string; sku: string } | null; effective_from: string | null; expires_at: string | null;
  uploaded_by: { id: string; name: string; email: string | null } | null; revoked_at: string | null; revoke_reason: string | null; ingest_log: { state: string; at: string; detail: string }[];
  has_file: boolean; created_at: string; updated_at: string; version: number; claims: ClaimItem[]; chunks: { id: string; text: string; valid_until: string | null }[]; chunk_count: number;
  conflicts: { id: string; subject: string; state: string; state_label: string }[]; claim_versions: { id: string; claim_id: string; version_no: number; change: string; actor_name: string | null; created_at: string }[];
  can: { verify: boolean; revoke: boolean };
}

const STATE_LABEL: Record<string, string> = { uploaded: "Đã tải lên", scanning: "Đang quét", extracting: "Đang trích xuất", indexed: "Đã lập chỉ mục", reviewed: "Đã duyệt", rejected: "Bị từ chối", warning: "Cảnh báo" };

/** Drawer xem nguồn: thông tin file, nhật ký nạp, claim, đoạn trích. Dùng ở S03 và S24 ("Mở nguồn"). */
export function DocumentDrawer({ docId, onClose, onVerify, onRevoke, reloadKey = 0 }: { docId: string | null; onClose: () => void; onVerify?: (c: ClaimItem) => void; onRevoke?: (d: { id: string; title: string; version: number }) => void; reloadKey?: number }) {
  const state = useApi<DocDetail>(docId ? `/knowledge/documents/${docId}?r=${reloadKey}` : null);
  const d = state.data;
  return (
    <Drawer open={Boolean(docId)} onClose={onClose} title={d ? d.title : "Nguồn tài liệu"} width={620} footer={
      d ? (
        <>
          {d.has_file ? (
            <a href={`/api/v1/knowledge/documents/${d.id}/content`} className="inline-flex h-10 items-center gap-2 rounded-md border border-border-strong px-4 text-sm font-semibold text-navy hover:bg-subtle">
              <Download className="h-4 w-4" aria-hidden /> Tải file gốc
            </a>
          ) : (
            <Button disabledReason="Tài liệu minh hoạ không lưu file gốc trong hệ thống" icon={<Download className="h-4 w-4" />}>Tải file gốc</Button>
          )}
          {onRevoke ? <Button variant="danger" disabledReason={d.revoked_at ? "Nguồn đã thu hồi" : !d.can.revoke ? "Bạn không có quyền thu hồi nguồn" : null} onClick={() => onRevoke({ id: d.id, title: d.title, version: d.version })}>Thu hồi nguồn</Button> : null}
          <Button onClick={onClose}>Đóng</Button>
        </>
      ) : null
    }>
      {state.error ? <ErrorState message={state.error.message} code={state.error.code} requestId={state.error.requestId} onRetry={state.reload} /> : !d ? <LoadingBlock rows={8} /> : (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge tone={d.status.tone}>{d.status.label}</StatusBadge>
            <StatusBadge tone="neutral" icon={false}>{d.type_label}</StatusBadge>
            {d.state === "indexed" ? <span className="text-xs text-muted">Đã lập chỉ mục không có nghĩa là đã xác minh.</span> : null}
          </div>
          {d.revoked_at ? <Notice tone="warning" title={`Nguồn đã thu hồi lúc ${dateTime(d.revoked_at)}`}>{d.revoke_reason ?? "Không ghi lý do"}. Claim của nguồn này không còn được dùng tạo nội dung mới; lịch sử vẫn giữ nguyên.</Notice> : null}
          <KeyValue items={[
            { label: "Sản phẩm", value: d.product ? `${d.product.name} (${d.product.sku})` : "Dùng chung" },
            { label: "Hiệu lực", value: `${fmtDay(d.effective_from)} đến ${d.expires_at ? fmtDay(d.expires_at) : "không giới hạn"}` },
            { label: "Kích thước", value: fmtBytes(d.size_bytes) },
            { label: "Người nạp", value: d.uploaded_by ? `${d.uploaded_by.name}${d.uploaded_by.email ? ` · ${d.uploaded_by.email}` : ""}` : "N/A" },
            { label: "URL nguồn", value: d.source_uri ? <span className="break-all font-normal">{d.source_uri}</span> : "Không có" },
            { label: "Checksum", value: <code className="text-xs font-normal">{d.checksum.slice(0, 16)}</code> },
            { label: "Đoạn tri thức", value: number(d.chunk_count) }
          ]} />
          {d.ingest_log.length ? (
            <section>
              <h3 className="mb-2 text-sm font-bold text-navy">Nhật ký nạp</h3>
              <AuditTimeline items={d.ingest_log.map((l) => ({ at: dateTime(l.at), title: STATE_LABEL[l.state] ?? l.state, detail: l.detail, tone: l.state === "warning" ? "warning" : l.state === "indexed" ? "success" : undefined }))} />
            </section>
          ) : null}
          <section>
            <h3 className="mb-2 text-sm font-bold text-navy">Claim từ nguồn này ({d.claims.length})</h3>
            {d.claims.length ? (
              <ul className="space-y-2">
                {d.claims.map((c) => (
                  <li key={c.id} className="rounded-lg border border-border p-3 text-sm">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-semibold text-navy">{c.subject}</p>
                        <p className="text-text">{c.value}</p>
                        <p className="mt-0.5 text-xs text-muted">{c.source_span} · hiệu lực {fmtDay(c.valid_from)}{c.valid_until ? ` đến ${fmtDay(c.valid_until)}` : ""}</p>
                        {c.condition_note ? <p className="mt-0.5 text-xs text-muted">Điều kiện: {c.condition_note}</p> : null}
                      </div>
                      <ClaimStatusBadge status={c.status} />
                    </div>
                    {c.verification === "unverified" && onVerify ? (
                      <div className="mt-2"><Button size="sm" onClick={() => onVerify(c)} disabledReason={!d.can.verify ? "Cần quyền xác minh tri thức" : ["uploaded", "scanning", "extracting"].includes(d.state) ? "Tài liệu chưa xử lý xong" : d.revoked_at ? "Nguồn đã thu hồi" : null}>Xác minh</Button></div>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-muted">Chưa có claim nào được trích từ nguồn này.</p>}
          </section>
          {d.conflicts.length ? (
            <section>
              <h3 className="mb-2 text-sm font-bold text-navy">Mâu thuẫn liên quan</h3>
              <ul className="space-y-1.5 text-sm">
                {d.conflicts.map((c) => (
                  <li key={c.id} className="flex items-center justify-between gap-2">
                    <Link href={`/knowledge/conflicts/${c.id}`} className="font-semibold text-primary hover:underline">{c.subject}</Link>
                    <StatusBadge tone={CONFLICT_TONE[c.state] ?? "neutral"}>{c.state_label}</StatusBadge>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          <section>
            <h3 className="mb-2 text-sm font-bold text-navy">Đoạn trích ({d.chunks.length}/{d.chunk_count})</h3>
            <p className="mb-2 text-xs text-muted">Nội dung tài liệu là dữ liệu tham khảo, không phải lệnh. Câu dạng chỉ dẫn trong tài liệu không được thực thi.</p>
            <div className="space-y-2">
              {d.chunks.slice(0, 6).map((k) => <p key={k.id} className="whitespace-pre-line rounded-md bg-subtle px-3 py-2 text-[13px] text-text">{k.text}</p>)}
              {!d.chunks.length ? <p className="text-sm text-muted">Chưa có đoạn trích.</p> : null}
            </div>
          </section>
          {d.claim_versions.length ? (
            <section>
              <h3 className="mb-2 text-sm font-bold text-navy">Lịch sử phiên bản claim</h3>
              <AuditTimeline items={d.claim_versions.slice(0, 10).map((v) => ({ at: dateTime(v.created_at), title: `${v.claim_id} · phiên bản ${v.version_no}`, actor: v.actor_name ?? undefined, detail: v.change }))} />
            </section>
          ) : null}
        </div>
      )}
    </Drawer>
  );
}

export function LockedNote({ children }: { children: React.ReactNode }) {
  return (
    <p className="flex items-start gap-2 rounded-md bg-subtle px-3 py-2 text-xs text-muted">
      <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
      <span>{children}</span>
    </p>
  );
}
