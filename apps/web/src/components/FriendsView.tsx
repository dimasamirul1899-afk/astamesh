import { useCallback, useEffect, useState } from 'react';
import { Ban, Check, Loader2, MessageSquare, Trash2, UserPlus, Users, X } from 'lucide-react';
import { useStore } from '../lib/store';
import type { FriendEntry, FriendsList } from '../lib/api';
import { friendsCopy } from '../lib/friends-i18n';
import { fmtRelative } from '../lib/format';
import { Button, Chip, EmptyState, Field, inputCls } from './ui';

const t = friendsCopy('id');

export function presenceLabel(entry: FriendEntry): string {
  if (entry.presence === 'online') return t.online;
  return entry.lastActiveAt ? `${t.lastActive} ${fmtRelative(entry.lastActiveAt)}` : t.neverActive;
}

function InitialAvatar({ name }: { name: string }) {
  return (
    <span
      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary-container font-label text-label-lg text-on-primary-container"
      aria-hidden
    >
      {name.trim().charAt(0).toUpperCase() || '?'}
    </span>
  );
}

export function FriendRow({
  entry,
  busy,
  confirm,
  onChat,
  onRemove,
  onBlock,
  onConfirm,
  onCancelConfirm,
}: {
  entry: FriendEntry;
  busy: boolean;
  confirm: 'remove' | 'block' | null;
  onChat: () => void;
  onRemove: () => void;
  onBlock: () => void;
  onConfirm: () => void;
  onCancelConfirm: () => void;
}) {
  return (
    <li className="glass-card rounded-lg p-3">
      <div className="flex flex-wrap items-center gap-3">
        <InitialAvatar name={entry.name} />
        <div className="min-w-0 flex-1">
          <p className="truncate font-label text-label-lg text-on-surface">{entry.name}</p>
          <p className="flex items-center gap-1.5 font-body text-body-sm text-on-surface-variant">
            <span
              className={entry.presence === 'online' ? 'h-2 w-2 rounded-full bg-success' : 'h-2 w-2 rounded-full bg-outline'}
              aria-hidden
            />
            {presenceLabel(entry)}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button variant="primary" size="sm" disabled={busy} onClick={onChat}>
            <MessageSquare size={14} aria-hidden /> {t.chat}
          </Button>
          <Button variant="ghost" size="sm" disabled={busy} onClick={onRemove}>
            <Trash2 size={14} aria-hidden /> {t.remove}
          </Button>
          <Button variant="ghost" size="sm" disabled={busy} onClick={onBlock}>
            <Ban size={14} aria-hidden /> {t.block}
          </Button>
        </div>
      </div>
      {confirm && (
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-md bg-surface-container px-3 py-2" role="alert">
          <p className="flex-1 font-body text-body-sm text-on-surface">
            {confirm === 'remove' ? t.confirmRemove : t.confirmBlock}
          </p>
          <Button variant="danger" size="sm" disabled={busy} onClick={onConfirm}>{t.confirmYes}</Button>
          <Button variant="ghost" size="sm" disabled={busy} onClick={onCancelConfirm}>{t.confirmNo}</Button>
        </div>
      )}
    </li>
  );
}

