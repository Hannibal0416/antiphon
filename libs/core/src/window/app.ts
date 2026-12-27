import type { EditorShare } from '../editor/share';
import type { HubPage } from '../hub/hubPage';
import type { ProposedEdits } from '../panel/chat';
import type { NewPage } from '../panel/page';
import type { ElsewhereChat } from '../together/following';
import type { Log } from '../panel/showConversation';
import type { TabId } from '@antiphon/shared/hub/messages';
import type { EditorContext } from '../editor/editorNote';

/** Small things that an app keeps for us, also after it was closed. */
export interface Memory {
  recall<T>(key: string): T | undefined;
  remember(key: string, value: unknown): void;
}

/** One place in the status bar of the app, or whatever it has for that. */
export interface StatusItem {
  /** `icon` is the name of a codicon in front. In the text, `$(name)` stands for one too. */
  show(shown: { text: string; icon?: string; tooltip: string }): void;
  hide(): void;
}

/** What a window shows all the time. */
export interface StatusItems {
  /** Whether it listens, thinks or talks. */
  voice: StatusItem;
  /** That an agent sees the screen. It must never be hidden while that is so. */
  sharing: StatusItem;
  /** The workflows that work here now, because closing the window suspends them. */
  runs: StatusItem;
  /** The connectors that are read in the background. */
  watching: StatusItem;
}

/** What a window is told about the file that the user has open. */
export type EditorChanged = (context: EditorContext | undefined) => void;

/**
 * An app, as one window of Antiphon needs it: how it shows chats and pages, and where it keeps things. What isn't about
 * one window, such as a dialog, is in `Host`.
 */
export interface WindowApp {
  /** Its name as the user knows it, such as "Visual Studio Code". */
  readonly name: string;
  readonly log: Log;
  /** A folder for the runs, the inbox and the notices, for all projects. */
  readonly storage: string;
  /** For all projects, and for the one that is open. */
  readonly memory: { everywhere: Memory; project: Memory };
  readonly status: StatusItems;
  readonly pages: { side: NewPage; tab: NewPage };
  readonly review: ProposedEdits & {
    /** The request whose edit is in front. */
    activeId(): number | undefined;
  };
  /** Only an app with an editor has it. */
  editor?(changed: EditorChanged): EditorShare;
  /** Shows the settings page, with its tab chosen already. */
  showHub(page: HubPage, tab: TabId): void;
  /** Opens a project in a window of its own. */
  openFolder(folder: string): PromiseLike<void>;
  /** Which chats of this project other windows run, for an app that lists them. */
  others?: {
    show(chats: ElsewhereChat[]): void;
    /** How often it looks, in ms. */
    every?: number;
  };
  /** All settings of Antiphon. */
  openSettings(): void;
  /** Opens a conversation in the panel of Claude Code. False if that isn't there. Undefined if this app never has it. */
  openInClaudeCode?(session: string): PromiseLike<boolean>;
  /** Whether one of the chats listens or talks. */
  listening(now: boolean): void;
  /** When the user was in this window last: of two windows with one project, a chat from outside opens in that one. */
  usedAt(): number;
}
