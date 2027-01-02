import { spawn, type ChildProcessByStdio } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import type { ScreenComments } from '@antiphon/shared/screen/comments';
import { shipped } from '../host';
import { sharedDir } from '../live/files';
import { wholeComments } from './comments';
import type { ShareTarget } from './screenShare';

/** What the overlay shows, in the language of the user. */
export type OverlayTexts = Record<'to' | 'hint' | 'placeholder' | 'add' | 'save' | 'delete' | 'cancel' | 'send' | 'attach' | 'waiting' | 'removeLast' | 'discard', string>;

/** Messages for native/screen-comments. test/native/messages.json has an example of each, which the tests of both sides read. */
export type ToHelper =
  | { cmd: 'check' }
  /** Takes the picture of the display that the pointer is on, and then opens the overlay on it. */
  | { cmd: 'freeze'; id: number; chat: string; texts: Partial<OverlayTexts>; lock: string }
  /** Until `cancel`: while the user holds Control and Command, they can point at what is in this window or display. Each comment is a `done`. */
  | ({ cmd: 'live'; id: number; chat: string; texts: Partial<OverlayTexts>; lock: string } & ({ window: number } | { display: number }))
  /** While something is shared: the chat has another name now. */
  | { cmd: 'chat'; id: number; chat: string }
  /** A comment that the user is writing live is still finished and said before `cancelled`. */
  | { cmd: 'cancel'; id: number }
  /** From now on it says when these keys are pressed, in whatever app. Without any, it doesn't. */
  | { cmd: 'shortcut'; keys: string };

export type FromHelper =
  | { event: 'state'; version: number; can: string[]; problems: string[] }
  | { event: 'frozen'; id: number; display: { id: number; width_pt: number; height_pt: number; scale: number; origin: number[] } }
  | ({ event: 'done'; id: number } & ScreenComments)
  /** The user can point at what is shared from now on. */
  | { event: 'live'; id: number }
  /** All that the user has written and not sent yet, whenever it changes. Without `unsent` it is nothing. */
  | { event: 'draft'; id: number; unsent?: string }
  | { event: 'cancelled'; id: number }
  /** `unsent`: what the user had written. */
  | { event: 'error'; id?: number; code: string; message?: string; unsent?: string }
  | { event: 'shortcut' };

/** Raise it together with the one in native/screen-comments/Messages.swift. */
const VERSION = 3;
/** So long it can take to start, and to take the picture. */
const ANSWERS_MS = 10_000;

/** Why there are no comments. `denied`: macOS doesn't allow recording the screen. `busy`: an overlay is open already. `ended`: while sharing, the helper ends again and again. */
export type Problem = 'missing' | 'macos' | 'denied' | 'busy' | 'ended' | 'failed';
export class NoComments extends Error {
  constructor(
    readonly why: Problem,
    detail = why as string,
    /** What the user had written, and must not lose. */
    readonly unsent?: string,
  ) {
    super(detail);
  }
}

