import type { ScreenComments } from '@antiphon/shared/screen/comments';
import { host } from '../host';
import { chooseTarget } from './chooseTarget';
import { askForComments, commentLive, type LiveComments, type LiveOptions, type OverlayTexts } from './commentHelper';
import { captureWindow } from './screenshot';
import { ScreenShare, type Look, type ShareTarget } from './screenShare';

/** What one chat shares, and the pictures of it. `ScreenShare` says more. */
export interface Shares {
  readonly target: ShareTarget | undefined;
  start(target: ShareTarget): void;
  stop(): void;
  forget(): void;
  sent(look: Look): void;
  look(): Promise<Look | undefined>;
  dispose(): void;
}

/** The screen in front of the user, and all that Antiphon does with it. */
export interface UserScreen {
  share(): Shares;
  /** Lets the user choose what an agent sees. Undefined if they chose nothing. */
  choose(): Promise<ShareTarget | 'denied' | undefined>;
  /** Saves a picture of the window the user is in, as a PNG. False if macOS doesn't allow it, and undefined if the user doesn't want what is needed for it. */
  picture(file: string): Promise<boolean | undefined>;
  /** See `askForComments`. */
  comments(o: { chat: string; texts: Partial<OverlayTexts> }): Promise<ScreenComments | undefined>;
  /** See `commentLive`. */
  live(o: LiveOptions): LiveComments | undefined;
}

/** The screen of the computer on which this runs. */
export const nearScreen: UserScreen = {
  share: () => new ScreenShare(),
  choose: chooseTarget,
  picture: captureWindow,
  comments: askForComments,
  live: commentLive,
};

/** Usually the one of this computer. With VS Code connected to another computer, Antiphon runs there, and the user's screen is far. */
export const userScreen = (): UserScreen => host().farScreen ?? nearScreen;
