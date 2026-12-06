import { useEffect, useState } from 'react';
import { aiErrorText } from '../lib/intelText';
import { useT } from '../lib/i18n';
import type { MessageKey } from '../lib/i18n';
import { remote, type AiJournalEntry, type AiView } from '../lib/remote';
import { downloadApiExport } from '../lib/backup';

type PId = 'ollama' | 'openai';
/** Settings writes are applied one after the other so a slow response can never overwrite a newer one. */
let chain: Promise<unknown> = Promise.resolve();
const queued = <T,>(fn: () => Promise<T>): Promise<T> => { const r = chain.then(fn, fn); chain = r.catch(() => {}); return r; };
const FEATURES = ['suggest.explain', 'suggest.embeddings', 'health.review'] as const;

type Opt = (fn: (a: AiView) => AiView, call: () => Promise<AiView>) => Promise<void>;

function Provider({ id, v, reload, opt }: { id: PId; v: AiView['providers'][PId]; reload: (a: AiView) => void; opt: Opt }) {
  const tr = useT();
  const [d, setD] = useState({ baseUrl: v.baseUrl, model: v.model, embedModel: v.embedModel, apiKey: '' });
  const [msg, setMsg] = useState('');
  useEffect(() => setD((x) => ({ ...x, baseUrl: v.baseUrl, model: v.model, embedModel: v.embedModel })), [v.baseUrl, v.model, v.embedModel]);
  const send = async (patch: Record<string, unknown>) => {
    try { reload(await queued(() => remote.aiSetConfig({ providers: { [id]: patch } }))); setMsg(''); } catch (e) { setMsg(aiErrorText(tr, e)); }
  };
  const test = async () => {
    try { await remote.aiTest(id); setMsg(tr('ai.testOk')); } catch (e) { setMsg(tr('ai.testFail', { message: aiErrorText(tr, e) })); }
    remote.aiJournal().catch(() => {});
  };
  return (
    <fieldset className="ai-provider" data-testid={`ai-${id}`}>
      <legend>{tr(`ai.p.${id}` as MessageKey)}</legend>
      <label className="wf-switch"><input type="checkbox" checked={v.enabled} data-testid={`ai-${id}-enabled`} onChange={(e) => { const on = e.target.checked; void opt((a) => ({ ...a, providers: { ...a.providers, [id]: { ...a.providers[id], enabled: on } } }), () => remote.aiSetConfig({ providers: { [id]: { enabled: on } } })); }} /> {tr('ai.enabled')}</label>
      <div className={`pl-chip ${v.dataLeaves ? 'warn' : ''}`} data-testid={`ai-${id}-scope`}>{tr(v.dataLeaves ? 'ai.leaves' : 'ai.stays')}</div>
      <label className="wf-field">{tr('ai.baseUrl')}<input className="pl-input" value={d.baseUrl} onChange={(e) => setD({ ...d, baseUrl: e.target.value })} /></label>
      <label className="wf-field">{tr('ai.model')}<input className="pl-input" value={d.model} onChange={(e) => setD({ ...d, model: e.target.value })} /></label>
      <label className="wf-field">{tr('ai.embedModel')}<input className="pl-input" value={d.embedModel} onChange={(e) => setD({ ...d, embedModel: e.target.value })} /></label>
      {id === 'openai' && (
        <label className="wf-field">{tr('ai.apiKey')}
          <input className="pl-input" type="password" autoComplete="off" value={d.apiKey} placeholder={v.hasKey ? tr('ai.keySaved') : ''} onChange={(e) => setD({ ...d, apiKey: e.target.value })} />
        </label>
      )}
      <div className="orbit-actions">
        <button className="pl-btn" onClick={() => void send({ baseUrl: d.baseUrl, model: d.model, embedModel: d.embedModel, ...(d.apiKey ? { apiKey: d.apiKey } : {}) }).then(() => setD((x) => ({ ...x, apiKey: '' })))}>{tr('ai.save')}</button>
        <button className="pl-btn secondary" disabled={!v.enabled} onClick={() => void test()}>{tr('ai.test')}</button>
        {id === 'openai' && v.hasKey && <button className="pl-btn secondary" onClick={() => void send({ clearKey: true })}>{tr('ai.clearKey')}</button>}
      </div>
      {v.dataLeaves && (
        <label className="wf-switch ai-consent">
          <input type="checkbox" data-testid={`ai-${id}-consent`} checked={v.consent} onChange={(e) => { const on = e.target.checked; void opt((a) => ({ ...a, providers: { ...a.providers, [id]: { ...a.providers[id], consent: on } } }), () => remote.aiConsent(id, on)); }} /> {tr('ai.consent')}
          <small>{v.consent && v.consentAt ? tr('ai.consentSince', { date: new Date(v.consentAt).toLocaleDateString() }) : tr('ai.consentNeeded')}</small>
        </label>
      )}
      {msg && <p role="status" className="orbit-reasons">{msg}</p>}
    </fieldset>
  );
}

