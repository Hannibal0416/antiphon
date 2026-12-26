import './look.css';
import type { Graph } from '../../home/graph';
import { place } from '../../home/place';
import { cut, draw, press } from '../../../svg';
import type { Look } from '../look';

/** A flat map, drawn as SVG. */
export const map: Look = {
  id: 'map',
  title: 'Map',
  about: 'Flat, shows what works now',
  picture:
    '<path d="M32 16C52 16 44 32 58 32M32 48C52 48 44 32 58 32H92" stroke="#fff" stroke-width="2" fill="none"/><g fill="#fff"><rect x="12" y="10" width="24" height="12" rx="3"/><rect x="12" y="42" width="24" height="12" rx="3"/><rect x="50" y="26" width="24" height="12" rx="3"/><rect x="86" y="26" width="24" height="12" rx="3"/></g>',
  show(host, first, open) {
    let graph = first;
    let width = 0;
    const svg = draw('svg', { class: 'lookMap', role: 'group', 'aria-label': 'What is connected, and what works now' });
    host.append(svg);
    const update = (now: Graph) => {
      graph = now;
      // A simulated page has no size.
      width = host.clientWidth || 900;
      const { height, tall, box, at } = place(graph, width);
      const focused = svg.contains(document.activeElement) ? (document.activeElement as SVGElement).dataset.key : undefined;
      svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
      svg.setAttribute('height', String(height));
      const lines = graph.edges.map((e) => {
        const [a, b] = [at.get(e.from)!, at.get(e.to)!];
        const [x1, y1, x2, y2] = tall ? [a.x, a.y + box.height / 2, b.x, b.y - box.height / 2] : [a.x + box.width / 2, a.y, b.x - box.width / 2, b.y];
        const [mx, my] = [(x1 + x2) / 2, (y1 + y2) / 2];
        return draw('path', { class: e.live ? 'line live' : 'line', d: tall ? `M${x1} ${y1}C${x1} ${my} ${x2} ${my} ${x2} ${y2}` : `M${x1} ${y1}C${mx} ${y1} ${mx} ${y2} ${x2} ${y2}` });
      });
      const letters = Math.floor((box.width - 22) / 7);
      const nodes = graph.nodes.map((n) => {
        const { x, y } = at.get(n.id)!;
        const g = draw('g', { class: `node ${n.state}`, transform: `translate(${x - box.width / 2} ${y - box.height / 2})`, 'aria-label': `${n.name}, ${n.about}` });
        g.dataset.key = n.id;
        g.append(
          draw('title', {}, `${n.name}: ${n.about}`),
          draw('rect', { width: box.width, height: box.height, rx: 8 }),
          draw('text', { x: 11, y: 23, class: 'name' }, cut(n.name, letters)),
          draw('text', { x: 11, y: 41 }, cut(n.about, letters)),
        );
        press(g, () => open(n));
        return g;
      });
      svg.replaceChildren(...lines, ...nodes);
      if (focused) nodes.find((g) => g.dataset.key === focused)?.focus();
    };
    update(first);
    const sizes =
      typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => host.clientWidth && host.clientWidth !== width && requestAnimationFrame(() => svg.isConnected && update(graph)));
    sizes?.observe(host);
    return {
      update,
      close() {
        sizes?.disconnect();
        svg.remove();
      },
    };
  },
};
