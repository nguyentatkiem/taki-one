"use client";
/**
 * S03 Danh sách nhân sự: lọc đơn vị/trạng thái/loại HĐ (URL), cursor, chọn hàng có nêu rõ phạm vi chọn,
 * thêm nhân sự có kiểm tra trùng (không tự gộp), nhập CSV hai pha xem trước/ghi, xuất theo phạm vi (không lương) qua job.
 */
import * as React from "react";
import Link from "next/link";
import { Download, FileSpreadsheet, Info, Link2, RotateCcw, Search, Upload, UserPlus, Users } from "lucide-react";
import { Button, Card, DataTable, Drawer, EmptyState, Field, Input, Modal, Notice, Select, StatusBadge, useToast, type Column } from "@taki/design-system";
import { api, useAction, useApi, useUrlState, qs, type ApiError } from "@/lib/api";
import { useSession } from "@/lib/session";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { EMP_TYPE_LABEL, FormError, G1Badge, d, positionsFor, useFieldErrors, useReference } from "./g1-shared";

interface EmpRow { employment_id: string; person_id: string | null; employee_code: string; full_name: string; unit_id: string | null; unit_name: string | null; position_title: string | null; employment_type: string; work_status: string; status: string; hire_date: string; exit_date: string | null; manager_name: string | null; employment_count: number }
interface EmpList { items: EmpRow[]; summary: { headcount: number; active: number; exiting: number; prehire: number; ended: number }; pending_duplicates: number | null }
interface Candidate { id: string; person_id: string; full_name: string | null; employee_codes: string[]; match_on: string[]; resolution: string }
interface ImportRow { row_no: number; full_name: string; phone_masked: string | null; unit_code: string; position_code: string; hire_date: string | null; employment_type: string; status: string; errors: { field: string; code: string; message: string }[]; created_employee_code: string | null; candidates: Candidate[] }
interface Batch { id: string; file_name: string; status: string; date_format: string | null; total_rows: number; ok_rows: number; error_rows: number; duplicate_rows: number; committed_rows: number; needs_date_format: boolean; already_committed?: boolean; created?: { employee_code: string }[]; rows: ImportRow[] }
interface DupItem { id: string; source: string; row_no: number | null; person: { full_name: string | null; employee_codes: string[] } | null; other_person: { full_name: string | null; employee_codes: string[] } | null; match_on: string[]; resolution: string; note: string | null; version: number }

const MATCH_LABEL: Record<string, string> = { phone: "số điện thoại", email: "email" };

function splitHeader(text: string): string[] {
  const line = text.replace(/^﻿/, "").split(/\r?\n/)[0] ?? "";
  const out: string[] = [];
  let cur = "";
  let q = false;
  for (const ch of line) {
    if (ch === '"') q = !q;
    else if (ch === "," && !q) { out.push(cur.trim()); cur = ""; }
    else cur += ch;
  }
  out.push(cur.trim());
  return out.filter(Boolean);
}

const MAP_FIELDS: { key: string; label: string; required: boolean; guess: RegExp }[] = [
  { key: "full_name", label: "Họ và tên", required: true, guess: /họ.*tên|full.?name|ten/i },
  { key: "birth_date", label: "Ngày sinh", required: false, guess: /ngày sinh|birth/i },
  { key: "phone", label: "Điện thoại", required: false, guess: /điện thoại|phone|sđt|sdt/i },
  { key: "personal_email", label: "Email cá nhân", required: false, guess: /email/i },
  { key: "unit_code", label: "Mã đơn vị", required: true, guess: /đơn vị|unit/i },
  { key: "position_code", label: "Mã vị trí", required: true, guess: /vị trí|position|chức danh/i },
  { key: "hire_date", label: "Ngày vào", required: true, guess: /ngày vào|hire|ngày bắt đầu/i },
  { key: "employment_type", label: "Loại hợp đồng", required: false, guess: /loại|type/i }
];

