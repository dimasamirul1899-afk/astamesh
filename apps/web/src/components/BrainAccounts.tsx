// Panel akun brain login (Muse + Gemini CLI) — perawatan di
// Pengaturan → Akun otak; koneksi otak agent baru terjadi di alur
// Tambah Agent dan hubungkan ulang di Edit agent.
// Keduanya bersifat per-user: setiap user menghubungkan akun miliknya
// sendiri dan boleh punya beberapa akun. Akun user lain tidak pernah
// terlihat atau bisa dipakai dari panel ini.
import { useEffect, useRef, useState } from 'react';
import { Copy, PlugZap, Plus, ShieldCheck, Sparkles, Terminal, Trash2 } from 'lucide-react';
import { useStore } from '../lib/store';
import { auditSummaryText, egressChip, egressDetailLines, egressSummaryText, summarizeAudit } from '../lib/egress';
import { detectNativeApp, nativeLoginCancel, nativeLoginCookies, nativeProfileSync, nativeProfileSyncAvailable } from '../lib/native-login';
import { Button, Chip, Field, inputCls } from './ui';
import { RemoteLoginModal } from './RemoteLoginModal';
import type { GeminiCliAccount, MuseAccount, MuseNetworkInfo, MuseNetworkUpdate, ProxyProfile } from '../lib/types';

const sectionCls = 'glass-card rounded-lg p-5';

/** Pesan error OTP persis dari engine; fallback hanya bila engine tidak mengirim pesan. */
export function otpErrorMessage(err: unknown, fallback = 'Kode verifikasi gagal diproses.'): string {
  const e = err as { message?: string; attemptsLeft?: number };
  const base = typeof e?.message === 'string' && e.message.trim() ? e.message.trim() : fallback;
  if (typeof e?.attemptsLeft === 'number' && !/Sisa percobaan:/i.test(base)) {
    return `${base} Sisa percobaan: ${e.attemptsLeft}.`;
  }
  return base;
}

/** Baris petunjuk langkah kode: waktu kirim + peringatan email terbaru. */
export function otpCodeHint(sentAt: string | null, expiresAt: number | null): string {
  const sent = sentAt ? new Date(sentAt) : null;
  const sentText = sent && !Number.isNaN(sent.getTime())
    ? `Kode dikirim pukul ${sent.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}. `
    : '';
  const expiresText = expiresAt
    ? `Berlaku sampai ${new Date(expiresAt).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}. `
    : '';
  return `${sentText}${expiresText}Gunakan kode dari email TERBARU. Mengirim ulang kode menggugurkan kode sebelumnya.`;
}

/**
 * Alur login Muse terpandu: satu tombol membuka muse.ai, lalu sesi
 * dihubungkan menjadi akun otak agent. Di engine lokal browser slot
 * terbuka otomatis dan sesi diadopsi satu klik; di web publik jendela
 * browser engine ditayangkan ke sini (login jarak jauh) sehingga user
 * login langsung di jendela itu tanpa menempel cookie.
 */
