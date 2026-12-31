import type { ViewEvent } from '@antiphon/shared/desk/views';
import { button, make } from '../elements';
import { ownPage } from './address';
import { openMenu } from './menu';
import { iconButton } from './side';
import { Pointing, type PointingHost } from './pointing';
import { ViewBar, ViewPlace } from './view';

export interface PageHost extends PointingHost {
  /** Goes there with this view, or makes it. */
  open(view: string, url: string): void;
  /** In the user's browser. */
  browse(url: string): void;
  /** What the pages stored, such as a sign-in. */
  forget(): void;
  close(): void;
}

const ABOUT = 'It keeps its own sign-ins, apart from your browser.';

/** The page that the user works on, from a server or a file on this computer, next to the chat about it. */
export class PagePane {
  readonly element = make('aside', 'page');
  private readonly address = make('input', '');
  private readonly back = iconButton('back', 'Back', () => this.steer('back'));
  private readonly again = iconButton('again', 'Load it again', () => this.steer('reload'));
  private readonly body = make('div', 'fileView');
  private readonly none = make('div', 'fileNone');
  private readonly bar: ViewBar;
  private place: ViewPlace | undefined;
  private readonly pointing: Pointing;
  /** For the button that comes with the page. */
  private readonly tools = make('span', '');
  private readonly retry = button('Try again', 'link', () => {
    this.steer('reload');
    this.focus();
  });
  /** Where it is, or wants to be. */
  private url = '';
  private fails: string | undefined;
  /** The user typed one that doesn't open here. */
  private isRefused = false;

  /** `last` = the page that was open the last time. */
  constructor(
    private readonly host: PageHost,
    last?: string,
  ) {
    this.element.setAttribute('aria-label', 'Running page');
    this.pointing = new Pointing(host, make('div', ''), () => this.draw());
    this.bar = new ViewBar({ browse: (url) => host.browse(url), about: ABOUT, changed: () => this.pointing.draw() });
    const { address } = this;
    address.type = 'text';
    address.placeholder = 'localhost:3000 or /path/to/page.html';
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
      address.value = shortOf(this.url);
      address.select();
      this.draw();
    });
    const where = make('form', 'pageAddress');
    where.append(address);
    where.addEventListener('submit', (e) => {
      e.preventDefault();
      this.goTo(address.value);
    });
    const more = iconButton('more', 'More', () =>
      openMenu(more, 'This page', [
        { label: 'Open in the browser', run: () => host.browse(this.url) },
        { label: 'Forget its sign-ins', about: 'And all else that pages stored for this project', run: () => host.forget() },
      ]),
    );
    more.dataset.key = 'page more';
    const head = make('header', '');
    head.append(
      this.back,
      this.again,
      where,
      this.tools,
      more,
      iconButton('close', 'Close the page', () => host.close()),
    );
    this.body.append(this.none, this.bar.element);
    this.element.append(head, this.body);
    if (last) this.go(last);
    else this.draw();
  }

  focus(): void {
    if (this.place && this.fails === undefined) this.place.element.focus();
    else this.address.focus();
  }

  /** Whether it was about this one. */
  hearView(event: ViewEvent): boolean {
    if (event.view !== this.place?.name) return false;
    this.place.hear(event);
    if (event.says === 'is') {
      if (event.url) this.url = event.url;
      this.back.disabled = !event.back;
      this.element.classList.toggle('busy', event.busy);
      this.address.title = event.title;
    } else if (event.says === 'loads') {
      this.fails = undefined;
      this.bar.leave();
    } else if (event.says === 'fails') this.fails = event.why;
    else if (event.says === 'left') this.address.focus();
    this.bar.hear(event);
    this.pointing.hear(event);
    this.draw();
    return true;
  }

  /** It is seen again, or somewhere else. */
  seen(): void {
    this.place?.soon();
    this.pointing.draw();
  }

  close(): void {
    this.pointing.close();
    this.place?.close();
    this.element.remove();
  }

  private goTo(typed: string): void {
    const url = ownPage(typed);
    this.isRefused = !url;
    if (!url) return this.draw();
    this.go(url);
    this.focus();
  }

  private go(url: string): void {
    this.pointing.settle();
    this.isRefused = false;
    this.url = url;
    this.fails = undefined;
    this.bar.leave();
    if (!this.place) {
      this.place = new ViewPlace('Your running page', this.host.view);
      this.pointing.on(this.place, this.bar);
      this.tools.append(this.pointing.button);
    }
    this.host.open(this.place.name, url);
    this.draw();
  }

  private steer(to: 'back' | 'reload'): void {
    if (!this.place) return;
    this.pointing.settle();
    // After it failed, there may be nothing to load again.
    if (this.fails !== undefined && to === 'reload') this.go(this.url);
    else this.host.view({ type: 'steerView', view: this.place.name, to });
  }

  private draw(): void {
    const { place, fails } = this;
    this.back.disabled ||= !place;
    this.again.disabled = !place;
    if (document.activeElement !== this.address) this.address.value = shortOf(this.url);
    if (this.isRefused) return this.say('Only pages of this computer open here, such as localhost:3000 or an HTML file (file:///…). For others, there is your browser.');
    if (place && (fails === undefined || this.pointing.isWriting)) {
      if (!place.element.isConnected) this.none.replaceWith(place.element);
      return place.soon();
    }
    if (fails === undefined) return this.say('Start the server of your project, for example in a terminal, and type its address above. An HTML file opens too: file:///…');
    this.say(`${hostOf(this.url)} can’t be shown: ${fails}`, this.retry);
  }

  /** In place of the page. */
  private say(text: string, ...more: HTMLElement[]): void {
    this.none.replaceChildren(make('p', 'dim', text), ...more);
    if (this.place?.element.isConnected && !this.none.isConnected) this.place.element.replaceWith(this.none);
    this.place?.soon();
  }
}

/** As browsers show it. */
const shortOf = (url: string) => url.replace(/^http:\/\//, '').replace(/^([^/?#]+)\/$/, '$1');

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
