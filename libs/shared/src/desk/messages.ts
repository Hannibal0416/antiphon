import type { Note } from '../screen/picked';
import type { KeptPages } from './pages';
import type { HubEvent, HubRequest, TabId } from '../hub/messages';
import type { FileShown, ProjectFiles } from './files';
import type { KeptChat, PanelCommand, PanelEvent } from '../panel/messages';
import type { Style } from './style';
import type { ViewCommand, ViewEvent } from './views';

// The desktop app has three kinds of programs. Each open project has an engine, a process of its own with the chats, runs and
// agents of that project, as a window of VS Code has. The main process has the window, the files with settings, and the Keychain.
// The desk is the page in the window: the list of chats, and in it the page of a chat or the settings page, which are the same
// as in VS Code. An engine and the desk only talk through the main process.

/** you: it waits for the user. live: it works. done: it has ended since the user last looked. */
export type ChatState = 'you' | 'live' | 'done' | '';

export interface DeskChat {
  id: string;
  title: string;
  /** Such as "claude". */
  agent: string;
  state: ChatState;
  /** Who stands for it, from 0. */
  singer: number;
  /** It runs in a window of this other app, and is only shown here too. */
  runsIn?: string;
}

/** A chat that a window of another app runs, such as VS Code, and that can be opened here too. */
export interface DeskOther {
  /** Both only for as long as that window is open. */
  window: string;
  chat: string;
  title: string;
  agent: string;
  state: ChatState;
  /** Such as "Visual Studio Code". */
  app: string;
  /** That window has an Antiphon from before chats could be shared. */
  isOld?: boolean;
}

/** A line below the chats of a project, for what works in the background. VS Code has it in its status bar. */
export interface DeskStatus {
  /** `voice` is there only while the microphone is on. */
  name: 'voice' | 'sharing' | 'runs' | 'watching';
  text: string;
  tooltip: string;
}

/** Something that goes on for a while. */
export interface DeskWork {
  id: number;
  title: string;
  canStop: boolean;
}

/** A terminal of a project. Its shell runs whether or not something shows it. */
export interface DeskShell {
  id: string;
  /** The program that runs in front in it, such as "zsh". */
  title: string;
  /** Those of the same group are next to each other. */
  group: string;
  /** The window of its own that it is in. Without one, it is in the panel at the bottom. */
  window?: string;
}

/** What a window of its own shows, next to the one with the chats. `id` = the window. */
export type OwnWindow = { id: string; project: string } & (
  | { kind: 'terminal' }
  /** Without a file, only the list. */
  | { kind: 'files'; file?: string; line?: number }
  | { kind: 'page'; url: string }
);
/** The address of such a window ends with this and its id. */
export const OWN = '/own/';

export interface DeskProject {
  id: string;
  /** Its folder, or with the one around it if two have the same. */
  name: string;
  /** The folder as the user knows it, such as ~/projects/shop. */
  path: string;
  /** The whole path of it, which an agent may write into a file. */
  folder: string;
  /** The pages that the user had open last, such as http://localhost:3000/. */
  pages?: KeptPages;
  /** `ended`: its engine stopped by itself, and `problem` says why. */
  state: 'opening' | 'open' | 'ended';
  problem?: string;
  chats: DeskChat[];
  /** The one that was in front last. Comments from a window of its own go there. */
  chat?: string;
  shells: DeskShell[];
  others: DeskOther[];
  status: DeskStatus[];
  work: DeskWork[];
  /** How many questions wait that belong to no chat, such as one of a workflow. */
  asks: number;
}

export interface RecentProject {
  folder: string;
  name: string;
  path: string;
}

/** The page of a chat goes by the id of the chat, and the settings page of a project by this. */
export const HUB = 'hub';

/** Where the pages of a project are. Each project has an address of its own, so that no page can reach into the window around it, or into another project. */
export const pagesOf = (project: string): string => `antiphon://${project}`;

/** What a page in a frame says to the window around it, besides what is for its engine. */
export type ForWindow = { openLink: string };
/** What the window says to a page in a frame, besides what comes from its engine. */
export type FromWindow =
  /** The user goes to this chat to write. */
  | { type: 'write' }
  /** It has little room, next to other chats. */
  | { type: 'small'; small: boolean }
  /** `singer` stands for this chat. */
  | { type: 'style'; style: Style; singer?: number };

/** What is in front. No page: the project has just opened, or its last chat was closed. */
export interface Front {
  project: string;
  page?: string;
}

/** side: a list of all chats next to one. tabs: the chats in a row above it. wall: up to four next to each other. read: only one. */
export type Layout = 'side' | 'tabs' | 'wall' | 'read';

