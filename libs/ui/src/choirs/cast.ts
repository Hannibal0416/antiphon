import { draw } from '../svg';

// The people of the style "Two choirs". Night is where the agents sing, day is where the user answers. All shapes are
// drawn from circles, half circles and straight edges. The colors come from the pair, see scripts/colorPairs.mjs.

/** The state of a chat, and none for a quiet one. */
export type Doing = 'you' | 'live' | 'done' | '';
type Kid = SVGElement | false | undefined | Kid[];

export const s = (tag: 'svg' | 'g' | 'path' | 'circle' | 'rect' | 'ellipse', at: Record<string, string | number>, ...kids: Kid[]): SVGElement => {
  const el = draw(tag, at);
  el.append(...(kids.flat(9) as Kid[]).filter((k): k is SVGElement => k instanceof SVGElement));
  return el;
};
export const fill = (c: string, more = ''): string => `fill:var(--c-${c});${more}`;
export const pen = (c: string, w: number, more = ''): string => `fill:none;stroke:var(--c-${c});stroke-width:${w}px;stroke-linecap:round;stroke-linejoin:round;${more}`;
export const g = (at: Record<string, string | number>, ...kids: Kid[]): SVGElement => s('g', at, ...kids);
export const path = (d: string, style: string, cls?: string): SVGElement => draw('path', { d, style, ...(cls && { class: cls }) });
export const disc = (cx: number, cy: number, r: number, c: string): SVGElement => draw('circle', { cx, cy, r, style: fill(c) });
export const box = (x: number, y: number, width: number, height: number, c: string, rx = 0): SVGElement => draw('rect', { x, y, width, height, rx, style: fill(c) });
export const num = (n: number): number => Math.round(n * 10) / 10;
export const words = (x: number, y: number, size: number, c: string, t: string, more = ''): SVGElement =>
  draw('text', { x, y, style: `font-family:var(--c-font);font-weight:800;font-size:${size}px;fill:var(--c-${c});${more}` }, t);

/* ---- the cast. Feet stand on 0 0, up is minus. */
interface Robe {
  neck: number;
  head: number;
  w: number;
  d: string;
  low: string;
}
type RobeName = 'cone' | 'dome' | 'tall' | 'wide';
export const ROBES: Record<RobeName, Robe> = {
  cone: { neck: -64, head: -82, w: 38, d: 'M-37 -4L-11 -62Q0 -78 11 -62L37 -4Z', low: 'M-44 0L-16 -34Q0 -50 16 -34L44 0Z' },
  dome: { neck: -56, head: -73, w: 42, d: 'M-41 -4V-20A41 41 0 0 1 41 -20V-4Z', low: 'M-46 0A46 38 0 0 1 46 0Z' },
  tall: { neck: -82, head: -101, w: 27, d: 'M-26 -4V-62A26 26 0 0 1 26 -62V-4Z', low: 'M-32 0V-26A32 26 0 0 1 32 -26V0Z' },
  wide: { neck: -60, head: -78, w: 38, d: 'M-37 -4V-46A19 19 0 0 1 -18 -65H18A19 19 0 0 1 37 -46V-4Z', low: 'M-42 0V-20A20 20 0 0 1 -22 -40H22A20 20 0 0 1 42 -20V0Z' },
};
type Hair = 'bob' | 'puffs' | 'bun' | 'beard' | 'cap' | 'crest' | 'cone' | 'bowl';
/** The robe, its color, its trim, the face, the hair, and its color. */
export type Role = [robe: RobeName, color: string, trim: string, skin: string, hair: Hair, hairColor: string];
export const CAST: Role[] = [
  ['cone', 'pink', 'white', 'cream', 'bob', 'coral'],
  ['tall', 'lilac', 'white', 'mint', 'puffs', 'white'],
  ['dome', 'mint', 'deep', 'rose', 'bun', 'white'],
  ['wide', 'sky', 'white', 'cream', 'beard', 'coral'],
  ['tall', 'mint', 'deep', 'rose', 'cap', 'sun'],
  ['cone', 'white', 'coral', 'sky', 'crest', 'pink'],
  ['wide', 'mint', 'white', 'lilac', 'cone', 'coral'],
  ['dome', 'pink', 'sun', 'mint', 'bowl', 'deep2'],
];
/** Who sings for the chat with this number. */
export const cast = (i: number): Role => CAST[i % CAST.length];

