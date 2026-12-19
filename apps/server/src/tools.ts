// Tool Gateway: every agent tool call is scope-checked against the DB.
// Permission levels (DESIGN §9): 1 talk-only, 2 +memory.search,
// 3 +memory.write(room/agent)/task/handoff, 4 +global write via approval,
// 5 full (global write direct). Risky actions go through approvals.
import type {
  Agent,
  Approval,
  ClientEvent,
  Handoff,
  Message,
  Room,
  Task,
  TaskEvidence,
  ToolCallResult,
  ToolSpec,
} from '@astamesh/core';
import type { Db } from './db.js';
import { writeContextItem, searchMemory, isPrivateRoom, memoryScopesFor } from './memory.js';
import { requestApproval } from './approvals.js';
import { addEvidence, createTask, DomainError, getTask } from './tasks.js';
import { getAgentByHandle, getAgentInWorkspace, getMember, insertMessage } from './store.js';
import { AgentToolsService } from './agent-tools.js';

export const TOOL_SPECS: ToolSpec[] = [
  {
    name: 'memory.search',
    description: 'Cari memori bersama (room, agent, global) berdasarkan kata kunci.',
    parameters: {
      type: 'object',
      properties: { q: { type: 'string' }, scope: { type: 'string' } },
      required: ['q'],
    },
  },
  {
    name: 'memory.write',
    description: 'Tulis catatan memori. Scope default room ini; scope /global butuh approval owner. Di ruang pribadi tulisan selalu tersimpan di scope ruang itu.',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string' },
        scope: { type: 'string' },
        kind: { type: 'string', enum: ['observation', 'insight', 'decision', 'fact', 'lesson'] },
        importance: { type: 'integer', minimum: 1, maximum: 10 },
        keywords: { type: 'array', items: { type: 'string' } },
        supersedesId: { type: 'string' },
      },
      required: ['text'],
    },
  },
  {
    name: 'task.create',
    description: 'Buat tugas terstruktur di room ini dengan kontrak dan verifier.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        ownerAgentId: { type: 'string' },
        verifierAgentId: { type: 'string' },
        expectedOutputs: { type: 'array', items: { type: 'string' } },
        acceptanceCriteria: { type: 'array', items: { type: 'string' } },
      },
      required: ['title'],
    },
  },
  {
    name: 'task.start',
    description: 'Mulai tugas (klaim bila belum ada owner) dan ubah statusnya menjadi berjalan.',
    parameters: {
      type: 'object',
      properties: { taskId: { type: 'string' } },
      required: ['taskId'],
    },
  },
  {
    name: 'task.evidence',
    description: 'Lampirkan bukti pengerjaan pada tugas (wajib sebelum submit).',
    parameters: {
      type: 'object',
      properties: {
        taskId: { type: 'string' },
        kind: { type: 'string', enum: ['note', 'run_output', 'checks', 'file_listing', 'excerpt'] },
        payload: { type: 'string' },
      },
      required: ['taskId', 'payload'],
    },
  },
  {
    name: 'task.submit',
    description: 'Ajukan tugas untuk verifikasi independen (butuh minimal 1 bukti).',
    parameters: {
      type: 'object',
      properties: { taskId: { type: 'string' } },
      required: ['taskId'],
    },
  },
  {
    name: 'task.verify',
    description: 'Putuskan verifikasi tugas yang menunggu: approve menandai selesai, reject mengembalikan ke owner. Hanya verifier (bukan owner).',
    parameters: {
      type: 'object',
      properties: {
        taskId: { type: 'string' },
        decision: { type: 'string', enum: ['approve', 'reject'] },
        note: { type: 'string' },
      },
      required: ['taskId', 'decision'],
    },
  },
  {
    name: 'handoff.ask',
    description: 'Minta agent lain mengerjakan sesuatu dan menunggu hasilnya (roll-up otomatis).',
    parameters: {
      type: 'object',
      properties: {
        toAgentId: { type: 'string' },
        toHandle: { type: 'string' },
        text: { type: 'string' },
        taskId: { type: 'string' },
      },
      required: ['text'],
    },
  },
  {
    name: 'handoff.tell',
    description: 'Beri tahu agent lain tanpa menunggu balasan.',
    parameters: {
      type: 'object',
      properties: {
        toAgentId: { type: 'string' },
        toHandle: { type: 'string' },
        text: { type: 'string' },
        taskId: { type: 'string' },
      },
      required: ['text'],
    },
  },
  {
    name: 'room.post',
    description: 'Kirim pesan chat ke room ini sebagai dirimu.',
    parameters: {
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text'],
    },
  },
  {
    name: 'media.image',
    description: 'Buat gambar dari prompt teks memakai provider media workspace (BYO key). Hasil diposting ke room sebagai lampiran.',
    parameters: {
      type: 'object',
      properties: { prompt: { type: 'string' } },
      required: ['prompt'],
    },
  },
  {
    name: 'media.voice',
    description: 'Ubah teks menjadi suara (TTS) memakai provider media workspace. Hasil diposting ke room sebagai lampiran audio.',
    parameters: {
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text'],
    },
  },
  {
    name: 'media.video',
    description: 'Buat video dari prompt teks memakai provider media workspace. Video diproses async; hasil diposting ke room bila selesai.',
    parameters: {
      type: 'object',
      properties: { prompt: { type: 'string' } },
      required: ['prompt'],
    },
  },
  {
    name: 'web.search',
    description: 'Cari informasi terkini di web (DuckDuckGo). Kembalikan maks 8 hasil berisi judul, URL, dan cuplikan. Kuota 30/hari per pengguna.',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string' } },
      required: ['query'],
    },
  },
  {
    name: 'web.fetch',
    description: 'Ambil dan ekstrak teks halaman http/https publik (maks 8.000 karakter). Alamat privat/internal ditolak. Kuota 60/hari per pengguna.',
    parameters: {
      type: 'object',
      properties: { url: { type: 'string' } },
      required: ['url'],
    },
  },
  {
    name: 'file.list',
    description: 'Daftar maks 50 lampiran terbaru di workspace ini (id, nama, jenis, ukuran). Kuota file gabungan 100/hari per pengguna.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'file.read',
    description: 'Baca isi berkas teks lampiran workspace ini berdasarkan attachmentId (maks 8.000 karakter); berkas biner hanya metadata. Kuota file gabungan 100/hari per pengguna.',
    parameters: {
      type: 'object',
      properties: { attachmentId: { type: 'string' } },
      required: ['attachmentId'],
    },
  },
  {
    name: 'file.write',
    description: 'Tulis berkas teks (maks 512.000 karakter) yang terlampir pada pesan balasanmu di ruang ini — pakai ini untuk menyerahkan hasil kerja berupa berkas, mis. index.html web interaktif, dokumen Markdown, data JSON/CSV, atau kode. Nama berkas wajib berekstensi aman (html, md, txt, json, csv, js, css, py, dll). HTML bisa dipratinjau pengguna di Galeri. Kuota 50/hari per pengguna.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Nama berkas, mis. index.html' },
        content: { type: 'string', description: 'Isi lengkap berkas' },
      },
      required: ['name', 'content'],
    },
  },
  {
    name: 'code.run',
    description: 'Jalankan kode Python atau JavaScript di sandbox Docker tanpa jaringan (batas 10 detik, output maks 8.000 karakter). Berkas yang ditulis kode ke /tmp (mis. index.html) terlampir pada pesan balasanmu. Kuota 20/hari per pengguna.',
    parameters: {
      type: 'object',
      properties: {
        language: { type: 'string', enum: ['python', 'javascript'] },
        code: { type: 'string' },
      },
      required: ['language', 'code'],
    },
  },
];

