import { memo, useState } from 'react';
import { CheckCircle2, ChevronDown, Copy, Loader2, RotateCcw, RefreshCw, Play, ArrowRightLeft, AlertTriangle, Wrench, Check } from 'lucide-react';
import type { Message, ToolTrace } from '../lib/types';
import { useStore } from '../lib/store';
import { Avatar, Button, cx } from './ui';
import { fmtDuration, fmtTime } from '../lib/format';
import { ME_ID } from '../lib/mock';

const AI_STATE_LABEL: Record<string, string> = {
  idle: '', composing: 'menyusun', thinking: 'berpikir', streaming: 'menulis',
  'tool-calling': 'menjalankan alat', complete: 'selesai', error: 'gagal',
};

function TraceRow({ trace }: { trace: ToolTrace }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-[var(--radius-input)] bg-sunken shadow-[inset_0_0_0_1px_var(--border-hairline)]">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex min-h-9 w-full cursor-pointer items-center gap-2 px-2.5 py-1.5 text-left text-[13px]"
      >
        {trace.status === 'running'
          ? <Loader2 size={14} className="shrink-0 animate-spin text-info" aria-hidden />
          : trace.status === 'ok'
            ? <CheckCircle2 size={14} className="shrink-0 text-success" aria-hidden />
            : <AlertTriangle size={14} className="shrink-0 text-danger" aria-hidden />}
        <Wrench size={13} className="shrink-0 text-ink-3" aria-hidden />
        <span className="min-w-0 flex-1 truncate">
          <span className="font-medium text-ink">{trace.title}</span>{' '}
          <span className="mono text-xs text-ink-2">{trace.target}</span>
        </span>
        <span className="tnum shrink-0 text-xs text-ink-3">
          {trace.status === 'running' ? 'berjalan…' : fmtDuration(trace.durationMs)}
        </span>
        <ChevronDown size={14} className={cx('shrink-0 text-ink-3 transition-transform duration-[var(--motion-fast)]', open && 'rotate-180')} aria-hidden />
      </button>
      {open && trace.detail && (
        <p className="mono border-t border-line px-2.5 py-2 text-xs break-words text-ink-2">{trace.detail}</p>
      )}
    </div>
  );
}

