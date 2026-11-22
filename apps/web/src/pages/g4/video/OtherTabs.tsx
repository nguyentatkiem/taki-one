import {
  Badge, Button, Card, CardHeader, CostSummary, DataTable, DemoBadge, EmptyState, formatDateTime, formatMoney, formatRelative, KeyValue, StatusBadge, TimelineComment, useToast, type Column,
} from '@tva/ui';
import { AlertTriangle, CheckCircle2, CircleHelp, ExternalLink, XCircle } from 'lucide-react';
import { Link } from 'react-router';
import { api, errorText, useApi, useApiMutation } from '../../../lib/api';
import { useKeepGlobal } from '../../../lib/filters';
import { useSession } from '../../../lib/session';
import { mmss } from '../components';

const RIGHTS: Record<string, { label: string; tone: 'success' | 'warning' | 'danger' }> = {
  allowed: { label: 'Được dùng', tone: 'success' },
  unconfirmed: { label: 'Chưa xác nhận', tone: 'warning' },
  restricted: { label: 'Hạn chế', tone: 'danger' },
  expired: { label: 'Hết hạn', tone: 'danger' },
};

export function AssetsTab({ d }: { d: any }) {
  const keep = useKeepGlobal();
  const media = (d.scenes ?? []).filter((s: any) => s.in_script && s.current);
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader title="Tài nguyên từ kho" subtitle="Tài nguyên gắn vào cảnh hoặc phiên bản; quyền sử dụng kiểm tra theo kho tài nguyên." actions={<Link to={keep('/assets')} className="text-sm text-primary hover:underline">Mở kho tài nguyên</Link>} />
        {d.assets?.length ? (
          <ul className="divide-y divide-line">
            {d.assets.map((a: any) => (
              <li key={a.id} className="flex items-center justify-between gap-3 px-5 py-2.5 text-sm">
                <span className="min-w-0 truncate">{a.name} <span className="text-muted">· {a.type}</span></span>
                <Badge tone={(RIGHTS[a.rights_status] ?? RIGHTS.unconfirmed).tone}>{(RIGHTS[a.rights_status] ?? RIGHTS.unconfirmed).label}</Badge>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState title="Chưa gắn tài nguyên từ kho" description="Video này dùng hình và giọng do pipeline tạo ra (liệt kê bên dưới)." />
        )}
      </Card>
      <Card>
        <CardHeader title="Media do pipeline tạo" />
        <ul className="divide-y divide-line">
          {media.map((s: any) => (
            <li key={s.id} className="flex flex-wrap items-center gap-3 px-5 py-2.5 text-[13px]">
              <b className="w-16">Cảnh {s.order}</b>
              <span>Hình: {s.current.image_url ? <a className="text-primary hover:underline" href={s.current.image_url} target="_blank" rel="noreferrer">xem</a> : s.current.placeholder ? 'thẻ chữ thay thế' : 'chưa có file'}</span>
              <span>Giọng: {s.current.audio_url ? 'có file' : s.current.audio?.placeholder ? 'mô phỏng' : 'chưa có'}{s.current.audio?.voice ? ` (${s.current.audio.voice})` : ''}</span>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}

export function VersionsTab({ d, selectedId, onSelect }: { d: any; selectedId: string | null; onSelect: (id: string) => void }) {
  if (!d.versions.length) return <Card><EmptyState title="Chưa có phiên bản" description="Phiên bản được tạo sau bước dựng video. Mỗi lần dựng tạo phiên bản mới, không ghi đè bản trước." /></Card>;
  return (
    <Card>
      <CardHeader title="Phiên bản và nguồn gốc (lineage)" subtitle="Trạng thái duyệt luôn gắn với phiên bản cụ thể; bản mới không kế thừa phê duyệt." />
      <ol className="space-y-3 px-5 pb-5">
        {d.versions.map((v: any) => (
          <li key={v.id}>
            <button type="button" onClick={() => onSelect(v.id)} className={`w-full rounded-card border p-3 text-left text-[13px] ${selectedId === v.id ? 'border-primary bg-blue-50/50' : 'border-line hover:bg-slate-50'}`}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-base font-bold">v{v.version_number}</span>
                <StatusBadge kind="video_version" status={v.status} />
                {v.is_current && <Badge tone="info">Bản hiện hành</Badge>}
                {v.is_demo && <DemoBadge />}
                {v.approval && <StatusBadge kind="approval" status={v.approval.decision} />}
                <span className="ml-auto text-muted">{formatDateTime(v.created_at)}</span>
              </div>
              <p className="mt-1 text-muted">{v.label ?? ''}</p>
              <dl className="mt-2 grid gap-x-4 gap-y-1 sm:grid-cols-2">
                <div>Kịch bản: revision {v.script_revision_number ?? '-'}</div>
                <div>Cảnh: {v.scene_revisions.length ? v.scene_revisions.map((s: any) => `C${s.scene_order}r${s.revision_number}`).join(', ') : '-'}</div>
                <div>Lần chạy: {v.run_kind === 'scene_regenerate' ? 'tạo lại cảnh' : v.run_kind ? 'sản xuất' : '-'} {v.run_id && <Link className="text-primary hover:underline" to={`/agents/runs/${v.run_id}`} onClick={(e) => e.stopPropagation()}>xem</Link>}</div>
                <div>File: {v.has_media ? `${mmss(v.duration_ms)} · ${v.width}x${v.height} · ${String(v.checksum ?? '').slice(0, 10)}` : 'chưa có file'}</div>
                {v.approval?.reason && <div className="sm:col-span-2">Lý do duyệt: {v.approval.reason}</div>}
              </dl>
            </button>
          </li>
        ))}
      </ol>
    </Card>
  );
}

export function QaTab({ version }: { version: any | null }) {
  if (!version) return <Card><EmptyState title="Chưa có phiên bản để kiểm tra" /></Card>;
  const r = version.qa_report;
  if (!r) return <Card><EmptyState title="Chưa có báo cáo kiểm tra" description={version.status === 'rendering' || version.status === 'checking' ? 'Phiên bản đang dựng hoặc đang kiểm tra.' : 'Phiên bản chưa qua bước kiểm tra chất lượng.'} /></Card>;
  const icon = (s: string) => (s === 'pass' ? <CheckCircle2 className="size-4 text-success" /> : s === 'fail' ? <XCircle className="size-4 text-danger" /> : s === 'warn' ? <AlertTriangle className="size-4 text-warning" /> : <CircleHelp className="size-4 text-muted" />);
  const statusText = (s: string) => ({ pass: 'Đạt', fail: 'Không đạt', warn: 'Cảnh báo', unknown: 'Chưa đánh giá' })[s] ?? s;
  return (
    <div className="space-y-4">
      {r.blockers.length > 0 && (
        <div role="alert" className="rounded-card border border-red-200 bg-red-50 p-4 text-sm text-danger">
          <p className="font-semibold">{r.blockers.length} lỗi chặn: video không thể vào hàng đợi duyệt và đăng</p>
          <ul className="mt-1 list-inside list-disc">{r.blockers.map((b: any) => <li key={b.key}>{b.label}{b.detail ? `: ${b.detail}` : ''}</li>)}</ul>
        </div>
      )}
      {r.warnings.length > 0 && (
        <div className="rounded-card border border-amber-200 bg-amber-50 p-4 text-sm text-warning">
          <p className="font-semibold">{r.warnings.length} cảnh báo</p>
          <ul className="mt-1 list-inside list-disc">{r.warnings.map((b: any) => <li key={b.key}>{b.label}{b.detail ? `: ${b.detail}` : ''}</li>)}</ul>
        </div>
      )}
      {r.demo && <p className="text-[13px] text-violet-700">{r.note ?? 'Báo cáo mô phỏng (Demo)'}</p>}
      {r.mock_media && <p className="text-[13px] text-warning">Bước dựng dùng adapter mô phỏng nên không có file video thật.</p>}
      <Card>
        <CardHeader title={`Kết quả kiểm tra v${version.version_number} (${r.passed}/${r.total} đạt)`} subtitle={`Đánh giá ${formatRelative(r.evaluated_at)}${r.review_required ? ' · cần người duyệt xem lại' : ''}`} />
        {(['machine', 'rubric'] as const).map((kind) => (
          <div key={kind} className="border-t border-line px-5 py-3">
            <p className="mb-2 text-[13px] font-semibold text-muted">{kind === 'machine' ? 'Kiểm tra máy (xác định)' : 'Rubric (người hoặc AI chấm)'}</p>
            <ul className="grid gap-2 sm:grid-cols-2">
              {r.checks.filter((c: any) => c.kind === kind).map((c: any) => (
                <li key={c.key} className="flex items-start gap-2 text-[13px]">
                  {icon(c.status)}
                  <span><span className="text-ink">{c.label}</span> <span className="text-muted">· {statusText(c.status)}{c.severity === 'blocker' ? ' · chặn' : ''}{c.detail ? ` · ${c.detail}` : ''}</span></span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </Card>
    </div>
  );
}

export function ReviewTab({ d, version, getCurrentMs, onSeek }: { d: any; version: any | null; getCurrentMs: () => number; onSeek: (ms: number) => void }) {
  const keep = useKeepGlobal();
  const toast = useToast();
  const { me } = useSession();
  const comments = useApi<any[]>(['g4', 'comments', version?.id], version ? `/video-versions/${version.id}/comments` : null);
  const add = useApiMutation((v: { body: string; timecode_ms: number }) => api.post(`/video-versions/${version.id}/comments`, v), [['g4', 'comments', version?.id]]);
  const cols: Column<any>[] = [
    { key: 'v', header: 'Phiên bản', cell: (a) => `v${a.version_number ?? '?'}` },
    { key: 'gate', header: 'Cổng', cell: (a) => ({ idea: 'Ý tưởng', video: 'Video', publication: 'Bản đăng' } as any)[a.gate] ?? a.gate },
    { key: 'd', header: 'Quyết định', cell: (a) => <StatusBadge kind="approval" status={a.decision} /> },
    { key: 'who', header: 'Người duyệt', cell: (a) => a.decided_by_name ?? a.reviewer_name ?? 'Chưa giao' },
    { key: 'reason', header: 'Lý do', cell: (a) => a.reason ?? a.invalidated_reason ?? '-' },
    { key: 'at', header: 'Thời điểm', cell: (a) => formatDateTime(a.decided_at ?? a.created_at) },
    { key: 'go', header: '', cell: (a) => (a.decision === 'pending' ? <Link className="text-primary hover:underline" to={keep(`/approvals/${a.id}`)}>Mở phòng duyệt</Link> : null) },
  ];
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader title="Lịch sử duyệt" subtitle="Duyệt gắn đúng phiên bản và nội dung; đổi video, caption, thumbnail sau duyệt làm phê duyệt mất hiệu lực." />
        <DataTable columns={cols} rows={d.approvals} empty={<EmptyState title="Chưa có yêu cầu duyệt" description="Phiên bản qua kiểm tra chất lượng sẽ tự vào hàng đợi duyệt." />} />
      </Card>
      {version && (
        <Card>
          <CardHeader title={`Nhận xét theo giây (v${version.version_number})`} />
          <div className="px-5 pb-5">
            <TimelineComment
              comments={comments.data}
              getCurrentMs={getCurrentMs}
              onSeek={onSeek}
              adding={add.isPending}
              disabledReason={me.membership?.role === 'viewer' ? 'Người xem không thêm nhận xét' : null}
              onAdd={(body, ms) => add.mutate({ body, timecode_ms: ms }, { onError: (e) => toast({ tone: 'error', title: 'Chưa gửi được nhận xét', body: errorText(e) }) })}
            />
          </div>
        </Card>
      )}
    </div>
  );
}

export function PublicationsTab({ d }: { d: any }) {
  const keep = useKeepGlobal();
  const cols: Column<any>[] = [
    { key: 'ch', header: 'Kênh', cell: (p) => p.channel_name },
    { key: 'v', header: 'Phiên bản', cell: (p) => `v${p.version_number ?? '?'}` },
    { key: 's', header: 'Trạng thái', cell: (p) => <span className="flex items-center gap-1.5"><StatusBadge kind="publication" status={p.status} />{p.is_demo && <DemoBadge />}</span> },
    { key: 'at', header: 'Giờ đăng (giờ kênh)', cell: (p) => formatDateTime(p.published_at ?? p.scheduled_at, p.timezone) },
    { key: 'mode', header: 'Cách đăng', cell: (p) => (p.mode === 'manual' ? 'Thủ công' : 'Trực tiếp') },
    { key: 'note', header: 'Ghi chú', cell: (p) => p.blocked_reason ?? (p.external_url ? <a className="inline-flex items-center gap-1 text-primary hover:underline" href={p.external_url} target="_blank" rel="noreferrer">Bài đăng <ExternalLink className="size-3" /></a> : '-') },
  ];
  return (
    <Card>
      <CardHeader title="Bản đăng" subtitle="Một phiên bản có thể có nhiều bản đăng với caption, giờ và trạng thái riêng." actions={<Link to={keep('/calendar')} className="text-sm text-primary hover:underline">Mở lịch đăng</Link>} />
      <DataTable columns={cols} rows={d.publications} empty={<EmptyState title="Chưa có bản đăng" description="Phiên bản đã duyệt mới được lên lịch đăng ở màn Lịch và bản đăng." />} />
    </Card>
  );
}

export function CostsTab({ d }: { d: any }) {
  const cols: Column<any>[] = [
    { key: 'kind', header: 'Lần chạy', cell: (r) => <Link className="text-primary hover:underline" to={`/agents/runs/${r.id}`}>{r.kind === 'scene_regenerate' ? 'Tạo lại cảnh' : 'Sản xuất'} · {formatDateTime(r.created_at)}</Link> },
    { key: 's', header: 'Trạng thái', cell: (r) => <StatusBadge kind="run" status={r.status} /> },
    { key: 'p', header: 'Tiến độ', cell: (r) => `${r.done_steps}/${r.total_steps} bước` },
    { key: 'c', header: 'Chi phí', align: 'right', cell: (r) => (r.costs.length ? r.costs.map((c: any) => `${formatMoney(c.amount_minor, c.currency)}${c.has_estimate ? ' (có ước tính)' : ''}`).join(' + ') : '0đ') },
  ];
  const stepCols: Column<any>[] = [
    { key: 'k', header: 'Bước', cell: (s) => <span className="font-mono text-[12px]">{s.step_key}</span> },
    { key: 'a', header: 'Lần thử', cell: (s) => s.attempt },
    { key: 's', header: 'Trạng thái', cell: (s) => <StatusBadge kind="step_run" status={s.status} /> },
    { key: 'p', header: 'Nhà cung cấp', cell: (s) => s.provider ?? '-' },
    { key: 'c', header: 'Chi phí', align: 'right', cell: (s) => (s.cost_minor != null ? formatMoney(s.cost_minor, s.currency ?? 'VND') : s.status === 'failed' ? 'Không tính (lỗi)' : '-') },
    { key: 'e', header: 'Lỗi', cell: (s) => s.error?.message ?? '-' },
  ];
  return (
    <div className="space-y-4">
      <Card className="p-5">
        <p className="mb-2 text-sm font-semibold">Tổng chi phí mọi lần chạy (kể cả các lần thử)</p>
        <CostSummary totals={d.costs.totals} hasEstimate={d.costs.has_estimate} />
      </Card>
      <Card>
        <CardHeader title="Theo lần chạy" />
        <DataTable columns={cols} rows={d.runs} empty={<EmptyState title="Chưa có lần chạy" />} />
      </Card>
      <Card>
        <CardHeader title="Theo bước (có phí hoặc lỗi)" subtitle="Lần thử lỗi được giải phóng ngân sách; timeout chưa rõ kết quả giữ khoản đặt trước để đối soát." />
        <DataTable columns={stepCols} rows={d.costs.steps} empty={<EmptyState title="Chưa có bước tính phí" />} />
      </Card>
    </div>
  );
}

export function InfoGrid({ d }: { d: any }) {
  return (
    <KeyValue
      items={[
        { label: 'Mã', value: d.video.code },
        { label: 'Giai đoạn', value: <StatusBadge kind="video_stage" status={d.video.stage} /> },
        { label: 'Thực thi', value: <StatusBadge kind="exec_state" status={d.video.exec_state} /> },
      ]}
    />
  );
}

export { Button };
