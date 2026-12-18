import type { ConnectorKind, ConnectorStatus } from './api';

export const connectorKinds: ConnectorKind[] = ['whatsapp', 'telegram_bot', 'youtube', 'github', 'facebook_page'];
type Locale = 'id' | 'en';
const kindCopy: Record<ConnectorKind, Record<Locale, string>> = {
  whatsapp: { id: 'WhatsApp', en: 'WhatsApp' }, telegram_bot: { id: 'Telegram Bot', en: 'Telegram Bot' },
  youtube: { id: 'YouTube', en: 'YouTube' }, github: { id: 'GitHub', en: 'GitHub' }, facebook_page: { id: 'Facebook Page', en: 'Facebook Page' },
};
const statusCopy: Record<ConnectorStatus, Record<Locale, string>> = {
  disconnected: { id: 'Terputus', en: 'Disconnected' }, connecting: { id: 'Menghubungkan', en: 'Connecting' },
  pairing: { id: 'Menautkan', en: 'Pairing' }, connected: { id: 'Terhubung', en: 'Connected' }, error: { id: 'Error', en: 'Error' },
};
export function connectorKindLabel(kind: ConnectorKind, locale: Locale = 'id') { return kindCopy[kind][locale]; }
export function connectorStatusLabel(status: ConnectorStatus, locale: Locale = 'id') { return statusCopy[status][locale]; }
export const connectorText = {
  id: { title: 'Connector', add: 'Tambah connector', connected: 'Connector terhubung', test: 'Uji koneksi', disconnect: 'Putuskan', remove: 'Hapus', save: 'Simpan connector', password: 'Rahasia / token', qr: 'Pindai QR ini dari WhatsApp', v1: 'v1 hanya menguji koneksi; otomasi pesan masuk belum didukung.' },
  en: { title: 'Connectors', add: 'Add connector', connected: 'Connected connectors', test: 'Test connection', disconnect: 'Disconnect', remove: 'Delete', save: 'Save connector', password: 'Secret / token', qr: 'Scan this QR from WhatsApp', v1: 'v1 only tests the connection; incoming message automation is not supported.' },
} as const;
