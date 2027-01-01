import type { Line } from '../together/line';
import type { Steady, Wire } from './steady';

/** How often each side says that it is there, and after how long without a word the connection is taken for dead. */
export interface Pace {
  beats: number;
  dead: number;
}
/** A laptop that sleeps or changes its network says nothing, and its connection can look open for many minutes. */
export const PACE: Pace = { beats: 15_000, dead: 40_000 };

/**
 * Puts a steady line on a connection whose two ends have proven who they are. Gives back what hears each line from now on, or
 * undefined if it can't go on from where the other side is.
 */
export function carry<Out, In>(line: Line<Out, In>, steady: Steady<Out, In>, theirs: number, pace = PACE): ((frame: unknown) => void) | undefined {
  const wire: Wire = { sendText: (text) => line.sendText(text), end: () => line.end() };
  if (!steady.attach(wire, theirs)) return undefined;
  let heardAt = Date.now();
  const beating = setInterval(() => {
    if (Date.now() - heardAt > pace.dead) return line.drop();
    steady.beat();
  }, pace.beats);
  beating.unref?.();
  line.onEnd(() => {
    clearInterval(beating);
    steady.detach(wire);
  });
  return (frame) => {
    heardAt = Date.now();
    if (!steady.arrived(wire, frame)) line.drop();
  };
}
