import { press } from '../svg';
import { box, CAST, cast, disc, type Doing, fill, g, lines, num, path, pen, rings, ROBES, s, sigil, singer, star, words, you } from './cast';

/** A chat in a scene. */
export interface OnStage {
  title: string;
  state: Doing;
  /** Which of the cast sings for it, see costume(). */
  who: number;
}

/** Each chat keeps its singer, on Home and in the strip above it. Projects are numbered p1, p2 and so on, and begin with another one each. */
export const costume = (project: string, chat: number): number => Math.max(0, (/^p\d+$/.test(project) ? (Number(project.slice(1)) - 1) * 3 : 0) + chat - 1);

/** Those that wait or work come first where there isn't room for all. `front` is always there. */
export function onStage<T extends { state: Doing }>(chats: T[], most: number, front?: T): T[] {
  if (chats.length <= most) return chats;
  const order = { you: 1, live: 2, done: 3, '': 4 };
  const rank = (c: T) => (c === front ? 0 : order[c.state]);
  const first = new Set([...chats].sort((a, b) => rank(a) - rank(b)).slice(0, most));
  return chats.filter((c) => first.has(c));
}

export const SAYS: Record<Doing, string> = { you: 'waits for you', live: 'works', done: 'done', '': '' };

/** Makes a singer a button that opens the chat. */
export function pressable(el: SVGElement, chat: OnStage, open: () => void): SVGElement {
  press(el, open);
  el.setAttribute('aria-label', `${chat.title}${chat.state ? `, ${SAYS[chat.state]}` : ''}`);
  return el;
}

/** Where the last step of the stairs begins, and the most that is above it. */
const TOP = 88;
const END = 668;
/** How far it goes on around the picture, where the page has more room. */
const FAR = 1400;
/** The line between night and day leans a little. */
const seam = (y: number) => 312 + y * 0.165;

