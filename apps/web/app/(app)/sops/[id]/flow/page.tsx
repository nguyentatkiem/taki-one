"use client";
/**
 * M20 Sơ đồ luồng SOP (vẽ bằng HTML/SVG, không ảnh): điểm bắt đầu, điều kiện, nhánh Chưa đủ / Đủ, ngoại lệ, kết thúc.
 * "Chạy thử quy trình" gọi dryRunSop phía máy chủ với điều kiện người dùng chọn; không tạo lượt chạy.
 * Hoàn thành quy trình không tự đổi lead thành đủ điều kiện hoặc thắng cơ hội.
 */
import * as React from "react";
import { useParams } from "next/navigation";
import { Play } from "lucide-react";
import { Button, Card, Field, KeyValue, Select, StatusBadge } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { DemoDataBadge, MissingList, NoteBox } from "@/components/common";
import { SopStateChip, SopTabs, VersionSwitch, type SopDetail } from "@/components/g4-common";
import { FlowDiagram, FlowOutline } from "@/components/g4-flow";
import { api, useAction, useApi } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";

interface DryRun {
  valid: boolean;
  path: { index: number; step_id: string; title: string; role_label: string; terminal: boolean; outcome_label: string | null; branch_to_next: string | null }[];
  outcome: string | null;
  outcome_label: string | null;
  ended_at: string | null;
  truncated: boolean;
  note: string;
}

type Choice = "true" | "false_then_true" | "false";
const CHOICES: { key: Choice; label: string }[] = [
  { key: "true", label: "Đúng ngay" },
  { key: "false_then_true", label: "Sai lần đầu, sau bổ sung thì đúng" },
  { key: "false", label: "Luôn sai" }
];
const toValue = (c: Choice): boolean | boolean[] => (c === "true" ? true : c === "false" ? false : [false, true]);

