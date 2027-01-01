import type { Shape } from '@antiphon/shared/screen/picked';
import type { Box, Size } from './rules';

// What the user draws on a picture of a page, in the pixels of that page. It is drawn the same way on the page and into the
// picture that is sent, because both take the path that this makes.

/** How wide the lines are. */
export const LINE = 3;
/** Shorter than this, it was a click. */
const LEAST = 5;
const MOST_POINTS = 2000;
const HEAD = { length: 14, angle: 0.5 };

type Point = Shape['points'][number];
const round = (n: number) => Math.round(n * 10) / 10;
const far = ([ax, ay]: Point, [bx, by]: Point) => Math.hypot(ax - bx, ay - by);

export const begun = (tool: Shape['tool'], at: Point): Shape => ({ tool, points: [at] });

/** The shape once the pointer is there. */
export function drawnTo({ tool, points }: Shape, at: Point): Shape {
  if (tool !== 'pen') return { tool, points: [points[0], at] };
  return far(points.at(-1)!, at) < 2 || points.length >= MOST_POINTS ? { tool, points } : { tool, points: [...points, at] };
}

export const isDrawn = ({ points }: Shape): boolean => points.some((p) => far(points[0], p) >= LEAST);

/** The two ends of the head of an arrow. */
function headOf([from, to]: Point[]): Point[] {
  const length = Math.min(HEAD.length, far(from, to) / 2);
  const angle = Math.atan2(from[1] - to[1], from[0] - to[0]);
  return [-HEAD.angle, HEAD.angle].map((turn) => [to[0] + length * Math.cos(angle + turn), to[1] + length * Math.sin(angle + turn)]);
}

/** As the browser takes it, in SVG and in a canvas. */
export function pathOf({ tool, points }: Shape): string {
  const at = (p: Point) => p.map(round).join(' ');
  if (points.length < 2) return '';
  const [a, b] = points;
  if (tool === 'box') return `M${at(a)}H${round(b[0])}V${round(b[1])}H${round(a[0])}Z`;
  const line = `M${points.map(at).join('L')}`;
  if (tool === 'pen') return line;
  const [left, right] = headOf(points);
  return `${line}M${at(left)}L${at(b)}L${at(right)}`;
}

/** What is around all of it, as far as it is in the picture. */
export function boundsOf(shapes: Shape[], view: Size): Box {
  const all = shapes.flatMap((s) => (s.tool === 'arrow' && s.points.length > 1 ? [...s.points, ...headOf(s.points)] : s.points));
  if (!all.length) return { x: 0, y: 0, width: 0, height: 0 };
  const span = (i: 0 | 1, most: number) => {
    const values = all.map((p) => p[i]);
    const from = Math.max(0, Math.floor(values.reduce((a, b) => Math.min(a, b)) - LINE));
    return [from, Math.max(0, Math.min(most, Math.ceil(values.reduce((a, b) => Math.max(a, b)) + LINE)) - from)];
  };
  const [x, width] = span(0, view.width);
  const [y, height] = span(1, view.height);
  return { x, y, width, height };
}
