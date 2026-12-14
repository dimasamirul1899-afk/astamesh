// Panel akun brain login (Muse + Gemini CLI) — tampil di halaman Agent.
// Keduanya bersifat per-user: setiap user menghubungkan akun miliknya
// sendiri dan boleh punya beberapa akun. Akun user lain tidak pernah
// terlihat atau bisa dipakai dari panel ini.
import { useEffect, useState } from 'react';
import { Copy, PlugZap, Plus, Sparkles, Terminal, Trash2 } from 'lucide-react';
import { useStore } from '../lib/store';
import { Button, Chip, Field, inputCls } from './ui';
import type { GeminiCliAccount, MuseAccount } from '../lib/types';

const sectionCls = 'glass-card rounded-lg p-5';

export function MuseAccountsSection() {
  const s = useStore();
  const [accounts, setAccounts] = useState<MuseAccount[] | null>(null);
  const [loginAvailable, setLoginAvailable] = useState(false);
  const [label, setLabel] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;
    setLoginAvailable(false);
    s.client.museLoginConfig().then(config => {
      if (mounted) setLoginAvailable(config.manualLoginAvailable);
    }).catch(() => { if (mounted) setLoginAvailable(false); });
    s.client.listMuseAccounts().then((list) => {
      if (mounted) setAccounts(list);
    }).catch(() => { if (mounted) setAccounts(null); });
    return () => { mounted = false; };
  }, [s.client]);

  if (accounts === null) return null;

  const open = async (id: string) => {
    setBusyId(id);
    try {
      await s.client.connectMuseAccount(id);
      s.toast('Browser slot dibuka. Masuk sendiri di situs resmi Muse dengan email akun Meta milikmu.', 'success');
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Gagal membuka slot Muse.', 'error', e.errorId);
    } finally { setBusyId(null); }
  };

  const addAccount = async () => {
    setAdding(true);
    try {
      const account = await s.client.createMuseAccount(label.trim());
      setAccounts((list) => [...(list ?? []), account]);
      setLabel('');
      s.toast(loginAvailable ? 'Slot Muse dibuat. Buka login untuk masuk di browser lokal.' : 'Slot tersimpan. Login browser tidak tersedia pada koneksi engine ini.', 'success');
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Gagal membuat slot Muse.', 'error', e.errorId);
    } finally { setAdding(false); }
  };

  const remove = async (id: string) => {
    setBusyId(id);
    try {
      await s.client.deleteMuseAccount(id);
      setAccounts((list) => (list ?? []).filter((a) => a.id !== id));
      setConfirmDeleteId(null);
      s.toast('Slot Muse dan profil lokalnya dihapus.', 'success');
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Gagal menghapus slot Muse.', 'error', e.errorId);
    } finally { setBusyId(null); }
  };

  return (
    <section aria-label="Akun Muse" className={sectionCls}>
      <h2 className="flex items-center gap-2 font-title text-title-md text-on-surface"><Sparkles size={16} aria-hidden /> Slot login Muse</h2>
      <p className="mt-1 font-body text-body-sm text-on-surface-variant">
        Satu slot memakai satu profil browser terpisah. Pemilik engine desktop lokal membuka situs resmi Muse, lalu memasukkan
        email dan verifikasi akun Meta langsung di sana. AstaMesh tidak membaca login atau mengimpor cookie.
      </p>
      <p className="mt-1 font-body text-body-sm text-on-surface-variant">
        Fitur ini tidak berjalan di engine publik. Login browser tidak menghubungkan akun sebagai brain otomatis di workspace.
      </p>
      {!loginAvailable && <p role="status" className="mt-2 font-body text-body-sm text-on-surface-variant">
        Login Muse tidak tersedia pada koneksi ini. Aplikasi desktop yang terhubung ke engine publik juga memiliki batas ini.
        Untuk login manual, gunakan engine lokal yang diaktifkan pemilik sesuai panduan pengaturan. Untuk agent yang menjawab di room, gunakan API model atau Gemini CLI yang sudah terhubung.
      </p>}

      <ul className="mt-4 space-y-3">
        {accounts.map((a) => {
          const busy = busyId === a.id;
          return (
            <li key={a.id} className="glass-soft rounded-lg p-3.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-label text-label-lg text-on-surface">{a.label}</span>
                <Chip tone={MUSE_STATUS[a.status]?.tone ?? 'neutral'}>{MUSE_STATUS[a.status]?.label ?? a.status}</Chip>
                <Chip tone={a.proxy.mode === 'proxy' ? 'primary' : 'neutral'}>
                  {a.proxy.mode === 'proxy' ? `Proxy ${a.proxy.host ?? ''}:${a.proxy.port ?? ''}` : 'Langsung'}
                </Chip>
              </div>
              <MuseUsageSection accountId={a.id} />
              <MuseProxySection
                account={a}
                onSaved={(updated) => setAccounts((list) => (list ?? []).map((x) => (x.id === updated.id ? updated : x)))}
              />
              <div className="mt-2.5 flex flex-wrap gap-2">
                <Button size="sm" variant="secondary" disabled={busy || !loginAvailable} onClick={() => void open(a.id)}>
                  Buka login Muse
                </Button>
                {confirmDeleteId === a.id ? (
                  <>
                    <Button size="sm" variant="danger" disabled={busy} onClick={() => void remove(a.id)}>
                      <Trash2 size={13} aria-hidden /> Ya, hapus slot dan profil
                    </Button>
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmDeleteId(null)}>Batal</Button>
                  </>
                ) : (
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmDeleteId(a.id)}>
                    <Trash2 size={13} aria-hidden /> Hapus slot
                  </Button>
                )}
              </div>
            </li>
          );
        })}
        {accounts.length === 0 && (
          <li className="font-body text-body-sm text-on-surface-variant">Belum ada slot Muse.</li>
        )}
      </ul>

      <form className="mt-5 space-y-4 border-t border-outline-variant pt-4" onSubmit={(e) => { e.preventDefault(); void addAccount(); }}>
        <Field label="Label akun" hint="Nama bebas untuk membedakan akun, misalnya Akun Utama.">
          <input value={label} onChange={(e) => setLabel(e.target.value)} className={inputCls} placeholder="Akun Utama" required />
        </Field>
        <Button type="submit" variant="primary" disabled={adding || !label.trim()}>
          {adding ? 'Membuat…' : 'Buat slot'}
        </Button>
      </form>
    </section>
  );
}

