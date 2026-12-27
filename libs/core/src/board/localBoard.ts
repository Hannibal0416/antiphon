import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { COLORS, LOCAL, type Board, type Broken, type Card, type CardChange, type Color, type Comment, type Details, type Option, type Work } from '@antiphon/shared/board/api';
import { reorder } from '@antiphon/shared/board/order';

/** From the open folder. It can be committed, and Claude can read and edit it. */
export const BOARD_FILE = '.agents/antiphon/board.json';
/** Where it was before, and stays if it is there. */
const OLD_BOARD_FILE = '.claude/claude-voice/board.json';
export const boardFile = (folder: string): string => (fs.existsSync(path.join(folder, OLD_BOARD_FILE)) ? OLD_BOARD_FILE : BOARD_FILE);

/** The file. People and Claude edit it too, so everything but the lists may be missing, and unknown keys are kept. */
interface BoardDoc {
  version: number;
  columns: FileColumn[];
  labels?: Record<string, string>;
  cards: FileCard[];
}
interface FileColumn {
  id: string;
  name?: string;
  color?: string;
  description?: string;
}
interface FileCard {
  id: string;
  title?: string;
  description?: string;
  column?: string;
  priority?: string;
  assignee?: string;
  labels?: string[];
  comments?: { id?: string; author?: string; text?: string; created?: string }[];
  created?: string;
  updated?: string;
  /** Kept up to date while a workflow works on the card. */
  work?: Work;
  /** ID of the bigger card this one belongs to. */
  partOf?: string;
}

/** Where a card belongs while it is worked on. The columns can be changed, so they are found by ID or name. */
export type Stage = 'todo' | 'progress' | 'review' | 'done';
const STAGES: Record<Stage, { id: string; name: RegExp }> = {
  todo: { id: 'ready', name: /to.?do|ready|next/i },
  progress: { id: 'in-progress', name: /progress|doing|working/i },
  review: { id: 'in-review', name: /review|check|approv/i },
  done: { id: 'done', name: /done|complete|finished/i },
};

const PRIORITIES: Option[] = [
  { id: 'urgent', name: 'Urgent', color: 'RED', description: '' },
  { id: 'high', name: 'High', color: 'ORANGE', description: '' },
  { id: 'medium', name: 'Medium', color: 'YELLOW', description: '' },
  { id: 'low', name: 'Low', color: 'GRAY', description: '' },
];

const newBoard = (): BoardDoc => ({
  version: 1,
  columns: [
    { id: 'backlog', name: 'Backlog', color: 'purple', description: 'Ideas and work for later' },
    { id: 'ready', name: 'Ready', color: 'gray', description: 'Can be started' },
    { id: 'in-progress', name: 'In progress', color: 'blue', description: 'Being worked on' },
    { id: 'in-review', name: 'In review', color: 'yellow', description: 'Finished, to be checked' },
    { id: 'done', name: 'Done', color: 'green', description: 'Checked and complete' },
  ],
  labels: {},
  cards: [],
});

class BrokenFile extends Error {}

/** The project's own board, kept in a file. Every change reads the file again, so edits made elsewhere stay. */
export class LocalBoard {
  readonly file: string;
  /** The same, from the project's folder. */
  readonly name: string;
  /** What the page was last given. */
  private seen: string | undefined;

  constructor(folder: string) {
    this.name = boardFile(folder);
    this.file = path.join(folder, this.name);
  }

  /** The file is no longer what the page shows. */
  changed(): boolean {
    try {
      return this.content() !== this.seen;
    } catch {
      return true;
    }
  }

