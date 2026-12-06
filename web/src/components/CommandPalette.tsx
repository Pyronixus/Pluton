import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../lib/store';
import { api, type TreeNode } from '../lib/api';
import { fuzzySearch, prepareQuery } from '../lib/fuzzy';
import { formatCombo, SHORTCUTS, shortcutHint } from '../lib/shortcuts';
import { useTheme } from '../lib/theme';
import { downloadVault } from '../lib/backup';

interface Item {
  id: string;
  title: string;
  hint?: string;
  kind: 'command' | 'file' | 'create';
  path?: string;
  run: () => void;
}

interface FileEntry {
  path: string;
  title: string;
}

const MAX_ITEMS = 40;
const st = () => useStore.getState();

function flatten(root: TreeNode | null): FileEntry[] {
  const out: FileEntry[] = [];
  const stack: TreeNode[] = root ? [...(root.children ?? [])] : [];
  while (stack.length) {
    const n = stack.pop()!;
    if (n.type === 'file') {
      if (/\.(md|markdown)$/i.test(n.name)) out.push({ path: n.path, title: n.name.replace(/\.(md|markdown)$/i, '') });
    } else if (n.children) stack.push(...n.children);
  }
  return out.sort((a, b) => a.title.localeCompare(b.title));
}

const EXTRA_COMMANDS: Pick<Item, 'id' | 'title' | 'hint' | 'run'>[] = [
  { id: 'new-canvas', title: 'New canvas', run: () => void st().newCanvas() },
  {
    id: 'bookmark',
    title: 'Bookmark current file',
    run: () => {
      const p = st().activePath;
      if (p) st().toggleBookmark(p);
    },
  },
  {
    id: 'split',
    title: 'Open current file to the right',
    run: () => {
      const p = st().activePath;
      if (p) st().openToSide(p);
    },
  },
  { id: 'bookmarks', title: 'Open bookmarks & recent', run: () => st().setLeftPanel('bookmarks') },
  { id: 'settings', title: 'Open settings', run: () => st().setSettings(true) },
  {
    id: 'export',
    title: 'Export vault backup (.zip, works offline)',
    run: async () => {
      try {
        const r = await downloadVault();
        st().notify(`Exported ${r.count} notes${r.missing ? ` (${r.missing} not downloaded yet)` : ''}`, 5000);
      } catch {
        st().notify('Export failed');
      }
    },
  },
  { id: 'import', title: 'Import notes or backup…', run: () => st().setSettings(true) },
  { id: 'trash', title: 'Open trash', run: () => st().setTrash(true) },
  { id: 'theme', title: 'Switch theme', run: () => useTheme.getState().cycle() },
  {
    id: 'reindex',
    title: 'Rebuild search index (server)',
    run: async () => {
      st().notify('Rebuilding search index…', 0);
      try {
        await api.reindex();
        st().notify('Search index rebuilt');
      } catch {
        st().notify('Failed to rebuild search index');
      }
    },
  },
];

const COMMANDS: Item[] = [
  ...SHORTCUTS.map((s) => ({
    id: `c:${s.id}`,
    title: s.title,
    hint: shortcutHint(s),
    kind: 'command' as const,
    run: s.run,
  })),
  ...EXTRA_COMMANDS.map((c) => ({ ...c, id: `c:${c.id}`, kind: 'command' as const })),
];

