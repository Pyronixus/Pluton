import type { KeyBinding } from '@codemirror/view';
import { EditorSelection } from '@codemirror/state';

const TASK_RE = /^(\s*(?:[-*+]|\d+[.)])\s+)\[([ xX])\]\s/;
const LIST_RE = /^(\s*(?:[-*+]|\d+[.)])\s+)/;

export const plutonEditorKeymap: KeyBinding[] = [
  {
    key: 'Mod-k',
    run: (view) => {
      view.dispatch(
        view.state.changeByRange((r) => {
          const text = view.state.sliceDoc(r.from, r.to);
          return {
            changes: { from: r.from, to: r.to, insert: `[[${text}]]` },
            range: text
              ? EditorSelection.range(r.from + 2, r.from + 2 + text.length)
              : EditorSelection.cursor(r.from + 2),
          };
        }),
      );
      return true;
    },
  },
  {
    key: 'Mod-Enter',
    run: (view) => {
      const line = view.state.doc.lineAt(view.state.selection.main.head);
      const task = TASK_RE.exec(line.text);
      let change: { from: number; to: number; insert: string };
      if (task) {
        const at = line.from + task[1].length + 1;
        change = { from: at, to: at + 1, insert: task[2] === ' ' ? 'x' : ' ' };
      } else {
        const list = LIST_RE.exec(line.text);
        const at = line.from + (list ? list[1].length : 0);
        change = { from: at, to: at, insert: list ? '[ ] ' : '- [ ] ' };
      }
      view.dispatch({ changes: change });
      return true;
    },
  },
];
