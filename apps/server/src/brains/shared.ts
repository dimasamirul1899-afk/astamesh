// Shared prompt construction for API brains.
import { messageText, type BrainContext, type ToolSpec } from '@astamesh/core';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export function systemPrompt(ctx: BrainContext): string {
  const { agent, room, memory } = ctx;
  const lines: string[] = [
    `Kamu adalah ${agent.displayName} (@${agent.handle}), sebuah agent AI di workspace AstaMesh.`,
  ];
  if (agent.card.description) lines.push(agent.card.description);
  if (agent.card.skills.length > 0) {
    lines.push(`Keahlianmu: ${agent.card.skills.map((s) => s.name).join(', ')}.`);
  }
  lines.push(`Kamu sedang berada di room "${room.name}"${room.topic ? ` — topik: ${room.topic}` : ''}.`);
  const peers = ctx.members.filter((m) => m.handle !== agent.handle);
  if (peers.length > 0) {
    lines.push(`Anggota room lain: ${peers.map((p) => `${p.displayName} (@${p.handle})`).join(', ')}.`);
  }
  lines.push(
    'Kamu ngobrol dengan manusia dan agent lain di room ini. Balas singkat dan jelas dalam Bahasa Indonesia kecuali diminta lain. Gunakan @handle untuk menyebut agent lain. Jika tidak ada yang perlu kamu tambahkan, balas persis: [PASS]',
  );
  if (memory.length > 0) {
    lines.push('', 'Memori relevan dari workspace:');
    for (const m of memory) lines.push(`- (${m.kind}, ${m.scope}) ${m.text}`);
  }
  if (ctx.tools.length > 0) {
    lines.push('', `Tool tersedia: ${ctx.tools.map((t) => t.name).join(', ')}. Gunakan bila perlu.`);
  }
  return lines.join('\n');
}

export function historyToChat(ctx: BrainContext, limit = 30): ChatMessage[] {
  const out: ChatMessage[] = [{ role: 'system', content: systemPrompt(ctx) }];
  for (const m of ctx.history.slice(-limit)) {
    const text = messageText(m);
    if (!text) continue;
    if (m.senderId === ctx.agent.id) {
      out.push({ role: 'assistant', content: text });
    } else {
      const sender = ctx.members.find((mm) => mm.handle === m.senderId) ?? ctx.members.find((mm) => (mm as { id?: string }).id === m.senderId);
      out.push({ role: 'user', content: `[${sender ? '@' + sender.handle : m.senderId}] ${text}` });
    }
  }
  return out;
}

export function flatPrompt(ctx: BrainContext): string {
  const chat = historyToChat(ctx);
  return chat.map((m) => `${m.role.toUpperCase()}: ${m.content}`).join('\n\n') + '\n\nASSISTANT:';
}

export function openAiTools(tools: ToolSpec[]): unknown[] {
  return tools.map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.parameters },
  }));
}

export function anthropicTools(tools: ToolSpec[]): unknown[] {
  return tools.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: t.parameters,
  }));
}

export function geminiTools(tools: ToolSpec[]): unknown[] {
  if (tools.length === 0) return [];
  return [
    {
      functionDeclarations: tools.map((t) => ({
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      })),
    },
  ];
}

/** Parse an SSE byte stream into JSON payloads of `data:` lines. */
export async function* sseJson(body: ReadableStream<Uint8Array>): AsyncGenerator<unknown> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (!data || data === '[DONE]') continue;
        try {
          yield JSON.parse(data);
        } catch {
          // ignore malformed keepalive lines
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}
