import { Badge, Button, Card, CardHeader, cx, EmptyState, Field, Input, Modal, StatusBadge, Textarea, useToast } from '@tva/ui';
import { RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { api, ApiError, errorText } from '../../../lib/api';
import { useDenyReason } from '../../../lib/session';
import { mmss, Thumb } from '../components';

const SCENE_STATUS: Record<string, { label: string; tone: 'success' | 'info' | 'warning' | 'danger' | 'muted' }> = {
  ready: { label: 'Hoàn thành', tone: 'success' },
  generating: { label: 'Đang tạo', tone: 'info' },
  pending: { label: 'Chờ tạo', tone: 'muted' },
  failed: { label: 'Lỗi', tone: 'danger' },
};

/** Tab Cảnh: thứ tự, thời lượng, lời thoại, prompt, asset, output và mọi revision; tạo lại một cảnh. */
export function ScenesTab({ d, onChanged, running }: { d: any; onChanged: () => void; running: boolean }) {
  const toast = useToast();
  const deny = useDenyReason();
  const scenes: any[] = (d.scenes ?? []).filter((s: any) => s.in_script);
  const [sel, setSel] = useState<string | null>(scenes[0]?.id ?? null);
  const [regen, setRegen] = useState<any>(null);
  const [form, setForm] = useState({ dialogue: '', prompt: '', duration_s: '' });
  const [err, setErr] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const scene = scenes.find((s) => s.id === sel) ?? scenes[0];
  const total = scenes.reduce((s, x) => s + (x.current?.duration_ms ?? 0), 0);
  const openRegen = (s: any) => {
    setRegen(s);
    setErr(null);
    setForm({ dialogue: s.current?.dialogue ?? '', prompt: s.current?.prompt ?? '', duration_s: '' });
  };
  const submit = async () => {
    if (busy || !regen) return;
    setBusy(true);
    setErr(null);
    try {
      const body: Record<string, unknown> = {};
      if (form.dialogue.trim() && form.dialogue.trim() !== regen.current?.dialogue) body.dialogue = form.dialogue.trim();
      if (form.prompt.trim() !== (regen.current?.prompt ?? '')) body.prompt = form.prompt.trim();
      if (form.duration_s) body.duration_s = Number(form.duration_s);
      const r = await api.post(`/videos/${d.video.id}/scenes/${regen.id}/regenerate`, body);
      toast({ tone: 'success', title: `Đang tạo lại cảnh ${r.scene_order}`, body: `Tái sử dụng ${r.reused_steps.length} bước không đổi; chỉ chạy lại cảnh này, dựng và kiểm tra.` });
      setRegen(null);
      onChanged();
    } catch (e) {
      setErr(e as ApiError);
      if (!(e as ApiError).field_errors) toast({ tone: 'error', title: 'Không tạo lại được cảnh', body: errorText(e) });
    } finally {
      setBusy(false);
    }
  };
  if (!scenes.length) return <Card><EmptyState title="Chưa có cảnh" description="Cảnh được tạo khi agent viết kịch bản hoặc khi bạn lưu kịch bản viết tay." /></Card>;
  const regenReason = running ? 'Video đang có lần chạy, chờ xong rồi tạo lại cảnh' : !d.runs?.length ? 'Chưa có lần chạy sản xuất để tái sử dụng' : null;
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader title={`Danh sách cảnh (${scenes.length} cảnh)`} subtitle="Tạo lại một cảnh sinh revision mới rồi dựng phiên bản video mới; các cảnh không đổi được tái sử dụng." />
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-sm">
            <thead>
              <tr className="border-y border-line bg-slate-50/70 text-left text-[12px] text-muted">
                <th className="w-10 px-3 py-2">#</th><th className="w-24 px-3 py-2">Cảnh</th><th className="px-3 py-2">Prompt tạo cảnh</th><th className="px-3 py-2">Lời thoại</th><th className="w-20 px-3 py-2">Thời lượng</th><th className="w-28 px-3 py-2">Trạng thái</th>
              </tr>
            </thead>
            <tbody>
              {scenes.map((s) => {
                const c = s.current ?? {};
                const st = SCENE_STATUS[c.status] ?? SCENE_STATUS.pending;
                return (
                  <tr key={s.id} onClick={() => setSel(s.id)} className={cx('cursor-pointer border-b border-line align-top last:border-0 hover:bg-blue-50/40', scene?.id === s.id && 'bg-blue-50/70 outline outline-1 -outline-offset-1 outline-primary/40')}>
                    <td className="px-3 py-2.5 font-semibold">{s.order}</td>
                    <td className="px-3 py-2.5"><Thumb url={c.image_url} title={`Cảnh ${s.order}`} className="w-20" /></td>
                    <td className="px-3 py-2.5 text-[13px] text-ink">{c.prompt || <span className="text-muted">Chưa có prompt</span>}</td>
                    <td className="px-3 py-2.5 text-[13px]">“{c.dialogue}”</td>
                    <td className="px-3 py-2.5 font-mono text-[13px]">{mmss(c.duration_ms)}</td>
                    <td className="px-3 py-2.5"><Badge tone={st.tone} dot>{st.label}</Badge>{s.revisions.length > 1 && <p className="mt-1 text-[11px] text-muted">{s.revisions.length} revision</p>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {scene && (
          <div className="flex flex-wrap items-center gap-2 border-t border-line px-5 py-3">
            <span className="text-sm font-semibold">Cảnh {scene.order}</span>
            <Badge tone="neutral">Thời lượng {mmss(scene.current?.duration_ms)}</Badge>
            <Badge tone="neutral">Tỷ lệ 9:16</Badge>
            {scene.current?.placeholder && <Badge tone="warning">{scene.current.note ?? 'Ảnh thay thế'}</Badge>}
            {scene.current?.audio?.placeholder && <Badge tone="warning">Giọng mô phỏng, không có file</Badge>}
            <Button size="sm" variant="primary" className="ml-auto" icon={<RefreshCw className="size-4" />} disabledReason={deny('production.run', regenReason)} onClick={() => openRegen(scene)}>Tạo lại cảnh</Button>
          </div>
        )}
      </Card>

      {total > 0 && (
        <Card className="p-4">
          <p className="mb-2 text-sm font-semibold">Timeline video ({mmss(total)})</p>
          <div className="flex h-14 w-full overflow-hidden rounded-input border border-line">
            {scenes.map((s, i) => (
              <button
                type="button"
                key={s.id}
                onClick={() => setSel(s.id)}
                style={{ width: `${((s.current?.duration_ms ?? 0) / total) * 100}%` }}
                className={cx('min-w-[48px] truncate border-r border-white px-2 text-left text-[12px] last:border-0', i % 2 ? 'bg-violet-100' : 'bg-blue-100', scene?.id === s.id && 'ring-2 ring-primary ring-inset')}
                title={s.current?.dialogue}
              >
                <span className="block font-semibold">Cảnh {s.order}</span>
                <span className="text-muted">{mmss(s.current?.duration_ms)}</span>
              </button>
            ))}
          </div>
        </Card>
      )}

      {scene && (
        <Card>
          <CardHeader title={`Lịch sử revision cảnh ${scene.order}`} />
          <ol className="space-y-3 px-5 pb-5">
            {scene.revisions.map((r: any) => (
              <li key={r.id} className="flex gap-3 rounded-input border border-line p-3 text-[13px]">
                <Thumb url={r.image_url} title={`r${r.revision_number}`} ratio="tall" className="w-14 shrink-0" />
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="flex flex-wrap items-center gap-2"><b>Revision {r.revision_number}</b>{r.id === scene.current?.id && <Badge tone="info">Hiện hành</Badge>}<Badge tone={(SCENE_STATUS[r.status] ?? SCENE_STATUS.pending).tone}>{(SCENE_STATUS[r.status] ?? SCENE_STATUS.pending).label}</Badge></p>
                  <p>“{r.dialogue}”</p>
                  {r.prompt && <p className="text-muted">Prompt: {r.prompt}</p>}
                  {r.audio_url ? <audio controls preload="none" src={r.audio_url} className="h-8 w-full max-w-xs" /> : r.audio ? <p className="text-muted">Audio: {r.audio.placeholder ? 'mô phỏng, không có file' : 'có'} · {mmss(r.audio.duration_ms)}</p> : null}
                  {r.error?.message && <p className="text-danger">{r.error.message}</p>}
                </div>
              </li>
            ))}
          </ol>
        </Card>
      )}

      <Modal
        open={!!regen}
        onClose={() => !busy && setRegen(null)}
        title={regen ? `Tạo lại cảnh ${regen.order}` : ''}
        footer={<><Button onClick={() => setRegen(null)} disabled={busy}>Huỷ</Button><Button variant="primary" loading={busy} onClick={submit}>Tạo lại cảnh</Button></>}
      >
        <div className="space-y-3">
          <p className="text-[13px] text-muted">Hệ thống tạo revision cảnh mới, chạy lại cảnh này cùng giọng đọc của nó, dựng phiên bản video mới và kiểm tra. Các cảnh khác dùng lại kết quả cũ, không tốn lại chi phí. Phiên bản mới không kế thừa phê duyệt.</p>
          <Field label="Lời thoại" htmlFor="rg-d" error={err?.field_errors?.dialogue} hint="Đổi lời thoại sẽ tạo revision kịch bản mới để phụ đề đồng bộ">
            <Textarea id="rg-d" value={form.dialogue} onChange={(e) => setForm((s) => ({ ...s, dialogue: e.target.value }))} />
          </Field>
          <Field label="Prompt tạo cảnh" htmlFor="rg-p" error={err?.field_errors?.prompt}>
            <Textarea id="rg-p" value={form.prompt} onChange={(e) => setForm((s) => ({ ...s, prompt: e.target.value }))} className="min-h-[64px]" />
          </Field>
          <Field label="Thời lượng (giây)" htmlFor="rg-t" hint="Bỏ trống: giữ hoặc tự tính theo lời thoại" error={err?.field_errors?.duration_s}>
            <Input id="rg-t" type="number" min={1} max={120} value={form.duration_s} onChange={(e) => setForm((s) => ({ ...s, duration_s: e.target.value }))} />
          </Field>
        </div>
      </Modal>
    </div>
  );
}

export { StatusBadge };
