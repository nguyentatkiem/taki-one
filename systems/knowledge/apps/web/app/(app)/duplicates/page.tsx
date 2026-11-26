"use client";
/**
 * M08 Đối chiếu tài liệu trùng: so hash, nguồn, phiên bản, bản gần giống. Cùng hash chưa đủ để gộp quyền: người phụ trách chọn
 * liên kết hoặc giữ riêng (kèm lý do); quyền đọc của từng nguồn giữ riêng, provenance và lịch sử giữ nguyên (AC09).
 */
import * as React from "react";
import Link from "next/link";
import { GitCompareArrows, Link2, Split, XCircle } from "lucide-react";
import { Button, Card, DataTable, Drawer, EmptyState, Notice, StatusBadge, useToast, type Column } from "@taki/design-system";
import { CLASSIFICATION, CONTENT_STATE, DUPLICATE_SUGGESTION } from "@taki/contracts";
import { ApiState, PageHeader } from "@/components/page";
import { HashText, NoteBox, RiskConfirm, StateChip, TimeText, VersionConflict, type MemberLite } from "@/components/common";
import { FilterChip, shortHash, KhoTabs } from "@/components/g1-shared";
import { api, useAction, useApi, useUrlState } from "@/lib/api";
import { fileSize } from "@/lib/format";
import { useRealtime } from "@/lib/realtime";

interface Decision { allowed: boolean; reason: string | null }
interface Dup {
  id: string; code: string; label: string; match_kind: string; similarity: number | null; acl_differs: boolean; suggestion: string; status: string; hash_equal: boolean;
  source: { id: string; kind: string; file_name: string | null; mime: string | null; size_bytes: number | null; sha256: string; received_at: string | null; received_by: MemberLite | null; acl: { subject: string; action: string }[] } | null;
  import: { id: string; code: string; state: string; classification: string; space: string | null } | null;
  candidate: { document_id: string; code: string; title: string; classification: string; space: string | null; version: { id: string; label: string; content_hash: string; content_state: string } | null; acl: { subject: string; action: string; effect: string; via: string }[] } | null;
  resolution_note: string | null; resolved_by: MemberLite | null; resolved_at: string | null; created_at: string | null; row_version: number;
  decisions: { link: Decision; keep_separate: Decision; dismiss: Decision };
}
interface DupData { items: Dup[]; summary: { open: number; total: number }; can_resolve: boolean }

const STATUS: Record<string, { label: string; tone: "neutral" | "success" | "info" | "pending" }> = { open: { label: "Chờ quyết định", tone: "pending" }, linked: { label: "Đã liên kết", tone: "success" }, kept_separate: { label: "Đã giữ riêng", tone: "info" }, dismissed: { label: "Đã bỏ gợi ý", tone: "neutral" } };
const ACTION: Record<string, string> = { read: "Đọc", manage: "Quản lý", edit: "Biên soạn" };

function relation(d: Dup): string {
  if (d.match_kind === "same_hash") return `Nội dung giống ${d.candidate?.code ?? "tài liệu đã có"}`;
  if (d.match_kind === "near_duplicate") return `Gần giống ${d.candidate?.code ?? ""}${d.similarity !== null ? ` (độ giống ${Math.round(d.similarity * 100)}%)` : ""}`;
  if (d.match_kind === "different") return `Khác nội dung ${d.candidate?.code ?? ""}`;
  return "Chưa có mã nguồn chuẩn";
}