export function MuseLoginFlow({ brainAccounts, onConnected, onAccountsChanged, preferredAccountId }: {
  brainAccounts: MuseAccount[];
  onConnected: (account: MuseAccount) => void;
  onAccountsChanged?: (accounts: MuseAccount[]) => void;
  /** Akun terputus yang ingin dihubungkan ulang (mis. dari form Edit agent). */
  preferredAccountId?: string;
}) {
  const s = useStore();
  const [manualAvailable, setManualAvailable] = useState<boolean | null>(null);
  const [networkNote, setNetworkNote] = useState('');
  const [nativeApp] = useState(() => detectNativeApp());
  const [step, setStep] = useState<'idle' | 'waiting' | 'native' | 'sync-offer' | 'otp' | 'verifying'>('idle');
  const [otpEmail, setOtpEmail] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [otpPendingId, setOtpPendingId] = useState<string | null>(null);
  const [otpExpiresAt, setOtpExpiresAt] = useState<number | null>(null);
  const [otpSentAt, setOtpSentAt] = useState<string | null>(null);
  const [otpAction, setOtpAction] = useState<'browser' | 'new-account' | null>(null);
  const [pending, setPending] = useState<MuseAccount | null>(null);
  const [busy, setBusy] = useState(false);
  const [cookieText, setCookieText] = useState('');
  const [showCookie, setShowCookie] = useState(false);
  const [remoteOpen, setRemoteOpen] = useState(false);
  const [error, setError] = useState('');
  const [busySeconds, setBusySeconds] = useState(0);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Penghitung waktu sibuk: verifikasi sesi di server bisa memakan
  // waktu; tampilkan progres agar tidak terasa menggantung.
  useEffect(() => {
    if (!busy) { setBusySeconds(0); return; }
    const started = Date.now();
    const timer = setInterval(() => setBusySeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [busy]);

  useEffect(() => {
    let mounted = true;
    s.client.museLoginConfig()
      .then((c) => {
        if (!mounted) return;
        setManualAvailable(c.manualLoginAvailable);
        setNetworkNote(
          c.hasDefaultProxyProfile
            ? 'Login di perangkatmu; jaringan agent di server: proxy profil defaultmu.'
            : c.hasServerProxy
              ? 'Login di perangkatmu; jaringan agent di server: Proxy server Muse.'
              : c.hasDefaultProxy
                ? 'Login di perangkatmu; jaringan agent di server: proxy bawaan engine.'
                : '',
        );
      })
      .catch(() => { if (mounted) setManualAvailable(false); });
    return () => { mounted = false; if (pollRef.current) clearInterval(pollRef.current); };
  }, [s.client]);

  const refresh = async (): Promise<MuseAccount[]> => {
    const list = await s.client.listMuseAccounts();
    onAccountsChanged?.(list);
    return list;
  };

  const finishIfConnected = (account: MuseAccount): boolean => {
    setPending(account);
    if (account.status === 'connected') {
      setStep('idle');
      setError('');
      s.toast(`Akun Muse "${account.label}" terhubung. Agent siap dibuat.`, 'success');
      onConnected(account);
      return true;
    }
    return false;
  };

  // Pantau akun yang sedang diverifikasi di latar belakang server:
  // polling tiap 3 dtk sampai status final (maks ±5 menit). Selesai
  // connected → alur tuntas; error/expired → pesan persis tampil dan
  // langkah verifikasi menawarkan "Verifikasi ulang".
  const pollUntilConnected = (id: string) => {
    if (pollRef.current) clearInterval(pollRef.current);
    let tries = 0;
    pollRef.current = setInterval(() => {
      tries++;
      if (tries > 100) {
        if (pollRef.current) clearInterval(pollRef.current);
        setError('Verifikasi belum selesai dalam 5 menit. Sesi sudah tersimpan — klik "Verifikasi ulang" untuk melanjutkan tanpa login ulang.');
        return;
      }
      void refresh().then((list) => {
        const found = list.find((a) => a.id === id);
        if (!found) return;
        if (finishIfConnected(found)) {
          if (pollRef.current) clearInterval(pollRef.current);
          return;
        }
        if (found.status === 'error' || found.status === 'expired' || found.status === 'quota_exhausted') {
          if (pollRef.current) clearInterval(pollRef.current);
          setError(found.lastError ?? 'Verifikasi sesi gagal. Klik "Verifikasi ulang" untuk mencoba lagi.');
        }
      }).catch(() => {});
    }, 3000);
  };

  // Tunggu status final akun (untuk jalur impor/adopsi/sinkron yang
  // kini membalas 'verifying' segera). Mengembalikan akun final atau
  // akun terakhir yang diketahui bila batas polling tercapai.
  const waitFinalStatus = async (id: string): Promise<MuseAccount | null> => {
    for (let i = 0; i < 100; i++) {
      const list = await refresh().catch(() => null);
      const found = list?.find((a) => a.id === id) ?? null;
      if (found && found.status !== 'verifying' && found.status !== 'connecting') return found;
      await new Promise((r) => setTimeout(r, 3000));
    }
    const list = await refresh().catch(() => null);
    return list?.find((a) => a.id === id) ?? null;
  };

  // Jalankan ulang verifikasi latar untuk sesi yang sudah tersimpan
  // (tanpa login ulang), lalu pantau sampai final.
  const reverify = async () => {
    if (!pending || busy) return;
    setBusy(true);
    setError('');
    try {
      const account = await s.client.testMuseAccount(pending.id);
      setPending(account);
      setStep('verifying');
      await refresh().catch(() => {});
      if (!finishIfConnected(account)) pollUntilConnected(account.id);
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      setError(e.message ?? 'Verifikasi ulang gagal dimulai.');
    } finally { setBusy(false); }
  };

  const ensureAccount = async (): Promise<MuseAccount> => {
    let account = pending
      ?? brainAccounts.find((a) => a.id === preferredAccountId && a.status !== 'connected')
      ?? brainAccounts.find((a) => a.status !== 'connected')
      ?? null;
    if (!account) {
      const n = brainAccounts.length + 1;
      account = await s.client.createMuseAccount(n > 1 ? `Akun Muse ${n}` : 'Akun Muse', 'brain');
      await refresh().catch(() => {});
    }
    setPending(account);
    return account;
  };

  // Login lokal di aplikasi: browser login hidup di perangkat user,
  // cookie sesi diimpor ke engine. Bila cookie ditolak server,
  // tawarkan sinkron profil (desktop) atau jendela jarak jauh.
  const nativeStart = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const account = await ensureAccount();
      setStep('native');
      const { baseUrl, token } = s.client.engineConnection();
      // Jendela login native berbatas waktu: bila aplikasi tidak
      // menjawab dalam 3 menit, berhenti dengan pesan jelas alih-alih
      // tombol "Menyiapkan…" selamanya.
      const cookies = await Promise.race([
        nativeLoginCookies(account.id, { engineUrl: baseUrl, token }),
        new Promise<never>((_, reject) => setTimeout(
          () => reject(new Error('Jendela login tidak menjawab dalam 3 menit. Tutup jendela login bila terbuka, lalu coba lagi.')),
          180_000,
        )),
      ]);
      const imported = await s.client.importMuseSession(account.id, cookies);
      // Impor membalas 'verifying' segera; tunggu status final dulu
      // sebelum menawarkan sinkron profil.
      const final = imported.status === 'verifying' ? await waitFinalStatus(account.id) : imported;
      await refresh().catch(() => {});
      if (!final || !finishIfConnected(final)) {
        setStep('sync-offer');
        setError('Login di aplikasi berhasil, tetapi cookie sesinya tidak diterima server. ' +
          (nativeProfileSyncAvailable()
            ? 'Sinkronkan profil browser aplikasi agar sesi terbawa utuh.'
            : 'Gunakan jendela jarak jauh untuk menyelesaikan login.'));
      }
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      setStep('idle');
      setError(e.message ?? 'Login Muse di aplikasi gagal.');
    } finally { setBusy(false); }
  };

  const syncProfile = async () => {
    if (!pending) return;
    setBusy(true);
    setError('');
    try {
      const { baseUrl, token } = s.client.engineConnection();
      await nativeProfileSync(pending.id, baseUrl, token);
      const account = await waitFinalStatus(pending.id);
      if (!account || !finishIfConnected(account)) {
        setError(account?.lastError ?? 'Profil tersinkron tetapi sesi belum terhubung. Coba login lagi.');
      }
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      setError(e.message ?? 'Sinkron profil gagal.');
    } finally { setBusy(false); }
  };

  // Login OTP native (jalur utama): kode verifikasi dikirim Muse ke
  // email pemilik akun; engine meneruskannya ke muse.ai tanpa
  // membuka browser. Kode tidak disimpan di mana pun.
  const otpStart = async () => {
    const email = otpEmail.trim();
    if (!email || busy) return;
    setBusy(true);
    setError('');
    setOtpAction(null);
    try {
      const account = await ensureAccount();
      const started = await s.client.startMuseOtp(email, account.id);
      setPending(started.account);
      setOtpPendingId(started.pendingId);
      setOtpExpiresAt(Date.now() + started.expiresInSec * 1000);
      setOtpSentAt(started.sentAt);
      setOtpCode('');
      setStep('otp');
      s.toast(`Kode verifikasi dikirim ke ${email}.`, 'success');
    } catch (err) {
      const e = err as { message?: string; errorId?: string; code?: string; attemptsLeft?: number };
      setError(otpErrorMessage(e, 'Kode verifikasi gagal dikirim.'));
    } finally { setBusy(false); }
  };

  const otpConfirm = async () => {
    if (!otpPendingId || !otpCode.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      const account = await s.client.confirmMuseOtp(otpPendingId, otpCode.trim());
      setOtpCode('');
      setPending(account);
      await refresh().catch(() => {});
      if (account.status === 'verifying') {
        // Sesi tersimpan; verifikasi browser berjalan di latar
        // belakang server. Pantau statusnya, jangan tahan request.
        setStep('verifying');
        pollUntilConnected(account.id);
      } else if (!finishIfConnected(account)) {
        setError(account.lastError ?? 'Sesi belum terhubung. Coba lagi atau pakai Login lewat browser.');
        pollUntilConnected(account.id);
      }
    } catch (err) {
      const e = err as { message?: string; errorId?: string; code?: string; attemptsLeft?: number };
      setOtpCode('');
      if (e.code === 'otp_expired') {
        setStep('idle');
        setOtpPendingId(null);
      }
      if (e.code === 'profile_incomplete') setOtpAction('browser');
      if (e.code === 'identity_mismatch') setOtpAction('new-account');
      setError(otpErrorMessage(e));
      await refresh().catch(() => {});
    } finally { setBusy(false); }
  };

  const start = async () => {
    // Di aplikasi (bukan engine lokal): login native di perangkat user.
    if (nativeApp && !manualAvailable) {
      await nativeStart();
      return;
    }
    setBusy(true);
    setError('');
    try {
      const account = await ensureAccount();
      if (manualAvailable) {
        await s.client.connectMuseAccount(account.id);
        s.toast('Browser Muse dibuka. Login dengan akun Meta milikmu di jendela itu.', 'success');
        setStep('waiting');
      } else {
        // Web publik: jendela browser engine ditayangkan di sini.
        setRemoteOpen(true);
      }
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      setError(e.message ?? 'Gagal memulai login Muse.');
      s.toast(e.message ?? 'Gagal memulai login Muse.', 'error', e.errorId);
    } finally { setBusy(false); }
  };

  const adopt = async () => {
    if (!pending) return;
    setBusy(true);
    setError('');
    try {
      const started = await s.client.adoptManualMuse(pending.id);
      const account = started.status === 'verifying' ? await waitFinalStatus(pending.id) : started;
      if (!account || !finishIfConnected(account)) {
        setError(account?.lastError ?? 'Sesi belum terhubung. Pastikan login di browser slot selesai, lalu coba lagi.');
        pollUntilConnected(pending.id);
      }
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      setError(e.message ?? 'Adopsi sesi gagal.');
    } finally { setBusy(false); }
  };

  const submitCookie = async () => {
    if (!pending || !cookieText.trim()) return;
    setBusy(true);
    setError('');
    const cookies = cookieText;
    setCookieText('');
    try {
      const started = await s.client.importMuseCookies(pending.id, cookies);
      const account = started.status === 'verifying' ? await waitFinalStatus(pending.id) : started;
      if (!account || !finishIfConnected(account)) {
        setError(account?.lastError ?? 'Sesi belum terhubung. Periksa cookie yang ditempel lalu coba lagi.');
        pollUntilConnected(pending.id);
      }
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      setError(e.message ?? 'Cookie gagal dihubungkan.');
    } finally { setBusy(false); }
  };

  const status = pending ? (MUSE_STATUS[pending.status] ?? { label: pending.status, tone: 'neutral' as const }) : null;

  return (
    <div className="glass-soft space-y-3 rounded-lg p-3.5" aria-label="Alur login Muse">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-label text-label-lg text-on-surface">Login Muse</span>
        {status && <Chip tone={status.tone}>{status.label}</Chip>}
        {pending && <span className="font-body text-body-sm text-on-surface-variant">{pending.label}</span>}
      </div>
      {step === 'idle' && (
        <>
          <p className="font-body text-body-sm text-on-surface-variant">
            Login dengan kode email: Muse mengirim kode verifikasi ke email akun Muse milikmu,
            lalu akun otomatis terhubung di sini — tanpa membuka browser.
          </p>
          {(pending?.network.mode === 'proxy' || pending?.network.mode === 'server-proxy' || networkNote) && (
            <p className="font-body text-body-sm text-on-surface-variant">
              {pending?.network.mode === 'server-proxy'
                ? 'Jaringan agent di server: Proxy server Muse (login kode email memakai jaringan yang sama).'
                : pending?.network.mode === 'proxy'
                  ? `Jaringan agent di server: proxy${pending.network.proxy.label ? ` ${pending.network.proxy.label}` : ''} (login kode email memakai jaringan yang sama).`
                  : networkNote}
            </p>
          )}
          <Field label="Email akun Muse">
            <input
              type="email"
              value={otpEmail}
              onChange={(e) => setOtpEmail(e.target.value)}
              className={inputCls}
              placeholder="email@contoh.com"
              autoComplete="email"
              aria-label="Email akun Muse"
            />
          </Field>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary" disabled={busy || !otpEmail.trim()} onClick={() => void otpStart()}>
              <Sparkles size={15} aria-hidden /> {busy ? `Mengirim kode… ${busySeconds} dtk` : 'Kirim kode'}
            </Button>
            <button
              type="button"
              className="font-body text-body-sm text-on-surface-variant underline underline-offset-2 hover:text-on-surface"
              disabled={busy || manualAvailable === null}
              onClick={() => void start()}
            >
              Login lewat browser
            </button>
            {nativeApp && !manualAvailable && (
              <button
                type="button"
                className="font-body text-body-sm text-on-surface-variant underline underline-offset-2 hover:text-on-surface"
                onClick={() => { void ensureAccount().then(() => { setStep('waiting'); setRemoteOpen(true); }).catch(() => {}); }}
              >
                Cara lain: jendela jarak jauh
              </button>
            )}
          </div>
        </>
      )}
      {step === 'otp' && (
        <>
          <p className="font-body text-body-sm text-on-surface-variant">
            Kode verifikasi dikirim ke <strong>{otpEmail.trim()}</strong>. Masukkan kode dari email itu.
            Kode hanya diteruskan ke muse.ai dan tidak disimpan.
          </p>
          <p className="font-body text-body-sm text-on-surface-variant">
            {otpCodeHint(otpSentAt, otpExpiresAt)}
          </p>
          <Field label="Kode verifikasi">
            <input
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              value={otpCode}
              onChange={(e) => setOtpCode(e.target.value.replace(/[^\d]/g, '').slice(0, 8))}
              className={inputCls + ' font-mono text-mono-sm tracking-widest'}
              placeholder="123456"
              aria-label="Kode verifikasi email"
            />
          </Field>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary" disabled={busy || otpCode.trim().length < 4} onClick={() => void otpConfirm()}>
              {busy ? `Menghubungkan… ${busySeconds} dtk` : 'Hubungkan'}
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => void otpStart()}>
              Kirim ulang kode
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => { setStep('idle'); setOtpCode(''); setOtpAction(null); }}>
              Batal
            </Button>
            {busy && busySeconds >= 5 && (
              <span className="font-body text-body-sm text-on-surface-variant" role="status">
                Mengirim kode ke muse.ai…
              </span>
            )}
          </div>
          {otpAction === 'browser' && (
            <Button variant="ghost" disabled={busy} onClick={() => { setStep('idle'); void start(); }}>
              Login lewat browser
            </Button>
          )}
          {otpAction === 'new-account' && (
            <Button variant="ghost" disabled={busy} onClick={() => { setPending(null); setStep('idle'); setOtpAction(null); setError(''); }}>
              Buat akun Muse baru untuk email ini
            </Button>
          )}
        </>
      )}
      {step === 'verifying' && (
        <>
          <p className="font-body text-body-sm text-on-surface-variant" role="status">
            Memverifikasi sesi… Sesi Muse sudah tersimpan; server sedang membuktikannya lewat
            browser (biasanya di bawah 1 menit, maksimal ±5 menit). Status di halaman ini
            diperbarui otomatis — tidak perlu menunggu di sini.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary" disabled={busy || pending?.status === 'verifying'} onClick={() => void reverify()}>
              {pending?.status === 'verifying' ? 'Memverifikasi…' : 'Verifikasi ulang'}
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => { setStep('idle'); setError(''); }}>
              Login lewat browser
            </Button>
          </div>
        </>
      )}
      {step === 'native' && (
        <>
          <p className="font-body text-body-sm text-on-surface-variant">
            Jendela login Muse terbuka di aplikasi. Selesaikan login di sana (email + verifikasi akun Meta) —
            begitu sesi terbentuk, akun otomatis terhubung di sini.
          </p>
          <Button
            variant="ghost"
            onClick={() => { if (pending) void nativeLoginCancel(pending.id); setStep('idle'); }}
          >
            Batal
          </Button>
        </>
      )}
      {step === 'sync-offer' && (
        <>
          <p className="font-body text-body-sm text-on-surface-variant">
            {nativeProfileSyncAvailable()
              ? 'Satu langkah lagi: sinkronkan profil browser aplikasi ke server agar sesi loginmu terbawa utuh.'
              : 'Di Android, profil browser tidak bisa disinkronkan. Selesaikan login lewat jendela jarak jauh — caranya sama, hanya browsernya di server.'}
          </p>
          <div className="flex flex-wrap gap-2">
            {nativeProfileSyncAvailable() && (
              <Button variant="primary" disabled={busy} onClick={() => void syncProfile()}>
                {busy ? 'Menyinkronkan…' : 'Sinkron profil'}
              </Button>
            )}
            <Button variant={nativeProfileSyncAvailable() ? 'ghost' : 'primary'} disabled={busy} onClick={() => { setStep('waiting'); setRemoteOpen(true); }}>
              Pakai jendela jarak jauh
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => setStep('idle')}>
              Nanti saja
            </Button>
          </div>
        </>
      )}
      {step === 'waiting' && manualAvailable && (
        <>
          <p className="font-body text-body-sm text-on-surface-variant">
            Browser slot sudah terbuka ke muse.ai. Selesaikan login di jendela itu (email + verifikasi akun Meta),
            lalu klik tombol di bawah — sesi loginmu langsung dihubungkan menjadi otak agent.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" disabled={busy} onClick={() => void adopt()}>
              {busy ? 'Menghubungkan…' : 'Saya sudah login'}
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => void start()}>Buka browser lagi</Button>
          </div>
        </>
      )}
      {step === 'waiting' && !manualAvailable && (
        <>
          <p className="font-body text-body-sm text-on-surface-variant">
            Selesaikan login di jendela browser yang muncul. Begitu sesi muse.ai terbentuk,
            akun otomatis terhubung — tidak perlu menempel apa pun.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" disabled={busy} onClick={() => setRemoteOpen(true)}>
              Buka jendela login
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => { setStep('idle'); setShowCookie(false); }}>
              Batal
            </Button>
          </div>
          {!showCookie ? (
            <button
              type="button"
              className="font-body text-body-sm text-on-surface-variant underline underline-offset-2 hover:text-on-surface"
              onClick={() => setShowCookie(true)}
            >
              Cara lain: tempel cookie
            </button>
          ) : (
            <>
              <p className="font-body text-body-sm text-on-surface-variant">
                Login di tab muse.ai, lalu salin cookie sesinya: buka DevTools (F12) →
                Application → Cookies → muse.ai → salin nilai <code className="font-mono text-mono-sm">hatch_sess</code>,
                atau ekspor semua cookie sebagai JSON. Tempel di bawah ini — cookie hanya dikirim ke engine milikmu
                dan tidak ditampilkan lagi.
              </p>
              <Field label="Cookie sesi muse.ai">
                <textarea
                  value={cookieText}
                  onChange={(e) => setCookieText(e.target.value)}
                  className={inputCls + ' min-h-20 font-mono text-mono-sm'}
                  placeholder="hatch_sess=… atau JSON ekspor cookie"
                  autoComplete="off"
                />
              </Field>
              <div className="flex flex-wrap gap-2">
                <Button variant="primary" disabled={busy || !cookieText.trim()} onClick={() => void submitCookie()}>
                  {busy ? 'Menghubungkan…' : 'Hubungkan'}
                </Button>
                <Button variant="ghost" disabled={busy} onClick={() => window.open('https://muse.ai', '_blank', 'noopener')}>
                  Buka muse.ai
                </Button>
              </div>
            </>
          )}
        </>
      )}
      {remoteOpen && pending && (
        <RemoteLoginModal
          account={pending}
          onConnected={(account) => {
            setRemoteOpen(false);
            void refresh().catch(() => {});
            finishIfConnected(account);
          }}
          onClose={() => {
            setRemoteOpen(false);
            setStep('waiting');
          }}
        />
      )}
      {error && <p role="alert" className="font-body text-body-sm text-error">{error}</p>}
    </div>
  );
}

