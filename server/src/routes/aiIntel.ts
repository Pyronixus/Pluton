import { Router } from 'express';
import { createHash } from 'node:crypto';
import { AI_FEATURE_INFO, AI_PROVIDER_IDS, connectionsFor, cosineDense, parseFrontmatter, type AiProviderId, type Suggestion } from '@pluton/nova-core';
import { asyncHandler } from '../middleware/error.js';
import { requireAuth } from '../middleware/auth.js';
import { nova } from '../services/nova.js';
import { readFileText } from '../services/vault.js';
import { hiddenSuggestionIds } from '../services/intelState.js';
import {
  AiError,
  consentValid,
  dataLeaves,
  getAiConfig,
  hasSecret,
  journalClear,
  journalRead,
  journalReadAll,
  setConsent,
  updateAiConfig,
  withAi,
} from '../services/ai.js';

/** /api/intel/ai/* — session only. Nothing here is reachable with an API key. */
export const aiRouter = Router();
aiRouter.use(requireAuth);

const LANGS: Record<string, string> = { en: 'English', fr: 'French', es: 'Spanish', de: 'German', it: 'Italian', pt: 'Portuguese' };
const EXCERPT = 800;

async function excerpt(p: string): Promise<string> {
  return parseFrontmatter(await readFileText(p)).body.replace(/\s+/g, ' ').trim().slice(0, EXCERPT);
}
const isProvider = (v: unknown): v is AiProviderId => (AI_PROVIDER_IDS as readonly string[]).includes(String(v));

function fail(res: import('express').Response, e: unknown) {
  if (e instanceof AiError) return void res.status(e.status).json({ error: e.message, code: e.code });
  throw e;
}

async function view() {
  const c = await getAiConfig();
  const providers: Record<string, unknown> = {};
  for (const id of AI_PROVIDER_IDS) {
    providers[id] = { ...c.providers[id], hasKey: await hasSecret(id), dataLeaves: dataLeaves(c, id), consent: consentValid(c, id), consentAt: consentValid(c, id) ? c.consent[id]!.at : null };
  }
  return { enabled: c.enabled, providers, features: c.features, featureInfo: AI_FEATURE_INFO };
}

aiRouter.get('/config', asyncHandler(async (_req, res) => res.json(await view())));

aiRouter.put(
  '/config',
  asyncHandler(async (req, res) => {
    try {
      await updateAiConfig(req.body ?? {});
    } catch (e) {
      return fail(res, e);
    }
    res.json(await view());
  }),
);

aiRouter.post(
  '/consent',
  asyncHandler(async (req, res) => {
    const { provider, granted } = (req.body ?? {}) as { provider?: string; granted?: boolean };
    if (!isProvider(provider)) return void res.status(400).json({ error: 'unknown provider' });
    await setConsent(provider, granted === true);
    res.json(await view());
  }),
);

/** Sends a fixed one-word prompt: no note content leaves the machine. */
aiRouter.post(
  '/test',
  asyncHandler(async (req, res) => {
    const provider = (req.body ?? {}).provider;
    if (!isProvider(provider)) return void res.status(400).json({ error: 'unknown provider' });
    try {
      const text = await withAi('test', { paths: [], chars: 0 }, (p) => p.complete('Reply with the single word OK.', { maxTokens: 8 }), { provider });
      res.json({ ok: true, reply: text.slice(0, 80) });
    } catch (e) {
      fail(res, e);
    }
  }),
);

aiRouter.get('/journal', asyncHandler(async (req, res) => res.json({ entries: await journalRead(Math.min(Math.max(Number(req.query.limit ?? 100) || 100, 1), 500)) })));
aiRouter.delete('/journal', asyncHandler(async (_req, res) => (await journalClear(), res.json({ ok: true }))));
aiRouter.get('/journal/export', asyncHandler(async (req, res) => {
  const format = req.query.format === 'jsonl' ? 'jsonl' : 'json';
  const entries = await journalReadAll();
  if (format === 'jsonl') {
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="pluton-ai-journal.jsonl"');
    res.setHeader('Cache-Control', 'no-store');
    return void res.send(entries.map((entry) => JSON.stringify(entry)).join('\n') + (entries.length ? '\n' : ''));
  }
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="pluton-ai-journal.json"');
  res.setHeader('Cache-Control', 'no-store');
  res.json({ version: 1, format: 'pluton-ai-journal', exportedAt: new Date().toISOString(), entries });
}));

function pairOf(req: import('express').Request): { a: string; b: string } | null {
  const { from, to } = (req.body ?? {}) as { from?: string; to?: string };
  return typeof from === 'string' && typeof to === 'string' && nova.has(from) && nova.has(to) && from !== to ? { a: from, b: to } : null;
}

