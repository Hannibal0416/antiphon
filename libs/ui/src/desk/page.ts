import { isOwn, type KeptPages } from '@antiphon/shared/desk/pages';
import type { ViewEvent } from '@antiphon/shared/desk/views';
import { button, make } from '../elements';
import { ownPage } from './address';
import { FindLine } from './find';
import { openMenu } from './menu';
import { PageTab } from './pageTab';
import { Pointing, type PointingHost } from './pointing';
import { iconButton } from './side';
import { measures, SIZES } from './sizes';

export interface PageHost extends PointingHost {
  /** The other laptop with the project, if it isn't on this one. What `localhost` means is there, and so is every page. */
  there?: string;
  /** Goes there with this view, or makes it. */
  open(view: string, url: string): void;
  /** In the user's browser. */
  browse(url: string): void;
  /** What the pages stored, such as a sign-in. */
  forget(): void;
  /** Which pages are open, for the next time. */
  keep(pages: KeptPages): void;
  /** One more window of its own, with the page at this address. */
  openWindow(url: string): void;
  /** What the page in front is called, for the title of a window. */
  titled?(name: string): void;
  /** Without it, it is in a window that the user closes. */
  close?(): void;
}

/** Each is a program of its own. */
const MOST_PAGES = 10;
/** Where the user stays for a while is where it opens the next time. */
const STAYS_MS = 1000;
const refused = (there?: string) =>
  there
    ? `Only pages from a server on ${there} open here, such as localhost:3000. For others, there is your browser.`
    : 'Only pages of this computer open here, such as localhost:3000 or an HTML file (file:///…). For others, there is your browser.';

/** The pages that the user works on, from a server or a file on this computer, next to the chat about them. */
export class PagePane {
  readonly element = make('aside', 'page');
  private readonly address = make('input', '');
  private readonly back = iconButton('back', 'Back', () => this.steer('back'));
  private readonly again = iconButton('again', 'Load it again', () => this.steer('reload'));
  private readonly add = iconButton('plus', 'New page', () => this.addTab());
  private readonly outside = iconButton('outside', 'Open in a new window', () => this.host.openWindow(this.now.url));
  /** Says that it isn't as wide as the pane, and undoes it. */
  private readonly sized = button('', 'pageSize link', () => this.now.resize(undefined));
  private readonly row = make('div', 'pageTabs');
  private readonly find: FindLine;
  /** All pages share the comments, and only the one in front can be pointed at. */
  private readonly pointing: Pointing;
  private tabs: PageTab[] = [];
  private now: PageTab;
  /** The user typed one that doesn't open here. */
  private isRefused = false;
  private stays: ReturnType<typeof setTimeout> | undefined;

