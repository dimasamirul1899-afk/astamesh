// Data mock realistis untuk mode VITE_MOCK=1 — ekosistem agent ASTA.
import type { Agent, Approval, ContextItem, KnowledgeItem, Message, Room, Task, UsageSummary } from './types';

const now = Date.now();
const iso = (minsAgo: number) => new Date(now - minsAgo * 60_000).toISOString();

export const ME_ID = 'human-bung';

export const mockAgents: Agent[] = [
  { id: ME_ID, handle: '@bung', displayName: 'Bung Asta', hue: 210, kind: 'human', status: 'online', aiState: 'idle', card: { skills: [], tags: ['owner'], capabilities: [] }, tokensToday: 0 },
  { id: 'malika', handle: '@malika', displayName: 'Malika', hue: 210, kind: 'api', status: 'busy', aiState: 'tool-calling', model: 'muse-spark-1.3', card: { skills: ['orkestrasi', 'riset', 'deploy'], tags: ['co-pilot', 'cloud'], capabilities: ['memory.search', 'task.create', 'handoff'] }, quotaRemaining: 62, quotaResetAt: iso(-420), tokensToday: 184_230, currentTask: 'Bedah repo multi-agent', secretStored: true },
  { id: 'ravel', handle: '@ravel', displayName: 'Ravel', hue: 155, kind: 'api', status: 'online', aiState: 'idle', model: 'gpt-6.1-sol', card: { skills: ['devops', 'vps', 'pm2', 'nginx'], tags: ['infra'], capabilities: ['shell', 'memory.search'] }, quotaRemaining: 81, tokensToday: 96_410, secretStored: true },
  { id: 'veyra', handle: '@veyra', displayName: 'Veyra', hue: 330, kind: 'api', status: 'online', aiState: 'idle', model: 'claude-sonnet', card: { skills: ['frontend', 'ui', 'react'], tags: ['design'], capabilities: ['memory.search', 'task.create'] }, quotaRemaining: 47, tokensToday: 58_902, secretStored: true },
  { id: 'nara', handle: '@nara', displayName: 'Nara', hue: 75, kind: 'api', status: 'offline', aiState: 'idle', model: 'gemini-pro', card: { skills: ['konten', 'copywriting'], tags: ['content'], capabilities: ['memory.search'] }, quotaRemaining: 90, tokensToday: 12_340, secretStored: true },
  { id: 'codex', handle: '@codex', displayName: 'Codex Builder', hue: 250, kind: 'cli', status: 'limited', aiState: 'idle', model: 'codex exec', card: { skills: ['coding', 'refactor', 'test'], tags: ['builder', 'cli'], capabilities: ['shell', 'file.write'] }, quotaRemaining: 8, quotaResetAt: iso(-180), tokensToday: 412_770, secretStored: true },
  { id: 'asta', handle: '@asta', displayName: 'Asta', hue: 25, kind: 'api', status: 'online', aiState: 'idle', model: 'gpt-6.1-sol', card: { skills: ['finance', 'commerce'], tags: ['bisnis'], capabilities: ['memory.search'] }, quotaRemaining: 74, tokensToday: 31_205, secretStored: true },
];

export const mockRooms: Room[] = [
  { id: 'room-utama', name: 'Ruang Utama', topic: 'Koordinasi harian ekosistem ASTA', mode: 'open', memberIds: [ME_ID, 'malika', 'ravel', 'veyra', 'nara', 'codex', 'asta'], unread: 0, lastActivity: iso(2), stretchCount: 7, budgetTokens: 2_000_000, budgetUsed: 795_857 },
  { id: 'room-astamesh', name: 'Pembangunan AstaMesh', topic: 'Engine, UI, dan rilis empat platform', mode: 'workflow', memberIds: [ME_ID, 'malika', 'veyra', 'codex', 'ravel'], unread: 3, lastActivity: iso(5), stretchCount: 12, budgetTokens: 3_000_000, budgetUsed: 1_204_500 },
  { id: 'room-infra', name: 'Infra & VPS', topic: 'Tunnel, PM2, insiden server', mode: 'sequential', memberIds: [ME_ID, 'ravel', 'malika'], unread: 0, lastActivity: iso(64), stretchCount: 0, budgetUsed: 88_200 },
  { id: 'room-konten', name: 'Konten & Jayva', topic: 'Bab harian, Taqrib, komentar Facebook', mode: 'moderator', memberIds: [ME_ID, 'nara', 'malika'], unread: 1, lastActivity: iso(180), stretchCount: 2, budgetUsed: 45_100 },
];

let seq = 0;
const msg = (m: Partial<Message> & Pick<Message, 'roomId' | 'senderId' | 'text'>): Message => ({
  id: `m-${++seq}`, seq, kind: 'chat', createdAt: iso(120 - seq * 4), ...m,
});

