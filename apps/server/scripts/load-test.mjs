// Load test AstaMesh (v0.17 Skala tahap 7).
// Model: U pengguna terdaftar; tiap pengguna membuat 1 agent mock + 1
// ruang, lalu membuka C koneksi WS (total U*C). Tiap koneksi mengirim
// M pesan berurutan dan menunggu balasan agent (latensi ujung-ke-ujung
// WS -> hub -> brain mock -> DB -> broadcast).
//
// Pakai: node scripts/load-test.mjs --url http://127.0.0.1:8899 \
//   --users 100 --conns-per-user 10 --messages 3 --engine-pid <pid>
import { readFileSync } from 'node:fs';
import WebSocket from 'ws';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, cur, i, arr) => {
    if (cur.startsWith('--')) acc.push([cur.slice(2), arr[i + 1]]);
    return acc;
  }, []),
);
const BASE = args.url ?? 'http://127.0.0.1:8899';
const USERS = Number(args.users ?? 100);
const CONNS_PER_USER = Number(args['conns-per-user'] ?? 10);
const MESSAGES = Number(args.messages ?? 3);
const ENGINE_PID = args['engine-pid'] ? Number(args['engine-pid']) : null;
const WS_BASE = BASE.replace(/^http/, 'ws');

async function api(method, path, token, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (res.status >= 400) throw new Error(`${method} ${path} -> ${res.status} ${JSON.stringify(json).slice(0, 160)}`);
  return json;
}

function percentile(sorted, p) {
  if (sorted.length === 0) return null;
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

function sampleEngine(pid) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8').split(' ');
    const status = readFileSync(`/proc/${pid}/status`, 'utf8');
    const rssKb = Number(/VmRSS:\s+(\d+)/.exec(status)?.[1] ?? 0);
    return { utimeTicks: Number(stat[13]) + Number(stat[14]), rssMb: Math.round(rssKb / 1024) };
  } catch {
    return null;
  }
}

const latencies = [];
const connectLatencies = [];
let errors = 0;
let sent = 0;
let replies = 0;

async function setupUser(i) {
  let token;
  try {
    const reg = await api('POST', '/api/auth/register', undefined, {
      email: `load${i}@example.test`,
      password: 'load-password-123',
      name: `Load ${i}`,
    });
    token = reg.token;
  } catch {
    const login = await api('POST', '/api/auth/login', undefined, {
      email: `load${i}@example.test`,
      password: 'load-password-123',
    });
    token = login.token;
    // Pengguna lama: pakai agent + ruang yang sudah ada bila ada.
    const agents = await api('GET', '/api/agents', token);
    const mine = (agents.agents ?? agents).find?.((a) => a.handle === `@loadbot${i}` || a.handle === `loadbot${i}`);
    const rooms = await api('GET', '/api/rooms', token);
    const room = (rooms.rooms ?? rooms).find?.((r) => r.name === `Ruang Load ${i}`);
    if (mine && room) return { token, agentId: mine.id, roomId: room.id };
  }
  const agent = await api('POST', '/api/agents', token, {
    handle: `loadbot${i}`,
    displayName: `LoadBot ${i}`,
    brainType: 'mock',
    permissionLevel: 3,
    brainConfig: { passAfterHop: 1, script: [], defaultReply: 'Siap.' },
  });
  const room = await api('POST', '/api/rooms', token, {
    name: `Ruang Load ${i}`,
    memberIds: [agent.agent.id],
  });
  return { token, agentId: agent.agent.id, roomId: room.room.id };
}

function runConnection(user, connIdx) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const ws = new WebSocket(`${WS_BASE}/ws?token=${encodeURIComponent(user.token)}`);
    let pending = null;
    let sentCount = 0;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      try { ws.close(); } catch {}
      resolve();
    };
    const timeout = setTimeout(() => { errors++; finish(); }, 300000);
    ws.on('error', () => { errors++; clearTimeout(timeout); finish(); });
    ws.on('message', (data) => {
      let ev;
      try { ev = JSON.parse(String(data)); } catch { return; }
      if (ev.type === 'room.subscribed') {
        connectLatencies.push(Date.now() - t0);
        sendNext();
      } else if (ev.type === 'message.created' && ev.message?.senderId === user.agentId && pending) {
        latencies.push(Date.now() - pending);
        replies++;
        pending = null;
        sendNext();
      } else if (ev.type === 'error') {
        errors++;
      }
    });
    ws.on('open', () => {
      ws.send(JSON.stringify({ type: 'room.subscribe', roomId: user.roomId }));
    });
    function sendNext() {
      if (sentCount >= MESSAGES) {
        clearTimeout(timeout);
        finish();
        return;
      }
      sentCount++;
      sent++;
      pending = Date.now();
      ws.send(JSON.stringify({
        type: 'message.send',
        roomId: user.roomId,
        text: `pesan uji ${connIdx}-${sentCount}`,
        clientMessageId: `load-${connIdx}-${sentCount}-${Math.random().toString(36).slice(2, 8)}`,
      }));
    }
  });
}

const startedAt = Date.now();
const cpuStart = ENGINE_PID ? sampleEngine(ENGINE_PID) : null;
console.log(`setup: ${USERS} pengguna...`);
const users = [];
for (let i = 0; i < USERS; i += 10) {
  const batch = await Promise.all(
    Array.from({ length: Math.min(10, USERS - i) }, (_, k) => setupUser(i + k)),
  );
  users.push(...batch);
  console.log(`  ${users.length}/${USERS}`);
}
console.log(`setup selesai ${Math.round((Date.now() - startedAt) / 1000)}s; membuka ${USERS * CONNS_PER_USER} koneksi WS...`);

const runStart = Date.now();
const jobs = [];
for (let u = 0; u < users.length; u++) {
  for (let c = 0; c < CONNS_PER_USER; c++) {
    jobs.push(runConnection(users[u], u * CONNS_PER_USER + c));
    // Ramp: 100 koneksi per jeda (auth WS menyentuh DB; ramp terlalu
    // cepat menenggelamkan pool koneksi DB, terutama via tunnel).
    if (jobs.length % 100 === 0) await new Promise((r) => setTimeout(r, Number(args['ramp-ms'] ?? 5000)));
  }
}
await Promise.all(jobs);
const runMs = Date.now() - runStart;
const cpuEnd = ENGINE_PID ? sampleEngine(ENGINE_PID) : null;

latencies.sort((a, b) => a - b);
connectLatencies.sort((a, b) => a - b);
const ticksPerSec = 100;
const cpuPct = cpuStart && cpuEnd
  ? Math.round((((cpuEnd.utimeTicks - cpuStart.utimeTicks) / ticksPerSec) / (runMs / 1000)) * 100)
  : null;

console.log(JSON.stringify({
  users: USERS,
  connections: USERS * CONNS_PER_USER,
  messagesPerConn: MESSAGES,
  sent,
  replies,
  errors,
  errorRate: sent ? Number((errors / sent).toFixed(4)) : null,
  runSeconds: Number((runMs / 1000).toFixed(1)),
  throughputMsgPerSec: Number((replies / (runMs / 1000)).toFixed(1)),
  connectMs: { p50: percentile(connectLatencies, 50), p95: percentile(connectLatencies, 95) },
  replyLatencyMs: {
    p50: percentile(latencies, 50),
    p95: percentile(latencies, 95),
    p99: percentile(latencies, 99),
    max: latencies[latencies.length - 1] ?? null,
  },
  engine: cpuEnd ? { cpuPctOfOneCore: cpuPct, rssMb: cpuEnd.rssMb } : null,
}, null, 2));
