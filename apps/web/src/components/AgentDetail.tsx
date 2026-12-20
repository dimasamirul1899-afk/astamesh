import { useMemo, useState } from 'react';
import { ArrowLeft, Brain, CalendarClock, FileText, FileUp, MessageCircle, Pencil, PlugZap, Save, ShieldCheck, Sparkles, Trash2, UserRound, X } from 'lucide-react';
import { useStore } from '../lib/store';
import { MAX_SKILL_DOC_CHARS, MAX_SKILL_DOCS, mergeSkillDocs, parseSkillMarkdown, type SkillDoc } from '../lib/skillDoc';
import type { Agent } from '../lib/types';
import { Avatar, Button, Chip, EmptyState, Field, StatusDot, agentColor, inputCls } from './ui';
import { BRAIN_LABELS, EditAgentForm, PERMISSION_OPTIONS } from './AgentsView';
import { ScheduleSection } from './ScheduleSection';
import { schedulesText } from '../lib/schedules-i18n';

const textareaCls = 'w-full glass-input rounded-md px-3 py-2 font-body text-body-md text-on-surface placeholder:text-on-surface-variant outline-none transition-colors duration-[var(--motion-state)] focus:border-primary focus:ring-2 focus:ring-primary/25';
const MAX_TEXT = 4000;
const HUE_SWATCHES = [8, 28, 45, 70, 110, 150, 180, 205, 230, 262, 292, 330];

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
  capabilities: { streaming: boolean; tools: boolean; handoff: boolean; memory: boolean; media: boolean; web: boolean; files: boolean; code: boolean };
}

const CAPABILITY_OPTIONS: Array<{ key: keyof AgentConfigValues['capabilities']; label: string; hint: string }> = [
  { key: 'tools', label: 'Tools', hint: 'Agent boleh memanggil tool lewat Tool Gateway' },
  { key: 'handoff', label: 'Handoff', hint: 'Agent boleh menyerahkan tugas ke agent lain' },
  { key: 'memory', label: 'Memori', hint: 'Agent membaca dan menulis memori workspace' },
  { key: 'streaming', label: 'Streaming', hint: 'Jawaban tampil mengalir token demi token' },
  { key: 'media', label: 'Media', hint: 'Agent boleh generate gambar, suara, dan video (butuh provider di Pengaturan → Media)' },
  { key: 'web', label: 'Web', hint: 'Agent boleh mencari dan membaca halaman web publik (kuota 30 pencarian + 60 baca/hari)' },
  { key: 'files', label: 'File', hint: 'Agent boleh mendaftar dan membaca lampiran teks workspace ini (kuota 100/hari)' },
  { key: 'code', label: 'Kode', hint: 'Agent boleh menjalankan Python/JavaScript di sandbox Docker tanpa jaringan (kuota 20/hari, level izin ≥3)' },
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
      <div className="space-y-4">{children}</div>
    </section>
  );
}

function PromptField({ label, value, onChange, rows, placeholder }: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  rows: number;
  placeholder: string;
}) {
  return (
    <div>
      <Field label={label}>
        <textarea value={value} onChange={(e) => onChange(e.target.value)} className={textareaCls} rows={rows} maxLength={MAX_TEXT} placeholder={placeholder} />
      </Field>
      <div className="mt-1 flex items-center justify-between font-body text-body-sm text-on-surface-variant">
        <span>Masuk ke system prompt</span>
        <span className="tnum">{value.length}/{MAX_TEXT}</span>
      </div>
    </div>
  );
}

