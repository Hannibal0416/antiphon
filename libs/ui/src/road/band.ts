import { lines } from '../choirs/cast';
import { type OnStage, pressable, SAYS } from '../choirs/home';
import { BAND_HEIGHT, BAND_SCALE, walkTo } from '../choirs/trip';
import { draw } from '../svg';
import { begin, group, jig, line, num, path, type Point, shade } from './pen';
import { house, howOf } from './houses';
import { singerAt, walker } from './people';
import { inkWalker, type Road, signOf } from './stops';
import { wideAt } from './words';

/** The letters of a title. It is shown smaller, so there is room for one line that can be read. */
const LETTERS = 24;

/** How many can stand in a strip of this width, and still be told apart. */
export const roomOnRoad = (width: number): number => Math.max(1, Math.floor(width / 64));

/** A house, and what it says. */
function stopAt(x: number, y: number, size: number, { who, state }: OnStage): SVGElement {
  const { el, top } = house(who, howOf(state), size, false);
  // The sign on a high house would be cut off.
  const up = Math.max(top[1] * size, 18 - y);
  return group({ transform: `translate(${num(x)} ${num(y)})` }, el, group({ transform: `translate(${num(top[0] * size)} ${num(up)})` }, signOf(state, 0.42)));
}

/** A strip above the chat: a thin piece of the road with all chats at it. The user walks to the one that is open. `front` = its number. */
export function roadBand(chats: OnStage[], front: number | undefined, open: (chat: number) => void, shownWidth: number, road: Road): SVGElement {
  const width = Math.round(shownWidth * BAND_SCALE);
  begin(41);
  const n = Math.max(1, chats.length);
  const cell = width / n;
  /** There is room for the titles. */
  const roomy = cell > 150 * BAND_SCALE;
  const at = (i: number) => cell * i + (roomy ? 62 : cell / 2 + 8);
  const v = draw('svg', {
    viewBox: `0 0 ${width} ${BAND_HEIGHT}`,
    preserveAspectRatio: 'xMidYMid slice',
    role: 'group',
    'aria-label': road === 'ink' ? 'Your chats, as houses at a road' : 'Your chats, as singers on a road',
  });
  const hills = (x: number) => 46 - 7 * Math.sin(x / 83 + 1) - 4 * Math.sin(x / 37);
  const ground = (x: number) => 60 + 1.4 * Math.sin(x / 90);
  const along = (step: number, y: (x: number) => number): Point[] => Array.from({ length: Math.ceil(width / step) + 1 }, (_, i) => [i * step, y(i * step)]);
  v.append(
    group(
      { class: 'ik-far' },
      path(line(along(10, hills), false, 0), 'ik-l1'),
      path(
        shade(hills, 0, width, 5.5, (x) => 9 * Math.max(0, Math.sin(x / 41 + 2)) + 1),
        'ik-l1',
      ),
    ),
  );
  // Five wires: straight where it is quiet, waves where somebody works
  for (let k = 0; k < 5; k++) {
    const loud = (x: number) =>
      chats.reduce((sum, chat, i) => {
        const u = (x - at(i) - 14) / Math.min(cell * 0.6, 130);
        return chat.state === 'live' && u > 0 && u < 1 ? sum + Math.sin(u * Math.PI) ** 0.8 : sum;
      }, 0);
    v.append(path(line(along(6, (x) => 8 + k * 3 + 3.2 * loud(x) * Math.sin(x / 9.5 - k * 0.32)), false, 0), 'ik-l1')); // prettier-ignore
  }
  const edge = along(20, ground);
  const ruts = Array.from({ length: Math.ceil(width / 38) }, (_, i) => `M${num(i * 38 + jig(9))} ${num(67 + jig(0.8))}h${num(9 + jig(4))}`);
  v.append(path(line([...edge, [width, 90], [0, 90]], true, 0), 'ik-paper'), path(line(edge, false, 0), 'ik-l2'), path(ruts.join(''), 'ik-l1'));
  if (roomy)
    for (let i = 1; i < n; i++) {
      const x = cell * i - 8;
      v.append(path(`M${num(x)} ${num(ground(x))}V5M${num(x - 7)} 8H${num(x + 7)}M${num(x - 7)} 14H${num(x + 7)}`, 'ik-l'));
    }
  chats.forEach((chat, i) => {
    const x = at(i);
    const el = group(
      { class: `c-singer ${chat.state || 'quiet'}` },
      draw('rect', { x: num(cell * i), y: 0, width: num(cell), height: BAND_HEIGHT, class: 'ik-hit' }),
      road === 'ink' ? stopAt(x, ground(x), 0.32, chat) : singerAt(x, ground(x), 0.4, chat.who, chat.state, 1),
    );
    if (roomy) {
      const [said] = lines(chat.title, (l) => wideAt(l, LETTERS) <= Math.min(cell - 122, 420), 1);
      el.append(path(`M${num(x + 35)} 25h${num(wideAt(said, LETTERS) + 8)}v32h${num(-wideAt(said, LETTERS) - 8)}z`, 'ik-paper'));
      el.append(draw('text', { x: num(x + 38), y: 49, class: 'ik-t', style: `font-size:${LETTERS}px` }, said));
    }
    if (i === front) {
      el.setAttribute('aria-current', 'page');
      // The border of the strip covers what is lower.
      el.append(path(`M${num(Math.max(4, x - 56))} 66.5H${num(Math.min(width - 4, x + (roomy ? 60 : 30)))}`, 'ik-l3'));
    }
    el.append(draw('title', {}, `${chat.title}${chat.state ? `, ${SAYS[chat.state]}` : ''}`));
    v.append(pressable(el, chat, () => open(i)));
  });
  const isAt = front !== undefined && !!chats[front];
  const x = isAt ? at(front) - (roomy ? 40 : 25) : width - 24;
  const { away, style } = walkTo(x, width);
  // They look at the singer, and the way they go while they go.
  v.append(
    group(
      { transform: `translate(${num(x)} ${num(ground(x) + 3)})`, class: 'c-me' },
      group(
        style ? { class: 'c-walk', style: `${style};--face:${(away < 0 ? 1 : -1) * (isAt ? 1 : -1)}` } : {},
        group({ class: 'c-turn' }, road === 'ink' ? inkWalker(0.66, isAt) : walker(0.42, isAt)),
      ),
    ),
  );
  return v;
}
