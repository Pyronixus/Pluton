import { beforeEach, describe, expect, it, vi } from 'vitest';

const writes: { path: string; content: string; done: () => void; fail: (e: Error) => void }[] = [];
const files: Record<string, string> = {};
let auto = true; // resolve writes immediately unless a test wants to control them

vi.mock('../src/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/api')>();
  return {
    ...actual,
    api: {
      ...actual.api,
      read: vi.fn(async (p: string) => ({ content: files[p] ?? '' })),
      write: vi.fn(
        (path: string, content: string) =>
          new Promise<void>((resolve, reject) => {
            const rec = { path, content, done: () => { files[path] = content; resolve(); }, fail: (e: Error) => reject(e) };
            writes.push(rec);
            if (auto) rec.done();
          }),
      ),
    },
  };
});

import { useStore } from '../src/lib/store';
import { api } from '../src/lib/api';

const st = () => useStore.getState();
const tick = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  writes.length = 0;
  for (const k of Object.keys(files)) delete files[k];
  auto = true;
  (api.write as any).mockClear();
  useStore.setState({
    tree: null, tabs: [{ path: 'A.md', title: 'A.md' }, { path: 'B.md', title: 'B.md' }], activePath: 'A.md', content: 'a0', dirty: false,
    splitPath: 'B.md', splitContent: 'b0', splitDirty: false, splitDirection: 'right', focusedPane: 'main',
    notify: vi.fn(),
  } as any);
  files['A.md'] = 'a0';
  files['B.md'] = 'b0';
});

describe('save race: text typed while a write is in flight is never lost', () => {
  it('main: stays dirty and is written by the next save', async () => {
    auto = false;
    st().setContent('a1');
    const first = st().save();
    await tick();
    st().setContent('a12'); // typed during the in-flight write
    writes[0].done();
    await first;
    expect(st().dirty).toBe(true); // the old behaviour wrongly cleared this
    const second = st().save();
    await tick();
    writes[1].done();
    await second;
    expect(files['A.md']).toBe('a12');
    expect(st().dirty).toBe(false);
  });
  it('split: same guarantee', async () => {
    auto = false;
    st().setSplitContent('b1');
    const first = st().saveSplit();
    await tick();
    st().setSplitContent('b12');
    writes[0].done();
    await first;
    expect(st().splitDirty).toBe(true);
    const second = st().saveSplit();
    await tick();
    writes[1].done();
    await second;
    expect(files['B.md']).toBe('b12');
    expect(st().splitDirty).toBe(false);
  });
});

describe('writes are serialized per path and de-duplicated', () => {
  it('a newer write never lands before an older one', async () => {
    auto = false;
    st().setContent('v1');
    const p1 = st().save();
    await tick();
    st().setContent('v2');
    const p2 = st().save();
    await tick();
    expect(writes).toHaveLength(1); // v2 waits for v1
    writes[0].done();
    await tick();
    expect(writes).toHaveLength(2);
    writes[1].done();
    await Promise.all([p1, p2]);
    expect(writes.map((w) => w.content)).toEqual(['v1', 'v2']);
    expect(files['A.md']).toBe('v2');
  });
  it('an identical write already in flight is not repeated (two editors on one note)', async () => {
    auto = false;
    useStore.setState({ splitPath: 'A.md', splitContent: 'a0' } as any);
    st().setContent('shared');
    const a = st().save();
    const b = st().saveSplit(); // delegates to the single writer
    await tick();
    writes[0].done();
    await Promise.all([a, b]);
    expect(writes).toHaveLength(1);
  });
  it('different paths are independent', async () => {
    auto = false;
    st().setContent('x');
    st().setSplitContent('y');
    const all = st().saveAll();
    await tick();
    expect(writes.map((w) => w.path).sort()).toEqual(['A.md', 'B.md']); // both in flight at once
    writes.forEach((w) => w.done());
    await all;
    expect(st().dirty || st().splitDirty).toBe(false);
  });
});

describe('one document per path (same note in both panes)', () => {
  beforeEach(() => useStore.setState({ splitPath: 'A.md', splitContent: 'a0' } as any));
  it('an edit in either pane is mirrored and marks both dirty', () => {
    st().setContent('main edit');
    expect(st().splitContent).toBe('main edit');
    expect(st().splitDirty).toBe(true);
    st().setSplitContent('side edit');
    expect(st().content).toBe('side edit');
    expect(st().dirty).toBe(true);
  });
  it('saving from either pane clears both and writes once', async () => {
    st().setSplitContent('x');
    await st().saveSplit();
    expect(api.write).toHaveBeenCalledTimes(1);
    expect(st().dirty).toBe(false);
    expect(st().splitDirty).toBe(false);
  });
  it('different notes do not mirror', () => {
    useStore.setState({ splitPath: 'B.md', splitContent: 'b0' } as any);
    st().setContent('only A');
    expect(st().splitContent).toBe('b0');
    expect(st().splitDirty).toBe(false);
  });
});

describe('flushing before the document changes', () => {
  it('closeSplit saves pending side edits first', async () => {
    st().setSplitContent('pending');
    await st().closeSplit();
    expect(files['B.md']).toBe('pending');
    expect(st().splitPath).toBeNull();
    expect(st().splitDirty).toBe(false);
  });
  it('openToSide saves the old side document before replacing it', async () => {
    files['C.md'] = 'c0';
    st().setSplitContent('b-edited');
    await st().openToSide('C.md');
    expect(files['B.md']).toBe('b-edited');
    expect(st().splitPath).toBe('C.md');
    expect(st().splitContent).toBe('c0');
  });
  it('openFile saves both documents; opening the split note in main mirrors the saved text', async () => {
    st().setContent('a-edited');
    st().setSplitContent('b-edited');
    await st().openFile('B.md');
    expect(files['A.md']).toBe('a-edited');
    expect(files['B.md']).toBe('b-edited');
    expect(st().activePath).toBe('B.md');
    expect(st().content).toBe('b-edited');
    expect(st().splitDirty).toBe(false);
  });
  it('swapSplit saves everything, exchanges the notes, and loses nothing', async () => {
    st().setContent('a-edited');
    st().setSplitContent('b-edited');
    await st().swapSplit();
    expect(st().activePath).toBe('B.md');
    expect(st().content).toBe('b-edited');
    expect(st().splitPath).toBe('A.md');
    expect(st().splitContent).toBe('a-edited');
    expect(files).toMatchObject({ 'A.md': 'a-edited', 'B.md': 'b-edited' });
  });
});

describe('hydrate never overwrites a document with unsaved edits', () => {
  it('keeps dirty main and dirty split content, refreshes clean ones', async () => {
    files['A.md'] = 'remote A';
    files['B.md'] = 'remote B';
    st().setContent('local A');
    await st().hydrate();
    expect(st().content).toBe('local A');
    expect(st().splitContent).toBe('remote B'); // clean → refreshed
    st().setSplitContent('local B');
    useStore.setState({ dirty: false } as any);
    await st().hydrate();
    expect(st().content).toBe('remote A');
    expect(st().splitContent).toBe('local B');
  });
});

describe('failed writes keep the document dirty', () => {
  it('reports the error and leaves the edit pending', async () => {
    auto = false;
    st().setContent('will fail');
    const p = st().save();
    await tick();
    writes[0].fail(new Error('disk'));
    await p;
    expect(st().dirty).toBe(true);
    expect(st().notify).toHaveBeenCalled();
  });
});
