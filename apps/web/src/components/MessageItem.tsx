import { memo, useEffect, useState } from 'react';
import {
  AlertCircle, ArrowRight, ArrowRightLeft, CalendarClock, Check, ChevronDown, ClipboardList, Copy, Loader2,
  Play, RotateCcw, Shuffle, SkipForward, Wrench,
} from 'lucide-react';
import type { Message, ToolTrace } from '../lib/types';
import { useStore } from '../lib/store';
import { Avatar, Chip, agentColor, cx } from './ui';
import { MarkdownText } from './MarkdownText';
import { AttachmentList } from './AttachmentView';
import { fmtDuration, fmtTime } from '../lib/format';
import { actorDisplayLabel, actorHandleLabel, dmSenderLabel, isSystemMessage } from '../lib/message-labels';

const AI_STATE_LABEL: Record<string, string> = {
  idle: '', composing: 'menyusun', thinking: 'berpikir', streaming: 'menulis',
  'tool-calling': 'menjalankan alat', complete: 'selesai', error: 'gagal',
};

function useElapsedSeconds(active: boolean, sinceIso: string): number {
  const [secs, setSecs] = useState(0);
  useEffect(() => {
    if (!active) return;
    const start = new Date(sinceIso).getTime();
    const tick = () => setSecs(Math.max(0, (Date.now() - start) / 1000));
    tick();
    const t = setInterval(tick, 200);
    return () => clearInterval(t);
  }, [active, sinceIso]);
  return secs;
}

function TraceRow({ trace, color }: { trace: ToolTrace; color: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="glass-flat rounded-md">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex min-h-9 w-full cursor-pointer items-center justify-between gap-2 px-3 py-2 text-left max-md:min-h-11"
      >
        <span className="flex min-w-0 items-center gap-2">
          {trace.status === 'running'
            ? <Loader2 size={14} className="shrink-0 animate-spin" style={{ color }} aria-hidden />
            : <Wrench size={14} className="shrink-0" style={{ color }} aria-hidden />}
          <span className="min-w-0 truncate font-mono text-mono-sm text-on-surface">
            {trace.title} <span className="text-on-surface-variant">{trace.target}</span>
            {trace.status === 'ok' && trace.detail ? <span className="text-on-surface-variant"> → {trace.detail.split('\n')[0].slice(0, 60)}</span> : null}
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-1.5">
          <span className="font-mono text-mono-sm text-on-surface-variant tnum">
            {trace.status === 'running' ? 'berjalan…' : trace.status === 'error' ? 'gagal' : fmtDuration(trace.durationMs)}
          </span>
          <ChevronDown size={14} className={cx('text-on-surface-variant transition-transform duration-[var(--motion-state)]', open && 'rotate-180')} aria-hidden />
        </span>
      </button>
      {open && trace.detail && (
        <p className="border-t border-outline-variant px-3 pt-1 pb-2 font-mono text-mono-sm break-words text-on-surface-variant">{trace.detail}</p>
      )}
    </div>
  );
}

/**
 * Banyak langkah aktivitas dilipat jadi satu tombol agar pesan asli tidak
 * tertimbun log. <=2 langkah tampil langsung; selebihnya satu tombol
 * "N langkah aktivitas" yang membuka daftarnya.
 */
export function TraceGroup({ traces, color }: { traces: ToolTrace[]; color: string }) {
  const [open, setOpen] = useState(false);
  if (traces.length <= 2) {
    return (
      <div className="space-y-1.5" aria-busy={traces.some((t) => t.status === 'running')}>
        {traces.map((t) => <TraceRow key={t.id} trace={t} color={color} />)}
      </div>
    );
  }
  const running = traces.some((t) => t.status === 'running');
  const failed = traces.filter((t) => t.status === 'error').length;
  return (
    <div className="glass-flat rounded-md">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex min-h-9 w-full cursor-pointer items-center justify-between gap-2 px-3 py-2 text-left max-md:min-h-11"
      >
        <span className="flex min-w-0 items-center gap-2">
          {running
            ? <Loader2 size={14} className="shrink-0 animate-spin" style={{ color }} aria-hidden />
            : <Wrench size={14} className="shrink-0" style={{ color }} aria-hidden />}
          <span className="font-mono text-mono-sm text-on-surface">
            {traces.length} langkah aktivitas
            {running ? <span className="text-on-surface-variant"> · berjalan…</span> : null}
            {failed > 0 ? <span className="text-error"> · {failed} gagal</span> : null}
          </span>
        </span>
        <ChevronDown size={14} className={cx('shrink-0 text-on-surface-variant transition-transform duration-[var(--motion-state)]', open && 'rotate-180')} aria-hidden />
      </button>
      {open && (
        <div className="space-y-1.5 border-t border-outline-variant p-2">
          {traces.map((t) => <TraceRow key={t.id} trace={t} color={color} />)}
        </div>
      )}
    </div>
  );
}

