import type { Place, ViewCommand, ViewEvent } from '@antiphon/shared/desk/views';
import { make } from '../elements';

/** What can be in front of a view. */
const OVER = 'dialog[open], .menu, .toast, .side.over';

const ROOM_FOR_NOTES = 412;

let last = 0;

/**
 * The place in the window for a page that lies over it (`main/views.ts`). It follows this place, and since nothing of the
 * window can be in front of it, a picture of it stands here while a menu or a question is.
 */
export class ViewPlace {
  readonly element = make('div', 'viewPlace');
  /** An address has it, so it is new each time. */
  readonly name = `v${++last}`;
  private placed = '';
  private isStill = false;
  private isDue = false;
  private readonly sizes = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => this.soon());
  private readonly changes = new MutationObserver(() => this.soon());

  constructor(
    label: string,
    private readonly send: (command: ViewCommand) => void,
  ) {
    this.element.tabIndex = 0;
    this.element.setAttribute('role', 'region');
    this.element.setAttribute('aria-label', label);
    // The keys go on in the page.
    this.element.addEventListener('focus', () => send({ type: 'focusView', view: this.name }));
    this.sizes?.observe(this.element);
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
    this.sizes?.disconnect();
    this.changes.disconnect();
    window.removeEventListener('resize', this.soon);
    this.send({ type: 'closeView', view: this.name });
    this.element.remove();
    document.body.style.removeProperty('--viewed');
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

  private follow(): void {
    const { left, top, right, bottom, width, height } = this.element.getBoundingClientRect();
    const isSeen = this.element.isConnected && width >= 1 && height >= 1;
    // Notes of the app stay for long, so they go to the left of it, where there is room for them.
    if (isSeen) document.body.style.setProperty('--viewed', left > ROOM_FOR_NOTES ? `${innerWidth - left}px` : '0px');
    else if (this.placed) document.body.style.removeProperty('--viewed');
    if (!isSeen) {
      this.isStill = false;
      return this.put(undefined);
    }
    const isCovered = [...document.querySelectorAll(OVER)].some((el) => {
      const r = el.getBoundingClientRect();
      // A dialog makes the rest of the window dark too.
      return el.matches('dialog') || (r.width && r.left < right && r.right > left && r.top < bottom && r.bottom > top);
    });
    if (!isCovered) {
      this.isStill = false;
      this.put({ x: left, y: top, width, height });
    } else if (!this.isStill) {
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
