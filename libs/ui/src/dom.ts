import type { KeptChat, PanelCommand } from '@antiphon/shared/panel/messages';
import { connect } from './app';

const app = connect<PanelCommand, KeptChat>();

/** Tells the extension what the user did. */
export function post(command: PanelCommand): void {
  app.send(command);
}

/** VS Code gives it back when it opens the tab again. */
export const keep = (chat: KeptChat): void => app.keep(chat);

/** Whether the window around the page puts the cursor in it. */
export const placesCursor = app.placesCursor === true;

/** An element of the page, which is in libs/core/src/panel/html.ts. */
export function $<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

export const form = $<HTMLFormElement>('form');
export const input = $<HTMLTextAreaElement>('input');

export { button, make } from './elements';
