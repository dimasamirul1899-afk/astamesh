import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import * as Tooltip from '@radix-ui/react-tooltip';
import type { Agent, AgentStatus } from '../lib/types';
import { initials } from '../lib/format';

export function cx(...parts: (string | false | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}

type BtnVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
interface BtnProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: BtnVariant;
  size?: 'sm' | 'md';
}

export const Button = forwardRef<HTMLButtonElement, BtnProps>(function Button(
  { variant = 'secondary', size = 'md', className, type = 'button', ...rest }, ref,
) {
  const base = 'inline-flex items-center justify-center gap-2 font-medium rounded-[var(--radius-button)] transition-colors duration-[var(--motion-fast)] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap';
  const sizes = size === 'sm' ? 'h-8 px-3 text-[13px]' : 'h-9 px-4 text-sm';
  const variants: Record<BtnVariant, string> = {
    primary: 'bg-accent text-on-accent hover:bg-accent-hover disabled:bg-sunken disabled:text-ink-3 disabled:opacity-100',
    secondary: 'bg-raised text-ink shadow-card hover:bg-hover',
    ghost: 'text-ink-2 hover:bg-hover hover:text-ink',
    danger: 'bg-danger text-white hover:opacity-90',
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
          className={cx('inline-flex h-9 w-9 items-center justify-center rounded-[var(--radius-button)] text-ink-2 transition-colors duration-[var(--motion-fast)] hover:bg-hover hover:text-ink cursor-pointer max-md:h-11 max-md:w-11', className)}
          {...rest}
        >
          {children}
        </button>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content sideOffset={6} className="pop-enter z-[60] rounded-[var(--radius-input)] bg-ink px-2 py-1 text-xs text-canvas shadow-overlay">
          {label}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

export function Avatar({ agent, size = 32 }: { agent?: Agent; size?: number }) {
  if (!agent) return <span className="inline-block rounded-full bg-sunken" style={{ width: size, height: size }} aria-hidden />;
  const hue = agent.hue;
  return (
    <span
      className="inline-flex shrink-0 items-center justify-center rounded-full font-semibold"
      style={{
        width: size, height: size, fontSize: size * 0.38,
        background: `oklch(88% 0.05 ${hue})`,
        color: `oklch(32% 0.09 ${hue})`,
        boxShadow: `inset 0 0 0 1.5px oklch(62% 0.1 ${hue})`,
      }}
      aria-hidden
    >
      {initials(agent.displayName)}
    </span>
  );
}

const STATUS_LABEL: Record<AgentStatus, string> = { online: 'Online', busy: 'Bekerja', offline: 'Offline', limited: 'Kuota menipis' };
const STATUS_COLOR: Record<AgentStatus, string> = {
  online: 'var(--success)', busy: 'var(--info)', offline: 'var(--text-tertiary)', limited: 'var(--warning)',
};

export function StatusDot({ status, pulse = false }: { status: AgentStatus; pulse?: boolean }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className={cx('inline-block h-2 w-2 rounded-full', pulse && 'pulse-dot')} style={{ background: STATUS_COLOR[status] }} aria-hidden />
      <span className="text-xs text-ink-2">{STATUS_LABEL[status]}</span>
    </span>
  );
}

export function CategoryLabel({ children }: { children: ReactNode }) {
  return <div className="px-2 pt-4 pb-1 text-[11px] font-semibold tracking-[0.06em] text-ink-3 uppercase">{children}</div>;
}

export function EmptyState({ title, body, action }: { title: string; body: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-12 text-center">
      <p className="text-base font-semibold text-ink">{title}</p>
      <p className="max-w-[42ch] text-sm text-ink-2">{body}</p>
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

export function ErrorState({ message, errorId, onRetry }: { message: string; errorId: string; onRetry?: () => void }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-12 text-center" role="alert">
      <p className="text-base font-semibold text-ink">Ada yang gagal</p>
      <p className="max-w-[48ch] text-sm text-ink-2">{message}</p>
      <p className="mono text-xs text-ink-3">Error ID: {errorId}</p>
      {onRetry && <Button variant="primary" onClick={onRetry} className="mt-2">Coba lagi</Button>}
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

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[13px] font-medium text-ink">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-ink-3">{hint}</span>}
    </label>
  );
}

export const inputCls = 'h-10 w-full rounded-[var(--radius-input)] bg-sunken px-3 text-sm text-ink placeholder:text-ink-3 shadow-[inset_0_0_0_1px_var(--border-hairline)] focus:shadow-[inset_0_0_0_1px_var(--border-strong)] outline-none';