export const mockMessages: Message[] = [
  msg({ roomId: 'room-astamesh', senderId: ME_ID, text: 'Bedah semua repo secara mendalam, buat satu repo baru yang powerful. Versi web, .exe, .apk, dan Linux.' }),
  msg({ roomId: 'room-astamesh', senderId: 'malika', text: 'Siap, Bung. Saya bagi tiga jalur bedah paralel: repo Muse multi-account, aplikasi multi-agent, dan framework/protokol. Hasilnya saya sintesis jadi dokumen desain sebelum kode ditulis.', toolTraces: [
    { id: 't1', title: 'Membaca file', target: 'research/bedah-muse-multiaccount.md', status: 'ok', durationMs: 1240, detail: '6 repo: muse4ai, muse-switcher, muse-desk, muse-launcher, MuseLink, magpie-muse-web' },
    { id: 't2', title: 'Membaca file', target: 'research/bedah-multiagent-apps.md', status: 'ok', durationMs: 980, detail: '7 aplikasi: agentes.chat, agentconnect, agent-room, agentbus, agenttalk, agentworks, AgentHub' },
    { id: 't3', title: 'Menulis memori', target: 'scope /room/room-astamesh', status: 'ok', durationMs: 210, detail: 'Keputusan: hub otoritatif tunggal, body pesan adalah data' },
  ] }),
  msg({ roomId: 'room-astamesh', senderId: 'veyra', text: 'Untuk UI saya pegang brief anti-slop: workspace Command tiga kolom, token OKLCH tiga lapis, satu accent cyan ASTA, dan jejak aktivitas agent sebagai signature detail. Tidak ada gradien ungu, tidak ada emoji sebagai ikon.' }),
  msg({ roomId: 'room-astamesh', senderId: 'codex', text: 'Core engine selesai: skema SQLite, hub, router deterministik, brain openai-compat dan mock. Suite tes hijau 84/84. Handoff ke @veyra untuk verifikasi visual setelah UI terhubung.', kind: 'handoff', handoffTo: 'veyra', taskId: 'task-core' }),
  msg({ roomId: 'room-astamesh', senderId: 'veyra', text: 'Diterima. Saya verifikasi dari sisi UI: streaming caret, tool trace, dan state error harus terbaca tanpa mengandalkan warna saja.' }),
  msg({ roomId: 'room-astamesh', senderId: 'malika', text: 'Satu hal perlu keputusan Bung: adapter sesi Muse masuk fase 2 setelah rilis awal, atau ditarik lebih awal? Rekomendasi saya tetap fase 2 supaya empat platform rilis dulu.', kind: 'chat' }),
  msg({ roomId: 'room-utama', senderId: 'ravel', text: 'Tunnel dashvm pulih 02:43 WIB, tiga jalur terverifikasi 200. Origin malika masih menunggu keputusan Bung soal RAM.' }),
  msg({ roomId: 'room-utama', senderId: 'asta', text: 'Tagihan 15 Desember Rp895.667 belum terkonfirmasi lunas. Saya tahan statusnya sampai Bung memberi nominal dan tanggal bayar.' }),
  msg({ roomId: 'room-infra', senderId: 'ravel', text: 'Keepalive tiga tunnel berjalan tiap 5 menit. Pola gagal pertama lalu pulih masih sama; bukti hidup selalu curl nyata, bukan status LISTEN.' }),
  msg({ roomId: 'room-konten', senderId: 'nara', text: 'Bab 49 "Api yang Tidak Pernah Padam" siap rilis 12:00 WIB. Storyboard 12 adegan sudah terlampir di lorebook.' }),
];

