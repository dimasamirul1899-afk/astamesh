import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, KeyRound, LogIn, MailCheck, UserPlus, XCircle } from 'lucide-react';
import { useStore } from '../lib/store';
import { Button, Field, Logo, cx, inputCls } from './ui';
import {
  SHOW_ENGINE_FIELD,
  fetchAuthConfig,
  loginEngine,
  loginWithEmail,
  registerWithEmail,
  requestPasswordReset,
  resetPasswordWithToken,
  verifyEmailToken,
} from '../lib/api';
import { TurnstileWidget, type TurnstileHandle } from './Turnstile';
import { ConnectDownloads } from './DownloadButtons';

type Tab = 'masuk' | 'daftar';
type Mode = 'auth' | 'forgot' | 'forgot-sent';

function useAuthConfig(baseUrl: string): { siteKey: string | null; googleLogin: boolean } {
  const [cfg, setCfg] = useState<{ siteKey: string | null; googleLogin: boolean }>({ siteKey: null, googleLogin: false });
  useEffect(() => {
    let alive = true;
    fetchAuthConfig(baseUrl)
      .then((c) => { if (alive) setCfg({ siteKey: c.turnstileSiteKey, googleLogin: c.googleLogin }); })
      .catch(() => { if (alive) setCfg({ siteKey: null, googleLogin: false }); });
    return () => { alive = false; };
  }, [baseUrl]);
  return cfg;
}

function GoogleIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 48 48" aria-hidden focusable="false">
      <path fill="#FFC107" d="M43.6 20.1H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 13 4 4 13 4 24s9 20 20 20 20-9 20-20c0-1.3-.1-2.6-.4-3.9z" />
      <path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.1H42V20H24v8h11.3c-.8 2.3-2.3 4.3-4.1 5.6l6.2 5.2C36.9 39.2 44 34 44 24c0-1.3-.1-2.6-.4-3.9z" />
    </svg>
  );
}

function AuthHeader() {
  return (
    <>
      <div className="flex items-center gap-2.5">
        <Logo size={36} />
        <h1 className="font-headline text-headline-md text-on-surface">AstaMesh</h1>
      </div>
      <p className="mt-2 font-body text-body-sm text-on-surface-variant">
        Workspace tempat agent-agent Anda bekerja dalam satu ruang. Masuk dengan email Anda, atau buat akun baru — workspace pribadi Anda langsung siap dipakai.
      </p>
    </>
  );
}