export function MuseAccountsSection() {
  const s = useStore();
  const [accounts, setAccounts] = useState<MuseAccount[] | null>(null);
  const [profiles, setProfiles] = useState<ProxyProfile[]>([]);
  const [hasEnvProxy, setHasEnvProxy] = useState(false);
  const [hasServerProxy, setHasServerProxy] = useState(false);
  const [serverProxyInvalid, setServerProxyInvalid] = useState(false);
  const [hasDefaultVpn, setHasDefaultVpn] = useState(false);
  const [vpnRevision, setVpnRevision] = useState(0);
  const [vpnBusy, setVpnBusy] = useState(false);
  const [loginAvailable, setLoginAvailable] = useState(false);
  const [label, setLabel] = useState('');
  const [mode, setMode] = useState<'brain' | 'manual'>('brain');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [remoteAccount, setRemoteAccount] = useState<MuseAccount | null>(null);
  const [openedLocalId, setOpenedLocalId] = useState<string | null>(null);
  const [auditing, setAuditing] = useState(false);
  const [auditSummary, setAuditSummary] = useState('');

  useEffect(() => {
    let mounted = true;
    setLoginAvailable(false);
    s.client.museLoginConfig().then(config => {
      if (mounted) {
        setLoginAvailable(config.manualLoginAvailable);
        setHasDefaultVpn(config.hasDefaultVpn);
        setHasEnvProxy(config.hasDefaultProxy);
        setHasServerProxy(config.hasServerProxy);
        setServerProxyInvalid(config.serverProxyInvalid);
      }
    }).catch(() => { if (mounted) setLoginAvailable(false); });
    s.client.listProxyProfiles().then(list => {
      if (mounted) setProfiles(list);
    }).catch(() => { if (mounted) setProfiles([]); });
    s.client.listMuseAccounts().then((list) => {
      if (mounted) setAccounts(list);
    }).catch(() => { if (mounted) setAccounts(null); });
    return () => { mounted = false; };
  }, [s.client]);

  if (accounts === null) return null;

  const saveDefault = async (config: string | null) => {
    setVpnBusy(true);
    try {
      const result = await s.client.setMuseDefaultVpn(config);
      setHasDefaultVpn(result.hasDefaultVpn);
      setAccounts(result.accounts);
      setVpnRevision(n => n + 1);
      s.toast(config ? 'Profil VPN utama tersimpan. Gunakan Tes koneksi untuk memeriksa jalurnya.' : 'Profil VPN utama dihapus.', 'success');
    } catch (err) {
      s.toast((err as Error).message, 'error');
    } finally { setVpnBusy(false); }
  };

  const open = async (id: string) => {
    const account = (accounts ?? []).find((a) => a.id === id);
    // Di aplikasi (bukan engine lokal): login native di perangkat user.
    if (account && !account.manualOnly && !loginAvailable && detectNativeApp()) {
      await nativeConnect(account);
      return;
    }
    // Web publik + akun otak agent: login lewat jendela browser engine
    // yang ditayangkan (remote login), bukan browser lokal.
    if (account && !account.manualOnly && !loginAvailable) {
      setRemoteAccount(account);
      return;
    }
    // Lokal: satu tombol kontekstual — klik pertama membuka browser,
    // klik berikutnya ("Saya sudah login") mengadopsi sesinya.
    if (account && !account.manualOnly && loginAvailable && openedLocalId === id) {
      await adopt(id);
      return;
    }
    setBusyId(id);
    try {
      await s.client.connectMuseAccount(id);
      setOpenedLocalId(id);
      s.toast('Browser Muse dibuka. Login di jendela itu, lalu klik "Saya sudah login".', 'success');
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Gagal membuka login Muse.', 'error', e.errorId);
    } finally { setBusyId(null); }
  };

  // Login native dari kartu akun: cookie diimpor; bila ditolak server,
  // desktop menawarkan sinkron profil, Android jatuh ke jendela jarak jauh.
  const nativeConnect = async (account: MuseAccount) => {
    setBusyId(account.id);
    try {
      const { baseUrl, token } = s.client.engineConnection();
      const cookies = await nativeLoginCookies(account.id, { engineUrl: baseUrl, token });
      const started = await s.client.importMuseSession(account.id, cookies);
      setAccounts((list) => (list ?? []).map((x) => (x.id === started.id ? started : x)));
      // Impor membalas 'verifying' segera; tunggu status final dulu.
      const imported = started.status === 'verifying' ? ((await watchVerification(account.id)) ?? started) : started;
      if (imported.status === 'connected') {
        s.toast(`Akun "${imported.label}" terhubung sebagai otak agent.`, 'success');
        return;
      }
      if (nativeProfileSyncAvailable() && window.confirm('Cookie sesi tidak diterima server. Sinkronkan profil browser aplikasi agar sesi terbawa utuh?')) {
        const { baseUrl, token } = s.client.engineConnection();
        await nativeProfileSync(account.id, baseUrl, token);
        const synced = await watchVerification(account.id);
        s.toast(synced?.status === 'connected' ? `Akun "${account.label}" terhubung sebagai otak agent.` : (synced?.lastError ?? 'Sesi belum terhubung.'), synced?.status === 'connected' ? 'success' : 'error');
        return;
      }
      s.toast('Cookie sesi tidak diterima server. Menyelesaikan login lewat jendela jarak jauh.', 'error');
      setRemoteAccount(imported);
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Login Muse di aplikasi gagal.', 'error', e.errorId);
    } finally { setBusyId(null); }
  };

  const adopt = async (id: string) => {
    setBusyId(id);
    try {
      let account = await s.client.adoptManualMuse(id);
      setAccounts((list) => (list ?? []).map((x) => (x.id === account.id ? account : x)));
      if (account.status === 'verifying') {
        s.toast('Memverifikasi sesi di latar belakang…', 'info');
        account = (await watchVerification(id)) ?? account;
      }
      if (account.status === 'connected') setOpenedLocalId(null);
      s.toast(account.status === 'connected' ? `Akun "${account.label}" terhubung sebagai otak agent.` : (account.lastError ?? 'Sesi belum terhubung.'), account.status === 'connected' ? 'success' : 'error');
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Adopsi sesi gagal.', 'error', e.errorId);
    } finally { setBusyId(null); }
  };

  // Pantau akun 'verifying' sampai status final lalu beri toast hasil.
  const watchVerification = async (id: string): Promise<MuseAccount | null> => {
    for (let i = 0; i < 100; i++) {
      const list = await s.client.listMuseAccounts().catch(() => null);
      if (list) setAccounts(list);
      const found = list?.find((a) => a.id === id) ?? null;
      if (found && found.status !== 'verifying' && found.status !== 'connecting') return found;
      await new Promise((r) => setTimeout(r, 3000));
    }
    return null;
  };

  const testAccount = async (id: string) => {
    setBusyId(id);
    try {
      let account = await s.client.testMuseAccount(id);
      setAccounts((list) => (list ?? []).map((x) => (x.id === account.id ? account : x)));
      if (account.status === 'verifying') {
        s.toast('Memverifikasi sesi di latar belakang…', 'info');
        account = (await watchVerification(id)) ?? account;
      }
      s.toast(account.status === 'connected' ? `Akun "${account.label}" terhubung.` : (account.lastError ?? 'Sesi belum terhubung.'), account.status === 'connected' ? 'success' : 'error');
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Tes sesi gagal.', 'error', e.errorId);
    } finally { setBusyId(null); }
  };

  // Heartbeat manual: probe sesi + kuota nyata sekarang juga.
  const heartbeatAccount = async (id: string) => {
    setBusyId(id);
    try {
      const account = await s.client.heartbeatMuseAccount(id);
      setAccounts((list) => (list ?? []).map((x) => (x.id === account.id ? account : x)));
      s.toast(
        account.health.status === 'ok'
          ? `Sesi "${account.label}" sehat.`
          : account.health.status === 'dead'
            ? `Sesi "${account.label}" sudah tidak berlaku. Hubungkan lagi.`
            : `Sesi "${account.label}" belum bisa dipastikan (jaringan).`,
        account.health.status === 'ok' ? 'success' : 'error',
      );
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Cek sesi gagal.', 'error', e.errorId);
    } finally { setBusyId(null); }
  };

  // Audit leak-guard semua akun: bukti egress 3 lapis + cek sesi,
  // berurutan di engine. Chip tiap kartu diperbarui dari daftar segar.
  const auditAll = async () => {
    setAuditing(true);
    setAuditSummary('');
    try {
      const result = await s.client.auditAllMuseAccounts();
      const text = auditSummaryText(summarizeAudit(result.accounts));
      setAuditSummary(text);
      const list = await s.client.listMuseAccounts().catch(() => null);
      if (list) setAccounts(list);
      const summary = summarizeAudit(result.accounts);
      s.toast(
        summary.leak > 0
          ? `Audit selesai: ${text}. Perbaiki jaringan akun bocor.`
          : `Audit selesai: ${text}.`,
        summary.leak > 0 ? 'error' : 'success',
      );
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Audit semua akun gagal.', 'error', e.errorId);
    } finally { setAuditing(false); }
  };

  const importCookie = async (id: string, cookies: string) => {
    setBusyId(id);
    try {
      let account = await s.client.importMuseCookies(id, cookies);
      setAccounts((list) => (list ?? []).map((x) => (x.id === account.id ? account : x)));
      if (account.status === 'verifying') {
        s.toast('Memverifikasi sesi di latar belakang…', 'info');
        account = (await watchVerification(id)) ?? account;
      }
      s.toast(account.status === 'connected' ? `Akun "${account.label}" terhubung sebagai otak agent.` : (account.lastError ?? 'Sesi belum terhubung.'), account.status === 'connected' ? 'success' : 'error');
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Impor cookie gagal.', 'error', e.errorId);
    } finally { setBusyId(null); }
  };

  const addAccount = async () => {
    setAdding(true);
    try {
      const account = await s.client.createMuseAccount(label.trim(), loginAvailable ? mode : 'brain');
      setAccounts((list) => [...(list ?? []), account]);
      setLabel('');
      s.toast(mode === 'brain' || !loginAvailable
        ? 'Akun Muse dibuat. Klik "Hubungkan" untuk login.'
        : 'Slot manual dibuat. Klik "Hubungkan" untuk masuk di browser lokal.', 'success');
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Gagal membuat akun Muse.', 'error', e.errorId);
    } finally { setAdding(false); }
  };

  const remove = async (id: string) => {
    setBusyId(id);
    try {
      await s.client.deleteMuseAccount(id);
      setAccounts((list) => (list ?? []).filter((a) => a.id !== id));
      setConfirmDeleteId(null);
      s.toast('Akun Muse dan profil lokalnya dihapus.', 'success');
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Gagal menghapus akun Muse.', 'error', e.errorId);
    } finally { setBusyId(null); }
  };

  return (
    <section aria-label="Akun Muse" className={sectionCls}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="flex items-center gap-2 font-title text-title-md text-on-surface"><Sparkles size={16} aria-hidden /> Akun Muse</h2>
        <span className="ml-auto">
          <Button size="sm" variant="secondary" disabled={auditing || adding || !!busyId || accounts.length === 0} onClick={() => void auditAll()}>
            <ShieldCheck size={13} aria-hidden /> {auditing ? 'Mengaudit…' : 'Audit semua akun'}
          </Button>
        </span>
      </div>
      <p className="mt-1 font-body text-body-sm text-on-surface-variant">Akun muse.ai milikmu. Login selalu kamu lakukan sendiri; AstaMesh tidak pernah meminta kata sandi.</p>
      {auditSummary && (
        <p role="status" className="mt-1.5 font-body text-body-sm text-on-surface-variant">Hasil audit: {auditSummary}.</p>
      )}

      {loginAvailable && (
        <details className="glass-soft mt-4 rounded-lg p-3.5">
          <summary className="cursor-pointer font-label text-label-lg text-on-surface">
            <span className="inline-flex items-center gap-2"><ShieldCheck size={16} aria-hidden /> VPN WireGuard (lokal)</span>
            <span className="ml-2"><Chip tone={hasDefaultVpn ? 'primary' : 'neutral'}>{hasDefaultVpn ? 'Profil utama tersimpan' : 'Belum diatur'}</Chip></span>
          </summary>
          <p className="mt-2 font-body text-body-sm text-on-surface-variant">
            Impor satu file .conf dari penyedia VPN untuk semua slot. Kunci disimpan terenkripsi di engine lokal.
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <VpnImport label={hasDefaultVpn ? 'Ganti profil utama' : 'Impor profil utama'} disabled={vpnBusy || adding || !!busyId} onImport={saveDefault} />
            {hasDefaultVpn && <Button size="sm" variant="ghost" disabled={vpnBusy || adding || !!busyId}
              onClick={() => { if (window.confirm('Hapus profil utama? Slot yang memakainya tidak bisa dibuka sampai profil diganti.')) void saveDefault(null); }}>
              Hapus profil utama
            </Button>}
          </div>
        </details>
      )}

      <ProxyProfilesSection
        profiles={profiles}
        disabled={adding || !!busyId}
        onChanged={async () => {
          const [list, accts] = await Promise.all([
            s.client.listProxyProfiles().catch(() => profiles),
            s.client.listMuseAccounts().catch(() => accounts),
          ]);
          setProfiles(list);
          if (accts) setAccounts(accts);
        }}
      />

      <ul className="mt-4 space-y-3">
        {accounts.map((a) => {
          const busy = busyId === a.id || vpnBusy || auditing;
          const chip = egressChip(a.egress.verdict);
          const detailLines = egressDetailLines(a.egress.detail);
          const egressText = egressSummaryText(a.egress);
          return (
            <li key={a.id} className="glass-soft rounded-lg p-3.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-label text-label-lg text-on-surface">{a.label}</span>
                <Chip tone={MUSE_STATUS[a.status]?.tone ?? 'neutral'}>{MUSE_STATUS[a.status]?.label ?? a.status}</Chip>
                <span title={detailLines.length > 0 ? detailLines.join('\n') : 'Jalankan Audit semua akun atau Tes koneksi untuk bukti egress 3 lapis.'}>
                  <Chip tone={chip.tone}>{chip.label}</Chip>
                </span>
                {a.manualOnly && <Chip tone="neutral">Slot manual</Chip>}
                {!a.manualOnly && a.status === 'connected' && (
                  <Chip tone="neutral">{a.sessionMode === 'cookie' ? 'Sesi cookie' : 'Profil server'}</Chip>
                )}
                {!a.manualOnly && a.health.status && (
                  <Chip tone={a.health.status === 'ok' ? 'success' : a.health.status === 'dead' ? 'error' : 'warning'}>
                    {a.health.status === 'ok' ? 'Sesi sehat' : a.health.status === 'dead' ? 'Sesi mati' : 'Sesi belum pasti'}
                  </Chip>
                )}
                {!a.manualOnly && a.quota?.remainingTokens !== null && a.quota?.remainingTokens !== undefined && (
                  <Chip tone="primary">Sisa {a.quota.remainingTokens.toLocaleString('id-ID')} token</Chip>
                )}
                <span className="ml-auto flex flex-wrap items-center gap-2">
                  {a.status === 'verifying' ? (
                    <Button size="sm" variant="primary" disabled>
                      Memverifikasi…
                    </Button>
                  ) : a.status !== 'connected' ? (
                    <>
                      {!a.manualOnly && a.status === 'error' && (
                        <Button size="sm" variant="primary" disabled={busy} onClick={() => void testAccount(a.id)}>
                          <PlugZap size={13} aria-hidden /> {busy ? 'Memverifikasi…' : 'Verifikasi ulang'}
                        </Button>
                      )}
                      <Button size="sm" variant={a.status === 'error' && !a.manualOnly ? 'ghost' : 'primary'} disabled={busy || (a.manualOnly && !loginAvailable) || (a.network.mode === 'vpn' && !a.network.profile) || (a.network.mode === 'proxy' && !a.network.proxy.source)} onClick={() => void open(a.id)}>
                        {busy ? 'Memproses…' : !a.manualOnly && loginAvailable && openedLocalId === a.id ? 'Saya sudah login' : 'Hubungkan'}
                      </Button>
                    </>
                  ) : (
                    !a.manualOnly && (
                      <>
                        <Button size="sm" variant="secondary" disabled={busy} onClick={() => void testAccount(a.id)}>
                          <PlugZap size={13} aria-hidden /> {busy ? 'Menguji…' : 'Tes'}
                        </Button>
                        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void heartbeatAccount(a.id)}>
                          Cek sesi
                        </Button>
                      </>
                    )
                  )}
                  {confirmDeleteId === a.id ? (
                    <>
                      <Button size="sm" variant="danger" disabled={busy} onClick={() => void remove(a.id)}>
                        <Trash2 size={13} aria-hidden /> Ya, hapus
                      </Button>
                      <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmDeleteId(null)}>Batal</Button>
                    </>
                  ) : (
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmDeleteId(a.id)} aria-label={`Hapus akun ${a.label}`}>
                      <Trash2 size={13} aria-hidden /> Hapus
                    </Button>
                  )}
                </span>
              </div>
              {a.lastError && a.status !== 'connected' && (
                <p role="status" className="mt-1.5 font-body text-body-sm text-on-surface-variant">{a.lastError}</p>
              )}
              {!a.manualOnly && (a.identity?.email || a.health.checkedAt) && (
                <p className="mt-1.5 font-body text-body-sm text-on-surface-variant">
                  {a.identity?.email ? `Akun Muse: ${a.identity.email}` : ''}
                  {a.identity?.email && a.health.checkedAt ? ' · ' : ''}
                  {a.health.checkedAt ? `Sesi dicek ${new Date(a.health.checkedAt).toLocaleString('id-ID')}` : ''}
                </p>
              )}
              {egressText && (
                <p className="mt-1.5 font-body text-body-sm text-on-surface-variant">{egressText}</p>
              )}
              {a.egress.verdict === 'leak' && (
                <p role="alert" className="mt-1.5 font-body text-body-sm text-error">
                  Egress bocor: browser akun ini keluar lewat IP langsung server, bukan proxy/VPN-nya. Perbaiki jaringan akun ini lalu jalankan Tes koneksi.
                </p>
              )}
              <details className="mt-2">
                <summary className="cursor-pointer font-label text-label-sm text-on-surface-variant hover:text-on-surface">Lainnya</summary>
                <div className="mt-1">
                  {detailLines.length > 0 && (
                    <div className="mt-2 font-body text-body-sm text-on-surface-variant">
                      <div className="font-label text-label-sm">Bukti egress (leak-guard)</div>
                      {detailLines.map((line) => (
                        <div key={line}>{line}</div>
                      ))}
                    </div>
                  )}
                  <MuseUsageSection accountId={a.id} />
                  <MuseNetworkSection key={vpnRevision} account={a} available={loginAvailable} disabled={busy} profiles={profiles} hasEnvProxy={hasEnvProxy} hasServerProxy={hasServerProxy} serverProxyInvalid={serverProxyInvalid}
                    onSaved={(updated) => setAccounts((list) => (list ?? []).map((x) => (x.id === updated.id ? updated : x)))}
                  />
                  {!a.manualOnly && !loginAvailable && (
                    <MuseCookieImport disabled={busy} onImport={(cookies) => importCookie(a.id, cookies)} />
                  )}
                  {a.status === 'connected' && !a.manualOnly && loginAvailable && (
                    <div className="mt-2">
                      <Button size="sm" variant="ghost" disabled={busy} onClick={() => void open(a.id)}>Buka browser slot</Button>
                    </div>
                  )}
                </div>
              </details>
            </li>
          );
        })}
        {accounts.length === 0 && (
          <li className="font-body text-body-sm text-on-surface-variant">Belum ada akun Muse. Buat agent lewat tombol Tambah agent — login Muse muncul di dalam alurnya.</li>
        )}
      </ul>

      <details className="mt-4 border-t border-outline-variant pt-3">
        <summary className="cursor-pointer font-label text-label-lg text-on-surface">Tambah akun</summary>
        <form className="mt-3 space-y-3" onSubmit={(e) => { e.preventDefault(); void addAccount(); }}>
          <Field label="Label akun">
            <input value={label} onChange={(e) => setLabel(e.target.value)} className={inputCls} placeholder="Akun Utama" required />
          </Field>
          {loginAvailable && (
            <Field label="Mode akun" hint="Slot manual hanya browser muse.ai terpisah di engine lokal ini.">
              <select value={mode} onChange={(e) => setMode(e.target.value as 'brain' | 'manual')} className={inputCls}>
                <option value="brain">Akun Muse (otak agent)</option>
                <option value="manual">Slot manual (lokal saja)</option>
              </select>
            </Field>
          )}
          <Button type="submit" variant="primary" disabled={adding || vpnBusy || !label.trim()}>
            {adding ? 'Membuat…' : 'Buat akun'}
          </Button>
        </form>
      </details>
      {remoteAccount && (
        <RemoteLoginModal
          account={remoteAccount}
          onConnected={(account) => {
            setAccounts((list) => (list ?? []).map((x) => (x.id === account.id ? account : x)));
            setRemoteAccount(null);
          }}
          onClose={() => setRemoteAccount(null)}
        />
      )}
    </section>
  );
}

