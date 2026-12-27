import { ChatPage, type NewPage, type PageEvents, type PageView } from '@antiphon/core/panel/page';
import type { ChatState, DeskChat, EngineEvent } from '@antiphon/shared/desk/messages';
import type { KeptChat, PanelCommand, PanelEvent } from '@antiphon/shared/panel/messages';

const NEW_CHAT = 'New chat';
const MAX_TITLE = 60;

export interface ChatsHost {
  send(event: EngineEvent): void;
  /** A chat asks whether an edit may be made. */
  asked(proposal: number, page: string): void;
  firstSinger: number;
  /** The agent for a chat in which nothing was said yet. */
  agent(): string;
}

/** The pages of the chats of a project, and the list of them for the desk. */
export class ChatPages {
  private readonly all = new Map<string, DeskPage>();
  private lastId = 0;
  /** Which page of this project the user looks at. */
  private front: string | undefined;
  private told = '';
  private hidden = false;
  /** Until the chats from last time are there, the desk isn't told: it would take the list for all there is, and forget the rest. */
  private restoring = true;

  constructor(readonly host: ChatsHost) {}

  /** The one that is always there is only in the list once it is used, because the app has no place where a chat always is. */
  readonly side: NewPage = (on) => this.add(on, false);
  /** As in VS Code, a new one is in front at once. */
  readonly tab: NewPage = (on) => {
    const page = this.add(on, !this.hidden);
    if (!this.hidden) page.show();
    return page;
  };
  /** One from before the app was closed. It has its title at once, though its conversation takes a moment to load. */
  readonly restored =
    (kept: KeptChat): NewPage =>
    (on) => {
      const page = this.add(on, true);
      page.restore(kept);
      return page;
    };

  private add(on: PageEvents, listed: boolean): DeskPage {
    const id = `chat${++this.lastId}`;
    const page = new DeskPage(id, on, this, listed);
    this.all.set(id, page);
    return page;
  }

  /** For a chat that is only needed if the user chooses something for it. */
  outOfSight<T>(make: () => T): T {
    this.hidden = true;
    try {
      return make();
    } finally {
      this.hidden = false;
    }
  }

  allAtOnce(restore: () => void): void {
    try {
      restore();
    } finally {
      this.restoring = false;
      this.changed();
    }
  }

  /** The first singer that stands for no other chat of this project. Each project begins with another one. */
  freeSinger(): number {
    const taken = new Set([...this.all.values()].map((p) => p.sings));
    let n = this.host.firstSinger;
    while (taken.has(n)) n++;
    return n;
  }

  get(id: string | undefined): DeskPage | undefined {
    return id === undefined ? undefined : this.all.get(id);
  }

  idOf(page: ChatPage): string | undefined {
    return page instanceof DeskPage ? page.id : undefined;
  }

  remove(id: string): void {
    this.all.delete(id);
    this.changed();
  }

  isFront(id: string): boolean {
    return this.front === id;
  }

  setFront(id: string | undefined): void {
    this.front = id;
    this.get(id)?.lookedAt();
  }

  /** The user says something in a chat, or it loads. */
  receive(id: string, command: PanelCommand): void {
    this.get(id)?.receive(command);
  }

  /** Tells the desk, if anything in the list is different. */
  changed(): void {
    if (this.restoring) return;
    const listed = [...this.all.values()].filter((p) => p.listed);
    const event: EngineEvent = { type: 'chats', chats: listed.map((p) => p.row), kept: listed.flatMap((p) => (p.kept ? { ...p.kept, singer: p.singer } : [])) };
    const now = JSON.stringify(event);
    if (now === this.told) return;
    this.told = now;
    this.host.send(event);
  }
}

export class DeskPage extends ChatPage {
  private name = NEW_CHAT;
  private agent: string | undefined;
  private state: ChatState = '';
  private runsIn: string | undefined;
  private view: PageView | undefined;
  private heard: ((command: PanelCommand) => void) | undefined;
  /** What it takes to open this chat again. */
  kept: KeptChat | undefined;
  /** Set once it is known who sings for it. */
  sings: number | undefined;
  /** Its conversation is still loading, and has no title of its own yet. */
  private loads = false;

