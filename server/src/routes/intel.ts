import { Router } from 'express';
import { addRelatedLink, analyzeHealth, connectionsFor, previewChange, rediscover } from '@pluton/nova-core';
import { asyncHandler } from '../middleware/error.js';
import { requireAuth } from '../middleware/auth.js';
import { indexNote, nova, novaDiagnostics } from '../services/nova.js';
import { contentHash, decide, getIntelState, hiddenSuggestionIds, setIssueIgnored } from '../services/intelState.js';
import { readFileText, writeFileText } from '../services/vault.js';
import { scheduleAutoCommitOnSave } from '../services/git.js';
import { broadcast } from '../services/realtime.js';
import { fileMtimes } from '../services/intelMtimes.js';

const MD = /\.(md|markdown)$/i;
const int = (v: unknown, d: number, lo: number, hi: number) => Math.min(Math.max(Number(v ?? d) || d, lo), hi);

export async function healthReport(now = Date.now()) {
  const state = await getIntelState();
  return analyzeHealth(nova, { now, ignore: new Set(Object.keys(state.healthIgnored)) });
}

/** Read-only handlers, shared by session auth and API-key auth. */
export const intelReadHandlers = {
  suggestions: asyncHandler(async (req, res) => {
    const p = String(req.query.path ?? '');
    if (!nova.has(p)) return void res.status(404).json({ error: 'Not an indexed note' });
    const all = req.query.includeHidden === '1';
    const items = connectionsFor(nova, p, { limit: int(req.query.limit, 10, 1, 50), exclude: all ? undefined : await hiddenSuggestionIds() });
    res.json({ path: p, suggestions: items });
  }),
  rediscover: asyncHandler(async (req, res) => {
    const context = String(req.query.context ?? '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 4);
    const now = Date.now();
    const items = rediscover(nova, {
      now,
      context,
      limit: int(req.query.limit, 12, 1, 50),
      seed: Math.floor(now / 86_400_000),
      mtimes: fileMtimes(),
      exclude: await hiddenSuggestionIds(),
    });
    res.json({ context, suggestions: items });
  }),
  health: asyncHandler(async (_req, res) => {
    const report = await healthReport();
    // Legacy fields kept for existing clients.
    res.json({
      notes: nova.size,
      orphans: nova.orphans(),
      brokenLinks: nova.brokenLinks(),
      diagnostics: novaDiagnostics(),
      report,
    });
  }),
};

/** /api/intel/* — web session only (state-changing). */
export const intelRouter = Router();
intelRouter.use(requireAuth);

intelRouter.get('/state', asyncHandler(async (_req, res) => res.json(await getIntelState())));

intelRouter.post(
  '/decisions',
  asyncHandler(async (req, res) => {
    const { id, status, days } = (req.body ?? {}) as { id?: string; status?: string; days?: number };
    if (typeof id !== 'string' || !id || id.length > 600 || !['dismissed', 'snoozed', 'accepted', 'reset'].includes(String(status))) return void res.status(400).json({ error: 'id and status (dismissed|snoozed|accepted|reset) required' });
    await decide(id, status as 'dismissed', Number(days) || 7);
    res.json({ ok: true });
  }),
);

intelRouter.post(
  '/health/ignore',
  asyncHandler(async (req, res) => {
    const { id, ignored } = (req.body ?? {}) as { id?: string; ignored?: boolean };
    if (typeof id !== 'string' || !id || id.length > 600) return void res.status(400).json({ error: 'id required' });
    await setIssueIgnored(id, ignored !== false);
    res.json({ ok: true });
  }),
);

/**
 * Apply an accepted suggestion to a note. Two steps: `dryRun` returns the exact change and a
 * content hash; the write only happens with `confirm: true` and the same hash (nothing changed meanwhile).
 */
intelRouter.post(
  '/apply',
  asyncHandler(async (req, res) => {
    const b = (req.body ?? {}) as { type?: string; from?: string; to?: string; confirm?: boolean; hash?: string; suggestionId?: string };
    if (b.type !== 'add-link' || typeof b.from !== 'string' || typeof b.to !== 'string' || !MD.test(b.from) || !nova.has(b.to) || b.from === b.to) return void res.status(400).json({ error: 'type add-link, from (note) and to (indexed note) required' });
    if (!nova.has(b.from)) return void res.status(404).json({ error: 'Not an indexed note' });
    const before = await readFileText(b.from);
    const hash = contentHash(before);
    const after = addRelatedLink(before, nova.get(b.to)!.title);
    const preview = previewChange(before, after);
    if (!b.confirm) return void res.json({ path: b.from, changed: after !== before, hash, preview });
    if (b.hash !== hash) return void res.status(409).json({ error: 'The note changed since the preview', code: 'stale-preview' });
    if (after !== before) {
      await writeFileText(b.from, after);
      await indexNote(b.from);
      scheduleAutoCommitOnSave();
      broadcast({ type: 'fs', event: 'change', path: b.from });
    }
    if (b.suggestionId) await decide(b.suggestionId, 'accepted');
    res.json({ path: b.from, changed: after !== before, preview });
  }),
);
