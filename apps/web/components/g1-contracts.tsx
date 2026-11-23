"use client";
/**
 * S06 Hợp đồng và hồ sơ lao động: danh sách sắp hết hạn (loại không xác định thời hạn không có ngày kết thúc bị loại),
 * chi tiết phiên bản, phụ lục kế thừa có diff, tiến trình Nháp / Xem xét / Chờ ký / Có hiệu lực, bằng chứng ký.
 * Ký điện tử chưa cấu hình → nút gửi ký bị khoá, không bao giờ hiển thị "đã ký"; bản nháp không đổi điều khoản lương hiệu lực.
 */
import * as React from "react";
import Link from "next/link";
import { CircleAlert, Clock, ExternalLink, FileDiff, FileSignature, FileText, History, Info, Layers, Lock, Paperclip, Plus, Search, Send, ShieldCheck } from "lucide-react";
import { Button, Card, EmptyState, Field, Input, KeyValue, Modal, Notice, Select, StatusBadge, Tabs, Textarea, useToast } from "@taki/design-system";
import { api, useAction, useApi, useUrlState, qs } from "@/lib/api";
import { useSession } from "@/lib/session";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { ApprovalDialog, Money } from "@/components/common";
import { FormError, G1Badge, Redacted, Steps, d, positionsFor, useFieldErrors, useReference } from "./g1-shared";

interface ContractView { id: string; employment_id: string; employee_code: string | null; full_name: string | null; unit_name: string | null; contract_no: string; kind: string; kind_label: string; revision: number; parent_contract_id: string | null; status: string; display_state: string; effective_from: string; effective_to: string | null; days_to_expiry: number | null; expiring: boolean; expired_unrenewed: boolean; signed_at: string | null; signature_provider: string | null; signer_name: string | null; terms: { base: string | null; position_id: string | null; position_title: string | null; fte: string | null; note: string | null }; version: number }
interface Esign { name: string; provider: string | null; status: string; verified: boolean; usable: boolean; reason: string | null }
interface ListData { items: ContractView[]; counts: { expiring: number; active: number; draft: number; all: number }; esign: Esign }
interface Detail {
  contract: ContractView; base: ContractView | null; diff: { key: string; label: string; before: string | null; after: string | null; restricted: boolean; changed: boolean }[];
  chain: { id: string; contract_no: string; kind_label: string; revision: number; status: string; effective_from: string; effective_to: string | null; signed_at: string | null; signature_provider: string | null }[];
  attachments: { id: string; name: string; mime: string; size_bytes: number; scan_status: string; classification: string; created_at: string }[];
  timeline: { key: string; label: string; done: boolean; current?: boolean; at: string | null; by: string | null }[];
  review: { id: string; state: string; subject_hash: string; title: string; requested_by: string; requested_by_name: string | null; decided_by_name: string | null; decision: string | null } | null;
  esign: Esign; payroll_effect: string | null;
}

const SIG_SOURCE: Record<string, string> = { wet_ink_scan: "Ký tay, lưu bản quét", e_sign_unconfigured: "Ký điện tử (chưa cấu hình)" };