const CAPABILITY_TOOLS: Record<string, 'media' | 'web' | 'files' | 'code'> = {
  'media.image': 'media',
  'media.voice': 'media',
  'media.video': 'media',
  'web.search': 'web',
  'web.fetch': 'web',
  'file.list': 'files',
  'file.read': 'files',
  'file.write': 'files',
  'code.run': 'code',
};

const CAPABILITY_LABELS: Record<string, string> = {
  media: 'media',
  web: 'web',
  files: 'file',
  code: 'kode',
};

const MIN_LEVEL: Record<string, number> = {
  'room.post': 1,
  'memory.search': 2,
  'memory.write': 3,
  'task.create': 3,
  'task.start': 3,
  'task.evidence': 3,
  'task.submit': 3,
  'task.verify': 3,
  'handoff.ask': 3,
  'handoff.tell': 3,
  'media.image': 3,
  'media.voice': 3,
  'media.video': 3,
  'web.search': 2,
  'web.fetch': 2,
  'file.list': 2,
  'file.read': 2,
  'file.write': 2,
  'code.run': 3,
};

export interface ToolHost {
  postAgentMessage(roomId: string, agentId: string, text: string): Promise<Message>;
  /** Generate media via provider workspace; hasil diposting host sebagai pesan agent. */
  generateMedia(agent: Agent, room: Room, kind: 'image' | 'voice' | 'video', prompt: string): Promise<{ status: 'done' | 'processing'; attachment?: { id: string }; jobId?: string }>;
  /** F01/B09: satu jalur transisi tugas untuk REST dan tool agen. */
  transitionTask(
    taskId: string,
    action: 'start' | 'submit' | 'verify' | 'cancel',
    actorId: string,
    opts?: { decision?: 'approve' | 'reject'; note?: string },
  ): Promise<Task>;
  announceTask(task: Task, text: string, actorId: string): Promise<void>;
  createHandoff(input: {
    roomId: string;
    fromAgent: string;
    toAgent: string;
    intent: 'ask' | 'tell' | 'queue';
    taskId?: string | null;
    text: string;
    sourceMessageId?: string | null;
  }): Promise<{ handoff?: Handoff; approval?: Approval }>;
}

