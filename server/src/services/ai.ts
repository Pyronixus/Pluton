import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import {
  AI_FEATURES,
  AI_PROVIDER_IDS,
  isLoopbackUrl,
  type AiFeature,
  type AiProviderId,
  type EmbeddingProvider,
  type TextProvider,
} from '@pluton/nova-core';
import { config } from '../config.js';

/**
 * OPTIONAL intelligence providers. Everything is OFF by default and the app never needs them.
 * Gate order for any call: global switch → feature allowed → provider enabled/configured →
 * explicit consent when data leaves this machine. Every attempt is journaled (never the content).
 */

export interface ProviderConfig {
  enabled: boolean;
  baseUrl: string;
  model: string;
  embedModel: string;
}
export interface AiConfig {
  version: 1;
  enabled: boolean;
  providers: Record<AiProviderId, ProviderConfig>;
  /** feature → provider allowed to serve it (null = feature off) */
  features: Record<AiFeature, { provider: AiProviderId | null }>;
  /** provider → consent given for that base URL */
  consent: Partial<Record<AiProviderId, { at: number; baseUrl: string }>>;
}

export const AI_FILE = path.join(config.dataDir, 'ai.json');
export const AI_SECRETS_FILE = path.join(config.dataDir, 'ai-secrets.json');
export const AI_JOURNAL_FILE = path.join(config.dataDir, 'ai-journal.jsonl');
const JOURNAL_MAX = 2000;
const TIMEOUT_MS = 60_000;

export type AiErrorCode = 'disabled' | 'feature-not-allowed' | 'provider-disabled' | 'not-configured' | 'consent-required' | 'unavailable' | 'timeout' | 'bad-response';
export class AiError extends Error {
  constructor(readonly code: AiErrorCode, message?: string) {
    super(message ?? code);
  }
  get status(): number {
    return this.code === 'consent-required' ? 403 : this.code === 'timeout' ? 504 : this.code === 'unavailable' || this.code === 'bad-response' ? 502 : 409;
  }
}

export function defaultAiConfig(): AiConfig {
  return {
    version: 1,
    enabled: false,
    providers: {
      ollama: { enabled: false, baseUrl: 'http://localhost:11434', model: '', embedModel: '' },
      openai: { enabled: false, baseUrl: 'https://api.openai.com/v1', model: '', embedModel: '' },
    },
    features: Object.fromEntries(AI_FEATURES.map((f) => [f, { provider: null }])) as AiConfig['features'],
    consent: {},
  };
}

let cache: AiConfig | null = null;
let chain: Promise<unknown> = Promise.resolve();

export function resetAiCache(): void {
  cache = null;
}

export async function getAiConfig(): Promise<AiConfig> {
  if (cache) return cache;
  const d = defaultAiConfig();
  try {
    const j = JSON.parse(await fs.readFile(AI_FILE, 'utf8')) as Partial<AiConfig>;
    if (j.version === 1) {
      d.enabled = j.enabled === true;
      for (const id of AI_PROVIDER_IDS) Object.assign(d.providers[id], pickProvider(j.providers?.[id]));
      for (const f of AI_FEATURES) {
        const p = j.features?.[f]?.provider;
        d.features[f].provider = p && (AI_PROVIDER_IDS as readonly string[]).includes(p) ? p : null;
      }
      d.consent = j.consent ?? {};
    }
  } catch {
    /* defaults: everything off */
  }
  cache = d;
  return d;
}

function pickProvider(p: Partial<ProviderConfig> | undefined): Partial<ProviderConfig> {
  if (!p) return {};
  const out: Partial<ProviderConfig> = {};
  if (typeof p.enabled === 'boolean') out.enabled = p.enabled;
  if (typeof p.baseUrl === 'string') out.baseUrl = p.baseUrl;
  if (typeof p.model === 'string') out.model = p.model.slice(0, 200);
  if (typeof p.embedModel === 'string') out.embedModel = p.embedModel.slice(0, 200);
  return out;
}

