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
const VERSION = 2;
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

/** Lets the user comment on a frozen picture of their screen. Undefined if they threw the comments away. Fails with `NoComments`. */
export function askForComments(o: { chat: string; texts: Partial<OverlayTexts>; debug?(text: string): void; command?: string[] }): Promise<ScreenComments | undefined> {
  const command = o.command ?? CommentHelper.command();
  if (!command) return Promise.reject(new NoComments('missing'));
  const lock = lockFile();
  const id = 1;
  /** What would be lost if the helper ended now. */
  let draft: string | undefined;
  return new Promise((resolve, reject) => {
    const finish = (work: () => void) => {
      clearTimeout(timer);
      helper.end();
      work();
    };
    const fail = (why: Problem, detail?: string, unsent?: string) => finish(() => reject(new NoComments(why, detail, unsent)));
    const timer = setTimeout(() => fail('failed', 'it took too long'), ANSWERS_MS);
    const helper = new CommentHelper(
      command,
      (e) => {
        switch (e.event) {
          case 'state':
            if (e.version !== VERSION) return fail('failed', 'the helper is from another version');
            if (e.problems.includes('macos')) return fail('macos');
            if (e.problems.includes('screen-recording')) return fail('denied');
            return helper.send({ cmd: 'freeze', id, chat: o.chat, texts: o.texts, lock });
          case 'frozen':
            // From here on, it is up to the user.
            return clearTimeout(timer);
          case 'draft':
            return void (draft = e.unsent);
          case 'done': {
            const { event: _, id: from, ...comments } = e;
            return from === id ? finish(() => resolve(comments)) : undefined;
          }
          case 'cancelled':
            return e.id === id ? finish(() => resolve(undefined)) : undefined;
          case 'error':
            if (e.id !== undefined && e.id !== id) return;
            if (e.code === 'macos' || e.code === 'busy') return fail(e.code);
            return e.code === 'screen-recording' ? fail('denied') : fail('failed', e.message || e.code, e.unsent);
        }
      },
      o.debug,
    );
    helper.onEnd = () => {
      clearTimeout(timer);
      reject(new NoComments('failed', 'the helper ended', draft));
    };
    helper.send({ cmd: 'check' });
  });
}

/** A helper that ends by itself while something is shared is started again, but not without end. */
const AGAIN_MS = 1000;
const MOST_STARTS = 3;
/** One that worked for so long is no reason to give up. */
export const WORKED_MS = 60_000;

export interface LiveOptions {
  target: Pick<ShareTarget, 'kind' | 'id'>;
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
}

export interface LiveComments {
  /** The chat has another title, which the box shows. */
  name(chat: string): void;
  /** `now`: also if the user is writing, and this gives back what they had written. Otherwise they can finish that. */
  end(now?: boolean): string | undefined;
}

/** Lets the user comment on what they share, for as long as they do. Undefined where there is no helper. */
export function commentLive(o: LiveOptions): LiveComments | undefined {
  const command = o.command ?? CommentHelper.command();
  if (!command) return undefined;
  const id = 1;
  let isEnding = false;
  let isReady = false;
  let starts = 0;
  let { chat } = o;
  /** What would be lost if the helper ended now. */
  let draft: string | undefined;
  let again: NodeJS.Timeout | undefined;
  /** Each kind of problem is said once. */
  const told = new Set<string>();
  const failed = (problem: NoComments) => {
    o.debug?.(`Comments on what is shared: ${problem.message}`);
    if (!problem.unsent && told.has(problem.why)) return;
    told.add(problem.why);
    o.failed(problem);
  };
  const heard = (e: FromHelper) => {
    if ('id' in e && e.id !== id) return;
    switch (e.event) {
      case 'live':
        if (!isReady) o.ready();
        isReady = true;
        return;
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
        return failed(new NoComments(e.code === 'macos' ? 'macos' : e.code === 'screen-recording' ? 'denied' : 'failed', e.message || e.code, e.unsent));
      case 'cancelled':
        return helper.end();
    }
  };
  const start = (): CommentHelper => {
    starts++;
    const began = Date.now();
    const it = new CommentHelper(command, heard, o.debug);
    it.onEnd = () => {
      if (draft) failed(new NoComments('failed', 'the helper ended', draft));
      draft = undefined;
      if (isEnding) return;
      if (Date.now() - began > (o.worked ?? WORKED_MS)) starts = 0;
      if (starts >= MOST_STARTS) return failed(new NoComments('ended', 'the helper ends again and again'));
      again = setTimeout(() => (helper = start()), AGAIN_MS);
    };
    it.send({ cmd: 'live', id, chat, texts: o.texts, lock: lockFile(), ...(o.target.kind === 'window' ? { window: o.target.id } : { display: o.target.id }) });
    return it;
  };
  let helper = start();
  return {
    name(now) {
      if (now === chat) return;
      chat = now;
      helper.send({ cmd: 'chat', id, chat });
    },
    end(now) {
      isEnding = true;
      clearTimeout(again);
      if (!now) return void helper.send({ cmd: 'cancel', id });
      helper.end();
      const unsent = draft;
      draft = undefined;
      return unsent;
    },
  };
}
