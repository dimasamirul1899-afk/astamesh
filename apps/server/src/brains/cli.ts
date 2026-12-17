// CLI brain: runs a local CLI (e.g. `codex exec`, `claude -p`) as a
// subprocess with timeout. stdout streams as deltas; stderr as tool trace.
// CLI runs are risky actions — the hub requires an approval for the exact
// agent+command hash before the first run.
import { spawn } from 'node:child_process';
import type {
  Brain,
  BrainCapabilities,
  BrainContext,
  BrainEvent,
  QuotaSnapshot,
} from '@astamesh/core';
import { flatPrompt } from './shared.js';

export interface CliConfig {
  command: string;
  args?: string[];
  timeoutMs?: number;
  inputMode?: 'stdin' | 'arg';
  cwd?: string;
}

export class CliBrain implements Brain {
  readonly type = 'cli';
  constructor(private cfg: CliConfig) {}

  capabilities(): BrainCapabilities {
    return { streaming: true, tools: false };
  }

  async quota(): Promise<QuotaSnapshot | null> {
    return null;
  }

  async *run(ctx: BrainContext): AsyncIterable<BrainEvent> {
    const prompt = (await flatPrompt(ctx));
    const args = [...(this.cfg.args ?? [])];
    if (this.cfg.inputMode === 'arg') args.push(prompt);
    const timeoutMs = this.cfg.timeoutMs ?? 120_000;

    const child = spawn(this.cfg.command, args, {
      cwd: this.cfg.cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      signal: ctx.signal,
    });

    const queue: BrainEvent[] = [];
    let notify: (() => void) | null = null;
    let finished = false;
    const push = (ev: BrainEvent) => {
      queue.push(ev);
      notify?.();
      notify = null;
    };

    const timer = setTimeout(() => {
      push({ type: 'brain.tool_trace', text: `timeout ${timeoutMs}ms — proses dihentikan` });
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 3000).unref();
    }, timeoutMs);

    let outChars = 0;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      outChars += chunk.length;
      push({ type: 'brain.delta', text: chunk });
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      push({ type: 'brain.tool_trace', text: chunk.trim().slice(0, 500) });
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      push({ type: 'brain.error', message: `CLI gagal dijalankan: ${err.message}` });
      finished = true;
      notify?.();
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (code === 0) {
        push({
          type: 'brain.done',
          // Local CLIs report no token usage: chars/4 estimate, labeled.
          usage: {
            tokensIn: 0,
            tokensOut: 0,
            estTokensIn: Math.ceil(prompt.length / 4),
            estTokensOut: Math.ceil(outChars / 4),
            estimated: true,
          },
        });
      } else {
        push({
          type: 'brain.error',
          message: signal
            ? `CLI dihentikan sinyal ${signal}`
            : `CLI keluar dengan kode ${code}`,
        });
      }
      finished = true;
      notify?.();
    });

    if (this.cfg.inputMode !== 'arg') {
      child.stdin.write(prompt);
    }
    // Always close stdin: CLIs like `codex exec` wait for stdin EOF even
    // when the prompt is passed as an argument, otherwise they hang
    // until the timeout kills them.
    child.stdin.end();

    for (;;) {
      while (queue.length > 0) {
        yield queue.shift()!;
      }
      if (finished) return;
      await new Promise<void>((resolve) => {
        notify = resolve;
      });
    }
  }
}
