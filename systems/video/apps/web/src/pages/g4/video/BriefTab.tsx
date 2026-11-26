import { Button, Card, CardHeader, Field, Input, KeyValue, Textarea, useToast } from '@tva/ui';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { api, ApiError, errorText } from '../../../lib/api';
import { useKeepGlobal, useUnsavedChanges } from '../../../lib/filters';
import { useDenyReason } from '../../../lib/session';

/** Tab Brief: mục tiêu, khán giả, thông điệp; lưu có kiểm tra expected_revision (409 khi bản server đã đổi). */
export function BriefTab({ d, onSaved }: { d: any; onSaved: () => void }) {
  const toast = useToast();
  const deny = useDenyReason();
  const keep = useKeepGlobal();
  const v = d.video;
  const initial = useMemo(
    () => ({ title: v.title ?? '', goal: v.goal ?? '', topic: v.brief?.topic ?? '', audience: v.brief?.audience ?? '', key_message: v.brief?.key_message ?? '', cta: v.brief?.cta ?? '', notes: v.brief?.notes ?? '' }),
    [v.title, v.goal, v.brief],
  );
  const [f, setF] = useState(initial);
  const [err, setErr] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState<any>(null);
  useEffect(() => setF(initial), [initial]);
  const dirty = JSON.stringify(f) !== JSON.stringify(initial);
  useUnsavedChanges(dirty);
  const fe = err?.field_errors ?? {};
  const save = async () => {
    if (busy) return;
    setBusy(true);
    setErr(null);
    setConflict(null);
    try {
      const { title, goal, ...brief } = f;
      const clean = Object.fromEntries(Object.entries(brief).map(([k, x]) => [k, x.trim() || undefined]));
      await api.patch(`/videos/${v.id}`, { title, goal: goal || null, brief: { ...(v.brief ?? {}), ...clean }, expected_revision: v.revision });
      toast({ tone: 'success', title: 'Đã lưu brief', body: 'Thay đổi áp dụng cho lần chạy sau, không sửa phiên bản đã có.' });
      onSaved();
    } catch (e) {
      const ae = e as ApiError;
      setErr(ae);
      if (ae.status === 409) setConflict(ae.details?.current ?? null);
      else if (!ae.field_errors) toast({ tone: 'error', title: 'Chưa lưu được', body: errorText(e) });
    } finally {
      setBusy(false);
    }
  };
  const set = (p: Partial<typeof f>) => setF((s) => ({ ...s, ...p }));
  return (
    <div className="grid gap-4 xl:grid-cols-[1fr_320px]">
      <Card>
        <CardHeader title="Brief sản xuất" subtitle="Nội dung nền cho kịch bản và cảnh. Lưu brief không sửa hồi tố phiên bản đã dựng." />
        <div className="grid gap-4 px-5 pb-5 md:grid-cols-2">
          {conflict && (
            <div role="alert" className="rounded-input border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] text-warning md:col-span-2">
              Video đã được người khác cập nhật (revision {conflict.revision}). Nội dung bạn đang nhập vẫn được giữ.{' '}
              <button type="button" className="font-medium underline" onClick={() => { onSaved(); setConflict(null); }}>Tải bản mới nhất</button>
            </div>
          )}
          <Field label="Tiêu đề" htmlFor="b-title" required error={fe.title} className="md:col-span-2">
            <Input id="b-title" value={f.title} onChange={(e) => set({ title: e.target.value })} invalid={!!fe.title} />
          </Field>
          <Field label="Mục tiêu" htmlFor="b-goal" error={fe.goal} className="md:col-span-2">
            <Textarea id="b-goal" value={f.goal} onChange={(e) => set({ goal: e.target.value })} />
          </Field>
          <Field label="Chủ đề" htmlFor="b-topic" error={fe['brief.topic']}><Input id="b-topic" value={f.topic} onChange={(e) => set({ topic: e.target.value })} /></Field>
          <Field label="Khán giả" htmlFor="b-aud" error={fe['brief.audience']}><Input id="b-aud" value={f.audience} onChange={(e) => set({ audience: e.target.value })} /></Field>
          <Field label="Thông điệp chính" htmlFor="b-msg" error={fe['brief.key_message']} className="md:col-span-2"><Textarea id="b-msg" value={f.key_message} onChange={(e) => set({ key_message: e.target.value })} className="min-h-[64px]" /></Field>
          <Field label="Lời kêu gọi (CTA)" htmlFor="b-cta" error={fe['brief.cta']}><Input id="b-cta" value={f.cta} onChange={(e) => set({ cta: e.target.value })} /></Field>
          <Field label="Ghi chú" htmlFor="b-notes" error={fe['brief.notes']}><Input id="b-notes" value={f.notes} onChange={(e) => set({ notes: e.target.value })} /></Field>
          <div className="flex justify-end gap-2 md:col-span-2">
            <Button disabled={!dirty || busy} onClick={() => setF(initial)}>Hoàn tác</Button>
            <Button variant="primary" loading={busy} onClick={save} disabledReason={deny('production.run', dirty ? null : 'Chưa có thay đổi')}>Lưu brief</Button>
          </div>
        </div>
      </Card>
      <Card>
        <CardHeader title="Nguồn gốc và cấu hình" />
        <div className="px-5 pb-5">
          <KeyValue
            items={[
              { label: 'Kênh', value: d.channel ? <Link className="text-primary hover:underline" to={keep(`/channels/${d.channel.id}`)}>{d.channel.name}</Link> : 'Chưa gán' },
              { label: 'Thương hiệu', value: d.channel?.brand_name ?? '-' },
              { label: 'Agent', value: d.agent ? <Link className="text-primary hover:underline" to={keep(`/agents/${d.agent.id}`)}>{d.agent.name}</Link> : 'Chưa gán' },
              { label: 'Cơ hội nguồn', value: d.opportunity ? <Link className="text-primary hover:underline" to={keep(`/opportunities/${d.opportunity.id}`)}>{d.opportunity.title}</Link> : 'Tạo thủ công' },
              { label: 'Nhiệm vụ', value: d.task ? `${d.task.title}` : '-' },
              { label: 'Phong cách', value: d.style ? <Link className="text-primary hover:underline" to={keep(`/styles/${d.style.style_id}`)}>{d.style.name} v{d.style.version_label}</Link> : 'Theo agent' },
              { label: 'Skill (lần chạy gần nhất)', value: d.skills?.length ? d.skills.map((s: any) => `${s.name} v${s.version_number}`).join(', ') : '-' },
              { label: 'Người tạo', value: d.video.created_by_name ?? '-' },
            ]}
          />
        </div>
      </Card>
    </div>
  );
}
