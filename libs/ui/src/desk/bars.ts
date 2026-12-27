import { HUB, type DeskState } from '@antiphon/shared/desk/messages';
import { button, make } from '../elements';
import { named } from './again';
import { icon, pageIcon } from './icons';
import { iconButton, jobsOfAll, mark, PAGES, row, tabName, type SideHost } from './side';
import { chatOf, chatsOf, projectOf } from './state';

export interface BarHost extends SideHost {
  /** The list of all chats and pages, over the rest of the window. */
  openList(): void;
}

/** Opens the list with all there is, where the layout itself has no room for it. */
export function listButton(host: BarHost, label = 'Chats and pages'): HTMLElement {
  const b = button('', 'tool', host.openList);
  b.append(icon('list')!, make('span', '', label));
  b.setAttribute('aria-haspopup', 'dialog');
  return named(b, 'list');
}

function newJob(s: DeskState, host: BarHost): HTMLElement {
  const b = iconButton('plus', 'New job', () => jobsOfAll(s, host, b));
  b.setAttribute('aria-haspopup', 'menu');
  return b;
}

/** Layout Tabs: the chats of all projects in a row, and the page that is open. */
export function tabBar(s: DeskState, host: BarHost): HTMLElement {
  const bar = make('nav', 'strip');
  bar.setAttribute('aria-label', 'Chats');
  bar.append(make('div', 'lights'), listButton(host, 'Pages'));
  const list = make('div', 'tabs');
  const here = chatOf(s);
  let last: string | undefined;
  for (const { project, chat } of chatsOf(s)) {
    const tab = make('div', 'tab chat');
    if (last !== undefined && last !== project.id) tab.classList.add('first');
    last = project.id;
    const b = named(
      row(chat.title, icon(chat.agent), () => host.goTo(project.id, chat.id)),
      `chat ${project.id}/${chat.id}`,
    );
    b.title = `${chat.title}, in ${project.name}`;
    if (chat === here?.chat) b.setAttribute('aria-current', 'page');
    const sign = mark(chat.state);
    if (sign) b.append(sign);
    const close = named(
      iconButton('close', `Close ${chat.title}`, () => host.close(project, chat.id)),
      `close ${project.id}/${chat.id}`,
    );
    close.classList.add('close');
    close.title = 'Close. The chat is kept.';
    tab.append(b, close);
    list.append(tab);
  }
  const project = projectOf(s);
  const page = s.front?.page === HUB && project ? host.tab(project.id) : undefined;
  if (project && page) {
    const tab = make('div', 'tab');
    const b = row(tabName(page), pageIcon(page), () => {});
    b.title = `${tabName(page)} of ${project.name}`;
    b.setAttribute('aria-current', 'page');
    tab.append(b);
    list.append(tab);
  }
  bar.append(list, newJob(s, host));
  return bar;
}

/** Layout Wall: only signs, so that the chats get the room. `toWall` goes back to them from a page. */
export function rail(s: DeskState, host: BarHost, toWall: () => void): HTMLElement {
  const bar = make('nav', 'rail');
  bar.setAttribute('aria-label', 'Pages');
  bar.append(make('div', 'grab'));
  const sign = (name: string, of: SVGElement, run: () => void) => {
    const b = button('', 'row', run);
    b.append(of);
    b.title = name;
    b.setAttribute('aria-label', name);
    return b;
  };
  const chats = sign('Chats', icon('bubble')!, toWall);
  if (s.front?.page !== HUB) chats.setAttribute('aria-current', 'page');
  bar.append(named(sign('Chats and pages', icon('list')!, host.openList), 'list'), chats);
  const project = projectOf(s);
  if (project?.state !== 'open') return bar;
  const current = s.front?.page === HUB ? host.tab(project.id) : undefined;
  for (const [, pages] of PAGES) {
    bar.append(make('hr', ''));
    for (const [id, name] of pages) {
      const b = sign(s.projects.length > 1 ? `${name} of ${project.name}` : name, pageIcon(id), () => host.send({ type: 'openTab', project: project.id, tab: id }));
      b.dataset.tab = id;
      if (id === current) b.setAttribute('aria-current', 'page');
      bar.append(b);
    }
  }
  return bar;
}