const MUSE_STATUS: Record<string, { label: string; tone: 'success' | 'warning' | 'error' | 'primary' | 'neutral' }> = {
  connected: { label: 'Terhubung', tone: 'success' },
  connecting: { label: 'Menghubungkan…', tone: 'primary' },
  verifying: { label: 'Memverifikasi sesi…', tone: 'primary' },
  expired: { label: 'Sesi kedaluwarsa', tone: 'warning' },
  quota_exhausted: { label: 'Kuota habis', tone: 'error' },
  disconnected: { label: 'Belum terhubung', tone: 'neutral' },
  error: { label: 'Error', tone: 'error' },
};

/** Inline cookie import for brain accounts on the public web engine. */
function MuseCookieImport({ disabled, onImport }: { disabled: boolean; onImport: (cookies: string) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  if (!open) {
    return (
      <div className="mt-2">
        <Button size="sm" variant="ghost" disabled={disabled} onClick={() => setOpen(true)}>
          Tempel cookie sesi
        </Button>
      </div>
    );
  }
  return (
    <div className="mt-2 space-y-2">
      <p className="font-body text-body-sm text-on-surface-variant">
        Login dulu di muse.ai, lalu salin cookie <code className="font-mono text-mono-sm">hatch_sess</code> dari
        DevTools → Application → Cookies, atau ekspor JSON. Cookie hanya dikirim ke engine milikmu.
      </p>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        className={inputCls + ' min-h-16 font-mono text-mono-sm'}
        placeholder="hatch_sess=… atau JSON ekspor cookie"
        autoComplete="off"
        aria-label="Cookie sesi muse.ai"
      />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="primary" disabled={disabled || !text.trim()} onClick={() => { const v = text; setText(''); void onImport(v); }}>
          Hubungkan
        </Button>
        <Button size="sm" variant="ghost" disabled={disabled} onClick={() => { setText(''); setOpen(false); }}>Batal</Button>
      </div>
    </div>
  );
}

/** Usage terukur (estimasi chars/4) + kuota nyata dari Muse bila
 * endpoint kuotanya menjawab. Sisa tidak pernah dikarang. */
function MuseUsageSection({ accountId }: { accountId: string }) {
  const s = useStore();
  const [usage, setUsage] = useState<import('../lib/types').MuseUsage | null>(null);
  const [quota, setQuota] = useState<import('../lib/types').MuseQuotaInfo | null>(null);
  const [note, setNote] = useState<string>('');

  useEffect(() => {
    let mounted = true;
    s.client.getMuseUsage(accountId)
      .then((r) => { if (mounted) { setUsage(r.usage); setQuota(r.quota); setNote(r.remainingNote); } })
      .catch(() => { if (mounted) setUsage(null); });
    return () => { mounted = false; };
  }, [s.client, accountId]);

  if (!usage) return null;
  const fmt = (n: number) => n.toLocaleString('id-ID');
  const row = (label: string, w: import('../lib/types').MuseUsageWindow) => (
    <div className="flex flex-wrap gap-x-3">
      <span className="font-label text-label-sm text-on-surface-variant">{label}</span>
      <span>{fmt(w.tokensIn + w.tokensOut)} token · {fmt(w.messages)} pesan</span>
    </div>
  );
  return (
    <div className="mt-2 font-body text-body-sm text-on-surface-variant">
      <div className="font-label text-label-sm">Usage terpakai (estimasi)</div>
      {row('Hari ini', usage.today)}
      {row('7 hari', usage.last7Days)}
      {row('Total', usage.total)}
      {usage.lastActiveAt && (
        <div>Terakhir aktif: {new Date(usage.lastActiveAt).toLocaleString('id-ID')}</div>
      )}
      {quota ? (
        <div>
          Kuota Muse: {quota.remainingTokens !== null ? `sisa ${fmt(quota.remainingTokens)} token` : 'sisa tidak diberikan'}
          {quota.limitTokens !== null ? ` dari ${fmt(quota.limitTokens)}` : ''}
          {quota.usedPct !== null ? ` · terpakai ${quota.usedPct}%` : ''}
          {` (dicek ${new Date(quota.checkedAt).toLocaleString('id-ID')})`}
        </div>
      ) : (
        <div>{note}</div>
      )}
    </div>
  );
}

function VpnImport({ label, disabled, onImport }: {
  label: string; disabled: boolean; onImport: (config: string) => Promise<void>;
}) {
  const s = useStore();
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input hidden type="file" accept=".conf" aria-label={label} ref={input} disabled={disabled}
        onChange={async e => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!file) return;
          if (!file.name.toLowerCase().endsWith('.conf') || file.size > 32768) {
            s.toast('Pilih file WireGuard .conf hingga 32 KB.', 'error');
            return;
          }
          try { await onImport(await file.text()); }
          catch { s.toast('File VPN tidak bisa dibaca.', 'error'); }
        }} />
      <Button size="sm" disabled={disabled} onClick={() => input.current?.click()}>{label}</Button>
    </>
  );
}

