import React from 'react';
import { AlertTriangle, CheckCircle2, Info, Loader2, XCircle } from 'lucide-react';

export function formatDuration(seconds: number | null | undefined): string {
  const total = Math.max(0, Math.round(seconds ?? 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function formatBytes(bytes: number | null | undefined): string {
  const b = bytes ?? 0;
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  if (b < 1024 * 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(1)} MB`;
  return `${(b / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function Card({
  children,
  className = '',
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return <div className={`studio-surface rounded-xl ${className}`}>{children}</div>;
}

export function Button({
  children,
  variant = 'secondary',
  size = 'md',
  className = '',
  disabled,
  loading,
  ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'danger' | 'ghost' | 'success';
  size?: 'sm' | 'md' | 'lg';
  loading?: boolean;
}) {
  const base =
    'inline-flex items-center justify-center gap-2 font-medium rounded-lg transition-colors focus:outline-none focus:ring-2 focus:ring-cyan-500/50 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer';
  const sizes = {
    sm: 'px-2.5 py-1.5 text-xs',
    md: 'px-3.5 py-2 text-sm',
    lg: 'px-5 py-2.5 text-sm font-semibold',
  }[size];
  const variants = {
    primary: 'bg-cyan-500 hover:bg-cyan-400 text-slate-950 shadow-sm',
    secondary: 'studio-elevated hover:bg-[var(--bg-hover)] studio-text-primary',
    danger: 'bg-rose-500/15 hover:bg-rose-500/25 text-rose-400 border border-rose-500/30',
    success: 'bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-400 border border-emerald-500/30',
    ghost: 'hover:bg-[var(--bg-hover)] studio-text-secondary',
  }[variant];

  return (
    <button
      disabled={disabled || loading}
      className={`${base} ${sizes} ${variants} ${className}`}
      {...rest}
    >
      {loading && <Loader2 className="w-4 h-4 animate-spin" />}
      {children}
    </button>
  );
}

export type BadgeTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

export function Badge({
  children,
  tone = 'neutral',
  className = '',
}: {
  children: React.ReactNode;
  tone?: BadgeTone;
  className?: string;
}) {
  const styles: Record<BadgeTone, string> = {
    neutral: 'bg-slate-500/15 text-slate-300 border-slate-500/25',
    info: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
    success: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
    warning: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
    danger: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
  };
  return (
    <span
      className={`inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium rounded-md border ${styles[tone]} ${className}`}
    >
      {children}
    </span>
  );
}

export function statusTone(status: string): BadgeTone {
  switch (status) {
    case 'completed':
    case 'verified':
    case 'connected':
    case 'published':
    case 'MATCHED':
    case 'pass':
      return 'success';
    case 'running':
    case 'queued':
    case 'uploading':
    case 'processing':
    case 'publishing':
      return 'info';
    case 'paused':
    case 'waiting_approval':
    case 'awaiting_approval':
    case 'awaiting_confirmation':
    case 'scheduled':
    case 'workspace_required':
    case 'partial':
    case 'rate_limited':
    case 'NEEDS REVIEW':
    case 'DUPLICATE':
    case 'warning':
      return 'warning';
    case 'failed':
    case 'error':
    case 'auth_error':
    case 'quota_exhausted':
    case 'MISSING IMAGE':
    case 'WRONG IMAGE':
    case 'TIMING ISSUE':
    case 'fail':
      return 'danger';
    default:
      return 'neutral';
  }
}

export function ProgressBar({
  value,
  className = '',
  tone = 'info',
}: {
  value: number;
  className?: string;
  tone?: 'info' | 'success' | 'warning' | 'danger';
}) {
  const clamped = Math.max(0, Math.min(100, value));
  const bar = {
    info: 'bg-cyan-500',
    success: 'bg-emerald-500',
    warning: 'bg-amber-500',
    danger: 'bg-rose-500',
  }[tone];
  return (
    <div className={`w-full h-2 rounded-full bg-[var(--bg-elevated)] overflow-hidden ${className}`}>
      <div
        className={`h-full transition-all duration-300 rounded-full ${bar}`}
        style={{ width: `${clamped}%` }}
      />
    </div>
  );
}

export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <label className="text-xs font-medium studio-text-secondary">{label}</label>
        {hint && <span className="text-[11px] studio-text-muted">{hint}</span>}
      </div>
      {children}
    </div>
  );
}

export const inputCls =
  'w-full px-3 py-2 text-sm rounded-lg studio-elevated studio-text-primary placeholder:text-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-cyan-500/40 focus:border-cyan-500/60';

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon: React.ReactNode;
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="studio-surface rounded-xl p-10 flex flex-col items-center justify-center text-center gap-3">
      <div className="w-12 h-12 rounded-xl studio-elevated flex items-center justify-center studio-text-muted">
        {icon}
      </div>
      <div className="space-y-1 max-w-md">
        <h3 className="text-sm font-semibold studio-text-primary">{title}</h3>
        <p className="text-xs studio-text-secondary leading-relaxed">{description}</p>
      </div>
      {action}
    </div>
  );
}

export function ConfirmModal({
  open,
  title,
  message,
  confirmLabel = 'Confirm',
  danger = false,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  danger?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 bg-black/65 flex items-center justify-center p-4">
      <div className="studio-surface rounded-xl max-w-md w-full p-5 space-y-4 shadow-2xl">
        <div className="flex items-start gap-3">
          {danger ? (
            <XCircle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
          ) : (
            <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
          )}
          <div className="space-y-1">
            <h3 className="text-sm font-semibold studio-text-primary">{title}</h3>
            <p className="text-xs studio-text-secondary leading-relaxed">{message}</p>
          </div>
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" size="sm" onClick={onCancel}>
            Cancel
          </Button>
          <Button variant={danger ? 'danger' : 'primary'} size="sm" onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}

export function AlertBox({
  tone,
  title,
  children,
}: {
  tone: 'info' | 'warning' | 'danger' | 'success';
  title: string;
  children: React.ReactNode;
}) {
  const cfg = {
    info: { cls: 'bg-cyan-500/10 border-cyan-500/30 text-cyan-300', icon: <Info className="w-4 h-4 shrink-0" /> },
    warning: { cls: 'bg-amber-500/10 border-amber-500/30 text-amber-300', icon: <AlertTriangle className="w-4 h-4 shrink-0" /> },
    danger: { cls: 'bg-rose-500/10 border-rose-500/30 text-rose-300', icon: <XCircle className="w-4 h-4 shrink-0" /> },
    success: { cls: 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300', icon: <CheckCircle2 className="w-4 h-4 shrink-0" /> },
  }[tone];
  return (
    <div className={`rounded-lg border p-3 flex items-start gap-2.5 text-xs ${cfg.cls}`}>
      <div className="mt-0.5">{cfg.icon}</div>
      <div className="space-y-0.5">
        <div className="font-semibold">{title}</div>
        <div className="opacity-90 leading-relaxed">{children}</div>
      </div>
    </div>
  );
}
