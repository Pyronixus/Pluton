import { Router } from 'express';
import { asyncHandler } from '../middleware/error.js';
import { requireApiKey } from '../middleware/apikey.js';
import * as vault from '../services/vault.js';
import { parseFrontmatter, parseNote } from '@pluton/nova-core';
import { applyNovaSettings, indexNote, nova, unindexNote } from '../services/nova.js';
import { scheduleAutoCommitOnSave } from '../services/git.js';
import { novaAgentRouter } from './nova.js';

/**
 * Agent API — REST surface for AI agents, authenticated by API key.
 * All note paths are vault-relative. Scopes: read / write / search.
 */
export const agentRouter = Router();
agentRouter.use('/nova', novaAgentRouter);

// Incremental NOVA update (the whole vault is never re-read) + commit-on-save like the web app.
function reindex(rel: string) {
  void indexNote(rel).catch(() => {});
  scheduleAutoCommitOnSave();
}

agentRouter.get('/health', (_req, res) => res.json({ ok: true, service: 'pluton-agent-api', version: 'v1' }));

// List notes
agentRouter.get(
  '/notes',
  requireApiKey('read'),
  asyncHandler(async (req, res) => {
    const all = await vault.listMarkdownFiles();
    const offset = Number(req.query.offset ?? 0) || 0;
    const limit = Math.min(Number(req.query.limit ?? 100) || 100, 500);
    res.json({ total: all.length, offset, limit, notes: all.slice(offset, offset + limit) });
  }),
);

// Read a note (path can contain slashes)
agentRouter.get(
  '/notes/*',
  requireApiKey('read'),
  asyncHandler(async (req, res) => {
    const rel = decodeURIComponent((req.params as any)[0]);
    if (!(await vault.exists(rel))) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    const content = await vault.readFileText(rel);
    const note = parseNote(rel, content);
    res.json({
      path: rel,
      content,
      title: note.title,
      frontmatter: note.frontmatter,
      tags: note.tags,
      links: note.links,
      aliases: note.aliases,
      relations: note.relations,
    });
  }),
);

// Create / update a note
agentRouter.put(
  '/notes/*',
  requireApiKey('write'),
  asyncHandler(async (req, res) => {
    const rel = decodeURIComponent((req.params as any)[0]);
    const content = typeof req.body?.content === 'string' ? req.body.content : '';
    await vault.writeFileText(rel, content);
    reindex(rel);
    res.json({ ok: true, path: rel });
  }),
);

// Append to a note (creates if missing)
agentRouter.patch(
  '/notes/*',
  requireApiKey('write'),
  asyncHandler(async (req, res) => {
    const rel = decodeURIComponent((req.params as any)[0]);
    const append = typeof req.body?.append === 'string' ? req.body.append : '';
    const existing = (await vault.exists(rel)) ? await vault.readFileText(rel) : '';
    const joined = existing && !existing.endsWith('\n') ? existing + '\n' + append : existing + append;
    await vault.writeFileText(rel, joined);
    reindex(rel);
    res.json({ ok: true, path: rel, size: joined.length });
  }),
);

// Delete a note (to trash)
agentRouter.delete(
  '/notes/*',
  requireApiKey('write'),
  asyncHandler(async (req, res) => {
    const rel = decodeURIComponent((req.params as any)[0]);
    if (!(await vault.exists(rel))) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    const trashed = await vault.trash(rel);
    unindexNote(rel);
    scheduleAutoCommitOnSave();
    res.json({ ok: true, trashed });
  }),
);

// Search
agentRouter.get(
  '/search',
  requireApiKey('search'),
  asyncHandler(async (req, res) => {
    const q = String(req.query.q ?? '');
    const limit = Math.min(Number(req.query.limit ?? 20) || 20, 100);
    await applyNovaSettings();
    res.json({ query: q, hits: await nova.searchAsync(q, { limit, readBody: async (p) => parseFrontmatter(await vault.readFileText(p)).body }) });
  }),
);

// Backlinks
agentRouter.get(
  '/backlinks',
  requireApiKey('read'),
  asyncHandler(async (req, res) => {
    const rel = String(req.query.path ?? '');
    res.json({ path: rel, backlinks: nova.backlinks(rel) });
  }),
);

// Tags
agentRouter.get(
  '/tags',
  requireApiKey('read'),
  asyncHandler(async (_req, res) => {
    res.json({ tags: nova.tags() });
  }),
);
