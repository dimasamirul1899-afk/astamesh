import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import * as Tooltip from '@radix-ui/react-tooltip';
import { AlertCircle, CheckCircle2, Clock3, Loader2 } from 'lucide-react';
import type { Agent, AgentStatus } from '../lib/types';
import { initials } from '../lib/format';

export function cx(...parts: (string | false | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}

/* ---------- Palet agent Stitch (8 hue) ---------- */
const AGENT_PALETTE = [
  'var(--agent-cyan)', 'var(--agent-emerald)', 'var(--agent-amber)', 'var(--agent-indigo)',
  'var(--agent-rose)', 'var(--agent-teal)', 'var(--agent-orange)', 'var(--agent-slate)',
] as const;

/** Pemetaan eksplisit dari layar referensi Stitch; handle lain via hash. */
const KNOWN_AGENT_COLORS: Record<string, string> = {
  analis: 'var(--agent-cyan)',
  penulis: 'var(--agent-emerald)',
  builder: 'var(--agent-amber)',
  planner: 'var(--agent-indigo)',
  reviewer: 'var(--agent-teal)',
};

export function agentColorByHandle(handle: string): string {
  const bare = handle.replace(/^@/, '').toLowerCase();
  const known = KNOWN_AGENT_COLORS[bare];
  if (known) return known;
  let h = 0;
  for (let i = 0; i < bare.length; i++) h = (h * 31 + bare.charCodeAt(i)) >>> 0;
  return AGENT_PALETTE[h % AGENT_PALETTE.length];
}

export function agentColor(agent?: Agent): string {
  if (!agent) return 'var(--agent-slate)';
  return agentColorByHandle(agent.handle);
}

/** Logo motif jaringan 3-node (Stitch) dalam kotak primary. */
export function Logo({ size = 28 }: { size?: number }) {
  return (
    <span
      className="inline-flex shrink-0 items-center justify-center rounded-sm bg-primary text-on-primary"
      style={{ width: size, height: size }}
      aria-hidden
    >
      <svg width={size * 0.58} height={size * 0.58} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="6" cy="6" r="2.5" /><circle cx="18" cy="6" r="2.5" /><circle cx="12" cy="18" r="2.5" />
        <path d="M8.2 7.2 10.8 15.8" /><path d="M15.8 7.2 13.2 15.8" /><path d="M8.5 6h7" />
      </svg>
    </span>
  );
}

/* ---------- Tombol ---------- */
type BtnVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
interface BtnProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: BtnVariant;
  size?: 'sm' | 'md';
}

export const Button = forwardRef<HTMLButtonElement, BtnProps>(function Button(
  { variant = 'secondary', size = 'md', className, type = 'button', ...rest }, ref,
) {
  const base = 'inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-sm font-label whitespace-nowrap transition-[background-color,color,opacity] duration-[var(--motion-state)] ease-[var(--ease-state)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:cursor-not-allowed disabled:opacity-50';
  const sizes = size === 'sm' ? 'h-8 px-3 text-label-lg max-md:min-h-10' : 'h-10 px-4 text-label-lg';
  const variants: Record<BtnVariant, string> = {
    primary: 'bg-primary text-on-primary hover:opacity-90',
    secondary: 'border border-outline-variant bg-surface text-on-surface hover:bg-surface-container',
    ghost: 'text-on-surface-variant hover:bg-surface-container hover:text-on-surface',
    danger: 'bg-error text-on-error hover:opacity-90 focus-visible:ring-error',
  };
  return <button ref={ref} type={type} className={cx(base, sizes, variants[variant], className)} {...rest} />;
});

