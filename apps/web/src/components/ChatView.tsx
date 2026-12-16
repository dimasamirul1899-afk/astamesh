import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, Loader2, MessagesSquare } from 'lucide-react';
import { useStore } from '../lib/store';
import { MessageItem, PassGroupLine, isPassMessage } from './MessageItem';
import { Composer } from './Composer';
import { ApprovalCard } from './ApprovalCard';
import { Button, EmptyState, SkeletonRows, agentColor } from './ui';
import type { Message } from '../lib/types';

const WINDOW = 60;

export function ChatView() {
  const s = useStore();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [stick, setStick] = useState(true);
  const [shown, setShown] = useState(WINDOW);
  const roomId = s.activeRoomId;

  const roomMessages = useMemo(
    () => s.messages.filter((m) => m.roomId === roomId).sort((a, b) => a.seq - b.seq),
    [s.messages, roomId],
  );
  const visible = roomMessages.slice(-shown);
  // Gabungkan [PASS] beruntun menjadi satu baris ringkas.
  const renderItems = useMemo(() => {
    const items: ({ type: 'message'; m: Message } | { type: 'pass'; ms: Message[] })[] = [];
    for (const m of visible) {
      if (isPassMessage(m, s.meId)) {
        const last = items[items.length - 1];
        if (last?.type === 'pass') last.ms.push(m);
        else items.push({ type: 'pass', ms: [m] });
      } else {
        items.push({ type: 'message', m });
      }
    }
    return items;
  }, [visible, s.meId]);
  const hopByMessage = useMemo(() => {
    const map = new Map<string, number>();
    let hop = 0;
    for (const m of roomMessages) {
      if (m.kind === 'handoff') map.set(m.id, ++hop);
    }
    return map;
  }, [roomMessages]);
  const pendingApprovals = s.approvals.filter((a) => a.roomId === roomId && a.status === 'pending');
  const workingAgents = s.agents.filter(
    (a) => (a.aiState === 'thinking' || a.aiState === 'tool-calling') && s.rooms.find((r) => r.id === roomId)?.memberIds.includes(a.id),
  );

  useEffect(() => { setShown(WINDOW); setStick(true); }, [roomId]);

  // B05: tombol muat lama mengambil halaman server berikutnya dan
  // mempertahankan posisi gulir setelah pesan lama disisipkan di atas.
  const [loadingOlder, setLoadingOlder] = useState(false);
  const loadOlder = async () => {
    if (!roomId || loadingOlder) return;
    const el = scrollRef.current;
    const prevHeight = el?.scrollHeight ?? 0;
    const prevTop = el?.scrollTop ?? 0;
    setLoadingOlder(true);
    try {
      if (roomMessages.length > shown) {
        setShown((v) => v + WINDOW);
      } else {
        await s.loadOlderMessages(roomId);
        setShown((v) => v + WINDOW);
      }
      requestAnimationFrame(() => {
        const node = scrollRef.current;
        if (node) node.scrollTop = prevTop + (node.scrollHeight - prevHeight);
      });
    } finally {
      setLoadingOlder(false);
    }
  };

  useEffect(() => {
    const el = scrollRef.current;
    if (el && stick) el.scrollTop = el.scrollHeight;
  }, [roomMessages.length, visible.length, stick]);

  // Ikuti streaming hanya bila menempel di bawah
  const lastText = roomMessages[roomMessages.length - 1]?.text;
  useEffect(() => {
    const el = scrollRef.current;
    if (el && stick) el.scrollTop = el.scrollHeight;
  }, [lastText, stick]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    setStick(el.scrollHeight - el.scrollTop - el.clientHeight < 120);
  };

  const handoff = (m: Message) => {
    s.setRightTab('agent');
    s.setRightOpen(true);
    s.toast('Pilih agent tujuan di panel kanan untuk meneruskan pesan ini.', 'info');
    void m;
  };

  if (s.loading) {
    return (
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex-1 px-4 py-6 sm:px-6 lg:px-8"><div className="chat-column"><SkeletonRows rows={6} /></div></div>
        <Composer />
      </div>
    );
  }

  return (
    <div className="relative flex min-w-0 flex-1 flex-col">
      <div ref={scrollRef} onScroll={onScroll} className="scroll-area flex-1 overflow-y-auto" role="log" aria-label="Riwayat pesan room">
        <div className="chat-column flex flex-col gap-5 px-4 py-5 sm:px-6 lg:px-8">
          {roomMessages.length === 0 ? (
            <EmptyState
              title="Room ini masih kosong"
              body="Kirim pesan pertama untuk memulai. Sebut agent dengan @ agar agent tertentu yang menjawab, atau biarkan router memilih."
              action={<Button variant="primary" onClick={() => document.getElementById('composer')?.focus()}>Tulis pesan pertama</Button>}
            />
          ) : (
            <>
              {(roomMessages.length > shown || (roomId && s.hasOlderMessages(roomId))) && (
                <div className="text-center">
                  <Button variant="ghost" size="sm" disabled={loadingOlder} onClick={() => void loadOlder()}>
                    {loadingOlder ? 'Memuat…' : 'Muat pesan lebih lama'}
                  </Button>
                </div>
              )}
              {renderItems.map((item) => item.type === 'pass'
                ? <PassGroupLine key={item.ms[0].id} messages={item.ms} />
                : <MessageItem key={item.m.id} message={item.m} onHandoff={handoff} hop={hopByMessage.get(item.m.id)} />)}
              {pendingApprovals.map((a) => <ApprovalCard key={a.id} approval={a} />)}
              {workingAgents.map((a) => (
                <p
                  key={a.id}
                  className="flex items-center gap-2 border-l-2 pl-3 font-body text-body-sm text-on-surface-variant"
                  style={{ borderColor: agentColor(a) }}
                  role="status"
                >
                  <Loader2 size={14} className="animate-spin" style={{ color: agentColor(a) }} aria-hidden />
                  {a.displayName} sedang bekerja{a.currentTask ? `: ${a.currentTask.toLowerCase()}` : ''}…
                </p>
              ))}
            </>
          )}
        </div>
      </div>

      {!stick && (
        <button
          type="button"
          onClick={() => { const el = scrollRef.current; if (el) el.scrollTop = el.scrollHeight; setStick(true); }}
          className="pop-enter absolute right-5 bottom-32 z-10 inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-full border border-outline-variant bg-surface px-3.5 font-label text-label-lg text-on-surface shadow-overlay hover:bg-surface-container"
        >
          <ArrowDown size={15} aria-hidden /> Ke pesan terbaru
        </button>
      )}

      <Composer />
      <span className="sr-only"><MessagesSquare size={1} /> Area chat room aktif</span>
    </div>
  );
}
