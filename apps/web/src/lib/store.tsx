import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createClient, loadConnection, saveConnection, type AstaClient, type ConnectionConfig } from './api';
import type { Agent, Approval, ContextItem, KnowledgeItem, Message, Room, StreamEvent, Task, UsageSummary } from './types';

export type View = 'chat' | 'tasks' | 'memory' | 'agents' | 'settings';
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
  rooms: Room[];
  messages: Message[];
  tasks: Task[];
  memory: ContextItem[];
  knowledge: KnowledgeItem[];
  approvals: Approval[];
  usage: UsageSummary | null;
  activeRoomId: string | null;
  setActiveRoomId: (id: string) => void;
  view: View;
  setView: (v: View) => void;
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
  refreshMemory: (q: string, scope: string) => Promise<void>;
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
  const [activeRoomId, setActiveRoomIdState] = useState<string | null>(null);
  const [view, setView] = useState<View>('chat');
  const [rightTab, setRightTab] = useState<'agent' | 'tugas' | 'memori'>('agent');
  const [rightOpen, setRightOpen] = useState(() => typeof window !== 'undefined' && window.innerWidth >= 1280);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [theme, setThemeState] = useState<ThemePref>(() => (localStorage.getItem('astamesh.theme') as ThemePref) || 'system');
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [queuedCount, setQueuedCount] = useState(0);
  const queueRef = useRef<{ roomId: string; text: string }[]>([]);
  const activeRoomRef = useRef<string | null>(null);
  activeRoomRef.current = activeRoomId;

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

  const handleEvent = useCallback((e: StreamEvent) => {
    switch (e.type) {
      case 'message.created':
        setMessages((ms) => (ms.some((m) => m.id === e.message.id) ? ms : [...ms, e.message]));
        break;
      case 'message.delta':
        setMessages((ms) => ms.map((m) => (m.id === e.messageId ? { ...m, text: m.text + e.delta, streaming: true } : m)));
        break;
      case 'message.done':
        setMessages((ms) => ms.map((m) => (m.id === e.messageId ? { ...m, streaming: false } : m)));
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
        setAgents((as) => as.map((a) => (a.id === e.agentId ? { ...a, status: e.status, aiState: e.aiState, currentTask: e.currentTask } : a)));
        break;
      case 'task.updated':
        setTasks((ts) => ts.map((t) => (t.id === e.task.id ? e.task : t)));
        break;
      case 'approval.requested':
        setApprovals((as) => [e.approval, ...as]);
        break;
      case 'memory.written':
        setMemory((ms) => [e.item, ...ms]);
        break;
      case 'presence':
        setOnline(e.online);
        break;
    }
  }, []);

  const loadAll = useCallback(async (c: AstaClient) => {
    setLoading(true);
    setLoadError(null);
    try {
      const [ag, rm, tk, mem, kn, ap, us] = await Promise.all([
        c.listAgents(), c.listRooms(), c.listTasks(), c.searchMemory(''), c.listKnowledge(), c.listApprovals(), c.usage(),
      ]);
      setAgents(ag); setRooms(rm); setTasks(tk); setMemory(mem); setKnowledge(kn); setApprovals(ap); setUsage(us);
      const first = rm[1]?.id ?? rm[0]?.id ?? null;
      setActiveRoomIdState(first);
      if (first) {
        const all: Message[] = [];
        for (const r of rm) all.push(...(await c.listMessages(r.id)));
        setMessages(all.sort((a, b) => a.seq - b.seq));
      }
      setConnected(true);
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      setLoadError({ message: e.message ?? 'Gagal memuat data dari engine.', errorId: e.errorId ?? 'ERR-LOAD' });
      setConnected(false);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const unsub = client.subscribe(handleEvent);
    void loadAll(client);
    return unsub;
  }, [client, handleEvent, loadAll]);

  const setConnection = useCallback((c: ConnectionConfig) => {
    saveConnection(c);
    setConnectionState(c);
    setClient(createClient(c));
  }, []);

  const setActiveRoomId = useCallback((id: string) => {
    setActiveRoomIdState(id);
    setRooms((rs) => rs.map((r) => (r.id === id ? { ...r, unread: 0 } : r)));
    setView('chat');
  }, []);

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

  // Kirim ulang antrean saat kembali online
  useEffect(() => {
    if (!online || queueRef.current.length === 0) return;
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
  }, [online, client, toast]);

  const refreshMemory = useCallback(async (q: string, scope: string) => {
    try { setMemory(await client.searchMemory(q, scope)); }
    catch (err) { const e = err as { message?: string; errorId?: string }; toast(e.message ?? 'Pencarian memori gagal.', 'error', e.errorId); }
  }, [client, toast]);

  const agentById = useCallback((id: string) => agents.find((a) => a.id === id), [agents]);

  const value = useMemo<Store>(() => ({
    client, connection, setConnection, connected, online, loading, loadError,
    retryLoad: () => void loadAll(client),
    agents, rooms, messages, tasks, memory, knowledge, approvals, usage,
    activeRoomId, setActiveRoomId, view, setView, rightTab, setRightTab,
    rightOpen, setRightOpen, selectedTaskId, setSelectedTaskId,
    theme, setTheme, toasts, toast, dismissToast, queuedCount,
    sendMessage, refreshMemory, agentById,
  }), [client, connection, setConnection, connected, online, loading, loadError, loadAll, agents, rooms, messages, tasks, memory, knowledge, approvals, usage, activeRoomId, setActiveRoomId, view, rightTab, rightOpen, selectedTaskId, theme, setTheme, toasts, toast, dismissToast, queuedCount, sendMessage, refreshMemory, agentById]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
