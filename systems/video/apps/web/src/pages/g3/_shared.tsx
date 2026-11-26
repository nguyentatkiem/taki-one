import { AGENT_MODE_LABELS, AGENT_TYPE_LABELS, CAPABILITY_LABELS, SKILL_TYPE_LABELS } from '@tva/contracts';
import { Badge, Button, cx, Textarea } from '@tva/ui';
import { Check } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useKeepGlobal } from '../../lib/filters';

export { AGENT_MODE_LABELS, AGENT_TYPE_LABELS, CAPABILITY_LABELS, SKILL_TYPE_LABELS };

export const SKILL_TYPE_TONE: Record<string, string> = {
  analysis: 'bg-blue-50 text-blue-700 border-blue-200',
  script: 'bg-violet-50 text-violet-700 border-violet-200',
  prompt: 'bg-pink-50 text-pink-700 border-pink-200',
  media: 'bg-cyan-50 text-cyan-700 border-cyan-200',
  edit: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  qa: 'bg-amber-50 text-amber-700 border-amber-200',
  measure: 'bg-slate-100 text-slate-700 border-slate-200',
};

export function SkillTypeBadge({ type }: { type: string }) {
  return <span className={cx('inline-flex rounded-md border px-2 py-0.5 text-[12px] font-medium', SKILL_TYPE_TONE[type] ?? SKILL_TYPE_TONE.measure)}>{SKILL_TYPE_LABELS[type] ?? type}</span>;
}

export function agentTypeLabel(t: string, types?: { key: string; name: string }[]) {
  return AGENT_TYPE_LABELS[t] ?? types?.find((x) => x.key === t)?.name ?? t;
}

/** Link nội bộ giữ bộ lọc toàn cục. */
export function KLink({ to, children, className }: { to: string; children: ReactNode; className?: string }) {
  const keep = useKeepGlobal();
  return (
    <Link to={keep(to)} className={className}>
      {children}
    </Link>
  );
}

export function useCrumbLink() {
  const keep = useKeepGlobal();
  return (to: string, children: ReactNode) => (
    <Link to={keep(to)} className="hover:text-ink hover:underline">
      {children}
    </Link>
  );
}

/**
 * Polling có backoff: bắt đầu nhanh, giãn dần tới tối đa; reset khi dữ liệu đổi.
 * Trả về hàm cho refetchInterval của useApi.
 */
export function useBackoffInterval(active: (d: any) => boolean, signature: (d: any) => string, min = 1500, max = 15000) {
  const st = useRef({ ms: min, sig: '' });
  return (d: any) => {
    if (!d || !active(d)) {
      st.current = { ms: min, sig: '' };
      return false as const;
    }
    const s = signature(d);
    if (s !== st.current.sig) st.current = { ms: min, sig: s };
    else st.current.ms = Math.min(max, Math.round(st.current.ms * 1.6));
    return st.current.ms;
  };
}

/** Ô soạn JSON có kiểm tra cú pháp tại chỗ. */
export function JsonField({ value, onChange, readOnly, rows = 8, id, invalidMessage }: { value: unknown; onChange?: (v: unknown) => void; readOnly?: boolean; rows?: number; id?: string; invalidMessage?: (msg: string | null) => void }) {
  const [text, setText] = useState(() => JSON.stringify(value ?? {}, null, 2));
  const [err, setErr] = useState<string | null>(null);
  const last = useRef(value);
  useEffect(() => {
    if (JSON.stringify(value) !== JSON.stringify(last.current)) {
      last.current = value;
      setText(JSON.stringify(value ?? {}, null, 2));
      setErr(null);
    }
  }, [value]);
  return (
    <div className="flex flex-col gap-1">
      <Textarea
        id={id}
        value={text}
        readOnly={readOnly}
        rows={rows}
        spellCheck={false}
        invalid={!!err}
        className="font-mono text-[12px]"
        onChange={(e) => {
          setText(e.target.value);
          try {
            const v = JSON.parse(e.target.value);
            setErr(null);
            invalidMessage?.(null);
            last.current = v;
            onChange?.(v);
          } catch (x) {
            const m = `JSON chưa hợp lệ: ${(x as Error).message}`;
            setErr(m);
            invalidMessage?.(m);
          }
        }}
      />
      {err && <p className="text-[12px] text-danger" role="alert">{err}</p>}
    </div>
  );
}

