import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { freshEnv } from './helpers';

async function boot(env?: Awaited<ReturnType<typeof freshEnv>>) {
  const { loadSettings } = await import('../src/services/settings');
  await loadSettings();
  const auth = await import('../src/services/auth');
  await auth.initAuth();
  const { authRouter } = await import('../src/routes/auth');
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/auth', authRouter);
  return { app, auth, env };
}
const tokenOf = (data: string) => readFileSync(path.join(data, 'setup-token'), 'utf8').trim();

describe('first-run setup (no default password)', () => {
  it('fresh install: setup required, 123456 is rejected, token file is private', async () => {
    const env = await freshEnv();
    const { app } = await boot();
    expect((await request(app).get('/auth/status')).body).toEqual({ setupRequired: true });
    expect((await request(app).post('/auth/login').send({ password: '123456' })).status).toBe(401);
    expect((await request(app).post('/auth/login').send({ password: '' })).status).toBe(401);
    const f = path.join(env.data, 'setup-token');
    expect(existsSync(f)).toBe(true);
    // POSIX mode 0600 is a meaningful assertion on Linux/macOS. Windows NTFS
    // ACLs do not map this Node mode check to 0o077 in the same way.
    if (process.platform !== 'win32') {
      expect(statSync(f).mode & 0o077).toBe(0);
    }
    expect(tokenOf(env.data).length).toBeGreaterThanOrEqual(24);
  });

  it('/auth/status reveals nothing but setupRequired (any state)', async () => {
    await freshEnv();
    const { app, auth } = await boot();
    expect(Object.keys((await request(app).get('/auth/status')).body)).toEqual(['setupRequired']);
    await auth.setUserPassword('a-good-password');
    expect((await request(app).get('/auth/status')).body).toEqual({ setupRequired: false });
  });

  it('setup: wrong token → 403, weak password → 400, correct → cookie, then locked', async () => {
    const env = await freshEnv();
    const { app } = await boot();
    expect((await request(app).post('/auth/setup').send({ token: 'nope', password: 'longenough1' })).status).toBe(403);
    expect((await request(app).post('/auth/setup').send({ password: 'longenough1' })).status).toBe(400);
    const token = tokenOf(env.data);
    expect((await request(app).post('/auth/setup').send({ token, password: 'short' })).status).toBe(400);
    expect(existsSync(path.join(env.data, 'setup-token'))).toBe(true); // failed attempts don't consume it
    const ok = await request(app).post('/auth/setup').send({ token, password: 'correct horse' });
    expect(ok.status).toBe(200);
    expect(ok.headers['set-cookie'][0]).toMatch(/pluton_token=/);
    expect(existsSync(path.join(env.data, 'setup-token'))).toBe(false);
    expect((await request(app).get('/auth/status')).body).toEqual({ setupRequired: false });
    // token can't be replayed, and the old "no password" window is closed
    expect((await request(app).post('/auth/setup').send({ token, password: 'another pass' })).status).toBe(409);
    expect((await request(app).post('/auth/login').send({ password: 'correct horse' })).status).toBe(200);
    expect((await request(app).post('/auth/login').send({ password: '123456' })).status).toBe(401);
  });

  it('setup attempts are rate limited', async () => {
    await freshEnv();
    const { app } = await boot();
    let last = 0;
    for (let i = 0; i < 12; i++) last = (await request(app).post('/auth/setup').send({ token: 'x' + i, password: 'longenough1' })).status;
    expect(last).toBe(429);
  });

  it('the setup token is stable across restarts until used', async () => {
    const env = await freshEnv();
    await boot();
    const t1 = tokenOf(env.data);
    const { vi } = await import('vitest');
    vi.resetModules();
    await boot();
    expect(tokenOf(env.data)).toBe(t1);
  });
});

