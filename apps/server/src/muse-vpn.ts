import { createHash } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP, isIPv4, type AddressInfo, type Server, type Socket } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import { SocksClient } from 'socks';
import type { WireShadeClient } from 'wireshade';

export interface MuseRoute {
  port: number;
  close(): Promise<void>;
}

const timeout = 10_000;
const invalid = () => new Error('Gunakan profil WireGuard .conf dengan satu peer, kunci valid, Endpoint, Address dan DNS IPv4 serta AllowedIPs 0.0.0.0/0.');

// Only extract data for the userspace client. Never run wg-quick, hooks or
// shell commands, bind a supplied listen port, or accept a path from the UI.
export function parseVpnProfile(text: string) {
  const values = new Map<string, string>();
  const sections = new Set<string>();
  let section = '';
  for (const raw of text.split('\n')) {
    const line = raw.split('#')[0].trim();
    if (!line) continue;
    if (line.startsWith('[')) {
      section = line.toLowerCase();
      if (!['[interface]', '[peer]'].includes(section) || sections.has(section)) throw invalid();
      sections.add(section);
      continue;
    }
    const pair = /^(\w+)\s*=\s*(.+)$/.exec(line);
    if (!pair || !section) throw invalid();
    const key = section + pair[1].toLowerCase();
    if (values.has(key)) throw invalid();
    values.set(key, pair[2]);
  }
  const get = (key: string) => values.get(key) ?? '';
  const list = (key: string) => get(key).split(',').map(v => v.trim());
  const sourceIp = list('[interface]address').map(v => v.split('/')[0]).find(isIPv4);
  const dns = list('[interface]dns').find(isIPv4);
  const endpoint = get('[peer]endpoint');
  const match = /^([a-zA-Z0-9.-]{1,253}):(\d{1,5})$/.exec(endpoint);
  const key = (field: string) => {
    const value = get(field);
    const bytes = Buffer.from(value, 'base64');
    if (bytes.length !== 32 || bytes.toString('base64') !== value || !bytes.some(Boolean)) throw invalid();
    return value;
  };
  const keepalive = get('[peer]persistentkeepalive') || '25';
  const persistentKeepalive = keepalive.toLowerCase() === 'off' ? 0 : Number(keepalive);
  if (!sourceIp || !dns || !match || Number(match[2]) < 1 || Number(match[2]) > 65535 ||
      !list('[peer]allowedips').includes('0.0.0.0/0') ||
      !Number.isInteger(persistentKeepalive) || persistentKeepalive < 0 || persistentKeepalive > 65535) throw invalid();
  return {
    dns,
    wireguard: {
      privateKey: key('[interface]privatekey'), peerPublicKey: key('[peer]publickey'),
      presharedKey: get('[peer]presharedkey') ? key('[peer]presharedkey') : undefined,
      sourceIp, endpoint, persistentKeepalive,
    },
  };
}

type Profile = ReturnType<typeof parseVpnProfile>;

async function connectVpn(profile: Profile) {
  // The desktop Node runtime exposes this CommonJS module via default.
  const { default: wireShade } = await import('wireshade').catch(() => {
    throw new Error('Klien WireGuard tidak tersedia untuk platform engine ini.');
  });
  const client = new wireShade.WireShade({ wireguard: profile.wireguard, logging: false, handshakeTimeout: timeout });
  try {
    await client.start();
    return client;
  } catch {
    await client.close();
    throw new Error('Handshake VPN gagal. Periksa profil WireGuard dan koneksi UDP ke penyedia VPN.');
  }
}

// A WireGuard peer can only have one active endpoint for a client key.
// Share its handshake, never the browser listener or a different user's profile.
export class MuseVpn {
  private clients = new Map<string, { signature: string; ready: Promise<WireShadeClient>; refs: number }>();

  // `connect` is injectable for tests (e.g. a WebSocket-transport peer);
  // production always uses the UDP WireGuard client above.
  constructor(private connect: (profile: Profile) => Promise<WireShadeClient> = connectVpn) {}