/** All that the desk draws around the pages. It comes whole each time, so the desk can't get out of step. */
export interface DeskState {
  projects: DeskProject[];
  recent: RecentProject[];
  /** Projects that are open in another app, but not here. */
  nearby: (RecentProject & { app: string })[];
  /** The version that is used once the app starts again. */
  update?: string;
  layout: Layout;
  style: Style;
  front?: Front;
  /** Where the user is asked before a folder is opened for the first time. */
  trust?: { folder: string; name: string; path: string; /** What in it could run by itself, such as "2 hooks". */ brings: string[] };
  /** Where new projects are made. */
  projectsFolder: string;
  /** The agents to start a chat with. */
  agents: { id: string; name: string }[];
  /** The agent also gets the HTML of a part that the user says something about, where it is in the page, and its size. */
  withDetails?: boolean;
}

// ------------------------------------------------------------- questions

export interface DeskButton {
  id: string;
  /** The name of a codicon, such as `trash`. */
  icon: string;
  tooltip: string;
}

export interface DeskLine {
  label: string;
  icon?: string;
  description?: string;
  detail?: string;
  heading?: boolean;
  buttons?: DeskButton[];
}

export type Tone = 'info' | 'warning' | 'error';

/** What `Host` asks the user. The answer to each is in `Answers`. */
export type Question =
  /** In a corner, and it goes away by itself. */
  | { kind: 'tell'; tone: Tone; text: string; detail?: string; waits?: boolean; actions: string[] }
  /** In front of everything. */
  | { kind: 'ask'; tone: Tone; text: string; detail?: string; actions: string[] }
  | { kind: 'text'; title: string; value: string }
  | { kind: 'secret'; title: string; prompt: string; placeHolder: string }
  | {
      kind: 'pick';
      title: string;
      placeHolder?: string;
      lines: DeskLine[];
      many?: boolean;
      matchOnDescription?: boolean;
      matchOnDetail?: boolean;
      /** Where the list begins: undefined at the first one, and null at none. */
      active?: number | null;
      /** Whether the engine wants to know where the user goes. */
      follows?: boolean;
      buttons?: DeskButton[];
    };

/** Undefined for each of them: the user gave no answer. */
export type Answer = string | { line?: number; button?: string } | number[] | undefined;

// ------------------------------------------------------------------ diffs

/** `n` = the line in the file as it is now, or as it was for one that is gone. A gap stands for lines that stayed the same. */
export interface DiffRow {
  kind: 'same' | 'added' | 'gone' | 'gap';
  n?: number;
  text: string;
}

export interface DeskChanges {
  title: string;
  files: { file: string; shown: string; isNew: boolean; isGone: boolean; rows: DiffRow[] }[];
  /** An edit that waits for an answer. */
  proposal?: number;
}

// --------------------------------------------------------------- settings

/** One setting on the page with all of them. */
export interface SettingItem {
  name: string;
  about: string;
  type: 'text' | 'number' | 'switch' | 'choice';
  choices?: { value: string; label: string }[];
  /** What counts if the user chose nothing. */
  usual: unknown;
  value: unknown;
}

// ----------------------------------------------------- what an engine and the desk say to each other

/** From an engine, for the desk. */
export type ForDesk =
  /** For the page of a chat, or for the settings page. */
  | { type: 'page'; page: string; event: PanelEvent | HubEvent }
  | { type: 'question'; id: number; question: Question }
  /** What the user typed for a secret can't be right. Without a text, it can. */
  | { type: 'wrong'; id: number; text?: string }
  | { type: 'questionGone'; id: number }
  /** Next to this chat. */
  | { type: 'changes'; page: string; changes: DeskChanges }
  | { type: 'changesGone'; proposal: number }
  /** The files of the project, also each time they change while the user has them open. `window`: see `ForEngine`. */
  | { type: 'files'; files: ProjectFiles; window?: string }
  /** What is in one of them. */
  | { type: 'file'; file: FileShown; window?: string }
  /** A picture that a Markdown file shows. */
  | { type: 'picture'; file: FileShown; window?: string }
  /** The user pressed its name in a chat. */
  | { type: 'showFile'; file: string; line?: number }
  | ({ shell: string } & ShellSays);

/** From a shell. */
export type ShellSays =
  /** What it printed. `again` = printed before, for a page that comes to it later. */
  | { type: 'shellOutput'; text: string; again?: true }
  /** It ended with this code, or could not start for this reason. One that ended well is gone instead. */
  | { type: 'shellEnded'; code?: number; error?: string };

