import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, FlaskConical, KeyRound, LogIn, MailCheck, UserPlus, XCircle } from 'lucide-react';
import { useStore } from '../lib/store';
import { Button, Field, Logo, cx, inputCls } from './ui';
import {
  fetchAuthConfig,
  loginEngine,
  loginWithEmail,
  registerWithEmail,
  requestPasswordReset,
  resetPasswordWithToken,
  verifyEmailToken,
} from '../lib/api';
import { TurnstileWidget, type TurnstileHandle } from './Turnstile';

type Tab = 'masuk' | 'daftar';
type Mode = 'auth' | 'forgot' | 'forgot-sent';

function useTurnstileSiteKey(baseUrl: string): string | null {
  const [siteKey, setSiteKey] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    fetchAuthConfig(baseUrl)
      .then((cfg) => { if (alive) setSiteKey(cfg.turnstileSiteKey); })
      .catch(() => { if (alive) setSiteKey(null); });
    return () => { alive = false; };
  }, [baseUrl]);
  return siteKey;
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
  const siteKey = useTurnstileSiteKey(baseUrl);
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
        s.setConnection({ mode: 'engine', baseUrl, token });
        return;
      }
      const result =
        tab === 'daftar'
          ? await registerWithEmail(baseUrl, name.trim(), email.trim(), password, turnstileToken ?? undefined)
          : await loginWithEmail(baseUrl, email.trim(), password, turnstileToken ?? undefined);
      s.setMe(result);
      s.setConnection({ mode: 'engine', baseUrl, token: result.token });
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
          ? 'border border-outline-variant bg-surface font-label text-label-lg text-on-surface'
          : 'font-body text-body-sm text-on-surface-variant hover:bg-surface-container',
      )}
    >
      {label}
    </button>
  );

  const submitDisabled = busy || (needsTurnstile && !turnstileToken);

  return (
    <main className="flex min-h-dvh items-center justify-center bg-background px-4 py-10">
      <div className="w-full max-w-md">
        <AuthHeader />

        {mode === 'forgot-sent' ? (
          <div className="mt-5 space-y-4 rounded-lg border border-outline-variant bg-surface p-5 shadow-card">
            <p className="flex items-start gap-2 font-body text-body-sm text-on-surface-variant">
              <MailCheck size={17} className="mt-0.5 shrink-0 text-success" aria-hidden />
              Bila email terdaftar, tautan reset sudah dikirim. Periksa kotak masuk (dan folder spam), lalu buka tautannya untuk membuat kata sandi baru. Tautan berlaku 1 jam.
            </p>
            <Button type="button" variant="primary" className="w-full" onClick={() => { setMode('auth'); setTab('masuk'); setMsg(null); }}>
              Kembali ke layar masuk
            </Button>
          </div>
        ) : (
          <form className="mt-5 space-y-4 rounded-lg border border-outline-variant bg-surface p-5 shadow-card" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
            {mode === 'auth' && !showPassphrase && (
              <div className="flex gap-1 rounded-sm bg-surface-container p-1" role="tablist" aria-label="Masuk atau daftar">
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

            <Field label="Alamat engine" hint="Kosongkan bila UI disajikan engine dari origin yang sama.">
              <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} className={inputCls} placeholder="http://127.0.0.1:8787" />
            </Field>

            {needsTurnstile && siteKey && (
              <TurnstileWidget siteKey={siteKey} onToken={setTurnstileToken} handleRef={turnstileRef} />
            )}

            {msg && <p className="rounded-sm border border-error bg-error-container px-3 py-2 font-body text-body-sm text-on-error-container" role="alert">{msg}</p>}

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
              <button type="button" className="inline-flex cursor-pointer items-center gap-1 font-label text-label-lg text-on-surface-variant hover:text-on-surface" onClick={() => s.setConnection({ mode: 'mock', baseUrl, token: '' })}>
                <FlaskConical size={13} aria-hidden /> Mode mock
              </button>
            </div>
          </form>
        )}
        <p className="mt-3 text-center font-label text-label-sm text-on-surface-variant">Kredensial agent tidak pernah meninggalkan engine; klien hanya memegang token sesi Anda.</p>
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
    <main className="flex min-h-dvh items-center justify-center bg-background px-4 py-10">
      <div className="w-full max-w-md">
        <AuthHeader />
        <div className="mt-5 space-y-4 rounded-lg border border-outline-variant bg-surface p-5 shadow-card">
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
