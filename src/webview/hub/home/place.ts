import type { Graph } from './graph';

export interface Placed {
  width: number;
  height: number;
  /** Work goes from top to bottom, because there is no room next to each other. */
  tall: boolean;
  box: { width: number; height: number };
  /** The middle of each node. */
  at: Map<string, { x: number; y: number }>;
}

const BOX = { width: 164, height: 54 };
const GAP = 16;
const EDGE = 20;

/** Where each node goes on a map that is so wide. */
export function place(graph: Graph, width: number): Placed {
  const columns = [0, 1, 2, 3].map((c) => graph.nodes.filter((n) => n.column === c));
  const at: Placed['at'] = new Map();
  const tall = width < 4 * BOX.width + 3 * 40 + 2 * EDGE;
  if (!tall) {
    const most = Math.max(...columns.map((c) => c.length));
    const height = Math.max(300, most * (BOX.height + GAP) - GAP + 2 * EDGE + 20);
    columns.forEach((c, i) => {
      const x = EDGE + BOX.width / 2 + (i * (width - 2 * EDGE - BOX.width)) / 3;
      const step = Math.min(110, (height - 2 * EDGE) / c.length);
      c.forEach((n, k) => at.set(n.id, { x, y: height / 2 + (k - (c.length - 1) / 2) * step }));
    });
    return { width, height, tall, box: BOX, at };
  }
  const box = { ...BOX, width: Math.min(BOX.width, (width - 2 * EDGE - GAP) / 2) };
  const each = Math.max(1, Math.floor((width - 2 * EDGE + GAP) / (box.width + GAP)));
  let y = EDGE;
  for (const c of columns) {
    for (let i = 0; i < c.length; i += each) {
      const row = c.slice(i, i + each);
      const step = Math.min(box.width + 48, (width - 2 * EDGE - box.width) / Math.max(1, row.length - 1));
      row.forEach((n, k) => at.set(n.id, { x: width / 2 + (k - (row.length - 1) / 2) * step, y: y + box.height / 2 }));
      y += box.height + GAP;
    }
    y += 28;
  }
  return { width, height: y - 28 - GAP + EDGE, tall, box, at };
}