function NewVersionModal({ open, onClose, parent, onDone }: { open: boolean; onClose: () => void; parent: ContractView; onDone: (id: string) => void }) {
  const { can } = useSession();
  const toast = useToast();
  const ref = useReference();
  const [f, setF] = React.useState<Record<string, string>>({});
  const fe = useFieldErrors();
  React.useEffect(() => { if (open) { setF({ kind: "appendix" }); fe.clear(); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (k: string, v: string) => setF((x) => ({ ...x, [k]: v }));
  const canBase = can("comp.propose");
  const act = useAction(async (k) => api.post<ContractView>("/contract-versions", { parent_contract_id: parent.id, kind: f.kind, effective_from: f.effective_from, ...(f.effective_to ? { effective_to: f.effective_to } : {}), terms: { ...(f.base ? { base: f.base } : {}), ...(f.position_id ? { position_id: f.position_id } : {}), ...(f.fte ? { fte: f.fte } : {}), ...(f.note ? { note: f.note } : {}) }, reason: f.reason ?? "" }, k), { silent: true });
  React.useEffect(() => { fe.setErr(act.error); }, [act.error]); // eslint-disable-line react-hooks/exhaustive-deps
  const allUnits = ref.data?.units ?? [];
  return (
    <Modal open={open} onClose={onClose} title={`Tạo phụ lục / bản mới từ ${parent.contract_no}`} size="lg" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={!f.effective_from ? "Chọn ngày hiệu lực" : (f.reason ?? "").trim().length < 5 ? "Ghi lý do tối thiểu 5 ký tự" : null} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: `Đã tạo bản nháp ${r.data.contract_no}`, detail: "Bản nháp không thay điều khoản đang hiệu lực" }); onDone(r.data.id); onClose(); } }}>Tạo bản nháp</Button></>}>
      <Notice tone="info">Bản mới kế thừa điều khoản của bản đang có; chỉ trường bạn nhập thay đổi. Bản nháp không thay hợp đồng hiệu lực và không đổi lương trong bảng lương.</Notice>
      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Loại" htmlFor="nv-kind"><Select id="nv-kind" value={f.kind} onChange={(e) => set("kind", e.target.value)}><option value="appendix">Phụ lục hợp đồng</option><option value="fixed_term">Gia hạn: xác định thời hạn</option><option value="indefinite">Gia hạn: không xác định thời hạn</option></Select></Field>
        <Field label="Hiệu lực từ" htmlFor="nv-from" required error={fe.f("effective_from")}><Input id="nv-from" type="date" value={f.effective_from ?? ""} onChange={(e) => set("effective_from", e.target.value)} /></Field>
        <Field label="Hiệu lực đến" htmlFor="nv-to" hint={f.kind === "indefinite" ? "Không xác định thời hạn: bỏ trống" : f.kind === "fixed_term" ? "Bắt buộc với hợp đồng xác định thời hạn" : "Tuỳ chọn"} error={fe.f("effective_to")}><Input id="nv-to" type="date" value={f.effective_to ?? ""} disabled={f.kind === "indefinite"} onChange={(e) => set("effective_to", e.target.value)} /></Field>
        <Field label="Lương cơ bản mới (VND)" htmlFor="nv-base" hint={canBase ? "Bỏ trống: giữ điều khoản lương hiện tại" : "Chỉ C&B được nhập điều khoản lương"} error={fe.f("terms.base")}><Input id="nv-base" inputMode="numeric" value={f.base ?? ""} disabled={!canBase} onChange={(e) => set("base", e.target.value.replace(/[^\d]/g, ""))} /></Field>
        <Field label="Vị trí" htmlFor="nv-pos" error={fe.f("terms.position_id")}><Select id="nv-pos" value={f.position_id ?? ""} onChange={(e) => set("position_id", e.target.value)}><option value="">Giữ nguyên</option>{allUnits.flatMap((u) => positionsFor(ref.data, u.id)).filter((p, i, a) => a.findIndex((x) => x.id === p.id) === i).map((p) => <option key={p.id} value={p.id}>{p.code} · {p.title}</option>)}</Select></Field>
        <Field label="FTE" htmlFor="nv-fte"><Select id="nv-fte" value={f.fte ?? ""} onChange={(e) => set("fte", e.target.value)}><option value="">Giữ nguyên</option><option value="1">1</option><option value="0.75">0,75</option><option value="0.5">0,5</option></Select></Field>
        <Field label="Ghi chú điều khoản" htmlFor="nv-note" className="sm:col-span-2"><Input id="nv-note" value={f.note ?? ""} onChange={(e) => set("note", e.target.value)} /></Field>
        <Field label="Lý do" htmlFor="nv-reason" required error={fe.f("reason")} className="sm:col-span-2"><Textarea id="nv-reason" rows={2} value={f.reason ?? ""} onChange={(e) => set("reason", e.target.value)} /></Field>
      </div>
      <div className="mt-3"><FormError error={fe.err} /></div>
    </Modal>
  );
}

