import { VIETNAMESE_FONTS } from '@tva/contracts';
import {
  Badge, Button, Card, CardHeader, Checkbox, ConfirmDialog, cx, DataTable, ErrorState, Field, formatDateTime, Input, LoadingState, MobileActionBar, NotImplemented, PageHeader, Select, StatusBadge, Tabs, useToast,
} from '@tva/ui';
import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, GitBranchPlus, GitCompare, Lock, Rocket, Save, Unlock, XCircle } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router';
import { api, ApiError, errorText, useApi } from '../../lib/api';
import { qs, useUnsavedChanges, useUrlState } from '../../lib/filters';
import { useDenyReason } from '../../lib/session';
import { StringList, useBackoffInterval, useCrumbLink } from './_shared';

type Kind = 'text' | 'number' | 'select' | 'color' | 'palette' | 'bool' | 'asset' | 'list';
type FieldDef = { path: string; label: string; kind: Kind; options?: { value: string; label: string }[]; min?: number; max?: number; step?: number; asset?: string; hint?: string };
const opt = (...pairs: [string, string][]) => pairs.map(([value, label]) => ({ value, label }));

const GROUPS: { key: string; label: string; fields: FieldDef[] }[] = [
  { key: 'content', label: 'Nội dung', fields: [
    { path: 'content.hook_type', label: 'Kiểu hook', kind: 'select', options: opt(['question', 'Câu hỏi'], ['headline', 'Tiêu đề tin'], ['demo', 'Trình diễn'], ['story', 'Kể chuyện'], ['statistic', 'Số liệu có nguồn']) },
    { path: 'content.narrative', label: 'Cấu trúc kể chuyện', kind: 'select', options: opt(['problem_solution', 'Vấn đề, giải pháp'], ['news', 'Tin tức'], ['story', 'Câu chuyện'], ['listicle', 'Danh sách'], ['tutorial', 'Hướng dẫn']) },
    { path: 'content.emotion_level', label: 'Mức cảm xúc (1 đến 5)', kind: 'number', min: 1, max: 5, step: 1 },
    { path: 'content.cta', label: 'Lời kêu gọi hành động (CTA)', kind: 'text' },
  ] },
  { key: 'visual', label: 'Hình ảnh', fields: [
    { path: 'visual.palette', label: 'Bảng màu', kind: 'palette' },
    { path: 'visual.lighting', label: 'Ánh sáng', kind: 'select', options: opt(['soft', 'Dịu'], ['warm', 'Ấm'], ['natural', 'Tự nhiên'], ['dramatic', 'Tương phản mạnh']) },
    { path: 'visual.setting', label: 'Bối cảnh', kind: 'text' },
    { path: 'visual.composition', label: 'Bố cục', kind: 'select', options: opt(['center', 'Giữa khung'], ['rule_of_thirds', 'Một phần ba'], ['product_center', 'Sản phẩm trung tâm']) },
    { path: 'visual.camera', label: 'Góc máy', kind: 'select', options: opt(['close', 'Cận'], ['medium', 'Trung'], ['wide', 'Rộng']) },
  ] },
  { key: 'character', label: 'Nhân vật', fields: [
    { path: 'character.character_asset_id', label: 'Nhân vật (tài nguyên)', kind: 'asset', asset: 'character' },
    { path: 'character.outfit', label: 'Trang phục', kind: 'text' },
    { path: 'character.expression', label: 'Biểu cảm', kind: 'text' },
    { path: 'character.voice_asset_id', label: 'Giọng nhân vật', kind: 'asset', asset: 'voice' },
    { path: 'character.continuity_rules', label: 'Quy tắc nhất quán (continuity)', kind: 'list' },
  ] },
  { key: 'editing', label: 'Dựng', fields: [
    { path: 'editing.cut_pace_s', label: 'Nhịp cắt (giây mỗi cảnh)', kind: 'number', min: 0.5, max: 10, step: 0.5 },
    { path: 'editing.zoom', label: 'Zoom', kind: 'select', options: opt(['none', 'Không'], ['subtle', 'Nhẹ'], ['punch', 'Mạnh']) },
    { path: 'editing.broll', label: 'Dùng B-roll', kind: 'bool' },
    { path: 'editing.transition', label: 'Chuyển cảnh', kind: 'select', options: opt(['cut', 'Cắt thẳng'], ['fade', 'Mờ dần'], ['slide', 'Trượt'], ['glitch', 'Nhiễu']) },
    { path: 'editing.graphics', label: 'Đồ hoạ', kind: 'select', options: opt(['none', 'Không'], ['minimal', 'Tối giản'], ['bold', 'Đậm']) },
  ] },
  { key: 'text', label: 'Chữ', fields: [
    { path: 'text.font', label: 'Font', kind: 'select', options: VIETNAMESE_FONTS.map((f) => ({ value: f, label: f })), hint: 'Danh sách font đủ dấu tiếng Việt' },
    { path: 'text.size_px', label: 'Cỡ chữ (px)', kind: 'number', min: 24, max: 160, step: 2 },
    { path: 'text.accent_color', label: 'Màu nhấn', kind: 'color' },
    { path: 'text.subtitles', label: 'Bật phụ đề', kind: 'bool' },
    { path: 'text.position', label: 'Vị trí phụ đề', kind: 'select', options: opt(['top', 'Trên'], ['center', 'Giữa'], ['bottom', 'Dưới']) },
    { path: 'text.safe_zone_pct', label: 'Vùng an toàn (% mỗi cạnh)', kind: 'number', min: 0, max: 30, step: 1 },
  ] },
  { key: 'audio', label: 'Âm thanh', fields: [
    { path: 'audio.voice_asset_id', label: 'Giọng đọc (tài nguyên)', kind: 'asset', asset: 'voice' },
    { path: 'audio.speech_rate', label: 'Tốc độ đọc', kind: 'number', min: 0.5, max: 2, step: 0.1 },
    { path: 'audio.music', label: 'Nhạc nền', kind: 'text' },
    { path: 'audio.music_volume', label: 'Âm lượng nhạc (0 đến 1)', kind: 'number', min: 0, max: 1, step: 0.05 },
    { path: 'audio.ducking', label: 'Giảm nhạc khi có lời (ducking)', kind: 'bool' },
  ] },
  { key: 'output', label: 'Xuất video', fields: [
    { path: 'output.aspect_ratio', label: 'Tỉ lệ', kind: 'select', options: opt(['9:16', '9:16 (dọc)'], ['16:9', '16:9 (ngang)'], ['1:1', '1:1 (vuông)'], ['4:5', '4:5']) },
    { path: 'output.width', label: 'Chiều rộng (px)', kind: 'number', min: 360, max: 4096, step: 2 },
    { path: 'output.height', label: 'Chiều cao (px)', kind: 'number', min: 360, max: 4096, step: 2 },
    { path: 'output.target_duration_s', label: 'Thời lượng mục tiêu (giây)', kind: 'number', min: 5, max: 600, step: 1 },
    { path: 'output.platform_profile', label: 'Profile nền tảng', kind: 'select', options: opt(['tiktok', 'TikTok'], ['facebook_reels', 'Facebook Reels'], ['generic', 'Chung']) },
  ] },
];
const ALL_FIELDS = GROUPS.flatMap((g) => g.fields);
/** Giá trị mà công cụ dựng tại máy hỗ trợ (khớp kiểm tra phía server). */
const RENDER_SUPPORT: Record<string, string[]> = { 'editing.transition': ['cut', 'fade'], 'editing.zoom': ['none', 'subtle'], 'output.aspect_ratio': ['9:16', '16:9', '1:1'], 'text.position': ['top', 'center', 'bottom'] };

