import { lineTo, type StepNode, type StepsModel } from '../../steps/model';
import type { Item, Picture } from './look';

/** Between the middles of two blocks. */
const [ACROSS, DOWN] = [160, 74];
const clamp = (least: number, n: number, most: number) => Math.max(least, Math.min(most, n));

/** The steps in a row with their agents in front of them, or below each other with the agents next to them. */
export function stepsPicture(m: StepsModel): Picture {
  const item = (n: StepNode): Item => ({ id: n.key, name: n.name, about: n.about, more: n.more, state: n.state, opens: !!n.opens });
  const edges: Picture['edges'] = [];
  let before = m.lead.key;
  for (const { node, agents } of m.steps) {
    [node, ...agents].forEach((n, i, all) => {
      const line = lineTo(n);
      edges.push({ from: i ? all[i - 1].key : before, to: n.key, live: line === 'live', done: line === 'done' });
    });
    before = node.key;
  }
  return {
    nodes: [m.lead, ...m.steps.flatMap((s) => [s.node, ...s.agents])].map(item),
    edges,
    place(width) {
      const at = new Map([[m.lead.key, { x: 0, y: 0 }]]);
      const columns = m.steps.length + 1;
      const wide = width / columns >= 125;
      let rows = 1;
      m.steps.forEach((s, i) => {
        const row = wide ? 0 : rows;
        at.set(s.node.key, wide ? { x: (i + 1) * ACROSS, y: 0 } : { x: 0, y: row * DOWN });
        s.agents.forEach((a, n) => at.set(a.key, wide ? { x: (i + 1) * ACROSS, y: (n + 1) * DOWN } : { x: ACROSS * 1.3, y: (row + n) * DOWN }));
        rows = wide ? Math.max(rows, s.agents.length + 1) : rows + Math.max(1, s.agents.length);
      });
      return {
        width: wide ? (columns - 1) * ACROSS : ACROSS * 1.3,
        height: (rows - 1) * DOWN,
        at,
        narrow: false,
        view: wide ? clamp(260, rows * 85 + 90, 520) : clamp(320, rows * 62 + 60, 680),
        sign: wide ? clamp(80, width / columns - 38, 150) : clamp(80, width / 2 - 60, 200),
      };
    },
  };
}
