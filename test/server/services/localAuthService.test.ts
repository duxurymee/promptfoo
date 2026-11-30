import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '../../../src/database/index';
import { localAuthOwnerTable, localAuthSessionsTable } from '../../../src/database/tables';
import { getEnvOverridesProvider, setEnvOverridesProvider } from '../../../src/envOverrides';
import { runDbMigrations } from '../../../src/migrate';
import { LocalAuthService } from '../../../src/server/services/localAuthService';
import { mockProcessEnv } from '../../util/utils';

const OWNER = { username: 'owner', password: 'correct horse battery staple' };

describe('LocalAuthService', () => {
  let now: number;
  let service: LocalAuthService;

  beforeAll(async () => {
    await runDbMigrations();
  });

  beforeEach(async () => {
    now = Date.UTC(2026, 0, 1);
    service = new LocalAuthService({ now: () => now });
    const db = await getDb();
    await db.delete(localAuthSessionsTable);
    await db.delete(localAuthOwnerTable);
  });

  afterEach(() => {
    now = 0;
  });

  async function initializeOwner(authService = service) {
    await authService.initialize({
      authRequired: true,
      authDisabled: false,
      username: OWNER.username,
      password: OWNER.password,
    });
  }

  it('creates one owner with a versioned password hash and does not replace it on restart', async () => {
    await initializeOwner();
    const db = await getDb();
    const firstOwner = await db.select().from(localAuthOwnerTable).get();

    expect(firstOwner?.username).toBe(OWNER.username);
    expect(firstOwner?.passwordHash).toMatch(/^scrypt\$v1\$/);
    expect(firstOwner?.passwordHash).not.toContain(OWNER.password);

    await service.initialize({
      authRequired: true,
      authDisabled: false,
      username: OWNER.username,
      password: 'a completely different password',
    });

    const restartedOwner = await db.select().from(localAuthOwnerTable).get();
    expect(restartedOwner?.passwordHash).toBe(firstOwner?.passwordHash);
    expect(await db.select().from(localAuthOwnerTable)).toHaveLength(1);
  });

  it('keeps authentication enabled after bootstrap credentials are omitted', async () => {
    await initializeOwner();

    await expect(service.initialize({ authRequired: false, authDisabled: false })).resolves.toBe(
      true,
    );
  });

  it('allows only the explicit break-glass setting to disable an initialized owner', async () => {
    await initializeOwner();

    await expect(service.initialize({ authRequired: false, authDisabled: true })).resolves.toBe(
      false,
    );
  });

  it('fails closed when required bootstrap credentials are missing or weak', async () => {
    await expect(service.initialize({ authRequired: true, authDisabled: false })).rejects.toThrow(
      /bootstrap credentials/i,
    );

    await expect(
      service.initialize({
        authRequired: true,
        authDisabled: false,
        username: OWNER.username,
        password: 'short',
      }),
    ).rejects.toThrow(/16 characters/i);
  });

  it('initializes from a mounted password file and prefers it over the environment fallback', async () => {
    const configDirectory = mkdtempSync(join(tmpdir(), 'promptfoo-auth-bootstrap-'));
    const passwordFile = join(configDirectory, 'initial-password');
    const filePassword = 'the initial password from a mounted secret';
    writeFileSync(passwordFile, `${filePassword}\n`, { mode: 0o600 });
    const restoreEnv = mockProcessEnv({
      PROMPTFOO_AUTH_REQUIRED: 'true',
      PROMPTFOO_AUTH_DISABLE: undefined,
      PROMPTFOO_AUTH_INITIAL_USERNAME: OWNER.username,
      PROMPTFOO_AUTH_INITIAL_PASSWORD: 'ignored fallback secret value',
      PROMPTFOO_AUTH_INITIAL_PASSWORD_FILE: passwordFile,
    });

    try {
      await expect(service.initialize()).resolves.toBe(true);
      expect((await service.login(OWNER.username, filePassword, 'web')).status).toBe('success');
    } finally {
      restoreEnv();
      rmSync(configDirectory, { recursive: true, force: true });
    }
  });

  it('reads auth-required settings from operator process environment, not eval overrides', async () => {
    const restoreEnv = mockProcessEnv({
      PROMPTFOO_AUTH_REQUIRED: undefined,
      PROMPTFOO_AUTH_DISABLE: undefined,
    });
    const previousProvider = getEnvOverridesProvider();
    setEnvOverridesProvider((layer) =>
      layer === 'suite' ? { PROMPTFOO_AUTH_REQUIRED: 'true' } : undefined,
    );

    try {
      await expect(new LocalAuthService().initialize()).resolves.toBe(false);
    } finally {
      setEnvOverridesProvider(previousProvider);
      restoreEnv();
    }
  });

  it('accepts a valid password and returns one opaque session token', async () => {
    await initializeOwner();

    const result = await service.login(OWNER.username, OWNER.password, 'web');

    expect(result.status).toBe('success');
    if (result.status === 'success') {
      expect(result.token).toHaveLength(43);
      expect(result.expiresAt).toBe(now + 7 * 24 * 60 * 60 * 1000);
      expect(await service.validateSession(result.token, 'web')).toMatchObject({
        username: OWNER.username,
        audience: 'web',
      });
    }
  });

  it('returns the same generic failure for an unknown username and a wrong password', async () => {
    await initializeOwner();

    const unknown = await service.login('missing-user', OWNER.password, 'web');
    const incorrect = await service.login(OWNER.username, 'not the password', 'web');

    expect(unknown).toEqual({ status: 'invalid_credentials' });
    expect(incorrect).toEqual({ status: 'invalid_credentials' });
  });

  it('stores only a hash of the opaque session token and separates token audiences', async () => {
    await initializeOwner();
    const result = await service.login(OWNER.username, OWNER.password, 'web');
    expect(result.status).toBe('success');
    if (result.status !== 'success') {
      return;
    }

    const db = await getDb();
    const session = await db.select().from(localAuthSessionsTable).get();
    expect(session?.tokenHash).not.toBe(result.token);
    expect(await service.validateSession(result.token, 'cli')).toBeNull();

    const cliResult = await service.login(OWNER.username, OWNER.password, 'cli');
    expect(cliResult.status).toBe('success');
    if (cliResult.status === 'success') {
      expect(await service.validateSession(cliResult.token, 'cli')).toMatchObject({
        audience: 'cli',
      });
      expect(await service.validateSession(cliResult.token, 'web')).toBeNull();
      expect(cliResult.expiresAt).toBe(now + 30 * 24 * 60 * 60 * 1000);
    }
  });

  it('does not let logout for one audience revoke a session from the other audience', async () => {
    await initializeOwner();
    const web = await service.login(OWNER.username, OWNER.password, 'web');
    const cli = await service.login(OWNER.username, OWNER.password, 'cli');
    expect(web.status).toBe('success');
    expect(cli.status).toBe('success');
    if (web.status !== 'success' || cli.status !== 'success') {
      return;
    }

    await service.logout(web.token, 'cli');
    expect(await service.validateSession(web.token, 'web')).not.toBeNull();
    await service.logout(cli.token, 'web');
    expect(await service.validateSession(cli.token, 'cli')).not.toBeNull();
    await service.logout(web.token, 'web');
    expect(await service.validateSession(web.token, 'web')).toBeNull();
  });

  it('expires web sessions after 12 idle hours and after the 7-day absolute lifetime', async () => {
    await initializeOwner();
    const result = await service.login(OWNER.username, OWNER.password, 'web');
    expect(result.status).toBe('success');
    if (result.status !== 'success') {
      return;
    }

    now += 11 * 60 * 60 * 1000;
    expect(await service.validateSession(result.token, 'web')).not.toBeNull();

    now += 11 * 60 * 60 * 1000;
    expect(await service.validateSession(result.token, 'web')).not.toBeNull();

    now = result.expiresAt;
    expect(await service.validateSession(result.token, 'web')).toBeNull();
  });

  it('expires CLI sessions after 30 days even when they are used', async () => {
    await initializeOwner();
    const result = await service.login(OWNER.username, OWNER.password, 'cli');
    expect(result.status).toBe('success');
    if (result.status !== 'success') {
      return;
    }

    now += 29 * 24 * 60 * 60 * 1000;
    expect(await service.validateSession(result.token, 'cli')).not.toBeNull();
    now = result.expiresAt;
    expect(await service.validateSession(result.token, 'cli')).toBeNull();
  });

  it('locks after five consecutive failures with exponential delays capped at 15 minutes', async () => {
    await initializeOwner();

    for (let attempt = 0; attempt < 4; attempt++) {
      expect(await service.login(OWNER.username, 'wrong password', 'web')).toEqual({
        status: 'invalid_credentials',
      });
    }

    expect(await service.login(OWNER.username, 'wrong password', 'web')).toEqual({
      status: 'locked',
      retryAfterSeconds: 60,
    });
    expect(await service.login(OWNER.username, OWNER.password, 'web')).toEqual({
      status: 'locked',
      retryAfterSeconds: 60,
    });

    for (const delay of [120, 240, 480, 900, 900]) {
      now += delay * 1000;
      expect(await service.login(OWNER.username, 'wrong password', 'web')).toEqual({
        status: 'locked',
        retryAfterSeconds: delay,
      });
    }

    now += 900 * 1000;
    expect(await service.login(OWNER.username, OWNER.password, 'web')).toMatchObject({
      status: 'success',
    });
    expect(await service.login(OWNER.username, 'wrong password', 'web')).toEqual({
      status: 'invalid_credentials',
    });
  });

  it('caps simultaneous password derivations at four', async () => {
    let active = 0;
    let peak = 0;
    const limitedService = new LocalAuthService({
      now: () => now,
      derivePassword: async (password, salt) => {
        active++;
        peak = Math.max(peak, active);
        await new Promise<void>((resolve) => setImmediate(resolve));
        active--;
        return Buffer.from(`${salt}:${password}`).subarray(0, 32);
      },
    });
    await initializeOwner(limitedService);
    peak = 0;

    await Promise.all(
      Array.from({ length: 8 }, () => limitedService.login(OWNER.username, 'wrong', 'web')),
    );

    expect(peak).toBe(4);
  });

  it('revokes one session on logout and every session on password reset', async () => {
    await initializeOwner();
    const first = await service.login(OWNER.username, OWNER.password, 'web');
    const second = await service.login(OWNER.username, OWNER.password, 'cli');
    expect(first.status).toBe('success');
    expect(second.status).toBe('success');
    if (first.status !== 'success' || second.status !== 'success') {
      return;
    }

    await service.logout(first.token);
    expect(await service.validateSession(first.token, 'web')).toBeNull();
    expect(await service.validateSession(second.token, 'cli')).not.toBeNull();

    await service.resetPassword('a new and sufficiently long password');
    expect(await service.validateSession(second.token, 'cli')).toBeNull();
    expect(
      (await service.login(OWNER.username, 'a new and sufficiently long password', 'web')).status,
    ).toBe('success');
  });
});
