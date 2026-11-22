import { Badge, Button, Card, CardHeader, EmptyState, Field, formatRelative, Input, Select, Textarea, useToast } from '@tva/ui';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { api, ApiError, errorText } from '../../../lib/api';
import { useUnsavedChanges } from '../../../lib/filters';
import { useDenyReason } from '../../../lib/session';

type SceneDraft = { dialogue: string; visual_prompt: string; duration_s: string };

/** Tab Kịch bản: sửa lời thoại tạo script revision mới; cảnh đổi lời cần cập nhật phụ đề ở lần dựng sau. */
export function ScriptTab({ d, onSaved, running }: { d: any; onSaved: () => void; running: boolean }) {
  const toast = useToast();
  const deny = useDenyReason();
  const revs: any[] = d.script.revisions;
  const [viewId, setViewId] = useState<string>(d.script.current_id ?? revs[0]?.id ?? '');
  const view = revs.find((r) => r.id === viewId) ?? revs[0];
  const isCurrent = !view || view.id === d.script.current_id;
  const initial = useMemo(() => {
    const c = view?.content ?? {};
    return {
      hook: c.hook ?? '',
      cta: c.cta ?? '',
      caption: c.caption ?? '',
      scenes: (c.scenes ?? []).map((s: any) => ({ dialogue: s.dialogue ?? '', visual_prompt: s.visual_prompt ?? '', duration_s: s.duration_s ? String(s.duration_s) : '' })) as SceneDraft[],
    };
  }, [view]);
  const [f, setF] = useState(initial);
  const [err, setErr] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setF(initial), [initial]);
  const dirty = JSON.stringify(f) !== JSON.stringify(initial);
  useUnsavedChanges(dirty && isCurrent);
  const fe = err?.field_errors ?? {};
  const setScene = (i: number, p: Partial<SceneDraft>) => setF((s) => ({ ...s, scenes: s.scenes.map((x, j) => (j === i ? { ...x, ...p } : x)) }));
  const move = (i: number, dir: -1 | 1) => setF((s) => {
    const a = [...s.scenes];
    const j = i + dir;
    if (j < 0 || j >= a.length) return s;
    [a[i], a[j]] = [a[j], a[i]];
    return { ...s, scenes: a };
  });
  const save = async () => {
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await api.put(`/videos/${d.video.id}/script`, {
        hook: f.hook || undefined,
        cta: f.cta || undefined,
        caption: f.caption || undefined,
        scenes: f.scenes.map((s) => ({ dialogue: s.dialogue, visual_prompt: s.visual_prompt, duration_s: s.duration_s ? Number(s.duration_s) : null })),
      });
      toast({
        tone: 'success',
        title: `Đã lưu kịch bản revision ${r.revision_number}`,
        body: r.changed_scenes.length ? `Cảnh đổi: ${r.changed_scenes.join(', ')}. ${r.note}` : 'Không có cảnh nào đổi lời thoại.',
      });
      onSaved();
    } catch (e) {
      setErr(e as ApiError);
      if (!(e as ApiError).field_errors) toast({ tone: 'error', title: 'Chưa lưu được kịch bản', body: errorText(e) });
    } finally {
      setBusy(false);
    }
  };
  if (!revs.length && !f.scenes.length) {
    return (
      <Card>
        <EmptyState
          title="Chưa có kịch bản"
          description="Chạy sản xuất để agent viết kịch bản, hoặc tự viết kịch bản ở đây (agent sẽ dùng kịch bản viết tay, không gọi AI)."
          action={<Button variant="primary" icon={<Plus className="size-4" />} disabledReason={deny('production.run', running ? 'Đang có lần chạy' : null)} onClick={() => setF((s) => ({ ...s, scenes: [{ dialogue: '', visual_prompt: '', duration_s: '' }] }))}>Viết kịch bản</Button>}
        />
      </Card>
    );
  }
  const lockReason = running ? 'Video đang có lần chạy; chờ xong để sửa kịch bản' : !isCurrent ? 'Đang xem revision cũ (chỉ đọc)' : null;
  return (
    <Card>
      <CardHeader
        title="Kịch bản"
        subtitle={view ? `Revision ${view.revision_number} · ${view.content?.source === 'manual' ? 'người viết' : view.content?.source === 'mock' ? 'mẫu mô phỏng (Demo)' : 'AI viết'} · ${formatRelative(view.created_at)}${view.created_by_name ? ` · ${view.created_by_name}` : ''}` : 'Bản nháp mới'}
        actions={
          <div className="flex items-center gap-2">
            {view?.content?.subtitle_sync_required && <Badge tone="warning">Cần cập nhật phụ đề ở lần dựng sau</Badge>}
            {revs.length > 1 && (
              <Select aria-label="Chọn revision" className="h-9 w-40" value={viewId} onChange={(e) => setViewId(e.target.value)} options={revs.map((r) => ({ value: r.id, label: `Revision ${r.revision_number}${r.id === d.script.current_id ? ' (hiện hành)' : ''}` }))} />
            )}
          </div>
        }
      />
      <div className="space-y-4 px-5 pb-5">
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Câu mở đầu (hook)" htmlFor="s-hook"><Input id="s-hook" value={f.hook} disabled={!!lockReason} onChange={(e) => setF((s) => ({ ...s, hook: e.target.value }))} /></Field>
          <Field label="Lời kêu gọi" htmlFor="s-cta"><Input id="s-cta" value={f.cta} disabled={!!lockReason} onChange={(e) => setF((s) => ({ ...s, cta: e.target.value }))} /></Field>
          <Field label="Caption đăng kèm" htmlFor="s-cap" className="md:col-span-2"><Textarea id="s-cap" value={f.caption} disabled={!!lockReason} onChange={(e) => setF((s) => ({ ...s, caption: e.target.value }))} className="min-h-[64px]" /></Field>
        </div>
        {fe.scenes && <p className="text-[13px] text-danger">{fe.scenes}</p>}
        <ol className="space-y-3">
          {f.scenes.map((s, i) => (
            <li key={i} className="rounded-card border border-line p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-sm font-semibold">Cảnh {i + 1}</span>
                {!lockReason && (
                  <div className="flex gap-1">
                    <Button size="sm" variant="ghost" aria-label="Lên" onClick={() => move(i, -1)} disabled={i === 0} icon={<ArrowUp className="size-3.5" />} />
                    <Button size="sm" variant="ghost" aria-label="Xuống" onClick={() => move(i, 1)} disabled={i === f.scenes.length - 1} icon={<ArrowDown className="size-3.5" />} />
                    <Button size="sm" variant="ghost" aria-label="Xoá cảnh" onClick={() => setF((x) => ({ ...x, scenes: x.scenes.filter((_, j) => j !== i) }))} disabled={f.scenes.length <= 1} icon={<Trash2 className="size-3.5" />} />
                  </div>
                )}
              </div>
              <div className="grid gap-3 md:grid-cols-[1fr_1fr_110px]">
                <Field label="Lời thoại (giọng đọc và phụ đề)" htmlFor={`d-${i}`} required error={fe[`scenes.${i}.dialogue`]}>
                  <Textarea id={`d-${i}`} value={s.dialogue} disabled={!!lockReason} onChange={(e) => setScene(i, { dialogue: e.target.value })} className="min-h-[72px]" invalid={!!fe[`scenes.${i}.dialogue`]} />
                </Field>
                <Field label="Mô tả hình (prompt)" htmlFor={`p-${i}`} error={fe[`scenes.${i}.visual_prompt`]}>
                  <Textarea id={`p-${i}`} value={s.visual_prompt} disabled={!!lockReason} onChange={(e) => setScene(i, { visual_prompt: e.target.value })} className="min-h-[72px]" />
                </Field>
                <Field label="Giây" htmlFor={`t-${i}`} hint="Bỏ trống: tự tính" error={fe[`scenes.${i}.duration_s`]}>
                  <Input id={`t-${i}`} type="number" min={1} max={120} value={s.duration_s} disabled={!!lockReason} onChange={(e) => setScene(i, { duration_s: e.target.value })} />
                </Field>
              </div>
            </li>
          ))}
        </ol>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button size="sm" icon={<Plus className="size-4" />} disabled={!!lockReason || f.scenes.length >= 12} onClick={() => setF((s) => ({ ...s, scenes: [...s.scenes, { dialogue: '', visual_prompt: '', duration_s: '' }] }))}>Thêm cảnh</Button>
          <div className="flex gap-2">
            <Button disabled={!dirty || busy} onClick={() => setF(initial)}>Hoàn tác</Button>
            <Button variant="primary" loading={busy} onClick={save} disabledReason={deny('production.run', lockReason ?? (dirty ? null : 'Chưa có thay đổi'))}>Lưu revision mới</Button>
          </div>
        </div>
        <p className="text-[12px] text-muted">Lưu tạo revision kịch bản mới do người viết; lần chạy sau dùng đúng kịch bản này. Phiên bản video đã có (và phê duyệt của nó) không đổi.</p>
      </div>
    </Card>
  );
}
