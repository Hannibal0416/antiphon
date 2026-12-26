/** Where people write to each other, and what works with one works with all: the inbox, assistants, answers, and the questions of workflows. */
export type MessengerId = 'slack' | 'discord' | 'telegram';
export const MESSENGERS: Record<MessengerId, string> = { slack: 'Slack', discord: 'Discord', telegram: 'Telegram' };

const CHANNEL: Record<MessengerId, RegExp> = { slack: /^[CG][A-Z0-9]+$/, discord: /^\d{15,22}$/, telegram: /^-?\d{1,20}$/ };
/** Also false for a messenger that is not known. */
export const isChannel = (on: string, id: unknown): boolean => Object.hasOwn(CHANNEL, on) && typeof id === 'string' && CHANNEL[on as MessengerId].test(id);

/** Of one message. Nobody writes more by hand. */
export const MAX_TEXT = 8000;

/** Only Telegram has chats with a name instead of channels. */
export const channelName = (on: MessengerId, name: string): string => (on === 'telegram' ? name : `#${name}`);

export interface Channel {
  id: string;
  /** Without the "#". */
  name: string;
}
export interface Person {
  id: string;
  name: string;
}

/** What someone wrote in a channel. */
export interface Message {
  id: string;
  /** Where an answer belongs, if that is not the message itself. */
  thread?: string;
  text: string;
  /** What came with it, for one without a text. */
  file?: string;
  /** It was a voice message, so words can be wrong. */
  spoken?: boolean;
  author: string;
  /** An app wrote it, not a person. */
  app?: boolean;
  /** The author belongs to the user's team. Each messenger has its own rule for that, which the page tells. */
  trusted: boolean;
  /** Empty if there is no address for it. */
  url: string;
  /** The messenger's id of the author, so that only the chosen person's messages count where that matters. */
  authorId?: string;
  /** The bot's message that this replies to, when replies were asked for. */
  replyTo?: string;
  /** The first line of the bot's message that this replies to, so that a reply to a run's message can be told apart. */
  replyToLine?: string;
  /** ISO time */
  at: string;
}

export interface ReadOptions {
  /** ISO time; older ones are not news. */
  from: string;
  /** How far it was read. */
  cursor?: string;
  /** Only messages with this text, in small or capital letters; empty = all. */
  word: string;
  /** So many of those from before come too. */
  latest?: number;
  /** Telegram only: replies to the bot's messages come too, with `replyTo`. Otherwise they are left out, as they answer workflows. */
  replies?: boolean;
}

/** What a person answered. */
export interface Reply {
  text: string;
  /** It was a voice message, so words can be wrong. */
  spoken?: boolean;
  /** Why that could not be understood. The text is empty then. */
  problem?: string;
  /** It was not a reply but a message that began with this start of the run's id, which is not part of `text`. */
  tagged?: string;
  /** It was neither a reply nor began with an id: a plain message, which counts only when one question waits in the chat. */
  plain?: boolean;
}

/** Fewer letters of a run's id could fit several runs that wait in the same chat. */
export const MIN_TAG = 4;

/**
 * A message that begins with the start of a run's id, such as "1a2b yes", is an answer to that run without being a reply.
 * Returns the letters that were written and the answer after them, or nothing if it doesn't begin with the id.
 * Only written words count: a voice message could hear the wrong letters.
 */
