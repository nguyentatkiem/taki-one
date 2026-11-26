"use client";
/** M11 · Kho nội dung bán hàng (nguồn App 06 mô phỏng): chỉ bản còn hiệu lực; xem chi tiết, người đã dùng; thu hồi chặn tải mới và báo người đã dùng. */
import * as React from "react";
import { FileText, FolderOpen, Image as ImageIcon, MessageSquare, Sparkles } from "lucide-react";
import { Button, ConfirmDialog, Drawer, EmptyState, Notice, Select, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { TimeText, VersionConflict } from "@/components/common";
import { Badge, FilterRow, KVRows } from "@/components/g2-ui";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { useSession } from "@/lib/session";

interface AssetItem { id: string; code: string; kind: string; kind_label: string; title: string; description: string | null; content_version: number; source_ref: string | null; source_label: string; state: string; state_label: string; expires_on: string | null; revoked_at: string | null; revoke_reason: string | null; program_code: string | null; campaign_code: string | null; used_by: number; version: number }
interface AssetsData { items: AssetItem[]; kinds: Record<string, string>; note: string; source: { status: string; label: string } }
interface AssetDetail extends AssetItem { usages: { partner_code: string; partner_name: string; content_version: number; used_at: string | null; revocation_notified_at: string | null }[] }
interface ProgramsData { programs: { id: string; code: string; name: string }[] }

function KindIcon({ kind }: { kind: string }) {
  const I = kind === "video" ? Sparkles : kind === "image" ? ImageIcon : kind === "message" ? MessageSquare : FileText;
  return <span aria-hidden className="grid h-24 w-24 shrink-0 place-items-center rounded-xl bg-primary-soft text-primary md:h-28 md:w-28"><I className="h-9 w-9" /></span>;
}

function AssetDrawer({ code, onClose, onChanged }: { code: string | null; onClose: () => void; onChanged: () => void }) {
  const toast = useToast();
  const { can } = useSession();
  const state = useApi<AssetDetail>(code ? `/assets/${code}` : null);
  const [confirm, setConfirm] = React.useState(false);
  const revoke = useAction(async (key: string, reason: string, version: number) => (await api.post<{ notified_partners: number; note: string }>(`/assets/${code}/revoke`, { reason, expected_version: version }, key)).data, { silent: true });
  const a = state.data;
  return (
    <Drawer open={Boolean(code)} onClose={onClose} title={a ? `${a.code} · ${a.title}` : "Tài nguyên"} width={520}>
      {state.error ? <Notice tone="danger" title="Không tải được tài nguyên">{state.error.message}</Notice> : !a ? <p className="text-sm text-muted">Đang tải…</p> : (
        <div className="space-y-5">
          <div className="flex flex-wrap gap-2"><Badge label={a.kind_label} tone="info" /><Badge label={a.state_label} tone={a.state === "active" ? "success" : a.state === "revoked" ? "danger" : "neutral"} /></div>
          <KVRows items={[
            { label: "Mô tả", value: a.description ?? "Chưa có" },
            { label: "Phiên bản nội dung", value: `v${a.content_version}` },
            { label: "Nguồn", value: <span>{a.source_label}{a.source_ref ? <span className="block text-xs font-normal text-muted">{a.source_ref}</span> : null}</span> },
            { label: "Chương trình / chiến dịch", value: `${a.program_code ?? "Chưa gắn"} · ${a.campaign_code ?? "Chưa gắn"}` },
            { label: "Hạn sử dụng", value: a.expires_on ? <TimeText iso={a.expires_on} /> : "Không thời hạn" },
            ...(a.revoked_at ? [{ label: "Thu hồi", value: <span><TimeText iso={a.revoked_at} />{a.revoke_reason ? <span className="block text-xs font-normal text-muted">{a.revoke_reason}</span> : null}</span> }] : [])
          ]} />
          <section>
            <h3 className="mb-2 font-bold text-navy">Đối tác đã dùng ({a.usages.length})</h3>
            {a.usages.length ? (
              <ul className="divide-y divide-border text-sm">{a.usages.map((u) => <li key={`${u.partner_code}-${u.content_version}`} className="py-2"><span className="font-semibold text-navy">{u.partner_code} · {u.partner_name}</span><span className="block text-muted">v{u.content_version} · <TimeText iso={u.used_at} />{u.revocation_notified_at ? " · đã báo thu hồi" : ""}</span></li>)}</ul>
            ) : <p className="text-sm text-muted">Chưa đối tác nào tải hoặc sao chép.</p>}
          </section>
          {revoke.error?.status === 409 ? <VersionConflict onReload={() => { revoke.setError(null); state.reload(); }} message={revoke.error.message} /> : revoke.error ? <Notice tone="danger">{revoke.error.message}</Notice> : null}
          <Button variant="danger" onClick={() => setConfirm(true)} disabledReason={!can("asset.manage") ? "Cần quyền quản lý tài nguyên" : a.state === "revoked" ? "Đã thu hồi" : null}>Thu hồi tài nguyên</Button>
          <ConfirmDialog open={confirm} onClose={() => setConfirm(false)} title={`Thu hồi ${a.code}`} confirmLabel="Thu hồi" tone="danger" requireReason loading={revoke.pending} description={<p>Chặn tải mới ngay. {a.usages.length} đối tác đã dùng sẽ nhận cảnh báo. Bản đã phát tán ngoài hệ thống không thể tự thu hồi.</p>} onConfirm={async (reason) => { const r = await revoke.run(reason, a.version); setConfirm(false); if (r) { toast.push({ tone: "success", title: `Đã thu hồi ${a.code}`, detail: `Đã báo ${r.notified_partners} đối tác đã dùng` }); state.reload(); onChanged(); } }} />
        </div>
      )}
    </Drawer>
  );
}

export default function AssetsPage() {
  const [f, setF] = useUrlState({ program: "PRG-01", state: "current", kind: "", campaign: "", open: "" });
  const state = useApi<AssetsData>(`/assets${qs({ program: f.program, state: f.state, kind: f.kind, campaign: f.campaign })}`);
  const programs = useApi<ProgramsData>("/programs");
  const first = state.data?.items[0]?.code ?? null;
  return (
    <div>
      <PageHeader code="M11" title="Kho nội dung bán hàng" subtitle="Ảnh · Theo phạm vi được cấp" actions={<Button variant="primary" size="lg" icon={<FolderOpen className="h-4 w-4" />} onClick={() => first && setF({ open: first })} disabledReason={first ? null : "Không có tài nguyên phù hợp bộ lọc"} className="w-full sm:w-auto">Xem tài nguyên</Button>} />
      <FilterRow>
        <Select aria-label="Chương trình" value={f.program} onChange={(e) => setF({ program: e.target.value || null })} className="h-11 font-semibold lg:w-auto">
          <option value="">Mọi chương trình</option>
          {(programs.data?.programs ?? []).map((p) => <option key={p.id} value={p.code}>{p.code}</option>)}
        </Select>
        <Select aria-label="Tình trạng nội dung" value={f.state} onChange={(e) => setF({ state: e.target.value || null })} className="h-11 font-semibold lg:w-auto">
          <option value="current">Nội dung hiện hành</option>
          <option value="revoked">Đã thu hồi</option>
          <option value="expired">Hết hạn</option>
          <option value="all">Tất cả</option>
        </Select>
        <Select aria-label="Theo định dạng" value={f.kind} onChange={(e) => setF({ kind: e.target.value || null })} className="h-11 font-semibold lg:w-auto">
          <option value="">Theo định dạng</option>
          {Object.entries(state.data?.kinds ?? {}).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
        </Select>
        {f.campaign ? <Button variant="ghost" onClick={() => setF({ campaign: null })}>Bỏ lọc chiến dịch {f.campaign}</Button> : null}
      </FilterRow>
      <ApiState state={state}>
        {(d) => (
          <div className="space-y-5">
            {d.items.length ? (
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                {d.items.map((a) => (
                  <section key={a.id} className="flex min-w-0 flex-col rounded-xl border border-border bg-surface p-5 shadow-card">
                    <div className="flex gap-5">
                      <KindIcon kind={a.kind} />
                      <div className="min-w-0">
                        <h2 className="text-xl font-bold text-navy md:text-2xl">{a.title}</h2>
                        <p className="mt-2 text-[15px] text-muted">{a.description ?? ""}</p>
                        <div className="mt-3 flex flex-wrap gap-2"><Badge label={a.kind_label} tone="info" />{a.state !== "active" ? <Badge label={a.state_label} tone={a.state === "revoked" ? "danger" : "neutral"} /> : null}</div>
                      </div>
                    </div>
                    <div className="mt-4 flex flex-wrap items-end justify-between gap-3">
                      <p className="text-sm text-muted">{a.source_label}{a.used_by ? ` · ${a.used_by} đối tác đã dùng` : ""}</p>
                      <Button onClick={() => setF({ open: a.code })}>Xem chi tiết</Button>
                    </div>
                  </section>
                ))}
              </div>
            ) : <EmptyState title="Không có tài nguyên phù hợp" description="Đổi bộ lọc tình trạng hoặc định dạng." />}
            <p className="text-[15px] text-muted">{d.note}</p>
            <MetaBar meta={state.meta} onRefresh={state.reload} />
          </div>
        )}
      </ApiState>
      <AssetDrawer code={f.open || null} onClose={() => setF({ open: null })} onChanged={() => state.reload()} />
    </div>
  );
}
