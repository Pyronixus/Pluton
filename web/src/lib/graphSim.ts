import type { SimParams } from '../workers/graphSim.worker';

export type { SimParams };

export interface GraphSim {
  stop: () => void;
  reheat: (alpha: number) => void;
  setParams: (p: SimParams) => void;
}

interface Positioned {
  x?: number;
  y?: number;
}

/**
 * d3-force layout running in a Web Worker. Node positions are written back into
 * `nodes[i].x/y` on every tick so the renderer reads them exactly as before.
 */
export function startGraphSim(
  nodes: Positioned[],
  links: [number, number][],
  deg: number[],
  params: SimParams,
  onTick: () => void,
): GraphSim {
  const worker = new Worker(new URL('../workers/graphSim.worker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = (ev: MessageEvent<{ type: 'pos'; xy: Float32Array } | { type: 'end' }>) => {
    if (ev.data.type !== 'pos') return;
    const xy = ev.data.xy;
    const n = Math.min(nodes.length, xy.length / 2);
    for (let i = 0; i < n; i++) {
      nodes[i].x = xy[2 * i];
      nodes[i].y = xy[2 * i + 1];
    }
    onTick();
  };
  const xy = new Float32Array(nodes.length * 2);
  nodes.forEach((n, i) => {
    xy[2 * i] = n.x ?? 0;
    xy[2 * i + 1] = n.y ?? 0;
  });
  const flat = new Uint32Array(links.length * 2);
  links.forEach(([a, b], i) => {
    flat[2 * i] = a;
    flat[2 * i + 1] = b;
  });
  const degs = Float32Array.from(deg);
  worker.postMessage({ op: 'init', xy, links: flat, deg: degs, params }, [xy.buffer, flat.buffer, degs.buffer]);
  return {
    stop: () => {
      worker.postMessage({ op: 'stop' });
      worker.terminate();
    },
    reheat: (alpha) => worker.postMessage({ op: 'reheat', alpha }),
    setParams: (p) => worker.postMessage({ op: 'params', params: p }),
  };
}