function TaskUpdateCard({ message }: { message: Message }) {
  const s = useStore();
  const task = message.taskId ? s.tasks.find((t) => t.id === message.taskId) : undefined;
  if (!task) return null;
  const owner = s.agentById(task.ownerId);
  const verifier = task.verifierId ? s.agentById(task.verifierId) : undefined;
  const ownerLabel = owner?.handle ?? (task.ownerId ? 'Agent terhapus' : '—');
  const verifierLabel = task.verifierId ? (verifier?.handle ?? 'Agent terhapus') : null;
  const chip =
    task.status === 'completed' ? <Chip tone="success"><Check size={12} aria-hidden /> Selesai</Chip> :
    task.status === 'failed' || task.status === 'rejected' ? <Chip tone="error">Gagal</Chip> :
    task.status === 'input_required' ? <Chip tone="warning">Butuh masukan</Chip> :
    task.status === 'working' ? <Chip tone="primary"><Loader2 size={12} aria-hidden /> Dikerjakan</Chip> :
    <Chip tone="neutral">Diajukan</Chip>;
  return (
    <button
      type="button"
      onClick={() => { s.setSelectedTaskId(task.id); s.setView('tasks'); }}
      className="flex w-full cursor-pointer flex-wrap items-center justify-between gap-3 glass-soft rounded-lg p-3 text-left transition-colors duration-[var(--motion-state)] hover:border-outline"
      aria-label={`Tugas: ${task.title}`}
    >
      <span className="flex min-w-0 items-center gap-3">
        <span className="flex h-7 w-7 shrink-0 items-center justify-center glass-flat rounded-md text-primary">
          <ClipboardList size={16} aria-hidden />
        </span>
        <span className="min-w-0">
          <span className="flex items-center gap-2">
            <span className="font-mono text-mono-sm text-on-surface-variant">{task.id.slice(0, 8).toUpperCase()}</span>
            <span className="truncate font-label text-label-lg text-on-surface">{task.title}</span>
          </span>
          <span className="block font-body text-body-sm text-on-surface-variant">
            Owner: {ownerLabel}{verifierLabel ? ` → Verifier: ${verifierLabel}` : ''} · {task.evidence.length} bukti terlampir
          </span>
        </span>
      </span>
      {chip}
    </button>
  );
}

/** True for agent [PASS] audit messages (new meta flag or legacy text). */
export function isPassMessage(m: Message, meId: string): boolean {
  return m.kind === 'chat' && !m.streaming && m.senderId !== meId && (m.pass === true || m.text.trim() === '[PASS]');
}

/** Compact dim line for one or more consecutive passes. */
export function PassGroupLine({ messages }: { messages: Message[] }) {
  const s = useStore();
  const names = messages.map((m) => s.agentById(m.senderId)?.displayName ?? 'Agent terhapus');
  const label = messages.length === 1 ? `${names[0]} melewati giliran` : `${messages.length} agent melewati giliran`;
  return (
    <div className="flex items-center justify-center gap-2 py-0.5" role="note" aria-label={label}>
      <span className="h-px flex-1 bg-outline-variant/60" aria-hidden />
      <span className="inline-flex items-center gap-1.5 px-2 font-label text-label-sm text-on-surface-variant">
        <SkipForward size={12} aria-hidden /> {label}
      </span>
      <span className="h-px flex-1 bg-outline-variant/60" aria-hidden />
    </div>
  );
}

