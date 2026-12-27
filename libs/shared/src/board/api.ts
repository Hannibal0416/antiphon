/** The colours GitHub has for columns; the local board uses the same. */
export const COLORS = {
  GRAY: '9198a1',
  BLUE: '4493f8',
  GREEN: '3fb950',
  YELLOW: 'd29922',
  ORANGE: 'db6d28',
  RED: 'f85149',
  PINK: 'db61a2',
  PURPLE: 'ab7df8',
};
export type Color = keyof typeof COLORS;

/** The id of the board in the project's own file. Other boards have the id of their GitHub project. */
export const LOCAL = 'local';

export interface BoardInfo {
  id: string;
  title: string;
  url?: string;
}

/** A choice of a field, and so a column of the board. */
export interface Option {
  id: string;
  name: string;
  color: Color;
  description: string;
}

/** A field with a fixed list of choices. */
export interface SelectField {
  id: string;
  name: string;
  options: Option[];
}

export interface FieldValue {
  field: string;
  name: string;
  text: string;
  /** For fields with choices. */
  option?: string;
}

export interface Label {
  name: string;
  /** Six hex digits. */
  color: string;
}

export interface Person {
  name: string;
  avatar?: string;
}

export interface Card {
  id: string;
  kind: 'card' | 'draft' | 'issue' | 'pull';
  title: string;
  number?: number;
  repo?: string;
  url?: string;
  state?: 'open' | 'closed' | 'notPlanned' | 'merged';
  isDraft?: boolean;
  labels: Label[];
  assignees: Person[];
  milestone?: string;
  values: FieldValue[];
  subIssues?: { done: number; total: number };
  /** A workflow's work on this card. */
  work?: { state: Work['state']; done: number; total: number };
  /** Numbers of linked pull requests. */
  pulls: number[];
}

/** One shape for the project's own board and for GitHub's, so that the page draws both the same way. */
export interface Board {
  id: string;
  title: string;
  /** The page on GitHub. */
  url?: string;
  /** The local board's file, from the open folder. It may not exist yet. */
  file?: string;
  /** Who is signed in, for `assignee:@me`. */
  me?: string;
  fields: SelectField[];
  /** The field whose choices are the columns. */
  columnsBy?: string;
  cards: Card[];
  /** There are more cards than were loaded. */
  partial?: boolean;
  can: {
    /** Move and add cards. */
    change: boolean;
    /** Edit and delete cards, and change the columns. */
    edit: boolean;
  };
}

/** The board can't be shown; `file` is what has to be repaired. */
export interface Broken {
  problem: string;
  file?: string;
}

/** What a workflow did on a card of the local board. Kept up to date while it works. */
export interface Work {
  workflow: string;
  /** Empty if the steps are not known. */
  steps: string[];
  /** The step that is worked on, from 0; -1 before the first one. */
  at: number;
  /** waiting: for the user. stopped: before the end. */
  state: 'working' | 'waiting' | 'stopped' | 'done';
  /** The team lead's plan, in Markdown. */
  plan?: string;
  /** What the team lead said at the end. */
  summary?: string;
  /** Changed files, from the open folder; `made` ones are new. */
  files?: { path: string; made: boolean }[];
}

export interface Comment {
  id: string;
  author: Person;
  text: string;
  created: string;
}

export interface Details {
  text: string;
  comments: Comment[];
  /** Older comments that weren't loaded. */
  olderComments: number;
  canComment: boolean;
  work?: Work;
  /** The title of the bigger card this one belongs to. */
  partOf?: string;
  created?: string;
  updated?: string;
}

export interface CardChange {
  title?: string;
  text?: string;
  /** The text that was edited: refused if it is no longer the card's. */
  oldText?: string;
  labels?: { name: string; color: Color }[];
  assignee?: string;
}

export interface Project extends BoardInfo {
  owner: string;
  number: number;
}

type On = { board: string };

export interface BoardApi {
  'board.list'(): { boards: BoardInfo[]; current: string };
  /** Also makes it the board that is opened next time. */
  'board.load'(p: On): Board | Broken;
  'board.columnsBy'(p: On & { field: string }): void;
  'board.details'(p: On & { card: string }): Details;
  /** Without `option` the field is cleared. `after` is the card above, null for the top; left out, the place stays. */
  'board.move'(p: On & { card: string; field: string; option?: string; after?: string | null; reorderOnly?: boolean }): void;
  'board.add'(p: On & { title: string; field?: string; option?: string }): Card;
  'board.comment'(p: On & { card: string; text: string }): Comment;

  // Only for the local board:
  'board.edit'(p: { card: string; change: CardChange }): void;
  'board.delete'(p: { card: string }): void;
  /** Without `id` a column is added. */
  'board.saveColumn'(p: { id?: string; name: string; color: Color; description: string }): void;
  'board.moveColumn'(p: { id: string; by: 1 | -1 }): void;
  /** `cardsTo` is the column that gets its cards; needed if it has any. */
  'board.removeColumn'(p: { id: string; cardsTo?: string }): void;

  // GitHub is only asked once the user wants to link a project:
  'board.projects'(): { projects: Project[]; suggested?: string };
  'board.link'(p: { project: BoardInfo }): void;
  'board.unlink'(p: On): void;
}
