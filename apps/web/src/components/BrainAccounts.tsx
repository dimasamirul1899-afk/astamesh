// Panel akun brain login (Muse + Gemini CLI) — tampil di halaman Agent.
// Keduanya bersifat per-user: setiap user menghubungkan akun miliknya
// sendiri dan boleh punya beberapa akun. Akun user lain tidak pernah
// terlihat atau bisa dipakai dari panel ini.
import { useEffect, useState } from 'react';
import { Cookie, Copy, PlugZap, Plus, Sparkles, Terminal, Trash2 } from 'lucide-react';
import { useStore } from '../lib/store';
import { Button, Chip, Field, inputCls } from './ui';
import type { GeminiCliAccount, MuseAccount, MuseAccountStatus } from '../lib/types';

const sectionCls = 'glass-card rounded-lg p-5';

const MUSE_STATUS: Record<MuseAccountStatus, { label: string; tone: 'success' | 'warning' | 'error' | 'primary' | 'neutral' }> = {
  connected: { label: 'Terhubung', tone: 'success' },
  connecting: { label: 'Menghubungkan…', tone: 'primary' },
  expired: { label: 'Kedaluwarsa', tone: 'warning' },
  quota_exhausted: { label: 'Kuota habis', tone: 'warning' },
  disconnected: { label: 'Belum terhubung', tone: 'neutral' },
  error: { label: 'Error', tone: 'error' },
};

