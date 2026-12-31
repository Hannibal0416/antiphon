import type { AskPlace } from '../workflows/api';

/** The chat of a chat app in which the user talks to their agent. One for all windows on the Mac. */
export interface RemoteView {
  place?: AskPlace;
  /** /screenshot may show the VS Code window there. */
  screenshots: boolean;
  /** They can't be allowed here, because the window is on another computer. */
  noScreenshots?: true;
}

export interface RemoteApi {
  'remote.read'(): RemoteView;
  /** The bot says hello there first, so that a chat that doesn't work is noticed. `off`: connectors that read the same chat, which are switched off. */
  'remote.start'(p: { place: AskPlace; off: string[] }): void;
  'remote.stop'(): void;
  /** False if macOS doesn't let VS Code record the screen yet, for which it asks then. */
  'remote.allowScreenshots'(p: { on: boolean }): boolean;
}
