import type { ViewCommand, ViewEvent } from '@antiphon/shared/desk/views';
import { button, make } from '../elements';
import { iconButton } from './side';
import { fitted, type PageSize } from './sizes';
import { ViewBar, ViewPlace } from './view';

export interface TabHost {
  view(command: ViewCommand): void;
  /** Goes there with this view, or makes it. */
  open(view: string, url: string): void;
  browse(url: string): void;
  choose(tab: PageTab): void;
  close(tab: PageTab): void;
  /** Its page is there now, for the first time. */
  begins(tab: PageTab): void;
  /** Something of it that is seen around it. */
  changed(tab: PageTab): void;
  /** See `PageHost.there`. */
  there?: string;
}

const ABOUT = 'It keeps its own sign-ins, apart from your browser.';
const empty = (there?: string) =>
  `Start the server of your project${there ? ` on ${there}` : ''}, for example in a terminal, and type its address above.${there ? '' : ' An HTML file opens too: file:///…'}`;

/** One of the pages in the pane. It loads once the user sees it. */
export class PageTab {
  /** The page, or what stands in its place, and the line below it. */
  readonly body = make('div', 'fileView');
  /** In the row of tabs. */
  readonly tab = make('div', 'pageTab');
  readonly bar: ViewBar;
  place: ViewPlace | undefined;
  /** Where it is, or wants to be. */
  url = '';
  title = '';
  canGoBack = false;
  isBusy = false;
  fails: string | undefined;
  size: PageSize | undefined;
  /** How high the line below the page is. */
  private below = 0;
  private readonly name = button('', 'row', () => this.host.choose(this));
  private readonly none = make('div', 'fileNone');
  private readonly shut = iconButton('close', 'Close this page', () => this.host.close(this));
  private readonly retry = button('Try again', 'link', () => {
    this.go(this.url);
    this.place?.element.focus();
  });
  private readonly sizes = new ResizeObserver(() => this.fit());

  constructor(
    private readonly host: TabHost,
    url = '',
  ) {
    this.url = url;
    this.bar = new ViewBar({ browse: (to) => host.browse(to), about: ABOUT, changed: () => host.changed(this) });
    this.body.append(this.none, this.bar.element);
    this.shut.classList.add('close');
    this.tab.append(this.name, this.shut);
    this.sizes.observe(this.body);
    this.sayName();
  }

  /** The user sees it. */
  begin(): void {
    if (this.url && !this.place) this.go(this.url);
  }

  go(url: string): void {
    this.url = url;
    this.title = '';
    this.fails = undefined;
    this.bar.leave();
    const isNew = !this.place;
    this.place ??= new ViewPlace('Your running page', (command) => this.host.view(command));
    this.host.open(this.place.name, url);
    if (isNew) {
      this.sendSize();
      this.host.begins(this);
    }
    this.sayName();
    this.host.changed(this);
  }

  steer(to: 'back' | 'reload'): void {
    if (!this.place) return;
    // After it failed, there may be nothing to load again.
    if (this.fails !== undefined && to === 'reload') this.go(this.url);
    else this.host.view({ type: 'steerView', view: this.place.name, to });
  }

  resize(size: PageSize | undefined): void {
    this.size = size;
    this.sendSize();
    this.fit();
    this.host.changed(this);
  }

  hear(event: ViewEvent): void {
    this.place?.hear(event);
    if (event.says === 'is') {
      if (event.url) this.url = event.url;
      this.title = event.title;
      this.canGoBack = event.back;
      this.isBusy = event.busy;
      this.sayName();
    } else if (event.says === 'loads') {
      this.fails = undefined;
      this.bar.leave();
    } else if (event.says === 'fails') this.fails = event.why;
    this.bar.hear(event);
  }

  /** `stays`: the page keeps its place, though it failed. `refused` is said instead of it. */
  draw(isSeen: boolean, stays: boolean, refused?: string): void {
    this.body.hidden = !isSeen;
    this.name.setAttribute('aria-pressed', String(isSeen));
    const { place, fails } = this;
    if (refused) return this.say(refused);
    if (place && (fails === undefined || stays)) {
      if (!place.element.isConnected || this.none.isConnected) this.none.replaceWith(place.element);
      this.fit();
      return place.soon();
    }
    if (fails === undefined) return this.say(empty(this.host.there));
    this.say(`${hostOf(this.url)} can’t be shown: ${fails}`, this.retry);
  }

  close(): void {
    this.sizes.disconnect();
    this.place?.close();
    this.body.remove();
    this.tab.remove();
  }

  /** In place of the page. */
  private say(text: string, ...more: HTMLElement[]): void {
    this.none.replaceChildren(make('p', 'dim', text), ...more);
    if (this.place?.element.parentElement === this.body && !this.none.parentElement) this.place.element.replaceWith(this.none);
    this.place?.soon();
  }

  private sayName(): void {
    const name = this.title || (this.url ? hostOf(this.url) : 'New page');
    this.name.textContent = name;
    this.name.title = this.url;
    this.shut.setAttribute('aria-label', `Close the page ${name}`);
  }

  private sendSize(): void {
    if (!this.place) return;
    const { size } = this;
    this.host.view({ type: 'sizeView', view: this.place.name, ...(size && { size: { width: size.width, height: size.height } }) });
  }

  /** The place gets the shape of the screen, and all that stands in it follows: a picture of the page, and the box for a comment. */
  private fit(): void {
    const { style } = this.place?.element ?? {};
    if (!style) return;
    const { clientWidth: width, clientHeight: height } = this.body;
    // The line below it can be the one for comments, which takes the place of ours.
    this.below = this.body.querySelector<HTMLElement>('.viewBar')?.offsetHeight || this.below;
    const to = this.size && fitted(this.size, { width, height: height - this.below });
    this.body.classList.toggle('sized', !!this.size);
    style.width = to ? `${to.width}px` : '';
    style.height = to ? `${to.height}px` : '';
  }
}

/** What the user knows it by: its server, or the name of its file. */
function hostOf(url: string): string {
  if (!URL.canParse(url)) return url;
  const { host, pathname } = new URL(url);
  if (host) return host;
  const name = pathname.slice(pathname.lastIndexOf('/') + 1);
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}
