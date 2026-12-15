import { useEffect, useMemo, useRef, useState } from 'react';
import { Clock, Maximize, MonitorUp, MousePointer2, RefreshCw, Square, Volume2, VolumeX } from 'lucide-react';
import { Button } from './ui';
import { QUALITY_PRESETS, formatCountdown, summarizeStats, type StreamStats } from '../lib/screenShare';
import { MoveCoalescer, normalizePointer, type RemoteInputEvent } from '../lib/remoteInput';
import { isTauriApp, tauriInvoke } from '../lib/native-login';

type Signal =
  | { type: 'offer' | 'answer'; sdp: string }
  | { type: 'ice'; candidate: RTCIceCandidateInit };
type Grant = { id: string; capability: string };
type Poll = {
  state: 'waiting' | 'requested' | 'approved';
  expiresAt: number;
  signals: { seq: number; signal: Signal }[];
};
type PeerSession = Grant & {
  role: 'host' | 'viewer';
  cursor: number;
  peer?: RTCPeerConnection;
  capture?: MediaStream;
  pendingIce: RTCIceCandidateInit[];
  timer?: number;
  expiry?: number;
  disconnectTimer?: number;
  failures: number;
  expiresAt?: number;
  restarts: number;
  statsSample: { bytes: number; at: number } | null;
  inputChannel?: RTCDataChannel;
};

const messages: Record<string, string> = {
  share_not_found: 'Sesi berakhir, kode salah, atau workspace berbeda.',
  viewer_already_requested: 'Sesi ini sudah punya penonton.',
  too_many_shares: 'Terlalu banyak sesi. Hentikan sesi lama atau tunggu sampai kedaluwarsa.',
  screen_share_disabled: 'Streaming layar belum diaktifkan di engine.',
};

const MAX_RESTARTS = 3;

