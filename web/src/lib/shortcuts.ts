import { useStore } from './store';
import { t } from './i18n';

export type ShortcutGroup = 'General' | 'Navigation' | 'View' | 'Capture';

export interface Shortcut {
  id: string;
  title: string;
  group: ShortcutGroup;
  /** First entry is the one displayed. `Mod` = Ctrl or ⌘. */
  keys: string[];
  run: () => void;
  /** Skip when the key press happens inside the text editor (the editor owns that key). */
  notInEditor?: boolean;
}

const st = () => useStore.getState();

export const SHORTCUTS: Shortcut[] = [
  { id: 'palette', title: 'Command palette', group: 'General', keys: ['Mod+P'], run: () => st().setPalette(true, 'commands') },
  { id: 'quick-open', title: 'Quick open note', group: 'General', keys: ['Mod+O'], run: () => st().setPalette(true, 'files') },
  { id: 'save', title: 'Save current file', group: 'General', keys: ['Mod+S'], run: () => void st().save() },
  { id: 'new-note', title: 'New note', group: 'General', keys: ['Mod+N'], run: () => void st().newNote() },
  { id: 'daily', title: 'Open today’s daily note', group: 'General', keys: ['Mod+Shift+D'], run: () => void st().openDailyNote() },
  { id: 'help', title: 'Keyboard shortcuts', group: 'General', keys: ['F1', 'Mod+Shift+H'], run: () => st().setHelp(!st().helpOpen) },
  { id: 'capture', title: 'Quick capture', group: 'Capture', keys: ['Mod+Shift+K', 'Mod+Shift+N'], run: () => st().setCapture(true) },
  { id: 'search', title: 'Search in vault', group: 'Navigation', keys: ['Mod+Shift+F'], run: () => st().setLeftPanel('search') },
  { id: 'graph', title: 'Open graph view', group: 'Navigation', keys: ['Mod+Shift+G'], run: () => st().setGraph(true) },
  // Titles of NOVA/Step-3 commands are getters so they follow the current language.
  // No Ctrl+Alt+<letter>: browsers report AltGr for it on Windows/AZERTY and matchesCombo() rightly ignores it.
  { id: 'table', get title() { return t('cmd.table'); }, group: 'Navigation', keys: ['Mod+Shift+Y'], run: () => void st().openTable() },
  { id: 'swap-panes', get title() { return t('cmd.swapPanes'); }, group: 'View', keys: ['Mod+Shift+X'], run: () => void st().swapSplit() },
  { id: 'next-tab', title: 'Next tab', group: 'Navigation', keys: ['Mod+Alt+ArrowRight'], run: () => st().stepTab(1) },
  { id: 'prev-tab', title: 'Previous tab', group: 'Navigation', keys: ['Mod+Alt+ArrowLeft'], run: () => st().stepTab(-1) },
  {
    id: 'close-tab',
    title: 'Close current tab',
    group: 'Navigation',
    keys: [],
    run: () => {
      const p = st().activePath;
      if (p) st().closeTab(p);
    },
  },
  { id: 'back', title: 'Navigate back', group: 'Navigation', keys: ['Alt+ArrowLeft'], notInEditor: true, run: () => st().goBack() },
  { id: 'forward', title: 'Navigate forward', group: 'Navigation', keys: ['Alt+ArrowRight'], notInEditor: true, run: () => st().goForward() },
  { id: 'left', title: 'Toggle left sidebar', group: 'View', keys: ['Mod+\\', 'Mod+Shift+L'], run: () => st().toggleLeft() },
  { id: 'right', title: 'Toggle right sidebar', group: 'View', keys: ['Mod+Shift+B'], run: () => st().toggleRight() },
  { id: 'backlinks', title: 'Show backlinks', group: 'View', keys: [], run: () => st().setRightPanel('backlinks') },
  { id: 'orbit', title: 'Show Orbit (notes to reconnect)', group: 'View', keys: ['Mod+Shift+O'], run: () => st().setRightPanel('orbit') },
  { id: 'relations', get title() { return t('cmd.relations'); }, group: 'View', keys: [], run: () => st().setRightPanel('relations') },
  { id: 'health', get title() { return t('cmd.health'); }, group: 'View', keys: [], run: () => st().setLeftPanel('health') },
  { id: 'workflows', get title() { return t('cmd.workflows'); }, group: 'View', keys: [], run: () => st().setLeftPanel('workflows') },
  { id: 'rediscover', get title() { return t('cmd.rediscover'); }, group: 'View', keys: [], run: () => st().setRightPanel('orbit') },
  { id: 'outline', title: 'Show outline', group: 'View', keys: [], run: () => st().setRightPanel('outline') },
  { id: 'focus', title: 'Silence mode (focus)', group: 'View', keys: ['Mod+Shift+M'], run: () => st().setFocus(!st().focusMode) },
  {
    id: 'toggle-reading',
    title: 'Toggle reading / editing',
    group: 'View',
    keys: ['Mod+E'],
    run: () => st().setViewMode(st().viewMode === 'reading' ? 'live' : 'reading'),
  },
  { id: 'mode-live', title: 'View: Live edit', group: 'View', keys: [], run: () => st().setViewMode('live') },
  { id: 'mode-source', title: 'View: Source', group: 'View', keys: [], run: () => st().setViewMode('source') },
  { id: 'mode-reading', title: 'View: Reading', group: 'View', keys: [], run: () => st().setViewMode('reading') },
];

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

