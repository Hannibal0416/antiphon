import type { ScreenComments } from './comments';
import type { Picked } from './picked';

// The page on which the user writes comments on the parts of a web page, in VS Code. The web page itself is in VS Code's
// own browser, where the parts are picked.

/** To the page. */
export type PageCommentsEvent =
  | { type: 'picked'; it: Picked }
  /** Where the one with this id is written. */
  | { type: 'source'; id: number; source: string }
  /** What went wrong with the web page. */
  | { type: 'problem'; text: string }
  /** The web page was closed. What was written can still be sent. */
  | { type: 'gone' };

/** From the page. */
export type PageCommentsRequest =
  | { type: 'ready' }
  /** The user wants to pick another part. */
  | { type: 'next' }
  /** All that is written now, so that it isn't lost if the page is closed. */
  | { type: 'written'; texts: string[] }
  | { type: 'send'; comments: ScreenComments }
  /** The user is done, without sending anything. */
  | { type: 'drop' };
