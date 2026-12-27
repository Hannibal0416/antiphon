import { lines } from '../choirs/cast';
import { type OnStage, pressable, SAYS } from '../choirs/home';
import { nothingMoves } from '../motion';
import { draw } from '../svg';
import { house, howOf } from './houses';
import { arc, begin, circle, curve, group, hatch, hill, jig, line, num, oval, path, placed, type Point, shade, strokes } from './pen';
import { mouthOf, singerAt, walker } from './people';
import { inkWalker, type Road, signOf, waver } from './stops';
import { wideAt } from './words';

/** The picture is so large, and the land goes on around it for a page that is wider. */
const [WIDE, HIGH] = [580, 756];
const FAR = 900;

/** Five lines along a curve, wider and wider apart: what a voice looks like here. Notes are at a part of the way, on one of the lines. */
function voice(points: Point[], from: number, to: number, notes: [part: number, line: number][]): SVGElement {
  const middle = curve(points, 9);
  const five: Point[][] = [[], [], [], [], []];
  middle.forEach((p, i) => {
    const [a, b] = [middle[Math.max(0, i - 1)], middle[Math.min(middle.length - 1, i + 1)]];
    const long = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const t = i / (middle.length - 1);
    const apart = from + (to - from) * t;
    // The lines outside end a little earlier.
    five.forEach((l, k) => t <= 1 - Math.abs(k - 2) * 0.05 && l.push([p[0] - ((b[1] - a[1]) / long) * (k - 2) * apart, p[1] + ((b[0] - a[0]) / long) * (k - 2) * apart]));
  });
  return group(
    { class: 'ik-voice' },
    path(line([...five[0], ...five[4].slice().reverse()], true, 0), 'ik-back'),
    five.map((l) => path(line(l, false, 0), 'ik-l')),
    notes.map(([t, k]) => {
      const p = five[k][Math.min(five[k].length - 1, Math.round(t * (middle.length - 1)))];
      return placed(p[0], p[1], Math.max(0.55, to / 6), false, oval(0, 0, 4.6, 3.3, 'ik-ink0', -22), path('M4 -1.5V-20C5 -14 11 -14 10 -7', 'ik-l'));
    }),
  );
}

/** The title of a chat on a board at the road, and what the chat does. It is not wider than `room`. */
function board(chat: OnStage, room: number, size: number, foot: number, most: number): { el: SVGElement; w: number; h: number } {
  const said = lines(chat.title, (l) => wideAt(l, size) <= room - 30, most);
  const does = SAYS[chat.state];
  const waits = chat.state === 'you';
  const w = Math.min(room, Math.max(...said.map((l) => wideAt(l, size)), wideAt(does, size * 0.84)) + 30);
  const h = said.length * (size + 3) + (does ? size : 2) + 10;
  const top = -h - foot;
  const edge: Point[] = [[0, top + 2], [w, top], [w - 1, -foot], [1, -foot - 1]]; // prettier-ignore
  const text = (y: number, kind: string, px: number, t: string) => draw('text', { x: 15, y: num(y), class: `${kind}${waits ? ' ik-tp' : ''}`, style: `font-size:${num(px)}px` }, t);
  const el = group(
    {},
    path(line(edge, true, 0.5), 'ik-back'),
    path(`M${num(w * 0.2)} ${-foot}V2M${num(w * 0.8)} ${-foot}V2`, 'ik-l2'),
    path(line(edge, true, 0.8), waits ? 'ik-ink' : `ik-shape${chat.state ? '' : ' ik-dash'}`),
    chat.state === 'live' && path(strokes(hatch([[3, top + 4], [10, top + 4], [10, -foot - 3], [3, -foot - 3]], -45, 3)), 'ik-h'), // prettier-ignore
    chat.state === 'done' && path(`M${num(w - 21)} ${-foot - 11.5}l4 4.5l8 -10`, 'ik-l2'),
    said.map((l, i) => text(top + size + 4 + i * (size + 3), 'ik-t', size, l)),
    !!does && text(-foot - 6, 'ik-w', size * 0.84, does),
  );
  return { el, w, h };
}