function trim(robe: RobeName, c: string, low?: boolean): SVGElement[] {
  if (low)
    return robe === 'tall'
      ? [path('M-32 -14H32', pen(c, 6, 'stroke-linecap:butt'))]
      : robe === 'cone'
        ? [path('M-39 -5H39', pen(c, 6, 'stroke-linecap:butt'))]
        : [path('M-9 -36V0M9 -36V0', pen(c, 5, 'stroke-linecap:butt'))];
  if (robe === 'cone') return [path('M-35.5 -8H35.5', pen(c, 7, 'stroke-linecap:butt')), path('M-30.5 -20H30.5', pen(c, 4, 'stroke-linecap:butt'))];
  if (robe === 'tall') return [0, 1, 2].map((k) => path(`M-26 ${-14 - k * 15}H26`, pen(c, 5, 'stroke-linecap:butt')));
  if (robe === 'dome') return [path('M-41 -18A10.25 10.25 0 0 0 -20.5 -18A10.25 10.25 0 0 0 0 -18A10.25 10.25 0 0 0 20.5 -18A10.25 10.25 0 0 0 41 -18V-4H-41Z', fill(c))];
  return [path('M-18 -65H-6L0 -48L6 -65H18L7 -4H-7Z', fill(c))];
}
export function hairBack(kind: Hair, c: string, y: number): SVGElement | undefined {
  if (kind === 'bob') return path(`M-27 ${y + 22}V${y - 2}A27 27 0 0 1 27 ${y - 2}V${y + 22}Z`, fill(c));
  if (kind === 'puffs') return g({}, disc(-19, y - 17, 13, c), disc(19, y - 17, 13, c));
  if (kind === 'bun') return disc(0, y - 28, 11, c);
  if (kind === 'crest') return path(`M-19 ${y - 14}L-15 ${y - 37}L-5 ${y - 22}L0 ${y - 42}L6 ${y - 22}L16 ${y - 37}L19 ${y - 14}Z`, fill(c));
  return undefined;
}
export function hairFront(kind: Hair, c: string, y: number): SVGElement {
  const top = (b: number) => {
    const h = Math.sqrt(23.5 * 23.5 - b * b);
    return `M${-num(h)} ${y + b}A23.5 23.5 0 0 1 ${num(h)} ${y + b}Z`;
  };
  if (kind === 'bob') return path(top(-10), fill(c));
  if (kind === 'puffs' || kind === 'bun') return path(top(-13), fill(c));
  if (kind === 'bowl') return path(top(-7), fill(c));
  if (kind === 'crest') return path(top(-14), fill(c));
  if (kind === 'beard') return g({}, path(`M-22.5 ${y + 1}H22.5V${y + 8}A22.5 22.5 0 0 1 -22.5 ${y + 8}Z`, fill(c)), disc(-23, y - 2, 6, c), disc(23, y - 2, 6, c));
  if (kind === 'cap') return g({}, path(`M-23.5 ${y - 8}A23.5 23.5 0 0 1 23.5 ${y - 8}Z`, fill(c)), box(-29, y - 11, 58, 6, c, 3), disc(0, y - 33, 5, 'coral'));
  // cone
  return g({}, path(`M-23 ${y - 9}L0 ${y - 46}L23 ${y - 9}Z`, fill(c)), disc(0, y - 46, 6, 'pink'));
}
/** The face looks along `to`: 1 to the right, -1 to the left, 0 straight at you. */
export function face(st: Doing, y: number, to: number, kind: Hair): SVGElement {
  const x = to * 6,
    m = kind === 'beard' ? 1 : 0;
  if (st === 'live')
    return g(
      { class: 'c-face' },
      [-8, 8].map((k) => path(`M${x + k - 4.2} ${y - 1}a4.2 4.6 0 0 1 8.4 0`, pen('ink', 2.8))),
      s('ellipse', { cx: x + to * 2, cy: y + 11 + m, rx: 7, ry: 8, style: fill('ink'), class: 'c-mouth' }),
      path(`M${x + to * 2 - 5} ${y + 15 + m}a5 4 0 0 1 10 0a5.2 4.4 0 0 1 -10 0Z`, fill('pink')),
    );
  if (st === 'you')
    return g(
      { class: 'c-face c-look' },
      [-8.5, 8.5].map((k) => g({}, disc(k, y - 1, 6, 'eye'), disc(k, y - 1, 3.1, 'ink'))),
      path(`M-4 ${y + 12 + m}H4`, pen('ink', 3)),
    );
  if (st === 'done')
    return g(
      {},
      [-8, 8].map((k) => path(`M${x + k - 4} ${y}a4 3.6 0 0 0 8 0`, pen('ink', 2.8))),
      path(`M${x - 6} ${y + 8 + m}a6 5 0 0 0 12 0`, pen('ink', 2.8)),
    );
  return g({}, disc(x - 8, y, 2.6, 'ink'), disc(x + 8, y, 2.6, 'ink'), path(`M${x - 4} ${y + 9 + m}a5 3 0 0 0 8 0`, pen('ink', 2.8)));
}
const sign = (x: number, y: number, r: number) =>
  g(
    { class: 'c-sign' },
    path(`M${x} ${y + r}V${y + r + 24}`, pen('white', 4.5)),
    disc(x, y, r, 'acc'),
    path(`M${x - 5.6} ${y - 4.5}a5.8 5.8 0 1 1 8.4 5.2c-2 1.1 -2.8 2 -2.8 4.2`, pen('ink', 3.8)),
    disc(x, y + 11, 2.5, 'ink'),
  );
