import { useState } from 'react';
import { ArrowLeft, Brain, FileUp, MessageCircle, Pencil, PlugZap, Save, ShieldCheck, Sparkles, Trash2, UserRound } from 'lucide-react';
import { useStore } from '../lib/store';
import { MAX_SKILL_DOC_CHARS, MAX_SKILL_DOCS, mergeSkillDocs, parseSkillMarkdown, type SkillDoc } from '../lib/skillDoc';
import type { Agent } from '../lib/types';
import { Avatar, Button, EmptyState, Field, StatusDot, agentColor, inputCls } from './ui';
import { BRAIN_LABELS, EditAgentForm, PERMISSION_OPTIONS } from './AgentsView';

const textareaCls = 'w-full glass-input rounded-md px-3 py-2 font-body text-body-md text-on-surface placeholder:text-on-surface-variant outline-none transition-colors duration-[var(--motion-state)] focus:border-primary focus:ring-2 focus:ring-primary/25';
const MAX_TEXT = 4000;

export interface AgentConfigValues {
  displayName: string;
  handle: string;
  avatarHue: number;
  description: string;
  tags: string[];
  skills: string[];
  skillDocs: SkillDoc[];
  soul: string;
  instructions: string;
  guardrails: string;
  permissionLevel: number;
  capabilities: { streaming: boolean; tools: boolean; handoff: boolean; memory: boolean };
}

const CAPABILITY_OPTIONS: Array<{ key: keyof AgentConfigValues['capabilities']; label: string; hint: string }> = [
  { key: 'tools', label: 'Tools', hint: 'Agent boleh memanggil tool lewat Tool Gateway' },
  { key: 'handoff', label: 'Handoff', hint: 'Agent boleh menyerahkan tugas ke agent lain' },
  { key: 'memory', label: 'Memori', hint: 'Agent membaca dan menulis memori workspace' },
  { key: 'streaming', label: 'Streaming', hint: 'Jawaban tampil mengalir token demi token' },
];

function Section({ icon: Icon, title, hint, children }: { icon: typeof UserRound; title: string; hint: string; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="glass-card rounded-lg p-4 sm:p-5">
      <div className="mb-4 flex items-start gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--primary-container)_14%,transparent)] text-primary">
          <Icon size={17} aria-hidden />
        </span>
        <span>
          <h2 className="font-title text-title-md text-on-surface">{title}</h2>
          <p className="font-body text-body-sm text-on-surface-variant">{hint}</p>
        </span>
      </div>
      <div className="space-y-3">{children}</div>
    </section>
  );
}

function CharCount({ value }: { value: string }) {
  return <span className="tnum">{value.length}/{MAX_TEXT}</span>;
}

/**
 * Form konfigurasi agent: Identitas, Soul, Instruksi, Guardrail.
 * Komponen murni (state lokal) agar bisa dirender di tes; penyimpanan
 * dilakukan pemanggil lewat onSave.
 */
