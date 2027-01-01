import type { TabId } from '@antiphon/shared/hub/messages';
import { menuIcon } from '../hub/menuIcons';
import { draw } from '../svg';

/** As in the menu and on the page of a chat: lines on a grid of 16. */
const SHAPES: Record<string, string> = {
  claude: 'M8 2.5v11M3.2 5.25l9.6 5.5M12.8 5.25l-9.6 5.5',
  copilot: 'M8 2l6 6-6 6-6-6z',
  codex: 'M8 2l5.2 3v6L8 14l-5.2-3V5zM6 6.3L7.7 8 6 9.7M8.8 9.7h1.9',
  antigravity: 'M2.5 13.5C5 13.5 6 2.5 8 2.5s3 11 5.5 11',
  grok: 'M13.5 2.5l-11 11M10.9 4.2A4.8 4.8 0 0 0 4.2 10.9M5.1 11.8A4.8 4.8 0 0 0 11.8 5.1',
  opencode: 'M3.5 2.5h9v11h-9zM6.5 5.5h3v5h-3z',
  pi: 'M2.5 4.5h11M5.5 4.5v9M10.5 4.5v7q0 2 2 2',
  folder: 'M1.8 3.5h4.4l1.4 1.8h6.6v7.7H1.8z',
  plus: 'M8 3v10M3 8h10',
  close: 'M3.5 3.5l9 9M12.5 3.5l-9 9',
  down: 'M4 6l4 4 4-4',
  up: 'M4 10l4-4 4 4',
  right: 'M6 4l4 4-4 4',
  bubble: 'M2 3.5h12v8H7.5L4.5 14v-2.5H2z',
  trash: 'M2.5 4.5h11M6 4.5V2.8h4v1.7M4 4.5l.7 8.7h6.6l.7-8.7M6.6 7v4M9.4 7v4',
  edit: 'M10.8 2.6l2.6 2.6L6 12.6l-3.2.6.6-3.2z',
  play: 'M5 3l8 5-8 5z',
  check: 'M3 8.5l3.2 3.2L13 5',
  back: 'M13 8H3M7 4L3 8l4 4',
  list: 'M2 4h12M2 8h12M2 12h12',
  large: 'M9.5 2.5h4v4M13.5 2.5L9 7M6.5 13.5h-4v-4M2.5 13.5L7 9',
  small: 'M9.5 2.5v4h4M9.5 6.5L14 2M6.5 13.5v-4h-4M6.5 9.5L2 14',
  eye: 'M1.5 8S4 3.7 8 3.7 14.5 8 14.5 8 12 12.3 8 12.3 1.5 8 1.5 8zM10 8a2 2 0 1 1-4 0 2 2 0 0 1 4 0z',
  eyeOff: 'M1.5 8S4 3.7 8 3.7 14.5 8 14.5 8 12 12.3 8 12.3 1.5 8 1.5 8zM10 8a2 2 0 1 1-4 0 2 2 0 0 1 4 0zM2.5 13.5l11-11',
  mic: 'M8 1.8a2 2 0 0 1 2 2v4a2 2 0 0 1-4 0v-4a2 2 0 0 1 2-2zM3.8 7.5a4.2 4.2 0 0 0 8.4 0M8 11.7v2.5M5.8 14.2h4.4',
  update: 'M8 2v7.5M4.8 6.5L8 9.7l3.2-3.2M2.8 11v2.6h10.4V11',
  file: 'M4 1.8h5.2L12 4.6v9.6H4zM9 1.8v3h3',
  page: 'M1.8 2.8h12.4v10.4H1.8zM1.8 5.8h12.4M3.8 4.3h.01M5.8 4.3h.01',
  point: 'M3 2.5l4.2 11 1.7-4.6 4.6-1.7zM9.6 9.6l3.6 3.6',
  comment: 'M2 3.5h12v8H7.5L4.5 14v-2.5H2zM8 5.5v4M6 7.5h4',
  pen: 'M2.5 13.5c2-5 3.5-9 5.2-9s-.7 6 1 6 2-4 4.8-4',
  arrow: 'M3 13L13 3M7 3h6v6',
  box: 'M2.5 3.5h11v9h-11z',
  undo: 'M6 3L3 6l3 3M3 6h6.5a3.5 3.5 0 0 1 0 7H6',
  code: 'M5.5 4.5L2 8l3.5 3.5M10.5 4.5L14 8l-3.5 3.5',
  copy: 'M5.5 5.5h8v8h-8zM10.5 5.5v-3h-8v8h3',
  again: 'M13 8a5 5 0 1 1-1.5-3.6M13.2 2v3h-3',
  more: 'M2.9 8h.3M7.9 8h.3M12.9 8h.3',
  side: 'M4 2.5h8A1.5 1.5 0 0 1 13.5 4v8a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 12V4A1.5 1.5 0 0 1 4 2.5zM10.6 5.6v4.8',
  bottom: 'M4 2.5h8A1.5 1.5 0 0 1 13.5 4v8a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 12V4A1.5 1.5 0 0 1 4 2.5zM5.6 10.6h4.8',
  terminal: 'M2 3h12v10H2zM4.5 6l2 2-2 2M8 10.5h3.5',
  split: 'M2.5 3h11v10h-11zM8 3v10',
  outside: 'M7 3.5H2.5v10h10V9M9.5 2.5h4v4M13.5 2.5L7.5 8.5',
  laptop: 'M3.2 3h9.6v7H3.2zM1.2 12.6h13.6',
  files: 'M5.5 1.8h4.2l2.8 2.8v6.6h-7zM9.5 1.8v3h3M5.5 4.5h-2v9.7h7v-3',
};

/** Undefined for one that nobody has drawn: the text next to it says enough. */
export function icon(name: string): SVGElement | undefined {
  const d = SHAPES[name];
  if (!d) return undefined;
  const svg = draw('svg', { viewBox: '0 0 16 16', class: 'menuIcon', 'aria-hidden': 'true' });
  svg.append(draw('path', { d }));
  return svg;
}

export const pageIcon = (tab: TabId): SVGElement => menuIcon(tab);
