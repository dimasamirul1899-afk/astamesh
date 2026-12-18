// Kebijakan kemampuan host + resolusi secret API brain.
//
// Batas keamanan (spec 2026-12-15 §A):
// - Brain `cli` menjalankan program arbitrer di host engine: hanya
//   pemilik engine. Persetujuan workspace tidak mengesampingkan batas
//   ini, dan konfigurasi legacy non-owner gagal tertutup di factory.
// - Brain `gemini-cli` boleh dipakai tenant dengan akun + model miliknya,
//   tetapi override command/extraArgs/homeDir hanya milik operator.
//   Di runtime override tenant tidak pernah dihormati (allowlist).
// - API key brain tenant hanya berasal dari secret agent itu sendiri.
//   Fallback secret global hanya untuk agent pemilik engine dan hanya
//   nama `api_key` (kompatibilitas operator). Secret internal engine
//   (cookie Muse, password proxy, profil VPN) tidak pernah dapat
//   dipilih lewat apiKeySecret, oleh siapa pun.
import type { Agent } from '@astamesh/core';
import { isEngineOwnerUser } from './auth.js';
import type { Db } from './db.js';
import type { Vault } from './vault.js';

const API_BRAINS = new Set(['openai-compat', 'anthropic', 'gemini']);

/** Prefix nama secret internal engine; tidak pernah menjadi API key. */
export const INTERNAL_SECRET_PREFIXES = ['muse_cookies_', 'muse_proxy_password_', 'muse_vpn_'] as const;

/** Nama secret global yang boleh menjadi fallback API key operator. */
const GLOBAL_API_KEY_ALLOWLIST = new Set(['api_key']);

export function isInternalSecretName(name: string): boolean {
  return INTERNAL_SECRET_PREFIXES.some((p) => name.startsWith(p));
}

/** Nama secret API key dari konfigurasi brain (default `api_key`). */
export function brainSecretName(cfg: Record<string, unknown>): string {
  return typeof cfg.apiKeySecret === 'string' && cfg.apiKeySecret ? cfg.apiKeySecret : 'api_key';
}

/** Pemilik engine berdasarkan id pengguna (bootstrap owner / allowlist env). */
export async function isEngineOwnerUserId(db: Db, userId: string | null): Promise<boolean> {
  if (!userId) return false;
  const row = (await db.get('SELECT id, email FROM users WHERE id = ?', [userId])) as
    | { id: string; email: string }
    | undefined;
  return !!row && (await isEngineOwnerUser(db, row));
}

/**
 * Validasi kebijakan konfigurasi brain untuk create/update dan factory.
 * Mengembalikan pesan error (Bahasa Indonesia, siap ditampilkan) atau
 * null bila konfigurasi diizinkan untuk pengguna tersebut.
 */
export async function brainConfigPolicyError(
  db: Db,
  userId: string | null,
  brainType: string,
  cfg: Record<string, unknown>,
): Promise<string | null> {
  // Status pemilik engine hanya menentukan brain cli/gemini-cli;
  // brain lain tidak membayar query users per run untuk itu.
  if (brainType === 'cli') {
    if (!(await isEngineOwnerUserId(db, userId))) {
      return 'brain cli hanya untuk pemilik engine karena menjalankan program di host engine';
    }
    return null;
  }
  if (brainType === 'gemini-cli') {
    const owner = (await isEngineOwnerUserId(db, userId));
    if (!owner) {
      if (typeof cfg.command === 'string' && cfg.command.trim()) {
        return 'brain Gemini CLI: command hanya dapat diatur pemilik engine';
      }
      if (Array.isArray(cfg.extraArgs) && cfg.extraArgs.length > 0) {
        return 'brain Gemini CLI: extraArgs hanya dapat diatur pemilik engine';
      }
      if (typeof cfg.homeDir === 'string' && cfg.homeDir.trim()) {
        return 'brain Gemini CLI: homeDir tidak dapat diatur dari konfigurasi agent';
      }
    }
    return null;
  }
  if (API_BRAINS.has(brainType)) {
    if (isInternalSecretName(brainSecretName(cfg))) {
      return 'apiKeySecret menunjuk secret internal engine dan tidak dapat dipilih';
    }
  }
  return null;
}

/**
 * Resolusi API key brain API: secret milik agent itu sendiri; fallback
 * global hanya untuk agent pemilik engine dengan nama `api_key`.
 * Secret internal tidak pernah dibaca sebagai API key.
 */
export async function resolveBrainApiKey(db: Db, vault: Vault, agent: Agent): Promise<string | undefined> {
  const cfg = agent.brainConfig ?? {};
  const name = brainSecretName(cfg);
  if (isInternalSecretName(name)) return undefined;
  const own = (await vault.getSecret(db, agent.id, name));
  if (own) return own;
  if (GLOBAL_API_KEY_ALLOWLIST.has(name) && (await isEngineOwnerUserId(db, agent.userId))) {
    return (await vault.getSecret(db, null, name)) ?? undefined;
  }
  return undefined;
}

export interface GeminiCliRuntimeConfig {
  command?: string;
  model?: string;
  accountId?: string;
  extraArgs?: string[];
  timeoutMs?: number;
}

/**
 * Konfigurasi runtime Gemini CLI setelah allowlist: tenant hanya
 * membawa model/accountId/timeoutMs; command + extraArgs hanya dari
 * pemilik engine (operator). Konfigurasi legacy tenant yang memuat
 * override tidak pernah dihormati di runtime.
 */
export async function geminiCliRuntimeConfig(
  db: Db,
  userId: string | null,
  cfg: Record<string, unknown>,
): Promise<GeminiCliRuntimeConfig> {
  const owner = (await isEngineOwnerUserId(db, userId));
  return {
    command: owner && typeof cfg.command === 'string' ? cfg.command : undefined,
    model: typeof cfg.model === 'string' && cfg.model.trim() ? cfg.model : undefined,
    accountId: typeof cfg.accountId === 'string' && cfg.accountId.trim() ? cfg.accountId : undefined,
    extraArgs: owner && Array.isArray(cfg.extraArgs) ? cfg.extraArgs.map(String) : undefined,
    timeoutMs: typeof cfg.timeoutMs === 'number' ? cfg.timeoutMs : undefined,
  };
}
