import type { DeskChat, DeskCommand } from '@antiphon/shared/desk/messages';
import type { PointTool, ViewCommand, ViewEvent } from '@antiphon/shared/desk/views';
import type { ScreenComments } from '@antiphon/shared/screen/comments';
import type { Note, Picked, Shape, Shot } from '@antiphon/shared/screen/picked';
import { button, make } from '../elements';
import { Card, chips, textOf } from '../pointing/card';
import { copyOf } from '../pointing/copy';
import { boundsOf } from '../pointing/drawing';
import { commentsOf, isOther } from '../pointing/picture';
import { wholeIn } from '../pointing/rules';
import { drawing, placeDrawing, Sketch } from '../pointing/sketch';
import { toast } from './dialogs';
import type { Notes } from './notes';
import { iconButton } from './side';
import type { ViewBar, ViewPlace } from './view';

export interface PointingHost {
  view(command: ViewCommand): void;
  /** The chat that gets the comments. Undefined if none is next to the page. */
  chat(): { name: string } | undefined;
  /** To that chat. */
  deliver(comments: ScreenComments): void;
  /** Into the text box of that chat, for the next message of the user. */
  grab(part: ScreenComments): void;
  /** Those of the project. */
  readonly notes: Notes;
  /** The agent also gets the HTML of each part, where it is in the page, and its size. */
  withDetails(): boolean;
  setDetails(is: boolean): void;
}

/** What is said about the pages of a project goes to `chat`, and then `told` brings the user there. */
export function pointingTo(o: { project: string; chat(): DeskChat | undefined; send(command: DeskCommand): void; told(chat: string): void; notes: Notes; withDetails(): boolean }): PointingHost {
  const tell = (command: { type: 'comments'; comments: ScreenComments } | { type: 'grab'; part: ScreenComments }) => {
    const chat = o.chat();
    if (!chat) throw new Error('No chat is next to the page.');
    o.send({ type: 'page', project: o.project, page: chat.id, command });
    o.told(chat.id);
  };
  return {
    view: o.send,
    chat: () => {
      const chat = o.chat();
      return chat && { name: `“${chat.title}”` };
    },
    deliver: (comments) => tell({ type: 'comments', comments }),
    grab: (part) => tell({ type: 'grab', part }),
    notes: o.notes,
    withDetails: o.withDetails,
    setDetails: (is) => o.send({ type: 'withDetails', is }),
  };
}

const WORDS = { placeholder: 'Your comment', label: (name: string) => `Your comment on ${name}`, add: 'Add', save: 'Save', cancel: 'Cancel', delete: 'Delete' };
const TOOLS: Record<PointTool, { name: string; about: string; hint: string }> = {
  comment: { name: 'Comment', about: 'Say something about a part of the page (A)', hint: 'Click something to comment on it' },
  grab: { name: 'Grab', about: 'Take a part of the page into your message (G)', hint: 'Click something to take it into your message' },
  draw: { name: 'Draw', about: 'Draw on the page (D)', hint: 'One moment…' },
};
const KEYS: Record<string, PointTool> = { a: 'comment', g: 'grab', d: 'draw' };
const PENS: [Shape['tool'], string][] = [
  ['pen', 'Pen'],
  ['arrow', 'Arrow'],
  ['box', 'Box'],
];
/** The second click of two comes in this time, and it must not reach the page. */
const SECOND_CLICK_MS = 600;
/** Where a part is written is found in a moment, or not at all. */
const SOUGHT_MS = 1500;
const COPIED_MS = 1500;

const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const isField = (x: EventTarget | null) => x instanceof HTMLInputElement || x instanceof HTMLTextAreaElement;

/**
 * Comments on the parts of a page, parts that go into a message, and drawings. While the user picks something, the page
 * runs and its parts light up. Then a picture of the page stands in its place, and what the user writes or draws is in the
 * window: a page never sees it. The notes stay while the user goes from page to page, until they are sent.
 */
