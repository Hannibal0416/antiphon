import { draw } from '../svg';

// How a hand with one pen draws: lines bow a little, shade is made of fine strokes. The numbers come from a seed, so that a
// picture that is drawn again looks the same. The colors of the classes are in road.css.

export type Point = [x: number, y: number];
type Kid = SVGElement | false | undefined | Kid[];

let seed = 1;
/** Before each picture. */
export const begin = (from: number): void => void (seed = from);
export const chance = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
/** From -n to n. */
export const jig = (n: number): number => (chance() - 0.5) * 2 * n;

export const num = (n: number): number => Math.round(n * 10) / 10;
const scale = (n: number): number => Math.round(n * 100) / 100;
const at = (p: Point) => `${num(p[0])} ${num(p[1])}`;

export const group = (attributes: Record<string, string | number>, ...kids: Kid[]): SVGElement => {
  const el = draw('g', attributes);
  el.append(...(kids.flat(9) as Kid[]).filter((k): k is SVGElement => k instanceof SVGElement));
  return el;
};
/** Moved, and made larger or smaller. `flip`: seen in a mirror. */
export const placed = (x: number, y: number, k: number, flip: boolean, ...kids: Kid[]): SVGElement =>
  group({ transform: `translate(${num(x)} ${num(y)}) scale(${scale(flip ? -k : k)} ${scale(k)})` }, ...kids);
export const path = (d: string, kind: string, more: Record<string, string | number> = {}): SVGElement => draw('path', { d, class: kind, ...more });
export const circle = (cx: number, cy: number, r: number, kind: string): SVGElement => draw('circle', { cx: num(cx), cy: num(cy), r: num(r), class: kind });
export const oval = (cx: number, cy: number, rx: number, ry: number, kind: string, turned = 0): SVGElement =>
  draw('ellipse', { cx: num(cx), cy: num(cy), rx: num(rx), ry: num(ry), class: kind, ...(turned && { transform: `rotate(${turned})` }) });

/** A line as a hand draws it: long edges bow a little, corners stay sharp. */
export function line(points: Point[], closed: boolean, loose = 0.7): string {
  const all = closed ? [...points, points[0]] : points;
  let d = `M${at(all[0])}`;
  for (let i = 1; i < all.length; i++) {
    const [a, b] = [all[i - 1], all[i]];
    const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (long < 13) {
      d += `L${at(b)}`;
      continue;
    }
    const parts = long > 90 ? 2 : 1;
    const [nx, ny] = [-(b[1] - a[1]) / long, (b[0] - a[0]) / long];
    let from = a;
    for (let k = 1; k <= parts; k++) {
      const to: Point = k === parts ? b : [a[0] + ((b[0] - a[0]) * k) / parts + nx * jig(loose * 0.6), a[1] + ((b[1] - a[1]) * k) / parts + ny * jig(loose * 0.6)];
      const bow = jig(loose) * 1.6;
      d += `Q${at([(from[0] + to[0]) / 2 + nx * bow, (from[1] + to[1]) / 2 + ny * bow])} ${at(to)}`;
      from = to;
    }
  }
  return d + (closed ? 'z' : '');
}

export function arc(cx: number, cy: number, rx: number, ry = rx, from = 0, to = 360, parts = 22): Point[] {
  return Array.from({ length: parts + (Math.abs(to - from) < 360 ? 1 : 0) }, (_, i) => {
    const t = ((from + ((to - from) * i) / parts) * Math.PI) / 180;
    return [cx + rx * Math.cos(t), cy + ry * Math.sin(t)];
  });
}
export const box = (x: number, y: number, w: number, h: number): Point[] => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]; // prettier-ignore

/** A soft line through points. */
export function curve(points: Point[], parts = 8, closed = false): Point[] {
  const out: Point[] = [];
  const n = points.length;
  const near = (i: number) => (closed ? points[(i + n) % n] : points[Math.max(0, Math.min(n - 1, i))]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, c, d] = [near(i - 1), near(i), near(i + 1), near(i + 2)];
    for (let k = 0; k < parts; k++) {
      const t = k / parts;
      const f = (q: 0 | 1) => 0.5 * (2 * b[q] + (c[q] - a[q]) * t + (2 * a[q] - 5 * b[q] + 4 * c[q] - d[q]) * t * t + (3 * b[q] - a[q] - 3 * c[q] + d[q]) * t * t * t);
      out.push([f(0), f(1)]);
    }
  }
  if (!closed) out.push(points[n - 1]);
  return out;
}

export type Stroke = [from: Point, to: Point];
export const strokes = (all: Stroke[]): string => all.map(([a, b]) => `M${at(a)}L${at(b)}`).join('');

/** Fine parallel lines inside a shape. */
export function hatch(shape: Point[], degrees: number, gap: number, loose = 0.12): Stroke[] {
  const a = (degrees * Math.PI) / 180;
  const [c, n] = [Math.cos(a), Math.sin(a)];
  const turned = shape.map(([x, y]): Point => [x * c + y * n, y * c - x * n]);
  const ys = turned.map((p) => p[1]);
  const out: Stroke[] = [];
  for (let y = Math.min(...ys) + gap * 0.6; y < Math.max(...ys); y += gap * (1 + jig(loose))) {
    const hits: number[] = [];
    turned.forEach((p, i) => {
      const next = turned[(i + 1) % turned.length];
      if (p[1] <= y !== next[1] <= y) hits.push(p[0] + ((next[0] - p[0]) * (y - p[1])) / (next[1] - p[1]));
    });
    hits.sort((x, z) => x - z);
    for (let i = 0; i + 1 < hits.length; i += 2) {
      const [x0, x1] = [hits[i] + chance() * 1.1, hits[i + 1] - chance() * 1.6];
      if (x1 - x0 > 1.2) out.push([[x0 * c - y * n, y * c + x0 * n], [x1 * c - y * n, y * c + x1 * n]]); // prettier-ignore
    }
  }
  return out;
}

/** Engraved shade that hangs from the edge of a hill. */
export function shade(edge: (x: number) => number, from: number, to: number, step: number, long: (x: number) => number, lean = 0.5): string {
  let d = '';
  for (let x = from; x < to; x += step * (1 + jig(0.25))) {
    const l = long(x) * (1 + jig(0.18));
    if (l > 2) d += `M${at([x, edge(x) + 1.5])}Q${at([x - l * lean * 0.3, edge(x) + l * 0.5])} ${at([x - l * lean, edge(x) + l])}`;
  }
  return d;
}
/** A hill hides what is behind it. */
export function hill(edge: (x: number) => number, from: number, to: number, low: number, kind = 'ik-l'): SVGElement[] {
  const points: Point[] = [];
  for (let x = from; x <= to; x += 9) points.push([x, edge(x)]);
  return [path(line([...points, [to, low], [from, low]], true, 0), 'ik-paper'), path(line(points, false, 0), kind)];
}
