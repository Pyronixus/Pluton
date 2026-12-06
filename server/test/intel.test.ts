import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { freshEnv } from './helpers';

const body = (w: string) => Array.from({ length: 30 }, () => w).join(' ');
const VAULT = {
  'Quantum.md': `# Quantum\n${body('qubit entanglement superposition')}`,
  'Qubits.md': `# Qubits\n${body('qubit entanglement superposition')} gates`,
  'Lonely.md': `# Lonely\n${body('solitary hermit')}`,
  'Broken.md': 'links to [[Nowhere]]',
};

async function app() {
  const env = await freshEnv(VAULT);
  vi.doMock('../src/middleware/auth.js', () => ({ requireAuth: (_q: any, _s: any, next: any) => next() }));
  const { loadSettings } = await import('../src/services/settings');
  await loadSettings();
  const n = await import('../src/services/nova');
  await n.initNova();
  const { novaRouter } = await import('../src/routes/nova');
  const { intelRouter } = await import('../src/routes/intel');
  const a = express();
  a.use(express.json());
  a.use('/api/nova', novaRouter);
  a.use('/api/intel', intelRouter);
  return { env, req: request(a) };
}

describe('intel API', () => {
  it('health keeps legacy fields and adds the scored report', async () => {
    const { req } = await app();
    const r = (await req.get('/api/nova/health')).body;
    expect(r.notes).toBe(4);
    expect(r.brokenLinks).toEqual([{ path: 'Broken.md', target: 'Nowhere' }]);
    expect(r.report.score).toBeGreaterThan(0);
    expect(r.report.issues.some((i: any) => i.code === 'broken-link')).toBe(true);
  });

  it('ignoring a health issue persists in the vault and removes it from the report', async () => {
    const { req, env } = await app();
    const id = (await req.get('/api/nova/health')).body.report.issues.find((i: any) => i.code === 'broken-link').id;
    expect((await req.post('/api/intel/health/ignore').send({ id })).status).toBe(200);
    const r = (await req.get('/api/nova/health')).body.report;
    expect(r.issues.some((i: any) => i.id === id)).toBe(false);
    expect(r.ignored).toBe(1);
    expect(JSON.parse(readFileSync(path.join(env.vault, '.pluton/intel-state.json'), 'utf8')).healthIgnored[id]).toBeTypeOf('number');
  });

  it('suggestions are explained and hidden after dismiss / snooze / accept', async () => {
    const { req } = await app();
    const s = (await req.get('/api/nova/suggestions').query({ path: 'Quantum.md' })).body.suggestions;
    expect(s[0].path).toBe('Qubits.md');
    expect(s[0].reasons.length).toBeGreaterThan(0);
    expect((await req.post('/api/intel/decisions').send({ id: s[0].id, status: 'snoozed', days: 3 })).status).toBe(200);
    expect((await req.get('/api/nova/suggestions').query({ path: 'Quantum.md' })).body.suggestions).toEqual([]);
    expect((await req.get('/api/nova/suggestions').query({ path: 'Quantum.md', includeHidden: 1 })).body.suggestions.length).toBe(1);
    await req.post('/api/intel/decisions').send({ id: s[0].id, status: 'reset' });
    expect((await req.get('/api/nova/suggestions').query({ path: 'Quantum.md' })).body.suggestions.length).toBe(1);
    expect((await req.post('/api/intel/decisions').send({ id: 'x', status: 'bogus' })).status).toBe(400);
    expect((await req.get('/api/nova/suggestions').query({ path: 'Nope.md' })).status).toBe(404);
  });

  it('rediscover returns orphans with reasons', async () => {
    const { req } = await app();
    const s = (await req.get('/api/nova/rediscover')).body.suggestions;
    expect(s.map((x: any) => x.path)).toContain('Lonely.md');
  });

  it('apply: preview first, write only on confirm with the matching hash, never otherwise', async () => {
    const { req, env } = await app();
    const file = path.join(env.vault, 'Quantum.md');
    const before = readFileSync(file, 'utf8');
    const p = (await req.post('/api/intel/apply').send({ type: 'add-link', from: 'Quantum.md', to: 'Qubits.md' })).body;
    expect(p.changed).toBe(true);
    expect(p.preview.added).toContain('- [[Qubits]]');
    expect(readFileSync(file, 'utf8')).toBe(before); // dry run did not write
    expect((await req.post('/api/intel/apply').send({ type: 'add-link', from: 'Quantum.md', to: 'Qubits.md', confirm: true, hash: 'bad' })).status).toBe(409);
    expect(readFileSync(file, 'utf8')).toBe(before);
    const ok = await req.post('/api/intel/apply').send({ type: 'add-link', from: 'Quantum.md', to: 'Qubits.md', confirm: true, hash: p.hash, suggestionId: 'link:Quantum.md>Qubits.md' });
    expect(ok.status).toBe(200);
    expect(readFileSync(file, 'utf8')).toContain('## Related\n- [[Qubits]]');
    const n = await import('../src/services/nova');
    expect(n.nova.outgoing('Quantum.md')).toContain('Qubits.md');
    expect((await req.get('/api/nova/suggestions').query({ path: 'Quantum.md' })).body.suggestions).toEqual([]);
  });

  it('rejects invalid apply requests', async () => {
    const { req } = await app();
    expect((await req.post('/api/intel/apply').send({ type: 'delete', from: 'Quantum.md', to: 'Qubits.md' })).status).toBe(400);
    expect((await req.post('/api/intel/apply').send({ type: 'add-link', from: '../x.md', to: 'Qubits.md' })).status).toBe(404);
  });
});
