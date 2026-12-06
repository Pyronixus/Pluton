import { promises as fs, existsSync } from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import {
  matchesTrigger,
  planHasWrites,
  planWorkflow,
  validateWorkflow,
  WORKFLOW_ID_RE,
  type NoteState,
  type Operation,
  type Plan,
  type PlanEnv,
  type ValidationError,
  type Workflow,
  type WorkflowEvent,
} from '@pluton/nova-core';
import { config } from '../config.js';
import { renameWithRetry } from './fs.js';
import { indexNote, nova } from './nova.js';
import { getVaultRoot, readFileText, writeFileText } from './vault.js';
import { scheduleAutoCommitOnSave } from './git.js';
import { broadcast } from './realtime.js';

/**
 * Workflow host. Definitions live in `<vault>/.pluton/workflows/<id>.json` (portable, versioned).
 * RULES: nothing that modifies a note runs without an explicit approval of the exact previewed
 * change; event-triggered workflows only ever create *proposals*; destructive actions do not exist.
 */

const MAX_PENDING = 200;
const MAX_VAULT_NOTES = 500;
const MAX_CONTENT = 200_000;
const MAX_HISTORY_UNDO = 50;
const STATE_FILE = path.join(config.dataDir, 'workflow-state.json');
const HISTORY_FILE = path.join(config.dataDir, 'workflow-history.jsonl');
const UNDO_DIR = path.join(config.dataDir, 'workflow-undo');
const sha = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);
const rid = () => randomBytes(6).toString('hex');

/** ---- Definitions ---- */

async function dir(): Promise<string> {
  return path.join(await getVaultRoot(), '.pluton', 'workflows');
}

export interface WorkflowEntry {
  id: string;
  workflow: Workflow | null;
  errors: ValidationError[];
}

export async function listWorkflows(): Promise<WorkflowEntry[]> {
  const d = await dir();
  let names: string[] = [];
  try {
    names = (await fs.readdir(d)).filter((n) => n.endsWith('.json')).sort();
  } catch {
    return [];
  }
  const out: WorkflowEntry[] = [];
  for (const n of names) {
    const id = n.slice(0, -5);
    try {
      const v = validateWorkflow(JSON.parse(await fs.readFile(path.join(d, n), 'utf8')), { id });
      out.push(v.ok ? { id, workflow: v.workflow, errors: [] } : { id, workflow: null, errors: v.errors });
    } catch (e) {
      out.push({ id, workflow: null, errors: [{ path: '', message: `Invalid JSON: ${(e as Error).message}` }] });
    }
  }
  return out;
}

export async function getWorkflow(id: string): Promise<Workflow | null> {
  return (await listWorkflows()).find((w) => w.id === id)?.workflow ?? null;
}

export class WorkflowError extends Error {
  constructor(readonly status: number, readonly code: string, message?: string, readonly details?: unknown) {
    super(message ?? code);
  }
}

let defLock: Promise<unknown> = Promise.resolve();

/** Create or update a definition. The previous file is kept under `.history/` (versioned). */
export function saveWorkflow(id: string, raw: unknown, opts: { ifRevision?: number } = {}): Promise<Workflow> {
  const run = async () => {
    if (!WORKFLOW_ID_RE.test(id)) throw new WorkflowError(400, 'invalid-id');
    const d = await dir();
    const file = path.join(d, `${id}.json`);
    let prevRevision = 0;
    let prevRaw: string | null = null;
    try {
      prevRaw = await fs.readFile(file, 'utf8');
      prevRevision = Number(JSON.parse(prevRaw).revision) || 1;
    } catch {
      /* new */
    }
    if (opts.ifRevision !== undefined && prevRaw !== null && opts.ifRevision !== prevRevision) throw new WorkflowError(409, 'revision-conflict', 'The workflow was changed elsewhere', { revision: prevRevision });
    const candidate = raw && typeof raw === 'object' ? { ...(raw as object), id, revision: prevRevision + 1 } : raw;
    const v = validateWorkflow(candidate, { id });
    if (!v.ok) throw new WorkflowError(422, 'invalid-workflow', 'Invalid workflow', v.errors);
    await fs.mkdir(path.join(d, '.history'), { recursive: true });
    if (prevRaw !== null) await fs.writeFile(path.join(d, '.history', `${id}.r${prevRevision}.json`), prevRaw);
    const tmp = `${file}.tmp-${rid()}`;
    await fs.writeFile(tmp, JSON.stringify(v.workflow, null, 2) + '\n');
    await renameWithRetry(tmp, file);
    return v.workflow;
  };
  const r = defLock.then(run, run);
  defLock = r.catch(() => {});
  return r;
}

