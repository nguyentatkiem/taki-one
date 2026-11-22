import { ANALYSIS_KIND_LABELS, PLATFORM_LABELS } from '@tva/contracts';
import {
  ActivityLog, Badge, Button, Card, DemoBadge, Drawer, EmptyState, ErrorState, Field, formatDateTime, formatNumber, formatRelative, Input, KeyValue, LoadingState, MetricCard, MobileActionBar, PageHeader, PlatformBadge, Tabs, Textarea, useToast,
} from '@tva/ui';
import { BarChart3, Bookmark, BookmarkCheck, ExternalLink, Eye, Flame, MessageCircle, Pencil, Share2, Sparkles, ThumbsUp } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api, ApiError, errorText, useApi } from '../../lib/api';
import { useKeepGlobal, useUnsavedChanges } from '../../lib/filters';
import { useDenyReason } from '../../lib/session';
import { AnalyzeModal, ConfidenceBadge, CreateOpportunityModal, LineChart, originBadge, SnapshotModal, Thumb } from './components';

type TabKey = 'metrics' | 'transcript' | 'structure' | 'style' | 'comments' | 'history';
const TAB_KINDS: Record<string, string[]> = { structure: ['hook', 'structure', 'pacing'], style: ['character', 'topic'] };

const ts = (s: number | null | undefined) => (s == null ? '--:--' : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`);

export default function ReferenceDetailPage() {
  const { id } = useParams();
  const keep = useKeepGlobal();
  const nav = useNavigate();
  const toast = useToast();
  const deny = useDenyReason();
  const [tab, setTab] = useState<TabKey>('metrics');
  const [snapOpen, setSnapOpen] = useState(false);
  const [anaOpen, setAnaOpen] = useState(false);
  const [oppOpen, setOppOpen] = useState(false);
  const [edit, setEdit] = useState<any>(null);
  const q = useApi<any>(['g2', 'reference', id], `/radar/references/${id}`, {
    refetchInterval: (d: any) => (d?.analyses?.some((a: any) => ['queued', 'running'].includes(a.status)) ? 3000 : false),
  });
  if (q.isPending) return <LoadingState />;
  if (q.isError || !q.data) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const r = q.data;
  const snaps: any[] = r.snapshots ?? [];
  const valid = snaps.filter((s) => !s.error_code);
  const latest = [...valid].reverse()[0];
  const first = valid[0];
  const delta = (k: string) => {
    const a = first?.metrics?.[k];
    const b = latest?.metrics?.[k];
    if (a == null || b == null || first === latest || !a) return null;
    return (b - a) / a;
  };
  const isMockData = snaps.some((s) => ['mock', 'demo'].includes(s.collection_method));
  const latestByKind: Record<string, any> = {};
  for (const a of r.analyses ?? []) if (!latestByKind[a.kind] || a.version > latestByKind[a.kind].version) latestByKind[a.kind] = a;
  const denyRun = deny('production.run');

  const toggleSave = async () => {
    try {
      await api.post(`/radar/references/${id}/save`, { saved: !r.saved });
      toast({ tone: 'success', title: r.saved ? 'Đã bỏ lưu mẫu' : 'Đã lưu làm mẫu tham chiếu' });
      q.refetch();
    } catch (e) {
      toast({ tone: 'error', title: 'Không lưu được', body: errorText(e) });
    }
  };

  const AnalysisList = ({ kinds }: { kinds: string[] }) => (
    <div className="space-y-4">
      {kinds.map((k) => {
        const a = latestByKind[k];
        const versions = (r.analyses ?? []).filter((x: any) => x.kind === k);
        return (
          <div key={k} className="rounded-card border border-line">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2.5">
              <p className="font-medium">{ANALYSIS_KIND_LABELS[k as keyof typeof ANALYSIS_KIND_LABELS]}</p>
              {a ? (
                <span className="flex flex-wrap items-center gap-2 text-[12px] text-muted">
                  {originBadge(a.performer_type === 'human' ? 'human' : a.performer_type === 'mock' ? 'mock' : 'ai')}
                  v{a.version} · {a.performer_type === 'human' ? `người xác nhận: ${a.performed_by}` : a.performed_by} · {formatRelative(a.updated_at ?? a.created_at)}
                </span>
              ) : (
                <span className="text-[12px] text-muted">Chưa phân tích</span>
              )}
            </div>
            <div className="px-4 py-3 text-[13px]">
              {!a ? (
                <Button size="sm" icon={<Sparkles className="size-3.5" />} disabledReason={denyRun} onClick={() => setAnaOpen(true)}>Phân tích</Button>
              ) : a.status === 'queued' || a.status === 'running' ? (
                <p className="text-primary">Đang phân tích… (tự cập nhật)</p>
              ) : a.status === 'failed' ? (
                <p className="text-danger">Phân tích lỗi: {a.error}. <button type="button" className="underline" onClick={() => setAnaOpen(true)}>Thử lại</button></p>
              ) : (
                <>
                  <p className="whitespace-pre-wrap text-ink">{a.content?.summary}</p>
                  {!!a.content?.items?.length && (
                    <table className="mt-3 w-full text-[13px]">
                      <thead><tr className="text-left text-[12px] text-muted"><th className="py-1 pr-3 font-medium">Thời điểm</th><th className="py-1 pr-3 font-medium">Vai trò</th><th className="py-1 font-medium">Nội dung</th></tr></thead>
                      <tbody>
                        {a.content.items.map((it: any, i: number) => (
                          <tr key={i} className="border-t border-line align-top">
                            <td className="py-1.5 pr-3 font-mono whitespace-nowrap text-primary">{it.start_s != null ? `${ts(it.start_s)} - ${ts(it.end_s)}` : 'Suy luận'}</td>
                            <td className="py-1.5 pr-3"><Badge tone="info">{it.label ?? `Đoạn ${i + 1}`}</Badge></td>
                            <td className="py-1.5">{it.text}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <Button size="sm" icon={<Pencil className="size-3.5" />} disabledReason={deny('drafts.create')} onClick={() => setEdit(a)}>Sửa và xác nhận</Button>
                    <Button size="sm" variant="ghost" disabledReason={denyRun} onClick={() => setAnaOpen(true)}>Phân tích lại</Button>
                    {versions.length > 1 && <span className="text-[12px] text-muted">{versions.length} phiên bản</span>}
                  </div>
                </>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );

  return (
    <div>
      <PageHeader
        title="Phân tích video tham chiếu"
        code="S06"
        description="Chỉ số, cấu trúc, phong cách và hook của video để rút ra mẫu tham chiếu cho sản xuất."
        crumbs={[{ label: 'Radar thị trường', to: '/radar' }, ...(r.competitor_id ? [{ label: r.competitor_name ?? 'Đối thủ', to: `/radar/competitors/${r.competitor_id}` }] : []), { label: 'Video tham chiếu' }]}
        renderLink={(to, c) => <Link to={keep(to)} className="hover:text-primary">{c}</Link>}
        actions={
          <>
            <Button icon={r.saved ? <BookmarkCheck className="size-4" /> : <Bookmark className="size-4" />} disabledReason={denyRun} onClick={toggleSave}>{r.saved ? 'Đã lưu mẫu' : 'Lưu mẫu'}</Button>
            <Button icon={<Sparkles className="size-4" />} disabledReason={denyRun} onClick={() => setAnaOpen(true)}>Phân tích</Button>
            <Button variant="primary" icon={<Flame className="size-4" />} disabledReason={denyRun} onClick={() => setOppOpen(true)}>Tạo cơ hội</Button>
          </>
        }
      />
      <div className="grid gap-5 lg:grid-cols-[minmax(280px,380px)_1fr]">
        <aside className="space-y-4">
          <Card className="p-4">
            <Thumb title={r.title} platform={r.platform} duration={r.duration_s} url={r.thumbnail_url} className="aspect-video h-auto w-full" />
            <p className="mt-2 text-[12px] text-muted">Video nằm trên nền tảng gốc; hệ thống không sao chép media của nguồn.</p>
            <h2 className="mt-3 text-[16px] font-semibold">{r.title ?? 'Không có tiêu đề'}</h2>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-[13px] text-muted">
              <PlatformBadge platform={r.platform} /> {r.competitor_name ?? 'Nguồn lẻ'} {r.is_demo && <DemoBadge />}
            </div>
            <a href={r.url} target="_blank" rel="noreferrer noopener" className="mt-3 inline-flex">
              <Button size="sm" icon={<ExternalLink className="size-3.5" />}>Xem trên {PLATFORM_LABELS[r.platform]}</Button>
            </a>
          </Card>
          <Card className="p-4">
            <KeyValue items={[
              { label: 'Nguồn video', value: <a href={r.url} target="_blank" rel="noreferrer noopener" className="break-all text-primary hover:underline">{r.url}</a> },
              { label: 'Kênh', value: r.competitor_id ? <Link className="text-primary hover:underline" to={keep(`/radar/competitors/${r.competitor_id}`)}>{r.competitor_name}</Link> : 'Không gắn đối thủ' },
              { label: 'Ngày đăng', value: r.published_at ? formatDateTime(r.published_at) : 'Nguồn chưa cung cấp' },
              { label: 'Thời lượng', value: r.duration_s != null ? ts(r.duration_s) : 'Chưa rõ' },
              { label: 'Chủ đề', value: r.topic ? <Badge>{r.topic}</Badge> : 'Chưa gắn' },
              { label: 'Trạng thái', value: <Badge tone={r.availability === 'available' ? 'success' : 'warning'}>{{ available: 'Công khai', private: 'Riêng tư', deleted: 'Đã xoá', unsupported: 'Nguồn không hỗ trợ' }[r.availability as string]}</Badge> },
              { label: 'Nguồn dữ liệu', value: r.source === 'demo' ? 'Dữ liệu demo (giả lập)' : r.source === 'manual' ? 'Nhập tay' : r.source },
              { label: 'Độ tin cậy quan sát', value: <span title={r.observation?.reason}><ConfidenceBadge level={r.observation?.level} /> <span className="text-[12px] text-muted">{r.observation?.reason}</span></span> },
            ]} />
          </Card>
          {!!r.opportunities?.length && (
            <Card className="p-4">
              <p className="mb-2 text-[13px] font-medium">Cơ hội dùng video này</p>
              <ul className="space-y-1.5 text-[13px]">{r.opportunities.map((o: any) => <li key={o.id}><Link to={keep(`/opportunities/${o.id}`)} className="text-primary hover:underline">{o.title}</Link></li>)}</ul>
            </Card>
          )}
        </aside>
        <div className="min-w-0">
          <Card>
            <Tabs className="px-3" value={tab} onChange={setTab} tabs={[
              { value: 'metrics', label: 'Chỉ số', count: snaps.length },
              { value: 'transcript', label: 'Transcript' },
              { value: 'structure', label: 'Cấu trúc' },
              { value: 'style', label: 'Phong cách' },
              { value: 'comments', label: 'Bình luận' },
              { value: 'history', label: 'Lịch sử' },
            ]} />
            <div className="p-5">
              {tab === 'metrics' && (
                <div className="space-y-5">
                  {isMockData && <p className="rounded-input bg-violet-50 px-3 py-2 text-[13px] text-violet-700">Số liệu demo hoặc mô phỏng (thời điểm giả lập), không phải số đo thật từ nền tảng.</p>}
                  <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
                    <MetricCard label="Lượt xem" icon={<Eye className="size-4" />} value={latest?.metrics?.views != null ? formatNumber(latest.metrics.views) : null} delta={delta('views')} deltaLabel="so với mốc đầu" syncedAt={latest?.observed_at} reason="Nguồn chưa trả số này" />
                    <MetricCard label="Lượt thích" icon={<ThumbsUp className="size-4" />} value={latest?.metrics?.likes != null ? formatNumber(latest.metrics.likes) : null} delta={delta('likes')} deltaLabel="so với mốc đầu" reason="Nguồn chưa trả số này" />
                    <MetricCard label="Bình luận" icon={<MessageCircle className="size-4" />} value={latest?.metrics?.comments != null ? formatNumber(latest.metrics.comments) : null} delta={delta('comments')} deltaLabel="so với mốc đầu" reason="Nguồn chưa trả số này" />
                    <MetricCard label="Chia sẻ" icon={<Share2 className="size-4" />} value={latest?.metrics?.shares != null ? formatNumber(latest.metrics.shares) : null} delta={delta('shares')} deltaLabel="so với mốc đầu" reason="Nguồn không cung cấp" />
                  </div>
                  <p className="text-[12px] text-muted">Tỷ lệ xem hết: <b>không hỗ trợ</b> với nguồn hiện tại (không suy từ lượt thích).</p>
                  <div className="grid gap-5 xl:grid-cols-[1fr_320px]">
                    <div>
                      <p className="mb-2 flex items-center gap-2 text-[14px] font-semibold"><BarChart3 className="size-4 text-primary" /> Diễn biến lượt xem theo thời gian</p>
                      <LineChart points={snaps.map((s) => ({ t: s.observed_at, v: s.error_code ? null : s.metrics?.views ?? null }))} />
                      {r.observation?.velocity != null && <p className="mt-2 text-[13px]">Tốc độ hiện tại: <b>{formatNumber(Math.round(r.observation.velocity))}</b> lượt xem/giờ (hai mốc gần nhất cùng nguồn).</p>}
                    </div>
                    <div>
                      <p className="mb-2 text-[14px] font-semibold">Bảng số liệu quan sát</p>
                      {!snaps.length ? (
                        <EmptyState title="Chưa có snapshot" description="Thu thập cần kết nối nguồn đã xác minh, hoặc nhập tay." action={<Button size="sm" disabledReason={denyRun} onClick={() => setSnapOpen(true)}>Nhập snapshot</Button>} />
                      ) : (
                        <div className="max-h-80 overflow-y-auto rounded-input border border-line">
                          <table className="w-full text-[12px]">
                            <thead className="sticky top-0 bg-slate-50 text-left text-muted"><tr><th className="px-2 py-1.5 font-medium">Thời điểm</th><th className="px-2 py-1.5 text-right font-medium">Lượt xem</th><th className="px-2 py-1.5 text-right font-medium">Tăng</th><th className="px-2 py-1.5 font-medium">Nguồn</th></tr></thead>
                            <tbody>
                              {[...snaps].reverse().map((s, i, arr) => {
                                const prev = arr.slice(i + 1).find((x) => !x.error_code && x.metrics?.views != null);
                                const v = s.metrics?.views;
                                const d = v != null && prev?.metrics?.views ? (v - prev.metrics.views) / prev.metrics.views : null;
                                return (
                                  <tr key={s.id} className="border-t border-line">
                                    <td className="px-2 py-1.5 whitespace-nowrap">{formatDateTime(s.observed_at)}</td>
                                    <td className="px-2 py-1.5 text-right">{s.error_code ? <Badge tone="warning">{s.error_code === 'video_private' ? 'Riêng tư' : s.error_code}</Badge> : formatNumber(v ?? null, 'Không có')}</td>
                                    <td className={`px-2 py-1.5 text-right ${d != null && d < 0 ? 'text-danger' : 'text-success'}`}>{d == null ? '-' : `${d > 0 ? '+' : ''}${(d * 100).toFixed(1)}%`}</td>
                                    <td className="px-2 py-1.5 text-muted" title={`Độ đầy đủ ${Math.round((s.completeness ?? 0) * 100)}%`}>{{ demo: 'Demo', mock: 'Mô phỏng', manual: 'Nhập tay', adapter: 'Adapter', import: 'Nhập tệp' }[s.collection_method as string] ?? s.collection_method}</td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      )}
                      <div className="mt-2 flex justify-end"><Button size="sm" disabledReason={denyRun} onClick={() => setSnapOpen(true)}>Nhập snapshot</Button></div>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3 text-[12px] text-muted">
                    Nguồn và phương pháp: {originBadge('source')} lượt xem, thích, bình luận, chia sẻ theo snapshot · {originBadge('extracted')} lời thoại · {originBadge('ai')} phân tích hook, cấu trúc, phong cách
                  </div>
                </div>
              )}
              {tab === 'transcript' && (
                Array.isArray(r.transcript) && r.transcript.length ? (
                  <div>
                    <div className="mb-3">{originBadge('extracted')} {r.is_demo && <DemoBadge />}</div>
                    <ol className="space-y-2 text-[13px]">
                      {r.transcript.map((t: any, i: number) => (
                        <li key={i} className="flex gap-3"><span className="w-24 shrink-0 font-mono text-primary">{ts(t.start_s)} - {ts(t.end_s)}</span><span>{t.text}</span></li>
                      ))}
                    </ol>
                  </div>
                ) : (
                  <EmptyState title="Chưa có lời thoại" description="Bóc lời cần capability transcribe trên video có quyền sử dụng. Chưa có kết nối thì không tự sinh lời thoại." />
                )
              )}
              {tab === 'structure' && <AnalysisList kinds={TAB_KINDS.structure} />}
              {tab === 'style' && <AnalysisList kinds={TAB_KINDS.style} />}
              {tab === 'comments' && <EmptyState title="Nguồn chưa cung cấp bình luận" description="Chỉ hiển thị bình luận khi adapter của nền tảng trả về; hệ thống không tự tạo bình luận mẫu." />}
              {tab === 'history' && (
                <ActivityLog items={(r.history ?? []).map((h: any) => ({ ...h, summary: HISTORY[h.action] ?? h.action }))} />
              )}
            </div>
          </Card>
        </div>
      </div>
      <MobileActionBar>
        <Button className="flex-1" disabledReason={denyRun} onClick={() => setAnaOpen(true)}>Phân tích</Button>
        <Button className="flex-1" variant="primary" disabledReason={denyRun} onClick={() => setOppOpen(true)}>Tạo cơ hội</Button>
      </MobileActionBar>
      <SnapshotModal open={snapOpen} onClose={() => setSnapOpen(false)} referenceId={id!} onDone={() => q.refetch()} />
      <AnalyzeModal open={anaOpen} onClose={() => setAnaOpen(false)} referenceId={id!} onDone={() => q.refetch()} />
      {oppOpen && <CreateOpportunityModal open onClose={() => setOppOpen(false)} referenceIds={[id!]} defaultTitle={r.title} onCreated={(oid) => nav(keep(`/opportunities/${oid}`))} />}
      {edit && <EditAnalysisDrawer analysis={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); q.refetch(); }} />}
    </div>
  );
}

const HISTORY: Record<string, string> = {
  'reference.add': 'lưu video tham chiếu',
  'reference.save': 'lưu làm mẫu',
  'reference.unsave': 'bỏ lưu mẫu',
  'reference.snapshot_manual': 'nhập snapshot thủ công',
  'reference.analyze_request': 'yêu cầu phân tích',
  'reference.analysis_done': 'hoàn tất phân tích',
  'reference.analysis_confirm': 'sửa và xác nhận phân tích',
};

function EditAnalysisDrawer({ analysis, onClose, onSaved }: { analysis: any; onClose: () => void; onSaved: () => void }) {
  const [summary, setSummary] = useState<string>(analysis.content?.summary ?? '');
  const [items, setItems] = useState<any[]>(analysis.content?.items ?? []);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<ApiError | null>(null);
  const toast = useToast();
  useUnsavedChanges(dirty);
  const setItem = (i: number, k: string, v: any) => {
    setItems(items.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
    setDirty(true);
  };
  return (
    <Drawer open onClose={onClose} title={`Sửa phân tích ${ANALYSIS_KIND_LABELS[analysis.kind as keyof typeof ANALYSIS_KIND_LABELS]}`} width={560} footer={<><Button onClick={onClose} disabled={busy}>Huỷ</Button><Button variant="primary" loading={busy} onClick={async () => {
      if (busy) return;
      setBusy(true); setErr(null);
      try {
        await api.patch(`/radar/analyses/${analysis.id}`, { summary, items: items.filter((x) => x.text?.trim()).map((x) => ({ ...x, start_s: x.start_s === '' || x.start_s == null ? null : Number(x.start_s), end_s: x.end_s === '' || x.end_s == null ? null : Number(x.end_s) })) });
        setDirty(false);
        toast({ tone: 'success', title: 'Đã lưu bản người dùng xác nhận', body: 'Bản AI gốc vẫn được giữ để truy nguyên' });
        onSaved();
      } catch (e) { setErr(e as ApiError); } finally { setBusy(false); }
    }}>Lưu bản xác nhận</Button></>}>
      <p className="mb-3 text-[13px] text-muted">Lưu tạo phiên bản mới do người xác nhận (dùng làm mẫu cho skill). Bản gốc v{analysis.version} không bị sửa.</p>
      <Field label="Tóm tắt" required error={err?.field_errors?.summary}><Textarea value={summary} onChange={(e) => { setSummary(e.target.value); setDirty(true); }} className="min-h-[120px]" /></Field>
      <p className="mt-4 mb-2 text-[13px] font-medium">Các đoạn (mốc giây)</p>
      <div className="space-y-3">
        {items.map((it, i) => (
          <div key={i} className="grid grid-cols-[70px_70px_1fr] gap-2">
            <Input aria-label="Bắt đầu (giây)" inputMode="numeric" value={it.start_s ?? ''} onChange={(e) => setItem(i, 'start_s', e.target.value)} placeholder="Từ" />
            <Input aria-label="Kết thúc (giây)" inputMode="numeric" value={it.end_s ?? ''} onChange={(e) => setItem(i, 'end_s', e.target.value)} placeholder="Đến" />
            <Input aria-label="Nội dung" value={it.text ?? ''} onChange={(e) => setItem(i, 'text', e.target.value)} />
          </div>
        ))}
        <Button size="sm" onClick={() => { setItems([...items, { start_s: null, end_s: null, text: '', label: '' }]); setDirty(true); }}>Thêm đoạn</Button>
      </div>
      {err && !err.field_errors && <p role="alert" className="mt-3 text-[13px] text-danger">{errorText(err)}</p>}
    </Drawer>
  );
}