export function ConnectScreen({ notice }: { notice?: string }) {
  const s = useStore();
  const [tab, setTab] = useState<Tab>('masuk');
  const [mode, setMode] = useState<Mode>('auth');
  const [baseUrl, setBaseUrl] = useState(s.connection.baseUrl);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassphrase, setShowPassphrase] = useState(false);
  const [passphrase, setPassphrase] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(
    notice ?? (s.loadError && s.loadError.errorId !== 'ERR-AUTH' ? `${s.loadError.message} (${s.loadError.errorId})` : null),
  );
  const { siteKey, googleLogin } = useAuthConfig(baseUrl);
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const turnstileRef = useRef<TurnstileHandle | null>(null);
  const needsTurnstile = siteKey !== null && !showPassphrase;

  const submit = async () => {
    setBusy(true);
    setMsg(null);
    try {
      if (mode === 'forgot') {
        await requestPasswordReset(baseUrl, email.trim(), turnstileToken ?? undefined);
        setMode('forgot-sent');
        return;
      }
      if (showPassphrase) {
        const { token } = await loginEngine(baseUrl, passphrase);
        s.setConnection({ baseUrl, token });
        return;
      }
      const result =
        tab === 'daftar'
          ? await registerWithEmail(baseUrl, name.trim(), email.trim(), password, turnstileToken ?? undefined)
          : await loginWithEmail(baseUrl, email.trim(), password, turnstileToken ?? undefined);
      s.setMe(result);
      s.setConnection({ baseUrl, token: result.token });
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      setMsg(`${e.message ?? 'Engine tidak menjawab.'} (${e.errorId ?? ''})`);
      turnstileRef.current?.reset();
    } finally {
      setBusy(false);
    }
  };

  const tabBtn = (id: Tab, label: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={tab === id}
      onClick={() => { setTab(id); setMsg(null); }}
      className={cx(
        'min-h-10 flex-1 cursor-pointer rounded-sm px-3 transition-colors duration-[var(--motion-state)]',
        tab === id
          ? 'bg-surface-container-lowest font-label text-label-lg text-on-surface shadow-sm'
          : 'font-body text-body-sm text-on-surface-variant hover:bg-surface-container',
      )}
    >
      {label}
    </button>
  );

  const submitDisabled = busy || (needsTurnstile && !turnstileToken);

  return (
    <main className="flex min-h-dvh items-center justify-center px-4 py-10 sm:px-6 lg:px-10">
      <div className="grid w-full max-w-6xl items-center gap-8 lg:grid-cols-[1fr_440px] lg:gap-14">
        <section className="hidden lg:block" aria-label="Tentang AstaMesh">
          <AuthHeader />
          <ul className="mt-8 space-y-3">
            {[
              ['Otak agent pilihanmu', 'Sesi Muse, GPT lewat Codex, Gemini CLI, API model, atau CLI lokal — tiap agent dengan otaknya sendiri.'],
              ['Handoff terstruktur', 'Agent meneruskan tugas dengan kontrak dan bukti; verifier independen menutup pekerjaan.'],
              ['Memori bersama', 'Keputusan dan hasil kerja tersimpan berlapis, bisa dicari semua agent di workspace.'],
            ].map(([title, body]) => (
              <li key={title} className="glass-card rounded-lg p-4">
                <p className="font-title text-title-md text-on-surface">{title}</p>
                <p className="mt-1 font-body text-body-sm text-on-surface-variant">{body}</p>
              </li>
            ))}
          </ul>
        </section>
        <div className="w-full max-w-md justify-self-center lg:max-w-none">
          <div className="lg:hidden"><AuthHeader /></div>

        {mode === 'forgot-sent' ? (
          <div className="mt-5 space-y-4 glass-auth rounded-xl p-6">
            <p className="flex items-start gap-2 font-body text-body-sm text-on-surface-variant">
              <MailCheck size={17} className="mt-0.5 shrink-0 text-success" aria-hidden />
              Bila email terdaftar, tautan reset sudah dikirim. Periksa kotak masuk (dan folder spam), lalu buka tautannya untuk membuat kata sandi baru. Tautan berlaku 1 jam.
            </p>
            <Button type="button" variant="primary" className="w-full" onClick={() => { setMode('auth'); setTab('masuk'); setMsg(null); }}>
              Kembali ke layar masuk
            </Button>
          </div>
        ) : (
          <form className="mt-5 space-y-4 glass-auth rounded-xl p-6" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
            {mode === 'auth' && !showPassphrase && (
              <div className="glass-soft flex gap-1 rounded-md p-1" role="tablist" aria-label="Masuk atau daftar">
                {tabBtn('masuk', 'Masuk')}
                {tabBtn('daftar', 'Daftar')}
              </div>
            )}

            {mode === 'forgot' ? (
              <>
                <p className="font-body text-body-sm text-on-surface-variant">
                  Masukkan email akunmu. Kami kirim tautan untuk membuat kata sandi baru.
                </p>
                <Field label="Email">
                  <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} className={inputCls} placeholder="nama@email.com" autoComplete="email" required />
                </Field>
              </>
            ) : showPassphrase ? (
              <Field label="Passphrase engine" hint="Khusus instalasi lokal lama (sidecar desktop). Masuk sebagai owner engine.">
                <input type="password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} className={inputCls} placeholder="Passphrase" autoComplete="current-password" required />
              </Field>
            ) : (
              <>
                {tab === 'daftar' && (
                  <Field label="Nama">
                    <input value={name} onChange={(e) => setName(e.target.value)} className={inputCls} placeholder="Nama Anda" autoComplete="name" required />
                  </Field>
                )}
                <Field label="Email">
                  <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} className={inputCls} placeholder="nama@email.com" autoComplete="email" required />
                </Field>
                <Field label="Kata sandi" hint={tab === 'daftar' ? 'Minimal 8 karakter.' : undefined}>
                  <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} className={inputCls} placeholder="Kata sandi" autoComplete={tab === 'daftar' ? 'new-password' : 'current-password'} required />
                </Field>
                {tab === 'masuk' && (
                  <div className="-mt-2 text-right">
                    <button type="button" className="cursor-pointer font-label text-label-lg text-primary hover:underline" onClick={() => { setMode('forgot'); setMsg(null); }}>
                      Lupa kata sandi?
                    </button>
                  </div>
                )}
              </>
            )}

            {SHOW_ENGINE_FIELD && (
              <Field label="Alamat engine" hint="Engine AstaMesh yang melayani akun dan agent Anda.">
                <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} className={inputCls} placeholder="http://127.0.0.1:8787" />
              </Field>
            )}

            {needsTurnstile && siteKey && (
              <TurnstileWidget siteKey={siteKey} onToken={setTurnstileToken} handleRef={turnstileRef} />
            )}

            {msg && <p className="rounded-sm border border-error bg-error-container px-3 py-2 font-body text-body-sm text-on-error-container" role="alert">{msg}</p>}

            {googleLogin && mode === 'auth' && !showPassphrase && (
              <>
                <Button
                  type="button"
                  variant="secondary"
                  className="w-full"
                  onClick={() => { window.location.href = `${baseUrl.replace(/\/$/, '')}/api/auth/google/start`; }}
                >
                  <GoogleIcon /> Masuk dengan Google
                </Button>
                <div className="flex items-center gap-3" aria-hidden>
                  <span className="h-px flex-1 bg-outline-variant" />
                  <span className="font-label text-label-sm text-on-surface-variant">atau</span>
                  <span className="h-px flex-1 bg-outline-variant" />
                </div>
              </>
            )}

            <Button type="submit" variant="primary" className="w-full" disabled={submitDisabled}>
              {mode === 'forgot' ? (
                <><KeyRound size={15} aria-hidden /> {busy ? 'Mengirim…' : 'Kirim tautan reset'}</>
              ) : showPassphrase ? (
                <><LogIn size={15} aria-hidden /> {busy ? 'Menyambungkan…' : 'Masuk dengan passphrase'}</>
              ) : tab === 'daftar' ? (
                <><UserPlus size={15} aria-hidden /> {busy ? 'Membuat akun…' : 'Buat akun dan masuk'}</>
              ) : (
                <><LogIn size={15} aria-hidden /> {busy ? 'Masuk…' : 'Masuk'}</>
              )}
            </Button>

            <div className="flex items-center justify-between gap-2">
              {mode === 'forgot' ? (
                <button type="button" className="cursor-pointer font-label text-label-lg text-primary hover:underline" onClick={() => { setMode('auth'); setMsg(null); }}>
                  Kembali ke layar masuk
                </button>
              ) : (
                <button type="button" className="cursor-pointer font-label text-label-lg text-primary hover:underline" onClick={() => { setShowPassphrase(!showPassphrase); setMsg(null); }}>
                  {showPassphrase ? 'Masuk dengan email' : 'Masuk dengan passphrase engine'}
                </button>
              )}
            </div>
          </form>
        )}
        <ConnectDownloads baseUrl={baseUrl} />
        <p className="mt-3 text-center font-label text-label-sm text-on-surface-variant">Kredensial agent tidak pernah meninggalkan engine; klien hanya memegang token sesi Anda.</p>
        </div>
      </div>
    </main>
  );
}