/** Deleting a definition moves it to `.history/` (restorable); notes are never touched. */
export async function deleteWorkflow(id: string): Promise<void> {
  if (!WORKFLOW_ID_RE.test(id)) throw new WorkflowError(400, 'invalid-id');
  const d = await dir();
  const file = path.join(d, `${id}.json`);
  try {
    await fs.mkdir(path.join(d, '.history'), { recursive: true });
    await fs.rename(file, path.join(d, '.history', `${id}.deleted-${Date.now()}.json`));
  } catch {
    throw new WorkflowError(404, 'not-found');
  }
}

export async function workflowVersions(id: string): Promise<{ revision: number; workflow: unknown }[]> {
  if (!WORKFLOW_ID_RE.test(id)) return [];
  const d = path.join(await dir(), '.history');
  try {
    const names = (await fs.readdir(d)).filter((n) => n.startsWith(`${id}.r`) && n.endsWith('.json'));
    const out = await Promise.all(names.map(async (n) => ({ revision: Number(/\.r(\d+)\.json$/.exec(n)![1]), workflow: JSON.parse(await fs.readFile(path.join(d, n), 'utf8')) })));
    return out.sort((a, b) => b.revision - a.revision).slice(0, 50);
  } catch {
    return [];
  }
}

/** ---- Planning environment ---- */

async function env(now = new Date()): Promise<PlanEnv> {
  const root = await getVaultRoot();
  const mt = nova.mtimes();
  return {
    index: nova,
    now,
    read: async (p) => {
      try {
        return await readFileText(p);
      } catch {
        return undefined;
      }
    },
    exists: (p) => nova.has(p) || existsSync(path.join(root, p)),
    mtime: (p) => mt.get(p),
  };
}

const writesOf = (ops: Operation[]) => ops.filter((o) => o.kind === 'write' || o.kind === 'create');
/** Digest of what would be written: an approval is only valid for exactly this. */
function digest(plans: Plan[]): string {
  return sha(JSON.stringify(plans.flatMap((p) => writesOf(p.operations).map((o) => (o.kind === 'write' ? ['w', o.path, sha(o.before), sha(o.after)] : o.kind === 'create' ? ['c', o.path, sha(o.content)] : [])))));
}

/** ---- Apply ---- */

export interface OpResult {
  kind: 'write' | 'create';
  path: string;
  status: 'applied' | 'skipped' | 'failed';
  reason?: string;
}
const selfWrites = new Map<string, NodeJS.Timeout>();
const SELF_WRITE_GUARD_MS = 3_000;

function markSelfWrite(rel: string): void {
  const previous = selfWrites.get(rel);
  if (previous) clearTimeout(previous);
  const timer = setTimeout(() => selfWrites.delete(rel), SELF_WRITE_GUARD_MS);
  timer.unref();
  selfWrites.set(rel, timer);
}

function clearSelfWrite(rel: string): void {
  const timer = selfWrites.get(rel);
  if (timer) clearTimeout(timer);
  selfWrites.delete(rel);
}

async function applyPlans(plans: Plan[]): Promise<{ results: OpResult[]; undo: { path: string; before: string; afterHash: string }[]; notices: string[] }> {
  const results: OpResult[] = [];
  const undo: { path: string; before: string; afterHash: string }[] = [];
  const notices: string[] = [];
  const root = await getVaultRoot();
  for (const plan of plans) {
    for (const op of plan.operations) {
      if (op.kind === 'notice') notices.push(op.message);
      else if (op.kind === 'write') {
        try {
          const cur = await readFileText(op.path);
          if (cur !== op.before) {
            results.push({ kind: 'write', path: op.path, status: 'skipped', reason: 'changed' });
            continue;
          }
          markSelfWrite(op.path);
          await writeFileText(op.path, op.after);
          await indexNote(op.path);
          undo.push({ path: op.path, before: op.before, afterHash: sha(op.after) });
          results.push({ kind: 'write', path: op.path, status: 'applied' });
        } catch (e) {
          clearSelfWrite(op.path);
          results.push({ kind: 'write', path: op.path, status: 'failed', reason: (e as Error).message.slice(0, 120) });
        }
      } else if (op.kind === 'create') {
        try {
          if (nova.has(op.path) || existsSync(path.join(root, op.path))) {
            results.push({ kind: 'create', path: op.path, status: 'skipped', reason: 'exists' });
            continue;
          }
          markSelfWrite(op.path);
          await writeFileText(op.path, op.content);
          await indexNote(op.path);
          results.push({ kind: 'create', path: op.path, status: 'applied' });
        } catch (e) {
          clearSelfWrite(op.path);
          results.push({ kind: 'create', path: op.path, status: 'failed', reason: (e as Error).message.slice(0, 120) });
        }
      }
    }
  }
  if (results.some((r) => r.status === 'applied')) {
    scheduleAutoCommitOnSave();
    for (const r of results) if (r.status === 'applied') broadcast({ type: 'fs', event: r.kind === 'create' ? 'add' : 'change', path: r.path });
  }
  return { results, undo, notices };
}

