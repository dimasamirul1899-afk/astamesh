// Brain factory: resolves secrets from the vault, never from plaintext config.
import type { Agent, Brain, BrainContext, BrainEvent } from '@astamesh/core';
import type { Db } from '../db.js';
import type { Vault } from '../vault.js';
import { AnthropicBrain, type AnthropicConfig } from './anthropic.js';
import { CliBrain, type CliConfig } from './cli.js';
import { GeminiBrain, type GeminiConfig } from './gemini.js';
import { GeminiCliBrain, type GeminiCliConfig } from './gemini-cli.js';
import { MockBrain, type MockConfig } from './mock.js';
import { MuseSessionBrain, type MuseSessionConfig } from './muse-session.js';
import { AstacFreeBrain } from './astac-free.js';
import { ASTAC_FREE_SOURCE, type AstacService } from '../astac-link.js';
import { OpenAiCompatBrain, type OpenAiCompatConfig } from './openai-compat.js';
import type { MuseSessionManager } from '../muse-accounts.js';
import type { GeminiCliService } from '../gemini-cli.js';
import type { GeminiAccountsManager } from '../gemini-accounts.js';
import { brainConfigPolicyError, geminiCliRuntimeConfig, resolveBrainApiKey } from '../brain-policy.js';

export interface BrainDeps {
  db: Db;
  vault: Vault;
  muse?: MuseSessionManager | null;
  geminiCli?: GeminiCliService | null;
  geminiAccounts?: GeminiAccountsManager | null;
  astac?: AstacService | null;
}

class UnavailableBrain implements Brain {
  constructor(readonly type: string, private reason: string) {}
  capabilities() {
    return { streaming: false, tools: false };
  }
  async quota() {
    return null;
  }
  async *run(_ctx: BrainContext): AsyncIterable<BrainEvent> {
    yield { type: 'brain.error', message: this.reason };
  }
}

export async function createBrain(agent: Agent, deps: BrainDeps): Promise<Brain> {
  const cfg = agent.brainConfig ?? {};
  // Agent gratis ASTAC: brain terkunci dengan gerbang saldo fail-closed;
  // konfigurasi tersimpan tidak pernah membuka parameternya.
  if (agent.source === ASTAC_FREE_SOURCE) {
    return new AstacFreeBrain(deps.astac ?? null);
  }
  // Kebijakan kemampuan host ditegakkan juga di runtime: konfigurasi
  // legacy non-owner (mis. brain cli) gagal tertutup di sini, bukan
  // hanya saat create/update. Gemini CLI memakai allowlist runtime.
  const policyError = (await brainConfigPolicyError(deps.db, agent.userId, agent.brainType, cfg));
  if (policyError && agent.brainType !== 'gemini-cli') {
    return new UnavailableBrain(String(agent.brainType), policyError);
  }
  switch (agent.brainType) {
    case 'mock':
      return new MockBrain(cfg as MockConfig);
    case 'openai-compat': {
      const apiKey = (await resolveBrainApiKey(deps.db, deps.vault, agent));
      return new OpenAiCompatBrain({
        baseUrl: String(cfg.baseUrl ?? 'https://api.openai.com/v1'),
        model: String(cfg.model ?? 'gpt-4o-mini'),
        apiKey,
        temperature: typeof cfg.temperature === 'number' ? cfg.temperature : undefined,
        maxTokens: typeof cfg.maxTokens === 'number' ? cfg.maxTokens : undefined,
        vision: cfg.vision === false ? false : undefined,
        timeoutMs: typeof cfg.timeoutMs === 'number' ? cfg.timeoutMs : undefined,
        idleTimeoutMs: typeof cfg.idleTimeoutMs === 'number' ? cfg.idleTimeoutMs : undefined,
      } satisfies OpenAiCompatConfig);
    }
    case 'anthropic': {
      const apiKey = (await resolveBrainApiKey(deps.db, deps.vault, agent));
      return new AnthropicBrain({
        model: String(cfg.model ?? 'claude-sonnet-4-5'),
        apiKey,
        baseUrl: typeof cfg.baseUrl === 'string' ? cfg.baseUrl : undefined,
        maxTokens: typeof cfg.maxTokens === 'number' ? cfg.maxTokens : undefined,
        timeoutMs: typeof cfg.timeoutMs === 'number' ? cfg.timeoutMs : undefined,
        idleTimeoutMs: typeof cfg.idleTimeoutMs === 'number' ? cfg.idleTimeoutMs : undefined,
      } satisfies AnthropicConfig);
    }
    case 'gemini': {
      const apiKey = (await resolveBrainApiKey(deps.db, deps.vault, agent));
      return new GeminiBrain({
        model: String(cfg.model ?? 'gemini-2.5-flash'),
        apiKey,
        baseUrl: typeof cfg.baseUrl === 'string' ? cfg.baseUrl : undefined,
        timeoutMs: typeof cfg.timeoutMs === 'number' ? cfg.timeoutMs : undefined,
        idleTimeoutMs: typeof cfg.idleTimeoutMs === 'number' ? cfg.idleTimeoutMs : undefined,
      } satisfies GeminiConfig);
    }
    case 'cli':
      return new CliBrain({
        command: String(cfg.command ?? ''),
        args: Array.isArray(cfg.args) ? cfg.args.map(String) : [],
        timeoutMs: typeof cfg.timeoutMs === 'number' ? cfg.timeoutMs : undefined,
        inputMode: cfg.inputMode === 'arg' ? 'arg' : 'stdin',
        cwd: typeof cfg.cwd === 'string' ? cfg.cwd : undefined,
      } satisfies CliConfig);
    case 'muse-session':
      return new MuseSessionBrain(
        {
          accountId: String(cfg.accountId ?? ''),
          threadMode: cfg.threadMode === 'main' ? 'main' : 'side',
          selectors:
            cfg.selectors && typeof cfg.selectors === 'object'
              ? (cfg.selectors as MuseSessionConfig['selectors'])
              : undefined,
          timeoutMs: typeof cfg.timeoutMs === 'number' ? cfg.timeoutMs : undefined,
        } satisfies MuseSessionConfig,
        deps.muse ?? null,
        deps.db,
      );
    case 'gemini-cli':
      return new GeminiCliBrain(
        (await geminiCliRuntimeConfig(deps.db, agent.userId, cfg)) satisfies GeminiCliConfig,
        deps.geminiCli ?? null,
        deps.db,
        deps.geminiAccounts ?? null,
      );
    case 'external-a2a':
      return new UnavailableBrain('external-a2a', 'adapter A2A eksternal tersedia di fase 2');
    default:
      return new UnavailableBrain(String(agent.brainType), `brain tidak dikenal: ${agent.brainType}`);
  }
}
