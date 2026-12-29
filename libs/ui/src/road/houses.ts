import type { Doing } from '../choirs/cast';
import { draw } from '../svg';
import { arc, begin, box, curve, hatch, line, path, placed, type Point, strokes } from './pen';

// The houses at the road, one for each singer. The foot of each is at 0 0, up is minus.

/**
 * m = a mass, which can be hatched. p = stays paper, i = stays ink, h = only its shade, l = an open line, o = an open line on a mass.
 * The hatching has an angle and a gap.
 */
type Part = [points: Point[], kind: 'm' | 'p' | 'i' | 'h' | 'l' | 'o', hatched?: [degrees: number, gap: number]];
interface House {
  parts: Part[];
  /** Half of how wide it is. */
  w: number;
  /** Where something can stand on it. */
  top: Point;
  /** Where a voice comes out of it. */
  voice: Point;
}

const quad = (x0: number, x1: number, y0: number, X0: number, X1: number, y1: number): Point[] => [[x0, y0], [x1, y0], [X1, y1], [X0, y1]]; // prettier-ignore

/** A piano shop, a lighthouse, a bandstand, a tree house, a clock, a tent, a horn shop and a water tower. */
// prettier-ignore
const HOUSES: (() => House)[] = [
  () => { const o: Part[] = [[box(-43, -76, 86, 76), 'm', [62, 4.2]], [box(-34, -68, 68, 30), 'i'], [arc(-14, -47, 7, 8), 'p'], [quad(-25, -3, -39, -27, -1, -38), 'p'],
      [box(6, -56, 9, 18), 'p'], [box(18, -50, 10, 12), 'p'], [box(-50, -38, 100, 7), 'p'], [[[-26, -31], [-26, -1]], 'o'], [[[-9, -31], [-9, -1]], 'o'], [[[9, -31],
      [9, -1]], 'o'], [[[26, -31], [26, -1]], 'o']];
    for (let i = 0; i < 7; i++) { const a = -42 + i * 12, b = -56 + i * 16; o.push([[[a, -92], [a + 12, -92], [b + 16, -70],
        ...arc(b + 8, -70, 8, 5, 0, 180, 6), [b, -70]], i % 2 ? 'p' : 'm', [90, 2.6]]); }
    o.push([quad(-30, 30, -106, -42, 42, -92), 'm', [20, 3.4]], [box(-19, -122, 38, 15), 'p'], [[[-12, -115], [12, -115]], 'l'], [[[-12, -111], [6, -111]], 'l']);
        return { parts: o, w: 58, top: [0, -122], voice: [30, -100] }; },
  () => { const y = [0, -28, -56, -84, -108], w = (v: number) => 25 + v * 0.092, o: Part[] = [[box(16, -26, 34, 26), 'm', [62, 4]], [[[12, -26], [33, -42], [54, -26]],
      'm', [100, 3]], [box(27, -17, 11, 17), 'i']];
    for (let i = 0; i < 4; i++) o.push([quad(-w(y[i + 1]), w(y[i + 1]), y[i + 1], -w(y[i]), w(y[i]), y[i]), i % 2 ? 'p' : 'm', [78, 3]]);
    o.push([[[-7, 0], [-7, -13], ...arc(0, -13, 7, 7, 180, 360, 8), [7, 0]], 'i'], [box(-3.5, -50, 7, 10), 'i'], [box(-3, -100, 6, 9), 'i'],
        [quad(-23, 23, -116, -19, 19, -108), 'p'], [[[-18, -116], [-18, -124], [-10, -124]], 'l'], [[[18, -116], [18, -124], [10, -124]], 'l'],
        [box(-10, -138, 20, 22), 'p'], [arc(0, -127, 5.5, 7), 'i'], [[...arc(0, -138, 14, 13, 180, 360, 10)], 'm', [70, 2.6]], [[[0, -151], [0, -159]], 'l']);
        return { parts: o, w: 54, top: [0, -157], voice: [12, -128] }; },
  () => { const o: Part[] = [[quad(-56, 56, -13, -62, 62, 0), 'm', [4, 3]], [box(-50, -70, 100, 57), 'p'], [quad(-13, 13, -13, -17, 17, 0), 'p'], [[[-15, -6], [15, -6]],
      'l']];
    for (const x of [-49, -25, 22, 46]) o.push([box(x, -72, 4, 59), 'i']);
    for (const [a, b] of [[-45, -25], [26, 46]]) o.push([[[a, -30], [b, -30]], 'l'], [[[a, -29], [b, -14]], 'l'], [[[a, -14], [b, -29]], 'l']);
    o.push([[[0, -13], [0, -34]], 'l'], [[[-9, -44], [9, -48], [10, -36], [-8, -32]], 'p'], [[[-4, -41], [6, -43]], 'l'], [[[-4, -37], [6, -39]], 'l']);
    const e = curve([[-64, -68], [-42, -82], [-20, -100], [0, -120]],
        5), k = (f: number) => e.map(([x, y]): Point => [x * f, y + (1 - Math.abs(f)) * 4 * (1 - (-68 - y) / 52)]);
    const f = [-1, -0.62, -0.2, 0.2, 0.62, 1].map((v) => k(-v)); for (let i = 0; i < 5; i++) o.push([[...f[i], ...f[i + 1].slice().reverse()],
        i % 2 ? 'p' : 'm', [86 - i * 3 + (i - 2) * -14, 2.8]]);
    for (let i = 0; i < 9; i++) o.push([[...arc(-56 + i * 14, -67 + (Math.abs(i - 4) < 2 ? 3 : 1.5), 7, 6, 0, 180, 5)], 'p']);
    o.push([arc(0, -124, 5), 'i']); return { parts: o, w: 66, top: [0, -128], voice: [8, -48] }; },
  () => { const crown = curve([[-20, -62], [-46, -66], [-56, -86], [-44, -102], [-46, -124], [-24, -134], [-8, -156], [18, -148], [34, -134], [52, -120], [48, -100],
      [58, -82], [42, -64], [16, -62]], 5, true), dark = curve([[10, -66], [34, -78], [36, -98], [28, -118], [36, -132], [50, -120], [47, -101], [56, -83], [42, -66]],
      5, true);
    const o: Part[] = [[[[-10, -66], [-7, -30], [-17, 0], [-6, -3], [2, 0], [8, -4], [19, 0], [8, -30], [10, -66]], 'm', [84, 3]], [crown, 'm', [58, 5.6]],
        [dark, 'h', [-32, 4.4]], [arc(-26, -112, 8, 6, 200, 330, 6), 'o'], [arc(-34, -84, 9, 6, 200, 330, 6), 'o'], [arc(4, -136, 9, 6, 200, 330, 6), 'o'],
      [box(-20, -94, 38, 27), 'p'], [[[-26, -93], [-1, -110], [24, -93]], 'i'], [box(-12, -88, 11, 11), 'i'], [box(5, -86, 9, 19), 'i'], [box(-30, -67, 62, 6), 'p'],
      [[[-28, -67], [-28, -78], [-20, -78]], 'l'], [[[30, -67], [30, -78], [18, -78]], 'l'], [[[22, -61], [27, 0]], 'l'], [[[31, -61], [36, 0]], 'l']];
    for (let i = 0; i < 7; i++) o.push([[[22.6 + i * 0.72, -53 + i * 8], [31.6 + i * 0.72, -53 + i * 8]], 'l']); return { parts: o, w: 58, top: [-2, -108], voice: [-6, -83] }; },
  () => { const o: Part[] = [[box(-31, -7, 62, 7), 'p'], [box(-26, -108, 52, 101), 'm', [66, 3.8]], [box(-19, -92, 38, 78), 'p']];
    for (const y of [-73, -53, -33]) o.push([[[-19, y], [19, y]], 'l']); o.push([[[7, -92], [7, -14]], 'l'], [box(-14, -66, 12, 16), 'i'],
        [arc(-8, -70, 9, 5, 180, 360, 8), 'l'], [[[-2, -52], [2, -44], [-3, -38], [3, -32], [-1, -26]], 'l'], [box(-26, -108, 52, 13), 'm', [0, 3]],
        [box(-18, -105, 36, 7), 'p'], [[[-31, -108], [-31, -114], ...arc(0, -114, 27, 14, 180, 360, 12), [31, -114], [31, -108]], 'm', [70, 3]],
        [arc(0, -131, 3.5), 'i']); return { parts: o, w: 42, top: [0, -130], voice: [18, -112] }; },
  () => { const half = ([x]: Point): Point => [x * 0.42, -52], e: Point[] = [[-60, 0], [-44, -4], [-15, -2], [16, -2], [44, -4], [60, 0]], t: Point = [0, -98],
      o: Part[] = [[[[4, -92], [72, 3]], 'l'], [[[-4, -92], [-72, 3]], 'l']];
    for (let i = 0; i < 5; i++) o.push([[t, ...curve([t, half(e[i]), e[i]], 5).slice(1), ...curve([t, half(e[i + 1]), e[i + 1]], 5).slice(1).reverse()],
        i % 2 ? 'p' : 'm', [96 - i * 10, 3.2]]);
    o.push([[[0, -66], [-12, -2], [13, -2]], 'i'], [[[0, -66], [-20, -30], [-12, -2]], 'p'], [box(-4, -30, 8, 11), 'p'], [[[0, -98], [0, -112]], 'l']);
        return { parts: o, w: 66, top: [0, -108], voice: [10, -60] }; },
  () => { const n = curve([[-13, -56], [-16, -72], [-6, -88], [10, -96]], 6), m = curve([[3, -56], [2, -66], [12, -70], [34, -66]],
      6), bell = arc(0, 0, 13, 30).map(([x, y]): Point => [24 + x * 0.86 - y * 0.5, -96 + x * 0.5 + y * 0.86]);
    const o: Part[] = [[box(-38, -46, 76, 46), 'm', [62, 4]], [[[-46, -45], [-30, -64], [30, -64], [46, -45]], 'm', [100, 3.2]], [box(-8, -30, 17, 30), 'i'],
        [box(-31, -33, 15, 15), 'p'], [box(17, -33, 15, 15), 'p'], [[[-23.5, -33], [-23.5, -18]], 'l'], [[[24.5, -33], [24.5, -18]], 'l'], [[...n, [38, -122], [9, -70],
        ...m.slice(0, 12).reverse()], 'm', [40, 3]], [bell, 'p'], [arc(0, 0, 7, 19).map(([x, y]): Point => [25 + x * 0.86 - y * 0.5, -96 + x * 0.5 + y * 0.86]), 'i']];
        return { parts: o, w: 52, top: [-30, -64], voice: [36, -100] }; },
  () => { const o: Part[] = [[[[-24, -62], [-34, 0]], 'l'], [[[24, -62], [34, 0]], 'l'], [[[-8, -62], [-10, 0]], 'l'], [[[8, -62], [10, 0]], 'l'], [[[-29, -32],
      [29, -32]], 'l'], [[[-27, -58], [30, -32]], 'l'], [[[27, -58], [-30, -32]], 'l'], [[[-30, -30], [34, -2]], 'l'], [[[30, -30], [-34, -2]], 'l'],
      [box(-31, -110, 62, 46), 'm', [64, 3.6]], [box(-35, -66, 70, 5), 'p'], [box(-20, -98, 40, 22), 'p'], [[[-13, -90], [13, -90]], 'l'], [[[-13, -84], [5, -84]], 'l'],
      [[[-37, -109], [0, -132], [37, -109]], 'm', [104, 3]], [[[0, -132], [0, -140]], 'l']]; return { parts: o, w: 46, top: [0, -136], voice: [30, -92] }; },
];

