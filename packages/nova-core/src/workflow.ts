import type { NovaIndex } from './index-engine.js';
import { addRelatedLink, addRelation, addTag, appendText, previewChange, removeTag, setProperty, type ChangePreview, type EditResult } from './edit.js';
import { baseName, stripNoteExt } from './text.js';

/**
 * Declarative workflows (`.pluton/workflows/<id>.json`, schema 1).
 * Pure and deterministic: validation, trigger matching, condition evaluation and PLANNING.
 * Nothing here writes a file — the host previews the plan, asks the user, then applies it.
 */
export const WORKFLOW_SCHEMA = 1;
export const WORKFLOW_ID_RE = /^[a-z0-9][a-z0-9-]{0,59}$/;

export type Risk = 'none' | 'modify' | 'create' | 'destructive';

export interface ParamSpec {
  name: string;
  type: 'string' | 'number' | 'boolean' | 'text' | 'tag' | 'folder' | 'path' | 'relation';
  required?: boolean;
  max?: number;
  min?: number;
  default?: string | number | boolean;
}

export interface NoteState {
  tags: string[];
  props: Record<string, unknown>;
}
export interface WorkflowEvent {
  type: 'created' | 'modified' | 'deleted' | 'manual';
  path: string;
  prev?: NoteState;
  next?: NoteState;
}

export interface Workflow {
  schema: 1;
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  /** Incremented by the host on each save. */
  revision: number;
  trigger: { type: string; [k: string]: unknown };
  conditions: Condition[];
  actions: { type: string; [k: string]: unknown }[];
}
export type Condition = { type: string; [k: string]: unknown };

export interface ValidationError {
  path: string;
  message: string;
}

/** ---- Registries (extensible: add an entry, it is validated, described and planned) ---- */

export interface TriggerDef {
  type: string;
  params: ParamSpec[];
  matches(params: Record<string, unknown>, ev: WorkflowEvent): boolean;
}
export interface NoteCtx {
  path: string;
  title: string;
  tags: string[];
  props: Record<string, unknown>;
  words: number;
  backlinks: number;
  outgoing: number;
  /** -1 when unknown */
  ageDays: number;
  relationTypes: string[];
}
export interface ConditionDef {
  type: string;
  params: ParamSpec[];
  test(params: Record<string, any>, n: NoteCtx): boolean;
}

export interface ActionCtx {
  path: string;
  title: string;
  now: Date;
  /** `{{title}}`, `{{path}}`, `{{date}}`, `{{datetime}}` */
  fill(s: string): string;
  exists(path: string): boolean;
}
export type ActionOutcome =
  | { kind: 'content'; result: EditResult }
  | { kind: 'create'; path: string; content: string }
  | { kind: 'notice'; message: string };
export interface ActionDef {
  type: string;
  risk: Risk;
  params: ParamSpec[];
  run(params: Record<string, any>, content: string, ctx: ActionCtx): ActionOutcome;
}

const pv = (v: unknown) => JSON.stringify(v ?? null);
const lc = (v: unknown) => String(v ?? '').toLowerCase();
const inFolder = (p: string, folder: unknown) => {
  const f = String(folder ?? '').replace(/^\/+|\/+$/g, '');
  return !f || p === f || p.startsWith(f + '/');
};
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined ? [] : [v]);

export const TRIGGERS: Record<string, TriggerDef> = Object.fromEntries(
  (
    [
      { type: 'manual', params: [], matches: (_p, ev) => ev.type === 'manual' },
      { type: 'note-created', params: [{ name: 'folder', type: 'folder' }], matches: (p, ev) => ev.type === 'created' && inFolder(ev.path, p.folder) },
      { type: 'note-modified', params: [{ name: 'folder', type: 'folder' }], matches: (p, ev) => ev.type === 'modified' && inFolder(ev.path, p.folder) },
      {
        type: 'tag-added',
        params: [{ name: 'tag', type: 'tag', required: true }],
        matches: (p, ev) => (ev.type === 'modified' || ev.type === 'created') && !!ev.next?.tags.includes(String(p.tag)) && !ev.prev?.tags.includes(String(p.tag)),
      },
      {
        type: 'property-changed',
        params: [{ name: 'key', type: 'string', required: true, max: 80 }],
        matches: (p, ev) => ev.type === 'modified' && pv(ev.prev?.props[String(p.key)]) !== pv(ev.next?.props[String(p.key)]),
      },
    ] as TriggerDef[]
  ).map((t) => [t.type, t]),
);

