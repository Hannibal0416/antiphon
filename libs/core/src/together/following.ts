import type { PanelCommand, PanelEvent } from '@antiphon/shared/panel/messages';
import { commentsText } from '../screen/comments';
import { host } from '../host';
import type { SessionMeta } from '@antiphon/shared/types';
import type { ChatPage } from '../panel/page';
import type { EditReviewer } from '../agents/common/askQueue';
import { AnsweringHere } from './asking';
import type { Line } from './line';
import { DOOR_VERSION, type AskedEdit, type ChatNow, type FileToAdd, type FromRunner, type FromWatcher } from './messages';

/** So long another window can take to say yes or no. */
const ANSWERS_MS = 5000;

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

/** The chat can't be shown now. `soon`: it is just closing, so it can be opened in a moment. */
export class NotNow extends Error {
  constructor(
    why: string,
    readonly soon: boolean,
  ) {
    super(why);
  }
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
}

/** What the user wrote, which must not get lost with a command that doesn't arrive. */
export const writtenIn = (c: PanelCommand): string | undefined => (c.type === 'send' ? c.text : c.type === 'comments' ? commentsText(c.comments) : undefined);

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
  private o!: Follower;
  /** What came before anybody looks. */
  private early: FromRunner[] | undefined = [];
  /** The number of the question that the page shows. */
  private asked: number | undefined;
  /** Mode, model and effort of the chat. */
  meta: SessionMeta | undefined;
  /** Files that the user added for the next message. */
  files = 0;
  /** Once the other window has let this one in. Fails with `NotNow`. */
  readonly accepted: Promise<void>;

  constructor(
    readonly target: ElsewhereChat,
    private readonly line: Line<FromWatcher, FromRunner>,
    app: string,
  ) {
    this.answering = new AnsweringHere(host, (message) => line.send(message));
    let isSilent = false;
    this.accepted = new Promise((resolve, reject) => {
      line.onMessage((message) => {
        if (message.type === 'no') {
          this.isDone = true;
          reject(new NotNow(message.why, !!message.soon));
          return line.end();
        }
        resolve();
        if (this.early) this.early.push(message);
        else this.heard(message);
      });
      line.onEnd(() => reject(new NotNow(isSilent ? `${target.app} doesn't answer. Close the chat there, or reload its window` : 'it was just closed', true)));
    });
    // Whoever made this looks at it a moment later.
    this.accepted.catch(() => {});
    // A program that stands still takes the call, and never says a word.
    const timer = setTimeout(() => {
      isSilent = true;
      line.end();
    }, ANSWERS_MS);
    void this.accepted.then(
      () => clearTimeout(timer),
      () => clearTimeout(timer),
    );
    line.send({ type: 'watch', version: DOOR_VERSION, app, chat: target.chat });
  }

  /** Shows it from here on, with all that came so far. */
  begin(o: Follower): void {
    this.o = o;
    const { early = [] } = this;
    this.early = undefined;
    for (const message of early) this.heard(message);
    this.line.onEnd(() => {
      this.answering.over();
      this.finishEdit();
      if (!this.isDone) o.ended();
    });
  }

  /** What the user wrote here and nobody took. */
  get unsent(): string[] {
    return [...this.onTheWay.values()].flatMap((c) => writtenIn(c) ?? []);
  }

  /** From the buttons above a diff. The number can be that of an edit of another chat. */
  answerEdit(id: number, answer: 'yes' | 'no'): void {
    if (id === this.edit?.here) this.do({ type: 'answerPermission', id, answer });
  }

  do(command: PanelCommand): void {
    // Each program counts its questions from 1, so an answer to anything else could allow what nobody saw.
    if (command.type === 'answerPermission' && command.id !== this.asked) return;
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
      case 'event':
        return this.show(message.event);
      default:
        return this.answering.heard(message);
    }
  }

  private show(event: PanelEvent): void {
    const { page } = this.o;
    if (NOT_HERE.has(event.type)) return;
    if (event.type === 'meta') this.meta = event.meta;
    if (event.type === 'attachments') this.files = event.items.length;
    const title = (text: string) => {
      if (this.isTitled) return;
      this.isTitled = true;
      page.setTitle(text);
    };
    switch (event.type) {
      case 'state': {
        const { state } = event;
        this.isWorking = state === 'transcribing' || state === 'thinking' || state === 'speaking';
        // It listens and talks only there.
        const quiet = !this.isWorking && state !== 'waiting';
        page.post({ ...event, state: quiet ? 'off' : state === 'speaking' ? 'thinking' : state, muted: false, active: false, replyMode: 'text' });
        break;
      }
      case 'ask': {
        const { ask } = event;
        if (ask && !this.isAsking) this.o.asks();
        this.isAsking = !!ask;
        if (this.edit && ask?.id !== this.edit.id) this.finishEdit();
        this.asked = ask && (ask.kind === 'permission' && this.edit ? this.edit.here : ask.id);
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
