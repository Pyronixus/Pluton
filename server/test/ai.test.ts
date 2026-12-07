import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { freshEnv } from './helpers';

const body = (w: string) => Array.from({ length: 30 }, () => w).join(' ');
const VAULT = {
  'A.md': `# A\n${body('qubit entanglement')} SECRET-TEXT`,
  'B.md': `# B\n${body('qubit entanglement')}`,
};

async function setup() {
  await freshEnv(VAULT);
  vi.doMock('../src/middleware/auth.js', () => ({ requireAuth: (_q: any, _s: any, next: any) => next() }));
  const { loadSettings } = await import('../src/services/settings');
  await loadSettings();
  const n = await import('../src/services/nova');
  await n.initNova();
  const ai = await import('../src/services/ai');
  const { aiRouter } = await import('../src/routes/aiIntel');
  const a = express();
  a.use(express.json());
  a.use('/ai', aiRouter);
  const calls: { url: string; init: any }[] = [];
  const reply = { current: (url: string, _b: any): any => (url.endsWith('/api/chat') ? { message: { content: 'Because both discuss qubits.' } } : url.endsWith('/api/embed') ? { embeddings: [[1, 0], [1, 0.1]] } : url.endsWith('/chat/completions') ? { choices: [{ message: { content: 'Remote says hi' } }] } : {}) };
  ai.setFetchForTests((async (url: any, init: any) => {
    calls.push({ url: String(url), init });
    const r = reply.current(String(url), JSON.parse(init.body));
    if (r instanceof Error) throw r;
    return { ok: true, status: 200, json: async () => r } as any;
  }) as any);
  return { req: request(a), calls, reply, ai };
}
const EXPLAIN = { from: 'A.md', to: 'B.md' };

