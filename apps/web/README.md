# @astamesh/web

SPA AstaMesh — dipakai web, Electron (Windows/Linux), dan Capacitor (Android).
Kontrak: `docs/DESIGN.md` §7–§8; desain visual: `research/bedah-design-skills.md` §3.

## Menjalankan

```bash
npm install            # dari root monorepo
npm run dev:web        # Vite dev di :5173
```

Mode mock (tanpa engine, data simulasi + streaming):

```bash
VITE_MOCK=1 npm run dev -w @astamesh/web
```

Mode engine nyata: jalankan engine (`npm run dev:server`, port 8787), lalu buka UI.
Layar koneksi meminta passphrase engine (ditukar token sesi) atau token Bearer langsung.
Alamat engine kosong = origin yang sama — dev/preview mem-proxy `/api` dan `/ws`
ke `VITE_ENGINE_PROXY` (default `http://127.0.0.1:8787`) karena engine tidak mengirim CORS.

## Build

```bash
npm run build -w @astamesh/web   # tsc strict + vite build → dist/
npm run preview -w @astamesh/web # :4173
```

## Catatan kontrak klien

- `message.delta` memakai `messageId` provisional yang berbeda dari id final
  `message.created` — UI membuat bubble provisional lalu menggantinya saat final tiba.
- Pesan `kind: 'tool_trace'` dari engine dilampirkan ke pesan induknya (`replyTo`).
- `approval.requested` disiarkan ke semua klien terautentikasi; UI menampilkannya
  di room terkait dan memberi toast bila room lain.
- Klien mengirim `room.subscribe` untuk setiap room setelah daftar room dimuat;
  saat WS tersambung kembali, pesan yang terlewat diambil ulang.
- Engine belum menyediakan endpoint stop-run; tombol Stop melaporkan hal itu apa adanya.
