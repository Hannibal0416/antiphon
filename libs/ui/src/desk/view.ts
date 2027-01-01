import type { Place, ViewCommand, ViewEvent } from '@antiphon/shared/desk/views';
import { button, make } from '../elements';
import { iconButton } from './side';

/** What can be in front of a view. */
const OVER = 'dialog[open], .menu, .toast, .side.over';
/** A note of the app stays until the user closes it. With this much to the left of the view, there is room for it there. */
const ROOM_FOR_NOTES = 412;
/** Else the view ends above the notes, unless less than this is left of it. */
const LEAST_HEIGHT = 160;

/** The view that notes make room for. */
let viewed = '';

/** Nobody can guess it, also not another page. `kind` = a letter to begin with. */
export const newName = (kind: string) => `${kind}${[...crypto.getRandomValues(new Uint8Array(8))].map((n) => n.toString(16).padStart(2, '0')).join('')}`;

/**
 * The place in the window for a page that lies over it (`main/views.ts`). It follows this place, and since nothing of the
 * window can be in front of it, a picture of it stands here while a menu or a question is.
 */
export class ViewPlace {
  readonly element = make('div', 'viewPlace');
  /** Part of its address. */
  readonly name = newName('v');
  private placed = '';
  private isStill = false;
  /** A picture that stands here until it is taken away. */
  private isFrozen = false;
  private isDue = false;
  private readonly sizes = new ResizeObserver(() => this.soon());
  private readonly changes = new MutationObserver(() => this.soon());

  constructor(
    label: string,
    private readonly send: (command: ViewCommand) => void,
  ) {
    this.element.tabIndex = 0;
    this.element.setAttribute('role', 'region');
    this.element.setAttribute('aria-label', label);
    // The keys go on in the page. When the window gets them back, this must not send them there again.
    this.element.addEventListener('focus', () => {
      if (this.isFrozen) return;
      this.element.blur();
      send({ type: 'focusView', view: this.name });
    });
    this.sizes.observe(this.element);
    // Menus and questions come and go anywhere in the window.
    this.changes.observe(document.body, { subtree: true, childList: true, attributeFilter: ['open', 'hidden', 'class'] });
    window.addEventListener('resize', this.soon);
  }

  hear(event: ViewEvent): void {
    if (event.says !== 'still' || !this.isStill) return;
    // This is our own picture, from the main process.
    this.element.style.backgroundImage = event.picture && `url(${event.picture})`;
    this.put(undefined);
  }

  close(): void {
    this.sizes.disconnect();
    this.changes.disconnect();
    window.removeEventListener('resize', this.soon);
    this.send({ type: 'closeView', view: this.name });
    this.element.remove();
    this.makeRoom(false);
  }

  /** The page goes out of sight, and this picture of it stands here. */
  freeze(picture: string | undefined): void {
    this.isFrozen = !!picture;
    this.isStill = false;
    this.element.style.backgroundImage = picture ? `url(${picture})` : '';
    if (picture) this.put(undefined);
    else this.soon();
  }

  /** Once for all that changes at the same time, after it was drawn. */
  readonly soon = (): void => {
    if (this.isDue) return;
    this.isDue = true;
    requestAnimationFrame(() => {
      this.isDue = false;
      this.follow();
    });
  };

  /** Notes of the app go to the left of it. */
  private makeRoom(is: boolean, left = 0): void {
    if (is) {
      viewed = this.name;
      document.body.style.setProperty('--viewed', left > ROOM_FOR_NOTES ? `${innerWidth - left}px` : '0px');
    } else if (viewed === this.name) {
      viewed = '';
      document.body.style.removeProperty('--viewed');
    }
  }

  private follow(): void {
    const { left, top, right, bottom, width, height } = this.element.getBoundingClientRect();
    const isSeen = this.element.isConnected && width >= 1 && height >= 1;
    this.makeRoom(isSeen, left);
    if (!isSeen || this.isFrozen) {
      this.isStill = false;
      return this.put(undefined);
    }
    let end = bottom;
    let isCovered = false;
    for (const el of document.querySelectorAll(OVER)) {
      const r = el.getBoundingClientRect();
      // A dialog makes the rest of the window dark too.
      if (!el.matches('dialog') && !(r.width && r.left < right && r.right > left && r.top < bottom && r.bottom > top)) continue;
      // A note stays for long, and the user goes on with the page meanwhile.
      if (el.matches('.toast') && r.top - 8 - top >= LEAST_HEIGHT) end = Math.min(end, r.top - 8);
      else isCovered = true;
    }
    if (!isCovered) {
      this.isStill = false;
      this.put({ x: left, y: top, width, height: end - top });
    } else if (!this.isStill) {
      // Without a size there would be nothing in the picture.
      if (!this.placed) this.put({ x: left, y: top, width, height });
      this.isStill = true;
      this.send({ type: 'stillView', view: this.name });
    }
  }

