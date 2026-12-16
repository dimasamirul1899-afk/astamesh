# Verifikasi lokal dan reproduksi

[Ringkasan](README.md) · [Spesifikasi bug](spesifikasi-bug.md) · [Rencana implementasi](rencana-implementasi.md)

**Acuan 17e7275, Windows, 15 Desember 2026.** Tidak ada perubahan kode runtime, pengujian terhadap layanan produksi, pengiriman ke penyedia AI sungguhan, penggunaan akun Muse nyata atau penyebaran aplikasi dalam kajian ini. Tes memeriksa perilaku lokal dan memakai fixture. Hasil aktual di bawah adalah kondisi sebelum perbaikan.

## Hasil dan keterbatasan

| Pemeriksaan | Hasil yang diamati |
| --- | --- |
| Build pertama pada direktori kerja | Core dan server terbangun. Web gagal TS2307 pada `react-markdown`, `remark-gfm`, `rehype-sanitize`, `unist-util-visit` dan tipe `hast`. Kelima dependensi sudah tercatat di manifest dan lockfile. Berkas `tsconfig.tsbuildinfo` yang dilacak dikembalikan ke isi sebelum build. |
| Salinan Git baru dengan `npm ci` terbatas ke tiga workspace | 348 paket terpasang. `npm run build` berhasil. Aset JS utama 765,35 kB, gzip 222,85 kB, peringatan Vite di atas 500 kB. Pemeriksaan tipe ketiga workspace lulus. |
| `npm test` pertama pada salinan bersih | Core 24/24. Server 278/279. Tes [timeout Windows](../../apps/server/test/gemini-cli.test.ts#L206) mengukur 4.167 ms dengan syarat kurang dari 3.000 ms. Rantai npm berhenti sebelum web. |
| Uji terpisah | Web 31/31. Server serial 279/279 dalam 101,63 detik. |
| Pengulangan `npm test` penuh | **334/334** dalam 34 berkas. Core 24, server 279, web 31. Hasil pengulangan tidak menghapus catatan kegagalan pertama. |
| [Smoke WebRTC](../../tools/smoke-screen-share.mjs#L1) | Lokasi browser bawaan Playwright tidak ditemukan pada salinan ini. Dengan Chrome lokal kedua konteks berhasil. Host menunggu izin eksplisit, penonton menerima video sintetis 160 × 90, Stop penonton mengakhiri track host. |
| Relay Tauri | `rustc --test` untuk [proxy_relay.rs](../../apps/desktop-tauri/src-tauri/src/proxy_relay.rs#L492) lulus 5/5. Modul tunggal, tanpa membangun paket Tauri. |
| Device agent | `node --check` lulus. Tes relay server termasuk dalam Vitest. Tidak ada pairing mesin nyata atau eksekusi jarak jauh. |
| Cakupan tersisa | Belum ada angka cakupan baris, skrip lint di root, tolok ukur VPS, pengujian paket Windows/Linux, build APK, tes perangkat fisik, TURN antardua jaringan, pengiriman email nyata atau validasi akun model produksi. |

## Menyiapkan salinan terpisah

Perintah PowerShell berikut dijalankan dari akar repositori. Direktori sementara baru mencegah `npm ci` mengubah instalasi pengembangan. Gunakan shell tanpa konfigurasi produksi. Arsip Git hanya memuat berkas pada commit. Untuk menguji perbaikan kelak, gunakan commit perbaikan sebagai acuan.

```powershell
$uji = New-Item -ItemType Directory -Path (Join-Path $env:TEMP ('amesh-' + [guid]::NewGuid().ToString('N')))
$tree = New-Item -ItemType Directory -Path (Join-Path $uji 'tree')
git archive --format=tar -o "$uji/tree.tar" 17e7275
tar -xf "$uji/tree.tar" -C $tree
Set-Location $tree
node --version
npm.cmd --version
npm.cmd ci --ignore-scripts --no-fund --no-audit --prefer-offline -w @astamesh/core -w @astamesh/server -w @astamesh/web
npm.cmd run build
npm.cmd run typecheck --workspaces --if-present
npm.cmd test
npm.cmd run test -w @astamesh/server -- --maxWorkers=1 --minWorkers=1
npm.cmd run test -w @astamesh/web
node --check apps/device-agent/agent.mjs
$env:ASTAMESH_SMOKE_CHROMIUM = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
node tools/smoke-screen-share.mjs
rustc --edition 2021 --test apps/desktop-tauri/src-tauri/src/proxy_relay.rs -o "$uji/relay-test.exe"
& "$uji/relay-test.exe"
```

Lanjutkan hanya jika instalasi dan build sukses. Sesuaikan lokasi Chrome. Perintah Rust memerlukan toolchain native. Uji tambahan berikut bersifat diagnostik. Nilai lama sengaja dicetak agar perbedaan sebelum dan sesudah tampak jelas. Kode keluar 0 hanya menyatakan program selesai. Gunakan kriteria setiap tiket saat mengubahnya menjadi tes regresi.

## V1 • Perilaku engine dengan data buatan

Simpan blok ini sebagai `check.mjs` di akar salinan, lalu jalankan `node check.mjs`. Program membuat engine dengan SQLite dalam memori. Penghapusan di bagian akhir hanya mengenai agen buatan di basis data tersebut. Pengamatan event dilakukan di titik masuk `broadcast`, sehingga pengiriman ke soket tertentu belum diuji di sini.

```js
import { buildApp } from './apps/server/dist/app.js'
import { insertMessage, createAgent } from './apps/server/dist/store.js'
import { requestApproval } from './apps/server/dist/approvals.js'
import { jakartaToday, agentUsageToday } from './apps/server/dist/agent-usage.js'
import { writeContextItem } from './apps/server/dist/memory.js'
import assert from 'node:assert/strict'
const b = buildApp({dbPath: ':memory:', passphrase: 'contoh-lokal'})
const events = []
const broadcast = b.ws.broadcast.bind(b.ws)
b.ws.broadcast = e => { events.push(e); broadcast(e) }
let token
async function api(method, url, payload, status=200) {
  const r = await b.app.inject({method, url: '/api'+url, payload,
    headers: token ? { authorization: 'Bearer '+token } : {} })
  assert.equal(r.statusCode, status, url+' '+r.statusCode+' '+(r.statusCode===status?'':r.body))
  return r.json()
}
try {
  const auth = await api('POST','/auth/login',{passphrase:'contoh-lokal'})
  token = auth.token
  const me = await api('GET','/auth/me')
  const workspaceId = me.activeWorkspaceId
  const fromAgent = me.agentId
  const bot = async (handle, brainConfig={}) => (await api('POST','/agents',
    {handle, displayName:handle, brainType:'mock', brainConfig},201)).agent.id
  const a = await bot('alfa'), c = await bot('beta')
  const room = async (name,memberIds) => (await api('POST','/rooms',{name,memberIds},201)).room.id
  const roomId = await room('Diskusi',[a,c])
  const task = async title => (await api('POST','/tasks',{title,roomId},201)).task.id
  const t = await task('uji persetujuan')
  const hand = i => api('POST','/handoffs',
    {roomId,fromAgent,toAgent:a,intent:'tell',taskId:t,text:'pesan '+i}, i<4?201:202)
  for (let i=1;i<=3;i++) { await hand(i); await b.hub.whenIdle() }
  const {approval} = await hand(4)
  const decide = (id,decision) => api('POST','/approvals/'+id+'/decide',{decision})
  const approved = await decide(approval.id,'approve')
  await b.hub.whenIdle()
  console.log('handoff',approved.approval.status,!!b.db.prepare('SELECT executed_at FROM approvals WHERE id=?').get(approval.id).executed_at,
    (await api('GET','/handoffs')).handoffs.filter(x=>x.taskId===t).length,
    (await api('GET','/approvals?status=pending')).approvals.length)

  const long = await room('Panjang',[])
  for (let i=1;i<=205;i++) insertMessage(b.db,{roomId:long,senderId:fromAgent,kind:'chat',
    parts:[{type:'text',text:'riwayat '+i}]})
  const page = async after => (await api('GET','/rooms/'+long+'/messages?after_seq='+after+'&limit=200')).messages
  const first = await page(0)
  console.log('chat',first[0].seq,first.at(-1).seq,(await page(200)).length)

  const canceled = await task('tanpa pemilik')
  const path = '/tasks/'+canceled
  await api('POST',path+'/cancel',{})
  await api('POST',path+'/start',{},409)
  const after = (await api('GET',path)).task
  const active = '/tasks/'+await task('ulang mulai')
  const start = async () => (await api('POST',active+'/start',{})).task.executionId
  console.log('task',after.status,after.ownerAgent===fromAgent,(await start())!==(await start()),
    events.filter(e=>e.type==='task.updated').length)

  const slow = await bot('slow',{defaultReply:'abcdef',chunkSize:1,delayMs:80})
  const slowRoom = await room('Stop',[slow])
  const before = events.length
  await api('POST','/rooms/'+slowRoom+'/messages',{text:'@slow'},201)
  for (let i=0;i<100&&!events.slice(before).some(e=>e.type==='message.delta');i++)
    await new Promise(r=>setTimeout(r,5))
  await api('POST','/rooms/'+slowRoom+'/stop',{})
  await b.hub.whenIdle()
  const run = events.slice(before)
  console.log('stop',run.filter(e=>e.type==='message.delta').length,
    run.filter(e=>e.type==='message.created').map(e=>e.message.kind),
    run.filter(e=>e.type==='message.done').length)

  const item = (scope,importance) => writeContextItem(b.db,{
    workspaceId,scope,kind:'observation',importance,text:'catatan lokal'})
  item('/room/'+roomId,1)
  for(let i=0;i<55;i++) item('/global',10)
  const search = async q => (await api('GET','/memory/search?limit=50&'+q)).results
  console.log('memori',(await search('q=zzzznomatch')).length,
    (await search('q=')).filter(x=>x.scope.startsWith('/room/')).length,
    (await search('scope='+encodeURIComponent('/room/'+roomId))).length)

  const pending = requestApproval(b.db,{workspaceId,roomId,requestedBy:a,
    action:{type:'memory.write',summary:'contoh',params:{text:'contoh'}}})
  const rejected = await decide(pending.id,'reject')
  console.log('tolak',pending.expiresAt,rejected.approval.status,
    events.filter(e=>e.type==='approval.decided'&&e.approval.id===pending.id).length)

  const accountId='sintetis'
  const ids = ['satu','dua'].map(handle=>createAgent(b.db,{workspaceId,handle,displayName:handle,
    brainType:'muse-session',brainConfig:{accountId}}).id)
  b.db.prepare('INSERT INTO muse_usage_daily (account_id,date,tokens_in_est,tokens_out_est,messages) VALUES (?,?,80,20,1)')
    .run(accountId,jakartaToday())
  const totals = agentUsageToday(b.db,workspaceId).filter(x=>ids.includes(x.agentId))
  console.log('muse',totals.length,totals.reduce((sum,x)=>sum+x.estTokensIn+x.estTokensOut,0))

  const team = await room('Tim lama',[a,c])
  await api('POST','/rooms/'+team+'/messages',{text:'catatan tim',audience:[]},201)
  await api('DELETE','/rooms/'+team+'/members/'+c)
  const result = await api('DELETE','/agents/'+a)
  console.log('ruang',result.deleted.privateRoomIds.includes(team),
    b.db.prepare('SELECT count(*) AS n FROM messages WHERE room_id=?').get(team).n)
} finally { await b.close() }
```

| Keluaran acuan | Interpretasi |
| --- | --- |
| `handoff approved true 3 1` | B03. Sudah ditandai executed di DB, jumlah handoff masih tiga dan ada satu pending baru. |
| `chat 1 200 5` | B05. Halaman pertama 1–200, lima sisanya bisa dibaca bila kursor diteruskan. |
| `task canceled true true 0` | B09. Pemilik berubah walau start ditolak. Start ulang membuat ID eksekusi baru. Tidak ada event tugas lewat REST. |
| `stop 1 [ 'chat', 'system', 'error' ] 0` | B06. Satu delta, catatan Stop dan error tanpa event terminal. Jumlah delta bergantung penjadwalan. |
| `memori 50 0 1` | B10. Kata asing mengembalikan 50 hasil, filter lokal menemukan nol catatan ruang, filter tepat di engine menemukan satu. |
| `tolak null rejected 0` | B04. Tanggal kosong, keputusan ditolak tersimpan dan nol event keputusan untuk ID itu. |
| `muse 2 200` | B11. Dua baris agen mengulang 100 estimasi satu akun buatan. Pemetaan dibuat langsung di DB untuk mengisolasi agregasi. |
| `ruang true 0` | B01. Ruang tim dianggap pribadi dan semua pesannya terhapus. |

## V2 • Tampilan di Chrome melalui loopback

Simpan sebagai `ui.mjs` di akar salinan dan jalankan `node ui.mjs` setelah mengatur lokasi Chrome. Program hanya membuka SPA lokal, memakai mock brain serta menyuntikkan respons 403 pada pengiriman terakhir. Nilai 403 tersebut menguji reaksi klien, tanpa menyimpulkan bahwa izin server keliru.

```js
import { chromium } from 'playwright-core'
import { buildApp } from './apps/server/dist/app.js'
import { insertMessage } from './apps/server/dist/store.js'
const b = buildApp({dbPath: ':memory:', passphrase: 'contoh-lokal'})
let browser
try {
  await b.app.listen({port:0,host:'127.0.0.1'})
  const baseUrl='http://127.0.0.1:'+b.app.server.address().port
  let token
  const post=async(path,payload)=>(await b.app.inject({method:'POST',url:'/api/'+path,payload,headers: token?{authorization:'Bearer '+token}:{}})).json()
  const login=await post('auth/login',{passphrase:'contoh-lokal'})
  token=login.token
  const a=(await post('agents',{handle:'alfa',displayName:'Alfa',brainType:'mock',brainConfig:{defaultReply:'abcdefghijklmnop',chunkSize:1,delayMs:240}})).agent.id
  const roomId=(await post('rooms',{name:'Riset',memberIds:[a]})).room.id
  const room2=(await post('rooms',{name:'Lain',memberIds:[]})).room.id
  const bot=async handle=>(await post('agents',{handle,displayName:handle,brainType:'mock',
    brainConfig:{defaultReply:'balasan '+handle}})).agent.id
  const src=await bot('sumber'), dst=await bot('tujuan')
  const testRoom=(await post('rooms',{name:'Delegasi',memberIds:[src,dst],hopLimit:1})).room.id
  insertMessage(b.db,{roomId:testRoom,senderId:src,kind:'chat',parts:[{type:'text',text:'Sumber terpilih'}]})
  for(let i=1;i<=205;i++) insertMessage(b.db,{roomId,senderId:login.agentId??'user',kind:'chat',parts:[{type:'text',text:'Riwayat'+i}]})
  browser=await chromium.launch({executablePath:process.env.ASTAMESH_SMOKE_CHROMIUM,headless:true})
  const ctx=await browser.newContext({viewport:{width:1500,height:920}})
  await ctx.route('**/*', r=>r.request().url().startsWith(baseUrl+'/')?r.continue():r.abort())
  await ctx.addInitScript(c=>localStorage.setItem('astamesh.connection',JSON.stringify(c)),{baseUrl,token})
  const page=await ctx.newPage()
  page.setDefaultTimeout(6500)
  const requests=[]
  page.on('request',r=>{if(r.method()!=='GET')requests.push(r.method()+' '+new URL(r.url()).pathname)})
  await page.goto(baseUrl)
  const room=async text=>page.locator('#ruang-aktif').getByText(text,{exact:true}).click()
  await room('Riset')
  const log=page.getByRole('log')
  await log.getByText('Riwayat200',{exact:true}).waitFor()
  console.log('chat 200 / 205',await log.getByText('Riwayat200',{exact:true}).count(),await log.getByText('Riwayat205',{exact:true}).count())
  const box=page.locator('#composer')
  await box.fill('DraftRiset')
  await room('Lain')
  console.log('draft pindah',await box.inputValue())
  await room('Riset')
  const stop=page.getByRole('button',{name:'Hentikan agent yang sedang menulis'})
  await box.fill('@alfa mulai')
  await box.press('Control+Enter')
  await stop.click()
  await b.hub.whenIdle()
  await page.waitForTimeout(400)
  console.log('stop setelah idle',await stop.count(), 'tombol kirim',await page.getByRole('button',{name:'Kirim pesan',exact:true}).count())
  await room('Delegasi')
  const target=page.locator('section[aria-label="Agent tujuan"]')
  const mutations=requests.length
  await target.getByRole('button',{name:'Jeda',exact:true}).click()
  await page.getByText(/tujuan dijeda/).waitFor()
  console.log('jeda',requests.length-mutations)
  await log.getByRole('button',{name:'Handoff ke agent lain'}).click()
  await target.getByRole('button',{name:'Handoff ke sini'}).click()
  await log.getByText('balasan tujuan',{exact:true}).waitFor()
  await b.hub.whenIdle()
  console.log('delegasi',requests.slice(mutations).map(x=>x.split('/').pop()),
    b.db.prepare('SELECT COUNT(*) AS n FROM handoffs').get().n,
    b.db.prepare('SELECT COUNT(*) AS n FROM messages WHERE room_id=? AND sender_id=?').get(testRoom,dst).n)
  await room('Lain')
  await page.route('**/rooms/'+room2+'/messages',r=>r.fulfill({status:403,json:{error:'Ditolak sintetis'}}))
  await box.fill('Test403')
  await box.press('Control+Enter')
  await page.getByText('Ditolak sintetis',{exact:false}).first().waitFor()
  console.log('queue 403',await page.getByText(/1 pesan menunggu koneksi/).count())
  for (const ws of b.ws.wss.clients) ws.close()
  await page.getByText(/pesan antrean terkirim/).first().waitFor()
  console.log('retry',await page.getByText(/1 pesan antrean terkirim/).count(),
    await page.getByText(/1 pesan menunggu koneksi/).count())
  console.log(requests.map(x=>x.replace(/[0-9a-f-]{32,}/g,'ID')))
}finally{await browser?.close();await b.close()}
```

| Keluaran acuan | Harapan setelah koreksi |
| --- | --- |
| `chat 200 / 205 1 0` | B05. Pesan 205 tersedia di halaman pertama. |
| `draft pindah DraftRiset` | B07. Ruang Lain kosong ketika belum memiliki draf sendiri. |
| `stop setelah idle 1 tombol kirim 0` | B06. Setelah selesai, jumlah tombol Hentikan 0 dan Kirim 1. |
| `jeda 0` | B12. Tombol belum boleh menyatakan sukses jika tidak ada perubahan. Nilai nol adalah jumlah permintaan HTTP mutasi saat tombol ditekan. |
| `delegasi [ 'messages' ] 0 1` | B12. Hanya endpoint pesan dipanggil, nol handoff tersimpan dan agen yang baru saja dijeda masih menjawab sekali. Setelah F02 harus ada catatan handoff atau permintaan izin. |
| `queue 403 1` | B08. Tidak ada entri retry untuk penolakan tetap. Teks dapat diperbaiki. |
| `retry 1 1` | B08. Setelah koneksi WS lokal ditutup dan pulih, notifikasi “1 pesan antrean terkirim” dan label “1 pesan menunggu koneksi” sama-sama muncul. Setelah perbaikan, 403 tidak memicu keduanya. |

Untuk suite permanen pecah tiap skenario ke fixture mandiri. Tunggu event atau keadaan DOM yang ditargetkan sebagai pengganti jeda observasi. Contoh reconnect memakai akses internal ke server WS pada build JavaScript acuan. Saat membuat tes permanen gunakan kontrol koneksi dari fixture. B02, perilaku izin CLI B04 dan B13 masih memerlukan tes tersendiri sesuai spesifikasi.