/** ---- History ---- */

export interface RunRecord {
  id: string;
  at: number;
  workflowId: string;
  revision: number;
  name: string;
  mode: 'manual' | 'proposal' | 'notice';
  results: OpResult[];
  notices: string[];
  undone?: boolean;
  undoable: boolean;
}

let histLock: Promise<unknown> = Promise.resolve();
function withHist<T>(fn: () => Promise<T>): Promise<T> {
  const r = histLock.then(fn, fn);
  histLock = r.catch(() => {});
  return r;
}

async function record(wf: Workflow, mode: RunRecord['mode'], applied: Awaited<ReturnType<typeof applyPlans>>): Promise<RunRecord> {
  const rec: RunRecord = { id: rid(), at: Date.now(), workflowId: wf.id, revision: wf.revision, name: wf.name, mode, results: applied.results, notices: applied.notices, undoable: applied.undo.length > 0 };
  await withHist(async () => {
    await fs.mkdir(config.dataDir, { recursive: true });
    await fs.appendFile(HISTORY_FILE, JSON.stringify(rec) + '\n');
    if (applied.undo.length) {
      await fs.mkdir(UNDO_DIR, { recursive: true });
      await fs.writeFile(path.join(UNDO_DIR, `${rec.id}.json`), JSON.stringify(applied.undo));
      const old = (await fs.readdir(UNDO_DIR)).sort().slice(0, -MAX_HISTORY_UNDO);
      await Promise.all(old.map((f) => fs.rm(path.join(UNDO_DIR, f), { force: true })));
    }
    const st = await fs.stat(HISTORY_FILE);
    if (st.size > 2_000_000) {
      const lines = (await fs.readFile(HISTORY_FILE, 'utf8')).trim().split('\n').slice(-1000);
      await fs.writeFile(HISTORY_FILE, lines.join('\n') + '\n');
    }
  });
  broadcast({ type: 'workflow', event: 'run', id: rec.id });
  return rec;
}

export async function readHistory(limit = 100): Promise<RunRecord[]> {
  try {
    return (await fs.readFile(HISTORY_FILE, 'utf8')).trim().split('\n').filter(Boolean).slice(-limit).reverse().flatMap((l) => {
      try {
        return [JSON.parse(l) as RunRecord];
      } catch {
        return [];
      }
    });
  } catch {
    return [];
  }
}
export async function readHistoryAll(): Promise<RunRecord[]> {
  try {
    return (await fs.readFile(HISTORY_FILE, 'utf8')).trim().split('\n').filter(Boolean).reverse().flatMap((l) => {
      try {
        return [JSON.parse(l) as RunRecord];
      } catch {
        return [];
      }
    });
  } catch {
    return [];
  }
}

export async function readAllVersions(): Promise<{ workflowId: string; revision: number; workflow: unknown }[]> {
  const d = path.join(await dir(), '.history');
  try {
    const names = (await fs.readdir(d)).filter((n) => /\.r\d+\.json$/.test(n));
    const out: { workflowId: string; revision: number; workflow: unknown }[] = [];
    for (const name of names) {
      const match = /^(.+)\.r(\d+)\.json$/.exec(name);
      if (!match) continue;
      try {
        out.push({ workflowId: match[1], revision: Number(match[2]), workflow: JSON.parse(await fs.readFile(path.join(d, name), 'utf8')) });
      } catch {
        /* Skip malformed archived revisions. */
      }
    }
    return out.sort((a, b) => a.workflowId.localeCompare(b.workflowId) || b.revision - a.revision);
  } catch {
    return [];
  }
}

