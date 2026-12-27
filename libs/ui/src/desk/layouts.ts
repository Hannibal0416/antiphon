import type { Layout } from '@antiphon/shared/desk/messages';
import { draw } from '../svg';

/** What each layout is for, and its picture on a grid of 44 by 30: x, y, width and height of its parts. */
export const LAYOUTS: Record<Layout, { name: string; about: string; parts: [number, number, number, number][] }> = {
  side: {
    name: 'Side bar',
    about: 'One chat and its changes, with every page in sight',
    parts: [
      [0, 0, 11, 30],
      [13, 0, 31, 30],
    ],
  },
  tabs: {
    name: 'Tabs',
    about: 'A few chats, one wide at a time',
    parts: [
      [0, 0, 13, 5],
      [15, 0, 13, 5],
      [30, 0, 14, 5],
      [0, 7, 44, 23],
    ],
  },
  wall: {
    name: 'Wall',
    about: 'Watch and answer up to four agents at once',
    parts: [
      [0, 0, 5, 30],
      [7, 0, 18, 14],
      [27, 0, 17, 14],
      [7, 16, 18, 14],
      [27, 16, 17, 14],
    ],
  },
  read: {
    name: 'Reading',
    about: 'Long answers and plans, with nothing around them',
    parts: [
      [12, 0, 20, 24],
      [12, 26, 20, 4],
    ],
  },
};

export function layoutPicture(layout: Layout): SVGElement {
  const svg = draw('svg', { viewBox: '-1 -1 46 32', class: 'layoutPicture', 'aria-hidden': 'true' });
  for (const [x, y, width, height] of LAYOUTS[layout].parts) svg.append(draw('rect', { x, y, width, height, rx: 1.5 }));
  return svg;
}