export function IconButton({ label, children, className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <button
          type="button"
          aria-label={label}
          className={cx('inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-sm text-on-surface-variant transition-colors duration-[var(--motion-state)] ease-[var(--ease-state)] hover:bg-surface-container hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary max-md:h-11 max-md:w-11', className)}
          {...rest}
        >
          {children}
        </button>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content sideOffset={6} className="pop-enter z-[60] rounded-sm bg-inverse-surface px-2 py-1 font-label text-label-sm text-inverse-on-surface shadow-overlay">
          {label}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

/* ---------- Avatar & kehadiran ---------- */
export function Avatar({ agent, size = 32 }: { agent?: Agent; size?: number }) {
  if (!agent) {
    return <span className="inline-block shrink-0 rounded-full bg-surface-container-high" style={{ width: size, height: size }} aria-hidden />;
  }
  if (agent.kind === 'human') {
    return (
      <span
        className="inline-flex shrink-0 items-center justify-center rounded-full bg-surface-container-high font-label text-on-surface"
        style={{ width: size, height: size, fontSize: Math.max(10, size * 0.36) }}
        aria-hidden
      >
        {initials(agent.displayName)}
      </span>
    );
  }
  return (
    <span
      className="inline-flex shrink-0 items-center justify-center rounded-full font-mono text-white"
      style={{ width: size, height: size, fontSize: Math.max(10, size * 0.4), background: agentColor(agent) }}
      aria-hidden
    >
      {(agent.displayName.trim().charAt(0) || '?').toUpperCase()}
    </span>
  );
}

const STATUS_LABEL: Record<AgentStatus, string> = { online: 'Online', busy: 'Bekerja', offline: 'Offline', limited: 'Kuota menipis' };

export function StatusDot({ status, pulse = false }: { status: AgentStatus; pulse?: boolean }) {
  const icon =
    status === 'busy' ? <Loader2 size={12} className={cx('shrink-0', pulse && 'animate-spin')} aria-hidden /> :
    status === 'online' ? <CheckCircle2 size={12} className="shrink-0" aria-hidden /> :
    status === 'limited' ? <Clock3 size={12} className="shrink-0" aria-hidden /> :
    <span className="inline-block h-2 w-2 shrink-0 rounded-full bg-outline" aria-hidden />;
  const color =
    status === 'busy' ? 'text-primary' :
    status === 'online' ? 'text-success' :
    status === 'limited' ? 'text-warning' : 'text-on-surface-variant';
  return (
    <span className={cx('inline-flex items-center gap-1 font-label text-label-sm', color)}>
      {icon}
      {STATUS_LABEL[status]}
    </span>
  );
}

/* ---------- Label, badge, chip ---------- */
export function CategoryLabel({ children }: { children: ReactNode }) {
  return <div className="px-2 pt-3 pb-1 font-label text-label-sm text-on-surface-variant">{children}</div>;
}

export function NumericBadge({ value, label }: { value: number; label?: string }) {
  return (
    <span
      role="status"
      aria-label={label ?? `${value}`}
      className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 font-mono text-mono-sm text-on-primary tnum"
    >
      {value}
    </span>
  );
}

type ChipTone = 'primary' | 'success' | 'warning' | 'error' | 'neutral';
export function Chip({ tone = 'neutral', children, className }: { tone?: ChipTone; children: ReactNode; className?: string }) {
  const tones: Record<ChipTone, string> = {
    primary: 'bg-primary-container text-on-primary-container',
    success: 'bg-success-container text-on-success-container',
    warning: 'bg-warning-container text-on-warning-container',
    error: 'bg-error-container text-on-error-container',
    neutral: 'bg-surface-container text-on-surface-variant',
  };
  return (
    <span className={cx('inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-label text-label-sm', tones[tone], className)}>
      {children}
    </span>
  );
}

/* ---------- Keadaan kosong / galat / skeleton ---------- */
export function EmptyState({ title, body, action }: { title: string; body: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-12 text-center">
      <p className="font-title text-title-md text-on-surface">{title}</p>
      <p className="max-w-[42ch] font-body text-body-sm text-on-surface-variant">{body}</p>
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

export function ErrorState({ message, errorId, onRetry }: { message: string; errorId: string; onRetry?: () => void }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 px-6 py-12 text-center" role="alert">
      <div className="flex max-w-[560px] flex-wrap items-center justify-center gap-2 rounded-sm border border-error bg-error-container px-3 py-2">
        <AlertCircle size={16} className="shrink-0 text-on-error-container" aria-hidden />
        <span className="font-body text-body-sm text-on-error-container">
          <span className="font-mono text-mono-sm font-medium">{errorId}</span> · {message}
        </span>
        {onRetry && (
          <button type="button" onClick={onRetry} className="cursor-pointer rounded-xs border border-outline-variant bg-surface px-2 py-1 font-label text-label-sm text-on-surface hover:bg-surface-container">
            Coba Lagi
          </button>
        )}
      </div>
    </div>
  );
}

export function SkeletonRows({ rows = 5 }: { rows?: number }) {
  return (
    <div className="space-y-2 p-3" aria-busy="true" aria-label="Memuat">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="flex items-center gap-3 px-2 py-1">
          <div className="skeleton h-8 w-8 rounded-full" />
          <div className="flex-1 space-y-1.5">
            <div className="skeleton h-3" style={{ width: `${55 + (i % 3) * 15}%` }} />
            <div className="skeleton h-2.5" style={{ width: `${35 + (i % 4) * 10}%` }} />
          </div>
        </div>
      ))}
    </div>
  );
}

/* ---------- Form ---------- */
export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block font-label text-label-lg text-on-surface">{label}</span>
      {children}
      {hint && <span className="mt-1 block font-body text-body-sm text-on-surface-variant">{hint}</span>}
    </label>
  );
}

export const inputCls = 'h-10 w-full rounded-sm border border-outline-variant bg-surface px-3 font-body text-body-md text-on-surface placeholder:text-on-surface-variant outline-none transition-colors duration-[var(--motion-state)] focus:border-primary focus:ring-2 focus:ring-primary/25';