/** Undefined for a line that isn't one of its messages. */
export function heardFrom(line: string): FromHelper | undefined {
  let m: Record<string, unknown>;
  try {
    m = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  if (!m || typeof m !== 'object') return undefined;
  if (m.event !== 'done') return typeof m.event === 'string' ? (m as FromHelper) : undefined;
  const comments = wholeComments(m);
  if (!comments) return { event: 'error', id: m.id as number, code: 'no_comments', message: 'the helper sent something else' };
  return { event: 'done', id: m.id as number, ...comments };
}

/** One start of native/screen-comments. It ends when its input closes, so nothing stays on the screen after the app. */
export class CommentHelper {
  private readonly proc: ChildProcessByStdio<Writable, Readable, Readable>;
  /** It has ended, or never began. */
  onEnd: () => void = () => {};
  isOver = false;

  /** Undefined where there is none: only a build on a Mac has it. */
  static command(): string[] | undefined {
    const file = shipped('dist', 'screen-comments');
    return fs.existsSync(file) ? [file] : undefined;
  }

  constructor([bin, ...args]: string[], heard: (event: FromHelper) => void, debug: (text: string) => void = () => {}) {
    this.proc = spawn(bin, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    this.proc.stdin.on('error', () => {}); // it ended; 'close' follows
    this.proc.stderr.on('data', (d: Buffer) => debug(`screen-comments: ${d.toString().trim()}`));
    createInterface({ input: this.proc.stdout }).on('line', (line) => {
      const event = heardFrom(line);
      if (event && !this.isOver) heard(event);
    });
    const over = () => {
      if (this.isOver) return;
      this.isOver = true;
      this.onEnd();
    };
    this.proc.on('error', over);
    this.proc.on('close', over);
  }

  send(message: ToHelper): void {
    if (!this.isOver) this.proc.stdin.write(`${JSON.stringify(message)}\n`);
  }

  end(): void {
    this.isOver = true;
    this.proc.stdin.end();
  }
}

/** Only one overlay of all windows holds it. */
function lockFile(): string {
  const lock = sharedDir('live', 'comments.lock');
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  return lock;
}

/** A helper that ends by itself while something is shared is started again, but not without end. */
const AGAIN_MS = 1000;
const MOST_STARTS = 3;
/** One that worked for so long is no reason to give up. */
export const WORKED_MS = 60_000;

export interface LiveOptions {
  /** Without one, nothing is shared, and the helper only freezes the screen. */
  target?: Pick<ShareTarget, 'kind' | 'id'>;
  chat: string;
  texts: Partial<OverlayTexts>;
  /** The user can begin. */
  ready(): void;
  said(comments: ScreenComments): void;
  /** Why the user can't comment, or not on what is there now. */
  failed(problem: NoComments): void;
  debug?(text: string): void;
  command?: string[];
  /** Instead of `WORKED_MS`, for the tests. */
  worked?: number;
  /** Instead of `ANSWERS_MS`, for the tests. */
  answers?: number;
}

export interface LiveComments {
  /** Freezes the screen, to comment on it. Done when the frozen screen is there. Fails with `NoComments`. */
  freeze(): Promise<void>;
  /** The chat has another title, which the box shows. */
  name(chat: string): void;
  /** `now`: also if the user is writing, and this gives back what they had written. Otherwise they can finish that. */
  end(now?: boolean): string | undefined;
}

/** The helper gives back what is about sharing with the one id, and what is about freezing with the other. */
const SHARING = 1;
const FREEZING = 2;

/** Lets the user comment on what they share, for as long as they do, and on a frozen picture of their screen. Undefined where there is no helper. */
export function commentLive(o: LiveOptions): LiveComments | undefined {
  const command = o.command ?? CommentHelper.command();
  if (!command) return undefined;
  const { target } = o;
  let isEnding = false;
  let isReady = false;
  let starts = 0;
  let { chat } = o;
  /** What would be lost if the helper ended now. */
  let draft: string | undefined;
  let again: NodeJS.Timeout | undefined;
  /** The `freeze()` that the frozen screen hasn't come for yet. */
  let wanted: { done(): void; fail(problem: NoComments): void } | undefined;
  /** The helper has answered a `freeze` before. */
  let hasAnswered = false;
  let helper: CommentHelper | undefined;
  /** Each kind of problem is said once. */
  const told = new Set<string>();
  const failed = (problem: NoComments) => {
    o.debug?.(`Comments on the screen: ${problem.message}`);
    if (!problem.unsent && told.has(problem.why)) return;
    told.add(problem.why);
    o.failed(problem);
  };
  const problem = (e: { code: string; message?: string; unsent?: string }) => {
    const why = e.code === 'macos' || e.code === 'busy' ? e.code : e.code === 'screen-recording' ? 'denied' : 'failed';
    return new NoComments(why, e.message || e.code, e.unsent);
  };
  const freezeNow = () => helper?.send({ cmd: 'freeze', id: FREEZING, chat, texts: o.texts, lock: lockFile() });
  const heard = (e: FromHelper) => {
    if ('id' in e && e.id !== undefined && e.id !== SHARING && e.id !== FREEZING) return;
    switch (e.event) {
      case 'state': {
        // Only asked of one that shares nothing, and so has nothing that it could lose.
        const why = e.problems.includes('macos') ? 'macos' : e.problems.includes('screen-recording') ? 'denied' : undefined;
        if (e.version === VERSION && !why) return freezeNow();
        helper?.end();
        return wanted?.fail(new NoComments(why ?? 'failed', why ?? 'the helper is from another version'));
      }
      case 'live':
        if (!isReady) o.ready();
        isReady = true;
        return;
      case 'frozen':
        hasAnswered = true;
        return wanted?.done();
      case 'draft':
        return void (draft = e.unsent);
      case 'done': {
        const { event: _, id: __, ...comments } = e;
        draft = undefined;
        return o.said(comments);
      }
      case 'error':
        // The user has it back now. They may be writing the next one already.
        if (draft === e.unsent) draft = undefined;
        if (!wanted || e.id === SHARING) return failed(problem(e));
        hasAnswered = true;
        return wanted.fail(problem(e));
      case 'cancelled':
        helper?.end();
        // It had nothing left when this was asked for, so another one has to do it.
        if (wanted && hasAnswered) start();
    }
  };
  const start = () => {
    clearTimeout(again);
    starts++;
    hasAnswered = false;
    const began = Date.now();
    const it = new CommentHelper(command, heard, o.debug);
    it.onEnd = () => {
      const unsent = draft;
      draft = undefined;
      if (wanted) wanted.fail(new NoComments('failed', 'the helper ended', unsent));
      else if (unsent) failed(new NoComments('failed', 'the helper ended', unsent));
      if (isEnding || !target) return;
      if (Date.now() - began > (o.worked ?? WORKED_MS)) starts = 0;
      if (starts >= MOST_STARTS) return failed(new NoComments('ended', 'the helper ends again and again'));
      again = setTimeout(start, AGAIN_MS);
    };
    helper = it;
    if (!target) return it.send({ cmd: 'check' });
    it.send({ cmd: 'live', id: SHARING, chat, texts: o.texts, lock: lockFile(), ...(target.kind === 'window' ? { window: target.id } : { display: target.id }) });
  };
  if (target) start();
  return {
    freeze() {
      if (wanted) return Promise.reject(new NoComments('busy'));
      return new Promise((resolve, reject) => {
        const over = () => {
          clearTimeout(timer);
          wanted = undefined;
        };
        const timer = setTimeout(() => {
          if (!target && !draft) helper?.end();
          wanted?.fail(new NoComments('failed', 'it took too long'));
        }, o.answers ?? ANSWERS_MS);
        wanted = { done: () => (over(), resolve()), fail: (why) => (over(), reject(why)) };
        if (!helper || helper.isOver) {
          start();
          // One without anything shared is asked to check first.
          if (target) freezeNow();
        } else freezeNow();
      });
    },
    name(now) {
      if (now === chat) return;
      chat = now;
      helper?.send({ cmd: 'chat', id: target ? SHARING : FREEZING, chat });
    },
    end(now) {
      isEnding = true;
      clearTimeout(again);
      // One that only froze the screen stays until the user is done with it.
      if (!now) return void (target && helper?.send({ cmd: 'cancel', id: SHARING }));
      helper?.end();
      // Nobody is there any more to be told.
      wanted?.done();
      const unsent = draft;
      draft = undefined;
      return unsent;
    },
  };
}
