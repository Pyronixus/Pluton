import { describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync, rmSync, utimesSync } from 'node:fs';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { freshEnv } from './helpers';

const VAULT = {
  'Welcome.md': '---\ntags: [welcome]\n---\nsee [[Notes/Ideas]] #hello',
  'Notes/Ideas.md': '---\naliases: [Brainstorm]\nparent: "[[Welcome]]"\n---\nknowledge graph [[Welcome]]',
  'Notes/Lonely.md': 'nothing',
};

async function load() {
  const { loadSettings } = await import('../src/services/settings');
  await loadSettings();
  return import('../src/services/nova');
}

describe('NOVA server adapter', () => {
  it('builds from the vault on first boot and writes a snapshot cache', async () => {
    const env = await freshEnv(VAULT);
    const n = await load();
    const r = await n.initNova();
    expect(r).toMatchObject({ restored: false, reindexed: 3 });
    expect(n.nova.size).toBe(3);
    expect(n.nova.backlinks('Welcome.md')).toEqual(['Notes/Ideas.md']);
    expect(n.nova.resolve('Brainstorm')).toBe('Notes/Ideas.md');
    expect(existsSync(path.join(env.data, 'nova-snapshot.json'))).toBe(true);
  });

  it('restores from cache and reconciles changes made while the server was down', async () => {
    const env = await freshEnv(VAULT);
    let n = await load();
    await n.initNova();

    // simulate downtime: edit one file, add one, delete one
    env.write('Notes/Ideas.md', 'rewritten, now about zettelkasten');
    const future = new Date(Date.now() + 5000);
    utimesSync(path.join(env.vault, 'Notes/Ideas.md'), future, future);
    env.write('Added.md', 'new note');
    rmSync(path.join(env.vault, 'Notes/Lonely.md'));

    vi.resetModules();
    n = await load();
    const r = await n.initNova();
    expect(r.restored).toBe(true);
    expect(r.reindexed).toBe(2); // edited + added
    expect(r.removed).toBe(1);
    expect(n.nova.paths()).toEqual(['Added.md', 'Notes/Ideas.md', 'Welcome.md']);
    expect(n.nova.search('zettelkasten').map((h) => h.path)).toEqual(['Notes/Ideas.md']);
    expect(n.nova.search('knowledge')).toEqual([]);
  });

  it('ignores a corrupt or foreign cache and rebuilds from the files', async () => {
    const env = await freshEnv(VAULT);
    const n0 = await load();
    await n0.initNova();
    const snap = path.join(env.data, 'nova-snapshot.json');
    const w = JSON.parse(readFileSync(snap, 'utf8'));
    w.vault = '/somewhere/else';
    (await import('node:fs')).writeFileSync(snap, JSON.stringify(w));
    vi.resetModules();
    const n = await load();
    expect((await n.initNova()).restored).toBe(false);
    expect(n.nova.size).toBe(3);

    (await import('node:fs')).writeFileSync(snap, '{not json');
    vi.resetModules();
    const n2 = await load();
    expect((await n2.initNova()).restored).toBe(false);
    expect(n2.nova.size).toBe(3);
  });

  it('indexNote / unindexNote / reindexMoved are incremental', async () => {
    const env = await freshEnv(VAULT);
    const n = await load();
    await n.initNova();
    env.write('Extra.md', '[[Welcome]] #extra');
    await n.indexNote('Extra.md');
    expect(n.nova.backlinks('Welcome.md')).toContain('Extra.md');
    n.unindexNote('Extra.md');
    expect(n.nova.has('Extra.md')).toBe(false);
    // folder rename done on disk, then reindexMoved
    (await import('node:fs')).renameSync(path.join(env.vault, 'Notes'), path.join(env.vault, 'Renamed'));
    await n.reindexMoved('Notes', 'Renamed');
    expect(n.nova.paths()).toEqual(['Renamed/Ideas.md', 'Renamed/Lonely.md', 'Welcome.md']);
    expect(n.nova.backlinks('Welcome.md')).toEqual(['Renamed/Ideas.md']);
  });

  it('reads custom relation types from .pluton/nova.json and reports invalid config', async () => {
    const env = await freshEnv({ ...VAULT, '.pluton/nova.json': JSON.stringify({ version: 1, relationTypes: [{ name: 'mentors', inverse: 'mentored-by' }, { name: 'BAD' }] }) });
    const n = await load();
    await n.initNova();
    expect(n.nova.relationTypes.inverseOf('mentors')).toBe('mentored-by');
    expect(n.novaDiagnostics().some((d) => d.code === 'config-invalid')).toBe(true);
    env.write('.pluton/nova.json', '{oops');
    await n.loadNovaConfig();
    expect(n.novaDiagnostics()[0].message).toMatch(/Invalid JSON/);
    expect(n.nova.relationTypes.inverseOf('mentors')).toBe('mentors'); // falls back to built-ins only
  });

  it('applies search settings (indexFrontmatter) from settings', async () => {
    await freshEnv({ 'a.md': '---\nstatus: sparkling\n---\nx' });
    const n = await load();
    await n.initNova();
    expect(n.nova.search('sparkling')).toHaveLength(1); // default indexFrontmatter = true
  });
});

