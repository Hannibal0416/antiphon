import { HUB, pagesOf, type DeskCommand, type DeskState, type ForWindow, type FromWindow } from '@antiphon/shared/desk/messages';
import type { HubRequest, TabId } from '@antiphon/shared/hub/messages';
import type { PanelCommand } from '@antiphon/shared/panel/messages';
import { make } from '../elements';
import { keepingFocus, named } from './again';
import { icon } from './icons';
import { iconButton, mark, WORDS } from './side';
import { chatsOf } from './state';
import { keyOf } from './wall';

/** When to look whether a page that says so has the cursor: the window can hear of a click in it a moment later than of its message. */
const LOOKS_MS = [0, 20, 80, 200];

interface Page {
  tile: HTMLElement;
  head: HTMLElement;
  frame: HTMLIFrameElement;
}

/** Which pages are to be seen, by project and page. `wall` = next to each other, each with a line about its chat. */
export interface Shown {
  keys: string[];
  wall: boolean;
}

export interface FramesHost {
  send(command: DeskCommand): void;
  /** A link in a page of this project. */
  browse(project: string, url: string): void;
  tabChanged(): void;
  /** The user writes or presses something in this chat. */
  wentTo(project: string, chat: string): void;
  /** They want this chat with more room. */
  enlarge(project: string, chat: string): void;
}

/**
 * The pages of the chats and the settings pages. Each is a page of its own in a frame, and stays loaded when another one is in front.
 * They have other addresses than the window, so they only reach it by messages, and it says for each where it came from.
 * A frame that is moved in the page would load again, so it stays where it was made, and the styles say where it is seen.
 */
export class Frames {
  readonly place = make('div', 'frames');
  private readonly all = new Map<string, Page>();
  /** Which page of the settings each project shows. */
  readonly tabs = new Map<string, TabId>();
  private shown: Shown = { keys: [], wall: false };
  private state?: DeskState;
  /** The style and the singer that each page was told last. It asks once it is there. */
  private readonly told = new Map<string, string>();

  constructor(private readonly host: FramesHost) {
    window.addEventListener('message', (e: MessageEvent<PanelCommand | HubRequest | ForWindow>) => {
      for (const [key, { frame }] of this.all) {
        if (frame.contentWindow !== e.source || !frame.contentWindow) continue;
        const [project, page] = key.split('/');
        const command = e.data;
        if ('openLink' in command) return host.browse(project, command.openLink);
        if (page === HUB && command.type === 'at') {
          this.tabs.set(project, command.tab);
          host.tabChanged();
        }
        if (command.type === 'ready' || command.type === 'at') this.tellStyle(key, true);
        if (command.type === 'ready') {
          this.tellSize(key);
          // The cursor was put in it before it was there.
          if (document.activeElement === frame) this.deliver(project, page, { type: 'write' } satisfies FromWindow);
        }
        if (command.type === 'focus') {
          void this.wentTo(frame, project, page);
        }
        // There is no room for these in a tile.
        if (command.type === 'showChanges' || command.type === 'showEdit') host.enlarge(project, page);
        host.send({ type: 'page', project, page, command });
      }
    });
  }

  /** A page says that it has the cursor. A busy one says so late, when the user or the window can have gone elsewhere, so it only counts if it is true. */
  private async wentTo(frame: HTMLIFrameElement, project: string, page: string): Promise<void> {
    for (const ms of LOOKS_MS) {
      if (ms) await new Promise((r) => setTimeout(r, ms));
      if (!this.shown.wall) return;
      if (document.activeElement === frame) return this.host.wentTo(project, page);
    }
  }

