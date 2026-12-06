import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { freshEnv } from './helpers';

const words = (w: string) => Array.from({ length: 30 }, () => w).join(' ');
const VAULT = {
  'Welcome.md': '---\ntags: [welcome]\n---\nsee [[Notes/Ideas]] #hello',
  'Notes/Ideas.md': '---\naliases: [Brainstorm]\nparent: "[[Welcome]]"\n---\nknowledge graph [[Welcome]]',
  'Notes/Lonely.md': 'a solitary note with several words and no links',
  'Quantum.md': `---\nstatus: draft\npriority: 3\n---\n# Quantum\n${words('qubit entanglement superposition')}`,
  'Qubits.md': `---\nstatus: done\npriority: 10\n---\n# Qubits\n${words('qubit entanglement superposition')} gates`,
  'Broken.md': 'links to [[Nowhere]] and some more words here',
};

/** Real routers, real middleware, real key store and real session token: nothing about auth is mocked. */
async function boot() {
  const env = await freshEnv(VAULT);
  const { loadSettings, updateSettings } = await import('../src/services/settings');
  await loadSettings();
  const auth = await import('../src/services/auth');
  await auth.initAuth();
  const nova = await import('../src/services/nova');
  await nova.initNova();
  const keys = await import('../src/services/apikeys');
  const { agentRouter } = await import('../src/routes/agent');
  const { novaRouter } = await import('../src/routes/nova');
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/api/v1', agentRouter);
  app.use('/api/nova', novaRouter);
  const t = request(app);
  const session = await auth.issueToken();
  const mint = async (scopes: ('read' | 'write' | 'search')[], name = 'agent') => { const { raw, record } = await keys.createKey(name, scopes); return { key: raw, record }; };
  return { env, t, session, mint, keys, updateSettings };
}

/** Every mirrored endpoint with a query that succeeds on VAULT. */
const ENDPOINTS: [string, Record<string, string>][] = [
  ['entity', { path: 'Welcome.md' }],
  ['relations', { path: 'Welcome.md' }],
  ['relation-types', {}],
  ['related', { path: 'Welcome.md' }],
  ['table', { columns: 'title,priority', sort: 'priority', dir: 'desc', q: '[status]' }],
  ['local-graph', { path: 'Welcome.md' }],
  ['health', {}],
  ['suggestions', { path: 'Quantum.md' }],
  ['rediscover', {}],
];

afterEach(() => vi.restoreAllMocks());

