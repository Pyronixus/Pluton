import { useMemo, useState } from 'react';
import { useStore } from '../lib/store';
import { formatCombo, SHORTCUTS, type ShortcutGroup } from '../lib/shortcuts';

const EDITOR_KEYS: { title: string; keys: string[] }[] = [
  { title: 'Wrap selection in a wikilink', keys: ['Mod+K'] },
  { title: 'Toggle checklist item', keys: ['Mod+Enter'] },
  { title: 'Find in note', keys: ['Mod+F'] },
];

const GROUPS: ShortcutGroup[] = ['General', 'Capture', 'Navigation', 'View'];

export default function ShortcutHelp() {
  const open = useStore((s) => s.helpOpen);
  return open ? <HelpBody /> : null;
}

function HelpBody() {
  const setHelp = useStore((s) => s.setHelp);
  const [q, setQ] = useState('');
  const lc = q.trim().toLowerCase();

  const sections = useMemo(() => {
    const match = (t: string) => !lc || t.toLowerCase().includes(lc);
    const base = GROUPS.map((g) => ({
      name: g as string,
      rows: SHORTCUTS.filter((s) => s.group === g && s.keys.length > 0 && match(s.title)).map((s) => ({ title: s.title, keys: s.keys })),
    }));
    base.push({ name: 'Editor', rows: EDITOR_KEYS.filter((r) => match(r.title)) });
    return base.filter((s) => s.rows.length);
  }, [lc]);

  return (
    <div className="modal-bg" onClick={() => setHelp(false)}>
      <div className="modal help-modal" onClick={(e) => e.stopPropagation()}>
        <input
          className="palette-input"
          placeholder="Filter shortcuts…"
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setHelp(false);
          }}
        />
        <div className="palette-list help-list">
          {sections.map((sec) => (
            <div key={sec.name}>
              <div className="help-group">{sec.name}</div>
              {sec.rows.map((r) => (
                <div key={r.title} className="help-row">
                  <span>{r.title}</span>
                  <span className="help-keys">
                    {r.keys.map((k) => (
                      <kbd key={k}>{formatCombo(k)}</kbd>
                    ))}
                  </span>
                </div>
              ))}
            </div>
          ))}
          {sections.length === 0 && <div className="palette-item">No matches</div>}
        </div>
      </div>
    </div>
  );
}
