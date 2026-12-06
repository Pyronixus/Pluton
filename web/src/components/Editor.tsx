import { useEffect, useRef } from 'react';
import { plutonEditorKeymap } from '../lib/plutonEditorKeys';
import { Compartment, EditorState, Prec, Transaction } from '@codemirror/state';
import { EditorView, keymap, highlightActiveLine, drawSelection } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { search, searchKeymap } from '@codemirror/search';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { languages } from '@codemirror/language-data';
import { syntaxHighlighting } from '@codemirror/language';
import { plutonHighlightStyle } from '../lib/highlight';
import { useStore } from '../lib/store';
import type { TreeNode } from '../lib/api';
import { plutonKeymap } from '../lib/editorCommands';
import { suggesterPlugin, setLinkSuggestFiles, setTagSuggestTags } from '../lib/suggest';
import {
  livePreviewPlugin,
  livePreviewState,
  livePreviewTheme,
  frontmatterField,
  tableField,
  htmlBlockField,
  mermaidField,
  htmlRenderedState,
  htmlPreviewField,
  calloutFoldState,
  calloutFoldDeco,
  noteTitleField,
  inlineTitleField,
  editorClickFix,
  livePreviewReadonly,
  setLivePreviewReadonly,
  setLivePreviewEnabled,
  setLivePreviewLinkHandler,
  setLivePreviewMenuHandler,
  setLivePreviewNoteEmbedProvider,
  setLivePreviewPropertyProvider,
  setLivePreviewPropertyTypes,
  setLivePreviewPropertyTypeSetter,
  setLivePreviewTagProvider,
  setNoteTitle,
} from '../lib/livePreview';
import { renderMarkdown } from '../lib/markdown';
import { releaseActiveEditor, setActiveEditor } from '../lib/activeEditor';
import { api } from '../lib/api';

const titleOf = (path: string | null) =>
  path ? (path.split('/').pop() ?? path).replace(/\.(md|markdown)$/i, '') : '';

// Reading mode = the same Live Preview editor, made read-only via this compartment.
const readonlyExt = (reading: boolean) =>
  reading ? [EditorView.editable.of(false), EditorState.readOnly.of(true)] : [];

type Pane = 'main' | 'split';

// Per-pane registries live at module level so a cached EditorState (kept per note to preserve
// caret and undo history) never captures a dead component instance.
const readonlyComps: Record<Pane, Compartment> = { main: new Compartment(), split: new Compartment() };
const applying: Record<Pane, boolean> = { main: false, split: false };
const paneCallbacks: Record<Pane, { onChange: (c: string) => void; onSave: () => void }> = {
  main: { onChange: () => {}, onSave: () => {} },
  split: { onChange: () => {}, onSave: () => {} },
};
const STATE_CACHE_MAX = 24;
const stateCache = new Map<string, EditorState>();

/** Smallest single replacement turning `a` into `b` (keeps caret/scroll of the editor being synced). */
export function minimalChange(a: string, b: string): { from: number; to: number; insert: string } {
  const max = Math.min(a.length, b.length);
  let start = 0;
  while (start < max && a.charCodeAt(start) === b.charCodeAt(start)) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a.charCodeAt(endA - 1) === b.charCodeAt(endB - 1)) {
    endA--;
    endB--;
  }
  return { from: start, to: endA, insert: b.slice(start, endB) };
}

export interface NoteEditorProps {
  pane: Pane;
  path: string | null;
  content: string;
  onChange: (content: string) => void;
  onSave: () => void;
}

