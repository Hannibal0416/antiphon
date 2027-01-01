import { HUB, type DeskCommand, type DeskOther, type DeskProject, type DeskState } from '@antiphon/shared/desk/messages';
import type { TabId } from '@antiphon/shared/hub/messages';
import { sigil } from '../choirs/cast';
import { button, make } from '../elements';
import { draw } from '../svg';
import { named } from './again';
import { icon, pageIcon } from './icons';
import { openLaptops, openWhere } from './laptops';
import { openMenu } from './menu';
import { projectOf } from './state';

export interface SideHost {
  send(command: DeskCommand): void;
  /** Which page of the settings the project shows. */
  tab(project: string): TabId | undefined;
  goTo(project: string, page: string): void;
  newProject(): void;
  close(project: DeskProject, chat: string): void;
  closeProject(project: DeskProject): void;
  /** `by` = the button that was pressed. */
  savedChats(project: DeskProject, by: HTMLElement): void;
}

export const WORDS = { you: 'Waits for you', live: 'Works', done: 'Done', '': '' };
/** The pages of a project, in their groups. */
export const PAGES: [string, [TabId, string][]][] = [
  ['', [['home', 'Home']]],
  [
    'Team',
    [
      ['agents', 'Sub-agents'],
      ['assistants', 'Assistants'],
      ['workflows', 'Workflows'],
    ],
  ],
  [
    'Work',
    [
      ['runs', 'Runs'],
      ['inbox', 'Inbox'],
      ['board', 'Project board'],
      ['schedules', 'Schedules'],
    ],
  ],
  [
    'Tools',
    [
      ['skills', 'Skills'],
      ['commands', 'Commands'],
      ['hooks', 'Hooks'],
    ],
  ],
  [
    'Connections',
    [
      ['connectors', 'Connectors'],
      ['apps', 'Apps'],
      ['accounts', 'Accounts'],
      ['copies', 'Sharing'],
    ],
  ],
  ['', [['preferences', 'Preferences']]],
];
/** Closed until the user opens them, or is on one of their pages. */
const FOLDED = new Set(['Tools', 'Connections']);
const unfolded = new Set<string>();

export const tabName = (tab: TabId): string => PAGES.flatMap(([, pages]) => pages).find(([id]) => id === tab)?.[1] ?? '';

/** What a chat does, as a sign. */
export function mark(state: keyof typeof WORDS): HTMLElement | undefined {
  if (!state) return undefined;
  const dot = make('span', `dot ${state}`);
  dot.setAttribute('role', 'img');
  dot.setAttribute('aria-label', WORDS[state]);
  dot.title = WORDS[state];
  // The plain style shows only the dot.
  const sign = draw('svg', { viewBox: '-1 -1 16 16', 'aria-hidden': 'true' });
  sign.append(...sigil(state));
  dot.append(sign);
  return dot;
}

export function row(text: string, sign: SVGElement | undefined, run: () => void): HTMLButtonElement {
  const b = button('', 'row', run);
  if (sign) b.append(sign);
  b.append(make('span', 'rowText', text));
  return b;
}

/** All chats by project, and the pages of the project in front. With `close`, it lies over the rest of the window until it is closed. */
export function sideBar(s: DeskState, host: SideHost, close?: () => void): HTMLElement {
  const side = make('nav', `side${close ? ' over' : ''}`);
  side.setAttribute('aria-label', 'Chats and pages');
  const grab = make('div', 'grab');
  if (close) {
    const b = iconButton('close', 'Close the list', close);
    grab.append(b);
  }
  side.append(grab);
  for (const p of s.projects) side.append(group(s, p, host));
  if (s.nearby.length) side.append(nearby(s, host));
  const now = projectOf(s);
  if (now?.state === 'open') {
    const saved = row('Saved chats…', icon('bubble'), () => host.savedChats(now, saved));
    saved.classList.add('saved');
    side.append(saved);
  }
  const open = row('Open project…', icon('folder'), () => openWhere(s, host.send, open));
  side.append(
    row('New project…', icon('plus'), host.newProject),
    open,
    row('Other laptops…', icon('laptop'), () => openLaptops(s, host.send)),
  );
  if (now?.state === 'open') side.append(pages(s, now, host));
  return side;
}

