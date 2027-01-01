import type { PageDetails, PageElement } from './comments';

/** A part of a web page that the user picked, and a picture of the page at that moment. */
export interface Picked {
  /** Tells it from the others that were picked. Where it is written comes a moment later, see `source` in ViewEvent. */
  id: number;
  element: PageElement;
  /** Not part of `element` before the user wants the agent to know them. */
  details?: PageDetails;
  /** Where it is written is looked for now, and may come in a moment. */
  isSought?: true;
  text?: string;
  /** Its component, or else its tag: what it is called next to the comment. */
  name: string;
  /** Where it is in what is seen of the page, and how large that is. */
  box: { x: number; y: number; width: number; height: number };
  view: { width: number; height: number };
  /** Tells whether the user looks at the same place of the same page as before. */
  place: string;
  title: string;
  /** A JPEG in base64. */
  picture: string;
}

/** A page as it is now, for the user to draw on. */
export interface Shot extends Pick<Picked, 'view' | 'place' | 'title' | 'picture'> {
  page: string;
}

/** What the user drew, in the pixels of the page. An arrow and a box have two points: where it began and where it ended. */
export interface Shape {
  tool: 'pen' | 'arrow' | 'box';
  points: [number, number][];
}

/** What the user said about a part of a page, or drew on it. */
export interface Note {
  /** Can be empty for a drawing. */
  text: string;
  picked: Picked;
  shapes?: Shape[];
}