aiRouter.post(
  '/explain',
  asyncHandler(async (req, res) => {
    const pr = pairOf(req);
    if (!pr) return void res.status(400).json({ error: 'from and to (indexed notes) required' });
    const lang = LANGS[String((req.body ?? {}).lang)] ?? 'English';
    const [ea, eb] = [await excerpt(pr.a), await excerpt(pr.b)];
    const signals = connectionsFor(nova, pr.a, { limit: 50, minScore: 0 }).find((s) => s.path === pr.b)?.reasons ?? [];
    const prompt = `Note A: "${nova.get(pr.a)!.title}"\n${ea}\n\nNote B: "${nova.get(pr.b)!.title}"\n${eb}\n\nDetected signals: ${JSON.stringify(signals)}`;
    try {
      const text = await withAi('suggest.explain', { paths: [pr.a, pr.b], chars: ea.length + eb.length }, (p) =>
        p.complete(prompt, { system: `You explain, in at most two short sentences in ${lang}, why two notes of a personal knowledge base may be worth linking. Use only the text provided. Do not invent facts.`, maxTokens: 160 }),
      );
      res.json({ text: text.slice(0, 600) });
    } catch (e) {
      fail(res, e);
    }
  }),
);

const embedCache = new Map<string, number[]>();

aiRouter.post(
  '/rerank',
  asyncHandler(async (req, res) => {
    const p = String((req.body ?? {}).path ?? '');
    if (!nova.has(p)) return void res.status(404).json({ error: 'Not an indexed note' });
    const cands = connectionsFor(nova, p, { limit: 20, minScore: 0.08, exclude: await hiddenSuggestionIds() });
    if (!cands.length) return void res.json({ path: p, suggestions: [] });
    const paths = [p, ...cands.map((c) => c.path)];
    const texts = await Promise.all(paths.map(async (x) => `${nova.get(x)!.title}\n${await excerpt(x)}`.slice(0, 1000)));
    try {
      const c = await getAiConfig();
      const key = (t: string) => `${c.features['suggest.embeddings'].provider}|${c.providers[c.features['suggest.embeddings'].provider ?? 'ollama'].embedModel}|${createHash('sha256').update(t).digest('hex')}`;
      const missing = texts.map((t, i) => [t, i] as const).filter(([t]) => !embedCache.has(key(t)));
      if (missing.length) {
        const vecs = await withAi('suggest.embeddings', { paths: missing.map(([, i]) => paths[i]), chars: missing.reduce((s, [t]) => s + t.length, 0) }, (pr) => pr.embed(missing.map(([t]) => t)));
        missing.forEach(([t], i) => embedCache.set(key(t), vecs[i]));
        if (embedCache.size > 5000) for (const k of [...embedCache.keys()].slice(0, 1000)) embedCache.delete(k);
      }
      const src = embedCache.get(key(texts[0]))!;
      const out: Suggestion[] = cands.map((s, i) => {
        const sim = cosineDense(src, embedCache.get(key(texts[i + 1]))!);
        const sem = Math.min(1, Math.max(0, (sim - 0.2) / 0.6));
        const score = Math.min(1, 0.6 * s.score + 0.4 * sem);
        return { ...s, score: Math.round(score * 1000) / 1000, relevance: Math.round(score * 100), reasons: [...s.reasons, { code: 'semantic' as const, similarity: Math.round(sim * 100) / 100 }] };
      });
      out.sort((a, b) => b.score - a.score);
      res.json({ path: p, suggestions: out });
    } catch (e) {
      fail(res, e);
    }
  }),
);

aiRouter.post(
  '/review-duplicate',
  asyncHandler(async (req, res) => {
    const pr = pairOf(req);
    if (!pr) return void res.status(400).json({ error: 'from and to (indexed notes) required' });
    const lang = LANGS[String((req.body ?? {}).lang)] ?? 'English';
    const [ea, eb] = [await excerpt(pr.a), await excerpt(pr.b)];
    try {
      const text = await withAi('health.review', { paths: [pr.a, pr.b], chars: ea.length + eb.length }, (p) =>
        p.complete(`Note A: "${nova.get(pr.a)!.title}"\n${ea}\n\nNote B: "${nova.get(pr.b)!.title}"\n${eb}`, {
          system: `Decide whether two notes are duplicates (same content) or different notes. Answer exactly in the form:\nVERDICT: duplicate|different|unsure\nREASON: <one sentence in ${lang}>`,
          maxTokens: 120,
        }),
      );
      const m = /VERDICT:\s*(duplicate|different|unsure)/i.exec(text);
      res.json({ verdict: (m?.[1].toLowerCase() ?? 'unsure') as 'duplicate' | 'different' | 'unsure', reason: (/REASON:\s*(.+)/is.exec(text)?.[1] ?? '').trim().slice(0, 400) });
    } catch (e) {
      fail(res, e);
    }
  }),
);