function ImportDrawer({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [file, setFile] = React.useState<{ name: string; content: string } | null>(null);
  const [headers, setHeaders] = React.useState<string[]>([]);
  const [mapping, setMapping] = React.useState<Record<string, string>>({});
  const [version, setVersion] = React.useState("employees_v1");
  const [fmt, setFmt] = React.useState("");
  const [batch, setBatch] = React.useState<Batch | null>(null);
  const [res, setRes] = React.useState<Record<number, string>>({});
  const fe = useFieldErrors();
  React.useEffect(() => { if (open) { setFile(null); setHeaders([]); setMapping({}); setBatch(null); setRes({}); setFmt(""); fe.clear(); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const onFile = async (f: File | undefined) => {
    if (!f) return;
    if (f.size > 1_000_000) { fe.setErr({ message: "Tệp quá lớn (tối đa 1 MB)", code: "VALIDATION_FAILED", status: 422 } as ApiError); return; }
    const content = await f.text();
    const h = splitHeader(content);
    setFile({ name: f.name, content });
    setHeaders(h);
    setMapping(Object.fromEntries(MAP_FIELDS.map((m) => [m.key, h.find((x) => m.guess.test(x)) ?? ""])));
    setBatch(null);
  };
  const preview = useAction(async (k) => api.post<Batch>("/employee-imports", { file_name: file!.name, content: file!.content, mapping_version: version, mapping: Object.fromEntries(Object.entries(mapping).filter(([, v]) => v)), ...(fmt ? { date_format: fmt } : {}) }, k), { silent: true });
  const commit = useAction(async (k) => api.post<Batch>(`/employee-imports/${batch!.id}/commit`, { resolutions: Object.entries(res).map(([row, v]) => (v.startsWith("link:") ? { row_no: Number(row), action: "link_existing", person_id: v.slice(5) } : { row_no: Number(row), action: v })) }, k), { silent: true });
  React.useEffect(() => { fe.setErr(preview.error ?? commit.error ?? null); }, [preview.error, commit.error]); // eslint-disable-line react-hooks/exhaustive-deps
  const doPreview = async () => { const r = await preview.run(); if (r) { setBatch(r.data); setRes({}); } };
  const doCommit = async () => {
    const r = await commit.run();
    if (r) { setBatch(r.data); toast.push({ tone: "success", title: r.data.already_committed ? "Tệp đã được nhập trước đó; không tạo trùng" : `Đã nhập ${r.data.created?.length ?? 0} hồ sơ` }); onDone(); }
  };
  const dupRows = batch?.rows.filter((r) => r.status === "duplicate") ?? [];
  const unresolved = dupRows.filter((r) => !res[r.row_no]).length;
  const missingMap = MAP_FIELDS.filter((m) => m.required && !mapping[m.key]).map((m) => m.label);
  const commitReason = !batch ? "Xem trước trước khi nhập" : batch.status === "committed" ? "Lô đã được nhập" : batch.needs_date_format ? "Chọn định dạng ngày và xem trước lại" : unresolved ? `Còn ${unresolved} dòng trùng chưa đối soát` : batch.ok_rows + dupRows.length === 0 ? "Không có dòng hợp lệ" : null;
  return (
    <Drawer open={open} onClose={onClose} title="Nhập Excel/CSV: xem trước dữ liệu" width={760}
      footer={<><Button onClick={onClose}>Huỷ</Button><Button onClick={doPreview} loading={preview.pending} disabledReason={!file ? "Chọn tệp CSV" : missingMap.length ? `Thiếu mapping: ${missingMap.join(", ")}` : null}>Xem trước</Button><Button variant="primary" onClick={doCommit} loading={commit.pending} disabledReason={commitReason}>Nhập sau khi đối soát</Button></>}>
      <div className="space-y-4">
        <Notice tone="info">Lưu tệp Excel dưới dạng CSV (UTF-8). Hệ thống không đoán ngày dạng 03/04: chọn định dạng ngày rõ ràng. Trùng điện thoại/email không tự gộp người; mỗi dòng trùng cần quyết định.</Notice>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Field label="Tệp CSV" htmlFor="imp-file" required className="sm:col-span-3"><Input id="imp-file" type="file" accept=".csv,text/csv" onChange={(e) => void onFile(e.target.files?.[0])} /></Field>
          <Field label="Phiên bản mapping" htmlFor="imp-ver" hint="Cùng tệp + cùng mapping = cùng lô (không nhập trùng)"><Input id="imp-ver" value={version} onChange={(e) => setVersion(e.target.value)} /></Field>
          <Field label="Định dạng ngày" htmlFor="imp-fmt" error={fe.f("date_format")} hint="Bắt buộc nếu tệp có ngày dạng dd/mm"><Select id="imp-fmt" value={fmt} onChange={(e) => setFmt(e.target.value)} invalid={Boolean(batch?.needs_date_format)}><option value="">Chưa chọn</option><option value="DD/MM/YYYY">Ngày/Tháng/Năm (DD/MM/YYYY)</option><option value="MM/DD/YYYY">Tháng/Ngày/Năm (MM/DD/YYYY)</option><option value="YYYY-MM-DD">Năm-Tháng-Ngày (YYYY-MM-DD)</option></Select></Field>
        </div>
        {headers.length ? (
          <fieldset className="rounded-lg border border-border p-3">
            <legend className="px-1 text-sm font-semibold text-navy">Ghép cột</legend>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {MAP_FIELDS.map((m) => (
                <Field key={m.key} label={m.label} htmlFor={`map-${m.key}`} required={m.required} error={fe.f(`mapping.${m.key}`)}>
                  <Select id={`map-${m.key}`} value={mapping[m.key] ?? ""} onChange={(e) => { setMapping((x) => ({ ...x, [m.key]: e.target.value })); setBatch(null); }}>
                    <option value="">Không dùng</option>
                    {headers.map((h) => <option key={h} value={h}>{h}</option>)}
                  </Select>
                </Field>
              ))}
            </div>
          </fieldset>
        ) : null}
        <FormError error={fe.err} />
        {batch ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <FileSpreadsheet className="h-4 w-4 text-success" aria-hidden /><b>{batch.file_name}</b>
              <span className="text-muted">{batch.total_rows} dòng · {batch.ok_rows} hợp lệ · {batch.duplicate_rows} trùng · {batch.error_rows} lỗi</span>
              <G1Badge state={batch.status === "committed" ? "committed" : "draft"} label={batch.status === "committed" ? "Đã nhập" : "Xem trước"} />
            </div>
            {batch.needs_date_format ? <Notice tone="danger" title="Ngày không rõ định dạng">Chọn định dạng ngày rồi bấm Xem trước lại. Hệ thống không tự đoán 03/04 là ngày 3 tháng 4 hay ngày 4 tháng 3.</Notice> : null}
            {dupRows.length && batch.status !== "committed" ? <Notice tone="warning" title={`${dupRows.length} hồ sơ trùng cần đối soát`}>Chọn bỏ qua, tạo người mới hoặc gắn với người đã có (tái tuyển) cho từng dòng.</Notice> : null}
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="w-full text-sm">
                <caption className="sr-only">Xem trước dòng nhập</caption>
                <thead className="bg-table-head text-left"><tr><th className="px-2 py-2">Dòng</th><th className="px-2 py-2">Họ và tên</th><th className="px-2 py-2">Điện thoại</th><th className="px-2 py-2">Đơn vị/Vị trí</th><th className="px-2 py-2">Ngày vào</th><th className="px-2 py-2">Vấn đề / quyết định</th></tr></thead>
                <tbody>
                  {batch.rows.map((r) => (
                    <tr key={r.row_no} className="border-t border-border align-top">
                      <td className="px-2 py-2 tabular-nums">{r.row_no}</td>
                      <td className="px-2 py-2">{r.full_name}{r.created_employee_code ? <span className="block text-xs text-success">{r.created_employee_code}</span> : null}</td>
                      <td className="px-2 py-2 tabular-nums">{r.phone_masked ?? "N/A"}</td>
                      <td className="px-2 py-2 text-xs">{r.unit_code} / {r.position_code}</td>
                      <td className="px-2 py-2">{r.hire_date ? d(r.hire_date) : "N/A"}</td>
                      <td className="px-2 py-2">
                        <G1Badge state={r.status} />
                        {r.errors.map((e) => <p key={e.code + e.field} className="mt-1 text-xs text-danger">{e.message}</p>)}
                        {r.status === "duplicate" && batch.status !== "committed" ? (
                          <div className="mt-1 space-y-1">
                            {r.candidates.map((c) => <p key={c.id} className="text-xs text-muted">Trùng {c.match_on.map((m) => MATCH_LABEL[m] ?? m).join(", ")} với {c.full_name} ({c.employee_codes.join(", ") || "chưa có mã"})</p>)}
                            <label className="sr-only" htmlFor={`res-${r.row_no}`}>Quyết định dòng {r.row_no}</label>
                            <Select id={`res-${r.row_no}`} value={res[r.row_no] ?? ""} onChange={(e) => setRes((x) => ({ ...x, [r.row_no]: e.target.value }))}>
                              <option value="">Chọn cách xử lý</option>
                              <option value="skip">Bỏ qua dòng này</option>
                              <option value="new_person">Tạo người mới (đã đối soát, không trùng)</option>
                              {r.candidates.map((c) => <option key={c.id} value={`link:${c.person_id}`}>Gắn với {c.full_name} (tái tuyển)</option>)}
                            </Select>
                          </div>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : null}
      </div>
    </Drawer>
  );
}

function AddEmployeeModal({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const ref = useReference();
  const [f, setF] = React.useState<Record<string, string>>({});
  const [dups, setDups] = React.useState<{ person_id: string; full_name: string; employee_codes: string[]; match_on: string[] }[] | null>(null);
  const fe = useFieldErrors();
  React.useEffect(() => { if (open) { setF({ employment_type: "full_time", fte: "1" }); setDups(null); fe.clear(); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (k: string, v: string) => setF((x) => ({ ...x, [k]: v }));
  const act = useAction(async (k, resolution?: { mode: "new_person" } | { mode: "link_existing"; person_id: string }) => api.post<{ employee_code: string; employment_id: string; rehire: boolean }>("/employees", {
    full_name: f.full_name, hire_date: f.hire_date, employment_type: f.employment_type, unit_id: f.unit_id, position_id: f.position_id, fte: f.fte,
    ...(f.birth_date ? { birth_date: f.birth_date } : {}), ...(f.phone ? { phone: f.phone } : {}), ...(f.personal_email ? { personal_email: f.personal_email } : {}), ...(f.probation_end ? { probation_end: f.probation_end } : {}),
    ...(resolution ? { duplicate_resolution: resolution } : {})
  }, k), { silent: true });
  const submit = async (resolution?: { mode: "new_person" } | { mode: "link_existing"; person_id: string }) => {
    fe.clear();
    const r = await act.run(resolution);
    if (r) { toast.push({ tone: "success", title: `Đã tạo ${r.data.employee_code}${r.data.rehire ? " (tái tuyển, cùng người)" : ""}` }); onDone(); onClose(); }
  };
  React.useEffect(() => {
    const e = act.error;
    if (!e) return;
    const c = (e.details?.duplicate_candidates as typeof dups) ?? null;
    if (e.code === "CONFLICT" && c) setDups(c);
    else fe.setErr(e);
  }, [act.error]); // eslint-disable-line react-hooks/exhaustive-deps
  const missing = ["full_name", "hire_date", "unit_id", "position_id"].filter((k) => !f[k]);
  return (
    <Modal open={open} onClose={onClose} title="Thêm nhân sự" size="lg" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" onClick={() => submit()} loading={act.pending} disabledReason={missing.length ? "Điền đủ trường bắt buộc" : dups ? "Chọn cách xử lý hồ sơ trùng bên trên" : null}>Tạo hồ sơ</Button></>}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Họ và tên" htmlFor="ne-name" required error={fe.f("full_name")}><Input id="ne-name" value={f.full_name ?? ""} onChange={(e) => set("full_name", e.target.value)} /></Field>
        <Field label="Ngày sinh" htmlFor="ne-birth" error={fe.f("birth_date")}><Input id="ne-birth" type="date" value={f.birth_date ?? ""} onChange={(e) => set("birth_date", e.target.value)} /></Field>
        <Field label="Điện thoại" htmlFor="ne-phone" hint="Không dùng làm khoá người; chỉ để đối soát trùng" error={fe.f("phone")}><Input id="ne-phone" value={f.phone ?? ""} onChange={(e) => { set("phone", e.target.value); setDups(null); }} /></Field>
        <Field label="Email cá nhân" htmlFor="ne-email" error={fe.f("personal_email")}><Input id="ne-email" type="email" value={f.personal_email ?? ""} onChange={(e) => { set("personal_email", e.target.value); setDups(null); }} /></Field>
        <Field label="Đơn vị" htmlFor="ne-unit" required error={fe.f("unit_id")}><Select id="ne-unit" value={f.unit_id ?? ""} onChange={(e) => { set("unit_id", e.target.value); set("position_id", ""); }}><option value="">Chọn đơn vị</option>{(ref.data?.units ?? []).map((u) => <option key={u.id} value={u.id}>{u.code} · {u.name}</option>)}</Select></Field>
        <Field label="Vị trí" htmlFor="ne-pos" required error={fe.f("position_id")}><Select id="ne-pos" value={f.position_id ?? ""} onChange={(e) => set("position_id", e.target.value)}><option value="">Chọn vị trí</option>{positionsFor(ref.data, f.unit_id ?? "").map((p) => <option key={p.id} value={p.id}>{p.code} · {p.title}</option>)}</Select></Field>
        <Field label="Ngày vào" htmlFor="ne-hire" required error={fe.f("hire_date")}><Input id="ne-hire" type="date" value={f.hire_date ?? ""} onChange={(e) => set("hire_date", e.target.value)} /></Field>
        <Field label="Kết thúc thử việc" htmlFor="ne-prob" error={fe.f("probation_end")}><Input id="ne-prob" type="date" value={f.probation_end ?? ""} onChange={(e) => set("probation_end", e.target.value)} /></Field>
        <Field label="Loại hợp đồng" htmlFor="ne-type"><Select id="ne-type" value={f.employment_type} onChange={(e) => set("employment_type", e.target.value)}>{Object.entries(EMP_TYPE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
        <Field label="FTE" htmlFor="ne-fte"><Select id="ne-fte" value={f.fte} onChange={(e) => set("fte", e.target.value)}><option value="1">1</option><option value="0.75">0,75</option><option value="0.5">0,5</option><option value="0.25">0,25</option></Select></Field>
      </div>
      <div className="mt-3"><FormError error={fe.err} /></div>
      {dups ? (
        <Notice tone="warning" title={`Phát hiện ${dups.length} hồ sơ có thể trùng`} className="mt-3">
          <p className="text-sm">Hệ thống không tự gộp người theo điện thoại/email. Đối soát rồi chọn:</p>
          <ul className="mt-2 space-y-2">
            {dups.map((c) => (
              <li key={c.person_id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-surface p-2 text-sm">
                <span><b>{c.full_name}</b> · {c.employee_codes.join(", ") || "chưa có mã"} · trùng {c.match_on.map((m) => MATCH_LABEL[m] ?? m).join(", ")}</span>
                <Button size="sm" icon={<Link2 className="h-4 w-4" />} onClick={() => submit({ mode: "link_existing", person_id: c.person_id })} loading={act.pending}>Gắn với người này (tái tuyển)</Button>
              </li>
            ))}
          </ul>
          <Button size="sm" className="mt-2" variant="secondary" onClick={() => submit({ mode: "new_person" })} loading={act.pending}>Không trùng, tạo người mới</Button>
        </Notice>
      ) : null}
    </Modal>
  );
}

function DuplicatesModal({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const list = useApi<DupItem[]>(open ? "/duplicate-candidates" : null);
  const [note, setNote] = React.useState<Record<string, string>>({});
  const act = useAction(async (k, it: DupItem) => api.post(`/duplicate-candidates/${it.id}/resolve`, { resolution: "not_duplicate", note: note[it.id] ?? "", expected_version: it.version }, k));
  return (
    <Modal open={open} onClose={onClose} title="Ứng viên trùng hồ sơ chờ đối soát" size="lg">
      <Notice tone="info">Hệ thống chỉ gợi ý trùng; không tự gộp người. Ứng viên từ lô nhập được xử lý khi xác nhận nhập.</Notice>
      <div className="mt-3">
        <ApiState state={list}>
          {(rows) => rows.length === 0 ? <EmptyState title="Không có ứng viên trùng chờ xử lý" /> : (
            <ul className="space-y-2">
              {rows.map((r) => (
                <li key={r.id} className="rounded-md border border-border p-3 text-sm">
                  <p><b>{r.person?.full_name}</b> ({r.person?.employee_codes.join(", ")}){r.other_person ? <> và <b>{r.other_person.full_name}</b> ({r.other_person.employee_codes.join(", ")})</> : r.row_no ? ` · dòng ${r.row_no} của lô nhập` : ""} · trùng {r.match_on.map((m) => MATCH_LABEL[m] ?? m).join(", ")}</p>
                  {r.source === "scan" ? (
                    <div className="mt-2 flex flex-wrap items-end gap-2">
                      <Field label="Ghi chú đối soát" htmlFor={`dup-${r.id}`} className="min-w-[220px] flex-1"><Input id={`dup-${r.id}`} value={note[r.id] ?? ""} onChange={(e) => setNote((x) => ({ ...x, [r.id]: e.target.value }))} /></Field>
                      <Button size="sm" loading={act.pending} disabledReason={(note[r.id] ?? "").trim().length < 5 ? "Ghi chú tối thiểu 5 ký tự" : null} onClick={async () => { const x = await act.run(r); if (x) { toast.push({ tone: "success", title: "Đã xác nhận hai hồ sơ là hai người khác nhau" }); list.reload(); onDone(); } }}>Xác nhận không trùng</Button>
                    </div>
                  ) : <p className="mt-1 text-xs text-muted">Xử lý trong màn Nhập Excel khi xác nhận lô.</p>}
                </li>
              ))}
            </ul>
          )}
        </ApiState>
      </div>
    </Modal>
  );
}

function ExportButton({ filters }: { filters: Record<string, string> }) {
  const { can } = useSession();
  const toast = useToast();
  const [job, setJob] = React.useState<{ export_id: string } | null>(null);
  const [finished, setFinished] = React.useState(false);
  const status = useApi<{ status: string; row_count: number | null; download_url: string | null; error: string | null }>(job ? `/employee-exports/${job.export_id}` : null, { pollMs: job && !finished ? 1500 : undefined });
  const act = useAction(async (k) => api.post<{ export_id: string; job_id: string }>("/employee-exports", { filters: Object.fromEntries(Object.entries(filters).filter(([, v]) => v)) }, k));
  React.useEffect(() => { if (status.data && ["ready", "failed", "expired"].includes(status.data.status)) setFinished(true); }, [status.data]);
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <Button variant="primary" icon={<Download className="h-4 w-4" />} loading={act.pending} disabledReason={can("report.export") ? null : "Cần quyền xuất báo cáo"} onClick={async () => { const r = await act.run(); if (r) { setFinished(false); setJob({ export_id: r.data.export_id }); toast.push({ tone: "info", title: "Đang tạo tệp xuất theo phạm vi (không lương)" }); } }}>Xuất theo quyền</Button>
      {job && status.data ? (
        status.data.status === "ready" && status.data.download_url ? <a className="text-sm font-semibold text-primary hover:underline" href={status.data.download_url}>Tải tệp ({status.data.row_count} dòng, hết hạn sau 24 giờ)</a>
          : status.data.status === "queued" ? <StatusBadge tone="pending">Đang xử lý</StatusBadge>
          : <StatusBadge tone="danger">{status.data.error ?? "Không tạo được tệp"}</StatusBadge>
      ) : null}
    </span>
  );
}

export function EmployeesScreen() {
  const { can } = useSession();
  const ref = useReference();
  const [url, setUrl] = useUrlState({ q: "", unit_id: "", status: "current", employment_type: "", sort: "employee_code", limit: "20" });
  const [cursors, setCursors] = React.useState<string[]>([]);
  const [term, setTerm] = React.useState(url.q);
  const [selected, setSelected] = React.useState<string[]>([]);
  const [importOpen, setImportOpen] = React.useState(false);
  const [addOpen, setAddOpen] = React.useState(false);
  const [dupOpen, setDupOpen] = React.useState(false);
  const cursor = cursors[cursors.length - 1] ?? null;
  const state = useApi<EmpList>(`/employees${qs({ q: url.q || null, unit_id: url.unit_id || null, status: url.status, employment_type: url.employment_type || null, sort: url.sort, limit: url.limit, cursor })}`);
  const filter = (patch: Record<string, string | null>) => { setUrl(patch); setCursors([]); setSelected([]); };
  React.useEffect(() => { const t = setTimeout(() => { if (term !== url.q) filter({ q: term || null }); }, 350); return () => clearTimeout(t); }, [term]); // eslint-disable-line react-hooks/exhaustive-deps
  const columns: Column<EmpRow>[] = [
    { key: "employee_code", header: "Mã nhân sự", sortable: true, sticky: true, cell: (r) => <Link className="text-primary hover:underline" href={`/employees/${r.employment_id}`}>{r.employee_code}</Link> },
    { key: "full_name", header: "Họ và tên", sortable: true, cell: (r) => <span className="flex items-center gap-2"><span aria-hidden className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary-soft text-xs font-bold text-primary">{r.full_name.split(" ").pop()?.[0]}</span><span>{r.full_name}{r.employment_count > 1 ? <span className="ml-1 text-xs text-muted">({r.employment_count} quan hệ LĐ)</span> : null}</span></span> },
    { key: "unit_name", header: "Đơn vị", sortable: true, cell: (r) => r.unit_name ?? "N/A" },
    { key: "position_title", header: "Chức danh", sortable: true, cell: (r) => r.position_title ?? "N/A" },
    { key: "hire_date", header: "Ngày vào", sortable: true, cell: (r) => d(r.hire_date) },
    { key: "status", header: "Trạng thái", sortable: true, cell: (r) => <span className="flex flex-wrap gap-1"><G1Badge state={r.status} />{r.status === "active" && r.work_status === "probation" ? <G1Badge state="probation" /> : null}</span> },
    { key: "manager", header: "Quản lý", cell: (r) => r.manager_name ?? "N/A", hideable: true },
    { key: "type", header: "Loại HĐ", cell: (r) => EMP_TYPE_LABEL[r.employment_type] ?? r.employment_type, hideable: true, defaultHidden: true }
  ];
  return (
    <div>
      <PageHeader title="Danh sách nhân sự" subtitle="Quản lý hồ sơ, quan hệ lao động và trạng thái nhân sự"
        actions={<>
          <Button icon={<UserPlus className="h-4 w-4" />} onClick={() => setAddOpen(true)} disabledReason={can("employee.edit") ? null : "Cần quyền sửa hồ sơ nhân sự"}>Thêm nhân sự</Button>
          <Button icon={<Upload className="h-4 w-4" />} onClick={() => setImportOpen(true)} disabledReason={can("employee.import") ? null : "Cần quyền nhập hồ sơ"}>Nhập Excel</Button>
          <ExportButton filters={{ q: url.q, unit_id: url.unit_id, status: url.status === "current" ? "" : url.status, employment_type: url.employment_type }} />
        </>} />
      <ApiState state={state}>
        {(data) => (
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-[260px_minmax(0,1fr)]">
              <Card bodyClassName="flex items-center gap-4"><span className="flex h-12 w-12 items-center justify-center rounded-lg bg-primary-soft text-primary"><Users className="h-6 w-6" aria-hidden /></span><div><p className="text-sm font-semibold text-navy">Tổng số nhân sự</p><p className="text-3xl font-extrabold text-navy tabular-nums">{data.summary.headcount}</p><p className="text-xs text-muted">{data.summary.prehire} chờ nhận việc · {data.summary.exiting} đang nghỉ việc</p></div></Card>
              <Notice tone="info" title="Không dùng số điện thoại làm khoá người; trùng hồ sơ cần đối soát.">
                Một người có thể có nhiều quan hệ lao động hợp lệ (tái tuyển, khác pháp nhân).{" "}
                {data.pending_duplicates ? <button type="button" className="font-semibold text-primary hover:underline" onClick={() => setDupOpen(true)}>{data.pending_duplicates} ứng viên trùng chờ đối soát</button> : null}
              </Notice>
            </div>
            <div className="flex flex-wrap items-end gap-3">
              <Field label="Tìm kiếm" htmlFor="emp-q" className="min-w-[220px] flex-1"><Input id="emp-q" value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Mã, họ tên, chức danh" /></Field>
              <Field label="Đơn vị" htmlFor="emp-unit"><Select id="emp-unit" value={url.unit_id} onChange={(e) => filter({ unit_id: e.target.value || null })}><option value="">Tất cả đơn vị</option>{(ref.data?.units ?? []).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select></Field>
              <Field label="Trạng thái" htmlFor="emp-status"><Select id="emp-status" value={url.status} onChange={(e) => filter({ status: e.target.value })}><option value="current">Đang làm + chờ nhận việc</option><option value="active">Đang làm</option><option value="prehire">Chờ nhận việc</option><option value="exiting">Đang nghỉ việc</option><option value="ended">Đã nghỉ</option><option value="all">Tất cả</option></Select></Field>
              <Field label="Loại hợp đồng" htmlFor="emp-type"><Select id="emp-type" value={url.employment_type} onChange={(e) => filter({ employment_type: e.target.value || null })}><option value="">Tất cả</option>{Object.entries(EMP_TYPE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
              <Button icon={<RotateCcw className="h-4 w-4" />} onClick={() => { setTerm(""); filter({ q: null, unit_id: null, status: "current", employment_type: null }); }}>Đặt lại</Button>
            </div>
            <MetaBar meta={state.meta} onRefresh={state.reload} />
            {selected.length ? <p className="text-sm text-navy" role="status">Đã chọn {selected.length} hồ sơ trên trang hiện tại (không phải toàn bộ {state.page?.total ?? 0} kết quả).</p> : null}
            <DataTable<EmpRow> rows={data.items} rowKey={(r) => r.employment_id} columns={columns} caption="Danh sách nhân sự"
              sort={url.sort} onSortChange={(s) => filter({ sort: s })} selectable selected={selected} onSelectedChange={setSelected}
              empty={<EmptyState title="Không có nhân sự phù hợp bộ lọc" description="Đổi bộ lọc hoặc thêm/nhập hồ sơ mới." icon={<Search className="h-6 w-6" />} />}
              mobileCard={(r) => <Link href={`/employees/${r.employment_id}`} className="block"><p className="font-semibold text-navy">{r.full_name}</p><p className="text-xs text-muted">{r.employee_code} · {r.unit_name} · {r.position_title}</p><div className="mt-1"><G1Badge state={r.status} /></div></Link>}
              footer={{ total: state.page?.total ?? null, nextCursor: state.page?.next_cursor ?? null, hasPrev: cursors.length > 0, onNext: () => state.page?.next_cursor && setCursors((c) => [...c, state.page!.next_cursor!]), onPrev: () => setCursors((c) => c.slice(0, -1)), source: "Hồ sơ nhân sự trong phạm vi", asOf: state.meta?.as_of ? d(state.meta.as_of) : null }} />
            <Card title="Quan hệ lao động của một người" icon={<Link2 className="h-5 w-5" />}>
              {data.items.filter((r) => r.employment_count > 1).length ? (
                <ul className="space-y-1 text-sm">{data.items.filter((r) => r.employment_count > 1).map((r) => <li key={r.employment_id}><Link href={`/employees/${r.employment_id}`} className="font-semibold text-primary hover:underline">{r.employee_code} {r.full_name}</Link> có {r.employment_count} quan hệ lao động (tái tuyển/kiêm nhiệm); lịch sử quan hệ cũ được giữ nguyên.</li>)}</ul>
              ) : <p className="flex items-center gap-2 text-sm text-muted"><Info className="h-4 w-4" aria-hidden />Trang hiện tại không có người nhiều quan hệ lao động. Mở hồ sơ 360 để xem lịch sử tái tuyển.</p>}
            </Card>
          </div>
        )}
      </ApiState>
      <ImportDrawer open={importOpen} onClose={() => setImportOpen(false)} onDone={state.reload} />
      <AddEmployeeModal open={addOpen} onClose={() => setAddOpen(false)} onDone={state.reload} />
      <DuplicatesModal open={dupOpen} onClose={() => setDupOpen(false)} onDone={state.reload} />
    </div>
  );
}