export function ScreenSharePanel({ baseUrl, token }: { baseUrl: string; token: string }) {
  const [enabled, setEnabled] = useState(false);
  const [code, setCode] = useState('');
  const [grant, setGrant] = useState<Grant | null>(null);
  const [role, setRole] = useState<PeerSession['role'] | null>(null);
  const [state, setState] = useState<Poll['state'] | null>(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [remote, setRemote] = useState<MediaStream | null>(null);
  const [qualityId, setQualityId] = useState('seimbang');
  const [withAudio, setWithAudio] = useState(false);
  const [muted, setMuted] = useState(true);
  const [stats, setStats] = useState<StreamStats | null>(null);
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());
  const [controlEnabled, setControlEnabled] = useState(false);
  const [hostControlEnabled, setHostControlEnabled] = useState(false);
  const [controlMode, setControlMode] = useState(false);
  const [surfaceMonitor, setSurfaceMonitor] = useState(false);
  const controlRef = useRef(false);
  const coalescer = useRef<MoveCoalescer | null>(null);
  const pressedButtons = useRef(new Set<number>());
  const current = useRef<PeerSession | null>(null);
  const generation = useRef(0);
  const video = useRef<HTMLVideoElement>(null);
  const preview = useRef<HTMLVideoElement>(null);
  const quality = QUALITY_PRESETS.find((p) => p.id === qualityId) ?? QUALITY_PRESETS[1];
  const captureAvailable = typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getDisplayMedia;
  const api = useMemo(() => async <T,>(path: string, method = 'GET', capability?: string, body?: unknown): Promise<T> => {
    const response = await fetch(baseUrl.replace(/\/$/, '') + '/api/screen-share' + path, {
      method, cache: 'no-store', redirect: 'error', keepalive: method === 'DELETE',
      signal: AbortSignal.timeout(5000),
      headers: {
        Authorization: 'Bearer ' + token,
        ...(capability ? { 'X-Screen-Capability': capability } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) {
      const data: { error?: string } = await response.json().catch(() => ({}));
      throw new Error(data.error || 'screen_share_request_failed');
    }
    return response.json() as Promise<T>;
  }, [baseUrl, token]);

  useEffect(() => {
    let mounted = true;
    setEnabled(false);
    void api<{ enabled: boolean }>('/config').then(r => { if (mounted) setEnabled(r.enabled); }).catch(() => {});
    const cleanup = () => {
      generation.current++;
      const session = current.current;
      current.current = null;
      if (session) {
        dispose(session);
        void api('/' + session.id, 'DELETE', session.capability).catch(() => {});
      }
    };
    window.addEventListener('pagehide', cleanup);
    return () => {
      mounted = false;
      window.removeEventListener('pagehide', cleanup);
      cleanup();
    };
  }, [api]);

  useEffect(() => {
    if (video.current) video.current.srcObject = remote;
  }, [remote]);

  useEffect(() => {
    if (!expiresAt) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [expiresAt]);

  // Statistik penonton: fps/bitrate/resolusi/RTT/jalur dari getStats.
  useEffect(() => {
    if (role !== 'viewer' || state !== 'approved') return;
    const t = window.setInterval(() => {
      const session = current.current;
      if (!session?.peer) return;
      void session.peer.getStats().then((report) => {
        if (current.current !== session) return;
        const { stats: next, sample } = summarizeStats(report.values() as never, session.statsSample, Date.now());
        session.statsSample = sample;
        setStats(next);
      }).catch(() => {});
    }, 2000);
    return () => window.clearInterval(t);
  }, [role, state]);

  function end(session: PeerSession, label: string, notify = true) {
    if (current.current !== session) return;
    current.current = null;
    generation.current++;
    dispose(session);
    coalescer.current?.dispose();
    coalescer.current = null;
    pressedButtons.current.clear();
    controlRef.current = false;
    void tauriInvoke('set_remote_control', { enabled: false }).catch(() => {});
    setGrant(null);
    setRole(null);
    setState(null);
    setRemote(null);
    setStats(null);
    setExpiresAt(null);
    setControlEnabled(false);
    setHostControlEnabled(false);
    setControlMode(false);
    setSurfaceMonitor(false);
    setBusy(false);
    setNotice(label);
    if (notify) void api('/' + session.id, 'DELETE', session.capability).catch(() => {});
  }

  function send(session: PeerSession, signal: Signal) {
    return api('/' + session.id + '/signal', 'POST', session.capability, signal);
  }

  async function restartIce(session: PeerSession) {
    if (session.role !== 'host' || !session.peer || session.restarts >= MAX_RESTARTS) return;
    session.restarts++;
    setNotice(`Koneksi terganggu — menyambung ulang (${session.restarts}/${MAX_RESTARTS})…`);
    try {
      const offer = await session.peer.createOffer({ iceRestart: true });
      await session.peer.setLocalDescription(offer);
      await send(session, { type: 'offer', sdp: offer.sdp ?? '' });
    } catch {
      end(session, 'Koneksi video terputus. Untuk lintas jaringan, periksa konfigurasi TURN.');
    }
  }

  async function peerFor(session: PeerSession) {
    if (session.peer) return session.peer;
    const { iceServers } = await api<{ iceServers: RTCIceServer[] }>('/' + session.id + '/ice', 'GET', session.capability);
    if (current.current !== session) throw new Error('share_not_found');
    const peer = new RTCPeerConnection({ iceServers });
    session.peer = peer;
    if (session.role === 'host') {
      const channel = peer.createDataChannel('input');
      session.inputChannel = channel;
      channel.onopen = () => {
        channel.send(JSON.stringify({ t: 'control', enabled: controlRef.current }));
      };
      channel.onmessage = (event) => {
        if (current.current !== session || !controlRef.current) return;
        try {
          const msg = JSON.parse(String(event.data)) as RemoteInputEvent;
          if (msg.t === 'move' || msg.t === 'down' || msg.t === 'up' || msg.t === 'wheel' || msg.t === 'key') {
            void tauriInvoke('remote_input', { event: msg }).catch(() => {});
          }
        } catch { /* abaikan pesan rusak */ }
      };
    } else {
      peer.ondatachannel = (event) => {
        if (current.current !== session) return;
        session.inputChannel = event.channel;
        event.channel.onmessage = (msg) => {
          try {
            const data = JSON.parse(String(msg.data)) as { t?: string; enabled?: boolean };
            if (data.t === 'control') {
              setHostControlEnabled(!!data.enabled);
              if (!data.enabled) setControlMode(false);
            }
          } catch { /* abaikan pesan rusak */ }
        };
      };
    }
    peer.onicecandidate = event => {
      if (event.candidate && current.current === session) {
        void send(session, { type: 'ice', candidate: event.candidate.toJSON() })
          .catch(() => end(session, 'Gagal mengirim sinyal koneksi.'));
      }
    };
    peer.ontrack = event => {
      if (session.role === 'viewer' && current.current === session) {
        setRemote((prev) => {
          const stream = prev ?? new MediaStream();
          if (!stream.getTracks().includes(event.track)) stream.addTrack(event.track);
          return new MediaStream(stream.getTracks());
        });
      }
    };
    peer.onconnectionstatechange = () => {
      window.clearTimeout(session.disconnectTimer);
      if (peer.connectionState === 'connected') {
        session.restarts = 0;
        if (session.role === 'host') setNotice('Layar sedang dibagikan. Gunakan tombol Hentikan kapan saja.');
      } else if (peer.connectionState === 'disconnected') {
        session.disconnectTimer = window.setTimeout(() => void restartIce(session), 4000);
      } else if (peer.connectionState === 'failed') {
        if (session.role === 'host' && session.restarts < MAX_RESTARTS) void restartIce(session);
        else end(session, 'Koneksi video terputus. Untuk lintas jaringan, periksa konfigurasi TURN.');
      } else if (peer.connectionState === 'closed') {
        end(session, 'Koneksi video terputus. Untuk lintas jaringan, periksa konfigurasi TURN.');
      }
    };
    return peer;
  }

  async function apply(session: PeerSession, signal: Signal) {
    if (signal.type === 'ice') {
      if (session.peer?.remoteDescription) await session.peer.addIceCandidate(signal.candidate);
      else session.pendingIce.push(signal.candidate);
      return;
    }
    const peer = await peerFor(session);
    await peer.setRemoteDescription({ type: signal.type, sdp: signal.sdp });
    for (const candidate of session.pendingIce.splice(0)) await peer.addIceCandidate(candidate);
    if (signal.type === 'offer' && session.role === 'viewer') {
      const answer = await peer.createAnswer();
      await peer.setLocalDescription(answer);
      await send(session, { type: 'answer', sdp: answer.sdp ?? '' });
    }
  }

  async function poll(session: PeerSession) {
    if (current.current !== session) return;
    try {
      const update = await api<Poll>('/' + session.id + '?after=' + session.cursor, 'GET', session.capability);
      if (current.current !== session) return;
      session.failures = 0;
      if (session.expiresAt !== update.expiresAt) {
        window.clearTimeout(session.expiry);
        session.expiresAt = update.expiresAt;
        setExpiresAt(update.expiresAt);
        session.expiry = window.setTimeout(
          () => end(session, 'Waktu berbagi layar habis.'),
          Math.max(0, update.expiresAt - Date.now()),
        );
      }
      setState(update.state);
      for (const event of update.signals) {
        await apply(session, event.signal);
        session.cursor = event.seq;
      }
    } catch (error) {
      const errorCode = error instanceof Error ? error.message : '';
      if (++session.failures >= 3 || errorCode === 'share_not_found' || errorCode === 'screen_share_disabled') {
        end(session, messages[errorCode] || 'Koneksi terputus. Sesi berbagi dihentikan.');
        return;
      }
    }
    if (current.current === session) session.timer = window.setTimeout(() => { void poll(session); }, 850);
  }

  async function setup(side: PeerSession['role']) {
    if (current.current || busy) return;
    const setupId = ++generation.current;
    setBusy(true);
    setNotice('');
    try {
      const joined = await api<Grant>(side === 'host' ? '' : '/' + code.trim().toLowerCase() + '/join', 'POST');
      if (generation.current !== setupId) {
        void api('/' + joined.id, 'DELETE', joined.capability).catch(() => {});
        return;
      }
      const next: PeerSession = { ...joined, role: side, cursor: 0, pendingIce: [], failures: 0, restarts: 0, statsSample: null };
      current.current = next;
      setGrant(joined);
      setRole(side);
      setState(side === 'host' ? 'waiting' : 'requested');
      void poll(next);
    } catch (error) {
      if (generation.current === setupId) setNotice(messages[(error as Error).message] || 'Tidak bisa memulai sesi.');
    } finally {
      if (generation.current === setupId) setBusy(false);
    }
  }

  async function applyQuality(session: PeerSession, presetId: string) {
    const preset = QUALITY_PRESETS.find((p) => p.id === presetId) ?? QUALITY_PRESETS[1];
    const sender = session.peer?.getSenders().find((s) => s.track?.kind === 'video');
    if (sender) {
      const params = sender.getParameters();
      params.encodings = params.encodings?.length ? params.encodings : [{}];
      params.encodings[0].maxBitrate = preset.maxBitrate;
      params.degradationPreference = 'maintain-framerate';
      await sender.setParameters(params).catch(() => {});
    }
    const track = session.capture?.getVideoTracks()[0];
    if (track) {
      await track.applyConstraints({
        width: { ideal: preset.width },
        height: { ideal: preset.height },
        frameRate: { ideal: preset.frameRate },
      }).catch(() => {});
    }
  }

  async function capture() {
    const session = current.current;
    if (!session || session.role !== 'host' || state !== 'requested' || busy) return;
    setBusy(true);
    try {
      // Must be the first asynchronous step from the host's click. The browser picker supplies consent.
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { width: { ideal: quality.width }, height: { ideal: quality.height }, frameRate: { ideal: quality.frameRate }, cursor: 'always' } as MediaTrackConstraints,
        audio: withAudio,
      });
      if (current.current !== session) { stream.getTracks().forEach(t => t.stop()); return; }
      session.capture = stream;
      const track = stream.getVideoTracks()[0];
      if (!track) { end(session, 'Browser tidak memberikan video layar.'); return; }
      setSurfaceMonitor((track.getSettings() as { displaySurface?: string }).displaySurface === 'monitor');
      track.addEventListener('ended', () => end(session, 'Host berhenti membagikan layar.'), { once: true });
      if (preview.current) preview.current.srcObject = stream;
      await api('/' + session.id + '/approve', 'POST', session.capability);
      const peer = await peerFor(session);
      for (const t of stream.getTracks()) peer.addTrack(t, stream);
      await applyQuality(session, qualityId);
      const offer = await peer.createOffer();
      await peer.setLocalDescription(offer);
      await send(session, { type: 'offer', sdp: offer.sdp ?? '' });
      if (current.current === session) {
        setState('approved');
        setNotice('Layar sedang dibagikan. Gunakan tombol Hentikan kapan saja.');
      }
    } catch (error) {
      if (current.current === session) {
        const name = (error as Error).name;
        if (!session.capture && (name === 'NotAllowedError' || name === 'AbortError')) {
          setNotice('Belum ada layar yang dibagikan. Kamu bisa mencoba lagi atau menutup sesi.');
        } else {
          end(session, 'Tidak dapat membagikan layar. Sesi dihentikan.');
        }
      }
    } finally {
      if (current.current === session) setBusy(false);
    }
  }

  async function toggleControl(enabled: boolean) {
    controlRef.current = enabled;
    setControlEnabled(enabled);
    await tauriInvoke('set_remote_control', { enabled }).catch(() => {});
    const channel = current.current?.inputChannel;
    if (channel?.readyState === 'open') channel.send(JSON.stringify({ t: 'control', enabled }));
    setNotice(enabled
      ? 'Kontrol aktif — penonton dapat menggerakkan mouse & keyboard. Matikan kapan saja.'
      : 'Kontrol dimatikan. Penonton kembali lihat-saja.');
  }

  function sendInput(event: RemoteInputEvent) {
    const session = current.current;
    if (!session?.inputChannel || session.inputChannel.readyState !== 'open') return;
    if (!coalescer.current) {
      coalescer.current = new MoveCoalescer((e) => {
        const ch = current.current?.inputChannel;
        if (ch?.readyState === 'open') ch.send(JSON.stringify(e));
      });
    }
    coalescer.current.push(event);
  }

  function pointerPos(event: React.PointerEvent): { x: number; y: number } | null {
    const el = video.current;
    if (!el) return null;
    return normalizePointer(el.getBoundingClientRect(), el.videoWidth, el.videoHeight, event.clientX, event.clientY);
  }

  async function extend() {
    const session = current.current;
    if (!session) return;
    try {
      const r = await api<{ expiresAt: number }>('/' + session.id + '/extend', 'POST', session.capability);
      session.expiresAt = r.expiresAt;
      setExpiresAt(r.expiresAt);
      window.clearTimeout(session.expiry);
      session.expiry = window.setTimeout(() => end(session, 'Waktu berbagi layar habis.'), Math.max(0, r.expiresAt - Date.now()));
      setNotice('Sesi diperpanjang 15 menit.');
    } catch {
      setNotice('Tidak bisa memperpanjang sesi.');
    }
  }

  if (!enabled) return null;
  const hasAudio = !!remote?.getAudioTracks().length;
  return (
    <section className="glass-card space-y-3 rounded-lg p-4 sm:p-5" aria-label="Streaming layar">
      <h2 className="flex items-center gap-2 font-title text-title-md text-on-surface">
        <MonitorUp size={18} aria-hidden /> Streaming layar <small className="font-body text-body-sm text-on-surface-variant">(lihat + kontrol opsional)</small>
      </h2>
      <p className="font-body text-body-sm text-on-surface-variant">Gunakan akun dan workspace yang sama di kedua perangkat. Host memilih layar sendiri dan menyetujui penonton. Kontrol mouse &amp; keyboard hanya bila host mengizinkannya dari aplikasi desktop.</p>
      {!grant && (
        <div className="flex flex-wrap items-end gap-3">
          <Button type="button" disabled={busy || !captureAvailable} onClick={() => void setup('host')}>Buat sesi host</Button>
          <label className="font-body text-body-sm text-on-surface">Kode dari host
            <input className="glass-input ml-2 rounded-md px-2 py-1.5" value={code} autoComplete="off" spellCheck={false} maxLength={24} onChange={e => setCode(e.target.value)} />
          </label>
          <Button type="button" disabled={busy || !/^[a-f0-9]{24}$/i.test(code.trim())} onClick={() => void setup('viewer')}>Lihat layar</Button>
        </div>
      )}
      {!captureAvailable && !grant && <p className="font-body text-body-sm text-on-surface-variant">Untuk host, buka halaman ini di browser desktop yang mendukung berbagi layar melalui HTTPS atau localhost.</p>}
      {grant && (
        <div className="space-y-3">
          {role === 'host' && state !== 'approved' && <p className="font-body text-body-sm text-on-surface">Kode undangan (sekali pakai): <code className="select-all font-mono">{grant.id}</code></p>}
          {state === 'waiting' && <p className="font-body text-body-sm text-on-surface-variant">Menunggu perangkat penonton.</p>}
          {state === 'requested' && role === 'viewer' && <p className="font-body text-body-sm text-on-surface-variant">Menunggu host memilih layar.</p>}
          {role === 'host' && (
            <div className="flex flex-wrap items-center gap-3">
              <label className="font-body text-body-sm text-on-surface">Kualitas
                <select
                  className="glass-input ml-2 rounded-md px-2 py-1.5"
                  value={qualityId}
                  aria-label="Kualitas streaming"
                  onChange={(e) => { setQualityId(e.target.value); if (current.current) void applyQuality(current.current, e.target.value); }}
                >
                  {QUALITY_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                </select>
              </label>
              <label className="flex items-center gap-2 font-body text-body-sm text-on-surface">
                <input type="checkbox" checked={withAudio} disabled={state === 'approved'} onChange={(e) => setWithAudio(e.target.checked)} className="accent-[var(--primary)]" />
                Kirim audio tab
              </label>
              {state === 'approved' && (
                <label className="flex items-center gap-2 font-body text-body-sm text-on-surface">
                  <input
                    type="checkbox"
                    checked={controlEnabled}
                    disabled={!isTauriApp() || !surfaceMonitor}
                    onChange={(e) => void toggleControl(e.target.checked)}
                    className="accent-[var(--primary)]"
                    aria-label="Izinkan penonton mengontrol mouse dan keyboard"
                  />
                  Izinkan penonton mengontrol mouse &amp; keyboard
                </label>
              )}
            </div>
          )}
          {role === 'host' && state === 'approved' && !isTauriApp() && (
            <p className="font-body text-body-sm text-on-surface-variant">Kontrol jarak jauh hanya tersedia bila host memakai aplikasi desktop AstaMesh.</p>
          )}
          {role === 'host' && state === 'approved' && isTauriApp() && !surfaceMonitor && (
            <p className="font-body text-body-sm text-on-surface-variant">Kontrol akurat hanya untuk berbagi seluruh layar (bukan jendela/tab). Bagikan ulang dengan memilih layar penuh untuk mengaktifkannya.</p>
          )}
          {state === 'requested' && role === 'host' && <Button type="button" disabled={busy} onClick={() => void capture()}>Pilih layar dan izinkan</Button>}
          {role === 'host' && state === 'approved' && (
            <video ref={preview} className="w-full max-w-sm rounded-md bg-black" autoPlay muted playsInline aria-label="Pratinjau layar yang dibagikan" />
          )}
          {role === 'viewer' && (
            <div
              className="relative outline-none"
              tabIndex={controlMode ? 0 : -1}
              aria-label={controlMode ? 'Area kontrol layar host' : undefined}
              onContextMenu={(e) => { if (controlMode) e.preventDefault(); }}
              onPointerDown={(e) => {
                if (!controlMode) return;
                const pos = pointerPos(e);
                if (!pos) return;
                (e.target as HTMLElement).setPointerCapture(e.pointerId);
                sendInput({ t: 'move', ...pos });
                pressedButtons.current.add(e.button);
                sendInput({ t: 'down', b: e.button });
              }}
              onPointerMove={(e) => {
                if (!controlMode) return;
                const pos = pointerPos(e);
                if (pos) sendInput({ t: 'move', ...pos });
              }}
              onPointerUp={(e) => {
                if (!controlMode) return;
                pressedButtons.current.delete(e.button);
                sendInput({ t: 'up', b: e.button });
              }}
              onPointerCancel={() => {
                for (const b of pressedButtons.current) sendInput({ t: 'up', b });
                pressedButtons.current.clear();
              }}
              onWheel={(e) => {
                if (!controlMode) return;
                sendInput({ t: 'wheel', dx: Math.sign(e.deltaX) * Math.min(5, Math.abs(e.deltaX) / 40 + 1), dy: Math.sign(e.deltaY) * Math.min(5, Math.abs(e.deltaY) / 40 + 1) });
              }}
              onKeyDown={(e) => {
                if (!controlMode) return;
                e.preventDefault();
                if (!e.repeat) sendInput({ t: 'key', code: e.code, key: e.key, down: true });
              }}
              onKeyUp={(e) => {
                if (!controlMode) return;
                e.preventDefault();
                sendInput({ t: 'key', code: e.code, key: e.key, down: false });
              }}
            >
              <video ref={video} className="w-full rounded-md bg-black" style={{ cursor: controlMode ? 'none' : 'default', touchAction: controlMode ? 'none' : 'auto' }} autoPlay muted={muted} playsInline controls={false} aria-label="Layar host" />
              {stats && state === 'approved' && (
                <p className="tnum absolute bottom-2 left-2 rounded bg-black/60 px-2 py-1 font-mono text-mono-sm text-white" aria-label="Statistik streaming">
                  {stats.width}×{stats.height} · {stats.fps} fps · {(stats.bitrateKbps / 1000).toFixed(1)} Mbps
                  {stats.rttMs !== null ? ` · ${stats.rttMs} ms` : ''} · {stats.path === 'relay' ? 'Relay TURN' : stats.path === 'direct' ? 'Langsung' : '—'}
                </p>
              )}
              <div className="absolute right-2 top-2 flex gap-2">
                {hostControlEnabled && (
                  <button
                    type="button"
                    aria-label={controlMode ? 'Keluar dari mode kontrol' : 'Masuk mode kontrol'}
                    aria-pressed={controlMode}
                    onClick={() => setControlMode((m) => !m)}
                    className={`rounded p-2 text-white ${controlMode ? 'bg-primary' : 'bg-black/60'}`}
                  >
                    <MousePointer2 size={16} aria-hidden />
                  </button>
                )}
                {hasAudio && (
                  <button type="button" aria-label={muted ? 'Nyalakan suara' : 'Matikan suara'} onClick={() => setMuted((m) => !m)} className="rounded bg-black/60 p-2 text-white">
                    {muted ? <VolumeX size={16} aria-hidden /> : <Volume2 size={16} aria-hidden />}
                  </button>
                )}
                <button type="button" aria-label="Layar penuh" onClick={() => void video.current?.requestFullscreen().catch(() => {})} className="rounded bg-black/60 p-2 text-white">
                  <Maximize size={16} aria-hidden />
                </button>
              </div>
            </div>
          )}
          {role === 'viewer' && state === 'approved' && (
            <p className="font-body text-body-sm text-on-surface-variant">
              {hostControlEnabled
                ? controlMode
                  ? 'Mode kontrol aktif: gerakkan mouse, klik, scroll, dan ketik langsung di video. Klik ikon kursor untuk keluar.'
                  : 'Host mengizinkan kontrol. Klik ikon kursor di video untuk mengendalikan layar host.'
                : 'Host belum mengizinkan kontrol (lihat-saja).'}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <Button type="button" onClick={() => { if (current.current) end(current.current, 'Sesi dihentikan.'); }}>
              <Square size={15} aria-hidden /> Hentikan sesi
            </Button>
            {state === 'approved' && expiresAt && (
              <>
                <span className="tnum flex items-center gap-1 font-body text-body-sm text-on-surface-variant"><Clock size={14} aria-hidden /> Sisa {formatCountdown(expiresAt, now)}</span>
                <Button type="button" onClick={() => void extend()}><RefreshCw size={15} aria-hidden /> Perpanjang 15 menit</Button>
              </>
            )}
          </div>
        </div>
      )}
      {notice && <p role="status" className="font-body text-body-sm text-on-surface">{notice}</p>}
    </section>
  );
}

function dispose(session: PeerSession) {
  window.clearTimeout(session.timer);
  window.clearTimeout(session.expiry);
  window.clearTimeout(session.disconnectTimer);
  session.capture?.getTracks().forEach(track => track.stop());
  if (session.peer) {
    session.peer.onconnectionstatechange = null;
    session.peer.onicecandidate = null;
    session.peer.close();
  }
}
