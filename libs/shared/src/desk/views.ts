import type { Picked, Shot } from '../screen/picked';

/** What the user does with a page while it is still: they say something about a part, take a part into their message, or draw. */
export type PointTool = 'comment' | 'grab' | 'draw';

/** Where something is in the window, in the pixels of its page. */
export interface Place {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * From the window: about a page of its own that lies over it, such as a preview of an HTML file. The window says where
 * there is room for it. `view` = its name, which the window makes up.
 */
export type ViewCommand =
  /** Without a place, it goes out of sight and stays as it is. */
  | { type: 'placeView'; view: string; place?: Place }
  /** It lies over everything in the window, so the window shows a picture of it while something is to be in front of it. */
  | { type: 'stillView'; view: string }
  /** Only for a page that runs. */
  | { type: 'steerView'; view: string; to: 'back' | 'reload' }
  /** The screen that the page is on, in its own pixels. Its place has the same shape. Without a size, it is as large as its place. */
  | { type: 'sizeView'; view: string; size?: { width: number; height: number } }
  /** Without a text, it ends. `next`: from the one that was found last. */
  | { type: 'findInView'; view: string; text: string; next?: 'next' | 'previous' }
  /** Opens the developer tools of a page that runs. */
  | { type: 'toolsOfView'; view: string }
  /** The user picks a part of it to comment on. After each one, this is said again for the next. */
  | { type: 'pickIn'; view: string; is: boolean }
  /** A picture of it to draw on. That ends the picking. */
  | { type: 'shootView'; view: string }
  /** Puts the cursor into it. */
  | { type: 'focusView'; view: string }
  | { type: 'closeView'; view: string };

/** From such a page, for the window. */
export type ViewEvent = { type: 'view'; view: string } & (
  | { says: 'still'; picture: string }
  /** It begins, also again after a change of its files. What was said about it before doesn't count any more. */
  | { says: 'loads' }
  /** How far the user is in it. */
  | { says: 'at'; at: [number, number] }
  /** The user leaves it with the keys. */
  | { says: 'left' }
  /** The user pressed a link to a file of the project. */
  | { says: 'goes'; file: string; part?: string }
  /** A page that runs is here now. `back` = there is one to go back to. */
  | { says: 'is'; url: string; title: string; back: boolean; busy: boolean }
  /** The user pressed a link that opens a page of this computer in a window of its own. */
  | { says: 'opens'; url: string }
  /** The user wants to find something in it. */
  | { says: 'finds' }
  | { says: 'found'; at: number; of: number }
  /** The user pressed a link to the web, or the page wants to go there. */
  | { says: 'leads'; url: string }
  /** Only a browser can do what it wants now, for one that runs. Without an address, the browser can't either. */
  | { says: 'needs'; what: string; url?: string }
  /** What it wanted from the web, and didn't get. */
  | { says: 'misses'; hosts: string[] }
  | { says: 'fails'; why: string }
  | { says: 'picked'; it: Picked }
  | { says: 'shot'; it: Shot }
  /** The user chose another tool with its key, while they picked something. */
  | { says: 'tool'; tool: PointTool }
  /** Where the one with this id is written, once it was found. */
  | { says: 'source'; id: number; source: string }
  /** Nothing can be picked any more: the user pressed Escape, or it went wrong. */
  | { says: 'unpicked'; isWrong?: true }
);
