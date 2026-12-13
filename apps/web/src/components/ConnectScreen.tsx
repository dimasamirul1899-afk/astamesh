import { useState } from 'react';
import { PlugZap, FlaskConical } from 'lucide-react';
import { useStore } from '../lib/store';
import { Button, Field, inputCls } from './ui';
import { createClient } from '../lib/api';

export function ConnectScreen() {
  const s = useStore();
  const [baseUrl, setBaseUrl] = useState(s.connection.baseUrl);
  const [token, setToken] = useState(s.connection.token);
  const [testing, setTesting] = useState(false);
  const [msg, setMsg] = useState<string | null>(s.loadError ? `${s.loadError.message} (${s.loadError.errorId})` : null);

  const test = async () => {
    setTesting(true);
    try {
      const c = createClient({ mode: 'engine', baseUrl, token });
      const h = await c.health();
      setMsg(`Engine menjawab dalam ${h.latencyMs} ms. Menyambungkan…`);
      s.setConnection({ mode: 'engine', baseUrl, token });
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

        <form className="mt-5 space-y-4 rounded-[var(--radius-card)] bg-raised p-5 shadow-card" onSubmit={(e) => { e.preventDefault(); void test(); }}>
          <Field label="Alamat engine" hint="Engine berjalan di PC, VPS, atau desktop ini. Contoh lewat Tailscale: http://100.64.0.10:4310">
            <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} className={inputCls} placeholder="http://localhost:4310" required />
          </Field>
          <Field label="Token akses" hint="Token Bearer yang diterbitkan engine. Tersimpan di perangkat ini saja.">
            <input type="password" value={token} onChange={(e) => setToken(e.target.value)} className={inputCls} placeholder="Token" autoComplete="off" />
          </Field>
          {msg && <p className="text-sm text-ink-2" role="alert">{msg}</p>}
          <Button type="submit" variant="primary" className="w-full" disabled={testing}>
            <PlugZap size={15} aria-hidden /> {testing ? 'Menguji koneksi…' : 'Tes dan sambungkan'}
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