export class Pointing {
  /** Switches it on and off. */
  readonly button = iconButton('point', 'Comment on the page', () => (this.isOn ? this.end() : this.begin()));
  /** In place of the line below the page, and as high, so that the page keeps its size between two pictures. */
  private readonly element = make('div', 'viewBar points');
  private readonly list = make('div', 'pointList');
  private readonly said = make('input', '');
  /** `below` = what has the line below the page as the last thing in it. */
  private page: { place: ViewPlace; bar: ViewBar; below: HTMLElement } | undefined;
  private isOn = false;
  private tool: PointTool = 'comment';
  /** What the user writes now, about something new or about one of the list. */
  private open: Card | undefined;
  /** What was drawn, while the user writes about it again. */
  private still: SVGSVGElement | undefined;
  /** What the user draws now. */
  private sketch: Sketch | undefined;
  /** On its way to the chat. */
  private grabbed: { picked: Picked; found?: () => void } | undefined;
  private isCopied = false;
  private drawn = '';
  private readonly forget: () => void;
  private readonly sizes = new ResizeObserver(() => this.placeOpen());
  private readonly keys = (e: KeyboardEvent): void => {
    // One can take back a word that isn't finished in Chinese or Japanese.
    if (e.isComposing || e.defaultPrevented || document.querySelector('dialog[open], .menu')) return;
    // It can be meant for something else in the window, such as a search.
    const pane = this.page?.place.element.closest('aside');
    if (pane?.hidden || !(e.target === document.body || pane?.contains(e.target as Node))) return;
    const isHeld = e.metaKey || e.ctrlKey;
    if (e.key === 'Escape') {
      if (!this.open && !this.sketch) return;
      this.goOn(false);
    } else if (this.sketch && isHeld && !e.shiftKey && e.key.toLowerCase() === 'z' && !(isField(e.target) && this.said.value)) this.sketch.undo();
    else if (this.isOn && !this.open && !isHeld && !e.altKey && !e.shiftKey && KEYS[e.key] && !isField(e.target)) this.use(KEYS[e.key]);
    else return;
    e.preventDefault();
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
    const { said } = this;
    said.type = 'text';
    said.placeholder = 'What about it? You can leave this empty';
    said.setAttribute('aria-label', 'Your comment on the drawing');
    said.addEventListener('keydown', (e) => {
      if (e.isComposing || e.key !== 'Enter') return;
      e.preventDefault();
      if (this.sketch?.shapes.length) this.goOn();
    });
    this.forget = host.notes.listen(() => this.draw());
    this.draw();
  }

  private get notes(): Note[] {
    return this.host.notes.all;
  }

