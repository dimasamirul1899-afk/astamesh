import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createClient, loadConnection, saveConnection, type AstaClient, type ConnectionConfig, type Connector } from './api';
import { resyncWebPush } from './push';
import { initNativePush, onNativePushAction } from './native-push';
import type { Agent, Approval, ContextItem, Device, DeviceExec, Handoff, HandoffIntent, KnowledgeItem, MeInfo, Message, Room, StreamEvent, Task, UsageSummary, WorkspaceRole } from './types';

export type View = 'chat' | 'tasks' | 'memory' | 'agents' | 'agent' | 'devices' | 'settings' | 'gallery' | 'connectors' | 'friends' | 'marketplace' | 'topup';
export type ThemePref = 'light' | 'dark' | 'system';

interface Toast { id: string; text: string; tone: 'info' | 'error' | 'success'; errorId?: string }

interface Store {
  client: AstaClient;
  connection: ConnectionConfig;
  setConnection: (c: ConnectionConfig) => void;
  connected: boolean;
  online: boolean;
  loading: boolean;
  loadError: { message: string; errorId: string } | null;
  retryLoad: () => void;
  agents: Agent[];
  /** Ganti satu agent di state lokal (hasil edit) tanpa reload penuh. */
  upsertAgent: (agent: Agent) => void;
  /** Hapus agent + ruang pribadinya dari state lokal (hasil hapus). */
  removeAgent: (agentId: string, privateRoomIds: string[]) => void;
  rooms: Room[];
  /** Sisipkan/ganti satu ruang (mis. DM baru) + langganan WS + halaman pesan. */
  upsertRoom: (room: Room) => void;
  messages: Message[];
  tasks: Task[];
  /** F02: handoff per ruang (kunci roomId), terbaru di depan. */
  handoffs: Record<string, Handoff[]>;
  createHandoff: (input: {
    roomId: string;
    toAgent: string;
    intent: HandoffIntent;
    taskId?: string | null;
    sourceMessageId?: string | null;
    text: string;
  }) => Promise<{ handoff?: Handoff; approval?: Approval }>;
  /** B12: jeda/lanjutkan agen di ruang; state diperbarui dari respons. */
  setMemberPaused: (roomId: string, agentId: string, paused: boolean) => Promise<void>;
  handoffDialog: { roomId: string; sourceMessageId?: string; targetAgentId?: string } | null;
  openHandoffDialog: (input: { roomId: string; sourceMessageId?: string; targetAgentId?: string }) => void;
  closeHandoffDialog: () => void;
  memory: ContextItem[];
  /** Galat pencarian memori terakhir (B10) — beda dari hasil kosong. */
  memoryError: string | null;
  memoryHint: 'no-terms' | null;
  knowledge: KnowledgeItem[];
  approvals: Approval[];
  usage: UsageSummary | null;
  devices: Device[];
  deviceExecs: DeviceExec[];
  refreshDevices: () => Promise<void>;
  refreshDeviceExecs: (deviceId: string) => Promise<void>;
  upsertDeviceExec: (exec: DeviceExec) => void;
  activeRoomId: string | null;
  setActiveRoomId: (id: string) => void;
  view: View;
  setView: (v: View) => void;
  selectedAgentId: string | null;
  openAgent: (id: string) => void;
  rightTab: 'agent' | 'tugas' | 'memori';
  setRightTab: (t: 'agent' | 'tugas' | 'memori') => void;
  rightOpen: boolean;
  setRightOpen: (v: boolean) => void;
  selectedTaskId: string | null;
  setSelectedTaskId: (id: string | null) => void;
  theme: ThemePref;
  setTheme: (t: ThemePref) => void;
  toasts: Toast[];
  toast: (text: string, tone?: Toast['tone'], errorId?: string) => void;
  dismissToast: (id: string) => void;
  queuedCount: number;
  sendMessage: (text: string) => Promise<void>;
  sendMessageWithFiles: (text: string, files: File[]) => Promise<void>;
  /** B05: muat halaman pesan lebih lama untuk ruang; false bila habis. */
  loadOlderMessages: (roomId: string) => Promise<boolean>;
  /** B05: apakah ruang masih punya riwayat lebih lama di server. */
  hasOlderMessages: (roomId: string) => boolean;
  /** B07: draf per ruang (memori saja, tidak persisten). */
  getDraft: (roomId: string) => { text: string; version: number };
  setDraft: (roomId: string, text: string) => number;
  draftTick: number;
  inviteAgentToRoom: (roomId: string, agentId: string) => Promise<void>;
  removeAgentFromRoom: (roomId: string, agentId: string) => Promise<void>;
  deleteRoom: (roomId: string) => Promise<{ ok: boolean; hidden?: boolean; deleted?: { messages: number; attachments: number; tasks: number } }>;
  updateRoomHopLimit: (roomId: string, hopLimit: number) => Promise<void>;
  refreshMemory: (q: string, scope: string) => Promise<void>;
  refreshTask: (id: string) => Promise<void>;
  /** Ganti satu tugas di state lokal dari respons API tanpa reload penuh. */
  upsertTask: (task: Task) => void;
  meId: string;
  me: MeInfo | null;
  myRole: WorkspaceRole;
  activeWorkspaceName: string;
  switchWorkspace: (workspaceId: string) => Promise<void>;
  logout: () => Promise<void>;
  setMe: (m: MeInfo) => void;
  refreshMe: () => Promise<void>;
  resendVerification: () => Promise<{ alreadyVerified: boolean }>;
  connectors: Connector[];
  refreshConnectors: () => Promise<void>;
  setConnectors: (connectors: Connector[]) => void;
  agentById: (id: string) => Agent | undefined;
}

const Ctx = createContext<Store | null>(null);

export function useStore(): Store {
  const s = useContext(Ctx);
  if (!s) throw new Error('useStore di luar provider');
  return s;
}

