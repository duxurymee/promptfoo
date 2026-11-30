import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '../../../src/database/index';
import { localAuthOwnerTable, localAuthSessionsTable } from '../../../src/database/tables';
import { runDbMigrations } from '../../../src/migrate';
import { createApp } from '../../../src/server/server';
import { localAuthService } from '../../../src/server/services/localAuthService';
import { setupTestServer } from '../../util/testServer';

const OWNER = { username: 'owner', password: 'correct horse battery staple' };

const api = setupTestServer(createApp, runDbMigrations);

describe('local authentication routes', () => {
  beforeEach(async () => {
    const db = await getDb();
    await db.delete(localAuthSessionsTable);
    await db.delete(localAuthOwnerTable);
    await localAuthService.initialize({
      authRequired: true,
      authDisabled: false,
      username: OWNER.username,
      password: OWNER.password,
    });
  });

  afterAll(async () => {
    await localAuthService.initialize({ authRequired: false, authDisabled: true });
  });

  it('reports whether local authentication is required and the current cookie session status', async () => {
    const response = await api.get('/api/auth/session').expect(200);

    expect(response.body).toEqual({
      authRequired: true,
      authenticated: false,
    });
  });

  it('sets an HttpOnly web session cookie after a valid owner login', async () => {
    const response = await api
      .post('/api/auth/login')
      .send({ username: OWNER.username, password: OWNER.password })
      .expect(200);

    expect(response.body).toMatchObject({ success: true, username: OWNER.username });
    expect(response.body.token).toBeUndefined();
    expect(response.headers['set-cookie']).toEqual(
      expect.arrayContaining([expect.stringContaining('HttpOnly')]),
    );
    await api.get('/api/auth/session').expect(200, {
      authRequired: true,
      authenticated: true,
      username: OWNER.username,
    });
    await api.get('/api/user/email').expect(200);
  });

  it('returns the same generic error for an unknown username and a wrong password', async () => {
    const unknown = await api
      .post('/api/auth/login')
      .send({ username: 'unknown', password: OWNER.password })
      .expect(401);
    const incorrect = await api
      .post('/api/auth/login')
      .send({ username: OWNER.username, password: 'not the password' })
      .expect(401);

    expect(unknown.body).toEqual({ error: 'Invalid username or password' });
    expect(incorrect.body).toEqual(unknown.body);
  });

  it('rejects unsafe cross-site login attempts', async () => {
    await api
      .post('/api/auth/login')
      .set('Origin', 'https://attacker.example')
      .set('Sec-Fetch-Site', 'cross-site')
      .send({ username: OWNER.username, password: OWNER.password })
      .expect(403);
  });

  it('rejects same-site login attempts from a sibling subdomain', async () => {
    await api
      .post('/api/auth/login')
      .set('Host', 'promptfoo.example.com')
      .set('Origin', 'https://attacker.example.com')
      .set('Sec-Fetch-Site', 'same-site')
      .send({ username: OWNER.username, password: OWNER.password })
      .expect(403);
  });

  it('reports a generic lockout response after five failed logins', async () => {
    for (let attempt = 0; attempt < 4; attempt++) {
      await api
        .post('/api/auth/login')
        .send({ username: OWNER.username, password: 'wrong password' })
        .expect(401);
    }

    const response = await api
      .post('/api/auth/login')
      .send({ username: OWNER.username, password: 'wrong password' })
      .expect(429);

    expect(response.headers['retry-after']).toBe('60');
    expect(response.body).toEqual({ error: 'Invalid username or password' });
  });

  it('validates and revokes CLI sessions without accepting CLI tokens for business APIs', async () => {
    const login = await api
      .post('/api/auth/cli/login')
      .send({ username: OWNER.username, password: OWNER.password })
      .expect(200);
    const token = login.body.token as string;

    await api
      .get('/api/auth/cli/session')
      .set('Authorization', `Bearer ${token}`)
      .expect(200, { valid: true, username: OWNER.username });
    await api.get('/api/version').set('Authorization', `Bearer ${token}`).expect(401);
    await api
      .post('/api/auth/cli/logout')
      .set('Authorization', `Bearer ${token}`)
      .expect(200, { success: true });
    await api
      .get('/api/auth/cli/session')
      .set('Authorization', `Bearer ${token}`)
      .expect(200, { valid: false });
  });

  it('revokes the web cookie on logout', async () => {
    await api
      .post('/api/auth/login')
      .send({ username: OWNER.username, password: OWNER.password })
      .expect(200);
    const response = await api.post('/api/auth/logout').expect(200, { success: true });

    expect(response.headers['set-cookie']).toEqual(
      expect.arrayContaining([expect.stringContaining('Max-Age=0')]),
    );
    await api.get('/api/version').expect(401);
  });

  it.each([
    '/api/openapi.json',
    '/api/remote-health',
    '/api/results',
    '/api/datasets',
    '/api/eval',
    '/api/media',
    '/api/blobs',
    '/api/providers',
    '/api/redteam',
    '/api/user/email',
    '/api/configs',
    '/api/model-audit',
    '/api/traces',
    '/api/version',
  ])('denies unauthenticated access to %s', async (route) => {
    await api.get(route).expect(401, { error: 'Authentication required' });
  });

  it('keeps the health probe and local login assets public but protects Cloud configuration login', async () => {
    await api.get('/health').expect(200);
    const loginPage = await api.get('/login');
    expect(loginPage.status).not.toBe(401);
    await api.post('/api/user/login').send({}).expect(401);

    const webLogin = await api
      .post('/api/auth/login')
      .send({ username: OWNER.username, password: OWNER.password })
      .expect(200);
    const cookie = webLogin.headers['set-cookie'][0].split(';', 1)[0];
    await api.post('/api/user/login').set('Cookie', cookie).send({}).expect(400);
  });
});