export function MuseAccountsSection() {
  const s = useStore();
  const [accounts, setAccounts] = useState<MuseAccount[] | null>(null);
  const [label, setLabel] = useState('');
  const [mode, setMode] = useState<'browser' | 'cookie'>('cookie');
  const [cookies, setCookies] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const load = async () => {
    try {
      setAccounts(await s.client.listMuseAccounts());
    } catch {
      // Engine lama tanpa endpoint per-user: bagian ini disembunyikan.
      setAccounts(null);
    }
  };

  useEffect(() => { void load(); }, [s.client]);

  // Poll while any account is mid-connect (manual login in flight).
  useEffect(() => {
    if (!accounts?.some((a) => a.status === 'connecting')) return;
    const t = setInterval(() => { void load(); }, 4000);
    return () => clearInterval(t);
  }, [accounts]);

  if (accounts === null) return null;

  const act = async (id: string, fn: () => Promise<MuseAccount>, okMsg: string) => {
    setBusyId(id);
    try {
      const updated = await fn();
      setAccounts((list) => (list ?? []).map((a) => (a.id === id ? updated : a)));
      s.toast(okMsg, updated.status === 'connected' ? 'success' : 'error');
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Gagal memproses akun Muse.', 'error', e.errorId);
      void load();
    } finally { setBusyId(null); }
  };

  const addAccount = async () => {
    setAdding(true);
    try {
      const acc = await s.client.createMuseAccount(label.trim());
      setAccounts((list) => [...(list ?? []), acc]);
      setLabel('');
      if (mode === 'cookie' && cookies.trim()) {
        const updated = await s.client.importMuseCookies(acc.id, cookies.trim());
        setAccounts((list) => (list ?? []).map((a) => (a.id === acc.id ? updated : a)));
        setCookies('');
        s.toast(updated.status === 'connected' ? 'Akun Muse terhubung.' : 'Cookie tersimpan, tetapi verifikasi belum lulus.', updated.status === 'connected' ? 'success' : 'error');
      } else {
        s.toast('Jendela login Muse dibuka di engine. Login dengan akunmu sendiri, lalu status berubah otomatis.', 'success');
      }
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Gagal menambah akun Muse.', 'error', e.errorId);
      void load();
    } finally { setAdding(false); }
  };

  const remove = async (id: string) => {
    setBusyId(id);
    try {
      await s.client.deleteMuseAccount(id);
      setAccounts((list) => (list ?? []).filter((a) => a.id !== id));
      setConfirmDeleteId(null);
      s.toast('Akun Muse diputuskan. Profil dan sesi di engine dihapus.', 'success');
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Gagal memutuskan akun Muse.', 'error', e.errorId);
    } finally { setBusyId(null); }
  };

  return (
    <section aria-label="Akun Muse" className={sectionCls}>
      <h2 className="flex items-center gap-2 font-title text-title-md text-on-surface"><Sparkles size={16} aria-hidden /> Akun Muse</h2>
      <p className="mt-1 font-body text-body-sm text-on-surface-variant">
        Hubungkan akun Muse milikmu sendiri agar agent bisa memakai brain Sesi Muse. Akun ini hanya terlihat dan bisa dipakai
        olehmu — user lain tidak bisa melihat atau memakai akunmu. Login dilakukan manual oleh pemilik akun; AstaMesh tidak
        pernah meminta atau menyimpan kata sandi akun Muse. Sesi tersimpan di profil browser engine dengan cadangan
        terenkripsi di vault, dan tidak pernah ditampilkan di UI.
      </p>

      <ul className="mt-4 space-y-3">
        {accounts.map((a) => {
          const st = MUSE_STATUS[a.status];
          const busy = busyId === a.id;
          return (
            <li key={a.id} className="glass-soft rounded-lg p-3.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-label text-label-lg text-on-surface">{a.label}</span>
                <Chip tone={st.tone}>{st.label}</Chip>
                {a.lastCheckedAt && (
                  <span className="font-label text-label-sm text-on-surface-variant">
                    Dicek {new Date(a.lastCheckedAt).toLocaleString('id-ID')}
                  </span>
                )}
              </div>
              {a.lastError && a.status !== 'connected' && (
                <p className="mt-1.5 font-body text-body-sm text-on-surface-variant">{a.lastError}</p>
              )}
              <div className="mt-2.5 flex flex-wrap gap-2">
                <Button size="sm" variant="secondary" disabled={busy} onClick={() => void act(a.id, () => s.client.testMuseAccount(a.id), 'Tes selesai.')}>
                  <PlugZap size={13} aria-hidden /> {busy ? 'Menguji…' : 'Tes'}
                </Button>
                <Button size="sm" variant="secondary" disabled={busy} onClick={() => void act(a.id, () => s.client.connectMuseAccount(a.id), 'Jendela login dibuka di engine.')}>
                  Login ulang
                </Button>
                {confirmDeleteId === a.id ? (
                  <>
                    <Button size="sm" variant="danger" disabled={busy} onClick={() => void remove(a.id)}>
                      <Trash2 size={13} aria-hidden /> Ya, putuskan &amp; hapus sesi
                    </Button>
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmDeleteId(null)}>Batal</Button>
                  </>
                ) : (
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmDeleteId(a.id)}>
                    <Trash2 size={13} aria-hidden /> Putuskan
                  </Button>
                )}
              </div>
            </li>
          );
        })}
        {accounts.length === 0 && (
          <li className="font-body text-body-sm text-on-surface-variant">Belum ada akun Muse terhubung.</li>
        )}
      </ul>

      <form className="mt-5 space-y-4 border-t border-outline-variant pt-4" onSubmit={(e) => { e.preventDefault(); void addAccount(); }}>
        <Field label="Label akun" hint="Nama bebas untuk membedakan akun, misalnya Akun Utama.">
          <input value={label} onChange={(e) => setLabel(e.target.value)} className={inputCls} placeholder="Akun Utama" required />
        </Field>
        <Field label="Cara menghubungkan">
          <select value={mode} onChange={(e) => setMode(e.target.value as 'browser' | 'cookie')} className={inputCls}>
            <option value="cookie">Impor cookie dari browser yang sudah login</option>
            <option value="browser">Login di jendela browser engine (desktop lokal)</option>
          </select>
        </Field>
        {mode === 'cookie' ? (
          <Field
            label="Ekspor cookie muse.ai"
            hint="Tempel ekspor JSON cookie (mis. dari ekstensi EditThisCookie) atau header Cookie. Hanya cookie muse.ai/Meta yang disimpan, terenkripsi di vault. Jangan bagikan cookie ini ke siapa pun."
          >
            <textarea
              value={cookies}
              onChange={(e) => setCookies(e.target.value)}
              className={inputCls}
              rows={4}
              placeholder='[{"name":"hatch_sess","value":"…","domain":".muse.ai"}]'
              autoComplete="off"
              spellCheck={false}
            />
          </Field>
        ) : (
          <p className="flex items-start gap-2 font-body text-body-sm text-on-surface-variant">
            <Cookie size={15} aria-hidden className="mt-0.5 shrink-0" />
            Engine membuka jendela Chromium; login sendiri di jendela itu. Di server tanpa layar, gunakan impor cookie.
          </p>
        )}
        <Button type="submit" variant="primary" disabled={adding || !label.trim() || (mode === 'cookie' && !cookies.trim())}>
          {adding ? 'Menghubungkan…' : 'Hubungkan akun'}
        </Button>
      </form>
    </section>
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
