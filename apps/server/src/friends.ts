// Friends + DM (v0.22.0): pertemanan antar pengguna dan ruang chat
// pribadi dua orang.
//
// Keputusan desain:
// - Ruang DM memakai workspace_id NULL. DM adalah relasi antar
//   pengguna, bukan milik workspace mana pun; mengikatnya ke workspace
//   pembuat akan membuat lawan bicara (workspace lain) bergantung pada
//   pengecualian di setiap jalur workspace. Akses DM diatur khusus:
//   dm_pair_key memuat kedua user id, dan status friendship menentukan
//   boleh-kirim. Daftar ruang menggabungkan ruang workspace aktif +
//   DM milik pengguna.
// - Presence jujur: 'online' hanya bila ada koneksi WS user aktif
//   (registry presence EventBus). lastActiveAt = MAX(sessions.created_at)
//   — bukti sesi terakhir dibuat, bukan klaim aktivitas lain.
// - Baca riwayat DM tetap boleh setelah unfriend/block (DM hanya bisa
//   lahir saat friendship accepted, jadi keberadaannya membuktikan
//   pernah berteman); kirim pesan hanya saat status accepted.
import { nowIso, uuidv7, type Room } from '@astamesh/core';
import { rowToRoom, type Db } from './db.js';
import { createRoom, getRoom } from './store.js';

export class FriendError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'FriendError';
  }
}

export type FriendshipStatus = 'pending' | 'accepted' | 'declined' | 'blocked';

