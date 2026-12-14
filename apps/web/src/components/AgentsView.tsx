import { useEffect, useState } from 'react';
import { KeyRound, ListChecks, MessageCircle, PlugZap, Plus } from 'lucide-react';
import { useStore } from '../lib/store';
import { Avatar, Button, EmptyState, Field, StatusDot, agentColor, inputCls } from './ui';
import { fmtNumber } from '../lib/format';
import type { GeminiCliAccount, MuseAccount } from '../lib/types';
import { GeminiCliSection, MuseAccountsSection, MuseLoginFlow } from './BrainAccounts';

function AddAgentForm({ onDone }: { onDone: () => void }) {
  const s = useStore();
  const [name, setName] = useState('');
  const [handle, setHandle] = useState('');
  const [brain, setBrain] = useState<'openai-compat' | 'anthropic' | 'gemini' | 'cli' | 'muse-session' | 'gemini-cli'>('openai-compat');
  const [endpoint, setEndpoint] = useState('https://api.openai.com/v1');
  const [model, setModel] = useState('');
  const [command, setCommand] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [skills, setSkills] = useState('');
  const [busy, setBusy] = useState(false);
  const [testResult, setTestResult] = useState<string | null>(null);
  const [museAccounts, setMuseAccounts] = useState<MuseAccount[]>([]);
  const [museAccountId, setMuseAccountId] = useState('');
  const [showMuseLogin, setShowMuseLogin] = useState(false);
  const [threadMode, setThreadMode] = useState<'side' | 'main'>('side');
  const [geminiAccounts, setGeminiAccounts] = useState<GeminiCliAccount[]>([]);
  const [geminiAccountId, setGeminiAccountId] = useState('');

  useEffect(() => {
    let alive = true;
    s.client.listMuseAccounts()
      .then((list) => {
        if (!alive) return;
        setMuseAccounts(list);
        const connected = list.filter((a) => !a.manualOnly && a.status === 'connected');
        setMuseAccountId(connected[0]?.id ?? '');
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

  const submit = async () => {
    setBusy(true);
    try {
      const agent = await s.client.createAgent({
        displayName: name.trim(),
        handle: handle.trim(),
        kind: brain === 'cli' || brain === 'gemini-cli' ? 'cli' : brain === 'muse-session' ? 'muse-session' : 'api',
        brainType: brain,
        endpoint, model: model.trim() || undefined, command: command.trim() || undefined,
        museAccountId: brain === 'muse-session' ? museAccountId : undefined,
        geminiAccountId: brain === 'gemini-cli' ? geminiAccountId : undefined,
        threadMode: brain === 'muse-session' ? threadMode : undefined,
        skills: skills.split(',').map((x) => x.trim()).filter(Boolean),
        apiKey: apiKey || undefined,
      });
      const test = await s.client.testAgent(agent.id);
      setTestResult(test.detail);
      s.toast(`Agent ${agent.displayName} tersimpan.`, 'success');
      s.retryLoad();
      onDone();
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Gagal menyimpan agent.', 'error', e.errorId);
    } finally { setBusy(false); }
  };

  return (
    <form
      className="space-y-4 glass-card rounded-lg p-5"
      onSubmit={(e) => { e.preventDefault(); void submit(); }}
      aria-label="Form tambah agent"
    >
      <h2 className="font-title text-title-md text-on-surface">Tambah agent</h2>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Nama tampil">
          <input value={name} onChange={(e) => setName(e.target.value)} required className={inputCls} placeholder="Contoh: Sinta" />
        </Field>
        <Field label="Handle" hint="Dipakai untuk @mention di room.">
          <input value={handle} onChange={(e) => setHandle(e.target.value)} required className={inputCls} placeholder="@sinta" />
        </Field>
        <Field label="Jenis otak">
          <select value={brain} onChange={(e) => setBrain(e.target.value as typeof brain)} className={inputCls}>
            <option value="openai-compat">API OpenAI-compat (OpenAI, OpenRouter, Ollama)</option>
            <option value="anthropic">API Anthropic</option>
            <option value="gemini">API Gemini</option>
            <option value="cli">CLI lokal</option>
            <option value="muse-session">Sesi Muse (akun muse.ai milikmu)</option>
            <option value="gemini-cli">Gemini CLI (login Google milikmu)</option>
          </select>
        </Field>
        {brain === 'gemini-cli' && (
          <>
            <Field
              label="Akun Gemini CLI"
              hint={geminiAccounts.length === 0
                ? 'Belum ada akun Gemini CLI milikmu. Tambah akun dulu di panel Akun Gemini (CLI) di atas, lalu kembali ke form ini.'
                : 'Satu akun melayani satu run pada satu waktu. Agent baru menjawab setelah akun berstatus Login terhubung.'}
            >
              <select value={geminiAccountId} onChange={(e) => setGeminiAccountId(e.target.value)} className={inputCls} disabled={geminiAccounts.length === 0}>
                {geminiAccounts.map((a) => (
                  <option key={a.id} value={a.id}>{a.label}{a.status.loggedIn ? '' : ' (belum login)'}</option>
                ))}
              </select>
            </Field>
            <Field label="Model (opsional)" hint="Kosongkan untuk model bawaan Gemini CLI.">
              <input value={model} onChange={(e) => setModel(e.target.value)} className={inputCls} placeholder="Contoh: gemini-2.5-flash" />
            </Field>
          </>
        )}
        {brain === 'muse-session' && (() => {
          const brainAccounts = museAccounts.filter((a) => !a.manualOnly);
          const connected = brainAccounts.filter((a) => a.status === 'connected');
          const selected = brainAccounts.find((a) => a.id === museAccountId);
          return (
            <>
              <div className="sm:col-span-2">
                <Field label="Akun Muse" hint="Agent menjawab memakai sesi login muse.ai milikmu. Satu akun melayani satu run pada satu waktu.">
                  {connected.length > 0 && !showMuseLogin ? (
                    <div className="space-y-2">
                      <select value={museAccountId} onChange={(e) => setMuseAccountId(e.target.value)} className={inputCls}>
                        {connected.map((a) => (
                          <option key={a.id} value={a.id}>{a.label} — Terhubung</option>
                        ))}
                      </select>
                      <Button size="sm" variant="ghost" onClick={() => setShowMuseLogin(true)}>Login akun lain</Button>
                    </div>
                  ) : (
                    <MuseLoginFlow
                      brainAccounts={brainAccounts}
                      onAccountsChanged={setMuseAccounts}
                      onConnected={(account) => {
                        setMuseAccounts((list) => {
                          const rest = list.filter((a) => a.id !== account.id);
                          return [...rest, account];
                        });
                        setMuseAccountId(account.id);
                        setShowMuseLogin(false);
                      }}
                    />
                  )}
                </Field>
                {selected && selected.status !== 'connected' && (
                  <p role="status" className="mt-1 font-body text-body-sm text-on-surface-variant">
                    Akun terpilih belum terhubung — selesaikan login di atas agar agent bisa disimpan.
                  </p>
                )}
              </div>
              <Field label="Mode thread" hint="Thread sampingan memulai obrolan baru tiap run agar tidak mencemari obrolan utama akun.">
                <select value={threadMode} onChange={(e) => setThreadMode(e.target.value as 'side' | 'main')} className={inputCls}>
                  <option value="side">Thread sampingan (disarankan)</option>
                  <option value="main">Thread utama</option>
                </select>
              </Field>
            </>
          );
        })()}
        {brain !== 'cli' && brain !== 'muse-session' && brain !== 'gemini-cli' && (
          <Field label="Model">
            <input value={model} onChange={(e) => setModel(e.target.value)} className={inputCls} placeholder="Contoh: gpt-6.1-sol" />
          </Field>
        )}
        {brain === 'openai-compat' && (
          <Field label="Endpoint">
            <input value={endpoint} onChange={(e) => setEndpoint(e.target.value)} className={inputCls} placeholder="https://…" />
          </Field>
        )}
        {brain === 'cli' && (
          <Field label="Perintah CLI" hint="Contoh: codex exec — dijalankan engine sebagai subprocess.">
            <input value={command} onChange={(e) => setCommand(e.target.value)} className={inputCls} placeholder="codex exec" />
          </Field>
        )}
        <Field label="Keahlian" hint="Pisahkan dengan koma. Masuk ke Agent Card.">
          <input value={skills} onChange={(e) => setSkills(e.target.value)} className={inputCls} placeholder="riset, coding, devops" />
        </Field>
      </div>
      {(brain === 'openai-compat' || brain === 'anthropic' || brain === 'gemini') && (
        <Field label="API key" hint="Disimpan terenkripsi di vault engine. Setelah tersimpan, kunci tidak pernah ditampilkan lagi.">
          <input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} className={inputCls} placeholder="sk-…" autoComplete="off" />
        </Field>
      )}
      {testResult && <p className="font-body text-body-sm text-on-surface-variant" role="status">{testResult}</p>}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={busy || !name.trim() || !handle.trim() || (brain === 'muse-session' && museAccounts.find((a) => a.id === museAccountId)?.status !== 'connected') || (brain === 'gemini-cli' && !geminiAccountId)}>
          <Plus size={15} aria-hidden /> Simpan agent
        </Button>
        <Button variant="ghost" onClick={onDone}>Batalkan</Button>
      </div>
    </form>
  );
}

export function AgentsView({ openCreate, onCreateHandled }: { openCreate?: boolean; onCreateHandled?: () => void } = {}) {
  const s = useStore();
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    if (!openCreate) return;
    setAdding(true);
    onCreateHandled?.();
    const t = setTimeout(() => document.getElementById('tambah-agent')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 80);
    return () => clearTimeout(t);
  }, [openCreate, onCreateHandled]);
  const [testing, setTesting] = useState<string | null>(null);
  const [openingRoom, setOpeningRoom] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, string>>({});
  const [hasConnectedMuse, setHasConnectedMuse] = useState<boolean | null>(null);
  const agents = s.agents.filter((a) => a.kind !== 'human');

  useEffect(() => {
    let alive = true;
    s.client.listMuseAccounts()
      .then((list) => { if (alive) setHasConnectedMuse(list.some((a) => !a.manualOnly && a.status === 'connected')); })
      .catch(() => { if (alive) setHasConnectedMuse(null); });
    return () => { alive = false; };
  }, [s.client, agents.length]);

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
      const room = await s.client.createRoom(roomName, `Ruang pribadi dengan ${agent.displayName}`, [agent.id]);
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
          <Button variant="primary" className="ml-auto" onClick={() => setAdding(!adding)}>
            <Plus size={15} aria-hidden /> Tambah agent
          </Button>
        </div>

        <div className="mt-4 grid gap-4 xl:grid-cols-2">
          <div id="akun-muse"><MuseAccountsSection /></div>
          <GeminiCliSection />
        </div>

        {hasConnectedMuse === false && (
          <section aria-label="Panduan memulai dengan Muse" className="glass-card mt-4 rounded-lg p-5">
            <h2 className="flex items-center gap-2 font-title text-title-md text-on-surface">
              <ListChecks size={16} aria-hidden /> Mulai menggunakan agent
            </h2>
            <ol className="mt-3 space-y-3">
              <li className="flex flex-wrap items-start gap-3">
                <span className="glass-soft flex h-6 w-6 shrink-0 items-center justify-center rounded-full font-label text-label-md text-on-surface">1</span>
                <div className="min-w-0 flex-1">
                  <p className="font-label text-label-lg text-on-surface">Login Muse</p>
                  <p className="font-body text-body-sm text-on-surface-variant">Klik "Login Muse" di panel Akun Muse — browser terbuka ke muse.ai, login dengan akun Meta milikmu, lalu hubungkan sesinya menjadi otak agent.</p>
                  <Button size="sm" variant="secondary" className="mt-1.5" onClick={() => document.getElementById('akun-muse')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>
                    Ke panel Akun Muse
                  </Button>
                </div>
              </li>
              <li className="flex flex-wrap items-start gap-3">
                <span className="glass-soft flex h-6 w-6 shrink-0 items-center justify-center rounded-full font-label text-label-md text-on-surface">2</span>
                <div className="min-w-0 flex-1">
                  <p className="font-label text-label-lg text-on-surface">Buat agent yang siap digunakan</p>
                  <p className="font-body text-body-sm text-on-surface-variant">Tambah agent dengan otak Sesi Muse yang baru terhubung, API model dengan kunci API milikmu, atau akun Gemini CLI yang sudah terhubung.</p>
                  <Button size="sm" variant="secondary" className="mt-1.5" onClick={() => setAdding(true)}>
                    <Plus size={13} aria-hidden /> Tambah agent
                  </Button>
                </div>
              </li>
              <li className="flex flex-wrap items-start gap-3">
                <span className="glass-soft flex h-6 w-6 shrink-0 items-center justify-center rounded-full font-label text-label-md text-on-surface">3</span>
                <div className="min-w-0 flex-1">
                  <p className="font-label text-label-lg text-on-surface">Mulai percakapan</p>
                  <p className="font-body text-body-sm text-on-surface-variant">
                    Buka Ruang pribadi dari kartu agent, atau tambahkan agent ke ruang bersama dan sebut dengan @handle.
                  </p>
                </div>
              </li>
            </ol>
          </section>
        )}

        {adding && <div id="tambah-agent" className="mt-4"><AddAgentForm onDone={() => setAdding(false)} /></div>}

        {agents.length === 0 ? (
          <EmptyState title="Belum ada agent" body="Tambahkan agent pertama: API model, CLI lokal, Sesi Muse, atau Gemini CLI." action={<Button variant="primary" onClick={() => setAdding(true)}>Tambah agent pertama</Button>} />
        ) : (
          <div className="card-grid mt-4">
            {agents.map((a) => (
              <article key={a.id} className="glass-card rounded-lg p-4" aria-label={`Kartu agent ${a.displayName}`}>
                <div className="flex items-start gap-3">
                  <Avatar agent={a} size={44} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-title text-title-md text-on-surface">{a.displayName}</p>
                    <p className="font-mono text-mono-sm" style={{ color: agentColor(a) }}>{a.handle}</p>
                    <p className="truncate font-body text-body-sm text-on-surface-variant">{a.kind === 'api' ? 'API' : a.kind === 'cli' ? 'CLI lokal' : a.kind === 'muse-session' ? 'Sesi Muse' : a.kind} · {a.model ?? '—'}</p>
                  </div>
                  <StatusDot status={a.status} pulse={a.aiState === 'streaming' || a.aiState === 'tool-calling'} />
                </div>

                <div className="mt-3">
                  <p className="font-label text-label-sm text-on-surface-variant">Keahlian Aktif</p>
                  <p className="mt-1.5 flex flex-wrap gap-1.5">
                    {a.card.skills.length ? a.card.skills.map((sk) => (
                      <span key={sk} className="glass-soft rounded-md px-2 py-1 font-label text-label-sm text-on-surface">{sk}</span>
                    )) : <span className="font-body text-body-sm text-on-surface-variant">Belum diisi</span>}
                  </p>
                  <p className="mt-2 font-body text-body-sm text-on-surface-variant">Kapabilitas: {a.card.capabilities.join(', ') || '—'}</p>
                </div>

                <dl className="mt-3 space-y-2 glass-card rounded-lg p-3">
                  <div className="flex items-center justify-between gap-2">
                    <dt className="font-label text-label-sm text-on-surface-variant">Token hari ini</dt>
                    <dd className="font-mono text-mono-sm text-on-surface tnum">{fmtNumber(a.tokensToday)}</dd>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <dt className="font-label text-label-sm text-on-surface-variant">{a.kind === 'muse-session' ? 'Sesi' : 'Kunci API'}</dt>
                    <dd className="flex items-center gap-1 font-label text-label-sm text-on-surface">
                      <KeyRound size={13} aria-hidden /> {a.kind === 'muse-session' ? 'Profil browser engine' : a.secretStored === true ? 'Tersimpan di vault' : a.secretStored === false ? 'Belum ada' : 'Di vault engine'}
                    </dd>
                  </div>
                </dl>

                <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-outline-variant pt-3">
                  <Button size="sm" variant="primary" disabled={openingRoom === a.id} onClick={() => void openPrivateRoom(a)}>
                    <MessageCircle size={13} aria-hidden /> {openingRoom === a.id ? 'Membuka…' : 'Ruang pribadi'}
                  </Button>
                  <Button size="sm" variant="secondary" disabled={testing === a.id} onClick={() => void test(a.id)}>
                    <PlugZap size={13} aria-hidden /> {testing === a.id ? 'Menguji…' : 'Uji Koneksi'}
                  </Button>
                  {results[a.id] && <span className="font-body text-body-sm text-on-surface-variant" role="status">{results[a.id]}</span>}
                </div>
              </article>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