export default function SopFlowPage() {
  const { id } = useParams<{ id: string }>();
  const state = useApi<SopDetail>(`/sops/${id}`);
  useRealtime(["sop.updated"], () => state.reload());
  const [selected, setSelected] = React.useState<string | null>(null);
  const [choices, setChoices] = React.useState<Record<string, Choice>>({});
  const [result, setResult] = React.useState<DryRun | null>(null);
  const conditions = React.useMemo(() => {
    const out: { key: string; label: string; step: string }[] = [];
    for (const s of state.data?.sop.steps ?? []) for (const b of s.branches) if (!b.is_default && !out.some((o) => o.key === b.condition)) out.push({ key: b.condition, label: b.label, step: s.title });
    return out;
  }, [state.data]);
  React.useEffect(() => {
    setChoices(Object.fromEntries(conditions.map((c) => [c.key, "true" as Choice])));
    setResult(null);
  }, [conditions]);
  const dry = useAction(async (key: string) => {
    void key;
    return api.post<DryRun>(`/sops/${id}/dry-run`, { conditions: Object.fromEntries(Object.entries(choices).map(([k, v]) => [k, toValue(v)])) });
  });
  const run = async () => {
    const r = await dry.run();
    if (r) setResult(r.data);
  };
  const d = state.data;
  const sel = d?.sop.steps.find((s) => s.id === selected) ?? null;
  const orphans = d?.sop.validation.issues.filter((i) => i.code === "orphan_step" && i.step_id).map((i) => i.step_id!) ?? [];
  return (
    <>
      <PageHeader
        code="M20"
        title="Sơ đồ luồng SOP"
        subtitle={d ? `${d.sop.code} · ${d.sop.version_label} · Điểm bắt đầu ${d.sop.trigger} · Theo quyền được cấp` : "Điểm bắt đầu · Theo quyền được cấp"}
        breadcrumb={[{ href: "/sops", label: "Thư viện SOP" }, { href: `/sops/${id}/flow`, label: d ? `${d.sop.code} ${d.sop.version_label}` : "SOP" }]}
        badges={d ? <><SopStateChip state={d.sop.state} note={d.sop.state_note} /><DemoDataBadge show={d.sop.is_demo} /></> : null}
        actions={<Button variant="primary" size="lg" className="w-full md:w-auto" icon={<Play className="h-4 w-4" />} loading={dry.pending} disabledReason={!d ? "Đang tải" : null} onClick={run}>Chạy thử quy trình</Button>}
      />
      <SopTabs id={id} />
      <ApiState state={state}>
        {(data) => (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3"><VersionSwitch detail={data} base="flow" /><MetaBar meta={state.meta} onRefresh={state.reload} /></div>
            {!data.sop.validation.valid ? <MissingList title={`Sơ đồ còn ${data.sop.validation.error_count} lỗi; bước lỗi tô đỏ`} items={data.sop.validation.issues.filter((i) => i.severity === "error").map((i, k) => ({ key: String(k), label: `${i.step_title ?? "Đồ thị"}: ${i.message}` }))} /> : null}
            <Card title={`${data.sop.title} · Nhánh và điểm kết thúc`} subtitle={`Trigger ${data.sop.trigger}: ${data.sop.trigger_label}`}>
              <FlowDiagram steps={data.sop.steps} start={data.sop.start} path={result?.path.map((p) => p.step_id) ?? []} selected={selected} onSelect={setSelected} orphanIds={orphans} />
              <div className="mt-4 grid gap-4 lg:grid-cols-2">
                <NoteBox>Hoàn thành quy trình không tự đổi lead thành đủ điều kiện hoặc thắng cơ hội.</NoteBox>
                {sel ? (
                  <div className="rounded-lg border border-border p-4">
                    <p className="font-bold text-navy">{sel.title}</p>
                    <KeyValue items={[
                      { label: "Người làm", value: sel.role_label },
                      { label: "Bằng chứng", value: sel.evidence.map((e) => e.label).join(", ") || "Chưa khai báo" },
                      { label: "Đầu ra", value: sel.terminal ? sel.outcome_label ?? "Hoàn tất" : sel.branches.length ? sel.branches.map((b) => `${b.label} → ${b.next_title}`).join(" / ") : sel.next_title ?? "Chưa có" },
                      { label: "SLA", value: sel.sla ? sel.sla.label : "Theo SLA chung của quy trình" }
                    ]} />
                  </div>
                ) : <p className="text-sm text-muted">Chọn một bước trên sơ đồ để xem người làm, bằng chứng và đầu ra.</p>}
              </div>
            </Card>
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
              <Card title="Điều kiện chạy thử" subtitle="Giả định kết quả từng điều kiện; không tạo lượt chạy, không gửi khách">
                {conditions.length ? (
                  <div className="space-y-3">
                    {conditions.map((c) => (
                      <Field key={c.key} label={`${c.label} (${c.step})`} htmlFor={`cond-${c.key}`}>
                        <Select id={`cond-${c.key}`} value={choices[c.key] ?? "true"} onChange={(e) => setChoices((x) => ({ ...x, [c.key]: e.target.value as Choice }))}>
                          {CHOICES.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
                        </Select>
                      </Field>
                    ))}
                  </div>
                ) : <p className="text-sm text-muted">SOP không có điều kiện rẽ nhánh; chạy thử đi theo bước tiếp.</p>}
                <Button className="mt-4 w-full md:w-auto" variant="primary" icon={<Play className="h-4 w-4" />} loading={dry.pending} onClick={run}>Chạy thử</Button>
              </Card>
              <Card title="Kết quả chạy thử">
                {result ? (
                  <div className="space-y-3">
                    <ol className="space-y-2">
                      {result.path.map((p) => (
                        <li key={p.index} className="flex items-start gap-3 text-sm">
                          <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-navy text-xs font-bold text-white">{p.index}</span>
                          <span><span className="font-semibold text-navy">{p.title}</span> <span className="text-muted">· {p.role_label}</span>{p.branch_to_next ? <span className="block text-xs text-muted">Nhánh: {p.branch_to_next}</span> : null}{p.terminal ? <span className="block text-xs font-semibold text-navy">Kết thúc: {p.outcome_label}</span> : null}</span>
                        </li>
                      ))}
                    </ol>
                    {result.ended_at ? <StatusBadge tone={result.outcome === "completed" ? "success" : "warning"}>{result.outcome_label}</StatusBadge> : <StatusBadge tone="danger">{result.truncated ? "Dừng vì vượt số bước tối đa" : "Không tới điểm kết thúc"}</StatusBadge>}
                    <p className="text-sm text-muted">{result.note}</p>
                  </div>
                ) : <p className="text-sm text-muted">Chọn điều kiện rồi bấm Chạy thử để xem đường đi và điểm kết thúc.</p>}
              </Card>
            </div>
            <details className="rounded-lg border border-border bg-surface p-4">
              <summary className="min-h-11 cursor-pointer font-semibold text-navy">Mô tả luồng dạng danh sách</summary>
              <div className="mt-3"><FlowOutline steps={data.sop.steps} /></div>
            </details>
          </div>
        )}
      </ApiState>
    </>
  );
}
