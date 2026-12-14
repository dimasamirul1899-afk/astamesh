# Rencana Fitur Streaming Layar (Remote Desktop)

Status: **MVP lihat-saja terimplementasi + terverifikasi** (2026-12-14).
Implementasi: `apps/server/src/screen-share.ts` + `ScreenSharePanel` di web —
WebRTC browser-ke-browser, signaling HTTP terautentikasi (bukan WS device),
satu penonton, host menyetujui + memilih layar sendiri, tanpa audio/input,
fitur mati default (`ASTAMESH_SCREEN_SHARE=1` untuk menyalakan), TURN
ephemeral HMAC. Bukti uji di VPS (engine uji :8795, dua konteks Chromium,
fake capture): mode ICE biasa terhubung (host/srflx) dan mode paksa relay
terhubung lewat coturn turn.astastore.id (pasangan relay/relay, frame
ter-decode + bytes naik, Stop memutus capture). Detail operasional:
`docs/SCREEN-SHARING-MVP.md`. Keputusan §8 yang terjawab oleh MVP: host =
browser desktop (getDisplayMedia), consent = selalu prompt host, coturn di
VPS yang sama dengan cap relay 2 Mbps, penonton lintas perangkat via web,
berbagi lintas user TIDAK termasuk (akun + workspace sama), input
mouse/keyboard + capture native Tauri (DXGI/PipeWire) tetap pekerjaan
lanjutan. Dokumen ini hasil mempelajari
repo open-source streaming layar/remote desktop, lalu memetakannya ke arsitektur
AstaMesh yang sudah ada (engine Node + SQLite di VPS, web React, desktop
Electron, Android Capacitor, dan fitur Perangkat & Remote: device agent membuka
WS keluar ke engine sebagai relay).

## 1. Ringkasan eksekutif & rekomendasi

**Rekomendasi utama: WebRTC peer-to-peer antara perangkat host dan browser
penonton, dengan signaling menumpang kanal yang sudah ada di engine, dan TURN
(coturn) di VPS sebagai fallback relay.**

Alasannya:

- AstaMesh sudah punya dua dari tiga bahan wajib remote desktop: (a) registri
  perangkat per user + pairing + token hash-only, dan (b) kanal signaling
  persisten dua arah (WS user dan `/ws/device`). WebRTC hanya butuh signaling
  untuk tukar SDP/ICE — persis yang kanal itu sediakan. Tidak perlu server
  rendezvous baru seperti `hbbs` RustDesk.
- Aplikasi desktop AstaMesh adalah **Electron (Chromium)**: capture layar
  (`getDisplayMedia` + `setDisplayMediaRequestHandler` + `desktopCapturer`),
  encode video (H.264/VP8, hardware-accelerated bila GPU mendukung), dan
  `RTCPeerConnection` semuanya sudah ada di dalam Chromium. Host tidak butuh
  stack capture/encode native dari nol.
- Penonton cukup browser: elemen `<video>` + DataChannel untuk input. HP
  memakai web yang sama (responsif), tanpa aplikasi penonton terpisah.
- Media mengalir P2P bila NAT mengizinkan (~80% kasus dengan STUN), dan lewat
  TURN hanya bila perlu (NAT simetris/CGNAT/firewall ketat). TURN tidak
  melakukan transcode — CPU VPS nyaris tidak terbebani; yang terbebani hanya
  bandwidth, dan itu bisa dibatasi dengan cap bitrate.
- Enkripsi media DTLS-SRTP bersifat end-to-end antara host dan penonton;
  engine dan TURN hanya melihat ciphertext. Ini menyamai janji keamanan
  RustDesk (relay hanya meneruskan ciphertext) tanpa protokol kustom.

**Alternatif yang ditolak:**

