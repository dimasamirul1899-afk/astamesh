// Gemini CLI login session service (per-account sessions).
//
// Drives the official Gemini CLI (@google/gemini-cli) in headless mode
// (`gemini -p ... --output-format stream-json`) using a Google login
// session stored in a dedicated session HOME. Accounts are managed by
// GeminiAccountsManager (gemini-accounts.ts): every account owns a HOME
// at <baseHomeDir>/<accountId>/; the OAuth credential lives in the
// CLI's own files under that HOME (.gemini/oauth_creds.json) and this
// service only checks that the credential file exists, never reads its
// contents.
//
// Runs are read-only: `--approval-mode plan` plus an empty sandbox cwd,
// so a chat run cannot edit files on the engine machine. API-key env vars
// are stripped from the child environment so the login session — not an
// API key — is what authenticates.
import { spawn, type ChildProcess } from 'node:child_process';
import crossSpawn from 'cross-spawn';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { GeminiCliStatusInfo, TokenUsage } from '@astamesh/core';
import { SerialQueue } from './muse-accounts.js';

// ---------------------------------------------------------------- errors

export type GeminiCliErrorCode =
  | 'not_installed'
  | 'not_logged_in'
  | 'quota_exhausted'
  | 'timeout'
  | 'aborted'
  | 'cli_error';

export class GeminiCliError extends Error {
  constructor(
    readonly code: GeminiCliErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'GeminiCliError';
  }
}

export function geminiCliErrorMessage(code: GeminiCliErrorCode, detail?: string): string {
  const base: Record<GeminiCliErrorCode, string> = {
    not_installed:
      'Gemini CLI belum terpasang di mesin engine. Pasang dengan: npm i -g @google/gemini-cli',
    not_logged_in:
      'Gemini CLI belum login. Login lewat Edit agent (akun Gemini CLI) atau Pengaturan → Akun otak, lalu coba lagi.',
    quota_exhausted:
      'Kuota Gemini akun login habis atau kena rate limit. Run ditunda sampai kuota pulih.',
    timeout: 'Gemini CLI tidak menyelesaikan jawaban dalam batas waktu.',
    aborted: 'Run dibatalkan.',
    cli_error: 'Gemini CLI gagal.',
  };
  return detail ? `${base[code]} (${detail})` : base[code];
}