export function RequestsPanel({
  incoming,
  outgoing,
  busyId,
  onAccept,
  onDecline,
  onCancel,
}: {
  incoming: FriendEntry[];
  outgoing: FriendEntry[];
  busyId: string | null;
  onAccept: (e: FriendEntry) => void;
  onDecline: (e: FriendEntry) => void;
  onCancel: (e: FriendEntry) => void;
}) {
  return (
    <div className="space-y-5">
      <section aria-label={t.incoming}>
        <h3 className="mb-2 font-label text-label-lg text-on-surface">{t.incoming}</h3>
        {incoming.length === 0 ? (
          <p className="font-body text-body-sm text-on-surface-variant">{t.emptyIncoming}</p>
        ) : (
          <ul className="space-y-2">
            {incoming.map((e) => (
              <li key={e.friendshipId} className="glass-card flex flex-wrap items-center gap-3 rounded-lg p-3">
                <InitialAvatar name={e.name} />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-label text-label-lg text-on-surface">{e.name}</p>
                  <p className="font-body text-body-sm text-on-surface-variant">{presenceLabel(e)}</p>
                </div>
                <Button variant="primary" size="sm" disabled={busyId === e.friendshipId} onClick={() => onAccept(e)}>
                  <Check size={14} aria-hidden /> {t.accept}
                </Button>
                <Button variant="ghost" size="sm" disabled={busyId === e.friendshipId} onClick={() => onDecline(e)}>
                  <X size={14} aria-hidden /> {t.decline}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-label={t.outgoing}>
        <h3 className="mb-2 font-label text-label-lg text-on-surface">{t.outgoing}</h3>
        {outgoing.length === 0 ? (
          <p className="font-body text-body-sm text-on-surface-variant">{t.emptyOutgoing}</p>
        ) : (
          <ul className="space-y-2">
            {outgoing.map((e) => (
              <li key={e.friendshipId} className="glass-card flex flex-wrap items-center gap-3 rounded-lg p-3">
                <InitialAvatar name={e.name} />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-label text-label-lg text-on-surface">{e.name}</p>
                  <p className="font-body text-body-sm text-on-surface-variant">{presenceLabel(e)}</p>
                </div>
                <Chip tone="neutral">{t.waiting}</Chip>
                <Button variant="ghost" size="sm" disabled={busyId === e.friendshipId} onClick={() => onCancel(e)}>
                  {t.cancelRequest}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

export function FriendsView() {
  const s = useStore();
  const [data, setData] = useState<FriendsList | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tab, setTab] = useState<'friends' | 'requests'>('friends');
  const [email, setEmail] = useState('');
  const [formBusy, setFormBusy] = useState(false);
  const [formResult, setFormResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ id: string; action: 'remove' | 'block' } | null>(null);

  const refresh = useCallback(async () => {
    try {
      setData(await s.client.listFriends());
      setLoadError(null);
    } catch (err) {
      setLoadError((err as Error).message ?? t.loadFailed);
    }
  }, [s.client]);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), 30_000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const submitRequest = async () => {
    if (!email.trim() || formBusy) return;
    setFormBusy(true);
    setFormResult(null);
    try {
      await s.client.requestFriend(email.trim());
      setFormResult({ ok: true, text: t.requestSent });
      setEmail('');
      await refresh();
      window.dispatchEvent(new CustomEvent('astamesh:friends-changed'));
    } catch (err) {
      // Pesan server jujur: 404 tidak ditemukan, 409 sudah ada/sudah
      // berteman, 403 generik — tampilkan apa adanya.
      setFormResult({ ok: false, text: (err as Error).message ?? t.loadFailed });
    } finally {
      setFormBusy(false);
    }
  };

  const act = async (id: string, fn: () => Promise<unknown>, okMsg?: string) => {
    setBusyId(id);
    try {
      await fn();
      setConfirm(null);
      await refresh();
      window.dispatchEvent(new CustomEvent('astamesh:friends-changed'));
      if (okMsg) s.toast(okMsg, 'success');
    } catch (err) {
      s.toast((err as Error).message ?? t.loadFailed, 'error');
    } finally {
      setBusyId(null);
    }
  };

  const openChat = async (entry: FriendEntry) => {
    setBusyId(entry.friendshipId);
    try {
      const room = await s.client.openDmRoom(entry.friendshipId);
      s.upsertRoom(room);
      s.setActiveRoomId(room.id);
    } catch (err) {
      s.toast((err as Error).message ?? t.loadFailed, 'error');
    } finally {
      setBusyId(null);
    }
  };

  const incomingCount = data?.incoming.length ?? 0;

  return (
    <main className="scroll-area flex-1 overflow-y-auto p-4 md:p-6">
      <div className="mx-auto max-w-3xl space-y-6">
        <header>
          <p className="font-label text-label-sm text-primary">Pengguna</p>
          <h1 className="font-title text-title-lg text-on-surface">{t.title}</h1>
          <p className="mt-1 max-w-2xl font-body text-body-md text-on-surface-variant">{t.subtitle}</p>
        </header>

        <section className="glass-panel rounded-xl p-4" aria-label={t.addTitle}>
          <h2 className="flex items-center gap-2 font-title text-title-md text-on-surface">
            <UserPlus size={16} aria-hidden /> {t.addTitle}
          </h2>
          <form
            className="mt-3 flex flex-wrap items-end gap-2"
            onSubmit={(e) => { e.preventDefault(); void submitRequest(); }}
          >
            <div className="min-w-56 flex-1">
              <Field label={t.emailLabel}>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder={t.emailPlaceholder}
                  className={inputCls}
                  autoComplete="email"
                />
              </Field>
            </div>
            <Button type="submit" variant="primary" disabled={formBusy || !email.trim()}>
              {formBusy ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <UserPlus size={14} aria-hidden />}
              {formBusy ? t.sending : t.sendRequest}
            </Button>
          </form>
          {formResult && (
            <p className={formResult.ok ? 'mt-2 font-body text-body-sm text-primary' : 'mt-2 font-body text-body-sm text-error'} role="status">
              {formResult.text}
            </p>
          )}
        </section>

        <div className="flex gap-1" role="tablist" aria-label={t.title}>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'friends'}
            onClick={() => setTab('friends')}
            className={tab === 'friends'
              ? 'flex cursor-pointer items-center gap-1.5 rounded-sm bg-primary-container px-3 py-2 font-label text-label-lg text-on-primary-container max-md:min-h-11'
              : 'flex cursor-pointer items-center gap-1.5 rounded-sm px-3 py-2 font-body text-body-sm text-on-surface-variant hover:bg-surface-container max-md:min-h-11'}
          >
            <Users size={15} aria-hidden /> {t.tabFriends}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'requests'}
            onClick={() => setTab('requests')}
            className={tab === 'requests'
              ? 'flex cursor-pointer items-center gap-1.5 rounded-sm bg-primary-container px-3 py-2 font-label text-label-lg text-on-primary-container max-md:min-h-11'
              : 'flex cursor-pointer items-center gap-1.5 rounded-sm px-3 py-2 font-body text-body-sm text-on-surface-variant hover:bg-surface-container max-md:min-h-11'}
          >
            <UserPlus size={15} aria-hidden /> {t.tabRequests}
            {incomingCount > 0 && (
              <span className="rounded-full bg-primary px-1.5 font-mono text-mono-sm text-on-primary tnum" aria-label={`${incomingCount} permintaan masuk`}>
                {incomingCount}
              </span>
            )}
          </button>
        </div>

        {loadError && !data ? (
          <EmptyState title={t.loadFailed} body={loadError} action={<Button variant="primary" onClick={() => void refresh()}>Coba lagi</Button>} />
        ) : !data ? (
          <p className="flex items-center gap-2 font-body text-body-sm text-on-surface-variant" role="status">
            <Loader2 size={14} className="animate-spin" aria-hidden /> Memuat…
          </p>
        ) : tab === 'friends' ? (
          data.friends.length === 0 ? (
            <EmptyState title={t.tabFriends} body={t.emptyFriends} />
          ) : (
            <ul className="space-y-2">
              {data.friends.map((entry) => (
                <FriendRow
                  key={entry.friendshipId}
                  entry={entry}
                  busy={busyId === entry.friendshipId}
                  confirm={confirm?.id === entry.friendshipId ? confirm.action : null}
                  onChat={() => void openChat(entry)}
                  onRemove={() => setConfirm({ id: entry.friendshipId, action: 'remove' })}
                  onBlock={() => setConfirm({ id: entry.friendshipId, action: 'block' })}
                  onConfirm={() => void act(
                    entry.friendshipId,
                    () => (confirm?.action === 'block' ? s.client.blockFriend(entry.friendshipId) : s.client.removeFriend(entry.friendshipId)),
                    confirm?.action === 'block' ? t.blocked : t.removed,
                  )}
                  onCancelConfirm={() => setConfirm(null)}
                />
              ))}
            </ul>
          )
        ) : (
          <RequestsPanel
            incoming={data.incoming}
            outgoing={data.outgoing}
            busyId={busyId}
            onAccept={(e) => void act(e.friendshipId, () => s.client.acceptFriend(e.friendshipId), t.accepted)}
            onDecline={(e) => void act(e.friendshipId, () => s.client.declineFriend(e.friendshipId), t.declined)}
            onCancel={(e) => void act(e.friendshipId, () => s.client.removeFriend(e.friendshipId), t.canceled)}
          />
        )}
      </div>
    </main>
  );
}
