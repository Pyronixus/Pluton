import { useCallback, useEffect, useState } from 'react';
import type { Workflow } from '@pluton/nova-core';
import { useT } from '../lib/i18n';
import type { MessageKey } from '../lib/i18n';
import { ApiError, remote } from '../lib/remote';
import { useStore } from '../lib/store';
import { diffWorkflows, type WfChange } from '../lib/wfDiff';

type Version = { revision: number; workflow: Workflow };
type Problem = { message: string; details?: { path: string; message: string }[]; conflict?: boolean };

/** Browse earlier revisions of a workflow, see what restoring one would change, and restore it (as a new revision). */
export default function WorkflowVersions({ id, initial, onClose, onRestored }: { id: string; initial: Workflow; onClose: () => void; onRestored: () => void }) {
  const tr = useT();
  const notify = useStore((s) => s.notify);
  const [current, setCurrent] = useState<Workflow>(initial);
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [error, setError] = useState('');
  const [sel, setSel] = useState<number | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);

  const label = (kind: 'trig' | 'cond' | 'act', type: string) => tr(`wf.${kind}.${type}` as MessageKey);
  const summary = (w: Workflow) => `${w.name} · ${label('trig', w.trigger.type)} · ${tr('wf.ver.counts', { c: w.conditions.length, a: w.actions.length })}`;

  const load = useCallback(async () => {
    setError(''); setProblem(null);
    try {
      const [v, l] = await Promise.all([remote.wfVersions(id), remote.wfList()]);
      const e = l.workflows.find((x) => x.id === id);
      if (e?.workflow) setCurrent(e.workflow);
      setVersions(v.versions); setSel(null); setConfirming(false);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [id]);
  useEffect(() => { void load(); }, [load]);

  const chosen = versions?.find((v) => v.revision === sel) ?? null;
  const diff: WfChange[] = chosen ? diffWorkflows(current, chosen.workflow, label) : [];

  const restore = async () => {
    if (!chosen) return;
    setBusy(true); setProblem(null);
    try {
      // the enabled flag is kept: restoring old content must never silently switch an automation on or off
      const saved = await remote.wfSave(id, { ...chosen.workflow, enabled: current.enabled }, current.revision);
      notify(tr('wf.ver.restored', { from: chosen.revision, to: saved.revision }));
      onRestored();
    } catch (e) {
      setConfirming(false);
      if (e instanceof ApiError && e.code === 'revision-conflict') setProblem({ message: tr('wf.ver.conflict'), conflict: true });
      else if (e instanceof ApiError && Array.isArray(e.details)) setProblem({ message: tr('wf.ver.invalid'), details: e.details as { path: string; message: string }[] });
      else setProblem({ message: tr('wf.ver.failed', { message: (e as Error).message }) });
    } finally {
      setBusy(false);
    }
  };

  const lines = (c: WfChange) => ('removed' in c ? [...c.removed.map((l) => `- ${l}`), ...c.added.map((l) => `+ ${l}`)] : [`- ${c.before}`, `+ ${c.after}`]).join('\n');

  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal wf-modal" role="dialog" aria-modal="true" aria-label={tr('wf.ver.title', { name: current.name })} data-testid="wf-versions" onClick={(e) => e.stopPropagation()}>
        <h4>{tr('wf.ver.title', { name: current.name })}</h4>
        <p className="orbit-reasons">{tr('wf.ver.intro')}</p>
        {error && (
          <div className="orbit-empty" role="alert" data-testid="wf-ver-error">
            {tr('wf.ver.loadFailed', { message: error })} <button className="pl-btn secondary" onClick={() => void load()}>{tr('wf.ver.retry')}</button>
          </div>
        )}
        {!error && versions === null && <div className="orbit-empty" role="status" data-testid="wf-ver-loading">{tr('wf.ver.loading')}</div>}
        {versions && (
          <ul className="orbit-list wf-ver-list">
            <li className="orbit-item pl-row" data-testid="wf-ver-current">
              <div className="orbit-main">
                <strong>{tr('wf.revision', { n: current.revision })}</strong> <span className="pl-chip">{tr('wf.ver.current')}</span>
                <div className="orbit-reasons">{summary(current)}</div>
              </div>
            </li>
            {versions.map((v) => (
              <li key={v.revision} className="orbit-item pl-row" data-testid="wf-ver-item">
                <button className="wf-ver-pick" aria-pressed={sel === v.revision} onClick={() => { setSel(v.revision); setConfirming(false); setProblem(null); }}>
                  <strong>{tr('wf.revision', { n: v.revision })}</strong>
                  <span className="orbit-reasons">{summary(v.workflow)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {versions?.length === 0 && <div className="orbit-empty" data-testid="wf-ver-empty">{tr('wf.ver.empty')}</div>}
        {chosen && (
          <section data-testid="wf-ver-diff">
            <strong>{tr('wf.ver.diffTitle', { n: chosen.revision })}</strong>
            {diff.length === 0 && <p className="orbit-reasons">{tr('wf.ver.same')}</p>}
            {diff.map((c) => (
              <div key={c.field} className="wf-chg" data-field={c.field}>
                <span className="orbit-reasons">{tr(`wf.ver.f.${c.field}` as MessageKey)}</span>
                {'reordered' in c && c.reordered ? <span>{tr('wf.ver.reordered')}</span> : <pre className="wf-diff">{lines(c)}</pre>}
              </div>
            ))}
          </section>
        )}
        {problem && (
          <div className="wf-errors" role="alert" data-testid="wf-ver-problem">
            {problem.message}
            {problem.details && <ul>{problem.details.map((d, i) => <li key={i}><code>{d.path}</code> {d.message}</li>)}</ul>}
            {problem.conflict && <> <button className="pl-btn secondary" data-testid="wf-ver-reload" onClick={() => void load()}>{tr('wf.ver.reload')}</button></>}
          </div>
        )}
        {confirming && chosen && (
          <p className="orbit-confirm" role="alert" data-testid="wf-ver-confirm-text">
            {tr('wf.ver.confirm', { n: chosen.revision, to: current.revision + 1, cur: current.revision, state: tr(current.enabled ? 'wf.ver.stateOn' : 'wf.ver.stateOff') })}
          </p>
        )}
        <div className="orbit-actions wf-footer">
          {chosen && !confirming && <button className="pl-btn" data-testid="wf-ver-restore" disabled={diff.length === 0} onClick={() => setConfirming(true)}>{tr('wf.ver.restore', { n: chosen.revision })}</button>}
          {chosen && confirming && <button className="pl-btn" data-testid="wf-ver-confirm" disabled={busy} onClick={() => void restore()}>{tr('wf.ver.confirmBtn')}</button>}
          <button className="pl-btn secondary" onClick={onClose}>{tr('wf.ver.close')}</button>
        </div>
      </div>
    </div>
  );
}
