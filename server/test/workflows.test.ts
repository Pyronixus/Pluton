import { describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { freshEnv } from './helpers';

const VAULT = {
  'Inbox/Idea.md': '# Idea\nsome thought',
  'Notes/Keep.md': '# Keep\nthing',
  'Notes/Lonely.md': '# Lonely\nalone here',
};
const wf = (o: Record<string, unknown> = {}) => ({ schema: 1, name: 'Tag inbox', enabled: true, trigger: { type: 'note-created', folder: 'Inbox' }, conditions: [], actions: [{ type: 'add-tag', tag: 'to-process' }], ...o });

async function setup() {
  process.env.PLUTON_WORKFLOW_DEBOUNCE_MS = '0';
  const env = await freshEnv(VAULT);
  vi.doMock('../src/middleware/auth.js', () => ({ requireAuth: (_q: any, _s: any, next: any) => next() }));
  const { loadSettings } = await import('../src/services/settings');
  await loadSettings();
  const n = await import('../src/services/nova');
  await n.initNova();
  const svc = await import('../src/services/workflows');
  const { workflowsRouter } = await import('../src/routes/workflows');
  const a = express();
  a.use(express.json());
  a.use('/wf', workflowsRouter);
  const req = request(a);
  const read = (p: string) => readFileSync(path.join(env.vault, p), 'utf8');
  return { env, req, svc, n, read };
}

describe('workflow definitions', () => {
  it('saves valid definitions as versioned JSON in .pluton/workflows, keeping previous revisions', async () => {
    const { req, env } = await setup();
    const a = await req.put('/wf/tag-inbox').send(wf());
    expect(a.status).toBe(200);
    expect(a.body.revision).toBe(1);
    const b = await req.put('/wf/tag-inbox').send(wf({ name: 'Renamed' }));
    expect(b.body.revision).toBe(2);
    expect(JSON.parse(readFileSync(path.join(env.vault, '.pluton/workflows/tag-inbox.json'), 'utf8')).name).toBe('Renamed');
    expect(existsSync(path.join(env.vault, '.pluton/workflows/.history/tag-inbox.r1.json'))).toBe(true);
    expect((await req.get('/wf/tag-inbox/versions')).body.versions[0].revision).toBe(1);
    expect((await req.put('/wf/tag-inbox').query({ ifRevision: 1 }).send(wf())).status).toBe(409);
    expect((await req.put('/wf/tag-inbox').query({ ifRevision: 2 }).send(wf())).status).toBe(200);
  });
  it('refuses invalid and destructive workflows with precise errors', async () => {
    const { req } = await setup();
    const r = await req.put('/wf/bad').send(wf({ actions: [{ type: 'delete-note' }] }));
    expect(r.status).toBe(422);
    expect(r.body.details[0].path).toBe('actions[0].type');
    expect((await req.put('/wf/Bad Id').send(wf())).status).toBe(400);
  });
  it('a broken file on disk is listed with its errors and never runs', async () => {
    const { req, env } = await setup();
    env.write('.pluton/workflows/broken.json', '{ nope');
    const l = (await req.get('/wf')).body.workflows;
    expect(l[0]).toMatchObject({ id: 'broken', workflow: null });
    expect(l[0].errors[0].message).toContain('Invalid JSON');
    expect((await req.post('/wf/broken/preview').send({ scope: 'vault' })).status).toBe(404);
  });
  it('delete moves the definition to history (restorable)', async () => {
    const { req, env } = await setup();
    await req.put('/wf/tag-inbox').send(wf());
    expect((await req.delete('/wf/tag-inbox')).status).toBe(200);
    expect(existsSync(path.join(env.vault, '.pluton/workflows/tag-inbox.json'))).toBe(false);
    expect((await req.delete('/wf/tag-inbox')).status).toBe(404);
  });
});

describe('event workflows → proposals (never automatic writes)', () => {
  it('creates a proposal with a preview; the note is untouched until approved', async () => {
    const { req, svc, read } = await setup();
    await req.put('/wf/tag-inbox').send(wf());
    const before = read('Inbox/Idea.md');
    expect(await svc.handle({ type: 'created', path: 'Inbox/Idea.md' })).toBe(1);
    expect(read('Inbox/Idea.md')).toBe(before);
    const p = (await req.get('/wf/proposals')).body.proposals;
    expect(p).toHaveLength(1);
    expect(p[0].plan.operations[0]).toMatchObject({ kind: 'write', path: 'Inbox/Idea.md' });
    expect(p[0].plan.operations[0].preview.added).toContain('tags: [to-process]');
    expect(await svc.handle({ type: 'created', path: 'Notes/Keep.md' })).toBe(0); // outside folder
  });
  it('disabled workflows and manual-trigger workflows never propose', async () => {
    const { req, svc } = await setup();
    await req.put('/wf/off').send(wf({ enabled: false }));
    await req.put('/wf/man').send(wf({ trigger: { type: 'manual' } }));
    expect(await svc.handle({ type: 'created', path: 'Inbox/Idea.md' })).toBe(0);
  });
  it('approval requires confirm + the exact digest, then applies, records history and can be undone', async () => {
    const { req, svc, read } = await setup();
    await req.put('/wf/tag-inbox').send(wf());
    await svc.handle({ type: 'created', path: 'Inbox/Idea.md' });
    const p = (await req.get('/wf/proposals')).body.proposals[0];
    expect((await req.post(`/wf/proposals/${p.id}/approve`).send({ digest: p.digest })).status).toBe(400);
    expect((await req.post(`/wf/proposals/${p.id}/approve`).send({ confirm: true, digest: 'wrong' })).status).toBe(409);
    expect(read('Inbox/Idea.md')).not.toContain('to-process');
    const ok = await req.post(`/wf/proposals/${p.id}/approve`).send({ confirm: true, digest: p.digest });
    expect(ok.status).toBe(200);
    expect(ok.body.results).toEqual([{ kind: 'write', path: 'Inbox/Idea.md', status: 'applied' }]);
    expect(read('Inbox/Idea.md')).toContain('tags: [to-process]');
    expect((await req.get('/wf/proposals')).body.proposals).toEqual([]);
    const h = (await req.get('/wf/history')).body.runs;
    expect(h[0]).toMatchObject({ workflowId: 'tag-inbox', mode: 'proposal', undoable: true });
    const u = await req.post(`/wf/history/${h[0].id}/undo`);
    expect(u.body.restored).toEqual(['Inbox/Idea.md']);
    expect(read('Inbox/Idea.md')).toBe('# Idea\nsome thought');
    expect((await req.get('/wf/history')).body.runs[0].undone).toBe(true);
    expect((await req.post(`/wf/history/${h[0].id}/undo`)).status).toBe(404);
  });
  it('undo never overwrites a note edited after the run', async () => {
    const { req, svc, read, env } = await setup();
    await req.put('/wf/tag-inbox').send(wf());
    await svc.handle({ type: 'created', path: 'Inbox/Idea.md' });
    const p = (await req.get('/wf/proposals')).body.proposals[0];
    await req.post(`/wf/proposals/${p.id}/approve`).send({ confirm: true, digest: p.digest });
    writeFileSync(path.join(env.vault, 'Inbox/Idea.md'), read('Inbox/Idea.md') + '\nuser edit');
    const id = (await req.get('/wf/history')).body.runs[0].id;
    const u = await req.post(`/wf/history/${id}/undo`);
    expect(u.body).toEqual({ restored: [], skipped: ['Inbox/Idea.md'] });
    expect(read('Inbox/Idea.md')).toContain('user edit');
  });
  it('a note edited after the proposal makes the approval stale — nothing is written', async () => {
    const { req, svc, read, env } = await setup();
    await req.put('/wf/tag-inbox').send(wf());
    await svc.handle({ type: 'created', path: 'Inbox/Idea.md' });
    const p = (await req.get('/wf/proposals')).body.proposals[0];
    writeFileSync(path.join(env.vault, 'Inbox/Idea.md'), '# Idea\nedited meanwhile');
    const r = await req.post(`/wf/proposals/${p.id}/approve`).send({ confirm: true, digest: p.digest });
    expect(r.status).toBe(409);
    expect(read('Inbox/Idea.md')).toBe('# Idea\nedited meanwhile');
    expect((await req.get('/wf/proposals')).body.proposals).toEqual([]);
  });
  it('editing the workflow invalidates pending proposals', async () => {
    const { req, svc } = await setup();
    await req.put('/wf/tag-inbox').send(wf());
    await svc.handle({ type: 'created', path: 'Inbox/Idea.md' });
    const p = (await req.get('/wf/proposals')).body.proposals[0];
    await req.put('/wf/tag-inbox').send(wf({ actions: [{ type: 'add-tag', tag: 'other' }] }));
    expect((await req.post(`/wf/proposals/${p.id}/approve`).send({ confirm: true, digest: p.digest })).body.code).toBe('workflow-changed');
  });
  it('reject discards; same note+workflow keeps a single pending proposal', async () => {
    const { req, svc, read } = await setup();
    await req.put('/wf/tag-inbox').send(wf());
    await svc.handle({ type: 'created', path: 'Inbox/Idea.md' });
    await svc.handle({ type: 'created', path: 'Inbox/Idea.md' });
    const p = (await req.get('/wf/proposals')).body.proposals;
    expect(p).toHaveLength(1);
    await req.post(`/wf/proposals/${p[0].id}/reject`);
    expect((await req.get('/wf/proposals')).body.proposals).toEqual([]);
    expect(read('Inbox/Idea.md')).not.toContain('to-process');
  });
  it('notice-only workflows run immediately (no write) and are recorded', async () => {
    const { req, svc } = await setup();
    await req.put('/wf/hello').send(wf({ actions: [{ type: 'notice', message: 'New: {{title}}' }] }));
    await svc.handle({ type: 'created', path: 'Inbox/Idea.md' });
    const h = (await req.get('/wf/history')).body.runs;
    expect(h[0]).toMatchObject({ mode: 'notice', notices: ['New: Idea'], undoable: false });
    expect((await req.get('/wf/proposals')).body.proposals).toEqual([]);
  });
  it('a workflow write does not retrigger workflows (loop guard)', async () => {
    const { req, svc } = await setup();
    await req.put('/wf/tag-inbox').send(wf({ trigger: { type: 'note-modified', folder: 'Inbox' } }));
    await svc.handle({ type: 'modified', path: 'Inbox/Idea.md' });
    const p = (await req.get('/wf/proposals')).body.proposals[0];
    await req.post(`/wf/proposals/${p.id}/approve`).send({ confirm: true, digest: p.digest });
    svc.notifyNoteEvent({ type: 'modified', path: 'Inbox/Idea.md' });
    await new Promise((r) => setTimeout(r, 60));
    expect((await req.get('/wf/proposals')).body.proposals).toEqual([]);
  });
});

describe('manual runs: preview → confirm', () => {
  const orphanWf = { schema: 1, name: 'Tag orphans', enabled: true, trigger: { type: 'manual' }, conditions: [{ type: 'is-orphan' }], actions: [{ type: 'add-tag', tag: 'needs-links' }] };
  it('previews the whole vault without writing, then applies only with confirm + digest', async () => {
    const { req, read } = await setup();
    await req.put('/wf/orphans').send(orphanWf);
    const pv = (await req.post('/wf/orphans/preview').send({ scope: 'vault' })).body;
    expect(pv.affected).toBe(3);
    expect(pv.plans.map((p: any) => p.path).sort()).toEqual(['Inbox/Idea.md', 'Notes/Keep.md', 'Notes/Lonely.md']);
    expect(read('Notes/Lonely.md')).toBe('# Lonely\nalone here');
    expect((await req.post('/wf/orphans/run').send({ scope: 'vault', digest: pv.digest })).status).toBe(400);
    expect((await req.post('/wf/orphans/run').send({ scope: 'vault', digest: 'x', confirm: true })).status).toBe(409);
    expect(read('Notes/Lonely.md')).toBe('# Lonely\nalone here');
    const r = await req.post('/wf/orphans/run').send({ scope: 'vault', digest: pv.digest, confirm: true });
    expect(r.status).toBe(200);
    expect(r.body.results.filter((x: any) => x.status === 'applied')).toHaveLength(3);
    expect(read('Notes/Lonely.md')).toContain('needs-links');
    // idempotent: nothing left to do
    expect((await req.post('/wf/orphans/preview').send({ scope: 'vault' })).body.affected).toBe(0);
  });
  it('single-note scope; unknown note is 404; create-note never overwrites', async () => {
    const { req, read } = await setup();
    await req.put('/wf/mk').send({ ...orphanWf, conditions: [], actions: [{ type: 'create-note', path: 'Log/{{title}}.md', content: 'log of {{path}}' }] });
    const pv = (await req.post('/wf/mk/preview').send({ scope: 'note', path: 'Notes/Keep.md' })).body;
    expect(pv.plans[0].operations[0]).toMatchObject({ kind: 'create', path: 'Log/Keep.md' });
    await req.post('/wf/mk/run').send({ scope: 'note', path: 'Notes/Keep.md', digest: pv.digest, confirm: true });
    expect(read('Log/Keep.md')).toBe('log of Notes/Keep.md');
    const again = (await req.post('/wf/mk/preview').send({ scope: 'note', path: 'Notes/Keep.md' })).body;
    expect(again.plans[0].operations[0]).toMatchObject({ kind: 'skip', reason: 'exists' });
    expect((await req.post('/wf/mk/preview').send({ scope: 'note', path: 'Nope.md' })).status).toBe(404);
  });
  it('a note changed between preview and run is skipped, never overwritten', async () => {
    const { req, svc, read, env } = await setup();
    await req.put('/wf/orphans').send(orphanWf);
    const wfDef = (await svc.getWorkflow('orphans'))!;
    const pv = await svc.previewManual(wfDef, 'note', 'Notes/Lonely.md');
    writeFileSync(path.join(env.vault, 'Notes/Lonely.md'), '# Lonely\nchanged');
    await expect(svc.runManual(wfDef, 'note', 'Notes/Lonely.md', pv.digest)).rejects.toMatchObject({ code: 'stale-preview' });
    expect(read('Notes/Lonely.md')).toBe('# Lonely\nchanged');
  });
});

describe('workflow export', () => {
  it('exports all run history as JSON and JSONL', async () => {
    const { req, svc } = await setup();
    await req.put('/wf/tag-inbox').send(wf());
    await svc.handle({ type: 'created', path: 'Inbox/Idea.md' });
    const p = (await req.get('/wf/proposals')).body.proposals[0];
    await req.post(`/wf/proposals/${p.id}/approve`).send({ confirm: true, digest: p.digest });

    const json = await req.get('/wf/history/export?format=json');
    expect(json.status).toBe(200);
    expect(json.headers['content-disposition']).toContain('pluton-workflow-history.json');
    expect(json.headers['cache-control']).toContain('no-store');
    expect(json.body.format).toBe('pluton-workflow-history');
    expect(json.body.runs).toHaveLength(1);
    expect(json.body.runs[0]).toMatchObject({ workflowId: 'tag-inbox', mode: 'proposal', undoable: true });

    const jsonl = await req.get('/wf/history/export?format=jsonl');
    expect(jsonl.status).toBe(200);
    expect(jsonl.headers['content-type']).toContain('application/x-ndjson');
    expect(jsonl.headers['content-disposition']).toContain('pluton-workflow-history.jsonl');
    expect(jsonl.text.trim().split('\n').map((line) => JSON.parse(line))[0]).toMatchObject({ workflowId: 'tag-inbox', mode: 'proposal' });
  });

  it('exports every archived workflow revision and skips malformed history files', async () => {
    const { req, env } = await setup();
    await req.put('/wf/versioned').send(wf({ name: 'Revision 1' }));
    await req.put('/wf/versioned').send(wf({ name: 'Revision 2' }));
    env.write('.pluton/workflows/.history/versioned.r3.json', '{broken');

    const json = await req.get('/wf/versions/export?format=json');
    expect(json.status).toBe(200);
    expect(json.body.format).toBe('pluton-workflow-revisions');
    expect(json.body.revisions.map((v: any) => v.revision)).toEqual([1]);
    expect(json.body.revisions[0].workflow).toMatchObject({ name: 'Revision 1' });

    const jsonl = await req.get('/wf/versions/export?format=jsonl');
    expect(jsonl.status).toBe(200);
    expect(jsonl.text.trim().split('\n').map((line) => JSON.parse(line))[0]).toMatchObject({ workflowId: 'versioned', revision: 1 });
  });
});
