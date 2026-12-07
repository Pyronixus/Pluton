import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { Suggestion } from '@pluton/nova-core';
import { addRelatedLink, previewChange } from '../lib/orbit';
import { hiddenIds, treeMtimes, useIntel } from '../lib/intel';
import { aiErrorText, noteName, reasonText } from '../lib/intelText';
import { useLocale, useT } from '../lib/i18n';
import { remote, type AiView } from '../lib/remote';
import { useStore } from '../lib/store';
import { rediscoverNotes, suggest, useIndexVersion } from '../lib/vaultIndex';

const MD_RE = /\.(md|markdown)$/i;
type Tab = 'context' | 'rediscover';

function Item({ s, from, ai, onDone }: { s: Suggestion; from: string | null; ai: AiView | null; onDone: () => void }) {
  const tr = useT();
  const locale = useLocale();
  const openFile = useStore((st) => st.openFile);
  const decide = useIntel((st) => st.decide);
  const [confirm, setConfirm] = useState<{ added: string[]; line: number } | null>(null);
  const [explain, setExplain] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const canLink = !!from && from !== s.path;
  const aiExplain = ai?.enabled && ai.features['suggest.explain']?.provider && canLink;
  const provider = ai?.features['suggest.explain']?.provider;

  const startLink = () => {
    const before = useStore.getState().content;
    const after = addRelatedLink(before, noteName(s.path));
    const p = previewChange(before, after);
    setConfirm({ added: p.added, line: p.line });
  };
  const applyLink = () => {
    const st = useStore.getState();
    st.setContent(addRelatedLink(st.content, noteName(s.path)));
    decide(`link:${from}>${s.path}`, 'accepted');
    st.notify(tr('orbit.done', { path: from ?? '' }));
    setConfirm(null);
    onDone();
  };
  const ask = async () => {
    setBusy(true);
    try {
      setExplain((await remote.aiExplain(from!, s.path, locale)).text);
    } catch (e) {
      setExplain(aiErrorText(tr, e));
    } finally {
      setBusy(false);
    }
  };
  const [first, ...rest] = s.reasons;

  return (
    <li className="orbit-item pl-row" data-testid="orbit-item">
      <div className="orbit-main">
        <button className="orbit-title" type="button" onClick={() => void openFile(s.path)}>
          {s.title}
        </button>
        <div className="orbit-meter" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={s.relevance} aria-label={tr('orbit.relevance', { value: s.relevance })}>
          <span style={{ width: `${s.relevance}%` }} />
          <small>{tr('orbit.relevance', { value: s.relevance })}</small>
        </div>
        {first && <div className="orbit-reasons">{reasonText(tr, first)}</div>}
        {rest.length > 0 && (
          <details className="orbit-why">
            <summary>{tr('orbit.why')}</summary>
            <ul>{rest.map((r, i) => <li key={i}>{reasonText(tr, r)}</li>)}</ul>
          </details>
        )}
        {explain && <p className="orbit-ai"><span className="pl-chip">{tr('orbit.aiBadge')}</span> {explain}</p>}
        {confirm && (
          <div className="orbit-confirm" role="group" aria-label={tr('orbit.previewTitle')}>
            <strong>{tr('orbit.previewTitle')}</strong>
            <span>{tr('orbit.previewBody', { path: noteName(from!) })}</span>
            <pre>{confirm.added.map((l) => `+ ${l}`).join('\n')}</pre>
            <div className="orbit-actions">
              <button className="pl-btn" onClick={applyLink}>{tr('orbit.confirm')}</button>
              <button className="pl-btn secondary" onClick={() => setConfirm(null)}>{tr('orbit.cancel')}</button>
            </div>
          </div>
        )}
        {!confirm && (
          <div className="orbit-actions">
            {canLink && <button className="pl-btn" onClick={startLink}>{tr('orbit.link')}</button>}
            <button className="pl-btn secondary" onClick={() => decide(s.id, 'snoozed', 7)}>{tr('orbit.snooze')}</button>
            <button className="pl-btn secondary" onClick={() => decide(s.id, 'dismissed')}>{tr('orbit.ignore')}</button>
            {aiExplain && !explain && (
              <button className="pl-btn secondary" disabled={busy} title={tr('orbit.aiSends', { provider: provider === 'ollama' ? 'Ollama' : 'API' })} onClick={() => void ask()}>
                {tr('orbit.explain')}
              </button>
            )}
          </div>
        )}
      </div>
    </li>
  );
}

