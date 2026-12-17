// Tombol pembaruan dalam aplikasi (v0.17 Skala tahap 6).
// Desktop Tauri: cek via command Rust `check_update` (updater plugin,
// endpoint engine /api/updates/...), pasang + relaunch via
// `install_update` — data dir sama sehingga sesi login tetap.
// Android (Capacitor): cek /api/updates/android, tombol membuka unduhan
// APK (instal menimpa, data tetap). Web biasa: tidak tampil.
import { useCallback, useEffect, useState } from 'react';
import { ArrowUpCircle, Loader2 } from 'lucide-react';
import { detectNativeApp, tauriInvoke } from '../lib/native-login';
import { cx } from './ui';

interface UpdateState {
  version: string;
  action: 'install' | 'download';
  url?: string;
}

async function capacitorAppVersion(): Promise<string | null> {
  const w = window as unknown as {
    Capacitor?: { Plugins?: { App?: { getInfo?: () => Promise<{ version?: string }> } } };
  };
  try {
    const info = await w.Capacitor?.Plugins?.App?.getInfo?.();
    return info?.version ?? null;
  } catch {
    return null;
  }
}

export function UpdateButton({ baseUrl, rail }: { baseUrl: string; rail: boolean }) {
  const [update, setUpdate] = useState<UpdateState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const kind = detectNativeApp();
    if (kind === 'tauri') {
      tauriInvoke('check_update')
        .then((res) => {
          const info = res as { version?: string } | null;
          if (alive && info?.version) setUpdate({ version: info.version, action: 'install' });
        })
        .catch(() => {});
    } else if (kind === 'capacitor') {
      void (async () => {
        const current = await capacitorAppVersion();
        if (!current) return;
        try {
          const res = await fetch(`${baseUrl.replace(/\/$/, '')}/api/updates/android?current=${encodeURIComponent(current)}`);
          const body = (await res.json()) as { available?: boolean; version?: string; url?: string };
          if (alive && body.available && body.version && body.url) {
            setUpdate({ version: body.version, action: 'download', url: `${baseUrl.replace(/\/$/, '')}${body.url}` });
          }
        } catch {
          // Diam: gagal cek pembaruan tidak mengganggu aplikasi.
        }
      })();
    }
    return () => { alive = false; };
  }, [baseUrl]);

  const onClick = useCallback(async () => {
    if (!update || busy) return;
    if (update.action === 'download') {
      window.open(update.url, '_blank', 'noopener');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await tauriInvoke('install_update');
      // Berhasil: aplikasi mulai ulang sendiri dari sisi Rust.
    } catch {
      setError('Pembaruan gagal dipasang. Coba lagi nanti.');
      setBusy(false);
    }
  }, [update, busy]);

  if (!update) return null;
  return (
    <div className="border-t border-outline-variant p-3">
      <button
        type="button"
        onClick={() => void onClick()}
        disabled={busy}
        className={cx(
          'flex w-full cursor-pointer items-center justify-center gap-2 rounded-sm bg-primary px-3 py-2 font-label text-label-lg text-on-primary transition-opacity disabled:opacity-60 max-md:min-h-11',
          rail && 'lg:px-0',
        )}
        aria-label={`Perbarui ke versi ${update.version}`}
      >
        {busy ? <Loader2 size={16} className="animate-spin" aria-hidden /> : <ArrowUpCircle size={16} aria-hidden />}
        <span className={cx(rail && 'lg:hidden')}>{busy ? 'Memasang…' : `Perbarui ke v${update.version}`}</span>
      </button>
      {error && <p className="mt-2 font-label text-label-sm text-error" role="alert">{error}</p>}
    </div>
  );
}