const ALNUM = /^[a-z0-9]$/;

function codeKey(code: string): string {
  if (code.startsWith('Key')) return code.slice(3).toLowerCase();
  if (code.startsWith('Digit')) return code.slice(5);
  return '';
}

/** True when the keyboard event matches a combo such as `Mod+Alt+ArrowRight`. */
export function matchesCombo(e: KeyboardEvent, combo: string): boolean {
  const parts = combo.split('+');
  const want = parts[parts.length - 1];
  const mods = new Set(parts.slice(0, -1));
  const mod = e.metaKey || e.ctrlKey;
  if (mods.has('Mod') !== mod || mods.has('Alt') !== e.altKey || mods.has('Shift') !== e.shiftKey) return false;
  // AltGr (Ctrl+Alt on Windows) types characters on AZERTY & co. — never a character shortcut.
  if (e.altKey && ALNUM.test(want.toLowerCase()) && e.getModifierState?.('AltGraph')) return false;
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (key === want.toLowerCase() || key === want) return true;
  // Layout-independent fallback for letters/digits whose character is mangled by Alt (macOS) or the number row (AZERTY).
  if (ALNUM.test(want) && !ALNUM.test(key) && (e.altKey || mod)) return codeKey(e.code) === want;
  return false;
}

const SYMBOLS: Record<string, string> = { ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓' };

export function formatCombo(combo: string): string {
  const parts = combo.split('+');
  const key = parts.pop() ?? '';
  const k = SYMBOLS[key] ?? (key.length === 1 ? key.toUpperCase() : key);
  if (isMac) {
    const sym = parts.map((p) => (p === 'Mod' ? '⌘' : p === 'Alt' ? '⌥' : p === 'Shift' ? '⇧' : p)).join('');
    return `${sym}${k}`;
  }
  return [...parts.map((p) => (p === 'Mod' ? 'Ctrl' : p)), k].join('+');
}

export const shortcutHint = (s: Shortcut): string | undefined => (s.keys[0] ? formatCombo(s.keys[0]) : undefined);

/** Run the shortcut matching this key event, if any. Returns true when handled. */
export function dispatchShortcut(e: KeyboardEvent): boolean {
  const inEditor = e.target instanceof Element && !!e.target.closest('.cm-editor');
  for (const sc of SHORTCUTS) {
    if (sc.notInEditor && inEditor) continue;
    if (sc.keys.some((k) => matchesCombo(e, k))) {
      e.preventDefault();
      e.stopPropagation();
      sc.run();
      return true;
    }
  }
  return false;
}