describe('migration of existing installs', () => {
  it('install still on the old default: setup required and old sessions are invalidated', async () => {
    const env = await freshEnv();
    // Legacy state: settings.json exists, no password hash, a live session signed with its secret.
    const first = await boot();
    const { default: jwt } = await import('jsonwebtoken');
    const { getSettings } = await import('../src/services/settings');
    const oldSecret = (await getSettings()).auth.jwtSecret;
    const oldSession = jwt.sign({ sub: 'owner' }, oldSecret, { algorithm: 'HS256' });
    // pretend the token file never existed (pre-upgrade install)
    (await import('node:fs')).rmSync(path.join(env.data, 'setup-token'));
    expect(await first.auth.verifyToken(oldSession)).toBe(true);
    await first.auth.initAuth();
    expect((await getSettings()).auth.jwtSecret).not.toBe(oldSecret);
    expect(await first.auth.verifyToken(oldSession)).toBe(false);
    expect(await first.auth.isSetupRequired()).toBe(true);
  });

  it('install with a chosen password is untouched: no token, secret kept, login works', async () => {
    const env = await freshEnv();
    const a = await boot();
    await a.auth.setUserPassword('my existing pass');
    const { getSettings } = await import('../src/services/settings');
    const secret = (await getSettings()).auth.jwtSecret;
    const { vi } = await import('vitest');
    vi.resetModules();
    const b = await boot();
    expect(existsSync(path.join(env.data, 'setup-token'))).toBe(false);
    expect((await (await import('../src/services/settings')).getSettings()).auth.jwtSecret).toBe(secret);
    expect((await request(b.app).post('/auth/login').send({ password: 'my existing pass' })).status).toBe(200);
  });

  it('legacy settings with passwordHash (pre-split format) keep working', async () => {
    const env = await freshEnv();
    const a = await boot();
    const hash = await a.auth.hashPassword('legacy password');
    const f = path.join(env.data, 'settings.json');
    const raw = JSON.parse(readFileSync(f, 'utf8'));
    raw.auth.passwordHash = hash;
    raw.auth.userPasswordHash = '';
    writeFileSync(f, JSON.stringify(raw));
    const { vi } = await import('vitest');
    vi.resetModules();
    const b = await boot();
    expect(await b.auth.isSetupRequired()).toBe(false);
    expect((await request(b.app).post('/auth/login').send({ password: 'legacy password' })).status).toBe(200);
  });

  it('PLUTON_PASSWORD: no setup step, env password works, 123456 does not', async () => {
    const env = await freshEnv({}, { PLUTON_PASSWORD: 'from-the-env-file' });
    const { app } = await boot();
    expect((await request(app).get('/auth/status')).body).toEqual({ setupRequired: false });
    expect(existsSync(path.join(env.data, 'setup-token'))).toBe(false);
    expect((await request(app).post('/auth/login').send({ password: 'from-the-env-file' })).status).toBe(200);
    expect((await request(app).post('/auth/login').send({ password: '123456' })).status).toBe(401);
  });

  it('recovery: removing userPasswordHash from settings.json re-opens setup with a fresh token', async () => {
    const env = await freshEnv();
    const a = await boot();
    await a.auth.setUserPassword('forgotten pass');
    const f = path.join(env.data, 'settings.json');
    const raw = JSON.parse(readFileSync(f, 'utf8'));
    raw.auth.userPasswordHash = '';
    writeFileSync(f, JSON.stringify(raw));
    const { vi } = await import('vitest');
    vi.resetModules();
    const b = await boot();
    expect((await request(b.app).get('/auth/status')).body).toEqual({ setupRequired: true });
    expect((await request(b.app).post('/auth/login').send({ password: 'forgotten pass' })).status).toBe(401);
    const res = await request(b.app).post('/auth/setup').send({ token: tokenOf(env.data), password: 'brand new pass' });
    expect(res.status).toBe(200);
  });
});

describe('password change', () => {
  it('requires a session, the current password and ≥ 8 characters', async () => {
    const env = await freshEnv();
    const { app } = await boot();
    const sess = request.agent(app);
    await sess.post('/auth/setup').send({ token: tokenOf(env.data), password: 'first password' }).expect(200);
    expect((await request(app).post('/auth/change-password').send({ currentPassword: 'first password', newPassword: 'whatever123' })).status).toBe(401);
    expect((await sess.post('/auth/change-password').send({ currentPassword: 'wrong', newPassword: 'whatever123' })).status).toBe(401);
    expect((await sess.post('/auth/change-password').send({ currentPassword: 'first password', newPassword: '1234567' })).status).toBe(400);
    expect((await sess.post('/auth/change-password').send({ currentPassword: 'first password', newPassword: 'second password' })).status).toBe(200);
    expect((await request(app).post('/auth/login').send({ password: 'second password' })).status).toBe(200);
    expect((await request(app).post('/auth/login').send({ password: 'first password' })).status).toBe(401);
  });

  it('/auth/me no longer exposes password state', async () => {
    const env = await freshEnv();
    const { app } = await boot();
    const sess = request.agent(app);
    await sess.post('/auth/setup').send({ token: tokenOf(env.data), password: 'first password' });
    expect((await sess.get('/auth/me')).body).toEqual({ authenticated: true });
  });
});
