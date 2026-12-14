# AstaMesh Device Agent

Menghubungkan PC/perangkat ini ke akun AstaMesh Anda, agar Anda bisa
menjalankan perintah di perangkat ini dari web atau HP — dari mana
saja, selama perangkat menyala dan agent berjalan.

Agent menghubung **keluar** ke engine AstaMesh lewat WebSocket
(relay), jadi tidak perlu port forwarding atau IP publik — bekerja di
belakang router/NAT rumah, mirip cara Tailscale bekerja. Ini remote
**perintah**, bukan streaming layar.

## Syarat

- Node.js ≥ 18 di perangkat ini.
- Akun AstaMesh (login di https://mesh.astastore.id).

## Hubungkan perangkat (sekali)

1. Buka AstaMesh → halaman **Perangkat** → **Hubungkan perangkat**.
   Anda mendapat kode pairing 8 karakter (berlaku 10 menit).
2. Di perangkat ini:

```bash
cd apps/device-agent
npm install
node agent.mjs --engine https://mesh.astastore.id --pair <KODE>
```

Pairing menyimpan token perangkat ke `~/.astamesh-device.json`
(permission 0600). Token tidak pernah ditampilkan lagi; cabut akses
kapan pun dari halaman Perangkat.

## Jalankan agent

```bash
node agent.mjs
```

Agent reconnect otomatis bila jaringan/engine terputus. Hentikan
dengan Ctrl+C.

## Jalankan otomatis saat perangkat menyala

### Windows (Task Scheduler)

1. Buka **Task Scheduler** → **Create Basic Task**.
2. Trigger: **When I log on**.
3. Action: **Start a program**
   - Program: `node`
   - Arguments: `"C:\path\ke\astamesh\apps\device-agent\agent.mjs"`
   - Start in: folder `apps\device-agent`
4. Selesai. Agent berjalan tiap Anda login.

### Linux (systemd user)

Buat `~/.config/systemd/user/astamesh-device-agent.service`:

```ini
[Unit]
Description=AstaMesh Device Agent
After=network-online.target

[Service]
WorkingDirectory=%h/astamesh/apps/device-agent
ExecStart=/usr/bin/node %h/astamesh/apps/device-agent/agent.mjs
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
```

Lalu:

```bash
systemctl --user daemon-reload
systemctl --user enable --now astamesh-device-agent
```

## Keamanan

- Hanya pemilik akun yang bisa memerintah perangkatnya; perangkat
  antar-user terisolasi.
- Perintah destruktif (mis. `rm -rf /`, `format`, `shutdown`) selalu
  menunggu persetujuan Anda di UI sebelum dijalankan.
- Setiap perintah tercatat di riwayat perangkat (audit).
- Cabut perangkat dari halaman Perangkat untuk memutus akses seketika;
  agent berhenti sendiri saat dicabut.
- Perintah berjalan dengan hak user yang menjalankan agent — jalankan
  agent sebagai user biasa, bukan administrator/root, kecuali memang
  dibutuhkan.