export function JsonView({ value, empty = 'Không có dữ liệu' }: { value: unknown; empty?: string }) {
  if (value == null || (typeof value === 'object' && !Array.isArray(value) && !Object.keys(value as object).length)) return <p className="text-[13px] text-muted">{empty}</p>;
  return <pre className="max-h-80 overflow-auto rounded-input bg-slate-50 p-3 font-mono text-[12px] leading-relaxed text-ink">{JSON.stringify(value, null, 2)}</pre>;
}

/** Thanh bước của wizard; bước đã xong có dấu tick, bấm để chuyển. */
export function Stepper({ steps, current, onSelect, done }: { steps: string[]; current: number; onSelect?: (i: number) => void; done?: (i: number) => boolean }) {
  return (
    <ol className="flex gap-1 overflow-x-auto pb-1" aria-label="Các bước">
      {steps.map((s, i) => {
        const isDone = done ? done(i) : i < current;
        const active = i === current;
        return (
          <li key={s} className="min-w-[96px] flex-1">
            <button
              type="button"
              onClick={() => onSelect?.(i)}
              aria-current={active ? 'step' : undefined}
              className={cx('flex w-full flex-col items-center gap-1.5 rounded-input px-2 py-2 text-center text-[12px] font-medium focus-visible:outline-2 focus-visible:outline-primary', active ? 'bg-blue-50 text-primary' : 'text-muted hover:bg-slate-50')}
            >
              <span className={cx('flex size-7 items-center justify-center rounded-full border-2 text-[12px]', active ? 'border-primary bg-primary text-white' : isDone ? 'border-primary bg-primary/10 text-primary' : 'border-slate-300 text-muted')}>
                {isDone && !active ? <Check className="size-4" /> : i + 1}
              </span>
              <span className="leading-tight">{s}</span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

/** Danh sách chuỗi có thêm, xoá (nguồn kiến thức, tiêu chí chặn...). */
export function StringList({ value, onChange, placeholder, readOnly }: { value: string[]; onChange: (v: string[]) => void; placeholder?: string; readOnly?: boolean }) {
  const [draft, setDraft] = useState('');
  return (
    <div className="flex flex-col gap-2">
      {value.length ? (
        <ul className="flex flex-col gap-1.5">
          {value.map((v, i) => (
            <li key={`${v}-${i}`} className="flex items-center gap-2 rounded-input border border-line bg-slate-50 px-3 py-1.5 text-[13px]">
              <span className="min-w-0 flex-1 break-words">{v}</span>
              {!readOnly && (
                <button type="button" className="text-[12px] text-danger hover:underline" onClick={() => onChange(value.filter((_, j) => j !== i))}>
                  Xoá
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[13px] text-muted">Chưa có mục nào.</p>
      )}
      {!readOnly && (
        <div className="flex gap-2">
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && draft.trim()) {
                e.preventDefault();
                onChange([...value, draft.trim()]);
                setDraft('');
              }
            }}
            placeholder={placeholder}
            className="h-9 flex-1 rounded-input border border-line px-3 text-sm focus:border-primary focus:outline-none"
            aria-label={placeholder}
          />
          <Button size="sm" onClick={() => { if (draft.trim()) { onChange([...value, draft.trim()]); setDraft(''); } }} disabledReason={draft.trim() ? null : 'Nhập nội dung'}>
            Thêm
          </Button>
        </div>
      )}
    </div>
  );
}

export function ModeBadge({ mode }: { mode: string }) {
  return <Badge tone={mode === 'policy_publish' ? 'warning' : mode === 'auto_production' ? 'info' : 'neutral'}>{AGENT_MODE_LABELS[mode as keyof typeof AGENT_MODE_LABELS] ?? mode}</Badge>;
}

export function shortId(id: string) {
  return id.slice(0, 8);
}

/** true khi màn hình rộng từ min px (mặc định 1280: desktop đầy đủ). */
export function useIsWide(min = 1280) {
  const get = () => (typeof window !== 'undefined' ? window.matchMedia(`(min-width: ${min}px)`).matches : true);
  const [wide, setWide] = useState(get);
  useEffect(() => {
    const m = window.matchMedia(`(min-width: ${min}px)`);
    const h = () => setWide(m.matches);
    m.addEventListener('change', h);
    return () => m.removeEventListener('change', h);
  }, [min]);
  return wide;
}