const MUSE_STATUS: Record<string, { label: string; tone: 'success' | 'warning' | 'error' | 'primary' | 'neutral' }> = {
  connected: { label: 'Terhubung', tone: 'success' },
  connecting: { label: 'Menghubungkan…', tone: 'primary' },
  expired: { label: 'Sesi kedaluwarsa', tone: 'warning' },
  quota_exhausted: { label: 'Kuota habis', tone: 'error' },
  disconnected: { label: 'Belum terhubung', tone: 'neutral' },
  error: { label: 'Error', tone: 'error' },
};

/** Measured usage estimates (chars/4) from AstaMesh runs. Remaining
 * quota is not invented: Muse provides no verified usage endpoint. */
function MuseUsageSection({ accountId }: { accountId: string }) {
  const s = useStore();
  const [usage, setUsage] = useState<import('../lib/types').MuseUsage | null>(null);
  const [note, setNote] = useState<string>('');

  useEffect(() => {
    let mounted = true;
    s.client.getMuseUsage(accountId)
      .then((r) => { if (mounted) { setUsage(r.usage); setNote(r.remainingNote); } })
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
      <div>{note}</div>
    </div>
  );
}

/** Per-slot network routing: direct, or the owner's own proxy endpoint.
 * The password is write-only; the engine stores it encrypted and never
 * returns it. Fail-closed: a dead proxy blocks the slot's browser. */
function MuseProxySection({ account, onSaved }: { account: MuseAccount; onSaved: (a: MuseAccount) => void }) {
  const s = useStore();
  const p = account.proxy;
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<'direct' | 'proxy'>(p.mode);
  const [scheme, setScheme] = useState<'socks5' | 'http'>(p.scheme ?? 'socks5');
  const [host, setHost] = useState(p.host ?? '');
  const [port, setPort] = useState(p.port ? String(p.port) : '');
  const [username, setUsername] = useState(p.username ?? '');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [egress, setEgress] = useState<string | null>(null);

  const save = async () => {
    setBusy(true);
    try {
      const updated = await s.client.updateMuseProxy(account.id, {
        mode,
        ...(mode === 'proxy'
          ? { scheme, host: host.trim(), port: Number(port), username: username.trim(), ...(password ? { password } : {}) }
          : {}),
      });
      setPassword('');
      onSaved(updated);
      s.toast('Jaringan slot disimpan.', 'success');
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Gagal menyimpan jaringan slot.', 'error', e.errorId);
    } finally { setBusy(false); }
  };

  const test = async () => {
    setBusy(true);
    setEgress(null);
    try {
      const r = await s.client.testMuseProxy(account.id);
      setEgress(`IP keluar (${r.mode === 'proxy' ? 'proxy' : 'langsung'}): ${r.egressIp}`);
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      setEgress(`Tes gagal: ${e.message ?? 'tidak terjangkau'}`);
    } finally { setBusy(false); }
  };

  return (
    <div className="mt-2.5 border-t border-outline-variant pt-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-label text-label-sm text-on-surface-variant">Jaringan:</span>
        <Chip tone={p.mode === 'proxy' ? 'primary' : 'neutral'}>
          {p.mode === 'proxy' ? `Proxy ${p.scheme ?? ''} ${p.host ?? ''}:${p.port ?? ''}` : 'Langsung'}
        </Chip>
        <Button size="sm" variant="ghost" onClick={() => setOpen((v) => !v)}>{open ? 'Tutup' : 'Atur'}</Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void test()}>Tes koneksi</Button>
      </div>
      {egress && <p className="mt-1.5 font-body text-body-sm text-on-surface-variant">{egress}</p>}
      {open && (
        <div className="mt-3 space-y-3">
          <Field label="Mode jaringan">
            <select value={mode} onChange={(e) => setMode(e.target.value as 'direct' | 'proxy')} className={inputCls}>
              <option value="direct">Langsung</option>
              <option value="proxy">Proxy</option>
            </select>
          </Field>
          {mode === 'proxy' && (
            <>
              <Field label="Skema proxy">
                <select value={scheme} onChange={(e) => setScheme(e.target.value as 'socks5' | 'http')} className={inputCls}>
                  <option value="socks5">SOCKS5</option>
                  <option value="http">HTTP</option>
                </select>
              </Field>
              <Field label="Host proxy">
                <input value={host} onChange={(e) => setHost(e.target.value)} className={inputCls} placeholder="proxy.contoh.com" autoComplete="off" spellCheck={false} />
              </Field>
              <Field label="Port proxy">
                <input value={port} onChange={(e) => setPort(e.target.value)} className={inputCls} placeholder="1080" inputMode="numeric" />
              </Field>
              <Field label="Username proxy (opsional)">
                <input value={username} onChange={(e) => setUsername(e.target.value)} className={inputCls} autoComplete="off" spellCheck={false} />
              </Field>
              <Field label="Password proxy (opsional)" hint={p.hasPassword ? 'Password tersimpan terenkripsi. Isi hanya bila ingin mengganti.' : 'Disimpan terenkripsi di vault engine; tidak pernah ditampilkan lagi.'}>
                <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} className={inputCls} placeholder={p.hasPassword ? 'tersimpan' : ''} autoComplete="new-password" />
              </Field>
              <p className="font-body text-body-sm text-on-surface-variant">
                Bila proxy tidak terjangkau, browser slot tidak dibuka (tidak ada fallback ke koneksi langsung).
              </p>
            </>
          )}
          <Button size="sm" variant="primary" disabled={busy || (mode === 'proxy' && (!host.trim() || !Number(port)))} onClick={() => void save()}>
            {busy ? 'Menyimpan…' : 'Simpan jaringan'}
          </Button>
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
      <p className="mt-1 font-body text-body-sm text-on-surface-variant">
        Agent bisa memakai brain Gemini CLI dengan sesi login Google milikmu sendiri di mesin engine — tanpa API key.
        Kamu bisa punya beberapa akun (beberapa login Google); tiap akun punya folder sesinya sendiri dan hanya bisa
        dipakai olehmu. Kredensial OAuth tersimpan di folder sesi engine dan tidak pernah ditampilkan di UI. Run chat
        berjalan baca-saja (mode plan) dan satu akun melayani satu run pada satu waktu.
      </p>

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
                  <Chip tone="success">Terpasang{st.version ? ` · v${st.version}` : ''}</Chip>
                ) : (
                  <Chip tone="error">Belum terpasang</Chip>
                )}
                {st.installed && (st.loggedIn ? (
                  <Chip tone="success">Login terhubung</Chip>
                ) : (
                  <Chip tone="warning">Belum login</Chip>
                ))}
              </div>

              {st.installed && !st.loggedIn && (
                <ol className="mt-3 list-decimal space-y-2 pl-5 font-body text-body-sm text-on-surface-variant">
                  <li>
                    Jalankan perintah ini di terminal mesin engine:
                    <span className="mt-1.5 flex flex-wrap items-center gap-2">
                      <code className="glass-soft rounded-md px-2 py-1 font-mono text-mono-sm text-on-surface">{st.loginCommand}</code>
                      <Button size="sm" variant="ghost" onClick={() => void copyCommand(acc)}>
                        <Copy size={13} aria-hidden /> {copiedId === acc.id ? 'Tersalin' : 'Salin'}
                      </Button>
                    </span>
                  </li>
                  <li>Selesaikan login Google di browser yang terbuka (pilih akun Google milikmu, setujui akses Gemini CLI).</li>
                  <li>Kembali ke halaman ini lalu klik <strong>Tes</strong> untuk memastikan sesi bekerja.</li>
                </ol>
              )}

              {testDetail[acc.id] && <p className="mt-2 font-body text-body-sm text-on-surface-variant" role="status">{testDetail[acc.id]}</p>}

              <div className="mt-2.5 flex flex-wrap gap-2">
                <Button size="sm" variant="secondary" disabled={busy || !st.installed} onClick={() => void test(acc)}>
                  <PlugZap size={13} aria-hidden /> {busy ? 'Menguji…' : 'Tes'}
                </Button>
                {confirmDeleteId === acc.id ? (
                  <>
                    <Button size="sm" variant="danger" disabled={busy} onClick={() => void remove(acc.id)}>
                      <Trash2 size={13} aria-hidden /> Ya, hapus akun &amp; sesinya
                    </Button>
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmDeleteId(null)}>Batal</Button>
                  </>
                ) : (
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmDeleteId(acc.id)}>
                    <Trash2 size={13} aria-hidden /> Hapus akun
                  </Button>
                )}
              </div>
            </li>
          );
        })}
        {accounts.length === 0 && (
          <li className="font-body text-body-sm text-on-surface-variant">Belum ada akun Gemini CLI. Tambah akun pertama di bawah ini.</li>
        )}
      </ul>

      <form className="mt-5 space-y-4 border-t border-outline-variant pt-4" onSubmit={(e) => { e.preventDefault(); void addAccount(); }}>
        <Field label="Label akun" hint="Nama bebas untuk membedakan akun, misalnya Akun Utama atau Akun Kerja.">
          <input value={label} onChange={(e) => setLabel(e.target.value)} className={inputCls} placeholder="Akun Utama" required />
        </Field>
        <Button type="submit" variant="primary" disabled={adding || !label.trim()}>
          <Plus size={15} aria-hidden /> {adding ? 'Menambah…' : 'Tambah akun'}
        </Button>
      </form>
    </section>
  );
}
