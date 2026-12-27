import * as fs from 'node:fs';
import * as path from 'node:path';
import type { MessengerId } from '@antiphon/shared/messengers/api';
import { createWhole, readJson } from '../live/files';

/** So many versions stay. A window that was stopped for longer than that could create a number again that was deleted. */
const KEPT_VERSIONS = 50;
/** More would mean that something is wrong with the folder. */
const MAX_TRIES = 50;

/** Where an answer goes: the remote chat that the message came from. */
export interface From {
  on: MessengerId;
  channel: string;
  /** The person who wrote it, the only one whose words count there. */
  person: string;
}

/** What a window is asked to do for the remote chat. */
export type Letter =
  /**
   * `reopen`: the chat is not open in that window, as after a reload, so its conversation is opened there again.
   * `spoken`: it was a voice message, which can hear a wrong word, so as an answer to a question it has to be confirmed.
   */
  | { kind: 'say'; chat: string; text: string; from: From; reopen?: Reopen; spoken?: boolean }
  /** `asked`: the user wrote /newchat or /newcode. Otherwise a message came and no chat was open. */
  | { kind: 'new'; from: From; asked?: boolean }
  /** Make this project, or find it, and open it in a window. That window then gets the letter as a `new` one. */
  | { kind: 'newcode'; project: string; from: From }
  | { kind: 'ask'; assistant: string; text: string; from: From; author: string }
  | { kind: 'resume'; run: string; with?: string; from: From }
  | { kind: 'schedule'; schedule: string; from: From }
  | { kind: 'screenshot'; from: From };

export interface Reopen {
  agent: string;
  session: string;
  cwd?: string;
  title: string;
}

/** A letter on its way. A window marks it as taken before it does anything with it, so nothing is done twice. */
export interface Sent {
  /** The message it came from. */
  id: string;
  window: string;
  letter: Letter;
  state: 'sent' | 'taken';
  at: number;
}

/** A chat in a list, by its number there. */
export interface Listed {
  window: string;
  chat: string;
  title: string;
  project: string;
  folder: string;
  /** What stays the same when VS Code is reloaded, once something was said in it. */
  session?: string;
  agent?: string;
  cwd?: string;
}

export interface ListedAssistant {
  window: string;
  name: string;
  project: string;
  folder: string;
}

/** Something the user wrote before it was clear who it is for, or before the chat for it was open. */
export interface Kept {
  id: string;
  text: string;
  author: string;
  at: number;
  spoken?: boolean;
  /** The message for which a chat is being opened, if it was written for that one. It goes there whatever is picked since. */
  opening?: string;
}

/** Something that still has to be posted. It is only crossed off after that, so a crash can say it twice but never lose it. */
export interface Tell {
  id: string;
  at: number;
  /** With a picture, the words below it. */
  text: string;
  /** Made when it is posted: what the workflows do then. */
  status?: boolean;
  /** A file that is deleted once it was posted. */
  picture?: string;
  tried?: number;
}

/** What all windows know about the remote chat. */
export interface Ledger {
  n: number;
  /** The chat and person this is about. Another one starts anew. */
  place?: string;
  from?: string;
  /** How far the remote chat was read. */
  cursor?: string;
  /** The last messages that were handled, in case a cursor is lost. */
  done: string[];
  /** The chat that messages go to. `opening`: the message for which a window opens one now. */
  pick?: Listed | { opening: string };
  /** The assistant that messages go to, before the chat. */
  with?: ListedAssistant;
  /** Only the user can pick now, also if only one chat is open. */
  ask?: boolean;
  /** When the user was last asked to pick, for what is kept. */
  askedAt?: number;
  kept: Kept[];
  letters: Sent[];
  tells: Tell[];
  list: Listed[];
  assistants: ListedAssistant[];
  /** The list that was shown last: a number alone picks from it. */
  choosing?: { what: 'chats' | 'assistants'; at: number };
}

/** What waits until the user picks a chat, and not for one that is being opened. */
export const loose = (l: Ledger): Kept[] => l.kept.filter((k) => !k.opening);

export const isOpening = (p: Ledger['pick']): p is { opening: string } => !!p && 'opening' in p;

/**
 * What all windows share about the remote chat, in one record. Nobody writes over it: whoever changes version 7 creates
 * version 8, which only one window can do, and the others look again. So two windows that act at once, as when a slow
 * one lost its lease, can't undo each other's work. docs/tla/RemoteChat.tla is a model of this, which was checked.
 */
export class LedgerFile {
  constructor(private readonly dir: string) {}

  read(): Ledger {
    return this.newest().ledger;
  }

  /** `top` is the highest number there is. A file that is broken counts for that, or no window could ever go on after it. */
  private newest(): { ledger: Ledger; top: number } {
    const numbers = this.numbers();
    for (const n of numbers) {
      const l = readJson<Ledger>(this.file(n));
      if (l && Array.isArray(l.letters)) return { ledger: { ...l, n }, top: numbers[0] };
    }
    return { ledger: empty(), top: numbers[0] ?? 0 };
  }