describe('AI providers', () => {
  it('everything is off by default: no call is ever made', async () => {
    const { req, calls } = await setup();
    const c = (await req.get('/ai/config')).body;
    expect(c.enabled).toBe(false);
    expect(c.providers.ollama.enabled).toBe(false);
    expect(c.providers.openai.enabled).toBe(false);
    expect(Object.values(c.features).every((f: any) => f.provider === null)).toBe(true);
    const r = await req.post('/ai/explain').send(EXPLAIN);
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('disabled');
    expect(calls).toHaveLength(0);
  });

  it('gates are checked in order: feature, provider, configuration', async () => {
    const { req, calls } = await setup();
    await req.put('/ai/config').send({ enabled: true });
    expect((await req.post('/ai/explain').send(EXPLAIN)).body.code).toBe('feature-not-allowed');
    await req.put('/ai/config').send({ features: { 'suggest.explain': { provider: 'ollama' } } });
    expect((await req.post('/ai/explain').send(EXPLAIN)).body.code).toBe('provider-disabled');
    await req.put('/ai/config').send({ providers: { ollama: { enabled: true } } });
    expect((await req.post('/ai/explain').send(EXPLAIN)).body.code).toBe('not-configured'); // no model
    expect(calls).toHaveLength(0);
  });

  it('local Ollama works without consent, stays on loopback and is journaled without content', async () => {
    const { req, calls } = await setup();
    await req.put('/ai/config').send({ enabled: true, providers: { ollama: { enabled: true, model: 'llama3' } }, features: { 'suggest.explain': { provider: 'ollama' } } });
    const r = await req.post('/ai/explain').send({ ...EXPLAIN, lang: 'fr' });
    expect(r.status).toBe(200);
    expect(r.body.text).toContain('qubits');
    expect(calls[0].url).toBe('http://localhost:11434/api/chat');
    const sent = JSON.parse(calls[0].init.body);
    expect(sent.messages[0].content).toContain('French');
    expect(sent.messages[1].content).toContain('SECRET-TEXT');
    const j = (await req.get('/ai/journal')).body.entries;
    expect(j).toHaveLength(1);
    expect(j[0]).toMatchObject({ feature: 'suggest.explain', provider: 'ollama', remote: false, ok: true, paths: ['A.md', 'B.md'] });
    expect(JSON.stringify(j)).not.toContain('SECRET-TEXT');
  });

  it('remote provider: refused without consent (nothing sent), allowed after, key never exposed', async () => {
    const { req, calls } = await setup();
    await req.put('/ai/config').send({ enabled: true, providers: { openai: { enabled: true, model: 'gpt-x', apiKey: 'sk-secret' } }, features: { 'suggest.explain': { provider: 'openai' } } });
    const cfg = (await req.get('/ai/config')).body;
    expect(cfg.providers.openai).toMatchObject({ hasKey: true, dataLeaves: true, consent: false });
    expect(JSON.stringify(cfg)).not.toContain('sk-secret');
    const denied = await req.post('/ai/explain').send(EXPLAIN);
    expect(denied.status).toBe(403);
    expect(denied.body.code).toBe('consent-required');
    expect(calls).toHaveLength(0);
    await req.post('/ai/consent').send({ provider: 'openai', granted: true });
    const ok = await req.post('/ai/explain').send(EXPLAIN);
    expect(ok.status).toBe(200);
    expect(calls[0].url).toBe('https://api.openai.com/v1/chat/completions');
    expect(calls[0].init.headers.authorization).toBe('Bearer sk-secret');
    expect((await req.get('/ai/journal')).body.entries[0]).toMatchObject({ remote: true, provider: 'openai', ok: true });
  });

  it('changing the base URL revokes consent; a LAN Ollama counts as remote', async () => {
    const { req, calls } = await setup();
    await req.put('/ai/config').send({ enabled: true, providers: { openai: { enabled: true, model: 'm', baseUrl: 'https://llm.example.com/v1' } }, features: { 'suggest.explain': { provider: 'openai' } } });
    await req.post('/ai/consent').send({ provider: 'openai', granted: true });
    expect((await req.get('/ai/config')).body.providers.openai.consent).toBe(true);
    await req.put('/ai/config').send({ providers: { openai: { baseUrl: 'https://other.example.com/v1' } } });
    expect((await req.get('/ai/config')).body.providers.openai.consent).toBe(false);
    expect((await req.post('/ai/explain').send(EXPLAIN)).body.code).toBe('consent-required');
    await req.put('/ai/config').send({ providers: { ollama: { enabled: true, model: 'm', baseUrl: 'http://192.168.1.20:11434' } }, features: { 'suggest.explain': { provider: 'ollama' } } });
    expect((await req.get('/ai/config')).body.providers.ollama.dataLeaves).toBe(true);
    expect((await req.post('/ai/explain').send(EXPLAIN)).body.code).toBe('consent-required');
    expect(calls).toHaveLength(0);
  });

  it('turning the master switch off or a provider off stops everything', async () => {
    const { req, calls } = await setup();
    await req.put('/ai/config').send({ enabled: true, providers: { ollama: { enabled: true, model: 'm' } }, features: { 'suggest.explain': { provider: 'ollama' } } });
    expect((await req.post('/ai/explain').send(EXPLAIN)).status).toBe(200);
    await req.put('/ai/config').send({ enabled: false });
    expect((await req.post('/ai/explain').send(EXPLAIN)).body.code).toBe('disabled');
    await req.put('/ai/config').send({ enabled: true, providers: { ollama: { enabled: false } } });
    expect((await req.get('/ai/config')).body.features['suggest.explain'].provider).toBeNull();
    expect(calls).toHaveLength(1);
  });

  it('provider errors are mapped and journaled, never crash', async () => {
    const { req, reply } = await setup();
    await req.put('/ai/config').send({ enabled: true, providers: { ollama: { enabled: true, model: 'm' } }, features: { 'suggest.explain': { provider: 'ollama' } } });
    reply.current = () => new Error('ECONNREFUSED');
    const r = await req.post('/ai/explain').send(EXPLAIN);
    expect(r.status).toBe(502);
    expect(r.body.code).toBe('unavailable');
    reply.current = () => ({ nope: 1 });
    expect((await req.post('/ai/explain').send(EXPLAIN)).body.code).toBe('bad-response');
    const j = (await req.get('/ai/journal')).body.entries;
    expect(j.map((e: any) => [e.ok, e.error])).toEqual([[false, 'bad-response'], [false, 'unavailable']]);
    await req.delete('/ai/journal');
    expect((await req.get('/ai/journal')).body.entries).toEqual([]);
  });

  it('embeddings re-rank adds a semantic reason and caches vectors (second call sends nothing)', async () => {
    const { req, calls } = await setup();
    await req.put('/ai/config').send({ enabled: true, providers: { ollama: { enabled: true, model: 'm', embedModel: 'e' } }, features: { 'suggest.embeddings': { provider: 'ollama' } } });
    const r = await req.post('/ai/rerank').send({ path: 'A.md' });
    expect(r.status).toBe(200);
    expect(r.body.suggestions[0].reasons.some((x: any) => x.code === 'semantic')).toBe(true);
    expect(calls.filter((c) => c.url.endsWith('/api/embed'))).toHaveLength(1);
    await req.post('/ai/rerank').send({ path: 'A.md' });
    expect(calls.filter((c) => c.url.endsWith('/api/embed'))).toHaveLength(1);
  });

  it('review-duplicate parses the verdict; test endpoint sends no note content', async () => {
    const { req, calls, reply } = await setup();
    await req.put('/ai/config').send({ enabled: true, providers: { ollama: { enabled: true, model: 'm' } }, features: { 'health.review': { provider: 'ollama' } } });
    reply.current = () => ({ message: { content: 'VERDICT: duplicate\nREASON: same text' } });
    expect((await req.post('/ai/review-duplicate').send(EXPLAIN)).body).toEqual({ verdict: 'duplicate', reason: 'same text' });
    const t = await req.post('/ai/test').send({ provider: 'ollama' });
    expect(t.body.ok).toBe(true);
    expect(calls[calls.length - 1].init.body).not.toContain('SECRET');
  });

  it('rejects unsafe URLs', async () => {
    const { req } = await setup();
    expect((await req.put('/ai/config').send({ providers: { openai: { baseUrl: 'file:///etc/passwd' } } })).status).toBe(409);
    expect((await req.put('/ai/config').send({ providers: { openai: { baseUrl: 'https://user:pw@x.com' } } })).status).toBe(409);
  });

  it('exports every journal entry as complete JSON and JSONL without note content or secrets', async () => {
    const { req, calls } = await setup();
    await req.put('/ai/config').send({
      enabled: true,
      providers: { ollama: { enabled: true, model: 'llama-c9', baseUrl: 'http://localhost:11434' } },
      features: { 'suggest.explain': { provider: 'ollama' } },
    });
    await req.post('/ai/explain').send(EXPLAIN);

    const json = await req.get('/ai/journal/export?format=json');
    expect(json.status).toBe(200);
    expect(json.headers['content-disposition']).toContain('pluton-ai-journal.json');
    expect(json.headers['cache-control']).toContain('no-store');
    expect(json.body.format).toBe('pluton-ai-journal');
    expect(json.body.entries).toHaveLength(1);
    expect(json.body.entries[0]).toMatchObject({
      feature: 'suggest.explain',
      provider: 'ollama',
      model: 'llama-c9',
      remote: false,
      ok: true,
      paths: ['A.md', 'B.md'],
    });
    expect(JSON.stringify(json.body)).not.toContain('SECRET-TEXT');
    expect(JSON.stringify(json.body)).not.toContain('sk-secret');

    const jsonl = await req.get('/ai/journal/export?format=jsonl');
    expect(jsonl.status).toBe(200);
    expect(jsonl.headers['content-type']).toContain('application/x-ndjson');
    expect(jsonl.headers['content-disposition']).toContain('pluton-ai-journal.jsonl');
    const lines = jsonl.text.trim().split('\n').map((line) => JSON.parse(line));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ feature: 'suggest.explain', model: 'llama-c9', ms: expect.any(Number) });
    expect(jsonl.text).not.toContain('SECRET-TEXT');
    expect(calls).toHaveLength(1);
  });
});