  /** The page keeps its place, also if it failed meanwhile. */
  get isWriting(): boolean {
    return !!this.open || !!this.sketch;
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

  /** The panel goes away. What the user said is there again when it comes back. */
  close(): void {
    this.off();
    this.forget();
  }

  /** The user goes somewhere else with the page. What they wrote counts. */
  settle(): void {
    if (this.isWriting) this.goOn();
  }

  hear(event: ViewEvent): void {
    if (event.says === 'loads') this.button.disabled = false;
    else if (event.says === 'fails') {
      this.button.disabled = true;
      this.isOn = false;
      this.draw();
    } else if (event.says === 'picked') {
      // It was called off meanwhile.
      if (!this.isOn || this.isWriting || this.grabbed || this.tool === 'draw') return;
      void (this.tool === 'grab' ? this.grab(event.it) : this.picked(event.it));
    } else if (event.says === 'shot') {
      if (this.isOn && !this.isWriting && this.tool === 'draw') this.sketchOn(event.it);
    } else if (event.says === 'tool') {
      if (this.isOn) this.use(event.tool);
    } else if (event.says === 'source') this.found(event.id, event.source);
    else if (event.says === 'unpicked') {
      if (event.isWrong && this.isOn) toast('warning', 'Nothing can be picked on this page now.');
      this.isOn = false;
      this.draw();
    }
  }

  private found(id: number, source: string): void {
    const picked = [this.open?.picked, this.grabbed?.picked, ...this.notes.map((n) => n.picked)].find((p) => p?.id === id);
    if (!picked) return;
    picked.element.source = source;
    if (this.grabbed?.picked === picked) return this.grabbed.found?.();
    if (this.notes.some((n) => n.picked === picked)) this.host.notes.changed();
    if (this.open?.picked !== picked) return;
    this.open.sayWhere();
    this.placeOpen();
  }

  private begin(): void {
    this.isOn = true;
    this.tool = 'comment';
    this.pickNext();
  }

  private use(tool: PointTool): void {
    if (this.grabbed || (tool === 'grab' && !this.host.chat())) return;
    this.shut();
    this.tool = tool;
    this.pickNext();
  }

  private pickNext(): void {
    if (!this.page) return;
    const view = this.page.place.name;
    this.host.view(this.tool === 'draw' ? { type: 'shootView', view } : { type: 'pickIn', view, is: true });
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
    this.write(picked);
    await this.settlePlace(picked);
  }

  /** At the same place, one picture shows them all, unless something looks different there now, such as a menu that opened. */
  private async settlePlace(picked: Picked): Promise<void> {
    const same = this.notes.filter((n) => n.picked !== picked && n.picked.place === picked.place);
    const others = await Promise.all(same.map((n) => isOther(n.picked, picked, n.picked.box).catch(() => true)));
    // Also other than those that were kept from the last time.
    if (!others.some(Boolean)) return;
    picked.place += ` ${Date.now()}`;
    if (this.notes.some((n) => n.picked === picked)) this.host.notes.changed();
  }

  /** The user says what they want in the chat, so all there is to know about it has to go along. */
  private async grab(picked: Picked): Promise<void> {
    const sought = new Promise<void>((found) => (this.grabbed = { picked, found }));
    this.draw();
    await Promise.all([pause(SECOND_CLICK_MS), picked.isSought && Promise.race([sought, pause(SOUGHT_MS)])]);
    const isCalledOff = !this.isOn;
    this.grabbed = undefined;
    this.end();
    if (isCalledOff) return;
    try {
      this.host.grab(await commentsOf([{ text: '', picked }], true));
    } catch (err) {
      toast('error', 'This part was not added to your message.', err instanceof Error ? err.message : String(err));
    }
  }

  private sketchOn(shot: Shot): void {
    const { place } = this.page!;
    this.said.value = '';
    this.sketch = new Sketch(shot, () => this.draw());
    place.freeze(`data:image/jpeg;base64,${shot.picture}`);
    place.element.append(this.sketch.element);
    this.placeOpen();
    this.draw();
    this.changed();
    // The keys belong to the window now.
    place.element.focus();
  }

  private write(picked: Picked, before?: Note): void {
    if (!this.page) return;
    this.shut();
    const card = new Card(
      picked,
      before,
      WORDS,
      (keeps) => this.goOn(keeps),
      (note) => {
        this.host.notes.take([note]);
        this.goOn(false);
      },
    );
    this.open = card;
    this.page.place.freeze(`data:image/jpeg;base64,${picked.picture}`);
    this.still = before?.shapes && drawing(before.shapes, picked.view);
    this.page.place.element.append(this.still ?? card.box, card.element);
    this.placeOpen();
    this.draw();
    this.changed();
    card.focus();
  }

  /** A picture that was taken when the page was as large as another screen keeps its shape. */
  private placeOpen(): void {
    const view = this.open?.picked.view ?? this.sketch?.shot.view;
    if (!view || !this.page) return;
    const { element } = this.page.place;
    const room = { width: element.clientWidth, height: element.clientHeight };
    const all = wholeIn(view, room);
    const isAsLarge = Math.abs(all.width - room.width) < 2 && Math.abs(all.height - room.height) < 2;
    // Without a rest at the edges.
    const at = isAsLarge ? { x: 0, y: 0, ...room } : all;
    element.style.backgroundPosition = `${at.x}px ${at.y}px`;
    element.style.backgroundSize = `${at.width}px ${at.height}px`;
    this.open?.place(at, room);
    for (const svg of [this.still, this.sketch?.element]) if (svg) placeDrawing(svg, at);
  }

  /** Back to the page, for the next one. */
  private goOn(keeps = true): void {
    if (this.sketch) this.tool = 'comment';
    this.shut(keeps);
    if (this.isOn) this.pickNext();
    else this.draw();
  }

  /** What was written or drawn counts, unless the user said no to it. */
  private shut(keeps = true): void {
    const { open, sketch } = this;
    if (!open && !sketch) return;
    this.open = this.still = this.sketch = undefined;
    let isNew = false;
    if (open) {
      const { picked, before, text } = open;
      if (keeps && before && (text || before.shapes)) {
        isNew = before.text !== text;
        before.text = text;
      } else if (keeps && !before && text) isNew = !!this.notes.push({ text, picked });
    }
    if (sketch && keeps && sketch.shapes.length) isNew = !!this.notes.push(this.noteOf(sketch));
    if (this.page) {
      const { place } = this.page;
      place.element.replaceChildren();
      place.element.style.backgroundPosition = place.element.style.backgroundSize = '';
      place.freeze(undefined);
    }
    if (isNew) this.host.notes.changed();
    this.changed();
  }

  private noteOf({ shapes, shot }: Sketch): Note {
    const { page, ...rest } = shot;
    const picked: Picked = { ...rest, id: 0, element: { tag: '', selector: '', page }, name: 'Drawing', box: boundsOf(shapes, shot.view) };
    void this.settlePlace(picked);
    return { text: this.said.value.trim(), picked, shapes };
  }

  private async send(): Promise<void> {
    const { notes } = this.host;
    if (notes.isSending || !notes.all.length || !this.host.chat()) return;
    notes.isSending = true;
    notes.tell();
    const those = [...notes.all];
    let isSent = false;
    try {
      this.host.deliver(await commentsOf(those, this.host.withDetails()));
      isSent = true;
    } catch (err) {
      toast('error', 'Your comments were not sent.', err instanceof Error ? err.message : String(err));
    }
    notes.isSending = false;
    if (isSent) notes.take(those);
    else notes.tell();
    if (!notes.all.length) this.end();
  }

  private copy(): void {
    void navigator.clipboard.writeText(copyOf(this.notes, this.host.withDetails())).then(async () => {
      this.isCopied = true;
      this.draw();
      await pause(COPIED_MS);
      this.isCopied = false;
      this.draw();
    });
  }

  /** What the user wrote doesn't go without a word. */
  private throwAway(): void {
    // What is written now goes with them.
    this.shut();
    const texts = this.notes.flatMap((n) => (n.text ? [n.text] : []));
    if (this.notes.length) this.host.notes.take([...this.notes]);
    if (texts.length) toast('warning', 'Your comments were thrown away.', textOf(texts), ['Copy'], (action) => action && void navigator.clipboard.writeText(textOf(texts)));
    this.end();
  }

  /** Also when the chat next to the page is another one. Nothing changes under the user's hands if all is as before. */
  draw(): void {
    const { notes, isOn, open, sketch, tool } = this;
    const { isSending } = this.host.notes;
    const bar = this.page?.bar;
    this.button.setAttribute('aria-pressed', String(isOn));
    const isUsed = isOn || notes.length > 0 || this.isWriting;
    // It takes the place of the line below the page, unless that one asks something.
    const isRest = isUsed && (!bar || bar.isFailing);
    const isBelow = isUsed && !!bar && !bar.isAsking;
    if (!isRest && !isBelow) this.element.remove();
    const to = isRest ? this.rest : isBelow ? this.page!.below : undefined;
    if (to && this.element.parentElement !== to) to.append(this.element);
    if (isBelow) bar.element.remove();
    else if (bar && !bar.element.parentElement) this.page!.below.append(bar.element);
    const chat = this.host.chat();
    const withDetails = this.host.withDetails();
    const isOff = isSending || !bar || bar.isFailing;
    const now = JSON.stringify([
      isOff,
      isOn && tool,
      isSending,
      !!this.grabbed,
      this.isCopied,
      withDetails,
      open && [notes.indexOf(open.before!)],
      sketch && [sketch.tool, sketch.shapes.length > 0],
      chat?.name,
      notes.map((n) => [n.picked.name, n.text]),
    ]);
    if (now === this.drawn) return;
    this.drawn = now;
    // Else the cursor would go away while the user writes.
    const isIn = document.activeElement === this.said;
    this.element.replaceChildren(...(sketch ? this.sketchTools(sketch) : this.noteTools(isOff, chat, withDetails)));
    if (isIn && this.said.isConnected) this.said.focus();
    // In a narrow panel, the user sees the one they look at, or else the newest.
    if (this.list.isConnected) (this.list.querySelector('[aria-current]') ?? this.list.lastElementChild)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  private sketchTools(sketch: Sketch): HTMLElement[] {
    const pens = PENS.map(([pen, name]) => {
      const b = iconButton(pen, name, () => {
        sketch.tool = pen;
        this.draw();
      });
      b.setAttribute('aria-pressed', String(sketch.tool === pen));
      return b;
    });
    const undo = iconButton('undo', 'Undo', () => sketch.undo());
    const add = button('Add', '', () => this.goOn());
    undo.disabled = add.disabled = !sketch.shapes.length;
    return [toolbar([...pens, undo]), this.said, add, iconButton('close', 'Stop drawing', () => this.goOn(false))];
  }

  private noteTools(isOff: boolean, chat: { name: string } | undefined, withDetails: boolean): HTMLElement[] {
    const { notes, isOn, open, tool } = this;
    const { isSending } = this.host.notes;
    this.list.replaceChildren(
      ...chips(
        notes,
        open?.before,
        isOff,
        (n, r) => `Comment ${n} on ${r.picked.name}: ${r.text}`,
        (r) => this.write(r.picked, r),
      ),
    );
    const tools = (Object.keys(TOOLS) as PointTool[]).map((id) => {
      const b = button(TOOLS[id].name, '', () => this.use(id));
      b.title = id === 'grab' && !chat ? 'Go to a chat of this project first' : TOOLS[id].about;
      b.setAttribute('aria-pressed', String(tool === id));
      b.disabled = isSending || !!this.grabbed || (id === 'grab' && !chat);
      return b;
    });
    const hint = make('span', 'dim', this.isCopied ? 'Copied' : this.grabbed ? 'Adding it to your message…' : open ? 'Enter keeps your comment' : isOn ? TOOLS[tool].hint : '');
    hint.setAttribute('role', 'status');
    hint.title = hint.textContent;
    const send = button('Send', '', () => void this.send());
    send.disabled = isSending || !!open || !chat;
    send.title = chat ? `To ${chat.name}` : 'Go to a chat of this project first';
    const details = iconButton('code', 'Page details', () => this.host.setDetails(!withDetails));
    details.title = 'Page details: also send the HTML of each part, where it is in the page, and its size';
    details.setAttribute('aria-pressed', String(withDetails));
    const copy = iconButton('copy', 'Copy as text', () => this.copy());
    copy.disabled = !!open;
    const drop = iconButton('close', notes.length ? 'Throw these comments away' : 'Stop commenting', () => this.throwAway());
    drop.disabled = isSending;
    return [...(isOn ? [toolbar(tools)] : []), ...(notes.length ? [this.list] : []), hint, details, ...(notes.length ? [copy, send] : []), drop];
  }
}

function toolbar(buttons: HTMLElement[]): HTMLElement {
  const all = make('div', 'tools');
  all.setAttribute('role', 'group');
  all.setAttribute('aria-label', 'Tools');
  all.append(...buttons);
  return all;
}
