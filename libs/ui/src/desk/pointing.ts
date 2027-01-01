import type { ViewCommand, ViewEvent } from '@antiphon/shared/desk/views';
import type { ScreenComments } from '@antiphon/shared/screen/comments';
import type { Picked } from '@antiphon/shared/screen/picked';
import { button, make } from '../elements';
import { Card, chips, textOf } from '../pointing/card';
import { commentsOf, isOther } from '../pointing/picture';
import type { Remark } from '../pointing/rules';
import { toast } from './dialogs';
import { iconButton } from './side';
import type { ViewBar, ViewPlace } from './view';

export interface PointingHost {
  view(command: ViewCommand): void;
  /** The chat that gets the comments. Undefined if none is next to the page. */
  chat(): { name: string } | undefined;
  /** To that chat. */
  deliver(comments: ScreenComments): void;
}

const WORDS = { placeholder: 'Your comment', label: (name: string) => `Your comment on ${name}`, add: 'Add', save: 'Save', cancel: 'Cancel', delete: 'Delete' };

/**
 * Comments on the parts of a page. While the user picks one, the page runs and its parts light up. Then a picture of the
 * page stands in its place, and the box for the comment is in the window: a page never sees what is written there. The
 * comments stay while the user goes from page to page, until they are sent.
 */