const tuft = (x: number, y: number, k = 1): SVGElement => path(`M${num(x)} ${num(y)}q${-3 * k} ${-4 * k} ${-6 * k} ${-6 * k}M${num(x + 1)} ${num(y)}q0 ${-6 * k} ${k} ${-10 * k}M${num(x + 2)} ${num(y)}q${3 * k} ${-4 * k} ${7 * k} ${-5 * k}`, k > 0.9 ? 'ik-l' : 'ik-l1'); // prettier-ignore
function poplar(x: number, y: number, k: number): SVGElement {
  const crown = curve([[0, 0], [-8, -14], [-7, -36], [0, -56], [7, -36], [8, -14]], 5, true); // prettier-ignore
  const dark = [...curve([[1, -2], [1, -28], [0, -54]], 5), ...curve([[7, -36], [8, -14], [2, -1]], 5)]; // prettier-ignore
  return placed(x, y, k, false, path('M0 8V-2', 'ik-l2'), path(line(crown, true, 0), 'ik-shape'), path(strokes(hatch(dark, 62, 3.4)), 'ik-h'));
}
function sun(x: number, y: number, r: number): SVGElement {
  const rays = Array.from({ length: 12 }, (_, i) => {
    const v = r - 3 - i * (2.6 + i * 0.32);
    const half = Math.sqrt(Math.max(0, r * r - v * v)) - 1.5;
    return half > 0 ? `M${num(x - half)} ${num(y + v)}H${num(x + half)}` : '';
  });
  return group({}, circle(x, y, r, 'ik-shape'), path(rays.join(''), 'ik-l'));
}
/** A bird on a wire looks like a note. */
const bird = (x: number, y: number, k: number, flip = false): SVGElement =>
  placed(x, y, k, flip, path('M-9 -2C-6 -10 2 -12 6 -10C6 -14 12 -15 13 -11L17 -10L13 -8C12 -2 4 1 -2 0L-13 9L-15 6Z', 'ik-ink'), circle(10.5, -11, 0.9, 'ik-paper'), path('M1 0V4M4 0V4', 'ik-l1'));
/** Leaves and seed heads close to the eye: solid ink with paper veins. */
function leaf(x: number, y: number, long: number, turned: number): SVGElement {
  const w = long * 0.15;
  const edge = curve([[0, 0], [-w, -long * 0.35], [-w * 0.7, -long * 0.7], [0, -long], [w * 0.7, -long * 0.7], [w, -long * 0.35]], 5, true); // prettier-ignore
  const veins = [0.25, 0.4, 0.55, 0.7].flatMap((k) => [-1, 1].map((side) => `M0 ${num(-long * k)}L${num(side * w * 0.75)} ${num(-long * (k + 0.12))}`));
  return group({ transform: `translate(${x} ${y}) rotate(${turned})` }, path(line(edge, true, 0), 'ik-solid'), path(`M0 0V${num(-long * 0.92)}${veins.join('')}`, 'ik-lp1'));
}
function umbel(x: number, y: number, long: number, k: number): SVGElement {
  const rays = [-3, -2, -1, 0, 1, 2, 3].flatMap((i) => {
    const [ex, ey] = [Math.sin(i * 0.3) * 24 * k, -long - Math.cos(i * 0.3) * 22 * k];
    return [path(`M0 ${-long}Q${num(ex * 0.3)} ${num(ey * 0.5 - long * 0.5)} ${num(ex)} ${num(ey)}`, 'ik-l1'), circle(ex, ey, 2.9 * k, 'ik-ink0')];
  });
  return group({ transform: `translate(${x} ${y})` }, path(`M0 0Q4 ${-long / 2} 0 ${-long}`, 'ik-l2'), rays);
}

/** Where the walker is on the road, also when it is drawn again. */
let stands: { at: number; to: number; road: string } | undefined;

