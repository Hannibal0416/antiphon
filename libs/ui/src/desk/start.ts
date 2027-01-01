import type { DeskCommand, DeskState } from '@antiphon/shared/desk/messages';
import { button, make } from '../elements';
import { icon } from './icons';
import { openLaptops, openWhere } from './laptops';

/** What is there without an open project. */
export function startPage(s: DeskState, host: { send(command: DeskCommand): void; newProject(): void }): HTMLElement {
  const el = make('div', 'start');
  const left = make('div', 'startLeft');
  const logo = make('img', '');
  logo.src = `${window.location.origin}/media/logo.png`;
  logo.alt = '';
  const buttons = make('div', 'bar');
  const open = button('Open project…', 'secondary', () => openWhere(s, host.send, open));
  buttons.append(button('New project…', '', host.newProject), open);
  left.append(
    logo,
    make('h1', '', 'Antiphon'),
    make('p', 'dim', 'Work with your coding agents'),
    buttons,
    button('Use another laptop…', 'link', () => openLaptops(s, host.send)),
  );
  const right = make('div', 'startRight');
  if (s.nearby.length) right.append(make('h2', '', `Open in ${[...new Set(s.nearby.map((n) => n.app))].join(' and ')}`));
  for (const n of s.nearby) {
    const line = make('div', 'recent');
    const b = button('', 'entry', () => host.send({ type: 'openProject', folder: n.folder }));
    b.append(make('strong', '', n.name), make('span', 'dim', n.path));
    line.append(b);
    right.append(line);
  }
  if (s.recent.length || !s.nearby.length) right.append(make('h2', '', s.recent.length ? 'Recent projects' : 'No projects yet'));
  for (const r of s.recent) {
    const line = make('div', 'recent');
    const b = button('', 'entry', () => host.send({ type: 'openProject', folder: r.folder }));
    b.append(make('strong', '', r.name), make('span', 'dim', r.path));
    const forget = button('', 'tool close', () => host.send({ type: 'forget', folder: r.folder }));
    forget.append(icon('close')!);
    forget.title = 'Take it off this list';
    forget.setAttribute('aria-label', `Take ${r.name} off this list`);
    line.append(b, forget);
    right.append(line);
  }
  right.append(make('p', 'dim', 'You can also drop a folder here.'));
  el.append(left, right);
  return el;
}