export default function IntelligenceSettings() {
  const tr = useT();
  const [ai, setAi] = useState<AiView | null>(null);
  const [journal, setJournal] = useState<AiJournalEntry[]>([]);
  const [err, setErr] = useState('');
  const loadJ = () => remote.aiJournal().then((j) => setJournal(j.entries)).catch(() => {});
  useEffect(() => { remote.aiConfig().then(setAi).catch((e) => setErr((e as Error).message)); void loadJ(); }, []);
  if (!ai) return <div className="orbit-empty">{err || '…'}</div>;
  const reload = (a: AiView) => { setAi(a); void loadJ(); };
  /** Optimistic update: the control reflects the click at once; the server answer (or a reload on failure) is authoritative. */
  const opt: Opt = async (fn, call) => {
    setAi((a) => (a ? fn(a) : a));
    try { reload(await queued(call)); } catch (e) { setErr(aiErrorText(tr, e)); remote.aiConfig().then(setAi).catch(() => {}); }
  };

  return (
    <div className="ai-settings">
      <h3>{tr('ai.title')}</h3>
      <p className="orbit-reasons">{tr('ai.intro')}</p>
      <label className="wf-switch ai-master">
        <input type="checkbox" data-testid="ai-master" checked={ai.enabled} onChange={(e) => { const on = e.target.checked; void opt((a) => ({ ...a, enabled: on }), () => remote.aiSetConfig({ enabled: on })); }} />
        <strong>{tr('ai.master')}</strong>
        <small>{tr('ai.masterDesc')}</small>
      </label>
      {err && <p role="alert" className="orbit-reasons">{err}</p>}
      <Provider id="ollama" v={ai.providers.ollama} reload={reload} opt={opt} />
      <Provider id="openai" v={ai.providers.openai} reload={reload} opt={opt} />
      <h4>{tr('ai.features')}</h4>
      <p className="orbit-reasons">{tr('ai.featuresDesc')}</p>
      {FEATURES.map((f) => (
        <div key={f} className="wf-field ai-feature">
          <div>
            <strong>{tr(`ai.f.${f}` as MessageKey)}</strong>
            <div className="orbit-reasons">{tr(`ai.f.${f}.d` as MessageKey)}</div>
          </div>
          <select className="pl-input" data-testid={`ai-feature-${f}`} aria-label={tr(`ai.f.${f}` as MessageKey)} value={ai.features[f]?.provider ?? ''} onChange={(e) => { const pv = (e.target.value || null) as PId | null; void opt((a) => ({ ...a, features: { ...a.features, [f]: { ...a.features[f], provider: pv } } }), () => remote.aiSetConfig({ features: { [f]: { provider: pv } } })); }}>
            <option value="">{tr('ai.off')}</option>
            {(['ollama', 'openai'] as PId[]).filter((p) => ai.providers[p].enabled).map((p) => <option key={p} value={p}>{tr(`ai.p.${p}` as MessageKey)}</option>)}
          </select>
        </div>
      ))}
      <h4>{tr('ai.journal')}</h4>
      <p className="orbit-reasons">{tr('ai.journalDesc')}</p>
      <div className="orbit-actions" data-testid="ai-journal-export">
        <button className="pl-btn secondary" data-testid="ai-export-json" onClick={() => { void downloadApiExport('/api/intel/ai/journal/export?format=json', 'pluton-ai-journal.json').catch((e) => setErr(aiErrorText(tr, e))); }}>
          {tr('ai.exportJson')}
        </button>
        <button className="pl-btn secondary" data-testid="ai-export-jsonl" onClick={() => { void downloadApiExport('/api/intel/ai/journal/export?format=jsonl', 'pluton-ai-journal.jsonl').catch((e) => setErr(aiErrorText(tr, e))); }}>
          {tr('ai.exportJsonl')}
        </button>
      </div>
      {journal.length === 0 && <div className="orbit-empty">{tr('ai.journalEmpty')}</div>}
      <ul className="ai-journal" data-testid="ai-journal">
        {journal.slice(0, 30).map((j) => (
          <li key={j.at + j.feature}>
            {new Date(j.at).toLocaleString()} · {j.feature === 'test' ? tr('ai.featureTest') : tr(`ai.f.${j.feature}` as MessageKey)} · {tr(`ai.p.${j.provider}` as MessageKey)} · {j.model || tr('ai.modelUnknown')} · {tr(j.remote ? 'ai.sentRemote' : 'ai.sentLocal')} · {tr('ai.chars', { count: j.chars })} · {tr('ai.duration', { ms: j.ms })} · {j.ok ? tr('ai.statusOk') : tr(`ai.err.${j.error}` as MessageKey)}
          </li>
        ))}
      </ul>
      {journal.length > 0 && <button className="pl-btn secondary" data-testid="ai-journal-clear" onClick={async () => {
        if (!window.confirm(tr('ai.journalClearConfirm'))) return;
        await remote.aiClearJournal(); void loadJ();
      }}>{tr('ai.journalClear')}</button>}
    </div>
  );
}
