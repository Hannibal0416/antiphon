import type { DiffRow } from '../desk/messages';
import type { PanelCommand, PanelEvent } from '../panel/messages';

/** Raise it when a page that the phone still has open couldn't talk to the Mac any more. It loads itself again then. */
export const PHONE_VERSION = 1;

/** A chat that is open on the Mac. `window` and `chat` count only while that window is open, `session` also in another one. */
export interface PhoneChat {
  window: string;
  chat: string;
  session?: string;
  title: string;
  agent: string;
  model: string;
  /** It waits for the user, or works. */
  state: 'you' | 'live' | '';
}

export interface PhoneRun {
  window: string;
  id: string;
  workflow: string;
  title: string;
  state: string;
  /** The titles of its steps and the one it is at, while it works. */
  steps?: string[];
  at?: number;
}

/** A folder that is open on the Mac, in one window or several. */
export interface PhoneProject {
  name: string;
  /** Such as "~/workspace/shop". */
  folder: string;
  /** Where a new chat goes. */
  window: string;
  /** Such as "VS Code". */
  app: string;
  chats: PhoneChat[];
  runs: PhoneRun[];
}

export type ChatRef = Pick<PhoneChat, 'window' | 'chat'>;

/** An edit that is asked about, for the phone to show. */
export interface PhoneEdit {
  /** Of the question. */
  id: number;
  /** Below the folder of the chat, if it is there. */
  file: string;
  rows: DiffRow[];
  /** There is more, which only the Mac shows. */
  isCut?: true;
}

/** From the Mac to the phone, each with its number. */
export type ToPhone =
  /** All of it begins here: what the page has from before counts no more. */
  | { type: 'hello'; /** Its name, for going on with it. */ line: string; version: number; mac: string; device: string; mayAllow: boolean }
  | { type: 'may'; mayAllow: boolean }
  | { type: 'list'; projects: PhoneProject[] }
  /** The chat is open, and its events follow, first all of before. */
  | { type: 'open'; chat: ChatRef; agent: string; session?: string }
  | { type: 'event'; chat: ChatRef; event: PanelEvent }
  | { type: 'edit'; chat: ChatRef; edit: PhoneEdit }
  /** It can't be shown, or not any more. `soon`: it is just moving to another window, so it can be there in a moment. */
  | { type: 'closed'; chat: ChatRef; why: string; soon?: boolean }
  /** The user took this phone off the list on the Mac. */
  | { type: 'removed' };

/** From the phone to the Mac. */
export type FromPhone =
  | { type: 'open'; chat: ChatRef }
  | { type: 'leave'; chat: ChatRef }
  /** The answer comes once it has arrived in the chat. */
  | { type: 'do'; chat: ChatRef; command: PanelCommand }
  /** Gives back a `ChatRef`. */
  | { type: 'newChat'; window: string }
  /** The folder is made if it isn't there. Gives back a `ChatRef` once it is open, which can take a minute. */
  | { type: 'newProject'; name: string }
  /** Gives back what was done, for the user. */
  | { type: 'resume'; window: string; run: string };
