"use client";
/**
 * G3 · M14 Cấu hình pipeline: giai đoạn, tiêu chí vào, xác suất quy ước, bắt buộc bước tiếp, lý do mất. Lưu = tạo phiên bản mới.
 * Không xoá giai đoạn đang có cơ hội mở nếu chưa chọn nơi chuyển. Đổi xác suất chỉ áp dụng cho snapshot mới.
 * Người không có quyền pipeline.configure xem ở chế độ chỉ đọc (máy chủ vẫn kiểm quyền khi lưu).
 */
import * as React from "react";
import { ArrowDown, ArrowUp, Plus, Save, Trash2 } from "lucide-react";
import { Button, Card, Checkbox, ConfirmDialog, Field, Input, Modal, Notice, Select, StatusBadge, Toggle, cn, useToast } from "@taki/design-system";
import { PageHeader, ApiState, MetaBar } from "@/components/page";
import { api, useAction, useApi, useUrlState } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { dateTime } from "@/lib/format";
import { ServerProblem, type Crit, type MemberV } from "./g3-common";

interface ConfigStage { id: string; key: string; name: string; position: number; probability: string; entry_criteria: string[]; entry_criteria_view: Crit[]; is_won: boolean; is_lost: boolean; in_use: { open: number; closed: number } }
interface ConfigData {
  pipeline: { id: string; code: string; name: string; kind: string; require_next_action: boolean; config_version: number; updated_at: string };
  stages: ConfigStage[];
  retired_stages: { id: string; name: string; retired_at: string | null }[];
  criteria_catalog: Crit[];
  versions: { id: string; config_version: number; note: string | null; created_by: MemberV | null; created_at: string; migration_plan: { from_name: string; to_name: string; open_count: number }[] | null; stages: { name: string; probability: string }[]; effective_from: string }[];
  loss_reasons: { id: string; code: string; label: string; requires_competitor: boolean; active: boolean; position: number; used_count: number; counts_in_win_rate: boolean }[];
  can_configure: boolean;
  counts_scope: string;
}
interface DraftStage { uid: string; id?: string; name: string; probability: string; entry_criteria: string[]; in_use: { open: number; closed: number } }

let seq = 0;
const newUid = () => `n${++seq}`;

function CriteriaModal({ open, onClose, catalog, value, onChange }: { open: boolean; onClose: () => void; catalog: Crit[]; value: string[]; onChange: (v: string[]) => void }) {
  const [v, setV] = React.useState(value);
  React.useEffect(() => { if (open) setV(value); }, [open, value]);
  return (
    <Modal open={open} onClose={onClose} title="Điều kiện chuyển vào giai đoạn" size="sm" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" onClick={() => { onChange(catalog.map((c) => c.key).filter((k) => v.includes(k))); onClose(); }}>Áp dụng</Button></>}>
      <p className="mb-3 text-sm text-muted">Máy chủ kiểm các điều kiện này mỗi khi chuyển cơ hội vào giai đoạn (kể cả kéo thả).</p>
      <div className="space-y-2.5">
        {catalog.map((c) => <Checkbox key={c.key} label={c.label} checked={v.includes(c.key)} onChange={(on) => setV(on ? [...v, c.key] : v.filter((x) => x !== c.key))} />)}
      </div>
    </Modal>
  );
}

