import { nothingMoves } from '../motion';
import { draw } from '../svg';
import { box, cast, disc, fill, g, num, path, pen, rings, ROBES, s, singer, star, you } from './cast';
import { pressable, SAYS, type OnStage } from './home';

const BAND_HEIGHT = 72;
/** The top of the wall that the singers look over. */
const WALL = 60;
/** The way that the user goes now, or went last. `width` is that of the strip then. */
const trip = { width: 0, from: 0, to: 0, began: 0, ms: 1 };

/** Where everything is in a strip of this width. */
function places(width: number, count: number) {
  /** Where the night ends. */
  const seam = width - Math.max(130, Math.min(314, width * 0.28));
  const first = Math.max(64, Math.min(214, seam * 0.24));
  return { seam, first, gap: Math.min(132, (seam - first - 20) / Math.max(1, count)), home: seam + Math.min(150, (width - seam) * 0.52) };
}

/** How many can stand in a strip of this width, and still be told apart. */
export const roomIn = (width: number): number => {
  const { seam, first } = places(width, 1);
  return Math.max(1, Math.floor((seam - first - 20) / 40));
};

/** A bright edge around the user, like a sticker, so that a dark coat is seen on the night side too. */
function edged(el: SVGElement): SVGElement[] {
  const back = el.cloneNode(true) as SVGElement;
  for (const e of back.querySelectorAll<SVGElement>('path, circle')) {
    const width = Number.parseFloat(e.style.strokeWidth);
    const isLine = e.style.fill === 'none';
    e.style.cssText = `fill:${isLine ? 'none' : 'var(--c-edge)'};stroke:var(--c-edge);stroke-width:${isLine && width ? width + 9 : 9}px;stroke-linecap:round;stroke-linejoin:round`;
  }
  return [back, el];
}

/** How far the walk is after a part of its time, from 0 to 1. The same curve as cGo in choirs.css: cubic-bezier(0.35, 0, 0.35, 1). */
export function walked(part: number): number {
  let [low, high] = [0, 1];
  for (let i = 0; i < 20; i++) {
    const t = (low + high) / 2;
    if (1.05 * (1 - t) * t + t ** 3 < part) low = t;
    else high = t;
  }
  return 3 * (1 - low) * low ** 2 + low ** 3;
}

/** The user, on the way to x. A picture that is drawn again on the way goes on where the last one was. */
function walker(x: number, y: number, size: number, width: number, home: number): SVGElement {
  const now = performance.now();
  if (trip.width !== width) Object.assign(trip, { width, from: x, to: x, began: now, ms: 1 });
  else if (Math.abs(x - trip.to) > 1) {
    const gone = Math.min(1, (now - trip.began) / trip.ms);
    trip.from += (trip.to - trip.from) * walked(gone);
    trip.to = x;
    trip.began = now;
    trip.ms = nothingMoves() ? 1 : Math.max(480, Math.min(2400, 300 + Math.abs(x - trip.from) * 2.3));
  }
  const goes = now - trip.began < trip.ms && trip.ms > 1;
  const away = trip.from - x;
  // On the day side they look at the choir, and beside a singer at the singer.
  const face = x === home ? 1 : -1;
  const style = `--from:${num(away)}px;--ms:${Math.round(trip.ms)}ms;--at:-${Math.round(now - trip.began)}ms;--n:${Math.round(trip.ms / 240)};--face:${(away > 0 ? 1 : -1) * face}`;
  return g(
    { transform: `translate(${num(x)} ${num(y)})`, class: 'c-me' },
    g(goes ? { class: 'c-walk', style } : {}, g({ class: 'c-turn' }, g({ transform: `scale(${face * size} ${size})` }, g({ class: 'c-step' }, edged(you(true)))))),
  );
}

/** A strip above the chat: all chats as singers behind a wall. The user walks to the one that is open. `front` = its number. */
export function band(chats: OnStage[], front: number | undefined, open: (chat: number) => void, width: number): SVGElement {
  const v = s('svg', { viewBox: `0 0 ${width} ${BAND_HEIGHT}`, preserveAspectRatio: 'xMidYMid slice', role: 'group', 'aria-label': 'Your chats, as singers behind a wall' });
  const { seam, first, gap, home } = places(width, chats.length);
  const at = (i: number) => first + i * gap;
  v.append(box(0, 0, width, BAND_HEIGHT, 'day'), ...([[58, 'day1'], [40, 'day2'], [24, 'sunface']] as const).map(([r, c]) => disc(home, WALL, r, c))); // prettier-ignore
  v.append(path(`M0 0H${seam}L${seam + 14} 72H0Z`, fill('night')), path(`M${seam} 0L${seam + 14} 72`, pen('seam', 5, 'stroke-linecap:butt')));
  for (const [part, y, r] of [[0.06, 30, 4], [0.165, 18, 4], [0.475, 12, 3], [0.68, 26, 4], [0.84, 14, 3.5], [0.945, 30, 4]]) v.append(star(num(seam * part), y, r)); // prettier-ignore
  chats.forEach((chat, i) => {
    const isOpen = i === front;
    const size = isOpen ? 0.74 : 0.6;
    const x = at(i);
    const y = chat.state === 'done' ? WALL + (isOpen ? 6 : 4) : WALL - 21 - (isOpen ? 4 : 0) - ROBES[cast(chat.who)[0]].head * size;
    const e = g(
      { class: `c-singer ${chat.state || 'quiet'}` },
      s('rect', { x: num(x - gap / 2), y: 0, width: num(gap), height: BAND_HEIGHT, style: 'fill:transparent' }),
      isOpen && path(`M${x - 46} ${WALL}A46 46 0 0 1 ${x + 46} ${WALL}Z`, fill('spot')),
      g({ transform: `translate(${num(x)} ${num(y)}) scale(${size})` }, singer(chat.who, chat.state)),
      chat.state === 'live' && gap > 90 && rings(x + 6, WALL - 32, x + 70, { from: 26, step: 10, w: 3.6, over: false }),
      draw('title', {}, `${chat.title}${chat.state ? `, ${SAYS[chat.state]}` : ''}`),
    );
    if (isOpen) e.setAttribute('aria-current', 'page');
    v.append(pressable(e, chat, () => open(i)));
  });
  v.append(box(0, WALL, seam + 12, 30, 'step2'), box(seam + 14, WALL, width - seam, 30, 'hill'));
  const isAt = front !== undefined && !!chats[front];
  if (isAt) v.append(box(at(front) - Math.min(46, gap / 2), WALL, Math.min(92, gap), 30, 'acc'));
  v.append(walker(isAt ? at(front) - Math.min(54, gap * 0.42) : home, WALL + 5, 0.5, width, home));
  // Whoever sings goes on singing where the last picture was.
  const now = performance.now();
  v.style.cssText = `--sway:-${Math.round(now % 3200)}ms;--ring:-${Math.round(now % 4800)}ms`;
  return v;
}
