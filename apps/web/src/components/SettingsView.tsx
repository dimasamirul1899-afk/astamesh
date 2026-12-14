import { useEffect, useState } from 'react';
import { Cookie, Copy, LogOut, MailCheck, MailWarning, Monitor, Moon, PlugZap, Sparkles, Sun, Terminal, Trash2, UserPlus, Wallet } from 'lucide-react';
import { useStore, type ThemePref } from '../lib/store';
import { Button, Chip, Field, cx, inputCls } from './ui';
import { fmtNumber } from '../lib/format';
import { initials } from '../lib/format';
import { createClient } from '../lib/api';
import type { GeminiCliStatus, MuseAccount, MuseAccountStatus, WorkspaceMember } from '../lib/types';

const sectionCls = 'glass-card rounded-lg p-5';

function ProfileSection() {
  const s = useStore();
  const [displayName, setDisplayName] = useState(s.me?.user.displayName ?? '');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [resending, setResending] = useState(false);

  const resendVerification = async () => {
    setResending(true);
    try {
      const result = await s.resendVerification();
      s.toast(
        result.alreadyVerified ? 'Email sudah terverifikasi.' : 'Email verifikasi terkirim. Periksa kotak masukmu.',
        'success',
      );
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Gagal mengirim ulang email verifikasi.', 'error', e.errorId);
    } finally { setResending(false); }
  };

  useEffect(() => { setDisplayName(s.me?.user.displayName ?? ''); }, [s.me?.user.displayName]);

  const saveName = async () => {
    setBusy(true);
    try {
      const info = await s.client.updateProfile(displayName.trim());
      s.setMe(info);
      s.toast('Nama tampilan disimpan.', 'success');
      s.retryLoad();
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Gagal menyimpan nama.', 'error', e.errorId);
    } finally { setBusy(false); }
  };

  const savePassword = async () => {
    setBusy(true);
    try {
      await s.client.changePassword(currentPassword, newPassword);
      setCurrentPassword('');
      setNewPassword('');
      s.toast('Kata sandi diganti. Sesi lain telah dicabut.', 'success');
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Gagal mengganti kata sandi.', 'error', e.errorId);
    } finally { setBusy(false); }
  };

  return (
    <section aria-label="Profil" className={sectionCls}>
      <h2 className="font-title text-title-md text-on-surface">Profil</h2>
      <p className="mt-1 font-body text-body-sm text-on-surface-variant">
        Masuk sebagai <span className="font-label text-label-lg text-on-surface">{s.me?.user.email}</span>
        {s.myRole === 'owner' ? ' · owner workspace ini' : ' · member workspace ini'}.
      </p>
      {s.me?.user.emailVerified ? (
        <p className="mt-2">
          <Chip tone="success"><MailCheck size={13} aria-hidden /> Email terverifikasi</Chip>
        </p>
      ) : (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Chip tone="warning"><MailWarning size={13} aria-hidden /> Email belum terverifikasi</Chip>
          <Button type="button" variant="secondary" size="sm" disabled={resending} onClick={() => void resendVerification()}>
            {resending ? 'Mengirim…' : 'Kirim ulang email verifikasi'}
          </Button>
        </div>
      )}
      <form className="mt-4 space-y-4" onSubmit={(e) => { e.preventDefault(); void saveName(); }}>
        <Field label="Nama tampilan">
          <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} className={inputCls} placeholder="Nama Anda" autoComplete="name" required />
        </Field>
        <Button type="submit" variant="secondary" disabled={busy || !displayName.trim()}>Simpan nama</Button>
      </form>
      <form className="mt-5 space-y-4 border-t border-outline-variant pt-4" onSubmit={(e) => { e.preventDefault(); void savePassword(); }}>
        <Field label="Kata sandi saat ini">
          <input type="password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} className={inputCls} placeholder="Kata sandi saat ini" autoComplete="current-password" required />
        </Field>
        <Field label="Kata sandi baru" hint="Minimal 8 karakter. Sesi di perangkat lain akan dicabut.">
          <input type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} className={inputCls} placeholder="Kata sandi baru" autoComplete="new-password" required />
        </Field>
        <Button type="submit" variant="secondary" disabled={busy || !currentPassword || newPassword.length < 8}>Ganti kata sandi</Button>
      </form>
    </section>
  );
}

