"use client";
/** Danh sách chiến dịch đối tác (lối vào M10): chương trình, landing được phép, tài nguyên còn hiệu lực, trạng thái; tạo chiến dịch nháp. */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Plus } from "lucide-react";
import { Button, DataTable, EmptyState, Field, Input, Modal, Select, useToast, type Column } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { MissingList, NoteBox } from "@/components/common";
import { Badge, FilterRow, G2Card, fieldError, type LinkOptions } from "@/components/g2-ui";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { useSession } from "@/lib/session";

interface CampaignRow { id: string; code: string; name: string; program: { code: string; name: string }; landing: { code: string; host: string; url: string } | null; state: string; state_label: string; owner: { display_name: string } | null; assets_active: number; assets_inactive: number; links: number; version: number }
interface ProgramsData { programs: { id: string; code: string; name: string }[] }

function CreateCampaign({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: (code: string) => void }) {
  const toast = useToast();
  const opts = useApi<LinkOptions>(open ? "/referral-links/options" : null);
  const programs = useApi<ProgramsData>(open ? "/programs" : null);
  const [program, setProgram] = React.useState("");
  const [name, setName] = React.useState("");
  const [landing, setLanding] = React.useState("");
  const [starts, setStarts] = React.useState("");
  const [ends, setEnds] = React.useState("");
  const landings = (opts.data?.landings ?? []).filter((l) => l.program_id === program);
  const create = useAction(async (key: string) => (await api.post<{ code: string }>("/campaigns", { program_id: program, name: name.trim(), landing_id: landing, starts_on: starts || null, ends_on: ends || null }, key)).data);
  return (
    <Modal open={open} onClose={onClose} title="Tạo chiến dịch" size="md" footer={
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>Huỷ</Button>
        <Button variant="primary" loading={create.pending} disabledReason={!program ? "Chọn chương trình" : name.trim().length < 3 ? "Nhập tên chiến dịch" : !landing ? "Chọn landing được phép" : null} onClick={async () => { const r = await create.run(); if (r) { toast.push({ tone: "success", title: `Đã tạo chiến dịch nháp ${r.code}` }); onDone(r.code); onClose(); } }}>Lưu bản nháp</Button>
      </div>
    }>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Chương trình" htmlFor="cp-program" required><Select id="cp-program" value={program} onChange={(e) => { setProgram(e.target.value); setLanding(""); }}><option value="">Chọn chương trình</option>{(programs.data?.programs ?? []).map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}</Select></Field>
        <Field label="Tên chiến dịch" htmlFor="cp-name" required error={fieldError(create.error, "name")}><Input id="cp-name" value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Landing được phép" htmlFor="cp-landing" required hint={program && !landings.length ? "Chương trình chưa có landing được phép" : undefined} error={create.error?.code === "URL_BLOCKED" ? create.error.message : null} className="sm:col-span-2"><Select id="cp-landing" value={landing} onChange={(e) => setLanding(e.target.value)}><option value="">Chọn landing</option>{landings.map((l) => <option key={l.id} value={l.id}>{l.code} · {l.url}</option>)}</Select></Field>
        <Field label="Ngày bắt đầu" htmlFor="cp-start"><Input id="cp-start" type="date" value={starts} onChange={(e) => setStarts(e.target.value)} /></Field>
        <Field label="Ngày kết thúc" htmlFor="cp-end" error={fieldError(create.error, "ends_on")}><Input id="cp-end" type="date" value={ends} onChange={(e) => setEnds(e.target.value)} /></Field>
      </div>
      {create.error && !create.error.fieldErrors ? <div className="mt-3"><MissingList items={[{ label: create.error.message }]} /></div> : null}
      <div className="mt-4"><NoteBox>Chiến dịch chỉ dùng landing được phép của chương trình và tài nguyên đã duyệt. Mở chiến dịch cần chương trình đang chạy và chính sách hiệu lực.</NoteBox></div>
    </Modal>
  );
}

export default function CampaignsPage() {
  const router = useRouter();
  const { can } = useSession();
  const [f, setF] = useUrlState({ program: "", state: "" });
  const state = useApi<CampaignRow[]>(`/campaigns${qs(f)}`);
  const programs = useApi<ProgramsData>("/programs");
  const [creating, setCreating] = React.useState(false);
  const columns: Column<CampaignRow>[] = [
    { key: "code", header: "Chiến dịch", cell: (r) => <Link href={`/campaigns/${r.code}`} className="font-bold text-navy hover:text-primary">{r.code} · {r.name}</Link> },
    { key: "program", header: "Chương trình", cell: (r) => r.program.code },
    { key: "landing", header: "Landing", cell: (r) => (r.landing ? r.landing.host : <span className="text-muted">Chưa chọn</span>) },
    { key: "assets", header: "Tài nguyên", cell: (r) => `${r.assets_active} còn hiệu lực${r.assets_inactive ? ` · ${r.assets_inactive} không dùng được` : ""}` },
    { key: "links", header: "Link", align: "right", cell: (r) => r.links },
    { key: "state", header: "Trạng thái", cell: (r) => <Badge label={r.state_label} tone={r.state === "active" ? "success" : r.state === "draft" ? "warning" : "neutral"} /> }
  ];
  return (
    <div>
      <PageHeader code="M10" title="Chiến dịch đối tác" subtitle="Landing · Theo phạm vi được cấp" actions={<Button variant="primary" size="lg" icon={<Plus className="h-4 w-4" />} onClick={() => setCreating(true)} disabledReason={can("campaign.manage") ? null : "Cần quyền quản lý chiến dịch"} className="w-full sm:w-auto">Tạo chiến dịch</Button>} />
      <FilterRow>
        <Select aria-label="Lọc chương trình" value={f.program} onChange={(e) => setF({ program: e.target.value || null })} className="h-11 font-semibold lg:w-auto">
          <option value="">Tất cả chương trình</option>
          {(programs.data?.programs ?? []).map((p) => <option key={p.id} value={p.code}>{p.code} · {p.name}</option>)}
        </Select>
        <Select aria-label="Lọc theo trạng thái" value={f.state} onChange={(e) => setF({ state: e.target.value || null })} className="h-11 font-semibold lg:w-auto">
          <option value="">Theo trạng thái</option>
          <option value="draft">Nháp</option>
          <option value="active">Đang chạy</option>
          <option value="paused">Tạm dừng</option>
          <option value="ended">Đã kết thúc</option>
        </Select>
      </FilterRow>
      <ApiState state={state}>
        {(rows) => (
          <G2Card title="Chiến dịch đối tác">
            <DataTable columns={columns} rows={rows} rowKey={(r) => r.id} onRowClick={(r) => router.push(`/campaigns/${r.code}`)} caption="Chiến dịch đối tác" empty={<EmptyState title="Chưa có chiến dịch phù hợp bộ lọc" />} mobileCard={(r) => (
              <div className="space-y-1">
                <div className="flex items-start justify-between gap-2"><Link href={`/campaigns/${r.code}`} className="font-bold text-navy">{r.code} · {r.name}</Link><Badge label={r.state_label} tone={r.state === "active" ? "success" : "warning"} /></div>
                <p className="text-muted">{r.program.code} · {r.landing?.host ?? "Chưa chọn landing"} · {r.assets_active} tài nguyên</p>
              </div>
            )} />
            <div className="mt-3"><MetaBar meta={state.meta} onRefresh={state.reload} /></div>
          </G2Card>
        )}
      </ApiState>
      <CreateCampaign open={creating} onClose={() => setCreating(false)} onDone={(code) => router.push(`/campaigns/${code}`)} />
    </div>
  );
}
