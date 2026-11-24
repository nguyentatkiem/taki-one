"use client";
/**
 * M40 Báo lỗi và yêu cầu cập nhật trên di động: chọn tài liệu trong quyền, đoạn nguồn §, loại vấn đề, mức ảnh hưởng, bằng chứng → yêu cầu sửa.
 * Không sửa trực tiếp bản hiện hành; mức cao/nghiêm trọng chuyển chủ sở hữu quyết định thu hồi. Ghi chú được giữ khi mất mạng (nháp ít nhạy cảm).
 */
import * as React from "react";
import Link from "next/link";
import { FileText } from "lucide-react";
import { Card, Notice, StatusBadge } from "@taki/design-system";
import { CHANGE_REQUEST_STATUS } from "@taki/contracts";
import { ApiState, PageHeader } from "@/components/page";
import { EmptyHint, NoteBox, SearchBox, StateChip, TimeText } from "@/components/common";
import { ChangeRequestForm, CR_KINDS, type ChangeRequestResultT, type SectionRefT } from "@/components/g2-common";
import { qs, useApi, useUrlState } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";

interface TargetT { id: string; code: string; title: string; type: string; current_version: { id: string; label: string | null } }
interface SectionsT { document_id: string; code: string; title: string; version: { id: string; label: string; content_state: string } | null; sections: SectionRefT[] }
interface MyCrT { id: string; code: string; document: { id: string; code: string; title: string }; version_label: string | null; section_label: string | null; kind_label: string; severity: string; severity_label: string; status: string; created_at: string; owner: { display_name: string } | null }

