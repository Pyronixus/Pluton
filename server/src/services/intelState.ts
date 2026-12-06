import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { getVaultRoot } from './vault.js';

/**
 * User decisions about suggestions and health issues. Stored in the vault (`.pluton/intel-state.json`)
 * so they travel with the notes. Derived data only: deleting the file just resurfaces suggestions.
 */
export type Decision = { status: 'dismissed' | 'snoozed' | 'accepted'; at: number; until?: number };
export interface IntelState {
  version: 1;
  suggestions: Record<string, Decision>;
  healthIgnored: Record<string, number>;
}

const MAX_ENTRIES = 5000;
let cache: { root: string; state: IntelState } | null = null;
let chain: Promise<unknown> = Promise.resolve();

const empty = (): IntelState => ({ version: 1, suggestions: {}, healthIgnored: {} });

async function file(): Promise<string> {
  return path.join(await getVaultRoot(), '.pluton', 'intel-state.json');
}

export async function getIntelState(): Promise<IntelState> {
  const root = await getVaultRoot();
  if (cache?.root === root) return cache.state;
  let state = empty();
  try {
    const j = JSON.parse(await fs.readFile(await file(), 'utf8')) as Partial<IntelState>;
    if (j && j.version === 1) state = { version: 1, suggestions: j.suggestions ?? {}, healthIgnored: j.healthIgnored ?? {} };
  } catch {
    /* missing/invalid → empty */
  }
  cache = { root, state };
  return state;
}

function save(state: IntelState): Promise<void> {
  const run = async () => {
    const f = await file();
    await fs.mkdir(path.dirname(f), { recursive: true });
    const tmp = `${f}.tmp-${randomBytes(4).toString('hex')}`;
    await fs.writeFile(tmp, JSON.stringify(state, null, 2));
    await fs.rename(tmp, f);
  };
  chain = chain.then(run, run);
  return chain as Promise<void>;
}

function prune(state: IntelState, now: number): void {
  for (const [k, d] of Object.entries(state.suggestions)) if (d.status === 'snoozed' && d.until && d.until < now) delete state.suggestions[k];
  const keys = Object.keys(state.suggestions);
  if (keys.length > MAX_ENTRIES) for (const k of keys.sort((a, b) => state.suggestions[a].at - state.suggestions[b].at).slice(0, keys.length - MAX_ENTRIES)) delete state.suggestions[k];
}

/** Ids that must not be proposed now (dismissed, accepted, or snoozed and not yet due). */
export async function hiddenSuggestionIds(now = Date.now()): Promise<Set<string>> {
  const s = await getIntelState();
  const out = new Set<string>();
  for (const [id, d] of Object.entries(s.suggestions)) if (d.status !== 'snoozed' || (d.until ?? 0) > now) out.add(id);
  return out;
}

export async function decide(id: string, status: Decision['status'] | 'reset', days = 7, now = Date.now()): Promise<IntelState> {
  const s = await getIntelState();
  if (status === 'reset') delete s.suggestions[id];
  else s.suggestions[id] = { status, at: now, ...(status === 'snoozed' ? { until: now + Math.min(Math.max(days, 1), 365) * 86_400_000 } : {}) };
  prune(s, now);
  await save(s);
  return s;
}

export async function setIssueIgnored(id: string, ignored: boolean, now = Date.now()): Promise<IntelState> {
  const s = await getIntelState();
  if (ignored) s.healthIgnored[id] = now;
  else delete s.healthIgnored[id];
  await save(s);
  return s;
}

export const contentHash = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);
