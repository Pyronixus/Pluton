import { describe, expect, it } from 'vitest';
import type { Workflow } from '@pluton/nova-core';
import { diffWorkflows } from '../src/lib/wfDiff';
import { en } from '../src/lib/locales/en';
import { de } from '../src/lib/locales/de';
import { es } from '../src/lib/locales/es';
import { fr } from '../src/lib/locales/fr';
import { it as itL } from '../src/lib/locales/it';
import { pt } from '../src/lib/locales/pt';

const wf = (o: Partial<Workflow> = {}): Workflow => ({ schema: 1, id: 'w', name: 'W', enabled: true, revision: 3, trigger: { type: 'manual' }, conditions: [], actions: [{ type: 'add-tag', tag: 'a' }], ...o }) as Workflow;

describe('diffWorkflows (what restoring one revision over another changes)', () => {
  it('is empty for identical content, and ignores revision, id and the enabled flag', () => {
    expect(diffWorkflows(wf(), wf({ revision: 9, enabled: false }))).toEqual([]);
  });

  it('reports scalar changes as before/after, treating a missing description as empty', () => {
    expect(diffWorkflows(wf({ name: 'New' }), wf({ name: 'Old' }))).toEqual([{ field: 'name', before: 'New', after: 'Old' }]);
    expect(diffWorkflows(wf(), wf({ description: 'why' }))).toEqual([{ field: 'description', before: '', after: 'why' }]);
    expect(diffWorkflows(wf({ description: '' }), wf())).toEqual([]);
  });

  it('describes trigger changes, including parameters, with the supplied labels', () => {
    const label = (k: string, t: string) => `${k}:${t}`;
    const d = diffWorkflows(wf({ trigger: { type: 'note-created', folder: 'Inbox' } as never }), wf(), label);
    expect(d).toEqual([{ field: 'trigger', before: 'trig:note-created {"folder":"Inbox"}', after: 'trig:manual' }]);
  });

  it('lists removed and added items of conditions and actions (multiset, key order irrelevant)', () => {
    const cur = wf({ actions: [{ type: 'add-tag', tag: 'a' }, { type: 'notice', message: 'hi' }] as never });
    const old = wf({ actions: [{ tag: 'a', type: 'add-tag' }, { type: 'add-tag', tag: 'b' }] as never });
    expect(diffWorkflows(cur, old)).toEqual([{ field: 'actions', removed: ['notice {"message":"hi"}'], added: ['add-tag {"tag":"b"}'], reordered: false }]);
    const withCond = wf({ conditions: [{ type: 'has-tag', tag: 'x' }] as never });
    expect(diffWorkflows(withCond, wf())).toEqual([{ field: 'conditions', removed: ['has-tag {"tag":"x"}'], added: [], reordered: false }]);
  });

  it('counts duplicates and flags a pure reordering', () => {
    const a = { type: 'add-tag', tag: 'a' }; const b = { type: 'add-tag', tag: 'b' };
    expect(diffWorkflows(wf({ actions: [a, a] as never }), wf({ actions: [a] as never }))).toEqual([{ field: 'actions', removed: ['add-tag {"tag":"a"}'], added: [], reordered: false }]);
    expect(diffWorkflows(wf({ actions: [a, b] as never }), wf({ actions: [b, a] as never }))).toEqual([{ field: 'actions', removed: [], added: [], reordered: true }]);
  });
});

describe('revision UI strings', () => {
  const cats = { en, fr, de, es, it: itL, pt } as const;
  it('every language defines every wf.ver.* key with the same placeholders as English', () => {
    const keys = Object.keys(en).filter((k) => k === 'wf.versions' || k.startsWith('wf.ver.'));
    expect(keys.length).toBeGreaterThanOrEqual(28);
    const ph = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join();
    for (const [lang, cat] of Object.entries(cats)) for (const k of keys) {
      const v = (cat as Record<string, string>)[k];
      expect(v, `${lang} ${k}`).toBeTruthy();
      expect(ph(v), `${lang} ${k}`).toBe(ph((en as Record<string, string>)[k]));
    }
  });
});
