import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../lib/api';
import { useStore } from '../lib/store';
import { formatCombo } from '../lib/shortcuts';
import { useT } from '../lib/i18n';
import { formatEntry } from '../lib/quickCapture';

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

function targetFor(target: Target, now: Date): { path: string; header: string } {
  if (target === 'inbox') return { path: 'Inbox.md', header: '# Inbox\n\n' };
  const iso = isoDay(now);
  return { path: `Daily/${iso}.md`, header: `# ${iso}\n\n` };
}

async function appendEntry(target: Target, text: string, sourcePath?: string): Promise<string> {
  const now = new Date();
  const { path, header } = targetFor(target, now);
  const source = sourcePath && sourcePath !== path && /\.(md|markdown)$/i.test(sourcePath) ? sourcePath : undefined;
  const entry = formatEntry(text, now, source);
  const s = useStore.getState();
  if (s.activePath === path) {
    s.setContent(`${s.content.replace(/\n*$/, '\n')}${entry}\n`);
    if (!(await s.save())) throw new Error('Local save failed');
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
  const tr = useT();
  const sourcePath = useStore((s) => s.activePath);
  const setCapture = useStore((s) => s.setCapture);
  const [text, setText] = useState(() => readStore(DRAFT_KEY));
  const [target, setTarget] = useState<Target>(() => (readStore(TARGET_KEY) === 'daily' ? 'daily' : 'inbox'));
  const [linkSource, setLinkSource] = useState(false);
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
  const canLinkSource = !!sourcePath && sourcePath !== targetFor(target, new Date()).path && /\.(md|markdown)$/i.test(sourcePath);

  const submit = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      const path = await appendEntry(target, text, linkSource ? sourcePath ?? undefined : undefined);
      writeStore(DRAFT_KEY, '');
      useStore.getState().notify(tr('capture.saved', { path: path.replace(/\.md$/, '') }));
      setCapture(false);
    } catch {
      useStore.getState().notify(tr('capture.failed'), 4000);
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
      <div className="modal capture-modal" aria-label={tr('capture.action')} onClick={(e) => e.stopPropagation()} onKeyDown={onKey}>
        <textarea
          ref={ref}
          className="capture-input"
          placeholder={tr('capture.placeholder')}
          aria-label={tr('capture.placeholder')}
          value={text}
          rows={5}
          onChange={(e) => change(e.target.value)}
        />
        <div className="capture-bar">
          <button className={target === 'inbox' ? 'active' : ''} onClick={() => pick('inbox')}>
            {tr('capture.inbox')}
          </button>
          <button className={target === 'daily' ? 'active' : ''} onClick={() => pick('daily')}>
            {tr('capture.today')}
          </button>
          <button className={linkSource ? 'active' : ''} aria-pressed={linkSource} disabled={!canLinkSource} onClick={() => setLinkSource((value) => !value)}>
            {tr('capture.source')}
          </button>
          <span className="spacer" />
          <span className="capture-hint">{formatCombo('Mod+Enter')} {tr('capture.saveHint')}</span>
          <button className="mod-cta" disabled={!text.trim() || busy} onClick={() => void submit()}>
            {tr('capture.action')}
          </button>
        </div>
      </div>
    </div>
  );
}
