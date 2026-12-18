import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp, type BuiltApp } from '../src/app.js';

type ConnectorApi = {
  list: ReturnType<typeof vi.fn>;
  kinds: ReturnType<typeof vi.fn>;
  create: ReturnType<typeof vi.fn>;
  get: ReturnType<typeof vi.fn>;
  delete: ReturnType<typeof vi.fn>;
  test: ReturnType<typeof vi.fn>;
  whatsappStart: ReturnType<typeof vi.fn>;
  whatsappLogout: ReturnType<typeof vi.fn>;
  whatsappSendTest: ReturnType<typeof vi.fn>;
  sendTest: ReturnType<typeof vi.fn>;
};

const safeConnector = { id: 'c1', workspaceId: 'w1', userId: 'u1', kind: 'github', label: 'GitHub', status: 'connected', config: { secretRef: 'connector:c1:credentials' } };

function connectorApi(): ConnectorApi {
  return {
    list: vi.fn().mockResolvedValue([safeConnector]),
    kinds: vi.fn().mockReturnValue([{ kind: 'github', label: 'GitHub', credentials: [{ key: 'token', secret: true }] }]),
    create: vi.fn().mockResolvedValue(safeConnector),
    get: vi.fn().mockResolvedValue(safeConnector),
    delete: vi.fn().mockResolvedValue(true),
    test: vi.fn().mockResolvedValue({ connected: true, summary: { login: 'octo' } }),
    whatsappStart: vi.fn().mockResolvedValue({ qr: 'data:image/png;base64,qr', status: 'connecting' }),
    whatsappLogout: vi.fn().mockResolvedValue({ status: 'disconnected' }),
    whatsappSendTest: vi.fn().mockResolvedValue({ connected: true, summary: { sent: true } }),
    sendTest: vi.fn().mockResolvedValue({ connected: true, summary: { sent: true } }),
  };
}

describe('connector API task 4', () => {
  let built: BuiltApp;
  afterEach(async () => { await built?.close(); });

  it('registers the complete connector API through an injected service', async () => {
    const connector = connectorApi();
    built = await buildApp({ dbPath: ':memory:', passphrase: 'connector-api-test', connectorService: connector as never });
    const registration = await built.app.inject({ method: 'POST', url: '/api/auth/register', payload: { name: 'Uji', email: 'connector-api@test.com', password: 'test-password-123' } });
    const token = registration.json().token;
    const headers = { authorization: `Bearer ${token}` };

    expect((await built.app.inject({ method: 'GET', url: '/api/connectors/kinds', headers })).statusCode).toBe(200);
    expect((await built.app.inject({ method: 'GET', url: '/api/connectors', headers })).json()).toEqual({ connectors: [safeConnector] });
    expect((await built.app.inject({ method: 'POST', url: '/api/connectors', headers, payload: { kind: 'github', label: 'GitHub', credentials: { token: 'secret-token' } } })).statusCode).toBe(201);
    expect((await built.app.inject({ method: 'POST', url: '/api/connectors/c1/test', headers })).json()).toEqual({ connected: true, summary: { login: 'octo' } });
    expect((await built.app.inject({ method: 'DELETE', url: '/api/connectors/c1', headers })).statusCode).toBe(204);
    expect(JSON.stringify((await built.app.inject({ method: 'GET', url: '/api/connectors', headers })).json())).not.toContain('secret-token');
  });

  it('exposes WhatsApp and Telegram actions with session auth', async () => {
    const connector = connectorApi();
    connector.get.mockResolvedValue({ ...safeConnector, kind: 'whatsapp' });
    built = await buildApp({ dbPath: ':memory:', passphrase: 'connector-action-test', connectorService: connector as never });
    const registration = await built.app.inject({ method: 'POST', url: '/api/auth/register', payload: { name: 'Uji', email: 'connector-action@test.com', password: 'test-password-123' } });
    const headers = { authorization: `Bearer ${registration.json().token}` };
    expect((await built.app.inject({ method: 'POST', url: '/api/connectors/c1/whatsapp/start', headers })).statusCode).toBe(200);
    expect((await built.app.inject({ method: 'POST', url: '/api/connectors/c1/whatsapp/logout', headers })).statusCode).toBe(200);
    expect((await built.app.inject({ method: 'POST', url: '/api/connectors/c1/whatsapp/send-test', headers, payload: { to: '62812', text: 'hai' } })).statusCode).toBe(200);
    connector.get.mockResolvedValue({ ...safeConnector, kind: 'telegram_bot' });
    expect((await built.app.inject({ method: 'POST', url: '/api/connectors/c1/send-test', headers, payload: { chatId: '42', text: 'hai' } })).statusCode).toBe(200);
    expect(connector.sendTest).toHaveBeenCalledWith('c1', expect.any(String), expect.any(String), { chatId: '42', text: 'hai' });
  });

  it('rejects WhatsApp actions for a non-WhatsApp connector', async () => {
    const connector = connectorApi();
    built = await buildApp({ dbPath: ':memory:', passphrase: 'connector-kind-guard-test', connectorService: connector as never });
    const registration = await built.app.inject({ method: 'POST', url: '/api/auth/register', payload: { name: 'Uji', email: 'connector-kind-guard@test.com', password: 'test-password-123' } });
    const headers = { authorization: `Bearer ${registration.json().token}` };
    expect((await built.app.inject({ method: 'POST', url: '/api/connectors/c1/whatsapp/start', headers })).statusCode).toBe(400);
    expect((await built.app.inject({ method: 'POST', url: '/api/connectors/c1/send-test', headers, payload: { chatId: '42', text: 'hai' } })).statusCode).toBe(400);
  });

  it('requires a session before connector access', async () => {
    built = await buildApp({ dbPath: ':memory:', passphrase: 'connector-auth-test', connectorService: connectorApi() as never });
    expect((await built.app.inject({ method: 'GET', url: '/api/connectors' })).statusCode).toBe(401);
  });

  it('returns 404 when the injected ownership lookup rejects a creator mismatch', async () => {
    const connector = connectorApi();
    connector.get.mockResolvedValue(null);
    built = await buildApp({ dbPath: ':memory:', passphrase: 'connector-owner-test', connectorService: connector as never });
    const registration = await built.app.inject({ method: 'POST', url: '/api/auth/register', payload: { name: 'Uji', email: 'connector-owner@test.com', password: 'test-password-123' } });
    const headers = { authorization: `Bearer ${registration.json().token}` };
    expect((await built.app.inject({ method: 'POST', url: '/api/connectors/c1/test', headers })).statusCode).toBe(404);
    expect((await built.app.inject({ method: 'DELETE', url: '/api/connectors/c1', headers })).statusCode).toBe(404);
  });
});
