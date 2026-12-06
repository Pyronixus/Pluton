import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTranslator, type Locale } from '../src/lib/i18nCore';
import { en } from '../src/lib/locales/en';
import { fr } from '../src/lib/locales/fr';
import { de } from '../src/lib/locales/de';
import { diagnosticText, reasonText, typeLabel } from '../src/components/RelationsPanel';
import { formatCell } from '../src/components/TableView';
import { TABLE_PATH, GRAPH_PATH, isViewPath, useStore } from '../src/lib/store';
import { pathToUrl, urlToPath } from '../src/lib/urlsync';

const mk = (l: Locale) => createTranslator({ en, fr, de } as any, l);

describe('Relations panel text helpers', () => {
  it('localizes built-in relation types and keeps custom ones as written', () => {
    expect(typeLabel(mk('fr'), 'parent')).toBe('Parent');
    expect(typeLabel(mk('fr'), 'depends-on')).toBe('Dépend de');
    expect(typeLabel(mk('de'), 'child')).toBe('Untergeordnet');
    expect(typeLabel(mk('fr'), 'mentors')).toBe('mentors');
  });
  it('renders every reason code in the active language', () => {
    expect(reasonText(mk('en'), { code: 'shared-tags', tags: ['a', 'b'] })).toBe('Shared tags: #a #b');
    expect(reasonText(mk('fr'), { code: 'mentions-title' })).toBe('Mentionne le titre de cette note');
    expect(reasonText(mk('en'), { code: 'two-hops', via: ['x/Hub.md', 'y/Other.md'] })).toBe('Linked through Hub, Other');
    expect(reasonText(mk('en'), { code: 'shares-relation', type: 'parent', via: 'P/Proj.md' })).toBe('Same “Parent” target: Proj');
  });
  it('localizes diagnostics by code and falls back to the core message for unknown codes', () => {
    const d = { code: 'unresolved-relation', path: 'a.md', key: 'parent', target: 'Ghost', message: 'raw' } as const;
    expect(diagnosticText(mk('en'), d)).toBe('“parent” points to a missing note: Ghost');
    expect(diagnosticText(mk('fr'), d)).toContain('introuvable');
    expect(diagnosticText(mk('en'), { code: 'config-invalid', path: 'x', message: 'raw msg' } as any)).toBe('raw msg');
  });
});

describe('Table cell formatting', () => {
  it('formats tags, lists, booleans, empties', () => {
    expect(formatCell('tags', ['a', 'b'], 'en')).toBe('#a #b');
    expect(formatCell('x', ['a', 'b'], 'en')).toBe('a, b');
    expect(formatCell('done', true, 'en')).toBe('✓');
    expect(formatCell('done', false, 'en')).toBe('✗');
    expect(formatCell('x', undefined, 'en')).toBe('');
    expect(formatCell('n', 0, 'en')).toBe('0');
  });
  it('formats mtime with the locale, accepting seconds or milliseconds', () => {
    const ms = Date.UTC(2026, 0, 15, 12, 0);
    expect(formatCell('mtime', ms, 'en')).toBe(formatCell('mtime', ms / 1000, 'en'));
    expect(formatCell('mtime', ms, 'en')).toMatch(/2026/);
    expect(formatCell('mtime', ms, 'fr')).not.toBe(formatCell('mtime', ms, 'en'));
    expect(formatCell('mtime', 0, 'en')).toBe('0');
  });
});

describe('Table view routing', () => {
  it('is a view path and round-trips through the URL', () => {
    expect(isViewPath(TABLE_PATH)).toBe(true);
    expect(isViewPath(GRAPH_PATH)).toBe(true);
    expect(isViewPath('Note.md')).toBe(false);
    expect(pathToUrl(TABLE_PATH)).toBe('/table');
    expect(urlToPath('/table')).toBe(TABLE_PATH);
    expect(urlToPath('/graph')).toBe(GRAPH_PATH);
  });
});

describe('swapSplit', () => {
  const calls: string[] = [];
  beforeEach(() => {
    calls.length = 0;
    useStore.setState({
      activePath: 'Main.md',
      splitPath: 'Side.md',
      splitDirection: 'down',
      dirty: false,
      saveAll: vi.fn(async () => void calls.push('saveAll')),
      openFile: vi.fn(async (p: string) => void calls.push(`open:${p}`)),
      openToSide: vi.fn(async (p: string, d?: string) => void calls.push(`side:${p}:${d}`)),
    } as any);
  });
  it('makes the side note the main one and moves the previous main note to the side, keeping the direction', async () => {
    await useStore.getState().swapSplit();
    expect(calls).toEqual(['saveAll', 'open:Side.md', 'side:Main.md:down']);
  });
  it('saves both panes before swapping', async () => {
    useStore.setState({ dirty: true } as any);
    await useStore.getState().swapSplit();
    expect(calls).toEqual(['saveAll', 'open:Side.md', 'side:Main.md:down']);
  });
  it('does nothing without a split, without an active note, or on view tabs / non-markdown files', async () => {
    for (const patch of [{ splitPath: null }, { activePath: null }, { activePath: TABLE_PATH }, { activePath: GRAPH_PATH }, { activePath: 'a.canvas' }]) {
      calls.length = 0;
      useStore.setState(patch as any);
      await useStore.getState().swapSplit();
      expect(calls, JSON.stringify(patch)).toEqual([]);
      useStore.setState({ activePath: 'Main.md', splitPath: 'Side.md' } as any);
    }
  });
});
