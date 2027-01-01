import { AsyncLocalStorage } from 'node:async_hooks';
import * as path from 'node:path';
import type { AppHas } from '@antiphon/shared/app';
import type { ScreenComments } from '@antiphon/shared/screen/comments';
import type { Program } from './agents/common/agent';
import type { UserScreen } from './screen/userScreen';
import type { UserVoice } from './voice/userVoice';

/** Reads what the user set. */
export interface Settings {
  /** `fallback` counts if neither the user nor package.json says anything. */
  get<T>(name: string, fallback: T): T;
}

/** Where tokens and keys are kept, which on a Mac is the Keychain. */
export interface Secrets {
  get(key: string): PromiseLike<string | undefined>;
  store(key: string, value: string): PromiseLike<void>;
  delete(key: string): PromiseLike<void>;
}

export interface SecretQuestion {
  title: string;
  prompt: string;
  placeHolder: string;
  /** What is wrong with the text so far, or undefined. */
  problem(text: string): string | undefined;
}

export type Tone = 'info' | 'warning' | 'error';

export interface Message {
  text: string;
  /** Smaller, below it. */
  detail?: string;
  /** Something stands still until the user answers. */
  waits?: boolean;
}

/** Something small to press in a list. */
export interface ListButton {
  id: string;
  /** The name of a codicon, such as `trash`. */
  icon: string;
  tooltip: string;
}

/** A line of a list to pick from. In the texts below the label, `$(name)` stands for a codicon too, as in VS Code. */
export interface Choice {
  label: string;
  /** The name of a codicon in front of it. */
  icon?: string;
  /** Dim, next to the label. */
  description?: string;
  /** On a line of its own. */
  detail?: string;
  /** Only a heading for those below it. */
  heading?: boolean;
  buttons?: ListButton[];
}

export interface ListOptions<T> {
  title: string;
  placeHolder?: string;
  /** Typing looks for these too, not only for the labels. */
  matchOnDescription?: boolean;
  matchOnDetail?: boolean;
  /** Where the list begins. Undefined: at none of them, and without it, at the first one. */
  active?: T | undefined;
  /** The user went to this one, without choosing it. */
  onActive?(item: T): void;
  /** For the whole list. */
  buttons?: ListButton[];
}

/** What was pressed: a line, a button on a line, or a button of the list. */
export interface Picked<T> {
  item?: T;
  button?: string;
}

export interface FilesQuestion {
  title: string;
  /** What the button says. */
  openLabel: string;
  files?: boolean;
  folders?: boolean;
  many?: boolean;
  /** Which files, as a name and the ends of their names. */
  filters?: Record<string, string[]>;
}

/** A file as it was, next to how it is now. */
export interface ChangedFile {
  file: string;
  /** Null if it didn't exist. */
  before: string | null;
}

export interface ProjectFile {
  file: string;
  /** Its path as the user knows it, which begins in the project. */
  shown: string;
}

export interface Watch {
  dispose(): void;
}

export interface Progress {
  /** Lets the user stop it. */
  canStop?: boolean;
  /** Where it doesn't get in the way, for something short. */
  quiet?: boolean;
}

/**
 * What each app does in its own way. `antiphon.…` are commands of ours that need more than a page has. The others open a
 * page of the app: all its settings, or where the user says which folders are trusted.
 */
export type AppCommand = 'antiphon.remoteChat' | 'antiphon.chooseVoice' | 'openSettings' | 'trustFolders';

/** What is different from app to app, for what the user reads and for what the pages offer. */
export interface AppFacts {
  /** As in "It goes on in VS Code". */
  readonly name: string;
  /** What macOS calls it under Privacy & Security. */
  readonly macName: string;
  /** Where another project opens, as in "I opened it in a new VS Code window". */
  readonly newWindow: string;
  /** Said when a project was opened but Antiphon doesn't run in it yet: why, and what to do at the Mac. `projects` is the folder with all of them. */
  notTrusted(projects: string): [why: string, ...todo: string[]];
  readonly has: AppHas;
  /** It always shows which chat waits for the user, so a chat that asks something needs no message besides. */
  readonly showsWaiting?: boolean;
  /** The process that has its windows. macOS knows them by it. */
  windowsPid(): number;
  /**
   * Whether its first chat is a place to go on in, as the one in VS Code's side bar: its microphone asks for a conversation
   * first, and choosing one begins to listen. Otherwise only the microphone does.
   */
  readonly picksToTalk?: boolean;
  /** Only if one window has all projects: whether it shows this one now, and no other. */
  isInFront?(): Promise<boolean>;
  /** Whether macOS lets it use the microphone. Missing: nothing asks before the recording does. */
  mayListen?(): Promise<boolean>;
}

/** Who gets the comments on a web page. */
export interface PageCommentsFor {
  /** The chat itself. Its name can change. */
  id: object;
  /** The name of the chat, for the user. */
  chat: string;
  /** Where the page may be written. */
  folder: string | undefined;
}

/** `read`: the user only wants to see what is in it, so an app may show it itself. `preview`: as Markdown or a web page is meant to be seen. */
export type Opens = 'read' | 'preview';

/**
 * The app that Antiphon runs in. Today that is only VS Code (`vscodeHost.ts`). Whatever isn't about an editor asks this
 * instead of `vscode`, so that another app can use the same code. `test/unit/imports.test.ts` says which files may
 * still use `vscode`.
 */
