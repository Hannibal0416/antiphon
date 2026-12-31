import type { AskView } from '../agents/common/asks';
import type { DiffRow } from '../desk/messages';
import type { PanelCommand, PanelEvent } from '../panel/messages';
import type { RunState } from '../runs/api';

/** Raise it when a page that the phone still has open couldn't talk to the Mac any more. It loads itself again then. */
export const PHONE_VERSION = 2;

/** Why a message to a run isn't sent while it asks something. The phone's page knows it by these words. */
export const ASKS_FIRST = 'It asks something. Answer that first.';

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
  /** A question or permission of it is open, also in its chat, or it waits for something else of the user. */
  waits?: true;
  /** It runs in this chat. */
  chat?: ChatRef;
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

export interface RunRef {
  window: string;
  run: string;
}

/** What a message is about, where it can be either. */
export type Watched = { chat: ChatRef; run?: never } | { run: RunRef; chat?: never };

/** The page of a run. */
export interface PhoneRunView {
  workflow: string;
  title: string;
  state: RunState;
  /** `missing`: agents of it were stopped, and nobody did their work. */
  steps: { title: string; state: 'done' | 'now' | 'skipped' | 'missing' | '' }[];
  /** Those that work now, each with what it does, where that is known. */
  agents: { name: string; title: string; now?: string }[];
  /** Why work is missing. */
  lost?: string;
  problem?: string;
  /** What the lead said last, or its summary at the end. */
  said?: string;
  /** What a run in the background asks. One in a chat asks there. */
  ask?: AskView;
  /** It runs in this chat. */
  chat?: ChatRef;
}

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

/** Where the service of a phone's browser takes alerts for it, and what they are encrypted with. */
export interface PushAddress {
  endpoint: string;
  key: string;
  secret: string;
}

/** A chat, wherever it is open by now. */
export type AlertChat = ChatRef & Pick<PhoneChat, 'session'>;

/** What the phone shows while the page is closed, too. */
export interface PhoneAlert {
  title: string;
  body: string;
  /** A tap opens it. */
  chat?: AlertChat;
  /** A tap opens its page: a run that has no chat. */
  run?: RunRef;
  /** A newer one about the same takes its place. */
  tag: string;
}

export interface PhoneAlerts {
  /** What a browser is told, so that it takes them only from this Mac. */
  key: string;
  /** Where they go for this phone, as the Mac has it. */
  to?: string;
}

/** From the Mac to the phone, each with its number. */
export type ToPhone =
  /** All of it begins here: what the page has from before counts no more. */
  | { type: 'hello'; /** Its name, for going on with it. */ line: string; version: number; mac: string; device: string; mayAllow: boolean; alerts: PhoneAlerts }
  /** What the user changed on the Mac. */
  | { type: 'may'; mayAllow: boolean; alerts: PhoneAlerts }
  | { type: 'list'; projects: PhoneProject[] }
  /** The chat is open, and its events follow, first all of before. */
  | { type: 'open'; chat: ChatRef; agent: string; session?: string }
  | { type: 'event'; chat: ChatRef; event: PanelEvent }
  | { type: 'edit'; chat: ChatRef; edit: PhoneEdit }
  /** The whole page of a run, again after each change. */
  | { type: 'run'; run: RunRef; view: PhoneRunView; edit?: PhoneEdit }
  /** It can't be shown, or not any more. `soon`: it is just moving to another window, so it can be there in a moment. */
  | ({ type: 'closed'; why: string; soon?: boolean } & Watched)
  /** The user took this phone off the list on the Mac. */
  | { type: 'removed' };

/** From the phone to the Mac. */
export type FromPhone =
  | ({ type: 'open' } & Watched)
  | ({ type: 'leave' } & Watched)
  /** The answer comes once it has arrived in the chat, or the run has taken it. */
  | ({ type: 'do'; command: PanelCommand } & Watched)
  /** Gives back a `ChatRef`. */
  | { type: 'newChat'; window: string }
  /** The folder is made if it isn't there. Gives back a `ChatRef` once it is open, which can take a minute. */
  | { type: 'newProject'; name: string }
  /** Gives back what was done, for the user. */
  | { type: 'resume'; window: string; run: string }
  /** Where it takes alerts from now on. Null for nowhere. */
  | { type: 'alerts'; to: PushAddress | null; /** The user has just turned them on, so the first one comes at once. */ isNew?: boolean }
  /** What the user has in front now, so that no alert is about that: the list, a chat or a run. Null for nothing of it. */
  | { type: 'sees'; what: 'list' | ChatRef | RunRef | null };
