import { useEffect, useMemo, useRef, useState } from 'react';
import { forceCollide, forceLink, forceManyBody, forceRadial, forceSimulation, type SimulationLinkDatum, type SimulationNodeDatum } from 'd3-force';
import type { GraphEdge, LocalGraph as LocalGraphData, LocalGraphNode } from '@pluton/nova-core';
import { useT } from '../lib/i18n';
import { relationStyle, sortTypes } from '../lib/relationStyle';
import { useStore } from '../lib/store';
import { localGraph, useIndexVersion } from '../lib/vaultIndex';
import { typeLabel } from './RelationsPanel';

const MD_RE = /\.(md|markdown)$/i;
const STORAGE_KEY = 'pluton-local-graph';
const RING = 92; // px between depth rings
const PLAIN = '__links__';

interface Prefs {
  depth: number;
  hide: string[]; // relation types hidden; PLAIN = plain links hidden
}
function loadPrefs(): Prefs {
  try {
    const r = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
    if (r && [1, 2, 3].includes(r.depth) && Array.isArray(r.hide) && r.hide.every((x: unknown) => typeof x === 'string')) return { depth: r.depth, hide: r.hide.slice(0, 60) };
  } catch {
    /* defaults */
  }
  return { depth: 1, hide: [] };
}

interface SimNode extends SimulationNodeDatum, LocalGraphNode {}
interface Laid {
  nodes: SimNode[];
  edges: { edge: GraphEdge; s: SimNode; t: SimNode }[];
  box: { x: number; y: number; w: number; h: number };
}

/** Deterministic radial layout: the centre note in the middle, one ring per hop. */
export function layout(g: LocalGraphData): Laid {
  const nodes: SimNode[] = g.nodes.map((n, i) => ({ ...n, x: Math.cos(i) * (n.depth * RING), y: Math.sin(i) * (n.depth * RING) }));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const links = g.edges.flatMap((e) => (byId.has(e.source) && byId.has(e.target) ? [{ source: e.source, target: e.target }] : []));
  const center = nodes.find((n) => n.depth === 0);
  if (center) {
    center.fx = 0;
    center.fy = 0;
  }
  const sim = forceSimulation<SimNode>(nodes)
    .force('link', forceLink<SimNode, SimulationLinkDatum<SimNode>>(links).id((d) => d.id).distance(RING * 0.8).strength(0.35))
    .force('charge', forceManyBody().strength(-260))
    .force('collide', forceCollide(24))
    .force('ring', forceRadial<SimNode>((d) => d.depth * RING, 0, 0).strength(1))
    .stop();
  for (let i = 0; i < 260; i++) sim.tick();
  const xs = nodes.map((n) => n.x ?? 0);
  const ys = nodes.map((n) => n.y ?? 0);
  const pad = 54;
  const minX = Math.min(...xs) - pad;
  const maxX = Math.max(...xs) + pad;
  const minY = Math.min(...ys) - pad * 0.7;
  const maxY = Math.max(...ys) + pad;
  return {
    nodes,
    edges: g.edges.flatMap((e) => {
      const s = byId.get(e.source);
      const t = byId.get(e.target);
      return s && t ? [{ edge: e, s, t }] : [];
    }),
    box: { x: minX, y: minY, w: Math.max(maxX - minX, 200), h: Math.max(maxY - minY, 160) },
  };
}

const short = (s: string, n = 20) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const radius = (n: LocalGraphNode) => (n.depth === 0 ? 11 : n.depth === 1 ? 8 : 6);

