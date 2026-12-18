import { describe, expect, it } from 'vitest';
import { connectorKindLabel, connectorStatusLabel, connectorKinds, type ConnectorKind } from '../src/lib/connector-i18n';
import { mapConnector, type Connector } from '../src/lib/api';

describe('connector web models', () => {
  it('exposes all v1 connector kinds with Indonesian and English copy', () => {
    expect(connectorKinds).toEqual(['whatsapp', 'telegram_bot', 'youtube', 'github', 'facebook_page']);
    for (const kind of connectorKinds) {
      expect(connectorKindLabel(kind, 'id')).toBeTruthy();
      expect(connectorKindLabel(kind, 'en')).toBeTruthy();
    }
  });

  it('maps a safe connector projection without credential values', () => {
    const connector: Connector = mapConnector({
      id: 'c1', kind: 'github', label: ' Repo ', status: 'connected',
      hasCredentials: true, lastCheckedAt: '2026-12-18T00:00:00.000Z',
      config: { secretName: 'hidden' }, token: 'must-not-escape',
    });
    expect(connector).toMatchObject({ id: 'c1', kind: 'github', label: ' Repo ', status: 'connected', hasCredentials: true });
    expect(connector).not.toHaveProperty('token');
    expect(connectorStatusLabel('connected', 'id')).toBe('Terhubung');
  });

  it('keeps a connected card safe when fixture data contains a secret-shaped field', () => {
    const connector = mapConnector({
      id: 'github-fixture', kind: 'github', label: 'GitHub fixture', status: 'connected',
      hasCredentials: true, summary: { login: 'fixture-octo' }, token: 'fixture-secret',
    });
    expect(connector).toMatchObject({ status: 'connected', label: 'GitHub fixture' });
    expect(JSON.stringify(connector)).not.toContain('fixture-secret');
  });

  it('keeps connector kind typing narrow', () => {
    const kind: ConnectorKind = 'whatsapp';
    expect(kind).toBe('whatsapp');
  });
});
