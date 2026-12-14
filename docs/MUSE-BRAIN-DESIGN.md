# Brain Sesi Muse — desain implementasi

Keputusan Bung 2026-12-14: bangun brain `muse-session` (login akun Muse), lalu brain login Gemini CLI.

## Batas (tetap berlaku)

- Hanya akun Muse milik Bung sendiri, login manual oleh Bung. Tidak ada pembuatan akun otomatis, penjualan akun, atau penyalahgunaan referral.
- Cookie/sesi disimpan terenkripsi di vault engine (AES-256-GCM), tidak pernah tampil di UI/log.
- Satu akun Muse = satu agent AstaMesh (konkurensi 1 per akun, antrean per akun).

## Jalur eksekusi v1: CDP DOM (pola magpie, MIT)

Gateway `hatch` (WS + Noise XX + protobuf) adalah jalur ideal jangka panjang, tetapi v1 memakai otomasi DOM yang terbukti:

1. **Hubungkan akun**: engine meluncurkan Chromium (Playwright/CDP) dengan profil persisten per akun di `data/muse-profiles/<accountId>/`. Bung login sendiri di jendela itu (desktop: jendela lokal; server publik: alur "hubungkan" membuka sesi browser yang bisa diambil alih Bung — v1 cukup untuk engine lokal/desktop dan engine VM dengan takeover).
2. **Deteksi login**: cookie `hatch_sess` ada → konfirmasi `GET /api/session` → pesan tes singkat harus dijawab akun sebelum status "terhubung".
3. **Kirim pesan**: satu halaman chat persisten per akun; ketik prompt ke composer muse.ai, kirim, lalu pantau bubble asisten terakhir (`.prose`) — streaming delta dari perubahan teks, rekonsiliasi `settle()` terhadap teks final; selesai bila teks stabil + indikator selesai.
4. **Konteks**: AstaMesh mengirim konteks ruang sebagai prompt terstruktur (sistem + riwayat terpilih + pesan pemicu), memakai thread sampingan/prefix anti-polusi agar obrolan antar agent tidak mencemari memori personal akun Muse.
5. **Kuota**: pre-send guard sederhana v1 — deteksi sinyal habis (teks kuota/429) → agent ditandai `quota_exhausted`, run dialihkan/ditunda dengan pesan jelas; probe usage menyusul.
6. **Error terstruktur**: `session_expired` (401 → minta login ulang), `busy` (429 antrean), `warming` (VM cold start, retry terbatas), `ui_changed` (selector gagal → error jujur + site-adapter selector bisa di-override di config agent).

## Integrasi AstaMesh

- `BrainType` baru `muse-session`; config: `{ accountId, threadMode: 'side'|'main', selectors? }`; rahasia: tidak ada (sesi di profil Chromium; cookie cadangan terenkripsi di vault bila profil hilang).
- API: `POST /api/muse-accounts` (mulai hubungkan), `GET /api/muse-accounts` (status), `POST /api/muse-accounts/:id/test`, `DELETE /api/muse-accounts/:id` (hapus profil + sesi). Per-user sejak 2026-12-14 (commit 2890502): setiap user mengelola akun Muse miliknya sendiri (kolom `user_id`, scope sesi user; token agent API ditolak); agent Sesi Muse hanya boleh memakai akun milik pembuatnya. Di workspace gabungan, member lain tetap bisa memicu run agent tersebut, tetapi tidak bisa melihat/mengelola akunnya. Ruang pribadi per agent tersedia dari kartu agent ("Ruang @handle").
- UI Pengaturan → "Akun Muse": daftar akun, status (terhubung/kedaluwarsa/kuota), tombol Hubungkan/Login ulang/Putus; form agent memilih brain Sesi Muse + akun.
- Anggaran: token tidak terukur dari DOM — catat `usageEstimated` dari panjang teks (karakter/4) dan tandai estimasi; budget guard memakai estimasi ini.

## Tes

- Unit: pemetaan error, settle/rekonsiliasi delta, antrean per akun, deteksi login dari cookie fixture.
- E2E lokal: Chromium headless ke halaman muse.ai tiruan (fixture HTML lokal meniru composer + bubble) — kirim → streaming → selesai. E2E akun asli: Bung login sekali, agent menjawab di Ruang Uji (dilakukan bersama Bung, bukan otomatis).
