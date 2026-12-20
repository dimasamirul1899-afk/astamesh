import { useEffect, useState } from 'react';
import { Brain, ImagePlus, KeyRound, LogOut, MailCheck, MailWarning, Monitor, Moon, Palette, PlugZap, Save, Sun, Trash2, UserPlus, UserRound, Users, Wallet } from 'lucide-react';
import { useStore, type ThemePref } from '../lib/store';
import { Button, Chip, Field, cx, inputCls } from './ui';
import { fmtNumber } from '../lib/format';
import { initials } from '../lib/format';
import { createClient } from '../lib/api';
import { UsageHistorySection } from './UsageHistory';
import { TelegramLinkSection } from './TelegramLinkSection';
import { PushSettingsSection } from './PushSettingsSection';
import { GeminiCliSection, MuseAccountsSection } from './BrainAccounts';
import type { WorkspaceMember } from '../lib/types';

const sectionCls = 'glass-card rounded-lg p-5';

/** Kepala seksi seragam: ikon dalam lingkaran + judul + keterangan. */
function SectionHead({ icon: Icon, title, hint }: { icon: typeof UserRound; title: string; hint?: React.ReactNode }) {
  return (
    <div className="flex items-start gap-3">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--primary-container)_14%,transparent)] text-primary">
        <Icon size={17} aria-hidden />
      </span>
      <span>
        <h2 className="font-title text-title-md text-on-surface">{title}</h2>
        {hint && <p className="font-body text-body-sm text-on-surface-variant">{hint}</p>}
      </span>
    </div>
  );
}

/**
 * Baris kolom + tombol sejajar: label di atas, input dan tombol sama
 * tinggi (h-10) dalam satu baris, keterangan di bawah baris. Mencegah
 * tombol bergeser turun mengikuti teks keterangan.
 */
function InlineField({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div>
      <span className="mb-1 block font-label text-label-lg text-on-surface">{label}</span>
      <div className="flex items-center gap-2">{children}</div>
      {hint && <span className="mt-1 block font-body text-body-sm text-on-surface-variant">{hint}</span>}
    </div>
  );
}

