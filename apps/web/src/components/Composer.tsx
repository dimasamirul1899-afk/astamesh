import { useEffect, useMemo, useRef, useState } from 'react';
import { Clapperboard, ImagePlus, Loader2, Paperclip, Plus, Send, Square, Volume2, X } from 'lucide-react';
import { useStore } from '../lib/store';
import { composerKeyAction } from '../lib/composerKeys';
import { Avatar, Button, StatusDot, cx } from './ui';
import { fmtSize } from './AttachmentView';

const MAX_FILE_BYTES = 25 * 1024 * 1024;
type GenKind = 'image' | 'voice' | 'video';

// Tinggi maksimum textarea: ±6 baris, sesudah itu scroll internal.
const TEXTAREA_MAX_HEIGHT = 144;

export function Composer() {
  const s = useStore();
  const [text, setText] = useState('');
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionIdx, setMentionIdx] = useState(0);
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const [menuOpen, setMenuOpen] = useState(false);
  const [genKind, setGenKind] = useState<GenKind | null>(null);
  const [genPrompt, setGenPrompt] = useState('');
  const [genBusy, setGenBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const room = s.rooms.find((r) => r.id === s.activeRoomId);
  const isDm = room?.kind === 'dm';
  const dmReadOnly = isDm && room?.dmCanSend === false;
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

  const addFiles = (files: FileList | File[]) => {
    const accepted: File[] = [];
    for (const f of Array.from(files)) {
      if (f.size > MAX_FILE_BYTES) {
        s.toast(`"${f.name}" melebihi batas 25MB.`, 'error');
      } else {
        accepted.push(f);
      }
    }
    if (accepted.length) setPendingFiles((prev) => [...prev, ...accepted].slice(0, 8));
  };

  const submit = async () => {
    if (sending) return;
    if (!text.trim() && pendingFiles.length === 0) return;
    const value = text;
    const files = pendingFiles;
    setSending(true);
    try {
      window.dispatchEvent(new CustomEvent('astamesh:own-send'));
      if (files.length > 0) {
        await s.sendMessageWithFiles(value, files);
        setPendingFiles([]);
        changeText('');
      } else {
        changeText('');
        await s.sendMessage(value);
      }
      setMentionQuery(null);
      if (taRef.current) taRef.current.style.height = 'auto';
    } catch {
      // Toast sudah ditampilkan store; berkas & teks dipertahankan.
    } finally {
      setSending(false);
    }
  };

  const runGenerate = async () => {
    if (!genKind || !genPrompt.trim() || !s.activeRoomId || genBusy) return;
    setGenBusy(true);
    try {
      const r = await s.client.generateMedia(s.activeRoomId, genKind, genPrompt.trim());
      window.dispatchEvent(new CustomEvent('astamesh:own-send'));
      s.toast(
        r.status === 'processing'
          ? 'Video sedang dibuat; hasil muncul di ruang ini bila selesai.'
          : 'Media selesai dibuat.',
        'info',
      );
      setGenKind(null);
      setGenPrompt('');
    } catch (err) {
      s.toast((err as { message?: string }).message ?? 'Generate gagal.', 'error');
    } finally {
      setGenBusy(false);
    }
  };

  if (dmReadOnly) {
    return (
      <div className="shrink-0 px-4 pt-2 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-6 lg:px-8">
        <div className="chat-column">
          <p className="rounded-lg border border-outline-variant bg-surface-container px-4 py-3 text-center font-body text-body-sm text-on-surface-variant" role="note">
            Kalian tidak lagi berteman. Riwayat tetap bisa dibaca, tetapi pesan baru tidak bisa dikirim.
          </p>
        </div>
      </div>
    );
  }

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

        {genKind && (
          <div className="mb-2 flex items-center gap-2 glass-card rounded-lg p-2" role="group" aria-label="Generate media">
            {genKind === 'image' ? <ImagePlus size={16} aria-hidden /> : genKind === 'voice' ? <Volume2 size={16} aria-hidden /> : <Clapperboard size={16} aria-hidden />}
            <input
              value={genPrompt}
              onChange={(e) => setGenPrompt(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void runGenerate(); } if (e.key === 'Escape') setGenKind(null); }}
              placeholder={genKind === 'voice' ? 'Teks yang akan diucapkan…' : 'Prompt gambar/video…'}
              aria-label={genKind === 'voice' ? 'Teks suara' : 'Prompt media'}
              className="min-w-0 flex-1 border-0 bg-transparent font-body text-body-md text-on-surface outline-none placeholder:text-on-surface-variant"
              autoFocus
            />
            <Button variant="primary" size="sm" onClick={() => void runGenerate()} disabled={!genPrompt.trim() || genBusy}>
              {genBusy ? <Loader2 size={14} className="animate-spin" aria-hidden /> : null} Buat
            </Button>
            <button type="button" aria-label="Batal generate" className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-sm text-on-surface-variant hover:bg-surface-container max-md:h-11 max-md:w-11" onClick={() => setGenKind(null)}>
              <X size={15} aria-hidden />
            </button>
          </div>
        )}

        {pendingFiles.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-1.5" aria-label="Berkas siap kirim">
            {pendingFiles.map((f, i) => (
              <span key={`${f.name}-${i}`} className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-outline-variant bg-surface-container px-2 py-1 font-label text-label-sm text-on-surface">
                <Paperclip size={12} aria-hidden className="shrink-0" />
                <span className="max-w-40 truncate">{f.name}</span>
                <span className="text-on-surface-variant">{fmtSize(f.size)}</span>
                <button type="button" aria-label={`Hapus ${f.name}`} className="cursor-pointer text-on-surface-variant hover:text-on-surface" onClick={() => setPendingFiles((prev) => prev.filter((_, j) => j !== i))}>
                  <X size={12} aria-hidden />
                </button>
              </span>
            ))}
          </div>
        )}

        <div
          className={cx('flex items-end gap-1.5 glass-panel rounded-lg p-2 transition-colors duration-[var(--motion-state)] focus-within:border-primary', dragOver && 'border-primary bg-primary-container/20')}
          onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => { e.preventDefault(); setDragOver(false); addFiles(e.dataTransfer.files); }}
        >
          <div className="relative shrink-0">
            <button type="button" aria-label="Lampirkan berkas atau generate media" aria-expanded={menuOpen} title="Lampirkan berkas atau generate media" className="flex h-10 w-10 cursor-pointer items-center justify-center rounded-sm text-on-surface-variant hover:bg-surface-container hover:text-on-surface max-md:h-11 max-md:w-11" onClick={() => setMenuOpen((v) => !v)}>
              <Plus size={18} aria-hidden />
            </button>
            {menuOpen && (
              <div className="pop-enter absolute bottom-full left-0 z-20 mb-2 w-56 glass-card rounded-lg p-1.5 shadow-overlay" role="menu" aria-label="Menu lampiran">
                <button type="button" role="menuitem" className="flex min-h-10 w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-left font-body text-body-sm text-on-surface hover:bg-surface-container" onClick={() => { setMenuOpen(false); fileRef.current?.click(); }}>
                  <Paperclip size={15} aria-hidden /> Lampirkan berkas
                </button>
                {!isDm && (
                  <>
                    <button type="button" role="menuitem" className="flex min-h-10 w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-left font-body text-body-sm text-on-surface hover:bg-surface-container" onClick={() => { setMenuOpen(false); setGenKind('image'); }}>
                      <ImagePlus size={15} aria-hidden /> Generate gambar
                    </button>
                    <button type="button" role="menuitem" className="flex min-h-10 w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-left font-body text-body-sm text-on-surface hover:bg-surface-container" onClick={() => { setMenuOpen(false); setGenKind('voice'); }}>
                      <Volume2 size={15} aria-hidden /> Generate suara
                    </button>
                    <button type="button" role="menuitem" className="flex min-h-10 w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-left font-body text-body-sm text-on-surface hover:bg-surface-container" onClick={() => { setMenuOpen(false); setGenKind('video'); }}>
                      <Clapperboard size={15} aria-hidden /> Generate video
                    </button>
                    <p className="px-2 py-1 font-label text-label-sm text-on-surface-variant">Generate memakai provider media workspace (Pengaturan → Media).</p>
                  </>
                )}
              </div>
            )}
          </div>
          <input
            ref={fileRef}
            type="file"
            multiple
            className="hidden"
            aria-label="Pilih berkas untuk dilampirkan"
            onChange={(e) => { if (e.target.files) addFiles(e.target.files); e.target.value = ''; }}
          />
          <label className="sr-only" htmlFor="composer">Tulis pesan ke ruang {room?.name ?? ''}</label>
          <textarea
            id="composer"
            ref={taRef}
            value={text}
            rows={1}
            placeholder={isDm ? 'Tulis pesan ke temanmu…' : 'Tulis pesan atau ketik @ untuk memanggil agen...'}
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
            onPaste={(e) => {
              const files = Array.from(e.clipboardData.files);
              if (files.length > 0) { e.preventDefault(); addFiles(files); }
            }}
          />
          {streaming ? (
            <Button variant="danger" size="sm" className="shrink-0" onClick={() => void s.client.stopRun(s.activeRoomId ?? '').catch((err: { message?: string; errorId?: string }) => s.toast(err.message ?? 'Gagal menghentikan run.', 'error', err.errorId))} aria-label="Hentikan agent yang sedang menulis">
              <Square size={13} fill="currentColor" aria-hidden /> Hentikan
            </Button>
          ) : (
            <Button variant="primary" size="sm" className="shrink-0" onClick={() => void submit()} disabled={(!text.trim() && pendingFiles.length === 0) || sending} aria-label="Kirim pesan" title="Kirim (Enter)">
              {sending ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <>Kirim <Send size={14} aria-hidden /></>}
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
