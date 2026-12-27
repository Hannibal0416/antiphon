import type { AppHas } from '@antiphon/shared/app';
import type { DeskCommand, DeskEvent } from '@antiphon/shared/desk/messages';

/** The app that shows a page, such as VS Code. */
export interface App<Message, State = never> {
  send(message: Message): void;
  /** The app gives it back when it opens the page again. */
  keep(state: State): void;
}

declare function acquireVsCodeApi(): { postMessage(message: unknown): void; setState(state: unknown): void };

/** The only place that knows how a page reaches the app around it. Once for each page: VS Code refuses a second time. */
export function connect<Message, State = never>(): App<Message, State> {
  if (typeof acquireVsCodeApi === 'function') {
    const vscode = acquireVsCodeApi();
    return { send: (message) => vscode.postMessage(message), keep: (state) => vscode.setState(state) };
  }
  // In the desktop app, a page is in a frame of the window, which keeps what has to be kept itself.
  followColors();
  return { send: (message) => window.parent.postMessage(message, window.location.origin), keep() {} };
}

/** VS Code says whether its colors are dark. Elsewhere the Mac does. */
export function followColors(): void {
  const dark = window.matchMedia('(prefers-color-scheme: dark)');
  const show = () => document.body.classList.toggle('vscode-dark', dark.matches);
  dark.addEventListener('change', show);
  show();
}

/** What the window of the desktop app gets from its main process. */
export interface DeskApp {
  send(command: DeskCommand): void;
  listen(heard: (event: DeskEvent) => void): void;
  /** Where a file is that was dropped on the window. */
  pathOf(file: File): string;
}

declare const antiphonApp: DeskApp;
/** For the page around the others in the desktop app. */
export const deskApp = (): DeskApp => antiphonApp;

const { app: name = 'VS Code', without = '' } = document.documentElement.dataset;
/** The app as the user knows it. */
export const appName = name;
const missing = new Set(without.split(' '));
/** Whether the app has this. What needs it isn't offered elsewhere. */
export const has = (part: keyof AppHas): boolean => !missing.has(part);