function ProxyProfilesSection({ profiles, disabled, onChanged }: {
  profiles: ProxyProfile[]; disabled: boolean; onChanged: () => Promise<void>;
}) {
  const s = useStore();
  const [editing, setEditing] = useState<ProxyProfile | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [testResult, setTestResult] = useState<Record<string, string>>({});
  const [name, setName] = useState('');
  const [protocol, setProtocol] = useState<'http' | 'socks5'>('http');
  const [host, setHost] = useState('');
  const [port, setPort] = useState('8443');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [country, setCountry] = useState('');
  const [isDefault, setIsDefault] = useState(false);

  const openForm = (p: ProxyProfile | null) => {
    setEditing(p);
    setName(p?.name ?? '');
    setProtocol(p?.protocol ?? 'http');
    setHost(p?.host ?? '');
    setPort(p ? String(p.port) : '8443');
    setUsername(p?.username ?? '');
    setPassword('');
    setCountry(p?.country ?? '');
    setIsDefault(p?.isDefault ?? profiles.length === 0);
    setFormOpen(true);
  };

  const submit = async () => {
    const portNum = Number(port);
    if (!name.trim() || !host.trim() || !Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      s.toast('Nama, host, dan port proxy (1-65535) wajib valid.', 'error');
      return;
    }
    if (country && !/^[a-zA-Z]{2}$/.test(country.trim())) {
      s.toast('Kode negara harus 2 huruf, mis. us atau id.', 'error');
      return;
    }
    setBusy(true);
    try {
      const input = {
        name: name.trim(), protocol, host: host.trim(), port: portNum,
        username: username.trim(),
        ...(password ? { password } : {}),
        country: country.trim() ? country.trim().toLowerCase() : null,
        isDefault,
      };
      if (editing) await s.client.updateProxyProfile(editing.id, input);
      else await s.client.createProxyProfile(input);
      setFormOpen(false);
      setEditing(null);
      await onChanged();
      s.toast('Profil proxy tersimpan. Password disimpan terenkripsi dan tidak ditampilkan lagi.', 'success');
    } catch (err) {
      s.toast((err as Error).message, 'error');
    } finally { setBusy(false); }
  };

  const remove = async (p: ProxyProfile) => {
    if (!window.confirm(`Hapus profil proxy "${p.name}"? Akun yang memakainya beralih ke default pengguna.`)) return;
    setBusy(true);
    try {
      await s.client.deleteProxyProfile(p.id);
      await onChanged();
      s.toast('Profil proxy dihapus.', 'success');
    } catch (err) {
      s.toast((err as Error).message, 'error');
    } finally { setBusy(false); }
  };

  const test = async (p: ProxyProfile) => {
    setTestResult((r) => ({ ...r, [p.id]: 'Menguji…' }));
    try {
      const r = await s.client.testProxyProfile(p.id);
      setTestResult((x) => ({ ...x, [p.id]: `IP keluar proxy · ${r.egressIp} · ${r.elapsedMs} ms` }));
    } catch (err) {
      setTestResult((x) => ({ ...x, [p.id]: `Tes gagal. ${(err as Error).message}` }));
    }
  };

  return (
    <details className="glass-soft mt-4 rounded-lg p-3.5">
      <summary className="cursor-pointer font-label text-label-lg text-on-surface">
        <span className="inline-flex items-center gap-2"><ShieldCheck size={16} aria-hidden /> Proxy Muse</span>
        <span className="ml-2"><Chip tone={profiles.length ? 'primary' : 'neutral'}>{profiles.length ? `${profiles.length} profil` : 'Belum diatur'}</Chip></span>
      </summary>
      <p className="mt-2 font-body text-body-sm text-on-surface-variant">
        Profil proxy HTTP/SOCKS5 untuk membuka Muse dan menjalankan akun Muse. Password disimpan terenkripsi di engine dan tidak pernah ditampilkan.
        Proxy rotating berarti IP keluar bisa berubah antar sesi.
      </p>
      {profiles.length > 0 && (
        <ul className="mt-3 space-y-2">
          {profiles.map((p) => (
            <li key={p.id} className="glass-card rounded-lg p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-label text-label-lg text-on-surface">{p.name}</span>
                {p.isDefault && <Chip tone="primary">Default</Chip>}
                <Chip tone="neutral">{p.protocol}://{p.host}:{p.port}</Chip>
                {p.country && <Chip tone="neutral">negara {p.country}</Chip>}
                <Chip tone={p.hasProxyPassword ? 'neutral' : 'warning'}>{p.hasProxyPassword ? 'password tersimpan' : 'tanpa password'}</Chip>
                <span className="ml-auto flex flex-wrap gap-1.5">
                  <Button size="sm" variant="ghost" disabled={disabled || busy} onClick={() => void test(p)}>Tes</Button>
                  <Button size="sm" variant="ghost" disabled={disabled || busy} onClick={() => openForm(p)}>Edit</Button>
                  <Button size="sm" variant="ghost" disabled={disabled || busy} onClick={() => void remove(p)}>Hapus</Button>
                </span>
              </div>
              {testResult[p.id] && <p role="status" className="mt-1.5 font-body text-body-sm text-on-surface-variant">{testResult[p.id]}</p>}
            </li>
          ))}
        </ul>
      )}
      {!formOpen ? (
        <div className="mt-3">
          <Button size="sm" variant="secondary" disabled={disabled || busy} onClick={() => openForm(null)}>
            <Plus size={13} aria-hidden /> Tambah profil proxy
          </Button>
        </div>
      ) : (
        <form className="mt-3 space-y-3" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Nama profil">
              <input value={name} onChange={(e) => setName(e.target.value)} className={inputCls} placeholder="Rotator US" required />
            </Field>
            <Field label="Protokol">
              <select value={protocol} onChange={(e) => setProtocol(e.target.value as 'http' | 'socks5')} className={inputCls}>
                <option value="http">HTTP</option>
                <option value="socks5">SOCKS5</option>
              </select>
            </Field>
            <Field label="Host">
              <input value={host} onChange={(e) => setHost(e.target.value)} className={inputCls} placeholder="proxies.example.com" required />
            </Field>
            <Field label="Port" hint="Port HTTP dan SOCKS5 penyedia biasanya berbeda.">
              <input value={port} onChange={(e) => setPort(e.target.value)} className={inputCls} inputMode="numeric" required />
            </Field>
            <Field label="Username">
              <input value={username} onChange={(e) => setUsername(e.target.value)} className={inputCls} autoComplete="off" />
            </Field>
            <Field label="Password" hint={editing?.hasProxyPassword ? 'Kosong = password tersimpan dipertahankan.' : undefined}>
              <input value={password} onChange={(e) => setPassword(e.target.value)} className={inputCls} type="password" autoComplete="new-password" placeholder={editing?.hasProxyPassword ? '•••••• (tersimpan)' : ''} />
            </Field>
            <Field label="Negara (opsional)" hint="2 huruf; username menjadi nama-country-xx saat dipakai.">
              <input value={country} onChange={(e) => setCountry(e.target.value.slice(0, 2))} className={inputCls} placeholder="us" maxLength={2} />
            </Field>
            <label className="flex items-center gap-2 self-end pb-1 font-body text-body-sm text-on-surface">
              <input type="checkbox" checked={isDefault} onChange={(e) => setIsDefault(e.target.checked)} />
              Jadikan default pengguna
            </label>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" variant="primary" disabled={busy}>{busy ? 'Menyimpan…' : editing ? 'Simpan perubahan' : 'Simpan profil'}</Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setFormOpen(false); setEditing(null); }}>Batal</Button>
          </div>
        </form>
      )}
    </details>
  );
}