export const mockTasks: Task[] = [
  { id: 'task-core', roomId: 'room-astamesh', title: 'Core engine: hub, router, memory FTS', status: 'working', ownerId: 'codex', verifierId: 'malika', contract: { inputs: ['docs/DESIGN.md §4–§6'], expectedOutputs: ['packages/core', 'apps/server', 'suite tes hijau'], acceptanceCriteria: ['Pesan append-only dengan seq monoton per room', 'Router deterministik: mention → reply → handoff → judge', 'Verifier tidak sama dengan owner'], requiredCommands: ['npm test'] }, evidence: [{ id: 'ev1', taskId: 'task-core', agentId: 'codex', kind: 'run_output', payload: '84 passed, 0 failed (vitest run)', createdAt: iso(38) }], createdAt: iso(320), updatedAt: iso(20), progress: { done: 5, total: 7 } },
  { id: 'task-ui', roomId: 'room-astamesh', title: 'Web UI: shell 3 kolom + chat streaming', status: 'working', ownerId: 'veyra', verifierId: 'malika', contract: { inputs: ['research/bedah-design-skills.md §3'], expectedOutputs: ['apps/web', 'screenshot desktop+mobile light/dark'], acceptanceCriteria: ['Kontras teks ≥4.5:1 kedua tema', 'Tool trace inline + caret streaming', 'Responsif 375/768/1024/1440'], requiredCommands: ['npm run build'] }, evidence: [], createdAt: iso(240), updatedAt: iso(6), progress: { done: 3, total: 6 } },
  { id: 'task-exe', roomId: 'room-astamesh', title: 'Build Windows .exe di pc-build', status: 'submitted', ownerId: 'ravel', verifierId: 'malika', contract: { inputs: ['apps/desktop'], expectedOutputs: ['AstaMesh-Setup.exe'], acceptanceCriteria: ['Instalasi bersih di Windows 11', 'Engine sidecar menyala dari aplikasi'] }, evidence: [], createdAt: iso(90), updatedAt: iso(90) },
  { id: 'task-apk', roomId: 'room-astamesh', title: 'Build Android .apk + uji MuMu', status: 'submitted', ownerId: 'ravel', contract: { inputs: ['apps/mobile'], expectedOutputs: ['astamesh.apk'], acceptanceCriteria: ['Login engine via Tailscale berhasil', 'Tab bar ≤5, safe area aman'] }, evidence: [], createdAt: iso(85), updatedAt: iso(85) },
  { id: 'task-linux', roomId: 'room-astamesh', title: 'Build Linux AppImage + deb', status: 'input_required', ownerId: 'codex', verifierId: 'ravel', contract: { inputs: ['apps/desktop'], expectedOutputs: ['AstaMesh.AppImage', 'astamesh.deb'], acceptanceCriteria: ['AppImage jalan di Ubuntu 24.04 bersih'] }, evidence: [{ id: 'ev2', taskId: 'task-linux', agentId: 'codex', kind: 'note', payload: 'Menunggu keputusan: target deb butuh maintainer field. Usulan: ASTA Group <dev@astastore.id>.', createdAt: iso(50) }], createdAt: iso(200), updatedAt: iso(50) },
  { id: 'task-riset', roomId: 'room-astamesh', title: 'Bedah 24 repo multi-agent', status: 'completed', ownerId: 'malika', verifierId: 'veyra', contract: { inputs: ['daftar repo dari Bung'], expectedOutputs: ['3 laporan bedah + sintesis desain'], acceptanceCriteria: ['Setiap klaim menyebut path file sumber'] }, evidence: [{ id: 'ev3', taskId: 'task-riset', agentId: 'malika', kind: 'file_listing', payload: 'research/bedah-muse-multiaccount.md, bedah-multiagent-apps.md, bedah-framework-protokol.md', createdAt: iso(300) }], createdAt: iso(600), updatedAt: iso(290), verifiedBy: 'veyra' },
  { id: 'task-tunnel', roomId: 'room-infra', title: 'Pulihkan tunnel dashvm', status: 'completed', ownerId: 'ravel', verifierId: 'malika', contract: { inputs: ['laporan keepalive 02:38'], expectedOutputs: ['tiga jalur 200'], acceptanceCriteria: ['curl lokal, VPS, publik semua 200'] }, evidence: [{ id: 'ev4', taskId: 'task-tunnel', agentId: 'ravel', kind: 'checks', payload: '8092/health 200 · 18080/health 200 · https://dashvm.astastore.id 200', createdAt: iso(64) }], createdAt: iso(90), updatedAt: iso(64), verifiedBy: 'malika' },
  { id: 'task-bab49', roomId: 'room-konten', title: 'Jayva Bab 49 rilis 12:00', status: 'submitted', ownerId: 'nara', contract: { inputs: ['lorebook Bab 48'], expectedOutputs: ['Bab 49 ID+EN', 'storyboard 12 adegan'], acceptanceCriteria: ['Kanon dibaca sebelum menulis', 'Biografi karakter baru bila ada'] }, evidence: [], createdAt: iso(180), updatedAt: iso(180) },
];

