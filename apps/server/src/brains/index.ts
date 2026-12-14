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
import { OpenAiCompatBrain, type OpenAiCompatConfig } from './openai-compat.js';
import type { MuseSessionManager } from '../muse-accounts.js';
import type { GeminiCliService } from '../gemini-cli.js';
import type { GeminiAccountsManager } from '../gemini-accounts.js';

export interface BrainDeps {
  db: Db;
  vault: Vault;
  muse?: MuseSessionManager | null;
  geminiCli?: GeminiCliService | null;
  geminiAccounts?: GeminiAccountsManager | null;
}

function secretName(cfg: Record<string, unknown>): string {
  return typeof cfg.apiKeySecret === 'string' ? cfg.apiKeySecret : 'api_key';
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

export function createBrain(agent: Agent, deps: BrainDeps): Brain {
  const cfg = agent.brainConfig ?? {};
  switch (agent.brainType) {
    case 'mock':
      return new MockBrain(cfg as MockConfig);
    case 'openai-compat': {
      const apiKey =
        deps.vault.getSecret(deps.db, agent.id, secretName(cfg)) ??
        deps.vault.getSecret(deps.db, null, secretName(cfg)) ??
        undefined;
      return new OpenAiCompatBrain({
        baseUrl: String(cfg.baseUrl ?? 'https://api.openai.com/v1'),
        model: String(cfg.model ?? 'gpt-4o-mini'),
        apiKey,
        temperature: typeof cfg.temperature === 'number' ? cfg.temperature : undefined,
        maxTokens: typeof cfg.maxTokens === 'number' ? cfg.maxTokens : undefined,
      } satisfies OpenAiCompatConfig);
    }
    case 'anthropic': {
      const apiKey =
        deps.vault.getSecret(deps.db, agent.id, secretName(cfg)) ??
        deps.vault.getSecret(deps.db, null, secretName(cfg)) ??
        undefined;
      return new AnthropicBrain({
        model: String(cfg.model ?? 'claude-sonnet-4-5'),
        apiKey,
        baseUrl: typeof cfg.baseUrl === 'string' ? cfg.baseUrl : undefined,
        maxTokens: typeof cfg.maxTokens === 'number' ? cfg.maxTokens : undefined,
      } satisfies AnthropicConfig);
    }
    case 'gemini': {
      const apiKey =
        deps.vault.getSecret(deps.db, agent.id, secretName(cfg)) ??
        deps.vault.getSecret(deps.db, null, secretName(cfg)) ??
        undefined;
      return new GeminiBrain({
        model: String(cfg.model ?? 'gemini-2.5-flash'),
        apiKey,
        baseUrl: typeof cfg.baseUrl === 'string' ? cfg.baseUrl : undefined,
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
        {
          command: typeof cfg.command === 'string' ? cfg.command : undefined,
          model: typeof cfg.model === 'string' && cfg.model.trim() ? cfg.model : undefined,
          accountId: typeof cfg.accountId === 'string' && cfg.accountId.trim() ? cfg.accountId : undefined,
          extraArgs: Array.isArray(cfg.extraArgs) ? cfg.extraArgs.map(String) : undefined,
          timeoutMs: typeof cfg.timeoutMs === 'number' ? cfg.timeoutMs : undefined,
        } satisfies GeminiCliConfig,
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