export const CONDITIONS: Record<string, ConditionDef> = Object.fromEntries(
  (
    [
      { type: 'has-tag', params: [{ name: 'tag', type: 'tag', required: true }], test: (p, n) => n.tags.includes(p.tag) },
      { type: 'missing-tag', params: [{ name: 'tag', type: 'tag', required: true }], test: (p, n) => !n.tags.includes(p.tag) },
      { type: 'in-folder', params: [{ name: 'folder', type: 'folder', required: true }], test: (p, n) => inFolder(n.path, p.folder) },
      { type: 'path-glob', params: [{ name: 'pattern', type: 'string', required: true, max: 200 }], test: (p, n) => globRe(p.pattern).test(n.path) },
      { type: 'title-contains', params: [{ name: 'text', type: 'string', required: true, max: 200 }], test: (p, n) => lc(n.title).includes(lc(p.text)) },
      { type: 'prop-exists', params: [{ name: 'key', type: 'string', required: true, max: 80 }], test: (p, n) => n.props[p.key] !== undefined && n.props[p.key] !== '' },
      { type: 'prop-missing', params: [{ name: 'key', type: 'string', required: true, max: 80 }], test: (p, n) => n.props[p.key] === undefined || n.props[p.key] === '' },
      {
        type: 'prop-equals',
        params: [{ name: 'key', type: 'string', required: true, max: 80 }, { name: 'value', type: 'string', required: true, max: 200 }],
        test: (p, n) => arr(n.props[p.key]).some((x) => lc(x) === lc(p.value)),
      },
      { type: 'is-orphan', params: [], test: (_p, n) => n.backlinks === 0 && n.outgoing === 0 },
      { type: 'backlinks-at-least', params: [{ name: 'count', type: 'number', required: true, min: 0, max: 100000 }], test: (p, n) => n.backlinks >= p.count },
      { type: 'older-than-days', params: [{ name: 'days', type: 'number', required: true, min: 1, max: 36500 }], test: (p, n) => n.ageDays >= 0 && n.ageDays >= p.days },
      { type: 'words-at-least', params: [{ name: 'count', type: 'number', required: true, min: 0, max: 10_000_000 }], test: (p, n) => n.words >= p.count },
      { type: 'words-at-most', params: [{ name: 'count', type: 'number', required: true, min: 0, max: 10_000_000 }], test: (p, n) => n.words <= p.count },
      { type: 'has-relation', params: [{ name: 'relation', type: 'relation', required: true }], test: (p, n) => n.relationTypes.includes(p.relation) },
    ] as ConditionDef[]
  ).map((c) => [c.type, c]),
);

const GROUPS = new Set(['all', 'any', 'not']);

const vars = (s: string, ctx: ActionCtx) => ctx.fill(s);

export const ACTIONS: Record<string, ActionDef> = Object.fromEntries(
  (
    [
      { type: 'add-tag', risk: 'modify', params: [{ name: 'tag', type: 'tag', required: true }], run: (p, c) => ({ kind: 'content', result: addTag(c, p.tag) }) },
      { type: 'remove-tag', risk: 'modify', params: [{ name: 'tag', type: 'tag', required: true }], run: (p, c) => ({ kind: 'content', result: removeTag(c, p.tag) }) },
      {
        type: 'set-property',
        risk: 'modify',
        params: [{ name: 'key', type: 'string', required: true, max: 80 }, { name: 'value', type: 'string', required: true, max: 500 }, { name: 'overwrite', type: 'boolean', default: false }],
        run: (p, c, x) => ({ kind: 'content', result: setProperty(c, p.key, vars(p.value, x), { overwrite: p.overwrite === true }) }),
      },
      {
        type: 'add-relation',
        risk: 'modify',
        params: [{ name: 'relation', type: 'relation', required: true }, { name: 'target', type: 'string', required: true, max: 300 }],
        run: (p, c, x) => ({ kind: 'content', result: addRelation(c, p.relation, vars(p.target, x)) }),
      },
      {
        type: 'add-link',
        risk: 'modify',
        params: [{ name: 'target', type: 'string', required: true, max: 300 }],
        run: (p, c, x) => ({ kind: 'content', result: { ok: true, content: addRelatedLink(c, vars(p.target, x)), changed: addRelatedLink(c, vars(p.target, x)) !== c } }),
      },
      { type: 'append-text', risk: 'modify', params: [{ name: 'text', type: 'text', required: true, max: 5000 }], run: (p, c, x) => ({ kind: 'content', result: appendText(c, vars(p.text, x)) }) },
      {
        type: 'create-note',
        risk: 'create',
        params: [{ name: 'path', type: 'path', required: true, max: 300 }, { name: 'content', type: 'text', max: 20000 }],
        run: (p, _c, x) => ({ kind: 'create', path: vars(p.path, x), content: vars(String(p.content ?? ''), x) }),
      },
      { type: 'notice', risk: 'none', params: [{ name: 'message', type: 'string', required: true, max: 300 }], run: (p, _c, x) => ({ kind: 'notice', message: vars(p.message, x) }) },
    ] as ActionDef[]
  ).map((a) => [a.type, a]),
);

