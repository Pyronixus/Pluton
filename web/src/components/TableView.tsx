import { useCallback, useEffect, useRef, useState } from 'react';
import type { TableResult } from '@pluton/nova-core';
import { useLocale, useT, type MessageKey } from '../lib/i18n';
import { useStore } from '../lib/store';
import { properties, table, useIndexVersion } from '../lib/vaultIndex';
import Icon from './Icon';

const BUILTIN = ['title', 'path', 'tags', 'mtime'] as const;
const DEFAULT_COLUMNS = ['title', 'tags', 'mtime'];
const LIMIT = 500;
const STORAGE_KEY = 'pluton-table-view';

interface ViewConfig {
  query: string;
  columns: string[];
  sort: { key: string; dir: 'asc' | 'desc' } | null;
}

function loadConfig(): ViewConfig {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
    if (raw && typeof raw.query === 'string' && Array.isArray(raw.columns) && raw.columns.every((c: unknown) => typeof c === 'string')) {
      const sort = raw.sort && typeof raw.sort.key === 'string' && (raw.sort.dir === 'asc' || raw.sort.dir === 'desc') ? raw.sort : null;
      return { query: raw.query, columns: raw.columns.slice(0, 24), sort };
    }
  } catch {
    /* corrupt or unavailable → defaults */
  }
  return { query: '', columns: DEFAULT_COLUMNS, sort: null };
}

function saveConfig(c: ViewConfig): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(c));
  } catch {
    /* non-fatal */
  }
}

/** Plain-text rendering of a cell value. */
export function formatCell(col: string, v: unknown, locale: string): string {
  if (v === undefined || v === null || v === '') return '';
  if (col === 'mtime' && typeof v === 'number' && v > 0) {
    const ms = v < 1e11 ? v * 1000 : v;
    return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(ms));
  }
  if (col === 'tags' && Array.isArray(v)) return v.map((t) => `#${t}`).join(' ');
  if (Array.isArray(v)) return v.join(', ');
  if (typeof v === 'boolean') return v ? '✓' : '✗';
  return String(v);
}

export default function TableView() {
  const tr = useT();
  const locale = useLocale();
  const openFile = useStore((s) => s.openFile);
  const openToSide = useStore((s) => s.openToSide);
  const version = useIndexVersion((s) => s.version);
  const [cfg, setCfg] = useState<ViewConfig>(loadConfig);
  const [draft, setDraft] = useState(cfg.query);
  const [result, setResult] = useState<TableResult | null>(null);
  const [error, setError] = useState(false);
  const [props, setProps] = useState<string[]>([]);
  const seq = useRef(0);

  const update = useCallback((patch: Partial<ViewConfig>) => {
    setCfg((c) => {
      const next = { ...c, ...patch };
      saveConfig(next);
      return next;
    });
  }, []);

  // debounce the filter box
  useEffect(() => {
    const id = window.setTimeout(() => draft !== cfg.query && update({ query: draft }), 250);
    return () => window.clearTimeout(id);
  }, [draft, cfg.query, update]);

  useEffect(() => {
    const mine = ++seq.current;
    table({ query: cfg.query, columns: cfg.columns, sort: cfg.sort ?? undefined, limit: LIMIT })
      .then((r) => {
        if (mine !== seq.current) return;
        setResult(r);
        setError(false);
      })
      .catch(() => mine === seq.current && setError(true));
  }, [cfg, version]);

  useEffect(() => {
    properties()
      .then((r) => setProps(r.properties.map((p) => p.key)))
      .catch(() => {});
  }, [version]);

  const label = (col: string) => ((BUILTIN as readonly string[]).includes(col) ? tr(`col.${col}` as MessageKey) : col);
  const toggleSort = (col: string) => {
    const cur = cfg.sort;
    if (!cur || cur.key !== col) update({ sort: { key: col, dir: 'asc' } });
    else if (cur.dir === 'asc') update({ sort: { key: col, dir: 'desc' } });
    else update({ sort: null });
  };
  const addable = [...BUILTIN, ...props.filter((p) => !(BUILTIN as readonly string[]).includes(p))].filter((c) => !cfg.columns.includes(c));

  return (
    <div className="table-view">
      <div className="table-bar">
        <div className="table-filter">
          <Icon name="search" size={14} />
          <input
            className="text-input"
            value={draft}
            placeholder={tr('table.filter')}
            aria-label={tr('table.filter')}
            spellCheck={false}
            onChange={(e) => setDraft(e.target.value)}
          />
        </div>
        <div className="table-cols" role="group" aria-label={tr('table.columns')}>
          {cfg.columns.map((c) => (
            <span key={c} className="table-chip">
              {label(c)}
              {cfg.columns.length > 1 && (
                <button
                  className="table-chip-x"
                  aria-label={tr('table.removeColumn', { name: label(c) })}
                  title={tr('table.removeColumn', { name: label(c) })}
                  onClick={() => update({ columns: cfg.columns.filter((x) => x !== c), sort: cfg.sort?.key === c ? null : cfg.sort })}
                >
                  <Icon name="x" size={11} />
                </button>
              )}
            </span>
          ))}
          {addable.length > 0 && (
            <select
              className="text-input table-add"
              value=""
              aria-label={tr('table.addColumn')}
              onChange={(e) => e.target.value && update({ columns: [...cfg.columns, e.target.value].slice(0, 24) })}
            >
              <option value="">{tr('table.addColumn')}</option>
              {addable.map((c) => (
                <option key={c} value={c}>
                  {label(c)}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {error && <div className="table-msg">{tr('table.error')}</div>}
      {!error && result && result.rows.length === 0 && <div className="table-msg">{tr('table.empty')}</div>}

      {result && result.rows.length > 0 && (
        <div className="table-scroll">
          <table className="nova-table">
            <thead>
              <tr>
                {cfg.columns.map((c) => {
                  const active = cfg.sort?.key === c;
                  return (
                    <th key={c} aria-sort={active ? (cfg.sort!.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                      <button className="th-btn" onClick={() => toggleSort(c)}>
                        {label(c)}
                        {active && <span className="th-arrow">{cfg.sort!.dir === 'asc' ? '▲' : '▼'}</span>}
                      </button>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {result.rows.map((row) => (
                <tr
                  key={row.path}
                  tabIndex={0}
                  title={row.path}
                  onClick={(e) => (e.ctrlKey || e.metaKey ? void openToSide(row.path) : void openFile(row.path))}
                  onKeyDown={(e) => e.key === 'Enter' && void openFile(row.path)}
                >
                  {cfg.columns.map((c) => (
                    <td key={c} className={c === 'title' ? 'td-title' : undefined}>
                      {formatCell(c, c === 'title' ? row.title : row.values[c], locale)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {result && (
        <div className="table-foot">
          {tr('table.count', { count: result.total })}
          {result.total > result.rows.length && <span> · {tr('table.truncated', { shown: result.rows.length, total: result.total })}</span>}
        </div>
      )}
    </div>
  );
}
