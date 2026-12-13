import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, MessagesSquare } from 'lucide-react';
import { useStore } from '../lib/store';
import { MessageItem } from './MessageItem';
import { Composer } from './Composer';
import { ApprovalCard } from './ApprovalCard';
import { Button, EmptyState, SkeletonRows } from './ui';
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
  const pendingApprovals = s.approvals.filter((a) => a.roomId === roomId && a.status === 'pending');
  const workingAgents = s.agents.filter(
    (a) => (a.aiState === 'thinking' || a.aiState === 'tool-calling') && s.rooms.find((r) => r.id === roomId)?.memberIds.includes(a.id),
  );

  useEffect(() => { setShown(WINDOW); setStick(true); }, [roomId]);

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
      <div className="flex min-w-0 flex-1 flex-col bg-canvas">
        <div className="flex-1 px-4 py-6"><div className="mx-auto max-w-[820px]"><SkeletonRows rows={6} /></div></div>
        <Composer />
      </div>
    );
  }

  return (
    <div className="relative flex min-w-0 flex-1 flex-col bg-canvas">
      <div ref={scrollRef} onScroll={onScroll} className="scroll-area flex-1 overflow-y-auto" role="log" aria-label="Riwayat pesan room">
        <div className="mx-auto max-w-[820px] space-y-5 px-4 py-6 sm:px-6">
          {roomMessages.length === 0 ? (
            <EmptyState
              title="Room ini masih kosong"
              body="Kirim pesan pertama untuk memulai. Sebut agent dengan @ agar agent tertentu yang menjawab, atau biarkan router memilih."
              action={<Button variant="primary" onClick={() => document.getElementById('composer')?.focus()}>Tulis pesan pertama</Button>}
            />
          ) : (
            <>
              {roomMessages.length > shown && (
                <div className="text-center">
                  <Button variant="ghost" size="sm" onClick={() => setShown((v) => v + WINDOW)}>
                    Muat {Math.min(WINDOW, roomMessages.length - shown)} pesan lebih lama
                  </Button>
                </div>
              )}
              {visible.map((m) => <MessageItem key={m.id} message={m} onHandoff={handoff} />)}
              {pendingApprovals.map((a) => <ApprovalCard key={a.id} approval={a} />)}
              {workingAgents.map((a) => (
                <p key={a.id} className="flex items-center gap-2 pl-3 text-sm text-ink-2" role="status">
                  <span className="pulse-dot inline-block h-2 w-2 rounded-full" style={{ background: `oklch(62% 0.1 ${a.hue})` }} aria-hidden />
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
          className="pop-enter absolute right-5 bottom-32 z-10 inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-full bg-overlay px-3.5 text-sm font-medium shadow-overlay hover:bg-hover"
        >
          <ArrowDown size={15} aria-hidden /> Ke pesan terbaru
        </button>
      )}

      <Composer />
      <span className="sr-only"><MessagesSquare size={1} /> Area chat room aktif</span>
    </div>
  );
}