  async open(owner: string, profile: Profile): Promise<MuseRoute> {
    const id = createHash('sha256').update(profile.wireguard.privateKey).digest('hex');
    const signature = createHash('sha256').update(JSON.stringify([owner, profile])).digest('hex');
    let entry = this.clients.get(id);
    if (entry && entry.signature !== signature) {
      throw new Error('Kunci VPN sedang dipakai profil lain. Gunakan profil dengan kunci berbeda.');
    }
    if (!entry) {
      entry = { signature, ready: this.connect(profile), refs: 0 };
      this.clients.set(id, entry);
    }
    entry.refs++;
    const release = async () => {
      if (--entry.refs === 0) {
        this.clients.delete(id);
        const client = await entry.ready.catch(() => null);
        await client?.close();
      }
    };
    try {
      const client = await entry.ready;
      const { WireShadeSocksServer } = (await import('wireshade')).default;
      const bridge = new WireShadeSocksServer(client, { dns: profile.dns, logging: false });
      bridge.on('error', () => {}); // listen() also rejects on bind failure
      await bridge.listen(0, '127.0.0.1');
      const sockets = new Set<Socket>();
      // WireShade 1.1.2 exposes its TCP server but close() only stops new accepts.
      const listener = (bridge as typeof bridge & { server: Server }).server;
      const { port } = listener.address() as AddressInfo;
      listener.on('connection', async socket => {
        sockets.add(socket);
        socket.once('close', async () => sockets.delete(socket));
      });
      let closed = false;
      return {
        port,
        async close() {
          if (closed) return;
          closed = true;
          (await bridge.close());
          for (const socket of sockets) socket.destroy();
          await release();
        },
      };
    } catch (err) {
      await release();
      throw err;
    }
  }
}

async function throughVpn(route: MuseRoute, url: URL) {
  try {
    const { socket } = await SocksClient.createConnection({
      proxy: { host: '127.0.0.1', port: route.port, type: 5 },
      command: 'connect', timeout,
      destination: { host: url.hostname, port: Number(url.port || (url.protocol === 'https:' ? 443 : 80)) },
    });
    return socket;
  } catch {
    throw new Error('VPN gagal menjangkau ' + url.hostname + '. Periksa DNS dan koneksi profil.');
  }
}

export async function checkMuseRoute(route: MuseRoute, target: string) {
  (await throughVpn(route, new URL(target))).destroy();
}

/** Fetch an IP-echo URL over an already-connected socket (VPN/proxy). */
export async function fetchIpViaSocket(socket: Socket | undefined, target: string): Promise<string> {
  const url = new URL(target);
  if (!['https:', 'http:'].includes(url.protocol)) throw new Error('URL cek IP tidak valid.');
  try {
    return await new Promise<string>((resolve, reject) => {
      const ssl = url.protocol === 'https:';
      const request = ssl ? httpsRequest : httpRequest;
      const req = request({
        hostname: url.hostname, port: Number(url.port || (ssl ? 443 : 80)),
        path: url.pathname + url.search, headers: { Host: url.host, Connection: 'close' },
        createConnection: socket ? () => ssl ? tlsConnect({ socket, servername: url.hostname }) : socket : undefined,
        signal: AbortSignal.timeout(timeout),
      }, res => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', chunk => {
          body += chunk;
          if (body.length > 4096) res.destroy(new Error('Respons cek IP terlalu besar.'));
        });
        res.on('error', reject);
        res.on('end', () => {
          let ip = body.trim();
          try { ip = JSON.parse(body).ip; } catch { /* plain IP */ }
          if (res.statusCode !== 200 || typeof ip !== 'string' || !isIP(ip)) reject(new Error('Respons cek IP tidak valid.'));
          else resolve(ip);
        });
      });
      req.on('error', reject);
      req.end();
    });
  } finally {
    socket?.destroy();
  }
}

export async function fetchEgressIp(route: MuseRoute | undefined, target: string): Promise<string> {
  const url = new URL(target);
  if (!['https:', 'http:'].includes(url.protocol)) throw new Error('URL cek IP tidak valid.');
  const socket = route ? await throughVpn(route, url) : undefined;
  return fetchIpViaSocket(socket, target);
}