export const MessageItem = memo(function MessageItem({ message, onHandoff }: { message: Message; onHandoff: (m: Message) => void }) {
  const s = useStore();
  const [copied, setCopied] = useState(false);
  const sender = s.agentById(message.senderId);
  const isMe = message.senderId === ME_ID;
  const hue = sender?.hue ?? 215;
  const stateLabel = sender && !isMe ? AI_STATE_LABEL[sender.aiState] : '';

  const copy = async () => {
    try { await navigator.clipboard.writeText(message.text); setCopied(true); setTimeout(() => setCopied(false), 1600); }
    catch { s.toast('Gagal menyalin ke clipboard.', 'error'); }
  };

  if (message.kind === 'system') {
    return <p className="py-1 text-center text-xs text-ink-3">{message.text}</p>;
  }

  if (isMe) {
    return (
      <article className="flex justify-end" style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 64px' }}>
        <div className="max-w-[72ch]">
          <div className="rounded-[var(--radius-card)] rounded-br-[4px] bg-sunken px-3.5 py-2.5 shadow-[inset_0_0_0_1px_var(--border-hairline)]">
            <p className="text-base leading-[1.55] whitespace-pre-wrap break-words">{message.text}</p>
          </div>
          <p className="tnum mt-1 text-right text-xs text-ink-3">
            {fmtTime(message.createdAt)}
            {message.sendState === 'queued' && ' · antre terkirim'}
            {message.sendState === 'failed' && ' · gagal terkirim'}
          </p>
        </div>
      </article>
    );
  }

  return (
    <article
      className="relative flex gap-3 pl-3"
      style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 96px' }}
      aria-label={`Pesan dari ${sender?.displayName ?? 'agent'}`}
    >
      {/* Signature: jejak aktivitas agent 2px */}
      <span
        aria-hidden
        className="absolute top-1 bottom-1 left-0 w-[2px] rounded-full"
        style={{ background: `oklch(62% 0.1 ${hue})`, opacity: message.streaming || sender?.aiState === 'tool-calling' ? 1 : 0.35 }}
      />
      <Avatar agent={sender} size={30} />
      <div className="min-w-0 max-w-[72ch] flex-1">
        <p className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-sm font-semibold">{sender?.displayName ?? message.senderId}</span>
          <span className="text-xs text-ink-3">{sender?.handle}</span>
          <span className="tnum text-xs text-ink-3">{fmtTime(message.createdAt)}</span>
          {message.kind === 'handoff' && (
            <span className="inline-flex items-center gap-1 rounded-[var(--radius-input)] bg-accent-tint px-1.5 py-0.5 text-[11px] font-medium text-accent">
              <ArrowRightLeft size={11} aria-hidden /> Handoff ke {s.agentById(message.handoffTo ?? '')?.handle ?? message.handoffTo}
            </span>
          )}
          {message.streaming && stateLabel && (
            <span className="text-xs text-info" role="status">{stateLabel}…</span>
          )}
        </p>

        {message.toolTraces && message.toolTraces.length > 0 && (
          <div className="mt-2 space-y-1.5" aria-busy={message.toolTraces.some((t) => t.status === 'running')}>
            {message.toolTraces.map((t) => <TraceRow key={t.id} trace={t} />)}
          </div>
        )}

        {message.text && (
          <p className="mt-1.5 text-base leading-[1.55] whitespace-pre-wrap break-words" aria-live={message.streaming ? 'polite' : undefined}>
            {message.text}
            {message.streaming && <span className="stream-caret" aria-hidden />}
          </p>
        )}
        {message.streaming && !message.text && (
          <p className="mt-1.5 flex items-center gap-2 text-sm text-ink-2" role="status">
            <span className="pulse-dot inline-block h-2 w-2 rounded-full bg-info" aria-hidden />
            {sender?.displayName} sedang {stateLabel || 'bekerja'}…
          </p>
        )}

        {message.kind === 'error' && (
          <p className="mt-2 flex items-center gap-2 text-sm text-danger" role="alert">
            <AlertTriangle size={15} aria-hidden /> {message.text}
            {message.errorId && <span className="mono text-xs">({message.errorId})</span>}
          </p>
        )}

        {!message.streaming && message.text && (
          <div className="mt-1.5 flex flex-wrap items-center gap-1 opacity-0 transition-opacity duration-[var(--motion-fast)] focus-within:opacity-100 hover:opacity-100">
            <Button variant="ghost" size="sm" onClick={copy} aria-label="Salin pesan">
              {copied ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />} {copied ? 'Tersalin' : 'Salin'}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => void s.sendMessage(`@${sender?.handle?.slice(1)} ulangi jawaban terakhir`)} aria-label="Ulangi jawaban">
              <RotateCcw size={13} aria-hidden /> Ulangi
            </Button>
            <Button variant="ghost" size="sm" onClick={() => void s.sendMessage(`@${sender?.handle?.slice(1)} buat variasi jawaban lain`)} aria-label="Buat variasi jawaban">
              <RefreshCw size={13} aria-hidden /> Buat variasi
            </Button>
            <Button variant="ghost" size="sm" onClick={() => void s.sendMessage(`@${sender?.handle?.slice(1)} lanjutkan`)} aria-label="Lanjutkan jawaban">
              <Play size={13} aria-hidden /> Lanjutkan
            </Button>
            <Button variant="ghost" size="sm" onClick={() => onHandoff(message)} aria-label="Handoff ke agent lain">
              <ArrowRightLeft size={13} aria-hidden /> Handoff
            </Button>
          </div>
        )}
      </div>
    </article>
  );
});