  /** `change` gets the newest version and may be called again. It returns the next one, or nothing if there is none to make. */
  change(change: (now: Ledger) => Ledger | undefined): Ledger {
    for (let tried = 0; tried < MAX_TRIES; tried++) {
      const { ledger: now, top } = this.newest();
      const next = change(now);
      if (!next) return now;
      // Not counted again: a version that came since must not be passed over.
      const n = top + 1;
      if (createWhole(this.file(n), { ...next, n })) {
        if ((this.numbers()[0] ?? n) >= n + KEPT_VERSIONS) {
          fs.rmSync(this.file(n), { force: true }); // it slept, and this is a number from long ago
          continue;
        }
        this.clean(n);
        return { ...next, n };
      }
    }
    throw new Error('the state of the remote chat could not be saved');
  }

  private clean(n: number): void {
    for (const old of this.numbers()) if (old <= n - KEPT_VERSIONS) fs.rmSync(this.file(old), { force: true });
  }

  /** The highest first. */
  private numbers(): number[] {
    try {
      return fs
        .readdirSync(this.dir)
        .flatMap((name) => /^ledger-(\d+)\.json$/.exec(name)?.[1] ?? [])
        .map(Number)
        .sort((a, b) => b - a);
    } catch {
      return [];
    }
  }

  private file(n: number): string {
    return path.join(this.dir, `ledger-${n}.json`);
  }
}

export const empty = (): Ledger => ({ n: 0, done: [], kept: [], letters: [], tells: [], list: [], assistants: [] });

/** The letters for this window, which are its own from now on. */
export function takeLetters(file: LedgerFile, window: string): Sent[] {
  const isMine = (s: Sent) => s.window === window && s.state === 'sent';
  if (!file.read().letters.some(isMine)) return [];
  let mine: Sent[] = [];
  file.change((l) => {
    mine = l.letters.filter(isMine);
    return mine.length ? { ...l, letters: l.letters.map((s) => (isMine(s) ? { ...s, state: 'taken' } : s)) } : undefined;
  });
  return mine;
}

/**
 * A window is done with a message: the user got its answer. Otherwise `tell` is what they still have to get. `chat` is
 * the one that answered: a new chat gets its lasting id only with its first message, and the pick must know that id
 * before a reload can come. If the message was to open a chat, that failed, and nothing may go on waiting for it.
 */
export function endLetters(file: LedgerFile, ids: string[], tell?: Omit<Tell, 'id' | 'at'>, chat?: Listed): void {
  file.change((l) => {
    const isNews = chat && l.pick && !isOpening(l.pick) && l.pick.window === chat.window && l.pick.chat === chat.chat && JSON.stringify(l.pick) !== JSON.stringify(chat);
    const isFailed = isOpening(l.pick) && ids.includes(l.pick.opening);
    if (!tell && !isNews && !isFailed && !l.letters.some((s) => ids.includes(s.id))) return undefined;
    return {
      ...l,
      ...(isNews && { pick: chat }),
      ...(isFailed && { pick: undefined, ask: true, askedAt: undefined }),
      letters: l.letters.filter((s) => !ids.includes(s.id)),
      tells: tell ? [...l.tells, { ...tell, id: `${ids[0] ?? 'x'}-answer-${l.n}`, at: Date.now() }] : l.tells,
    };
  });
}

/**
 * The new chat is open. What the user wrote for it goes there in the same step, so that no other pick can come between.
 * It is picked only if the user hasn't picked another one since. Undefined if nobody waited for it any more. Otherwise
 * how many messages went there, and whether the next one does too.
 */
export function openedChat(file: LedgerFile, id: string, chat: Listed): { sent: number; isPicked: boolean; isBehindAssistant: boolean } | undefined {
  let opened: ReturnType<typeof openedChat>;
  file.change((l) => {
    const own = l.letters.find((s) => s.id === id);
    opened = undefined;
    if (!own) return undefined;
    const isWanted = isOpening(l.pick) && l.pick.opening === id;
    const mine = l.kept.filter((k) => k.opening === id);
    opened = { sent: mine.length, isPicked: isWanted && !l.with, isBehindAssistant: isWanted && !!l.with };
    const { from } = own.letter;
    const letters = mine.map((k): Sent => ({
      id: k.id,
      window: chat.window,
      letter: { kind: 'say', chat: chat.chat, text: k.text, from, ...(k.spoken && { spoken: true }) },
      state: 'sent',
      at: Date.now(),
    }));
    return { ...l, letters: [...l.letters.filter((s) => s.id !== id), ...letters], kept: l.kept.filter((k) => !mine.includes(k)), ...(isWanted && { pick: chat }) };
  });
  return opened;
}

/**
 * The window `by` did its part and another one goes on. In one step, so that at any moment exactly one window has the
 * letter. If nobody waits for it any more, as when the remote chat was stopped meanwhile, nothing happens.
 */
export function passOn(file: LedgerFile, id: string, by: string, to: { window: string; letter: Letter }): void {
  const isIt = (s: Sent) => s.id === id && s.window === by && s.state === 'taken';
  file.change((l) => (l.letters.some(isIt) ? { ...l, letters: l.letters.map((s) => (isIt(s) ? { id, ...to, state: 'sent', at: Date.now() } : s)) } : undefined));
}