function flatten(obj: any, prefix = '', out: Record<string, any> = {}) {
  for (const [k, v] of Object.entries(obj ?? {})) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) flatten(v, key, out);
    else out[key] = v;
  }
  return out;
}
function unflatten(flat: Record<string, any>) {
  const out: any = {};
  for (const [path, v] of Object.entries(flat)) {
    if (path.startsWith('fallbacks.')) {
      (out.fallbacks ??= {})[path.slice('fallbacks.'.length)] = v;
      continue;
    }
    const parts = path.split('.');
    let cur = out;
    parts.forEach((p, i) => (i === parts.length - 1 ? (cur[p] = v) : (cur = cur[p] ??= {})));
  }
  return out;
}

function AssetInput({ type, value, onChange, disabled, id }: { type: string; value: string; onChange: (v: string | null) => void; disabled?: boolean; id?: string }) {
  const q = useApi<any>(['assets-pick', type], `/assets?type=${type}&limit=100`);
  const items: any[] | null = Array.isArray(q.data) ? q.data : Array.isArray(q.data?.items) ? q.data.items : null;
  if (!items) return <Input id={id} value={value ?? ''} disabled={disabled} placeholder="Mã tài nguyên (UUID)" onChange={(e) => onChange(e.target.value || null)} />;
  return <Select id={id} value={value ?? ''} disabled={disabled} placeholder="Chưa chọn" onChange={(e) => onChange(e.target.value || null)} options={items.map((a) => ({ value: a.id, label: `${a.name}${a.rights_status && a.rights_status !== 'allowed' ? ' (quyền: ' + a.rights_status + ')' : ''}` }))} />;
}