  private put(place: Place | undefined): void {
    const now = JSON.stringify(place) ?? '';
    if (now === this.placed) return;
    this.placed = now;
    this.send({ type: 'placeView', view: this.name, ...(place && { place }) });
  }
}

export interface BarHost {
  browse(url: string): void;
  /** This page itself, if it is locked in. */
  browseFile?(): void;
  /** Said of another one, when there is nothing else to say. */
  about?: string;
  /** It asks something, or doesn't any more. */
  changed?(): void;
}

/** A page can change what stands here when it likes, also right under a click. */
const WAITS_MS = 800;
const MOST_SHOWN = 2000;

/**
 * Below a page: what one that is locked in lacks, and the ways out of it. It is always there and always as high, so that
 * a page can't put a button of ours to where the user is about to click.
 */
export class ViewBar {
  readonly element = make('div', 'viewBar');
  private misses: string[] = [];
  private fails: string | undefined;
  private leads: string | undefined;
  private needs: { what: string; url?: string } | undefined;

  constructor(private readonly host: BarHost) {
    this.element.setAttribute('role', 'status');
    this.draw();
  }

  /** The user has to read this now, whatever else stands here. */
  get isAsking(): boolean {
    return this.leads !== undefined || !!this.needs || this.isFailing;
  }

  /** It says that the page can't be shown. */
  get isFailing(): boolean {
    return this.host.about === undefined && this.fails !== undefined;
  }

  hear(event: ViewEvent): void {
    if (event.says === 'loads') {
      this.misses = [];
      this.fails = undefined;
    } else if (event.says === 'misses') this.misses = event.hosts;
    else if (event.says === 'fails') this.fails = event.why;
    else if (event.says === 'leads') this.leads = event.url;
    else if (event.says === 'needs') this.needs = event;
    // The buttons are new each time, and nobody could press one that a page has drawn again and again.
    else return;
    this.draw();
  }

  private draw(): void {
    this.host.changed?.();
    const { leads } = this;
    const own = button('Open in the browser', 'link', () => this.host.browseFile!());
    own.title = 'In the browser, nothing holds this page back: it can load from the web, and send something there.';
    if (leads !== undefined) {
      // The page made this address, and could have written into it what it knows of the project.
      const open = button('Open it in the browser', 'link', () => {
        this.leave();
        this.host.browse(leads);
      });
      return this.say(
        `Leads to “${whereTo(leads)}”: ${leads}`,
        open,
        iconButton('close', 'Stay here', () => this.leave()),
      );
    }
    if (this.needs) {
      const { what, url } = this.needs;
      return this.say(
        `${what} ${url ? 'Only your browser can do that.' : 'That can’t be done here.'}`,
        ...(url ? [button('Open it in the browser', 'link', () => this.host.browse(url))] : []),
        iconButton('close', 'Stay here', () => this.leave()),
      );
    }
    if (this.host.about !== undefined) return this.say(this.host.about);
    if (this.fails !== undefined) return this.say(`This page could not be shown: ${this.fails}`, own);
    if (this.misses.length) return this.say(`Not loaded from the web: ${this.misses.map((host) => `“${host}”`).join(', ')}`, own);
    this.say('This page is locked in, and reaches nothing on the web.', own);
  }

  leave(): void {
    if (this.leads === undefined && !this.needs) return;
    this.leads = this.needs = undefined;
    this.draw();
  }

  private say(all: string, ...buttons: HTMLButtonElement[]): void {
    const text = all.slice(0, MOST_SHOWN);
    // The first time, nobody can be about to click here.
    if (this.element.childElementCount) {
      for (const b of buttons) b.disabled = true;
      setTimeout(() => buttons.forEach((b) => (b.disabled = false)), WAITS_MS);
    }
    const said = make('span', '', text);
    said.title = text;
    this.element.replaceChildren(said, ...buttons);
  }
}

/** The part of an address that counts, because a page can put anything else before and after it. */
function whereTo(url: string): string {
  try {
    const { host, pathname, protocol } = new URL(url);
    return protocol === 'mailto:' ? pathname : host;
  } catch {
    return 'an address that is none';
  }
}
