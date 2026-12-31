/** What the user said about one thing on the frozen screen. */
export interface ScreenComment {
  /** Its number in the picture. */
  id: number;
  comment: string;
  /** How the thing was found: Apple's Vision read a text or saw a rectangle, or the user drew a box. */
  found_by: 'text' | 'rectangle' | 'drawn';
  /** What can be read there. */
  text?: string;
  /** In pixels of the picture that is sent. */
  box: { x: number; y: number; width: number; height: number };
  /** Which of the crops shows it, from 1. */
  crop?: number;
}

/** Comments on one picture of the screen. All pictures are JPEGs in base64, and never a file. */
export interface ScreenComments {
  /** The window that the first comment is about, such as "Chrome: Dashboard". Empty if there was none. */
  window: string;
  picture: { width: number; height: number; data: string };
  comments: ScreenComment[];
  crops: string[];
}
