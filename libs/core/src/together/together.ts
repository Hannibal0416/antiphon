import type { AgentId } from '@antiphon/shared/agents/common/abilities';
import type { ListedRun, RunAgent, RunState } from '@antiphon/shared/runs/api';
import { agents } from '../agents/index';
import { sharedDir } from '../live/files';
import { appOf, type LiveRegistry, type LiveWindow } from '../live/registry';
import { isSameFolder } from '../projects';
import { errMessage } from '../util';
import { Door } from './door';
import type { ElsewhereChat } from './following';
import { Holds } from './holds';
import type { Line } from './line';
import type { FromRunner, FromWatcher, Refusal, Wish } from './messages';

export interface TogetherOptions {
  window: string;
  folder: string;
  /** Not there until the window is ready. */
  registry(): LiveRegistry | undefined;
  /** Another window wants to show the chat with this id, or the one with this conversation. Gives back why it can't. */
  letWatch(chat: { id: string } | { session: string }, line: Line<FromRunner, FromWatcher>, app: string, isPhone: boolean): Refusal | undefined;
  /** A phone wants to see the run with this id. Gives back why it can't. */
  showRun(line: Line<FromRunner, FromWatcher>, run: string): Refusal | undefined;
  /** Does what the user wants from their phone, see `phone/`, or with a shortcut that another window has heard. */
  wish(wish: Wish): Promise<string>;
  /** The chats of other windows that this one shows. */
  shown(): ElsewhereChat[];
  problem(text: string): void;
}

const BY_SESSION = 'session:';
const MOST_WISHES = 100;

/** One chat in two windows of this Mac: one of them runs it, and the others show it and pass on what the user does. */
export class Together {
  private readonly holds: Holds;
  private readonly door: Door | undefined;
  private readonly wishes = new Map<string, Promise<string>>();

  constructor(private readonly o: TogetherOptions) {
    this.holds = new Holds(
      sharedDir('live', 'chats'),
      o.window,
      (window) =>
        !!o
          .registry()
          ?.list()
          .some((w) => w.id === window),
    );
    try {
      this.door = new Door(sharedDir('live', 'doors'), o.window, {
        letIn: (line, chat, app, isPhone) => o.letWatch(chat.startsWith(BY_SESSION) ? { session: chat.slice(BY_SESSION.length) } : { id: chat }, line, app, isPhone),
        showRun: (line, run) => o.showRun(line, run),
        wish: (wish, key) => this.wish(wish, key),
        problem: o.problem,
      });
    } catch (err) {
      o.problem(`Other windows can't show the chats of this one: ${(err as Error).message}`);
    }
  }

  /** A phone that didn't get the answer asks again with the same key, also through the door of another window. It is done once. */
  private wish(wish: Wish, key: string): Promise<string> {
    const before = this.wishes.get(key);
    if (before) return before;
    const done = this.o.wish(wish);
    this.wishes.set(key, done);
    if (this.wishes.size > MOST_WISHES) this.wishes.delete(this.wishes.keys().next().value!);
    done.catch(() => this.wishes.delete(key));
    return done;
  }

  get doorAt(): string | undefined {
    return this.door?.at;
  }

  /** False if another window has the conversation, also one with an older Antiphon, which doesn't hold it. */
  take(session: string): boolean {
    if (this.oldWith(session)) return false;
    try {
      return this.holds.take(session);
    } catch (err) {
      // Without that folder nobody can hold anything, and the user still wants to work.
      this.o.problem(`Other windows don't know that this one has a conversation open: ${errMessage(err)}`);
      return true;
    }
  }

  free(session: string): void {
    try {
      this.holds.free(session);
    } catch (err) {
      this.o.problem(`Other windows don't know that a conversation is free again: ${errMessage(err)}`);
    }
  }

  /** The app of another window with an open chat that has this conversation. */
  openIn(session: string): string | undefined {
    const w = this.o.registry()?.others().find((x) => x.chats.some((c) => c.session === session)); // prettier-ignore
    return w && appOf(w);
  }

  /** Whether this window still has a conversation that it took. If it stood still for minutes, another one can have it now. */
  keeps(session: string): boolean {
    const holder = this.holds.holder(session);
    return holder === this.o.window || (holder === undefined && this.take(session));
  }

  /** The chat of another window that has this conversation open. */
  elsewhere(session: string): ElsewhereChat | undefined {
    const old = this.oldWith(session);
    if (old)
      return asChat(
        old,
        old.chats.find((c) => c.session === session)!,
      );
    const id = this.holds.holder(session);
    const w =
      id === this.o.window
        ? undefined
        : this.o
            .registry()
            ?.list()
            .find((x) => x.id === id);
    if (!w) return undefined;
    const chat = w.chats.find((c) => c.session === session);
    // Asked for by its conversation: what the window said last can be a few seconds old, so the chat can be in another one now.
    return { title: '', agent: '', state: '', app: appOf(w), session, door: w.door, ...(chat && asChat(w, chat)), window: w.id, chat: BY_SESSION + session };
  }

  /** The chats of this project that other windows run, and that this one doesn't show yet. */
  others(): ElsewhereChat[] {
    const shown = this.o.shown();
    const isShown = (w: LiveWindow, id: string, session?: string) => shown.some((s) => s.window === w.id && (s.chat === id || (session && s.session === session)));
    return this.sameProject().flatMap((w) => w.chats.filter((c) => (c.session || c.busy || c.waiting) && !isShown(w, c.id, c.session)).map((c) => asChat(w, c)));
  }

  /** What workflows of this project work on in other windows. Those say little about it. */
  runs(): ListedRun[] {
    return this.sameProject().flatMap((w) =>
      // One that was stopped has no steps here. It can be resumed there, but nothing happens in it.
      w.runs.flatMap(({ steps, started, updated, at = -1, working = [], ...r }) =>
        steps && started && Object.hasOwn(agents, r.agent)
          ? [
              {
                ...r,
                agent: r.agent as AgentId,
                state: r.state as RunState,
                steps: steps.map((title) => ({ title, agents: [] })),
                at,
                request: r.title,
                folder: w.folder,
                agents: working.map((name, i): RunAgent => ({ id: String(i), name, title: '', status: 'running', started, step: at })),
                started,
                updated: updated ?? started,
                live: 'elsewhere' as const,
                app: appOf(w),
                thisProject: true,
              },
            ]
          : [],
      ),
    );
  }

  /** Other windows with this project. */
  private sameProject(): LiveWindow[] {
    return (this.o.registry()?.others() ?? []).filter((w) => !!w.folder && isSameFolder(w.folder, this.o.folder));
  }

  dispose(): void {
    this.door?.dispose();
  }

  private oldWith(session: string): LiveWindow | undefined {
    return this.o.registry()?.others().find((w) => !w.door && w.chats.some((c) => c.session === session)); // prettier-ignore
  }
}

const asChat = (w: LiveWindow, c: LiveWindow['chats'][number]): ElsewhereChat => ({
  window: w.id,
  chat: c.id,
  title: c.title,
  agent: c.agentId ?? '',
  state: c.waiting ? 'you' : c.busy ? 'live' : '',
  app: appOf(w),
  session: c.session,
  door: w.door,
});