/** Provider media workspace (BYO key): fal.ai, OpenAI-compatible, atau Cloudflare Workers AI (gambar gratis) + TTS lokal Piper. */
function MediaSection() {
  const s = useStore();
  const [provider, setProvider] = useState<'fal' | 'openai' | 'cloudflare'>('fal');
  const [baseUrl, setBaseUrl] = useState('');
  const [imageModel, setImageModel] = useState('');
  const [ttsModel, setTtsModel] = useState('');
  const [videoModel, setVideoModel] = useState('');
  const [cfAccountId, setCfAccountId] = useState('');
  const [ttsSource, setTtsSource] = useState<'provider' | 'local'>('provider');
  const [ttsVoice, setTtsVoice] = useState('id_ID-news_tts-medium');
  const [localVoices, setLocalVoices] = useState<{ id: string; label: string }[]>([]);
  const [hasKey, setHasKey] = useState(false);
  const [apiKey, setApiKey] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const isOwner = s.myRole === 'owner';

  useEffect(() => {
    let cancelled = false;
    s.client.getMediaConfig()
      .then((cfg) => {
        if (cancelled) return;
        setProvider(cfg.provider);
        setBaseUrl(cfg.baseUrl ?? '');
        setImageModel(cfg.imageModel);
        setTtsModel(cfg.ttsModel);
        setVideoModel(cfg.videoModel);
        setCfAccountId(cfg.cfAccountId ?? '');
        setTtsSource(cfg.ttsSource ?? 'provider');
        setTtsVoice(cfg.ttsVoice ?? 'id_ID-news_tts-medium');
        setLocalVoices(cfg.localVoices ?? []);
        setHasKey(cfg.hasKey);
        setLoaded(true);
      })
      .catch(() => { if (!cancelled) setLoaded(true); });
    return () => { cancelled = true; };
  }, [s.client]);

  const save = async () => {
    setBusy(true);
    try {
      const cfg = await s.client.updateMediaConfig({ provider, baseUrl, imageModel, ttsModel, videoModel, cfAccountId, ttsSource, ttsVoice });
      setBaseUrl(cfg.baseUrl ?? '');
      setImageModel(cfg.imageModel);
      setTtsModel(cfg.ttsModel);
      setVideoModel(cfg.videoModel);
      setCfAccountId(cfg.cfAccountId ?? '');
      setTtsSource(cfg.ttsSource ?? 'provider');
      setTtsVoice(cfg.ttsVoice ?? 'id_ID-news_tts-medium');
      if (apiKey.trim()) {
        await s.client.setMediaKey(apiKey.trim());
        setApiKey('');
        setHasKey(true);
      }
      s.toast('Konfigurasi media disimpan.', 'success');
    } catch (err) {
      s.toast((err as { message?: string }).message ?? 'Gagal menyimpan konfigurasi media.', 'error');
    } finally { setBusy(false); }
  };

  const removeKey = async () => {
    setBusy(true);
    try {
      await s.client.deleteMediaKey();
      setHasKey(false);
      s.toast('API key media dihapus.', 'success');
    } catch (err) {
      s.toast((err as { message?: string }).message ?? 'Gagal menghapus key.', 'error');
    } finally { setBusy(false); }
  };

  return (
    <section aria-label="Media" className={sectionCls}>
      <SectionHead
        icon={ImagePlus}
        title="Media"
        hint="Provider generate gambar, suara, dan video untuk workspace ini. Key milik workspace sendiri (BYO key), tersimpan terenkripsi di vault engine dan tidak pernah ditampilkan lagi."
      />
      {!loaded ? (
        <p className="mt-3 font-body text-body-sm text-on-surface-variant">Memuat konfigurasi…</p>
      ) : (
        <div className="mt-4 space-y-4">
          <div className="flex flex-wrap items-center gap-2" role="radiogroup" aria-label="Provider media">
            {(['fal', 'openai', 'cloudflare'] as const).map((p) => (
              <button
                key={p}
                type="button"
                role="radio"
                aria-checked={provider === p}
                disabled={!isOwner}
                onClick={() => setProvider(p)}
                className={cx(
                  'inline-flex h-9 cursor-pointer items-center rounded-full px-3 font-label text-label-md max-md:h-11',
                  provider === p ? 'bg-primary-container text-on-primary-container' : 'bg-surface-container text-on-surface-variant hover:text-on-surface',
                )}
              >
                {p === 'fal' ? 'fal.ai' : p === 'openai' ? 'OpenAI-compatible' : 'Cloudflare (gambar gratis)'}
              </button>
            ))}
            <span className={cx('inline-flex items-center gap-1 font-label text-label-sm', hasKey ? 'text-primary' : 'text-on-surface-variant')}>
              <KeyRound size={13} aria-hidden /> {hasKey ? 'Key terpasang' : 'Belum ada key — generate nonaktif'}
            </span>
          </div>
          {provider === 'cloudflare' && (
            <p className="rounded-md bg-surface-container px-3 py-2 font-body text-body-sm text-on-surface-variant">
              Cloudflare Workers AI: gambar FLUX gratis dengan kuota 10.000 neurons/hari per akun Cloudflare milikmu (reset 00:00 UTC).
              Preset ini hanya untuk gambar — suara memakai TTS lokal Piper di bawah, video tetap butuh fal/OpenAI-compatible.
            </p>
          )}
          {provider === 'cloudflare' && (
            <Field label="Cloudflare Account ID" hint="Dari dashboard Cloudflare akunmu (Workers AI). API token diisi pada kolom API key.">
              <input value={cfAccountId} onChange={(e) => setCfAccountId(e.target.value)} className={inputCls} placeholder="xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx" disabled={!isOwner} />
            </Field>
          )}
          <Field label="Base URL (opsional)" hint={provider === 'fal' ? 'Kosong = fal.run / queue.fal.run.' : provider === 'cloudflare' ? 'Kosong = api.cloudflare.com/client/v4.' : 'Kosong = api.openai.com/v1. Isi untuk provider kompatibel lain.'}>
            <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} className={inputCls} placeholder={provider === 'fal' ? 'https://fal.run' : provider === 'cloudflare' ? 'https://api.cloudflare.com/client/v4' : 'https://api.openai.com/v1'} disabled={!isOwner} />
          </Field>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <Field label="Model gambar">
              <input value={imageModel} onChange={(e) => setImageModel(e.target.value)} className={inputCls} disabled={!isOwner} />
            </Field>
            <Field label="Model suara (TTS provider)">
              <input value={ttsModel} onChange={(e) => setTtsModel(e.target.value)} className={inputCls} disabled={!isOwner || ttsSource === 'local'} />
            </Field>
            <Field label="Model video" hint={provider === 'openai' ? 'Kosong = video tidak tersedia.' : provider === 'cloudflare' ? 'Cloudflare tidak menyediakan video.' : undefined}>
              <input value={videoModel} onChange={(e) => setVideoModel(e.target.value)} className={inputCls} disabled={!isOwner || provider === 'cloudflare'} />
            </Field>
          </div>
          <div className="space-y-3">
            <span className="block font-label text-label-lg text-on-surface">Sumber suara (TTS)</span>
            <div className="flex flex-wrap items-center gap-2" role="radiogroup" aria-label="Sumber TTS">
              {([['provider', 'Provider (butuh key)'], ['local', 'Lokal Piper (gratis, tanpa key)']] as const).map(([v, label]) => (
                <button
                  key={v}
                  type="button"
                  role="radio"
                  aria-checked={ttsSource === v}
                  disabled={!isOwner}
                  onClick={() => setTtsSource(v)}
                  className={cx(
                    'inline-flex h-9 cursor-pointer items-center rounded-full px-3 font-label text-label-md max-md:h-11',
                    ttsSource === v ? 'bg-primary-container text-on-primary-container' : 'bg-surface-container text-on-surface-variant hover:text-on-surface',
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
            {ttsSource === 'local' && (
              <>
                <Field label="Suara lokal" hint="Model (~60MB) diunduh sekali saat pertama dipakai dan diverifikasi sha256. Butuh Python 3 di mesin engine. Piper berjalan sebagai proses terpisah (GPL-3.0); suara id_ID-news_tts berlisensi MIT (rhasspy/piper-voices).">
                  <select value={ttsVoice} onChange={(e) => setTtsVoice(e.target.value)} className={inputCls} disabled={!isOwner} aria-label="Suara lokal">
                    {(localVoices.length > 0 ? localVoices : [{ id: 'id_ID-news_tts-medium', label: 'Indonesia — News TTS (medium)' }, { id: 'en_US-lessac-medium', label: 'Inggris — Lessac (medium)' }]).map((v) => (
                      <option key={v.id} value={v.id}>{v.label}</option>
                    ))}
                  </select>
                </Field>
              </>
            )}
          </div>
          <InlineField label="API key" hint={hasKey ? 'Key sudah terpasang. Isi hanya bila ingin mengganti.' : 'Key disimpan terenkripsi; tidak pernah ditampilkan kembali.'}>
            <input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} className={cx(inputCls, 'h-10')} placeholder="••••••••" autoComplete="off" disabled={!isOwner} />
          </InlineField>
          {isOwner ? (
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" size="sm" onClick={() => void save()} disabled={busy}>
                <Save size={14} aria-hidden /> Simpan media
              </Button>
              {hasKey && (
                <Button variant="danger" size="sm" onClick={() => void removeKey()} disabled={busy}>
                  <Trash2 size={14} aria-hidden /> Hapus key
                </Button>
              )}
            </div>
          ) : (
            <p className="font-body text-body-sm text-on-surface-variant">Hanya owner workspace yang dapat mengubah konfigurasi media.</p>
          )}
        </div>
      )}
    </section>
  );
}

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
      <SectionHead
        icon={UserRound}
        title="Profil"
        hint={<>Masuk sebagai <span className="font-label text-label-lg text-on-surface">{s.me?.user.email}</span>{s.myRole === 'owner' ? ' · owner workspace ini' : ' · member workspace ini'}.</>}
      />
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
      <form className="mt-4" onSubmit={(e) => { e.preventDefault(); void saveName(); }}>
        <InlineField label="Nama tampilan">
          <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} className={`${inputCls} min-w-0 flex-1`} placeholder="Nama Anda" autoComplete="name" required />
          <Button type="submit" variant="secondary" className="shrink-0" disabled={busy || !displayName.trim()}>
            <Save size={15} aria-hidden /> Simpan nama
          </Button>
        </InlineField>
      </form>
      <form className="mt-5 space-y-4 border-t border-outline-variant pt-4" onSubmit={(e) => { e.preventDefault(); void savePassword(); }}>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Kata sandi saat ini">
            <input type="password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} className={inputCls} placeholder="Kata sandi saat ini" autoComplete="current-password" required />
          </Field>
          <Field label="Kata sandi baru">
            <input type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} className={inputCls} placeholder="Kata sandi baru" autoComplete="new-password" required />
          </Field>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-body text-body-sm text-on-surface-variant">Minimal 8 karakter. Sesi di perangkat lain akan dicabut.</span>
          <Button type="submit" variant="secondary" disabled={busy || !currentPassword || newPassword.length < 8}>Ganti kata sandi</Button>
        </div>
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
      <SectionHead icon={Users} title="Workspace" hint="Nama workspace dan member yang punya akses." />
      {isOwner ? (
        <form className="mt-4" onSubmit={(e) => { e.preventDefault(); void rename(); }}>
          <InlineField label="Nama workspace">
            <input value={name} onChange={(e) => setName(e.target.value)} className={`${inputCls} min-w-0 flex-1`} required />
            <Button type="submit" variant="secondary" className="shrink-0" disabled={busy || !name.trim()}>
              <Save size={15} aria-hidden /> Simpan
            </Button>
          </InlineField>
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
        <form className="mt-4 border-t border-outline-variant pt-4" onSubmit={(e) => { e.preventDefault(); void invite(); }}>
          <InlineField label="Undang via email" hint="Pengguna harus sudah terdaftar di AstaMesh. Member baru langsung bisa chat di ruang bersama.">
            <input type="email" value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} className={`${inputCls} min-w-0 flex-1`} placeholder="nama@email.com" required />
            <Button type="submit" variant="primary" className="shrink-0" disabled={busy || !inviteEmail.trim()}>
              <UserPlus size={15} aria-hidden /> Undang
            </Button>
          </InlineField>
        </form>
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
      <div className="page-fluid page-fluid--form space-y-4 py-5">
        <ProfileSection />
        <WorkspaceSection />

        <section aria-label="Hubungkan Telegram" className={sectionCls}>
          <TelegramLinkSection />
        </section>

        <section aria-label="Notifikasi" className={sectionCls}>
          <PushSettingsSection />
        </section>

        <MediaSection />

        <section aria-label="Pemakaian agen" className={sectionCls}>
          <UsageHistorySection />
        </section>

        <section aria-label="Akun otak">
          <SectionHead
            icon={Brain}
            title="Akun otak"
            hint="Perawatan akun otak agent milikmu: jaringan/proxy, audit egress, dan hapus akun. Menghubungkan otak untuk agent baru dilakukan langsung di alur Tambah Agent; menghubungkan ulang agent lama ada di Edit agent."
          />
          <div className="mt-3 grid grid-cols-1 gap-4 xl:grid-cols-2">
            <MuseAccountsSection />
            <GeminiCliSection />
          </div>
        </section>

        <section aria-label="Koneksi engine" className={sectionCls}>
          <SectionHead icon={PlugZap} title="Koneksi engine" hint="Klien ini berbicara ke satu engine AstaMesh nyata." />
          <div className="mt-4 space-y-4">
            <Field label="Alamat engine" hint="Mengubah alamat akan mengakhiri sesi; Anda perlu masuk lagi.">
              <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} className={inputCls} placeholder="https://mesh.astastore.id" />
            </Field>
            <div className="flex flex-wrap items-center gap-2">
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
              <Button variant="ghost" className="ml-auto" onClick={() => void s.logout()}>
                <LogOut size={15} aria-hidden /> Keluar
              </Button>
            </div>
            {testMsg && <p className="font-body text-body-sm text-on-surface-variant" role="status">{testMsg}</p>}
          </div>
        </section>

        <section aria-label="Tema tampilan" className={sectionCls}>
          <SectionHead icon={Palette} title="Tema" hint="Pilih tampilan terang, gelap, atau mengikuti sistem." />
          <div className="mt-4 flex flex-wrap gap-2" role="radiogroup" aria-label="Pilihan tema">
            {themes.map((t) => (
              <button
                key={t.id}
                type="button"
                role="radio"
                aria-checked={s.theme === t.id}
                onClick={() => s.setTheme(t.id)}
                className={cx(
                  'inline-flex h-10 cursor-pointer items-center gap-2 rounded-md px-4 transition-colors duration-[var(--motion-state)]',
                  s.theme === t.id
                    ? 'bg-primary-container font-label text-label-lg text-on-primary-container'
                    : 'border border-outline-variant bg-surface font-body text-body-md text-on-surface-variant hover:bg-surface-container',
                )}
              >
                <t.icon size={15} aria-hidden /> {t.label}
              </button>
            ))}
          </div>
        </section>

        <section aria-label="Budget per ruang" className={sectionCls}>
          <SectionHead icon={Wallet} title="Budget per ruang" hint="Engine menolak run baru sebelum pesan terbakar bila budget ruang habis." />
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