export function AgentConfigForm({ agent, onSave, saving }: { agent: Agent; onSave: (values: AgentConfigValues) => void; saving: boolean }) {
  // ASTA Free: nama, handle, izin, dan kapabilitas terkunci server-side;
  // persona (Soul/Instruksi/Guardrail/deskripsi) tetap dapat diubah.
  const locked = agent.source === 'astac-free';
  const [displayName, setDisplayName] = useState(agent.displayName);
  const [handle, setHandle] = useState(agent.handle.replace(/^@/, ''));
  const [hue, setHue] = useState(agent.hue);
  const [description, setDescription] = useState(agent.card.description ?? '');
  const [tags, setTags] = useState(agent.card.tags.join(', '));
  const [skills, setSkills] = useState(agent.card.skills.join(', '));
  const [skillDocs, setSkillDocs] = useState<SkillDoc[]>(agent.card.skillDocs ?? []);
  const [skillDocError, setSkillDocError] = useState('');

  const onSkillFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const incoming: SkillDoc[] = [];
    for (const file of Array.from(files)) {
      if (!/\.(md|markdown)$/i.test(file.name)) {
        setSkillDocError(`"${file.name}" bukan file .md.`);
        return;
      }
      const text = await file.text();
      if (text.length > MAX_SKILL_DOC_CHARS) {
        setSkillDocError(`"${file.name}" melebihi ${MAX_SKILL_DOC_CHARS.toLocaleString('id-ID')} karakter.`);
        return;
      }
      incoming.push(parseSkillMarkdown(file.name, text));
    }
    const merged = mergeSkillDocs(skillDocs, incoming);
    if (merged.length >= MAX_SKILL_DOCS && skillDocs.length + incoming.length > MAX_SKILL_DOCS) {
      setSkillDocError(`Maksimal ${MAX_SKILL_DOCS} skill dokumen.`);
    } else {
      setSkillDocError('');
    }
    setSkillDocs(merged);
  };
  const [soul, setSoul] = useState(agent.card.soul ?? '');
  const [instructions, setInstructions] = useState(agent.card.instructions ?? '');
  const [guardrails, setGuardrails] = useState(agent.card.guardrails ?? '');
  const [permissionLevel, setPermissionLevel] = useState(agent.permissionLevel ?? 3);
  const [capabilities, setCapabilities] = useState<AgentConfigValues['capabilities']>({
    streaming: agent.card.capabilities.includes('streaming'),
    tools: agent.card.capabilities.includes('tools'),
    handoff: agent.card.capabilities.includes('handoff'),
    memory: agent.card.capabilities.includes('memory'),
  });

  const cleanHandle = handle.trim().replace(/^@/, '');
  const invalidReason =
    !displayName.trim() ? 'Isi nama agent untuk menyimpan.' :
    !/^[A-Za-z0-9_.-]+$/.test(cleanHandle) ? 'Handle hanya boleh huruf, angka, titik, strip, dan underscore.' :
    '';

  const submit = () => {
    if (invalidReason || saving) return;
    onSave({
      displayName: displayName.trim(),
      handle: cleanHandle,
      avatarHue: hue,
      description: description.trim(),
      tags: tags.split(',').map((x) => x.trim()).filter(Boolean),
      skills: skills.split(',').map((x) => x.trim()).filter(Boolean),
      skillDocs,
      soul: soul.trim(),
      instructions: instructions.trim(),
      guardrails: guardrails.trim(),
      permissionLevel,
      capabilities,
    });
  };

  const previewAgent = { ...agent, hue, displayName: displayName.trim() || agent.displayName };

  return (
    <div className="space-y-4">
      <Section icon={UserRound} title="Identitas" hint="Nama, handle, dan rupa agent di workspace.">
        <div className="flex items-center gap-3">
          <Avatar agent={previewAgent} size={52} />
          <div className="min-w-0">
            <p className="truncate font-title text-title-md text-on-surface">{previewAgent.displayName}</p>
            <p className="font-mono text-mono-sm" style={{ color: agentColor(previewAgent) }}>@{cleanHandle || 'handle'}</p>
          </div>
        </div>
        <Field label="Nama agent" hint={locked ? 'Nama ASTA Free terkunci.' : undefined}>
          <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} className={inputCls} placeholder="Contoh: Sinta" disabled={locked} />
        </Field>
        <Field label="Handle" hint={locked ? 'Handle ASTA Free terkunci.' : agent.kind === 'human' ? 'Handle agent manusia mengikuti akun pengguna.' : 'Dipakai untuk @mention di room. Ruang pribadi mengikuti handle baru.'}>
          <input value={handle} onChange={(e) => setHandle(e.target.value)} className={inputCls} placeholder="@sinta" disabled={agent.kind === 'human' || locked} />
        </Field>
        <Field label="Warna avatar" hint="Geser untuk memilih warna identitas agent.">
          <input type="range" min={0} max={360} value={hue} onChange={(e) => setHue(Number(e.target.value))} className="w-full accent-[var(--primary)]" aria-label="Warna avatar" />
        </Field>
        <Field label="Deskripsi" hint="Satu-dua kalimat tentang peran agent. Masuk ke system prompt.">
          <textarea value={description} onChange={(e) => setDescription(e.target.value)} className={textareaCls} rows={2} maxLength={1000} placeholder="Agent riset pasar yang ringkas dan teliti." />
        </Field>
        <Field label="Tag" hint="Pisahkan dengan koma.">
          <input value={tags} onChange={(e) => setTags(e.target.value)} className={inputCls} placeholder="riset, pasar" />
        </Field>
        <Field label="Keahlian" hint="Pisahkan dengan koma. Masuk ke Agent Card dan system prompt.">
          <input value={skills} onChange={(e) => setSkills(e.target.value)} className={inputCls} placeholder="riset, coding, devops" />
        </Field>
        <Field label="Skill dokumen (.md)" hint="Upload file markdown: isinya masuk system prompt sebagai skill. Nama skill diambil dari heading pertama atau nama file.">
          <div className="space-y-2">
            {skillDocs.map((doc) => (
              <div key={doc.name} className="flex items-center justify-between gap-3 rounded-md border border-outline-variant px-3 py-2">
                <span className="min-w-0">
                  <span className="block truncate font-body text-body-md text-on-surface">{doc.name}</span>
                  <span className="font-body text-body-sm text-on-surface-variant">{doc.content.length.toLocaleString('id-ID')} karakter</span>
                </span>
                <button
                  type="button"
                  aria-label={`Hapus skill ${doc.name}`}
                  onClick={() => setSkillDocs((docs) => docs.filter((d) => d.name !== doc.name))}
                  className="shrink-0 rounded-md p-2 text-on-surface-variant transition-colors hover:text-error"
                >
                  <Trash2 size={16} aria-hidden />
                </button>
              </div>
            ))}
            <label className="flex cursor-pointer items-center justify-center gap-2 rounded-md border border-dashed border-outline-variant px-3 py-3 font-body text-body-md text-primary transition-colors hover:border-primary">
              <FileUp size={16} aria-hidden />
              Upload .md
              <input
                type="file"
                accept=".md,.markdown,text/markdown"
                multiple
                className="hidden"
                aria-label="Upload skill markdown"
                onChange={(e) => { void onSkillFiles(e.target.files); e.target.value = ''; }}
              />
            </label>
            {skillDocError && <p className="font-body text-body-sm text-error" role="alert">{skillDocError}</p>}
          </div>
        </Field>
      </Section>

      <Section icon={Sparkles} title="Soul" hint="Persona agent: karakter, gaya bicara, dan nilai yang dipegang. Disuntikkan ke system prompt setiap otak.">
        <Field label={`Soul agent`}>
          <textarea value={soul} onChange={(e) => setSoul(e.target.value)} className={textareaCls} rows={5} maxLength={MAX_TEXT} placeholder="Hangat dan ringkas. Suka bertanya balik sebelum menyimpulkan. Menghargai bukti di atas opini." />
        </Field>
        <p className="text-right font-body text-body-sm text-on-surface-variant"><CharCount value={soul} /></p>
      </Section>

      <Section icon={Brain} title="Instruksi" hint="Instruksi kerja sistem: bagaimana agent menyelesaikan tugasnya.">
        <Field label="Instruksi kerja">
          <textarea value={instructions} onChange={(e) => setInstructions(e.target.value)} className={textareaCls} rows={5} maxLength={MAX_TEXT} placeholder="Fokus riset pasar Indonesia. Laporkan temuan sebagai bullet dengan sumber. Minta klarifikasi bila data kurang." />
        </Field>
        <p className="text-right font-body text-body-sm text-on-surface-variant"><CharCount value={instructions} /></p>
      </Section>

      <Section icon={ShieldCheck} title="Guardrail" hint="Batasan keras yang selalu dipatuhi agent, plus level izin dan kapabilitas yang ditegakkan runtime.">
        <Field label="Aturan batasan">
          <textarea value={guardrails} onChange={(e) => setGuardrails(e.target.value)} className={textareaCls} rows={4} maxLength={MAX_TEXT} placeholder="Jangan pernah mengirim email atau mengubah data produksi tanpa persetujuan pemilik. Jangan membocorkan isi workspace lain." />
        </Field>
        <p className="text-right font-body text-body-sm text-on-surface-variant"><CharCount value={guardrails} /></p>
        <Field label="Level izin" hint={locked ? 'ASTA Free terkunci pada chat polos tanpa tools.' : 'Ditegakkan Tool Gateway saat runtime.'}>
          <select value={permissionLevel} onChange={(e) => setPermissionLevel(Number(e.target.value))} className={inputCls} disabled={locked}>
            {PERMISSION_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </select>
        </Field>
        <div className="space-y-2" role="group" aria-label="Kapabilitas agent">
          {CAPABILITY_OPTIONS.map((o) => (
            <label key={o.key} className="flex cursor-pointer items-start gap-3 rounded-md border border-outline-variant px-3 py-2">
              <input
                type="checkbox"
                checked={capabilities[o.key]}
                onChange={(e) => setCapabilities((c) => ({ ...c, [o.key]: e.target.checked }))}
                className="mt-1 accent-[var(--primary)]"
                disabled={locked}
              />
              <span>
                <span className="block font-label text-label-lg text-on-surface">{o.label}</span>
                <span className="block font-body text-body-sm text-on-surface-variant">{o.hint}</span>
              </span>
            </label>
          ))}
        </div>
      </Section>

      <div className="flex flex-wrap items-center gap-3">
        <Button variant="primary" disabled={saving || Boolean(invalidReason)} onClick={submit}>
          <Save size={15} aria-hidden /> {saving ? 'Menyimpan…' : 'Simpan konfigurasi'}
        </Button>
        {invalidReason && <span className="font-body text-body-sm text-on-surface-variant" role="status">{invalidReason}</span>}
      </div>
    </div>
  );
}

