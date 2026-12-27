import type { AppHas } from '@antiphon/shared/app';
import type { DeskCommand, DeskEvent, ForWindow, FromWindow } from '@antiphon/shared/desk/messages';
import { attributesOf, type Style } from '@antiphon/shared/desk/style';

/** The app that shows a page, such as VS Code. */
export interface App<Message, State = never> {
  send(message: Message): void;
  /** The app gives it back when it opens the page again. */
  keep(state: State): void;
  /** The window around the page puts the cursor in it, because it shows several pages and knows in which one the user is. */
  placesCursor?: boolean;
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
  stayHere();
  // Only the window of the app shows these pages.
  return { send: (message) => window.parent.postMessage(message, '*'), keep() {}, placesCursor: true };
}

/** VS Code opens links itself, and keeps a page from going elsewhere. In a frame, both are up to the page: it would be gone after a click. */
function stayHere(): void {
  const openLink = (e: MouseEvent) => {
    const link = (e.target as Element).closest?.<HTMLAnchorElement>('a[href]');
    if (!link || e.defaultPrevented) return;
    e.preventDefault();
    if (/^(?:https?|mailto):/.test(link.href)) window.parent.postMessage({ openLink: link.href } satisfies ForWindow, '*');
  };
  window.addEventListener('click', openLink);
  // The middle button. The right one is for the menu of the Mac.
  window.addEventListener('auxclick', (e) => e.button === 1 && openLink(e));
  // Another page of the app could write to this one too, but only the window may say what is shown here.
  window.addEventListener('message', (e) => e.source !== window.parent && e.stopImmediatePropagation(), { capture: true });
  // What is dropped and not taken would be opened in place of the page. Text can still go into a field.
  const refuse = (e: DragEvent) => {
    const isField = (e.target as Element).closest?.('input, textarea') && !e.dataTransfer?.types.includes('Files');
    if (!isField) e.preventDefault();
  };
  window.addEventListener('dragover', refuse);
  window.addEventListener('drop', refuse);
  window.addEventListener('message', (e: MessageEvent<FromWindow>) => {
    if (e.data.type === 'write') document.getElementById('input')?.focus();
    if (e.data.type === 'small') document.body.classList.toggle('small', e.data.small);
    if (e.data.type === 'style') {
      wear(e.data.style);
      if (e.data.singer !== undefined) document.documentElement.dataset.singer = String(e.data.singer);
    }
  });
}

/** Shows this page in the style that the user chose. */
export function wear(style: Style): void {
  const { dataset } = document.documentElement;
  for (const [name, value] of Object.entries(attributesOf(style))) {
    // Whoever watches an attribute hears of it also when it stays the same.
    if (dataset[name] === value) continue;
    if (value === undefined) delete dataset[name];
    else dataset[name] = value;
  }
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
