"use client";
/**
 * M11 So sánh phiên bản: so ĐÚNG hai hash (ảnh chụp bất biến khi nội dung đã đổi), Thêm / Sửa / Bỏ theo mục §, lý do, người đề nghị,
 * lượt duyệt gắn hash (sửa nội dung làm hết hiệu lực lượt duyệt cũ), "Xem phạm vi ảnh hưởng": SOP, lượt chạy, đợt đọc, gói agent đang dùng bản cũ.
 */
import * as React from "react";
import { useParams } from "next/navigation";
import { Button, Card, Drawer, Field, Notice, Select, StatusBadge, Toggle } from "@taki/design-system";
import { APPROVAL_STATE, CONTENT_STATE } from "@taki/contracts";
import { ApiState, PageHeader } from "@/components/page";
import { DemoDataBadge, HashText, NoteBox, StateChip, type MemberLite } from "@/components/common";
import { DiffTable, ImpactPanel, stateLabel, type ImpactT, type SectionChangeT, type VersionMetaT } from "@/components/g2-common";
import { qs, useApi, useUrlState } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";

interface Side extends VersionMetaT {
  current_hash: string;
  snapshot: boolean;
  is_current: boolean;
}

interface CompareT {
  document: { id: string; code: string; title: string; type: string };
  a: Side;
  b: Side;
  sections: SectionChangeT[];
  summary: { added: number; removed: number; modified: number; unchanged: number };
  reason: string | null;
  requested_by: MemberLite | null;
  approvals: { id: string; code: string; state: string; content_hash: string; matches_b: boolean; created_at: string }[];
  impact: ImpactT;
  versions: { id: string; label: string; content_state: string; content_hash: string }[];
}

function sideLabel(s: Side): string {
  return `${s.label} ${s.is_current ? "hiện hành" : s.content_state === "in_review" || s.content_state === "draft" ? "đề xuất" : stateLabel(s.content_state).toLowerCase()}`;
}