| Alternatif | Alasan ditolak |
|---|---|
| Embed/fork RustDesk | Lisensi **AGPL-3.0**: menjalankan versi modifikasi sebagai layanan jaringan mewajibkan source dibuka ke pengguna layanan — tidak cocok dengan model SaaS AstaMesh. Selain itu RustDesk adalah aplikasi utuh (Flutter + protokol protobuf kustom); meng-embed berarti memelihara fork besar. Pola arsitekturnya (rendezvous/relay terpisah, relay buta terhadap isi) kita adopsi sebagai *pola*, bukan kode. |
| Jalankan MeshCentral sebagai server kedua | Lisensi Apache-2.0 memang ramah embed, tetapi MeshCentral adalah RMM utuh dengan agent dan registri perangkatnya sendiri — akan menduplikasi registri perangkat AstaMesh dan memecah pengalaman user ke dua konsol. Jalur KVM-nya berbasis RFB (framebuffer), yang lebih lambat dari video WebRTC untuk konten bergerak. Kita pelajari polanya (agent connect-out, relay default, WebRTC sebagai upgrade), bukan servernya. |
| Apache Guacamole (gateway RDP/VNC/SSH → HTML5) | Guacamole adalah gateway ke server RDP/VNC yang *sudah bisa dijangkau jaringan* oleh `guacd`. Perangkat user AstaMesh berada di belakang NAT rumah/kantor; Guacamole tidak menyelesaikan NAT traversal — tetap butuh tunnel/agent, jadi tidak menggantikan apa pun yang sudah kita punya, sambil menambah stack Java + daemon C di VPS 2 vCPU. Cocok sebagai fitur terpisah kelak ("akses RDP server kantor"), bukan jalur streaming layar utama. |
| noVNC + websockify (RFB ke browser) | RFB mengirim delta framebuffer (Tight/ZRLE/hextile), bukan codec video hardware. Teks statis hemat, tetapi video/animasi/scroll besar cepat terasa patah dan boros CPU di host. Tetap berguna sebagai *fallback* sempit (mis. host Linux X11 tanpa GPU), bukan jalur utama. |
| Sunshine + Moonlight (protokol GameStream) | Latensinya terbaik di kelasnya (DXGI → NVENC <2 ms, UDP+FEC), tetapi dirancang untuk LAN: tidak ada NAT traversal bawaan (pengguna memakai VPN/Tailscale), tidak ada penonton web, dan pairing-nya model game-streaming. Kita ambil pelajarannya (capture zero-copy, encode hardware, UDP, bitrate adaptif), bukan protokolnya. |
| SFU (mediasoup/Janus) sejak awal | SFU menyelesaikan masalah *banyak penonton*. Remote desktop AstaMesh adalah 1:1 (satu user, perangkatnya sendiri). P2P + TURN lebih sederhana dan lebih murah; SFU dievaluasi ulang hanya bila fitur "bagikan layar ke banyak user" masuk scope. |

## 2. Perbandingan proyek yang diteliti