function FieldInput({ f, value, onChange, disabled }: { f: FieldDef; value: any; onChange: (v: any) => void; disabled: boolean }) {
  const id = `f-${f.path}`;
  if (f.kind === 'bool') return <Checkbox id={id} label={value ? 'Bật' : 'Tắt'} checked={!!value} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />;
  if (f.kind === 'number') return <Input id={id} type="number" min={f.min} max={f.max} step={f.step} value={value ?? ''} disabled={disabled} onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))} />;
  if (f.kind === 'select') {
    const options = f.options!.some((o) => o.value === value) || value == null ? f.options! : [...f.options!, { value: String(value), label: `${value} (ngoài danh sách)` }];
    return <Select id={id} value={value ?? ''} disabled={disabled} onChange={(e) => onChange(e.target.value)} options={options} />;
  }
  if (f.kind === 'color') return <div className="flex items-center gap-2"><input type="color" aria-label={f.label} value={value ?? '#000000'} disabled={disabled} onChange={(e) => onChange(e.target.value)} className="h-10 w-12 rounded-input border border-line" /><Input id={id} value={value ?? ''} disabled={disabled} onChange={(e) => onChange(e.target.value)} className="font-mono" /></div>;
  if (f.kind === 'palette') {
    const arr: string[] = Array.isArray(value) ? value : [];
    return (
      <div className="flex flex-wrap items-center gap-2">
        {arr.map((c, i) => (
          <span key={i} className="flex items-center gap-1 rounded-input border border-line p-1">
            <input type="color" aria-label={`Màu ${i + 1}`} value={c} disabled={disabled} onChange={(e) => onChange(arr.map((x, j) => (j === i ? e.target.value : x)))} className="h-7 w-8" />
            {!disabled && <button type="button" className="px-1 text-[12px] text-danger" aria-label="Xoá màu" onClick={() => onChange(arr.filter((_, j) => j !== i))}>×</button>}
          </span>
        ))}
        {!disabled && arr.length < 6 && <Button size="sm" onClick={() => onChange([...arr, '#64748B'])}>Thêm màu</Button>}
      </div>
    );
  }
  if (f.kind === 'asset') return <AssetInput id={id} type={f.asset!} value={value} disabled={disabled} onChange={onChange} />;
  if (f.kind === 'list') return <StringList value={Array.isArray(value) ? value : []} readOnly={disabled} placeholder="Thêm quy tắc" onChange={onChange} />;
  return <Input id={id} value={value ?? ''} disabled={disabled} onChange={(e) => onChange(e.target.value)} />;
}