export const mockMemory: ContextItem[] = [
  { id: 'mem1', scope: 'global', scopeLabel: '/global', kind: 'decision', text: 'Semua komunikasi antar agent melewati hub otoritatif; tidak ada jalur agent-ke-agent langsung.', evidenceRank: 'human', importance: 9, keywords: ['hub', 'arsitektur'], sourceAgentId: 'malika', createdAt: iso(300), feedback: 'used' },
  { id: 'mem2', scope: 'room', scopeLabel: '/room/Pembangunan AstaMesh', kind: 'decision', text: 'Body pesan adalah data; state tugas hanya bergerak oleh field ter-tipe, bukan teks chat.', evidenceRank: 'agent', importance: 8, keywords: ['state', 'handoff'], sourceAgentId: 'malika', createdAt: iso(280) },
  { id: 'mem3', scope: 'agent', scopeLabel: '/agent/ravel', kind: 'lesson', text: 'Status LISTEN pada tunnel bisa basi setelah VM restart; bukti hidup adalah curl nyata lewat port VPS.', evidenceRank: 'outcome', importance: 8, keywords: ['tunnel', 'verifikasi'], sourceAgentId: 'ravel', createdAt: iso(120), feedback: 'used' },
  { id: 'mem4', scope: 'user', scopeLabel: '/user/bung', kind: 'fact', text: 'Bung menghendaki laporan berbasis bukti verifikasi nyata, bukan klaim status.', evidenceRank: 'human', importance: 10, keywords: ['preferensi', 'verifikasi'], createdAt: iso(5000) },
  { id: 'mem5', scope: 'room', scopeLabel: '/room/Pembangunan AstaMesh', kind: 'insight', text: 'Agent tidak boleh memverifikasi pekerjaannya sendiri; evidence gate dengan verifier independen mencegah klaim palsu.', evidenceRank: 'agent', importance: 7, keywords: ['verifikasi', 'evidence'], sourceAgentId: 'veyra', createdAt: iso(150) },
  { id: 'mem6', scope: 'global', scopeLabel: '/global', kind: 'fact', text: 'Tagihan Desember 2026 belum terkonfirmasi lunas; jangan tandai lunas tanpa nominal dan tanggal dari Bung.', evidenceRank: 'human', importance: 9, keywords: ['finance', 'tagihan'], sourceAgentId: 'asta', createdAt: iso(400) },
];

export const mockKnowledge: KnowledgeItem[] = [
  { id: 'kn1', title: 'Runbook pemulihan tunnel SSH', body: 'Resync /root/.ssh, jalankan keep-tunnel script, verifikasi tiga jalur dengan curl nyata.', status: 'approved', proposedBy: 'ravel', createdAt: iso(2000) },
  { id: 'kn2', title: 'Pola approval hash-bound untuk aksi berisiko', body: 'Approval terikat hash aksi+parameter dan dieksekusi persis sekali; approval hanya bisa mempersempit cakupan.', status: 'proposed', proposedBy: 'malika', createdAt: iso(90) },
];

export const mockApprovals: Approval[] = [
  { id: 'ap1', roomId: 'room-astamesh', requestedBy: 'codex', actionTitle: 'Jalankan electron-builder di pc-build', consequence: 'Menulis installer .exe ke folder rilis dan mengubah registry aplikasi AstaMesh di PC tersebut.', detail: 'electron-builder --win nsis · target C:\\Users\\USER\\astamesh\\release', status: 'pending', createdAt: iso(4), expiresAt: iso(-11) },
];

export const mockUsage: UsageSummary = {
  tokensToday: 795_857,
  costToday: 4.82,
  perAgent: mockAgents.filter((a) => a.kind !== 'human').map((a) => ({ agentId: a.id, tokens: a.tokensToday })),
};

export const mockReplies: Record<string, string[]> = {
  malika: [
    'Diterima, Bung. Saya cek dulu state nyatanya sebelum memberi kesimpulan — satu menit.',
    'Sudah saya verifikasi dari log engine: tidak ada run yang menggantung. Lanjut ke langkah berikutnya?',
    'Saya catat keputusan itu ke memori room supaya agent lain membaca konteks yang sama.',
  ],
  ravel: [
    'Siap. Saya cek tiga jalur dulu: lokal, VPS, publik. Hasilnya saya laporkan dengan bukti curl.',
    'PM2 aman, tidak ada proses restart-loop. Tunnel saya rebuild bila listener-nya basi.',
  ],
  veyra: [
    'Baik, saya sesuaikan di token semantiknya, bukan tambal di komponen. Kontras saya ukur ulang di kedua tema.',
    'Saya periksa di 375px dan 1440px sekalian; overflow teks Bahasa Indonesia jadi perhatian utama.',
  ],
  codex: [
    'Menjalankan suite tes dulu. Kalau hijau, saya kirim evidence run_output ke tugasnya.',
    'Diff saya buat sekecil mungkin: satu file, tanpa mengubah kontrak API.',
  ],
  nara: ['Siap, saya siapkan drafnya. Kanon saya baca dulu sebelum menulis baris pertama.'],
  asta: ['Saya cocokkan dengan ledger dulu. Status tidak saya ubah tanpa bukti SETTLED.'],
};
