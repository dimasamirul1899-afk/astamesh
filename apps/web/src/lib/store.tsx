import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createClient, loadConnection, saveConnection, type AstaClient, type ConnectionConfig } from './api';
import type { Agent, Approval, ContextItem, Device, DeviceExec, KnowledgeItem, MeInfo, Message, Room, StreamEvent, Task, UsageSummary, WorkspaceRole } from './types';

export type View = 'chat' | 'tasks' | 'memory' | 'agents' | 'agent' | 'devices' | 'settings';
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
  messages: Message[];
  tasks: Task[];
  memory: ContextItem[];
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
  inviteAgentToRoom: (roomId: string, agentId: string) => Promise<void>;
  removeAgentFromRoom: (roomId: string, agentId: string) => Promise<void>;
  updateRoomHopLimit: (roomId: string, hopLimit: number) => Promise<void>;
  refreshMemory: (q: string, scope: string) => Promise<void>;
  refreshTask: (id: string) => Promise<void>;
  meId: string;
  me: MeInfo | null;
  myRole: WorkspaceRole;
  activeWorkspaceName: string;
  switchWorkspace: (workspaceId: string) => Promise<void>;
  logout: () => Promise<void>;
  setMe: (m: MeInfo) => void;
  refreshMe: () => Promise<void>;
  resendVerification: () => Promise<{ alreadyVerified: boolean }>;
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
  const [memory, setMemory] = useState<ContextItem[]>([]);
  const [knowledge, setKnowledge] = useState<KnowledgeItem[]>([]);
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [usage, setUsage] = useState<UsageSummary | null>(null);
  const [devices, setDevices] = useState<Device[]>([]);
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
  const [me, setMeState] = useState<MeInfo | null>(null);
  const queueRef = useRef<{ roomId: string; text: string }[]>([]);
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
          return t ? { ...a, tokensToday: t.tokens, tokensEstimated: t.estimated } : a;
        }));
      })
      .catch(() => { /* usage opsional */ })
      .finally(() => { usageRefreshRef.current = false; });
  }, [client]);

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
      case 'message.done':
        setMessages((ms) => ms.map((m) => (m.id === e.messageId ? { ...m, streaming: false, provisional: false } : m)));
        break;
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
      case 'agent.deleted': {
        setAgents((as) => as.filter((a) => a.id !== e.agentId));
        const gone = new Set(e.privateRoomIds);
        setRooms((rs) =>
          rs
            .filter((r) => !gone.has(r.id))
            .map((r) => ({ ...r, memberIds: r.memberIds.filter((id) => id !== e.agentId) })),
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
          const merged = old && e.task.evidence.length === 0 ? { ...e.task, evidence: old.evidence } : e.task;
          return old ? ts.map((t) => (t.id === e.task.id ? merged : t)) : [merged, ...ts];
        });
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
      case 'memory.written':
        setMemory((ms) => [e.item, ...ms]);
        break;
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
      setAgents(ag); setRooms(rm); setTasks(tk); setMemory(mem); setKnowledge(kn); setApprovals(ap); setUsage(us); setDevices(dev);
      c.subscribeRooms(rm.map((r) => r.id));
      const first = rm[1]?.id ?? rm[0]?.id ?? null;
      setActiveRoomIdState(first);
      if (first) {
        const all: Message[] = [];
        for (const r of rm) all.push(...(await c.listMessages(r.id)));
        setMessages(mergeTraceMessages(all.sort((a, b) => a.seq - b.seq)));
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
    // WS terikat workspace aktif saat koneksi dibuat — buat klien baru.
    setClient((prev) => {
      prev.dispose();
      return createClient(connectionRef.current);
    });
    setView('chat');
  }, [client]);

  const logout = useCallback(async () => {
    await client.logout().catch(() => undefined);
    setMeState(null);
    setConnection({ ...connectionRef.current, token: '' });
  }, [client, setConnection]);

  const setActiveRoomId = useCallback((id: string) => {
    setActiveRoomIdState(id);
    setRooms((rs) => rs.map((r) => (r.id === id ? { ...r, unread: 0 } : r)));
    setView('chat');
  }, []);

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

  const updateRoomHopLimit = useCallback(async (roomId: string, hopLimit: number) => {
    const updated = await client.updateRoomHopLimit(roomId, hopLimit);
    setRooms((rs) => rs.map((r) => (r.id === roomId ? { ...r, hopLimit: updated.hopLimit } : r)));
  }, [client]);

  const sendMessage = useCallback(async (text: string) => {
    const roomId = activeRoomRef.current;
    if (!roomId || !text.trim()) return;
    try {
      await client.sendMessage(roomId, text.trim());
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      queueRef.current.push({ roomId, text: text.trim() });
      setQueuedCount(queueRef.current.length);
      toast(e.message ?? 'Pesan gagal terkirim dan masuk antrean.', 'error', e.errorId);
    }
  }, [client, toast]);

  // Kirim ulang antrean saat kembali online + ambil pesan yang terlewat
  const wasOffline = useRef(false);
  useEffect(() => {
    if (!online) { wasOffline.current = true; return; }
    if (wasOffline.current && connected) {
      wasOffline.current = false;
      void (async () => {
        try {
          const fresh: Message[] = [];
          for (const r of rooms) fresh.push(...(await client.listMessages(r.id)));
          setMessages((ms) => {
            const known = new Set(ms.map((m) => m.id));
            const missing = mergeTraceMessages(fresh.filter((m) => !known.has(m.id)));
            return missing.length ? [...ms, ...missing].sort((a, b) => a.seq - b.seq) : ms;
          });
        } catch { /* refetch gagal — WS berikutnya akan menyusul */ }
      })();
    }
    if (queueRef.current.length === 0) return;
    const items = [...queueRef.current];
    queueRef.current = [];
    setQueuedCount(0);
    void (async () => {
      for (const it of items) {
        try { await client.sendMessage(it.roomId, it.text); } catch { queueRef.current.push(it); }
      }
      setQueuedCount(queueRef.current.length);
      if (items.length) toast(`${items.length} pesan antrean terkirim.`, 'success');
    })();
  }, [online, client, toast, rooms, connected]);

  const refreshMemory = useCallback(async (q: string, scope: string) => {
    try { setMemory(await client.searchMemory(q, scope)); }
    catch (err) { const e = err as { message?: string; errorId?: string }; toast(e.message ?? 'Pencarian memori gagal.', 'error', e.errorId); }
  }, [client, toast]);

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
    agents, upsertAgent, removeAgent, rooms, messages, tasks, memory, knowledge, approvals, usage,
    devices, deviceExecs, refreshDevices, refreshDeviceExecs, upsertDeviceExec,
    activeRoomId, setActiveRoomId, view, setView, selectedAgentId, openAgent, rightTab, setRightTab,
    rightOpen, setRightOpen, selectedTaskId, setSelectedTaskId,
    theme, setTheme, toasts, toast, dismissToast, queuedCount,
    sendMessage, inviteAgentToRoom, removeAgentFromRoom, updateRoomHopLimit, refreshMemory, refreshTask, meId, me, myRole, activeWorkspaceName,
    switchWorkspace, logout, setMe, refreshMe, resendVerification, agentById,
  }), [client, connection, setConnection, connected, online, loading, loadError, loadAll, agents, upsertAgent, removeAgent, rooms, messages, tasks, memory, knowledge, approvals, usage, devices, deviceExecs, refreshDevices, refreshDeviceExecs, upsertDeviceExec, activeRoomId, setActiveRoomId, view, selectedAgentId, rightTab, rightOpen, selectedTaskId, theme, setTheme, toasts, toast, dismissToast, queuedCount, sendMessage, inviteAgentToRoom, removeAgentFromRoom, updateRoomHopLimit, refreshMemory, refreshTask, meId, me, myRole, activeWorkspaceName, switchWorkspace, logout, setMe, refreshMe, resendVerification, agentById]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