/** From the desk, for an engine. */
export type ForEngine =
  | { type: 'page'; page: string; command: PanelCommand | HubRequest }
  /** The user went to this page, or to another project if it is missing. */
  | { type: 'front'; page?: string }
  /** Said again and again while the user works in the app, for the project in front. */
  | { type: 'used' }
  | { type: 'openTab'; tab: TabId }
  | { type: 'newChat'; agent?: string }
  | { type: 'closeChat'; page: string }
  /** Shows one of `DeskProject.others` here too. */
  | { type: 'follow'; window: string; chat: string }
  /** Without an agent, those of the one the user talks to. */
  | { type: 'savedChats'; agent?: string }
  | { type: 'answer'; id: number; answer?: Answer }
  /** The user went to this line of a list, or typed this for a secret. */
  | { type: 'at'; id: number; line?: number; typed?: string }
  | { type: 'stopWork'; id: number }
  | { type: 'status'; name: DeskStatus['name'] }
  | { type: 'review'; proposal: number; yes: boolean }
  /** In the user's editor. The path begins in the project, or is a whole one. */
  | { type: 'openFile'; file: string; line?: number }
  /** A web page of the project, in the user's browser. */
  | { type: 'browseFile'; file: string }
  /** The user opened the list of files, or closed it. `window` = the window of its own where they did. The main process says that, so that each window has its own file. */
  | { type: 'files'; open: boolean; window?: string }
  /** The path begins in the project. Without one, the user looks at none any more. */
  | { type: 'readFile'; file?: string; window?: string }
  /** For a Markdown file that shows it. */
  | { type: 'readPicture'; file: string; window?: string }
  /** From the menu bar, for the chat in front. */
  | { type: 'voice'; does: VoiceCommand }
  /** A new terminal, whose name the window makes up. `beside` = the one that it is next to. */
  | { type: 'shellNew'; shell: string; beside?: string }
  /** It is shown with this size. Starts its shell if none runs. */
  | { type: 'shellOpen'; shell: string; cols: number; rows: number }
  | { type: 'shellInput'; shell: string; text: string }
  | { type: 'shellSize'; shell: string; cols: number; rows: number }
  /** The page has drawn this many characters of the output. */
  | { type: 'shellDrawn'; shell: string; count: number }
  /** Ends it, with what runs in it. */
  | { type: 'shellKill'; shell: string };

export type VoiceCommand = 'start' | 'stop' | 'toggleMute' | 'shareScreen' | 'stopSharing' | 'screenshot' | 'commentOnScreen';

// ----------------------------------------------------- the desk and the app

export type DeskEvent =
  | ({ project: string } & ForDesk)
  | { type: 'state'; state: DeskState }
  | { type: 'settings'; items: SettingItem[] }
  /** What the user said about the pages of this project the last time, and didn't send. */
  | { type: 'notes'; project: string; notes: Note[] }
  /** Said by the app itself, not by a project. */
  | { type: 'said'; tone: Tone; text: string }
  /** From the menu bar of the Mac. */
  | { type: 'menu'; does: MenuCommand }
  /** For a window of its own, before anything else: what it shows. */
  | { type: 'own'; own: OwnWindow }
  /** It has just come to the panel, and the user wants to go on there. */
  | { type: 'showShell'; project: string; shell: string }
  | ViewEvent;

export type MenuCommand =
  | 'newProject'
  | 'newChat'
  | 'closeChat'
  | 'savedChats'
  | 'settings'
  | 'nextChat'
  | 'previousChat'
  | 'files'
  | 'page'
  | 'terminal'
  | TerminalCommand
  | 'waiting'
  | 'talk'
  | Exclude<VoiceCommand, 'start' | 'stop'>;

/** For the terminals of the window in front. */
export type TerminalCommand = 'newTerminal' | 'newTerminalWindow' | 'splitTerminal' | 'killTerminal';

