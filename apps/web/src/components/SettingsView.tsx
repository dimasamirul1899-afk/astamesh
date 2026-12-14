import { useEffect, useState } from 'react';
import { Monitor, Moon, Sun, PlugZap, Wallet, LogOut, UserPlus, MailCheck, MailWarning } from 'lucide-react';
import { useStore, type ThemePref } from '../lib/store';
import { Button, Field, cx, inputCls } from './ui';
import { fmtNumber } from '../lib/format';
import { createClient } from '../lib/api';
import type { WorkspaceMember } from '../lib/types';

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
    <section aria-label="Profil" className="rounded-[var(--radius-card)] bg-raised p-5 shadow-card">
      <h2 className="text-base font-semibold">Profil</h2>
      <p className="mt-1 text-sm text-ink-2">
        Masuk sebagai <span className="font-medium text-ink">{s.me?.user.email}</span>
        {s.myRole === 'owner' ? ' · owner workspace ini' : ' · member workspace ini'}.
      </p>
      {s.me?.user.emailVerified ? (
        <p className="mt-2 inline-flex items-center gap-1.5 text-sm text-ink-2">
          <MailCheck size={15} className="text-accent" aria-hidden /> Email terverifikasi.
        </p>
      ) : (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <p className="inline-flex items-center gap-1.5 text-sm text-ink-2">
            <MailWarning size={15} className="text-danger" aria-hidden /> Email belum terverifikasi.
          </p>
          <Button type="button" variant="secondary" disabled={resending} onClick={() => void resendVerification()}>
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
      <form className="mt-5 space-y-4 border-t border-line pt-4" onSubmit={(e) => { e.preventDefault(); void savePassword(); }}>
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
    <section aria-label="Workspace" className="rounded-[var(--radius-card)] bg-raised p-5 shadow-card">
      <h2 className="text-base font-semibold">Workspace</h2>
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
        <p className="mt-1 text-sm text-ink-2">Anda member di <span className="font-medium text-ink">{s.activeWorkspaceName}</span>. Hanya owner yang dapat mengganti nama dan mengundang member.</p>
      )}

      <h3 className="mt-5 text-sm font-semibold">Member</h3>
      <ul className="mt-2 divide-y divide-line">
        {members.map((m) => (
          <li key={m.userId} className="flex min-h-11 items-center gap-3 py-1.5">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent-tint text-xs font-semibold text-accent" aria-hidden>
              {m.displayName.slice(0, 1).toUpperCase()}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{m.displayName}</span>
              <span className="block truncate text-xs text-ink-3">{m.email} · @{m.handle}</span>
            </span>
            <span className="shrink-0 text-xs text-ink-3">{m.role === 'owner' ? 'Owner' : 'Member'}</span>
          </li>
        ))}
        {members.length === 0 && <li className="py-2 text-sm text-ink-3">Memuat member…</li>}
      </ul>

      {isOwner && (
        <form className="mt-4 flex flex-wrap items-end gap-2 border-t border-line pt-4" onSubmit={(e) => { e.preventDefault(); void invite(); }}>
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

export function SettingsView() {
  const s = useStore();
  const [baseUrl, setBaseUrl] = useState(s.connection.baseUrl);
  const [mode, setMode] = useState(s.connection.mode);
  const [testing, setTesting] = useState(false);
  const [testMsg, setTestMsg] = useState<string | null>(null);

  const test = async () => {
    setTesting(true);
    setTestMsg(null);
    try {
      const c = createClient({ mode, baseUrl, token: s.connection.token });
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
    <div className="scroll-area min-w-0 flex-1 overflow-y-auto bg-canvas">
      <div className="mx-auto max-w-[720px] space-y-6 px-4 py-5 sm:px-6">
        <ProfileSection />
        <WorkspaceSection />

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
              <Field label="Alamat engine" hint="Mengubah alamat akan mengakhiri sesi; Anda perlu masuk lagi.">
                <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} className={inputCls} placeholder="https://mesh.astastore.id" />
              </Field>
            )}
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" disabled={testing} onClick={() => void test()}>
                <PlugZap size={15} aria-hidden /> {testing ? 'Menguji…' : 'Tes koneksi'}
              </Button>
              <Button variant="primary" onClick={() => {
                const sameEngine = mode === s.connection.mode && baseUrl === s.connection.baseUrl;
                s.setConnection({ mode, baseUrl, token: sameEngine ? s.connection.token : '' });
                s.toast('Pengaturan koneksi disimpan.', 'success');
              }}>
                Simpan dan hubungkan
              </Button>
              <Button variant="ghost" onClick={() => void s.logout()}>
                <LogOut size={15} aria-hidden /> Keluar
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