export default function MobileIssuePage() {
  const [url, setUrl] = useUrlState({ document: "", anchor: "" });
  const [q, setQ] = React.useState("");
  const [query, setQuery] = React.useState("");
  React.useEffect(() => { const t = setTimeout(() => setQuery(q), 250); return () => clearTimeout(t); }, [q]);
  const targets = useApi<TargetT[]>(url.document ? null : `/change-requests/targets${qs({ q: query || null })}`);
  const secs = useApi<SectionsT>(url.document ? `/documents/${encodeURIComponent(url.document)}/sections` : null);
  const mine = useApi<MyCrT[]>("/change-requests?view=mine&status=all&limit=10");
  useRealtime(["badge.changed", "resync"], () => mine.reload());
  const [kind, setKind] = React.useState("clarify");
  const [created, setCreated] = React.useState<ChangeRequestResultT | null>(null);
  const sec = secs.data?.sections.find((s) => s.anchor_id === url.anchor) ?? null;
  return (
    <div className="mx-auto max-w-md text-base">
      <PageHeader code="M40" title="Báo lỗi và yêu cầu cập nhật" subtitle="Nguồn rõ · Phiên bản đúng · Đúng quyền" />
      {!url.document ? (
        <Card title="Chọn tài liệu liên quan">
          <SearchBox value={q} onChange={setQ} placeholder="Tìm mã hoặc tên tài liệu…" label="Tìm tài liệu để báo lỗi" />
          <div className="mt-3">
            <ApiState state={targets} skeletonRows={4}>
              {(items) => items.length ? (
                <ul className="divide-y divide-border">
                  {items.map((t) => (
                    <li key={t.id}>
                      <button type="button" onClick={() => { setCreated(null); setUrl({ document: t.id, anchor: null }); }} className="flex min-h-14 w-full items-center gap-3 py-2 text-left">
                        <FileText className="h-5 w-5 shrink-0 text-primary" aria-hidden />
                        <span className="min-w-0"><span className="block font-semibold text-navy">{t.code} · {t.current_version.label}</span><span className="block truncate text-muted">{t.title}</span></span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : <EmptyHint title="Không có tài liệu phù hợp" description="Chỉ hiện tài liệu đang hiện hành mà bạn được đọc." />}
            </ApiState>
          </div>
        </Card>
      ) : (
        <ApiState state={secs} skeletonRows={5}>
          {(s) => (
            <div className="space-y-4">
              <Card title="Thông tin đang xem">
                <dl className="space-y-4">
                  <div><dt className="text-sm text-muted">Tài liệu liên quan</dt><dd className="text-lg font-bold text-navy">{s.code} · {s.version?.label ?? "chưa có bản hiện hành"}</dd><dd className="text-sm text-muted">{s.title}</dd></div>
                  <div><dt className="text-sm text-muted">Loại vấn đề</dt><dd className="text-lg font-bold text-navy">{CR_KINDS.find((k) => k.value === kind)?.label}</dd></div>
                  <div><dt className="text-sm text-muted">Đoạn nguồn</dt><dd className="text-lg font-bold text-navy">{sec ? sec.title.replace(/^(§\S+)\s+/, "$1 · ") : "Cả tài liệu"}</dd></div>
                  <div><dt className="text-sm text-muted">Kết quả</dt><dd className="text-lg font-bold text-navy">Tạo việc cho chủ sở hữu</dd></div>
                </dl>
                <button type="button" onClick={() => setUrl({ document: null, anchor: null })} className="mt-3 min-h-11 font-semibold text-primary hover:underline">Chọn tài liệu khác</button>
              </Card>
              <NoteBox>Yêu cầu sẽ chuyển chủ sở hữu xem xét, chưa sửa bản hiện hành.</NoteBox>
              {created ? (
                <Notice tone="success" title={`Đã tạo ${created.code}`}>
                  {created.owner ? `Đã giao ${created.owner.display_name} xem xét.` : "Tài liệu chưa có chủ sở hữu; quản trị tri thức sẽ điều phối."}
                  {created.revoke_decision_by_owner ? " Mức ảnh hưởng cao: chủ sở hữu quyết định có thu hồi hay không." : ""} Bản hiện hành chưa bị sửa.
                </Notice>
              ) : null}
              {s.version ? (
                <Card title="Nội dung báo lỗi">
                  <ChangeRequestForm key={s.document_id} mobile channel="mobile" documentId={s.document_id} versionId={s.version.id} sections={s.sections} kindValue={kind} onKindChange={setKind} sectionValue={url.anchor} onSectionChange={(v) => setUrl({ anchor: v || null })} onCreated={(r) => { setCreated(r); mine.reload(); }} />
                </Card>
              ) : <Notice tone="warning">Tài liệu chưa có bản hiện hành để báo lỗi.</Notice>}
              <p className="text-sm"><Link href={`/documents/${s.document_id}`} className="inline-flex min-h-11 items-center font-semibold text-primary hover:underline">Mở tài liệu để đọc lại đoạn nguồn</Link></p>
            </div>
          )}
        </ApiState>
      )}
      <Card title="Yêu cầu tôi đã gửi" className="mt-4">
        <ApiState state={mine} skeletonRows={3}>
          {(items) => items.length ? (
            <ul className="space-y-3">
              {items.map((c) => (
                <li key={c.id} className="rounded-lg border border-border p-3">
                  <p className="font-semibold text-navy">{c.code} · {c.document.code}{c.version_label ? `/${c.version_label}` : ""}{c.section_label ? ` · ${c.section_label}` : ""}</p>
                  <p className="text-sm text-muted">{c.kind_label} · <TimeText iso={c.created_at} />{c.owner ? ` · ${c.owner.display_name}` : ""}</p>
                  <div className="mt-2 flex flex-wrap gap-2"><StateChip map={CHANGE_REQUEST_STATUS} value={c.status} /><StatusBadge tone={c.severity === "critical" || c.severity === "high" ? "danger" : "neutral"}>Mức {c.severity_label.toLowerCase()}</StatusBadge></div>
                </li>
              ))}
            </ul>
          ) : <p className="text-muted">Chưa gửi yêu cầu nào.</p>}
        </ApiState>
      </Card>
    </div>
  );
}
