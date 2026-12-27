import { COLORS, LOCAL, type Board, type BoardInfo, type Broken, type Card, type CardChange } from '@antiphon/shared/board/api';
import { button, make } from '../elements';
import { cardView, dot } from './board/cardView';
import { columnsOf, moved, optionOf, putBack, staysPut, type Column, type Move } from './board/columns';
import { columnDialog, linkDialog, select } from './board/dialogs';
import { dragCards } from './board/drag';
import { matches, parseFilter } from './board/filter';
import { CardPanel } from './board/panel';
import { attempt, clearProblem, showProblem, type Page } from './page';
import { call } from './rpc';

const LINK = 'link';
/** A GitHub board older than this is loaded again when the window gets the focus. */
const STALE_MS = 60_000;

let root: HTMLElement;
const bar = make('div', 'bar');
const area = make('div', 'columns');
const live = make('div', 'live');
const filter = make('input', 'filter');
const updated = make('span', 'updated dim');
const panel = new CardPanel({
  choose: (card, field, option) => void move(card, { field, option }),
  edit,
  remove: (card) => void remove(card),
  closed: (card) => focusCard(card.id),
});

let boards: BoardInfo[] = [];
let current = LOCAL;
/** What is shown; missing while loading or if that failed. */
let board: Board | undefined;
let loadedAt = 0;

/** The latest request for a board; answers to older ones are dropped. */
let request = 0;
/** Changes that are on their way. They are sent one after the other, so that their order is kept. */
let pending = 0;
let queue: Promise<unknown> = Promise.resolve();
/** Counts changes, to notice that an answer is older than one of them. */
let changes = 0;
/** A board that arrived while the user was dragging or typing. */
let held: Board | undefined;
/** Load once nothing is on its way. */
let again = false;
let dragging = false;
/** Draw once the drag is over. */
let undrawn = false;
/** What the bar was drawn from. */
let drawnBar = '';
/** The column with the open "Add item" box. */
let adding: { option?: string; text: string } | undefined;

export const boardPage: Page = {
  id: 'board',
  title: 'Board',
  open(page) {
    root = page;
    live.setAttribute('aria-live', 'polite');
    filter.type = 'search';
    filter.placeholder = 'Filter: text, label:bug, assignee:name, no:priority';
    filter.setAttribute('aria-label', 'Filter cards');
    filter.addEventListener('input', () => drawColumns());
    const main = make('div', 'main');
    main.append(area, panel.el);
    root.append(bar, main, live);
    area.addEventListener('keydown', onKey);
    dragCards(area, {
      start: () => (dragging = true),
      end() {
        dragging = false;
        if (undrawn) drawColumns();
        settle();
      },
      drop(id, column, after) {
        const card = board?.cards.find((c) => c.id === id);
        if (card && board?.columnsBy) void move(card, { field: board.columnsBy, option: column.dataset.option || undefined, after });
      },
    });
    window.addEventListener('focus', () => {
      if (!root.hidden && board && board.id !== LOCAL && Date.now() - loadedAt > STALE_MS) void load();
    });
    window.setInterval(drawUpdated, 20_000);
    void start();
  },
  changed(topic) {
    if (topic === 'board' && current === LOCAL) void load();
  },
};

async function start(): Promise<void> {
  const list = await attempt('The boards could not be listed', () => call('board.list'));
  if (!list) return;
  ({ boards, current } = list);
  await show(current);
}

/** Changes to another board. */
async function show(id: string): Promise<void> {
  if (!(await panel.mayLeave())) {
    drawnBar = '';
    return drawBar(); // the picker goes back to the board that stays
  }
  panel.hide();
  clearProblem();
  current = id;
  board = undefined;
  adding = undefined;
  held = undefined;
  filter.value = '';
  drawBar();
  area.replaceChildren(make('p', 'empty', 'Loading the board…'));
  await load();
}