function sanitizeName(q: string): string {
  return q
    .trim()
    .replace(/^\/+/, '')
    .replace(/[\\:*?"<>|]/g, '')
    .replace(/\.md$/i, '');
}

export default function CommandPalette() {
  const open = useStore((s) => s.paletteOpen);
  return open ? <PaletteBody /> : null;
}

function PaletteBody() {
  const mode = useStore((s) => s.paletteMode);
  const setOpen = useStore((s) => s.setPalette);
  const tree = useStore((s) => s.tree);
  const recent = useStore((s) => s.recent);
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const dq = useDeferredValue(q);

  const files = useMemo(() => flatten(tree), [tree]);

  const items = useMemo<Item[]>(() => {
    const isCmd = mode === 'commands' || dq.startsWith('>');
    const term = dq.replace(/^>/, '').trim();
    const toFile = (f: FileEntry): Item => ({
      id: `f:${f.path}`,
      title: f.title,
      hint: f.path.includes('/') ? f.path : undefined,
      kind: 'file',
      path: f.path,
      run: () => void st().openFile(f.path),
    });
    if (!term) {
      if (isCmd) return COMMANDS;
      const byPath = new Map(files.map((f) => [f.path, f]));
      const rec = recent.map((p) => byPath.get(p)).filter((f): f is FileEntry => !!f);
      const recSet = new Set(rec.map((f) => f.path));
      return [...rec, ...files.filter((f) => !recSet.has(f.path))].slice(0, MAX_ITEMS).map(toFile);
    }
    const pq = prepareQuery(term);
    const scored: { item: Item; score: number }[] = [];
    if (mode !== 'files') {
      for (const c of COMMANDS) {
        const m = fuzzySearch(pq, c.title);
        if (m) scored.push({ item: c, score: m.score - (isCmd ? 0 : 0.5) });
      }
    }
    if (!isCmd) {
      for (const f of files) {
        const t = fuzzySearch(pq, f.title);
        const p = f.path === f.title ? null : fuzzySearch(pq, f.path);
        const score = Math.max(t ? t.score : -Infinity, p ? p.score - 0.5 : -Infinity);
        if (score > -Infinity) scored.push({ item: toFile(f), score });
      }
    }
    scored.sort((a, b) => b.score - a.score);
    const out = scored.slice(0, MAX_ITEMS).map((s) => s.item);
    const name = sanitizeName(term);
    if (!isCmd && name && !files.some((f) => f.title.toLowerCase() === name.toLowerCase())) {
      out.push({
        id: 'create',
        title: `Create note “${name}”`,
        hint: '⇧↵',
        kind: 'create',
        run: () => void st().createNote(`${name}.md`, `# ${name.split('/').pop()}\n`),
      });
    }
    return out;
  }, [dq, mode, files, recent]);

  useEffect(() => setSel(0), [dq]);
  useEffect(() => {
    listRef.current?.querySelector('.palette-item.sel')?.scrollIntoView({ block: 'nearest' });
  }, [sel, items]);

  const close = () => setOpen(false);
  const choose = (it: Item | undefined, side = false) => {
    if (!it) return;
    close();
    if (side && it.kind === 'file' && it.path) st().openToSide(it.path);
    else it.run();
  };

  const onKey = (e: React.KeyboardEvent) => {
    const last = Math.max(items.length - 1, 0);
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSel((s) => Math.min(s + 1, last));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSel((s) => Math.max(s - 1, 0));
    } else if (e.key === 'PageDown') {
      e.preventDefault();
      setSel((s) => Math.min(s + 8, last));
    } else if (e.key === 'PageUp') {
      e.preventDefault();
      setSel((s) => Math.max(s - 8, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (e.shiftKey) choose(items.find((i) => i.kind === 'create'));
      else choose(items[sel], e.metaKey || e.ctrlKey);
    }
  };

  return (
    <div className="modal-bg" onClick={close}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <input
          className="palette-input"
          placeholder={mode === 'commands' ? 'Run a command…' : 'Search notes… (prefix > for commands)'}
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={onKey}
        />
        <div className="palette-list" ref={listRef}>
          {items.map((it, i) => (
            <div
              key={it.id}
              className={`palette-item ${i === sel ? 'sel' : ''}`}
              onMouseMove={() => i !== sel && setSel(i)}
              onClick={() => choose(it)}
            >
              <span>{it.title}</span>
              {it.hint && <span className="kbd">{it.hint}</span>}
            </div>
          ))}
          {items.length === 0 && <div className="palette-item">No matches</div>}
        </div>
        <div className="palette-footer">
          <span>↑↓ navigate</span>
          <span>↵ open</span>
          <span>{formatCombo('Mod+Enter')} open to the side</span>
          <span>⇧↵ create note</span>
          <span>esc close</span>
        </div>
      </div>
    </div>
  );
}
