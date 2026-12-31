import type { PageElement } from './comments';

/** A part of a web page that the user picked, and a picture of the page at that moment. */
export interface Picked {
  /** Tells it from the others that were picked. Where it is written comes a moment later, see `source` in ViewEvent. */
  id: number;
  element: PageElement;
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