/** Markdown editor bound to ONE document (props), independent of which pane hosts it. */
export function NoteEditor({ pane, path: activePath, content, onChange, onSave }: NoteEditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const readonlyComp = readonlyComps[pane];
  paneCallbacks[pane] = { onChange, onSave };
  const viewMode = useStore((s) => s.viewMode);
  const openWikilink = useStore((s) => s.openWikilink);
  const openContextMenu = useStore((s) => s.openContextMenu);
  const setLeftPanel = useStore((s) => s.setLeftPanel);
  const tree = useStore((s) => s.tree);

  useEffect(() => {
    setLivePreviewLinkHandler(openWikilink);
  }, [openWikilink]);

  useEffect(() => {
    setLivePreviewMenuHandler(openContextMenu);
    setLivePreviewPropertyProvider(() => api.properties().then((r) => r.properties).catch(() => []));
    setLivePreviewTagProvider(() => api.tags().then((r) => r.tags.map((t) => t.tag)).catch(() => []));
    // ![[note]] transclusion: resolve + render with the same pipeline as Reading.
    const resolveEmbed = async (target: string) => {
      try {
        const { path } = await api.resolve(target);
        if (!path) return null;
        const r = await api.read(path);
        return { path, content: typeof r === 'string' ? r : r.content };
      } catch {
        return null;
      }
    };
    setLivePreviewNoteEmbedProvider(async (target) => {
      const note = await resolveEmbed(target.split('#')[0].trim());
      if (!note) return null;
      const stripped = note.content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
      const html = await renderMarkdown(stripped, { rawUrl: (p) => api.rawUrl(p), resolveEmbed });
      return { html };
    });
  }, [openContextMenu]);

  // Feed the `[[` link suggester (vault file paths) and the `#` tag suggester.
  useEffect(() => {
    const files: string[] = [];
    const walk = (n: TreeNode) => {
      if (n.type === 'file') files.push(n.path);
      n.children?.forEach(walk);
    };
    if (tree) walk(tree);
    setLinkSuggestFiles(() => files);
  }, [tree]);
  useEffect(() => {
    let tags: string[] = [];
    api
      .tags()
      .then((r) => {
        tags = r.tags.map((t) => t.tag.replace(/^#/, ''));
      })
      .catch(() => {});
    setTagSuggestTags(() => tags);
  }, [activePath]);

  // Load the vault's property type registry (.pluton/types.json) once.
  useEffect(() => {
    setLivePreviewPropertyTypeSetter((key, type) => api.setPropertyType(key, type).then((r) => r.types));
    api
      .propertyTypes()
      .then((r) => {
        setLivePreviewPropertyTypes(r.types);
        const v = view.current;
        if (v) v.dispatch({ effects: setLivePreviewEnabled.of(v.state.field(livePreviewState)) });
      })
      .catch(() => {});
  }, []);

  // --- editor formatting actions (used by the right-click menu) ---
  const wrap = (before: string, after = before) => {
    const v = view.current;
    if (!v) return;
    const { from, to } = v.state.selection.main;
    const sel = v.state.sliceDoc(from, to);
    v.dispatch({
      changes: { from, to, insert: before + sel + after },
      selection: { anchor: from + before.length, head: from + before.length + sel.length },
    });
    v.focus();
  };
  const prefixLines = (prefix: string) => {
    const v = view.current;
    if (!v) return;
    const { from, to } = v.state.selection.main;
    const a = v.state.doc.lineAt(from).number;
    const b = v.state.doc.lineAt(to).number;
    const changes = [];
    for (let n = a; n <= b; n++) changes.push({ from: v.state.doc.line(n).from, insert: prefix });
    v.dispatch({ changes });
    v.focus();
  };
  const insert = (text: string, caretOffset = text.length) => {
    const v = view.current;
    if (!v) return;
    const { from, to } = v.state.selection.main;
    v.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + caretOffset } });
    v.focus();
  };
  const copy = async () => {
    const v = view.current;
    if (!v) return;
    const { from, to } = v.state.selection.main;
    await navigator.clipboard.writeText(v.state.sliceDoc(from, to)).catch(() => {});
  };
  const cut = async () => {
    const v = view.current;
    if (!v) return;
    const { from, to } = v.state.selection.main;
    await navigator.clipboard.writeText(v.state.sliceDoc(from, to)).catch(() => {});
    v.dispatch({ changes: { from, to, insert: '' } });
    v.focus();
  };
  const paste = async () => {
    const t = await navigator.clipboard.readText().catch(() => '');
    if (t) insert(t);
  };
  const selectAll = () => {
    const v = view.current;
    if (v) v.dispatch({ selection: { anchor: 0, head: v.state.doc.length } });
  };

  const onContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    const v = view.current;
    const sel = v ? v.state.sliceDoc(v.state.selection.main.from, v.state.selection.main.to) : '';
    openContextMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        {
          label: 'Format', icon: 'pencil', submenu: [
            { label: 'Bold', onClick: () => wrap('**') },
            { label: 'Italic', onClick: () => wrap('*') },
            { label: 'Strikethrough', onClick: () => wrap('~~') },
            { label: 'Highlight', onClick: () => wrap('==') },
            { label: 'Inline code', onClick: () => wrap('`') },
          ],
        },
        {
          label: 'Paragraph', icon: 'file-text', submenu: [
            { label: 'Heading 1', onClick: () => prefixLines('# ') },
            { label: 'Heading 2', onClick: () => prefixLines('## ') },
            { label: 'Heading 3', onClick: () => prefixLines('### ') },
            { label: 'Bullet list', onClick: () => prefixLines('- ') },
            { label: 'Numbered list', onClick: () => prefixLines('1. ') },
            { label: 'Task list', onClick: () => prefixLines('- [ ] ') },
            { label: 'Quote', onClick: () => prefixLines('> ') },
            { label: 'Code block', onClick: () => wrap('```\n', '\n```') },
          ],
        },
        {
          label: 'Insert', icon: 'plus', submenu: [
            { label: 'Internal link', onClick: () => insert('[[]]', 2) },
            { label: 'External link', onClick: () => wrap('[', '](url)') },
            { label: 'Embed file', onClick: () => insert('![[]]', 3) },
            { label: 'Callout', onClick: () => insert('> [!note] Title\n> ', 18) },
            { label: 'Table', onClick: () => insert('\n| Column 1 | Column 2 |\n| --- | --- |\n|  |  |\n') },
            { label: 'Horizontal rule', onClick: () => insert('\n---\n') },
            { label: 'Tag', onClick: () => insert('#') },
          ],
        },
        { label: '', separator: true },
        { label: 'Cut', onClick: cut },
        { label: 'Copy', onClick: copy },
        { label: 'Paste', onClick: paste },
        { label: 'Select all', onClick: selectAll },
        ...(sel
          ? [
              { label: '', separator: true },
              { label: `Search for “${sel.slice(0, 24)}”`, icon: 'search', onClick: () => setLeftPanel('search') },
            ]
          : []),
      ],
    });
  };

  // (Re)create the view when the active file changes.
  useEffect(() => {
    if (!host.current) return;
    view.current?.destroy();
    const cacheKey = `${pane}:${activePath}`;

    const isMd = activePath ? /\.(md|markdown)$/i.test(activePath) : false;
    // Place the caret after the frontmatter so Properties render immediately.
    const fmMatch = isMd ? content.match(/^---\r?\n[\s\S]*?\r?\n---[ \t]*\r?\n?/) : null;
    const initPos = Math.min(fmMatch ? fmMatch[0].length : 0, content.length);
    const cached = activePath ? stateCache.get(cacheKey) : undefined;
    const fresh = () => EditorState.create({
      doc: content,
      selection: { anchor: initPos },
      extensions: [
        history(),
        drawSelection(),
        highlightActiveLine(),
        // default hotkeys win over CodeMirror's defaults.
        Prec.high(
          keymap.of(
            plutonKeymap({
              openLink: (t) => void openWikilink(t),
              togglePreview: () =>
                useStore.getState().setViewMode(useStore.getState().viewMode === 'reading' ? 'live' : 'reading'),
              save: () => void useStore.getState().saveAll(), // ⌘S saves every modified document
            }),
          ),
        ),
        Prec.high(keymap.of(plutonEditorKeymap)),
        // In-document Find/Replace (⌘F / ⌘⇧F open the panel; ⌘G next).
        search({ top: true }),
        keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
        // GFM base so Strikethrough/Table/TaskList nodes exist;
        // codeLanguages lazy-loads grammars for fenced blocks.
        markdown({ base: markdownLanguage, codeLanguages: languages }),
        suggesterPlugin,
        // token palette via CSS vars (works in both themes); markdown
        // structure styling is owned by the Live Preview decorations.
        syntaxHighlighting(plutonHighlightStyle),
        EditorView.lineWrapping,
        // Live Preview drives BOTH live and reading; reading is just read-only.
        livePreviewState.init(() => isMd && viewMode !== 'source'),
        livePreviewReadonly.init(() => viewMode === 'reading'),
        readonlyComp.of(readonlyExt(viewMode === 'reading')),
        noteTitleField.init(() => titleOf(activePath)),
        inlineTitleField,
        frontmatterField,
        tableField,
        htmlBlockField,
        mermaidField,
        htmlRenderedState,
        htmlPreviewField,
        calloutFoldState,
        calloutFoldDeco,
        livePreviewPlugin,
        livePreviewTheme,
        editorClickFix,
        EditorView.updateListener.of((u) => {
          // Ignore doc changes we applied programmatically (external content sync)
          if (u.docChanged && !applying[pane]) paneCallbacks[pane].onChange(u.state.doc.toString());
        }),
        // The focused editor receives toolbar/palette formatting commands.
        EditorView.domEventHandlers({
          focus: (_e, v) => {
            setActiveEditor(v);
            useStore.getState().setFocusedPane(pane);
            return false;
          },
        }),
      ],
    });
    // Reuse the cached state (caret + undo history) when the note is unchanged since we left it.
    const state = cached && cached.doc.toString() === content ? cached : fresh();
    const v = new EditorView({ state, parent: host.current });
    view.current = v;
    if (pane === 'main') {
      setActiveEditor(v);
      v.focus();
    }
    return () => {
      if (activePath && v.state.doc.length < 2_000_000) {
        stateCache.delete(cacheKey);
        stateCache.set(cacheKey, v.state);
        if (stateCache.size > STATE_CACHE_MAX) stateCache.delete(stateCache.keys().next().value as string);
      }
      releaseActiveEditor(v);
      v.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePath]);

  // Sync the editor doc when `content` changes from OUTSIDE the editor — e.g. the
  // active note's content arrives asynchronously after reload/hydrate, or is
  // pushed by cross-tab sync. (User typing changes content too, but then the doc
  // already equals content, so this is a no-op.)
  useEffect(() => {
    const v = view.current;
    if (!v) return;
    const current = v.state.doc.toString();
    if (current === content) return;
    applying[pane] = true;
    try {
      if (current === '') {
        // First content for this editor: caret after the frontmatter so Properties render at once.
        const fmMatch = content.match(/^---\r?\n[\s\S]*?\r?\n---[ \t]*\r?\n?/);
        const initPos = Math.min(fmMatch ? fmMatch[0].length : 0, content.length);
        v.dispatch({ changes: { from: 0, to: 0, insert: content }, selection: { anchor: initPos }, annotations: Transaction.addToHistory.of(false) });
      } else {
        // Sync from the other pane / remote: only the differing range changes (caret and scroll are
        // kept) and it is not an undoable edit of THIS editor.
        v.dispatch({ changes: minimalChange(current, content), annotations: Transaction.addToHistory.of(false) });
      }
    } finally {
      applying[pane] = false;
    }
  }, [content]);

  // Toggle live preview / readonly when the view mode changes (no recreate).
  useEffect(() => {
    const isMd = activePath ? /\.(md|markdown)$/i.test(activePath) : false;
    view.current?.dispatch({
      effects: [
        setLivePreviewEnabled.of(isMd && viewMode !== 'source'),
        setLivePreviewReadonly.of(viewMode === 'reading'),
        readonlyComp.reconfigure(readonlyExt(viewMode === 'reading')),
        setNoteTitle.of(titleOf(activePath)),
      ],
    });
  }, [viewMode, activePath]);

  // Debounced autosave.
  useEffect(() => {
    const id = window.setTimeout(() => onSave(), 900);
    return () => window.clearTimeout(id);
  }, [content, onSave]);

  // Pluton DOM contract: editor-source.cm-s-pluton.cm6
  // + .live-preview when Live Preview is on; readable line length caps width.
  const cls = [
    'cm-host',
    'editor-source',
    'cm-s-pluton',
    'cm6',
    'is-readable-line-width',
    viewMode !== 'source' ? 'live-preview live-preview' : '',
    viewMode === 'reading' ? 'is-reading-mode' : '',
  ].join(' ');
  return <div className={cls} ref={host} onContextMenu={onContextMenu} data-pane={pane} />;
}

/** Main editor: bound to the active note. */
export default function Editor() {
  const path = useStore((s) => s.activePath);
  const content = useStore((s) => s.content);
  const setContent = useStore((s) => s.setContent);
  const save = useStore((s) => s.save);
  return <NoteEditor pane="main" path={path} content={content} onChange={setContent} onSave={save} />;
}

/** Side editor: an independent editor on the split note. */
export function SplitEditor() {
  const path = useStore((s) => s.splitPath);
  const content = useStore((s) => s.splitContent);
  const setSplitContent = useStore((s) => s.setSplitContent);
  const saveSplit = useStore((s) => s.saveSplit);
  return <NoteEditor pane="split" path={path} content={content} onChange={setSplitContent} onSave={saveSplit} />;
}
