import { useMemo, useRef, useState } from 'react';
import { Paperclip, SendHorizonal, Square } from 'lucide-react';
import { useStore } from '../lib/store';
import { Avatar, Button, cx } from './ui';

export function Composer() {
  const s = useStore();
  const [text, setText] = useState('');
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionIdx, setMentionIdx] = useState(0);
  const taRef = useRef<HTMLTextAreaElement>(null);

  const room = s.rooms.find((r) => r.id === s.activeRoomId);
  const streaming = s.messages.some((m) => m.roomId === s.activeRoomId && m.streaming);
  const members = useMemo(
    () => s.agents.filter((a) => a.kind !== 'human' && room?.memberIds.includes(a.id)),
    [s.agents, room],
  );
  const mentionMatches = useMemo(() => {
    if (mentionQuery == null) return [];
    return members.filter((a) => a.handle.slice(1).startsWith(mentionQuery.toLowerCase())).slice(0, 6);
  }, [mentionQuery, members]);

  const updateMention = (value: string, caret: number) => {
    const before = value.slice(0, caret);
    const m = before.match(/@([a-z0-9_-]*)$/i);
    if (m) { setMentionQuery(m[1]); setMentionIdx(0); } else setMentionQuery(null);
  };

  const pickMention = (handle: string) => {
    const ta = taRef.current;
    if (!ta) return;
    const caret = ta.selectionStart;
    const before = text.slice(0, caret).replace(/@([a-z0-9_-]*)$/i, `${handle} `);
    const next = before + text.slice(caret);
    setText(next);
    setMentionQuery(null);
    requestAnimationFrame(() => { ta.focus(); ta.setSelectionRange(before.length, before.length); });
  };

  const submit = async () => {
    if (!text.trim()) return;
    const value = text;
    setText('');
    setMentionQuery(null);
    await s.sendMessage(value);
  };

  return (
    <div className="relative shrink-0 border-t border-line bg-raised px-3 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-4">
      {mentionMatches.length > 0 && (
        <div className="pop-enter absolute right-4 bottom-full left-4 z-20 mb-2 max-w-md rounded-[var(--radius-popover)] bg-overlay p-1.5 shadow-overlay sm:left-6" role="listbox" aria-label="Pilih agent untuk disebut">
          {mentionMatches.map((a, i) => (
            <button
              key={a.id}
              type="button"
              role="option"
              aria-selected={i === mentionIdx}
              onMouseDown={(e) => { e.preventDefault(); pickMention(a.handle); }}
              onMouseEnter={() => setMentionIdx(i)}
              className={cx('flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-[var(--radius-button)] px-2 text-left', i === mentionIdx ? 'bg-accent-tint' : '')}
            >
              <Avatar agent={a} size={26} />
              <span className="flex-1">
                <span className="block text-sm font-medium">{a.displayName}</span>
                <span className="block text-xs text-ink-3">{a.handle} · {a.card.skills.slice(0, 2).join(', ')}</span>
              </span>
            </button>
          ))}
        </div>
      )}

      <div className="mx-auto max-w-[820px]">
        <label className="sr-only" htmlFor="composer">Tulis pesan ke room</label>
        <div className="flex items-end gap-2 rounded-[var(--radius-card)] bg-sunken p-2 shadow-[inset_0_0_0_1px_var(--border-hairline)] focus-within:shadow-[inset_0_0_0_1px_var(--border-strong)]">
          <button type="button" aria-label="Lampirkan berkas" className="flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-button)] text-ink-2 hover:bg-hover hover:text-ink" onClick={() => s.toast('Lampiran berkas masuk fase berikutnya.', 'info')}>
            <Paperclip size={17} aria-hidden />
          </button>
          <textarea
            id="composer"
            ref={taRef}
            value={text}
            rows={1}
            placeholder="Tulis pesan… sebut agent dengan @, contoh @ravel cek tunnel"
            className="max-h-48 min-h-10 flex-1 resize-none bg-transparent px-1 py-2 text-base outline-none placeholder:text-ink-3"
            onChange={(e) => { setText(e.target.value); updateMention(e.target.value, e.target.selectionStart); }}
            onKeyDown={(e) => {
              if (mentionMatches.length > 0) {
                if (e.key === 'ArrowDown') { e.preventDefault(); setMentionIdx((mentionIdx + 1) % mentionMatches.length); return; }
                if (e.key === 'ArrowUp') { e.preventDefault(); setMentionIdx((mentionIdx - 1 + mentionMatches.length) % mentionMatches.length); return; }
                if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pickMention(mentionMatches[mentionIdx].handle); return; }
                if (e.key === 'Escape') { setMentionQuery(null); return; }
              }
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void submit(); }
            }}
            onInput={(e) => {
              const el = e.currentTarget;
              el.style.height = 'auto';
              el.style.height = `${Math.min(el.scrollHeight, 192)}px`;
            }}
          />
          {streaming ? (
            <Button variant="danger" onClick={() => void s.client.stopRun(s.activeRoomId ?? '').catch((err: { message?: string; errorId?: string }) => s.toast(err.message ?? 'Gagal menghentikan run.', 'error', err.errorId))} aria-label="Hentikan agent yang sedang menulis">
              <Square size={14} aria-hidden /> Stop
            </Button>
          ) : (
            <Button variant="primary" onClick={() => void submit()} disabled={!text.trim()} aria-label="Kirim pesan">
              <SendHorizonal size={15} aria-hidden /> Kirim
            </Button>
          )}
        </div>
        <p className="mt-1.5 flex items-center justify-between text-xs text-ink-3">
          <span>Ctrl/Cmd+Enter untuk kirim · @ untuk menyebut agent</span>
          {s.queuedCount > 0 && <span className="tnum">{s.queuedCount} pesan menunggu koneksi</span>}
        </p>
      </div>
      <span className="sr-only">Pengguna saat ini: {s.meId}</span>
    </div>
  );
}
