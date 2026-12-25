/** Where workflows can ask their user outside VS Code. */
export type MessengerId = 'slack' | 'discord' | 'telegram';
export const MESSENGERS: Record<MessengerId, string> = { slack: 'Slack', discord: 'Discord', telegram: 'Telegram' };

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

/** What asking needs of a messenger. Everything else that one can do stays in its own class. */
export interface Messenger {
  /** The ones that the app can see. */
  channels(): Promise<Channel[]>;
  /** Who can be chosen to answer there. */
  members(channel: string): Promise<Person[]>;
  /** Posts a text with Markdown, and says which message it is. That also names its thread. `to` is notified, and nobody else. */
  post(channel: string, text: string, o?: { thread?: string; to?: string }): Promise<string>;
  /** What this person wrote first in the thread after a message. Nothing that an app wrote for them. */
  replyBy(person: string, channel: string, thread: string, after: string): Promise<string | undefined>;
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
