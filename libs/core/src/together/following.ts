import type { PanelCommand, PanelEvent } from '@antiphon/shared/panel/messages';
import { host } from '../host';
import type { ChatPage } from '../panel/page';
import type { EditReviewer } from '../agents/common/askQueue';
import { AnsweringHere } from './asking';
import type { Line } from './line';
import { DOOR_VERSION, type AskedEdit, type ChatNow, type FileToAdd, type FromRunner, type FromWatcher } from './messages';

/** A chat that runs in another window of this Mac. */
export interface ElsewhereChat {
  window: string;
  /** Only for as long as that window is open. */
  chat: string;
  title: string;
  agent: string;
  state: 'you' | 'live' | '';
  /** Such as "Visual Studio Code". */
  app: string;
  session?: string;
  /** Where its door is. Missing: that window has an Antiphon from before chats could be shared. */
  door?: string;
}

export interface Follower {
  readonly page: ChatPage;
  readonly review: EditReviewer;
  /** Another conversation, agent or team, or the first message. */
  changed(): void;
  /** It waits for the user now. */
  asks(): void;
  /** The other window is gone, or closed the chat. */
  ended(): void;
  /** It can't be shown here. */
  refused(why: string): void;
}

/** What belongs to a window: this one has its own, or can't have it for a chat of another one. */
const NOT_HERE = new Set<PanelEvent['type']>(['keep', 'editor', 'sharing', 'shared']);

/** This window shows a chat that another one runs, and passes on what the user does here. */
export class Following {
  now: ChatNow = { agent: '' };
  /** Whether its agent works or waits for an answer. */
  works = false;
  private readonly answering: AnsweringHere;
  /** What was sent and has not arrived yet, by number. */
  private readonly onTheWay = new Map<number, PanelCommand>();
  private lastSent = 0;
  /** The edit that is asked about. Its number here is another one, because each window counts its own. */
  private edit: (AskedEdit & { here: number }) | undefined;
  private isTitled = false;
  private isDone = false;

  constructor(
    readonly target: ElsewhereChat,
    private readonly line: Line<FromWatcher, FromRunner>,
    app: string,
    private readonly o: Follower,
  ) {
    this.answering = new AnsweringHere(host, (message) => line.send(message));
    line.onMessage((message) => this.heard(message));
    line.send({ type: 'watch', version: DOOR_VERSION, app, chat: target.chat });
    line.onEnd(() => {
      this.answering.over();
      this.finishEdit();
      if (!this.isDone) o.ended();
    });
  }

  /** What the user wrote here and nobody took. */
  get unsent(): string[] {
    return [...this.onTheWay.values()].flatMap((c) => (c.type === 'send' ? [c.text] : []));
  }

  do(command: PanelCommand): void {
    const n = ++this.lastSent;
    this.onTheWay.set(n, command);
    if (command.type !== 'answerPermission' || command.id !== this.edit?.here) return this.line.send({ type: 'do', n, command });
    const { id } = this.edit;
    const { input, empty } = this.finishEdit() ?? {};
    // Every change was undone, so there is nothing left to allow.
    this.line.send({ type: 'do', n, command: { ...command, id, ...(empty && { answer: 'no' }) }, input });
  }

  attach(items: FileToAdd[]): void {
    this.line.send({ type: 'attach', items });
  }

  /** The user closes it here. It goes on there. */
  leave(): void {
    this.isDone = true;
    this.line.end();
  }

  private finishEdit() {
    const { edit } = this;
    this.edit = undefined;
    return edit && this.o.review.finish(edit.here);
  }

  private heard(message: FromRunner): void {
    switch (message.type) {
      case 'chat': {
        const { type: _, ...now } = message;
        this.now = now;
        return this.o.changed();
      }
      case 'edit': {
        const { type: _, ...edit } = message;
        this.finishEdit();
        const here = nextEdit--;
        if (this.o.review.open(here, edit.tool, edit.input, edit.cwd)) this.edit = { ...edit, here };
        return;
      }
      case 'took':
        return void this.onTheWay.delete(message.n);
      case 'no':
        this.isDone = true;
        this.o.refused(message.why);
        return this.line.end();
      case 'event':
        return this.show(message.event);
      default:
        return this.answering.heard(message);
    }
  }

  private show(event: PanelEvent): void {
    const { page } = this.o;
    if (NOT_HERE.has(event.type)) return;
    const title = (text: string) => {
      if (this.isTitled) return;
      this.isTitled = true;
      page.setTitle(text);
    };
    switch (event.type) {
      case 'state': {
        const { state } = event;
        this.isWorking = state === 'transcribing' || state === 'thinking';
        // It listens and talks only there.
        const quiet = !this.isWorking && state !== 'waiting';
        page.post({ ...event, state: quiet ? 'off' : state, muted: false, active: false, replyMode: 'text' });
        break;
      }
      case 'ask': {
        const { ask } = event;
        if (ask && !this.isAsking) this.o.asks();
        this.isAsking = !!ask;
        if (this.edit && ask?.id !== this.edit.id) this.finishEdit();
        page.post(ask?.kind === 'permission' ? { type: 'ask', ask: { ...ask, id: this.edit?.here ?? ask.id, diff: !!this.edit } } : event);
        break;
      }
      case 'clear':
        page.post(event);
        this.isTitled = false;
        page.setTitle('');
        break;
      case 'user':
        page.post(event);
        title(event.text);
        break;
      case 'history':
        page.post(event);
        if (event.role === 'user') title(event.text);
        break;
      default:
        page.post(event);
    }
    this.works = this.isWorking || this.isAsking;
  }

  private isWorking = false;
  private isAsking = false;
}

/** Below 0, so that it is never the number of an edit of this window. */
let nextEdit = -1;
