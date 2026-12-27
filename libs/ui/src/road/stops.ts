import type { Doing } from '../choirs/cast';
import { oval, circle, group, path } from './pen';

// The style "Ink walk": the same road, but without singers. The houses say themselves what a chat does, and all is in one ink.

/** Whose road it is: that of "Choir walk" or that of "Ink walk". */
export type Road = 'walk' | 'ink';

/** What stands on top of a house: a raised sign when it waits, a flag with a tick when it is done. */
export const signOf = (state: Doing, size: number): SVGElement | false =>
  (state === 'you' &&
    group({ class: 'ik-raised', transform: `scale(${size})` }, path('M0 4V-17', 'ik-l2'), circle(0, -27, 13.5, 'ik-sign'), path('M0 -34.5V-26', 'ik-lp2'), circle(0, -20.6, 1.7, 'ik-paper'))) ||
  (state === 'done' &&
    group(
      { class: 'ik-flag', transform: `scale(${size})` },
      path('M0 4V-31', 'ik-l2'),
      path('M0 -30Q9 -34 16 -30T31 -31L28 -22L31 -13Q23 -10 16 -12.5T0 -12Z', 'ik-shape'),
      path('M8.5 -21.5l4.5 5L21 -26', 'ik-l2'),
    ));

/** Somebody beside the house who waves at you. */
export const waver = (x: number, y: number, size: number, dir: number): SVGElement =>
  group(
    { transform: `translate(${x} ${y}) scale(${dir * size} ${size})` },
    path('M-9 0C-9 -14 -6 -22 0 -22S9 -14 9 0Z', 'ik-ink'),
    group({ class: 'ik-hand' }, path('M4 -17L14 -31', 'ik-arm')),
    path('M18 -36l4 -3M13 -38l1 -5M20 -29l5 0', 'ik-l1'),
    path('M-5 -17L-10 -8', 'ik-arm'),
    circle(0, -28, 6.5, 'ik-shape'),
    circle(2, -29, 1, 'ik-ink0'),
    oval(3, -25.6, 1.5, 1.8, 'ik-ink0'),
    path('M-7 -30C-6 -37 5 -38 7 -31Z', 'ik-ink'),
  );

/** The one who walks here: with a quill on the cap and a scarf of five lines. They look to the right. */
export function inkWalker(size: number, right: boolean): SVGElement {
  const scarf = [0, 1, 2, 3, 4].map((i) => `M-4 ${-31 + i * 0.9}C-11 ${-36 + i * 2.3} -16 ${-26 + i * 2.1} ${-29 + Math.abs(i - 2) * 1.5} ${-34 + i * 3.2}`).join('');
  const quill = 'M-1 -47C-1 -58 -8 -67 -21 -70C-22 -58 -15 -49 -1 -47Z';
  const coat = 'M-13.5 -8C-13 -19 -10 -29 -4 -32H5C10 -28 12 -18 13 -8Q0 -4 -13.5 -8Z';
  const cap = 'M-7 -39.5C-8 -50 12 -51 11.5 -40C15 -40 17 -39 18 -37.5Q6 -39.5 -7 -39.5Z';
  return group(
    { transform: `scale(${right ? size : -size} ${size})` },
    group(
      { class: 'ik-bob' },
      path(`${coat}${quill}${cap}M-7 -37a9.5 9.5 0 1 0 19 0a9.5 9.5 0 1 0 -19 0z`, 'ik-back'),
      group({ class: 'c-legA' }, path('M-4 -9L-8 -1.5h4', 'ik-leg')),
      group({ class: 'c-legB' }, path('M4 -9L7 -1.5h4.5', 'ik-leg')),
      path(scarf, 'ik-l1'),
      path(coat, 'ik-ink'),
      circle(2, -21, 1.2, 'ik-paper'),
      circle(2.5, -14.5, 1.2, 'ik-paper'),
      path('M7 -25C12 -25 15 -27 19 -31', 'ik-arm'),
      path('M-7 -25C-11 -21 -11 -17 -8 -14', 'ik-lp1'),
      circle(2.5, -37, 9, 'ik-shape'),
      circle(6.3, -37.5, 1.4, 'ik-ink0'),
      oval(8, -32.3, 1.9, 2.4, 'ik-ink0'),
      path('M1 -33.5q1.5 1 3 0.2', 'ik-l1'),
      path(quill, 'ik-shape'),
      path('M-1 -47Q-9 -60 -20 -69M-6 -54l-7 -1M-10 -59l-7 -2M-5 -53.5l0 -5M-9 -58l0 -5', 'ik-l1'),
      path(cap, 'ik-ink'),
      path('M-5.5 -42.5Q3 -44.5 11 -42.5', 'ik-lp1'),
    ),
  );
}