  load(columnsBy?: string): Board | Broken {
    let doc: BoardDoc;
    try {
      this.seen = this.content();
      doc = this.read();
    } catch (err) {
      if (err instanceof BrokenFile) return { problem: err.message, file: this.name };
      throw err;
    }
    const columns = doc.columns.map((c) => ({
      id: c.id,
      name: text(c.name) || c.id,
      color: colorOf(c.color),
      description: text(c.description),
    }));
    const fields = [
      { id: 'status', name: 'Status', options: columns },
      { id: 'priority', name: 'Priority', options: PRIORITIES },
    ];
    return {
      id: LOCAL,
      title: "This project's board",
      file: this.name,
      fields,
      columnsBy: fields.some((f) => f.id === columnsBy) ? columnsBy : 'status',
      cards: doc.cards.map((c) => toCard(c, doc, columns)),
      can: { change: true, edit: true },
    };
  }

  details(id: string): Details {
    const doc = this.read();
    const card = find(doc, id);
    const comments = Array.isArray(card.comments) ? card.comments : [];
    return {
      text: text(card.description),
      comments: comments.map((c, i) => ({
        id: text(c.id) || String(i),
        author: { name: text(c.author) || 'Unknown' },
        text: text(c.text),
        created: text(c.created),
      })),
      olderComments: 0,
      canComment: true,
      work: workOf(card),
      partOf: text(doc.cards.find((c) => c.id === card.partOf)?.title) || undefined,
      created: text(card.created) || undefined,
      updated: text(card.updated) || undefined,
    };
  }

  add(title: string, field?: string, option?: string): Card {
    return this.change((doc) => {
      const now = new Date().toISOString();
      const card: FileCard = { id: newId('card'), title, description: '', column: doc.columns[0]?.id, labels: [], comments: [], created: now, updated: now };
      if (field) setOption(doc, card, field, option);
      doc.cards.push(card);
      return toCard(card, doc, []);
    });
  }

  move(id: string, o: { field: string; option?: string; after?: string | null; reorderOnly?: boolean }): void {
    this.change((doc) => {
      const card = find(doc, id);
      if (!o.reorderOnly) setOption(doc, card, o.field, o.option);
      card.updated = new Date().toISOString();
      if (o.after === undefined) return;
      const key = keyOf(o.field);
      const above = o.after === null ? null : doc.cards.find((c) => c.id === o.after);
      doc.cards = reorder(doc.cards, card, above, (c) => c[key] === card[key]);
    });
  }

  has(id: string): boolean {
    return this.read().cards.some((c) => c.id === id);
  }

  /** A card that is worked on. Without a column for the stage, a new card goes into the first one. */
  addWork(card: { title: string; description?: string; work?: Work; partOf?: string }, stage: Stage): string {
    return this.change((doc) => {
      const now = new Date().toISOString();
      const id = newId('card');
      doc.cards.push({ id, description: '', column: stageColumn(doc, stage) ?? doc.columns[0]?.id, labels: [], comments: [], ...card, created: now, updated: now });
      return id;
    });
  }

  /** Without a stage, or a column for it, the card stays where it is. */
  updateWork(id: string, change: { title?: string; work?: Work }, stage?: Stage): void {
    this.change((doc) => {
      const card = find(doc, id);
      Object.assign(card, change, { updated: new Date().toISOString() });
      if (stage) card.column = stageColumn(doc, stage) ?? card.column;
    });
  }

  edit(id: string, change: CardChange): void {
    this.change((doc) => {
      const card = find(doc, id);
      if (change.oldText !== undefined && change.oldText !== text(card.description)) {
        throw new Error('the description was changed in the meantime. Save again to replace it with yours');
      }
      if (change.title !== undefined) card.title = change.title;
      if (change.text !== undefined) card.description = change.text;
      if (change.assignee !== undefined) card.assignee = change.assignee || undefined;
      if (change.labels) {
        card.labels = change.labels.map((l) => l.name);
        const known = isObject(doc.labels) ? doc.labels : {};
        doc.labels = { ...known, ...Object.fromEntries(change.labels.map((l) => [l.name, l.color.toLowerCase()])) };
      }
      card.updated = new Date().toISOString();
    });
  }

