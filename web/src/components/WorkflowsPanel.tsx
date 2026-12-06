import { useCallback, useEffect, useState } from 'react';
import type { Operation, ParamSpec, Plan, Workflow, WorkflowCatalog } from '@pluton/nova-core';
import { useT } from '../lib/i18n';
import type { MessageKey } from '../lib/i18n';
import { ApiError, remote, type WfEntry, type WfPreview, type WfProposal, type WfRun } from '../lib/remote';
import { useStore } from '../lib/store';
import { usePending } from '../lib/workflowsState';
import { downloadApiExport } from '../lib/backup';
import WorkflowVersions from './WorkflowVersions';

type Tab = 'list' | 'inbox' | 'history';
type T = ReturnType<typeof useT>;
const GROUPS = ['all', 'any', 'not'];
const lbl = (tr: T, prefix: string, type: string) => tr(`${prefix}.${type}` as MessageKey);

/** ---- Plan preview (shared by manual runs and proposals) ---- */
function OpView({ op, tr }: { op: Operation; tr: T }) {
  if (op.kind === 'write')
    return (
      <div className="wf-op">
        <strong>{tr('wf.willChange', { path: op.path })}</strong>
        <pre className="wf-diff">{op.preview.removed.map((l) => `- ${l}`).join('\n')}{op.preview.removed.length ? '\n' : ''}{op.preview.added.map((l) => `+ ${l}`).join('\n')}</pre>
      </div>
    );
  if (op.kind === 'create')
    return (
      <div className="wf-op">
        <strong>{tr('wf.willCreate', { path: op.path })}</strong>
        <pre className="wf-diff">{op.content.split('\n').slice(0, 12).map((l) => `+ ${l}`).join('\n')}</pre>
      </div>
    );
  if (op.kind === 'notice') return <div className="wf-op">{tr('wf.notice', { text: op.message })}</div>;
  return <div className="wf-op wf-skip">{tr('wf.skipped', { action: lbl(tr, 'wf.act', op.action), reason: lbl(tr, 'wf.reason', op.reason) })}</div>;
}
const PlanView = ({ plans, tr }: { plans: Plan[]; tr: T }) => (
  <div className="wf-plans">{plans.map((p) => p.operations.map((o, i) => <OpView key={`${p.path}${i}`} op={o} tr={tr} />))}</div>
);

/** ---- Param fields ---- */
function Field({ spec, value, onChange, tr }: { spec: ParamSpec; value: unknown; onChange: (v: unknown) => void; tr: T }) {
  const label = lbl(tr, 'wf.param', spec.name);
  if (spec.type === 'boolean')
    return <label className="wf-field"><input type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} /> {label}</label>;
  if (spec.type === 'text')
    return <label className="wf-field">{label}<textarea className="pl-input" rows={3} value={String(value ?? '')} onChange={(e) => onChange(e.target.value)} /></label>;
  if (spec.type === 'number')
    return <label className="wf-field">{label}<input className="pl-input" type="number" value={value === undefined ? '' : Number(value)} onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))} /></label>;
  return <label className="wf-field">{label}<input className="pl-input" value={String(value ?? '')} aria-required={spec.required} onChange={(e) => onChange(e.target.value || undefined)} /></label>;
}

function Block({ kind, item, catalog, onChange, onRemove, tr }: { kind: 'conditions' | 'actions'; item: { type: string; [k: string]: unknown }; catalog: WorkflowCatalog; onChange: (v: { type: string; [k: string]: unknown }) => void; onRemove: () => void; tr: T }) {
  const defs = kind === 'conditions' ? catalog.conditions : catalog.actions;
  const def = defs.find((d) => d.type === item.type);
  const prefix = kind === 'conditions' ? 'wf.cond' : 'wf.act';
  const isGroup = kind === 'conditions' && GROUPS.includes(item.type);
  const [raw, setRaw] = useState(() => JSON.stringify(item.conditions ?? [], null, 1));
  return (
    <div className="wf-block">
      <div className="wf-block-head">
        <select className="pl-input" value={item.type} aria-label={tr(kind === 'conditions' ? 'wf.conditions' : 'wf.actions')} onChange={(e) => onChange(GROUPS.includes(e.target.value) ? { type: e.target.value, conditions: [] } : { type: e.target.value })}>
          {defs.map((d) => <option key={d.type} value={d.type}>{lbl(tr, prefix, d.type)}</option>)}
          {kind === 'conditions' && GROUPS.map((g) => <option key={g} value={g}>{lbl(tr, 'wf.cond', g)}</option>)}
        </select>
        <button className="pl-btn secondary" onClick={onRemove}>{tr('wf.remove')}</button>
      </div>
      {kind === 'actions' && def && 'risk' in def && <span className="pl-chip">{tr(`wf.risk.${(def as { risk: string }).risk}` as MessageKey)}</span>}
      {isGroup ? (
        <textarea className="pl-input wf-json-small" aria-label="JSON" rows={4} value={raw} onChange={(e) => { setRaw(e.target.value); try { onChange({ type: item.type, conditions: JSON.parse(e.target.value) }); } catch { /* keep typing */ } }} />
      ) : (
        def?.params.map((p) => <Field key={p.name} spec={p} tr={tr} value={item[p.name]} onChange={(v) => { const n = { ...item }; if (v === undefined) delete n[p.name]; else n[p.name] = v; onChange(n); }} />)
      )}
    </div>
  );
}

