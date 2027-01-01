import type { EngineCommand, EngineEvent, LaptopPlaces } from '@antiphon/shared/desk/messages';
import type { KeptChat } from '@antiphon/shared/panel/messages';
import type { Made } from '../design/describe';

/**
 * What the desktop apps of two laptops say to each other. The user sits at one of them, and uses projects of the other. There, each
 * project has an engine as any other does, and its messages go over as they are. So both need the same version of Antiphon.
 */

/** Raise it when two apps of the same version, as while you work on Antiphon, couldn't understand each other any more. */
export const LAPTOP_VERSION = 5;

/** So long two apps whose versions don't fit stay connected, so that the user can have the other one start again. */
export const OLD_MS = 60_000;

/** Said first by both sides. Never change what is in it: an older app has to understand a newer one so far. */
export interface Hello {
  /** The version of the app, such as "1.4.0". */
  app: string;
  version: number;
  /** As its user calls it. */
  mac: string;
  /** A newer version is loaded there, and used once the app starts again. */
  waits?: string;
}

/** The messages of an engine can change with each version, and nobody would notice at once. */
export const fits = (ours: Hello, theirs: Hello | undefined): boolean => theirs?.app === ours.app && theirs.version === ours.version;

/** Who knocks says in a header what they are called there, and a random number. This is the answer: a number of this side, and both signed. */
export interface Opened {
  nonce: string;
  proof: string;
}

/** The first line of the one who knocked. `line` and `last` = what it goes on with, and how far it got. */
export interface First {
  proof: string;
  hello: Hello;
  line?: string;
  last?: number;
}
/** And the answer. Without `line`, the versions don't fit. */
export interface FirstBack {
  hello: Hello;
  line?: string;
  last?: number;
  /** Nothing is left of the line that it wanted to go on with. */
  isNew?: boolean;
}
/** The only thing that an app of another version does: it starts again with the one that it has loaded. */
export interface StartAgain {
  startAgain: true;
}

/** A question to the other laptop, for the app itself and not for an engine there. */
export interface LaptopCalls {
  /** What can be opened there. */
  places(o: object): LaptopPlaces;
  /** The folders that begin like this path, for someone who types it. */
  folders(o: { path: string }): { folders: string[] };
  /** What is known about a folder before it is opened. */
  look(o: { folder: string }): LookedAt;
  /** The user said yes to this folder. */
  trust(o: { folder: string }): void;
  /** The folder is made if it isn't there. */
  make(o: { name: string }): { folder: string };
  /** Where a part of a page is written, in the files of an open project there. See `sourceOf()`. */
  source(o: { folder: string; page: string; places: Made['places'] }): string | undefined;
}

export interface LookedAt {
  /** As it is on the disk there. */
  folder: string;
  /** The user said before that they trust it, or nothing is in it. */
  isTrusted: boolean;
  /** What in it could run by itself, such as "2 hooks". */
  brings: string[];
}

/** What the user's own laptop says about them, for an engine on another one. */
export interface OfUser {
  /** Those settings that are about the user and not about a computer. */
  settings: Record<string, unknown>;
  /** Of their Mac, such as "en". */
  language: string;
}

/** From the laptop that the user sits at. A project goes by its folder on the other one. */
export type ToLaptop =
  | { type: 'ask'; id: number; what: keyof LaptopCalls; with: object }
  /** Shows this project from here on. If its engine runs, that one goes on and says all of it again. */
  | { type: 'open'; folder: string; chats: KeptChat[]; firstSinger: number; of: OfUser }
  | { type: 'engine'; folder: string; command: EngineCommand }
  /** These are all that it has open. Others can be left from a time when nobody heard that they were closed. */
  | { type: 'all'; folders: string[] }
  /** The user closed it. What works in it stops, as in any project that is closed. */
  | { type: 'close'; folder: string };

/** From the laptop with the projects. */
export type FromLaptop = { type: 'answer'; id: number; value?: unknown; error?: string } | { type: 'engine'; folder: string; event: EngineEvent } | { type: 'ended'; folder: string; why: string };
