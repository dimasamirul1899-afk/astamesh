import { useEffect, useMemo, useRef, useState } from 'react';
import { Paperclip, Send, Square } from 'lucide-react';
import { useStore } from '../lib/store';
import { Avatar, Button, StatusDot, cx } from './ui';

export function Composer() {
  const s = useStore();
  const [text, setText] = useState('');
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionIdx, setMentionIdx] = useState(0);
  const taRef = useRef<HTMLTextAreaElement>(null);

  const room = s.rooms.find((r) => r.id === s.activeRoomId);
  // B07: teks composer adalah draf ruang aktif — berpindah ruang memuat
  // draf ruang tujuan, kembali memulihkan draf ruang asal.
  useEffect(() => {
    if (!s.activeRoomId) return;
    setText(s.getDraft(s.activeRoomId).text);
    setMentionQuery(null);
    setMentionIdx(0);
    if (taRef.current) taRef.current.style.height = 'auto';
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.activeRoomId, s.draftTick]);
  const changeText = (value: string) => {
    setText(value);
    if (s.activeRoomId) s.setDraft(s.activeRoomId, value);
  };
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
    changeText(next);
    setMentionQuery(null);
    requestAnimationFrame(() => { ta.focus(); ta.setSelectionRange(before.length, before.length); });
  };

  const submit = async () => {
    if (!text.trim()) return;
    const value = text;
    changeText('');
    setMentionQuery(null);
    await s.sendMessage(value);
  };

  return (
    <div className="shrink-0 px-4 pt-2 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-6 lg:px-8">
      <div className="chat-column relative">
        {mentionMatches.length > 0 && (
          <div className="pop-enter absolute bottom-full left-0 z-20 mb-2 w-full max-w-80 glass-card rounded-lg p-1.5 shadow-overlay" role="listbox" aria-label="Saran mention agen">
            <div className="px-2 py-1">
              <span className="font-label text-label-sm text-on-surface-variant">Panggil Agen</span>
            </div>
            {mentionMatches.map((a, i) => (
              <button
                key={a.id}
                type="button"
                role="option"
                aria-selected={i === mentionIdx}
                onMouseDown={(e) => { e.preventDefault(); pickMention(a.handle); }}
                onMouseEnter={() => setMentionIdx(i)}
                className={cx(
                  'flex min-h-10 w-full cursor-pointer items-center justify-between gap-2 rounded-sm px-2 py-1.5 text-left',
                  i === mentionIdx ? 'bg-primary-container text-on-primary-container' : 'text-on-surface hover:bg-surface-container',
                )}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <Avatar agent={a} size={20} />
                  <span className="font-mono text-mono-sm font-medium">{a.handle}</span>
                  <span className="truncate font-body text-body-sm">{a.displayName}</span>
                </span>
                <StatusDot status={a.status} />
              </button>
            ))}
          </div>
        )}

        <div className="flex flex-col gap-2 glass-panel rounded-lg p-3 transition-colors duration-[var(--motion-state)] focus-within:border-primary">
          <label className="sr-only" htmlFor="composer">Tulis pesan ke ruang {room?.name ?? ''}</label>
          <textarea
            id="composer"
            ref={taRef}
            value={text}
            rows={2}
            placeholder="Tulis pesan atau ketik @ untuk memanggil agen..."
            className="max-h-48 min-h-10 w-full resize-none border-0 bg-transparent p-0 font-body text-body-md text-on-surface outline-none placeholder:text-on-surface-variant focus:ring-0"
            onChange={(e) => { changeText(e.target.value); updateMention(e.target.value, e.target.selectionStart); }}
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
          <div className="flex items-center justify-between gap-2 border-t border-outline-variant pt-1">
            <div className="flex min-w-0 items-center gap-1">
              <button type="button" aria-label="Lampirkan berkas atau konteks" className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-sm text-on-surface-variant hover:bg-surface-container hover:text-on-surface max-md:h-11 max-md:w-11" onClick={() => s.toast('Lampiran berkas masuk fase berikutnya.', 'info')}>
                <Paperclip size={16} aria-hidden />
              </button>
              <span className="truncate font-label text-label-sm text-on-surface-variant">
                {s.queuedCount > 0 ? `${s.queuedCount} pesan menunggu koneksi` : <span className="max-sm:hidden">Sebut agent dengan @ agar agent tertentu yang menjawab</span>}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <span className="hidden font-mono text-mono-sm text-on-surface-variant md:inline [@media(pointer:coarse)]:hidden">Ctrl+Enter</span>
              {streaming ? (
                <Button variant="danger" size="sm" onClick={() => void s.client.stopRun(s.activeRoomId ?? '').catch((err: { message?: string; errorId?: string }) => s.toast(err.message ?? 'Gagal menghentikan run.', 'error', err.errorId))} aria-label="Hentikan agent yang sedang menulis">
                  <Square size={13} fill="currentColor" aria-hidden /> Hentikan
                </Button>
              ) : (
                <Button variant="primary" size="sm" onClick={() => void submit()} disabled={!text.trim()} aria-label="Kirim pesan">
                  Kirim <Send size={14} aria-hidden />
                </Button>
              )}
            </div>
          </div>
        </div>
      </div>
      <span className="sr-only">Pengguna saat ini: {s.meId}</span>
    </div>
  );
}