describe('NOVA HTTP routes', () => {
  async function app() {
    await freshEnv(VAULT);
    vi.doMock('../src/middleware/auth.js', () => ({ requireAuth: (_q: any, _s: any, next: any) => next() }));
    const n = await load();
    await n.initNova();
    const { novaRouter } = await import('../src/routes/nova');
    const a = express();
    a.use('/api/nova', novaRouter);
    return request(a);
  }

  it('GET /entity returns links, backlinks and typed relations', async () => {
    const r = await (await app()).get('/api/nova/entity').query({ path: 'Welcome.md' });
    expect(r.status).toBe(200);
    expect(r.body.backlinks).toEqual(['Notes/Ideas.md']);
    expect(r.body.relations.incoming[0]).toMatchObject({ type: 'child', from: 'Notes/Ideas.md', viaType: 'parent' });
  });
  it('404 for unknown notes', async () => {
    const t = await app();
    expect((await t.get('/api/nova/entity').query({ path: 'Nope.md' })).status).toBe(404);
    expect((await t.get('/api/nova/related').query({ path: 'Nope.md' })).status).toBe(404);
  });
  it('GET /health lists orphans and diagnostics', async () => {
    const r = await (await app()).get('/api/nova/health');
    expect(r.body.notes).toBe(3);
    expect(r.body.orphans).toEqual(['Notes/Lonely.md']);
  });
  it('GET /relation-types exposes built-ins', async () => {
    const r = await (await app()).get('/api/nova/relation-types');
    expect(r.body.types.map((t: any) => t.name)).toContain('parent');
  });
  it('GET /related clamps limit and returns suggestions array', async () => {
    const r = await (await app()).get('/api/nova/related').query({ path: 'Welcome.md', limit: 9999 });
    expect(r.status).toBe(200);
    expect(Array.isArray(r.body.related)).toBe(true);
  });
});

describe('NOVA search v2 and table over HTTP', () => {
  async function app2() {
    await freshEnv({
      'A.md': '---\nstatus: draft\npriority: 3\n---\nthe quick brown fox',
      'B.md': '---\nstatus: done\npriority: 10\n---\nbrown quick the fox',
      'C.md': 'plain',
    });
    vi.doMock('../src/middleware/auth.js', () => ({ requireAuth: (_q: any, _s: any, next: any) => next() }));
    const n = await load();
    await n.initNova();
    const { novaRouter } = await import('../src/routes/nova');
    const { searchRouter } = await import('../src/routes/search');
    const a = express();
    a.use('/api/nova', novaRouter);
    a.use('/api', searchRouter);
    return request(a);
  }
  it('GET /search verifies exact phrases against note bodies on disk', async () => {
    const r = await (await app2()).get('/api/search').query({ q: '"quick brown"' });
    expect(r.body.hits.map((h: any) => h.path)).toEqual(['A.md']);
  });
  it('GET /search supports property filters and exclusion', async () => {
    const t = await app2();
    expect((await t.get('/api/search').query({ q: '[priority>5]' })).body.hits.map((h: any) => h.path)).toEqual(['B.md']);
    expect((await t.get('/api/search').query({ q: 'fox -[status:done]' })).body.hits.map((h: any) => h.path)).toEqual(['A.md']);
  });
  it('GET /nova/table returns rows, columns, sort and total', async () => {
    const r = await (await app2()).get('/api/nova/table').query({ columns: 'title,priority', sort: 'priority', dir: 'desc', q: '[status]' });
    expect(r.body.columns).toEqual(['title', 'priority']);
    expect(r.body.rows.map((x: any) => x.path)).toEqual(['B.md', 'A.md']);
    expect(r.body.total).toBe(2);
  });
  it('GET /nova/table with a phrase loads bodies', async () => {
    const r = await (await app2()).get('/api/nova/table').query({ q: '"quick brown"', columns: 'title' });
    expect(r.body.rows.map((x: any) => x.path)).toEqual(['A.md']);
  });
});
