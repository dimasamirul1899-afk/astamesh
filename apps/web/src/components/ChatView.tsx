import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, Loader2, MessagesSquare } from 'lucide-react';
import { useStore } from '../lib/store';
import { computeWindow, isNearBottom, shouldFollowToBottom } from '../lib/scroll';
import { computeGroupFlags } from '../lib/chat-groups';
import { MessageItem, PassGroupLine, TraceGroup, isPassMessage } from './MessageItem';
import { Composer } from './Composer';
import { ApprovalCard } from './ApprovalCard';
import { Button, EmptyState, SkeletonRows, agentColor } from './ui';
import type { Message } from '../lib/types';

const WINDOW = 60;
/** Estimasi tinggi item sebelum terukur (termasuk padding bawah 20px). */
const ESTIMATE: Record<string, number> = { message: 116, pass: 48, traces: 56 };

export function ChatView() {
  const s = useStore();
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [stick, setStickState] = useState(true);
  const stickRef = useRef(true);
  const setStick = (v: boolean) => { stickRef.current = v; setStickState(v); };
  const positionedRoomRef = useRef<string | null>(null);
  const [shown, setShown] = useState(WINDOW);
  const roomId = s.activeRoomId;
  // Virtualisasi: tinggi terukur per item + posisi gulir terakhir.
  const [heights, setHeights] = useState<ReadonlyMap<string, number>>(new Map());
  const heightsRef = useRef(heights);
  heightsRef.current = heights;
  const [viewport, setViewport] = useState({ scrollTop: 0, height: 0 });
  const scrollRafRef = useRef(0);
  const measure = useCallback((key: string) => (el: HTMLDivElement | null) => {
    if (!el) return;
    const h = el.offsetHeight;
    if (h > 0 && Math.abs((heightsRef.current.get(key) ?? 0) - h) > 1) {
      setHeights((prev) => {
        const next = new Map(prev);
        next.set(key, h);
        return next;
      });
    }
  }, []);

  const room = s.rooms.find((r) => r.id === roomId);
  const isDm = room?.kind === 'dm';
  const roomMessages = useMemo(
    () => s.messages.filter((m) => m.roomId === roomId).sort((a, b) => a.seq - b.seq),
    [s.messages, roomId],
  );
  const visible = roomMessages.slice(-shown);
  // Gabungkan [PASS] beruntun menjadi satu baris ringkas.
  const renderItems = useMemo(() => {
    const items: ({ type: 'message'; m: Message } | { type: 'pass'; ms: Message[] } | { type: 'traces'; ms: Message[] })[] = [];
    for (const m of visible) {
      if (isPassMessage(m, s.meId)) {
        const last = items[items.length - 1];
        if (last?.type === 'pass') last.ms.push(m);
        else items.push({ type: 'pass', ms: [m] });
      } else if (m.kind === 'tool_trace') {
        // Jejak alat berurutan dari agent yang sama dilipat jadi satu
        // tombol aktivitas agar pesan asli tidak tertimbun log.
        const last = items[items.length - 1];
        if (last?.type === 'traces' && last.ms[0].senderId === m.senderId) last.ms.push(m);
        else items.push({ type: 'traces', ms: [m] });
      } else {
        items.push({ type: 'message', m });
      }
    }
    return items;
  }, [visible, s.meId]);
  const itemKey = (item: (typeof renderItems)[number]) => (item.type === 'message' ? item.m.id : item.ms[0].id);
  const itemHeights = useMemo(
    () => renderItems.map((item) => heights.get(itemKey(item)) ?? ESTIMATE[item.type]),
    [renderItems, heights],
  );
  const win = computeWindow({
    heights: itemHeights,
    scrollTop: viewport.scrollTop,
    viewportHeight: viewport.height,
    stick,
  });
  const windowItems = renderItems.slice(win.start, win.end);

  // Kompensasi jangkar: bila tinggi item di atas jendela berubah setelah
  // terukur, geser scrollTop sebesar selisihnya agar posisi baca stabil.
  const prevHeightsRef = useRef<readonly number[]>([]);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const prev = prevHeightsRef.current;
    if (el && prev.length === itemHeights.length && !stickRef.current) {
      let delta = 0;
      for (let i = 0; i < win.start; i++) delta += itemHeights[i] - (prev[i] ?? itemHeights[i]);
      if (delta !== 0) el.scrollTop += delta;
    }
    prevHeightsRef.current = itemHeights;
  }, [itemHeights, win.start]);

  const hopByMessage = useMemo(() => {
    const map = new Map<string, number>();
    let hop = 0;
    for (const m of roomMessages) {
      if (m.kind === 'handoff') map.set(m.id, ++hop);
    }
    return map;
  }, [roomMessages]);
  // Bendera grup gelembung (awal/akhir grup + pemisah tanggal) dari
  // daftar penuh ruang, bukan hanya jendela yang sedang dirender.
  const groupFlags = useMemo(() => computeGroupFlags(roomMessages), [roomMessages]);
  const pendingApprovals = s.approvals.filter((a) => a.roomId === roomId && a.status === 'pending');
  const workingAgents = s.agents.filter(
    (a) => (a.aiState === 'thinking' || a.aiState === 'tool-calling') && s.rooms.find((r) => r.id === roomId)?.memberIds.includes(a.id),
  );

  // Pindah ruang: mulai lagi dari jendela terbaru dan menempel di bawah.
  // Layout effect agar render ulang terjadi sebelum paint (tanpa lompatan).
  useLayoutEffect(() => { setShown(WINDOW); setStick(true); }, [roomId]);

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

  // Posisikan ke pesan terbaru sebelum paint: saat ruang dibuka/diganti
  // (roomChanged) selalu ke bawah; sesudahnya hanya bila menempel di bawah.
  // roomId wajib jadi dependensi — tanpa itu, pindah ruang dengan jumlah
  // pesan sama tidak pernah menggulir ulang dan tampilan mendarat di atas.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const roomChanged = positionedRoomRef.current !== roomId;
    if (shouldFollowToBottom({ stick: stickRef.current, roomChanged })) {
      el.scrollTop = el.scrollHeight;
    }
    positionedRoomRef.current = roomId;
  }, [roomId, roomMessages.length, visible.length, s.loading]);

  // Kiriman dari composer ini selalu dibawa ke bawah (pesan masuk dari
  // agent/perangkat lain tidak menarik tampilan yang sedang membaca lama).
  useEffect(() => {
    const onOwnSend = () => {
      setStick(true);
      const el = scrollRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    };
    window.addEventListener('astamesh:own-send', onOwnSend);
    return () => window.removeEventListener('astamesh:own-send', onOwnSend);
  }, []);

  // Tinggi konten berubah belakangan (halaman awal tiba, gambar/markdown
  // selesai render): tetap di bawah selama menempel. Saat pengguna
  // membaca pesan lama (tidak menempel) ini tidak menarik tampilan, dan
  // loadOlder mempertahankan posisinya sendiri lewat rAF.
  useEffect(() => {
    const content = contentRef.current;
    if (!content || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      const el = scrollRef.current;
      if (el && stickRef.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(content);
    return () => ro.disconnect();
  }, [s.loading]);

  // Ikuti streaming hanya bila menempel di bawah
  const lastText = roomMessages[roomMessages.length - 1]?.text;
  useEffect(() => {
    const el = scrollRef.current;
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
  }, [lastText]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    setStick(isNearBottom(el));
    if (!scrollRafRef.current) {
      scrollRafRef.current = requestAnimationFrame(() => {
        scrollRafRef.current = 0;
        const node = scrollRef.current;
        if (node) setViewport({ scrollTop: node.scrollTop, height: node.clientHeight });
      });
    }
  };

  // Ukuran viewport awal + saat berubah (rotasi/resize).
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    setViewport({ scrollTop: el.scrollTop, height: el.clientHeight });
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      const node = scrollRef.current;
      if (node) setViewport({ scrollTop: node.scrollTop, height: node.clientHeight });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [s.loading]);

  const handoff = (m: Message) => {
    if (!roomId) return;
    s.openHandoffDialog({ roomId, sourceMessageId: m.id });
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
      {isDm && (
        <p className="border-b border-outline-variant bg-surface-container px-4 py-2 text-center font-body text-body-sm text-on-surface-variant" role="note">
          Chat pribadi antar pengguna — agent tidak ikut di ruang ini
          {room?.dmCanSend === false && <> · Kalian tidak lagi berteman, riwayat tetap bisa dibaca.</>}
        </p>
      )}
      <div ref={scrollRef} onScroll={onScroll} className="scroll-area flex-1 overflow-y-auto" role="log" aria-label="Riwayat pesan room">
        <div ref={contentRef} className="chat-column flex flex-col px-4 py-5 sm:px-6 lg:px-8">
          {!room ? (
            <EmptyState
              title="Belum ada ruang"
              body="Workspace ini belum punya ruang. Buat ruang baru lewat tombol Ruang baru di sidebar kiri untuk mulai mengobrol dengan agent."
            />
          ) : roomMessages.length === 0 ? (
            isDm ? (
              <EmptyState
                title="Mulai percakapan"
                body="Kirim pesan pertama ke temanmu. Hanya kalian berdua yang bisa membaca ruang ini."
                action={room?.dmCanSend === false ? undefined : <Button variant="primary" onClick={() => document.getElementById('composer')?.focus()}>Tulis pesan pertama</Button>}
              />
            ) : (
              <EmptyState
                title="Room ini masih kosong"
                body="Kirim pesan pertama untuk memulai. Sebut agent dengan @ agar agent tertentu yang menjawab, atau biarkan router memilih."
                action={<Button variant="primary" onClick={() => document.getElementById('composer')?.focus()}>Tulis pesan pertama</Button>}
              />
            )
          ) : (
            <>
              {(roomMessages.length > shown || (roomId && s.hasOlderMessages(roomId))) && (
                <div className="pb-5 text-center">
                  <Button variant="ghost" size="sm" disabled={loadingOlder} onClick={() => void loadOlder()}>
                    {loadingOlder ? 'Memuat…' : 'Muat pesan lebih lama'}
                  </Button>
                </div>
              )}
              {win.topSpacer > 0 && <div style={{ height: win.topSpacer }} aria-hidden />}
              {windowItems.map((item) => {
                const flags = item.type === 'message' ? groupFlags.get(item.m.id) : undefined;
                // Jarak dalam grup rapat; antar grup lega.
                const pad = item.type === 'message' && flags && !flags.groupEnd ? 'pb-1.5' : 'pb-5';
                return (
                  <div key={itemKey(item)} ref={measure(itemKey(item))} className={pad}>
                    {flags?.dateSeparator && (
                      <div className="flex items-center gap-3 pb-4" role="separator" aria-label={flags.dateSeparator}>
                        <span className="h-px flex-1 bg-outline-variant" aria-hidden />
                        <span className="rounded-full bg-surface-container px-3 py-1 font-label text-label-sm text-on-surface-variant">{flags.dateSeparator}</span>
                        <span className="h-px flex-1 bg-outline-variant" aria-hidden />
                      </div>
                    )}
                    {item.type === 'pass'
                      ? <PassGroupLine messages={item.ms} />
                      : item.type === 'traces'
                        ? <TraceGroup traces={item.ms.flatMap((m) => m.toolTraces ?? [])} color={agentColor(s.agentById(item.ms[0].senderId))} />
                        : <MessageItem message={item.m} onHandoff={handoff} hop={hopByMessage.get(item.m.id)} groupStart={flags?.groupStart ?? true} groupEnd={flags?.groupEnd ?? true} />}
                  </div>
                );
              })}
              {win.bottomSpacer > 0 && <div style={{ height: win.bottomSpacer }} aria-hidden />}
              {pendingApprovals.map((a) => <div key={a.id} className="pb-5"><ApprovalCard approval={a} /></div>)}
              {workingAgents.map((a) => (
                <p
                  key={a.id}
                  className="flex items-center gap-2 border-l-2 pb-5 pl-3 font-body text-body-sm text-on-surface-variant"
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
