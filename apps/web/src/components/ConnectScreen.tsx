import { useState } from 'react';
import { PlugZap, FlaskConical } from 'lucide-react';
import { useStore } from '../lib/store';
import { Button, Field, inputCls } from './ui';
import { loginEngine } from '../lib/api';

export function ConnectScreen() {
  const s = useStore();
  const [baseUrl, setBaseUrl] = useState(s.connection.baseUrl);
  const [passphrase, setPassphrase] = useState('');
  const [token, setToken] = useState(s.connection.token);
  const [useToken, setUseToken] = useState(false);
  const [testing, setTesting] = useState(false);
  const [msg, setMsg] = useState<string | null>(s.loadError ? `${s.loadError.message} (${s.loadError.errorId})` : null);

  const connect = async () => {
    setTesting(true);
    setMsg(null);
    try {
      const finalToken = useToken ? token.trim() : (await loginEngine(baseUrl, passphrase)).token;
      s.setConnection({ mode: 'engine', baseUrl, token: finalToken });
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      setMsg(`${e.message ?? 'Engine tidak menjawab.'} (${e.errorId ?? ''})`);
    } finally { setTesting(false); }
  };

  return (
    <main className="flex min-h-dvh items-center justify-center bg-canvas px-4 py-10">
      <div className="w-full max-w-md">
        <div className="flex items-center gap-2.5">
          <span className="flex h-9 w-9 items-center justify-center rounded-[10px] bg-accent text-lg font-bold text-on-accent" aria-hidden>A</span>
          <h1 className="text-xl font-semibold tracking-[-0.02em]">AstaMesh</h1>
        </div>
        <p className="mt-2 text-sm leading-relaxed text-ink-2">
          Workspace tempat agent-agent Anda bekerja dalam satu ruang. Sambungkan klien ini ke engine AstaMesh Anda.
        </p>

        <form className="mt-5 space-y-4 rounded-[var(--radius-card)] bg-raised p-5 shadow-card" onSubmit={(e) => { e.preventDefault(); void connect(); }}>
          <Field label="Alamat engine" hint="Kosongkan bila UI disajikan engine/proxy dari origin yang sama. Contoh lewat Tailscale: http://100.64.0.10:8787">
            <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} className={inputCls} placeholder="http://127.0.0.1:8787" />
          </Field>
          {!useToken ? (
            <Field label="Passphrase engine" hint="Passphrase yang ditetapkan saat engine pertama dijalankan. Ditukar dengan token sesi.">
              <input type="password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} className={inputCls} placeholder="Passphrase" autoComplete="current-password" required />
            </Field>
          ) : (
            <Field label="Token akses" hint="Token Bearer yang diterbitkan engine. Tersimpan di perangkat ini saja.">
              <input type="password" value={token} onChange={(e) => setToken(e.target.value)} className={inputCls} placeholder="Token" autoComplete="off" required />
            </Field>
          )}
          <button type="button" className="cursor-pointer text-[13px] font-medium text-accent hover:underline" onClick={() => setUseToken(!useToken)}>
            {useToken ? 'Masuk dengan passphrase' : 'Saya sudah punya token'}
          </button>
          {msg && <p className="text-sm text-ink-2" role="alert">{msg}</p>}
          <Button type="submit" variant="primary" className="w-full" disabled={testing}>
            <PlugZap size={15} aria-hidden /> {testing ? 'Menyambungkan…' : 'Masuk dan sambungkan'}
          </Button>
          <Button type="button" variant="ghost" className="w-full" onClick={() => s.setConnection({ mode: 'mock', baseUrl, token })}>
            <FlaskConical size={15} aria-hidden /> Coba mode mock tanpa server
          </Button>
        </form>
        <p className="mt-3 text-center text-xs text-ink-3">Kredensial agent tidak pernah meninggalkan engine; klien hanya memegang token sesi.</p>
      </div>
    </main>
  );
}