export function iconButton(name: string, label: string, run: () => void): HTMLButtonElement {
  const b = button('', 'tool', run);
  b.append(icon(name)!);
  b.title = label;
  b.setAttribute('aria-label', label);
  return b;
}

/** Those that are signed in where the project is. */
export function agentsOf(s: DeskState, p: DeskProject): DeskState['agents'] {
  const all = p.agents ?? s.agents;
  return all.length ? all : [{ id: '', name: 'an agent' }];
}

/** What can be started in a project. `by` = the button that was pressed. */
export function jobsMenu(s: DeskState, p: DeskProject, host: SideHost, by: HTMLElement): void {
  openMenu(by, `New job in ${p.name}`, [
    ...agentsOf(s, p).map(({ id, name }) => ({
      label: `Chat with ${name}`,
      run: () => host.send({ type: 'newChat', project: p.id, ...(id && { agent: id }) }),
    })),
    ...(p.others.length ? [null] : []),
    ...p.others.map((c) => ({ label: c.title, about: aboutOther(c), run: () => host.send({ type: 'follow', project: p.id, window: c.window, chat: c.chat }) })),
    null,
    { label: 'Workflow…', about: 'A team works through its steps', run: () => host.send({ type: 'openTab', project: p.id, tab: 'workflows' }) },
    { label: 'Schedule…', about: 'Starts by itself at set times', run: () => host.send({ type: 'openTab', project: p.id, tab: 'schedules' }) },
    null,
    { label: 'Saved chats…', about: 'Go on with one from before', run: () => host.savedChats(p, by) },
    { label: 'Close project', about: 'Its chats are kept', run: () => host.closeProject(p) },
  ]);
}

/** Where only one button is for all projects: the jobs of the one in front, and a way to those of the others. */
export function jobsOfAll(s: DeskState, host: SideHost, by: HTMLElement): void {
  const open = s.projects.filter((p) => p.state === 'open');
  if (open.length < 2) return open[0] && jobsMenu(s, open[0], host, by);
  openMenu(
    by,
    'New job',
    open.map((p) => ({ label: `In ${p.name}…`, about: p.path, run: () => jobsMenu(s, p, host, by) })),
  );
}

const aboutOther = (c: DeskOther) => (c.isOld ? `In ${c.app}. Update Antiphon there to open it here too` : `In ${c.app}. Open it here too`);

/** Projects that are open in VS Code, one click away. */
function nearby(s: DeskState, host: SideHost): HTMLElement {
  const el = make('section', 'nearby');
  const title = `Open in ${[...new Set(s.nearby.map((n) => n.app))].join(' and ')}`;
  el.setAttribute('aria-label', title);
  el.append(make('h2', 'dim', title));
  for (const { folder, name, path } of s.nearby) {
    const b = named(
      row(name, icon('folder'), () => host.send({ type: 'openProject', folder })),
      `nearby ${folder}`,
    );
    b.title = `Open ${path} here too`;
    el.append(b);
  }
  return el;
}

