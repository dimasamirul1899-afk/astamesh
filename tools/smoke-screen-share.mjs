// Loopback only. Builds the real UI and uses a synthetic canvas, never the host desktop.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { buildApp } from '../apps/server/dist/app.js';

process.env.ASTAMESH_SCREEN_SHARE = '1';
delete process.env.ASTAMESH_SCREEN_STUN_URLS;
delete process.env.ASTAMESH_SCREEN_TURN_URLS;
delete process.env.ASTAMESH_SCREEN_TURN_SECRET;
const built = buildApp({ dbPath: ':memory:', passphrase: 'synthetic-screen-smoke' });
let browser;
try {
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  const url = 'http://127.0.0.1:' + built.app.server.address().port;
  const credentials = { email: 'screen-smoke@example.test', password: 'synthetic-screen-test' };
  const reg = await built.app.inject({ method: 'POST', url: '/api/auth/register', payload: { name: 'Screen Smoke', ...credentials } });
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: credentials });
  assert.equal(reg.statusCode, 201);
  assert.equal(login.statusCode, 200);
  browser = await chromium.launch({ executablePath: process.env.ASTAMESH_SMOKE_CHROMIUM || undefined, headless: true, args: ['--disable-features=WebRtcHideLocalIpsWithMdns', '--allow-loopback-in-peer-connection'] });
  async function device(token, asHost) {
    const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
    await context.route('**/*', route => route.request().url().startsWith(url + '/') ? route.continue() : route.abort());
    await context.addInitScript(({ token, url, asHost }) => {
      localStorage.setItem('astamesh.connection', JSON.stringify({ baseUrl: url, token }));
      const Peer = window.RTCPeerConnection;
      window.__smokePeers = [];
      window.RTCPeerConnection = class extends Peer {
        constructor(...args) { super(...args); window.__smokePeers.push(this); }
      };
      if (asHost) {
        window.__captureCalls = 0;
        Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', { value: async () => {
          window.__captureCalls++;
          const canvas = document.createElement('canvas');
          canvas.width = 160;
          canvas.height = 90;
          const paint = canvas.getContext('2d');
          const stream = canvas.captureStream(10);
          const frame = () => { paint.fillStyle = '#15905a'; paint.fillRect(0, 0, 160, 90); };
          frame();
          const interval = setInterval(frame, 70);
          window.__mockTrack = stream.getVideoTracks()[0];
          window.addEventListener('pagehide', () => clearInterval(interval), { once: true });
          return stream;
        }});
      }
    }, { token, url, asHost });
    const page = await context.newPage();
    await page.goto(url);
    await page.getByRole('button', { name: 'Perangkat', exact: true }).click();
    await page.getByRole('heading', { name: /Streaming layar/ }).waitFor();
    return page;
  }
  const host = await device(reg.json().token, true);
  const viewer = await device(login.json().token, false);
  await host.getByRole('button', { name: 'Buat sesi host' }).click();
  const code = (await host.locator('section[aria-label="Streaming layar"] code').textContent()).trim();
  await viewer.getByLabel('Kode dari host').fill(code);
  await viewer.getByRole('button', { name: 'Lihat layar', exact: true }).click();
  const approve = host.getByRole('button', { name: 'Pilih layar dan izinkan' });
  await approve.waitFor();
  assert.equal(await host.evaluate(() => window.__captureCalls), 0);
  await approve.click();
  let videoError;
  try {
    await viewer.waitForFunction(() => {
      const video = document.querySelector('video[aria-label="Layar host"]');
      return video?.videoWidth === 160 && video.videoHeight === 90 && video.readyState >= 2;
    }, undefined, { timeout: 15000 });
  } catch (error) {
    for (const page of [host, viewer]) console.error(await page.evaluate(() => ({
      state: document.querySelector('section[aria-label="Streaming layar"]')?.textContent,
      peers: window.__smokePeers.map(p => [p.connectionState, p.iceConnectionState, p.iceGatheringState, p.signalingState]),
      video: Array.from(document.querySelectorAll('video')).map(v => [v.videoWidth, v.videoHeight, v.readyState]),
    })));
    videoError = error;
  }
  await viewer.getByRole('button', { name: 'Hentikan sesi' }).click();
  await host.waitForFunction(() => window.__mockTrack?.readyState === 'ended');
  await viewer.locator('video[aria-label="Layar host"]').waitFor({ state: 'detached' });
  console.log('PASS: separate signed-in Chromium contexts, explicit consent, and viewer Stop ends host capture.');
  if (videoError) throw videoError;
  console.log('PASS: the viewer decoded the synthetic WebRTC video.');
} finally {
  await browser?.close();
  await built.close();
}
