"use client";
/** M06 · Thoả thuận hợp tác: điều khoản theo phiên bản, hash, chấp thuận gắn đúng phiên bản + chủ thể + bằng chứng, hiệu lực. */
import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { History, Upload } from "lucide-react";
import { Button, Drawer, EmptyState, Select, StatusBadge } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { NoteBox, SimpleTable, TimeText } from "@/components/common";
import { G1Card, KVRows, ShortHash, type AgreementDetail } from "@/components/g1-shared";
import { AgreementPublishDialog } from "@/components/g1-agreement-publish";
import { qs, useApi, useUrlState } from "@/lib/api";
import { useSession } from "@/lib/session";

export default function AgreementPage() {
  const { code } = useParams<{ code: string }>();
  const { session } = useSession();
  const [f, setF] = useUrlState({ partner: "", version: "" });
  const state = useApi<AgreementDetail>(`/agreements/${encodeURIComponent(code)}${qs({ partner: f.partner, version: f.version })}`);
  const [versionsOpen, setVersionsOpen] = React.useState(false);
  const [publish, setPublish] = React.useState(false);
  // Chọn sẵn đối tác đầu tiên trong phạm vi (ảnh mẫu: P-001) để thẻ "Phiên bản và bằng chứng" có chủ thể cụ thể
  React.useEffect(() => {
    if (!f.partner && state.data?.partners.length) setF({ partner: state.data.partners[0].code });
  }, [f.partner, state.data, setF]);
  const demo = Boolean(session?.current?.tenant.is_demo);
  const d = state.data;
  return (
    <div>
      <PageHeader
        code="M06"
        title="Thỏa thuận hợp tác"
        subtitle="Điều khoản · Theo phạm vi được cấp"
        breadcrumb={[{ href: "/agreements", label: "Thỏa thuận" }, { href: `/agreements/${code}`, label: code }]}
        actions={
          <>
            {d?.can_publish ? <Button icon={<Upload className="h-4 w-4" />} onClick={() => setPublish(true)}>Phát hành phiên bản mới</Button> : null}
            <Button variant="primary" size="lg" className="w-full sm:w-auto" icon={<History className="h-4 w-4" />} disabledReason={d ? null : "Đang tải"} onClick={() => setVersionsOpen(true)}>Xem phiên bản</Button>
          </>
        }
      />
      <ApiState state={state}>
        {(a) => {
          const v = a.viewing;
          const focus = a.focus;
          const focusMb = focus?.memberships ?? [];
          return (
            <div className="space-y-5">
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
                <G1Card title={v.title} className="lg:col-span-2">
                  <div className="flex flex-wrap gap-2">
                    {a.is_template && demo ? <StatusBadge tone="info" icon={false} className="uppercase">Bản mẫu thiết kế</StatusBadge> : null}
                    <StatusBadge tone={v.state === "active" ? "success" : "neutral"}>v{v.version} · {v.state_label}</StatusBadge>
                    {v.material_change ? <StatusBadge tone="warning">Thay đổi trọng yếu</StatusBadge> : null}
                  </div>
                  {v.version !== a.current.version ? <div className="mt-4"><NoteBox tone="warning">Đang xem v{v.version} (đã thay thế). Phiên bản hiện hành là v{a.current.version}. <button type="button" className="font-semibold underline" onClick={() => setF({ version: null })}>Xem bản hiện hành</button></NoteBox></div> : null}
                  <h3 className="mt-6 text-2xl font-extrabold text-navy">Phạm vi hợp tác</h3>
                  <ol className="mt-4 space-y-6">
                    {v.sections.map((s, i) => (
                      <li key={i}>
                        {s.title ? <p className="font-bold text-navy">{s.title}</p> : null}
                        <p className="mt-2 whitespace-pre-wrap text-[15px] text-muted">{s.text}</p>
                      </li>
                    ))}
                  </ol>
                </G1Card>

                <G1Card title="Phiên bản và bằng chứng">
                  <Select aria-label="Chọn đối tác để xem chấp thuận" className="mb-2 h-11" value={f.partner} onChange={(e) => setF({ partner: e.target.value || null })}>
                    <option value="">Chọn đối tác</option>
                    {a.partners.map((p) => <option key={p.code} value={p.code}>{p.code} · {p.name}</option>)}
                  </Select>
                  <KVRows items={[
                    { label: "Đối tác", value: focus ? <Link href={`/partners/${focus.partner.code}`} className="hover:text-primary">{focus.partner.code}</Link> : "Chưa chọn" },
                    { label: "Phiên bản", value: focus ? (focus.accepted_version ? `v${focus.accepted_version}` : "Chưa chấp thuận") : `v${v.version}` },
                    { label: "Hash", value: <ShortHash hash={focus?.accepted_hash ?? v.content_hash} /> },
                    { label: "Nguồn tài liệu", value: a.document_source },
                    { label: "Bằng chứng ký", value: a.signature.label }
                  ]} />
                  {focus ? (
                    <div className="mt-4 space-y-2 text-sm">
                      {focus.accepted_at ? <p className="text-muted">Chấp thuận lúc <TimeText iso={focus.accepted_at} />{focus.accepted_hash_matches_version ? " · hash khớp phiên bản" : " · hash không khớp phiên bản"}</p> : null}
                      {focus.evidence_ref ? <p className="break-all text-muted">Bằng chứng: {focus.evidence_ref}</p> : null}
                      {focusMb.filter((m) => m.needs_acceptance).map((m) => <NoteBox key={m.code} tone="warning">{m.code} cần chấp thuận v{m.required} (đã chấp thuận {m.accepted ? `v${m.accepted}` : "chưa"}): chặn tạo link, lead mới.</NoteBox>)}
                    </div>
                  ) : null}
                  <div className="mt-6"><NoteBox tone="warning">Không coi bản mẫu là hợp đồng đã ký hoặc có hiệu lực.</NoteBox></div>
                </G1Card>
              </div>

              <G1Card title="Membership theo thỏa thuận" actions={<span className="text-sm text-muted">{a.memberships.filter((m) => m.needs_acceptance && m.state !== "terminated").length} cần chấp thuận lại</span>}>
                {a.memberships.length ? (
                  <SimpleTable caption="Membership gắn thoả thuận" head={["Membership", "Đối tác", "Trạng thái", "Yêu cầu", "Đã chấp thuận"]} rows={a.memberships.map((m) => [m.code, <Link key="p" href={`/partners/${m.partner.code}`} className="hover:text-primary">{m.partner.code} · {m.partner.name}</Link>, m.state, `v${m.required}`, m.accepted ? <span key="a" className="inline-flex items-center gap-1.5">v{m.accepted}{m.needs_acceptance ? <StatusBadge tone="warning" icon={false}>Cần v{m.required}</StatusBadge> : null}</span> : <StatusBadge key="n" tone="warning" icon={false}>Chưa chấp thuận</StatusBadge>])} />
                ) : <EmptyState title="Chưa có membership dùng thỏa thuận này" />}
              </G1Card>

              <G1Card title="Bằng chứng chấp thuận">
                {a.acceptances.length ? (
                  <SimpleTable caption="Chấp thuận điều khoản" head={["Đối tác", "Phiên bản", "Hash", "Người chấp thuận", "Thời điểm", "Bằng chứng"]} rows={a.acceptances.map((x) => [`${x.partner.code} · ${x.partner.name}`, `v${x.version}`, <ShortHash key="h" hash={x.content_hash} />, x.actor?.display_name ?? "Chưa xác định", <TimeText key="t" iso={x.accepted_at} />, <span key="e" className="break-all text-xs">{x.evidence_ref}</span>])} />
                ) : <EmptyState title="Chưa có chấp thuận trong phạm vi" />}
              </G1Card>

              <MetaBar meta={state.meta} onRefresh={state.reload} />

              <Drawer open={versionsOpen} onClose={() => setVersionsOpen(false)} title={`Phiên bản ${a.code}`} width={560}>
                <ul className="space-y-3">
                  {a.versions.map((x) => (
                    <li key={x.version} className={`rounded-lg border p-4 ${x.version === v.version ? "border-primary bg-primary-soft" : "border-border"}`}>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="font-bold text-navy">v{x.version} · {x.title}</p>
                        <StatusBadge tone={x.state === "active" ? "success" : "neutral"}>{x.state_label}</StatusBadge>
                      </div>
                      <p className="mt-1 text-sm text-muted">Hiệu lực từ {x.effective_from ? <TimeText iso={x.effective_from} /> : "Chưa xác định"} · <ShortHash hash={x.content_hash} />{x.material_change ? " · Thay đổi trọng yếu" : ""}</p>
                      <Button size="sm" className="mt-2" disabledReason={x.version === v.version ? "Đang xem phiên bản này" : null} onClick={() => { setF({ version: x.state === "active" ? null : String(x.version) }); setVersionsOpen(false); }}>Xem nội dung</Button>
                    </li>
                  ))}
                </ul>
              </Drawer>
              {a.can_publish ? <AgreementPublishDialog open={publish} onClose={() => setPublish(false)} d={a} onDone={() => { setF({ version: null }); state.reload(); }} /> : null}
            </div>
          );
        }}
      </ApiState>
    </div>
  );
}
