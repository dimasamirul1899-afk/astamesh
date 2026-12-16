import { useEffect, useMemo, useRef, useState } from 'react';
import { Plus, Send, Square } from 'lucide-react';
import { useStore } from '../lib/store';
import { composerKeyAction } from '../lib/composerKeys';
import { Avatar, Button, StatusDot, cx } from './ui';

// Tinggi maksimum textarea: ±6 baris, sesudah itu scroll internal.
const TEXTAREA_MAX_HEIGHT = 144;

export function Composer() {
  const s = useStore();
  const [text, setText] = useState('');
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionIdx, setMentionIdx] = useState(0);
  const taRef = useRef<HTMLTextAreaElement>(null);

  const room = s.rooms.find((r) => r.id === s.activeRoomId);
  const growTextarea = () => {
    const el = taRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, TEXTAREA_MAX_HEIGHT)}px`;
  };
  // B07: teks composer adalah draf ruang aktif — berpindah ruang memuat
  // draf ruang tujuan, kembali memulihkan draf ruang asal.
  useEffect(() => {
    if (!s.activeRoomId) return;
    setText(s.getDraft(s.activeRoomId).text);
    setMentionQuery(null);
    setMentionIdx(0);
    requestAnimationFrame(growTextarea);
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
    if (taRef.current) taRef.current.style.height = 'auto';
    // Beri tahu daftar pesan: kiriman lokal selalu dibawa ke bawah.
    window.dispatchEvent(new CustomEvent('astamesh:own-send'));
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

        <div className="flex items-end gap-1.5 glass-panel rounded-lg p-2 transition-colors duration-[var(--motion-state)] focus-within:border-primary">
          <button type="button" aria-label="Lampirkan berkas atau konteks" title="Lampirkan berkas atau konteks" className="flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-sm text-on-surface-variant hover:bg-surface-container hover:text-on-surface max-md:h-11 max-md:w-11" onClick={() => s.toast('Lampiran berkas masuk fase berikutnya.', 'info')}>
            <Plus size={18} aria-hidden />
          </button>
          <label className="sr-only" htmlFor="composer">Tulis pesan ke ruang {room?.name ?? ''}</label>
          <textarea
            id="composer"
            ref={taRef}
            value={text}
            rows={1}
            placeholder="Tulis pesan atau ketik @ untuk memanggil agen..."
            className="max-h-36 min-h-10 min-w-0 flex-1 resize-none border-0 bg-transparent px-1 py-2 font-body text-body-md text-on-surface outline-none placeholder:text-on-surface-variant focus:ring-0"
            onChange={(e) => { changeText(e.target.value); updateMention(e.target.value, e.target.selectionStart); }}
            onKeyDown={(e) => {
              const action = composerKeyAction(
                { key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode },
                mentionMatches.length > 0,
              );
              if (action === 'mention-next') { e.preventDefault(); setMentionIdx((mentionIdx + 1) % mentionMatches.length); }
              else if (action === 'mention-prev') { e.preventDefault(); setMentionIdx((mentionIdx - 1 + mentionMatches.length) % mentionMatches.length); }
              else if (action === 'pick-mention') { e.preventDefault(); pickMention(mentionMatches[mentionIdx].handle); }
              else if (action === 'mention-close') setMentionQuery(null);
              else if (action === 'send') { e.preventDefault(); void submit(); }
              // 'newline' (Shift+Enter) dan 'none' dibiarkan ke perilaku bawaan textarea.
            }}
            onInput={growTextarea}
          />
          {streaming ? (
            <Button variant="danger" size="sm" className="shrink-0" onClick={() => void s.client.stopRun(s.activeRoomId ?? '').catch((err: { message?: string; errorId?: string }) => s.toast(err.message ?? 'Gagal menghentikan run.', 'error', err.errorId))} aria-label="Hentikan agent yang sedang menulis">
              <Square size={13} fill="currentColor" aria-hidden /> Hentikan
            </Button>
          ) : (
            <Button variant="primary" size="sm" className="shrink-0" onClick={() => void submit()} disabled={!text.trim()} aria-label="Kirim pesan" title="Kirim (Enter)">
              Kirim <Send size={14} aria-hidden />
            </Button>
          )}
        </div>
        {s.queuedCount > 0 && (
          <p className="mt-1.5 px-1 font-label text-label-sm text-on-surface-variant" role="status">
            {s.queuedCount} pesan menunggu koneksi
          </p>
        )}
      </div>
      <span className="sr-only">Pengguna saat ini: {s.meId}</span>
    </div>
  );
}
