import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../lib/api';
import { useStore } from '../lib/store';
import { formatCombo } from '../lib/shortcuts';

type Target = 'inbox' | 'daily';

const TARGET_KEY = 'pluton:capture-target';
const DRAFT_KEY = 'pluton:capture-draft';

const pad = (n: number) => String(n).padStart(2, '0');
const isoDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

function readStore(key: string): string {
  try {
    return localStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
}

function writeStore(key: string, value: string): void {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    /* storage unavailable */
  }
}

export function formatEntry(text: string, now: Date): string {
  const [first, ...rest] = text.trim().split(/\r?\n/);
  const head = `- ${pad(now.getHours())}:${pad(now.getMinutes())} ${first}`;
  return [head, ...rest.map((l) => (l.trim() ? `  ${l}` : ''))].join('\n');
}

function targetFor(target: Target, now: Date): { path: string; header: string } {
  if (target === 'inbox') return { path: 'Inbox.md', header: '# Inbox\n\n' };
  const iso = isoDay(now);
  return { path: `Daily/${iso}.md`, header: `# ${iso}\n\n` };
}

async function appendEntry(target: Target, text: string): Promise<string> {
  const now = new Date();
  const { path, header } = targetFor(target, now);
  const entry = formatEntry(text, now);
  const s = useStore.getState();
  if (s.activePath === path) {
    s.setContent(`${s.content.replace(/\n*$/, '\n')}${entry}\n`);
    return path;
  }
  let existing: string | null = null;
  try {
    existing = (await api.read(path)).content;
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 404)) throw e;
  }
  const base = existing === null ? header : existing.replace(/\n*$/, '\n');
  await api.write(path, `${base}${entry}\n`);
  if (existing === null) await s.loadTree();
  return path;
}

export default function QuickCapture() {
  const open = useStore((s) => s.captureOpen);
  return open ? <CaptureBody /> : null;
}

function CaptureBody() {
  const setCapture = useStore((s) => s.setCapture);
  const [text, setText] = useState(() => readStore(DRAFT_KEY));
  const [target, setTarget] = useState<Target>(() => (readStore(TARGET_KEY) === 'daily' ? 'daily' : 'inbox'));
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    ref.current?.focus();
  }, []);

  const change = (v: string) => {
    setText(v);
    writeStore(DRAFT_KEY, v);
  };
  const pick = (t: Target) => {
    setTarget(t);
    writeStore(TARGET_KEY, t);
  };

  const submit = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      const path = await appendEntry(target, text);
      writeStore(DRAFT_KEY, '');
      useStore.getState().notify(`Captured → ${path.replace(/\.md$/, '')}`);
      setCapture(false);
    } catch {
      useStore.getState().notify('Capture failed — your text is kept as a draft', 4000);
      setBusy(false);
    }
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      setCapture(false);
    } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void submit();
    }
  };

  return (
    <div className="modal-bg" onClick={() => setCapture(false)}>
      <div className="modal capture-modal" onClick={(e) => e.stopPropagation()} onKeyDown={onKey}>
        <textarea
          ref={ref}
          className="capture-input"
          placeholder="Capture an idea, a link, a note…"
          value={text}
          rows={5}
          onChange={(e) => change(e.target.value)}
        />
        <div className="capture-bar">
          <button className={target === 'inbox' ? 'active' : ''} onClick={() => pick('inbox')}>
            Inbox
          </button>
          <button className={target === 'daily' ? 'active' : ''} onClick={() => pick('daily')}>
            Today’s note
          </button>
          <span className="spacer" />
          <span className="capture-hint">{formatCombo('Mod+Enter')} save · Esc close</span>
          <button className="mod-cta" disabled={!text.trim() || busy} onClick={() => void submit()}>
            Capture
          </button>
        </div>
      </div>
    </div>
  );
}