export interface Host {
  readonly app: AppFacts;
  /** The folder with what ships with Antiphon: `helpers/`, `ready-made/` and `dist/`. */
  readonly root: string;
  readonly secrets: Secrets;
  /** Only if the user sits at another computer than the one on which this runs. Ask `userScreen()`. */
  readonly farScreen?: UserScreen;
  /** The same for their microphone and the voice that they hear. Ask `userVoice()`. */
  readonly farVoice?: UserVoice;
  /** Only with `has.pages`. Undefined if the user sent nothing. */
  commentOnPage?(who: PageCommentsFor): Promise<ScreenComments | undefined>;
  /** The user's language, such as `en` or `de-CH`. */
  readonly language: string;
  /** The project that is open. */
  folder(): string | undefined;
  /** As they are now, so don't keep it. The ones of Claude Code are only read: Antiphon never changes another agent's settings. */
  settings(of: 'antiphon' | 'claudeCode'): Settings;
  /**
   * Changes a setting of Antiphon, for all projects. With `visible`, it is changed for this project instead if there is one
   * for it, which would hide the change.
   */
  saveSetting(name: string, value: unknown, visible?: boolean): PromiseLike<void>;

  // --------------------------------------------------- telling and asking

  /** The answer isn't shown while it is typed. Undefined if the user gave none. */
  askSecret(question: SecretQuestion): PromiseLike<string | undefined>;
  showError(text: string): void;
  /** Says something without getting in the way. The answer is the action the user pressed, if any, and may never come. */
  tell(tone: Tone, what: string | Message, ...actions: string[]): PromiseLike<string | undefined>;
  /** Asks right now, in front of everything. Undefined if the user cancelled, which is always possible. */
  ask(tone: Tone, what: string | Message, ...actions: string[]): PromiseLike<string | undefined>;
  askText(title: string, value: string): PromiseLike<string | undefined>;
  /** Undefined if the user picked nothing. */
  pick<T extends Choice>(items: T[], options: ListOptions<T>): PromiseLike<Picked<T> | undefined>;
  pickMany<T extends Choice>(items: T[], options: ListOptions<T>): PromiseLike<T[] | undefined>;
  /** Files and folders anywhere on the Mac. */
  chooseFiles(question: FilesQuestion): PromiseLike<string[] | undefined>;
  /** Says that something is going on until it is done. `stop` is only aborted if the user may stop it. */
  progress<T>(title: string, work: (stop: AbortSignal) => PromiseLike<T>, how?: Progress): PromiseLike<T>;

  // ----------------------------------------------------- files and the Mac

  /** `line` counts from 1. */
  openFile(file: string, line?: number, how?: Opens): PromiseLike<void>;
  /** In the list of files, or the Finder. */
  showFolder(folder: string): PromiseLike<void>;
  showInFinder(file: string): PromiseLike<void>;
  /** Moves a file or a folder to the Trash, or deletes it for good where there is none (`has.trash`), which the user has to know before. */
  trash(file: string): PromiseLike<void>;
  /** Calls `changed` when a file in the folder that fits the pattern is made, changed or deleted. */
  watch(folder: string, pattern: string, changed: () => void): Watch;
  /** Files of the open project that a user may want to add, without what is built or downloaded. `most`: 5,000 if it isn't said. */
  projectFiles(most?: number): PromiseLike<ProjectFile[]>;
  /** Saves those of them that are open with changes. */
  saveOpen(files: string[]): PromiseLike<void>;
  /** Those of them that are open with changes that are not saved. */
  unsaved(files: string[]): string[];
  /** All of them next to how they were. */
  showChanges(title: string, files: ChangedFile[]): PromiseLike<void>;
  /** A web page, a page of the system's settings, or a file, in whatever opens it. False if nothing did. */
  openOutside(url: string): PromiseLike<boolean>;
  copy(text: string): void;
  /** Runs a program where the user can answer it. Ends when it does. */
  runInTerminal(name: string, program: Program): Promise<void>;
  /** Types a command into a new terminal, which stays open. */
  typeInTerminal(name: string, command: string): void;
  run(command: AppCommand): PromiseLike<void>;
}

let current: Host | undefined;

/** The first thing an app does. */
export function setHost(host: Host): void {
  current = host;
}

/** Set while something is done for the user at another window, see `together/`. */
const instead = new AsyncLocalStorage<Host | undefined>();

/** Runs something that asks the user or shows them something there, also after it waited. Without a host, here again: for what goes on after that, such as an agent that starts. */
export const askingAt = <T>(there: Host | undefined, work: () => T): T => instead.run(there, work);

/** Ask for it when it is needed, never while a file is loaded, because then it isn't set yet. */
export function host(): Host {
  if (!current) throw new Error('Antiphon asked for its host before setHost() was called');
  return instead.getStore() ?? current;
}

/** The app as the user knows it, for a sentence such as "It goes on in VS Code". */
export const appName = (): string => host().app.name;

/** The path of something that ships with Antiphon, such as `shipped('helpers', 'tools.mjs')`. */
export const shipped = (...parts: string[]): string => path.join(host().root, ...parts);

/** Undefined if the user picked none. */
export const pickOne = async <T extends Choice>(items: T[], options: ListOptions<T>): Promise<T | undefined> => (await host().pick(items, options))?.item;