function Attachments({ det, onDone }: { det: Detail; onDone: () => void }) {
  const { can } = useSession();
  const toast = useToast();
  const link = useAction(async (k, id: string) => api.post<{ url: string; expires_at: string }>(`/contract-files/${id}/link`, {}, k));
  const up = useAction(async (k, file: File) => {
    const buf = await file.arrayBuffer();
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", buf))).map((b) => b.toString(16).padStart(2, "0")).join("");
    return api.post<{ scan_status: string; blocked: boolean }>(`/contract-versions/${det.contract.id}/attachments`, { name: file.name, mime: file.type || "application/octet-stream", size_bytes: file.size, checksum: `sha256:${hash}` }, k);
  });
  return (
    <div className="space-y-3">
      {det.attachments.length ? (
        <ul className="divide-y divide-border">
          {det.attachments.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
              <span className="flex items-center gap-2"><Paperclip className="h-4 w-4 text-muted" aria-hidden />{a.name}<span className="text-xs text-muted">{Math.round(a.size_bytes / 1024)} KB · {a.classification}</span></span>
              <span className="flex items-center gap-2">
                <StatusBadge tone={a.scan_status === "clean" ? "success" : a.scan_status === "pending" ? "pending" : "danger"}>{a.scan_status === "clean" ? "Đã quét, sạch" : a.scan_status === "infected" ? "Nhiễm mã độc, đã chặn" : "Chờ quét"}</StatusBadge>
                <Button size="sm" icon={<ExternalLink className="h-4 w-4" />} loading={link.pending} disabledReason={a.scan_status !== "clean" ? "Tệp chưa sạch; không cấp đường dẫn" : null} onClick={async () => { const r = await link.run(a.id); if (r) { window.open(r.data.url, "_blank", "noopener"); toast.push({ tone: "info", title: "Đường dẫn tải dùng một lần, hết hạn sau 5 phút" }); } }}>Mở</Button>
              </span>
            </li>
          ))}
        </ul>
      ) : <EmptyState title="Chưa có bằng chứng ký" description="Đính kèm bản quét (PDF/JPG/PNG, tối đa 10 MB). Tệp được quét mã độc trước khi cho tải." />}
      <Field label="Đính kèm tệp" htmlFor="ct-file" hint="Môi trường demo chỉ lưu thông tin tệp (tên, loại, dung lượng, checksum), không lưu nội dung">
        <Input id="ct-file" type="file" accept="application/pdf,image/jpeg,image/png" disabled={!can("contract.manage") || up.pending} onChange={async (e) => { const file = e.target.files?.[0]; if (!file) return; const r = await up.run(file); e.target.value = ""; if (r) { toast.push({ tone: r.data.blocked ? "warning" : "success", title: r.data.blocked ? "Tệp không qua quét mã độc; đã chặn tải" : "Đã đính kèm và quét sạch" }); onDone(); } }} />
      </Field>
    </div>
  );
}