/** Restore the previous text of notes this run changed — only where the note still has the text the run wrote. */
export async function undoRun(runId: string): Promise<{ restored: string[]; skipped: string[] }> {
  if (!/^[0-9a-f]{12}$/.test(runId)) throw new WorkflowError(400, 'invalid-id');
  return withLock(async () => {
    let items: { path: string; before: string; afterHash: string }[];
    try {
      items = JSON.parse(await fs.readFile(path.join(UNDO_DIR, `${runId}.json`), 'utf8'));
    } catch {
      throw new WorkflowError(404, 'not-undoable');
    }
    const restored: string[] = [];
    const skipped: string[] = [];
    for (const it of items) {
      try {
        if (sha(await readFileText(it.path)) !== it.afterHash) {
          skipped.push(it.path);
          continue;
        }
        markSelfWrite(it.path);
        await writeFileText(it.path, it.before);
        await indexNote(it.path);
        restored.push(it.path);
        broadcast({ type: 'fs', event: 'change', path: it.path });
      } catch {
        clearSelfWrite(it.path);
        skipped.push(it.path);
      }
    }
    if (restored.length) scheduleAutoCommitOnSave();
    await withHist(async () => {
      const all = (await fs.readFile(HISTORY_FILE, 'utf8')).trim().split('\n');
      await fs.writeFile(HISTORY_FILE, all.map((l) => (l.includes(`"id":"${runId}"`) ? JSON.stringify({ ...JSON.parse(l), undone: true }) : l)).join('\n') + '\n');
    });
    await fs.rm(path.join(UNDO_DIR, `${runId}.json`), { force: true });
    return { restored, skipped };
  });
}

/** ---- Manual runs: preview → confirm ---- */

let mutex: Promise<unknown> = Promise.resolve();
function withLock<T>(fn: () => Promise<T>): Promise<T> {
  const r = mutex.then(fn, fn);
  mutex = r.catch(() => {});
  return r;
}

export interface Preview {
  workflowId: string;
  revision: number;
  scope: 'note' | 'vault';
  plans: Plan[];
  digest: string;
  /** notes that would be written/created */
  affected: number;
  truncated: boolean;
}

export async function previewManual(wf: Workflow, scope: 'note' | 'vault', notePath?: string): Promise<Preview> {
  const e = await env();
  let paths: string[];
  if (scope === 'note') {
    if (!notePath || !nova.has(notePath)) throw new WorkflowError(404, 'not-indexed');
    paths = [notePath];
  } else paths = nova.paths();
  const plans: Plan[] = [];
  let truncated = false;
  for (const p of paths) {
    const plan = await planWorkflow(wf, p, e);
    if (!plan.matched || !plan.operations.some((o) => o.kind !== 'skip' || scope === 'note')) continue;
    plans.push(plan);
    if (plans.filter(planHasWrites).length >= MAX_VAULT_NOTES) {
      truncated = true;
      break;
    }
  }
  return { workflowId: wf.id, revision: wf.revision, scope, plans, digest: digest(plans), affected: plans.filter(planHasWrites).length, truncated };
}

export function runManual(wf: Workflow, scope: 'note' | 'vault', notePath: string | undefined, confirmDigest: string): Promise<RunRecord> {
  return withLock(async () => {
    const pv = await previewManual(wf, scope, notePath);
    if (pv.digest !== confirmDigest) throw new WorkflowError(409, 'stale-preview', 'The vault changed since the preview');
    return record(wf, 'manual', await applyPlans(pv.plans));
  });
}

/** ---- Event proposals ---- */

export interface Proposal {
  id: string;
  at: number;
  workflowId: string;
  revision: number;
  name: string;
  path: string;
  trigger: string;
  plan: Plan;
  digest: string;
}

async function readState(): Promise<Proposal[]> {
  try {
    const j = JSON.parse(await fs.readFile(STATE_FILE, 'utf8')) as { vault: string; pending: Proposal[] };
    return j.vault === (await getVaultRoot()) ? j.pending : [];
  } catch {
    return [];
  }
}
async function writeState(pending: Proposal[]): Promise<void> {
  await fs.mkdir(config.dataDir, { recursive: true });
  const tmp = `${STATE_FILE}.tmp-${rid()}`;
  await fs.writeFile(tmp, JSON.stringify({ vault: await getVaultRoot(), pending }));
  await renameWithRetry(tmp, STATE_FILE);
}