export function taggedBy(text: string, tag: string): { tagged: string; text: string } | undefined {
  const m = /^\s*\[?#?([0-9a-f]+)\]?(?:[\s:,.;\-–—]+|$)([\s\S]*)$/i.exec(text);
  if (!m || m[1].length < MIN_TAG || !tag.toLowerCase().startsWith(m[1].toLowerCase())) return undefined;
  const rest = m[2].trim();
  return rest ? { tagged: m[1].toLowerCase(), text: rest } : undefined;
}

/** What Antiphon needs of a messenger. Everything else that one can do stays in its own class. */
export interface Messenger {
  /** New messages of a channel, the oldest first. Neither answers in threads nor what Antiphon posted itself. */
  read(channel: string, o: ReadOptions): Promise<{ messages: Message[]; cursor?: string }>;
  /**
   * Answers a message, or in its thread, with exactly this text. A name or "@everyone" in it notifies nobody.
   * `aloud`: also as a voice message.
   */
  reply(channel: string, message: string, text: string, aloud?: boolean): Promise<void>;
  /** The ones that the app can see. */
  channels(): Promise<Channel[]>;
  /** Who can be chosen to answer there. */
  members(channel: string): Promise<Person[]>;
  /** Posts a text with Markdown, and says which message it is. That also names its thread. `to` is notified, and nobody else. `aloud` is what a voice message with it says. */
  post(channel: string, text: string, o?: { thread?: string; to?: string; aloud?: string }): Promise<string>;
  /** Posts a JPEG file with a text below it, which is part of the same message where that is possible. */
  postPicture(channel: string, file: string, text: string): Promise<void>;
  /**
   * What this person wrote first in the thread after a message. Nothing that an app wrote for them.
   * `tag`: the short id of the run that asks. Then a message of theirs in the channel itself, after that message and
   * not in any thread, also counts if it begins with the start of it (see `taggedBy`), so that they need not find the
   * question to reply to. A reply in the thread comes first.
   * `plain`: only one question waits in this chat, in all windows, so a written message of theirs in the channel after
   * that message counts too, without a reply or an id.
   */
  replyBy(person: string, channel: string, thread: string, after: string, tag?: string, plain?: boolean): Promise<Reply | undefined>;
}

/** It may have been posted, so it must not be tried again by itself. */
export class MaybePosted extends Error {}

/** What is kept, in VS Code's secret storage. */
export interface Account {
  token: string;
  /** What it is connected to, to show it. */
  team: string;
}

/** One account for all projects. */
export interface MessengerAccount {
  account(): Promise<Account | undefined>;
  /** Throws if the token is not accepted. */
  signIn(token: string): Promise<void>;
  signOut(): Promise<void>;
  /** Throws if it is not connected. */
  api(): Promise<Messenger>;
  /** Where a new app is made. */
  newApp(): string;
  /** Where the app is let into a place, or its chat is opened, if that is a page of its own. */
  invite?(): Promise<string>;
}

export interface MessengersApi {
  /** Opens the page for a new app. */
  'messengers.newApp'(p: { on: MessengerId }): void;
  /** The token is kept in VS Code's secret storage, and never sent back. */
  'messengers.connect'(p: { on: MessengerId; token: string }): void;
  'messengers.disconnect'(p: { on: MessengerId }): void;
  /** Opens the page that lets the app into a server, or its chat. */
  'messengers.invite'(p: { on: MessengerId }): void;
  'messengers.channels'(p: { on: MessengerId }): Channel[];
  'messengers.members'(p: { on: MessengerId; channel: string }): Person[];
}

/** Posts one after the other, and says which messages they are. */
export async function postParts(parts: string[], post: (part: string, i: number) => Promise<string>): Promise<string[]> {
  const ids: string[] = [];
  for (const [i, part] of parts.entries()) {
    try {
      ids.push(await post(part, i));
    } catch (err) {
      throw ids.length && !(err instanceof MaybePosted) ? new MaybePosted(`Only a part of it was posted. ${(err as Error).message}`) : err;
    }
  }
  return ids;
}

/** For a messenger that takes no longer ones. Cut at the end of a line if possible, or of a word. */
export function partsOf(text: string, max: number): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > max) {
    const start = rest.slice(0, max);
    const at = [start.lastIndexOf('\n'), start.lastIndexOf(' ')].find((i) => i > max / 2) ?? max;
    parts.push(rest.slice(0, at));
    rest = rest.slice(at).trimStart();
  }
  return [...parts, rest];
}