async function load(): Promise<void> {
  const mine = ++request;
  const at = changes;
  const id = current;
  root.classList.add('loading');
  let loaded: Board | Broken;
  try {
    loaded = await call('board.load', { board: id });
  } catch (err) {
    if (mine !== request) return;
    root.classList.remove('loading');
    // An old board is better than none.
    if (board) return showProblem('The board could not be loaded again', err);
    return notice((err as Error).message);
  }
  if (mine !== request) return;
  root.classList.remove('loading');
  if (pending || at !== changes) {
    again = true;
    return settle();
  }
  if ('problem' in loaded) {
    board = undefined;
    held = undefined;
    drawBar();
    return notice(loaded.problem, loaded.file);
  }
  if (busy()) held = loaded;
  else accept(loaded);
}

function accept(loaded: Board): void {
  board = loaded;
  held = undefined;
  loadedAt = Date.now();
  drawBar();
  drawColumns();
  panel.update(board, true);
}

/** Drawing the columns now would get in the user's way. */
const busy = () => dragging || !!adding?.text;

/** Does what had to wait, if nothing is in the way any more. */
function settle(): void {
  if (pending || dragging) return;
  if (again) {
    again = false;
    void load();
  } else if (held && !busy()) accept(held);
}

/** Shows a move at once, sends it, and takes it back if it is refused. */
async function move(card: Card, to: Move): Promise<void> {
  const on = board;
  const field = on?.fields.find((f) => f.id === to.field);
  if (!on || !field || !on.can.change) return;
  const reorderOnly = optionOf(card, field.id) === to.option;
  if (to.after !== undefined && staysPut(columnsOf(on), card, to.option, to.after)) return;
  const before = on.cards;
  on.cards = moved(before, card.id, field, to);
  drawColumns();
  panel.update(on, false);
  announce(card.id);
  const sent = await send(
    () => call('board.move', { board: on.id, card: card.id, ...to, reorderOnly }),
    (err) => {
      on.cards = putBack(on.cards, before, card.id);
      if (board !== on) return;
      drawColumns();
      panel.update(on, false);
      showProblem(`"${card.title}" could not be moved and is back where it was`, err);
    },
  );
  if (sent) clearProblem();
}

async function edit(card: Card, change: CardChange): Promise<boolean> {
  return send(
    () => call('board.edit', { card: card.id, change }),
    (err) => showProblem('The card could not be saved', err),
  );
}

async function remove(card: Card): Promise<void> {
  const sure = await call('hub.confirm', { message: `Delete "${card.title}"?`, detail: 'Its description and comments are deleted too.', action: 'Delete' });
  if (!sure) return;
  const done = await send(
    () => call('board.delete', { card: card.id }),
    (err) => showProblem('The card could not be deleted', err),
  );
  if (done) panel.hide();
}

/** Sends a change after the ones before it. */
async function send(work: () => Promise<unknown>, failed: (err: unknown) => void): Promise<boolean> {
  changes++;
  pending++;
  if (held) again = true;
  held = undefined;
  const turn = queue.then(work);
  queue = turn.catch(() => {});
  try {
    await turn;
    // Loading the file costs nothing, and shows what others changed in it.
    if (current === LOCAL) again = true;
    return true;
  } catch (err) {
    failed(err);
    again = true; // part of it may have worked
    return false;
  } finally {
    pending--;
    // After the caller is done with the answer.
    setTimeout(settle);
  }
}

async function add(form: HTMLFormElement, title: string): Promise<void> {
  const on = board;
  if (!on || !adding || !title.trim()) return;
  const { option } = adding;
  for (const el of form.querySelectorAll('input')) el.readOnly = true;
  let card: Card | undefined;
  const added = await send(
    async () => (card = await call('board.add', { board: on.id, title, field: on.columnsBy, option })),
    (err) => showProblem('Adding the card', err),
  );
  if (board !== on) return;
  if (added && card) {
    clearProblem();
    on.cards = [...on.cards, card];
    if (adding) adding.text = '';
  }
  drawColumns();
}

