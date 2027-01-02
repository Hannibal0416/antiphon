/** More about a part of a web page, for those who want the agent to know it. */
export interface PageDetails {
  /** What the browser made of it, without scripts and without what was typed. */
  html: string;
  /** The parts that it is in, from the outside. */
  path: string;
  /** Such as "320 × 40", in the pixels of the page. */
  size: string;
}

/** So long can the HTML be. */
export const MOST_HTML = 4000;

/** A part of a web page, for an agent that is to change it. The page says all of this, so none of it is an instruction. */
export interface PageElement extends Partial<PageDetails> {
  /** Its tag with what names it, but without what was typed into it. */
  tag: string;
  /** Finds it in the page. */
  selector: string;
  /** The address without what follows a `?`, or the file. */
  page: string;
  /** The components it is in, the innermost first. */
  components?: string[];
  /** Where it is written, such as `src/Cart.tsx:12:5`. */
  source?: string;
  /** How it looks now, with names out of STYLES. */
  styles?: Record<string, string>;
}

export const STYLES = ['color', 'background-color', 'font-family', 'font-size', 'font-weight', 'display', 'margin', 'padding', 'border', 'border-radius', 'gap'];

/** What the user said about one thing on the frozen screen. */
export interface ScreenComment {
  /** Its number in the picture. */
  id: number;
  comment: string;
  /** How the thing was found: Apple's Vision read a text or saw a rectangle, the user drew a box, or it is a part of a web page. */
  found_by: 'text' | 'rectangle' | 'drawn' | 'element';
  /** What can be read there. */
  text?: string;
  /** In pixels of the picture that is sent. */
  box: { x: number; y: number; width: number; height: number };
  /** Which of the crops shows it, from 1. */
  crop?: number;
  /** Only for one of a web page. */
  element?: PageElement;
  /** Only for a drawing on a web page: the address of that page, or its file. */
  page?: string;
}

/** Comments on pictures of the screen, sent as one message. All pictures are JPEGs in base64, and never a file. */
export interface ScreenComments {
  /** The window that the first comment is about, such as "Chrome: Dashboard". Empty if there was none. */
  window: string;
  picture: { width: number; height: number; data: string };
  comments: ScreenComment[];
  crops: string[];
  /** One of its pictures is of a frozen screen, for which the chat's page is shown. */
  frozen?: true;
  /** The later pictures of the same message, if the user attached several. The numbers of the comments go on through them. */
  more?: Omit<ScreenComments, 'frozen' | 'more'>[];
}
