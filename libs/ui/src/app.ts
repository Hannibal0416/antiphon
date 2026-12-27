import type { AppHas } from '@antiphon/shared/app';

/** The app that shows a page, such as VS Code. */
export interface App<Message, State = never> {
  send(message: Message): void;
  /** The app gives it back when it opens the page again. */
  keep(state: State): void;
}

declare function acquireVsCodeApi(): { postMessage(message: unknown): void; setState(state: unknown): void };

/** The only place that knows how a page reaches the app around it. Once for each page: VS Code refuses a second time. */
export function connect<Message, State = never>(): App<Message, State> {
  const vscode = acquireVsCodeApi();
  return { send: (message) => vscode.postMessage(message), keep: (state) => vscode.setState(state) };
}

const { app: name = 'VS Code', without = '' } = document.documentElement.dataset;
/** The app as the user knows it. */
export const appName = name;
const missing = new Set(without.split(' '));
/** Whether the app has this. What needs it isn't offered elsewhere. */
export const has = (part: keyof AppHas): boolean => !missing.has(part);