/** Xem trước nhanh bằng CSS: không render, không tốn phí. */
function QuickPreview({ v }: { v: Record<string, any> }) {
  const ratio = String(v['output.aspect_ratio'] ?? '9:16');
  const [w, h] = ratio.split(':').map(Number);
  const palette: string[] = v['visual.palette'] ?? ['#2563EB', '#FFFFFF'];
  const safe = Number(v['text.safe_zone_pct'] ?? 10);
  const scale = 300 / Number(v['output.width'] ?? 1080);
  const pos = v['text.position'] ?? 'bottom';
  return (
    <div className="flex flex-col items-center gap-2">
      <div className="relative w-[300px] overflow-hidden rounded-card shadow" style={{ aspectRatio: `${w}/${h}`, background: `linear-gradient(160deg, ${palette[0] ?? '#2563EB'}, ${palette[2] ?? palette[1] ?? '#111827'})` }}>
        <div className="absolute border border-dashed border-white/60" style={{ inset: `${safe}%` }} aria-label="Vùng an toàn" />
        {v['text.subtitles'] !== false && (
          <div className={cx('absolute right-0 left-0 px-[12%] text-center font-bold leading-tight', pos === 'top' ? 'top-[14%]' : pos === 'center' ? 'top-1/2 -translate-y-1/2' : 'bottom-[14%]')} style={{ fontFamily: v['text.font'], fontSize: Math.max(10, Number(v['text.size_px'] ?? 64) * scale), color: palette[1] ?? '#FFFFFF', textShadow: '0 1px 3px rgba(0,0,0,.6)' }}>
            Đây là <span style={{ color: v['text.accent_color'] }}>3 cách</span> giúp chủ doanh nghiệp làm video đều đặn
          </div>
        )}
        <span className="absolute top-2 left-2 rounded bg-black/50 px-1.5 py-0.5 text-[10px] text-white">Xem trước nhanh, không phải bản dựng</span>
      </div>
      <p className="text-[12px] text-muted">{ratio} · {v['text.font']} {v['text.size_px']}px · lề an toàn {safe}%</p>
    </div>
  );
}