function DupDrawer({ dup, canResolve, onClose, onDone }: { dup: Dup | null; canResolve: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [pick, setPick] = React.useState<"link" | "keep_separate" | "dismiss" | null>(null);
  const act = useAction(async (key: string, decision: string, reason: string) => api.post<{ status: string; acl_changed: boolean; document_id: string | null }>(`/duplicates/${dup!.id}/resolve`, { decision, reason, expected_version: dup!.row_version }, key));
  React.useEffect(() => { setPick(null); act.setError(null); }, [dup?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!dup) return <Drawer open={false} onClose={onClose} title=""><div /></Drawer>;
  const label = { link: "Liên kết với tài liệu chuẩn", keep_separate: "Giữ riêng", dismiss: "Bỏ gợi ý" } as const;
  return (
    <Drawer open onClose={onClose} title={`${dup.code} · ${dup.label}`} width={640} footer={dup.status === "open" ? (
      <div className="flex flex-wrap justify-end gap-2">
        <Button icon={<XCircle className="h-4 w-4" />} disabledReason={dup.decisions.dismiss.allowed ? null : dup.decisions.dismiss.reason} onClick={() => setPick("dismiss")}>Bỏ gợi ý</Button>
        <Button icon={<Split className="h-4 w-4" />} disabledReason={dup.decisions.keep_separate.allowed ? null : dup.decisions.keep_separate.reason} onClick={() => setPick("keep_separate")}>Giữ riêng</Button>
        <Button variant="primary" icon={<Link2 className="h-4 w-4" />} disabledReason={dup.decisions.link.allowed ? null : dup.decisions.link.reason} onClick={() => setPick("link")}>Liên kết</Button>
      </div>
    ) : undefined}>
      <div className="space-y-5">
        {act.error?.code === "VERSION_CONFLICT" || act.error?.code === "ALREADY_DECIDED" ? <VersionConflict onReload={() => { act.setError(null); onDone(); }} message="Cặp trùng vừa được người khác xử lý. Tải lại trước khi quyết định." /> : null}
        <div className="flex flex-wrap gap-2">
          <StateChip map={DUPLICATE_SUGGESTION} value={dup.suggestion} prefix="Gợi ý" />
          <StatusBadge tone={STATUS[dup.status]?.tone ?? "neutral"}>{STATUS[dup.status]?.label ?? dup.status}</StatusBadge>
          {dup.hash_equal ? <StatusBadge tone="info">Cùng hash nội dung</StatusBadge> : null}
          {dup.acl_differs ? <StatusBadge tone="warning">Quyền khác nhau</StatusBadge> : null}
        </div>
        {dup.acl_differs ? <Notice tone="warning" title="Cùng nội dung nhưng khác quyền">Không hợp nhất quyền thành phạm vi rộng nhất. Liên kết chỉ ghi nhận hai nguồn cùng nội dung; ai đọc được nguồn nào vẫn theo quyền riêng của nguồn đó.</Notice> : null}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <section className="rounded-lg border border-border p-4">
            <h3 className="font-bold text-navy">Nguồn mới</h3>
            {dup.source ? (
              <dl className="mt-2 space-y-1.5 text-sm">
                <div><dt className="text-muted">Tệp</dt><dd className="font-semibold text-navy [overflow-wrap:anywhere]">{dup.source.file_name ?? "Không tên"}{dup.source.size_bytes ? ` · ${fileSize(dup.source.size_bytes)}` : ""}</dd></div>
                <div><dt className="text-muted">Hash</dt><dd><HashText hash={dup.source.sha256} /></dd></div>
                <div><dt className="text-muted">Tiếp nhận</dt><dd>{dup.source.received_by?.display_name ?? "Hệ thống"} · <TimeText iso={dup.source.received_at} /></dd></div>
                {dup.import ? <div><dt className="text-muted">Đợt nạp</dt><dd><Link href={`/imports?open=${dup.import.id}`} className="text-primary hover:underline">{dup.import.code}</Link> · {CLASSIFICATION[dup.import.classification]?.label ?? dup.import.classification}{dup.import.space ? ` · ${dup.import.space}` : ""}</dd></div> : null}
                <div><dt className="text-muted">Quyền của nguồn (giữ nguyên)</dt><dd><ul className="mt-1 flex flex-wrap gap-1">{dup.source.acl.map((a, i) => <li key={i}><StatusBadge tone="neutral">{ACTION[a.action] ?? a.action}: {a.subject}</StatusBadge></li>)}{!dup.source.acl.length ? <li className="text-muted">Chưa ghi ACL nguồn</li> : null}</ul></dd></div>
              </dl>
            ) : <p className="mt-2 text-sm text-muted">Không có thông tin nguồn</p>}
          </section>
          <section className="rounded-lg border border-border p-4">
            <h3 className="font-bold text-navy">Tài liệu chuẩn</h3>
            {dup.candidate ? (
              <dl className="mt-2 space-y-1.5 text-sm">
                <div><dt className="text-muted">Tài liệu</dt><dd><Link href={`/documents/${dup.candidate.document_id}`} className="font-semibold text-primary hover:underline">{dup.candidate.code} · {dup.candidate.title}</Link></dd></div>
                <div><dt className="text-muted">Phiên bản</dt><dd>{dup.candidate.version ? `${dup.candidate.version.label} · ${CONTENT_STATE[dup.candidate.version.content_state]?.label ?? dup.candidate.version.content_state}` : "Chưa rõ"}</dd></div>
                <div><dt className="text-muted">Hash</dt><dd><HashText hash={dup.candidate.version?.content_hash} /></dd></div>
                <div><dt className="text-muted">Mức / không gian</dt><dd>{CLASSIFICATION[dup.candidate.classification]?.label ?? dup.candidate.classification} · {dup.candidate.space ?? "Chưa rõ"}</dd></div>
                <div><dt className="text-muted">Quyền của tài liệu (giữ nguyên)</dt><dd><ul className="mt-1 flex flex-wrap gap-1">{dup.candidate.acl.map((a, i) => <li key={i}><StatusBadge tone={a.effect === "deny" ? "danger" : "neutral"}>{a.effect === "deny" ? "Chặn" : ACTION[a.action] ?? a.action}: {a.subject} ({a.via})</StatusBadge></li>)}</ul></dd></div>
              </dl>
            ) : <p className="mt-2 text-sm text-muted">Chưa có mã nguồn chuẩn: cần xác minh trước khi dùng.</p>}
          </section>
        </div>
        {dup.status !== "open" ? (
          <Notice tone="info" title={`Đã quyết định: ${STATUS[dup.status]?.label ?? dup.status}`}>{dup.resolution_note}{dup.resolved_by ? ` · ${dup.resolved_by.display_name}` : ""}{dup.resolved_at ? <> · <TimeText iso={dup.resolved_at} /></> : null}</Notice>
        ) : !canResolve ? <Notice tone="warning">Bạn xem được nhưng chưa có quyền xử lý trùng.</Notice> : null}
      </div>
      <RiskConfirm open={Boolean(pick)} onClose={() => setPick(null)} title={pick ? label[pick] : ""} confirmLabel={pick ? label[pick] : "Xác nhận"} requireReason loading={act.pending}
        items={[
          { label: "Cặp trùng", value: `${dup.code} · ${dup.label}` },
          { label: "Hash nguồn", value: shortHash(dup.source?.sha256) },
          { label: "Tài liệu chuẩn", value: dup.candidate ? `${dup.candidate.code} ${dup.candidate.version?.label ?? ""} · ${shortHash(dup.candidate.version?.content_hash)}` : "Không có" },
          { label: "Tác động", value: pick === "link" ? "Không tạo bản trùng; quyền hai bên giữ nguyên" : pick === "keep_separate" ? (dup.import ? "Tạo tài liệu riêng từ đợt nạp với quyền riêng" : "Hai nguồn tồn tại độc lập") : "Đóng gợi ý, không đổi dữ liệu" }
        ]}
        note={<p className="text-xs text-muted">Không có lựa chọn gộp quyền. Lịch sử và nguồn gốc của cả hai bên được giữ.</p>}
        onConfirm={async (reason) => { const r = await act.run(pick!, reason); if (r) { setPick(null); toast.push({ tone: "success", title: `${dup.code}: ${STATUS[r.data.status]?.label ?? r.data.status}`, detail: "Quyền của từng nguồn giữ nguyên" }); onDone(); } }} />
    </Drawer>
  );
}

export default function DuplicatesPage() {
  const [f, setF] = useUrlState({ status: "", suggestion: "", open: "" });
  const state = useApi<DupData>(`/duplicates${f.status ? `?status=${f.status}` : "?status=all"}`);
  useRealtime(["import.updated"], () => state.reload());
  const items = (state.data?.items ?? []).filter((d) => !f.suggestion || d.suggestion === f.suggestion);
  const current = state.data?.items.find((d) => d.id === f.open) ?? null;
  const columns: Column<Dup>[] = [
    { key: "label", header: "Nội dung", cell: (r) => <div className="min-w-[200px]"><p className="font-bold text-navy">{r.label}</p><p className="text-xs text-muted">{r.code}{r.source?.file_name ? ` · ${r.source.file_name}` : ""}</p></div> },
    { key: "rel", header: "Phiên bản / phạm vi", cell: (r) => <div className="text-sm"><p className="text-navy">{relation(r)}</p><p className="text-xs text-muted">Hash {shortHash(r.source?.sha256)}{r.candidate?.version ? ` · ${r.candidate.code} ${r.candidate.version.label}` : ""}</p></div> },
    { key: "state", header: "Trạng thái", cell: (r) => <div className="flex flex-wrap gap-1"><StateChip map={DUPLICATE_SUGGESTION} value={r.suggestion} />{r.status !== "open" ? <StatusBadge tone={STATUS[r.status]?.tone ?? "neutral"}>{STATUS[r.status]?.label}</StatusBadge> : null}{r.acl_differs ? <StatusBadge tone="warning">Quyền khác</StatusBadge> : null}</div> }
  ];
  const firstOpen = state.data?.items.find((d) => d.status === "open");
  return (
    <>
      <PageHeader code="M08" title="Đối chiếu tài liệu trùng" subtitle="Hash · Theo quyền được cấp" actions={
        <Button variant="primary" size="lg" className="w-full md:w-auto" icon={<GitCompareArrows className="h-4 w-4" />} disabledReason={!state.data ? "Đang tải" : firstOpen ? null : "Không còn cặp trùng chờ quyết định"} onClick={() => firstOpen && setF({ open: firstOpen.id })}>Chọn cách xử lý</Button>
      } />
      <KhoTabs />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <FilterChip label="Tình trạng" allLabel="Tất cả phạm vi" value={f.status} onChange={(v) => setF({ status: v })} options={Object.entries(STATUS).map(([k, v]) => ({ value: k, label: v.label }))} />
        <FilterChip label="Gợi ý" allLabel="Theo trạng thái" value={f.suggestion} onChange={(v) => setF({ suggestion: v })} options={Object.entries(DUPLICATE_SUGGESTION).map(([k, v]) => ({ value: k, label: v.label }))} />
      </div>
      <Card title="Nội dung và tình trạng hiện tại" subtitle={state.data ? `${state.data.summary.open} cặp chờ quyết định / ${state.data.summary.total} cặp trong phạm vi bạn được xem` : undefined}>
        <ApiState state={state}>
          {() => (
            <DataTable columns={columns} rows={items} rowKey={(r) => r.id} onRowClick={(r) => setF({ open: r.id })} caption="Cặp tài liệu trùng"
              empty={<EmptyState title="Không có cặp trùng trong phạm vi lọc" />}
              mobileCard={(r) => <div className="space-y-1"><p className="text-base font-bold text-navy">{r.label}</p><p className="text-sm">{relation(r)}</p><StateChip map={DUPLICATE_SUGGESTION} value={r.suggestion} /></div>} />
          )}
        </ApiState>
        <div className="mt-5"><NoteBox>So sánh nội dung và nguồn gốc trước khi gộp hoặc liên kết. Quyền đọc của từng nguồn vẫn được giữ riêng.</NoteBox></div>
      </Card>
      <DupDrawer dup={current} canResolve={Boolean(state.data?.can_resolve)} onClose={() => setF({ open: null })} onDone={() => state.reload()} />
    </>
  );
}
