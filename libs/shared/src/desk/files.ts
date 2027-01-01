import type { Selected } from '../selected';

/** The files of a project, by their paths in it, with / between folders. */
export interface ProjectFiles {
  names: string[];
  /** There are so many that some are left out. */
  more: boolean;
}

/** One of them, to read. */
export type FileShown = { file: string } & (
  | { kind: 'text'; text: string }
  /** `data` is in base64. */
  | { kind: 'picture'; type: string; data: string }
  /** `why` is for the user. `isFile`: it is there, so a web page can be shown all the same, because it isn't read for that. */
  | { kind: 'none'; why: string; isFile?: boolean }
);

/** The one that the user sees now, and what they selected in it. */
export interface LooksAt {
  file: string;
  selected?: Selected;
}