export function ContractsScreen() {
  const { can, session } = useSession();
  const toast = useToast();
  const [url, setUrl] = useUrlState({ tab: "expiring", q: "", id: "", dtab: "terms" });
  const list = useApi<ListData>(`/contracts${qs({ tab: url.tab, q: url.q || null })}`);
  const selId = url.id || list.data?.items[0]?.id || "";
  const det = useApi<Detail>(selId ? `/contracts/${selId}` : null);
  const [modal, setModal] = React.useState<"new" | "review" | null>(null);
  const submit = useAction(async (k, c: ContractView) => api.post(`/contract-versions/${c.id}/submit`, { expected_version: c.version }, k));
  const sign = useAction(async (k, c: ContractView) => api.post(`/signature-jobs`, { contract_id: c.id }, k));
  const approve = useAction(async (k, c: ContractView, b: { decision: string; reason: string; expected_subject_hash: string }) => api.post(`/contract-versions/${c.id}/approve`, b, k));
  const reload = () => { list.reload(); det.reload(); };
  const diffRef = React.useRef<HTMLDivElement>(null);
  return (
    <div>
      <PageHeader title="Hợp đồng và hồ sơ lao động" subtitle="Quản lý hợp đồng · Phụ lục · Thời hạn · Bằng chứng ký" />
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]">
        <Card bodyClassName="p-0">
          <div className="px-4 pt-3">
            <Tabs value={url.tab} onChange={(v) => setUrl({ tab: v, id: null })} tabs={[
              { key: "expiring", label: <><Clock className="h-4 w-4" aria-hidden />Sắp hết hạn (≤ 30 ngày)</>, badge: list.data ? <StatusBadge tone="info" icon={false}>{list.data.counts.expiring}</StatusBadge> : undefined },
              { key: "active", label: "Đang hiệu lực" }, { key: "draft", label: "Nháp/chờ ký", badge: list.data ? <StatusBadge tone="neutral" icon={false}>{list.data.counts.draft}</StatusBadge> : undefined }, { key: "all", label: <><Layers className="h-4 w-4" aria-hidden />Tất cả</> }
            ]} />
            <Field label={<span className="sr-only">Tìm hợp đồng</span>} htmlFor="ct-q" className="my-3"><Input id="ct-q" placeholder="Tìm theo mã HĐ, tên, đơn vị" value={url.q} onChange={(e) => setUrl({ q: e.target.value || null, id: null })} /></Field>
          </div>
          <ApiState state={list}>
            {(l) => l.items.length === 0 ? <div className="p-4"><EmptyState title="Không có hợp đồng trong mục này" icon={<Search className="h-6 w-6" />} /></div> : (
              <ul className="max-h-[640px] divide-y divide-border overflow-y-auto">
                {l.items.map((c) => (
                  <li key={c.id}>
                    <button type="button" onClick={() => setUrl({ id: c.id })} aria-pressed={c.id === selId} className={`grid w-full grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_auto] items-start gap-2 px-4 py-3 text-left text-sm hover:bg-primary-soft/40 ${c.id === selId ? "bg-primary-soft/60" : ""}`}>
                      <span className="min-w-0"><span className="flex items-center gap-1.5 font-semibold text-navy"><FileText className="h-4 w-4 shrink-0 text-primary" aria-hidden /><span className="truncate">{c.contract_no}</span></span><span className="block text-xs text-muted">Phiên bản: v{c.revision} · {c.kind_label}</span></span>
                      <span className="min-w-0"><span className="block truncate font-semibold">{c.employee_code}</span><span className="block truncate text-xs text-muted">{c.full_name} · {c.unit_name}</span></span>
                      <span className="text-right">{c.expired_unrenewed ? <StatusBadge tone="danger">Đã hết hạn</StatusBadge> : c.expiring ? <><StatusBadge tone="warning">Sắp hết hạn</StatusBadge><span className="block text-xs text-muted">{d(c.effective_to)} (còn {c.days_to_expiry} ngày)</span></> : <G1Badge state={c.display_state === "active" ? "effective" : c.display_state} />}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </ApiState>
        </Card>
        <div className="min-w-0">
          {selId ? (
            <ApiState state={det}>
              {(x) => {
                const c = x.contract;
                const stepState = (s: Detail["timeline"][number]) => (s.done ? "done" as const : s.current ? "current" as const : "todo" as const);
                const isReviewer = Boolean(x.review && x.review.state === "pending" && session?.current?.roles.includes("final_approver") && x.review.requested_by !== session?.user.id);
                const primary = c.status === "draft" && !x.review?.state?.includes("pending")
                  ? <Button variant="primary" icon={<Send className="h-4 w-4" />} loading={submit.pending} disabledReason={can("contract.manage") ? null : "Cần quyền quản lý hợp đồng"} onClick={async () => { const r = await submit.run(c); if (r) { toast.push({ tone: "success", title: "Đã gửi xem xét nội dung" }); reload(); } else reload(); }}>Gửi quy trình ký</Button>
                  : x.review?.state === "pending"
                    ? <Button variant="primary" icon={<ShieldCheck className="h-4 w-4" />} onClick={() => setModal("review")} disabledReason={isReviewer ? null : "Đang chờ người duyệt cuối xem xét nội dung"}>Duyệt nội dung</Button>
                    : c.status === "pending_signature"
                      ? <Button variant="primary" icon={<FileSignature className="h-4 w-4" />} loading={sign.pending} disabledReason={x.esign.usable ? null : x.esign.reason} onClick={async () => { const r = await sign.run(c); if (r) toast.push({ tone: "info", title: "Đã xếp hàng gửi ký; trạng thái ký chỉ đổi khi nhà cung cấp xác nhận" }); reload(); }}>Gửi ký điện tử</Button>
                      : <Button variant="primary" icon={<Send className="h-4 w-4" />} disabledReason="Hợp đồng đã có hiệu lực hoặc đã kết thúc; tạo phụ lục để thay đổi">Gửi quy trình ký</Button>;
                return (
                  <Card>
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2"><FileText className="h-6 w-6 text-primary" aria-hidden /><h2 className="text-xl font-extrabold text-navy">{c.contract_no} (v{c.revision})</h2>{c.expiring ? <StatusBadge tone="warning">Sắp hết hạn</StatusBadge> : <G1Badge state={c.display_state === "active" ? "effective" : c.display_state} />}</div>
                        <p className="text-sm text-text">Nhân sự: <b>{c.employee_code}</b> · Đơn vị: {c.unit_name} · Loại: {c.kind_label}</p>
                        <p className="text-sm text-muted">Hiệu lực: {d(c.effective_from)} - {c.effective_to ? d(c.effective_to) : "không xác định"}{c.days_to_expiry !== null && c.days_to_expiry >= 0 ? ` (còn ${c.days_to_expiry} ngày)` : ""}</p>
                      </div>
                      <Link href={`/employees/${c.employment_id}`} className="inline-flex items-center gap-1 rounded-md border border-primary px-3 py-1.5 text-sm font-semibold text-primary hover:bg-primary-soft">Hồ sơ lao động<ExternalLink className="h-4 w-4" aria-hidden /></Link>
                    </div>
                    <div className="mt-5"><Steps steps={x.timeline.map((s) => ({ key: s.key, label: s.label, sub: s.at ? d(s.at) : s.current ? "Đang ở bước này" : undefined, state: stepState(s) }))} /></div>
                    <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border px-4 py-3">
                      <span className="flex flex-wrap items-center gap-2 text-sm font-semibold text-navy"><FileSignature className="h-5 w-5 text-primary" aria-hidden />Kết nối ký điện tử (e-sign)<StatusBadge tone={x.esign.usable ? "success" : "danger"} icon={<CircleAlert className="h-3.5 w-3.5" aria-hidden />}>{x.esign.usable ? "Đã xác minh" : "Chưa cấu hình"}</StatusBadge></span>
                      <Button size="sm" icon={<Lock className="h-4 w-4" />} disabledReason={x.esign.usable ? (c.status === "pending_signature" ? null : "Chỉ gửi ký bản đã duyệt nội dung") : x.esign.reason} onClick={async () => { const r = await sign.run(c); if (r) toast.push({ tone: "info", title: "Đã xếp hàng gửi ký" }); reload(); }}>Gửi ký điện tử</Button>
                    </div>
                    {x.payroll_effect ? <Notice tone="warning" className="mt-3">{x.payroll_effect}</Notice> : null}
                    <div ref={diffRef}>
                      <Tabs value={url.dtab} onChange={(v) => setUrl({ dtab: v })} className="mt-4" tabs={[{ key: "terms", label: "Điều khoản lương" }, { key: "info", label: "Thông tin hợp đồng" }, { key: "chain", label: `Phụ lục và phiên bản (${x.chain.length})` }, { key: "evidence", label: `Bằng chứng ký (${x.attachments.length})` }]} />
                    </div>
                    <div className="mt-4">
                      {url.dtab === "terms" ? (
                        x.base ? (
                          <div className="overflow-x-auto">
                            <table className="w-full text-sm">
                              <caption className="sr-only">So sánh điều khoản giữa phiên bản</caption>
                              <thead className="bg-table-head text-left"><tr><th className="px-3 py-2">Điều khoản</th><th className="px-3 py-2">{x.base.contract_no} (v{x.base.revision})</th><th className="px-3 py-2">{c.contract_no} (v{c.revision}){c.status === "draft" ? " · dự thảo" : ""}</th></tr></thead>
                              <tbody>{x.diff.map((r) => <tr key={r.key} className={`border-t border-border ${r.changed ? "bg-warning-soft/40" : ""}`}><td className="px-3 py-2 font-semibold text-navy">{r.label}{r.changed ? <span className="ml-1 text-xs font-normal text-warning">(đổi)</span> : null}</td><td className="px-3 py-2">{r.restricted ? <Redacted /> : r.key === "base" ? <Money value={r.before} /> : r.before ?? "N/A"}</td><td className="px-3 py-2">{r.restricted ? <Redacted /> : r.key === "base" ? <Money value={r.after} /> : r.after ?? "N/A"}</td></tr>)}</tbody>
                            </table>
                          </div>
                        ) : (
                          <KeyValue items={[{ label: "Lương cơ bản theo hợp đồng", value: c.terms.base === null && det.meta?.redacted_fields?.includes("terms.base") ? <Redacted /> : <Money value={c.terms.base} /> }, { label: "Vị trí", value: c.terms.position_title ?? "N/A" }, { label: "FTE", value: c.terms.fte ?? "N/A" }, { label: "Ghi chú", value: c.terms.note ?? "N/A" }]} />
                        )
                      ) : url.dtab === "info" ? (
                        <KeyValue items={[{ label: "Số hợp đồng", value: c.contract_no }, { label: "Loại", value: c.kind_label }, { label: "Trạng thái", value: <G1Badge state={c.display_state === "active" ? "effective" : c.display_state} /> }, { label: "Ngày ký", value: c.signed_at ? d(c.signed_at) : "Chưa ký" }, { label: "Người ký", value: c.signer_name ?? "N/A" }, { label: "Nguồn ký", value: c.signature_provider ? SIG_SOURCE[c.signature_provider] ?? c.signature_provider : "Chưa ký" }, { label: "Duyệt nội dung", value: x.review ? `${x.review.state === "pending" ? "Chờ duyệt" : x.review.decision === "approved" ? "Đã duyệt" : x.review.state} · gửi bởi ${x.review.requested_by_name ?? "N/A"}${x.review.decided_by_name ? ` · duyệt bởi ${x.review.decided_by_name}` : ""}` : "Chưa gửi" }]} />
                      ) : url.dtab === "chain" ? (
                        <ol className="space-y-2">{x.chain.map((v) => <li key={v.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border p-2.5 text-sm"><button type="button" className="text-left" onClick={() => setUrl({ id: v.id })}><b className="text-primary">{v.contract_no}</b> · v{v.revision} · {v.kind_label}<span className="block text-xs text-muted">{d(v.effective_from)} - {v.effective_to ? d(v.effective_to) : "không xác định"}</span></button><G1Badge state={v.status === "active" ? "effective" : v.status} /></li>)}</ol>
                      ) : <Attachments det={x} onDone={det.reload} />}
                    </div>
                    <div className="mt-5 flex flex-wrap gap-2">
                      <Button icon={<Plus className="h-4 w-4" />} onClick={() => setModal("new")} disabledReason={!can("contract.manage") ? "Cần quyền quản lý hợp đồng" : ["draft", "cancelled", "terminated"].includes(c.status) ? "Chỉ tạo phụ lục từ hợp đồng đã/đang có hiệu lực" : null}>Tạo phụ lục</Button>
                      <Button icon={<FileDiff className="h-4 w-4" />} onClick={() => { setUrl({ dtab: "terms" }); diffRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }); }} disabledReason={x.base ? null : "Bản đầu tiên, chưa có phiên bản để so sánh"}>Xem khác biệt</Button>
                      {primary}
                    </div>
                    {modal === "new" ? <NewVersionModal open onClose={() => setModal(null)} parent={c} onDone={(id) => { setUrl({ id, tab: "draft" }); reload(); }} /> : null}
                    {modal === "review" && x.review ? (
                      <ApprovalDialog open onClose={() => setModal(null)} pending={approve.pending}
                        subject={{ title: "Duyệt nội dung hợp đồng/phụ lục", target: `${c.contract_no} · ${c.employee_code} ${c.full_name}`, version: c.version, hash: x.review.subject_hash, evidence: <ul className="list-disc pl-5">{x.diff.filter((r) => r.changed).map((r) => <li key={r.key}>{r.label}: {r.restricted ? "đã ẩn" : `${r.before ?? "N/A"} → ${r.after ?? "N/A"}`}</li>)}</ul>, warnings: ["Duyệt nội dung chỉ chuyển sang Chờ ký; không ghi nhận đã ký và không đổi lương trong bảng lương"] }}
                        onDecide={async (b) => { const r = await approve.run(c, b); if (r) { toast.push({ tone: "success", title: b.decision === "approved" ? "Đã duyệt nội dung: chờ ký" : "Đã trả lại bản nháp" }); setModal(null); } reload(); }} />
                    ) : null}
                  </Card>
                );
              }}
            </ApiState>
          ) : <Card><EmptyState title="Chọn hợp đồng để xem chi tiết" icon={<History className="h-6 w-6" />} /></Card>}
          <MetaBar meta={det.meta ?? list.meta} onRefresh={reload} />
        </div>
      </div>
      <Notice tone="info" className="mt-5"><span className="inline-flex items-start gap-2"><Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />Bản nháp không thay hợp đồng hiệu lực; chữ ký cần nhà cung cấp đã xác minh.</span></Notice>
    </div>
  );
}