export class Pointing {
  /** Switches it on and off. */
  readonly button = iconButton('point', 'Comment on the page', () => (this.isOn ? this.end() : this.begin()));
  /** In place of the line below the page, and as high, so that the page keeps its size between two pictures. */
  private readonly element = make('div', 'viewBar points');
  private readonly list = make('div', 'pointList');
  private readonly remarks: Remark[] = [];
  /** `below` = what has the line below the page as the last thing in it. */
  private page: { place: ViewPlace; bar: ViewBar; below: HTMLElement } | undefined;
  private isOn = false;
  /** What the user writes now, about something new or about one of the list. */
  private open: Card | undefined;
  private isSending = false;
  private drawn = '';
  private lastPlace = 0;
  private readonly sizes = new ResizeObserver(() => this.placeOpen());
  private readonly keys = (e: KeyboardEvent): void => {
    // One can take back a word that isn't finished in Chinese or Japanese.
    if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented || !this.open || document.querySelector('dialog[open], .menu')) return;
    // It can be meant for something else in the window, such as a search.
    const pane = this.page?.place.element.closest('aside');
    if (pane?.hidden || !(e.target === document.body || pane?.contains(e.target as Node))) return;
    e.preventDefault();
    this.goOn(false);
  };

  constructor(
    private readonly host: PointingHost,
    /** Where the comments wait while there is no page to show them below. */
    readonly rest: HTMLElement,
    /** The box for a comment opens or closes. */
    private readonly changed: () => void = () => {},
  ) {
    this.element.setAttribute('role', 'group');
    this.element.setAttribute('aria-label', 'Comments on the page');
  }

  /** The page keeps its place, also if it failed meanwhile. */
  get isWriting(): boolean {
    return !!this.open;
  }

  /** This page is there now, with its line below it. */
  on(place: ViewPlace, bar: ViewBar): void {
    this.off();
    this.page = { place, bar, below: bar.element.parentElement! };
    this.button.disabled = false;
    this.sizes.observe(place.element);
    // Else a click beside the box takes the cursor out of it.
    place.element.addEventListener('mousedown', (e) => {
      if (!this.open || this.open.element.contains(e.target as Node)) return;
      e.preventDefault();
      this.open.refocus();
    });
    window.addEventListener('keydown', this.keys);
    this.draw();
  }

  /** It goes away. */
  off(): void {
    this.shut();
    this.sizes.disconnect();
    window.removeEventListener('keydown', this.keys);
    this.isOn = false;
    this.element.remove();
    // It may come back.
    if (this.page && !this.page.bar.element.parentElement) this.page.below.append(this.page.bar.element);
    this.page = undefined;
    this.draw();
  }

  /** The user goes to another page, and this one stays as it is. What they wrote counts. */
  leave(): void {
    if (!this.page) return;
    this.end();
    this.off();
  }

  /** What the user wrote doesn't go without a word. */
  close(): void {
    this.off();
    this.giveBack('The page was closed, so your comments were not sent.');
  }

  /** The user goes somewhere else with the page. What they wrote counts. */
  settle(): void {
    if (this.open) this.goOn();
  }

  hear(event: ViewEvent): void {
    if (event.says === 'loads') this.button.disabled = false;
    else if (event.says === 'fails') {
      this.button.disabled = true;
      this.isOn = false;
      this.draw();
    } else if (event.says === 'picked') {
      // It was called off meanwhile.
      if (this.isOn && !this.open) void this.picked(event.it);
    } else if (event.says === 'source') {
      const picked = [this.open?.picked, ...this.remarks.map((r) => r.picked)].find((p) => p?.id === event.id);
      if (!picked) return;
      picked.element.source = event.source;
      if (this.open?.picked !== picked) return;
      this.open.sayWhere();
      this.placeOpen();
    } else if (event.says === 'unpicked') {
      if (event.isWrong && this.isOn) toast('warning', 'Nothing can be picked on this page now.');
      this.isOn = false;
      this.draw();
    }
  }

  private begin(): void {
    this.isOn = true;
    this.pickNext();
  }

  private pickNext(): void {
    if (!this.page) return;
    this.host.view({ type: 'pickIn', view: this.page.place.name, is: true });
    this.page.place.element.focus();
    this.draw();
  }

  /** The comments stay until they are sent or taken away. */
  private end(): void {
    this.shut();
    if (this.isOn && this.page) this.host.view({ type: 'pickIn', view: this.page.place.name, is: false });
    this.isOn = false;
    this.draw();
  }

  private async picked(picked: Picked): Promise<void> {
    const same = this.remarks.filter((r) => r.picked.place === picked.place);
    this.write(picked);
    // At the same place, one picture shows them all, unless something looks different there now, such as a menu that opened.
    const others = await Promise.all(same.map((r) => isOther(r.picked, picked, r.picked.box).catch(() => true)));
    if (others.some(Boolean)) picked.place += ` ${++this.lastPlace}`;
  }

  private write(picked: Picked, before?: Remark): void {
    if (!this.page) return;
    this.shut();
    const card = new Card(
      picked,
      before,
      WORDS,
      (keeps) => this.goOn(keeps),
      (remark) => {
        this.remarks.splice(this.remarks.indexOf(remark), 1);
        this.goOn(false);
      },
    );
    this.open = card;
    this.page.place.freeze(`data:image/jpeg;base64,${picked.picture}`);
    this.page.place.element.append(card.box, card.element);
    this.placeOpen();
    this.draw();
    this.changed();
    card.focus();
  }

  private placeOpen(): void {
    if (!this.open || !this.page) return;
    const { clientWidth: width, clientHeight: height } = this.page.place.element;
    this.open.place({ x: 0, y: 0, width, height }, { width, height });
  }

  /** Back to the page, for the next one. */
  private goOn(keeps = true): void {
    this.shut(keeps);
    if (this.isOn) this.pickNext();
    else this.draw();
  }

  /** What was written counts, unless the user said no to it. */
  private shut(keeps = true): void {
    if (!this.open) return;
    const { picked, before, text } = this.open;
    if (keeps && text) {
      if (before) before.text = text;
      else this.remarks.push({ text, picked });
    }
    this.open.remove();
    this.open = undefined;
    this.page?.place.freeze(undefined);
    this.changed();
  }

  private async send(): Promise<void> {
    if (this.isSending || !this.remarks.length || !this.host.chat()) return;
    this.isSending = true;
    this.draw();
    try {
      const comments = await commentsOf(this.remarks);
      this.host.deliver(comments);
      this.remarks.length = 0;
    } catch (err) {
      toast('error', 'Your comments were not sent.', err instanceof Error ? err.message : String(err));
    } finally {
      this.isSending = false;
      if (this.remarks.length) this.draw();
      else this.end();
    }
  }

  private giveBack(why: string): void {
    const texts = this.remarks.splice(0).map((r) => r.text);
    if (!texts.length) return;
    const text = textOf(texts);
    toast('warning', why, text, ['Copy'], (action) => action && void navigator.clipboard.writeText(text));
  }

  /** Also when the chat next to the page is another one. Nothing changes under the user's hands if all is as before. */
  draw(): void {
    const { remarks, isOn, isSending, open } = this;
    const bar = this.page?.bar;
    this.button.setAttribute('aria-pressed', String(isOn));
    const isUsed = isOn || remarks.length > 0 || !!open;
    // It takes the place of the line below the page, unless that one asks something.
    const isRest = isUsed && (!bar || bar.isFailing);
    const isBelow = isUsed && !!bar && !bar.isAsking;
    if (!isRest && !isBelow) this.element.remove();
    const to = isRest ? this.rest : isBelow ? this.page!.below : undefined;
    if (to && this.element.parentElement !== to) to.append(this.element);
    if (isBelow) bar.element.remove();
    else if (bar && !bar.element.parentElement) this.page!.below.append(bar.element);
    const chat = this.host.chat();
    const now = JSON.stringify([!bar || bar.isFailing, isOn, isSending, open && remarks.indexOf(open.before!), chat?.name, remarks.map((r) => [r.picked.name, r.text])]);
    if (now === this.drawn) return;
    this.drawn = now;
    this.list.replaceChildren(
      ...chips(
        remarks,
        open?.before,
        isSending || !bar || bar.isFailing,
        (n, r) => `Comment ${n} on ${r.picked.name}: ${r.text}`,
        (r) => this.write(r.picked, r),
      ),
    );
    const hint = make('span', 'dim', open ? 'Enter keeps your comment' : isOn ? 'Click something to comment on it' : '');
    const send = button('Send', '', () => void this.send());
    send.disabled = isSending || !!open || !chat;
    send.title = chat ? `To ${chat.name}` : 'Go to a chat of this project first';
    const drop = iconButton('close', remarks.length ? 'Throw these comments away' : 'Stop commenting', () => {
      this.shut();
      this.giveBack('Your comments were thrown away.');
      this.end();
    });
    drop.disabled = isSending;
    this.element.replaceChildren(...(remarks.length ? [this.list] : []), hint, ...(remarks.length ? [send] : []), drop);
  }
}