/**
 * Ringkasan jaringan akun Muse. Login selalu di perangkat pemilik
 * (browser lokal/native); jaringan yang ditampilkan adalah jalur
 * eksekusi agent di server — keduanya tidak mengklaim IP yang sama.
 */
export function MuseNetworkSummary({ network, hasServerProxy, serverProxyInvalid }: {
  network: MuseNetworkInfo; hasServerProxy: boolean; serverProxyInvalid: boolean;
}) {
  const { mode, profile, proxy } = network;
  const serverLabel = mode === 'server-proxy'
    ? 'Proxy server Muse'
    : mode === 'proxy'
      ? proxy.source ? `proxy ${proxy.label ?? 'profilmu'}` : 'proxy (profil belum dipilih)'
      : mode === 'vpn'
        ? profile === 'slot' ? 'VPN WireGuard khusus' : profile ? 'VPN WireGuard utama' : 'VPN WireGuard (profil belum ada)'
        : 'koneksi langsung server';
  const chip = mode === 'server-proxy'
    ? <Chip tone={serverProxyInvalid ? 'warning' : 'primary'}>Proxy server Muse</Chip>
    : mode === 'proxy'
      ? proxy.source
        ? <Chip tone="primary">Proxy · {proxy.label ?? 'profil'}</Chip>
        : <Chip tone="warning">Proxy perlu profil</Chip>
      : mode === 'vpn'
        ? <Chip tone={profile ? 'primary' : 'warning'}>{profile === 'slot' ? 'VPN khusus' : profile ? 'VPN utama' : 'VPN perlu profil'}</Chip>
        : <Chip tone="neutral">Langsung</Chip>;
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">{chip}</div>
      <p className="mt-1.5 font-body text-body-sm text-on-surface-variant">
        Login di perangkat: browser lokal perangkatmu; hanya cookie sesi yang diunggah ke server.
      </p>
      <p className="font-body text-body-sm text-on-surface-variant">
        Jaringan agent di server: {serverLabel}.
      </p>
      {hasServerProxy && serverProxyInvalid && (
        <p className="font-body text-body-sm text-on-surface-variant">
          Proxy server Muse belum valid di konfigurasi server — agent tidak beralih ke koneksi langsung.
        </p>
      )}
    </div>
  );
}

