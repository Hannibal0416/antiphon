import './flat.css';
import { cut, draw, press } from '../../svg';
import type { Shown } from '../looks/look';
import { lineTo, type StepNode, type StepsModel } from './model';

const [TALL, SMALL, GAP, SPACE] = [46, 42, 26, 8];
const [NARROWEST, WIDEST, WIDEST_BELOW] = [116, 190, 260];
/** One round of the moving line, as in flat.css. */
const ROUND_MS = 1100;

/** Drawn as SVG, as wide as its place. */
export function showFlat(host: HTMLElement, first: StepsModel, open: (key: string) => void): Shown<StepsModel> {
  let model = first;
  let width = 0;
  const svg = draw('svg', { class: 'stepsFlat', role: 'group', 'aria-label': 'The steps and their agents' });
  host.append(svg);

  function paint(): void {
    width = host.clientWidth || width || 640; // a simulated page has no size
    const columns = model.steps.length + 1;
    const column = (width - 2 - GAP * (columns - 1)) / columns;
    /** Next to each other if there is room, or else below each other with the agents on the right. */
    const wide = column >= NARROWEST;
    const box = wide ? Math.min(WIDEST, column) : Math.min(WIDEST_BELOW, (width - 2 - GAP) / 2);
    const letters = Math.floor((box - 32) / 6.6);
    const lines: SVGElement[] = [];
    const nodes: SVGElement[] = [];

    const line = (d: string, cls: string) => {
      const el = draw('path', { class: `line ${cls}`, d });
      // Drawn again all the time, it goes on where it was.
      if (cls === 'live') el.style.animationDelay = `-${Math.round(performance.now() % ROUND_MS)}ms`;
      lines.push(el);
    };
    const node = (n: StepNode, kind: 'lead' | 'step' | 'agent', x: number, y: number) => {
      const height = kind === 'agent' ? SMALL : TALL;
      const label = [n.name, n.about].filter(Boolean).join(', ');
      const g = draw('g', { class: `node ${kind} ${n.state}`, transform: `translate(${x} ${y})`, role: 'img', 'aria-label': label });
      g.dataset.key = `picture.${model.key}.${n.key}`;
      g.append(
        draw('title', {}, [label, n.more].filter(Boolean).join('\n')),
        draw('rect', { x: 1, y: 1, width: box - 2, height: height - 2, rx: 7 }),
        draw('circle', { cx: 14, cy: height / 2, r: 4 }),
        draw('text', { x: 26, y: height / 2 - 3, class: 'name' }, cut(n.name, letters)),
        draw('text', { x: 26, y: height / 2 + 13 }, cut(n.about, letters)),
      );
      if (n.opens) press(g, () => open(n.key));
      nodes.push(g);
    };

    node(model.lead, 'lead', 0, 0);
    let bottom = TALL;
    let y = TALL + GAP;
    model.steps.forEach((s, i) => {
      const x = wide ? (i + 1) * (box + GAP) : 0;
      const top = wide ? 0 : y;
      line(wide ? `M${x - GAP} ${TALL / 2}H${x}` : `M${box / 2} ${top - GAP}V${top}`, lineTo(s.node));
      node(s.node, 'step', x, top);
      const agentX = wide ? x : box + GAP;
      let agentY = wide ? TALL + GAP / 2 : top + (TALL - SMALL) / 2;
      s.agents.forEach((a, n) => {
        const middle = agentY + SMALL / 2;
        if (wide) line(`M${x + 14} ${n ? agentY - SPACE : TALL}V${agentY}`, lineTo(a));
        else line(n ? `M${agentX - GAP / 2} ${middle - SMALL - SPACE}V${middle}H${agentX}` : `M${agentX - GAP} ${middle}H${agentX}`, lineTo(a));
        node(a, 'agent', agentX, agentY);
        agentY += SMALL + SPACE;
      });
      const end = Math.max(top + TALL, s.agents.length ? agentY - SPACE : 0);
      bottom = Math.max(bottom, end);
      if (wide) return;
      // The line to the next step goes past the agents of this one.
      const next = model.steps[i + 1];
      if (next && end > top + TALL) line(`M${box / 2} ${top + TALL}V${end}`, lineTo(next.node) && 'done');
      y = end + GAP;
    });
    const focused = svg.contains(document.activeElement) ? (document.activeElement as SVGElement).dataset.key : undefined;
    svg.setAttribute('viewBox', `0 0 ${width} ${bottom}`);
    svg.setAttribute('height', String(bottom));
    svg.replaceChildren(...lines, ...nodes);
    if (focused) nodes.find((g) => g.dataset.key === focused)?.focus();
  }

  paint();
  const sizes = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => host.clientWidth && host.clientWidth !== width && requestAnimationFrame(() => svg.isConnected && paint()));
  sizes?.observe(host);
  return {
    update(now) {
      model = now;
      paint();
    },
    close() {
      sizes?.disconnect();
      svg.remove();
    },
  };
}