/**
 * Layar hasil tautan email (?verify=TOKEN / ?reset=TOKEN). Dirender App saat
 * URL membawa token; token dibersihkan dari URL oleh pemanggil.
 */
export function AuthLinkScreen({
  kind,
  token,
  onDone,
}: {
  kind: 'verify' | 'reset';
  token: string;
  onDone: (notice?: string) => void;
}) {
  const s = useStore();
  const baseUrl = s.connection.baseUrl;
  const [state, setState] = useState<'working' | 'ok' | 'error' | 'form'>('working');
  const [msg, setMsg] = useState<string | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (kind === 'reset') {
      setState('form');
      return;
    }
    let alive = true;
    verifyEmailToken(baseUrl, token)
      .then(async () => {
        if (!alive) return;
        setState('ok');
        await s.refreshMe();
      })
      .catch((err: unknown) => {
        if (!alive) return;
        const e = err as { message?: string };
        setMsg(e.message ?? 'Verifikasi gagal. Minta tautan baru dari banner di aplikasi.');
        setState('error');
      });
    return () => { alive = false; };
    // s.refreshMe stabil per klien; jalankan sekali per token.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, token, baseUrl]);

  const submitReset = useCallback(async () => {
    if (newPassword.length < 8) {
      setMsg('Kata sandi minimal 8 karakter.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setMsg('Konfirmasi kata sandi tidak sama.');
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      await resetPasswordWithToken(baseUrl, token, newPassword);
      // Semua sesi dicabut server — bersihkan token lokal lalu ke layar masuk.
      s.setConnection({ ...s.connection, token: '' });
      onDone('Kata sandi berhasil diganti. Silakan masuk dengan kata sandi baru.');
    } catch (err) {
      const e = err as { message?: string };
      setMsg(e.message ?? 'Reset kata sandi gagal.');
    } finally {
      setBusy(false);
    }
  }, [baseUrl, token, newPassword, confirmPassword, s, onDone]);

  return (
    <main className="flex min-h-dvh items-center justify-center px-4 py-10">
      <div className="w-full max-w-md">
        <AuthHeader />
        <div className="mt-5 space-y-4 glass-auth rounded-xl p-6">
          {kind === 'verify' && state === 'working' && (
            <p className="font-body text-body-sm text-on-surface-variant" role="status">Memverifikasi email…</p>
          )}
          {kind === 'verify' && state === 'ok' && (
            <>
              <p className="flex items-start gap-2 font-body text-body-sm text-on-surface-variant">
                <CheckCircle2 size={17} className="mt-0.5 shrink-0 text-success" aria-hidden />
                Email terverifikasi. Akunmu kini terlindungi dan bisa memulihkan kata sandi bila lupa.
              </p>
              <Button type="button" variant="primary" className="w-full" onClick={() => onDone()}>
                Lanjut ke AstaMesh
              </Button>
            </>
          )}
          {kind === 'verify' && state === 'error' && (
            <>
              <p className="flex items-start gap-2 font-body text-body-sm text-on-surface-variant" role="alert">
                <XCircle size={17} className="mt-0.5 shrink-0 text-error" aria-hidden />
                {msg}
              </p>
              <Button type="button" variant="primary" className="w-full" onClick={() => onDone()}>
                Lanjut ke AstaMesh
              </Button>
            </>
          )}
          {kind === 'reset' && state === 'form' && (
            <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void submitReset(); }}>
              <p className="font-body text-body-sm text-on-surface-variant">Buat kata sandi baru untuk akunmu. Setelah disimpan, semua sesi login akan dicabut.</p>
              <Field label="Kata sandi baru" hint="Minimal 8 karakter.">
                <input type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} className={inputCls} placeholder="Kata sandi baru" autoComplete="new-password" required />
              </Field>
              <Field label="Ulangi kata sandi baru">
                <input type="password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} className={inputCls} placeholder="Ulangi kata sandi baru" autoComplete="new-password" required />
              </Field>
              {msg && <p className="rounded-sm border border-error bg-error-container px-3 py-2 font-body text-body-sm text-on-error-container" role="alert">{msg}</p>}
              <Button type="submit" variant="primary" className="w-full" disabled={busy || newPassword.length < 8 || !confirmPassword}>
                <KeyRound size={15} aria-hidden /> {busy ? 'Menyimpan…' : 'Simpan kata sandi baru'}
              </Button>
            </form>
          )}
        </div>
      </div>
    </main>
  );
}
