import { cast, type Doing, g, ROBES, singer, you } from '../choirs/cast';
import { draw } from '../svg';
import { placed } from './pen';

// The singers of "Two choirs" on the road. The pen of the road draws them too: they are lines on paper, without colors (road.css).

/** Goes around every shape with the ink of the road. */
function inked(el: SVGElement, wide = 3.6): SVGElement {
  for (const e of el.querySelectorAll<SVGElement>('path, circle, rect')) {
    const { fill, stroke, strokeWidth, strokeLinecap } = e.style;
    // Fine lines are ink already.
    if (e.closest('.c-face') || (!fill && !stroke)) continue;
    if (fill === 'none') {
      const width = Number.parseFloat(strokeWidth);
      if (stroke.includes('--c-ink') || width < 4) continue;
      // A band on a robe is a thin line here.
      if (strokeLinecap === 'butt') {
        e.style.stroke = 'var(--ink)';
        e.style.strokeWidth = `${wide * 0.7}px`;
        continue;
      }
      const around = e.cloneNode(true) as SVGElement;
      around.style.stroke = 'var(--ink)';
      around.style.strokeWidth = `${width + wide * 1.7}px`;
      e.before(around);
    } else if (!fill.includes('--c-ink)')) {
      e.style.stroke = 'var(--ink)';
      e.style.strokeWidth = `${wide}px`;
      e.style.strokeLinejoin = 'round';
    }
  }
  return el;
}

/** A singer, with the feet on x y. `to`: where the face looks, 1 = right. */
export const singerAt = (x: number, y: number, size: number, who: number, state: Doing, to: 1 | -1): SVGElement => placed(x, y, size, false, inked(singer(who, state, to)));
/** Only the head. `outlined`: with the ink of the road around it. */
export function headOf(who: number, outlined: boolean): SVGElement {
  const y = ROBES[cast(who)[0]].head;
  const svg = draw('svg', { viewBox: `-36 ${y - 52} 72 80` });
  const all = singer(who, '');
  svg.append((outlined ? inked(all) : all).querySelector('.c-head')!);
  return svg;
}
/** How far above the feet the mouth is, for a singer of size 1. */
export const mouthOf = (who: number): number => -ROBES[cast(who)[0]].head - 10;

/** The user, with the baton. They look to the left, and `right` turns them around. */
export const walker = (size: number, right: boolean): SVGElement => placed(0, 0, size, right, g({ class: 'ik-bob' }, inked(you(true))));
