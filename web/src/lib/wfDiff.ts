import type { Workflow } from '@pluton/nova-core';

export type WfChange =
  | { field: 'name' | 'description' | 'trigger'; before: string; after: string }
  | { field: 'conditions' | 'actions'; removed: string[]; added: string[]; reordered: boolean };

export type WfLabel = (kind: 'trig' | 'cond' | 'act', type: string) => string;

const stable = (v: unknown): string =>
  JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x as object).sort(([a], [b]) => a.localeCompare(b))) : x));

const item = (kind: 'trig' | 'cond' | 'act', it: { type: string } & Record<string, unknown>, label: WfLabel): string => {
  const { type, ...params } = it;
  return Object.keys(params).length ? `${label(kind, type)} ${stable(params)}` : label(kind, type);
};

/** What restoring `to` over `from` would change. Identity, schema, revision and the enabled flag are not part of the content. */
export function diffWorkflows(from: Workflow, to: Workflow, label: WfLabel = (_k, t) => t): WfChange[] {
  const out: WfChange[] = [];
  if (from.name !== to.name) out.push({ field: 'name', before: from.name, after: to.name });
  if ((from.description ?? '') !== (to.description ?? '')) out.push({ field: 'description', before: from.description ?? '', after: to.description ?? '' });
  const t = (w: Workflow) => item('trig', w.trigger as never, label);
  if (stable(from.trigger) !== stable(to.trigger)) out.push({ field: 'trigger', before: t(from), after: t(to) });
  for (const [field, kind] of [['conditions', 'cond'], ['actions', 'act']] as const) {
    const a = (from[field] as never[]).map((x) => ({ key: stable(x), text: item(kind, x, label) }));
    const b = (to[field] as never[]).map((x) => ({ key: stable(x), text: item(kind, x, label) }));
    if (a.map((x) => x.key).join('\n') === b.map((x) => x.key).join('\n')) continue;
    const left = new Map<string, number>();
    for (const x of b) left.set(x.key, (left.get(x.key) ?? 0) + 1);
    const removed: string[] = [];
    for (const x of a) { const n = left.get(x.key) ?? 0; if (n > 0) left.set(x.key, n - 1); else removed.push(x.text); }
    const rest = new Map<string, number>();
    for (const x of a) rest.set(x.key, (rest.get(x.key) ?? 0) + 1);
    const added: string[] = [];
    for (const x of b) { const n = rest.get(x.key) ?? 0; if (n > 0) rest.set(x.key, n - 1); else added.push(x.text); }
    out.push({ field, removed, added, reordered: removed.length === 0 && added.length === 0 });
  }
  return out;
}