export default function LocalGraph() {
  const tr = useT();
  const activePath = useStore((s) => s.activePath);
  const openFile = useStore((s) => s.openFile);
  const openToSide = useStore((s) => s.openToSide);
  const version = useIndexVersion((s) => s.version);
  const [prefs, setPrefs] = useState<Prefs>(loadPrefs);
  const [all, setAll] = useState<LocalGraphData | null>(null);
  const [view, setView] = useState<LocalGraphData | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const seq = useRef(0);

  const update = (p: Partial<Prefs>) =>
    setPrefs((cur) => {
      const next = { ...cur, ...p };
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      } catch {
        /* non-fatal */
      }
      return next;
    });

  const hideTypes = prefs.hide.filter((h) => h !== PLAIN);
  const links = !prefs.hide.includes(PLAIN);

  useEffect(() => {
    if (!activePath || !MD_RE.test(activePath)) {
      setAll(null);
      setView(null);
      return;
    }
    const mine = ++seq.current;
    const filtered = hideTypes.length > 0 || !links;
    Promise.all([localGraph(activePath, { depth: prefs.depth }), filtered ? localGraph(activePath, { depth: prefs.depth, hideTypes, links }) : null])
      .then(([a, v]) => {
        if (mine !== seq.current) return;
        setAll(a);
        setView(v ?? a);
      })
      .catch(() => mine === seq.current && (setAll(null), setView(null)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePath, version, prefs.depth, prefs.hide.join('|')]);

  const laid = useMemo(() => (view ? layout(view) : null), [view]);
  const legendTypes = useMemo(() => sortTypes((all?.edges ?? []).flatMap((e) => (e.type ? [e.type] : []))), [all]);
  const hasPlain = (all?.edges ?? []).some((e) => !e.type);

  if (!activePath || !MD_RE.test(activePath)) return <div className="rel-empty">{tr('graph.noNote')}</div>;

  const adjacent = (id: string) => new Set([id, ...(laid?.edges ?? []).flatMap((e) => (e.s.id === id ? [e.t.id] : e.t.id === id ? [e.s.id] : []))]);
  const lit = hover && laid ? adjacent(hover) : null;
  const toggle = (key: string) => update({ hide: prefs.hide.includes(key) ? prefs.hide.filter((h) => h !== key) : [...prefs.hide, key] });
  const go = (n: LocalGraphNode, side: boolean) => {
    if (n.kind !== 'note' || n.depth === 0) return;
    void (side ? openToSide(n.id) : openFile(n.id));
  };
  const usedFamilies = [...new Map((laid?.edges ?? []).map((e) => [relationStyle(e.edge.type).family + (e.edge.type ?? ''), e.edge.type])).values()];

  return (
    <div className="lg-panel">
      <div className="lg-controls">
        <div className="lg-depth" role="group" aria-label={tr('graph.depth')}>
          <span className="lg-label">{tr('graph.depth')}</span>
          {[1, 2, 3].map((d) => (
            <button key={d} className={`lg-seg ${prefs.depth === d ? 'active' : ''}`} aria-pressed={prefs.depth === d} onClick={() => update({ depth: d })}>
              {d}
            </button>
          ))}
        </div>
        {(legendTypes.length > 0 || hasPlain) && (
          <div className="lg-legend" role="group" aria-label={tr('graph.filters')}>
            {hasPlain && (
              <button className={`lg-chip ${links ? '' : 'off'}`} aria-pressed={links} data-type="link" onClick={() => toggle(PLAIN)}>
                <svg width="22" height="8" aria-hidden="true"><line x1="1" y1="4" x2="21" y2="4" style={{ stroke: relationStyle().color }} strokeWidth="1.4" /></svg>
                {tr('graph.links')}
              </button>
            )}
            {legendTypes.map((t) => {
              const st = relationStyle(t);
              const on = !prefs.hide.includes(t);
              return (
                <button key={t} className={`lg-chip ${on ? '' : 'off'}`} aria-pressed={on} data-type={t} onClick={() => toggle(t)}>
                  <svg width="22" height="8" aria-hidden="true"><line x1="1" y1="4" x2="21" y2="4" style={{ stroke: st.color }} strokeWidth={st.width} strokeDasharray={st.dasharray} /></svg>
                  {typeLabel(tr, t)}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {laid && (
        <>
          <svg
            className="lg-svg"
            role="group"
            aria-label={tr('graph.label', { title: laid.nodes.find((n) => n.depth === 0)?.label ?? '' })}
            viewBox={`${laid.box.x} ${laid.box.y} ${laid.box.w} ${laid.box.h}`}
            data-nodes={laid.nodes.length}
            data-edges={laid.edges.length}
            style={{ aspectRatio: `${laid.box.w} / ${laid.box.h}` }}
          >
            <defs>
              {usedFamilies.map((t) => {
                const st = relationStyle(t);
                return (
                  <marker key={t ?? 'link'} id={`lg-arrow-${t ?? 'link'}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                    <path d="M0 1 L10 5 L0 9 z" style={{ fill: st.color }} />
                  </marker>
                );
              })}
            </defs>
            {laid.edges.map(({ edge, s, t }, i) => {
              const st = relationStyle(edge.type);
              const dx = (t.x ?? 0) - (s.x ?? 0);
              const dy = (t.y ?? 0) - (s.y ?? 0);
              const len = Math.hypot(dx, dy) || 1;
              const x2 = (t.x ?? 0) - (dx / len) * (radius(t) + 3);
              const y2 = (t.y ?? 0) - (dy / len) * (radius(t) + 3);
              const dim = lit && !(lit.has(s.id) && lit.has(t.id));
              return (
                <line
                  key={i}
                  className="lg-edge"
                  data-type={edge.type ?? 'link'}
                  x1={s.x}
                  y1={s.y}
                  x2={x2}
                  y2={y2}
                  style={{ stroke: st.color, opacity: dim ? 0.12 : 0.9 }}
                  strokeWidth={st.width}
                  strokeDasharray={st.dasharray}
                  markerEnd={`url(#lg-arrow-${edge.type ?? 'link'})`}
                >
                  <title>{`${s.label} → ${t.label}: ${edge.type ? typeLabel(tr, edge.type) : tr('graph.links')}`}</title>
                </line>
              );
            })}
            {laid.nodes.map((n) => {
              const clickable = n.kind === 'note' && n.depth > 0;
              const dim = lit && !lit.has(n.id);
              return (
                <g
                  key={n.id}
                  className={`lg-node d${Math.min(n.depth, 3)} ${n.kind}`}
                  data-path={n.kind === 'note' ? n.id : undefined}
                  data-depth={n.depth}
                  transform={`translate(${n.x ?? 0} ${n.y ?? 0})`}
                  style={{ opacity: dim ? 0.25 : 1 }}
                  role={clickable ? 'link' : 'img'}
                  tabIndex={clickable ? 0 : undefined}
                  aria-label={tr('graph.node', { title: n.label, depth: n.depth }) + (n.kind === 'unresolved' ? ` (${tr('rel.missing')})` : '')}
                  aria-current={n.depth === 0 ? 'true' : undefined}
                  onMouseEnter={() => setHover(n.id)}
                  onMouseLeave={() => setHover(null)}
                  onFocus={() => setHover(n.id)}
                  onBlur={() => setHover(null)}
                  onClick={(e) => go(n, e.ctrlKey || e.metaKey)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      go(n, e.ctrlKey || e.metaKey);
                    }
                  }}
                >
                  {/* generous invisible hit area: circle + label */}
                  <rect className="lg-hit" x={-34} y={-radius(n) - 3} width={68} height={radius(n) * 2 + 22} />
                  <circle r={radius(n)} />
                  <text y={radius(n) + 13} textAnchor="middle">
                    {short(n.label)}
                  </text>
                </g>
              );
            })}
          </svg>
          {laid.nodes.length <= 1 && <div className="rel-empty">{tr('graph.alone')}</div>}
          {view?.truncated && <div className="lg-note">{tr('graph.truncated', { count: view.nodes.length })}</div>}
        </>
      )}
    </div>
  );
}