export class ToolGateway {
  private readonly agentTools: AgentToolsService;

  constructor(
    private db: Db,
    private emit: (ev: ClientEvent) => void,
    private host: ToolHost,
    agentTools?: AgentToolsService,
  ) {
    this.agentTools = agentTools ?? new AgentToolsService(db);
  }

  setAttachmentsRoot(root: string | null): void {
    this.agentTools.setAttachmentsRoot(root);
  }

  specsFor(agent: Agent): ToolSpec[] {
    if (agent.card.capabilities.tools === false) return [];
    const whitelist = Array.isArray(agent.brainConfig.tools)
      ? (agent.brainConfig.tools as string[])
      : null;
    return TOOL_SPECS.filter((t) => {
      if (whitelist && !whitelist.includes(t.name)) return false;
      const capability = CAPABILITY_TOOLS[t.name];
      if (capability && agent.card.capabilities[capability] !== true) return false;
      return agent.permissionLevel >= (MIN_LEVEL[t.name] ?? 99);
    });
  }

  async execute(
    agent: Agent,
    room: Room,
    name: string,
    args: Record<string, unknown>,
  ): Promise<ToolCallResult> {
    // Scope check against DB on every call: membership + permission + whitelist.
    const member = (await getMember(this.db, room.id, agent.id));
    if (!member) return { ok: false, error: 'agent bukan member room ini' };
    const min = MIN_LEVEL[name];
    if (min === undefined) return { ok: false, error: `tool tidak dikenal: ${name}` };
    if (agent.permissionLevel < min) {
      return { ok: false, error: `permission level ${agent.permissionLevel} tidak cukup untuk ${name}` };
    }
    const whitelist = Array.isArray(agent.brainConfig.tools)
      ? (agent.brainConfig.tools as string[])
      : null;
    if (whitelist && !whitelist.includes(name)) {
      return { ok: false, error: `tool ${name} tidak diizinkan untuk agent ini` };
    }
    if (agent.card.capabilities.tools === false) {
      return { ok: false, error: 'kapabilitas tools agent ini mati — aktifkan di detail agent' };
    }
    const capability = CAPABILITY_TOOLS[name];
    if (capability && agent.card.capabilities[capability] !== true) {
      return { ok: false, error: `kapabilitas ${CAPABILITY_LABELS[capability]} agent ini mati — aktifkan di detail agent` };
    }

    try {
      switch (name) {
        case 'memory.search':
          return { ok: true, result: (await this.memorySearch(agent, room, args)) };
        case 'memory.write':
          return (await this.memoryWrite(agent, room, args));
        case 'task.create':
          return { ok: true, result: (await this.taskCreate(agent, room, args)) };
        case 'task.start':
        case 'task.submit':
        case 'task.verify':
        case 'task.evidence':
          return { ok: true, result: (await this.taskAction(agent, room, name, args)) };
        case 'handoff.ask':
        case 'handoff.tell':
          return await this.handoff(agent, room, name === 'handoff.ask' ? 'ask' : 'tell', args);
        case 'room.post': {
          const text = String(args.text ?? '');
          if (!text) return { ok: false, error: 'text kosong' };
          const msg = await this.host.postAgentMessage(room.id, agent.id, text);
          return { ok: true, result: { messageId: msg.id, seq: msg.seq } };
        }
        case 'web.search':
        case 'web.fetch':
        case 'file.list':
        case 'file.read':
        case 'file.write':
        case 'code.run':
          return await this.agentTools.execute(agent, room, name, args);
        case 'media.image':
        case 'media.voice':
        case 'media.video': {
          const kind = name === 'media.image' ? 'image' : name === 'media.voice' ? 'voice' : 'video';
          const prompt = String(kind === 'voice' ? args.text ?? '' : args.prompt ?? '').trim();
          if (!prompt) return { ok: false, error: kind === 'voice' ? 'text kosong' : 'prompt kosong' };
          const gen = await this.host.generateMedia(agent, room, kind, prompt);
          return {
            ok: true,
            result: gen.status === 'done'
              ? { status: 'done', attachmentId: gen.attachment?.id, note: 'hasil sudah diposting ke room sebagai lampiran' }
              : { status: 'processing', jobId: gen.jobId, note: 'video diproses async; hasil diposting ke room bila selesai' },
          };
        }
        default:
          return { ok: false, error: `tool tidak dikenal: ${name}` };
      }
    } catch (err) {
      if (err instanceof DomainError) return { ok: false, error: err.message };
      return { ok: false, error: String(err) };
    }
  }

