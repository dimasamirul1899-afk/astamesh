import { useEffect, useMemo, useRef, useState } from 'react';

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
};

const messages: Record<string, string> = {
  share_not_found: 'Sesi berakhir, kode salah, atau workspace berbeda.',
  viewer_already_requested: 'Sesi ini sudah punya penonton.',
  too_many_shares: 'Terlalu banyak sesi. Hentikan sesi lama atau tunggu sampai kedaluwarsa.',
  screen_share_disabled: 'Streaming layar belum diaktifkan di engine.',
};

export function ScreenSharePanel({ baseUrl, token }: { baseUrl: string; token: string }) {
  const [enabled, setEnabled] = useState(false);
  const [code, setCode] = useState('');
  const [grant, setGrant] = useState<Grant | null>(null);
  const [role, setRole] = useState<PeerSession['role'] | null>(null);
  const [state, setState] = useState<Poll['state'] | null>(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [remote, setRemote] = useState<MediaStream | null>(null);
  const current = useRef<PeerSession | null>(null);
  const generation = useRef(0);
  const video = useRef<HTMLVideoElement>(null);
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

  function end(session: PeerSession, label: string, notify = true) {
    if (current.current !== session) return;
    current.current = null;
    generation.current++;
    dispose(session);
    setGrant(null);
    setRole(null);
    setState(null);
    setRemote(null);
    setBusy(false);
    setNotice(label);
    if (notify) void api('/' + session.id, 'DELETE', session.capability).catch(() => {});
  }

  function send(session: PeerSession, signal: Signal) {
    return api('/' + session.id + '/signal', 'POST', session.capability, signal);
  }

  async function peerFor(session: PeerSession) {
    if (session.peer) return session.peer;
    const { iceServers } = await api<{ iceServers: RTCIceServer[] }>('/' + session.id + '/ice', 'GET', session.capability);
    if (current.current !== session) throw new Error('share_not_found');
    const peer = new RTCPeerConnection({ iceServers });
    session.peer = peer;
    peer.onicecandidate = event => {
      if (event.candidate && current.current === session) {
        void send(session, { type: 'ice', candidate: event.candidate.toJSON() })
          .catch(() => end(session, 'Gagal mengirim sinyal koneksi.'));
      }
    };
    peer.ontrack = event => {
      if (session.role === 'viewer' && current.current === session && event.track.kind === 'video') {
        setRemote(new MediaStream([event.track]));
      }
    };
    peer.onconnectionstatechange = () => {
      window.clearTimeout(session.disconnectTimer);
      if (peer.connectionState === 'disconnected') {
        session.disconnectTimer = window.setTimeout(() => end(session, 'Koneksi penonton terputus.'), 5000);
      } else if (peer.connectionState === 'failed' || peer.connectionState === 'closed') {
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
        const duration = update.state === 'approved' ? 15 * 60_000 : 2 * 60_000;
        session.expiry = window.setTimeout(() => end(session, 'Waktu berbagi layar habis.'), duration);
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
      const next: PeerSession = { ...joined, role: side, cursor: 0, pendingIce: [], failures: 0 };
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

  async function capture() {
    const session = current.current;
    if (!session || session.role !== 'host' || state !== 'requested' || busy) return;
    setBusy(true);
    try {
      // Must be the first asynchronous step from the host's click. The browser picker supplies consent.
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      if (current.current !== session) { stream.getTracks().forEach(t => t.stop()); return; }
      session.capture = stream;
      const track = stream.getVideoTracks()[0];
      if (!track) { end(session, 'Browser tidak memberikan video layar.'); return; }
      track.addEventListener('ended', () => end(session, 'Host berhenti membagikan layar.'), { once: true });
      await api('/' + session.id + '/approve', 'POST', session.capability);
      const peer = await peerFor(session);
      peer.addTrack(track, stream);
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

  if (!enabled) return null;
  return (
    <section className="space-y-3 rounded-xl border border-line p-4" aria-label="Streaming layar">
      <h2 className="font-semibold">Streaming layar <small>(lihat saja)</small></h2>
      <p className="text-sm">Gunakan akun dan workspace yang sama di kedua perangkat. Host memilih layar sendiri. Audio, mouse, dan keyboard tidak dikirim.</p>
      {!grant && (
        <div className="flex flex-wrap items-end gap-3">
          <button type="button" className="rounded border px-3 py-2" disabled={busy || !captureAvailable} onClick={() => void setup('host')}>Buat sesi host</button>
          <label className="text-sm">Kode dari host
            <input className="ml-2 rounded border px-2 py-1" value={code} autoComplete="off" spellCheck={false} maxLength={24} onChange={e => setCode(e.target.value)} />
          </label>
          <button type="button" className="rounded border px-3 py-2" disabled={busy || !/^[a-f0-9]{24}$/i.test(code.trim())} onClick={() => void setup('viewer')}>Lihat layar</button>
        </div>
      )}
      {!captureAvailable && !grant && <p className="text-sm">Untuk host, buka halaman ini di browser desktop yang mendukung berbagi layar melalui HTTPS atau localhost.</p>}
      {grant && (
        <div className="space-y-3">
          {role === 'host' && state !== 'approved' && <p className="text-sm">Kode undangan (sekali pakai): <code className="select-all">{grant.id}</code></p>}
          {state === 'waiting' && <p className="text-sm">Menunggu perangkat penonton.</p>}
          {state === 'requested' && role === 'viewer' && <p className="text-sm">Menunggu host memilih layar.</p>}
          {state === 'requested' && role === 'host' && <button type="button" className="rounded border px-3 py-2" disabled={busy} onClick={() => void capture()}>Pilih layar dan izinkan</button>}
          {role === 'viewer' && <video ref={video} className="w-full rounded bg-black" autoPlay muted playsInline controls={false} aria-label="Layar host" />}
          <button type="button" className="rounded border px-3 py-2" onClick={() => { if (current.current) end(current.current, 'Sesi dihentikan.'); }}>Hentikan sesi</button>
        </div>
      )}
      {notice && <p role="status" className="text-sm">{notice}</p>}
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
