import {
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type Simulation,
  type SimulationNodeDatum,
} from 'd3-force';

export interface SimParams {
  charge: number;
  linkDistance: number;
  linkForce: number;
  center: number;
  width: number;
  height: number;
}

type In =
  | { op: 'init'; xy: Float32Array; links: Uint32Array; deg: Float32Array; params: SimParams }
  | { op: 'params'; params: SimParams }
  | { op: 'reheat'; alpha: number }
  | { op: 'stop' };

interface N extends SimulationNodeDatum {
  index?: number;
}
interface L {
  source: number | N;
  target: number | N;
}

let sim: Simulation<N, L> | null = null;
let nodes: N[] = [];
let deg: Float32Array = new Float32Array(0);
let timer: ReturnType<typeof setInterval> | undefined;

const ctx = self as unknown as Worker;

function post(): void {
  const xy = new Float32Array(nodes.length * 2);
  for (let i = 0; i < nodes.length; i++) {
    xy[2 * i] = nodes[i].x ?? 0;
    xy[2 * i + 1] = nodes[i].y ?? 0;
  }
  ctx.postMessage({ type: 'pos', xy }, [xy.buffer]);
}

function run(): void {
  if (timer) clearInterval(timer);
  timer = setInterval(() => {
    if (!sim) return;
    if (sim.alpha() < sim.alphaMin()) {
      if (timer) clearInterval(timer);
      timer = undefined;
      ctx.postMessage({ type: 'end' });
      return;
    }
    sim.tick();
    post();
  }, 16);
}

function applyParams(p: SimParams): void {
  if (!sim) return;
  (sim.force('charge') as ReturnType<typeof forceManyBody<N>>).strength(p.charge);
  (sim.force('link') as ReturnType<typeof forceLink<N, L>>)
    .distance(p.linkDistance)
    .strength((l) => p.linkForce / Math.min(deg[(l.source as N).index ?? 0] || 1, deg[(l.target as N).index ?? 0] || 1));
  (sim.force('x') as ReturnType<typeof forceX<N>>).x(p.width / 2).strength(p.center);
  (sim.force('y') as ReturnType<typeof forceY<N>>).y(p.height / 2).strength(p.center);
}

ctx.onmessage = (ev: MessageEvent<In>) => {
  const m = ev.data;
  if (m.op === 'init') {
    sim?.stop();
    deg = m.deg;
    nodes = Array.from({ length: m.xy.length / 2 }, (_, i) => ({ x: m.xy[2 * i], y: m.xy[2 * i + 1] }));
    const links: L[] = [];
    for (let i = 0; i < m.links.length; i += 2) links.push({ source: m.links[i], target: m.links[i + 1] });
    sim = forceSimulation<N>(nodes)
      .force('charge', forceManyBody<N>().theta(0.9).distanceMin(30))
      .force('link', forceLink<N, L>(links))
      .force('x', forceX<N>())
      .force('y', forceY<N>())
      .force('collide', forceCollide<N>(60).strength(0.5).iterations(1))
      .alpha(1)
      .alphaDecay(1 - Math.pow(0.001, 1 / 300))
      .velocityDecay(0.4)
      .stop();
    applyParams(m.params);
    run();
  } else if (m.op === 'params') {
    applyParams(m.params);
    sim?.alpha(0.3);
    run();
  } else if (m.op === 'reheat') {
    sim?.alpha(m.alpha);
    run();
  } else if (m.op === 'stop') {
    sim?.stop();
    if (timer) clearInterval(timer);
    timer = undefined;
  }
};