/** `works`: hatched. `waits`: solid ink, with its doors and windows in paper. A quiet one is dashed. */
export type How = 'works' | 'waits' | 'clean' | 'quiet';
/** Where no singer says what a chat does. */
export const howOf = (state: Doing): How => (({ live: 'works', you: 'waits', done: 'clean', '': 'quiet' }) as const)[state];
export function house(i: number, how: How, size: number, flip: boolean): { el: SVGElement } & Pick<House, 'w' | 'top' | 'voice'> {
  const { parts, w, top, voice } = HOUSES[i % HOUSES.length]();
  const back = parts.filter(([, kind]) => !'loh'.includes(kind)).map(([points]) => line(points, true, 0));
  const waits = how === 'waits';
  const out = [path(back.join(''), 'ik-back'), ...(waits ? [path(back.join(''), 'ik-under')] : [])];
  for (const [points, kind, hatched] of parts) {
    if (kind === 'l' || kind === 'o') {
      out.push(path(line(points, false, 0.5), waits && kind === 'o' ? 'ik-lp' : 'ik-l'));
      continue;
    }
    if (kind !== 'h') {
      const d = line(points, true, 0.6);
      const isInk = kind === (waits ? 'm' : 'i');
      out.push(path(d, isInk ? (waits ? 'ik-solid' : 'ik-ink') : `ik-shape${how === 'quiet' ? ' ik-dash' : ''}`));
      // Drawn twice, as one does with a pen.
      if (!isInk && how !== 'quiet' && size > 0.5) out.push(path(d, 'ik-l1', { transform: 'translate(0.7 0.8)' }));
    }
    if (hatched && (how === 'works' || (waits && kind === 'h'))) out.push(path(strokes(hatch(points, hatched[0], hatched[1] / Math.max(0.62, Math.min(1, size * 1.1)))), waits ? 'ik-hp' : 'ik-h'));
  }
  return { el: placed(0, 0, size, flip, out), w, top, voice };
}

/** Only the house that stands for a chat, in a picture of its own. */
export function houseAlone(who: number): SVGElement {
  // The same house looks the same beside every answer.
  begin(41);
  const { el, w, top } = house(who, 'clean', 1, false);
  const high = Math.max(130, 6 - top[1]);
  const svg = draw('svg', { viewBox: `${-w - 4} ${-high} ${2 * w + 8} ${high + 4}`, preserveAspectRatio: 'xMidYMax meet' });
  svg.append(el);
  return svg;
}
