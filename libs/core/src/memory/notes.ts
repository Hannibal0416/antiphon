import * as fs from 'node:fs';
import * as path from 'node:path';
import { withLock } from '../live/files';
import { writeWhole } from '../workflows/files';

export const MAX_NOTE = 400;
const MAX_NOTES = 5;

/** In a file, a note is a line of a Markdown list: “- 2026-12-24: the fact”. The user may have written some in another way. */
export const plainNote = (line: string): string =>
  line
    .replace(/^\s*[-*]\s+/, '')
    .replace(/\s+/g, ' ')
    .trim();
const fact = (line: string): string => plainNote(line).replace(/^\d{4}-\d{2}-\d{2}: /, '');

/** Each on one line, and not too much at once. */
export const cleanNotes = (notes: unknown): string[] =>
  (Array.isArray(notes) ? notes : [])
    .map((n) => String(n).replace(/\s+/g, ' ').trim().slice(0, MAX_NOTE))
    .filter(Boolean)
    .slice(0, MAX_NOTES);

export interface Changed {
  text: string;
  /** The lines that are new, and those that are gone, as they are in the file. */
  added: string[];
  removed: string[];
}

/** Takes out the notes that are written exactly like `remove`, with or without their date, and adds those of `add` that aren't there yet. */
export function changeNotes(text: string, { add = [], remove = [] }: { add?: string[]; remove?: string[] }, day = new Date()): Changed {
  const unwanted = new Set(remove.map(plainNote).filter(Boolean));
  const lines = text.split('\n');
  const isGone = (l: string) => !!plainNote(l) && (unwanted.has(plainNote(l)) || unwanted.has(fact(l)));
  const kept = lines.filter((l) => !isGone(l));
  const there = new Set(kept.flatMap((l) => [plainNote(l), fact(l)]));
  const date = day.toLocaleDateString('sv'); // 2026-12-24
  const added: string[] = [];
  for (const note of add.map(plainNote)) {
    if (!note || there.has(note) || there.has(fact(note))) continue;
    there.add(note).add(fact(note));
    // One that comes from another list keeps its date.
    added.push(fact(note) === note ? `- ${date}: ${note}` : `- ${note}`);
  }
  return { text: [kept.join('\n').trim(), ...added].filter(Boolean).join('\n'), added, removed: lines.filter(isGone) };
}

/** Empty if there is no such file. Throws if it is there and can't be read, so nobody takes it for empty and writes over it. */
export function readNotes(file: string): string {
  try {
    return fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n').trim();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw err;
  }
}

/** Changes the file without losing what another window writes at the same moment. Nothing is written if `work` throws or changes nothing. */
export function editNotes<T extends { text: string }>(file: string, work: (text: string) => T, mode?: number): T {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return withLock(file, () => {
    const before = readNotes(file);
    const made = work(before);
    if (made.text !== before) writeWhole(file, made.text ? `${made.text}\n` : '', mode);
    return made;
  });
}

/** The newest lines, if it has become long. */
export function newest(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const part = text.slice(-limit);
  return part.slice(part.indexOf('\n') + 1);
}