export default function StyleEditorPage() {
  const { id = '' } = useParams();
  const [u, setU] = useUrlState({ v: '', tab: 'content', cmp: '', ctx_channel: '', ctx_agent: '' });
  const style = useApi<any>(['style', id], `/styles/${id}`);
  const versionId = u.v || style.data?.versions?.[0]?.id || '';
  const ver = useApi<any>(['style-version', versionId], versionId ? `/style-versions/${versionId}` : null);
  const [flat, setFlat] = useState<Record<string, any>>({});
  const [locked, setLocked] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [dirty, setDirty] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmRelease, setConfirmRelease] = useState(false);
  const [previewJob, setPreviewJob] = useState<string | null>(null);
  const [previewErr, setPreviewErr] = useState<string | null>(null);
  const toast = useToast();
  const deny = useDenyReason();
  const crumb = useCrumbLink();
  const qc = useQueryClient();
  useUnsavedChanges(dirty);

  useEffect(() => {
    if (ver.data && !dirty) {
      setFlat(flatten(ver.data.config));
      setLocked(ver.data.locked_fields ?? []);
      setNote('');
      setConflict(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ver.data?.id, ver.data?.revision]);

  const v = ver.data;
  const editable = !!v && ['draft', 'testing'].includes(v.status);
  const setField = (path: string, value: any) => { setFlat((s) => ({ ...s, [path]: value })); setDirty(true); };
  const toggleLock = (path: string) => { setLocked((s) => (s.includes(path) ? s.filter((x) => x !== path) : [...s, path])); setDirty(true); };
  const refresh = () => { qc.invalidateQueries({ queryKey: ['style', id] }); qc.invalidateQueries({ queryKey: ['style-version', versionId] }); qc.invalidateQueries({ queryKey: ['styles'] }); };

  const save = async () => {
    if (!v || busy) return;
    setBusy('save');
    try {
      await api.patch(`/style-versions/${v.id}`, { expected_revision: v.revision, config: unflatten(flat), locked_fields: locked, change_note: note || undefined });
      setDirty(false);
      toast({ tone: 'success', title: 'Đã lưu bản nháp', body: 'Video đã sản xuất không bị đổi.' });
      refresh();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) setConflict(true);
      toast({ tone: 'error', title: 'Chưa lưu được', body: errorText(e) });
    } finally {
      setBusy(null);
    }
  };
  const release = async () => {
    if (!v) return;
    setBusy('release');
    try {
      const r = await api.post<any>(`/style-versions/${v.id}/release`);
      const warns = (r.checks ?? []).filter((c: any) => c.status === 'warn');
      toast({ tone: 'success', title: `Đã phát hành v${v.version_label}`, body: warns.length ? `${warns.length} cảnh báo cần lưu ý` : undefined });
      refresh();
    } catch (e) {
      toast({ tone: 'error', title: 'Chưa phát hành được', body: errorText(e) });
    } finally {
      setBusy(null);
      setConfirmRelease(false);
    }
  };
  const newDraft = async () => {
    if (!v) return;
    setBusy('new');
    try {
      const r = await api.post<any>(`/styles/${id}/versions`, { base_version_id: v.id });
      toast({ tone: 'success', title: `Đã tạo bản nháp v${r.version_label}` });
      setU({ v: r.id });
      refresh();
    } catch (e) {
      toast({ tone: 'error', title: 'Chưa tạo được bản nháp', body: errorText(e) });
    } finally {
      setBusy(null);
    }
  };
  const preview = async () => {
    if (!v) return;
    setBusy('preview');
    setPreviewErr(null);
    try {
      const r = await api.post<any>(`/style-versions/${v.id}/preview`);
      setPreviewJob(r.job_id);
    } catch (e) {
      setPreviewErr(errorText(e));
    } finally {
      setBusy(null);
    }
  };
  const backoff = useBackoffInterval((j: any) => ['queued', 'running'].includes(j?.status), (j: any) => String(j?.status));
  const pjob = useApi<any>(['style-preview', previewJob], previewJob ? `/style-previews/${previewJob}` : null, { refetchInterval: backoff });
  const cmp = useApi<any>(['style-compare', versionId, u.cmp], u.cmp && versionId ? `/style-versions/compare?a=${versionId}&b=${u.cmp}` : null);
  const channels = useApi<any>(['agent-options'], '/agents/options');
  const resolved = useApi<any>(['style-resolve', versionId, u.ctx_channel, u.ctx_agent], versionId && u.tab === 'inherit' ? `/styles/resolve${qs({ style_version_id: versionId, channel_id: u.ctx_channel, agent_id: u.ctx_agent })}` : null);

  const liveChecks = useMemo(() => {
    const out: { label: string; ok: boolean; detail: string }[] = [];
    const font = flat['text.font'];
    out.push({ label: 'Font hỗ trợ tiếng Việt', ok: (VIETNAMESE_FONTS as readonly string[]).includes(font), detail: String(font ?? '') });
    const safe = Number(flat['text.safe_zone_pct']);
    out.push({ label: 'Lề an toàn 5 đến 25%', ok: safe >= 5 && safe <= 25, detail: `${flat['text.safe_zone_pct']}%` });
    for (const [p, allowed] of Object.entries(RENDER_SUPPORT)) {
      const val = flat[p];
      if (val != null && !allowed.includes(String(val))) out.push({ label: `Công cụ dựng hỗ trợ ${p}`, ok: allowed.includes(String(flat[`fallbacks.${p}`] ?? '')), detail: flat[`fallbacks.${p}`] ? `Thay thế bằng ${flat[`fallbacks.${p}`]}` : 'Cần chọn phương án thay thế' });
    }
    return out;
  }, [flat]);

  if (style.isPending) return <LoadingState />;
  if (style.error) return <ErrorState error={style.error} onRetry={() => style.refetch()} />;
  const s = style.data;
  const group = GROUPS.find((g) => g.key === u.tab);
  const defaultsNote = (path: string) => (locked.includes(path) || locked.includes(path.split('.')[0]) ? 'Khoá ở phiên bản này' : null);

  return (
    <div>
      <PageHeader
        title={s.name}
        code="S12"
        description="Trình chỉnh phong cách: nhân vật, hình, chữ, âm thanh, xuất video và xem trước. Sửa bản nháp không đổi video cũ."
        crumbs={[{ label: 'Phong cách video', to: '/styles' }, { label: s.name }]}
        renderLink={crumb}
        extra={<div className="flex flex-wrap items-center gap-2">{v && <StatusBadge kind="version" status={v.status} />}{s.is_demo && <Badge tone="muted">Demo</Badge>}{s.brand_name && <Badge tone="neutral">{s.brand_name}</Badge>}<span className="text-[13px] text-muted">{s.agents.length} agent đang dùng</span></div>}
        actions={
          <>
            <Select aria-label="Phiên bản" className="h-10 w-auto" value={versionId} onChange={(e) => { if (dirty && !window.confirm('Bỏ thay đổi chưa lưu?')) return; setDirty(false); setU({ v: e.target.value }); }} options={s.versions.map((x: any) => ({ value: x.id, label: `v${x.version_label} · ${x.status === 'released' ? 'đã phát hành' : x.status === 'draft' ? 'bản nháp' : x.status}` }))} />
            <Button icon={<GitBranchPlus className="size-4" />} loading={busy === 'new'} disabledReason={deny('drafts.create')} onClick={newDraft}>Bản nháp mới</Button>
          </>
        }
      />
      {conflict && <div role="alert" className="mb-4 flex flex-wrap items-center gap-3 rounded-card border border-amber-200 bg-amber-50 px-4 py-3 text-[13px] text-warning"><AlertTriangle className="size-4" /> Bản nháp đã được người khác thay đổi. <Button size="sm" onClick={() => { setDirty(false); ver.refetch(); }}>Tải bản mới (bỏ thay đổi của tôi)</Button></div>}
      {!editable && v && <NotImplemented title={`v${v.version_label} chỉ đọc`} reason="Phiên bản đã phát hành không sửa trực tiếp; tạo bản nháp mới để thay đổi. Người có quyền sửa cấp nguồn phải tạo phiên bản mới." className="mb-4" />}
      <div className="grid gap-5 xl:grid-cols-[1fr_340px]">
        <Card className="min-w-0">
          <div className="px-4 pt-3">
            <Tabs value={u.tab} onChange={(t) => setU({ tab: t })} tabs={[...GROUPS.map((g) => ({ value: g.key, label: g.label })), { value: 'preview', label: 'Preview' }, { value: 'inherit', label: 'Kế thừa' }, { value: 'compare', label: 'So sánh' }]} />
          </div>
          <div className="p-4">
            {!v ? <LoadingState /> : group ? (
              <div className="divide-y divide-line">
                {group.fields.map((f) => {
                  const isLocked = locked.includes(f.path) || locked.includes(group.key);
                  const unsupported = RENDER_SUPPORT[f.path] && flat[f.path] != null && !RENDER_SUPPORT[f.path].includes(String(flat[f.path]));
                  return (
                    <div key={f.path} className="grid gap-2 py-3 md:grid-cols-[220px_1fr_auto] md:items-start">
                      <label htmlFor={`f-${f.path}`} className="pt-2 text-[13px] font-medium">
                        {f.label}
                        <span className="block font-mono text-[11px] font-normal text-muted">{f.path}</span>
                      </label>
                      <div className="flex min-w-0 flex-col gap-1">
                        <FieldInput f={f} value={flat[f.path]} disabled={!editable} onChange={(val) => setField(f.path, val)} />
                        {f.hint && <p className="text-[12px] text-muted">{f.hint}</p>}
                        {unsupported && (
                          <div className="flex flex-wrap items-center gap-2 rounded-input bg-amber-50 px-2 py-1.5 text-[12px] text-warning">
                            <AlertTriangle className="size-3.5" /> Công cụ dựng không hỗ trợ "{String(flat[f.path])}". Phương án thay thế:
                            <select aria-label="Phương án thay thế" disabled={!editable} value={flat[`fallbacks.${f.path}`] ?? ''} onChange={(e) => setField(`fallbacks.${f.path}`, e.target.value || null)} className="rounded border border-amber-300 bg-white px-1 py-0.5">
                              <option value="">Chọn…</option>
                              {RENDER_SUPPORT[f.path].map((x) => <option key={x} value={x}>{x}</option>)}
                            </select>
                          </div>
                        )}
                        {defaultsNote(f.path) && <p className="text-[12px] text-muted">{defaultsNote(f.path)}: cấp dưới (agent, nhiệm vụ) không ghi đè được</p>}
                      </div>
                      <button type="button" disabled={!editable} onClick={() => toggleLock(f.path)} aria-pressed={isLocked} className={cx('flex items-center gap-1 self-start rounded-input border px-2 py-1.5 text-[12px] disabled:opacity-50', isLocked ? 'border-primary bg-blue-50 text-primary' : 'border-line text-muted hover:bg-slate-50')}>
                        {isLocked ? <Lock className="size-3.5" /> : <Unlock className="size-3.5" />} {isLocked ? 'Đã khoá' : 'Khoá'}
                      </button>
                    </div>
                  );
                })}
              </div>
            ) : u.tab === 'preview' ? (
              <div className="grid gap-6 lg:grid-cols-[auto_1fr]">
                <QuickPreview v={flat} />
                <div className="flex flex-col gap-3">
                  <p className="text-[13px] text-muted">Đổi font, màu, vị trí chữ xem ngay ở khung bên trái, không cần render. Render bản thử là tác vụ có chi phí, gắn nhãn bản thử, không dùng để đăng.</p>
                  <Button className="self-start" loading={busy === 'preview' || ['queued', 'running'].includes(pjob.data?.status)} disabledReason={deny('production.run', dirty ? 'Lưu thay đổi trước khi render' : null)} onClick={preview}>Render bản thử (tốn phí)</Button>
                  {previewErr && <NotImplemented title="Chưa render được bản thử" reason={previewErr} />}
                  {pjob.data && (
                    <div className="rounded-input border border-line p-3 text-[13px]">
                      <p>Trạng thái: <b>{pjob.data.status === 'succeeded' ? 'Đã xong' : pjob.data.status === 'failed' ? 'Lỗi' : 'Đang chạy'}</b></p>
                      {pjob.data.result && <p className="text-muted">{pjob.data.result.label}{pjob.data.result.is_mock ? ' · mô phỏng (Demo)' : ''} · nhà cung cấp {pjob.data.result.provider}</p>}
                      {pjob.data.last_error && <p className="text-danger">{pjob.data.last_error.message}</p>}
                    </div>
                  )}
                </div>
              </div>
            ) : u.tab === 'inherit' ? (
              <div className="flex flex-col gap-3">
                <p className="text-[13px] text-muted">Thứ tự kế thừa: mặc định hệ thống → thương hiệu → kênh → phong cách → agent → nhiệm vụ. Chọn ngữ cảnh để xem giá trị cuối và nguồn từng trường (theo phiên bản đã lưu).</p>
                <div className="flex flex-wrap gap-2">
                  <Select aria-label="Kênh" className="w-auto" value={u.ctx_channel} placeholder="Không chọn kênh" onChange={(e) => setU({ ctx_channel: e.target.value })} options={(channels.data?.channels ?? []).map((c: any) => ({ value: c.id, label: `${c.brand_name} · ${c.name}` }))} />
                </div>
                {resolved.data ? (
                  <>
                    {resolved.data.violations?.length > 0 && <p className="rounded-input bg-amber-50 px-3 py-2 text-[13px] text-warning">{resolved.data.violations.length} trường của phong cách bị bỏ qua vì đã khoá ở cấp trên: {resolved.data.violations.map((x: any) => `${x.field} (khoá bởi ${x.locked_by})`).join(', ')}</p>}
                    <DataTable
                      rows={Object.entries(resolved.data.fields).map(([k, fv]: any) => ({ id: k, ...fv }))}
                      columns={[
                        { key: 'f', header: 'Trường', cell: (r: any) => <span className="font-mono text-[12px]">{r.id}</span> },
                        { key: 'v', header: 'Giá trị', cell: (r: any) => <span className="break-all">{Array.isArray(r.value) ? r.value.join(', ') : String(r.value)}</span> },
                        { key: 's', header: 'Nguồn', cell: (r: any) => <Badge tone={r.source === 'system' ? 'muted' : 'info'}>{r.source_label ?? r.source}</Badge> },
                        { key: 'l', header: 'Khoá bởi', cell: (r: any) => (r.locked_by ? <span className="flex items-center gap-1 text-[12px]"><Lock className="size-3" />{r.locked_by}</span> : '-') },
                      ]}
                    />
                  </>
                ) : resolved.error ? <ErrorState error={resolved.error} onRetry={() => resolved.refetch()} /> : <LoadingState />}
              </div>
            ) : (
              <div className="flex flex-col gap-3">
                <Select aria-label="So sánh với" className="w-auto" value={u.cmp} placeholder="Chọn phiên bản để so sánh" onChange={(e) => setU({ cmp: e.target.value })} options={s.versions.filter((x: any) => x.id !== versionId).map((x: any) => ({ value: x.id, label: `v${x.version_label}` }))} />
                {cmp.data && (
                  cmp.data.diff.length ? (
                    <DataTable rows={cmp.data.diff.map((d: any) => ({ id: d.field, ...d }))} columns={[
                      { key: 'f', header: 'Trường', cell: (r: any) => <span className="font-mono text-[12px]">{r.field}</span> },
                      { key: 'a', header: cmp.data.a.label, cell: (r: any) => JSON.stringify(r.a) },
                      { key: 'b', header: cmp.data.b.label, cell: (r: any) => JSON.stringify(r.b) },
                    ]} />
                  ) : <p className="text-[13px] text-muted">Hai phiên bản có cấu hình giống nhau.</p>
                )}
                {cmp.data && (cmp.data.locked.only_a.length > 0 || cmp.data.locked.only_b.length > 0) && <p className="text-[13px] text-muted">Khoá khác nhau: chỉ ở {cmp.data.a.label}: {cmp.data.locked.only_a.join(', ') || 'không'}; chỉ ở {cmp.data.b.label}: {cmp.data.locked.only_b.join(', ') || 'không'}</p>}
                <NotImplemented reason="So sánh bằng đoạn video mẫu cần render bản thử của từng phiên bản; hiện so sánh theo cấu hình khác biệt." />
              </div>
            )}
          </div>
        </Card>
        <div className="flex flex-col gap-4">
          <Card>
            <CardHeader title="Kiểm tra trước khi phát hành" subtitle="Cập nhật theo thay đổi đang soạn" />
            <ul className="space-y-2 px-5 pb-4 text-[13px]">
              {liveChecks.map((c) => (
                <li key={c.label} className="flex items-start gap-2">{c.ok ? <CheckCircle2 className="mt-0.5 size-4 text-success" /> : <XCircle className="mt-0.5 size-4 text-danger" />}<span><b className="font-medium">{c.label}</b><br /><span className="text-muted">{c.detail}</span></span></li>
              ))}
              {(v?.checks ?? []).filter((c: any) => c.key.startsWith('asset_')).map((c: any) => (
                <li key={c.key} className="flex items-start gap-2">{c.status === 'pass' ? <CheckCircle2 className="mt-0.5 size-4 text-success" /> : c.status === 'warn' ? <AlertTriangle className="mt-0.5 size-4 text-warning" /> : <XCircle className="mt-0.5 size-4 text-danger" />}<span><b className="font-medium">{c.label}</b><br /><span className="text-muted">{c.detail}</span></span></li>
              ))}
            </ul>
          </Card>
          {editable && (
            <Card className="p-4">
              <Field label="Ghi chú thay đổi" htmlFor="st-note"><Input id="st-note" value={note} onChange={(e) => { setNote(e.target.value); setDirty(true); }} placeholder="Ví dụ: tăng cỡ chữ phụ đề" /></Field>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button variant="primary" icon={<Save className="size-4" />} loading={busy === 'save'} disabledReason={deny('drafts.create', dirty ? null : 'Chưa có thay đổi')} onClick={save}>Lưu bản nháp</Button>
                <Button icon={<Rocket className="size-4" />} loading={busy === 'release'} disabledReason={deny('versions.release', dirty ? 'Lưu thay đổi trước' : null)} onClick={() => setConfirmRelease(true)}>Phát hành</Button>
              </div>
            </Card>
          )}
          <Card>
            <CardHeader title="Phiên bản" icon={<GitCompare className="size-4" />} />
            <ul className="space-y-1 px-5 pb-4 text-[13px]">
              {s.versions.map((x: any) => (
                <li key={x.id} className="flex items-center justify-between gap-2"><span className={x.id === versionId ? 'font-semibold text-primary' : ''}>v{x.version_label}</span><StatusBadge kind="version" status={x.status} /><span className="text-[12px] text-muted">{formatDateTime(x.released_at ?? x.created_at)}</span></li>
              ))}
            </ul>
          </Card>
        </div>
      </div>
      {editable && (
        <MobileActionBar>
          <Button variant="primary" className="flex-1" loading={busy === 'save'} disabledReason={dirty ? null : 'Chưa có thay đổi'} onClick={save}>Lưu</Button>
          <Button className="flex-1" onClick={() => setConfirmRelease(true)} disabledReason={dirty ? 'Lưu trước' : null}>Phát hành</Button>
        </MobileActionBar>
      )}
      <ConfirmDialog open={confirmRelease} onClose={() => setConfirmRelease(false)} loading={busy === 'release'} title={`Phát hành v${v?.version_label}?`} description="Hệ thống kiểm tra font tiếng Việt, vùng an toàn phụ đề, nhân vật và giọng trong kho, khả năng của công cụ dựng. Agent đang dùng bản cũ không tự đổi." confirmLabel="Phát hành" onConfirm={release} />
    </div>
  );
}