  /** `last` = the pages that were open the last time. */
  constructor(
    private readonly host: PageHost,
    last?: KeptPages,
  ) {
    this.element.setAttribute('aria-label', 'Running page');
    this.pointing = new Pointing(host, make('div', 'rest'), () => this.draw());
    this.find = new FindLine(
      (text, next) => this.now.place && host.view({ type: 'findInView', view: this.now.place.name, text, ...(next && { next }) }),
      () => this.focus(),
    );
    const { address } = this;
    address.type = 'text';
    address.placeholder = host.there ? `localhost:3000 on ${host.there}` : 'localhost:3000 or /path/to/page.html';
    address.spellcheck = false;
    address.setAttribute('aria-label', 'Address of your running page');
    address.addEventListener('focus', () => address.select());
    // Without a new one, it says again where the page is.
    address.addEventListener('blur', () => {
      this.isRefused = false;
      this.draw();
    });
    address.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || e.isComposing) return;
      e.preventDefault();
      this.isRefused = false;
      address.value = shortOf(this.now.url);
      address.select();
      this.draw();
    });
    const where = make('form', 'pageAddress');
    where.append(address);
    where.addEventListener('submit', (e) => {
      e.preventDefault();
      this.goTo(address.value);
    });
    const more = iconButton('more', 'More', () => this.more(more));
    more.dataset.key = 'page more';
    const head = make('header', '');
    head.append(this.back, this.again, where, this.sized, this.pointing.button, this.add, this.outside, more, ...(host.close ? [iconButton('close', 'Close the page', () => host.close!())] : []));
    this.row.setAttribute('role', 'group');
    this.row.setAttribute('aria-label', 'Open pages');
    this.element.append(head, this.row, this.find.element, this.pointing.rest);
    this.element.addEventListener('keydown', (e) => {
      if (e.key.toLowerCase() !== 'f' || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || !this.now.place) return;
      e.preventDefault();
      this.find.open();
    });
    const urls = last?.urls.slice(0, MOST_PAGES) ?? [];
    for (const url of urls.length ? urls : ['']) this.make(url);
    this.now = this.tabs[last?.front ?? 0] ?? this.tabs[0];
    this.show(this.now);
  }

  focus(): void {
    if (this.now.place && this.now.fails === undefined) this.now.place.element.focus();
    else this.address.focus();
  }

  /** From a link next to it: where it is open already, or in a page of its own. */
  visit(link: string): void {
    const url = this.own(link);
    if (!url) return;
    const open = this.tabs.find((t) => t.url === url);
    if (open) {
      this.show(open);
      // Its server may run by now.
      if (open.fails !== undefined) open.go(url);
    } else if (this.now.url) this.addTab(url, this.now);
    else this.now.go(url);
    this.focus();
    this.keep();
  }

  /** Whether it was about one of these. */
  hearView(event: ViewEvent): boolean {
    const tab = this.tabs.find((t) => t.place?.name === event.view);
    if (!tab) return false;
    tab.hear(event);
    if (event.says === 'opens') this.addTab(event.url, tab);
    if (event.says === 'is' && !event.busy) this.keepSoon();
    if (tab !== this.now) return true;
    if (event.says === 'left') this.address.focus();
    else if (event.says === 'finds') this.find.open();
    else if (event.says === 'found') this.find.found(event.at, event.of);
    this.pointing.hear(event);
    this.draw();
    return true;
  }

  /** It is seen again, or somewhere else. */
  seen(): void {
    this.now.place?.soon();
    this.pointing.draw();
  }

  close(): void {
    clearTimeout(this.stays);
    this.pointing.close();
    for (const tab of this.tabs) tab.close();
    this.element.remove();
  }

  private make(url: string, after?: PageTab): PageTab {
    const { host } = this;
    const tab = new PageTab(
      {
        view: (command) => host.view(command),
        open: (view, to) => host.open(view, to),
        browse: (to) => host.browse(to),
        choose: (it) => {
          this.show(it);
          this.focus();
        },
        close: (it) => this.closeTab(it),
        begins: (it) => it === this.now && this.pointing.on(it.place!, it.bar),
        there: host.there,
        changed: (it) => {
          if (it !== this.now) return;
          this.pointing.draw();
          this.draw();
        },
      },
      url,
    );
    const at = after ? this.tabs.indexOf(after) + 1 : this.tabs.length;
    this.tabs.splice(at, 0, tab);
    this.row.insertBefore(tab.tab, this.row.children[at] ?? null);
    this.element.insertBefore(tab.body, this.pointing.rest);
    return tab;
  }

  /** `from` = the page that opened it. */
  private addTab(url = '', from?: PageTab): void {
    if (this.tabs.length >= MOST_PAGES) {
      // There is no place left but its own.
      if (url && from) from.go(url);
      return;
    }
    // Several can come at once, after one click.
    const isSeen = !from || from === this.now;
    const tab = this.make(url, from);
    if (isSeen) this.show(tab);
    else this.draw();
    if (!from) this.address.focus();
  }

  private closeTab(tab: PageTab): void {
    if (this.tabs.length < 2) return;
    const at = this.tabs.indexOf(tab);
    const next = tab === this.now ? (this.tabs[at + 1] ?? this.tabs[at - 1]) : undefined;
    // First the other one, because comments can be on this.
    if (next) this.show(next);
    this.tabs.splice(at, 1);
    tab.close();
    this.draw();
    this.focus();
    this.keep();
  }

  private show(tab: PageTab): void {
    this.find.close(true);
    if (tab !== this.now) this.pointing.leave();
    this.now = tab;
    this.isRefused = false;
    if (tab.place) this.pointing.on(tab.place, tab.bar);
    else tab.begin();
    if (!tab.place) this.pointing.off();
    this.address.value = shortOf(tab.url);
    this.draw();
    tab.tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    this.keepSoon();
  }

  /** The address of a page that opens here. */
  private own(typed: string): string | undefined {
    const url = ownPage(typed);
    return url && this.host.there && !isOwn(new URL(url)) ? undefined : url;
  }

  private goTo(typed: string): void {
    const url = this.own(typed);
    this.isRefused = !url;
    if (!url) return this.draw();
    this.pointing.settle();
    this.now.go(url);
    this.focus();
    this.keep();
  }

  private steer(to: 'back' | 'reload'): void {
    this.pointing.settle();
    this.now.steer(to);
  }

  private more(by: HTMLElement): void {
    const { now, host } = this;
    const { place } = now;
    openMenu(by, 'This page', [
      ...(place
        ? [
            { label: 'Fits the panel', chosen: !now.size, run: () => now.resize(undefined) },
            ...SIZES.map((size) => ({ label: size.name, about: measures(size), chosen: now.size === size, run: () => now.resize(size) })),
            null,
            { label: 'Find in the page', run: () => this.find.open() },
            { label: 'Developer tools', run: () => host.view({ type: 'toolsOfView', view: place.name }) },
          ]
        : []),
      // There, its address would mean this Mac.
      ...(host.there ? [] : [{ label: 'Open in the browser', run: () => host.browse(now.url) }]),
      { label: 'Forget its sign-ins', about: 'And all else that pages stored for this project', run: () => host.forget() },
    ]);
  }

  private keepSoon(): void {
    clearTimeout(this.stays);
    this.stays = setTimeout(() => this.keep(), STAYS_MS);
  }

  private keep(): void {
    clearTimeout(this.stays);
    const all = this.tabs.filter((t) => t.url);
    this.host.keep({ urls: all.map((t) => t.url), front: Math.max(0, all.indexOf(this.now)) });
  }

  private draw(): void {
    const { now, tabs } = this;
    // It isn't all there yet.
    if (!now) return;
    this.back.disabled = !now.place || !now.canGoBack;
    this.again.disabled = !now.place;
    this.outside.disabled = !now.url;
    this.host.titled?.(now.title || shortOf(now.url) || 'Page');
    this.pointing.button.hidden = !now.place;
    this.add.disabled = tabs.length >= MOST_PAGES;
    this.element.classList.toggle('busy', now.isBusy);
    this.address.title = now.title;
    this.sized.hidden = !now.size;
    if (now.size) {
      this.sized.textContent = String(now.size.width);
      this.sized.title = `${now.size.name}, ${measures(now.size)}. Press it to fit the panel again.`;
      this.sized.setAttribute('aria-label', this.sized.title);
    }
    this.row.hidden = tabs.length < 2;
    if (document.activeElement !== this.address) this.address.value = shortOf(now.url);
    for (const tab of tabs) tab.draw(tab === now, tab === now && this.pointing.isWriting, tab === now && this.isRefused ? refused(this.host.there) : undefined);
  }
}

/** As browsers show it. */
const shortOf = (url: string) => url.replace(/^http:\/\//, '').replace(/^([^/?#]+)\/$/, '$1');
