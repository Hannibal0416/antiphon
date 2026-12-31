import type { PanelCommand, PanelEvent } from '@antiphon/shared/panel/messages';
import type { PhoneRunView } from '@antiphon/shared/phone/messages';

/** Raise it when a window that was not reloaded after an update couldn't take part any more. */
export const DOOR_VERSION = 3;

/** Said to whoever speaks another version, also to who wants what this one doesn't know yet. */
export const OTHER_VERSION = 'it has another version of Antiphon. Restart both apps after an update';

/** What the chat works on, and with whom. */
export interface ChatNow {
  agent: string;
  /** Missing = nothing was said yet. */
  session?: string;
  cwd?: string;
  /** The file of the workflow that is the team. */
  team?: string;
}

/** An edit that an agent asks about. Both windows are on one Mac, so each can work out how the file would look. */
export interface AskedEdit {
  id: number;
  tool: string;
  input: Record<string, unknown>;
  cwd: string;
}

export interface FileToAdd {
  path: string;
  lines?: [number, number];
  label?: string;
}

/** `soon`: the chat is just closing, so another window can open its conversation in a moment. */
export interface Refusal {
  why: string;
  soon?: boolean;
}

/** What a phone wants from a window, apart from its chats. The window with the door passes it on, see `phone/`. */
export type PhoneWish =
  /** A new chat. Gives back its id. */
  | { do: 'new' }
  /** Goes on with a run. Gives back what was done, for the user. */
  | { do: 'resume'; run: string };

/** What another window wants from this one, apart from its chats. */
export type Wish =
  | PhoneWish
  /** The user pressed the shortcut for comments on the screen, and was in this window last. Never from a phone. */
  | { do: 'comment' };

/** From the window that runs a chat to one that also shows it. */
export type FromRunner =
  /** The whole page of a run for a phone, again after each change. */
  | { type: 'run'; view: PhoneRunView; edit?: AskedEdit }
  | ({ type: 'chat' } & ChatNow)
  | { type: 'event'; event: PanelEvent }
  /** Comes just before the question about it. */
  | ({ type: 'edit' } & AskedEdit)
  /** The command with this number arrived. `error`: why it wasn't done, in words for the user. */
  | { type: 'took'; n: number; error?: string }
  /** Something to ask or show in front of the user, who is at the other window. See `asking.ts`. */
  | { type: 'call'; id: number; name: string; args: unknown[] }
  /** The work that call was about is done. */
  | { type: 'done'; id: number }
  /** To a wish, which was the only message. */
  | { type: 'wish'; value?: string; error?: string }
  /** It can't be shown there. */
  | ({ type: 'no' } & Refusal);

/** From the window that also shows a chat to the one that runs it. */
export type FromWatcher =
  /** The first message: which version it speaks, which app it is, and which chat it wants. */
  /** `phone`: it is for the user's phone, which may do less. `app` is its name then. */
  | { type: 'watch'; version: number; app: string; chat: string; phone?: true }
  /** Also a first message: the door for phones wants to show a run. An older window refuses it, like anything it doesn't know. */
  | { type: 'watchRun'; version: number; run: string }
  /** Also a first message, in place of those. */
  | { type: 'wish'; version: number; wish: Wish; key: string }
  /**
   * `input`: how the user changed an edit before allowing it. `key`: a phone can lose the answer and send it again, so what
   * has this key is done once. `mayAllow`: that phone may allow commands.
   */
  | { type: 'do'; n: number; command: PanelCommand; input?: Record<string, unknown>; key?: string; mayAllow?: boolean }
  /** Files for the next message, which the user chose at this window. */
  | { type: 'attach'; items: FileToAdd[] }
  | { type: 'answer'; id: number; answer?: unknown }
  /** The user went to this line of a list. */
  | { type: 'at'; id: number; line: number }
  /** The user stopped the work of this call. */
  | { type: 'stop'; id: number };