  constructor(
    readonly id: string,
    on: PageEvents,
    private readonly all: ChatPages,
    private isListed: boolean,
  ) {
    super(on);
  }

  get listed(): boolean {
    return this.isListed;
  }
  set listed(now: boolean) {
    const isOther = now !== this.isListed;
    this.isListed = now;
    this.all.changed();
    if (isOther) this.on.changed();
  }

  get row(): DeskChat {
    return { id: this.id, title: this.name, agent: this.agent ?? this.kept?.agent ?? this.all.host.agent(), state: this.state, singer: this.singer, ...(this.runsIn && { runsIn: this.runsIn }) };
  }

  override get isOpen(): boolean {
    return this.isListed;
  }

  override get doing(): ChatState {
    return this.state;
  }

  override get singer(): number {
    return (this.sings ??= this.all.freeSinger());
  }

  restore(kept: KeptChat): void {
    this.kept = kept;
    if (Number.isInteger(kept.singer) && kept.singer! >= 0) this.sings = kept.singer;
    this.setTitle(kept.title ?? '');
    this.loads = !!kept.session;
  }

  receive(command: PanelCommand): void {
    if (command.type === 'ready') {
      // Also when the window loads again: then it needs everything once more.
      if (this.view) this.closedView(this.view);
      this.view = { post: (event) => this.all.host.send({ type: 'page', page: this.id, event }) };
      this.heard = this.opened(this.view);
    }
    this.heard?.(command);
  }

  override postTo(asker: PageView | undefined, event: PanelEvent): void {
    super.postTo(asker, event);
    if (event.type !== 'shared' || this.runsIn === event.runsIn) return;
    this.runsIn = event.runsIn;
    this.all.changed();
  }

  override post(event: PanelEvent): void {
    super.post(event);
    switch (event.type) {
      case 'state':
        break;
      case 'ask':
        if (event.ask?.kind === 'permission' && event.ask.diff) this.all.host.asked(event.ask.id, this.id);
        break;
      case 'meta':
        this.agent = event.meta.agent.id;
        break;
      case 'keep':
        this.agent = event.chat.agent;
        // It says so before it has found its conversation. If the app was closed then, the chat would come back empty.
        if (this.loads && !event.chat.session) return;
        this.kept = event.chat;
        this.loads = false;
        break;
      case 'agents':
        return this.all.host.send({ type: 'agents', agents: event.items });
      case 'user':
        // Also what came from a chat app or a schedule.
        this.isListed = true;
        break;
      default:
        return;
    }
    const was = this.state;
    this.state = super.doing || ((was === 'live' || was === 'you') && !this.all.isFront(this.id) ? 'done' : was === 'done' ? 'done' : '');
    this.all.changed();
  }

  lookedAt(): void {
    this.on.front();
    if (this.state !== 'done') return;
    this.state = '';
    this.on.changed();
    this.all.changed();
  }

  get visible(): boolean {
    return this.all.isFront(this.id);
  }

  show(): void {
    this.listed = true;
    this.all.host.send({ type: 'show', page: this.id });
  }

  override get title(): string {
    return this.name;
  }

  override setTitle(title: string): void {
    if (this.loads && !title) return;
    const text = title.replace(/\s+/g, ' ').trim();
    this.name = text.length > MAX_TITLE ? `${text.slice(0, MAX_TITLE - 1).trimEnd()}…` : text || NEW_CHAT;
    this.all.changed();
  }

  /** The one that is always there begins again, for the next time it is needed. */
  empty(): void {
    this.name = NEW_CHAT;
    this.kept = undefined;
    this.runsIn = undefined;
    this.sings = undefined;
    this.state = '';
    this.listed = false;
  }

  override close(): void {
    this.all.remove(this.id);
    this.on.closed();
  }
}
