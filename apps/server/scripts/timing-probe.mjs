// Probe latensi satu pesan (diagnostik load test).
import WebSocket from 'ws';
const base = process.argv[2] ?? 'http://127.0.0.1:8898';
const api = async (m, p, t, b) => {
  const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', ...(t ? { authorization: 'Bearer ' + t } : {}) }, body: b ? JSON.stringify(b) : undefined });
  return { s: r.status, j: await r.json().catch(() => ({})) };
};
const t0 = Date.now();
const email = `probe${Date.now()}@example.test`;
const reg = await api('POST', '/api/auth/register', null, { email, password: 'load-password-123', name: 'Probe' });
console.log('reg', reg.s, Date.now() - t0);
const a = await api('POST', '/api/agents', reg.j.token, { handle: 'bot' + Math.floor(Math.random() * 1e6), displayName: 'Bot', brainType: 'mock', permissionLevel: 3, brainConfig: { passAfterHop: 1, script: [], defaultReply: 'Siap.' } });
const room = await api('POST', '/api/rooms', reg.j.token, { name: 'R', memberIds: [a.j.agent.id] });
const ws = new WebSocket(base.replace('http', 'ws') + '/ws?token=' + encodeURIComponent(reg.j.token));
let sentAt = 0;
ws.on('open', () => ws.send(JSON.stringify({ type: 'room.subscribe', roomId: room.j.room.id })));
ws.on('message', (d) => {
  const ev = JSON.parse(String(d));
  if (ev.type === 'room.subscribed') { sentAt = Date.now(); ws.send(JSON.stringify({ type: 'message.send', roomId: room.j.room.id, text: 'halo' })); }
  if (ev.type === 'message.created' && ev.message?.senderId === a.j.agent.id) console.log('reply', Date.now() - sentAt, 'ms');
});
setTimeout(() => process.exit(0), 20000);
