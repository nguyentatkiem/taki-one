"use client";
/** Trường form có label, lỗi, gợi ý; đủ cho bàn phím và trình đọc màn hình. */
import * as React from "react";
import { cn } from "./core";

export function Field({ label, hint, error, required, children, className, htmlFor }: { label: React.ReactNode; hint?: React.ReactNode; error?: string | null; required?: boolean; children: React.ReactNode; className?: string; htmlFor?: string }) {
  return (
    <div className={cn("block", className)}>
      <label htmlFor={htmlFor} className="mb-1 block text-sm font-semibold text-navy">
        {label}
        {required ? <span className="ml-0.5 text-danger" aria-hidden>*</span> : null}
      </label>
      {children}
      {error ? (
        <p className="mt-1 text-xs font-medium text-danger" role="alert">
          {error}
        </p>
      ) : hint ? (
        <p className="mt-1 text-xs text-muted">{hint}</p>
      ) : null}
    </div>
  );
}

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean; suffix?: React.ReactNode }>(function Input({ className, invalid, suffix, ...rest }, ref) {
  const input = (
    <input
      ref={ref}
      data-taki-input=""
      aria-invalid={invalid || undefined}
      className={cn("h-10 w-full rounded-md border bg-surface px-3 text-sm text-text placeholder:text-muted/70 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20 disabled:bg-subtle", invalid ? "border-danger" : "border-border-strong", suffix ? "pr-14" : "", className)}
      {...rest}
    />
  );
  if (!suffix) return input;
  return (
    <div className="relative">
      {input}
      <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs font-semibold text-muted">{suffix}</span>
    </div>
  );
});

export const Select = React.forwardRef<HTMLSelectElement, React.SelectHTMLAttributes<HTMLSelectElement> & { invalid?: boolean }>(function Select({ className, invalid, children, ...rest }, ref) {
  return (
    <select ref={ref} data-taki-input="" aria-invalid={invalid || undefined} className={cn("h-10 w-full rounded-md border bg-surface px-3 text-sm text-text focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20 disabled:bg-subtle", invalid ? "border-danger" : "border-border-strong", className)} {...rest}>
      {children}
    </select>
  );
});

export const Textarea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement> & { invalid?: boolean }>(function Textarea({ className, invalid, ...rest }, ref) {
  return <textarea ref={ref} data-taki-input="" aria-invalid={invalid || undefined} className={cn("w-full rounded-md border bg-surface px-3 py-2 text-sm text-text focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20", invalid ? "border-danger" : "border-border-strong", className)} {...rest} />;
});

export function Checkbox({ label, checked, onChange, disabled, description }: { label: React.ReactNode; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; description?: React.ReactNode }) {
  return (
    <label className={cn("flex items-start gap-2.5 text-sm", disabled && "opacity-60")}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} className="mt-0.5 h-4 w-4 accent-[var(--color-primary)]" />
      <span>
        <span className="font-medium text-navy">{label}</span>
        {description ? <span className="block text-xs text-muted">{description}</span> : null}
      </span>
    </label>
  );
}

export function Toggle({ checked, onChange, label, disabled, disabledReason }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean; disabledReason?: string }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} title={disabled ? disabledReason : undefined} onClick={() => onChange(!checked)} className={cn("relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-50", checked ? "bg-primary" : "bg-border-strong")}>
      <span className={cn("inline-block h-5 w-5 rounded-full bg-white shadow transition-transform", checked ? "translate-x-5" : "translate-x-0.5")} />
    </button>
  );
}

export function SegmentedControl<T extends string>({ options, value, onChange, label }: { options: { key: T; label: React.ReactNode }[]; value: T; onChange: (v: T) => void; label: string }) {
  return (
    <div role="radiogroup" data-taki-tabs="segmented" aria-label={label} className="inline-flex rounded-md border border-border-strong bg-surface p-0.5">
      {options.map((o) => (
        <button key={o.key} type="button" role="radio" data-taki-tab="" aria-checked={value === o.key} onClick={() => onChange(o.key)} className={cn("rounded px-3 py-1.5 text-[13px] font-semibold", value === o.key ? "bg-primary text-white" : "text-muted hover:text-navy")}>
          {o.label}
        </button>
      ))}
    </div>
  );
}
