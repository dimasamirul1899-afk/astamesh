import { useEffect, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Sparkles } from 'lucide-react';
import { useStore } from '../lib/store';
import { Avatar, Button, Field, inputCls } from './ui';

export function CreateRoomDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const s = useStore();
  const setOpen = onOpenChange;
  const [name, setName] = useState('');
  const [topic, setTopic] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [presetBusy, setPresetBusy] = useState(false);
  const [museAgentIds, setMuseAgentIds] = useState<string[] | null>(null);
  const candidates = s.agents.filter((a) => a.kind !== 'human');

  const toggle = (id: string) => setPicked((p) => {
    const next = new Set(p);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  // Preset "Diskusi Muse": room gabungan berisi semua agent Sesi Muse
  // milik user yang akunnya terhubung. Daftar akun Muse bersifat
  // per-user, jadi agent yang accountId-nya ada di daftar terhubung
  // pasti milik user ini.
  useEffect(() => {
    if (!open) return;
    let alive = true;
    s.client.listMuseAccounts()
      .then((accounts) => {
        if (!alive) return;
        const connected = new Set(accounts.filter((a) => a.status === 'connected').map((a) => a.id));
        setMuseAgentIds(
          s.agents
            .filter((a) => a.brainType === 'muse-session' && a.museAccountId && connected.has(a.museAccountId))
            .map((a) => a.id),
        );
      })
      .catch(() => { if (alive) setMuseAgentIds([]); });
    return () => { alive = false; };
  }, [open, s.client, s.agents]);

  const openDiscussion = async () => {
    const existing = s.rooms.find((r) => r.name === 'Diskusi Muse');
    if (existing) {
      setOpen(false);
      s.setActiveRoomId(existing.id);
      return;
    }
    if (!museAgentIds || museAgentIds.length === 0) return;
    setPresetBusy(true);
    try {
      const room = await s.client.createRoom('Diskusi Muse', 'Diskusi antar agent Sesi Muse', museAgentIds);
      s.toast('Ruang Diskusi Muse dibuat.', 'success');
      setOpen(false);
      s.retryLoad();
      setTimeout(() => s.setActiveRoomId(room.id), 400);
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Gagal membuat Diskusi Muse.', 'error', e.errorId);
    } finally { setPresetBusy(false); }
  };

  const submit = async () => {
    setBusy(true);
    try {
      const room = await s.client.createRoom(name.trim(), topic.trim(), [...picked]);
      s.toast(`Room "${room.name}" dibuat.`, 'success');
      setOpen(false); setName(''); setTopic(''); setPicked(new Set());
      s.retryLoad();
      setTimeout(() => s.setActiveRoomId(room.id), 400);
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Gagal membuat room.', 'error', e.errorId);
    } finally { setBusy(false); }
  };

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[65] bg-black/40" />
        <Dialog.Content className="overlay-enter fixed top-1/2 left-1/2 z-[66] max-h-[90dvh] w-[min(440px,92vw)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto glass-panel rounded-xl p-5" aria-describedby={undefined}>
          <Dialog.Title className="font-title text-title-md text-on-surface">Buat ruang</Dialog.Title>
          <div className="mt-4 glass-soft rounded-lg p-3.5">
            <p className="flex items-center gap-2 font-label text-label-lg text-on-surface">
              <Sparkles size={15} aria-hidden /> Preset: Diskusi Muse
            </p>
            {museAgentIds === null ? (
              <p className="mt-1 font-body text-body-sm text-on-surface-variant">Memeriksa agent Sesi Muse milikmu…</p>
            ) : museAgentIds.length > 0 ? (
              <>
                <p className="mt-1 font-body text-body-sm text-on-surface-variant">
                  Ruang gabungan berisi {museAgentIds.length} agent Sesi Muse milikmu yang terhubung, agar mereka bisa berdiskusi satu sama lain.
                </p>
                <Button size="sm" variant="primary" className="mt-2.5" disabled={presetBusy} onClick={() => void openDiscussion()}>
                  {presetBusy ? 'Membuat…' : 'Buat Diskusi Muse'}
                </Button>
              </>
            ) : (
              <>
                <p className="mt-1 font-body text-body-sm text-on-surface-variant">
                  Belum ada agent Sesi Muse milikmu yang terhubung. Buat agent Sesi Muse lewat Tambah Agent di halaman Agent — login Muse ada di alur itu.
                </p>
                <Button size="sm" variant="secondary" className="mt-2.5" onClick={() => { setOpen(false); s.setView('agents'); }}>
                  Buka halaman Agent
                </Button>
              </>
            )}
          </div>
          <form className="mt-4 space-y-4" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
            <Field label="Nama ruang">
              <input value={name} onChange={(e) => setName(e.target.value)} required className={inputCls} placeholder="Contoh: Rilis v1" />
            </Field>
            <Field label="Topik">
              <input value={topic} onChange={(e) => setTopic(e.target.value)} className={inputCls} placeholder="Ruang kerja untuk apa?" />
            </Field>
            <fieldset>
              <legend className="mb-1.5 font-label text-label-lg text-on-surface">Undang agent</legend>
              <ul className="space-y-1">
                {candidates.map((a) => (
                  <li key={a.id}>
                    <label className="flex min-h-10 cursor-pointer items-center gap-2.5 rounded-sm px-2 hover:bg-surface-container">
                      <input type="checkbox" checked={picked.has(a.id)} onChange={() => toggle(a.id)} className="h-4 w-4 accent-[var(--primary)]" />
                      <Avatar agent={a} size={24} />
                      <span className="font-body text-body-sm text-on-surface">{a.displayName}</span>
                      <span className="font-mono text-mono-sm text-on-surface-variant">{a.handle}</span>
                    </label>
                  </li>
                ))}
              </ul>
            </fieldset>
            <div className="flex gap-2">
              <Button type="submit" variant="primary" disabled={busy || !name.trim()}>Buat ruang</Button>
              <Dialog.Close asChild><Button variant="ghost">Batalkan</Button></Dialog.Close>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