/** Home as a road over the hills: each chat is a singer in front of a house, or only a house, and the user walks to the one that they point at. */
export function roadScene(chats: OnStage[], open: (chat: number) => void, road: Road): SVGElement {
  const isInk = road === 'ink';
  begin(77);
  const n = chats.length;
  /** With more than four, two stand on each stretch of the road. */
  const two = n > 4;
  const rows = Math.max(3, two ? Math.ceil(n / 2) : n);
  const tight = rows > 4;
  const [first, last] = tight ? [640, 304] : [622, 322];
  const gap = (first - last) / (rows - 1);
  const rowY = (k: number) => first - gap * (tight ? k : k * (1.14 - (0.14 * k) / (rows - 1)));
  /** How large something is there. */
  const far = (y: number) => 0.62 + 0.5 * Math.max(0, Math.min(1, (y - 250) / 380));
  const wide = (y: number) => Math.max(3, 40 * far(y) * Math.min(1, gap / 85) - 8);
  const wave = (k: number, x: number) => rowY(k) + 7 * Math.sin(x / 95 + k * 2.1) + (k % 2 ? -1 : 1) * (x - 290) * -0.018;

  // The way: from the lower left, to and fro over the hills, and out at the horizon.
  const way: Point[] = [[-FAR, wave(0, -40) + 30], [-300, wave(0, -40) + 12], [-40, wave(0, -40)]]; // prettier-ignore
  for (let k = 0; k < rows; k++) {
    const back = k % 2 === 1;
    const xs = [70, 180, 290, 400, 510];
    for (const x of back ? xs.reverse() : xs) way.push([x, wave(k, x)]);
    const turn = back ? 28 : 552;
    if (k < rows - 1) way.push([turn, (wave(k, turn) + wave(k + 1, turn)) / 2]);
    else way.push([back ? 40 : 540, wave(k, 540) - 20], [back ? 112 : 468, 266], [back ? 190 : 390, 258], [back ? 252 : 330, 247]);
  }
  const middle = curve(way, 10);
  const [near, beyond]: Point[][] = [[], []];
  middle.forEach((p, i) => {
    const [a, b] = [middle[Math.max(0, i - 1)], middle[Math.min(middle.length - 1, i + 1)]];
    const long = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const half = (wide(p[1]) * Math.min(1, (middle.length - 1 - i) / 24 + 0.02)) / 2;
    const [dx, dy] = [((b[1] - a[1]) / long) * half, ((b[0] - a[0]) / long) * half * 0.8];
    near.push([p[0] - dx, p[1] + dy]);
    beyond.push([p[0] + dx, p[1] - dy]);
  });

  const v = draw('svg', {
    viewBox: `0 0 ${WIDE} ${HIGH}`,
    preserveAspectRatio: 'xMidYMax meet',
    role: 'group',
    'aria-label': `Your chats as ${isInk ? 'houses' : 'singers'} at a road. You walk from one to the other.`,
  });
  const [from, to] = [-FAR, WIDE + FAR];
  // The sky and the far hills
  v.append(sun(438, 150, 37));
  const peak = (x: number, at: number, high: number, w: number) => high * Math.exp(-(((x - at) / w) ** 2));
  const mountains = (x: number) => 236 - peak(x, 120, 34, 80) - peak(x, 500, 22, 60) - peak(x, -330, 40, 90) - peak(x, 860, 36, 90) + 5 * Math.sin(x / 31);
  const ridge = (x: number) => 262 + 13 * Math.sin(x / 74 + 1) - 8 * Math.sin(x / 33);
  v.append(
    ...hill(mountains, from, to, 330, 'ik-l1'),
    path(
      shade(mountains, from, to, 4.4, (x) => 26 * Math.max(0, Math.sin(x / 38 + 2.4)) + 3),
      'ik-l1',
    ),
  );
  v.append(
    ...hill(ridge, from, to, 420),
    path(
      shade(ridge, from, to, 5, (x) => 15 * Math.max(0, Math.sin(x / 47 + 0.4)) + 2),
      'ik-l1',
    ),
  );
  // One hill for each stretch, the far ones first
  for (let k = rows - 1; k >= 0; k--) {
    const big = far(rowY(k));
    const up = Math.min(34, gap * 0.3) * big;
    const edge = (x: number) => wave(k, x) - up - 9 * Math.sin(x / 120 + k * 1.7) - 4 * Math.sin(x / 41 + k);
    v.append(...hill(edge, from, to, HIGH + FAR, k ? 'ik-l' : 'ik-l2'));
    v.append(
      path(
        shade(edge, from, to, 5.2 * big + 1, (x) => (gap > 80 ? 26 : 13) * big * Math.max(0, Math.sin(x / 58 + k * 2.6 + 1)) ** 1.5, 0.7),
        big > 0.85 ? 'ik-l' : 'ik-l1',
      ),
    );
  }
  // The road lies on the hills.
  v.append(path(line([...near, ...beyond.slice().reverse()], true, 0), 'ik-paper'), path(line(near, false, 0), 'ik-l2'), path(line(beyond, false, 0), 'ik-l'));
  let ruts = '';
  for (let i = 4; i < middle.length - 8; i += 3) {
    const w = wide(middle[i][1]);
    if (w <= 9) continue;
    const [a, b] = [middle[i], middle[i + 1]];
    const o = jig(w * 0.26);
    ruts += `M${num(a[0])} ${num(a[1] + o)}L${num(a[0] + (b[0] - a[0]) * 0.55)} ${num(a[1] + (b[1] - a[1]) * 0.55 + o)}`;
  }
  v.append(path(ruts, 'ik-l1'));
  // Five wires over the land, with birds on them
  const pole = (x: number, y: number, high: number, k: number) =>
    group({}, path(`M${x} ${y}V${y - high}`, 'ik-l3'), [0, 1].map((i) => path(`M${num(x - 17 * k)} ${num(y - high + (5 + i * 14) * k)}H${num(x + 17 * k)}`, 'ik-l2'))); // prettier-ignore
  v.append(pole(300, 266, 92, 0.52), pole(34, 292, 136, 0.95));
  const posts: [x: number, y: number, apart: number][] = [[-FAR, 60, 24], [34, 168, 12], [300, 188, 6], [WIDE + FAR, 214, 1]]; // prettier-ignore
  for (let i = 0; i < 5; i++) {
    let d = '';
    posts.forEach(([x, y, w], q) => {
      if (!q) return void (d += `M${x} ${num(y + (i - 1) * w)}`);
      const [a, b, c] = posts[q - 1];
      d += `Q${num((a + x) / 2)} ${num((b + y) / 2 + ((i - 1) * (c + w)) / 2 + 36 * (Math.min(12, c) / 12))} ${x} ${num(y + (i - 1) * w)}`;
    });
    v.append(path(d, 'ik-l1'));
  }
  v.append(bird(70, 176, 0.9), bird(118, 203, 0.8, true), bird(196, 190, 0.7));

  // The stops, the far ones first
  const stops = chats.map((chat, i) => {
    const k = two ? i >> 1 : i;
    const right = (two ? (i + k) % 2 : i % 2) === 1;
    const y = rowY(k);
    const size = far(y) * (two ? Math.min(0.68, gap / 140) : Math.min(1.16, 0.55 + gap / 155) * (n < 2 ? 1.2 : 1));
    const x = two ? (right ? 366 : 58) : right ? 462 : 118;
    return { chat, i, k, right, size, x, y: wave(k, x) - wide(y) / 2 - 3 };
  });
  /** Where the houses and the boards of the next stretch have their feet. */
  const footAbove = (k: number, x: number) => (stops.some((s) => s.k === k) ? wave(k, x) - wide(rowY(k)) / 2 - 4 : Number.NEGATIVE_INFINITY);
  const at: number[] = [];
  /** Where the walker stands between two of a stretch. The boards on the left end before it. */
  const between = 318;
  const drawn = [...stops].reverse().map(({ chat, i, k, right, size, x, y }) => {
    /** Which way the singer looks: away from the house. */
    const dir = !two && right ? -1 : 1;
    const big = size * (two ? 1 : 0.9);
    // One of the houses has something written on it.
    const how = howOf(chat.state);
    const home = house(chat.who, !isInk && how === 'waits' ? 'clean' : how, big, !two && right && chat.who % 8 !== 0);
    const person = two ? Math.min(0.78, size * (tight ? 0.96 : 1.12)) : size * 0.86;
    const px = x + dir * (home.w * big * 0.52 + 6);
    const py = y + 7 * size;
    // The sign that somebody holds up right below would be in front of the words.
    const isUnderSign = two && chat.state && chats[i - (i % 2 ? 3 : 1)]?.state === 'you';
    const edge = isInk
      ? home.w * big + (two ? 6 : chat.state === 'you' ? 47 : 12)
      : Math.abs(px - x) + person * Math.max({ you: 72, live: 34, done: 84, '': 32 }[chat.state], isUnderSign ? 72 : 0) + 4;
    // The singer of the stretch before, and what they hold up, is in front of the end of this board.
    const before = stops[i - 1];
    const reach = isInk || !before ? 8 : 150 + (15 + { you: 67, done: 94, live: 34, '': 32 }[before.chat.state]) * before.size * 0.9;
    const room = Math.min(two ? 150 : 210, two ? (right ? WIDE - 34 : between - 36) - x - edge : right ? x - edge - reach : WIDE - reach - x - edge);
    const sign = board(chat, Math.max(64, room), two ? 14 : 17, two ? 5 : 9, tight ? 1 : 2);
    const bx = two || !right ? x + edge : x - edge - sign.w;
    const by = wave(k, bx + sign.w / 2) - wide(rowY(k)) / 2 - 4;
    const mouth: Point = isInk ? [x + (two ? -home.voice[0] * 0.6 : home.voice[0]) * big * dir, y + home.voice[1] * big] : [px + 9 * person * dir, py - mouthOf(chat.who) * person];
    const signs = tight ? 0.5 : two ? 0.62 : Math.max(0.78, big * 0.95);
    // It must not stand on the house above this one.
    const top = Math.max(home.top[1] * big, footAbove(two ? k + 1 : k + 2, x) + 44 * signs - y);
    const el = group(
      { class: `c-singer ${chat.state || 'quiet'}` },
      oval(x, y + 1, home.w * big * 1.1, 4.5 * big, 'ik-paper'),
      path(strokes(hatch(arc(x + 7 * size, y + 2 * size, home.w * big * 1.08, 5.5 * size), 8, 2.3)), 'ik-l1'),
      group({ transform: `translate(${num(x)} ${num(y)})` }, home.el, isInk && group({ transform: `translate(${num(home.top[0] * big * dir)} ${num(top)})` }, signOf(chat.state, signs))),
      group({ transform: `translate(${num(bx)} ${num(by)})`, class: 'c-title' }, sign.el),
    );
    if (chat.state === 'live') {
      // The lines go between the board of this one and the board above it.
      const low = by - sign.h - (two ? 5 : 9) - 3;
      const high = footAbove(k + 1, bx + sign.w / 2) + 3;
      const q = Math.max(0.12, Math.min(two ? (right ? 0.5 : 0.56) : 0.62 + size * 0.4, (low - high) / 38));
      const up = Math.max(Math.min(mouth[1] - 8, low - 5), high + 33 * q);
      const to = (dx: number, y: number): Point => [mouth[0] + dx * dir, y];
      const notes: [number, number][] = q < 0.45 ? [] : [[0.42, 3], [0.62, 1], [0.84, 3]]; // prettier-ignore
      const long = Math.max(q, 0.4);
      el.append(voice([mouth, to(16 * long, Math.min(mouth[1] - 10 * q, up + 5)), to(50 * long, up - 9 * q), to(100 * long, up - 3 * q), to(160 * long, up - 22 * q)], 0.9, 5.2 * q, notes));
    }
    if (!isInk) el.append(path(strokes(hatch(arc(px + 5 * person, py + 1.5, 32 * person, 4 * person), 8, 2)), 'ik-l1'), singerAt(px, py, person, chat.who, chat.state, dir));
    else if (chat.state === 'you' && !two) el.append(waver(num(x + (home.w * big + 15) * dir), num(y + 3), size, dir));
    // Where the walker stands beside it
    const sx = two ? (right ? between : bx + sign.w + 28) : right ? (isInk ? 556 : bx - 44) : bx + sign.w + 46;
    const sy = wave(k, sx);
    const away = (p: Point) => Math.hypot(p[0] - sx, p[1] - sy);
    at[i] = middle.reduce((best, p, q) => (away(p) < away(middle[best]) ? q : best), 0);
    for (const kind of ['pointerenter', 'focus']) el.addEventListener(kind, () => stroll(i));
    // They stand in another order than the chats.
    el.dataset.chat = String(i);
    return pressable(el, chat, () => open(i));
  });
  v.append(...drawn);
  // Close to the eye
  v.append(tuft(330, 684, 1.5), tuft(362, 692, 1.1), tuft(520, 672, 1.2), tuft(256, 726, 1.3), tuft(400, 734, 1.6));
  v.append(
    leaf(34, 770, 112, 8),
    leaf(8, 770, 86, -12),
    leaf(66, 772, 84, 26),
    leaf(104, 775, 58, 34),
    umbel(150, 768, 74, 0.9),
    umbel(176, 772, 50, 0.7),
    leaf(566, 770, 70, -16),
    umbel(538, 768, 64, 0.8),
  );
  for (let k = n; k < 3; k++)
    for (let i = 0; i < 4; i++) {
      const x = (k % 2 ? 330 : 120) + i * 34 + jig(6);
      v.append(poplar(x, wave(k, x) - wide(rowY(k)) / 2 - 7, far(rowY(k)) * (0.72 + 0.22 * (i % 2))));
    }

  const me = group({ class: 'ik-walker' });
  /** Where to stand for a chat. */
  const beside = (chat: number) => at[chat] ?? at[0] ?? middle.length >> 2;
  // With more chats, the road is another one.
  const own = `${road} ${rows} ${two}`;
  const kept = stands?.road === own ? stands : undefined;
  const begins = stands?.to ?? Math.max(0, chats.findIndex((c) => c.state === 'you')); // prettier-ignore
  let now = kept?.at ?? beside(begins);
  let goes = begins;
  let turned: string | undefined;
  const put = (q: number) => {
    now = q;
    stands = { at: q, to: goes, road: own };
    const i = Math.round(q);
    const p = middle[i];
    const next = middle[Math.min(middle.length - 1, i + 1)];
    me.setAttribute('transform', `translate(${num(p[0])} ${num(p[1] + 3)}) scale(${num(far(p[1]) * (two ? 0.53 : 0.8) * (isInk ? 136 : 100)) / 100})`);
    // They are only drawn again to look the other way.
    const way = next[0] < p[0] ? 'left' : 'right';
    if (way !== turned) me.replaceChildren((isInk ? inkWalker : walker)(1, way === 'right'));
    turned = way;
  };
  let run = 0;
  const stroll = (chat: number) => {
    goes = chat;
    const to = beside(chat);
    if (to === now) return;
    cancelAnimationFrame(run);
    if (nothingMoves()) return put(to);
    const [from, began] = [now, performance.now()];
    const ms = Math.min(2600, 350 + Math.abs(to - from) * 34);
    me.classList.add('walks');
    const step = (t: number) => {
      if (!me.isConnected) return;
      const u = Math.max(0, Math.min(1, (t - began) / ms));
      put(from + (to - from) * (u < 0.5 ? 2 * u * u : 1 - 2 * (1 - u) ** 2));
      if (u < 1) run = requestAnimationFrame(step);
      else me.classList.remove('walks');
    };
    run = requestAnimationFrame(step);
  };
  put(now);
  // The picture was drawn again on the way, or the boards are others now.
  stroll(begins);
  v.append(me);
  return v;
}