export default function OrbitPanel() {
  const tr = useT();
  const activePath = useStore((s) => s.activePath);
  const tabs = useStore((s) => s.tabs);
  const version = useIndexVersion((s) => s.version);
  const decisions = useIntel((s) => s.decisions);
  const loadIntel = useIntel((s) => s.load);
  const [tab, setTab] = useState<Tab>('context');
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [items, setItems] = useState<Suggestion[] | null>(null);
  const [ai, setAi] = useState<AiView | null>(null);
  const [tick, setTick] = useState(0);
  const [rr, setRr] = useState<{ busy: boolean; msg: string }>({ busy: false, msg: '' });
  const isNote = !!activePath && MD_RE.test(activePath);
  const context = useMemo(() => [activePath, ...tabs.map((t: { path: string } | string) => (typeof t === 'string' ? t : t.path))].filter((p, i, a): p is string => !!p && MD_RE.test(p) && a.indexOf(p) === i).slice(0, 4), [activePath, tabs]);

  const canRerank = !!(ai?.enabled && ai.features['suggest.embeddings']?.provider && isNote && tab === 'context');
  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, current: number) => {
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? 1 : event.key === 'ArrowRight' || event.key === 'ArrowLeft' ? (current + 1) % 2 : -1;
    if (next < 0) return;
    event.preventDefault();
    setTab((['context', 'rediscover'] as const)[next]);
    tabRefs.current[next]?.focus();
  };
  const rankedFor = useRef<string | null>(null); // note whose list the user explicitly re-ranked
  const rerank = async () => {
    setRr({ busy: true, msg: '' });
    try {
      const r = await remote.aiRerank(activePath!);
      const exclude = hiddenIds();
      rankedFor.current = activePath!;
      setItems(r.suggestions.filter((x) => !exclude.includes(x.id)).slice(0, 8));
      setRr({ busy: false, msg: '' });
    } catch (e) {
      setRr({ busy: false, msg: aiErrorText(tr, e) });
    }
  };

  useEffect(() => { void loadIntel(); remote.aiConfig().then(setAi).catch(() => setAi(null)); }, [loadIntel]);

  useEffect(() => {
    let live = true;
    setItems(null);
    const timer = window.setTimeout(async () => {
      try {
        const exclude = hiddenIds();
        if (tab === 'context') {
          if (!isNote) return void (live && setItems([]));
          if (!canRerank) rankedFor.current = null;
          // a refresh (e.g. decisions reloaded) must keep the user's semantic ranking, not replace it
          const r = canRerank && rankedFor.current === activePath
            ? await remote.aiRerank(activePath!).catch(() => suggest(activePath!, 8, exclude))
            : await suggest(activePath!, 8, exclude);
          if (live) setItems(r.suggestions.filter((s) => !exclude.includes(s.id)));
        } else {
          const r = await rediscoverNotes({ now: Date.now(), context, limit: 12, seed: Math.floor(Date.now() / 86_400_000), exclude, mtimes: treeMtimes() });
          if (live) setItems(r.suggestions.filter((s) => !exclude.includes(s.id)));
        }
      } catch {
        if (live) setItems([]);
      }
    }, 350);
    return () => { live = false; window.clearTimeout(timer); };
  }, [tab, activePath, isNote, version, decisions, tick, context.join('|')]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <>
      <div className="nav-header">
        <span className="nav-title">Orbit</span>
      </div>
      <div className="orbit-tabs pl-tabs" role="tablist">
        {(['context', 'rediscover'] as Tab[]).map((t, i) => (
          <button key={t} ref={(el) => { tabRefs.current[i] = el; }} id={`orbit-tab-${t}`} role="tab" aria-controls="orbit-panel" tabIndex={tab === t ? 0 : -1} aria-selected={tab === t} className={tab === t ? 'active' : ''} onKeyDown={(event) => onTabKeyDown(event, i)} onClick={() => setTab(t)}>
            {tr(t === 'context' ? 'orbit.tabContext' : 'orbit.tabRediscover')}
          </button>
        ))}
      </div>
      <div className="sidebar-body" id="orbit-panel" role="tabpanel" aria-labelledby={`orbit-tab-${tab}`} tabIndex={0}>
        {canRerank && (
          <div className="orbit-actions">
            <button className="pl-btn secondary" data-testid="orbit-rerank" disabled={rr.busy} onClick={() => void rerank()}>{tr('orbit.rerank')}</button>
          </div>
        )}
        {rr.msg && <p role="status" className="orbit-reasons">{rr.msg}</p>}
        {tab === 'context' && !isNote && <div className="orbit-empty">{tr('orbit.openNote')}</div>}
        {items === null && (tab === 'rediscover' || isNote) && <div className="orbit-empty" role="status" aria-live="polite">{tr('orbit.loading')}</div>}
        {items?.length === 0 && (tab === 'rediscover' || isNote) && <div className="orbit-empty">{tr(tab === 'context' ? 'orbit.emptyContext' : 'orbit.emptyRediscover')}</div>}
        <ul className="orbit-list">
          {items?.map((s) => <Item key={s.id} s={s} from={isNote ? activePath : null} ai={ai} onDone={() => setTick((n) => n + 1)} />)}
        </ul>
      </div>
    </>
  );
}
