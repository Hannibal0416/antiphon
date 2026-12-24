import type { KeptChat, PanelCommand } from '../panel/messages';

declare function acquireVsCodeApi(): { postMessage(message: PanelCommand): void; setState(state: KeptChat): void };

const vscode = acquireVsCodeApi();

/** Tells the extension what the user did. */
export function post(command: PanelCommand): void {
  vscode.postMessage(command);
}

/** VS Code gives it back when it opens the tab again. */
export const keep = (chat: KeptChat): void => vscode.setState(chat);

/** An element of the page, which is in src/panel/html.ts. */
export function $<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

export const form = $<HTMLFormElement>('form');
export const input = $<HTMLTextAreaElement>('input');

export { button, make } from './elements';
