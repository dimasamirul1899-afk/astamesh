// Bagian Pengaturan "Notifikasi" (v0.24.0): aktifkan push per
// perangkat (Web Push di browser/PWA, FCM di Android), preferensi per
// jenis kejadian, dan jam tenang. Status perangkat selalu jujur:
// aktif / belum diaktifkan / izin ditolak / tidak didukung / menunggu
// konfigurasi Firebase di engine.
import { useCallback, useEffect, useState } from 'react';
import { Bell, BellOff, BellRing, Send, Trash2 } from 'lucide-react';
import { useStore } from '../lib/store';
import { Button, Chip, cx, inputCls } from './ui';
import { isNativeShell, type PushPreferences, type PushSubscriptionInfo } from '../lib/api';
import { currentWebSubscription, disableWebPush, enableWebPush, webPushState, type WebPushState } from '../lib/push';
import { disableNativePush, enableNativePush, nativePushState, storedNativeToken, type NativePushState } from '../lib/native-push';

export const PUSH_KIND_LABELS: { key: keyof Pick<PushPreferences, 'agentReply' | 'dm' | 'friendRequest' | 'scheduledRun' | 'marketplaceSale'>; label: string; hint: string }[] = [
  { key: 'agentReply', label: 'Balasan agent selesai', hint: 'Agent selesai membalas di ruangmu.' },
  { key: 'dm', label: 'Pesan DM masuk', hint: 'Hanya nama pengirim, tanpa isi pesan.' },
  { key: 'friendRequest', label: 'Permintaan pertemanan', hint: 'Seseorang ingin berteman denganmu.' },
  { key: 'scheduledRun', label: 'Run terjadwal', hint: 'Jadwal agent selesai atau gagal.' },
  { key: 'marketplaceSale', label: 'Penjualan marketplace', hint: 'Skill milikmu terjual.' },
];

export function pushDeviceStatusLabel(state: WebPushState | NativePushState, native: boolean): string {
  switch (state) {
    case 'subscribed':
    case 'registered':
      return 'Aktif di perangkat ini';
    case 'denied':
      return 'Izin notifikasi ditolak';
    case 'unsupported':
      return 'Tidak didukung di perangkat ini';
    case 'fcm_not_configured':
      return 'Menunggu konfigurasi Firebase di engine';
    case 'error':
      return 'Gagal memeriksa status notifikasi';
    default:
      return native ? 'Belum diaktifkan di perangkat ini' : 'Belum diaktifkan di browser ini';
  }
}

function deviceLabel(sub: PushSubscriptionInfo): string {
  const ua = sub.userAgent;
  const kind = sub.kind === 'fcm' ? 'Android' : 'Web';
  if (/Android/i.test(ua)) return `${kind} · Android`;
  if (/iPhone|iPad/i.test(ua)) return `${kind} · iOS`;
  if (/Windows/i.test(ua)) return `${kind} · Windows`;
  if (/Macintosh/i.test(ua)) return `${kind} · macOS`;
  if (/Linux/i.test(ua)) return `${kind} · Linux`;
  return kind;
}

function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={cx(
        'relative h-6 w-11 shrink-0 cursor-pointer rounded-full transition-colors duration-[var(--motion-state)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
        checked ? 'bg-primary-container' : 'bg-surface-container-high',
      )}
    >
      <span
        className={cx(
          'absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all duration-[var(--motion-state)]',
          checked ? 'left-[22px]' : 'left-0.5',
        )}
        aria-hidden
      />
    </button>
  );
}

const FALLBACK_TIMEZONES = ['Asia/Jakarta', 'Asia/Makassar', 'Asia/Jayapura', 'Asia/Singapore', 'UTC'];