export const MessageItem = memo(function MessageItem({
  message, onHandoff, hop, groupStart = true, groupEnd = true,
}: {
  message: Message;
  onHandoff: (m: Message) => void;
  hop?: number;
  /** Awal grup pengirim: avatar + nama ditampilkan. */
  groupStart?: boolean;
  /** Akhir grup pengirim: cap waktu grup ditampilkan. */
  groupEnd?: boolean;
}) {
  const s = useStore();
  const [copied, setCopied] = useState(false);
  const sender = s.agentById(message.senderId);
  const isMe = message.senderId === s.meId;
  const dmLabel = dmSenderLabel(message, s.meId, s.rooms.find((r) => r.id === message.roomId), sender);
  const isSystem = isSystemMessage(message);
  // Author may have been deleted: history stays readable with a fallback
  // label, and mention-based actions are hidden for the missing sender.
  // System messages (senderId 'system') are not deleted authors.
  const deletedAuthor = !sender && !isMe && !isSystem;
  const color = agentColor(sender);
  const stateLabel = sender && !isMe ? AI_STATE_LABEL[sender.aiState] : '';
  const elapsed = useElapsedSeconds(Boolean(message.streaming), message.createdAt);

  const copy = async () => {
    try { await navigator.clipboard.writeText(message.text); setCopied(true); setTimeout(() => setCopied(false), 1600); }
    catch { s.toast('Gagal menyalin ke clipboard.', 'error'); }
  };

  if (isPassMessage(message, s.meId)) {
    return <PassGroupLine messages={[message]} />;
  }

  // Pesan sistem hub (kind system/approval_request/memory_note/…)
  // tampil sebagai catatan tengah berlabel "Sistem", bukan bubble
  // agent berlabel "Agent terhapus".
  if (isSystem && message.kind !== 'error') {
    return (
      <div className="flex items-center justify-center gap-2 py-1" role="note">
        <span className="h-px flex-1 bg-outline-variant" aria-hidden />
        <span className="px-2 font-label text-label-sm text-on-surface-variant">
          <span className="font-medium text-on-surface">Sistem</span> · {message.text}
        </span>
        <span className="h-px flex-1 bg-outline-variant" aria-hidden />
      </div>
    );
  }

  if (message.kind === 'error') {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-error bg-error-container px-3 py-2" role="alert">
        <span className="flex min-w-0 items-center gap-2">
          <AlertCircle size={16} className="shrink-0 text-on-error-container" aria-hidden />
          <span className="min-w-0 truncate font-body text-body-sm text-on-error-container">
            {isSystem && <span className="font-medium">Sistem · </span>}
            {message.errorId && <span className="font-mono text-mono-sm font-medium">{message.errorId}</span>}
            {message.errorId ? ' · ' : ''}{message.text}
          </span>
        </span>
        {sender && !isMe && (
          <button
            type="button"
            onClick={() => void s.sendMessage(`@${sender.handle.slice(1)} ulangi jawaban terakhir`)}
            className="cursor-pointer rounded-xs border border-outline-variant bg-surface px-2 py-1 font-label text-label-sm text-on-surface hover:bg-surface-container max-md:min-h-10 max-md:px-3"
          >
            Coba Lagi
          </button>
        )}
      </div>
    );
  }

  if (message.kind === 'task_update' && message.taskId && s.tasks.some((t) => t.id === message.taskId)) {
    return <TaskUpdateCard message={message} />;
  }

  // Pesan sendiri: gelembung rata kanan warna aksen. Tanpa avatar/nama
  // (sudah jelas pengirimnya); cap waktu + status kirim di akhir grup.
  if (isMe) {
    const sourceMsg = message.kind === 'handoff' && message.replyTo
      ? s.messages.find((m) => m.id === message.replyTo)
      : undefined;
    const showMeta = groupEnd || message.sendState === 'queued' || message.sendState === 'failed';
    return (
      <div className="flex flex-col items-end" style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 64px' }}>
        <article
          aria-label="Pesan Anda"
          className={cx(
            'bubble-own max-w-[82%] rounded-2xl px-3.5 py-2.5 shadow-[var(--shadow-card)] md:max-w-[70%]',
            groupStart && 'rounded-tr-md',
            groupEnd && 'rounded-br-md',
          )}
        >
          {sourceMsg && (
            <p className="mb-1 truncate font-body text-body-sm opacity-80">
              dari pesan: {sourceMsg.text.slice(0, 120)}{sourceMsg.text.length > 120 ? '…' : ''}
            </p>
          )}
          {message.scheduleName && (
            <p className="mb-1 flex items-center gap-1 font-label text-label-sm opacity-80">
              <CalendarClock size={12} aria-hidden /> Jadwal: {message.scheduleName}
            </p>
          )}
          <MarkdownText text={message.text} />
          <AttachmentList attachments={message.attachments} />
        </article>
        {showMeta && (
          <p className="mt-1 flex items-center gap-1.5 pr-1 font-mono text-mono-sm text-on-surface-variant">
            <span className="tnum">{fmtTime(message.createdAt)}</span>
            {message.sendState === 'queued' && <span className="font-label">· Antre terkirim</span>}
            {message.sendState === 'failed' && <span className="font-label text-error">· Gagal terkirim</span>}
            {message.sendState === 'sent' && (
              <span className="inline-flex items-center gap-0.5 font-label"><Check size={12} aria-hidden /> Terkirim</span>
            )}
          </p>
        )}
      </div>
    );
  }

  const traceActive = message.streaming || sender?.aiState === 'tool-calling';
  const handoffTarget = message.handoffTo ? s.agentById(message.handoffTo) : undefined;
  const handoffSource = message.kind === 'handoff' && message.replyTo
    ? s.messages.find((m) => m.id === message.replyTo)
    : undefined;
  const isAgentSender = Boolean(sender && sender.kind !== 'human');
  const senderName = dmLabel ?? actorDisplayLabel(message.senderId, sender);

  // Pesan lawan bicara: gelembung rata kiri warna netral; avatar + nama
  // hanya di awal grup, cap waktu di akhir grup. Agent dibedakan oleh
  // nama berwarna + handle + jejak alat; manusia nama polos.
  return (
    <div
      className="flex items-start gap-2.5"
      style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 96px' }}
    >
      {groupStart ? (
        dmLabel && !sender ? (
          <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary-container font-label text-label-lg text-on-primary-container" aria-hidden>
            {dmLabel.trim().charAt(0).toUpperCase() || '?'}
          </span>
        ) : (
          <Avatar agent={sender} size={32} />
        )
      ) : (
        <span className="w-8 shrink-0" aria-hidden />
      )}
      <div className="flex min-w-0 flex-1 flex-col items-start">
        {groupStart && (
          <p className="mb-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 pl-1">
            <span
              className={cx('font-label text-label-lg', !isAgentSender && 'text-on-surface')}
              style={isAgentSender ? { color } : undefined}
            >
              {senderName}
            </span>
            {isAgentSender && sender && (
              <span className="font-mono text-mono-sm text-on-surface-variant">{sender.handle}</span>
            )}
            {deletedAuthor && !dmLabel && <span className="font-label text-label-sm text-on-surface-variant">(agent terhapus)</span>}
            {message.scheduleName && (
              <span className="inline-flex items-center gap-1 font-label text-label-sm text-on-surface-variant">
                <CalendarClock size={12} aria-hidden /> Jadwal: {message.scheduleName}
              </span>
            )}
          </p>
        )}

        {message.toolTraces && message.toolTraces.length > 0 && (
          <div className="mb-1.5 w-full max-w-[82%] md:max-w-[70%]">
            <TraceGroup traces={message.toolTraces} color={color} />
          </div>
        )}

        <article
          aria-label={`Pesan dari ${senderName}`}
          className={cx(
            'max-w-[82%] rounded-2xl bg-surface-container px-3.5 py-2.5 md:max-w-[70%]',
            groupStart && 'rounded-tl-md',
            groupEnd && 'rounded-bl-md',
            isAgentSender && 'border-l-2',
          )}
          style={isAgentSender ? { borderLeftColor: `color-mix(in srgb, ${color} ${traceActive ? 100 : 35}%, transparent)` } : undefined}
        >
          {message.text && (
            <div aria-live={message.streaming ? 'polite' : undefined}>
              <MarkdownText text={message.text} />
              {message.streaming && <span className="stream-caret" aria-hidden />}
            </div>
          )}
          <AttachmentList attachments={message.attachments} />
          {message.streaming && !message.text && (
            <p className="flex items-center gap-2 font-body text-body-sm text-on-surface-variant" role="status">
              <span className="pulse-dot inline-block h-2 w-2 rounded-full" style={{ background: color }} aria-hidden />
              {senderName} sedang {stateLabel || 'bekerja'}…
            </p>
          )}
          {handoffSource && (
            <p className="mt-1 truncate font-body text-body-sm text-on-surface-variant">
              dari pesan: {handoffSource.text.slice(0, 120)}{handoffSource.text.length > 120 ? '…' : ''}
            </p>
          )}
          {message.kind === 'handoff' && message.handoffTo && (
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 glass-flat rounded-md px-3 py-2">
              <span className="flex min-w-0 items-center gap-2">
                {hop != null && (
                  <span className="rounded-xs bg-surface-container px-1.5 py-0.5 font-mono text-mono-sm text-on-surface-variant">Hop #{hop}</span>
                )}
                <span className="font-mono text-mono-sm font-medium" style={{ color }}>{actorHandleLabel(message.senderId, sender)}</span>
                <ArrowRight size={14} className="shrink-0 text-on-surface-variant" aria-hidden />
                <span className="font-mono text-mono-sm font-medium" style={{ color: agentColor(handoffTarget) }}>{actorHandleLabel(message.handoffTo ?? '', handoffTarget)}</span>
                <span className="truncate font-body text-body-sm text-on-surface-variant">Intent: Handoff</span>
              </span>
              <Chip tone="success"><Check size={12} aria-hidden /> Diterima</Chip>
            </div>
          )}
        </article>

        {(groupEnd || message.streaming) && (
          <p className="mt-1 flex items-center gap-2 pl-1 font-mono text-mono-sm text-on-surface-variant">
            <span className="tnum">{fmtTime(message.createdAt)}</span>
            {message.streaming && (
              <span className="inline-flex items-center gap-1.5 text-primary" role="status">
                <Loader2 size={13} className="animate-spin" aria-hidden />
                <span className="tnum">
                  {stateLabel ? `${stateLabel.charAt(0).toUpperCase()}${stateLabel.slice(1)}` : 'Menulis'} · {elapsed.toFixed(1).replace('.', ',')} dtk
                </span>
              </span>
            )}
          </p>
        )}

        {!message.streaming && message.text && (
          <div className="mt-0.5 flex flex-wrap items-center gap-1 opacity-0 transition-opacity duration-[var(--motion-state)] focus-within:opacity-100 hover:opacity-100 max-md:opacity-100">
            <button type="button" onClick={copy} aria-label="Salin pesan" className="inline-flex cursor-pointer items-center gap-1 rounded-xs px-2 py-1 font-label text-label-sm text-on-surface-variant hover:bg-surface-container hover:text-on-surface max-md:min-h-10 max-md:px-2.5">
              {copied ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />} {copied ? 'Tersalin' : 'Salin'}
            </button>
            {sender && isAgentSender && (
              <>
                <button type="button" onClick={() => void s.sendMessage(`@${sender.handle.slice(1)} ulangi jawaban terakhir`)} aria-label="Coba ulang jawaban" className="inline-flex cursor-pointer items-center gap-1 rounded-xs px-2 py-1 font-label text-label-sm text-on-surface-variant hover:bg-surface-container hover:text-on-surface max-md:min-h-10 max-md:px-2.5">
                  <RotateCcw size={14} aria-hidden /> Coba Ulang
                </button>
                <button type="button" onClick={() => void s.sendMessage(`@${sender.handle.slice(1)} buat variasi jawaban lain`)} aria-label="Buat variasi jawaban" className="inline-flex cursor-pointer items-center gap-1 rounded-xs px-2 py-1 font-label text-label-sm text-on-surface-variant hover:bg-surface-container hover:text-on-surface max-md:min-h-10 max-md:px-2.5">
                  <Shuffle size={14} aria-hidden /> Buat Variasi
                </button>
                <button type="button" onClick={() => void s.sendMessage(`@${sender.handle.slice(1)} lanjutkan`)} aria-label="Lanjutkan jawaban" className="inline-flex cursor-pointer items-center gap-1 rounded-xs px-2 py-1 font-label text-label-sm text-on-surface-variant hover:bg-surface-container hover:text-on-surface max-md:min-h-10 max-md:px-2.5">
                  <Play size={14} aria-hidden /> Lanjutkan
                </button>
              </>
            )}
            {isAgentSender && (
              <button type="button" onClick={() => onHandoff(message)} aria-label="Handoff ke agent lain" className="inline-flex cursor-pointer items-center gap-1 rounded-xs px-2 py-1 font-label text-label-sm text-on-surface-variant hover:bg-surface-container hover:text-on-surface max-md:min-h-10 max-md:px-2.5">
                <ArrowRightLeft size={14} aria-hidden /> Handoff
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
});
