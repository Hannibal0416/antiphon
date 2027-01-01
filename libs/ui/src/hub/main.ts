import type { TabId } from '@antiphon/shared/hub/messages';
import { button, make } from '../elements';
import { accountsPage } from './accountsPage';
import { agentsPage } from './agentsPage';
import { appsPage } from './appsPage';
import { assistantsPage } from './assistantsPage';
import { boardPage } from './boardPage';
import { commandsPage } from './commandsPage';
import { connectorsPage } from './connectorsPage';
import { copiesPage } from './copiesPage';
import { homePage } from './homePage';
import { hooksPage } from './hooksPage';
import { inboxPage, waiting } from './inboxPage';
import { clearProblem, setOpener, type Page } from './page';
import { menuIcon } from './menuIcons';
import { preferencesPage } from './preferencesPage';
import { call, listen, tellTab } from './rpc';
import { runsPage } from './runsPage';
import { lookMayHaveChanged } from './steps/picture';
import { schedulesPage } from './schedulesPage';
import { skillsPage } from './skillsPage';
import { workflowsPage } from './workflowsPage';

const MENU: [string, Page[]][] = [
  ['', [homePage]],
  ['Team', [agentsPage, assistantsPage, workflowsPage]],
  ['Work', [runsPage, inboxPage, boardPage, schedulesPage]],
  ['Tools', [skillsPage, commandsPage, hooksPage]],
  ['Connections', [connectorsPage, appsPage, accountsPage, copiesPage]],
  ['', [preferencesPage]],
];
const PAGES = MENU.flatMap(([, pages]) => pages);
const opened = new Map<TabId, HTMLElement>();
const items = new Map<TabId, HTMLElement>();
let current: Page | undefined;
/** In the window around this page, where it has to follow. */
const menuIsElsewhere = document.body.classList.contains('menuElsewhere');

const menu = document.getElementById('menu')!;
const pages = document.getElementById('pages')!;
const heading = document.getElementById('heading')!;
/** On a narrow page the menu is behind this button. */
const toggle = button('Menu', 'secondary', () => unfold(!document.body.classList.contains('menuOpen')));
toggle.id = 'menuButton';
toggle.setAttribute('aria-controls', 'menu');
menu.before(toggle);
unfold(false);

/** On a wide page the menu can be only signs, which leaves more room. */
const folder = button('', 'menuItem', () => {
  const folded = !document.body.classList.contains('menuFolded');
  fold(folded);
  void call('hub.foldMenu', { folded }).catch(() => {}); // it is only not remembered then
});
folder.id = 'menuFold';
folder.append(menuIcon('fold'), make('span', 'menuName', 'Hide'));
menu.append(folder);

for (const [title, list] of MENU) {
  const group = make('div', 'menuGroup');
  if (title) group.append(make('h2', '', title));
  for (const p of list) {
    const item = button('', 'menuItem', () => show(p.id));
    item.append(menuIcon(p.id), make('span', 'menuName', p.title));
    item.dataset.tab = p.id;
    items.set(p.id, item);
    group.append(item);
  }
  menu.append(group);
}

fold(document.body.classList.contains('menuFolded'));

function fold(folded: boolean): void {
  document.body.classList.toggle('menuFolded', folded);
  folder.setAttribute('aria-expanded', String(!folded));
  folder.querySelector('.menuName')!.textContent = folded ? 'Show' : 'Hide';
  for (const item of menu.querySelectorAll<HTMLElement>('.menuItem')) item.title = folded ? item.querySelector('.menuName')!.textContent! : '';
}

function unfold(open: boolean): void {
  document.body.classList.toggle('menuOpen', open);
  toggle.setAttribute('aria-expanded', String(open));
}

function show(id: TabId, key?: string): void {
  const page = PAGES.find((p) => p.id === id)!;
  if (page !== current) {
    clearProblem();
    current?.left?.();
  }
  let root = opened.get(id);
  const isNew = !root;
  if (!root) {
    root = make('section', `page page-${id}`);
    root.setAttribute('aria-label', page.title);
    pages.append(root);
    opened.set(id, root);
  }
  for (const [other, el] of opened) el.hidden = other !== id;
  // It can measure itself only while it is shown.
  if (isNew) page.open(root);
  else if (page !== current) page.shown?.();
  for (const [other, item] of items) {
    if (other === id) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  }
  if (page !== current) drawHeading(page);
  if (menuIsElsewhere) tellTab(id);
  current = page;
  unfold(false);
  if (key !== undefined) page.select?.(key);
}
setOpener(show);

function drawHeading(page: Page): void {
  const text = make('div', '');
  text.append(make('h1', '', page.title));
  if (page.about) text.append(make('p', 'hint', page.about));
  heading.replaceChildren(text);
  const bar = make('div', 'actions');
  for (const { key, label, run } of page.actions ?? []) {
    const b = button(label, 'secondary', run);
    b.dataset.key = key;
    bar.append(b);
  }
  if (page.add) bar.append(button(page.add.label, 'add', () => page.add!.run()));
  if (bar.children.length) heading.append(bar);
}

/** How much waits for the user, or is worked on, next to the names of the pages. */
function mark(id: TabId, n: number, about: string): void {
  const item = items.get(id)!;
  item.querySelector('.count')?.remove();
  if (!n) return;
  const el = make('span', 'count', String(n));
  el.title = about;
  item.append(el);
}
const countInbox = () =>
  call('inbox.list').then(
    (view) => mark('inbox', view.events.filter(waiting).length, 'Waiting for you'),
    () => {},
  );
const countRuns = () =>
  call('runs.list').then(
    (list) => mark('runs', list.filter((r) => r.live && r.thisProject).length, 'Working, or waiting for you'),
    () => {},
  );

listen((event) => {
  if (event.type === 'show') {
    if (!current) void countInbox().then(countRuns);
    return show(event.tab, event.entry);
  }
  if (event.topic === 'inbox') void countInbox();
  if (event.topic === 'runs') void countRuns();
  if (event.topic === 'preferences') lookMayHaveChanged();
  for (const p of PAGES) if (opened.has(p.id)) p.changed?.(event.topic);
});
