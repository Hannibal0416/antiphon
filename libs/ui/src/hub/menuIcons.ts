import type { TabId } from '@antiphon/shared/hub/messages';
import { draw } from '../svg';

/** Drawn on a grid of 16, with lines only. The same signs as in the menu of the side bar. */
const SHAPES: Record<TabId | 'fold', string> = {
  fold: 'M2.5 3h11v10h-11zM6 3v10',
  home: 'M2 8l6-5.5L14 8M3.8 6.6v6.9h8.4V6.6M6.6 13.5V9.8h2.8v3.7',
  agents:
    'M8 3.2a1.9 1.9 0 1 1 0 3.8 1.9 1.9 0 0 1 0-3.8zM4.9 13v-2.2a3.1 3.1 0 0 1 6.2 0V13zM3 4.6a1.4 1.4 0 1 0 1.2 2.3M13 4.6a1.4 1.4 0 1 1-1.2 2.3M2.9 12H1.6v-1.6a2 2 0 0 1 1.9-2M13.1 12h1.3v-1.6a2 2 0 0 0-1.9-2',
  assistants: 'M8 1.8a6.2 6.2 0 1 1 0 12.4A6.2 6.2 0 0 1 8 1.8zM6.2 6.4a1.8 1.8 0 1 1 2.7 1.6c-.6.3-.9.7-.9 1.4M8 11v.7',
  workflows: 'M8 1.8a1.8 1.8 0 1 1 0 3.6 1.8 1.8 0 0 1 0-3.6zM4 10.6a1.8 1.8 0 1 1 0 3.6 1.8 1.8 0 0 1 0-3.6zM12 10.6a1.8 1.8 0 1 1 0 3.6 1.8 1.8 0 0 1 0-3.6zM8 5.4V8M4 10.6V8h8v2.6',
  runs: 'M1.5 8.5h3L6.3 3l3.4 10 1.8-4.5h3',
  inbox: 'M2.5 2.5h11v11h-11zM2.5 9h3.2c.2 1.3 1.1 2 2.3 2s2.1-.7 2.3-2h3.2',
  board: 'M2.5 2.5h11v11h-11zM2.5 5.5h11M6.2 5.5v8M9.8 5.5v8',
  schedules: 'M8 1.8a6.2 6.2 0 1 1 0 12.4A6.2 6.2 0 0 1 8 1.8zM8 4.4V8l2.6 1.6',
  skills: 'M5.8 10.6A4.2 4.2 0 1 1 10.2 10.6V12H5.8zM6.3 14h3.4',
  commands: 'M2 3h12v10H2zM4.5 6l2 2-2 2M8.3 10h3',
  hooks: 'M10 2a1.4 1.4 0 1 1 0 2.8A1.4 1.4 0 0 1 10 2zM10 4.8v5.4a3.4 3.4 0 0 1-6.8 0V8.4l2 2',
  connectors: 'M5.8 1.8v3.4M10.2 1.8v3.4M4 5.2h8v2.6a4 4 0 0 1-8 0zM8 11.8v2.6',
  apps: 'M2.5 2.5h4.4v4.4H2.5zM9.1 2.5h4.4v4.4H9.1zM2.5 9.1h4.4v4.4H2.5zM11.3 9.1v4.4M9.1 11.3h4.4',
  accounts: 'M8 1.8a6.2 6.2 0 1 1 0 12.4A6.2 6.2 0 0 1 8 1.8zM8 4.6a2 2 0 1 1 0 4 2 2 0 0 1 0-4zM4.2 12.8a4 4 0 0 1 7.6 0',
  copies: 'M4 6.2a1.8 1.8 0 1 1 0 3.6 1.8 1.8 0 0 1 0-3.6zM12 1.9a1.8 1.8 0 1 1 0 3.6 1.8 1.8 0 0 1 0-3.6zM12 10.5a1.8 1.8 0 1 1 0 3.6 1.8 1.8 0 0 1 0-3.6zM5.6 7.1l4.8-2.5M5.6 8.9l4.8 2.5',
  preferences:
    'M8 5.9a2.1 2.1 0 1 1 0 4.2 2.1 2.1 0 0 1 0-4.2zM8 3.6a4.4 4.4 0 1 1 0 8.8 4.4 4.4 0 0 1 0-8.8zM8 1.6v2M8 12.4v2M1.6 8h2M12.4 8h2M3.5 3.5l1.4 1.4M11.1 11.1l1.4 1.4M3.5 12.5l1.4-1.4M11.1 4.9l1.4-1.4',
};

export function menuIcon(name: keyof typeof SHAPES): SVGElement {
  const svg = draw('svg', { viewBox: '0 0 16 16', class: 'menuIcon', 'aria-hidden': 'true' });
  svg.append(draw('path', { d: SHAPES[name] }));
  return svg;
}