  delete(id: string): void {
    this.change((doc) => {
      const card = find(doc, id);
      doc.cards = doc.cards.filter((c) => c !== card);
    });
  }

  comment(id: string, author: string, body: string): Comment {
    return this.change((doc) => {
      const card = find(doc, id);
      const now = new Date().toISOString();
      const comment = { id: newId('note'), author, text: body, created: now };
      card.comments = [...(Array.isArray(card.comments) ? card.comments : []), comment];
      card.updated = now;
      return { ...comment, author: { name: author } };
    });
  }

  saveColumn(id: string | undefined, name: string, color: Color, description: string): void {
    this.change((doc) => {
      if (doc.columns.some((c) => c.id !== id && (c.name ?? c.id).toLowerCase() === name.toLowerCase())) {
        throw new Error(`there already is a column named "${name}"`);
      }
      const values = { name, color: color.toLowerCase(), description };
      if (id) Object.assign(findColumn(doc, id), values);
      else doc.columns.push({ id: columnId(doc, name), ...values });
    });
  }

  moveColumn(id: string, by: 1 | -1): void {
    this.change((doc) => {
      const from = doc.columns.indexOf(findColumn(doc, id));
      const to = from + by;
      if (to < 0 || to >= doc.columns.length) return;
      doc.columns.splice(to, 0, ...doc.columns.splice(from, 1));
    });
  }

  removeColumn(id: string, cardsTo: string | undefined): void {
    this.change((doc) => {
      const column = findColumn(doc, id);
      if (doc.columns.length === 1) throw new Error('a board needs at least one column');
      const cards = doc.cards.filter((c) => c.column === id);
      if (cards.length) {
        if (!cardsTo || cardsTo === id) throw new Error('the column has cards. Choose where they go first');
        findColumn(doc, cardsTo);
        for (const c of cards) c.column = cardsTo;
      }
      doc.columns = doc.columns.filter((c) => c !== column);
    });
  }

