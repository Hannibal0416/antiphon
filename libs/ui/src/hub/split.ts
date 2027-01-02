import { button, make } from '../elements';
import { fold, redraw } from './fold';

export interface Entry {
  /** Identifies it on its page, such as its file. */
  key: string;
  name: string;
  about?: string;
  /** Shown in front of what it is about. */
  badge?: HTMLElement;
  /** It is switched off. */
  off?: boolean;
}
export interface Group {
  key: string;
  /** Without one, the entries are shown without a heading. */
  title?: string;
  /** In front of the number, such as "plugin". */
  from?: string;
  entries: Entry[];
  /** Whether it is open at first; it is if this is missing. */
  open?: boolean;
  /** Said if there is nothing in it. */
  none?: string;
}

/** Shows the form for a new one in place of an entry. */
export const NEW = 'new';

/** What most pages look like: a list on the left, and on the right what was chosen there. */
export class Split {
  private readonly side = make('div', 'side');
  private readonly list = make('nav', 'list');
  private readonly detail = make('div', 'detail');
  private readonly search = make('input', '');
  private groups: Group[] | undefined;
  private current = '';

  constructor(
    private readonly o: {
      /** What is listed, such as "skills". */
      what: string;
      show(key: string): HTMLElement[];
      /** Between the search box and the list. */
      tools?: HTMLElement;
      /** Shown if nothing is listed; the form for a new one if this is missing. */
      none?(): HTMLElement[];
    },
  ) {}

  /** The entry that is shown, or NEW. */
  get key(): string {
    return this.current;
  }

  mount(root: HTMLElement): void {
    root.classList.add('split');
    this.search.type = 'search';
    this.search.placeholder = `Search ${this.o.what}`;
    this.search.setAttribute('aria-label', this.search.placeholder);
    this.search.addEventListener('input', () => this.drawList());
    this.list.setAttribute('aria-label', this.o.what);
    this.side.append(this.search, ...(this.o.tools ? [this.o.tools] : []), this.list);
    this.detail.append(make('p', 'dim', 'Loading…'));
    root.append(this.side, this.detail);
  }

  /** Shows this one; also before the list is there. */
  open(key: string): void {
    const other = key !== this.current;
    this.current = key;
    if (!this.groups) return;
    this.draw();
    if (other) this.detail.scrollTop = 0;
  }

  /** Draws everything again, but leaves the focus, the cursor and what was scrolled where they are. `usual` opens if the one that was shown is gone; it is the first one if this is missing. */
  draw(groups = this.groups, usual?: string): void {
    if (!groups) return;
    this.groups = groups;
    const keys = groups.flatMap((g) => g.entries.map((e) => e.key));
    if (this.current !== NEW && !keys.includes(this.current)) this.current = usual ?? keys[0] ?? (this.o.none ? '' : NEW);
    this.search.hidden = keys.length < 8 && !this.search.value;
    this.drawList();
    keepFocus(this.detail, () => this.detail.replaceChildren(...(this.current ? this.o.show(this.current) : this.o.none!())));
  }

  private drawList(): void {
    const wanted = this.search.value.trim().toLowerCase();
    const parts = (this.groups ?? []).flatMap((g) => {
      const shown = g.entries.filter((e) => !wanted || `${e.name} ${e.about ?? ''}`.toLowerCase().includes(wanted));
      if (wanted && !shown.length) return [];
      const rows = shown.length ? shown.map((e) => this.row(e)) : g.none ? [make('p', 'dim none', g.none)] : [];
      if (!g.title) return rows;
      return [fold({ key: `${this.o.what} ${g.key}`, title: g.title, count: `${g.from ? `${g.from} · ` : ''}${g.entries.length}`, open: g.open ?? true, always: !!wanted }, ...rows)];
    });
    const { scrollTop } = this.list;
    redraw(this.list, parts.length ? parts : wanted ? [make('p', 'dim none', 'Nothing found.')] : []);
    this.list.scrollTop = scrollTop;
  }

  private row(e: Entry): HTMLElement {
    const b = button('', `entry${e.off ? ' off' : ''}`, () => this.open(e.key));
    b.dataset.key = `open.${e.key}`;
    if (e.key === this.current) b.setAttribute('aria-current', 'true');
    b.append(make('strong', '', e.name));
    const about = make('span', 'dim', e.about ?? '');
    if (e.badge) about.prepend(e.badge, ' ');
    if (about.textContent) b.append(about);
    return b;
  }
}

/** Puts the focus and the cursor back after everything in `el` was drawn again. */
export function keepFocus(el: HTMLElement, draw: () => void): void {
  const active = el.contains(document.activeElement) ? (document.activeElement as HTMLInputElement) : undefined;
  const focused = active?.dataset.key;
  const cursor = active?.matches('input[type=text], textarea') ? active.selectionStart : null;
  const { scrollTop } = el;
  draw();
  el.scrollTop = scrollTop;
  // The same element may be there again.
  const again = active?.isConnected ? active : focused ? el.querySelector<HTMLInputElement>(`[data-key="${CSS.escape(focused)}"]`) : undefined;
  if (!again || again === document.activeElement) return;
  again.focus();
  if (cursor !== null) again.setSelectionRange(cursor, cursor);
}

/** The top of what is shown: its name, the main buttons, and the others under "More". */
export function head(title: string | HTMLElement, about: string, main: HTMLElement[], rare: HTMLElement[] = []): HTMLElement {
  const el = make('header', 'head');
  const text = make('div', 'headText');
  const name = typeof title === 'string' ? make('h2', '', title) : title;
  text.append(name, ...(about ? [make('p', 'dim', about)] : []));
  const bar = make('div', 'buttons');
  bar.append(...main, ...(rare.length ? [more(rare)] : []));
  el.append(text, ...(bar.children.length ? [bar] : []));
  return el;
}

/** Buttons that are not needed often, in a small menu. */
export function more(buttons: HTMLElement[]): HTMLElement {
  const el = make('details', 'more');
  const top = make('summary', '', 'More');
  const list = make('div', 'moreList');
  list.append(...buttons);
  el.append(top, list);
  list.addEventListener('click', () => (el.open = false));
  el.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !el.open) return;
    el.open = false;
    top.focus();
  });
  el.addEventListener('focusout', (e) => {
    if (e.relatedTarget && !el.contains(e.relatedTarget as Node)) el.open = false;
  });
  return el;
}
document.addEventListener('click', (e) => {
  for (const el of document.querySelectorAll<HTMLDetailsElement>('details.more[open]')) if (!el.contains(e.target as Node)) el.open = false;
});

/** For drawing again: the focus finds it by this name. */
export function keyed<T extends HTMLElement>(el: T, name: string): T {
  el.dataset.key = name;
  return el;
}