function WorkspaceSection() {
  const s = useStore();
  const workspaceId = s.me?.activeWorkspaceId ?? '';
  const [name, setName] = useState(s.activeWorkspaceName);
  const [members, setMembers] = useState<WorkspaceMember[]>([]);
  const [inviteEmail, setInviteEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const isOwner = s.myRole === 'owner';

  useEffect(() => { setName(s.activeWorkspaceName); }, [s.activeWorkspaceName]);

  useEffect(() => {
    if (!workspaceId) return;
    let alive = true;
    s.client.listMembers(workspaceId)
      .then((m) => { if (alive) setMembers(m); })
      .catch(() => { if (alive) setMembers([]); });
    return () => { alive = false; };
  }, [s.client, workspaceId]);

  const rename = async () => {
    setBusy(true);
    try {
      await s.client.renameWorkspace(workspaceId, name.trim());
      const info = await s.client.me();
      s.setMe(info);
      s.toast('Nama workspace disimpan.', 'success');
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Gagal mengganti nama workspace.', 'error', e.errorId);
    } finally { setBusy(false); }
  };

  const invite = async () => {
    setBusy(true);
    try {
      const member = await s.client.inviteMember(workspaceId, inviteEmail.trim());
      setMembers((ms) => [...ms, member]);
      setInviteEmail('');
      s.toast(`${member.displayName} bergabung ke workspace ini.`, 'success');
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Gagal mengundang member.', 'error', e.errorId);
    } finally { setBusy(false); }
  };

  return (
    <section aria-label="Workspace" className={sectionCls}>
      <h2 className="font-title text-title-md text-on-surface">Workspace</h2>
      {isOwner ? (
        <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void rename(); }}>
          <div className="min-w-[220px] flex-1">
            <Field label="Nama workspace">
              <input value={name} onChange={(e) => setName(e.target.value)} className={inputCls} required />
            </Field>
          </div>
          <Button type="submit" variant="secondary" disabled={busy || !name.trim()}>Simpan</Button>
        </form>
      ) : (
        <p className="mt-1 font-body text-body-sm text-on-surface-variant">Anda member di <span className="font-label text-label-lg text-on-surface">{s.activeWorkspaceName}</span>. Hanya owner yang dapat mengganti nama dan mengundang member.</p>
      )}

      <h3 className="mt-5 font-label text-label-lg text-on-surface">Member</h3>
      <ul className="mt-2 divide-y divide-outline-variant">
        {members.map((m) => (
          <li key={m.userId} className="flex min-h-11 items-center gap-3 py-1.5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-surface-container-high font-label text-label-lg text-on-surface" aria-hidden>
              {initials(m.displayName)}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-label text-label-lg text-on-surface">{m.displayName}</span>
              <span className="block truncate font-label text-label-sm text-on-surface-variant">{m.email} · @{m.handle}</span>
            </span>
            <Chip tone={m.role === 'owner' ? 'primary' : 'neutral'}>{m.role === 'owner' ? 'Owner' : 'Member'}</Chip>
          </li>
        ))}
        {members.length === 0 && <li className="py-2 font-body text-body-sm text-on-surface-variant">Memuat member…</li>}
      </ul>

      {isOwner && (
        <form className="mt-4 flex flex-wrap items-end gap-2 border-t border-outline-variant pt-4" onSubmit={(e) => { e.preventDefault(); void invite(); }}>
          <div className="min-w-[220px] flex-1">
            <Field label="Undang via email" hint="Pengguna harus sudah terdaftar di AstaMesh.">
              <input type="email" value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} className={inputCls} placeholder="nama@email.com" required />
            </Field>
          </div>
          <Button type="submit" variant="primary" disabled={busy || !inviteEmail.trim()}>
            <UserPlus size={15} aria-hidden /> Undang
          </Button>
        </form>
      )}
    </section>
  );
}

const MUSE_STATUS: Record<MuseAccountStatus, { label: string; tone: 'success' | 'warning' | 'error' | 'primary' | 'neutral' }> = {
  connected: { label: 'Terhubung', tone: 'success' },
  connecting: { label: 'Menghubungkan…', tone: 'primary' },
  expired: { label: 'Kedaluwarsa', tone: 'warning' },
  quota_exhausted: { label: 'Kuota habis', tone: 'warning' },
  disconnected: { label: 'Belum terhubung', tone: 'neutral' },
  error: { label: 'Error', tone: 'error' },
};