  /** Shows these pages, and takes away those that are gone. */
  draw(s: DeskState, shown: Shown): void {
    const before = this.shown;
    this.shown = shown;
    const { keys, wall } = shown;
    for (const [key, { tile }] of this.all) {
      const [id, page] = key.split('/');
      const project = s.projects.find((p) => p.id === id);
      if (project?.state === 'open' && (page === HUB || project.chats.some((c) => c.id === page))) continue;
      tile.remove();
      this.all.delete(key);
      this.told.delete(key);
      if (page === HUB) this.tabs.delete(id);
    }
    this.place.classList.toggle('wall', wall);
    this.place.dataset.count = String(wall ? keys.length : 1);
    for (const key of keys) this.make(s, key);
    const front = s.front && `${s.front.project}/${s.front.page}`;
    for (const [key, { tile, head, frame }] of this.all) {
      const at = keys.indexOf(key);
      // What is typed there would come to the agent much later.
      const isAway = !!s.projects.find((p) => p.id === key.split('/')[0])?.away;
      if (frame.inert !== isAway) frame.inert = isAway;
      tile.classList.toggle('away', isAway);
      tile.hidden = at < 0;
      tile.style.order = String(at);
      tile.classList.toggle('front', wall && key === front);
      if (wall && key === front) tile.setAttribute('aria-current', 'true');
      else tile.removeAttribute('aria-current');
      head.hidden = !wall;
    }
    if (wall) this.drawHeads(s);
    if (wall !== before.wall) for (const key of this.all.keys()) this.tellSize(key);
    this.state = s;
    for (const key of this.told.keys()) this.tellStyle(key);
  }

  private make(s: DeskState, key: string): void {
    const [id, page] = key.split('/');
    const project = s.projects.find((p) => p.id === id);
    if (this.all.has(key) || project?.state !== 'open' || !(page === HUB || project.chats.some((c) => c.id === page))) return;
    const tile = make('section', 'tile');
    const head = make('header', '');
    const frame = make('iframe', '');
    // For the buttons that copy something.
    frame.allow = 'clipboard-write';
    frame.src = `${pagesOf(id)}/${page}`;
    frame.title = page === HUB ? `The pages of ${project.name}` : 'The chat';
    tile.append(head, frame);
    this.all.set(key, { tile, head, frame });
    this.place.append(tile);
  }

  private drawHeads(s: DeskState): void {
    for (const place of chatsOf(s)) {
      const { project, chat } = place;
      const page = this.all.get(keyOf(place));
      if (!page) continue;
      page.tile.className = page.tile.className.replace(/ ?\b(?:you|live|done)\b/g, '');
      if (chat.state) page.tile.classList.add(chat.state);
      page.tile.setAttribute('aria-label', chat.title);
      const title = make('strong', '', chat.title);
      title.title = chat.title;
      const sign = icon(chat.agent);
      const dot = mark(chat.state);
      const larger = named(
        iconButton('large', `Open ${chat.title} large`, () => this.host.enlarge(project.id, chat.id)),
        'large',
      );
      larger.title = 'Open large';
      keepingFocus(page.head, () => {
        page.head.replaceChildren(
          ...(sign ? [sign] : []),
          title,
          ...(s.projects.length > 1 || project.laptop ? [make('span', 'dim', project.name)] : []),
          make('span', 'grow'),
          ...(dot ? [dot, make('span', 'dim', WORDS[chat.state])] : []),
          larger,
        );
        return page.head;
      });
      page.head.ondblclick = () => this.host.enlarge(project.id, chat.id);
    }
  }

  /** Tells a page how it looks, and who stands for its chat, if that is new or if it asks. */
  private tellStyle(key: string, asks = false): void {
    const [project, page] = key.split('/');
    if (!this.state) return;
    const { style, projects } = this.state;
    const singer = projects.find((p) => p.id === project)?.chats.find((c) => c.id === page)?.singer;
    const told = JSON.stringify([style, singer]);
    if (!asks && this.told.get(key) === told) return;
    this.told.set(key, told);
    this.deliver(project, page, { type: 'style', style, singer } satisfies FromWindow);
  }

  private tellSize(key: string): void {
    const [project, page] = key.split('/');
    if (page !== HUB) this.deliver(project, page, { type: 'small', small: this.shown.wall } satisfies FromWindow);
  }

  deliver(project: string, page: string, event: unknown): void {
    this.all.get(`${project}/${page}`)?.frame.contentWindow?.postMessage(event, pagesOf(project));
  }

  /** Puts the cursor where the user writes. */
  focus(s: DeskState): void {
    // What is typed into a dialog must not go to the agent behind it.
    if (!s.front?.page || document.querySelector('dialog[open]')) return;
    const key = `${s.front.project}/${s.front.page}`;
    const frame = this.all.get(key)?.frame;
    if (frame && document.activeElement !== frame) frame.focus();
    this.deliver(s.front.project, s.front.page, { type: 'write' } satisfies FromWindow);
  }
}
