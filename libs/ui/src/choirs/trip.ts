import { nothingMoves } from '../motion';
import { num } from './cast';

/** How high the strip above the chat is drawn. */
export const BAND_HEIGHT = 72;
/** How high it is in the window, as in choirs.css. It is drawn larger and shown smaller, so all in it keeps its proportions. */
const SHOWN_HEIGHT = 36;
/** How much larger it is drawn than shown. */
export const BAND_SCALE = BAND_HEIGHT / SHOWN_HEIGHT;

/** The way that the user goes now in the strip above the chat, or went last. `width` is that of the strip then. */
const trip = { width: 0, from: 0, to: 0, began: 0, ms: 1 };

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

/**
 * The user goes to x, in a picture that is drawn there already. `style` = what .c-walk needs for the rest of the way, and none if they
 * stand. A picture that is drawn again on the way goes on where the last one was. `away` = where they come from, seen from x.
 */
export function walkTo(x: number, width: number): { away: number; style: string | undefined } {
  const now = performance.now();
  if (trip.width !== width) Object.assign(trip, { width, from: x, to: x, began: now, ms: 1 });
  else if (Math.abs(x - trip.to) > 1) {
    const gone = Math.min(1, (now - trip.began) / trip.ms);
    trip.from += (trip.to - trip.from) * walked(gone);
    trip.to = x;
    trip.began = now;
    trip.ms = nothingMoves() ? 1 : Math.max(480, Math.min(2400, 300 + (Math.abs(x - trip.from) / BAND_SCALE) * 2.3));
  }
  const goes = now - trip.began < trip.ms && trip.ms > 1;
  const away = trip.from - x;
  const style = `--from:${num(away)}px;--ms:${Math.round(trip.ms)}ms;--at:-${Math.round(now - trip.began)}ms;--n:${Math.round(trip.ms / 240)}`;
  return { away, style: goes ? style : undefined };
}