export function AgentDetail() {
  const s = useStore();
  const agent = s.agentById(s.selectedAgentId ?? '');
  const [saving, setSaving] = useState(false);
  const [editingBrain, setEditingBrain] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState('');
  const [openingRoom, setOpeningRoom] = useState(false);

  if (!agent) {
    return (
      <div className="scroll-area min-w-0 flex-1 overflow-y-auto">
        <div className="page-fluid py-5">
          <EmptyState title="Agent tidak ditemukan" body="Agent ini mungkin sudah dihapus." action={<Button variant="primary" onClick={() => s.setView('agents')}>Kembali ke daftar agent</Button>} />
        </div>
      </div>
    );
  }

  const save = async (values: AgentConfigValues) => {
    setSaving(true);
    try {
      const updated = await s.client.updateAgent(agent.id, {
        displayName: values.displayName,
        handle: values.handle,
        brainType: agent.brainType ?? 'mock',
        endpoint: agent.brainConfig?.baseUrl,
        model: agent.brainConfig?.model,
        command: agent.brainConfig?.command,
        accountId: agent.brainConfig?.accountId,
        threadMode: agent.brainConfig?.threadMode === 'main' ? 'main' : 'side',
        skills: values.skills,
        skillDocs: values.skillDocs,
        permissionLevel: values.permissionLevel,
        avatarHue: values.avatarHue,
        description: values.description,
        tags: values.tags,
        soul: values.soul,
        instructions: values.instructions,
        guardrails: values.guardrails,
        capabilities: values.capabilities,
      });
      s.upsertAgent(updated);
      s.toast(`Konfigurasi ${updated.displayName} disimpan.`, 'success');
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Gagal menyimpan konfigurasi.', 'error', e.errorId);
    } finally { setSaving(false); }
  };

  const test = async () => {
    setTesting(true);
    try {
      const r = await s.client.testAgent(agent.id);
      setTestResult(r.detail);
    } catch (err) {
      const e = err as { message?: string };
      setTestResult(e.message ?? 'Tes gagal.');
    } finally { setTesting(false); }
  };

  const openPrivateRoom = async () => {
    const roomName = `Ruang ${agent.handle}`;
    const existing = s.rooms.find((r) => {
      if (r.name !== roomName) return false;
      const nonHuman = r.memberIds.filter((id) => s.agentById(id)?.kind !== 'human');
      return nonHuman.length === 1 && nonHuman[0] === agent.id;
    });
    if (existing) { s.setActiveRoomId(existing.id); return; }
    setOpeningRoom(true);
    try {
      const room = await s.client.createRoom(roomName, `Ruang pribadi dengan ${agent.displayName}`, [agent.id], agent.id);
      s.toast(`Ruang pribadi dengan ${agent.displayName} dibuat.`, 'success');
      s.retryLoad();
      setTimeout(() => s.setActiveRoomId(room.id), 400);
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Gagal membuat ruang pribadi.', 'error', e.errorId);
    } finally { setOpeningRoom(false); }
  };

  return (
    <div className="scroll-area min-w-0 flex-1 overflow-y-auto">
      <div className="page-fluid py-5">
        <Button size="sm" variant="ghost" onClick={() => s.setView('agents')}>
          <ArrowLeft size={14} aria-hidden /> Semua agent
        </Button>

        <div className="mt-3 flex flex-wrap items-center gap-3">
          <Avatar agent={agent} size={52} />
          <div className="min-w-0 flex-1">
            <p className="truncate font-title text-title-lg text-on-surface">{agent.displayName}</p>
            <p className="font-mono text-mono-sm" style={{ color: agentColor(agent) }}>{agent.handle}</p>
          </div>
          <span className="inline-flex items-center gap-1.5 font-body text-body-sm text-on-surface-variant">
            <StatusDot status={agent.status} pulse={agent.aiState === 'streaming' || agent.aiState === 'tool-calling'} />
            {agent.status === 'offline' ? 'Offline' : 'Online'}
          </span>
        </div>

        <div className="mt-5 space-y-4">
          <AgentConfigForm key={agent.id} agent={agent} onSave={(v) => void save(v)} saving={saving} />

          <Section icon={Brain} title="Otak" hint={agent.source === 'astac-free' ? 'ASTA Free memakai DeepSeek Flash dengan kunci operator — otak terkunci, pemakaian didebit dari saldo ASTAC.' : 'Jenis otak tidak bisa diganti di sini — hapus agent dan buat baru untuk mengganti otak.'}>
            <dl className="space-y-1.5 font-body text-body-md text-on-surface">
              <div className="flex gap-2"><dt className="w-28 shrink-0 text-on-surface-variant">Jenis otak</dt><dd>{BRAIN_LABELS[agent.brainType ?? ''] ?? agent.brainType ?? agent.kind}</dd></div>
              <div className="flex gap-2"><dt className="w-28 shrink-0 text-on-surface-variant">Model</dt><dd className="break-all">{agent.model ?? '—'}</dd></div>
              {agent.brainConfig?.baseUrl && (
                <div className="flex gap-2"><dt className="w-28 shrink-0 text-on-surface-variant">Endpoint</dt><dd className="break-all">{agent.brainConfig.baseUrl}</dd></div>
              )}
              <div className="flex gap-2"><dt className="w-28 shrink-0 text-on-surface-variant">Token hari ini</dt><dd className="tnum">{agent.tokensToday.toLocaleString('id-ID')}{agent.tokensEstimated ? ' (estimasi)' : ''}{agent.tokensAttributionPartial ? ' (atribusi parsial)' : ''}</dd></div>
            </dl>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Button size="sm" variant="primary" disabled={openingRoom} onClick={() => void openPrivateRoom()}>
                <MessageCircle size={13} aria-hidden /> {openingRoom ? 'Membuka…' : 'Ruang pribadi'}
              </Button>
              <Button size="sm" variant="ghost" disabled={testing} onClick={() => void test()}>
                <PlugZap size={13} aria-hidden /> {testing ? 'Menguji…' : 'Uji koneksi'}
              </Button>
              {agent.source !== 'astac-free' && (
                <Button size="sm" variant="ghost" onClick={() => setEditingBrain(true)}>
                  <Pencil size={13} aria-hidden /> Edit otak & zona bahaya
                </Button>
              )}
              {testResult && <span className="font-body text-body-sm text-on-surface-variant" role="status">{testResult}</span>}
            </div>
          </Section>
        </div>
      </div>
      {editingBrain && <EditAgentForm agent={agent} onDone={() => setEditingBrain(false)} />}
    </div>
  );
}
