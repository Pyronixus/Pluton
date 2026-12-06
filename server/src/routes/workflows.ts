import { Router } from 'express';
import { workflowCatalog } from '@pluton/nova-core';
import { asyncHandler } from '../middleware/error.js';
import { requireAuth } from '../middleware/auth.js';
import {
  WorkflowError,
  approveProposal,
  deleteWorkflow,
  getWorkflow,
  listProposals,
  listWorkflows,
  previewManual,
  readAllVersions,
  readHistory,
  readHistoryAll,
  rejectProposal,
  runManual,
  saveWorkflow,
  undoRun,
  workflowVersions,
} from '../services/workflows.js';

/** /api/workflows/* — web session only. No API-key access: workflows can modify notes. */
export const workflowsRouter = Router();
workflowsRouter.use(requireAuth);

const wrap = (fn: (req: import('express').Request, res: import('express').Response) => Promise<void>) =>
  asyncHandler(async (req, res) => {
    try {
      await fn(req, res);
    } catch (e) {
      if (e instanceof WorkflowError) return void res.status(e.status).json({ error: e.message, code: e.code, details: e.details });
      throw e;
    }
  });

workflowsRouter.get('/', wrap(async (_req, res) => void res.json({ workflows: await listWorkflows(), pending: (await listProposals()).length })));
workflowsRouter.get('/catalog', wrap(async (_req, res) => void res.json(workflowCatalog())));
workflowsRouter.get('/proposals', wrap(async (_req, res) => void res.json({ proposals: await listProposals() })));
workflowsRouter.post('/proposals/:id/approve', wrap(async (req, res) => {
  if (req.body?.confirm !== true || typeof req.body?.digest !== 'string') throw new WorkflowError(400, 'confirmation-required', 'confirm: true and the previewed digest are required');
  res.json(await approveProposal(req.params.id, req.body.digest));
}));
workflowsRouter.post('/proposals/:id/reject', wrap(async (req, res) => (await rejectProposal(req.params.id), void res.json({ ok: true }))));
workflowsRouter.get('/history', wrap(async (req, res) => void res.json({ runs: await readHistory(Math.min(Math.max(Number(req.query.limit ?? 100) || 100, 1), 500)) })));
workflowsRouter.get('/history/export', wrap(async (req, res) => {
  const format = req.query.format === 'jsonl' ? 'jsonl' : 'json';
  const runs = await readHistoryAll();
  if (format === 'jsonl') {
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="pluton-workflow-history.jsonl"');
    res.setHeader('Cache-Control', 'no-store');
    return void res.send(runs.map((run) => JSON.stringify(run)).join('\n') + (runs.length ? '\n' : ''));
  }
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="pluton-workflow-history.json"');
  res.setHeader('Cache-Control', 'no-store');
  res.json({ version: 1, format: 'pluton-workflow-history', exportedAt: new Date().toISOString(), runs });
}));
workflowsRouter.post('/history/:runId/undo', wrap(async (req, res) => void res.json(await undoRun(req.params.runId))));
workflowsRouter.get('/versions/export', wrap(async (req, res) => {
  const format = req.query.format === 'jsonl' ? 'jsonl' : 'json';
  const revisions = await readAllVersions();
  if (format === 'jsonl') {
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="pluton-workflow-revisions.jsonl"');
    res.setHeader('Cache-Control', 'no-store');
    return void res.send(revisions.map((revision) => JSON.stringify(revision)).join('\n') + (revisions.length ? '\n' : ''));
  }
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="pluton-workflow-revisions.json"');
  res.setHeader('Cache-Control', 'no-store');
  res.json({ version: 1, format: 'pluton-workflow-revisions', exportedAt: new Date().toISOString(), revisions });
}));

workflowsRouter.put('/:id', wrap(async (req, res) => {
  const ifRevision = req.query.ifRevision === undefined ? undefined : Number(req.query.ifRevision);
  res.json(await saveWorkflow(req.params.id, req.body, { ifRevision }));
}));
workflowsRouter.delete('/:id', wrap(async (req, res) => (await deleteWorkflow(req.params.id), void res.json({ ok: true }))));
workflowsRouter.get('/:id/versions', wrap(async (req, res) => void res.json({ versions: await workflowVersions(req.params.id) })));

async function target(req: import('express').Request) {
  const wf = await getWorkflow(req.params.id);
  if (!wf) throw new WorkflowError(404, 'not-found');
  const scope = req.body?.scope === 'vault' ? 'vault' : 'note';
  return { wf, scope: scope as 'note' | 'vault', path: typeof req.body?.path === 'string' ? req.body.path : undefined };
}
workflowsRouter.post('/:id/preview', wrap(async (req, res) => {
  const t = await target(req);
  res.json(await previewManual(t.wf, t.scope, t.path));
}));
workflowsRouter.post('/:id/run', wrap(async (req, res) => {
  const t = await target(req);
  if (req.body?.confirm !== true || typeof req.body?.digest !== 'string') throw new WorkflowError(400, 'confirmation-required', 'confirm: true and the previewed digest are required');
  res.json(await runManual(t.wf, t.scope, t.path, req.body.digest));
}));
