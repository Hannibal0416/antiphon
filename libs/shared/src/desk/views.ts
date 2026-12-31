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
  /** The user pressed a link to the web. */
  | { says: 'leads'; url: string }
  /** What it wanted from the web, and didn't get. */
  | { says: 'misses'; hosts: string[] }
  | { says: 'fails'; why: string }
);