export default function ComparePage() {
  const { id } = useParams<{ id: string }>();
  const [url, setUrl] = useUrlState({ a: "", b: "", a_hash: "", b_hash: "" });
  const st = useApi<CompareT>(`/documents/${encodeURIComponent(id)}/compare${qs({ a: url.a || null, b: url.b || null, a_hash: url.a_hash || null, b_hash: url.b_hash || null })}`);
  useRealtime(["version.updated", "release.updated", "resync"], () => st.reload());
  const { session } = useSession();
  const [impactOpen, setImpactOpen] = React.useState(false);
  const [showAll, setShowAll] = React.useState(false);
  const d = st.data;
  return (
    <div>
      <PageHeader
        code="M11"
        title="So sánh phiên bản"
        subtitle="Thêm · Sửa · Bỏ theo mục · Theo quyền được cấp"
        breadcrumb={[{ href: "/library", label: "Kho tài liệu" }, { href: `/documents/${id}`, label: d?.document.code ?? "Tài liệu" }, { href: `/documents/${id}/compare`, label: "So sánh" }]}
        badges={<DemoDataBadge show={Boolean(session?.current?.tenant.is_demo)} />}
        actions={<Button variant="primary" className="w-full md:w-auto" onClick={() => setImpactOpen(true)} disabledReason={d ? null : "Đang tải dữ liệu so sánh"}>Xem phạm vi ảnh hưởng</Button>}
      />
      <ApiState state={st} skeletonRows={8}>
        {(data) => {
          const runsOld = data.impact.runs.filter((r) => r.uses_version);
          const readingsOld = data.impact.readings.filter((r) => r.uses_version);
          return (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-lg border border-border bg-surface px-4 py-2 text-sm font-bold text-navy">{data.document.code}</span>
                <span className="rounded-lg border border-border bg-surface px-4 py-2 text-sm font-bold text-navy">{sideLabel(data.a)} → {sideLabel(data.b)}</span>
              </div>
              <Card>
                <div className="grid gap-4 md:grid-cols-2">
                  <Field label="Bản A (gốc)" htmlFor="cmp-a" hint={<HashText hash={data.a.content_hash} />}>
                    <Select id="cmp-a" value={data.a.id} onChange={(e) => setUrl({ a: e.target.value, a_hash: null })}>
                      {data.versions.map((v) => <option key={v.id} value={v.id}>{v.label} · {CONTENT_STATE[v.content_state]?.label ?? v.content_state}</option>)}
                    </Select>
                  </Field>
                  <Field label="Bản B (đề xuất)" htmlFor="cmp-b" hint={<HashText hash={data.b.content_hash} />}>
                    <Select id="cmp-b" value={data.b.id} onChange={(e) => setUrl({ b: e.target.value, b_hash: null })}>
                      {data.versions.map((v) => <option key={v.id} value={v.id}>{v.label} · {CONTENT_STATE[v.content_state]?.label ?? v.content_state}</option>)}
                    </Select>
                  </Field>
                </div>
                {st.meta?.warnings?.length ? <div className="mt-3 space-y-2">{st.meta.warnings.map((w) => <Notice key={w} tone="warning">{w}</Notice>)}</div> : null}
              </Card>
              <Card title="Thay đổi cần người duyệt xem xét" subtitle={`Thêm ${data.summary.added} · Sửa ${data.summary.modified} · Bỏ ${data.summary.removed} · Giữ nguyên ${data.summary.unchanged} mục`} actions={<Toggle checked={showAll} onChange={setShowAll} label="Hiện cả mục giữ nguyên" />}>
                <DiffTable diff={{ sections: data.sections, summary: data.summary }} aLabel={sideLabel(data.a)} bLabel={sideLabel(data.b)} showUnchanged={showAll} />
                <div className="mt-5 grid gap-4 md:grid-cols-2">
                  <div className="text-sm">
                    <p className="font-semibold text-navy">Lý do thay đổi</p>
                    <p className="text-muted">{data.reason ?? "Chưa ghi lý do"}</p>
                    <p className="mt-2 font-semibold text-navy">Người đề nghị</p>
                    <p className="text-muted">{data.requested_by ? `${data.requested_by.display_name}${data.requested_by.title ? ` · ${data.requested_by.title}` : ""}` : "Chưa xác định"}</p>
                  </div>
                  <div className="text-sm">
                    <p className="font-semibold text-navy">Lượt duyệt của {data.b.label} (gắn hash)</p>
                    {data.approvals.length ? (
                      <ul className="mt-1 space-y-1">
                        {data.approvals.map((a) => (
                          <li key={a.id} className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-navy">{a.code}</span>
                            <StateChip map={APPROVAL_STATE} value={a.state} />
                            {a.matches_b ? <StatusBadge tone="success">Đúng hash đang so</StatusBadge> : <StatusBadge tone="warning">Hash khác</StatusBadge>}
                          </li>
                        ))}
                      </ul>
                    ) : <p className="text-muted">Chưa gửi duyệt</p>}
                  </div>
                </div>
                <div className="mt-5">
                  <NoteBox tone="warning">
                    {data.reason ? `Bản ${data.b.label}: ${data.reason}. ` : ""}
                    {runsOld.length ? `Chưa tác động tới ${runsOld.map((r) => r.code).join(", ")} đang dùng ${data.a.label} (lượt chạy ghim phiên bản). ` : `Không có lượt chạy đang mở dùng ${data.a.label}. `}
                    {readingsOld.length ? `Đợt đọc ${readingsOld.map((r) => r.code).join(", ")} gắn ${data.a.label}; thay đổi trọng yếu cần đợt đọc mới.` : ""}
                  </NoteBox>
                </div>
              </Card>
            </div>
          );
        }}
      </ApiState>
      <Drawer open={impactOpen} onClose={() => setImpactOpen(false)} title={`Phạm vi ảnh hưởng · ${d?.document.code ?? ""} ${d?.a.label ?? ""}`}>
        {d ? <ImpactPanel impact={d.impact} versionLabel={d.a.label} /> : null}
      </Drawer>
    </div>
  );
}
