import { Loader2 } from 'lucide-react';
import { useId, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { cx } from './format';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'success' | 'link';
type Size = 'sm' | 'md' | 'lg';

const VARIANTS: Record<Variant, string> = {
  primary: 'bg-primary text-white hover:bg-primary-hover border border-primary',
  secondary: 'bg-surface text-ink border border-line hover:bg-slate-50',
  ghost: 'bg-transparent text-ink border border-transparent hover:bg-slate-100',
  danger: 'bg-surface text-danger border border-red-200 hover:bg-red-50',
  success: 'bg-success text-white border border-success hover:brightness-110',
  link: 'bg-transparent text-primary border border-transparent hover:underline px-0',
};
const SIZES: Record<Size, string> = { sm: 'h-8 px-3 text-[13px] gap-1.5', md: 'h-10 px-4 text-sm gap-2', lg: 'h-12 px-5 text-base gap-2' };

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: Variant;
  size?: Size;
  loading?: boolean;
  icon?: ReactNode;
  /** Lý do nút bị khoá; hiển thị dạng tooltip để người dùng biết vì sao */
  disabledReason?: string | null;
};

export function Button({ variant = 'secondary', size = 'md', loading, icon, disabledReason, className, children, disabled, ...rest }: ButtonProps) {
  const isDisabled = disabled || loading || !!disabledReason;
  return (
    <button
      type="button"
      {...rest}
      data-taki-btn={variant}
      disabled={isDisabled}
      title={disabledReason ?? rest.title}
      aria-busy={loading || undefined}
      className={cx(
        'inline-flex items-center justify-center rounded-input font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-50',
        VARIANTS[variant],
        SIZES[size],
        className,
      )}
    >
      {loading ? <Loader2 className="size-4 animate-spin" aria-hidden /> : icon}
      {children}
    </button>
  );
}

export function Card({ className, children, ...rest }: { className?: string; children?: ReactNode } & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div {...rest} data-taki-card className={cx('rounded-card border border-line bg-surface', className)}>
      {children}
    </div>
  );
}

export function CardHeader({ title, icon, actions, subtitle, className }: { title: ReactNode; icon?: ReactNode; actions?: ReactNode; subtitle?: ReactNode; className?: string }) {
  return (
    <div className={cx('flex flex-wrap items-start justify-between gap-3 px-5 pt-4 pb-3', className)}>
      <div className="flex min-w-0 items-start gap-2">
        {icon && <span className="mt-0.5 text-primary">{icon}</span>}
        <div className="min-w-0">
          <h3 data-taki-card-title className="text-[15px] font-semibold text-ink">{title}</h3>
          {subtitle && <p className="mt-0.5 text-[13px] text-muted">{subtitle}</p>}
        </div>
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Field({ label, error, hint, required, children, htmlFor, className }: { label: ReactNode; error?: string | null; hint?: ReactNode; required?: boolean; children: ReactNode; htmlFor?: string; className?: string }) {
  return (
    <div className={cx('flex flex-col gap-1.5', className)}>
      <label htmlFor={htmlFor} className="text-[13px] font-medium text-ink">
        {label}
        {required && <span className="ml-0.5 text-danger" aria-hidden>*</span>}
      </label>
      {children}
      {error ? (
        <p className="text-[12px] text-danger" role="alert">{error}</p>
      ) : hint ? (
        <p className="text-[12px] text-muted">{hint}</p>
      ) : null}
    </div>
  );
}

/** Bỏ w-full mặc định khi trang truyền độ rộng riêng (w-auto, w-40...), tránh hai lớp độ rộng đè nhau. */
function widthAware(base: string, className?: string) {
  return className && /(^|\s)(w-|min-w-)/.test(className) ? base.replace(' w-full', '') : base;
}

const inputCls = 'h-10 w-full rounded-input border border-line bg-surface px-3 text-sm text-ink placeholder:text-slate-400 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20 disabled:bg-slate-50 aria-[invalid=true]:border-danger';

export function Input({ className, invalid, ...rest }: InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean }) {
  return <input {...rest} data-taki-input aria-invalid={invalid || undefined} className={cx(widthAware(inputCls, className), className)} />;
}

export function Textarea({ className, invalid, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement> & { invalid?: boolean }) {
  return <textarea {...rest} data-taki-input aria-invalid={invalid || undefined} className={cx(inputCls, 'h-auto min-h-[88px] py-2 leading-relaxed', className)} />;
}

export function Select({ className, options, placeholder, invalid, ...rest }: SelectHTMLAttributes<HTMLSelectElement> & { options: { value: string; label: string; disabled?: boolean }[]; placeholder?: string; invalid?: boolean }) {
  return (
    <select {...rest} data-taki-input aria-invalid={invalid || undefined} className={cx(widthAware(inputCls, className), 'pr-8', className)}>
      {placeholder !== undefined && <option value="">{placeholder}</option>}
      {options.map((o) => (
        <option key={o.value} value={o.value} disabled={o.disabled}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

export function Checkbox({ label, className, ...rest }: InputHTMLAttributes<HTMLInputElement> & { label?: ReactNode }) {
  const id = useId();
  return (
    <label htmlFor={rest.id ?? id} className={cx('inline-flex cursor-pointer items-center gap-2 text-sm text-ink', className)}>
      <input id={rest.id ?? id} type="checkbox" {...rest} className="size-4 rounded border-line accent-[var(--color-primary)]" />
      {label}
    </label>
  );
}

export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={cx('size-4 animate-spin text-primary', className)} aria-label="Đang tải" />;
}

export function Tabs<T extends string>({ tabs, value, onChange, className }: { tabs: { value: T; label: ReactNode; count?: number | null; disabled?: boolean }[]; value: T; onChange: (v: T) => void; className?: string }) {
  return (
    <div role="tablist" data-taki-tabs className={cx('flex gap-1 overflow-x-auto border-b border-line', className)}>
      {tabs.map((t) => (
        <button
          key={t.value}
          role="tab"
          data-taki-tab
          type="button"
          aria-selected={value === t.value}
          disabled={t.disabled}
          onClick={() => onChange(t.value)}
          className={cx(
            '-mb-px flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-2.5 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-40',
            value === t.value ? 'border-primary text-primary' : 'border-transparent text-muted hover:text-ink',
          )}
        >
          {t.label}
          {t.count != null && <span className="rounded-full bg-slate-100 px-1.5 text-[11px] text-muted">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function Toggle({ checked, onChange, label, disabled, disabledReason }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; disabled?: boolean; disabledReason?: string }) {
  return (
    <label className={cx('inline-flex items-center gap-2 text-sm', disabled || disabledReason ? 'opacity-60' : 'cursor-pointer')} title={disabledReason}>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled || !!disabledReason}
        onClick={() => onChange(!checked)}
        className={cx('relative h-5 w-9 rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-primary', checked ? 'bg-primary' : 'bg-slate-300')}
      >
        <span className={cx('absolute top-0.5 size-4 rounded-full bg-white shadow transition-all', checked ? 'left-[18px]' : 'left-0.5')} />
      </button>
      <span>{label}</span>
    </label>
  );
}
