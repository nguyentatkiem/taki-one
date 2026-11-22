import { Button, Field, Input, Select, Textarea } from '@tva/ui';
import { useEffect, useState } from 'react';
import { useApi } from '../../lib/api';
import { fieldError } from './components';

export type BrandFormValue = {
  name: string;
  audience: string;
  positioning: string;
  products: string;
  voice: string;
  topics: string;
  cta: string;
  content_rules: string;
  manager_user_id: string;
  logo_url: string;
};

export const emptyBrand: BrandFormValue = { name: '', audience: '', positioning: '', products: '', voice: '', topics: '', cta: '', content_rules: '', manager_user_id: '', logo_url: '' };

export function brandToForm(b: any): BrandFormValue {
  return {
    name: b?.name ?? '',
    audience: b?.audience ?? '',
    positioning: b?.positioning ?? '',
    products: b?.products ?? '',
    voice: b?.voice ?? '',
    topics: (b?.topics ?? []).join(', '),
    cta: b?.cta ?? '',
    content_rules: b?.content_rules ?? '',
    manager_user_id: b?.manager_user_id ?? '',
    logo_url: b?.logo_url ?? '',
  };
}

export function formToBody(f: BrandFormValue) {
  const t = (s: string) => (s.trim() ? s.trim() : null);
  return {
    name: f.name.trim(),
    audience: t(f.audience),
    positioning: t(f.positioning),
    products: t(f.products),
    voice: t(f.voice),
    topics: f.topics.split(',').map((x) => x.trim()).filter(Boolean),
    cta: t(f.cta),
    content_rules: t(f.content_rules),
    manager_user_id: f.manager_user_id || null,
    logo_url: t(f.logo_url),
  };
}

const VOICES = ['Chuyên nghiệp, gần gũi, thực chiến', 'Thẳng thắn, thực chiến, không hứa thu nhập', 'Gần gũi, chứng minh bằng thử thực tế', 'Truyền cảm hứng, kể chuyện', 'Trang trọng, chuyên gia'];

/** Form thương hiệu dùng cho drawer tạo nhanh (S02) và trang chi tiết. Lỗi hiển thị tại trường. */
export function BrandFields({ value, onChange, error, compact, disabled }: { value: BrandFormValue; onChange: (v: BrandFormValue) => void; error: unknown; compact?: boolean; disabled?: boolean }) {
  const managers = useApi<any[]>(['brands-meta', 'managers'], '/brands-meta/managers');
  const set = (k: keyof BrandFormValue) => (e: { target: { value: string } }) => onChange({ ...value, [k]: e.target.value });
  const [customVoice, setCustomVoice] = useState(false);
  useEffect(() => {
    if (value.voice && !VOICES.includes(value.voice)) setCustomVoice(true);
  }, [value.voice]);
  return (
    <fieldset disabled={disabled} className="grid gap-4 md:grid-cols-2">
      <Field label="Tên thương hiệu" required htmlFor="b-name" error={fieldError(error, 'name')} className="md:col-span-2" hint="2 đến 100 ký tự">
        <Input id="b-name" value={value.name} onChange={set('name')} maxLength={100} invalid={!!fieldError(error, 'name')} />
      </Field>
      <Field label="Đối tượng mục tiêu" htmlFor="b-aud" error={fieldError(error, 'audience')} hint={`${value.audience.length}/500 · bắt buộc khi kích hoạt`} className="md:col-span-2">
        <Textarea id="b-aud" value={value.audience} onChange={set('audience')} maxLength={500} invalid={!!fieldError(error, 'audience')} />
      </Field>
      <Field label="Giọng văn" htmlFor="b-voice" error={fieldError(error, 'voice')} hint="Bắt buộc khi kích hoạt" className={compact ? 'md:col-span-2' : ''}>
        {customVoice ? (
          <div className="flex gap-2">
            <Input id="b-voice" value={value.voice} onChange={set('voice')} maxLength={300} invalid={!!fieldError(error, 'voice')} />
            <Button size="sm" onClick={() => { setCustomVoice(false); onChange({ ...value, voice: '' }); }}>Chọn sẵn</Button>
          </div>
        ) : (
          <Select id="b-voice" value={value.voice} placeholder="Chọn giọng văn" invalid={!!fieldError(error, 'voice')} options={[...VOICES.map((v) => ({ value: v, label: v })), { value: '__custom', label: 'Tự nhập…' }]} onChange={(e) => (e.target.value === '__custom' ? (setCustomVoice(true), onChange({ ...value, voice: '' })) : onChange({ ...value, voice: e.target.value }))} />
        )}
      </Field>
      <Field label="Người quản lý" htmlFor="b-mgr" error={fieldError(error, 'manager_user_id')} className={compact ? 'md:col-span-2' : ''}>
        <Select id="b-mgr" value={value.manager_user_id} placeholder="Chưa chọn" options={(managers.data ?? []).map((m) => ({ value: m.id, label: m.name }))} onChange={set('manager_user_id')} />
      </Field>
      <Field label="Định vị" htmlFor="b-pos" error={fieldError(error, 'positioning')} className="md:col-span-2">
        <Textarea id="b-pos" value={value.positioning} onChange={set('positioning')} maxLength={1000} className="min-h-[64px]" />
      </Field>
      {!compact && (
        <>
          <Field label="Sản phẩm" htmlFor="b-prod" error={fieldError(error, 'products')} className="md:col-span-2">
            <Textarea id="b-prod" value={value.products} onChange={set('products')} maxLength={1000} className="min-h-[64px]" />
          </Field>
          <Field label="Chủ đề" htmlFor="b-topics" hint="Cách nhau bằng dấu phẩy" error={fieldError(error, 'topics')}>
            <Input id="b-topics" value={value.topics} onChange={set('topics')} />
          </Field>
          <Field label="Lời kêu gọi (CTA)" htmlFor="b-cta" error={fieldError(error, 'cta')}>
            <Input id="b-cta" value={value.cta} onChange={set('cta')} maxLength={300} />
          </Field>
          <Field label="Quy tắc nội dung" htmlFor="b-rules" hint="Điều cấm, cách viết, số liệu không được dùng…" error={fieldError(error, 'content_rules')} className="md:col-span-2">
            <Textarea id="b-rules" value={value.content_rules} onChange={set('content_rules')} maxLength={4000} />
          </Field>
          <Field label="Logo (URL ảnh)" htmlFor="b-logo" error={fieldError(error, 'logo_url')} className="md:col-span-2">
            <Input id="b-logo" value={value.logo_url} onChange={set('logo_url')} placeholder="https://…" />
          </Field>
        </>
      )}
    </fieldset>
  );
}
