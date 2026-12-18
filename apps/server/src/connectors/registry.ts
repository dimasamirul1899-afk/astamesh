import type { ConnectorDefinition, ConnectorKind } from './types.js';
export const CONNECTOR_KINDS: Record<ConnectorKind, ConnectorDefinition> = {
  whatsapp: { kind: 'whatsapp', label: 'WhatsApp', description: 'Sesi WhatsApp', credentials: [{ key: 'phone', label: 'Nomor pemilik', secret: false, required: true }], capabilities: ['pairing', 'send-test'] },
  telegram_bot: { kind: 'telegram_bot', label: 'Telegram Bot', description: 'Bot Telegram', credentials: [{ key: 'token', label: 'Token bot', secret: true, required: true }], capabilities: ['test', 'send-test'] },
  youtube: { kind: 'youtube', label: 'YouTube', description: 'YouTube Data API', credentials: [{ key: 'apiKey', label: 'API key', secret: true, required: true }], capabilities: ['test'] },
  github: { kind: 'github', label: 'GitHub', description: 'GitHub personal access token', credentials: [{ key: 'token', label: 'Token', secret: true, required: true }], capabilities: ['test'] },
  facebook_page: { kind: 'facebook_page', label: 'Facebook Page', description: 'Facebook Page access token', credentials: [{ key: 'pageId', label: 'Page ID', secret: false, required: true }, { key: 'token', label: 'Token', secret: true, required: true }], capabilities: ['test'] },
};
export function isConnectorKind(value: string): value is ConnectorKind { return Object.hasOwn(CONNECTOR_KINDS, value); }
