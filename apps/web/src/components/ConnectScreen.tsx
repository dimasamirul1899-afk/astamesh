import { useState } from 'react';
import { FlaskConical, LogIn, UserPlus } from 'lucide-react';
import { useStore } from '../lib/store';
import { Button, Field, cx, inputCls } from './ui';
import { loginEngine, loginWithEmail, registerWithEmail } from '../lib/api';

type Tab = 'masuk' | 'daftar';

export function ConnectScreen() {
  const s = useStore();
  const [tab, setTab] = useState<Tab>('masuk');
  const [baseUrl, setBaseUrl] = useState(s.connection.baseUrl);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassphrase, setShowPassphrase] = useState(false);
  const [passphrase, setPassphrase] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(
    s.loadError && s.loadError.errorId !== 'ERR-AUTH' ? `${s.loadError.message} (${s.loadError.errorId})` : null,
  );

  const submit = async () => {
    setBusy(true);
    setMsg(null);
    try {
      if (showPassphrase) {
        const { token } = await loginEngine(baseUrl, passphrase);
        s.setConnection({ mode: 'engine', baseUrl, token });
        return;
      }
      const result =
        tab === 'daftar'
          ? await registerWithEmail(baseUrl, name.trim(), email.trim(), password)
          : await loginWithEmail(baseUrl, email.trim(), password);
      s.setMe(result);
      s.setConnection({ mode: 'engine', baseUrl, token: result.token });
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      setMsg(`${e.message ?? 'Engine tidak menjawab.'} (${e.errorId ?? ''})`);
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
        'min-h-10 flex-1 cursor-pointer rounded-[var(--radius-button)] px-3 text-sm transition-colors duration-[var(--motion-fast)]',
        tab === id ? 'bg-accent-tint font-semibold text-accent' : 'text-ink-2 hover:bg-hover',
      )}
    >
      {label}
    </button>
  );

  return (
    <main className="flex min-h-dvh items-center justify-center bg-canvas px-4 py-10">
      <div className="w-full max-w-md">
        <div className="flex items-center gap-2.5">
          <span className="flex h-9 w-9 items-center justify-center rounded-[10px] bg-accent text-lg font-bold text-on-accent" aria-hidden>A</span>
          <h1 className="text-xl font-semibold tracking-[-0.02em]">AstaMesh</h1>
        </div>
        <p className="mt-2 text-sm leading-relaxed text-ink-2">
          Workspace tempat agent-agent Anda bekerja dalam satu ruang. Masuk dengan email Anda, atau buat akun baru — workspace pribadi Anda langsung siap dipakai.
        </p>

        <form className="mt-5 space-y-4 rounded-[var(--radius-card)] bg-raised p-5 shadow-card" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          {!showPassphrase && (
            <div className="flex gap-1 rounded-[var(--radius-button)] bg-sunken p-1" role="tablist" aria-label="Masuk atau daftar">
              {tabBtn('masuk', 'Masuk')}
              {tabBtn('daftar', 'Daftar')}
            </div>
          )}

          {showPassphrase ? (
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
            </>
          )}

          <Field label="Alamat engine" hint="Kosongkan bila UI disajikan engine dari origin yang sama.">
            <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} className={inputCls} placeholder="http://127.0.0.1:8787" />
          </Field>

          {msg && <p className="text-sm text-ink-2" role="alert">{msg}</p>}

          <Button type="submit" variant="primary" className="w-full" disabled={busy}>
            {showPassphrase ? (
              <><LogIn size={15} aria-hidden /> {busy ? 'Menyambungkan…' : 'Masuk dengan passphrase'}</>
            ) : tab === 'daftar' ? (
              <><UserPlus size={15} aria-hidden /> {busy ? 'Membuat akun…' : 'Buat akun dan masuk'}</>
            ) : (
              <><LogIn size={15} aria-hidden /> {busy ? 'Masuk…' : 'Masuk'}</>
            )}
          </Button>

          <div className="flex items-center justify-between gap-2">
            <button type="button" className="cursor-pointer text-[13px] font-medium text-accent hover:underline" onClick={() => { setShowPassphrase(!showPassphrase); setMsg(null); }}>
              {showPassphrase ? 'Masuk dengan email' : 'Masuk dengan passphrase engine'}
            </button>
            <button type="button" className="inline-flex cursor-pointer items-center gap-1 text-[13px] font-medium text-ink-3 hover:text-ink-2" onClick={() => s.setConnection({ mode: 'mock', baseUrl, token: '' })}>
              <FlaskConical size={13} aria-hidden /> Mode mock
            </button>
          </div>
        </form>
        <p className="mt-3 text-center text-xs text-ink-3">Kredensial agent tidak pernah meninggalkan engine; klien hanya memegang token sesi Anda.</p>
      </div>
    </main>
  );
}