async function atomicWrite(file: string, data: string, mode?: number): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${randomBytes(4).toString('hex')}`;
  await fs.writeFile(tmp, data, mode ? { mode } : undefined);
  await fs.rename(tmp, file);
}

function serial<T>(fn: () => Promise<T>): Promise<T> {
  const r = chain.then(fn, fn);
  chain = r.catch(() => {});
  return r;
}

/** Validate a provider base URL: http(s) only, no embedded credentials, normalised. */
export function normalizeBaseUrl(u: string): string {
  let url: URL;
  try {
    url = new URL(u.trim());
  } catch {
    throw new AiError('not-configured', 'Invalid URL');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new AiError('not-configured', 'URL must be http(s) without credentials');
  return url.toString().replace(/\/+$/, '');
}

export interface AiConfigPatch {
  enabled?: boolean;
  providers?: Partial<Record<AiProviderId, Partial<ProviderConfig> & { apiKey?: string; clearKey?: boolean }>>;
  features?: Partial<Record<AiFeature, { provider: AiProviderId | null }>>;
}

export function updateAiConfig(patch: AiConfigPatch): Promise<AiConfig> {
  return serial(async () => {
    const cur = JSON.parse(JSON.stringify(await getAiConfig())) as AiConfig;
    if (typeof patch.enabled === 'boolean') cur.enabled = patch.enabled;
    for (const id of AI_PROVIDER_IDS) {
      const p = patch.providers?.[id];
      if (!p) continue;
      const clean = pickProvider(p);
      if (clean.baseUrl !== undefined) clean.baseUrl = normalizeBaseUrl(clean.baseUrl);
      Object.assign(cur.providers[id], clean);
      if (clean.baseUrl && cur.consent[id] && cur.consent[id]!.baseUrl !== clean.baseUrl) delete cur.consent[id];
      if (p.clearKey) await setSecret(id, '');
      else if (typeof p.apiKey === 'string' && p.apiKey) await setSecret(id, p.apiKey);
      if (cur.providers[id].enabled === false) for (const f of AI_FEATURES) if (cur.features[f].provider === id) cur.features[f].provider = null;
    }
    for (const f of AI_FEATURES) {
      const v = patch.features?.[f];
      if (!v) continue;
      if (v.provider !== null && !(AI_PROVIDER_IDS as readonly string[]).includes(v.provider)) continue;
      cur.features[f].provider = v.provider;
    }
    await atomicWrite(AI_FILE, JSON.stringify(cur, null, 2), 0o600);
    cache = cur;
    return cur;
  });
}

export function setConsent(id: AiProviderId, granted: boolean): Promise<AiConfig> {
  return serial(async () => {
    const cur = JSON.parse(JSON.stringify(await getAiConfig())) as AiConfig;
    if (granted) cur.consent[id] = { at: Date.now(), baseUrl: cur.providers[id].baseUrl };
    else delete cur.consent[id];
    await atomicWrite(AI_FILE, JSON.stringify(cur, null, 2), 0o600);
    cache = cur;
    return cur;
  });
}

/** ---- Secrets (API keys never leave the server and are never returned) ---- */

async function readSecrets(): Promise<Record<string, string>> {
  try {
    return JSON.parse(await fs.readFile(AI_SECRETS_FILE, 'utf8')) as Record<string, string>;
  } catch {
    return {};
  }
}
async function setSecret(id: string, value: string): Promise<void> {
  const s = await readSecrets();
  if (value) s[id] = value;
  else delete s[id];
  await atomicWrite(AI_SECRETS_FILE, JSON.stringify(s), 0o600);
}
export async function hasSecret(id: AiProviderId): Promise<boolean> {
  return Boolean((await readSecrets())[id]);
}

/** true when a request to this provider would leave the machine. */
export function dataLeaves(c: AiConfig, id: AiProviderId): boolean {
  return !isLoopbackUrl(c.providers[id].baseUrl);
}
export function consentValid(c: AiConfig, id: AiProviderId): boolean {
  const k = c.consent[id];
  return Boolean(k && k.baseUrl === c.providers[id].baseUrl);
}

/** ---- Journal ---- */

export interface JournalEntry {
  at: number;
  feature: AiFeature | 'test';
  provider: AiProviderId;
  model: string;
  /** data left this machine */
  remote: boolean;
  /** notes whose text was sent */
  paths: string[];
  /** characters of note content sent */
  chars: number;
  ok: boolean;
  ms: number;
  error?: string;
}

export function journalAppend(e: JournalEntry): Promise<void> {
  return serial(async () => {
    await fs.mkdir(path.dirname(AI_JOURNAL_FILE), { recursive: true });
    await fs.appendFile(AI_JOURNAL_FILE, JSON.stringify(e) + '\n');
    try {
      const st = await fs.stat(AI_JOURNAL_FILE);
      if (st.size > 1_000_000) {
        const lines = (await fs.readFile(AI_JOURNAL_FILE, 'utf8')).trim().split('\n');
        await atomicWrite(AI_JOURNAL_FILE, lines.slice(-JOURNAL_MAX).join('\n') + '\n');
      }
    } catch {
      /* best effort */
    }
  });
}
export async function journalRead(limit = 100): Promise<JournalEntry[]> {
  try {
    const lines = (await fs.readFile(AI_JOURNAL_FILE, 'utf8')).trim().split('\n').filter(Boolean);
    return lines.slice(-limit).reverse().flatMap((l) => {
      try {
        return [JSON.parse(l) as JournalEntry];
      } catch {
        return [];
      }
    });
  } catch {
    return [];
  }
}
export async function journalReadAll(): Promise<JournalEntry[]> {
  try {
    const lines = (await fs.readFile(AI_JOURNAL_FILE, 'utf8')).trim().split('\n').filter(Boolean);
    return lines.flatMap((line) => {
      try {
        const value = JSON.parse(line) as Partial<JournalEntry>;
        if (typeof value.at !== 'number' || typeof value.feature !== 'string' || typeof value.provider !== 'string') return [];
        return [{
          at: value.at,
          feature: value.feature as JournalEntry['feature'],
          provider: value.provider,
          model: typeof value.model === 'string' ? value.model : '',
          remote: value.remote === true,
          paths: Array.isArray(value.paths) ? value.paths.filter((p): p is string => typeof p === 'string').slice(0, 20) : [],
          chars: typeof value.chars === 'number' ? value.chars : 0,
          ok: value.ok === true,
          ms: typeof value.ms === 'number' ? value.ms : 0,
          ...(typeof value.error === 'string' ? { error: value.error.slice(0, 80) } : {}),
        }];
      } catch {
        return [];
      }
    }).reverse();
  } catch {
    return [];
  }
}
export async function journalClear(): Promise<void> {
  await serial(() => fs.rm(AI_JOURNAL_FILE, { force: true }));
}

/** ---- Provider implementations (fetch based, injectable for tests) ---- */

type Fetch = typeof fetch;
let fetchImpl: Fetch = (...a) => fetch(...a);
export function setFetchForTests(f: Fetch | null): void {
  fetchImpl = f ?? ((...a) => fetch(...a));
}

async function call(url: string, body: unknown, headers: Record<string, string>): Promise<any> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: ctl.signal });
    if (!res.ok) throw new AiError('unavailable', `HTTP ${res.status}`);
    try {
      return await res.json();
    } catch {
      throw new AiError('bad-response');
    }
  } catch (e) {
    if (e instanceof AiError) throw e;
    if ((e as Error).name === 'AbortError') throw new AiError('timeout');
    throw new AiError('unavailable', (e as Error).message);
  } finally {
    clearTimeout(timer);
  }
}

function build(id: AiProviderId, c: ProviderConfig, key: string, remote: boolean): TextProvider & EmbeddingProvider {
  const info = { id, label: id === 'ollama' ? 'Ollama' : 'OpenAI-compatible', remote };
  const auth: Record<string, string> = key ? { authorization: `Bearer ${key}` } : {};
  return {
    info,
    async complete(prompt, opts) {
      const messages = [...(opts?.system ? [{ role: 'system', content: opts.system }] : []), { role: 'user', content: prompt }];
      if (id === 'ollama') {
        const j = await call(`${c.baseUrl}/api/chat`, { model: c.model, messages, stream: false, options: { num_predict: opts?.maxTokens ?? 300 } }, auth);
        if (typeof j?.message?.content !== 'string') throw new AiError('bad-response');
        return j.message.content.trim();
      }
      const j = await call(`${c.baseUrl}/chat/completions`, { model: c.model, messages, max_tokens: opts?.maxTokens ?? 300, temperature: 0.2 }, auth);
      const t = j?.choices?.[0]?.message?.content;
      if (typeof t !== 'string') throw new AiError('bad-response');
      return t.trim();
    },
    async embed(texts) {
      if (id === 'ollama') {
        const j = await call(`${c.baseUrl}/api/embed`, { model: c.embedModel, input: texts }, auth);
        if (!Array.isArray(j?.embeddings) || j.embeddings.length !== texts.length) throw new AiError('bad-response');
        return j.embeddings;
      }
      const j = await call(`${c.baseUrl}/embeddings`, { model: c.embedModel, input: texts }, auth);
      if (!Array.isArray(j?.data) || j.data.length !== texts.length) throw new AiError('bad-response');
      return [...j.data].sort((a: any, b: any) => a.index - b.index).map((d: any) => d.embedding as number[]);
    },
  };
}

export interface AiRun {
  /** Notes whose text is about to be sent (for the journal and the consent trail). */
  paths: string[];
  /** Characters of note content in the request. */
  chars: number;
}

/**
 * Run `fn` with the provider allowed for `feature`. All gates are checked BEFORE anything is built
 * or sent. Success and failure are journaled.
 */
export async function withAi<T>(
  feature: AiFeature | 'test',
  run: AiRun,
  fn: (p: TextProvider & EmbeddingProvider, cfg: ProviderConfig) => Promise<T>,
  opts: { provider?: AiProviderId } = {},
): Promise<T> {
  const c = await getAiConfig();
  if (!c.enabled) throw new AiError('disabled');
  let id: AiProviderId | null | undefined = opts.provider;
  if (feature !== 'test') id = c.features[feature].provider;
  if (!id) throw new AiError('feature-not-allowed');
  const pc = c.providers[id];
  if (!pc.enabled) throw new AiError('provider-disabled');
  const needsEmbed = feature === 'suggest.embeddings';
  if (feature !== 'test' && !(needsEmbed ? pc.embedModel : pc.model)) throw new AiError('not-configured');
  if (feature === 'test' && !pc.model) throw new AiError('not-configured');
  const remote = dataLeaves(c, id);
  if (remote && feature !== 'test' && !consentValid(c, id)) throw new AiError('consent-required');
  const provider = build(id, pc, (await readSecrets())[id] ?? '', remote);
  const t0 = Date.now();
  const entry: JournalEntry = { at: t0, feature, provider: id, model: needsEmbed ? pc.embedModel : pc.model, remote, paths: run.paths.slice(0, 20), chars: run.chars, ok: true, ms: 0 };
  try {
    return await fn(provider, pc);
  } catch (e) {
    entry.ok = false;
    entry.error = e instanceof AiError ? e.code : 'unavailable';
    throw e instanceof AiError ? e : new AiError('unavailable', (e as Error).message);
  } finally {
    entry.ms = Date.now() - t0;
    await journalAppend(entry);
  }
}