function LossReasons({ c, reload }: { c: ConfigData; reload: () => void }) {
  const toast = useToast();
  const [nf, setNf] = React.useState({ code: "", label: "", requires_competitor: false });
  const [del, setDel] = React.useState<ConfigData["loss_reasons"][number] | null>(null);
  const create = useAction(async (key) => (await api.post("/loss-reasons", nf, key)).data, { silent: true });
  const patch = useAction(async (key, id: string, body: Record<string, unknown>) => (await api.patch(`/loss-reasons/${id}`, body, key)).data);
  const remove = useAction(async (key, id: string) => (await api.del<{ deleted: boolean; deactivated: boolean }>(`/loss-reasons/${id}`, key)).data);
  const ro = c.can_configure ? null : "Cần quyền cấu hình pipeline (giám đốc kinh doanh)";
  const fe = create.error?.fieldErrors ?? {};
  return (
    <Card title="Lý do mất" subtitle="Cấu hình tập trung; lý do đã dùng chỉ được ngừng dùng để giữ lịch sử">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[560px] text-sm">
          <caption className="sr-only">Danh sách lý do mất</caption>
          <thead className="bg-table-head text-left text-navy"><tr><th className="px-3 py-2">Lý do</th><th className="px-3 py-2">Mã</th><th className="px-3 py-2">Cần ghi đối thủ</th><th className="px-3 py-2">Đang dùng</th><th className="px-3 py-2 text-right">Đã dùng</th><th className="px-3 py-2"><span className="sr-only">Thao tác</span></th></tr></thead>
          <tbody>
            {c.loss_reasons.map((r) => (
              <tr key={r.id} className="border-t border-border">
                <td className="px-3 py-2"><span className={cn("font-semibold", r.active ? "text-navy" : "text-muted line-through")}>{r.label}</span>{!r.counts_in_win_rate ? <span className="block text-xs text-muted">Không tính là cơ hội mất trong tỷ lệ thắng</span> : null}</td>
                <td className="px-3 py-2 font-mono text-xs text-muted">{r.code}</td>
                <td className="px-3 py-2"><Toggle label={`Cần ghi đối thủ: ${r.label}`} checked={r.requires_competitor} disabled={Boolean(ro)} disabledReason={ro ?? undefined} onChange={async (v) => { if (await patch.run(r.id, { requires_competitor: v })) reload(); }} /></td>
                <td className="px-3 py-2"><Toggle label={`Đang dùng: ${r.label}`} checked={r.active} disabled={Boolean(ro)} disabledReason={ro ?? undefined} onChange={async (v) => { if (await patch.run(r.id, { active: v })) reload(); }} /></td>
                <td className="px-3 py-2 text-right tabular-nums">{r.used_count}</td>
                <td className="px-3 py-2 text-right"><Button size="sm" variant="ghost" aria-label={`Xoá lý do ${r.label}`} icon={<Trash2 className="h-4 w-4" />} disabledReason={ro} onClick={() => setDel(r)} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-[160px_1fr_auto_auto] md:items-end">
        <Field label="Mã" htmlFor="g3-lr-code" error={fe.code}><Input id="g3-lr-code" value={nf.code} onChange={(e) => setNf({ ...nf, code: e.target.value.toLowerCase() })} placeholder="vi_du_ma" disabled={Boolean(ro)} /></Field>
        <Field label="Nhãn lý do" htmlFor="g3-lr-label" error={fe.label}><Input id="g3-lr-label" value={nf.label} onChange={(e) => setNf({ ...nf, label: e.target.value })} disabled={Boolean(ro)} /></Field>
        <div className="pb-2"><Checkbox label="Cần ghi đối thủ" checked={nf.requires_competitor} onChange={(v) => setNf({ ...nf, requires_competitor: v })} disabled={Boolean(ro)} /></div>
        <Button icon={<Plus className="h-4 w-4" />} loading={create.pending} disabledReason={ro ?? (!nf.code || nf.label.trim().length < 3 ? "Nhập mã và nhãn" : null)} onClick={async () => { const r = await create.run(); if (r) { toast.push({ tone: "success", title: "Đã thêm lý do mất" }); setNf({ code: "", label: "", requires_competitor: false }); reload(); } }}>Thêm lý do</Button>
      </div>
      {create.error && !Object.keys(fe).length ? <div className="mt-2"><ServerProblem error={create.error} /></div> : null}
      <ConfirmDialog
        open={Boolean(del)}
        onClose={() => setDel(null)}
        title="Xoá lý do mất"
        tone="danger"
        confirmLabel={del && del.used_count ? "Ngừng dùng" : "Xoá"}
        loading={remove.pending}
        description={del ? (del.used_count ? `"${del.label}" đã dùng ở ${del.used_count} lần chốt trong phạm vi bạn xem: chỉ ngừng dùng để giữ lịch sử.` : `Xoá "${del.label}"? Nếu đã có lần chốt dùng lý do này, máy chủ chỉ ngừng dùng.`) : null}
        onConfirm={async () => { if (del && (await remove.run(del.id))) { setDel(null); reload(); } }}
      />
    </Card>
  );
}

function Editor({ c, reload, toolbar }: { c: ConfigData; reload: () => void; toolbar: React.ReactNode }) {
  const toast = useToast();
  const open = c.stages.filter((s) => !s.is_won && !s.is_lost);
  const terminal = c.stages.filter((s) => s.is_won || s.is_lost);
  const init = React.useCallback(() => open.map((s) => ({ uid: s.id, id: s.id, name: s.name, probability: s.probability, entry_criteria: s.entry_criteria, in_use: s.in_use })), [c]); // eslint-disable-line react-hooks/exhaustive-deps
  const [stages, setStages] = React.useState<DraftStage[]>(init);
  const [requireNext, setRequireNext] = React.useState(c.pipeline.require_next_action);
  const [removed, setRemoved] = React.useState<Record<string, string>>({});
  const [note, setNote] = React.useState("");
  const [critFor, setCritFor] = React.useState<string | null>(null);
  React.useEffect(() => { setStages(init()); setRequireNext(c.pipeline.require_next_action); setRemoved({}); setNote(""); }, [c, init]);
  const ro = c.can_configure ? null : "Cần quyền cấu hình pipeline (giám đốc kinh doanh)";
  const removedStages = open.filter((s) => removed[s.id] !== undefined);
  const dirty = removedStages.length > 0 || requireNext !== c.pipeline.require_next_action || JSON.stringify(stages.map((s) => [s.id ?? null, s.name, s.probability, s.entry_criteria])) !== JSON.stringify(open.map((s) => [s.id, s.name, s.probability, s.entry_criteria]));
  const missingPlan = removedStages.filter((s) => s.in_use.open > 0 && !removed[s.id]);
  const save = useAction(async (key) => {
    const body = {
      expected_config_version: c.pipeline.config_version,
      note: note.trim(),
      require_next_action: requireNext,
      stages: stages.map((s) => ({ ...(s.id ? { id: s.id } : {}), name: s.name.trim(), probability: s.probability.trim(), entry_criteria: s.entry_criteria })),
      migration_plan: removedStages.filter((s) => removed[s.id]).map((s) => {
        const target = stages.findIndex((x) => x.uid === removed[s.id]);
        const t = stages[target];
        return t?.id ? { from_stage_id: s.id, to_stage_id: t.id } : { from_stage_id: s.id, to_index: target };
      })
    };
    return (await api.put<{ config_version: number; moved: number }>(`/pipelines/${c.pipeline.id}/config`, body, key)).data;
  }, { silent: true });
  const blocked = ro ?? (!dirty ? "Chưa có thay đổi" : note.trim().length < 5 ? "Nhập ghi chú phiên bản (tối thiểu 5 ký tự)" : missingPlan.length ? `Chọn nơi chuyển cơ hội cho: ${missingPlan.map((s) => s.name).join(", ")}` : stages.some((s) => s.name.trim().length < 2) ? "Tên giai đoạn tối thiểu 2 ký tự" : null);
  const move = (i: number, d: -1 | 1) => setStages((x) => { const n = [...x]; const j = i + d; if (j < 0 || j >= n.length) return x; [n[i], n[j]] = [n[j], n[i]]; return n; });
  const upd = (uid: string, patch: Partial<DraftStage>) => setStages((x) => x.map((s) => (s.uid === uid ? { ...s, ...patch } : s)));
  const remove = (s: DraftStage) => {
    setStages((x) => x.filter((y) => y.uid !== s.uid));
    if (s.id) setRemoved((r) => ({ ...r, [s.id!]: "" }));
  };
  const restore = (id: string) => {
    const s = open.find((x) => x.id === id)!;
    setRemoved((r) => { const n = { ...r }; delete n[id]; return n; });
    setStages((x) => [...x, { uid: s.id, id: s.id, name: s.name, probability: s.probability, entry_criteria: s.entry_criteria, in_use: s.in_use }]);
  };
  const fe = save.error?.fieldErrors ?? {};
  const inUse = ((save.error?.details as any)?.stages_in_use ?? []) as { name: string; open_count: number }[];
  const critStage = stages.find((s) => s.uid === critFor);
  return (
    <>
      <PageHeader code="M14" title="Cấu hình pipeline" subtitle="Các giai đoạn · Theo quyền và phạm vi được cấp" actions={<Button variant="primary" type="submit" form="g3-config-form" icon={<Save className="h-4 w-4" />} loading={save.pending} disabledReason={blocked}>Lưu phiên bản</Button>} />
      {toolbar}
      <form id="g3-config-form" onSubmit={async (e) => { e.preventDefault(); const r = await save.run(); if (r) { toast.push({ tone: "success", title: `Đã lưu phiên bản ${r.config_version}`, detail: r.moved ? `Chuyển ${r.moved} cơ hội theo kế hoạch` : undefined }); reload(); } }}>
        <Card title={`${c.pipeline.name} · Phiên bản ${c.pipeline.config_version}`} subtitle={`Số cơ hội đang dùng: ${c.counts_scope.toLowerCase()}`} actions={ro ? <StatusBadge tone="neutral">Chỉ xem</StatusBadge> : dirty ? <StatusBadge tone="warning">Chưa lưu</StatusBadge> : null}>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] text-sm">
              <caption className="sr-only">Các giai đoạn của pipeline</caption>
              <thead className="bg-table-head text-left text-navy">
                <tr><th className="px-3 py-3">Thứ tự</th><th className="px-3 py-3">Giai đoạn</th><th className="px-3 py-3">Xác suất</th><th className="px-3 py-3">Điều kiện chuyển vào</th><th className="px-3 py-3">Đang dùng</th><th className="px-3 py-3"><span className="sr-only">Thao tác</span></th></tr>
              </thead>
              <tbody>
                {stages.map((s, i) => (
                  <tr key={s.uid} className="border-t border-border align-top">
                    <td className="px-3 py-3">
                      <span className="font-bold text-navy">{String(i + 1).padStart(2, "0")}</span>
                      <span className="ml-2 inline-flex gap-0.5">
                        <Button size="sm" variant="ghost" aria-label={`Đưa ${s.name} lên`} icon={<ArrowUp className="h-3.5 w-3.5" />} disabledReason={ro ?? (i === 0 ? "Đã ở đầu" : null)} onClick={() => move(i, -1)} />
                        <Button size="sm" variant="ghost" aria-label={`Đưa ${s.name} xuống`} icon={<ArrowDown className="h-3.5 w-3.5" />} disabledReason={ro ?? (i === stages.length - 1 ? "Đã ở cuối" : null)} onClick={() => move(i, 1)} />
                      </span>
                    </td>
                    <td className="px-3 py-3"><Input aria-label={`Tên giai đoạn ${i + 1}`} value={s.name} onChange={(e) => upd(s.uid, { name: e.target.value })} disabled={Boolean(ro)} invalid={Boolean(fe[`stages.${i}.name`])} />{fe[`stages.${i}.name`] ? <p className="mt-1 text-xs text-danger">{fe[`stages.${i}.name`]}</p> : null}</td>
                    <td className="w-[120px] px-3 py-3"><Input aria-label={`Xác suất quy ước giai đoạn ${s.name}`} inputMode="decimal" suffix="%" value={s.probability} onChange={(e) => upd(s.uid, { probability: e.target.value.replace(/[^\d.]/g, "") })} disabled={Boolean(ro)} invalid={Boolean(fe[`stages.${i}.probability`])} />{fe[`stages.${i}.probability`] ? <p className="mt-1 text-xs text-danger">{fe[`stages.${i}.probability`]}</p> : null}</td>
                    <td className="px-3 py-3">
                      <ul className="space-y-0.5 text-[13px]">{s.entry_criteria.length ? s.entry_criteria.map((k) => <li key={k}>• {c.criteria_catalog.find((x) => x.key === k)?.label ?? k}</li>) : <li className="text-muted">Không có điều kiện</li>}</ul>
                      {!ro ? <Button size="sm" variant="link" onClick={() => setCritFor(s.uid)}>Sửa điều kiện</Button> : null}
                    </td>
                    <td className="px-3 py-3 tabular-nums">{s.in_use.open} mở{s.in_use.closed ? ` · ${s.in_use.closed} đã đóng` : ""}{!s.id ? <StatusBadge tone="info" className="ml-1">Mới</StatusBadge> : null}</td>
                    <td className="px-3 py-3 text-right"><Button size="sm" variant="ghost" aria-label={`Xoá giai đoạn ${s.name}`} icon={<Trash2 className="h-4 w-4" />} disabledReason={ro ?? (stages.length <= 1 ? "Cần ít nhất một giai đoạn mở" : null)} onClick={() => remove(s)} /></td>
                  </tr>
                ))}
                {terminal.length ? (
                  <tr className="border-t border-border bg-subtle/40">
                    <td className="px-3 py-3 font-bold text-navy">{String(stages.length + 1).padStart(2, "0")}</td>
                    <td className="px-3 py-3">{terminal.map((t) => t.name).join(" / ")}</td>
                    <td className="px-3 py-3">{terminal.map((t) => `${t.probability}%`).join(" / ")}</td>
                    <td className="px-3 py-3 text-[13px]">Bằng chứng thắng hoặc lý do mất (qua màn chốt M22)</td>
                    <td className="px-3 py-3 tabular-nums">{terminal.reduce((a, t) => a + t.in_use.closed + t.in_use.open, 0)} đã đóng</td>
                    <td />
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
          {!ro ? <Button className="mt-3" size="sm" icon={<Plus className="h-4 w-4" />} disabledReason={stages.length >= 12 ? "Tối đa 12 giai đoạn mở" : null} onClick={() => setStages((x) => [...x, { uid: newUid(), name: "", probability: "0", entry_criteria: ["next_action"], in_use: { open: 0, closed: 0 } }])}>Thêm giai đoạn</Button> : null}
          {removedStages.length ? (
            <div className="mt-4 space-y-2">
              <p className="text-sm font-semibold text-navy">Giai đoạn sẽ ngừng dùng</p>
              {removedStages.map((s) => (
                <div key={s.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-warning/30 bg-warning-soft px-3 py-2 text-sm">
                  <span className="font-semibold">{s.name}</span>
                  {s.in_use.open ? (
                    <>
                      <span>· chuyển {s.in_use.open} cơ hội mở sang</span>
                      <Select aria-label={`Nơi chuyển cơ hội của ${s.name}`} className="h-9 w-auto min-w-[180px]" value={removed[s.id]} onChange={(e) => setRemoved((r) => ({ ...r, [s.id]: e.target.value }))}>
                        <option value="">Chọn giai đoạn đích</option>
                        {stages.map((x) => <option key={x.uid} value={x.uid}>{x.name || "(giai đoạn mới)"}</option>)}
                      </Select>
                    </>
                  ) : <span className="text-muted">· không có cơ hội mở</span>}
                  <Button size="sm" variant="ghost" onClick={() => restore(s.id)}>Giữ lại</Button>
                </div>
              ))}
            </div>
          ) : null}
          <div className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-[auto_1fr] md:items-end">
            <label className="flex items-center gap-3 text-sm font-semibold text-navy">
              <Toggle label="Bắt buộc bước tiếp có hạn cho cơ hội đang mở" checked={requireNext} onChange={setRequireNext} disabled={Boolean(ro)} disabledReason={ro ?? undefined} />
              Bắt buộc bước tiếp có hạn
            </label>
            <Field label="Ghi chú phiên bản" required htmlFor="g3-cfg-note" error={fe.note} hint="Lý do thay đổi; người lưu là người có thẩm quyền cấu hình, hiệu lực ngay khi lưu">
              <Input id="g3-cfg-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} disabled={Boolean(ro)} />
            </Field>
          </div>
          {save.error ? (
            <div className="mt-3 space-y-2">
              <ServerProblem error={save.error} onReload={() => { save.setError(null); reload(); }} />
              {inUse.length ? <p className="text-sm text-danger">Giai đoạn đang dùng: {inUse.map((x) => `${x.name} (${x.open_count} cơ hội mở)`).join(", ")}</p> : null}
            </div>
          ) : null}
        </Card>
      </form>
      <Notice tone="info" className="mt-5">Thay xác suất chỉ áp dụng cho snapshot mới. Không viết lại dự báo đã chốt và lịch sử giai đoạn đã ghi.</Notice>
      <CriteriaModal open={Boolean(critStage)} onClose={() => setCritFor(null)} catalog={c.criteria_catalog} value={critStage?.entry_criteria ?? []} onChange={(v) => critStage && upd(critStage.uid, { entry_criteria: v })} />
    </>
  );
}

export function PipelineSettings() {
  const [f, setF] = useUrlState({ pipeline: "" });
  const list = useApi<{ id: string; name: string; config_version: number }[]>("/pipelines");
  const pid = f.pipeline || list.data?.[0]?.id || null;
  const state = useApi<ConfigData>(pid ? `/pipelines/${encodeURIComponent(pid)}/config` : null);
  useRealtime(["resync"], () => state.reload());
  const toolbar = (
    <div className="mb-4 flex flex-wrap items-center gap-2">
      <Select aria-label="Chọn pipeline" className="w-auto min-w-[240px]" value={pid ?? ""} onChange={(e) => setF({ pipeline: e.target.value })}>
        {(list.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name} · phiên bản {p.config_version}</option>)}
      </Select>
    </div>
  );
  return (
    <div>
      {list.error ? (
        <ApiState state={list}>{() => null}</ApiState>
      ) : (
        <>
          {!state.data ? <><PageHeader code="M14" title="Cấu hình pipeline" subtitle="Các giai đoạn · Theo quyền và phạm vi được cấp" />{toolbar}</> : null}
          <ApiState state={state}>
            {(c) => (
              <div className="space-y-5">
                <Editor c={c} reload={state.reload} toolbar={toolbar} />
                <Card title="Quy tắc đóng cơ hội">
                  <p className="text-[15px] text-muted">Bắt buộc lý do mất · Bắt buộc bằng chứng thắng · Mở lại cần quyền và lý do · Lead chưa đủ điều kiện không tính là cơ hội mất · Cảnh báo lâu ngày không tự đổi thành mất</p>
                </Card>
                <LossReasons c={c} reload={state.reload} />
                <Card title="Lịch sử phiên bản">
                  <ol className="space-y-3 text-sm">
                    {c.versions.map((v) => (
                      <li key={v.id} className="border-b border-border pb-3 last:border-0">
                        <p className="font-semibold text-navy">Phiên bản {v.config_version} · {dateTime(v.created_at)} · {v.created_by?.display_name ?? ""}</p>
                        {v.note ? <p className="text-muted">{v.note}</p> : null}
                        <p className="text-xs text-muted">{v.stages.map((s) => `${s.name} ${s.probability}%`).join(" → ")}</p>
                        {v.migration_plan?.length ? <p className="text-xs text-muted">Kế hoạch chuyển: {v.migration_plan.map((m) => `${m.from_name} → ${m.to_name} (${m.open_count})`).join("; ")}</p> : null}
                      </li>
                    ))}
                  </ol>
                  {c.retired_stages.length ? <p className="mt-2 text-xs text-muted">Giai đoạn đã ngừng dùng (giữ cho lịch sử): {c.retired_stages.map((s) => s.name).join(", ")}</p> : null}
                </Card>
                <MetaBar meta={state.meta} onRefresh={state.reload} />
              </div>
            )}
          </ApiState>
        </>
      )}
    </div>
  );
}