export interface Friendship {
  id: string;
  requesterId: string;
  addresseeId: string;
  status: FriendshipStatus;
  blockedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

type Row = Record<string, unknown>;

function rowToFriendship(r: Row): Friendship {
  return {
    id: String(r.id),
    requesterId: String(r.requester_id),
    addresseeId: String(r.addressee_id),
    status: String(r.status) as FriendshipStatus,
    blockedBy: r.blocked_by === null || r.blocked_by === undefined ? null : String(r.blocked_by),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

/** Kunci pasangan ternormalisasi: dua user id terurut, dipisah ':'. */
export function dmPairKey(a: string, b: string): string {
  return [a, b].sort().join(':');
}

export function parseDmPair(key: string | null | undefined): [string, string] | null {
  if (!key) return null;
  const parts = key.split(':');
  return parts.length === 2 && parts[0] && parts[1] ? [parts[0], parts[1]] : null;
}

export function dmPeerId(room: Room, userId: string): string | null {
  const pair = parseDmPair(room.dmPairKey);
  if (!pair) return null;
  if (pair[0] === userId) return pair[1];
  if (pair[1] === userId) return pair[0];
  return null;
}

export async function getFriendshipBetween(db: Db, a: string, b: string): Promise<Friendship | null> {
  const row = (await db.get(
    'SELECT * FROM friendships WHERE (requester_id = ? AND addressee_id = ?) OR (requester_id = ? AND addressee_id = ?)',
    [a, b, b, a],
  )) as Row | undefined;
  return row ? rowToFriendship(row) : null;
}

export async function getFriendshipById(db: Db, id: string): Promise<Friendship | null> {
  const row = (await db.get('SELECT * FROM friendships WHERE id = ?', [id])) as Row | undefined;
  return row ? rowToFriendship(row) : null;
}

function isParty(f: Friendship, userId: string): boolean {
  return f.requesterId === userId || f.addresseeId === userId;
}

function otherParty(f: Friendship, userId: string): string {
  return f.requesterId === userId ? f.addresseeId : f.requesterId;
}

async function userName(db: Db, userId: string): Promise<string> {
  const row = (await db.get('SELECT display_name FROM users WHERE id = ?', [userId])) as Row | undefined;
  return row ? String(row.display_name) : 'Pengguna';
}

async function lastActiveAt(db: Db, userId: string): Promise<string | null> {
  const row = (await db.get('SELECT MAX(created_at) AS m FROM sessions WHERE user_id = ?', [userId])) as Row | undefined;
  return row?.m ? String(row.m) : null;
}

/**
 * Nama + aktivitas terakhir banyak pengguna dalam satu query
 * (bootstrap daftar teman: menggantikan dua query per teman).
 */
async function peerInfoBatch(db: Db, userIds: string[]): Promise<Map<string, { name: string; lastActiveAt: string | null }>> {
  const out = new Map<string, { name: string; lastActiveAt: string | null }>();
  const unique = [...new Set(userIds)];
  if (unique.length === 0) return out;
  const rows = (await db.all(
    `SELECT u.id, u.display_name,
       (SELECT MAX(created_at) FROM sessions s WHERE s.user_id = u.id) AS last_active
     FROM users u WHERE u.id IN (${unique.map(() => '?').join(', ')})`,
    unique,
  )) as Row[];
  for (const row of rows) {
    out.set(String(row.id), {
      name: String(row.display_name),
      lastActiveAt: row.last_active ? String(row.last_active) : null,
    });
  }
  return out;
}

export interface FriendEntry {
  friendshipId: string;
  userId: string;
  name: string;
  presence: 'online' | 'offline';
  lastActiveAt: string | null;
}

export interface FriendsList {
  friends: FriendEntry[];
  incoming: FriendEntry[];
  outgoing: FriendEntry[];
}

async function toEntry(db: Db, f: Friendship, me: string, online: Set<string>): Promise<FriendEntry> {
  const peer = otherParty(f, me);
  return {
    friendshipId: f.id,
    userId: peer,
    name: await userName(db, peer),
    presence: online.has(peer) ? 'online' : 'offline',
    lastActiveAt: await lastActiveAt(db, peer),
  };
}

function toEntryBatched(
  f: Friendship,
  me: string,
  online: Set<string>,
  peers: Map<string, { name: string; lastActiveAt: string | null }>,
): FriendEntry {
  const peer = otherParty(f, me);
  const info = peers.get(peer);
  return {
    friendshipId: f.id,
    userId: peer,
    name: info?.name ?? 'Pengguna',
    presence: online.has(peer) ? 'online' : 'offline',
    lastActiveAt: info?.lastActiveAt ?? null,
  };
}

export async function listFriends(db: Db, userId: string, online: Set<string>): Promise<FriendsList> {
  const rows = (await db.all(
    'SELECT * FROM friendships WHERE (requester_id = ? OR addressee_id = ?) AND status <> ? ORDER BY updated_at DESC',
    [userId, userId, 'blocked'],
  )) as Row[];
  const friendships = rows.map(rowToFriendship);
  const peers = await peerInfoBatch(db, friendships.map((f) => otherParty(f, userId)));
  const friends: FriendEntry[] = [];
  const incoming: FriendEntry[] = [];
  const outgoing: FriendEntry[] = [];
  for (const f of friendships) {
    if (f.status === 'accepted') friends.push(toEntryBatched(f, userId, online, peers));
    else if (f.status === 'pending' && f.addresseeId === userId) incoming.push(toEntryBatched(f, userId, online, peers));
    else if (f.status === 'pending' && f.requesterId === userId) outgoing.push(toEntryBatched(f, userId, online, peers));
    // declined tidak ditampilkan ke pihak mana pun.
  }
  return { friends, incoming, outgoing };
}

export async function requestFriend(db: Db, requesterId: string, rawEmail: string, online: Set<string> = new Set()): Promise<FriendEntry> {
  const email = rawEmail.trim().toLowerCase();
  if (!email) throw new FriendError(400, 'invalid_email', 'Email wajib diisi.');
  const target = (await db.get('SELECT id, display_name FROM users WHERE lower(email) = ?', [email])) as Row | undefined;
  if (!target) throw new FriendError(404, 'user_not_found', 'Pengguna dengan email itu tidak ditemukan.');
  const targetId = String(target.id);
  if (targetId === requesterId) throw new FriendError(400, 'self_request', 'Tidak bisa mengirim permintaan ke diri sendiri.');

  const existing = await getFriendshipBetween(db, requesterId, targetId);
  if (existing) {
    if (existing.status === 'blocked') {
      if (existing.blockedBy === requesterId) {
        throw new FriendError(409, 'blocked_by_you', 'Kamu memblokir pengguna ini. Hapus blokir dulu untuk mengirim permintaan.');
      }
      // Generik: tidak menyebut blokir agar pemblokiran tidak bocor.
      throw new FriendError(403, 'not_allowed', 'Permintaan tidak dapat dikirim ke pengguna ini.');
    }
    if (existing.status === 'accepted') throw new FriendError(409, 'already_friends', 'Kalian sudah berteman.');
    if (existing.status === 'pending') throw new FriendError(409, 'request_pending', 'Permintaan pertemanan dengan pengguna ini sudah ada.');
    // declined: permintaan baru diizinkan; arah mengikuti peminta baru.
    await db.run(
      'UPDATE friendships SET requester_id = ?, addressee_id = ?, status = ?, blocked_by = NULL, updated_at = ? WHERE id = ?',
      [requesterId, targetId, 'pending', nowIso(), existing.id],
    );
    const updated = (await getFriendshipById(db, existing.id))!;
    return toEntry(db, updated, requesterId, online);
  }

  const f: Friendship = {
    id: uuidv7(),
    requesterId,
    addresseeId: targetId,
    status: 'pending',
    blockedBy: null,
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };
  try {
    await db.run(
      'INSERT INTO friendships (id, requester_id, addressee_id, status, blocked_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [f.id, f.requesterId, f.addresseeId, f.status, f.blockedBy, f.createdAt, f.updatedAt],
    );
  } catch (err) {
    // Balapan request dua arah: indeks unik pasangan menolak yang
    // kedua — perlakukan sebagai permintaan yang sudah ada.
    const raced = await getFriendshipBetween(db, requesterId, targetId);
    if (raced) throw new FriendError(409, 'request_pending', 'Permintaan pertemanan dengan pengguna ini sudah ada.');
    throw err;
  }
  return toEntry(db, f, requesterId, online);
}

async function partyFriendship(db: Db, id: string, userId: string): Promise<Friendship> {
  const f = await getFriendshipById(db, id);
  // Lintas pihak = 404: keberadaan friendship orang lain tidak bocor.
  if (!f || !isParty(f, userId)) throw new FriendError(404, 'friendship_not_found', 'Pertemanan tidak ditemukan.');
  return f;
}

async function setStatus(db: Db, id: string, status: FriendshipStatus, blockedBy: string | null): Promise<Friendship> {
  await db.run('UPDATE friendships SET status = ?, blocked_by = ?, updated_at = ? WHERE id = ?', [status, blockedBy, nowIso(), id]);
  return (await getFriendshipById(db, id))!;
}

export async function acceptFriend(db: Db, id: string, userId: string, online: Set<string> = new Set()): Promise<FriendEntry> {
  const f = await partyFriendship(db, id, userId);
  if (f.addresseeId !== userId || f.status !== 'pending') {
    throw new FriendError(409, 'invalid_state', 'Permintaan ini tidak bisa diterima.');
  }
  return toEntry(db, await setStatus(db, id, 'accepted', null), userId, online);
}

export async function declineFriend(db: Db, id: string, userId: string): Promise<{ ok: true }> {
  const f = await partyFriendship(db, id, userId);
  if (f.addresseeId !== userId || f.status !== 'pending') {
    throw new FriendError(409, 'invalid_state', 'Permintaan ini tidak bisa ditolak.');
  }
  await setStatus(db, id, 'declined', null);
  return { ok: true };
}

export async function blockFriend(db: Db, id: string, userId: string): Promise<{ ok: true }> {
  const f = await partyFriendship(db, id, userId);
  // Pihak terblokir tidak melihat baris ini (tidak ada di daftarnya),
  // jadi memblokir-balik dari sisinya diperlakukan tidak ditemukan.
  if (f.status === 'blocked' && f.blockedBy !== userId) {
    throw new FriendError(404, 'friendship_not_found', 'Pertemanan tidak ditemukan.');
  }
  await setStatus(db, id, 'blocked', userId);
  return { ok: true };
}

export async function removeFriend(db: Db, id: string, userId: string): Promise<{ ok: true }> {
  const f = await partyFriendship(db, id, userId);
  if (f.status === 'blocked' && f.blockedBy !== userId) {
    // Hanya blocker yang bisa menghapus blokirnya; pihak terblokir
    // mendapat 404 yang sama seperti baris tidak ada.
    throw new FriendError(404, 'friendship_not_found', 'Pertemanan tidak ditemukan.');
  }
  await db.run('DELETE FROM friendships WHERE id = ?', [id]);
  return { ok: true };
}

export async function getDmRoom(db: Db, a: string, b: string): Promise<Room | null> {
  const row = (await db.get('SELECT * FROM rooms WHERE dm_pair_key = ?', [dmPairKey(a, b)])) as Row | undefined;
  return row ? rowToRoom(row) : null;
}

/** Buka (atau buat) ruang DM untuk friendship accepted. Unik per pasangan. */
export async function openDm(db: Db, friendshipId: string, userId: string, creatorAgentId: string): Promise<Room> {
  const f = await partyFriendship(db, friendshipId, userId);
  if (f.status !== 'accepted') {
    throw new FriendError(403, 'not_accepted', 'DM hanya bisa dibuka untuk teman yang sudah diterima.');
  }
  const peer = otherParty(f, userId);
  const existing = await getDmRoom(db, userId, peer);
  if (existing) {
    // Membuka DM secara eksplisit memunculkannya lagi bagi pembuka.
    await db.run('DELETE FROM dm_hidden WHERE room_id = ? AND user_id = ?', [existing.id, userId]);
    return existing;
  }
  try {
    return await createRoom(db, {
      workspaceId: null,
      name: 'Chat pribadi',
      topic: '',
      mode: 'open',
      groupMode: 'relay',
      createdBy: creatorAgentId,
      kind: 'dm',
      dmPairKey: dmPairKey(userId, peer),
    });
  } catch (err) {
    // Balapan dua POST bersamaan: indeks unik dm_pair_key menolak yang
    // kedua — ambil ruang yang menang.
    const raced = await getDmRoom(db, userId, peer);
    if (raced) return raced;
    throw err;
  }
}

export interface DmAccess {
  canRead: boolean;
  canSend: boolean;
  peerId: string;
}

/**
 * Akses DM: baca bila pengguna salah satu pasangan (riwayat tetap
 * terbaca setelah unfriend/block); kirim hanya bila friendship saat
 * ini accepted.
 */
export async function dmAccess(db: Db, room: Room, userId: string): Promise<DmAccess | null> {
  if (room.kind !== 'dm') return null;
  const peer = dmPeerId(room, userId);
  if (!peer) return null;
  const f = await getFriendshipBetween(db, userId, peer);
  return { canRead: true, canSend: f?.status === 'accepted', peerId: peer };
}

export async function dmAccessByRoomId(db: Db, roomId: string, userId: string): Promise<DmAccess | null> {
  const room = await getRoom(db, roomId);
  return room ? dmAccess(db, room, userId) : null;
}

export async function listDmRoomsForUser(db: Db, userId: string): Promise<Room[]> {
  const rows = (await db.all(
    "SELECT * FROM rooms WHERE kind = 'dm' AND (dm_pair_key LIKE ? OR dm_pair_key LIKE ?) ORDER BY created_at",
    [`${userId}:%`, `%:${userId}`],
  )) as Row[];
  return rows.map(rowToRoom).filter((r) => dmPeerId(r, userId) !== null);
}

/**
 * Ruang workspace aktif + DM pengguna dalam satu query (bootstrap
 * GET /api/rooms). Urutan sama seperti dua query sebelumnya: ruang
 * workspace menurut created_at, lalu DM menurut created_at.
 */
export async function listRoomsForBootstrap(db: Db, workspaceId: string, userId: string): Promise<Room[]> {
  // DM yang disembunyikan pengguna (Hapus percakapan) tersaring di
  // query yang sama: tersembunyi kecuali ada pesan lebih baru dari
  // hidden_at. Tanpa query tambahan — anggaran bootstrap tetap.
  const rows = (await db.all(
    `SELECT r.* FROM rooms r
      LEFT JOIN dm_hidden h ON h.room_id = r.id AND h.user_id = ?
      WHERE (r.workspace_id = ? OR (r.kind = 'dm' AND (r.dm_pair_key LIKE ? OR r.dm_pair_key LIKE ?)))
        AND NOT (r.kind = 'dm' AND h.hidden_at IS NOT NULL
                 AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.room_id = r.id AND m.created_at > h.hidden_at))
      ORDER BY r.created_at`,
    [userId, workspaceId, `${userId}:%`, `%:${userId}`],
  )) as Row[];
  const wsRooms: Room[] = [];
  const dmRooms: Room[] = [];
  for (const row of rows) {
    const room = rowToRoom(row);
    if (room.kind === 'dm') {
      if (dmPeerId(room, userId) !== null) dmRooms.push(room);
    } else if (room.workspaceId === workspaceId) {
      wsRooms.push(room);
    }
  }
  const seen = new Set(wsRooms.map((r) => r.id));
  return [...wsRooms, ...dmRooms.filter((d) => !seen.has(d.id))];
}

export interface DmSerializeInfo {
  canSend: boolean;
  peer: { userId: string; name: string } | null;
}

/**
 * Info serialisasi banyak ruang DM dalam satu query: nama lawan
 * bicara + status friendship (boleh-kirim). Menggantikan dmAccess +
 * dmPeerInfo per ruang DM pada bootstrap daftar ruang.
 */
export async function dmSerializeBatch(db: Db, rooms: Room[], userId: string): Promise<Map<string, DmSerializeInfo>> {
  const out = new Map<string, DmSerializeInfo>();
  const peerByRoom = new Map<string, string>();
  for (const room of rooms) {
    if (room.kind !== 'dm') continue;
    const peer = dmPeerId(room, userId);
    if (peer) peerByRoom.set(room.id, peer);
  }
  if (peerByRoom.size === 0) return out;
  const peerIds = [...new Set(peerByRoom.values())];
  const rows = (await db.all(
    `SELECT u.id AS peer_id, u.display_name AS peer_name, f.status AS friendship_status
     FROM users u
     LEFT JOIN friendships f
       ON (f.requester_id = ? AND f.addressee_id = u.id)
       OR (f.addressee_id = ? AND f.requester_id = u.id)
     WHERE u.id IN (${peerIds.map(() => '?').join(', ')})`,
    [userId, userId, ...peerIds],
  )) as Row[];
  const byPeer = new Map<string, { name: string; canSend: boolean }>();
  for (const row of rows) {
    byPeer.set(String(row.peer_id), {
      name: String(row.peer_name),
      canSend: row.friendship_status === 'accepted',
    });
  }
  for (const [roomId, peer] of peerByRoom) {
    const info = byPeer.get(peer);
    out.set(roomId, {
      canSend: info?.canSend ?? false,
      peer: { userId: peer, name: info?.name ?? 'Pengguna' },
    });
  }
  return out;
}

export async function dmPeerInfo(db: Db, room: Room, userId: string): Promise<{ userId: string; name: string } | null> {
  const peer = dmPeerId(room, userId);
  if (!peer) return null;
  return { userId: peer, name: await userName(db, peer) };
}