  private content(): string | undefined {
    try {
      return fs.readFileSync(this.file, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw err;
    }
  }

  private read(): BoardDoc {
    const content = this.content();
    return content === undefined ? newBoard() : parse(content);
  }

  /** All in one go, without waiting in between, so two changes can't overwrite each other. */
  private change<T>(edit: (doc: BoardDoc) => T): T {
    const doc = this.read();
    const result = edit(doc);
    const content = `${JSON.stringify(doc, null, 2)}\n`;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    // Renaming replaces the file at once, so nobody ever reads half of it.
    const temporary = `${this.file}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(temporary, content);
      fs.renameSync(temporary, this.file);
    } catch (err) {
      fs.rmSync(temporary, { force: true });
      throw err;
    }
    return result;
  }
}

function parse(content: string): BoardDoc {
  let doc: BoardDoc;
  try {
    doc = JSON.parse(content);
  } catch (err) {
    throw new BrokenFile(`The board's file is not valid JSON: ${(err as Error).message}`);
  }
  const lists = isObject(doc) && [doc.columns, doc.cards].every((l) => Array.isArray(l) && l.every(isObject));
  if (!lists) throw new BrokenFile('The board\'s file needs a list of "columns" and a list of "cards".');
  if (doc.version > 1) throw new BrokenFile('The board was made by a newer version of Antiphon.');
  if (!doc.columns.every((c) => typeof c.id === 'string' && c.id)) throw new BrokenFile('A column in the board\'s file has no "id".');
  // A card added by hand may lack an id. One made from its title stays the same until the next change saves it.
  const used = new Set<string>();
  for (const card of doc.cards) {
    const id = text(card.id) || `card-${crypto.createHash('sha1').update(text(card.title)).digest('hex').slice(0, 6)}`;
    card.id = id;
    for (let n = 2; used.has(card.id); n++) card.id = `${id}-${n}`;
    used.add(card.id);
  }
  return doc;
}

function toCard(c: FileCard, doc: BoardDoc, columns: Option[]): Card {
  const known = isObject(doc.labels) ? doc.labels : {};
  const priority = PRIORITIES.find((p) => p.id === text(c.priority).toLowerCase());
  const values = [];
  const column = text(c.column);
  if (column) values.push({ field: 'status', name: 'Status', text: columns.find((o) => o.id === column)?.name ?? column, option: column });
  if (priority) values.push({ field: 'priority', name: 'Priority', text: priority.name, option: priority.id });
  return {
    id: c.id,
    kind: 'card',
    title: text(c.title) || 'Untitled',
    labels: (Array.isArray(c.labels) ? c.labels : []).filter((name) => typeof name === 'string').map((name) => ({ name, color: COLORS[colorOf(Object.hasOwn(known, name) ? known[name] : '')] })),
    assignees: text(c.assignee) ? [{ name: text(c.assignee) }] : [],
    values,
    work: progressOf(workOf(c)),
    pulls: [],
  };
}

/** Undefined if there is none, or if it was changed into something else by hand. */
function workOf(c: FileCard): Work | undefined {
  const w = c.work as unknown;
  if (!isObject(w) || !Array.isArray(w.steps)) return undefined;
  const { state, files }: Record<string, unknown> = w;
  const steps = (w.steps as unknown[]).map(text);
  return {
    workflow: text(w.workflow),
    steps,
    at: Number.isInteger(w.at) ? Math.min(Math.max(w.at, -1), steps.length - 1) : -1,
    state: state === 'working' || state === 'waiting' || state === 'done' ? state : 'stopped',
    plan: text(w.plan) || undefined,
    summary: text(w.summary) || undefined,
    files: (Array.isArray(files) ? files : []).filter((f) => isObject(f) && text(f.path)).map((f) => ({ path: text(f.path), made: f.made === true })),
  };
}

const progressOf = (w: Work | undefined): Card['work'] => w && { state: w.state, total: w.steps.length, done: w.state === 'done' ? w.steps.length : Math.max(0, w.at) };

function stageColumn(doc: BoardDoc, stage: Stage): string | undefined {
  const { id, name } = STAGES[stage];
  return (doc.columns.find((c) => c.id === id) ?? doc.columns.find((c) => name.test(text(c.name) || c.id)))?.id;
}

const keyOf = (field: string): 'column' | 'priority' => {
  if (field === 'status') return 'column';
  if (field === 'priority') return 'priority';
  throw new Error(`the board has no field ${field}`);
};

function setOption(doc: BoardDoc, card: FileCard, field: string, option: string | undefined): void {
  const key = keyOf(field);
  if (option && key === 'column') findColumn(doc, option);
  card[key] = option;
}

function find(doc: BoardDoc, id: string): FileCard {
  const card = doc.cards.find((c) => c.id === id);
  if (!card) throw new Error('this card is no longer on the board');
  return card;
}

function findColumn(doc: BoardDoc, id: string): FileColumn {
  const column = doc.columns.find((c) => c.id === id);
  if (!column) throw new Error('this column is no longer on the board');
  return column;
}

/** Readable, because Claude writes it into cards: "QA review" becomes qa-review. */
function columnId(doc: BoardDoc, name: string): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .replace(/^-|-$/g, '') || 'column';
  let id = base;
  for (let n = 2; doc.columns.some((c) => c.id === id); n++) id = `${base}-${n}`;
  return id;
}

/** Random, so that two people who add cards on their own branches don't get the same one. */
const newId = (kind: string) => `${kind}-${crypto.randomBytes(4).toString('hex')}`;
const isObject = (v: unknown): v is Record<string, never> => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown): string => (typeof v === 'string' ? v : '');

function colorOf(v: unknown): Color {
  const name = text(v).toUpperCase();
  return Object.hasOwn(COLORS, name) ? (name as Color) : 'GRAY';
}