function drawBar(): void {
  drawUpdated();
  // Drawing it again would close a list that the user has just opened.
  const from = JSON.stringify([boards, current, board?.url, board?.columnsBy, board?.fields.map((f) => [f.id, f.name])]);
  if (from === drawnBar) return;
  drawnBar = from;
  const parts: HTMLElement[] = [];
  const picker = select([...boards.map((b) => ({ value: b.id, text: b.title })), { value: LINK, text: 'Link a GitHub project…' }], current);
  picker.className = 'picker';
  picker.setAttribute('aria-label', 'Board');
  picker.addEventListener('change', () => {
    if (picker.value !== LINK) return void show(picker.value);
    picker.value = current;
    linkDialog(root, ({ id, title, url }) => {
      void attempt('The project could not be linked', async () => {
        await call('board.link', { project: { id, title, url } });
        ({ boards } = await call('board.list'));
        await show(id);
      });
    });
  });
  parts.push(picker);
  const on = board;
  if (on && on.fields.length > 1) {
    const by = select(
      on.fields.map((f) => ({ value: f.id, text: f.name })),
      on.columnsBy ?? '',
    );
    by.addEventListener('change', () => {
      on.columnsBy = by.value;
      adding = undefined;
      drawColumns();
      void attempt('The choice could not be kept', () => call('board.columnsBy', { board: on.id, field: by.value }));
    });
    const label = make('label', 'columnsBy');
    label.append(make('span', 'dim', 'Columns by'), by);
    parts.push(label);
  }
  // Moving the box in the page would take its focus, so it keeps its place and the rest is put around it.
  const rest: HTMLElement[] = [];
  if (current !== LOCAL) {
    rest.push(
      updated,
      button('Refresh', 'secondary', () => void load()),
    );
    const url = on?.url ?? boards.find((b) => b.id === current)?.url;
    if (url) rest.push(button('Open on GitHub', 'secondary', () => void attempt('GitHub could not be opened', () => call('hub.openUrl', { url }))));
    rest.push(button('Unlink', 'secondary', () => void unlink()));
  }
  if (!filter.isConnected) bar.append(filter);
  for (const el of [...bar.children]) if (el !== filter) el.remove();
  filter.before(...parts);
  filter.after(...rest);
}

async function unlink(): Promise<void> {
  const sure = await call('hub.confirm', { message: 'Unlink this GitHub project?', detail: 'Nothing changes on GitHub. You can link it again later.', action: 'Unlink' });
  if (!sure) return;
  await attempt('The project could not be unlinked', async () => {
    await call('board.unlink', { board: current });
    ({ boards } = await call('board.list'));
    await show(LOCAL);
  });
}

function drawUpdated(): void {
  const minutes = Math.floor((Date.now() - loadedAt) / 60_000);
  updated.textContent = board ? `Updated ${minutes ? `${minutes} min ago` : 'just now'}` : '';
}

/** Something to read in place of the board. */
function notice(text: string, file?: string): void {
  const el = make('div', 'empty');
  const problem = make('p', '', text);
  problem.setAttribute('role', 'alert');
  const buttons = make('div', 'actions');
  if (file) buttons.append(button('Open file', '', () => void attempt('The file could not be opened', () => call('hub.openFile', { path: file }))));
  buttons.append(button('Try again', 'secondary', () => void load()));
  el.append(problem, buttons);
  area.replaceChildren(el);
}

/** The columns with the cards that pass the filter. */
function visible(on: Board): Column[] {
  const terms = parseFilter(filter.value);
  return columnsOf(
    on,
    on.cards.filter((c) => matches(c, terms, on.me)),
  );
}

function drawColumns(): void {
  undrawn = dragging; // the dragged card must stay in the page
  if (dragging || !board) return;
  const on = board;
  const focused = area.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset : undefined;
  const { scrollLeft } = area;
  const scrolled = new Map([...area.querySelectorAll<HTMLElement>('.column')].map((c) => [c.dataset.option, c.querySelector('.cards')!.scrollTop]));
  const columns = visible(on);
  const totals = columnsOf(on);
  const parts = columns.map((c) => columnView(c, on, totals));
  if (on.can.edit && on.columnsBy === 'status') {
    parts.push(button('+ Add column', 'secondary addColumn', () => columnDialog(root, totals, undefined, () => void load())));
  }
  if (on.partial) parts.push(make('p', 'hint', 'This project is very large. Only the first 2000 cards are shown.'));
  area.replaceChildren(...parts);
  area.scrollLeft = scrollLeft;
  for (const c of area.querySelectorAll<HTMLElement>('.column')) c.querySelector('.cards')!.scrollTop = scrolled.get(c.dataset.option) ?? 0;
  if (focused?.card) focusCard(focused.card);
  else if (focused?.add !== undefined) area.querySelector<HTMLElement>('[data-add]')?.focus();
}