/** Input daftar sebagai chip: Enter/koma menambah, × menghapus. */
function ChipInput({ label, hint, values, onChange, placeholder }: {
  label: string;
  hint: string;
  values: string[];
  onChange: (v: string[]) => void;
  placeholder: string;
}) {
  const [draft, setDraft] = useState('');
  const add = (raw: string) => {
    const items = raw.split(',').map((x) => x.trim()).filter(Boolean);
    if (items.length === 0) return;
    onChange([...values, ...items.filter((x) => !values.includes(x))]);
    setDraft('');
  };
  return (
    <Field label={label} hint={hint}>
      <div className="glass-input flex min-h-10 flex-wrap items-center gap-1.5 rounded-md px-2 py-1.5 focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/25">
        {values.map((v) => (
          <span key={v} className="inline-flex items-center gap-1 rounded-full bg-[color-mix(in_srgb,var(--primary-container)_16%,transparent)] px-2 py-0.5 font-body text-body-sm text-on-surface">
            {v}
            <button type="button" aria-label={`Hapus ${v}`} onClick={() => onChange(values.filter((x) => x !== v))} className="rounded-full p-0.5 text-on-surface-variant hover:text-error">
              <X size={12} aria-hidden />
            </button>
          </span>
        ))}
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add(draft); }
            if (e.key === 'Backspace' && !draft && values.length > 0) onChange(values.slice(0, -1));
          }}
          onBlur={() => add(draft)}
          className="min-w-0 flex-1 basis-24 bg-transparent px-1 font-body text-body-md text-on-surface outline-none placeholder:text-on-surface-variant"
          placeholder={values.length === 0 ? placeholder : 'Tambah…'}
          aria-label={label}
        />
      </div>
    </Field>
  );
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
  const initial = useMemo<AgentConfigValues>(() => ({
    displayName: agent.displayName,
    handle: agent.handle.replace(/^@/, ''),
    avatarHue: agent.hue,
    description: agent.card.description ?? '',
    tags: agent.card.tags,
    skills: agent.card.skills,
    skillDocs: agent.card.skillDocs ?? [],
    soul: agent.card.soul ?? '',
    instructions: agent.card.instructions ?? '',
    guardrails: agent.card.guardrails ?? '',
    permissionLevel: agent.permissionLevel ?? 3,
    capabilities: {
      streaming: agent.card.capabilities.includes('streaming'),
      tools: agent.card.capabilities.includes('tools'),
      handoff: agent.card.capabilities.includes('handoff'),
      memory: agent.card.capabilities.includes('memory'),
      media: agent.card.capabilities.includes('media'),
      web: agent.card.capabilities.includes('web'),
      files: agent.card.capabilities.includes('files'),
      code: agent.card.capabilities.includes('code'),
    },
  }), [agent]);
  const [displayName, setDisplayName] = useState(initial.displayName);
  const [handle, setHandle] = useState(initial.handle);
  const [hue, setHue] = useState(initial.avatarHue);
  const [description, setDescription] = useState(initial.description);
  const [tags, setTags] = useState<string[]>(initial.tags);
  const [skills, setSkills] = useState<string[]>(initial.skills);
  const [skillDocs, setSkillDocs] = useState<SkillDoc[]>(initial.skillDocs);
  const [skillDocError, setSkillDocError] = useState('');
  const [soul, setSoul] = useState(initial.soul);
  const [instructions, setInstructions] = useState(initial.instructions);
  const [guardrails, setGuardrails] = useState(initial.guardrails);
  const [permissionLevel, setPermissionLevel] = useState(initial.permissionLevel);
  const [capabilities, setCapabilities] = useState<AgentConfigValues['capabilities']>(initial.capabilities);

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

  const cleanHandle = handle.trim().replace(/^@/, '');
  const invalidReason =
    !displayName.trim() ? 'Isi nama agent untuk menyimpan.' :
    !/^[A-Za-z0-9_.-]+$/.test(cleanHandle) ? 'Handle hanya boleh huruf, angka, titik, strip, dan underscore.' :
    '';

  const current: AgentConfigValues = {
    displayName: displayName.trim(),
    handle: cleanHandle,
    avatarHue: hue,
    description: description.trim(),
    tags,
    skills,
    skillDocs,
    soul: soul.trim(),
    instructions: instructions.trim(),
    guardrails: guardrails.trim(),
    permissionLevel,
    capabilities,
  };
  const dirty = JSON.stringify(current) !== JSON.stringify(initial);

  const reset = () => {
    setDisplayName(initial.displayName);
    setHandle(initial.handle);
    setHue(initial.avatarHue);
    setDescription(initial.description);
    setTags(initial.tags);
    setSkills(initial.skills);
    setSkillDocs(initial.skillDocs);
    setSoul(initial.soul);
    setInstructions(initial.instructions);
    setGuardrails(initial.guardrails);
    setPermissionLevel(initial.permissionLevel);
    setCapabilities(initial.capabilities);
    setSkillDocError('');
  };

  const submit = () => {
    if (invalidReason || saving || !dirty) return;
    onSave(current);
  };

  const previewAgent = { ...agent, hue, displayName: displayName.trim() || agent.displayName };

  return (
    <div className="space-y-4">
      <Section icon={UserRound} title="Identitas" hint="Nama, handle, dan rupa agent di workspace.">
        <div className="flex items-center gap-3 rounded-md bg-[color-mix(in_srgb,var(--surface-container)_55%,transparent)] px-3 py-2.5">
          <Avatar agent={previewAgent} size={44} />
          <div className="min-w-0">
            <p className="truncate font-title text-title-md text-on-surface">{previewAgent.displayName}</p>
            <p className="font-mono text-mono-sm" style={{ color: agentColor(previewAgent) }}>@{cleanHandle || 'handle'}</p>
          </div>
          <span className="ml-auto shrink-0 font-body text-body-sm text-on-surface-variant">Pratinjau</span>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Nama agent" hint={locked ? 'Nama ASTA Free terkunci.' : undefined}>
            <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} className={inputCls} placeholder="Contoh: Sinta" disabled={locked} />
          </Field>
          <Field label="Handle" hint={locked ? 'Handle ASTA Free terkunci.' : agent.kind === 'human' ? 'Handle agent manusia mengikuti akun pengguna.' : 'Dipakai untuk @mention di room. Ruang pribadi mengikuti handle baru.'}>
            <input value={handle} onChange={(e) => setHandle(e.target.value)} className={inputCls} placeholder="@sinta" disabled={agent.kind === 'human' || locked} />
          </Field>
        </div>
        <Field label="Warna avatar" hint="Pilih dari palet atau geser untuk warna persis.">
          <div className="flex flex-wrap items-center gap-2">
            {HUE_SWATCHES.map((h) => (
              <button
                key={h}
                type="button"
                aria-label={`Warna avatar ${h} derajat`}
                aria-pressed={hue === h}
                onClick={() => setHue(h)}
                className={`h-8 w-8 rounded-full transition-transform hover:scale-110 max-md:h-10 max-md:w-10 ${hue === h ? 'ring-2 ring-primary ring-offset-2 ring-offset-[var(--surface)]' : ''}`}
                style={{ background: `hsl(${h} 65% 45%)` }}
              />
            ))}
            <span className="ml-1 inline-flex items-center gap-2">
              <input type="range" min={0} max={360} value={hue} onChange={(e) => setHue(Number(e.target.value))} className="w-28 accent-[var(--primary)]" aria-label="Warna avatar" />
              <span className="tnum font-body text-body-sm text-on-surface-variant">{hue}°</span>
            </span>
          </div>
        </Field>
        <Field label="Deskripsi" hint="Satu-dua kalimat tentang peran agent. Masuk ke system prompt.">
          <textarea value={description} onChange={(e) => setDescription(e.target.value)} className={textareaCls} rows={2} maxLength={1000} placeholder="Agent riset pasar yang ringkas dan teliti." />
        </Field>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <ChipInput label="Tag" hint="Tekan Enter untuk menambah tag." values={tags} onChange={setTags} placeholder="riset, pasar" />
          <ChipInput label="Keahlian" hint="Masuk ke Agent Card dan system prompt." values={skills} onChange={setSkills} placeholder="riset, coding, devops" />
        </div>
        <Field label="Skill dokumen (.md)" hint="Upload file markdown: isinya masuk system prompt sebagai skill. Nama skill diambil dari heading pertama atau nama file.">
          <div className="space-y-2">
            {skillDocs.map((doc) => (
              <div key={doc.name} className="flex items-center gap-3 rounded-md border border-outline-variant px-3 py-2">
                <FileText size={18} className="shrink-0 text-primary" aria-hidden />
                <span className="min-w-0 flex-1">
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
        <PromptField label="Soul agent" value={soul} onChange={setSoul} rows={5} placeholder="Hangat dan ringkas. Suka bertanya balik sebelum menyimpulkan. Menghargai bukti di atas opini." />
      </Section>

      <Section icon={Brain} title="Instruksi" hint="Instruksi kerja sistem: bagaimana agent menyelesaikan tugasnya.">
        <PromptField label="Instruksi kerja" value={instructions} onChange={setInstructions} rows={5} placeholder="Fokus riset pasar Indonesia. Laporkan temuan sebagai bullet dengan sumber. Minta klarifikasi bila data kurang." />
      </Section>

      <Section icon={ShieldCheck} title="Guardrail" hint="Batasan keras yang selalu dipatuhi agent, plus level izin dan kapabilitas yang ditegakkan runtime.">
        <PromptField label="Aturan batasan" value={guardrails} onChange={setGuardrails} rows={4} placeholder="Jangan pernah mengirim email atau mengubah data produksi tanpa persetujuan pemilik. Jangan membocorkan isi workspace lain." />
        <Field label="Level izin" hint={locked ? 'ASTA Free terkunci pada level 3 dengan tools web, file, dan kode.' : 'Ditegakkan Tool Gateway saat runtime.'}>
          <select value={permissionLevel} onChange={(e) => setPermissionLevel(Number(e.target.value))} className={inputCls} disabled={locked}>
            {PERMISSION_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </select>
        </Field>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" role="group" aria-label="Kapabilitas agent">
          {CAPABILITY_OPTIONS.map((o) => {
            const on = capabilities[o.key];
            return (
              <label key={o.key} className={`flex cursor-pointer items-center gap-3 rounded-md border px-3 py-2.5 transition-colors ${on ? 'border-primary/50 bg-[color-mix(in_srgb,var(--primary-container)_10%,transparent)]' : 'border-outline-variant'} ${locked ? 'cursor-not-allowed opacity-60' : ''}`}>
                <input
                  type="checkbox"
                  checked={on}
                  onChange={(e) => setCapabilities((c) => ({ ...c, [o.key]: e.target.checked }))}
                  className="peer sr-only"
                  disabled={locked}
                />
                <span className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${on ? 'bg-primary' : 'bg-outline-variant'}`} aria-hidden>
                  <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${on ? 'left-[22px]' : 'left-0.5'}`} />
                </span>
                <span className="min-w-0">
                  <span className="block font-label text-label-lg text-on-surface">{o.label}</span>
                  <span className="block font-body text-body-sm text-on-surface-variant">{o.hint}</span>
                </span>
              </label>
            );
          })}
        </div>
      </Section>

      <div className="glass-card sticky bottom-3 z-10 flex flex-wrap items-center gap-3 rounded-lg px-4 py-3 shadow-[var(--shadow-card)]">
        <Button variant="primary" disabled={saving || Boolean(invalidReason) || !dirty} onClick={submit}>
          <Save size={15} aria-hidden /> {saving ? 'Menyimpan…' : 'Simpan konfigurasi'}
        </Button>
        {dirty && !saving && (
          <>
            <span className="inline-flex items-center gap-1.5 font-body text-body-sm text-warning" role="status">
              <span className="h-2 w-2 rounded-full bg-warning" aria-hidden /> Perubahan belum disimpan
            </span>
            <Button size="sm" variant="ghost" onClick={reset}>Batalkan</Button>
          </>
        )}
        {invalidReason && <span className="font-body text-body-sm text-on-surface-variant" role="status">{invalidReason}</span>}
        {!dirty && !invalidReason && <span className="font-body text-body-sm text-on-surface-variant">Semua perubahan tersimpan.</span>}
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

        <header className="glass-card mt-3 flex flex-wrap items-center gap-4 rounded-lg p-4 sm:p-5">
          <Avatar agent={agent} size={64} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="truncate font-title text-title-lg text-on-surface">{agent.displayName}</h1>
              <StatusDot status={agent.status} pulse={agent.aiState === 'streaming' || agent.aiState === 'tool-calling'} />
            </div>
            <p className="font-mono text-mono-sm" style={{ color: agentColor(agent) }}>{agent.handle}</p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              <Chip tone="neutral">{BRAIN_LABELS[agent.brainType ?? ''] ?? agent.brainType ?? agent.kind}{agent.model ? ` · ${agent.model}` : ''}</Chip>
              {agent.card.tags.slice(0, 4).map((t) => <Chip key={t} tone="neutral">{t}</Chip>)}
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap gap-2">
            <Button variant="primary" disabled={openingRoom} onClick={() => void openPrivateRoom()}>
              <MessageCircle size={15} aria-hidden /> {openingRoom ? 'Membuka…' : 'Ruang pribadi'}
            </Button>
            <Button variant="ghost" disabled={testing} onClick={() => void test()}>
              <PlugZap size={15} aria-hidden /> {testing ? 'Menguji…' : 'Uji koneksi'}
            </Button>
          </div>
          {testResult && <p className="w-full font-body text-body-sm text-on-surface-variant" role="status">{testResult}</p>}
        </header>

        <div className="mt-4 grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="space-y-4">
            <AgentConfigForm key={agent.id} agent={agent} onSave={(v) => void save(v)} saving={saving} />
            <Section icon={CalendarClock} title={schedulesText.id.title} hint={schedulesText.id.hint}>
              <ScheduleSection agent={agent} />
            </Section>
          </div>

          <aside className="space-y-4 lg:sticky lg:top-4">
            <Section icon={Brain} title="Otak" hint={agent.source === 'astac-free' ? 'ASTA Free memakai DeepSeek Flash dengan kunci operator — otak terkunci, pemakaian didebit dari saldo ASTAC.' : 'Jenis otak tidak bisa diganti di sini — hapus agent dan buat baru untuk mengganti otak.'}>
              <dl className="space-y-2 font-body text-body-md text-on-surface">
                <div className="flex items-baseline justify-between gap-3"><dt className="shrink-0 text-on-surface-variant">Jenis otak</dt><dd className="text-right">{BRAIN_LABELS[agent.brainType ?? ''] ?? agent.brainType ?? agent.kind}</dd></div>
                <div className="flex items-baseline justify-between gap-3"><dt className="shrink-0 text-on-surface-variant">Model</dt><dd className="break-all text-right">{agent.model ?? '—'}</dd></div>
                {agent.brainConfig?.baseUrl && (
                  <div className="flex items-baseline justify-between gap-3"><dt className="shrink-0 text-on-surface-variant">Endpoint</dt><dd className="break-all text-right">{agent.brainConfig.baseUrl}</dd></div>
                )}
                <div className="flex items-baseline justify-between gap-3"><dt className="shrink-0 text-on-surface-variant">Token hari ini</dt><dd className="tnum text-right">{agent.tokensToday.toLocaleString('id-ID')}{agent.tokensEstimated ? ' (estimasi)' : ''}{agent.tokensAttributionPartial ? ' (atribusi parsial)' : ''}</dd></div>
                <div className="flex items-baseline justify-between gap-3"><dt className="shrink-0 text-on-surface-variant">Level izin</dt><dd className="text-right">{PERMISSION_OPTIONS.find((o) => o.value === (agent.permissionLevel ?? 3))?.label ?? agent.permissionLevel ?? 3}</dd></div>
              </dl>
              {agent.source !== 'astac-free' && (
                <Button size="sm" variant="ghost" onClick={() => setEditingBrain(true)}>
                  <Pencil size={13} aria-hidden /> Edit otak & zona bahaya
                </Button>
              )}
            </Section>

            <Section icon={Sparkles} title="Ringkasan" hint="Isi Agent Card saat ini.">
              <dl className="space-y-2 font-body text-body-md text-on-surface">
                <div><dt className="text-on-surface-variant">Deskripsi</dt><dd>{agent.card.description || '—'}</dd></div>
                <div><dt className="text-on-surface-variant">Keahlian</dt><dd>{agent.card.skills.join(', ') || '—'}</dd></div>
                <div><dt className="text-on-surface-variant">Skill dokumen</dt><dd className="tnum">{(agent.card.skillDocs ?? []).length} dokumen</dd></div>
                <div><dt className="text-on-surface-variant">Kapabilitas aktif</dt><dd>{agent.card.capabilities.join(', ') || '—'}</dd></div>
              </dl>
            </Section>
          </aside>
        </div>
      </div>
      {editingBrain && <EditAgentForm agent={agent} onDone={() => setEditingBrain(false)} />}
    </div>
  );
}