export type DeskCommand =
  | ({ project: string } & ForEngine)
  | { type: 'ready' }
  /** Without a folder, the user chooses one. */
  | { type: 'openProject'; folder?: string }
  | { type: 'makeProject'; name: string; agent?: string }
  | { type: 'closeProject'; project: string }
  /** The answer to `DeskState.trust`, and for which folder. */
  | { type: 'trust'; folder: string; yes: boolean }
  /** Out of the list of recent projects. */
  | { type: 'forget'; folder: string }
  /** A link in a page, for the browser. */
  | { type: 'openLink'; url: string }
  | { type: 'closeWindow' }
  /** Starts the app again, with the version in `DeskState.update`. */
  | { type: 'update' }
  | { type: 'loadSettings' }
  /** See `DeskState.withDetails`. */
  | { type: 'withDetails'; is: boolean }
  /** Without a value, the usual one counts again. */
  | { type: 'setting'; name: string; value?: unknown }
  /** Shows a web page of this project as a view. */
  | { type: 'openView'; project: string; view: string; file: string; part?: string; at?: [number, number] }
  /** Shows a page that runs on this computer as a view, or goes there with that view. */
  | { type: 'openPage'; project: string; view: string; url: string }
  /** Which pages are open, for the next time. */
  | { type: 'keepPages'; project: string; pages: KeptPages }
  | { type: 'loadNotes'; project: string }
  /** All that the user said about its pages and didn't send yet. */
  | { type: 'keepNotes'; project: string; notes: Note[] }
  /** A new terminal in a window of its own. */
  | { type: 'shellWindow'; project: string; shell: string }
  /** Takes a terminal into a new window of its own, or back into the panel, with all that runs in it. */
  | { type: 'moveShell'; project: string; shell: string; to: 'window' | 'panel' }
  /** Opens a window of its own with the files of the project, or with one of its pages. */
  | { type: 'openOwn'; project: string; shows: { kind: 'files'; file?: string; line?: number } | { kind: 'page'; url: string } }
  /** What these pages stored for this project, such as a sign-in. */
  | { type: 'forgetPages'; project: string }
  | ViewCommand;

// --------------------------------------------------- an engine and the app

export interface EngineStart {
  folder: string;
  /** The folder with what ships with Antiphon. */
  root: string;
  storage: string;
  language: string;
  windowsPid: number;
  settings: Record<string, unknown>;
  memory: { everywhere: Record<string, unknown>; project: Record<string, unknown> };
  chats: KeptChat[];
  /** Who sings for its first chat. */
  firstSinger: number;
}

/** What only the main process can do. `call` has the answers. */
export interface EngineCalls {
  getSecret(key: string): string | undefined;
  storeSecret(key: string, value: string): void;
  deleteSecret(key: string): void;
  /** With another name than a setting of this app, nothing happens. */
  saveSetting(name: string, value: unknown): void;
  chooseFiles(o: { title: string; openLabel: string; files?: boolean; folders?: boolean; many?: boolean; filters?: Record<string, string[]> }): string[] | undefined;
  openFile(file: string, line?: number): void;
  openPath(path: string): void;
  showInFinder(file: string): void;
  trash(file: string): void;
  openOutside(url: string): boolean;
  copy(text: string): void;
  openFolder(folder: string): void;
  openSettings(): void;
  /** Whether macOS lets Antiphon use the microphone. It asks the user the first time. */
  mayListen(): boolean;
  /** Whether the window shows this project now, and no other. */
  isInFront(): boolean;
}

/** From an engine to the main process. */
export type EngineEvent =
  | ForDesk
  /** The page of each chat and the settings page. */
  | { type: 'open'; pages: { chat: string; hub: string } }
  /** `kept` = what it takes to open them again after a restart. */
  | { type: 'chats'; chats: DeskChat[]; kept: KeptChat[] }
  | { type: 'others'; others: DeskOther[] }
  /** It wants this page in front. */
  | { type: 'show'; page: string }
  /** All terminals of the project. Where they are shown, the main process knows. */
  | { type: 'shells'; shells: Omit<DeskShell, 'window'>[] }
  | { type: 'statuses'; status: DeskStatus[] }
  | { type: 'work'; work: DeskWork[] }
  | { type: 'agents'; agents: { id: string; name: string }[] }
  | { type: 'remember'; place: 'everywhere' | 'project'; key: string; value: unknown }
  | { type: 'call'; id: number; name: keyof EngineCalls; args: unknown[] }
  | { type: 'log'; text: string }
  /** It has stopped everything and can end. */
  | { type: 'left' };

/** From the main process to an engine. */
export type EngineCommand =
  | ForEngine
  | { type: 'start'; start: EngineStart }
  | { type: 'result'; id: number; value?: unknown; error?: string }
  /** The user changed these, here or in another project. */
  | { type: 'settings'; settings: Record<string, unknown>; changed: string[] }
  /** The engine of another project remembers this for all. */
  | { type: 'memory'; key: string; value: unknown }
  /** Nobody can see any more what is heard and shown. */
  | { type: 'quiet' }
  /** No window shows this terminal now, until the next `shellOpen`. `alone`: it isn't next to the others any more. */
  | { type: 'shellLeft'; shell: string; alone?: boolean }
  | { type: 'leave' };