export const listProposals = readState;

export function rejectProposal(id: string): Promise<void> {
  return withLock(async () => {
    const all = await readState();
    if (!all.some((p) => p.id === id)) throw new WorkflowError(404, 'not-found');
    await writeState(all.filter((p) => p.id !== id));
    broadcast({ type: 'workflow', event: 'proposals' });
  });
}

/** Approve: re-plan against the CURRENT file; apply only if it still produces exactly what was previewed. */
export function approveProposal(id: string, confirmDigest: string): Promise<RunRecord> {
  return withLock(async () => {
    const all = await readState();
    const p = all.find((x) => x.id === id);
    if (!p) throw new WorkflowError(404, 'not-found');
    if (p.digest !== confirmDigest) throw new WorkflowError(409, 'stale-preview', 'Preview does not match');
    const wf = await getWorkflow(p.workflowId);
    if (!wf || wf.revision !== p.revision) {
      await writeState(all.filter((x) => x.id !== id));
      throw new WorkflowError(409, 'workflow-changed', 'The workflow was modified since this proposal');
    }
    const fresh = await planWorkflow(wf, p.path, await env());
    if (digest([fresh]) !== p.digest) {
      await writeState(all.filter((x) => x.id !== id));
      broadcast({ type: 'workflow', event: 'proposals' });
      throw new WorkflowError(409, 'stale-preview', 'The note changed since the proposal');
    }
    const rec = await record(wf, 'proposal', await applyPlans([fresh]));
    await writeState((await readState()).filter((x) => x.id !== id));
    broadcast({ type: 'workflow', event: 'proposals' });
    return rec;
  });
}

const timers = new Map<string, NodeJS.Timeout>();
const DEBOUNCE_MS = Number(process.env.PLUTON_WORKFLOW_DEBOUNCE_MS ?? 1500);

/**
 * Entry point for file events (called by the watcher). Matching workflows produce PROPOSALS.
 * Notes written by a workflow itself never retrigger one (loop guard).
 */
export function notifyNoteEvent(ev: { type: 'created' | 'modified'; path: string; prev?: NoteState }): void {
  if (!/\.(md|markdown)$/i.test(ev.path)) return;
  if (selfWrites.has(ev.path)) return;
  clearTimeout(timers.get(ev.path));
  const t = setTimeout(() => {
    timers.delete(ev.path);
    void handle(ev).catch((e) => console.error('[workflows]', e));
  }, DEBOUNCE_MS);
  t.unref();
  timers.set(ev.path, t);
}

export async function handle(ev: { type: 'created' | 'modified'; path: string; prev?: NoteState }): Promise<number> {
  const all = (await listWorkflows()).filter((w) => w.workflow?.enabled && w.workflow.trigger.type !== 'manual');
  if (!all.length) return 0;
  const rec = nova.get(ev.path);
  if (!rec) return 0;
  const event: WorkflowEvent = { type: ev.type, path: ev.path, prev: ev.prev, next: { tags: rec.tags, props: rec.props } };
  const e = await env();
  let made = 0;
  for (const { workflow: wf } of all) {
    if (!wf || !matchesTrigger(wf, event)) continue;
    const plan = await planWorkflow(wf, ev.path, e);
    if (!plan.matched) continue;
    if (!planHasWrites(plan)) {
      if (plan.operations.some((o) => o.kind === 'notice')) await withLock(async () => void (await record(wf, 'notice', await applyPlans([plan]))));
      continue;
    }
    await withLock(async () => {
      const pending = (await readState()).filter((p) => !(p.workflowId === wf.id && p.path === ev.path));
      pending.push({ id: rid(), at: Date.now(), workflowId: wf.id, revision: wf.revision, name: wf.name, path: ev.path, trigger: wf.trigger.type, plan, digest: digest([plan]) });
      await writeState(pending.slice(-MAX_PENDING));
    });
    made++;
  }
  if (made) broadcast({ type: 'workflow', event: 'proposals' });
  return made;
}

export function stateOf(p: { tags: string[]; props: Record<string, unknown> } | undefined): NoteState | undefined {
  return p ? { tags: [...p.tags], props: { ...p.props } } : undefined;
}
export const MAX_CONTENT_BYTES = MAX_CONTENT;
