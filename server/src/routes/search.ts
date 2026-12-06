import { Router } from 'express';
import { asyncHandler } from '../middleware/error.js';
import { requireAuth } from '../middleware/auth.js';
import { parseFrontmatter } from '@pluton/nova-core';
import { applyNovaSettings, nova, rebuildNova } from '../services/nova.js';
import { readFileText } from '../services/vault.js';

/** Body text (frontmatter stripped) for on-demand phrase verification. */
const readBody = async (p: string) => parseFrontmatter(await readFileText(p)).body;
import { resolveFile } from '../services/fileindex.js';
import { readPropertyTypes, setPropertyType } from '../services/propertytypes.js';

export const searchRouter = Router();
searchRouter.use(requireAuth);

searchRouter.get(
  '/search',
  asyncHandler(async (req, res) => {
    const q = String(req.query.q ?? '');
    // limit omitted / 0 → return every match; the client renders them incrementally.
    const limit = Math.max(0, Number(req.query.limit ?? 0) || 0);
    await applyNovaSettings();
    res.json({ query: q, hits: await nova.searchAsync(q, { limit, readBody }) });
  }),
);

// Per-note match contexts for the rendered batch of results. Reads bodies lazily so broad queries stay cheap.
searchRouter.post(
  '/search/matches',
  asyncHandler(async (req, res) => {
    const { query, paths, matchCase, phrase } = req.body ?? {};
    // phrase=true → match the whole query as one needle (e.g. unlinked mentions
    // look for the exact note title, not each word of it).
    const terms = phrase
      ? [String(query ?? '').trim()].filter((t) => t.length >= 2)
      : nova.queryTerms(String(query ?? ''));
    const list = (Array.isArray(paths) ? paths : []).slice(0, 80).map((p) => String(p));
    // Bodies are read lazily from disk (the server index does not hold note text).
    const matches = await Promise.all(
      list.map(async (p) => {
        let body: string;
        try {
          body = parseFrontmatter(await readFileText(p)).body;
        } catch {
          return { path: p, count: 0, contexts: [] };
        }
        return nova.matchesFor(p, terms, { caseSensitive: !!matchCase }, body);
      }),
    );
    res.json({ matches });
  }),
);

searchRouter.get(
  '/tags',
  asyncHandler(async (_req, res) => {
    res.json({ tags: nova.tags() });
  }),
);

searchRouter.get(
  '/properties',
  asyncHandler(async (_req, res) => {
    res.json({ properties: nova.properties() });
  }),
);

searchRouter.get(
  '/property-types',
  asyncHandler(async (_req, res) => {
    res.json({ types: await readPropertyTypes() });
  }),
);

searchRouter.post(
  '/property-types',
  asyncHandler(async (req, res) => {
    const { key, type } = req.body ?? {};
    if (typeof key !== 'string' || typeof type !== 'string') {
      res.status(400).json({ error: 'key and type required' });
      return;
    }
    res.json({ types: await setPropertyType(key, type) });
  }),
);

searchRouter.get(
  '/backlinks',
  asyncHandler(async (req, res) => {
    const rel = String(req.query.path ?? '');
    res.json({ path: rel, backlinks: nova.backlinks(rel) });
  }),
);

searchRouter.get(
  '/resolve',
  asyncHandler(async (req, res) => {
    const target = String(req.query.target ?? '');
    // The link graph only indexes markdown notes, so a wikilink that points at a
    // non-markdown file with an explicit extension (e.g. `[[Foo.canvas]]`) misses.
    // Fall back to the vault-wide file index for those — but only when an explicit
    // non-markdown extension is present, so a bare `[[Foo]]` still resolves to a
    // note (or stays unresolved so the client can offer to create one).
    let resolved = nova.resolve(target);
    if (!resolved && /\.[^./]+$/.test(target) && !/\.(md|markdown)$/i.test(target)) {
      resolved = resolveFile(target);
    }
    res.json({ target, path: resolved ?? null });
  }),
);

searchRouter.get(
  '/graph',
  asyncHandler(async (req, res) => {
    res.json(nova.graph({ relations: req.query.relations === '1' }));
  }),
);

searchRouter.post(
  '/reindex',
  asyncHandler(async (_req, res) => {
    await rebuildNova();
    res.json({ ok: true });
  }),
);
