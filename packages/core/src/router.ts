// Deterministic speaker selection — one variation point (AutoGen-style).
// Order: explicit @mention → reply-to → active handoff → watch (cause_by)
// → thread participants → auto-reply fallback. Pure function over plain
// data so it is unit-testable without a database.
import { messageText, type Message, type RoutingCandidate } from './types.js';

export const ROUTER_POLICY_VERSION = 'deterministic-1';

export interface RouterMember {
  agentId: string;
  handle: string;
  role: 'lead' | 'member' | 'observer';
  autoReply: boolean;
  status: string;
  isHuman: boolean;
  watchKinds?: string[];
  watchSkills?: string[];
}

export interface RouterInput {
  message: Pick<Message, 'senderId' | 'kind' | 'parts' | 'replyTo' | 'taskId'>;
  members: RouterMember[];
  /** Sender of the message being replied to, if replyTo is set. */
  replyToSenderId?: string | null;
  /** Agents with an active handoff in this room (targets). */
  activeHandoffTargets?: string[];
  /** Agent ids that already spoke in this causation chain. */
  threadParticipants?: string[];
  groupMode?: 'relay' | 'parallel' | 'review';
  maxSpeakers?: number;
  defaultSpeakers?: number;
}

export interface RouterOutput {
  candidates: RoutingCandidate[];
  chosen: string[];
  admissions: { agentId: string; decision: 'admit' | 'skip'; reason: string }[];
  policyVersion: string;
}

/** Extract @handles from text, in order of appearance, de-duplicated. */
export function parseMentions(text: string): string[] {
  const out: string[] = [];
  const re = /@([A-Za-z0-9_.-]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const h = m[1].toLowerCase();
    if (!out.includes(h)) out.push(h);
  }
  return out;
}

export function selectSpeakers(input: RouterInput): RouterOutput {
  const maxSpeakers = input.maxSpeakers ?? 4;
  const defaultSpeakers = input.defaultSpeakers ?? 1;
  const byHandle = new Map(input.members.map((m) => [m.handle.toLowerCase(), m]));
  const byId = new Map(input.members.map((m) => [m.agentId, m]));
  const senderId = input.message.senderId;

  const eligible = (m: RouterMember | undefined): m is RouterMember =>
    !!m &&
    !m.isHuman &&
    m.agentId !== senderId &&
    m.role !== 'observer' &&
    m.status !== 'offline' &&
    m.status !== 'limited';

  const candidates: RoutingCandidate[] = [];
  const seen = new Set<string>();
  const add = (agentId: string | undefined, reason: string) => {
    if (!agentId || seen.has(agentId)) return;
    const member = byId.get(agentId);
    if (!eligible(member)) return;
    seen.add(agentId);
    candidates.push({ agentId, reason });
  };

  const text = messageText(input.message);

  // 1. Explicit @mentions.
  const mentioned: string[] = [];
  for (const h of parseMentions(text)) {
    const member = byHandle.get(h);
    if (member && eligible(member)) {
      mentioned.push(member.agentId);
      add(member.agentId, 'mention');
    }
  }

  // 2. Reply-to: the agent being answered gets the floor.
  if (input.replyToSenderId) add(input.replyToSenderId, 'reply_to');

  // 3. Active handoff targets.
  for (const id of input.activeHandoffTargets ?? []) add(id, 'handoff');

  // 4. Watch subscriptions (cause_by): kind or skill tag match.
  for (const m of input.members) {
    if (!eligible(m)) continue;
    if (m.watchKinds?.includes(input.message.kind)) {
      add(m.agentId, 'watch_kind');
      continue;
    }
    if (m.watchSkills?.some((s) => text.toLowerCase().includes(s.toLowerCase()))) {
      add(m.agentId, 'watch_skill');
    }
  }

  // 5. Thread participants are admitted without re-judging.
  for (const id of input.threadParticipants ?? []) add(id, 'thread');

  // 6. Fallback: auto-reply members.
  for (const m of input.members) {
    if (m.autoReply) add(m.agentId, 'auto_reply');
  }

  // Chosen selection.
  let chosen: string[];
  const groupMode = input.groupMode ?? 'relay';
  if (mentioned.length > 0) {
    // Explicit mentions: all of them speak (capped). Relay caps at 2/hop
    // unless the sender is human.
    const senderIsHuman = byId.get(senderId)?.isHuman ?? false;
    const cap = groupMode === 'relay' && !senderIsHuman ? 2 : maxSpeakers;
    chosen = mentioned.slice(0, cap);
  } else if (groupMode === 'parallel') {
    chosen = candidates.slice(0, maxSpeakers).map((c) => c.agentId);
  } else if (groupMode === 'review') {
    // Draft → critique → synthesis: members first, lead last.
    const ordered = [...candidates].sort((a, b) => {
      const la = byId.get(a.agentId)?.role === 'lead' ? 1 : 0;
      const lb = byId.get(b.agentId)?.role === 'lead' ? 1 : 0;
      return la - lb;
    });
    chosen = ordered.slice(0, maxSpeakers).map((c) => c.agentId);
  } else {
    chosen = candidates.slice(0, defaultSpeakers).map((c) => c.agentId);
  }

  const chosenSet = new Set(chosen);
  const admissions = candidates.map((c) => ({
    agentId: c.agentId,
    decision: (chosenSet.has(c.agentId) ? 'admit' : 'skip') as 'admit' | 'skip',
    reason: chosenSet.has(c.agentId) ? c.reason : 'not_selected',
  }));

  return { candidates, chosen, admissions, policyVersion: ROUTER_POLICY_VERSION };
}
