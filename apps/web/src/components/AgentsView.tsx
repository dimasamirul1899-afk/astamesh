import { useEffect, useState } from 'react';
import { AlertTriangle, Check, ChevronLeft, Copy, KeyRound, MessageCircle, Pencil, PlugZap, Plus, Sparkles, Terminal, Trash2, X } from 'lucide-react';
import { useStore } from '../lib/store';
import { Avatar, Button, EmptyState, Field, StatusDot, agentColor, inputCls } from './ui';
import type { Agent, GeminiCliAccount, MuseAccount } from '../lib/types';
import { MuseLoginFlow } from './BrainAccounts';

import { detectPreset, presetHint, presetModelPlaceholder, presetModels, presetValues } from '../lib/api-presets';
import type { ApiPreset } from '../lib/api-presets';

type BrainChoice = 'muse-session' | 'gemini-cli' | 'api' | 'cli';
type ApiKind = 'openai-compat' | 'anthropic' | 'gemini';

const BRAIN_OPTIONS: Array<{ value: BrainChoice; label: string; hint: string }> = [
  { value: 'muse-session', label: 'Sesi Muse', hint: 'Memakai akun muse.ai milikmu' },
  { value: 'gemini-cli', label: 'Gemini CLI', hint: 'Memakai login Google milikmu' },
  { value: 'api', label: 'API model', hint: 'OpenAI-compat, Anthropic, atau Gemini' },
  { value: 'cli', label: 'CLI lokal', hint: 'Perintah di mesin engine, mis. codex exec' },
];

function suggestHandle(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return slug ? `@${slug}` : '';
}

/** Peringatan leak-guard saat akun Muse terpilih egress-nya bocor. */
function MuseLeakWarning({ account }: { account: MuseAccount | undefined }) {
  if (!account || account.egress.verdict !== 'leak') return null;
  return (
    <p role="alert" className="flex items-start gap-1.5 font-body text-body-sm text-error">
      <AlertTriangle size={14} aria-hidden className="mt-0.5 shrink-0" />
      <span>
        Peringatan: egress akun ini terdeteksi bocor — browser keluar lewat IP langsung server, bukan proxy/VPN-nya.
        Agent tetap bisa dibuat, tetapi perbaiki jaringan akun ini di Pengaturan → Akun otak agar akun tidak berjalan dari IP yang salah.
      </span>
    </p>
  );
}

/**
 * Wizard Tambah Agent — satu jalur terpandu:
 * 1) jenis otak → 2) koneksi (login muncul di sini bila belum terhubung)
 * → 3) nama & simpan. User tidak perlu menyentuh panel akun sama sekali.
 */
