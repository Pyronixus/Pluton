import { useCallback, useEffect, useState } from 'react';
import type { HealthCategory, HealthIssue, HealthReport } from '@pluton/nova-core';
import { useIntel, treeMtimes } from '../lib/intel';
import { aiErrorText, issueText, noteName } from '../lib/intelText';
import { useLocale, useT } from '../lib/i18n';
import { remote, type AiView } from '../lib/remote';
import { useStore } from '../lib/store';
import { healthReport, useIndexVersion } from '../lib/vaultIndex';
import Icon from './Icon';

const CATS: HealthCategory[] = ['links', 'relations', 'duplicates', 'structure', 'stale'];
const PAGE = 60;

function Row({ i, ai, onIgnore }: { i: HealthIssue; ai: AiView | null; onIgnore: () => void }) {
  const tr = useT();
  const locale = useLocale();
  const openFile = useStore((s) => s.openFile);
  const [verdict, setVerdict] = useState<string | null>(null);
  const reviewable = i.code === 'probable-duplicate' || i.code === 'duplicate-title';
  const canAi = reviewable && ai?.enabled && ai.features['health.review']?.provider && i.related?.[0];
  const check = async () => {
    try {
      const r = await remote.aiReviewDuplicate(i.path, i.related![0], locale);
      setVerdict(`${tr(`health.ai.${r.verdict}` as 'health.ai.unsure')}${r.reason ? ` — ${r.reason}` : ''}`);
    } catch (e) {
      setVerdict(aiErrorText(tr, e));
    }
  };
  return (
    <li className={`health-item sev-${i.severity}`} data-testid="health-item" data-code={i.code}>
      <div className="health-main">
        <span className="health-sev" aria-label={i.severity}>{i.severity === 'error' ? '●' : i.severity === 'warning' ? '▲' : '○'}</span>
        <div>
          {i.path && <a role="link" tabIndex={0} className="health-note" onClick={() => void openFile(i.path)} onKeyDown={(e) => e.key === 'Enter' && void openFile(i.path)}>{noteName(i.path)}</a>}
          <div className="health-msg">{issueText(tr, i)}</div>
          {verdict && <div className="orbit-ai"><span className="pl-chip">{tr('orbit.aiBadge')}</span> {verdict}</div>}
        </div>
      </div>
      <div className="orbit-actions">
        {i.related?.[0] && <button className="pl-btn secondary" onClick={() => void openFile(i.related![0])}>{noteName(i.related[0])}</button>}
        {canAi && !verdict && <button className="pl-btn secondary" onClick={() => void check()}>{tr('health.checkAi')}</button>}
        <button className="pl-btn secondary" onClick={onIgnore}>{tr('health.ignore')}</button>
      </div>
    </li>
  );
}

export default function HealthPanel() {
  const tr = useT();
  const version = useIndexVersion((s) => s.version);
  const ignored = useIntel((s) => s.ignored);
  const ignore = useIntel((s) => s.ignore);
  const loadIntel = useIntel((s) => s.load);
  const [report, setReport] = useState<HealthReport | null>(null);
  const [cat, setCat] = useState<HealthCategory | 'all'>('all');
  const [limit, setLimit] = useState(PAGE);
  const [ai, setAi] = useState<AiView | null>(null);

  const run = useCallback(async () => {
    try {
      const r = await healthReport({ now: Date.now(), ignore: Object.keys(useIntel.getState().ignored), mtimes: treeMtimes() });
      setReport(r.report);
    } catch {
      setReport(null);
    }
  }, []);

  useEffect(() => { void loadIntel(); remote.aiConfig().then(setAi).catch(() => setAi(null)); }, [loadIntel]);
  useEffect(() => {
    const t = window.setTimeout(() => void run(), 400);
    return () => window.clearTimeout(t);
  }, [run, version, ignored]);

  const issues = (report?.issues ?? []).filter((i) => cat === 'all' || i.category === cat);
  const nIgnored = Object.keys(ignored).length;

  return (
    <>
      <div className="nav-header">
        <span className="nav-title">{tr('health.title')}</span>
        <button className="nav-action" title={tr('health.refresh')} aria-label={tr('health.refresh')} onClick={() => void run()}><Icon name="refresh-cw" size={16} /></button>
      </div>
      <div className="sidebar-body health-body">
        {report && (
          <div className="health-summary">
            <div className={`health-score ${report.score >= 80 ? 'good' : report.score >= 50 ? 'mid' : 'low'}`} data-testid="health-score" role="img" aria-label={tr('health.score', { score: report.score })}>{report.score}</div>
            <div>
              <strong>{tr('health.score', { score: report.score })}</strong>
              <div className="orbit-reasons">{tr('health.notes', { count: report.notes })}</div>
            </div>
          </div>
        )}
        {report && (
          <div className="health-cats" role="group">
            <button className={`pl-chip is-button ${cat === 'all' ? 'active' : ''}`} aria-pressed={cat === 'all'} onClick={() => { setCat('all'); setLimit(PAGE); }}>{Object.values(report.counts).reduce((a, b) => a + b, 0)}</button>
            {CATS.map((c) => (
              <button key={c} className={`pl-chip is-button ${cat === c ? 'active' : ''}`} aria-pressed={cat === c} disabled={!report.counts[c]} onClick={() => { setCat(c); setLimit(PAGE); }}>
                {tr(`health.cat.${c}` as 'health.cat.links')} · {report.counts[c]}
              </button>
            ))}
          </div>
        )}
        {report && issues.length === 0 && <div className="orbit-empty" data-testid="health-ok">{tr('health.allGood')}</div>}
        <ul className="orbit-list">
          {issues.slice(0, limit).map((i) => <Row key={i.id} i={i} ai={ai} onIgnore={() => ignore(i.id, true)} />)}
        </ul>
        {issues.length > limit && <button className="pl-btn secondary health-more" onClick={() => setLimit((n) => n + PAGE)}>… {issues.length - limit}</button>}
        {nIgnored > 0 && (
          <div className="orbit-reasons health-ignored">
            {tr('health.ignored', { count: nIgnored })} ·{' '}
            <a role="button" tabIndex={0} onClick={() => Object.keys(ignored).forEach((id) => ignore(id, false))}>{tr('health.restore')}</a>
          </div>
        )}
      </div>
    </>
  );
}