  private async memorySearch(agent: Agent, room: Room, args: Record<string, unknown>) {
    const q = String(args.q ?? '');
    const requested = typeof args.scope === 'string' ? args.scope : null;
    // Private rooms are sealed to their own room scope.
    const allowed = (await memoryScopesFor(this.db, agent.id, room.id));
    const scopes = requested ? (allowed.includes(requested) ? [requested] : []) : allowed;
    if (scopes.length === 0) throw new DomainError('scope di luar izin agent');
    return (await searchMemory(this.db, { workspaceId: room.workspaceId, q, scopes, limit: 5 })).map((s) => ({
      id: s.item.id,
      scope: s.item.scope,
      kind: s.item.kind,
      text: s.item.text,
      score: Number(s.score.toFixed(3)),
    }));
  }

  private async memoryWrite(agent: Agent, room: Room, args: Record<string, unknown>): Promise<ToolCallResult> {
    const text = String(args.text ?? '');
    if (!text) return { ok: false, error: 'text kosong' };
    // Writes from a private room are forced into that room's scope so
    // private content can never leak into shared-room context through
    // the agent or global scopes.
    const privateRoom = (await isPrivateRoom(this.db, room.id));
    const scope = privateRoom
      ? `/room/${room.id}`
      : typeof args.scope === 'string'
        ? args.scope
        : `/room/${room.id}`;
    const allowed = (await memoryScopesFor(this.db, agent.id, room.id));
    if (!allowed.includes(scope)) return { ok: false, error: 'scope di luar izin agent' };
    const input = {
      workspaceId: room.workspaceId,
      scope,
      kind: (typeof args.kind === 'string' ? args.kind : 'observation') as never,
      text,
      importance: typeof args.importance === 'number' ? args.importance : 5,
      keywords: Array.isArray(args.keywords) ? args.keywords.map(String) : [],
      supersedesId: typeof args.supersedesId === 'string' ? args.supersedesId : null,
    };
    if (scope === '/global' && agent.permissionLevel < 5) {
      const approval = (await requestApproval(this.db, {
              workspaceId: room.workspaceId,
              roomId: room.id,
              requestedBy: agent.id,
              action: {
                type: 'memory.write',
                summary: `${agent.displayName} ingin menulis memori global: "${text.slice(0, 120)}"`,
                params: { agentId: agent.id, roomId: room.id, ...input },
              },
            }));
      (await this.emit({ type: 'approval.requested', roomId: room.id, approval }));
      return { ok: false, approvalPending: approval.id, error: 'menunggu approval owner untuk memori global' };
    }
    const item = (await writeContextItem(this.db, input));
    (await this.emit({ type: 'memory.written', item }));
    return { ok: true, result: { id: item.id, scope: item.scope } };
  }