function AddAgentWizard({ onDone }: { onDone: () => void }) {
  const s = useStore();
  const [step, setStep] = useState(0);
  const [brain, setBrain] = useState<BrainChoice>('muse-session');
  const [apiKind, setApiKind] = useState<ApiKind>('openai-compat');
  const [apiPreset, setApiPreset] = useState<ApiPreset>('manual');
  const [name, setName] = useState('');
  const [handle, setHandle] = useState('');
  const [handleTouched, setHandleTouched] = useState(false);
  const [endpoint, setEndpoint] = useState('https://api.openai.com/v1');
  const [model, setModel] = useState('');
  const [command, setCommand] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [skills, setSkills] = useState('');
  const [busy, setBusy] = useState(false);
  const [museAccounts, setMuseAccounts] = useState<MuseAccount[]>([]);
  const [museAccountId, setMuseAccountId] = useState('');
  const [showMuseLogin, setShowMuseLogin] = useState(false);
  const [threadMode, setThreadMode] = useState<'side' | 'main'>('side');
  const [geminiAccounts, setGeminiAccounts] = useState<GeminiCliAccount[]>([]);
  const [geminiAccountId, setGeminiAccountId] = useState('');
  const [geminiLabel, setGeminiLabel] = useState('');
  const [showGeminiCreate, setShowGeminiCreate] = useState(false);
  const [geminiBusy, setGeminiBusy] = useState(false);
  const [geminiNote, setGeminiNote] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let alive = true;
    s.client.listMuseAccounts()
      .then((list) => {
        if (!alive) return;
        setMuseAccounts(list);
        const connected = list.filter((a) => !a.manualOnly && a.status === 'connected');
        setMuseAccountId(connected[0]?.id ?? '');
        setShowMuseLogin(connected.length === 0);
      })
      .catch(() => { if (alive) setMuseAccounts([]); });
    s.client.listGeminiAccounts()
      .then((list) => {
        if (!alive) return;
        setGeminiAccounts(list);
        const preferred = list.find((a) => a.status.loggedIn) ?? list[0];
        if (preferred) setGeminiAccountId(preferred.id);
      })
      .catch(() => { if (alive) setGeminiAccounts([]); });
    return () => { alive = false; };
  }, [s.client]);

  const brainType = brain === 'api' ? apiKind : brain;
  const museConnected = museAccounts.find((a) => a.id === museAccountId)?.status === 'connected';
  const geminiSelected = geminiAccounts.find((a) => a.id === geminiAccountId);
  const connectionReady =
    brain === 'muse-session' ? museConnected :
    brain === 'gemini-cli' ? Boolean(geminiSelected?.status.loggedIn) :
    brain === 'cli' ? command.trim().length > 0 :
    model.trim().length > 0;
  const connectionReason =
    brain === 'muse-session' ? 'Hubungkan akun Muse dulu untuk melanjutkan.' :
    brain === 'gemini-cli' ? (geminiAccounts.length === 0 ? 'Buat akun Gemini CLI dulu untuk melanjutkan.' : 'Selesaikan login Google lalu klik Tes.') :
    brain === 'cli' ? 'Isi perintah CLI untuk melanjutkan.' :
    'Isi nama model untuk melanjutkan.';

  const applyApiPreset = (preset: ApiPreset) => {
    setApiPreset(preset);
    const values = presetValues(preset);
    if (values.endpoint) setEndpoint(values.endpoint);
    if (values.model) setModel(values.model);
  };

  const createGeminiAccount = async () => {
    setGeminiBusy(true);
    try {
      const acc = await s.client.createGeminiAccount(geminiLabel.trim() || 'Akun Gemini');
      setGeminiAccounts((list) => [...list, acc]);
      setGeminiAccountId(acc.id);
      setGeminiLabel('');
      setShowGeminiCreate(false);
      setGeminiNote('Akun dibuat. Jalankan perintah login di terminal mesin engine, lalu klik Tes.');
    } catch (err) {
      s.toast((err as Error).message ?? 'Gagal membuat akun Gemini CLI.', 'error');
    } finally { setGeminiBusy(false); }
  };

  const testGeminiAccount = async () => {
    if (!geminiSelected) return;
    setGeminiBusy(true);
    try {
      const { result, status } = await s.client.testGeminiAccount(geminiSelected.id);
      setGeminiAccounts((list) => list.map((a) => (a.id === geminiSelected.id ? { ...a, status } : a)));
      setGeminiNote(result.detail);
    } catch (err) {
      setGeminiNote((err as Error).message ?? 'Tes gagal dijalankan.');
    } finally { setGeminiBusy(false); }
  };

  const submit = async () => {
    setBusy(true);
    try {
      const agent = await s.client.createAgent({
        displayName: name.trim(),
        handle: handle.trim(),
        kind: brain === 'cli' || brain === 'gemini-cli' ? 'cli' : brain === 'muse-session' ? 'muse-session' : 'api',
        brainType,
        endpoint, model: model.trim() || undefined, command: command.trim() || undefined,
        museAccountId: brain === 'muse-session' ? museAccountId : undefined,
        geminiAccountId: brain === 'gemini-cli' ? geminiAccountId : undefined,
        threadMode: brain === 'muse-session' ? threadMode : undefined,
        skills: skills.split(',').map((x) => x.trim()).filter(Boolean),
        apiKey: apiKey || undefined,
      });
      const test = await s.client.testAgent(agent.id).catch(() => null);
      s.toast(`Agent ${agent.displayName} tersimpan.${test ? ` ${test.detail}` : ''}`, 'success');
      s.retryLoad();
      onDone();
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Gagal menyimpan agent.', 'error', e.errorId);
    } finally { setBusy(false); }
  };

  const steps = ['Jenis otak', 'Koneksi', 'Nama & simpan'];

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 p-3" role="dialog" aria-modal="true" aria-label="Tambah agent">
      <div className="glass-card flex max-h-full w-full max-w-xl flex-col gap-4 overflow-y-auto rounded-lg p-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="font-title text-title-md text-on-surface">Tambah agent</h2>
            <ol className="mt-2 flex flex-wrap gap-1.5" aria-label="Langkah">
              {steps.map((label, i) => (
                <li key={label} className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-label text-label-sm ${i === step ? 'bg-primary-container text-on-primary-container' : i < step ? 'bg-success-container text-on-success-container' : 'bg-surface-container text-on-surface-variant'}`}>
                  {i < step && <Check size={12} aria-hidden />} {i + 1}. {label}
                </li>
              ))}
            </ol>
          </div>
          <button type="button" onClick={onDone} aria-label="Tutup" className="shrink-0 rounded-md p-1.5 text-on-surface-variant hover:bg-surface-container max-md:p-3">
            <X size={16} aria-hidden />
          </button>
        </div>

        {step === 0 && (
          <div className="space-y-2" role="radiogroup" aria-label="Jenis otak">
            {BRAIN_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                role="radio"
                aria-checked={brain === opt.value}
                onClick={() => setBrain(opt.value)}
                className={`flex w-full items-center gap-3 rounded-lg border p-3 text-left transition-colors ${brain === opt.value ? 'border-primary bg-primary-container/40' : 'border-outline-variant hover:bg-surface-container'}`}
              >
                {opt.value === 'muse-session' ? <Sparkles size={16} aria-hidden /> : opt.value === 'gemini-cli' || opt.value === 'cli' ? <Terminal size={16} aria-hidden /> : <KeyRound size={16} aria-hidden />}
                <span>
                  <span className="block font-label text-label-lg text-on-surface">{opt.label}</span>
                  <span className="block font-body text-body-sm text-on-surface-variant">{opt.hint}</span>
                </span>
              </button>
            ))}
          </div>
        )}

        {step === 1 && brain === 'muse-session' && (
          <div className="space-y-3">
            {museAccounts.filter((a) => !a.manualOnly && a.status === 'connected').length > 0 && !showMuseLogin ? (
              <>
                <Field label="Akun Muse">
                  <select value={museAccountId} onChange={(e) => setMuseAccountId(e.target.value)} className={inputCls}>
                    {museAccounts.filter((a) => !a.manualOnly && a.status === 'connected').map((a) => (
                      <option key={a.id} value={a.id}>{a.label} — Terhubung{a.egress.verdict === 'leak' ? ' · egress bocor' : ''}</option>
                    ))}
                  </select>
                </Field>
                <MuseLeakWarning account={museAccounts.find((a) => a.id === museAccountId)} />
                <button type="button" className="font-body text-body-sm text-on-surface-variant underline underline-offset-2 hover:text-on-surface" onClick={() => setShowMuseLogin(true)}>
                  Hubungkan akun lain / hubungkan ulang
                </button>
              </>
            ) : (
              <MuseLoginFlow
                brainAccounts={museAccounts.filter((a) => !a.manualOnly)}
                onAccountsChanged={setMuseAccounts}
                onConnected={(account) => {
                  setMuseAccounts((list) => [...list.filter((a) => a.id !== account.id), account]);
                  setMuseAccountId(account.id);
                  setShowMuseLogin(false);
                }}
              />
            )}
          </div>
        )}

        {step === 1 && brain === 'gemini-cli' && (
          <div className="space-y-3">
            {geminiAccounts.length === 0 ? (
              <div className="flex flex-wrap items-end gap-2">
                <div className="min-w-48 flex-1">
                  <Field label="Nama akun Gemini CLI">
                    <input value={geminiLabel} onChange={(e) => setGeminiLabel(e.target.value)} className={inputCls} placeholder="Akun Gemini" />
                  </Field>
                </div>
                <Button variant="primary" disabled={geminiBusy} onClick={() => void createGeminiAccount()}>Buat akun</Button>
              </div>
            ) : (
              <>
                <Field label="Akun Gemini CLI">
                  <select value={geminiAccountId} onChange={(e) => setGeminiAccountId(e.target.value)} className={inputCls}>
                    {geminiAccounts.map((a) => (
                      <option key={a.id} value={a.id}>{a.label}{a.status.loggedIn ? ' — Terhubung' : ' — belum login'}</option>
                    ))}
                  </select>
                </Field>
                {showGeminiCreate ? (
                  <div className="flex flex-wrap items-end gap-2">
                    <div className="min-w-48 flex-1">
                      <Field label="Nama akun Gemini CLI baru">
                        <input value={geminiLabel} onChange={(e) => setGeminiLabel(e.target.value)} className={inputCls} placeholder="Akun Gemini" />
                      </Field>
                    </div>
                    <Button variant="primary" disabled={geminiBusy} onClick={() => void createGeminiAccount()}>Buat akun</Button>
                    <Button variant="ghost" disabled={geminiBusy} onClick={() => setShowGeminiCreate(false)}>Batal</Button>
                  </div>
                ) : (
                  <button type="button" className="font-body text-body-sm text-on-surface-variant underline underline-offset-2 hover:text-on-surface" onClick={() => setShowGeminiCreate(true)}>
                    Buat akun Gemini CLI lain
                  </button>
                )}
              </>
            )}
            {geminiSelected && !geminiSelected.status.installed && (
              <p className="font-body text-body-sm text-on-surface-variant">
                Gemini CLI belum terpasang di mesin engine. Pasang dengan <code className="font-mono text-mono-sm">npm i -g @google/gemini-cli</code>.
              </p>
            )}
            {geminiSelected?.status.installed && !geminiSelected.status.loggedIn && (
              <div className="space-y-2">
                <p className="font-body text-body-sm text-on-surface-variant">Jalankan perintah ini di terminal mesin engine, selesaikan login Google, lalu klik Tes.</p>
                <div className="flex flex-wrap items-center gap-2">
                  <code className="glass-soft rounded-md px-2 py-1 font-mono text-mono-sm text-on-surface">{geminiSelected.status.loginCommand}</code>
                  <Button size="sm" variant="ghost" onClick={() => {
                    void navigator.clipboard.writeText(geminiSelected.status.loginCommand).then(() => {
                      setCopied(true);
                      setTimeout(() => setCopied(false), 2000);
                    }).catch(() => s.toast('Gagal menyalin perintah.', 'error'));
                  }}>
                    <Copy size={13} aria-hidden /> {copied ? 'Tersalin' : 'Salin'}
                  </Button>
                  <Button size="sm" variant="primary" disabled={geminiBusy} onClick={() => void testGeminiAccount()}>
                    {geminiBusy ? 'Menguji…' : 'Sudah login — Tes'}
                  </Button>
                </div>
              </div>
            )}
            {geminiNote && <p role="status" className="font-body text-body-sm text-on-surface-variant">{geminiNote}</p>}
            <Field label="Model (opsional)" hint="Kosongkan untuk model bawaan Gemini CLI.">
              <input value={model} onChange={(e) => setModel(e.target.value)} className={inputCls} placeholder="Contoh: gemini-2.5-flash" />
            </Field>
          </div>
        )}

        {step === 1 && brain === 'api' && (
          <div className="space-y-3">
            <Field label="Penyedia API">
              <select value={apiKind} onChange={(e) => setApiKind(e.target.value as ApiKind)} className={inputCls}>
                <option value="openai-compat">OpenAI-compat (OpenAI, DeepSeek, Qwen, OpenRouter, Ollama)</option>
                <option value="anthropic">Anthropic</option>
                <option value="gemini">Gemini</option>
              </select>
            </Field>
            {apiKind === 'openai-compat' && (
              <Field label="Preset" hint={presetHint(apiPreset)}>
                <select value={apiPreset} onChange={(e) => applyApiPreset(e.target.value as ApiPreset)} className={inputCls}>
                  <option value="manual">Manual</option>
                  <option value="deepseek">DeepSeek</option>
                  <option value="qwen">Qwen (Alibaba Cloud)</option>
                  <option value="openai">OpenAI</option>
                </select>
              </Field>
            )}
            <Field label="Model">
              <input
                value={model}
                onChange={(e) => setModel(e.target.value)}
                className={inputCls}
                placeholder={presetModelPlaceholder(apiPreset)}
                list={presetModels(apiPreset).length > 0 ? `${apiPreset}-models` : undefined}
              />
              {presetModels(apiPreset).length > 0 && (
                <datalist id={`${apiPreset}-models`}>
                  {presetModels(apiPreset).map((m) => (
                    <option key={m} value={m} />
                  ))}
                </datalist>
              )}
            </Field>
            {apiKind === 'openai-compat' && (
              <Field label="Endpoint" hint="Base URL tanpa /chat/completions — engine menambahkannya otomatis.">
                <input value={endpoint} onChange={(e) => setEndpoint(e.target.value)} className={inputCls} placeholder="https://…" />
              </Field>
            )}
            <Field label="API key" hint="Disimpan terenkripsi di vault engine dan tidak pernah ditampilkan lagi.">
              <input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} className={inputCls} placeholder="sk-…" autoComplete="off" />
            </Field>
          </div>
        )}

        {step === 1 && brain === 'cli' && (
          <Field label="Perintah CLI" hint="Dijalankan engine sebagai subprocess, mis. codex exec.">
            <input value={command} onChange={(e) => setCommand(e.target.value)} className={inputCls} placeholder="codex exec" />
          </Field>
        )}

        {step === 2 && (
          <div className="space-y-3">
            <Field label="Nama agent">
              <input
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  if (!handleTouched) setHandle(suggestHandle(e.target.value));
                }}
                className={inputCls}
                placeholder="Contoh: Sinta"
              />
            </Field>
            <Field label="Handle" hint="Dipakai untuk @mention di room.">
              <input value={handle} onChange={(e) => { setHandle(e.target.value); setHandleTouched(true); }} className={inputCls} placeholder="@sinta" />
            </Field>
            <details className="glass-soft rounded-lg p-3">
              <summary className="cursor-pointer font-label text-label-lg text-on-surface">Pilihan lanjutan (opsional)</summary>
              <div className="mt-3 space-y-3">
                <Field label="Keahlian" hint="Pisahkan dengan koma. Masuk ke Agent Card.">
                  <input value={skills} onChange={(e) => setSkills(e.target.value)} className={inputCls} placeholder="riset, coding, devops" />
                </Field>
                {brain === 'muse-session' && (
                  <Field label="Mode thread" hint="Thread sampingan memulai obrolan baru tiap run agar tidak mencemari obrolan utama akun.">
                    <select value={threadMode} onChange={(e) => setThreadMode(e.target.value as 'side' | 'main')} className={inputCls}>
                      <option value="side">Thread sampingan (disarankan)</option>
                      <option value="main">Thread utama</option>
                    </select>
                  </Field>
                )}
              </div>
            </details>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2 border-t border-outline-variant pt-3">
          {step > 0 && (
            <Button variant="ghost" disabled={busy} onClick={() => setStep(step - 1)}>
              <ChevronLeft size={15} aria-hidden /> Kembali
            </Button>
          )}
          {step === 0 && (
            <Button variant="primary" className="ml-auto" onClick={() => setStep(1)}>Lanjut</Button>
          )}
          {step === 1 && (
            <>
              {!connectionReady && <span className="font-body text-body-sm text-on-surface-variant" role="status">{connectionReason}</span>}
              <Button variant="primary" className="ml-auto" disabled={!connectionReady} onClick={() => setStep(2)}>Lanjut</Button>
            </>
          )}
          {step === 2 && (
            <>
              {(!name.trim() || !handle.trim()) && <span className="font-body text-body-sm text-on-surface-variant" role="status">Isi nama dan handle untuk menyimpan.</span>}
              <Button variant="primary" className="ml-auto" disabled={busy || !name.trim() || !handle.trim()} onClick={() => void submit()}>
                <Plus size={15} aria-hidden /> {busy ? 'Menyimpan…' : 'Simpan agent'}
              </Button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export const PERMISSION_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 1, label: '1 — Bicara saja' },
  { value: 2, label: '2 — + Cari memori' },
  { value: 3, label: '3 — + Tulis memori, tugas, handoff (bawaan)' },
  { value: 4, label: '4 — + Tulis global via persetujuan' },
  { value: 5, label: '5 — Penuh' },
];

export const BRAIN_LABELS: Record<string, string> = {
  'openai-compat': 'API OpenAI-compat',
  anthropic: 'API Anthropic',
  gemini: 'API Gemini',
  cli: 'CLI lokal',
  'muse-session': 'Sesi Muse',
  'gemini-cli': 'Gemini CLI',
  mock: 'Mock (tes)',
};

/**
 * Form edit agent terdaftar. Jenis otak tidak diganti di sini (hapus +
 * buat baru untuk mengganti otak); API key write-only — kolom kosong
 * mempertahankan key tersimpan.
 */
export function EditAgentForm({ agent, onDone }: { agent: Agent; onDone: () => void }) {
  const s = useStore();
  const brainType = agent.brainType ?? 'openai-compat';
  const isApi = brainType === 'openai-compat' || brainType === 'anthropic' || brainType === 'gemini';
  const [displayName, setDisplayName] = useState(agent.displayName);
  const [handle, setHandle] = useState(agent.handle);
  const [endpoint, setEndpoint] = useState(agent.brainConfig?.baseUrl ?? 'https://api.openai.com/v1');
  const [model, setModel] = useState(agent.brainConfig?.model ?? '');
  const [command, setCommand] = useState(agent.brainConfig?.command ?? '');
  const [accountId, setAccountId] = useState(agent.brainConfig?.accountId ?? '');
  const [threadMode, setThreadMode] = useState<'side' | 'main'>(agent.brainConfig?.threadMode === 'main' ? 'main' : 'side');
  const [apiPreset, setApiPreset] = useState<ApiPreset>(() => detectPreset(agent.brainConfig?.baseUrl ?? ''));
  const [apiKey, setApiKey] = useState('');
  const [skills, setSkills] = useState(agent.card.skills.join(', '));
  const [permissionLevel, setPermissionLevel] = useState(agent.permissionLevel ?? 3);
  const [busy, setBusy] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deletePreview, setDeletePreview] = useState<{ privateRooms: { id: string; name: string }[]; keptSoleRooms: { id: string; name: string }[] } | null>(null);

  const openDeleteConfirm = async () => {
    setConfirmingDelete(true);
    setDeletePreview(null);
    try {
      setDeletePreview(await s.client.deleteAgentPreview(agent.id));
    } catch {
      setDeletePreview({ privateRooms: [], keptSoleRooms: [] });
    }
  };
  const [deleting, setDeleting] = useState(false);
  const [museAccounts, setMuseAccounts] = useState<MuseAccount[]>([]);
  const [geminiAccounts, setGeminiAccounts] = useState<GeminiCliAccount[]>([]);
  const [showMuseLogin, setShowMuseLogin] = useState(false);
  const [geminiLabel, setGeminiLabel] = useState('');
  const [showGeminiCreate, setShowGeminiCreate] = useState(false);
  const [geminiBusy, setGeminiBusy] = useState(false);
  const [geminiNote, setGeminiNote] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let alive = true;
    if (brainType === 'muse-session') {
      s.client.listMuseAccounts().then((list) => { if (alive) setMuseAccounts(list); }).catch(() => {});
    }
    if (brainType === 'gemini-cli') {
      s.client.listGeminiAccounts().then((list) => { if (alive) setGeminiAccounts(list); }).catch(() => {});
    }
    return () => { alive = false; };
  }, [s.client, brainType]);

  const geminiSelected = geminiAccounts.find((a) => a.id === accountId);

  const createGeminiAccount = async () => {
    setGeminiBusy(true);
    try {
      const acc = await s.client.createGeminiAccount(geminiLabel.trim() || 'Akun Gemini');
      setGeminiAccounts((list) => [...list, acc]);
      setAccountId(acc.id);
      setGeminiLabel('');
      setShowGeminiCreate(false);
      setGeminiNote('Akun dibuat. Jalankan perintah login di terminal mesin engine, lalu klik Tes.');
    } catch (err) {
      s.toast((err as Error).message ?? 'Gagal membuat akun Gemini CLI.', 'error');
    } finally { setGeminiBusy(false); }
  };

  const testGeminiAccount = async () => {
    if (!geminiSelected) return;
    setGeminiBusy(true);
    try {
      const { result, status } = await s.client.testGeminiAccount(geminiSelected.id);
      setGeminiAccounts((list) => list.map((a) => (a.id === geminiSelected.id ? { ...a, status } : a)));
      setGeminiNote(result.detail);
    } catch (err) {
      setGeminiNote((err as Error).message ?? 'Tes gagal dijalankan.');
    } finally { setGeminiBusy(false); }
  };

  const applyApiPreset = (preset: ApiPreset) => {
    setApiPreset(preset);
    const values = presetValues(preset);
    if (values.endpoint) setEndpoint(values.endpoint);
    if (values.model) setModel(values.model);
  };

  const cleanHandle = handle.trim().replace(/^@/, '');
  const endpointValid = (() => {
    if (brainType !== 'openai-compat') return true;
    try {
      const u = new URL(endpoint.trim());
      return u.protocol === 'http:' || u.protocol === 'https:';
    } catch {
      return false;
    }
  })();
  const invalidReason =
    !displayName.trim() ? 'Isi nama agent untuk menyimpan.' :
    !/^[A-Za-z0-9_.-]+$/.test(cleanHandle) ? 'Handle hanya boleh huruf, angka, titik, strip, dan underscore.' :
    !endpointValid ? 'Endpoint harus URL valid diawali http:// atau https://.' :
    isApi && !model.trim() ? 'Isi nama model untuk menyimpan.' :
    brainType === 'cli' && !command.trim() ? 'Isi perintah CLI untuk menyimpan.' :
    (brainType === 'muse-session' || brainType === 'gemini-cli') && !accountId ? 'Pilih akun untuk menyimpan.' :
    '';

  const submit = async () => {
    setBusy(true);
    try {
      const updated = await s.client.updateAgent(agent.id, {
        displayName: displayName.trim(),
        handle: cleanHandle,
        brainType,
        endpoint: endpoint.trim(),
        model: model.trim() || undefined,
        command: command.trim() || undefined,
        accountId: accountId || undefined,
        threadMode,
        skills: skills.split(',').map((x) => x.trim()).filter(Boolean),
        permissionLevel,
        apiKey: apiKey || undefined,
      });
      s.upsertAgent(updated);
      s.toast(`Agent ${updated.displayName} diperbarui.`, 'success');
      onDone();
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Gagal menyimpan perubahan.', 'error', e.errorId);
    } finally { setBusy(false); }
  };

  const submitDelete = async () => {
    setDeleting(true);
    try {
      const deleted = await s.client.deleteAgent(agent.id);
      s.removeAgent(agent.id, deleted.privateRoomIds);
      s.toast(`Agent ${agent.displayName} dihapus.`, 'success');
      onDone();
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Gagal menghapus agent.', 'error', e.errorId);
      setDeleting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 p-3" role="dialog" aria-modal="true" aria-label={`Edit agent ${agent.displayName}`}>
      <div className="glass-card flex max-h-full w-full max-w-xl flex-col gap-4 overflow-y-auto rounded-lg p-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="font-title text-title-md text-on-surface">Edit agent</h2>
            <p className="mt-1 font-body text-body-sm text-on-surface-variant">
              Otak: {BRAIN_LABELS[brainType] ?? brainType}. Jenis otak tidak bisa diganti di sini — hapus agent dan buat baru untuk mengganti otak.
            </p>
          </div>
          <button type="button" onClick={onDone} aria-label="Tutup" className="shrink-0 rounded-md p-1.5 text-on-surface-variant hover:bg-surface-container max-md:p-3">
            <X size={16} aria-hidden />
          </button>
        </div>

        <div className="space-y-3">
          <Field label="Nama agent">
            <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} className={inputCls} placeholder="Contoh: Sinta" />
          </Field>
          <Field label="Handle" hint="Dipakai untuk @mention di room. Ruang pribadi mengikuti handle baru.">
            <input value={handle} onChange={(e) => setHandle(e.target.value)} className={inputCls} placeholder="@sinta" />
          </Field>

          {brainType === 'openai-compat' && (
            <Field label="Preset" hint={presetHint(apiPreset)}>
              <select value={apiPreset} onChange={(e) => applyApiPreset(e.target.value as ApiPreset)} className={inputCls}>
                <option value="manual">Manual</option>
                <option value="deepseek">DeepSeek</option>
                <option value="qwen">Qwen (Alibaba Cloud)</option>
                <option value="openai">OpenAI</option>
              </select>
            </Field>
          )}
          {isApi && (
            <Field label="Model">
              <input
                value={model}
                onChange={(e) => setModel(e.target.value)}
                className={inputCls}
                placeholder={presetModelPlaceholder(apiPreset)}
                list={presetModels(apiPreset).length > 0 ? `edit-${apiPreset}-models` : undefined}
              />
              {presetModels(apiPreset).length > 0 && (
                <datalist id={`edit-${apiPreset}-models`}>
                  {presetModels(apiPreset).map((m) => (
                    <option key={m} value={m} />
                  ))}
                </datalist>
              )}
            </Field>
          )}
          {brainType === 'openai-compat' && (
            <Field label="Endpoint" hint="Base URL tanpa /chat/completions — engine menambahkannya otomatis.">
              <input value={endpoint} onChange={(e) => setEndpoint(e.target.value)} className={inputCls} placeholder="https://…" />
            </Field>
          )}
          {isApi && (
            <Field label="API key" hint="Disimpan terenkripsi di vault engine dan tidak pernah ditampilkan lagi. Kosongkan untuk mempertahankan key tersimpan.">
              <input
                type="password"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                className={inputCls}
                placeholder={agent.secretStored ? 'Tersimpan — isi untuk mengganti' : 'sk-…'}
                autoComplete="off"
              />
            </Field>
          )}
          {brainType === 'cli' && (
            <Field label="Perintah CLI" hint="Dijalankan engine sebagai subprocess, mis. codex exec.">
              <input value={command} onChange={(e) => setCommand(e.target.value)} className={inputCls} placeholder="codex exec" />
            </Field>
          )}
          {brainType === 'muse-session' && (
            <>
              <Field label="Akun Muse">
                <select value={accountId} onChange={(e) => setAccountId(e.target.value)} className={inputCls}>
                  {museAccounts.filter((a) => !a.manualOnly).map((a) => (
                    <option key={a.id} value={a.id}>{a.label} — {a.status === 'connected' ? 'Terhubung' : 'Belum terhubung'}{a.egress.verdict === 'leak' ? ' · egress bocor' : ''}</option>
                  ))}
                </select>
              </Field>
              <MuseLeakWarning account={museAccounts.find((a) => a.id === accountId)} />
              {museAccounts.find((a) => a.id === accountId)?.status === 'connected' && !showMuseLogin ? (
                <button type="button" className="font-body text-body-sm text-on-surface-variant underline underline-offset-2 hover:text-on-surface" onClick={() => setShowMuseLogin(true)}>
                  Hubungkan akun lain / hubungkan ulang
                </button>
              ) : (
                <MuseLoginFlow
                  brainAccounts={museAccounts.filter((a) => !a.manualOnly)}
                  preferredAccountId={accountId || undefined}
                  onAccountsChanged={setMuseAccounts}
                  onConnected={(account) => {
                    setMuseAccounts((list) => [...list.filter((a) => a.id !== account.id), account]);
                    setAccountId(account.id);
                    setShowMuseLogin(false);
                  }}
                />
              )}
              <Field label="Mode thread" hint="Thread sampingan memulai obrolan baru tiap run agar tidak mencemari obrolan utama akun.">
                <select value={threadMode} onChange={(e) => setThreadMode(e.target.value as 'side' | 'main')} className={inputCls}>
                  <option value="side">Thread sampingan (disarankan)</option>
                  <option value="main">Thread utama</option>
                </select>
              </Field>
            </>
          )}
          {brainType === 'gemini-cli' && (
            <>
              <Field label="Akun Gemini CLI">
                <select value={accountId} onChange={(e) => setAccountId(e.target.value)} className={inputCls}>
                  {geminiAccounts.map((a) => (
                    <option key={a.id} value={a.id}>{a.label} — {a.status.loggedIn ? 'Sudah login' : 'Belum login'}</option>
                  ))}
                </select>
              </Field>
              {geminiSelected && !geminiSelected.status.installed && (
                <p className="font-body text-body-sm text-on-surface-variant">
                  Gemini CLI belum terpasang di mesin engine. Pasang dengan <code className="font-mono text-mono-sm">npm i -g @google/gemini-cli</code>.
                </p>
              )}
              {geminiSelected?.status.installed && !geminiSelected.status.loggedIn && (
                <div className="space-y-2">
                  <p className="font-body text-body-sm text-on-surface-variant">Jalankan perintah ini di terminal mesin engine, selesaikan login Google, lalu klik Tes.</p>
                  <div className="flex flex-wrap items-center gap-2">
                    <code className="glass-soft rounded-md px-2 py-1 font-mono text-mono-sm text-on-surface">{geminiSelected.status.loginCommand}</code>
                    <Button size="sm" variant="ghost" onClick={() => {
                      void navigator.clipboard.writeText(geminiSelected.status.loginCommand).then(() => {
                        setCopied(true);
                        setTimeout(() => setCopied(false), 2000);
                      }).catch(() => s.toast('Gagal menyalin perintah.', 'error'));
                    }}>
                      <Copy size={13} aria-hidden /> {copied ? 'Tersalin' : 'Salin'}
                    </Button>
                    <Button size="sm" variant="primary" disabled={geminiBusy} onClick={() => void testGeminiAccount()}>
                      {geminiBusy ? 'Menguji…' : 'Sudah login — Tes'}
                    </Button>
                  </div>
                </div>
              )}
              {showGeminiCreate ? (
                <div className="flex flex-wrap items-end gap-2">
                  <div className="min-w-48 flex-1">
                    <Field label="Nama akun Gemini CLI baru">
                      <input value={geminiLabel} onChange={(e) => setGeminiLabel(e.target.value)} className={inputCls} placeholder="Akun Gemini" />
                    </Field>
                  </div>
                  <Button variant="primary" disabled={geminiBusy} onClick={() => void createGeminiAccount()}>Buat akun</Button>
                  <Button variant="ghost" disabled={geminiBusy} onClick={() => setShowGeminiCreate(false)}>Batal</Button>
                </div>
              ) : (
                <button type="button" className="font-body text-body-sm text-on-surface-variant underline underline-offset-2 hover:text-on-surface" onClick={() => setShowGeminiCreate(true)}>
                  Buat akun Gemini CLI lain
                </button>
              )}
              {geminiNote && <p role="status" className="font-body text-body-sm text-on-surface-variant">{geminiNote}</p>}
              <Field label="Model (opsional)" hint="Kosongkan untuk model bawaan Gemini CLI.">
                <input value={model} onChange={(e) => setModel(e.target.value)} className={inputCls} placeholder="Contoh: gemini-2.5-flash" />
              </Field>
            </>
          )}

          <Field label="Keahlian" hint="Pisahkan dengan koma. Masuk ke Agent Card.">
            <input value={skills} onChange={(e) => setSkills(e.target.value)} className={inputCls} placeholder="riset, coding, devops" />
          </Field>
          <Field label="Level izin">
            <select value={permissionLevel} onChange={(e) => setPermissionLevel(Number(e.target.value))} className={inputCls}>
              {PERMISSION_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </select>
          </Field>
        </div>

        <section className="rounded-md border border-error/50 bg-error-container/40 p-3" aria-label="Zona bahaya">
          <div className="flex flex-wrap items-center gap-3">
            <span className="flex min-w-0 flex-1 items-start gap-2">
              <AlertTriangle size={18} className="mt-0.5 shrink-0 text-error" aria-hidden />
              <span>
                <span className="block font-label text-label-lg text-on-surface">Zona bahaya</span>
                <span className="block font-body text-body-sm text-on-surface-variant">Hapus agent ini beserta ruang pribadi dan memori khususnya.</span>
              </span>
            </span>
            <Button variant="ghost" className="text-error hover:bg-error-container" disabled={busy || deleting} onClick={() => void openDeleteConfirm()}>
              <Trash2 size={15} aria-hidden /> Hapus agent
            </Button>
          </div>
        </section>

        <div className="flex flex-wrap items-center gap-2 border-t border-outline-variant pt-3">
          <Button variant="ghost" disabled={busy || deleting} onClick={onDone}>Batal</Button>
          {invalidReason && <span className="font-body text-body-sm text-on-surface-variant" role="status">{invalidReason}</span>}
          <Button variant="primary" className="ml-auto" disabled={busy || deleting || Boolean(invalidReason)} onClick={() => void submit()}>
            <Check size={15} aria-hidden /> {busy ? 'Menyimpan…' : 'Simpan perubahan'}
          </Button>
        </div>
      </div>

      {confirmingDelete && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/60 p-3" role="alertdialog" aria-modal="true" aria-label={`Konfirmasi hapus agent ${agent.displayName}`}>
          <div className="glass-card flex max-h-full w-full max-w-lg flex-col gap-4 overflow-y-auto rounded-lg border border-error/50 p-5">
            <div className="flex items-start gap-3">
              <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-error-container text-on-error-container">
                <Trash2 size={19} aria-hidden />
              </span>
              <div>
                <h2 className="font-title text-title-md text-on-surface">Hapus agent {agent.displayName}?</h2>
                <p className="mt-1 font-body text-body-sm text-on-surface-variant">Periksa konsekuensinya sebelum melanjutkan. Tindakan ini tidak dapat dibatalkan.</p>
              </div>
            </div>
            <ul className="list-disc space-y-2 pl-5 font-body text-body-sm text-on-surface">
              <li>
                {deletePreview === null
                  ? 'Memeriksa ruang pribadi agent…'
                  : deletePreview.privateRooms.length > 0
                    ? `Ruang pribadi berikut beserta seluruh pesannya dihapus permanen: ${deletePreview.privateRooms.map((r) => `“${r.name}”`).join(', ')}.`
                    : 'Agent ini tidak memiliki ruang pribadi bertanda; tidak ada ruang yang ikut terhapus.'}
              </li>
              {deletePreview && deletePreview.keptSoleRooms.length > 0 && (
                <li>Ruang {deletePreview.keptSoleRooms.map((r) => `“${r.name}”`).join(', ')} tetap dipertahankan beserta riwayatnya.</li>
              )}
              <li>Memori khusus agent dan memori ruang pribadinya dihapus permanen.</li>
              <li>Tugas aktif agent dibatalkan dan persetujuan pending yang melibatkannya dibatalkan.</li>
              <li>Pesan agent di room bersama tetap menjadi riwayat dan ditampilkan sebagai “Agent terhapus”.</li>
              <li>Akun otak Muse/Gemini CLI tidak dihapus dan dapat dipakai agent lain.</li>
              <li>API key dan secret khusus agent ini dihapus dari vault.</li>
            </ul>
            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-outline-variant pt-3">
              <Button variant="ghost" disabled={deleting} onClick={() => setConfirmingDelete(false)}>Batal</Button>
              <Button variant="danger" disabled={deleting} onClick={() => void submitDelete()}>
                <Trash2 size={15} aria-hidden /> {deleting ? 'Menghapus…' : 'Hapus permanen'}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function AgentsView({ openCreate, onCreateHandled }: { openCreate?: boolean; onCreateHandled?: () => void } = {}) {
  const s = useStore();
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    if (!openCreate) return;
    setAdding(true);
    onCreateHandled?.();
  }, [openCreate, onCreateHandled]);
  const [testing, setTesting] = useState<string | null>(null);
  const [editing, setEditing] = useState<Agent | null>(null);
  const [openingRoom, setOpeningRoom] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, string>>({});
  const agents = s.agents.filter((a) => a.kind !== 'human');

  /**
   * Ruang pribadi: room 1:1 dengan satu agent (member non-human hanya
   * agent itu) agar bisa diajak bicara sendiri tanpa mempengaruhi agent
   * lain. Room yang sudah ada dibuka kembali, tidak dibuat dobel.
   */
  const openPrivateRoom = async (agent: (typeof agents)[number]) => {
    const roomName = `Ruang ${agent.handle}`;
    const existing = s.rooms.find((r) => {
      if (r.name !== roomName) return false;
      const nonHuman = r.memberIds.filter((id) => s.agentById(id)?.kind !== 'human');
      return nonHuman.length === 1 && nonHuman[0] === agent.id;
    });
    if (existing) {
      s.setActiveRoomId(existing.id);
      return;
    }
    setOpeningRoom(agent.id);
    try {
      const room = await s.client.createRoom(roomName, `Ruang pribadi dengan ${agent.displayName}`, [agent.id], agent.id);
      s.toast(`Ruang pribadi dengan ${agent.displayName} dibuat.`, 'success');
      s.retryLoad();
      setTimeout(() => s.setActiveRoomId(room.id), 400);
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Gagal membuat ruang pribadi.', 'error', e.errorId);
    } finally { setOpeningRoom(null); }
  };

  const test = async (id: string) => {
    setTesting(id);
    try {
      const r = await s.client.testAgent(id);
      setResults((m) => ({ ...m, [id]: r.detail }));
    } catch (err) {
      const e = err as { message?: string };
      setResults((m) => ({ ...m, [id]: e.message ?? 'Tes gagal.' }));
    } finally { setTesting(null); }
  };

  return (
    <div className="scroll-area min-w-0 flex-1 overflow-y-auto">
      <div className="page-fluid py-5">
        <div className="flex flex-wrap items-center gap-3">
          <p className="font-body text-body-sm text-on-surface-variant tnum">{agents.length} agent · {agents.filter((a) => a.status !== 'offline').length} aktif</p>
          <Button variant="primary" className="ml-auto" onClick={() => setAdding(true)}>
            <Plus size={15} aria-hidden /> Tambah agent
          </Button>
        </div>

        {agents.length === 0 ? (
          <EmptyState title="Belum ada agent" body="Buat agent pertama lewat satu alur singkat: pilih otak, hubungkan, beri nama." action={<Button variant="primary" onClick={() => setAdding(true)}>Tambah agent pertama</Button>} />
        ) : (
          <div className="card-grid mt-4">
            {agents.map((a) => (
              <article
                key={a.id}
                className="glass-card cursor-pointer rounded-lg p-4 transition-colors hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                aria-label={`Kartu agent ${a.displayName} — buka halaman agent`}
                role="button"
                tabIndex={0}
                title="Buka halaman agent"
                onClick={() => s.openAgent(a.id)}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); s.openAgent(a.id); } }}
              >
                <div className="flex items-start gap-3">
                  <Avatar agent={a} size={44} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-title text-title-md text-on-surface">{a.displayName}</p>
                    <p className="font-mono text-mono-sm" style={{ color: agentColor(a) }}>{a.handle}</p>
                    <p className="truncate font-body text-body-sm text-on-surface-variant">{a.kind === 'api' ? 'API' : a.kind === 'cli' ? 'CLI lokal' : a.kind === 'muse-session' ? 'Sesi Muse' : a.kind} · {a.model ?? '—'}</p>
                  </div>
                  <StatusDot status={a.status} pulse={a.aiState === 'streaming' || a.aiState === 'tool-calling'} />
                </div>

                {a.card.skills.length > 0 && (
                  <p className="mt-3 flex flex-wrap gap-1.5">
                    {a.card.skills.map((sk) => (
                      <span key={sk} className="glass-soft rounded-md px-2 py-1 font-label text-label-sm text-on-surface">{sk}</span>
                    ))}
                  </p>
                )}

                <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-outline-variant pt-3">
                  <Button size="sm" variant="primary" disabled={openingRoom === a.id} onClick={(e) => { e.stopPropagation(); void openPrivateRoom(a); }}>
                    <MessageCircle size={13} aria-hidden /> {openingRoom === a.id ? 'Membuka…' : 'Ruang pribadi'}
                  </Button>
                  <Button size="sm" variant="ghost" disabled={testing === a.id} onClick={(e) => { e.stopPropagation(); void test(a.id); }}>
                    <PlugZap size={13} aria-hidden /> {testing === a.id ? 'Menguji…' : 'Uji koneksi'}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={(e) => { e.stopPropagation(); setEditing(a); }}>
                    <Pencil size={13} aria-hidden /> Edit
                  </Button>
                  {results[a.id] && <span className="font-body text-body-sm text-on-surface-variant" role="status">{results[a.id]}</span>}
                </div>
              </article>
            ))}
          </div>
        )}
      </div>
      {adding && <AddAgentWizard onDone={() => setAdding(false)} />}
      {editing && <EditAgentForm agent={editing} onDone={() => setEditing(null)} />}
    </div>
  );
}