const flag = (x: number, h = 74) =>
  g(
    {},
    path(`M${x} 0V${-h}`, pen('white', 4)),
    path(`M${x} ${-h}H${x + 34}L${x + 27} ${-h + 13}L${x + 34} ${-h + 26}H${x}Z`, fill('white')),
    path(`M${x + 8} ${-h + 13}l5 5.5l9 -10.5`, pen('ink', 4)),
  );

/** One singer. to: where the face looks. half: only head and shoulders are needed. */
export function singer(i: number, st: Doing, to = 1): SVGElement {
  const [robe, col, tr, skin, hair, hc] = cast(i),
    R = ROBES[robe],
    low = st === 'done',
    drop = low ? -R.head - 58 : 0,
    y = R.head + drop,
    all = g({ class: 'c-one ' + (st || 'quiet') });
  const dir = to || 1,
    sleeve = (d: string) => path(d, pen(col === 'white' ? 'cream2' : col + '2', 10)),
    hand = (x: number, yy: number) => disc(x, yy, 6, skin),
    sh = R.neck + 14,
    wx = robe === 'tall' ? 21 : robe === 'cone' ? 14 : 28;
  if (low) {
    all.append(g({}, disc(-15, -3, 8, 'ink2'), disc(15, -3, 8, 'ink2')), path(R.low, fill(col)), ...trim(robe, tr, true), flag(dir * 44));
  } else {
    all.append(path('M-19 0a8.5 8 0 0 1 17 0Z M2 0a8.5 8 0 0 1 17 0Z', fill('ink2')), path(R.d, fill(col)), ...trim(robe, tr));
    if (st === 'you')
      all.append(
        sleeve(`M${dir * wx} ${sh + 4}L${dir * 47} ${y + 14}`),
        sign(dir * 49, y - 27, 18),
        hand(dir * 48, y + 8),
        sleeve(`M${-dir * wx} ${sh + 4}L${-dir * (wx + 7)} ${sh + 24}`),
        hand(-dir * (wx + 8), sh + 28),
      );
  }
  const head = g({ class: 'c-head' }, hairBack(hair, hc, y), disc(0, y, 23, skin), hairFront(hair, hc, y), face(st, y, to, hair));
  if (st === 'live') head.setAttribute('transform', `rotate(${-7 * dir} 0 ${y + 20})`);
  all.append(head);
  if (st === 'live') {
    // holds a book and sings
    const b = R.neck + 38;
    all.append(
      sleeve(`M${-wx} ${sh + 6}L${-22} ${b + 2}`),
      sleeve(`M${wx} ${sh + 6}L${22} ${b + 2}`),
      path(`M0 ${b + 7}L-23 ${b - 1}V${b - 19}L0 ${b - 11}L23 ${b - 19}V${b - 1}Z`, fill('paper')),
      path(`M0 ${b + 7}V${b - 11}`, pen('ink', 2)),
      path(`M0 ${b + 7}L-23 ${b - 1}M0 ${b + 7}L23 ${b - 1}`, pen('ink', 3)),
      hand(-23, b),
      hand(23, b),
    );
  } else if (!st) all.append(sleeve(`M${-wx} ${sh + 6}L-7 ${sh + 27}`), sleeve(`M${wx} ${sh + 6}L7 ${sh + 27}`), disc(0, sh + 28, 7, skin));
  return all;
}
/** You: the one who answers, with a baton. Looks to the left, at the choir. */
export function you(walks = false): SVGElement {
  const to = -1;
  return g(
    { class: 'c-you' },
    walks
      ? [g({ class: 'c-legA' }, path('M-7 -16L-8 -3h-7', pen('white', 8))), g({ class: 'c-legB' }, path('M7 -16L6 -3h-7', pen('white', 8)))]
      : path('M-17 0a8 8 0 0 1 16 0Z M1 0a8 8 0 0 1 16 0Z', fill('white')),
    path(walks ? 'M-28 -11L-13 -58H13L28 -11Z' : 'M-31 -4L-13 -58H13L31 -4Z', fill('coat')),
    path('M-10 -58L0 -40L10 -58Z', fill('white')),
    disc(0, -30, 2.6, 'sun'),
    disc(0, -19, 2.6, 'sun'),
    path('M17 -50L33 -34', pen('coat', 10)),
    disc(35, -32, 6, 'cream'),
    g({ class: 'c-baton' }, path('M-17 -50L-37 -66', pen('coat', 10)), path('M-34 -64L-52 -96', pen('white', 4)), disc(-39, -68, 6, 'cream')),
    disc(0, -78, 22, 'cream'),
    path('M-22.5 -80A22.5 22.5 0 0 1 22.5 -80L10 -88Z', fill('coat')),
    path('M14 -96q12 -14 20 -4q-6 10 -17 9Z', fill('coat')),
    disc(to * 6 - 7.5, -76, 2.7, 'ink'),
    disc(to * 6 + 7.5, -76, 2.7, 'ink'),
    path(`M${to * 6 - 5} -67a5 4 0 0 0 10 0`, pen('ink', 2.8)),
  );
}
/** Sound: rings from a mouth. They change their color where they cross the seam. */
export function rings(x: number, y: number, seamX: number, o: { from?: number; step?: number; w?: number; n?: number; over?: boolean } = {}): SVGElement {
  const out = g({ class: 'c-rings' }),
    arc = (r: number, a: number, c: string, w: number, k: number) => {
      const cx = Math.cos(a),
        sy = Math.sin(a);
      return path(`M${num(x + r * cx)} ${num(y - r * sy)}A${num(r)} ${num(r)} 0 0 1 ${num(x + r * cx)} ${num(y + r * sy)}`, pen(c, w), 'c-ring k' + k);
    };
  const d = seamX - x,
    step = o.step || 13;
  let k = 0;
  for (let r = o.from || 34; r < d - 9 && k < 4; r += step) out.append(arc(r, 0.5, 'live', o.w || 5, k++));
  if (o.over !== false) for (let j = 0, r = d + 22; j < (o.n || 3); j++, r += step + 6) out.append(arc(r, Math.min(0.36, 48 / r), 'daysound', (o.w || 5) + 2, k++));
  return out;
}
/** Chinese, Japanese and Korean letters are about twice as wide as the others. */
const WIDE = /[\u1100-\u11ff\u2e80-\ud7ff\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\u{1f000}-\u{3ffff}]/u;
/** About how wide a text is, for each pixel of its size. */
export const widthOf = (t: string): number => [...t].reduce((n, c) => n + (WIDE.test(c) ? 1 : /[MWmw@%…]/.test(c) ? 0.88 : /\p{Lu}/u.test(c) ? 0.68 : 0.53), 0);