function MuseAccountsSection() {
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
      // Bukan owner engine (403) atau engine lama: bagian ini disembunyikan.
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
        Hubungkan akun Muse milikmu sendiri agar agent bisa memakai brain Sesi Muse. Login dilakukan manual oleh pemilik akun;
        AstaMesh tidak pernah meminta atau menyimpan kata sandi akun Muse. Sesi tersimpan di profil browser engine dengan cadangan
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

function GeminiCliSection() {
  const s = useStore();
  const [status, setStatus] = useState<GeminiCliStatus | null>(null);
  const [testing, setTesting] = useState(false);
  const [testDetail, setTestDetail] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const load = async () => {
    try {
      setStatus(await s.client.geminiCliStatus());
    } catch {
      // Bukan owner engine (403) atau engine lama: bagian ini disembunyikan.
      setStatus(null);
    }
  };

  useEffect(() => { void load(); }, [s.client]);

  if (status === null) return null;

  const test = async () => {
    setTesting(true);
    setTestDetail(null);
    try {
      const { result, status: fresh } = await s.client.geminiCliTest();
      setStatus(fresh);
      setTestDetail(result.detail);
      s.toast(result.ok ? 'Tes Gemini CLI berhasil.' : 'Tes Gemini CLI belum berhasil.', result.ok ? 'success' : 'error');
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      setTestDetail(e.message ?? 'Tes gagal dijalankan.');
      s.toast(e.message ?? 'Tes Gemini CLI gagal.', 'error', e.errorId);
    } finally { setTesting(false); }
  };

  const copyCommand = async () => {
    try {
      await navigator.clipboard.writeText(status.loginCommand);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      s.toast('Gagal menyalin perintah. Salin manual dari teks di bawah.', 'error');
    }
  };

  return (
    <section aria-label="Akun Gemini (CLI)" className={sectionCls}>
      <h2 className="flex items-center gap-2 font-title text-title-md text-on-surface"><Terminal size={16} aria-hidden /> Akun Gemini (CLI)</h2>
      <p className="mt-1 font-body text-body-sm text-on-surface-variant">
        Agent bisa memakai brain Gemini CLI dengan sesi login Google milikmu sendiri di mesin engine — tanpa API key.
        Kredensial OAuth tersimpan di folder sesi engine dan tidak pernah ditampilkan di UI. Run chat berjalan baca-saja
        (mode plan) dan satu sesi melayani satu run pada satu waktu.
      </p>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        {status.installed ? (
          <Chip tone="success">Terpasang{status.version ? ` · v${status.version}` : ''}</Chip>
        ) : (
          <Chip tone="error">Belum terpasang</Chip>
        )}
        {status.installed && (status.loggedIn ? (
          <Chip tone="success">Login terhubung</Chip>
        ) : (
          <Chip tone="warning">Belum login</Chip>
        ))}
        <Button size="sm" variant="secondary" disabled={testing || !status.installed} onClick={() => void test()}>
          <PlugZap size={13} aria-hidden /> {testing ? 'Menguji…' : 'Tes'}
        </Button>
      </div>
      {testDetail && <p className="mt-2 font-body text-body-sm text-on-surface-variant" role="status">{testDetail}</p>}

      {!status.installed && (
        <p className="mt-3 font-body text-body-sm text-on-surface-variant">
          Pasang Gemini CLI di mesin engine dengan <code className="font-mono text-mono-sm">npm i -g @google/gemini-cli</code>, lalu muat ulang halaman ini.
        </p>
      )}

      {status.installed && !status.loggedIn && (
        <div className="mt-4 space-y-3 border-t border-outline-variant pt-4">
          <p className="font-body text-body-sm text-on-surface-variant">Login sekali lewat terminal mesin engine:</p>
          <ol className="list-decimal space-y-2 pl-5 font-body text-body-sm text-on-surface-variant">
            <li>
              Jalankan perintah ini di terminal mesin engine:
              <span className="mt-1.5 flex flex-wrap items-center gap-2">
                <code className="glass-soft rounded-md px-2 py-1 font-mono text-mono-sm text-on-surface">{status.loginCommand}</code>
                <Button size="sm" variant="ghost" onClick={() => void copyCommand()}>
                  <Copy size={13} aria-hidden /> {copied ? 'Tersalin' : 'Salin'}
                </Button>
              </span>
            </li>
            <li>Selesaikan login Google di browser yang terbuka (pilih akun Google milikmu, setujui akses Gemini CLI).</li>
            <li>Kembali ke halaman ini lalu klik <strong>Tes</strong> untuk memastikan sesi bekerja.</li>
          </ol>
        </div>
      )}
    </section>
  );
}

export function SettingsView() {
  const s = useStore();
  const [baseUrl, setBaseUrl] = useState(s.connection.baseUrl);
  const [testing, setTesting] = useState(false);
  const [testMsg, setTestMsg] = useState<string | null>(null);

  const test = async () => {
    setTesting(true);
    setTestMsg(null);
    try {
      const c = createClient({ baseUrl, token: s.connection.token });
      const h = await c.health();
      c.dispose();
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
    <div className="scroll-area min-w-0 flex-1 overflow-y-auto">
      <div className="page-fluid page-fluid--form space-y-6 py-5">
        <ProfileSection />
        <WorkspaceSection />
        <MuseAccountsSection />
        <GeminiCliSection />

        <section aria-label="Koneksi engine" className={sectionCls}>
          <h2 className="font-title text-title-md text-on-surface">Koneksi engine</h2>
          <p className="mt-1 font-body text-body-sm text-on-surface-variant">Klien ini berbicara ke satu engine AstaMesh nyata.</p>
          <div className="mt-4 space-y-4">
            <Field label="Alamat engine" hint="Mengubah alamat akan mengakhiri sesi; Anda perlu masuk lagi.">
              <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} className={inputCls} placeholder="https://mesh.astastore.id" />
            </Field>
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" disabled={testing} onClick={() => void test()}>
                <PlugZap size={15} aria-hidden /> {testing ? 'Menguji…' : 'Tes koneksi'}
              </Button>
              <Button variant="primary" onClick={() => {
                const sameEngine = baseUrl === s.connection.baseUrl;
                s.setConnection({ baseUrl, token: sameEngine ? s.connection.token : '' });
                s.toast('Pengaturan koneksi disimpan.', 'success');
              }}>
                Simpan dan hubungkan
              </Button>
              <Button variant="ghost" onClick={() => void s.logout()}>
                <LogOut size={15} aria-hidden /> Keluar
              </Button>
            </div>
            {testMsg && <p className="font-body text-body-sm text-on-surface-variant" role="status">{testMsg}</p>}
          </div>
        </section>

        <section aria-label="Tema tampilan" className={sectionCls}>
          <h2 className="font-title text-title-md text-on-surface">Tema</h2>
          <div className="mt-3 flex flex-wrap gap-2" role="radiogroup" aria-label="Pilihan tema">
            {themes.map((t) => (
              <button
                key={t.id}
                type="button"
                role="radio"
                aria-checked={s.theme === t.id}
                onClick={() => s.setTheme(t.id)}
                className={cx(
                  'inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-sm px-3.5 transition-colors duration-[var(--motion-state)]',
                  s.theme === t.id
                    ? 'bg-primary-container font-label text-label-lg text-on-primary-container'
                    : 'border border-outline-variant bg-surface font-body text-body-sm text-on-surface-variant hover:bg-surface-container',
                )}
              >
                <t.icon size={15} aria-hidden /> {t.label}
              </button>
            ))}
          </div>
        </section>

        <section aria-label="Budget per ruang" className={sectionCls}>
          <h2 className="flex items-center gap-2 font-title text-title-md text-on-surface"><Wallet size={16} aria-hidden /> Budget per ruang</h2>
          <p className="mt-1 font-body text-body-sm text-on-surface-variant">Engine menolak run baru sebelum pesan terbakar bila budget ruang habis.</p>
          <ul className="mt-4 space-y-3">
            {s.rooms.map((r) => (
              <li key={r.id}>
                <div className="flex items-baseline justify-between gap-3">
                  <span className="font-label text-label-lg text-on-surface">{r.name}</span>
                  <span className="font-mono text-mono-sm text-on-surface-variant tnum">
                    {fmtNumber(r.budgetUsed)}{r.budgetTokens ? ` / ${fmtNumber(r.budgetTokens)} token` : ' token · tanpa batas'}
                  </span>
                </div>
                {r.budgetTokens && (
                  <div className="mt-1 h-2 overflow-hidden rounded-full bg-surface-container-high" role="progressbar" aria-valuenow={Math.round((r.budgetUsed / r.budgetTokens) * 100)} aria-valuemin={0} aria-valuemax={100} aria-label={`Budget ${r.name} terpakai`}>
                    <div className="h-full rounded-full bg-primary" style={{ width: `${Math.min(100, (r.budgetUsed / r.budgetTokens) * 100)}%` }} />
                  </div>
                )}
              </li>
            ))}
          </ul>
          {s.usage && (
            <p className="mt-4 border-t border-outline-variant pt-3 font-mono text-mono-sm text-on-surface-variant tnum">
              Total hari ini: {fmtNumber(s.usage.tokensToday)} token · estimasi ${s.usage.costToday.toFixed(2)}
            </p>
          )}
        </section>
      </div>
    </div>
  );
}
