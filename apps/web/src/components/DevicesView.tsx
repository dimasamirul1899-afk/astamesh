import { ScreenSharePanel } from './ScreenSharePanel';
import { useEffect, useRef, useState } from 'react';
import {
  Ban, Check, Copy, Laptop, MonitorSmartphone, Play, RefreshCw, ShieldAlert, Smartphone, Square, Trash2,
} from 'lucide-react';
import { useStore } from '../lib/store';
import type { Device, DeviceExec } from '../lib/types';
import { Button, Chip, EmptyState, cx, inputCls } from './ui';

const PLATFORM_LABEL: Record<Device['platform'], string> = {
  windows: 'Windows',
  linux: 'Linux',
  macos: 'macOS',
  android: 'Android',
  other: 'Lainnya',
};

function lastSeenText(device: Device): string {
  if (device.online) return 'Online sekarang';
  if (!device.lastSeenAt) return 'Belum pernah terhubung';
  const diff = Date.now() - Date.parse(device.lastSeenAt);
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return 'Terakhir terlihat baru saja';
  if (minutes < 60) return `Terakhir terlihat ${minutes} menit lalu`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Terakhir terlihat ${hours} jam lalu`;
  return `Terakhir terlihat ${new Date(device.lastSeenAt).toLocaleString('id-ID')}`;
}

function execStatusChip(exec: DeviceExec) {
  switch (exec.status) {
    case 'pending_approval':
      return <Chip tone="warning">Menunggu persetujuan</Chip>;
    case 'running':
      return <Chip tone="primary">Berjalan</Chip>;
    case 'done':
      return <Chip tone={exec.exitCode === 0 ? 'success' : 'warning'}>Selesai · kode {exec.exitCode ?? '—'}</Chip>;
    case 'rejected':
      return <Chip tone="error">Ditolak</Chip>;
    case 'cancelled':
      return <Chip tone="neutral">Dibatalkan</Chip>;
    case 'timeout':
      return <Chip tone="error">Melewati batas waktu</Chip>;
    default:
      return <Chip tone="error">Gagal</Chip>;
  }
}

function PairingPanel({ onDone }: { onDone: () => void }) {
  const s = useStore();
  const [pairing, setPairing] = useState<{ code: string; expiresAt: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [agentPath, setAgentPath] = useState('');
  const [shell, setShell] = useState<'powershell' | 'sh'>(() => /Win/i.test(navigator.platform) ? 'powershell' : 'sh');
  const [now, setNow] = useState(Date.now());

  const create = async () => {
    setBusy(true);
    setCopied(false);
    try {
      setPairing(await s.client.createDevicePairing());
    } catch (err) {
      s.toast((err as Error).message ?? 'Gagal membuat kode pairing.', 'error');
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => { void create(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const engineUrl = s.connection.baseUrl || window.location.origin;
  const expired = pairing !== null && now >= Date.parse(pairing.expiresAt);
  const path = agentPath.trim();
  const validPath = /^(?:[a-z]:[\\/]|\/)/i.test(path) && /agent\.mjs$/i.test(path) && !/[\r\n]/.test(path);
  const quote = (value: string) => shell === 'powershell'
    ? "'" + value.replace(/'/g, "''") + "'"
    : "'" + value.replace(/'/g, "'\\''") + "'";
  const command = pairing && validPath && !expired
    ? `node ${quote(path)} --engine ${quote(engineUrl)} --pair ${quote(pairing.code)}`
    : '';

  const copyCommand = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      s.toast('Gagal menyalin. Salin perintahnya secara manual.', 'error');
    }
  };

  return (
    <section className="glass-panel rounded-lg p-4" aria-label="Hubungkan perangkat">
      <h2 className="font-display text-title-md text-on-surface">Hubungkan perangkat</h2>
      <p className="mt-1 font-body text-body-sm text-on-surface-variant">
        Di PC/perangkat yang ingin di-remote, jalankan AstaMesh Device Agent dengan kode pairing ini.
        Kode berlaku 10 menit dan hanya bisa dipakai sekali.
      </p>
      {pairing ? (
        <div className="mt-3 flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <span className="rounded-md bg-surface-container px-3 py-2 font-mono text-title-lg tracking-[0.2em] text-on-surface">
              {pairing.code}
            </span>
            <span className="font-body text-body-sm text-on-surface-variant">
              {expired ? 'Kode kedaluwarsa — buat kode baru.' : `Berlaku sampai ${new Date(pairing.expiresAt).toLocaleTimeString('id-ID')}`}
            </span>
            <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void create()}>
              <RefreshCw size={14} aria-hidden /> Kode baru
            </Button>
          </div>
          <div className="flex flex-col gap-2">
            <span className="font-body text-body-sm text-on-surface-variant">
              Siapkan source AstaMesh di perangkat tujuan dan jalankan npm install dari folder proyek.
              Masukkan lokasi lengkap file apps/device-agent/agent.mjs di perangkat tersebut.
              Installer aplikasi desktop tidak otomatis memasang device agent.
            </span>
            <label className="font-body text-body-sm">Terminal perangkat tujuan
              <select className={inputCls} value={shell} onChange={e => setShell(e.target.value as 'powershell' | 'sh')}>
                <option value="powershell">Windows PowerShell</option><option value="sh">Linux / macOS shell</option>
              </select>
            </label>
            <label className="font-body text-body-sm">Lokasi lengkap agent.mjs
              <input className={inputCls} value={agentPath} onChange={e => { setAgentPath(e.target.value); setCopied(false); }} placeholder={shell === 'powershell' ? 'C:\\lokasi\\astamesh\\apps\\device-agent\\agent.mjs' : '/lokasi/astamesh/apps/device-agent/agent.mjs'} />
            </label>
            <p className="font-body text-body-sm text-on-surface-variant">Dengan lokasi lengkap, perintah bisa dijalankan dari folder mana pun. Perangkat harus tetap menyala dan agent tetap berjalan.</p>
            <div className="flex items-center gap-2">
              <code className="min-w-0 flex-1 overflow-x-auto rounded-md bg-surface-container px-3 py-2 font-mono text-mono-sm text-on-surface">
                {command || (expired ? 'Buat kode baru untuk melanjutkan.' : 'Isi lokasi lengkap agent.mjs terlebih dahulu.')}
              </code>
              <Button type="button" variant="secondary" size="sm" disabled={!command || busy} onClick={() => void copyCommand()}>
                {copied ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
                {copied ? 'Tersalin' : 'Salin'}
              </Button>
            </div>
          </div>
          <div className="flex gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => { void s.refreshDevices(); onDone(); }}>
              Selesai
            </Button>
          </div>
        </div>
      ) : (
        <div className="mt-3 font-body text-body-sm text-on-surface-variant">
          {busy ? 'Membuat kode pairing…' : <Button onClick={() => void create()}>Coba buat kode lagi</Button>}
        </div>
      )}
    </section>
  );
}

function ExecCard({ exec, device }: { exec: DeviceExec; device: Device }) {
  const s = useStore();
  const [busy, setBusy] = useState(false);
  const outRef = useRef<HTMLPreElement>(null);

  useEffect(() => {
    const el = outRef.current;
    if (el && exec.status === 'running') el.scrollTop = el.scrollHeight;
  }, [exec.output, exec.status]);

  const act = async (fn: () => Promise<DeviceExec>) => {
    setBusy(true);
    try {
      s.upsertDeviceExec(await fn());
    } catch (err) {
      s.toast((err as Error).message ?? 'Aksi gagal.', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <article className="glass-flat rounded-md p-3">
      <div className="flex flex-wrap items-center gap-2">
        <code className="min-w-0 flex-1 truncate font-mono text-mono-sm text-on-surface" title={exec.command}>
          $ {exec.command}
        </code>
        {execStatusChip(exec)}
        {exec.status === 'running' && (
          <Button type="button" variant="ghost" size="sm" disabled={busy}
            onClick={() => void act(() => s.client.cancelDeviceExec(device.id, exec.id))}>
            <Square size={13} aria-hidden /> Hentikan
          </Button>
        )}
      </div>
      <p className="mt-1 font-body text-body-sm text-on-surface-variant">
        {new Date(exec.startedAt).toLocaleString('id-ID')}
        {exec.cwd ? ` · folder ${exec.cwd}` : ''}
        {exec.truncated ? ' · output terpotong di 200 KB' : ''}
      </p>
      {exec.status === 'pending_approval' && (
        <div className="mt-2 flex flex-col gap-2 rounded-md border border-warning bg-warning-container p-3" role="alert">
          <span className="inline-flex items-center gap-2 font-body text-body-sm text-on-warning-container">
            <ShieldAlert size={15} aria-hidden />
            {exec.approvalReason ?? 'Perintah ini membutuhkan persetujuan Anda sebelum dijalankan.'}
          </span>
          <span className="flex gap-2">
            <Button type="button" size="sm" disabled={busy || !device.online}
              onClick={() => void act(() => s.client.approveDeviceExec(device.id, exec.id))}>
              <Check size={14} aria-hidden /> Setujui & jalankan
            </Button>
            <Button type="button" variant="danger" size="sm" disabled={busy}
              onClick={() => void act(() => s.client.rejectDeviceExec(device.id, exec.id))}>
              <Ban size={14} aria-hidden /> Tolak
            </Button>
          </span>
          {!device.online && (
            <span className="font-body text-body-sm text-on-warning-container">
              Perangkat sedang offline — persetujuan bisa diberikan setelah perangkat online.
            </span>
          )}
        </div>
      )}
      {exec.error && exec.status !== 'pending_approval' && (
        <p className="mt-2 font-body text-body-sm text-error">{exec.error}</p>
      )}
      {(exec.output || exec.status === 'running') && (
        <pre
          ref={outRef}
          className="mt-2 max-h-64 overflow-auto rounded-md bg-inverse-surface p-3 font-mono text-mono-sm whitespace-pre-wrap text-inverse-on-surface"
          aria-label={`Output perintah ${exec.command}`}
        >
          {exec.output || 'Menunggu output…'}
        </pre>
      )}
    </article>
  );
}

function DevicePanel({ device }: { device: Device }) {
  const s = useStore();
  const [command, setCommand] = useState('');
  const [cwd, setCwd] = useState('');
  const [busy, setBusy] = useState(false);
  const execs = s.deviceExecs.filter((e) => e.deviceId === device.id);

  useEffect(() => {
    void s.refreshDeviceExecs(device.id);
  }, [device.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async () => {
    const cmd = command.trim();
    if (!cmd) return;
    setBusy(true);
    try {
      const exec = await s.client.deviceExec(device.id, cmd, cwd.trim() || undefined);
      s.upsertDeviceExec(exec);
      setCommand('');
      if (exec.status === 'pending_approval') {
        s.toast('Perintah membutuhkan persetujuan Anda sebelum dijalankan.', 'info');
      }
    } catch (err) {
      s.toast((err as Error).message ?? 'Perintah gagal dikirim.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const toggleAutoApprove = async () => {
    try {
      await s.client.updateDevice(device.id, { autoApprove: !device.autoApprove });
      await s.refreshDevices();
    } catch (err) {
      s.toast((err as Error).message ?? 'Gagal mengubah pengaturan.', 'error');
    }
  };

  const revoke = async () => {
    if (!window.confirm(`Cabut perangkat "${device.name}"? Agent di perangkat itu langsung terputus dan harus pairing ulang untuk terhubung kembali.`)) return;
    try {
      await s.client.deleteDevice(device.id);
      await s.refreshDevices();
      s.toast(`Perangkat "${device.name}" dicabut.`, 'success');
    } catch (err) {
      s.toast((err as Error).message ?? 'Gagal mencabut perangkat.', 'error');
    }
  };

  const Icon = device.platform === 'android' ? Smartphone : Laptop;

  return (
    <section className="glass-panel flex flex-col gap-3 rounded-lg p-4" aria-label={`Perangkat ${device.name}`}>
      <header className="flex flex-wrap items-center gap-3">
        <span className="inline-flex h-10 w-10 items-center justify-center rounded-md bg-surface-container text-on-surface-variant">
          <Icon size={20} aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="truncate font-display text-title-md text-on-surface">{device.name}</h2>
          <p className="font-body text-body-sm text-on-surface-variant">
            {PLATFORM_LABEL[device.platform]} · {lastSeenText(device)}
          </p>
        </div>
        <span className={cx('inline-flex items-center gap-1.5 font-body text-body-sm', device.online ? 'text-success' : 'text-on-surface-variant')}>
          <span className={cx('h-2 w-2 rounded-full', device.online ? 'bg-success' : 'bg-outline')} aria-hidden />
          {device.online ? 'Online' : 'Offline'}
        </span>
        <Button type="button" variant="ghost" size="sm" onClick={() => void revoke()}>
          <Trash2 size={14} aria-hidden /> Cabut
        </Button>
      </header>

      <label className="flex cursor-pointer items-center gap-2 font-body text-body-sm text-on-surface-variant">
        <input
          type="checkbox"
          checked={device.autoApprove}
          onChange={() => void toggleAutoApprove()}
          className="h-4 w-4 accent-primary"
        />
        Jalankan perintah biasa tanpa persetujuan (perintah destruktif tetap selalu meminta persetujuan)
      </label>

      <form
        className="flex flex-col gap-2"
        onSubmit={(e) => { e.preventDefault(); void run(); }}
      >
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            className={cx(inputCls, 'font-mono')}
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            placeholder={device.online ? 'Perintah, mis. git status' : 'Perangkat offline — perintah destruktif tetap bisa diantrekan untuk persetujuan'}
            aria-label={`Perintah untuk ${device.name}`}
            autoComplete="off"
            spellCheck={false}
          />
          <input
            className={cx(inputCls, 'font-mono sm:max-w-56')}
            value={cwd}
            onChange={(e) => setCwd(e.target.value)}
            placeholder="Folder kerja (opsional)"
            aria-label="Folder kerja"
            autoComplete="off"
            spellCheck={false}
          />
          <Button type="submit" disabled={busy || !command.trim()}>
            <Play size={14} aria-hidden /> Jalankan
          </Button>
        </div>
      </form>

      <div className="flex flex-col gap-2">
        <h3 className="font-label text-label-lg text-on-surface">Riwayat perintah</h3>
        {execs.length === 0 ? (
          <p className="font-body text-body-sm text-on-surface-variant">Belum ada perintah yang dijalankan di perangkat ini.</p>
        ) : (
          execs.map((exec) => <ExecCard key={exec.id} exec={exec} device={device} />)
        )}
      </div>
    </section>
  );
}

export function DevicesView() {
  const s = useStore();
  const [pairingOpen, setPairingOpen] = useState(false);

  useEffect(() => {
    void s.refreshDevices();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <main className="min-w-0 flex-1 overflow-y-auto p-4" aria-label="Perangkat dan remote">
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
        <header className="flex flex-wrap items-center gap-3">
          <span className="inline-flex h-10 w-10 items-center justify-center rounded-md bg-primary-container text-on-primary-container">
            <MonitorSmartphone size={20} aria-hidden />
          </span>
          <div className="min-w-0 flex-1">
            <h1 className="font-display text-title-lg text-on-surface">Perangkat & Remote</h1>
            <p className="font-body text-body-sm text-on-surface-variant">
              Akun Anda tersinkron antar perangkat: hubungkan PC sekali, lalu remote PC itu dari HP atau web
              selama PC menyala. Streaming layar dimulai terpisah dengan izin host.
            </p>
          </div>
          <Button type="button" onClick={() => setPairingOpen((v) => !v)}>
            {pairingOpen ? 'Tutup' : 'Hubungkan perangkat'}
          </Button>
        </header>

        <ScreenSharePanel baseUrl={s.connection.baseUrl} token={s.connection.token} />

        {pairingOpen && <PairingPanel onDone={() => setPairingOpen(false)} />}

        {s.devices.length === 0 && !pairingOpen ? (
          <EmptyState
            title="Belum ada perangkat terhubung"
            body="Hubungkan PC Anda sekali dengan kode pairing, lalu Anda bisa menjalankan perintah di PC itu dari perangkat mana pun yang login ke akun ini."
            action={<Button type="button" onClick={() => setPairingOpen(true)}>Hubungkan perangkat</Button>}
          />
        ) : (
          s.devices.map((device) => <DevicePanel key={device.id} device={device} />)
        )}
      </div>
    </main>
  );
}
