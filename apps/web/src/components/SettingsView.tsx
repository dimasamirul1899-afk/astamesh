import { useState } from 'react';
import { Monitor, Moon, Sun, PlugZap, Wallet } from 'lucide-react';
import { useStore, type ThemePref } from '../lib/store';
import { Button, Field, cx, inputCls } from './ui';
import { fmtNumber } from '../lib/format';
import { createClient, loginEngine } from '../lib/api';

export function SettingsView() {
  const s = useStore();
  const [baseUrl, setBaseUrl] = useState(s.connection.baseUrl);
  const [token, setToken] = useState(s.connection.token);
  const [passphrase, setPassphrase] = useState('');
  const [mode, setMode] = useState(s.connection.mode);
  const [testing, setTesting] = useState(false);
  const [testMsg, setTestMsg] = useState<string | null>(null);

  const test = async () => {
    setTesting(true);
    setTestMsg(null);
    try {
      const c = createClient({ mode, baseUrl, token });
      const h = await c.health();
      setTestMsg(`Engine menjawab dalam ${h.latencyMs} ms.`);
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      setTestMsg(`${e.message ?? 'Engine tidak menjawab.'} (${e.errorId ?? ''})`);
    } finally { setTesting(false); }
  };

  const themes: { id: ThemePref; label: string; icon: typeof Sun }[] = [
    { id: 'light', label: 'Terang', icon: Sun },
    { id: 'dark', label: 'Gelap', icon: Moon },
    { id: 'system', label: 'Ikuti sistem', icon: Monitor },
  ];

  return (
    <div className="scroll-area min-w-0 flex-1 overflow-y-auto bg-canvas">
      <div className="mx-auto max-w-[720px] space-y-6 px-4 py-5 sm:px-6">
        <section aria-label="Koneksi engine" className="rounded-[var(--radius-card)] bg-raised p-5 shadow-card">
          <h2 className="text-base font-semibold">Koneksi engine</h2>
          <p className="mt-1 text-sm text-ink-2">Klien ini berbicara ke satu engine AstaMesh. Mode mock menjalankan simulasi lokal untuk mencoba UI tanpa server.</p>
          <div className="mt-4 space-y-4">
            <Field label="Mode">
              <select value={mode} onChange={(e) => setMode(e.target.value as 'mock' | 'engine')} className={inputCls}>
                <option value="engine">Engine nyata</option>
                <option value="mock">Mock (simulasi lokal)</option>
              </select>
            </Field>
            {mode === 'engine' && (
              <>
                <Field label="Alamat engine" hint="Contoh: http://100.64.0.10:4310 lewat Tailscale, atau http://localhost:4310.">
                  <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} className={inputCls} placeholder="http://localhost:4310" />
                </Field>
                <Field label="Passphrase engine" hint="Isi untuk masuk ulang dan menerbitkan token sesi baru. Kosongkan bila memakai token di bawah.">
                  <input type="password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} className={inputCls} placeholder="Passphrase" autoComplete="current-password" />
                </Field>
                <Field label="Token akses" hint="Token Bearer dari engine. Tersimpan di perangkat ini saja.">
                  <input type="password" value={token} onChange={(e) => setToken(e.target.value)} className={inputCls} placeholder="Token" autoComplete="off" />
                </Field>
              </>
            )}
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" disabled={testing} onClick={() => void test()}>
                <PlugZap size={15} aria-hidden /> {testing ? 'Menguji…' : 'Tes koneksi'}
              </Button>
              <Button variant="primary" onClick={() => void (async () => {
                try {
                  const finalToken = mode === 'engine' && passphrase ? (await loginEngine(baseUrl, passphrase)).token : token;
                  s.setConnection({ mode, baseUrl, token: finalToken });
                  s.toast('Pengaturan koneksi disimpan.', 'success');
                } catch (err) {
                  const e = err as { message?: string; errorId?: string };
                  s.toast(e.message ?? 'Login gagal.', 'error', e.errorId);
                }
              })()}>
                Simpan dan hubungkan
              </Button>
            </div>
            {testMsg && <p className="text-sm text-ink-2" role="status">{testMsg}</p>}
          </div>
        </section>

        <section aria-label="Tema tampilan" className="rounded-[var(--radius-card)] bg-raised p-5 shadow-card">
          <h2 className="text-base font-semibold">Tema</h2>
          <div className="mt-3 flex flex-wrap gap-2" role="radiogroup" aria-label="Pilihan tema">
            {themes.map((t) => (
              <button
                key={t.id}
                type="button"
                role="radio"
                aria-checked={s.theme === t.id}
                onClick={() => s.setTheme(t.id)}
                className={cx(
                  'inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-[var(--radius-button)] px-3.5 text-sm transition-colors duration-[var(--motion-fast)]',
                  s.theme === t.id ? 'bg-accent-tint font-semibold text-accent' : 'bg-sunken text-ink-2 hover:bg-hover',
                )}
              >
                <t.icon size={15} aria-hidden /> {t.label}
              </button>
            ))}
          </div>
        </section>

        <section aria-label="Budget per ruang" className="rounded-[var(--radius-card)] bg-raised p-5 shadow-card">
          <h2 className="flex items-center gap-2 text-base font-semibold"><Wallet size={16} aria-hidden /> Budget per ruang</h2>
          <p className="mt-1 text-sm text-ink-2">Engine menolak run baru sebelum pesan terbakar bila budget ruang habis.</p>
          <ul className="mt-4 space-y-3">
            {s.rooms.map((r) => (
              <li key={r.id}>
                <div className="flex items-baseline justify-between gap-3 text-sm">
                  <span className="font-medium">{r.name}</span>
                  <span className="tnum text-ink-2">
                    {fmtNumber(r.budgetUsed)}{r.budgetTokens ? ` / ${fmtNumber(r.budgetTokens)} token` : ' token · tanpa batas'}
                  </span>
                </div>
                {r.budgetTokens && (
                  <div className="mt-1 h-[3px] rounded-full bg-sunken" role="progressbar" aria-valuenow={Math.round((r.budgetUsed / r.budgetTokens) * 100)} aria-valuemin={0} aria-valuemax={100} aria-label={`Budget ${r.name} terpakai`}>
                    <div className="h-full rounded-full bg-accent" style={{ width: `${Math.min(100, (r.budgetUsed / r.budgetTokens) * 100)}%` }} />
                  </div>
                )}
              </li>
            ))}
          </ul>
          {s.usage && (
            <p className="tnum mt-4 border-t border-line pt-3 text-sm text-ink-2">
              Total hari ini: {fmtNumber(s.usage.tokensToday)} token · estimasi ${s.usage.costToday.toFixed(2)}
            </p>
          )}
        </section>
      </div>
    </div>
  );
}
