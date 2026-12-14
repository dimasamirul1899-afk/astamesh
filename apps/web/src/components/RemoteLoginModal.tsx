// Jendela login Muse jarak jauh: browser engine ditayangkan ke sini,
// input mouse/keyboard diteruskan ke halaman muse.ai. User login
// sendiri dengan akun Meta miliknya — AstaMesh tidak pernah melihat
// atau mencatat kata sandi/kode yang diketik.
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Loader2, MonitorSmartphone, X } from 'lucide-react';
import { useStore } from '../lib/store';
import { Button } from './ui';
import type { MuseAccount } from '../lib/types';

const VIEWPORT = { width: 1280, height: 800 };

type RemoteStatus = 'starting' | 'waiting' | 'connected' | 'timeout' | 'error';

function modifiersOf(e: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }): number {
  return (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);
}

export function RemoteLoginModal({ account, onConnected, onClose }: {
  account: MuseAccount;
  onConnected: (account: MuseAccount) => void;
  onClose: () => void;
}) {
  const s = useStore();
  const [frame, setFrame] = useState<string | null>(null);
  const [status, setStatus] = useState<RemoteStatus>('starting');
  const [error, setError] = useState('');
  const [typeText, setTypeText] = useState('');
  const wsRef = useRef<WebSocket | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const doneRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    const finish = async () => {
      if (doneRef.current) return;
      doneRef.current = true;
      try {
        const list = await s.client.listMuseAccounts();
        const fresh = list.find((a) => a.id === account.id) ?? account;
        s.toast(`Akun Muse "${fresh.label}" terhubung. Agent siap dibuat.`, 'success');
        onConnected(fresh);
      } catch {
        onConnected(account);
      }
      onClose();
    };
    void (async () => {
      try {
        await s.client.startRemoteMuseLogin(account.id);
      } catch (err) {
        if (cancelled) return;
        const e = err as { message?: string };
        setStatus('error');
        setError(e.message ?? 'Login jarak jauh gagal dimulai.');
        return;
      }
      if (cancelled) return;
      const ws = new WebSocket(s.client.museRemoteLoginWsUrl(account.id));
      wsRef.current = ws;
      ws.onmessage = (ev) => {
        let msg: { type?: string; data?: string; status?: string; message?: string };
        try {
          msg = JSON.parse(ev.data as string) as typeof msg;
        } catch {
          return;
        }
        if (msg.type === 'frame' && typeof msg.data === 'string') {
          setFrame(`data:image/jpeg;base64,${msg.data}`);
          setStatus((prev) => (prev === 'starting' ? 'waiting' : prev));
        } else if (msg.type === 'status') {
          if (msg.status === 'connected') {
            setStatus('connected');
            void finish();
          } else if (msg.status === 'timeout') {
            setStatus('timeout');
            setError(msg.message ?? 'Login belum selesai dalam 10 menit. Coba lagi.');
          } else if (msg.status === 'error') {
            setStatus('error');
            setError(msg.message ?? 'Login jarak jauh gagal.');
          } else if (msg.status === 'waiting') {
            setStatus('waiting');
          }
        }
      };
      ws.onerror = () => {
        if (!doneRef.current) {
          setStatus('error');
          setError('Koneksi jendela login terputus. Tutup lalu coba lagi.');
        }
      };
    })();
    return () => {
      cancelled = true;
      wsRef.current?.close();
      wsRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account.id]);

  const send = (msg: Record<string, unknown>) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  };

  const mapPoint = (clientX: number, clientY: number): { x: number; y: number } | null => {
    const rect = frameRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return null;
    return {
      x: Math.round(((clientX - rect.left) / rect.width) * VIEWPORT.width),
      y: Math.round(((clientY - rect.top) / rect.height) * VIEWPORT.height),
    };
  };

  const buttonOf = (button: number): 'left' | 'middle' | 'right' =>
    button === 1 ? 'middle' : button === 2 ? 'right' : 'left';

  const onPointerDown = (e: React.PointerEvent) => {
    e.preventDefault();
    frameRef.current?.focus();
    const p = mapPoint(e.clientX, e.clientY);
    if (p) send({ type: 'mouse', event: 'pressed', ...p, button: buttonOf(e.button) });
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const p = mapPoint(e.clientX, e.clientY);
    if (p) send({ type: 'mouse', event: 'released', ...p, button: buttonOf(e.button) });
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const p = mapPoint(e.clientX, e.clientY);
    if (p) send({ type: 'mouse', event: 'moved', ...p });
  };
  const onWheel = (e: React.WheelEvent) => {
    const p = mapPoint(e.clientX, e.clientY);
    if (p) send({ type: 'mouse', event: 'wheel', ...p, deltaY: Math.round(e.deltaY) });
  };

  const sendKey = (event: 'down' | 'up', e: React.KeyboardEvent) => {
    send({ type: 'key', event, key: e.key, code: e.code, modifiers: modifiersOf(e) });
    if (event === 'down' && e.key.length === 1 && !e.ctrlKey && !e.metaKey) {
      send({ type: 'key', event: 'char', text: e.key, modifiers: modifiersOf(e) });
    }
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (['Tab', ' ', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Backspace'].includes(e.key)) e.preventDefault();
    sendKey('down', e);
  };
  const onKeyUp = (e: React.KeyboardEvent) => sendKey('up', e);

  // Jalur ketik untuk keyboard layar sentuh: teks diteruskan per karakter.
  const onTypeChange = (value: string) => {
    for (const ch of value) send({ type: 'key', event: 'char', text: ch, modifiers: 0 });
    setTypeText('');
  };
  const onTypeKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Backspace' || e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      sendKey('down', e);
      sendKey('up', e);
    }
  };

  const statusText =
    status === 'starting' ? 'Menyiapkan browser…' :
    status === 'waiting' ? 'Menunggu login — selesaikan login di jendela browser ini.' :
    status === 'connected' ? 'Terhubung.' :
    status === 'timeout' ? 'Waktu login habis.' : 'Login gagal.';

  return createPortal(
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 p-3" role="dialog" aria-modal="true" aria-label="Login Muse jarak jauh">
      <div className="glass-card flex max-h-full w-full max-w-3xl flex-col gap-3 overflow-y-auto rounded-lg p-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-title text-title-md text-on-surface">
              <MonitorSmartphone size={16} aria-hidden /> Login Muse — {account.label}
            </h2>
            <p className="mt-1 font-body text-body-sm text-on-surface-variant">
              Ini browser di engine AstaMesh yang ditayangkan ke layarmu. Login dengan akun Meta milikmu
              seperti biasa; begitu selesai, akun otomatis terhubung. Kata sandi dan kode yang kamu ketik
              langsung masuk ke muse.ai dan tidak pernah dicatat AstaMesh.
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Tutup jendela login" className="shrink-0 rounded-md p-1.5 text-on-surface-variant hover:bg-surface-container">
            <X size={16} aria-hidden />
          </button>
        </div>

        <div
          ref={frameRef}
          tabIndex={0}
          role="application"
          aria-label="Jendela browser muse.ai"
          className="relative w-full touch-none overflow-hidden rounded-md border border-outline-variant bg-black outline-none focus:ring-2 focus:ring-primary/40"
          style={{ aspectRatio: '1280 / 800' }}
          onPointerDown={onPointerDown}
          onPointerUp={onPointerUp}
          onPointerMove={onPointerMove}
          onWheel={onWheel}
          onKeyDown={onKeyDown}
          onKeyUp={onKeyUp}
          onContextMenu={(e) => e.preventDefault()}
        >
          {frame ? (
            <img src={frame} alt="Tayangan browser muse.ai" draggable={false} className="h-full w-full select-none" />
          ) : (
            <div className="flex h-full w-full items-center justify-center gap-2 text-white/80">
              <Loader2 size={16} className="animate-spin" aria-hidden />
              <span className="font-body text-body-sm">Menyiapkan browser…</span>
            </div>
          )}
        </div>

        <label className="block">
          <span className="mb-1 block font-label text-label-lg text-on-surface">Ketik di sini (keyboard HP)</span>
          <input
            value={typeText}
            onChange={(e) => onTypeChange(e.target.value)}
            onKeyDown={onTypeKeyDown}
            className="h-10 w-full glass-input rounded-md px-3 font-body text-body-md text-on-surface outline-none focus:border-primary focus:ring-2 focus:ring-primary/25"
            placeholder="Ketik email / kode di sini, lalu ketuk kolomnya di jendela atas"
            autoComplete="off"
            autoCapitalize="off"
          />
        </label>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="font-body text-body-sm text-on-surface-variant" role="status">{statusText}</p>
          <Button variant="ghost" onClick={onClose}>Batal</Button>
        </div>
        {error && <p role="alert" className="font-body text-body-sm text-error">{error}</p>}
      </div>
    </div>,
    document.body,
  );
}