function applyTheme(pref: ThemePref) {
  const dark = pref === 'dark' || (pref === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}

/**
 * B10: apakah catatan memori baru cocok dengan pencarian aktif.
 * Kategori dibandingkan ke kategori scope catatan; istilah kueri
 * memakai semantik OR yang sama dengan FTS server (istilah >1 huruf).
 */
export function memoryItemMatchesSearch(item: ContextItem, q: string, category: string): boolean {
  if (category && category !== 'all' && item.scope !== category) return false;
  const terms = q.toLowerCase().split(/\W+/).filter((t) => t.length > 1);
  if (terms.length === 0) return q.trim() === '';
  const haystack = `${item.text} ${item.keywords.join(' ')}`.toLowerCase();
  return terms.some((t) => haystack.includes(t));
}

/** Lampirkan pesan tool_trace engine ke pesan induknya (replyTo). */
function mergeTraceMessages(list: Message[]): Message[] {
  const byId = new Map(list.map((m) => [m.id, m]));
  const out: Message[] = [];
  for (const m of list) {
    if (m.kind === 'tool_trace' && m.replyTo && byId.has(m.replyTo)) {
      const parent = byId.get(m.replyTo)!;
      parent.toolTraces = [...(parent.toolTraces ?? []), ...(m.toolTraces ?? [])];
      continue;
    }
    out.push(m);
  }
  return out;
}

export function StoreProvider({ children }: { children: ReactNode }) {
  const [connection, setConnectionState] = useState<ConnectionConfig>(() => loadConnection());
  const [client, setClient] = useState<AstaClient>(() => createClient(loadConnection()));
  const [connected, setConnected] = useState(false);
  const [online, setOnline] = useState(true);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<Store['loadError']>(null);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [handoffs, setHandoffs] = useState<Record<string, Handoff[]>>({});
  const [handoffDialog, setHandoffDialog] = useState<Store['handoffDialog']>(null);
  const [memory, setMemory] = useState<ContextItem[]>([]);
  const [memoryError, setMemoryError] = useState<string | null>(null);
  const [memoryHint, setMemoryHint] = useState<'no-terms' | null>(null);
  // B10: hanya hasil permintaan pencarian terakhir yang diterapkan.
  const memorySeqRef = useRef(0);
  const memorySearchRef = useRef<{ q: string; category: string }>({ q: '', category: 'all' });
  const [knowledge, setKnowledge] = useState<KnowledgeItem[]>([]);
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [usage, setUsage] = useState<UsageSummary | null>(null);
  const [devices, setDevices] = useState<Device[]>([]);
  const [connectors, setConnectors] = useState<Connector[]>([]);
  const [deviceExecs, setDeviceExecs] = useState<DeviceExec[]>([]);
  const [activeRoomId, setActiveRoomIdState] = useState<string | null>(null);
  const [view, setView] = useState<View>('chat');
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);
  const openAgent = (id: string) => { setSelectedAgentId(id); setView('agent'); };
  const [rightTab, setRightTab] = useState<'agent' | 'tugas' | 'memori'>('agent');
  const [rightOpen, setRightOpen] = useState(() => typeof window !== 'undefined' && window.innerWidth >= 1440);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [theme, setThemeState] = useState<ThemePref>(() => (localStorage.getItem('astamesh.theme') as ThemePref) || 'system');
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [queuedCount, setQueuedCount] = useState(0);
  const refreshConnectors = useCallback(async () => { setConnectors(await client.listConnectors()); }, [client]);
  const [me, setMeState] = useState<MeInfo | null>(null);
  const meRef = useRef<MeInfo | null>(null);
  meRef.current = me;
  interface QueueEntry { roomId: string; text: string; clientMessageId: string; identityKey: string }
  const queueRef = useRef<QueueEntry[]>([]);
  // B05: status halaman per ruang; B07: draf per ruang+identitas.
  const roomPagesRef = useRef(new Map<string, { oldestSeq: number | null; hasMoreOlder: boolean; loaded: boolean; loading: boolean }>());
  const [, setPageTick] = useState(0);
  const draftsRef = useRef(new Map<string, { text: string; version: number }>());
  const [draftTick, setDraftTick] = useState(0);
  const identityKey = useCallback(() => {
    const m = meRef.current;
    return `${connectionRef.current.baseUrl}|${m?.user.id ?? ''}|${m?.activeWorkspaceId ?? ''}`;
  }, []);
  const getDraft = useCallback((roomId: string) => draftsRef.current.get(`${identityKey()}|${roomId}`) ?? { text: '', version: 0 }, [identityKey]);
  const setDraft = useCallback((roomId: string, text: string) => {
    const key = `${identityKey()}|${roomId}`;
    const version = (draftsRef.current.get(key)?.version ?? 0) + 1;
    if (text) draftsRef.current.set(key, { text, version });
    else draftsRef.current.delete(key);
    return version;
  }, [identityKey]);
  const clearDraftIfVersion = useCallback((roomId: string, version: number) => {
    const key = `${identityKey()}|${roomId}`;
    if (draftsRef.current.get(key)?.version === version) draftsRef.current.delete(key);
  }, [identityKey]);
  const connectionRef = useRef(connection);
  connectionRef.current = connection;
  const activeRoomRef = useRef<string | null>(null);
  activeRoomRef.current = activeRoomId;
  const reloadRef = useRef<() => void>(() => {});

  const toast = useCallback((text: string, tone: Toast['tone'] = 'info', errorId?: string) => {
    const id = `toast-${Date.now()}-${Math.random()}`;
    setToasts((t) => [...t.slice(-3), { id, text, tone, errorId }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 6000);
  }, []);
  const dismissToast = useCallback((id: string) => setToasts((t) => t.filter((x) => x.id !== id)), []);

  const setTheme = useCallback((t: ThemePref) => {
    setThemeState(t);
    localStorage.setItem('astamesh.theme', t);
    applyTheme(t);
  }, []);
  useEffect(() => { applyTheme(theme); }, [theme]);
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const fn = () => { if (theme === 'system') applyTheme('system'); };
    mq.addEventListener('change', fn);
    return () => mq.removeEventListener('change', fn);
  }, [theme]);

  // Token hari ini berubah setiap run selesai: segarkan ringkasan usage
  // saat agent kembali online (satu permintaan berjalan pada satu waktu).
  const usageRefreshRef = useRef(false);
  const refreshUsage = useCallback(() => {
    if (usageRefreshRef.current) return;
    usageRefreshRef.current = true;
    client.usage()
      .then((us) => {
        setUsage(us);
        const byId = new Map(us.perAgent.map((p) => [p.agentId, p]));
        setAgents((as) => as.map((a) => {
          const t = byId.get(a.id);
          // B11: agen tanpa baris hari ini = 0 token teratribusi hari ini
          // (agregat akun Muse tidak lagi disalin ke agen).
          return {
            ...a,
            tokensToday: t?.tokens ?? 0,
            tokensEstimated: t?.estimated ?? false,
            tokensAttributionPartial: us.museAttributionPartial && a.brainType === 'muse-session',
          };
        }));
      })
      .catch(() => { /* usage opsional */ })
      .finally(() => { usageRefreshRef.current = false; });
  }, [client]);

  /** Gabungkan pesan masuk menurut ID, lampirkan trace, urutkan per seq. */
  const mergeIncoming = useCallback((incoming: Message[]) => {
    if (incoming.length === 0) return;
    setMessages((ms) => {
      const known = new Set(ms.map((m) => m.id));
      const fresh = incoming.filter((m) => !known.has(m.id));
      if (fresh.length === 0) return ms;
      return mergeTraceMessages([...ms, ...fresh].sort((a, b) => a.seq - b.seq || a.createdAt.localeCompare(b.createdAt)));
    });
  }, []);

  const handleEvent = useCallback((e: StreamEvent) => {
    switch (e.type) {
      case 'message.created': {
        const incoming = e.message;
        setMessages((ms) => {
          // Pesan tool_trace engine dilampirkan ke pesan induknya
          if (incoming.kind === 'tool_trace' && incoming.replyTo) {
            const idx = ms.findIndex((m) => m.id === incoming.replyTo);
            if (idx >= 0) {
              const copy = [...ms];
              copy[idx] = { ...copy[idx], toolTraces: [...(copy[idx].toolTraces ?? []), ...(incoming.toolTraces ?? [])] };
              return copy;
            }
          }
          if (ms.some((m) => m.id === incoming.id)) return ms;
          // Ganti bubble provisional (id streaming ≠ id final) dari pengirim yang sama
          const provIdx = ms.findIndex((m) => m.provisional && m.roomId === incoming.roomId && m.senderId === incoming.senderId);
          if (provIdx >= 0) {
            const copy = [...ms];
            copy[provIdx] = { ...incoming, toolTraces: incoming.toolTraces ?? copy[provIdx].toolTraces };
            return copy;
          }
          return [...ms, incoming];
        });
        setRooms((rs) => rs.map((r) => (r.id === incoming.roomId && incoming.roomId !== activeRoomRef.current
          ? { ...r, unread: r.unread + 1, lastActivity: incoming.createdAt }
          : r)));
        break;
      }
      case 'message.delta':
        setMessages((ms) => {
          const idx = ms.findIndex((m) => m.id === e.messageId);
          if (idx >= 0) {
            const copy = [...ms];
            copy[idx] = { ...copy[idx], text: copy[idx].text + e.delta, streaming: true };
            return copy;
          }
          // Delta pertama: buat bubble provisional sampai message.created final tiba
          const maxSeq = Math.max(0, ...ms.filter((m) => m.roomId === e.roomId).map((m) => m.seq));
          return [...ms, {
            id: e.messageId, roomId: e.roomId, seq: maxSeq + 1, senderId: e.agentId ?? '',
            kind: 'chat' as const, text: e.delta, createdAt: new Date().toISOString(),
            streaming: true, provisional: true, toolTraces: [],
          }];
        });
        if (e.agentId) {
          setAgents((as) => as.map((a) => (a.id === e.agentId ? { ...a, aiState: 'streaming', status: 'busy' } : a)));
        }
        break;
      case 'message.done': {
        // B06: bubble provisional selalu dibersihkan pada hasil terminal.
        setMessages((ms) => {
          if (e.outcome === 'completed' && e.finalMessageId && ms.some((m) => m.id === e.finalMessageId)) {
            return ms.filter((m) => m.id !== e.messageId);
          }
          if (e.outcome === 'passed' || e.outcome === 'failed' || e.outcome === 'stopped') {
            return ms.filter((m) => m.id !== e.messageId);
          }
          return ms.map((m) => (m.id === e.messageId ? { ...m, streaming: false, provisional: false } : m));
        });
        if (e.agentId) {
          setAgents((as) => as.map((a) => (a.id === e.agentId && a.aiState === 'streaming' ? { ...a, aiState: 'idle' } : a)));
        }
        break;
      }
      case 'tool.trace':
        setMessages((ms) => ms.map((m) => {
          if (m.id !== e.messageId) return m;
          const traces = [...(m.toolTraces ?? [])];
          const i = traces.findIndex((t) => t.id === e.trace.id);
          if (i >= 0) traces[i] = e.trace; else traces.push(e.trace);
          return { ...m, toolTraces: traces };
        }));
        break;
      case 'agent.status':
        setAgents((as) => as.map((a) => {
          if (a.id !== e.agentId) return a;
          const aiState = a.aiState === 'streaming' && e.status === 'busy' ? 'streaming' : e.aiState;
          return { ...a, status: e.status, aiState, currentTask: e.currentTask ?? (e.status === 'busy' ? a.currentTask : undefined) };
        }));
        if (e.status === 'online') refreshUsage();
        break;
      case 'agent.created':
      case 'agent.updated':
      case 'room.created':
        // Agent/ruang baru (mis. provision ASTA Free dari bot) tidak
        // membawa payload penuh — muat ulang state agar daftar agent
        // dan ruang langsung segar tanpa refresh manual.
        reloadRef.current();
        break;
      case 'room.deleted': {
        // Ruang dihapus pengguna lain (atau tab lain): keluarkan dari
        // daftar; bila sedang dibuka, reload memilih ruang tersisa
        // dengan pesan jujur — bukan layar rusak.
        setRooms((rs) => rs.filter((r) => r.id !== e.roomId));
        setMessages((ms) => ms.filter((m) => m.roomId !== e.roomId));
        roomPagesRef.current.delete(e.roomId);
        if (activeRoomRef.current === e.roomId) setActiveRoomIdState(null);
        toast(`Ruang "${e.name}" telah dihapus.`, 'info');
        reloadRef.current();
        break;
      }
      case 'agent.deleted': {
        setAgents((as) => as.filter((a) => a.id !== e.agentId));
        const gone = new Set(e.privateRoomIds);
        setRooms((rs) =>
          rs
            .filter((r) => !gone.has(r.id))
            .map((r) => ({ ...r, memberIds: r.memberIds.filter((id) => id !== e.agentId), pausedMemberIds: r.pausedMemberIds.filter((id) => id !== e.agentId) })),
        );
        if (gone.size > 0) {
          setMessages((ms) => ms.filter((m) => !gone.has(m.roomId)));
          setActiveRoomIdState((cur) => (cur && gone.has(cur) ? null : cur));
        }
        // Tugas & persetujuan yang terdampak dimuat ulang dari server.
        reloadRef.current();
        break;
      }
      case 'task.updated':
        setTasks((ts) => {
          const old = ts.find((t) => t.id === e.task.id);
          const merged = old
            ? {
                ...e.task,
                evidence: e.task.evidence.length === 0 ? old.evidence : e.task.evidence,
                verifications: e.task.verifications.length === 0 ? old.verifications : e.task.verifications,
              }
            : e.task;
          return old ? ts.map((t) => (t.id === e.task.id ? merged : t)) : [merged, ...ts];
        });
        break;
      case 'handoff.updated':
        setHandoffs((hs) => {
          const list = hs[e.roomId] ?? [];
          const idx = list.findIndex((h) => h.id === e.handoff.id);
          const next = idx >= 0
            ? list.map((h) => (h.id === e.handoff.id ? e.handoff : h))
            : [e.handoff, ...list];
          return { ...hs, [e.roomId]: next };
        });
        break;
      case 'member.paused':
        setRooms((rs) => rs.map((r) => (r.id === e.roomId
          ? {
              ...r,
              pausedMemberIds: e.paused
                ? [...new Set([...r.pausedMemberIds, e.agentId])]
                : r.pausedMemberIds.filter((id) => id !== e.agentId),
            }
          : r)));
        break;
      case 'approval.requested':
        setApprovals((as) => (as.some((a) => a.id === e.approval.id) ? as : [e.approval, ...as]));
        if (e.approval.roomId && e.approval.roomId !== activeRoomRef.current) {
          toast(`Persetujuan menunggu: ${e.approval.actionTitle}`, 'info');
        }
        break;
      case 'approval.decided':
        setApprovals((as) => as.map((a) => (a.id === e.approval.id ? e.approval : a)));
        break;
      case 'memory.written': {
        // B10: event baru hanya masuk bila cocok dengan pencarian aktif,
        // agar hasil pencarian tidak tercemar catatan yang tidak relevan.
        const active = memorySearchRef.current;
        if (memoryItemMatchesSearch(e.item, active.q, active.category)) {
          setMemory((ms) => [e.item, ...ms.filter((m) => m.id !== e.item.id)]);
        }
        break;
      }
      case 'presence':
        setOnline(e.online);
        break;
      case 'room.typing':
        setAgents((as) => as.map((a) => (a.id === e.agentId && a.kind === 'human'
          ? { ...a, aiState: e.typing ? 'composing' : 'idle' }
          : a)));
        break;
      case 'device.presence':
        setDevices((ds) => ds.map((d) => (d.id === e.deviceId ? { ...d, online: e.online, lastSeenAt: e.lastSeenAt ?? d.lastSeenAt } : d)));
        break;
      case 'device.exec.updated':
        setDeviceExecs((xs) => {
          const idx = xs.findIndex((x) => x.id === e.exec.id);
          if (idx < 0) return [e.exec, ...xs];
          const copy = [...xs];
          copy[idx] = { ...e.exec, output: e.exec.output || copy[idx].output };
          return copy;
        });
        if (e.exec.status === 'pending_approval') {
          toast(`Perintah menunggu persetujuan di perangkat: ${e.exec.command.slice(0, 60)}`, 'info');
        }
        break;
      case 'device.exec.output':
        setDeviceExecs((xs) => xs.map((x) => (x.id === e.requestId
          ? { ...x, output: x.output + e.data, outputBytes: x.outputBytes + e.data.length }
          : x)));
        break;
      case 'error':
        toast(e.message, 'error', e.errorId);
        break;
    }
  }, [toast, refreshUsage]);

  const loadAll = useCallback(async (c: AstaClient) => {
    setLoading(true);
    setLoadError(null);
    if (!connectionRef.current.token) {
      setLoadError({ message: 'Masuk dengan email dan kata sandi untuk memulai.', errorId: 'ERR-AUTH' });
      setConnected(false);
      setLoading(false);
      return;
    }
    try {
      const meInfo = await c.me();
      setMeState(meInfo);
      const [ag, rm, tk, mem, kn, ap, us, dev] = await Promise.all([
        c.listAgents(), c.listRooms(), c.listTasks(), c.searchMemory(''), c.listKnowledge(), c.listApprovals(), c.usage(),
        c.listDevices().catch(() => [] as Device[]),
      ]);
      setAgents(ag); setRooms(rm); setTasks(tk); setMemory(mem.items); setMemoryHint(mem.hint); setMemoryError(null); setKnowledge(kn); setApprovals(ap); setUsage(us); setDevices(dev);
      c.subscribeRooms(rm.map((r) => r.id));
      // Deep link push (/?room=<id> atau /?view=<view>): buka tujuan
      // notifikasi sekali, lalu bersihkan parameter dari URL.
      let deepRoom: string | null = null;
      try {
        const params = new URLSearchParams(window.location.search);
        const wantedRoom = params.get('room');
        const wantedView = params.get('view');
        if (wantedRoom && rm.some((r) => r.id === wantedRoom)) deepRoom = wantedRoom;
        else if (wantedView && (['friends', 'marketplace', 'settings', 'tasks'] as string[]).includes(wantedView)) {
          setView(wantedView as View);
        }
        if (wantedRoom || wantedView) {
          params.delete('room');
          params.delete('view');
          const rest = params.toString();
          window.history.replaceState(null, '', `${window.location.pathname}${rest ? `?${rest}` : ''}`);
        }
      } catch { /* abaikan URL rusak */ }
      if (deepRoom) setView('chat');
      // B05: pertahankan ruang aktif yang masih valid; muat 60 pesan
      // terbaru ruang aktif saja — ruang lain dimuat saat dibuka.
      const current = activeRoomRef.current;
      const first = deepRoom ?? (current && rm.some((r) => r.id === current) ? current : null) ?? rm[1]?.id ?? rm[0]?.id ?? null;
      setActiveRoomIdState(first);
      roomPagesRef.current = new Map(rm.map((r) => [r.id, { oldestSeq: null, hasMoreOlder: false, loaded: false, loading: false }]));
      if (first) {
        const res = await c.listMessages(first, { mode: 'latest', limit: 60, seen: true });
        roomPagesRef.current.set(first, { oldestSeq: res.page.oldestSeq, hasMoreOlder: res.page.hasMore, loaded: true, loading: false });
        setMessages(mergeTraceMessages(res.messages));
        setPageTick((t) => t + 1);
        const hs = await c.listHandoffs(first).catch(() => [] as Handoff[]);
        setHandoffs({ [first]: [...hs].sort((a, b) => b.createdAt.localeCompare(a.createdAt)) });
      }
      setConnected(true);
    } catch (err) {
      const e = err as { message?: string; errorId?: string; status?: number };
      if (e.status === 401) {
        // Sesi berakhir: bersihkan token agar layar masuk muncul lagi.
        const cleared = { ...connectionRef.current, token: '' };
        saveConnection(cleared);
        setConnectionState(cleared);
        setMeState(null);
        setLoadError({ message: 'Sesi berakhir. Silakan masuk kembali.', errorId: 'ERR-AUTH' });
      } else {
        setLoadError({ message: e.message ?? 'Gagal memuat data dari engine.', errorId: e.errorId ?? 'ERR-LOAD' });
      }
      setConnected(false);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    reloadRef.current = () => void loadAll(client);
    const unsub = client.subscribe(handleEvent);
    void loadAll(client);
    return unsub;
  }, [client, handleEvent, loadAll]);

  const setConnection = useCallback((c: ConnectionConfig) => {
    saveConnection(c);
    setConnectionState(c);
    setClient((prev) => {
      prev.dispose();
      return createClient(c);
    });
  }, []);

  const setMe = useCallback((m: MeInfo) => setMeState(m), []);

  const refreshMe = useCallback(async () => {
    try {
      setMeState(await client.me());
    } catch { /* banner/status tetap memakai data terakhir */ }
  }, [client]);

  const resendVerification = useCallback(async () => {
    const result = await client.resendVerification();
    if (result.alreadyVerified) await refreshMe();
    return result;
  }, [client, refreshMe]);

  const switchWorkspace = useCallback(async (workspaceId: string) => {
    const info = await client.switchWorkspace(workspaceId);
    setMeState(info);
    // B07/B08: draf dan antrean terikat identitas — jangan terbawa.
    draftsRef.current.clear();
    queueRef.current = [];
    setQueuedCount(0);
    // WS terikat workspace aktif saat koneksi dibuat — buat klien baru.
    setClient((prev) => {
      prev.dispose();
      return createClient(connectionRef.current);
    });
    setView('chat');
  }, [client]);

  const logout = useCallback(async () => {
    await client.logout().catch(() => undefined);
    draftsRef.current.clear();
    queueRef.current = [];
    setQueuedCount(0);
    setMeState(null);
    setConnection({ ...connectionRef.current, token: '' });
  }, [client, setConnection]);

  const loadRoomLatest = useCallback(async (roomId: string) => {
    const page = roomPagesRef.current.get(roomId);
    if (!page || page.loading) return;
    page.loading = true;
    try {
      const res = await client.listMessages(roomId, { mode: 'latest', limit: 60, seen: true });
      roomPagesRef.current.set(roomId, { oldestSeq: res.page.oldestSeq, hasMoreOlder: res.page.hasMore, loaded: true, loading: false });
      mergeIncoming(res.messages);
      setPageTick((t) => t + 1);
    } catch {
      page.loading = false;
    }
  }, [client, mergeIncoming]);

  const loadHandoffs = useCallback(async (roomId: string) => {
    try {
      const list = await client.listHandoffs(roomId);
      setHandoffs((hs) => ({ ...hs, [roomId]: [...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt)) }));
    } catch { /* daftar handoff tetap memakai data terakhir */ }
  }, [client]);

  const createHandoff = useCallback(async (input: {
    roomId: string;
    toAgent: string;
    intent: HandoffIntent;
    taskId?: string | null;
    sourceMessageId?: string | null;
    text: string;
  }) => {
    const res = await client.createHandoff(input);
    if (res.handoff) {
      const h = res.handoff;
      setHandoffs((hs) => {
        const list = hs[input.roomId] ?? [];
        return list.some((x) => x.id === h.id) ? hs : { ...hs, [input.roomId]: [h, ...list] };
      });
    }
    if (res.approval) {
      setApprovals((as) => (as.some((a) => a.id === res.approval!.id) ? as : [res.approval!, ...as]));
    }
    return res;
  }, [client]);

  const setMemberPaused = useCallback(async (roomId: string, agentId: string, paused: boolean) => {
    const res = await client.setMemberPaused(roomId, agentId, paused);
    setRooms((rs) => rs.map((r) => (r.id === roomId
      ? {
          ...r,
          pausedMemberIds: res.paused
            ? [...new Set([...r.pausedMemberIds, res.agentId])]
            : r.pausedMemberIds.filter((id) => id !== res.agentId),
        }
      : r)));
  }, [client]);

  const openHandoffDialog = useCallback((input: { roomId: string; sourceMessageId?: string; targetAgentId?: string }) => {
    setHandoffDialog(input);
  }, []);
  const closeHandoffDialog = useCallback(() => setHandoffDialog(null), []);

  const loadOlderMessages = useCallback(async (roomId: string): Promise<boolean> => {
    const page = roomPagesRef.current.get(roomId);
    if (!page || !page.loaded || page.loading || !page.hasMoreOlder || page.oldestSeq === null) return false;
    page.loading = true;
    try {
      const res = await client.listMessages(roomId, { mode: 'before', cursor: page.oldestSeq, limit: 60 });
      roomPagesRef.current.set(roomId, { oldestSeq: res.page.oldestSeq, hasMoreOlder: res.page.hasMore, loaded: true, loading: false });
      mergeIncoming(res.messages);
      setPageTick((t) => t + 1);
      return res.page.hasMore;
    } catch {
      page.loading = false;
      return false;
    }
  }, [client, mergeIncoming]);

  const hasOlderMessages = useCallback((roomId: string) => roomPagesRef.current.get(roomId)?.hasMoreOlder ?? false, []);

  const upsertRoom = useCallback((room: Room) => {
    setRooms((rs) => (rs.some((r) => r.id === room.id) ? rs.map((r) => (r.id === room.id ? { ...r, ...room } : r)) : [...rs, room]));
    if (!roomPagesRef.current.has(room.id)) {
      roomPagesRef.current.set(room.id, { oldestSeq: null, hasMoreOlder: false, loaded: false, loading: false });
    }
    client.subscribeRooms([room.id]);
  }, [client]);

  const setActiveRoomId = useCallback((id: string) => {
    setActiveRoomIdState(id);
    setRooms((rs) => rs.map((r) => (r.id === id ? { ...r, unread: 0 } : r)));
    setView('chat');
    const page = roomPagesRef.current.get(id);
    if (page && !page.loaded) void loadRoomLatest(id);
    void loadHandoffs(id);
  }, [loadRoomLatest, loadHandoffs]);

  // Push (v0.24.0): ketuk notifikasi membuka ruang/view terkait.
  const openFromPush = useCallback((roomId: string | null, url: string | null) => {
    if (roomId) {
      setActiveRoomId(roomId);
      return;
    }
    if (url) {
      try {
        const params = new URLSearchParams(new URL(url, window.location.origin).search);
        const wantedView = params.get('view');
        const wantedRoom = params.get('room');
        if (wantedRoom) setActiveRoomId(wantedRoom);
        else if (wantedView && (['friends', 'marketplace', 'settings', 'tasks'] as string[]).includes(wantedView)) setView(wantedView as View);
      } catch { /* abaikan */ }
    }
  }, [setActiveRoomId]);

  useEffect(() => {
    onNativePushAction((data) => openFromPush(data.roomId, data.url));
    if (!('serviceWorker' in navigator)) return;
    const onMessage = (ev: MessageEvent) => {
      const data = ev.data as { type?: string; roomId?: string | null; url?: string | null } | null;
      if (!data) return;
      if (data.type === 'astamesh.openRoom') openFromPush(data.roomId ?? null, data.url ?? null);
      else if (data.type === 'astamesh.pushResync') void resyncWebPush(client);
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, [client, openFromPush]);

  // Push: sinkronkan langganan perangkat ini sesudah masuk (web +
  // token FCM Android), tanpa mengganggu aplikasi bila gagal.
  useEffect(() => {
    if (!me?.user.id) return;
    void resyncWebPush(client);
    void initNativePush(client);
  }, [client, me?.user.id]);

  // Push: laporkan ruang yang sedang dilihat agar engine menahan
  // notifikasi ruang itu. Tab tersembunyi = tidak sedang melihat.
  useEffect(() => {
    const report = () => {
      const viewing = document.visibilityState === 'visible' && view === 'chat' ? activeRoomId : null;
      client.setActiveRoom(viewing);
    };
    report();
    document.addEventListener('visibilitychange', report);
    window.addEventListener('focus', report);
    return () => {
      document.removeEventListener('visibilitychange', report);
      window.removeEventListener('focus', report);
    };
  }, [client, activeRoomId, view]);

  const inviteAgentToRoom = useCallback(async (roomId: string, agentId: string) => {
    await client.addRoomMember(roomId, agentId);
    setRooms((rs) => rs.map((r) => (r.id === roomId && !r.memberIds.includes(agentId)
      ? { ...r, memberIds: [...r.memberIds, agentId] }
      : r)));
  }, [client]);

  const removeAgentFromRoom = useCallback(async (roomId: string, agentId: string) => {
    await client.removeRoomMember(roomId, agentId);
    setRooms((rs) => rs.map((r) => (r.id === roomId
      ? { ...r, memberIds: r.memberIds.filter((id) => id !== agentId) }
      : r)));
  }, [client]);

  /** Ruang hilang dari state lokal; bila sedang dibuka, pindah ke ruang tersisa. */
  const dropRoomLocal = useCallback((roomId: string) => {
    setRooms((rs) => {
      const rest = rs.filter((r) => r.id !== roomId);
      if (activeRoomRef.current === roomId) {
        const next = rest.find((r) => r.kind !== 'dm') ?? rest[0] ?? null;
        setActiveRoomIdState(next?.id ?? null);
        if (next) {
          const page = roomPagesRef.current.get(next.id);
          if (page && !page.loaded) void loadRoomLatest(next.id);
          void loadHandoffs(next.id);
        }
      }
      return rest;
    });
    setMessages((ms) => ms.filter((m) => m.roomId !== roomId));
    roomPagesRef.current.delete(roomId);
  }, [loadRoomLatest, loadHandoffs]);

  const deleteRoom = useCallback(async (roomId: string) => {
    const res = await client.deleteRoom(roomId);
    dropRoomLocal(roomId);
    return res;
  }, [client, dropRoomLocal]);

  const updateRoomHopLimit = useCallback(async (roomId: string, hopLimit: number) => {
    const updated = await client.updateRoomHopLimit(roomId, hopLimit);
    setRooms((rs) => rs.map((r) => (r.id === roomId ? { ...r, hopLimit: updated.hopLimit } : r)));
  }, [client]);

  const sendMessage = useCallback(async (text: string) => {
    const roomId = activeRoomRef.current;
    if (!roomId || !text.trim()) return;
    const trimmed = text.trim();
    // B07: ambil salinan ruang + versi draf saat pengiriman dimulai.
    const draftVersion = getDraft(roomId).version;
    const clientMessageId = crypto.randomUUID();
    try {
      const sent = await client.sendMessage(roomId, trimmed, undefined, clientMessageId);
      mergeIncoming([sent]);
      clearDraftIfVersion(roomId, draftVersion);
    } catch (err) {
      const e = err as { message?: string; errorId?: string; status?: number };
      // B08: penolakan tetap tidak diantrekan — teks dipulihkan ke draf.
      if (e.status !== undefined && [400, 403, 404, 422].includes(e.status)) {
        setDraft(roomId, trimmed);
        setDraftTick((t) => t + 1);
        toast(e.message ?? 'Pesan ditolak server.', 'error', e.errorId);
        return;
      }
      if (e.status === 401) {
        setDraft(roomId, trimmed);
        setDraftTick((t) => t + 1);
        toast('Sesi berakhir. Masuk kembali untuk mengirim.', 'error', e.errorId);
        return;
      }
      queueRef.current.push({ roomId, text: trimmed, clientMessageId, identityKey: identityKey() });
      setQueuedCount(queueRef.current.length);
      toast(e.message ?? 'Pesan gagal terkirim dan masuk antrean.', 'error', e.errorId);
    }
  }, [client, toast, getDraft, setDraft, clearDraftIfVersion, mergeIncoming, identityKey]);

  const sendMessageWithFiles = useCallback(async (text: string, files: File[]) => {
    const roomId = activeRoomRef.current;
    if (!roomId || files.length === 0) return;
    try {
      const uploaded: { id: string; name: string; mimeType: string; size: number }[] = [];
      for (const file of files) {
        const att = await client.uploadAttachment(roomId, file);
        uploaded.push({ id: att.id, name: att.name, mimeType: att.mimeType, size: att.size });
      }
      const sent = await client.sendMessageWithAttachments(roomId, text.trim(), uploaded, crypto.randomUUID());
      mergeIncoming([sent]);
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      toast(e.message ?? 'Lampiran gagal terkirim.', 'error', e.errorId);
      throw err;
    }
  }, [client, toast, mergeIncoming]);

  // Kirim ulang antrean saat kembali online + ambil pesan yang terlewat
  const wasOffline = useRef(false);
  useEffect(() => {
    if (!online) { wasOffline.current = true; return; }
    if (wasOffline.current && connected) {
      wasOffline.current = false;
      void (async () => {
        // B06: bubble provisional dari sebelum putus sudah usang.
        setMessages((ms) => ms.filter((m) => !m.provisional));
        // B05: kejar ketertinggalan per ruang yang sudah dimuat, dari seq
        // persisten terakhir yang berkesinambungan sampai habis.
        for (const [roomId, page] of roomPagesRef.current) {
          if (!page.loaded) continue;
          try {
            let cursor = 0;
            setMessages((ms) => {
              cursor = Math.max(0, ...ms.filter((m) => m.roomId === roomId && !m.provisional).map((m) => m.seq));
              return ms;
            });
            for (let guard = 0; guard < 20; guard++) {
              const res = await client.listMessages(roomId, { mode: 'after', cursor, limit: 200, seen: roomId === activeRoomRef.current });
              mergeIncoming(res.messages);
              if (!res.page.hasMore || res.page.newestSeq === null) break;
              cursor = res.page.newestSeq;
            }
          } catch { /* refetch gagal — WS berikutnya akan menyusul */ }
        }
      })();
    }
    const mine = queueRef.current.filter((q) => q.identityKey === identityKey());
    if (mine.length === 0) return;
    queueRef.current = queueRef.current.filter((q) => q.identityKey !== identityKey());
    void (async () => {
      let sent = 0;
      let failed = 0;
      for (const it of mine) {
        try {
          const msg = await client.sendMessage(it.roomId, it.text, undefined, it.clientMessageId);
          mergeIncoming([msg]);
          sent++;
        } catch (err) {
          const e = err as { status?: number };
          if (e.status === 401) {
            queueRef.current.push(it, ...mine.slice(mine.indexOf(it) + 1));
            break;
          }
          if (e.status !== undefined && [400, 403, 404, 422].includes(e.status)) {
            failed++;
          } else {
            queueRef.current.push(it);
          }
        }
      }
      setQueuedCount(queueRef.current.length);
      if (sent > 0) toast(`${sent} pesan antrean terkirim.`, 'success');
      if (failed > 0) toast(`${failed} pesan antrean ditolak server dan tidak diulang.`, 'error');
    })();
  }, [online, client, toast, rooms, connected, mergeIncoming, identityKey]);

  const refreshMemory = useCallback(async (q: string, scope: string) => {
    const seq = ++memorySeqRef.current;
    memorySearchRef.current = { q, category: scope };
    try {
      const r = await client.searchMemory(q, scope);
      if (seq !== memorySeqRef.current) return; // hasil basi: abaikan
      setMemory(r.items);
      setMemoryHint(r.hint);
      setMemoryError(null);
    } catch (err) {
      if (seq !== memorySeqRef.current) return;
      const e = err as { message?: string; errorId?: string };
      setMemoryError(e.message ?? 'Pencarian memori gagal.');
      toast(e.message ?? 'Pencarian memori gagal.', 'error', e.errorId);
    }
  }, [client, toast]);

  const upsertTask = useCallback((task: Task) => {
    setTasks((ts) => {
      const old = ts.find((t) => t.id === task.id);
      const merged = old
        ? {
            ...task,
            evidence: task.evidence.length === 0 ? old.evidence : task.evidence,
            verifications: task.verifications.length === 0 ? old.verifications : task.verifications,
          }
        : task;
      return old ? ts.map((t) => (t.id === task.id ? merged : t)) : [merged, ...ts];
    });
  }, []);

  const refreshTask = useCallback(async (id: string) => {
    try {
      const t = await client.getTask(id);
      setTasks((ts) => ts.map((x) => (x.id === id ? t : x)));
    } catch { /* detail tetap memakai data yang ada */ }
  }, [client]);

  const refreshDevices = useCallback(async () => {
    try { setDevices(await client.listDevices()); } catch { /* daftar tetap memakai data terakhir */ }
  }, [client]);

  const refreshDeviceExecs = useCallback(async (deviceId: string) => {
    try {
      const execs = await client.listDeviceExecs(deviceId);
      setDeviceExecs((xs) => {
        const others = xs.filter((x) => x.deviceId !== deviceId);
        return [...execs, ...others].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
      });
    } catch { /* riwayat tetap memakai data terakhir */ }
  }, [client]);

  const upsertDeviceExec = useCallback((exec: DeviceExec) => {
    setDeviceExecs((xs) => {
      const idx = xs.findIndex((x) => x.id === exec.id);
      if (idx < 0) return [exec, ...xs];
      const copy = [...xs];
      copy[idx] = exec;
      return copy;
    });
  }, []);

  const upsertAgent = useCallback((agent: Agent) => {
    setAgents((xs) => xs.map((a) => (a.id === agent.id ? { ...agent, aiState: a.aiState, tokensToday: a.tokensToday, tokensEstimated: a.tokensEstimated } : a)));
  }, []);

  const removeAgent = useCallback((agentId: string, privateRoomIds: string[]) => {
    setAgents((xs) => xs.filter((a) => a.id !== agentId));
    const gone = new Set(privateRoomIds);
    setRooms((rs) =>
      rs
        .filter((r) => !gone.has(r.id))
        .map((r) => ({ ...r, memberIds: r.memberIds.filter((id) => id !== agentId) })),
    );
    if (gone.size > 0) {
      setMessages((ms) => ms.filter((m) => !gone.has(m.roomId)));
      setActiveRoomIdState((cur) => (cur && gone.has(cur) ? null : cur));
    }
  }, []);

  const agentById = useCallback((id: string) => agents.find((a) => a.id === id), [agents]);
  const meId = useMemo(
    () => me?.agentId || agents.find((a) => a.kind === 'human')?.id || 'user',
    [me, agents],
  );
  const myRole: WorkspaceRole = me?.role ?? 'owner';
  const activeWorkspaceName = useMemo(
    () => me?.workspaces.find((w) => w.id === me.activeWorkspaceId)?.name ?? 'AstaMesh',
    [me],
  );

  const value = useMemo<Store>(() => ({
    client, connection, setConnection, connected, online, loading, loadError,
    retryLoad: () => void loadAll(client),
    agents, upsertAgent, removeAgent, rooms, upsertRoom, messages, tasks, handoffs, createHandoff, setMemberPaused, handoffDialog, openHandoffDialog, closeHandoffDialog, memory, memoryError, memoryHint, knowledge, approvals, usage,
    devices, deviceExecs, refreshDevices, refreshDeviceExecs, upsertDeviceExec, connectors, refreshConnectors, setConnectors,
    activeRoomId, setActiveRoomId, view, setView, selectedAgentId, openAgent, rightTab, setRightTab,
    rightOpen, setRightOpen, selectedTaskId, setSelectedTaskId,
    theme, setTheme, toasts, toast, dismissToast, queuedCount,
    sendMessage, sendMessageWithFiles, loadOlderMessages, hasOlderMessages, getDraft, setDraft, draftTick, inviteAgentToRoom, removeAgentFromRoom, deleteRoom, updateRoomHopLimit, refreshMemory, refreshTask, upsertTask, meId, me, myRole, activeWorkspaceName,
    switchWorkspace, logout, setMe, refreshMe, resendVerification, agentById,
  }), [client, connection, setConnection, connected, online, loading, loadError, loadAll, agents, upsertAgent, removeAgent, rooms, upsertRoom, messages, tasks, handoffs, createHandoff, setMemberPaused, handoffDialog, openHandoffDialog, closeHandoffDialog, memory, memoryError, memoryHint, knowledge, approvals, usage, devices, deviceExecs, refreshDevices, refreshDeviceExecs, upsertDeviceExec, connectors, refreshConnectors, activeRoomId, setActiveRoomId, view, selectedAgentId, rightTab, rightOpen, selectedTaskId, theme, setTheme, toasts, toast, dismissToast, queuedCount, sendMessage, loadOlderMessages, hasOlderMessages, getDraft, setDraft, draftTick, inviteAgentToRoom, removeAgentFromRoom, deleteRoom, updateRoomHopLimit, refreshMemory, refreshTask, upsertTask, meId, me, myRole, activeWorkspaceName, switchWorkspace, logout, setMe, refreshMe, resendVerification, agentById]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