  private async taskCreate(agent: Agent, room: Room, args: Record<string, unknown>) {
    const title = String(args.title ?? '');
    if (!title) throw new DomainError('title kosong');
    for (const key of ['ownerAgentId', 'verifierAgentId'] as const) {
      const id = args[key];
      if (typeof id === 'string' && id && !(await getAgentInWorkspace(this.db, room.workspaceId, id))) {
        throw new DomainError('agent tidak ditemukan');
      }
    }
    const task = (await createTask(this.db, {
          workspaceId: room.workspaceId,
          roomId: room.id,
          title,
          contract: {
            expectedOutputs: Array.isArray(args.expectedOutputs) ? args.expectedOutputs.map(String) : [],
            acceptanceCriteria: Array.isArray(args.acceptanceCriteria) ? args.acceptanceCriteria.map(String) : [],
          },
          ownerAgent: typeof args.ownerAgentId === 'string' ? args.ownerAgentId : agent.id,
          verifierAgent: typeof args.verifierAgentId === 'string' ? args.verifierAgentId : null,
        }));
    (await this.emit({ type: 'task.updated', roomId: room.id, task }));
    const note = (await insertMessage(this.db, {
          roomId: room.id,
          senderId: agent.id,
          kind: 'task_update',
          parts: [
            { type: 'text', text: `Tugas dibuat: ${title}` },
            { type: 'data', data: { taskId: task.id, status: task.status } },
          ],
          taskId: task.id,
          audience: [],
        }));
    (await this.emit({ type: 'message.created', roomId: room.id, message: note }));
    return { taskId: task.id, status: task.status };
  }

  /** F01: aksi tugas agen lewat jalur transisi yang sama dengan REST. */
  private async taskAction(agent: Agent, room: Room, name: string, args: Record<string, unknown>) {
    const taskId = String(args.taskId ?? '');
    const task = (await getTask(this.db, taskId));
    if (!task || task.workspaceId !== room.workspaceId) throw new DomainError('tugas tidak ditemukan', 404);
    if (name === 'task.evidence') {
      const payload = String(args.payload ?? '');
      if (!payload) throw new DomainError('payload bukti kosong');
      const kind = (['note', 'run_output', 'checks', 'file_listing', 'excerpt'].includes(String(args.kind))
        ? String(args.kind)
        : 'note') as TaskEvidence['kind'];
      const evidence = (await addEvidence(this.db, taskId, agent.id, kind, payload));
      (await this.host.announceTask((await getTask(this.db, taskId))!, `Bukti ditambahkan pada tugas: ${task.title}`, agent.id));
      return { taskId, evidenceId: evidence.id, status: task.status };
    }
    const action = name === 'task.start' ? 'start' : name === 'task.submit' ? 'submit' : 'verify';
    const updated = (await this.host.transitionTask(taskId, action, agent.id, {
          decision: args.decision === 'reject' ? 'reject' : 'approve',
          note: typeof args.note === 'string' ? args.note : undefined,
        }));
    return { taskId, status: updated.status };
  }

  private async handoff(
    agent: Agent,
    room: Room,
    intent: 'ask' | 'tell',
    args: Record<string, unknown>,
  ): Promise<ToolCallResult> {
    const text = String(args.text ?? '');
    if (!text) return { ok: false, error: 'text kosong' };
    let toAgent = typeof args.toAgentId === 'string' ? args.toAgentId : null;
    if (!toAgent && typeof args.toHandle === 'string') {
      toAgent = (await getAgentByHandle(this.db, room.workspaceId, args.toHandle.replace(/^@/, '')))?.id ?? null;
    }
    if (!toAgent) return { ok: false, error: 'agent tujuan tidak ditemukan' };
    const res = await this.host.createHandoff({
      roomId: room.id,
      fromAgent: agent.id,
      toAgent,
      intent,
      taskId: typeof args.taskId === 'string' ? args.taskId : null,
      text,
    });
    if (res.approval) return { ok: false, approvalPending: res.approval.id, error: 'handoff menunggu approval (batas handoff tugas)' };
    return { ok: true, result: { handoffId: res.handoff!.id, status: res.handoff!.status } };
  }
}
