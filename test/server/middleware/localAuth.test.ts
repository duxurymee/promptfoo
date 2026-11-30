import { once } from 'node:events';
import http from 'node:http';

import { Server } from 'socket.io';
import { io as createClient, type Socket } from 'socket.io-client';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '../../../src/database/index';
import { localAuthOwnerTable, localAuthSessionsTable } from '../../../src/database/tables';
import { runDbMigrations } from '../../../src/migrate';
import {
  createLocalAuthSocketMiddleware,
  isSecureLocalAuthRequest,
} from '../../../src/server/middleware/localAuth';
import { LocalAuthService } from '../../../src/server/services/localAuthService';

const OWNER = { username: 'owner', password: 'correct horse battery staple' };
const COOKIE_NAME = 'promptfoo_local_auth';

describe('isSecureLocalAuthRequest', () => {
  it('allows loopback HTTP and direct HTTPS', () => {
    expect(isSecureLocalAuthRequest({ remoteAddress: '127.0.0.1' })).toBe(true);
    expect(isSecureLocalAuthRequest({ encrypted: true, remoteAddress: '203.0.113.8' })).toBe(true);
  });

  it('trusts forwarded HTTPS only when the connection came from an explicit trusted proxy', () => {
    const request = {
      remoteAddress: '203.0.113.8',
      forwardedProto: 'https',
    };

    expect(isSecureLocalAuthRequest(request)).toBe(false);
    expect(isSecureLocalAuthRequest(request, (address) => address === '203.0.113.8')).toBe(true);
    expect(
      isSecureLocalAuthRequest(
        { ...request, forwardedProto: 'http, https' },
        (address) => address === '203.0.113.8',
      ),
    ).toBe(false);
  });

  it('rejects forwarded HTTP from loopback proxies and accepts forwarded HTTPS only from trusted proxies', () => {
    const proxyRequest = {
      remoteAddress: '127.0.0.1',
      forwardedProto: 'http',
      forwardedFor: '203.0.113.8',
    };

    expect(isSecureLocalAuthRequest(proxyRequest, () => true)).toBe(false);
    expect(
      isSecureLocalAuthRequest({ ...proxyRequest, forwardedProto: 'https' }, () => false),
    ).toBe(false);
    expect(
      isSecureLocalAuthRequest(
        { ...proxyRequest, forwardedProto: 'https' },
        (address) => address === '127.0.0.1',
      ),
    ).toBe(true);
    expect(isSecureLocalAuthRequest({ remoteAddress: '127.0.0.1' })).toBe(true);
  });
});

describe('local authentication Socket.IO middleware', () => {
  let now: number;
  let service: LocalAuthService;
  let httpServer: http.Server;
  let io: Server;
  let endpoint: string;

  beforeAll(async () => {
    await runDbMigrations();
  });

  beforeEach(async () => {
    now = Date.UTC(2026, 0, 1);
    service = new LocalAuthService({ now: () => now });
    const db = await getDb();
    await db.delete(localAuthSessionsTable);
    await db.delete(localAuthOwnerTable);
    await service.initialize({
      authRequired: true,
      authDisabled: false,
      username: OWNER.username,
      password: OWNER.password,
    });

    httpServer = http.createServer();
    io = new Server(httpServer);
    io.use(createLocalAuthSocketMiddleware(service));
    httpServer.listen(0, '127.0.0.1');
    await once(httpServer, 'listening');
    endpoint = `http://127.0.0.1:${(httpServer.address() as import('node:net').AddressInfo).port}`;
  });

  afterEach(async () => {
    io.close();
  });

  async function expectRejected(options: Parameters<typeof createClient>[1] = {}) {
    const client: Socket = createClient(endpoint, {
      autoConnect: false,
      reconnection: false,
      transports: ['websocket'],
      ...options,
    });
    try {
      const rejected = new Promise<Error>((resolve, reject) => {
        client.once('connect_error', resolve);
        client.once('connect', () => reject(new Error('Unexpectedly connected')));
      });
      client.connect();
      await expect(rejected).resolves.toBeInstanceOf(Error);
    } finally {
      client.disconnect();
    }
  }

  it('rejects a socket handshake without a web cookie', async () => {
    await expectRejected();
  });

  it('rejects a valid web cookie from an untrusted browser Origin', async () => {
    const result = await service.login(OWNER.username, OWNER.password, 'web');
    expect(result.status).toBe('success');
    if (result.status !== 'success') {
      return;
    }

    await expectRejected({
      extraHeaders: {
        Cookie: `${COOKIE_NAME}=${result.token}`,
        Origin: 'https://attacker.example.com',
      },
    });
  });

  it('accepts a valid web cookie session', async () => {
    const result = await service.login(OWNER.username, OWNER.password, 'web');
    expect(result.status).toBe('success');
    if (result.status !== 'success') {
      return;
    }

    const client = createClient(endpoint, {
      autoConnect: false,
      reconnection: false,
      transports: ['websocket'],
      extraHeaders: { Cookie: `${COOKIE_NAME}=${result.token}` },
    });
    try {
      const connected = new Promise<void>((resolve, reject) => {
        client.once('connect', resolve);
        client.once('connect_error', reject);
      });
      client.connect();
      await connected;
      expect(client.connected).toBe(true);
    } finally {
      client.disconnect();
    }
  });

  it('rejects a CLI audience token even when presented as a bearer token', async () => {
    const result = await service.login(OWNER.username, OWNER.password, 'cli');
    expect(result.status).toBe('success');
    if (result.status !== 'success') {
      return;
    }

    await expectRejected({ extraHeaders: { Authorization: `Bearer ${result.token}` } });
  });

  it('rejects an expired web token at handshake time', async () => {
    const result = await service.login(OWNER.username, OWNER.password, 'web');
    expect(result.status).toBe('success');
    if (result.status !== 'success') {
      return;
    }

    now = result.expiresAt;
    await expectRejected({ extraHeaders: { Cookie: `${COOKIE_NAME}=${result.token}` } });
  });

  it('rechecks an established socket session after a host-local password reset', async () => {
    const result = await service.login(OWNER.username, OWNER.password, 'web');
    expect(result.status).toBe('success');
    if (result.status !== 'success') {
      return;
    }
    const identity = await service.validateSession(result.token, 'web');
    expect(identity).not.toBeNull();
    if (!identity) {
      return;
    }

    expect(await service.isSessionActive(identity.sessionId, 'web')).toBe(true);
    await service.resetPassword('a different sufficiently long password');
    expect(await service.isSessionActive(identity.sessionId, 'web')).toBe(false);
  });
});
