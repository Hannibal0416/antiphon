/** What the user selected in a file that is open next to the chat. */
export interface Selected {
  /** From 1, both of them included. A page, such as the preview of a Markdown file, has none. */
  lines?: [number, number];
  text: string;
}

/** An agent gets no more of it than this. It reads the file for the rest. */
export const MOST_SELECTED = 20_000;