function MuseNetworkSection({ account, available, disabled, profiles, hasEnvProxy, hasServerProxy, serverProxyInvalid, onSaved }: {
  account: MuseAccount; available: boolean; disabled: boolean;
  profiles: ProxyProfile[]; hasEnvProxy: boolean; hasServerProxy: boolean; serverProxyInvalid: boolean;
  onSaved: (a: MuseAccount) => void;
}) {
  const s = useStore();
  const [open, setOpen] = useState(false);
  const [action, setAction] = useState<'save' | 'test' | null>(null);
  const [result, setResult] = useState('');
  const [proxyChoice, setProxyChoice] = useState<string>(account.network.proxy.profileId ?? '');
  const { mode, profile, proxy } = account.network;
  const vpn = mode === 'vpn';
  const busy = disabled || !!action;
  const testDisabled = busy || (vpn && (!available || !profile)) || (mode === 'proxy' && !proxy.source);
  const save = async (update: MuseNetworkUpdate) => {
    setAction('save');
    setResult('');
    try {
      onSaved(await s.client.updateMuseNetwork(account.id, update));
      setOpen(false);
      s.toast('Jaringan slot disimpan.', 'success');
    } catch (err) {
      s.toast((err as Error).message, 'error');
    } finally { setAction(null); }
  };

  const test = async () => {
    setAction('test');
    setResult('');
    try {
      const r = await s.client.testMuseNetwork(account.id);
      const chip = egressChip(r.verdict);
      setResult(`IP keluar ${r.mode === 'vpn' ? 'VPN' : r.mode === 'server-proxy' ? 'proxy server' : r.mode === 'proxy' ? 'proxy' : 'langsung'} · ${r.egressIp} · ${r.elapsedMs} ms · leak-guard: ${chip.label}`);
      // Tes koneksi kini audit 3 lapis: segarkan chip kartu akun.
      const list = await s.client.listMuseAccounts().catch(() => null);
      const updated = list?.find((x) => x.id === account.id);
      if (updated) onSaved(updated);
    } catch (err) {
      setResult(`Tes gagal. ${(err as Error).message}`);
    } finally { setAction(null); }
  };

  return (
    <div className="mt-2.5 border-t border-outline-variant pt-2.5">
      <MuseNetworkSummary network={account.network} hasServerProxy={hasServerProxy} serverProxyInvalid={serverProxyInvalid} />
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {hasServerProxy && mode !== 'server-proxy' && (
          <Button size="sm" variant="primary" disabled={busy} onClick={() => void save({ mode: 'server-proxy' })}>
            Gunakan proxy server
          </Button>
        )}
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => setOpen(v => !v)} aria-expanded={open}>
          {open ? 'Tutup' : 'Atur jaringan'}
        </Button>
        <Button size="sm" variant="ghost" disabled={testDisabled} onClick={() => void test()}>
          {action === 'test' ? 'Menguji…' : 'Tes koneksi'}
        </Button>
      </div>
      {result && <p role="status" className="mt-1.5 break-words font-body text-body-sm text-on-surface-variant">{result}</p>}
      {open && (
        <div className="mt-2 space-y-3">
          <p className="font-body text-body-sm text-on-surface-variant">
            Browser hanya dibuka jika Muse bisa dijangkau lewat jaringan terpilih. Proxy rotating berarti IP keluar bisa berubah antar sesi.
          </p>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Mode jaringan">
            {!(vpn && !available) && (
              <Button size="sm" variant={mode === 'direct' ? 'primary' : 'ghost'} disabled={busy} onClick={() => void save({ mode: 'direct' })}>
                Langsung
              </Button>
            )}
            {available && (
              <Button size="sm" variant={vpn ? 'primary' : 'ghost'} disabled={busy} onClick={() => void save({ mode: 'vpn' })}>
                VPN WireGuard
              </Button>
            )}
            <Button size="sm" variant={mode === 'proxy' ? 'primary' : 'ghost'} disabled={busy} onClick={() => void save({ mode: 'proxy', proxyProfileId: proxyChoice || null })}>
              Proxy
            </Button>
            {hasServerProxy && (
              <Button size="sm" variant={mode === 'server-proxy' ? 'primary' : 'ghost'} disabled={busy} onClick={() => void save({ mode: 'server-proxy' })}>
                Proxy server
              </Button>
            )}
          </div>
          {vpn && !available && (
            <p className="font-body text-body-sm text-on-surface-variant">Mode VPN akun ini diatur di engine lokal. Beralih ke Proxy tersedia di sini.</p>
          )}
          {available && vpn && (
            <div className="flex flex-wrap gap-2">
              <VpnImport label={profile === 'slot' ? 'Ganti profil khusus' : 'Impor profil khusus'} disabled={busy}
                onImport={config => save({ mode: 'vpn', config })} />
              {profile === 'slot' && <Button size="sm" variant="ghost" disabled={busy}
                onClick={() => { if (window.confirm('Hapus profil khusus dan kembali ke VPN utama?')) void save({ mode: 'vpn', useDefault: true }); }}>
                Hapus profil khusus
              </Button>}
            </div>
          )}
          <div className="space-y-2">
            <Field label="Profil proxy" hint={hasEnvProxy ? 'Default pengguna memakai profil default; tanpa itu proxy bawaan engine dipakai.' : 'Default pengguna memakai profil defaultmu.'}>
              <select value={proxyChoice} onChange={(e) => setProxyChoice(e.target.value)} className={inputCls} aria-label="Profil proxy">
                <option value="">Default pengguna</option>
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}{p.isDefault ? ' (default)' : ''}</option>
                ))}
              </select>
            </Field>
            {profiles.length === 0 && (
              <p className="font-body text-body-sm text-on-surface-variant">
                Belum ada profil proxy. Tambahkan di bagian Proxy Muse di atas{hasEnvProxy ? ', atau pakai Default pengguna untuk proxy bawaan engine' : ''}.
              </p>
            )}
            <p className="font-body text-body-sm text-on-surface-variant">
              Di aplikasi desktop tanpa Chrome/Edge, autentikasi proxy pada jendela cadangan mungkin meminta kredensial lewat prompt sistem. Di Android, proxy SOCKS5 berpassword bisa terbatas — jendela jarak jauh selalu memakai proxy server.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}