/** Strip anything credential-shaped from CLI output before it is shown. */
export function redactCliText(text: string): string {
  return text
    .replace(/ya29\.[A-Za-z0-9._-]+/g, '[token]')
    .replace(/AIza[0-9A-Za-z_-]{10,}/g, '[kunci]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [token]')
    .replace(/(access_token|refresh_token|api[_-]?key)["'\s:=]+[^\s"',}]+/gi, '$1=[tersembunyi]')
    .slice(0, 500);
}

const NOT_LOGGED_IN_SIGNALS = [
  'set an auth method',
  'autherror',
  'authentication required',
  'please log in',
  'please login',
  'login required',
  'unauthorized',
  'invalid_grant',
  'oauth',
  'credentials',
  'silakan login',
  'belum login',
];
const QUOTA_SIGNALS = [
  'resource_exhausted',
  'quota',
  'rate limit',
  'too many requests',
  '429',
  'kuota',
  'exhausted',
];

/** Map a CLI exit code / output text to a structured error code. */
export function classifyGeminiCliError(input: {
  exitCode?: number | null;
  text?: string;
  spawnErrorCode?: string;
}): GeminiCliErrorCode {
  if (input.spawnErrorCode === 'ENOENT') return 'not_installed';
  const hay = (input.text ?? '').toLowerCase();
  // Exit 41 is the CLI's auth-method error (verified on 0.73.0).
  if (input.exitCode === 41) return 'not_logged_in';
  if (QUOTA_SIGNALS.some((s) => hay.includes(s))) return 'quota_exhausted';
  if (NOT_LOGGED_IN_SIGNALS.some((s) => hay.includes(s))) return 'not_logged_in';
  return 'cli_error';
}

// ---------------------------------------------------------------- parsing

export interface GeminiCliRunResult {
  text: string;
  usage: TokenUsage;
  sessionId?: string;
  model?: string;
}

interface StreamState {
  emitted: string;
  full: string;
  sawJson: boolean;
  usage: TokenUsage | null;
  sessionId?: string;
  model?: string;
  errorText: string;
  resultStatus?: string;
}

function usageFromStats(stats: unknown): TokenUsage | null {
  if (!stats || typeof stats !== 'object') return null;
  const s = stats as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const input = num(s.input_tokens);
  const output = num(s.output_tokens);
  if (input !== null || output !== null) {
    return { tokensIn: input ?? 0, tokensOut: output ?? 0 };
  }
  const models = s.models;
  if (models && typeof models === 'object') {
    let tokensIn = 0;
    let tokensOut = 0;
    let found = false;
    for (const m of Object.values(models as Record<string, unknown>)) {
      const tokens = (m as { tokens?: Record<string, unknown> })?.tokens;
      if (!tokens) continue;
      found = true;
      tokensIn += num(tokens.prompt) ?? 0;
      tokensOut += num(tokens.candidates) ?? 0;
    }
    if (found) return { tokensIn, tokensOut };
  }
  return null;
}

/**
 * Incremental parser for `--output-format stream-json` (JSONL events:
 * init / message / tool_use / tool_result / error / result), with a
 * plain-text fallback when the CLI output is not JSONL at all.
 */
export class GeminiStreamParser {
  private buffer = '';
  private state: StreamState = {
    emitted: '',
    full: '',
    sawJson: false,
    usage: null,
    errorText: '',
  };

  constructor(
    private onDelta: (delta: string) => void,
    private onTrace: (text: string) => void,
  ) {}

  feed(chunk: string): void {
    this.buffer += chunk;
    let idx: number;
    while ((idx = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, idx);
      this.buffer = this.buffer.slice(idx + 1);
      this.line(line);
    }
  }

  /** Flush any trailing partial line; returns the final accumulated state. */
  finish(): StreamState {
    if (this.buffer.trim()) this.line(this.buffer);
    this.buffer = '';
    return this.state;
  }

  private line(raw: string): void {
    const line = raw.trim();
    if (!line) return;
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(line);
    } catch {
      parsed = null;
    }
    if (!parsed || typeof parsed !== 'object') {
      // Not JSONL: plain-text output streams through as-is.
      if (!this.state.sawJson) {
        this.state.full += raw + '\n';
        this.state.emitted = this.state.full;
        this.onDelta(raw + '\n');
      }
      return;
    }
    this.state.sawJson = true;
    const ev = parsed as Record<string, unknown>;
    const type = typeof ev.type === 'string' ? ev.type : '';
    if (type === 'init') {
      if (typeof ev.session_id === 'string') this.state.sessionId = ev.session_id;
      if (typeof ev.model === 'string') this.state.model = ev.model;
      return;
    }
    if (type === 'message') {
      if (ev.role !== 'assistant' || typeof ev.content !== 'string') return;
      const content = ev.content;
      if (ev.delta === true) {
        this.state.full += content;
        this.state.emitted = this.state.full;
        if (content) this.onDelta(content);
      } else {
        // Full snapshot message: emit only the suffix past what we have.
        if (content.startsWith(this.state.emitted)) {
          const delta = content.slice(this.state.emitted.length);
          if (delta) this.onDelta(delta);
        }
        this.state.full = content;
        this.state.emitted = content;
      }
      return;
    }
    if (type === 'tool_use') {
      const name = typeof ev.tool_name === 'string' ? ev.tool_name : 'tool';
      this.onTrace(`Gemini CLI memakai tool ${name} (mode baca-saja).`);
      return;
    }
    if (type === 'error') {
      const message = typeof ev.message === 'string' ? ev.message : '';
      if (message) {
        this.state.errorText += (this.state.errorText ? '\n' : '') + message;
        this.onTrace(redactCliText(message));
      }
      return;
    }
    if (type === 'result') {
      if (typeof ev.status === 'string') this.state.resultStatus = ev.status;
      const usage = usageFromStats(ev.stats);
      if (usage) this.state.usage = usage;
      const err = ev.error as { message?: string } | undefined;
      if (err?.message) {
        this.state.errorText += (this.state.errorText ? '\n' : '') + err.message;
      }
      return;
    }
    // Single-object `--output-format json` shape, just in case.
    if (typeof ev.response === 'string') {
      this.state.full = ev.response;
      if (ev.response.startsWith(this.state.emitted)) {
        const delta = ev.response.slice(this.state.emitted.length);
        if (delta) this.onDelta(delta);
      }
      this.state.emitted = ev.response;
      const usage = usageFromStats(ev.stats);
      if (usage) this.state.usage = usage;
      const err = ev.error as { message?: string } | undefined;
      if (err?.message) this.state.errorText += err.message;
    }
  }
}

// ---------------------------------------------------------------- service

export interface GeminiCliOptions {
  /** CLI binary name or path. Default 'gemini'. */
  command?: string;
  /** Base dir for per-account session HOMEs (<base>/<accountId>). Set by app assembly. */
  homeDir: string;
  env?: NodeJS.ProcessEnv;
  /** Test seam: replace process spawning. */
  spawnFn?: typeof spawn;
}

export interface GeminiCliRunOptions {
  /** Binary override for this run (agent-level config). */
  command?: string;
  model?: string;
  extraArgs?: string[];
  timeoutMs?: number;
  signal?: AbortSignal;
  onDelta?: (delta: string) => void;
  onTrace?: (text: string) => void;
  /** Session HOME of the account serving this run. Defaults to the base dir. */
  homeDir?: string;
}

const CREDENTIAL_FILE = 'oauth_creds.json';

/** Cari biner gemini: env ASTAMESH_GEMINI_BIN, PATH, lalu lokasi umum
 *  (~/.local/bin hasil `npm i -g --prefix ~/.local`, /usr/local/bin). */
export function resolveGeminiCommand(env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv = env.ASTAMESH_GEMINI_BIN?.trim();
  if (fromEnv) return fromEnv;
  const exe = process.platform === 'win32' ? 'gemini.cmd' : 'gemini';
  const dirs = (env.PATH ?? '').split(process.platform === 'win32' ? ';' : ':').filter(Boolean);
  const home = env.HOME ?? env.USERPROFILE ?? '';
  if (home) dirs.push(join(home, '.local', 'bin'));
  dirs.push('/usr/local/bin', '/usr/bin');
  for (const dir of dirs) {
    const candidate = join(dir, exe);
    if (existsSync(candidate)) return candidate;
  }
  return 'gemini';
}
const STRIPPED_ENV = ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENAI_USE_VERTEXAI'];

export class GeminiCliService {
  private queue = new SerialQueue();
  private readonly command: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly spawnFn: typeof spawn;

  constructor(private opts: GeminiCliOptions) {
    this.command = opts.command?.trim() || resolveGeminiCommand(opts.env ?? process.env);
    this.env = opts.env ?? process.env;
    this.spawnFn = opts.spawnFn ?? crossSpawn.spawn;
  }

  /** Base dir holding every per-account session HOME. */
  homeDir(): string {
    return this.opts.homeDir;
  }

  private async credentialPath(homeDir: string): Promise<string> {
    return (await join(homeDir, '.gemini', CREDENTIAL_FILE));
  }

  /** Logged in = the CLI credential file exists. Contents never read. */
  async isLoggedIn(homeDir: string = this.opts.homeDir): Promise<boolean> {
    return existsSync((await this.credentialPath(homeDir)));
  }

  loginCommand(homeDir: string = this.opts.homeDir): string {
    return process.platform === 'win32'
      ? `$env:HOME="${homeDir}"; ${this.command}`
      : `HOME="${homeDir}" ${this.command}`;
  }

  private childEnv(homeDir: string): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...this.env, HOME: homeDir, NO_COLOR: '1', TERM: 'dumb' };
    for (const key of STRIPPED_ENV) delete env[key];
    if (process.platform === 'win32') env.USERPROFILE = homeDir;
    return env;
  }

  /** Status of the base HOME (service-level tests / legacy flat session). */
  async status(): Promise<GeminiCliStatusInfo> {
    return (await this.statusForHome(this.opts.homeDir));
  }

  /** Status of one account's session HOME. */
  async statusForHome(homeDir: string): Promise<GeminiCliStatusInfo> {
    let version: string | null = null;
    try {
      version = await this.readVersion();
    } catch {
      version = null;
    }
    return {
      installed: version !== null,
      version,
      loggedIn: (await this.isLoggedIn(homeDir)),
      homeDir,
      loginCommand: this.loginCommand(homeDir),
    };
  }

  private versionCache: string | null = null;

  private stopProcess(child: ChildProcess): void {
    if (child.exitCode !== null || child.signalCode !== null) return;
    if (process.platform === 'win32' && child.pid) {
      // npm .cmd shims spawn a Node descendant; killing only cmd leaves it running.
      const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        stdio: 'ignore', windowsHide: true,
      });
      killer.on('error', () => child.kill());
      return;
    }
    child.kill('SIGTERM');
    const force = setTimeout(() => child.kill('SIGKILL'), 3000);
    force.unref();
    child.once('close', () => clearTimeout(force));
  }

  private readVersion(): Promise<string> {
    if (this.versionCache) return Promise.resolve(this.versionCache);
    return new Promise((resolve, reject) => {
      const child = this.spawnFn(this.command, ['--version'], {
        env: this.childEnv(this.opts.homeDir),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      let out = '';
      const timer = setTimeout(() => {
        this.stopProcess(child);
        reject(new Error('version timeout'));
      }, 60_000);
      child.stdout?.setEncoding('utf8');
      child.stdout?.on('data', (c: string) => (out += c));
      child.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        const v = out.trim().split('\n')[0]?.trim();
        if (code === 0 && v) { this.versionCache = v; resolve(v); }
        else reject(new Error(`version exit ${code}`));
      });
    });
  }

  /** Short honest probe against the base HOME. */
  async test(): Promise<{ ok: boolean; detail: string; code?: GeminiCliErrorCode }> {
    return (await this.testForHome(this.opts.homeDir));
  }

  /** Short honest probe: one tiny prompt through the real run path. */
  async testForHome(homeDir: string): Promise<{ ok: boolean; detail: string; code?: GeminiCliErrorCode }> {
    try {
      const result = await this.runOnce('Balas persis: OK', { timeoutMs: 90_000, homeDir });
      if (/\bOK\b/.test(result.text)) {
        return { ok: true, detail: 'Gemini CLI menjawab. Sesi login bekerja.' };
      }
      return { ok: false, detail: 'Gemini CLI menjawab, tetapi isi balasan tidak sesuai harapan.', code: 'cli_error' };
    } catch (err) {
      const code = err instanceof GeminiCliError ? err.code : 'cli_error';
      return { ok: false, detail: err instanceof Error ? err.message : String(err), code };
    }
  }

  /**
   * Run one headless prompt. Serialized per session HOME: one login
   * session serves one run at a time.
   */
  async runOnce(prompt: string, opts: GeminiCliRunOptions & { homeDir?: string } = {}): Promise<GeminiCliRunResult> {
    const homeDir = opts.homeDir?.trim() || this.opts.homeDir;
    return (await this.queue.run(homeDir, async () => (await this.doRun(prompt, homeDir, opts))));
  }

  private async doRun(prompt: string, homeDir: string, opts: GeminiCliRunOptions): Promise<GeminiCliRunResult> {
    const timeoutMs = opts.timeoutMs ?? 240_000;
    const workDir = (await join(homeDir, 'workspace'));
    mkdirSync(workDir, { recursive: true });

    const args = [
      '-p',
      'Follow the instructions provided on standard input.',
      '--output-format',
      'stream-json',
      '--approval-mode',
      'plan',
      '--skip-trust',
      ...(opts.model ? ['-m', opts.model] : []),
      ...(opts.extraArgs ?? []),
    ];

    return new Promise<GeminiCliRunResult>(async (resolve, reject) => {
      let child: ChildProcess;
      try {
        child = this.spawnFn(opts.command?.trim() || this.command, args, {
          cwd: workDir,
          env: this.childEnv(homeDir),
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        });
      } catch (err) {
        reject(new GeminiCliError('cli_error', geminiCliErrorMessage('cli_error', redactCliText(String(err)))));
        return;
      }

      const parser = new GeminiStreamParser(
        (delta) => opts.onDelta?.(delta),
        (text) => opts.onTrace?.(text),
      );
      let stderr = '';
      let settled = false;
      let timedOut = false;

      const killTree = () => {
        this.stopProcess(child);
      };
      const timer = setTimeout(() => {
        timedOut = true;
        killTree();
      }, timeoutMs);

      const onAbort = () => killTree();
      opts.signal?.addEventListener('abort', onAbort, { once: true });

      child.stdout?.setEncoding('utf8');
      child.stdout?.on('data', (chunk: string) => parser.feed(chunk));
      child.stderr?.setEncoding('utf8');
      child.stderr?.on('data', (chunk: string) => {
        stderr = (stderr + chunk).slice(-4000);
      });
      child.on('error', (err: NodeJS.ErrnoException) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        opts.signal?.removeEventListener('abort', onAbort);
        const code = classifyGeminiCliError({ spawnErrorCode: err.code });
        reject(new GeminiCliError(code, geminiCliErrorMessage(code)));
      });
      child.on('close', async (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        opts.signal?.removeEventListener('abort', onAbort);
        const state = (await parser.finish());
        if (opts.signal?.aborted) {
          reject(new GeminiCliError('aborted', geminiCliErrorMessage('aborted')));
          return;
        }
        if (timedOut) {
          reject(new GeminiCliError('timeout', geminiCliErrorMessage('timeout')));
          return;
        }
        const text = state.full.trim();
        const errorHay = `${state.errorText}\n${stderr}`;
        if (code === 0 && text && state.resultStatus !== 'error') {
          resolve({
            text,
            usage: state.usage ?? {
              tokensIn: 0,
              tokensOut: 0,
              estTokensIn: Math.ceil(prompt.length / 4),
              estTokensOut: Math.ceil(text.length / 4),
              estimated: true,
            },
            sessionId: state.sessionId,
            model: state.model,
          });
          return;
        }
        const errCode = classifyGeminiCliError({ exitCode: code, text: errorHay });
        const detail = redactCliText(state.errorText || (await stderr.trim().split('\n').slice(-3).join(' ')));
        reject(
          new GeminiCliError(
            errCode,
            geminiCliErrorMessage(errCode, errCode === 'cli_error' && detail ? detail : undefined),
          ),
        );
      });

      // Keep multiline/large user content out of cmd.exe parsing and argv limits.
      // Early CLI exits can close stdin before the write completes; the child
      // error/close handlers above report the actual failure.
      child.stdin?.on('error', () => {});
      child.stdin?.end(prompt);
    });
  }
}
