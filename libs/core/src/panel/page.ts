import type { PanelCommand, PanelEvent } from '@antiphon/shared/panel/messages';

/** These describe the current state rather than history, so only the latest of each counts. */
const CURRENT = new Set<PanelEvent['type']>(['state', 'meta', 'keep', 'cache', 'context', 'usage', 'attachments', 'editor', 'ask', 'sharing', 'changes', 'tasks', 'background', 'teams', 'agents']);

const WORKS = new Set(['transcribing', 'thinking']);
let numbers = 0;

/** One place where the page of a chat is open: a part of a window now, and later a phone too. */
export interface PageView {
  post(event: PanelEvent): void;
}

/** What the page says to the chat, and the user's going to it or closing it. */
export interface PageEvents {
  receive(command: PanelCommand): void;
  front(): void;
  /** An app sees `doing` differently now. */
  changed(): void;
  closed(): void;
}

/** An app makes the page of a chat with this. */
export type NewPage = (on: PageEvents) => ChatPage;

/**
 * The page of a chat. It can be open in several places at once, or in none. It keeps what happened, so each of them can
 * be closed and opened again. How it looks in a window, and how it gets to the front, is up to the app.
 */
export abstract class ChatPage {
  /** Whether each has loaded, and got what happened so far. */
  private readonly views = new Map<PageView, boolean>();
  private log: PanelEvent[] = [];
  private readonly latest = new Map<string, PanelEvent>();
  /** Another one for each page, for as long as Antiphon runs. */
  readonly number = ++numbers;
  /** What to open once a page is there. */
  private toOpen: PanelEvent | undefined;

  constructor(protected readonly on: PageEvents) {}

  /** Bring it up, and leave the cursor where it is. */
  abstract show(): void;
  /** Whether the user sees it at the moment. */
  abstract readonly visible: boolean;
  /** What the conversation is about. The chat that is always there has none. */
  get title(): string | undefined {
    return undefined;
  }
  /** Nothing for a new conversation. */
  setTitle(_title: string): void {}
  /** Not for the chat that is always there. */
  close(): void {}

  /** Whether it is one of the open chats for the user. The one that is always there is, once something was said in it. */
  get isOpen(): boolean {
    return this.title !== undefined || !!this.doing;
  }

  /** Who stands for it where chats are singers, from 0. */
  get singer(): number {
    return this.number - 1;
  }

  /** Whether it waits for the user, or works. An app can also say that it is done. */
  get doing(): 'you' | 'live' | 'done' | '' {
    const ask = this.latest.get('ask');
    const state = this.latest.get('state');
    if (ask?.type === 'ask' && ask.ask) return 'you';
    return state?.type === 'state' && WORKS.has(state.state) ? 'live' : '';
  }

  /** The page is loading in one more place. What it says goes into the function that this gives back. */
  protected opened(view: PageView): (command: PanelCommand) => void {
    this.views.set(view, false);
    return (command) => {
      if (!this.views.has(view)) return;
      if (command.type === 'ready') this.catchUp(view);
      this.on.receive(command);
    };
  }

  protected closedView(view: PageView): void {
    this.views.delete(view);
  }

  private catchUp(view: PageView): void {
    for (const event of this.log) view.post(event);
    for (const event of this.latest.values()) view.post(event);
    if (this.toOpen) view.post(this.toOpen);
    this.toOpen = undefined;
    this.views.set(view, true);
  }

  post(event: PanelEvent): void {
    const kept = this.keep(event);
    // One that is still loading gets what is kept once it is ready, and would show it twice.
    for (const [view, ready] of this.views) if (ready || !kept) view.post(event);
  }

  /** Whether a page that opens later gets it too. */
  private keep(event: PanelEvent): boolean {
    if (event.type === 'openMap') {
      if ([...this.views.values()].includes(true)) return false;
      this.toOpen = event;
    } else if (CURRENT.has(event.type)) {
      this.latest.set(event.type, event);
    } else if (event.type === 'clear') {
      this.log = [];
    } else if (event.type === 'openMenu' || event.type === 'setInput' || (event.type === 'toolOutput' && !event.done)) {
      // Output of a running command is replaced every second, so only the last one is history.
      return false;
    } else {
      this.log.push(event);
      if (this.log.length > 2000) this.log.splice(0, this.log.length - 2000);
    }
    return true;
  }
}