export function GeminiCliSection() {
  const s = useStore();
  const [accounts, setAccounts] = useState<GeminiCliAccount[] | null>(null);
  const [label, setLabel] = useState('');
  const [adding, setAdding] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [testDetail, setTestDetail] = useState<Record<string, string>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const load = async () => {
    try {
      setAccounts(await s.client.listGeminiAccounts());
    } catch {
      // Engine lama tanpa endpoint akun Gemini: bagian ini disembunyikan.
      setAccounts(null);
    }
  };

  useEffect(() => { void load(); }, [s.client]);

  if (accounts === null) return null;

  const addAccount = async () => {
    setAdding(true);
    try {
      const acc = await s.client.createGeminiAccount(label.trim());
      setAccounts((list) => [...(list ?? []), acc]);
      setLabel('');
      s.toast('Akun Gemini CLI ditambah. Login sekali lewat terminal mesin engine untuk mengaktifkannya.', 'success');
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Gagal menambah akun Gemini CLI.', 'error', e.errorId);
      void load();
    } finally { setAdding(false); }
  };

  const test = async (acc: GeminiCliAccount) => {
    setBusyId(acc.id);
    try {
      const { result, status } = await s.client.testGeminiAccount(acc.id);
      setAccounts((list) => (list ?? []).map((a) => (a.id === acc.id ? { ...a, status } : a)));
      setTestDetail((m) => ({ ...m, [acc.id]: result.detail }));
      s.toast(result.ok ? 'Tes Gemini CLI berhasil.' : 'Tes Gemini CLI belum berhasil.', result.ok ? 'success' : 'error');
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      setTestDetail((m) => ({ ...m, [acc.id]: e.message ?? 'Tes gagal dijalankan.' }));
      s.toast(e.message ?? 'Tes Gemini CLI gagal.', 'error', e.errorId);
    } finally { setBusyId(null); }
  };

  const copyCommand = async (acc: GeminiCliAccount) => {
    try {
      await navigator.clipboard.writeText(acc.status.loginCommand);
      setCopiedId(acc.id);
      setTimeout(() => setCopiedId(null), 2000);
    } catch {
      s.toast('Gagal menyalin perintah. Salin manual dari teks di bawah.', 'error');
    }
  };

  const remove = async (id: string) => {
    setBusyId(id);
    try {
      await s.client.deleteGeminiAccount(id);
      setAccounts((list) => (list ?? []).filter((a) => a.id !== id));
      setConfirmDeleteId(null);
      s.toast('Akun Gemini CLI dihapus. Sesi login akun itu di engine ikut terhapus.', 'success');
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Gagal menghapus akun Gemini CLI.', 'error', e.errorId);
    } finally { setBusyId(null); }
  };

  const installed = accounts[0]?.status.installed;

  return (
    <section aria-label="Akun Gemini (CLI)" className={sectionCls}>
      <h2 className="flex items-center gap-2 font-title text-title-md text-on-surface"><Terminal size={16} aria-hidden /> Akun Gemini (CLI)</h2>
      <p className="mt-1 font-body text-body-sm text-on-surface-variant">Login Google milikmu di mesin engine, tanpa API key.</p>

      {installed === false && (
        <p className="mt-3 font-body text-body-sm text-on-surface-variant">
          Gemini CLI belum terpasang di mesin engine. Pasang dengan <code className="font-mono text-mono-sm">npm i -g @google/gemini-cli</code>, lalu muat ulang halaman ini.
        </p>
      )}

      <ul className="mt-4 space-y-3">
        {accounts.map((acc) => {
          const st = acc.status;
          const busy = busyId === acc.id;
          return (
            <li key={acc.id} className="glass-soft rounded-lg p-3.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-label text-label-lg text-on-surface">{acc.label}</span>
                {st.installed ? (
                  st.loggedIn
                    ? <Chip tone="success">Terhubung{st.version ? ` · v${st.version}` : ''}</Chip>
                    : <Chip tone="warning">Belum login</Chip>
                ) : (
                  <Chip tone="error">Belum terpasang</Chip>
                )}
                <span className="ml-auto flex flex-wrap items-center gap-2">
                  <Button size="sm" variant={st.loggedIn ? 'secondary' : 'primary'} disabled={busy || !st.installed} onClick={() => void test(acc)}>
                    <PlugZap size={13} aria-hidden /> {busy ? 'Menguji…' : st.loggedIn ? 'Tes' : 'Sudah login — Tes'}
                  </Button>
                  {confirmDeleteId === acc.id ? (
                    <>
                      <Button size="sm" variant="danger" disabled={busy} onClick={() => void remove(acc.id)}>
                        <Trash2 size={13} aria-hidden /> Ya, hapus
                      </Button>
                      <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmDeleteId(null)}>Batal</Button>
                    </>
                  ) : (
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmDeleteId(acc.id)} aria-label={`Hapus akun ${acc.label}`}>
                      <Trash2 size={13} aria-hidden /> Hapus
                    </Button>
                  )}
                </span>
              </div>

              {st.installed && !st.loggedIn && (
                <div className="mt-2.5 space-y-2">
                  <p className="font-body text-body-sm text-on-surface-variant">Jalankan perintah ini di terminal mesin engine, selesaikan login Google, lalu klik "Sudah login — Tes".</p>
                  <span className="flex flex-wrap items-center gap-2">
                    <code className="glass-soft rounded-md px-2 py-1 font-mono text-mono-sm text-on-surface">{st.loginCommand}</code>
                    <Button size="sm" variant="ghost" onClick={() => void copyCommand(acc)}>
                      <Copy size={13} aria-hidden /> {copiedId === acc.id ? 'Tersalin' : 'Salin'}
                    </Button>
                  </span>
                </div>
              )}

              {testDetail[acc.id] && <p className="mt-2 font-body text-body-sm text-on-surface-variant" role="status">{testDetail[acc.id]}</p>}
            </li>
          );
        })}
        {accounts.length === 0 && (
          <li className="font-body text-body-sm text-on-surface-variant">Belum ada akun Gemini CLI. Buat agent lewat tombol Tambah agent — pembuatan akun muncul di dalam alurnya.</li>
        )}
      </ul>

      <details className="mt-4 border-t border-outline-variant pt-3">
        <summary className="cursor-pointer font-label text-label-lg text-on-surface">Tambah akun</summary>
        <form className="mt-3 space-y-3" onSubmit={(e) => { e.preventDefault(); void addAccount(); }}>
          <Field label="Label akun">
            <input value={label} onChange={(e) => setLabel(e.target.value)} className={inputCls} placeholder="Akun Utama" required />
          </Field>
          <Button type="submit" variant="primary" disabled={adding || !label.trim()}>
            <Plus size={15} aria-hidden /> {adding ? 'Menambah…' : 'Tambah akun'}
          </Button>
        </form>
      </details>
    </section>
  );
}