export function PushSettingsSection() {
  const s = useStore();
  const native = isNativeShell();
  const [deviceState, setDeviceState] = useState<WebPushState | NativePushState>('default');
  const [currentEndpoint, setCurrentEndpoint] = useState<string | null>(null);
  const [subs, setSubs] = useState<PushSubscriptionInfo[]>([]);
  const [fcmConfigured, setFcmConfigured] = useState(false);
  const [prefs, setPrefs] = useState<PushPreferences | null>(null);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const [list, p] = await Promise.all([s.client.listPushSubscriptions(), s.client.getPushPreferences()]);
      setSubs(list.subscriptions);
      setFcmConfigured(list.fcmConfigured);
      setPrefs(p);
      if (native) {
        setDeviceState(await nativePushState(s.client));
        setCurrentEndpoint(storedNativeToken());
      } else {
        setDeviceState(await webPushState());
        const current = await currentWebSubscription();
        setCurrentEndpoint(current?.endpoint ?? null);
      }
    } catch {
      // Status gagal dimuat: biarkan UI menampilkan keadaan terakhir.
    } finally {
      setLoaded(true);
    }
  }, [s.client, native]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const enable = async () => {
    setBusy(true);
    try {
      const next = native ? await enableNativePush(s.client) : await enableWebPush(s.client);
      setDeviceState(next);
      if (next === 'subscribed' || next === 'registered') s.toast('Notifikasi push aktif di perangkat ini.', 'success');
      else if (next === 'denied') s.toast('Izin notifikasi ditolak. Izinkan notifikasi dari pengaturan browser/perangkat, lalu coba lagi.', 'error');
      else if (next === 'fcm_not_configured') s.toast('Token perangkat terdaftar, tetapi pengiriman FCM menunggu konfigurasi Firebase di engine.', 'info');
      else if (next === 'unsupported') s.toast('Notifikasi push tidak didukung di perangkat ini.', 'error');
      await refresh();
    } catch (err) {
      s.toast((err as { message?: string }).message ?? 'Gagal mengaktifkan notifikasi.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const disable = async () => {
    setBusy(true);
    try {
      const next = native ? await disableNativePush(s.client) : await disableWebPush(s.client);
      setDeviceState(next);
      s.toast('Notifikasi push dimatikan di perangkat ini.', 'success');
      await refresh();
    } catch (err) {
      s.toast((err as { message?: string }).message ?? 'Gagal mematikan notifikasi.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const test = async () => {
    setBusy(true);
    try {
      const r = await s.client.sendTestPush();
      if (r.subscriptions === 0) s.toast('Belum ada perangkat terdaftar. Aktifkan notifikasi dulu.', 'error');
      else if (r.sent > 0) s.toast(`Notifikasi uji terkirim ke ${r.sent} perangkat.`, 'success');
      else s.toast('Notifikasi uji gagal terkirim. Periksa status perangkat di bawah.', 'error');
    } catch (err) {
      s.toast((err as { message?: string }).message ?? 'Gagal mengirim notifikasi uji.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const removeSub = async (sub: PushSubscriptionInfo) => {
    setBusy(true);
    try {
      if (sub.endpoint === currentEndpoint) {
        await disable();
        return;
      }
      await s.client.deletePushSubscription(sub.id);
      s.toast('Perangkat dihapus dari daftar notifikasi.', 'success');
      await refresh();
    } catch (err) {
      s.toast((err as { message?: string }).message ?? 'Gagal menghapus perangkat.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const savePrefs = async (patch: Partial<PushPreferences>) => {
    if (!prefs) return;
    const next = { ...prefs, ...patch };
    setPrefs(next);
    try {
      const saved = await s.client.updatePushPreferences(patch);
      setPrefs(saved);
    } catch (err) {
      setPrefs(prefs);
      s.toast((err as { message?: string }).message ?? 'Gagal menyimpan preferensi.', 'error');
    }
  };

  const active = deviceState === 'subscribed' || deviceState === 'registered';
  const timezones = (() => {
    try {
      const all = Intl.supportedValuesOf('timeZone');
      return all.length > 0 ? all : FALLBACK_TIMEZONES;
    } catch {
      return FALLBACK_TIMEZONES;
    }
  })();
  const quietOn = prefs !== null && prefs.quietStart !== null && prefs.quietEnd !== null;

  return (
    <div>
      <div className="flex items-start gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--primary-container)_14%,transparent)] text-primary">
          <Bell size={17} aria-hidden />
        </span>
        <span>
          <h2 className="font-title text-title-md text-on-surface">Notifikasi</h2>
          <p className="font-body text-body-sm text-on-surface-variant">
            Push saat agent selesai membalas, DM masuk, permintaan teman, jadwal selesai/gagal, dan skill terjual — hanya bila kamu tidak sedang membuka ruang terkait.
          </p>
        </span>
      </div>

      <div className="mt-4 space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <Chip tone={active ? 'success' : deviceState === 'denied' ? 'error' : 'neutral'}>
            {loaded ? pushDeviceStatusLabel(deviceState, native) : 'Memeriksa status…'}
          </Chip>
          {!active && deviceState !== 'unsupported' && (
            <Button variant="primary" disabled={busy || !loaded} onClick={() => void enable()}>
              <BellRing size={15} aria-hidden /> Aktifkan notifikasi
            </Button>
          )}
          {active && (
            <Button variant="secondary" disabled={busy} onClick={() => void disable()}>
              <BellOff size={15} aria-hidden /> Matikan di perangkat ini
            </Button>
          )}
          <Button variant="ghost" disabled={busy || !loaded} onClick={() => void test()}>
            <Send size={15} aria-hidden /> Kirim notifikasi uji
          </Button>
        </div>

        {deviceState === 'unsupported' && (
          <p className="font-body text-body-sm text-on-surface-variant" role="status">
            Perangkat ini tidak mendukung Web Push. Gunakan Chrome, Edge, atau Firefox di web (pasang sebagai aplikasi/PWA bila perlu), atau aplikasi Android AstaMesh.
          </p>
        )}
        {deviceState === 'denied' && (
          <p className="font-body text-body-sm text-on-surface-variant" role="status">
            Izin notifikasi ditolak. Buka pengaturan situs/aplikasi di browser atau perangkat, izinkan notifikasi untuk AstaMesh, lalu tekan Aktifkan lagi.
          </p>
        )}
        {native && !fcmConfigured && (
          <p className="font-body text-body-sm text-on-surface-variant" role="status">
            Pengiriman FCM menunggu konfigurasi Firebase oleh pemilik engine (proyek Firebase + google-services.json + service account). Token perangkat tetap bisa didaftarkan; notifikasi Android mulai terkirim sesudah konfigurasi itu terpasang.
          </p>
        )}

        {subs.length > 0 && (
          <div>
            <span className="mb-1 block font-label text-label-lg text-on-surface">Perangkat terdaftar</span>
            <ul className="space-y-2">
              {subs.map((sub) => (
                <li key={sub.id} className="flex items-center gap-2 rounded-md border border-outline-variant bg-surface px-3 py-2">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-body text-body-md text-on-surface">
                      {deviceLabel(sub)}{sub.endpoint === currentEndpoint ? ' · perangkat ini' : ''}
                    </span>
                    <span className="block font-body text-body-sm text-on-surface-variant">
                      Terdaftar {new Date(sub.createdAt).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' })}
                    </span>
                  </span>
                  <Button variant="ghost" size="sm" disabled={busy} onClick={() => void removeSub(sub)} aria-label={`Hapus ${deviceLabel(sub)}`}>
                    <Trash2 size={14} aria-hidden /> Hapus
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        )}

        {prefs && (
          <div className="space-y-3 border-t border-outline-variant pt-4">
            <span className="block font-label text-label-lg text-on-surface">Jenis kejadian</span>
            {PUSH_KIND_LABELS.map((item) => (
              <div key={item.key} className="flex items-center gap-3">
                <span className="min-w-0 flex-1">
                  <span className="block font-body text-body-md text-on-surface">{item.label}</span>
                  <span className="block font-body text-body-sm text-on-surface-variant">{item.hint}</span>
                </span>
                <Toggle
                  label={item.label}
                  checked={prefs[item.key]}
                  onChange={(v) => void savePrefs({ [item.key]: v } as Partial<PushPreferences>)}
                />
              </div>
            ))}

            <div className="space-y-3 border-t border-outline-variant pt-4">
              <div className="flex items-center gap-3">
                <span className="min-w-0 flex-1">
                  <span className="block font-body text-body-md text-on-surface">Jam tenang</span>
                  <span className="block font-body text-body-sm text-on-surface-variant">
                    Selama jam tenang push dilewati (tercatat, tidak diantrekan).
                  </span>
                </span>
                <Toggle
                  label="Jam tenang"
                  checked={quietOn}
                  onChange={(v) => void savePrefs(v ? { quietStart: '22:00', quietEnd: '07:00' } : { quietStart: null, quietEnd: null })}
                />
              </div>
              {quietOn && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <label className="block">
                    <span className="mb-1 block font-label text-label-lg text-on-surface">Mulai</span>
                    <input
                      type="time"
                      className={inputCls}
                      value={prefs.quietStart ?? '22:00'}
                      onChange={(e) => void savePrefs({ quietStart: e.target.value })}
                      aria-label="Jam tenang mulai"
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1 block font-label text-label-lg text-on-surface">Selesai</span>
                    <input
                      type="time"
                      className={inputCls}
                      value={prefs.quietEnd ?? '07:00'}
                      onChange={(e) => void savePrefs({ quietEnd: e.target.value })}
                      aria-label="Jam tenang selesai"
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1 block font-label text-label-lg text-on-surface">Zona waktu</span>
                    <select
                      className={inputCls}
                      value={prefs.timezone}
                      onChange={(e) => void savePrefs({ timezone: e.target.value })}
                      aria-label="Zona waktu jam tenang"
                    >
                      {timezones.map((tz) => (
                        <option key={tz} value={tz}>{tz}</option>
                      ))}
                    </select>
                  </label>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