| Proyek | Lisensi | Bahasa/stack | Model koneksi | Codec | Input | Kematangan | Relevansi untuk AstaMesh |
|---|---|---|---|---|---|---|---|
| [RustDesk](https://github.com/rustdesk/rustdesk) | AGPL-3.0 | Rust + Flutter UI | Rendezvous `hbbs` (ID + UDP hole punching) → P2P; relay `hbbr` bila gagal. Protokol protobuf kustom + KCP, E2EE NaCl (X25519 + XSalsa20-Poly1305) | VP8/VP9/AV1 software (libvpx/libaom), H.264/H.265 hardware via FFmpeg (`hwcodec`: NVENC/QuickSync/VideoToolbox); QoS adaptif | Crate `enigo` (SendInput/XTest/CGEvent per platform) | Sangat matang (135k★, rilis rutin, semua platform termasuk Android/iOS) | Referensi pola terbaik: pisahkan rendezvous dari relay; relay buta; capture per platform di satu abstraksi (`scrap`). **Pola saja — AGPL melarang embed ke SaaS tertutup.** |
| [MeshCentral](https://github.com/Ylianst/MeshCentral) | Apache-2.0 | Node.js server; agent C/JS per platform | Agent connect-out TLS+WS ke server; sesi di-relay server secara default; WebRTC opsional untuk jalur langsung browser↔agent | RFB (KVM via noVNC tertanam) untuk desktop; RDP stack sendiri | Lewat protokol KVM/RDP agent | Matang (sejak 2017, 7,9k★, fitur RMM lengkap: terminal, file, Intel AMT, rekaman sesi) | Bukti bahwa model "agent connect-out + relay server + upgrade WebRTC" bekerja di Node — stack yang sama dengan engine AstaMesh. Agent Android-nya view-only (MediaProjection) — preseden batasan Android. |
| [Apache Guacamole](https://github.com/apache/guacamole-server) | Apache-2.0 | Java webapp + daemon C (`guacd`) | Gateway: browser ↔ webapp ↔ `guacd` ↔ server RDP/VNC/SSH. Tanpa NAT traversal; target harus terjangkau `guacd` | Rendering server-side ke protokol Guacamole (canvas); plugin RDP memakai FreeRDP | Event diterjemahkan `guacd` ke protokol target | Matang (rilis 1.6.0, 2025) | Pelajaran: rendering server-side membebani CPU server dan latensi HTML5 terasa untuk video. Tidak cocok sebagai jalur utama; kandidat fitur "gateway RDP" terpisah. |
| [noVNC](https://github.com/novnc/noVNC) + websockify | MPL-2.0 (core) | JavaScript client; Python proxy | Browser ↔ WebSocket ↔ websockify ↔ TCP VNC server (RFB end-to-end) | Encoding RFB: Tight/ZRLE/hextile (delta region + zlib/JPEG), tanpa codec video hardware | RFB pointer/key event | Matang & stabil (v1.7.0) | Client browser paling sederhana; cocok fallback X11. Kelemahan: performa konten bergerak, auth VNC lemah (password 8 karakter) — wajib TLS + auth di depannya. |
| [Sunshine](https://github.com/LizardByte/Sunshine) + [Moonlight](https://github.com/moonlight-stream/moonlight-qt) | GPL-3.0 (Sunshine) / GPL-3.0 (Moonlight) | C++ | Protokol NVIDIA GameStream: TCP control + UDP video/audio/input, FEC. Tanpa NAT traversal (LAN/VPN) | H.264/HEVC/AV1 hardware (NVENC/AMF/QuickSync/VAAPI), 1,4–1,9 ms encode | Input gamepad/mouse/keyboard via UDP | Matang untuk gaming (4K120, latensi total <20 ms LAN) | Standar emas latensi: capture zero-copy (DXGI Desktop Duplication dari VRAM), encode silicon, UDP tanpa head-of-line blocking. Target kualitas yang dikejar jalur WebRTC kita di WAN (~40–90 ms). |
| WebRTC murni: [pion](https://github.com/pion/webrtc) (Go), [aiortc](https://github.com/aiortc/aiortc) (Python), [werift](https://github.com/shinyoshiaki/werift-webrtc) (TS), [coturn](https://github.com/coturn/coturn), [mediasoup](https://github.com/versatica/mediasoup)/[Janus](https://github.com/meetecho/janus-gateway) (SFU) | MIT/BSD/ISC (coturn BSD-3) | Go/Python/TS/C++ | ICE: host/srflx (STUN) → relay (TURN). Signaling bebas (WS kita). SFU hanya untuk multi-penonton | H.264/VP8/VP9/AV1 sesuai negosiasi SDP; browser decode hardware | DataChannel (SCTP) untuk event input | Standar industri; browser native | Jalur yang dipilih. Untuk host Node headless, werift (MIT, pure-TS, interop teruji vs Chromium) adalah kandidat; untuk host Electron, WebRTC Chromium bawaan lebih kuat (GCC bandwidth estimation, HW encode). |

Catatan lisensi menyeluruh: AstaMesh adalah clean-room (lihat `NOTICE.md`).
Proyek AGPL/GPL (RustDesk, Sunshine, Moonlight) hanya dipelajari polanya.
Komponen yang kelak benar-benar dipakai (coturn BSD-3, werift MIT, libdatachannel
MPL-2.0 bila dipilih) semuanya permisif dan wajib dicatat di `NOTICE.md` saat
implementasi.

## 3. Capture & input per platform (temuan riset)

| Platform | Capture | Input injection | Batasan penting |
|---|---|---|---|
| Windows | DXGI Desktop Duplication (zero-copy dari VRAM) — jalur yang dipakai Sunshine & Chromium/Electron | `SendInput` | Input ke jendela elevated/UAC diblokir Windows (UIPI) kecuali proses berjalan elevated/service. Layar login (Winlogon) butuh service SYSTEM — di luar scope awal. |
| Linux X11 | XShm/XDamage (framebuffer + damage region) | XTest (`XTestFakeMotionEvent`/`KeyEvent`) | X11 mengizinkan proses sesi membaca framebuffer & menyuntik input — mudah, tetapi model keamanan longgar. |
| Linux Wayland | Wajib lewat `xdg-desktop-portal` ScreenCast → stream PipeWire (DMA-BUF). Compositor memiliki dialog persetujuan | Portal RemoteDesktop (libei) atau `/dev/uinput` | **Batasan terbesar di Linux modern:** dialog persetujuan per sesi (mitigasi: restore token portal agar persetujuan diingat); greeter/login screen tidak bisa di-capture; perilaku berbeda antar compositor (GNOME/KDE punya RemoteDesktop portal, wlroots tidak — wlroots memakai protokol screencopy + virtual input). Di Electron, `desktopCapturer.getSources` di PipeWire hanya mengembalikan satu sumber (portal yang memilih). |
| macOS | ScreenCaptureKit (jalur Chromium modern) | CGEvent | Izin TCC Screen Recording (+ Accessibility untuk input) harus diberikan manual oleh user di System Settings; tidak bisa diminta programatis. Notarization memengaruhi distribusi. |
| Android | MediaProjection (dialog persetujuan sistem per sesi, foreground service + notifikasi persisten) | `AccessibilityService.dispatchGesture` (terbatas) | Tanpa root: **view-only adalah default yang aman** (preseden MeshCentral Android). Input via Accessibility: gestur terbatas, bervariasi per OEM, dan **kebijakan Play membatasi Accessibility API untuk tujuan aksesibilitas** — risiko penolakan/suspend bila dipakai untuk remote control umum. Konten `FLAG_SECURE` (bank, DRM) tampil blank; lock screen tidak bisa dikelola; token MediaProjection sekali pakai sejak Android 14. |
| Browser (host dari web) | `getDisplayMedia` (picker bawaan OS/browser) | — (browser tidak bisa menyuntik input ke OS) | Hanya cocok untuk "bagikan layar tab/desktop dari web" satu arah tanpa kendali — bukan remote desktop. HP tidak mendukung `getDisplayMedia` untuk share layar. |

## 4. Codec & latensi

- **H.264 sebagai codec utama**: decode hardware ada di semua HP dan browser;
  encode hardware tersedia di Chromium Windows/macOS (NVENC/QuickSync/AMF/
  VideoToolbox) dan VAAPI di Linux. VP8 sebagai fallback negosiasi; AV1
  menyusul bila hardware kedua ujung mendukung (encode AV1 software terlalu
  lambat untuk real-time).
- **Anggaran latensi glass-to-glass**: capture ~1 frame (16 ms @60fps) +
  encode HW 2–15 ms + jaringan (RTT/2 + jitter buffer WebRTC ~20–40 ms) +
  decode 2–10 ms + display. Target realistis WAN: **<150 ms** terasa responsif
  untuk desktop; LAN <60 ms. Pembanding: Sunshine/Moonlight 40–90 ms di
  internet untuk 1080p60 H.264.
- **Adaptasi bitrate**: pakai congestion control bawaan WebRTC (transport-wide
  CC / GCC di Chromium). Profil awal: 1080p30, cap 4 Mbps untuk konten
  desktop; turunkan resolusi/fps sebelum menurunkan kualitas teks (teks adalah
  konten utama remote desktop — lebih baik 720p tajam daripada 1080p buram).
- **Keyframe on demand**: penonton meminta keyframe (PLI/FIR) saat join,
  resize, atau packet loss berat; host juga mengirim keyframe periodik jarang
  (mis. tiap 10 dtk) sebagai pengaman. Mode "teks tajam": pertimbangkan
  encoding dengan `contentHint = 'detail'` pada track layar agar encoder
  memprioritaskan ketajaman atas kelancaran gerak.
- **Kursor**: render kursor lokal di penonton (posisi dari DataChannel) agar
  gerakan mouse terasa instan tanpa menunggu frame berikutnya; kursor remote
  asli disembunyikan dari stream bila capture mendukung.

## 5. Arsitektur usulan untuk AstaMesh

```
┌──────────────────────┐   signaling (SDP/ICE, WS)   ┌────────────────────┐
│  Perangkat host      │◄────────────────────────────►│  Engine AstaMesh   │
│  (PC user)           │   /ws/device (sudah ada)     │  (VPS)             │
│                      │                              │  - registri device │
│  Electron desktop /  │   persetujuan sesi (WS)      │  - token sesi      │
│  device agent        │◄────────────────────────────►│  - audit sesi      │
│  ├─ capture layar    │                              └─────────┬──────────┘
│  ├─ encode H.264     │                                        │ signaling
│  ├─ helper input     │                                        │ (WS user)
│  └─ RTCPeerConnection│                              ┌─────────▼──────────┐
└──────────┬───────────┘                              │  Penonton          │
           │                                          │  (web / HP)        │
           │        media DTLS-SRTP (P2P langsung)    │  <video> +         │
           ├─────────────────────────────────────────►│  RTCPeerConnection │
           │        atau via TURN bila P2P gagal      │  + DataChannel     │
           │   ┌──────────────────┐                   └────────────────────┘
           └──►│  coturn (VPS)    │──────────────────────────►  (ciphertext saja)
               │  relay UDP/TCP   │
               └──────────────────┘
```

Alur sesi:

1. Penonton (sesi user A) meminta sesi layar ke perangkat miliknya dari UI
   Perangkat. Engine memeriksa kepemilikan, lalu membuat **token sesi sekali
   pakai** (terikat user + device + kedaluwarsa pendek) dan mengirim permintaan
   ke perangkat lewat `/ws/device`.
2. Perangkat menampilkan **prompt persetujuan** (terima/tolak, timeout 30 dtk)
   — atau menerima otomatis bila kebijakan perangkat "percaya" aktif (lihat
   keputusan pemilik §8). Selama sesi aktif, indikator persisten tampil di
   perangkat (tray/banner) dengan tombol putuskan.
3. Setelah disetujui, host dan penonton bertukar SDP/ICE lewat engine
   (signaling), lalu media mengalir P2P (STUN) atau via coturn (TURN).
   Engine tidak pernah menyentuh media.
4. Input penonton (mouse/keyboard) dikirim lewat DataChannel terenkripsi yang
   sama; helper native di host menerjemahkannya ke `SendInput` (Windows),
   XTest/libei/uinput (Linux), CGEvent (macOS). Input hanya aktif bila sesi
   disetujui dalam mode kendali; mode lihat-saja tidak membuka jalur input.
5. Sesi berakhir (penonton menutup, host menolak/memutus, timeout idle, atau
   perangkat offline) → engine mencatat audit: siapa, perangkat apa, mulai/
   selesai, mode (lihat/kendali), jalur (P2P/TURN), estimasi byte.

Komponen yang dibangun:

- **Engine**: endpoint sesi layar (minta/setujui/tolak/akhiri), relay signaling
  SDP/ICE antara WS user dan `/ws/device`, penerbitan kredensial TURN
  berumur pendek (HMAC `use-auth-secret` coturn), tabel `screen_sessions`
  (audit), kebijakan per perangkat (`screen_policy`: selalu tanya / percaya /
  nonaktif).
- **coturn di VPS**: UDP 3478 + rentang port relay; `denied-peer-ip` untuk
  rentang privat (relay tidak boleh dipakai memindai jaringan internal VPS);
  kredensial per sesi dari engine, bukan password statis. TURN harus
  terjangkau langsung (bukan lewat proxy Cloudflare orange-cloud) — DNS record
  khusus DNS-only untuk host TURN.
- **Host desktop (Electron)**: jendela/renderer tersembunyi menjalankan
  `getDisplayMedia` (handler main memilih sumber via `desktopCapturer`),
  `RTCPeerConnection` ke penonton, DataChannel input → IPC ke helper native
  kecil per platform (proses terpisah, pola AirBridge: helper menerima
  perintah terstruktur terbatas, bukan shell bebas).
- **Host headless (device agent Node, fase lanjut)**: WebRTC via werift +
  capture/encode via subprocess ffmpeg (ddagrab di Windows, x11grab/PipeWire
  di Linux) menghasilkan H.264 RTP. Lebih fleksibel untuk mesin tanpa GUI
  Electron, tetapi permukaan kegagalan lebih besar — bukan MVP.
- **Penonton web**: komponen React pemutar layar (`<video>`, overlay kursor
  lokal, pemetaan koordinat pointer → koordinat host, keyboard capture dengan
  tombol lepas fokus, indikator kualitas/jalur P2P-vs-TURN, tombol minta
  keyframe/refresh).

## 6. Keamanan

- **Persetujuan di perangkat**: default setiap sesi meminta persetujuan di
  perangkat host (prompt terima/tolak + siapa yang meminta). Mode "percaya"
  (auto-terima untuk perangkat sendiri) hanya bila pemilik mengaktifkannya
  eksplisit per perangkat; indikator sesi aktif + tombol putuskan selalu
  tampil di host selama sesi berjalan, termasuk mode percaya.
- **Token sesi sekali pakai**: token layar berbeda dari device token; dibuat
  engine per permintaan, terikat (user, device, mode), kedaluwarsa ≤5 menit
  untuk memulai, tidak bisa dipakai ulang. Token tidak pernah lewat URL.
- **Enkripsi**: media + DataChannel terenkripsi DTLS-SRTP end-to-end antara
  host dan penonton. TURN dan engine hanya meneruskan ciphertext. Signaling
  berjalan di WS terautentikasi yang sudah ada (TLS).
- **Batasan kepemilikan**: fase awal hanya perangkat milik sendiri yang bisa
  di-remote. Berbagi layar ke user lain (skenario bantuan/support) adalah fase
  lanjut yang mewajibkan persetujuan eksplisit dua pihak + audit lebih ketat.
- **Audit**: setiap sesi tercatat (`screen_sessions`): peminta, perangkat,
  mode, waktu, jalur, hasil (disetujui/ditolak/timeout). Rekaman video sesi
  tidak dibuat secara default (privasi + storage); bila kelak dibutuhkan,
  itu keputusan pemilik tersendiri.
- **Helper input adalah permukaan serangan**: helper menerima hanya perintah
  input terstruktur (gerak/klik/scroll/ketik dengan daftar tombol terbatas)
  dari proses Electron lokal, bukan dari jaringan langsung; tidak ada jalur
  eksekusi perintah bebas dari DataChannel. Jalur exec perangkat yang sudah
  ada tetap terpisah dengan persetujuannya sendiri.
- **Kredensial TURN**: HMAC berumur pendek per sesi; secret coturn hanya di
  engine; `denied-peer-ip` privat + `no-multicast-peers` wajib.

## 7. Fase implementasi

Kompleksitas relatif: S (kecil), M (sedang), L (besar), XL (sangat besar).

| Fase | Isi | Kompleksitas | Catatan risiko |
|---|---|---|---|
| 0. Spike | Electron capture → WebRTC → penonton web di LAN; ukur latensi & bitrate nyata | S | Membuktikan pipeline sebelum investasi besar. |
| 1. MVP lihat-saja (Windows) | Sesi layar satu arah dari desktop Electron Windows ke web/HP; signaling via engine; STUN + coturn; prompt persetujuan + indikator + audit | M | Fondasi keamanan & sesi harus benar sejak fase ini. |
| 2. Kendali input (Windows) | Helper `SendInput` (mouse + keyboard), kursor lokal di penonton, mode lihat/kendali | M | UIPI: jendela elevated tidak bisa dikendalikan tanpa elevasi — komunikasikan di UI. |
| 3. Linux X11, lalu Wayland | X11: capture + XTest. Wayland: portal ScreenCast/RemoteDesktop + restore token | M (X11) / L (Wayland) | Wayland: dialog persetujuan, perbedaan compositor, greeter tidak terjangkau. |
| 4. Android lihat-saja | Plugin Capacitor MediaProjection; persetujuan sistem per sesi; encode H.264 hardware (MediaCodec) | M | `FLAG_SECURE` blank; token sekali pakai; notifikasi persisten wajib. Input Android **tidak** termasuk (lihat keputusan §8). |
| 5. Kualitas & kenyamanan | Multi-monitor (pilih sumber), clipboard teks dua arah, adaptasi bitrate/resolusi lebih halus, audio sistem (opsional) | M–L | Clipboard & audio menambah permukaan izin per platform. |
| 6. Lanjutan | macOS host (TCC + notarization), host headless Node (werift+ffmpeg), berbagi ke user lain dengan persetujuan, evaluasi SFU bila multi-penonton dibutuhkan | L–XL | macOS: izin manual + biaya distribusi; multi-penonton mengubah ekonomi bandwidth. |

Risiko lintas fase:

- **Bandwidth TURN di VPS 2 vCPU**: coturn sendiri ringan (tanpa transcode),
  tetapi sesi relay 1080p menelan ~2–5 Mbps dua arah di VPS. Di Indonesia,
  CGNAT operator seluler dan sebagian ISP membuat porsi relay berpotensi
  lebih tinggi dari patokan global ~20%. Mitigasi: cap bitrate sesi relay
  (mis. 2,5 Mbps), profil 720p untuk relay, dan pantau pemakaian; opsi
  memindah coturn ke VPS kecil terpisah bila kuota VPS utama tertekan.
- **Latensi WAN**: tidak akan menyamai LAN; target <150 ms realistis.
  Pengguna di jaringan seluler akan merasakan jeda — UI harus jujur
  menampilkan kualitas/jalur.
- **Wayland & macOS** adalah dua sumber friksi platform terbesar; keduanya
  sengaja bukan MVP.
- **Permukaan penyalahgunaan**: fitur remote desktop adalah target klasik
  penipuan dukungan palsu. Prompt persetujuan yang jelas (menyebut nama
  peminta), indikator persisten, dan audit adalah mitigasi wajib, bukan
  pelengkap.

## 8. Keputusan yang perlu diambil pemilik sebelum implementasi

1. **Bentuk host utama**: desktop Electron sebagai host (rekomendasi — capture
   & encode sudah tersedia) — setuju, atau host headless Node harus didahulukan?
2. **Kebijakan persetujuan**: selalu prompt di perangkat, atau boleh mode
   "percaya" (auto-terima) untuk perangkat sendiri dengan indikator tetap tampil?
3. **Anggaran TURN**: coturn di VPS yang sama (cap bitrate relay) atau VPS
   terpisah khusus relay? Berapa batas bandwidth bulanan yang diterima?
4. **Android**: cukup lihat-saja selamanya, atau input Android dikejar meski
   berisiko kebijakan Play (Accessibility) / hanya untuk distribusi sideload?
5. **macOS**: masuk scope? (Membutuhkan izin TCC manual per user + notarization
   berbayar untuk distribusi mulus.)
6. **Berbagi ke user lain** (remote bantuan antar-user AstaMesh): masuk scope
   fase lanjut, atau fitur ini murni perangkat sendiri?
7. **Audio sistem** ikut di-stream, atau video + input saja?
8. **Rekaman sesi**: perlu (audit visual) atau cukup audit metadata?
9. **Target kualitas default**: 1080p30 cap 4 Mbps (rekomendasi awal) atau
   lebih hemat (720p) demi bandwidth?

## 9. Referensi

- RustDesk — https://github.com/rustdesk/rustdesk (AGPL-3.0; pola rendezvous/relay)
- MeshCentral — https://github.com/Ylianst/MeshCentral (Apache-2.0; agent connect-out, relay + WebRTC)
- MeshCentral Android Agent, batasan remote desktop — https://ylianst.github.io/MeshCentralAndroidAgent/remote-desktop.html
- Apache Guacamole, arsitektur — https://apache.googlesource.com/guacamole-manual/+/0ee38117010576f7b87551e8bd773c31d98f0751/src/guacamole-architecture.md
- noVNC — https://github.com/novnc/noVNC (MPL-2.0)
- Sunshine — https://github.com/LizardByte/Sunshine; Moonlight — https://github.com/moonlight-stream/moonlight-qt (GPL-3.0; pola latensi rendah)
- coturn — https://github.com/coturn/coturn (BSD-3; TURN + kredensial HMAC)
- werift — https://github.com/shinyoshiaki/werift-webrtc (MIT; WebRTC pure-TS untuk host Node)
- pion/webrtc — https://github.com/pion/webrtc; aiortc — https://github.com/aiortc/aiortc; mediasoup — https://github.com/versatica/mediasoup; Janus — https://github.com/meetecho/janus-gateway
- Electron `desktopCapturer` — https://az.electronjs.org/docs/latest/api/desktop-capturer