describe('/api/v1/nova/* — API-key authentication', () => {
  it('rejects missing, malformed, session-token and unknown keys with 401 on every endpoint', async () => {
    const { t, session } = await boot();
    for (const [ep, q] of ENDPOINTS) {
      const url = `/api/v1/nova/${ep}`;
      expect((await t.get(url).query(q)).status, `${ep} no key`).toBe(401);
      expect((await t.get(url).query(q).set('X-API-Key', 'plk_not-a-real-key')).status, `${ep} bad key`).toBe(401);
      expect((await t.get(url).query(q).set('Authorization', 'Bearer plk_not-a-real-key')).status, `${ep} bad bearer`).toBe(401);
      expect((await t.get(url).query(q).set('Authorization', 'Basic abc')).status, `${ep} wrong scheme`).toBe(401);
      // a web-session JWT is not an API key
      expect((await t.get(url).query(q).set('Authorization', `Bearer ${session}`)).status, `${ep} session token`).toBe(401);
      expect((await t.get(url).query(q).set('X-API-Key', session)).status, `${ep} session token as key`).toBe(401);
    }
  });

  it('accepts a valid read key through X-API-Key and through Bearer', async () => {
    const { t, mint } = await boot();
    const { key } = await mint(['read']);
    for (const [ep, q] of ENDPOINTS) {
      expect((await t.get(`/api/v1/nova/${ep}`).query(q).set('X-API-Key', key)).status, `${ep} x-api-key`).toBe(200);
      expect((await t.get(`/api/v1/nova/${ep}`).query(q).set('Authorization', `Bearer ${key}`)).status, `${ep} bearer`).toBe(200);
    }
  });

  it('enforces the read scope: search-only and write-only keys get 403 with the missing scope', async () => {
    const { t, mint } = await boot();
    for (const scopes of [['search'], ['write'], ['search', 'write']] as ('read' | 'write' | 'search')[][]) {
      const { key } = await mint(scopes);
      for (const [ep, q] of ENDPOINTS) {
        const r = await t.get(`/api/v1/nova/${ep}`).query(q).set('X-API-Key', key);
        expect(r.status, `${ep} ${scopes}`).toBe(403);
        expect(r.body).toEqual({ error: 'Missing scope: read' });
      }
    }
  });

  it('a revoked key stops working immediately', async () => {
    const { t, mint, keys } = await boot();
    const { key, record } = await mint(['read']);
    expect((await t.get('/api/v1/nova/health').set('X-API-Key', key)).status).toBe(200);
    expect(await keys.revokeKey(record.id)).toBe(true);
    expect((await t.get('/api/v1/nova/health').set('X-API-Key', key)).status).toBe(401);
  });

  it('authenticates before validating: unauthenticated callers cannot learn whether a note exists', async () => {
    const { t, mint } = await boot();
    const known = await t.get('/api/v1/nova/entity').query({ path: 'Welcome.md' });
    const unknown = await t.get('/api/v1/nova/entity').query({ path: 'Nope.md' });
    expect(known.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(known.body).toEqual(unknown.body);
    const { key } = await mint(['search']); // wrong scope: still no 404/200 oracle
    expect((await t.get('/api/v1/nova/entity').query({ path: 'Nope.md' }).set('X-API-Key', key)).status).toBe(403);
  });

  it('rate-limits per key (429) without affecting other keys', async () => {
    const { t, mint, updateSettings } = await boot();
    await updateSettings((d) => { d.api.rateLimitPerMin = 3; });
    const a = (await mint(['read'], 'a')).key;
    const b = (await mint(['read'], 'b')).key;
    for (let i = 0; i < 3; i++) expect((await t.get('/api/v1/nova/relation-types').set('X-API-Key', a)).status).toBe(200);
    const limited = await t.get('/api/v1/nova/relation-types').set('X-API-Key', a);
    expect(limited.status).toBe(429);
    expect(limited.body).toEqual({ error: 'Rate limit exceeded' });
    expect((await t.get('/api/v1/nova/relation-types').set('X-API-Key', b)).status).toBe(200);
  });
});

describe('/api/v1/nova/* — contract parity with /api/nova/*', () => {
  it('returns the same status and body as the session routes', async () => {
    const { t, mint, session } = await boot();
    const { key } = await mint(['read']);
    for (const [ep, q] of ENDPOINTS) {
      const v1 = await t.get(`/api/v1/nova/${ep}`).query(q).set('X-API-Key', key);
      const web = await t.get(`/api/nova/${ep}`).query(q).set('Authorization', `Bearer ${session}`);
      expect(v1.status, ep).toBe(web.status);
      if (ep === 'rediscover') expect(v1.body.suggestions.map((s: { id: string }) => s.id)).toEqual(web.body.suggestions.map((s: { id: string }) => s.id));
      else if (ep === 'health') {
        // the report carries its own generation timestamp; everything else must match exactly
        expect(typeof v1.body.report.generatedAt).toBe('number');
        const { generatedAt: _a, ...r1 } = v1.body.report;
        const { generatedAt: _b, ...r2 } = web.body.report;
        expect({ ...v1.body, report: r1 }).toEqual({ ...web.body, report: r2 });
      } else expect(v1.body, ep).toEqual(web.body);
    }
    // error contract is identical too
    const e1 = await t.get('/api/v1/nova/entity').query({ path: 'Nope.md' }).set('X-API-Key', key);
    const e2 = await t.get('/api/nova/entity').query({ path: 'Nope.md' }).set('Authorization', `Bearer ${session}`);
    expect([e1.status, e1.body]).toEqual([e2.status, e2.body]);
  });

  it('the session routes still refuse API keys (the two auth systems stay separate)', async () => {
    const { t, mint } = await boot();
    const { key } = await mint(['read', 'write', 'search']);
    expect((await t.get('/api/nova/health').set('X-API-Key', key)).status).toBe(401);
    expect((await t.get('/api/nova/health').set('Authorization', `Bearer ${key}`)).status).toBe(401);
  });
});

describe('/api/v1/nova/* — responses and input handling', () => {
  async function authed() {
    const b = await boot();
    const { key } = await b.mint(['read']);
    const get = (ep: string, q: Record<string, string | number> = {}) => b.t.get(`/api/v1/nova/${ep}`).query(q).set('X-API-Key', key);
    return { ...b, get };
  }

  it('entity / relations / related / local-graph return the documented shapes', async () => {
    const { get } = await authed();
    const e = await get('entity', { path: 'Notes/Ideas.md' });
    expect(e.body).toMatchObject({ path: 'Notes/Ideas.md', title: 'Ideas', aliases: ['Brainstorm'], backlinks: ['Welcome.md'], outgoingLinks: expect.any(Array) });
    expect(e.body.relations.outgoing[0]).toMatchObject({ type: 'parent', to: 'Welcome.md' });
    const r = await get('relations', { path: 'Welcome.md' });
    expect(r.body.incoming[0]).toMatchObject({ type: 'child', from: 'Notes/Ideas.md', viaType: 'parent' });
    expect(r.body.path).toBe('Welcome.md');
    expect((await get('relation-types')).body.types.map((x: { name: string }) => x.name)).toContain('parent');
    const g = await get('local-graph', { path: 'Welcome.md' });
    expect(g.status).toBe(200);
    expect(JSON.stringify(g.body)).toContain('Notes/Ideas.md');
  });

  it('unknown, missing, empty and traversal paths are 404 on every path-based endpoint', async () => {
    const { get } = await authed();
    for (const ep of ['entity', 'relations', 'related', 'local-graph', 'suggestions']) {
      for (const q of [{ path: 'Nope.md' }, {}, { path: '' }, { path: '../outside.md' }, { path: '/etc/passwd' }, { path: 'Notes' }]) {
        const r = await get(ep, q);
        expect(r.status, `${ep} ${JSON.stringify(q)}`).toBe(404);
        expect(r.body).toEqual({ error: 'Not an indexed note' });
      }
    }
  });

  it('related and suggestions clamp their limit', async () => {
    const { get } = await authed();
    expect((await get('related', { path: 'Quantum.md', limit: 1 })).body.related.length).toBeLessThanOrEqual(1);
    for (const limit of [-5, 0, 'abc', 9999]) {
      const r = await get('related', { path: 'Quantum.md', limit });
      expect(r.status, `related ${limit}`).toBe(200);
      expect(r.body.related.length).toBeLessThanOrEqual(50);
    }
    expect((await get('suggestions', { path: 'Quantum.md', limit: 1 })).body.suggestions.length).toBe(1);
    for (const limit of [-5, 0, 'abc', 9999]) {
      const r = await get('suggestions', { path: 'Quantum.md', limit });
      expect(r.status, `suggestions ${limit}`).toBe(200);
      expect(r.body.suggestions.length).toBeLessThanOrEqual(50);
    }
  });

  it('suggestions: explained, scored, and dismissed ones are hidden unless includeHidden=1', async () => {
    const { get, env } = await authed();
    const first = await get('suggestions', { path: 'Quantum.md' });
    const s = first.body.suggestions.find((x: { path: string }) => x.path === 'Qubits.md');
    expect(s).toMatchObject({ kind: 'link', from: 'Quantum.md', path: 'Qubits.md', action: { type: 'add-link', from: 'Quantum.md', to: 'Qubits.md' } });
    expect(s.reasons.length).toBeGreaterThan(0);
    expect(s.relevance).toBeGreaterThanOrEqual(0);
    expect(s.relevance).toBeLessThanOrEqual(100);
    const { decide } = await import('../src/services/intelState');
    await decide(s.id, 'dismissed', 7);
    const after = await get('suggestions', { path: 'Quantum.md' });
    expect(after.body.suggestions.map((x: { id: string }) => x.id)).not.toContain(s.id);
    const all = await get('suggestions', { path: 'Quantum.md', includeHidden: '1' });
    expect(all.body.suggestions.map((x: { id: string }) => x.id)).toContain(s.id);
    expect(readFileSync(path.join(env.vault, 'Quantum.md'), 'utf8')).toBe(VAULT['Quantum.md']); // reading never writes
  });

  it('rediscover returns the orphan with its reason, honours limit and caps the context', async () => {
    const { get } = await authed();
    const r = await get('rediscover');
    expect(r.body.context).toEqual([]);
    const lonely = r.body.suggestions.find((x: { path: string }) => x.path === 'Notes/Lonely.md');
    expect(lonely).toBeDefined();
    expect(lonely.reasons.length).toBeGreaterThan(0);
    expect((await get('rediscover', { limit: 1 })).body.suggestions.length).toBe(1);
    const ctx = await get('rediscover', { context: 'a, b ,c,d,e,f' });
    expect(ctx.body.context).toEqual(['a', 'b', 'c', 'd']);
  });

  it('health reports orphans and broken links, with the legacy fields and the structured report', async () => {
    const { get } = await authed();
    const h = await get('health');
    expect(h.body.notes).toBe(Object.keys(VAULT).length);
    expect(h.body.orphans).toContain('Notes/Lonely.md');
    expect(JSON.stringify(h.body.brokenLinks)).toContain('Nowhere');
    expect(h.body.report).toBeDefined();
    expect(h.body.report.issues.map((i: { code: string }) => i.code)).toContain('broken-link');
  });

  it('table: filters, sorts, caps columns and clamps the limit', async () => {
    const { get } = await authed();
    const r = await get('table', { columns: 'title,priority', sort: 'priority', dir: 'desc', q: '[status]' });
    expect(r.body.columns).toEqual(['title', 'priority']);
    expect(r.body.rows.map((x: { path: string }) => x.path)).toEqual(['Qubits.md', 'Quantum.md']);
    expect(r.body.total).toBe(2);
    const asc = await get('table', { columns: 'priority', sort: 'priority', dir: 'asc', q: '[status]' });
    expect(asc.body.rows.map((x: { path: string }) => x.path)).toEqual(['Quantum.md', 'Qubits.md']);
    const many = await get('table', { columns: Array.from({ length: 40 }, (_, i) => `c${i}`).join(',') });
    expect(many.body.columns.length).toBeLessThanOrEqual(24);
    for (const limit of [-1, 0, 'abc']) expect((await get('table', { limit })).status).toBe(200);
    expect((await get('table', { limit: 1 })).body.rows.length).toBe(1);
  });

  it('the mirror is read-only: other methods are not routed and the vault is untouched', async () => {
    const { t, mint, env } = await boot();
    const { key } = await mint(['read', 'write', 'search']);
    for (const m of ['post', 'put', 'delete', 'patch'] as const) {
      for (const ep of ['entity', 'health', 'suggestions', 'rediscover']) {
        const r = await t[m](`/api/v1/nova/${ep}`).set('X-API-Key', key).send({ path: 'Welcome.md' });
        expect(r.status, `${m} ${ep}`).toBe(404);
      }
    }
    for (const [rel, content] of Object.entries(VAULT)) expect(readFileSync(path.join(env.vault, rel), 'utf8')).toBe(content);
  });
});

describe('/api/v1/nova/* — no sensitive information leaks', () => {
  it('no response or error contains the raw key, its hash, absolute server paths or the data directory', async () => {
    const { t, mint, env } = await boot();
    const { key, record } = await mint(['read'], 'leak-check');
    const { hashApiKey } = await import('../src/services/auth');
    const secrets = [key, hashApiKey(key), env.vault, env.data];
    const bodies: string[] = [];
    for (const [ep, q] of ENDPOINTS) bodies.push(JSON.stringify((await t.get(`/api/v1/nova/${ep}`).query(q).set('X-API-Key', key)).body));
    for (const ep of ['entity', 'relations', 'related', 'local-graph', 'suggestions']) bodies.push(JSON.stringify((await t.get(`/api/v1/nova/${ep}`).query({ path: '../../etc/passwd' }).set('X-API-Key', key)).body));
    for (const bad of [{ 'X-API-Key': 'plk_wrong' }, {}]) bodies.push(JSON.stringify((await t.get('/api/v1/nova/health').set(bad)).body));
    bodies.push(JSON.stringify((await t.get('/api/v1/nova/health').set('X-API-Key', (await mint(['search'])).key)).body));
    for (const b of bodies) for (const s of secrets) expect(b).not.toContain(s);
    expect(record).not.toHaveProperty('hash'); // creation response never carries the stored hash
    expect(JSON.stringify(await (await import('../src/services/apikeys')).listKeys())).not.toContain(hashApiKey(key));
  });

  it('the audit log names the key but never contains the secret', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { t, mint } = await boot();
    const { key } = await mint(['read'], 'audit-agent');
    await t.get('/api/v1/nova/relation-types').set('X-API-Key', key);
    await t.get('/api/v1/nova/relation-types').set('Authorization', `Bearer ${key}`);
    const lines = log.mock.calls.map((c) => c.join(' '));
    expect(lines.some((l) => l.includes('[api] audit-agent GET /relation-types'))).toBe(true);
    expect(lines.some((l) => l.includes(key))).toBe(false);
  });

  it('lastUsed is recorded for the key that was used, and only for it', async () => {
    const { t, mint, keys } = await boot();
    const used = await mint(['read'], 'used');
    const idle = await mint(['read'], 'idle');
    expect((await t.get('/api/v1/nova/health').set('X-API-Key', used.key)).status).toBe(200);
    await vi.waitFor(async () => {
      const list = await keys.listKeys();
      expect(list.find((k) => k.id === used.record.id)?.lastUsed).not.toBeNull();
    });
    expect((await keys.listKeys()).find((k) => k.id === idle.record.id)?.lastUsed).toBeNull();
  });
});
