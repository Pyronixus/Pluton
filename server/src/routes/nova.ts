import { Router, type RequestHandler } from 'express';
import { parseFrontmatter, relatedNotes } from '@pluton/nova-core';
import { asyncHandler } from '../middleware/error.js';
import { requireAuth } from '../middleware/auth.js';
import { requireApiKey } from '../middleware/apikey.js';
import { applyNovaSettings, nova, novaDiagnostics } from '../services/nova.js';
import { readFileText } from '../services/vault.js';
import { intelReadHandlers } from './intel.js';

/** Read-only NOVA endpoints. Same handlers behind session auth and API-key auth. */
const handlers = {
  entity: asyncHandler(async (req, res) => {
    const rel = String(req.query.path ?? '');
    const rec = nova.get(rel);
    if (!rec) {
      res.status(404).json({ error: 'Not an indexed note' });
      return;
    }
    res.json({
      path: rel,
      title: rec.title,
      aliases: rec.aliases,
      tags: rec.tags,
      outgoingLinks: nova.outgoing(rel),
      backlinks: nova.backlinks(rel),
      relations: nova.relationsOf(rel),
      diagnostics: novaDiagnostics(rel),
    });
  }),
  relations: asyncHandler(async (req, res) => {
    const rel = String(req.query.path ?? '');
    if (!nova.has(rel)) {
      res.status(404).json({ error: 'Not an indexed note' });
      return;
    }
    res.json({ path: rel, ...nova.relationsOf(rel), diagnostics: novaDiagnostics(rel) });
  }),
  relationTypes: asyncHandler(async (_req, res) => {
    res.json({ types: nova.relationTypes.all() });
  }),
  related: asyncHandler(async (req, res) => {
    const rel = String(req.query.path ?? '');
    const limit = Math.min(Math.max(Number(req.query.limit ?? 8) || 8, 1), 50);
    if (!nova.has(rel)) {
      res.status(404).json({ error: 'Not an indexed note' });
      return;
    }
    res.json({ path: rel, related: relatedNotes(nova, rel, limit) });
  }),
  table: asyncHandler(async (req, res) => {
    await applyNovaSettings();
    const columns = String(req.query.columns ?? '')
      .split(',')
      .map((c) => c.trim())
      .filter(Boolean)
      .slice(0, 24);
    const sortKey = String(req.query.sort ?? '').trim();
    const limit = Math.min(Math.max(Number(req.query.limit ?? 500) || 500, 1), 5000);
    const query = String(req.query.q ?? '');
    res.json(
      await nova.tableAsync(
        { query, columns, limit, sort: sortKey ? { key: sortKey, dir: req.query.dir === 'desc' ? 'desc' : 'asc' } : undefined },
        async (p) => parseFrontmatter(await readFileText(p)).body,
      ),
    );
  }),
  localGraph: asyncHandler(async (req, res) => {
    const rel = String(req.query.path ?? '');
    if (!nova.has(rel)) {
      res.status(404).json({ error: 'Not an indexed note' });
      return;
    }
    const hide = String(req.query.hide ?? '')
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean)
      .slice(0, 50);
    res.json(nova.localGraph(rel, { depth: Number(req.query.depth ?? 1), hideTypes: hide, links: req.query.links !== '0' }));
  }),
  health: intelReadHandlers.health,
};

function mount(router: Router, guard: (scope: 'read') => RequestHandler) {
  router.get('/entity', guard('read'), handlers.entity);
  router.get('/relations', guard('read'), handlers.relations);
  router.get('/relation-types', guard('read'), handlers.relationTypes);
  router.get('/related', guard('read'), handlers.related);
  router.get('/table', guard('read'), handlers.table);
  router.get('/local-graph', guard('read'), handlers.localGraph);
  router.get('/health', guard('read'), handlers.health);
  router.get('/suggestions', guard('read'), intelReadHandlers.suggestions);
  router.get('/rediscover', guard('read'), intelReadHandlers.rediscover);
}

/** /api/nova/* — web session. */
export const novaRouter = Router();
mount(novaRouter, () => requireAuth);

/** /api/v1/nova/* — API key with `read` scope. */
export const novaAgentRouter = Router();
mount(novaAgentRouter, (scope) => requireApiKey(scope));