function group(s: DeskState, p: DeskProject, host: SideHost): HTMLElement {
  const el = make('section', 'project');
  el.setAttribute('aria-label', p.name);
  const head = make('div', 'projectHead');
  const name = make('h2', '', p.name);
  name.title = p.laptop ? `${p.name}, ${p.path}` : p.path;
  head.append(icon(p.laptop ? 'laptop' : 'folder')!, name);
  if (p.state === 'open') {
    const add = named(
      iconButton('plus', `New job in ${p.name}`, () => jobsMenu(s, p, host, add)),
      `new ${p.id}`,
    );
    add.setAttribute('aria-haspopup', 'menu');
    head.append(add);
  }
  el.append(head);
  if (p.away) {
    // Why is said above its page.
    const away = make('p', 'dim note', 'Not connected');
    away.title = p.away;
    el.append(away);
  } else if (p.state === 'opening') el.append(make('p', 'dim note', 'Opens…'));
  if (p.state === 'ended') {
    el.append(make('p', 'note problem', p.problem));
    const again = named(
      button('Open again', 'link', () => host.send({ type: 'front', project: p.id })),
      `again ${p.id}`,
    );
    const close = named(
      button('Close', 'link', () => host.send({ type: 'closeProject', project: p.id })),
      `close ${p.id}`,
    );
    const both = make('p', 'note');
    both.append(again, ' ', close);
    el.append(both);
  }
  for (const c of p.chats) {
    const line = make('div', 'chat');
    const b = named(
      row(c.title, icon(c.agent), () => host.goTo(p.id, c.id)),
      `chat ${p.id}/${c.id}`,
    );
    b.title = c.runsIn ? `${c.title}\nIt runs in ${c.runsIn}, and you can use it in both.` : c.title;
    if (s.front?.project === p.id && s.front.page === c.id) b.setAttribute('aria-current', 'page');
    const sign = mark(c.state);
    if (sign) b.append(sign);
    const close = named(
      button('', 'tool close', () => host.close(p, c.id)),
      `close ${p.id}/${c.id}`,
    );
    close.append(icon('close')!);
    close.setAttribute('aria-label', `Close ${c.title}`);
    close.title = c.runsIn ? `Close it here. It goes on in ${c.runsIn}.` : 'Close. The chat is kept.';
    line.append(b, close);
    el.append(line);
  }
  for (const c of p.others) {
    const b = named(
      row(c.title, icon(c.agent), () => host.send({ type: 'follow', project: p.id, window: c.window, chat: c.chat })),
      `other ${p.id}/${c.window}/${c.chat}`,
    );
    b.classList.add('other', 'dim');
    b.title = `${c.title}\n${aboutOther(c)}.`;
    b.append(make('span', 'where', c.app));
    const sign = mark(c.state);
    if (sign) b.append(sign);
    el.append(b);
  }
  for (const { name, text, tooltip } of p.status) {
    const b = named(
      row(text, name === 'voice' ? icon('mic')! : name === 'sharing' ? icon('eye')! : pageIcon(name === 'watching' ? 'connectors' : 'runs'), () => host.send({ type: 'status', project: p.id, name })),
      `${name} ${p.id}`,
    );
    b.classList.add('dim');
    b.title = tooltip;
    el.append(b);
  }
  return el;
}

function pages(s: DeskState, p: DeskProject, host: SideHost): HTMLElement {
  const el = make('div', 'pages');
  if (s.projects.length > 1) el.append(make('h2', 'pagesOf dim', `Pages of ${p.name}`));
  const current = s.front?.page === HUB ? host.tab(p.id) : undefined;
  for (const [title, list] of PAGES) {
    const folds = FOLDED.has(title);
    const isOpen = !folds || unfolded.has(title) || list.some(([id]) => id === current);
    const part = make('div', 'part');
    if (folds) {
      const head = row(title, icon(isOpen ? 'down' : 'right'), () => {
        if (isOpen) unfolded.delete(title);
        else unfolded.add(title);
        el.replaceWith(pages(s, p, host));
      });
      head.classList.add('dim');
      head.setAttribute('aria-expanded', String(isOpen));
      part.append(head);
    } else if (title) part.append(make('h3', 'dim', title));
    if (isOpen)
      for (const [id, name] of list) {
        const b = row(name, pageIcon(id), () => host.send({ type: 'openTab', project: p.id, tab: id }));
        b.dataset.tab = id;
        if (id === current) b.setAttribute('aria-current', 'page');
        part.append(b);
      }
    el.append(part);
  }
  return el;
}