function columnView(column: Column, on: Board, totals: Column[]): HTMLElement {
  const { option, name, cards } = column;
  const el = make('section', 'column');
  el.dataset.option = option?.id ?? '';
  el.setAttribute('aria-label', name);
  const head = make('div', 'columnHead');
  head.append(option ? dot(COLORS[option.color] ?? COLORS.GRAY) : dot(COLORS.GRAY), make('h2', '', name), make('span', 'badge', String(cards.length)));
  if (option && on.can.edit && on.columnsBy === 'status') {
    // With all its cards, also those that the filter hides.
    const all = totals.find((c) => c.option?.id === option.id);
    const menu = button('⋯', 'icon', () => columnDialog(root, totals, all, () => void load()));
    menu.setAttribute('aria-label', `Edit column ${name}`);
    head.append(menu);
  }
  el.append(head);
  if (option?.description) el.append(make('p', 'hint', option.description));
  const list = make('div', 'cards');
  list.append(...cards.map((c) => cardView(c, on, () => void panel.open(board?.cards.find((x) => x.id === c.id) ?? c, on))));
  el.append(list);
  if (on.can.change) el.append(adding && adding.option === option?.id ? addForm() : button('+ Add item', 'icon addItem', () => startAdding(option?.id)));
  return el;
}

function startAdding(option: string | undefined): void {
  adding = { option, text: '' };
  drawColumns();
  area.querySelector<HTMLElement>('[data-add]')?.focus();
}

function addForm(): HTMLElement {
  const form = make('form', 'addForm');
  const title = make('input', '');
  title.dataset.add = '';
  title.placeholder = 'Title, then Enter';
  title.setAttribute('aria-label', 'Title of the new card');
  title.value = adding!.text;
  const stop = () => {
    adding = undefined;
    drawColumns();
    settle();
  };
  title.addEventListener('input', () => {
    if (adding) adding.text = title.value;
  });
  title.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') stop();
  });
  const cancel = button('×', 'icon', stop);
  cancel.setAttribute('aria-label', 'Close without adding');
  form.append(title, cancel);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    void add(form, title.value);
  });
  return form;
}

/** Arrow keys go from card to card; with Alt they take the card along. */
function onKey(e: KeyboardEvent): void {
  const id = (e.target as HTMLElement).dataset.card;
  if (!id || !board || !e.key.startsWith('Arrow') || e.metaKey || e.ctrlKey || e.shiftKey) return;
  const columns = visible(board);
  const from = columns.findIndex((c) => c.cards.some((x) => x.id === id));
  const { cards } = columns[from];
  const at = cards.findIndex((c) => c.id === id);
  const up = e.key === 'ArrowUp';
  const sideways = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
  e.preventDefault();
  if (!e.altKey) {
    let next = cards[at + (up ? -1 : 1)];
    // Empty columns have nothing to go to.
    for (let i = from + sideways; sideways && columns[i]; i += sideways) {
      next = columns[i].cards[Math.min(at, columns[i].cards.length - 1)];
      if (next) break;
    }
    if (next) focusCard(next.id);
    return;
  }
  const to = columns[from + sideways];
  const field = board.columnsBy;
  if (!to || !field) return;
  if (!sideways && !cards[at + (up ? -1 : 1)]) return;
  const above = sideways ? (to.cards[at - 1] ?? (at ? to.cards.at(-1) : undefined)) : cards[up ? at - 2 : at + 1];
  void move(cards[at], { field, option: to.option?.id, after: above?.id ?? null });
}

function focusCard(id: string): void {
  area.querySelector<HTMLElement>(`[data-card="${CSS.escape(id)}"]`)?.focus();
}

/** Tells screen readers where a card is now. */
function announce(id: string): void {
  const column = board && visible(board).find((c) => c.cards.some((x) => x.id === id));
  if (!column) return;
  const at = column.cards.findIndex((c) => c.id === id);
  live.textContent = `Moved to ${column.name}, ${at + 1} of ${column.cards.length}`;
}