/** ---- Editor ---- */
const blank = (id: string): Record<string, unknown> => ({ schema: 1, id, name: '', description: '', enabled: false, trigger: { type: 'manual' }, conditions: [], actions: [{ type: 'notice', message: '{{title}}' }] });

function Editor({ entry, catalog, onClose, onSaved }: { entry: WfEntry | null; catalog: WorkflowCatalog; onClose: () => void; onSaved: () => void }) {
  const tr = useT();
  const notify = useStore((s) => s.notify);
  const isNew = !entry;
  const [wf, setWf] = useState<Record<string, any>>(() => (entry?.workflow ? { ...entry.workflow } : blank('')));
  const [tab, setTab] = useState<'form' | 'json'>('form');
  const [json, setJson] = useState('');
  const [errors, setErrors] = useState<{ path: string; message: string }[]>([]);
  const trig = catalog.triggers.find((t) => t.type === wf.trigger?.type);
  const patch = (o: Record<string, unknown>) => setWf((w) => ({ ...w, ...o }));
  const setList = (k: 'conditions' | 'actions', i: number, v: unknown | null) => setWf((w) => { const a = [...w[k]]; if (v === null) a.splice(i, 1); else a[i] = v; return { ...w, [k]: a }; });

  const save = async () => {
    let doc = wf;
    if (tab === 'json') {
      try { doc = JSON.parse(json); } catch (e) { return setErrors([{ path: '', message: (e as Error).message }]); }
    }
    const id = isNew ? String(doc.id || wf.id) : entry!.id;
    try {
      await remote.wfSave(id, doc, entry?.workflow?.revision);
      notify(tr('wf.saved'));
      onSaved();
    } catch (e) {
      if (e instanceof ApiError && Array.isArray(e.details)) setErrors(e.details as { path: string; message: string }[]);
      else setErrors([{ path: '', message: tr('wf.saveFailed', { message: (e as Error).message }) }]);
    }
  };

  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal wf-modal" role="dialog" aria-modal="true" aria-label={tr('wf.edit')} onClick={(e) => e.stopPropagation()}>
        <div className="pl-tabs" role="tablist">
          <button role="tab" aria-selected={tab === 'form'} className={tab === 'form' ? 'active' : ''} onClick={() => { if (tab === 'json') { try { setWf(JSON.parse(json)); } catch { return; } } setTab('form'); }}>{tr('wf.formTab')}</button>
          <button role="tab" aria-selected={tab === 'json'} className={tab === 'json' ? 'active' : ''} onClick={() => { setJson(JSON.stringify(wf, null, 2)); setTab('json'); }}>{tr('wf.jsonTab')}</button>
        </div>
        {tab === 'json' ? (
          <textarea className="pl-input wf-json" aria-label="JSON" spellCheck={false} value={json} onChange={(e) => setJson(e.target.value)} />
        ) : (
          <div className="wf-form">
            {isNew && <label className="wf-field">{tr('wf.id')}<input className="pl-input" data-testid="wf-id" value={wf.id} onChange={(e) => patch({ id: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-') })} /></label>}
            <label className="wf-field">{tr('wf.name')}<input className="pl-input" data-testid="wf-name" value={wf.name} onChange={(e) => patch({ name: e.target.value })} /></label>
            <label className="wf-field">{tr('wf.description')}<input className="pl-input" value={wf.description ?? ''} onChange={(e) => patch({ description: e.target.value })} /></label>
            <h4>{tr('wf.trigger')}</h4>
            <select className="pl-input" data-testid="wf-trigger" value={wf.trigger.type} onChange={(e) => patch({ trigger: { type: e.target.value } })}>
              {catalog.triggers.map((t) => <option key={t.type} value={t.type}>{lbl(tr, 'wf.trig', t.type)}</option>)}
            </select>
            {trig?.params.map((p) => <Field key={p.name} spec={p} tr={tr} value={wf.trigger[p.name]} onChange={(v) => { const t = { ...wf.trigger }; if (v === undefined) delete t[p.name]; else t[p.name] = v; patch({ trigger: t }); }} />)}
            <h4>{tr('wf.conditions')}</h4>
            {wf.conditions.map((c: any, i: number) => <Block key={i} kind="conditions" item={c} catalog={catalog} tr={tr} onChange={(v) => setList('conditions', i, v)} onRemove={() => setList('conditions', i, null)} />)}
            <button className="pl-btn secondary" onClick={() => patch({ conditions: [...wf.conditions, { type: catalog.conditions[0].type }] })}>{tr('wf.addCondition')}</button>
            <h4>{tr('wf.actions')}</h4>
            {wf.actions.map((a: any, i: number) => <Block key={i} kind="actions" item={a} catalog={catalog} tr={tr} onChange={(v) => setList('actions', i, v)} onRemove={() => setList('actions', i, null)} />)}
            <button className="pl-btn secondary" data-testid="wf-add-action" onClick={() => patch({ actions: [...wf.actions, { type: 'add-tag' }] })}>{tr('wf.addAction')}</button>
          </div>
        )}
        {errors.length > 0 && <ul className="wf-errors" role="alert">{errors.map((e, i) => <li key={i}><code>{e.path}</code> {e.message}</li>)}</ul>}
        <div className="orbit-actions wf-footer">
          <button className="pl-btn" data-testid="wf-save" onClick={() => void save()}>{tr('wf.save')}</button>
          <button className="pl-btn secondary" onClick={onClose}>{tr('wf.cancel')}</button>
        </div>
      </div>
    </div>
  );
}

/** ---- Manual run: preview → confirm ---- */
function RunDialog({ wf, onClose, onDone }: { wf: Workflow; onClose: () => void; onDone: () => void }) {
  const tr = useT();
  const notify = useStore((s) => s.notify);
  const activePath = useStore((s) => s.activePath);
  const canNote = !!activePath && /\.(md|markdown)$/i.test(activePath);
  const [scope, setScope] = useState<'note' | 'vault'>(canNote ? 'note' : 'vault');
  const [pv, setPv] = useState<WfPreview | null>(null);
  const [msg, setMsg] = useState('');
  const preview = async () => {
    setMsg('');
    try { setPv(await remote.wfPreview(wf.id, scope, scope === 'note' ? activePath! : undefined)); } catch (e) { setMsg((e as Error).message); }
  };
  const apply = async () => {
    try {
      const r = await remote.wfRun(wf.id, scope, scope === 'note' ? activePath! : undefined, pv!.digest);
      notify(tr('wf.applied', { count: r.results.filter((x) => x.status === 'applied').length }));
      onDone();
    } catch (e) {
      setMsg(e instanceof ApiError && e.code === 'stale-preview' ? tr('wf.stale') : (e as Error).message);
      setPv(null);
    }
  };
  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal wf-modal" role="dialog" aria-modal="true" aria-label={tr('wf.previewTitle')} onClick={(e) => e.stopPropagation()}>
        <h3>{wf.name}</h3>
        <div className="wf-scope">
          <label><input type="radio" name="scope" disabled={!canNote} checked={scope === 'note'} onChange={() => { setScope('note'); setPv(null); }} /> {tr('wf.scopeNote')}</label>
          <label><input type="radio" name="scope" checked={scope === 'vault'} onChange={() => { setScope('vault'); setPv(null); }} /> {tr('wf.scopeVault')}</label>
        </div>
        {!pv && <button className="pl-btn" data-testid="wf-preview" onClick={() => void preview()}>{tr('wf.previewTitle')}</button>}
        {msg && <p role="alert" className="wf-errors">{msg}</p>}
        {pv && (
          <>
            <p><strong>{tr('wf.affected', { count: pv.affected })}</strong></p>
            {pv.truncated && <p className="orbit-reasons">{tr('wf.truncated', { count: pv.affected })}</p>}
            {pv.plans.length === 0 || (pv.affected === 0 && !pv.plans.some((p) => p.operations.length)) ? <p>{tr('wf.nothing')}</p> : <PlanView plans={pv.plans} tr={tr} />}
          </>
        )}
        <div className="orbit-actions wf-footer">
          {pv && pv.affected > 0 && <button className="pl-btn" data-testid="wf-confirm" onClick={() => void apply()}>{tr('wf.confirm')}</button>}
          <button className="pl-btn secondary" onClick={onClose}>{tr('wf.cancel')}</button>
        </div>
      </div>
    </div>
  );
}

/** ---- Panel ---- */
export default function WorkflowsPanel() {
  const tr = useT();
  const notify = useStore((s) => s.notify);
  const refreshPending = usePending((s) => s.refresh);
  const pending = usePending((s) => s.count);
  const [tab, setTab] = useState<Tab>('list');
  const [list, setList] = useState<WfEntry[] | null>(null);
  const [catalog, setCatalog] = useState<WorkflowCatalog | null>(null);
  const [proposals, setProposals] = useState<WfProposal[]>([]);
  const [runs, setRuns] = useState<WfRun[]>([]);
  const [editing, setEditing] = useState<WfEntry | 'new' | null>(null);
  const [running, setRunning] = useState<Workflow | null>(null);
  const [versioning, setVersioning] = useState<Workflow | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const [l, p, h] = await Promise.all([remote.wfList(), remote.wfProposals(), remote.wfHistory()]);
      setList(l.workflows); setProposals(p.proposals); setRuns(h.runs); setError('');
      void refreshPending();
    } catch (e) {
      setError((e as Error).message);
    }
  }, [refreshPending]);

  useEffect(() => {
    void load();
    remote.wfCatalog().then(setCatalog).catch(() => {});
    const h = () => void load();
    window.addEventListener('pluton-workflow', h);
    return () => window.removeEventListener('pluton-workflow', h);
  }, [load]);

  const toggle = async (e: WfEntry) => {
    if (!e.workflow) return;
    try { await remote.wfSave(e.id, { ...e.workflow, enabled: !e.workflow.enabled }, e.workflow.revision); } catch (err) { notify((err as Error).message); }
    void load();
  };
  const remove = async (e: WfEntry) => {
    if (!window.confirm(tr('wf.deleteConfirm', { name: e.workflow?.name ?? e.id }))) return;
    await remote.wfDelete(e.id).catch((err) => notify(err.message));
    void load();
  };
  const approve = async (p: WfProposal) => {
    try {
      const r = await remote.wfApprove(p.id, p.digest);
      notify(tr('wf.applied', { count: r.results.filter((x) => x.status === 'applied').length }));
    } catch (e) {
      notify(e instanceof ApiError && (e.code === 'stale-preview' || e.code === 'workflow-changed') ? tr('wf.stale') : (e as Error).message);
    }
    void load();
  };
  const undo = async (r: WfRun) => {
    try {
      const u = await remote.wfUndo(r.id);
      notify(tr('wf.undoDone', { count: u.restored.length }) + (u.skipped.length ? ` · ${tr('wf.undoSkipped', { count: u.skipped.length })}` : ''));
    } catch (e) { notify((e as Error).message); }
    void load();
  };

  return (
    <>
      <div className="nav-header">
        <span className="nav-title">{tr('wf.title')}</span>
        <button className="nav-action" data-testid="wf-new" title={tr('wf.new')} aria-label={tr('wf.new')} onClick={() => setEditing('new')}>＋</button>
      </div>
      <div className="pl-tabs wf-tabs" role="tablist">
        {(['list', 'inbox', 'history'] as Tab[]).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'active' : ''} data-testid={`wf-tab-${t}`} onClick={() => setTab(t)}>
            {tr(`wf.tab.${t}` as MessageKey)}{t === 'inbox' && pending > 0 ? ` (${pending})` : ''}
          </button>
        ))}
      </div>
      <div className="sidebar-body wf-body">
        <p className="orbit-reasons wf-safety">{tr('wf.safety')}</p>
        {error && <div className="orbit-empty" role="alert">{error}</div>}
        {tab === 'list' && (
          <>
            <div className="orbit-actions" data-testid="wf-revisions-export">
              <button className="pl-btn secondary" data-testid="wf-revisions-export-json" onClick={() => { void downloadApiExport('/api/workflows/versions/export?format=json', 'pluton-workflow-revisions.json').catch((e) => notify((e as Error).message)); }}>{tr('wf.exportRevisionsJson')}</button>
              <button className="pl-btn secondary" data-testid="wf-revisions-export-jsonl" onClick={() => { void downloadApiExport('/api/workflows/versions/export?format=jsonl', 'pluton-workflow-revisions.jsonl').catch((e) => notify((e as Error).message)); }}>{tr('wf.exportRevisionsJsonl')}</button>
            </div>
            {list?.length === 0 && <div className="orbit-empty">{tr('wf.empty')}</div>}
            <ul className="orbit-list">
              {list?.map((e) => (
                <li key={e.id} className="orbit-item pl-row" data-testid="wf-item">
                  <div className="orbit-main">
                    {e.workflow ? (
                      <>
                        <label className="wf-switch"><input type="checkbox" checked={e.workflow.enabled} aria-label={`${tr('wf.enabled')}: ${e.workflow.name}`} onChange={() => void toggle(e)} /> <strong>{e.workflow.name}</strong></label>
                        <div className="orbit-reasons">{lbl(tr, 'wf.trig', e.workflow.trigger.type)} · {tr('wf.revision', { n: e.workflow.revision })}</div>
                        {e.workflow.description && <div className="orbit-reasons">{e.workflow.description}</div>}
                        <div className="orbit-actions">
                          <button className="pl-btn secondary" onClick={() => setRunning(e.workflow)}>{tr('wf.run')}</button>
                          <button className="pl-btn secondary" onClick={() => setEditing(e)}>{tr('wf.edit')}</button>
                          <button className="pl-btn secondary" data-testid="wf-versions-btn" onClick={() => setVersioning(e.workflow)}>{tr('wf.versions')}</button>
                          <button className="pl-btn secondary" onClick={() => void remove(e)}>{tr('wf.delete')}</button>
                        </div>
                      </>
                    ) : (
                      <>
                        <strong>{e.id}</strong> <span className="pl-chip">{tr('wf.invalid')}</span>
                        <ul className="wf-errors">{e.errors.map((x, i) => <li key={i}><code>{x.path}</code> {x.message}</li>)}</ul>
                        <button className="pl-btn secondary" onClick={() => void remove(e)}>{tr('wf.delete')}</button>
                      </>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
        {tab === 'inbox' && (
          <>
            {proposals.length === 0 && <div className="orbit-empty">{tr('wf.proposalsEmpty')}</div>}
            <ul className="orbit-list">
              {proposals.map((p) => (
                <li key={p.id} className="orbit-item pl-row" data-testid="wf-proposal">
                  <div className="orbit-main">
                    <strong>{p.name}</strong>
                    <PlanView plans={[p.plan]} tr={tr} />
                    <div className="orbit-actions">
                      <button className="pl-btn" data-testid="wf-approve" onClick={() => void approve(p)}>{tr('wf.approve')}</button>
                      <button className="pl-btn secondary" onClick={() => void remote.wfReject(p.id).then(load)}>{tr('wf.reject')}</button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
        {tab === 'history' && (
          <>
            <div className="orbit-actions" data-testid="wf-history-export">
              <button className="pl-btn secondary" data-testid="wf-history-export-json" onClick={() => { void downloadApiExport('/api/workflows/history/export?format=json', 'pluton-workflow-history.json').catch((e) => notify((e as Error).message)); }}>{tr('wf.exportHistoryJson')}</button>
              <button className="pl-btn secondary" data-testid="wf-history-export-jsonl" onClick={() => { void downloadApiExport('/api/workflows/history/export?format=jsonl', 'pluton-workflow-history.jsonl').catch((e) => notify((e as Error).message)); }}>{tr('wf.exportHistoryJsonl')}</button>
            </div>
            {runs.length === 0 && <div className="orbit-empty">{tr('wf.historyEmpty')}</div>}
            <ul className="orbit-list">
              {runs.map((r) => (
                <li key={r.id} className="orbit-item pl-row" data-testid="wf-run">
                  <div className="orbit-main">
                    <strong>{r.name}</strong>
                    <div className="orbit-reasons">{new Date(r.at).toLocaleString()} · {tr(`wf.mode.${r.mode}` as MessageKey)}</div>
                    {r.results.map((x, i) => <div key={i} className="orbit-reasons">{x.status === 'applied' ? '✓' : '–'} {x.path}{x.reason ? ` (${x.reason})` : ''}</div>)}
                    {r.notices.map((n, i) => <div key={i} className="orbit-reasons">{n}</div>)}
                    {r.undone ? <span className="pl-chip">{tr('wf.undone')}</span> : r.undoable && <button className="pl-btn secondary" onClick={() => void undo(r)}>{tr('wf.undo')}</button>}
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
      {editing && catalog && <Editor entry={editing === 'new' ? null : editing} catalog={catalog} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void load(); }} />}
      {versioning && <WorkflowVersions id={versioning.id} initial={versioning} onClose={() => setVersioning(null)} onRestored={() => { setVersioning(null); void load(); }} />}
      {running && <RunDialog wf={running} onClose={() => setRunning(null)} onDone={() => { setRunning(null); void load(); }} />}
    </>
  );
}