/** Anchored glob → RegExp (`*` within a folder, `**` across folders, `?` one char). No user regex: no ReDoS. */
export function globRe(pattern: string): RegExp {
  let re = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '*') {
      if (pattern[i + 1] === '*') {
        re += '.*';
        i++;
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`, 'i');
}

/** ---- Validation ---- */

const MAX_ACTIONS = 10;
const MAX_CONDITIONS = 20;
const MAX_DEPTH = 3;
const safeRel = (s: string) => !!s && !s.startsWith('/') && !/(^|\/)\.\.?(\/|$)/.test(s) && !/(^|\/)\./.test(s) && !/[\\\0]/.test(s) && !/^[a-z]:/i.test(s);

function checkParams(specs: ParamSpec[], o: Record<string, unknown>, at: string, errs: ValidationError[], extra: string[]) {
  const known = new Set([...specs.map((s) => s.name), ...extra]);
  for (const k of Object.keys(o)) if (!known.has(k)) errs.push({ path: `${at}.${k}`, message: 'unknown parameter' });
  for (const s of specs) {
    const v = o[s.name];
    if (v === undefined || v === '') {
      if (s.required) errs.push({ path: `${at}.${s.name}`, message: 'required' });
      continue;
    }
    const bad = (m: string) => errs.push({ path: `${at}.${s.name}`, message: m });
    if (s.type === 'number') {
      if (typeof v !== 'number' || !Number.isFinite(v)) bad('must be a number');
      else if ((s.min !== undefined && v < s.min) || (s.max !== undefined && v > s.max)) bad(`must be between ${s.min ?? '-∞'} and ${s.max ?? '∞'}`);
    } else if (s.type === 'boolean') {
      if (typeof v !== 'boolean') bad('must be true or false');
    } else if (typeof v !== 'string') bad('must be text');
    else {
      if (s.max !== undefined && v.length > s.max) bad(`at most ${s.max} characters`);
      if (s.type === 'tag' && (/\s/.test(v) || v.replace(/^#/, '') === '')) bad('invalid tag');
      if (s.type === 'relation' && !/^[a-z][a-z0-9-]*$/.test(v)) bad('invalid relation type');
      if (s.type === 'folder' && v && !safeRel(v.replace(/\/+$/, ''))) bad('must be a relative folder inside the vault');
      if (s.type === 'path' && (!safeRel(v) || !/\.md$/i.test(v))) bad('must be a relative .md path inside the vault');
    }
  }
}

function checkCondition(c: unknown, at: string, errs: ValidationError[], depth: number, count: { n: number }) {
  if (!c || typeof c !== 'object' || Array.isArray(c)) return void errs.push({ path: at, message: 'must be an object' });
  const o = c as Record<string, unknown>;
  const type = String(o.type ?? '');
  if (++count.n > MAX_CONDITIONS) return void errs.push({ path: at, message: `at most ${MAX_CONDITIONS} conditions` });
  if (GROUPS.has(type)) {
    if (depth >= MAX_DEPTH) return void errs.push({ path: at, message: `groups nest at most ${MAX_DEPTH} levels` });
    if (!Array.isArray(o.conditions) || !o.conditions.length) return void errs.push({ path: `${at}.conditions`, message: 'required (non-empty list)' });
    for (const k of Object.keys(o)) if (k !== 'type' && k !== 'conditions') errs.push({ path: `${at}.${k}`, message: 'unknown parameter' });
    o.conditions.forEach((x, i) => checkCondition(x, `${at}.conditions[${i}]`, errs, depth + 1, count));
    return;
  }
  const def = CONDITIONS[type];
  if (!def) return void errs.push({ path: `${at}.type`, message: `unknown condition "${type}"` });
  checkParams(def.params, o, at, errs, ['type']);
}

export type ValidateResult = { ok: true; workflow: Workflow } | { ok: false; errors: ValidationError[] };

/** Validate a parsed JSON document. Never throws; unknown or destructive actions are refused. */
export function validateWorkflow(raw: unknown, opts: { id?: string } = {}): ValidateResult {
  const errs: ValidationError[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, errors: [{ path: '', message: 'must be a JSON object' }] };
  const o = raw as Record<string, any>;
  if (o.schema !== WORKFLOW_SCHEMA) errs.push({ path: 'schema', message: o.schema > WORKFLOW_SCHEMA ? 'written by a newer Pluton (unsupported schema)' : `must be ${WORKFLOW_SCHEMA}` });
  if (typeof o.id !== 'string' || !WORKFLOW_ID_RE.test(o.id)) errs.push({ path: 'id', message: 'lowercase letters, digits and dashes (max 60)' });
  else if (opts.id && o.id !== opts.id) errs.push({ path: 'id', message: `must match the file name "${opts.id}"` });
  if (typeof o.name !== 'string' || !o.name.trim() || o.name.length > 120) errs.push({ path: 'name', message: 'required (max 120 characters)' });
  if (o.description !== undefined && (typeof o.description !== 'string' || o.description.length > 2000)) errs.push({ path: 'description', message: 'max 2000 characters' });
  if (o.enabled !== undefined && typeof o.enabled !== 'boolean') errs.push({ path: 'enabled', message: 'must be true or false' });
  if (o.revision !== undefined && (!Number.isInteger(o.revision) || o.revision < 0)) errs.push({ path: 'revision', message: 'must be a non-negative integer' });

  const t = o.trigger;
  if (!t || typeof t !== 'object') errs.push({ path: 'trigger', message: 'required' });
  else {
    const def = TRIGGERS[String(t.type)];
    if (!def) errs.push({ path: 'trigger.type', message: `unknown trigger "${t.type}"` });
    else checkParams(def.params, t, 'trigger', errs, ['type']);
  }
  const conds = o.conditions ?? [];
  if (!Array.isArray(conds)) errs.push({ path: 'conditions', message: 'must be a list' });
  else {
    const count = { n: 0 };
    conds.forEach((c, i) => checkCondition(c, `conditions[${i}]`, errs, 0, count));
  }
  if (!Array.isArray(o.actions) || !o.actions.length) errs.push({ path: 'actions', message: 'at least one action is required' });
  else if (o.actions.length > MAX_ACTIONS) errs.push({ path: 'actions', message: `at most ${MAX_ACTIONS} actions` });
  else {
    o.actions.forEach((a: any, i: number) => {
      const def = a && typeof a === 'object' ? ACTIONS[String(a.type)] : undefined;
      if (!def) return void errs.push({ path: `actions[${i}].type`, message: `unknown or unavailable action "${a?.type}"` });
      if (def.risk === 'destructive') return void errs.push({ path: `actions[${i}].type`, message: 'destructive actions are not available in workflows' });
      checkParams(def.params, a, `actions[${i}]`, errs, ['type']);
    });
  }
  if (errs.length) return { ok: false, errors: errs };
  return {
    ok: true,
    workflow: {
      schema: 1,
      id: o.id,
      name: o.name.trim(),
      description: o.description ?? '',
      enabled: o.enabled === true,
      revision: o.revision ?? 1,
      trigger: o.trigger,
      conditions: o.conditions ?? [],
      actions: o.actions,
    },
  };
}

/** Description of everything a workflow may use — drives the editor UI and the docs. */
export function workflowCatalog() {
  const d = <T extends { type: string; params: ParamSpec[] }>(m: Record<string, T>) => Object.values(m).map((x) => ({ type: x.type, params: x.params, ...('risk' in x ? { risk: (x as unknown as ActionDef).risk } : {}) }));
  return { schema: WORKFLOW_SCHEMA, triggers: d(TRIGGERS), conditions: d(CONDITIONS), groups: [...GROUPS], actions: d(ACTIONS) };
}

/** ---- Evaluation ---- */

export function noteCtx(index: NovaIndex, path: string, now: number, mtime?: number): NoteCtx | null {
  const r = index.get(path);
  if (!r) return null;
  const m = mtime ?? r.mtime;
  const ms = m > 0 && m < 1e11 ? m * 1000 : m;
  return {
    path,
    title: r.title,
    tags: r.tags,
    props: r.props,
    words: r.words,
    backlinks: index.backlinks(path).length,
    outgoing: index.outgoing(path).length,
    ageDays: m ? Math.max(0, Math.floor((now - ms) / 86_400_000)) : -1,
    relationTypes: [...new Set(r.relations.map((x) => x.type))],
  };
}

export function evalCondition(c: Condition, n: NoteCtx): boolean {
  if (c.type === 'all') return (c.conditions as Condition[]).every((x) => evalCondition(x, n));
  if (c.type === 'any') return (c.conditions as Condition[]).some((x) => evalCondition(x, n));
  if (c.type === 'not') return !(c.conditions as Condition[]).some((x) => evalCondition(x, n));
  return CONDITIONS[c.type]?.test(c, n) ?? false;
}

export function matchesTrigger(wf: Workflow, ev: WorkflowEvent): boolean {
  return wf.enabled && TRIGGERS[wf.trigger.type]?.matches(wf.trigger, ev) === true;
}

/** ---- Planning ---- */

export type Operation =
  | { kind: 'write'; path: string; before: string; after: string; preview: ChangePreview; actions: string[] }
  | { kind: 'create'; path: string; content: string }
  | { kind: 'notice'; message: string; path: string }
  | { kind: 'skip'; path: string; action: string; reason: string };

export interface PlanEnv {
  index: NovaIndex;
  now: Date;
  read(path: string): Promise<string | undefined>;
  exists(path: string): boolean;
  mtime?(path: string): number | undefined;
}

export interface Plan {
  workflowId: string;
  revision: number;
  path: string;
  matched: boolean;
  operations: Operation[];
}

/** A plan has effects only when it would write or create something. */
export const planHasWrites = (p: Plan) => p.operations.some((o) => o.kind === 'write' || o.kind === 'create');

/**
 * Plan one workflow for one note: evaluate conditions, then run every action in memory.
 * Consecutive edits of the same note are merged into a single write operation.
 */
export async function planWorkflow(wf: Workflow, path: string, env: PlanEnv): Promise<Plan> {
  const plan: Plan = { workflowId: wf.id, revision: wf.revision, path, matched: false, operations: [] };
  const n = noteCtx(env.index, path, env.now.getTime(), env.mtime?.(path));
  const original = n ? await env.read(path) : undefined;
  if (!n || original === undefined) return plan;
  if (!wf.conditions.every((c) => evalCondition(c, n))) return plan;
  plan.matched = true;
  const iso = env.now.toISOString();
  const ctx: ActionCtx = {
    path,
    title: n.title || stripNoteExt(baseName(path)),
    now: env.now,
    exists: env.exists,
    fill: (s) => s.replace(/\{\{\s*(title|path|date|datetime)\s*\}\}/g, (_m, k: string) => (k === 'title' ? n.title : k === 'path' ? path : k === 'date' ? iso.slice(0, 10) : iso)),
  };
  let content = original;
  const applied: string[] = [];
  const created = new Set<string>();
  for (const a of wf.actions) {
    const def = ACTIONS[a.type];
    if (!def || def.risk === 'destructive') {
      plan.operations.push({ kind: 'skip', path, action: a.type, reason: 'unavailable' });
      continue;
    }
    const out = def.run(a, content, ctx);
    if (out.kind === 'content') {
      if (!out.result.ok) plan.operations.push({ kind: 'skip', path, action: a.type, reason: out.result.reason });
      else if (!out.result.changed) plan.operations.push({ kind: 'skip', path, action: a.type, reason: 'no-change' });
      else {
        content = out.result.content;
        applied.push(a.type);
      }
    } else if (out.kind === 'create') {
      if (!safeRel(out.path) || !/\.md$/i.test(out.path)) plan.operations.push({ kind: 'skip', path: out.path, action: a.type, reason: 'invalid-path' });
      else if (env.exists(out.path) || created.has(out.path)) plan.operations.push({ kind: 'skip', path: out.path, action: a.type, reason: 'exists' });
      else {
        created.add(out.path);
        plan.operations.push({ kind: 'create', path: out.path, content: out.content });
      }
    } else plan.operations.push({ kind: 'notice', message: out.message, path });
  }
  if (content !== original) plan.operations.unshift({ kind: 'write', path, before: original, after: content, preview: previewChange(original, content), actions: applied });
  return plan;
}

export type WorkflowCatalog = ReturnType<typeof workflowCatalog>;
