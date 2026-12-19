import { useEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { MoreHorizontal, Trash2 } from 'lucide-react';
import { useStore } from '../lib/store';
import type { Room } from '../lib/types';
import { Button } from './ui';

interface DeleteInfo {
  kind: 'room' | 'dm';
  name: string;
  canDelete: boolean;
  canHide: boolean;
  messageCount: number;
  attachmentCount: number;
  taskCount: number;
}

/**
 * Dialog hapus ruang dua langkah: info + jumlah yang ikut terhapus,
 * lalu konfirmasi permanen. DM memakai varian "Hapus percakapan"
 * (menyembunyikan dari daftar sendiri saja).
 */
export function DeleteRoomDialog({ room, open, onOpenChange }: { room: Room; open: boolean; onOpenChange: (open: boolean) => void }) {
  const s = useStore();
  const [info, setInfo] = useState<DeleteInfo | null>(null);
  const [step, setStep] = useState<'info' | 'confirm'>('info');
  const [busy, setBusy] = useState(false);
  const isDm = room.kind === 'dm';

  useEffect(() => {
    if (!open) return;
    setStep('info');
    setInfo(null);
    let alive = true;
    s.client.roomDeleteInfo(room.id)
      .then((i) => { if (alive) setInfo(i); })
      .catch(() => { if (alive) setInfo({ kind: isDm ? 'dm' : 'room', name: room.name, canDelete: room.canDelete === true, canHide: isDm, messageCount: 0, attachmentCount: 0, taskCount: 0 }); });
    return () => { alive = false; };
  }, [open, room.id, room.name, room.canDelete, isDm, s.client]);

  const doDelete = async () => {
    setBusy(true);
    try {
      const res = await s.deleteRoom(room.id);
      onOpenChange(false);
      if (res.hidden) {
        s.toast(`Percakapan dengan ${room.name} disembunyikan dari daftarmu. Pesan baru akan memunculkannya lagi.`, 'info');
      } else {
        s.toast(`Ruang "${room.name}" dihapus permanen.`, 'info');
      }
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Gagal menghapus ruang.', 'error', e.errorId);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[65] bg-black/40" />
        <Dialog.Content
          className="overlay-enter fixed top-1/2 left-1/2 z-[66] max-h-[90dvh] w-[min(440px,92vw)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto glass-panel rounded-xl p-5"
          aria-describedby={undefined}
        >
          <Dialog.Title className="font-title text-title-md text-on-surface">
            {isDm ? 'Hapus percakapan?' : 'Hapus ruang?'}
          </Dialog.Title>
          {isDm ? (
            <div className="mt-3 space-y-2 font-body text-body-sm text-on-surface-variant">
              <p>
                Percakapan dengan <strong className="text-on-surface">{room.name}</strong> akan disembunyikan dari
                daftarmu saja. {room.name} tidak terpengaruh dan riwayatnya tetap ada di pihaknya.
              </p>
              <p>Bila ada pesan baru, percakapan ini muncul lagi di daftarmu.</p>
            </div>
          ) : (
            <div className="mt-3 space-y-2 font-body text-body-sm text-on-surface-variant">
              <p>
                Ruang <strong className="text-on-surface">{room.name}</strong> akan dihapus permanen untuk semua
                peserta. Tindakan ini tidak bisa dibatalkan.
              </p>
              {info ? (
                <p>
                  Ikut terhapus: {info.messageCount} pesan, {info.attachmentCount} lampiran
                  {info.taskCount > 0 ? `, dan ${info.taskCount} tugas` : ''}.
                </p>
              ) : (
                <p>Memuat jumlah pesan dan lampiran…</p>
              )}
              {step === 'confirm' && (
                <p className="rounded-md bg-error/10 px-3 py-2 font-label text-label-sm text-error" role="alert">
                  Yakin? Semua isi ruang ini hilang selamanya.
                </p>
              )}
            </div>
          )}
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <Dialog.Close asChild><Button variant="ghost">Batalkan</Button></Dialog.Close>
            {isDm ? (
              <Button variant="danger" disabled={busy} onClick={() => void doDelete()}>
                {busy ? 'Menyembunyikan…' : 'Hapus percakapan'}
              </Button>
            ) : step === 'info' ? (
              <Button variant="danger" disabled={!info || !info.canDelete} onClick={() => setStep('confirm')}>
                Hapus ruang
              </Button>
            ) : (
              <Button variant="danger" disabled={busy} onClick={() => void doDelete()}>
                {busy ? 'Menghapus…' : 'Ya, hapus permanen'}
              </Button>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/**
 * Tombol ⋯ pada item ruang (sidebar) dan header ruang: membuka menu
 * berisi aksi hapus. Hanya tampil bila pengguna berhak (ruang biasa:
 * owner/pembuat; DM: peserta).
 */
export function RoomMenu({ room, className }: { room: Room; className?: string }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const wrapRef = useRef<HTMLSpanElement>(null);
  const isDm = room.kind === 'dm';
  const allowed = isDm || room.canDelete === true;

  useEffect(() => {
    if (!menuOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenuOpen(false); };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  if (!allowed) return null;

  return (
    <span ref={wrapRef} className={`relative inline-flex shrink-0 ${className ?? ''}`}>
      <button
        type="button"
        aria-label={`Menu ruang ${room.name}`}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={(e) => { e.stopPropagation(); setMenuOpen((v) => !v); }}
        className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-sm text-on-surface-variant transition-colors duration-[var(--motion-state)] hover:bg-surface-container hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary max-md:h-11 max-md:w-11"
      >
        <MoreHorizontal size={16} aria-hidden />
      </button>
      {menuOpen && (
        <span
          role="menu"
          className="glass-panel absolute top-full right-0 z-[60] mt-1 block w-52 rounded-md p-1 shadow-lg"
        >
          <button
            type="button"
            role="menuitem"
            onClick={(e) => { e.stopPropagation(); setMenuOpen(false); setDialogOpen(true); }}
            className="flex w-full cursor-pointer items-center gap-2 rounded-sm px-2.5 py-2 text-left font-body text-body-sm text-error transition-colors duration-[var(--motion-state)] hover:bg-error/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary max-md:min-h-11"
          >
            <Trash2 size={15} aria-hidden /> {isDm ? 'Hapus percakapan' : 'Hapus ruang'}
          </button>
        </span>
      )}
      <DeleteRoomDialog room={room} open={dialogOpen} onOpenChange={setDialogOpen} />
    </span>
  );
}