/** The scene of Home: the chats are a choir on the stairs of the night side, and the user stands on the day side. `isDark`: its colors are those for the dark. */
export function homeScene(chats: OnStage[], isDark: boolean, open: (chat: number) => void): SVGElement {
  const v = s('svg', {
    viewBox: '0 0 580 756',
    preserveAspectRatio: 'xMidYMid meet',
    role: 'group',
    'aria-label': 'Your chats as a choir on the stairs of the night side. You stand on the day side.',
  });
  // The day
  const [sunX, sunY] = isDark ? [540, 560] : [506, 168];
  v.append(box(-FAR, -FAR, 2 * FAR, 2 * FAR, 'day'), disc(sunX, sunY, 150, 'day1'), disc(sunX, sunY, 108, 'day2'), disc(sunX, sunY, 72, 'sunface'));
  if (isDark) v.append(star(420, 90, 6, 'sunface'), star(520, 150, 8, 'sunface'), star(470, 236, 5, 'sunface'), star(548, 46, 5, 'sunface'));
  v.append(path(`M396 756A190 176 0 0 1 760 700H${FAR}V756Z`, fill('hill2')), path('M430 756A128 118 0 0 1 686 756Z', fill('hill')), box(430, 755, FAR, FAR, 'hill'));
  // The night
  v.append(path(`M-${FAR} -${FAR}H${seam(-FAR)}L${seam(FAR)} ${FAR}H-${FAR}Z`, fill('night')), path(`M${seam(-FAR)} -${FAR}L${seam(FAR)} ${FAR}`, pen('seam', 7, 'stroke-linecap:butt')));
  if (chats.length < 6) v.append(disc(52, 74, 25, 'moon'), disc(64, 66, 22, 'night'));
  const stars: [number, number, number][] = [
    [128, 52, 6],
    [208, 96, 5],
    [262, 40, 7],
    [176, 24, 4],
    [292, 112, 4],
  ];
  for (const [x, y, r] of stars) v.append(star(x, y, r));

  // The stairs. With more than five, two stand on each step.
  const n = Math.max(1, chats.length);
  const two = n > 5;
  const rows = two ? Math.ceil(n / 2) : n;
  /** Room for the title below their feet. */
  const under = two ? 40 : 0;
  const height = Math.min((END - TOP + (two ? 24 : 0)) / rows, two ? 170 : 205);
  const size = two ? Math.min((height - under) / 134, 0.85) : Math.min(height / 145, 1.32);
  const first = END - under + (two ? 20 : 0) - height * (rows - 1);
  const floor = (row: number) => first + row * height;
  const edge = (row: number) => seam(floor(row)) - 16;
  const more: [number, number, number][] = [
    [80, 190, 5],
    [230, 230, 6],
    [150, 290, 4],
  ];
  if (rows < 3) for (const [x, y, r] of more.slice(0, rows < 2 ? 3 : 1)) v.append(star(x, y, r));
  for (let row = 0; row < rows; row++) {
    const y = floor(row);
    const x = edge(row);
    v.append(box(-FAR, y, FAR + x, FAR, `step${1 + ((row + 4 - (rows % 2)) % 2) + (row === rows - 1 ? 1 : 0)}`), box(-FAR, y, FAR + x, 7, 'lip'));
  }
  if (!two) for (let x = -112 - 38 * 30; x < edge(rows - 1) - 34; x += 38) v.append(path(`M${x} ${END + 38}a16 16 0 0 0 32 0Z`, fill('scallop')));

  const people = chats.map((chat, i) => {
    const row = two ? Math.floor(i / 2) : i;
    /** The one next to the day. */
    const last = !two || i % 2 === 1 || i === n - 1;
    const y = floor(row);
    const wide = two ? edge(row) / 2 : edge(row);
    const x0 = two && i % 2 ? wide : 0;
    const left = x0 + (two ? 16 : 24);
    const x = two ? left + 62 + (i % 2) * 14 : edge(row) - 84 * Math.max(size, 0.8);
    const mouth = y + (ROBES[cast(chat.who)[0]].head + 10) * size;
    const room = two ? wide - 40 : x - 46 * size - left;
    const letters = two ? 13 : n > 4 ? 15 : 17;
    const said = lines(chat.title, Math.max(8, Math.floor(room / (letters * 0.53))), two ? 2 : 3);
    const lineHeight = letters * 1.12;
    const one = g({ class: `c-singer ${chat.state || 'quiet'}` }, s('rect', { x: num(x0), y: num(y - height + under + 7), width: num(wide), height: num(height - 7), style: 'fill:transparent' }));
    if (chat.state === 'live') v.append(rings(x + 8 * size, mouth, last ? seam(mouth) : x + 72, { from: 34 * Math.max(size, 0.7), step: 12, over: last, n: two ? 1 : row > rows - 2 ? 2 : 4 }));
    one.append(g({ transform: `translate(${num(x)} ${num(y)}) scale(${Math.round(size * 100) / 100})` }, singer(chat.who, chat.state)));
    let at = two ? y + 21 : y - Math.max(18, (height - 7 - (said.length * lineHeight + 26)) / 2) - (said.length * lineHeight + 26) + letters;
    one.append(
      g(
        { class: 'c-title' },
        said.map((line, k) => words(num(left + (two && chat.state ? 19 : 0)), num(at + k * lineHeight), letters, 'white', line)),
      ),
    );
    const sign = (y: number) => chat.state && g({ class: `mark onNight ${chat.state}`, transform: `translate(${num(left)} ${num(y)})` }, sigil(chat.state));
    if (two) one.append(...[sign(at - 11)].filter((x) => x instanceof SVGElement));
    at += said.length * lineHeight + 4;
    if (!two && chat.state) {
      const color = { you: 'acc', live: 'live', done: 'cream' }[chat.state];
      one.append(sign(at - 12) as SVGElement, words(num(left + 20), num(at), 13, color, SAYS[chat.state], 'font-weight:600;font-family:inherit'));
    }
    return pressable(one, chat, () => open(i));
  });
  v.append(...people, g({ transform: 'translate(528 642) scale(1.12)' }, you()), words(515, 684, 19, 'ink', 'You'));
  return v;
}

/** The most chats that the stairs have room for: each of the cast once, and again. */
export const MOST = CAST.length + 4;
