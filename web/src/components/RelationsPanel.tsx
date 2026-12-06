import { useEffect, useState } from 'react';
import type { Diagnostic, RelatedReason, RelatedSuggestion, Relation } from '@pluton/nova-core';
import { useT, type MessageKey } from '../lib/i18n';
import { en } from '../lib/locales/en';
import { useStore } from '../lib/store';
import { related as fetchRelated, relations as fetchRelations, useIndexVersion } from '../lib/vaultIndex';

const MD_RE = /\.(md|markdown)$/i;
const noteName = (p: string) => (p.split('/').pop() ?? p).replace(MD_RE, '');

type T = ReturnType<typeof useT>;

/** Localized label of a relation type; custom types fall back to their own name. */
export function typeLabel(tr: T, type: string): string {
  const key = `rel.type.${type}`;
  return key in en ? tr(key as MessageKey) : type;
}

export function reasonText(tr: T, r: RelatedReason, nameOf: (p: string) => string = noteName): string {
  switch (r.code) {
    case 'shared-tags':
      return tr('rel.reason.sharedTags', { tags: r.tags.map((t) => `#${t}`).join(' ') });
    case 'mentions-title':
      return tr('rel.reason.mentions');
    case 'two-hops':
      return tr('rel.reason.twoHops', { via: r.via.map(nameOf).join(', ') });
    case 'shares-relation':
      return tr('rel.reason.sharesRelation', { type: typeLabel(tr, r.type), via: nameOf(r.via) });
  }
}

export function diagnosticText(tr: T, d: Diagnostic): string {
  const key = `diag.${d.code}`;
  return key in en ? tr(key as MessageKey, { key: d.key ?? '', target: d.target ?? '' }) : d.message;
}

interface Data {
  outgoing: Relation[];
  incoming: Relation[];
  diagnostics: Diagnostic[];
  related: RelatedSuggestion[];
}

export default function RelationsPanel() {
  const tr = useT();
  const activePath = useStore((s) => s.activePath);
  const openFile = useStore((s) => s.openFile);
  const version = useIndexVersion((s) => s.version);
  const [data, setData] = useState<Data | null>(null);

  useEffect(() => {
    if (!activePath || !MD_RE.test(activePath)) {
      setData(null);
      return;
    }
    let live = true;
    Promise.all([fetchRelations(activePath), fetchRelated(activePath, 8)])
      .then(([r, rel]) => live && setData({ outgoing: r.outgoing, incoming: r.incoming, diagnostics: r.diagnostics ?? [], related: rel.related }))
      .catch(() => live && setData(null));
    return () => {
      live = false;
    };
  }, [activePath, version]);

  if (!activePath || !MD_RE.test(activePath)) return <div className="rel-empty">{tr('rel.noNote')}</div>;
  if (!data) return null;
  const hasRelations = data.outgoing.length + data.incoming.length > 0;

  return (
    <div className="rel-panel">
      {!hasRelations && data.diagnostics.length === 0 && <div className="rel-empty">{tr('rel.empty')}</div>}

      {data.outgoing.length > 0 && (
        <section>
          <h4 className="rel-h">{tr('rel.declared')}</h4>
          {data.outgoing.map((r, i) => (
            <div key={`${r.type}:${r.target}:${i}`} className="rel-row">
              <span className="rel-type">{typeLabel(tr, r.type)}</span>
              {r.to ? (
                <button className="rel-link" onClick={() => void openFile(r.to!)} title={r.to}>
                  {noteName(r.to)}
                </button>
              ) : (
                <span className="rel-missing" title={r.target}>
                  {r.target} <em>({tr('rel.missing')})</em>
                </span>
              )}
            </div>
          ))}
        </section>
      )}

      {data.incoming.length > 0 && (
        <section>
          <h4 className="rel-h">{tr('rel.incoming')}</h4>
          {data.incoming.map((r, i) => (
            <div key={`${r.type}:${r.from}:${i}`} className="rel-row">
              <span className="rel-type">{typeLabel(tr, r.type)}</span>
              <button className="rel-link" onClick={() => void openFile(r.from)} title={r.from}>
                {noteName(r.from)}
              </button>
            </div>
          ))}
        </section>
      )}

      {data.diagnostics.length > 0 && (
        <section>
          <h4 className="rel-h">{tr('rel.issues')}</h4>
          {data.diagnostics.map((d, i) => (
            <div key={i} className="rel-issue">
              {diagnosticText(tr, d)}
            </div>
          ))}
        </section>
      )}

      {data.related.length > 0 && (
        <section>
          <h4 className="rel-h">{tr('rel.related')}</h4>
          {data.related.map((s) => (
            <div key={s.path} className="rel-suggestion">
              <button className="rel-link" onClick={() => void openFile(s.path)} title={s.path}>
                {s.title}
              </button>
              <div className="rel-reasons">{s.reasons.map((r) => reasonText(tr, r)).join(' · ')}</div>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