/** What a line can be broken after: a word, or a Chinese or Japanese letter with the marks that belong to it, because these are written without spaces. */
const PARTS = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uff60][\u3001\u3002\u300d\u300f\u3011\uff01\uff09\uff0c\uff1a\uff1b\uff1f]*|[^\s\u2e80-\u9fff\uf900-\ufaff\uff00-\uff60]+|\s+/g;

/** Breaks a title into at most so many lines, each of which `fits`. The last one says if there was more. */
export function lines(t: string, fits: (line: string) => boolean, most: number): string[] {
  const out = [''];
  for (const part of t.trim().match(PARTS) ?? []) {
    const longer = out[out.length - 1] + part.replace(/\s+/, ' ');
    if (fits(longer.trimEnd())) {
      out[out.length - 1] = longer;
      continue;
    }
    if (out[out.length - 1]) out.push('');
    // A word that is too long for a line, such as the path of a file.
    for (const c of part.trim()) {
      if (out[out.length - 1] && !fits(out[out.length - 1] + c)) out.push('');
      out[out.length - 1] += c;
    }
  }
  const kept = out.slice(0, most).map((l) => l.trimEnd());
  if (out.length > most) {
    let last = [...kept[most - 1]];
    while (last.length && !fits(`${last.join('')}…`)) last = last.slice(0, -1);
    kept[most - 1] = `${last.join('')}…`;
  }
  return kept;
}
export const star = (x: number, y: number, r: number, c = 'star'): SVGElement =>
  path(
    `M${x} ${y - r}L${x + r * 0.28} ${y - r * 0.28}L${x + r} ${y}L${x + r * 0.28} ${y + r * 0.28}L${x} ${y + r}L${x - r * 0.28} ${y + r * 0.28}L${x - r} ${y}L${x - r * 0.28} ${y - r * 0.28}Z`,
    fill(c),
  );

/* ---- the small signs: a raised hand, a mouth with sound, a tick */
export function sigil(st: Exclude<Doing, ''>): SVGElement[] {
  if (st === 'you') return [s('path', { class: 'b', d: 'M3 6.5V4.6M5.7 6.5V2M8.4 6.5V1.8M11.1 6.5V3.4' }), s('path', { class: 'hand', d: 'M2 6h10.1v3.2a4.6 4.6 0 0 1 -9.2 .6Z' })];
  if (st === 'live') return [s('circle', { class: 'b', cx: 4, cy: 7, r: 2.6 }), s('path', { class: 'b', d: 'M8.4 3.6a5 5 0 0 1 0 6.8M11 1.4a8 8 0 0 1 0 11.2' })];
  return [s('path', { class: 'b', d: 'M2 7.6l3.6 3.7L12 3.2' })];
}
