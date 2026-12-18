import type { Db } from '../db.js';
import type { Vault } from '../vault.js';

export const CONNECTOR_STATUSES = ['disconnected', 'connecting', 'pairing', 'connected', 'error'] as const;
export type ConnectorStatus = typeof CONNECTOR_STATUSES[number];
export type ConnectorKind = 'whatsapp' | 'telegram_bot' | 'youtube' | 'github' | 'facebook_page';
export type Credentials = Record<string, string>;
export interface ConnectorSafe { id: string; workspaceId: string; userId: string; kind: ConnectorKind; label: string; status: ConnectorStatus; config: Record<string, unknown>; lastError: string | null; lastCheckedAt: string | null; createdAt: string; updatedAt: string; }
export interface ConnectorDefinition { kind: ConnectorKind; label: string; description: string; credentials: readonly { key: string; label: string; secret: boolean; required: boolean }[]; capabilities: readonly string[]; }
export interface AdapterResult { connected: boolean; summary: Record<string, unknown>; }
export interface ConnectorAdapter { test(credentials: Credentials, config: Record<string, unknown>): Promise<AdapterResult>; sendTest?(credentials: Credentials, input: Record<string, string>): Promise<AdapterResult>; }
export interface WhatsAppAdapter { start(id: string, sessionDir?: string): Promise<{ qr?: string; status: ConnectorStatus }>; logout(id: string): Promise<void>; sendTest(id: string, to: string, text: string): Promise<AdapterResult>; status(id: string): ConnectorStatus; qr?(id: string): string | undefined; lastError?(id: string): string | null; restore?(ids: string[]): Promise<void>; }
export interface ConnectorContext { db: Db; vault: Vault; }
