import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Note } from '@antiphon/shared/screen/picked';
import { readJson, writeJson } from '@antiphon/core/live/files';
import { isObject } from './files';

const isNote = (x: unknown): x is Note =>
  isObject(x) && typeof x.text === 'string' && isObject(x.picked) && typeof x.picked.picture === 'string' && isObject(x.picked.element) && isObject(x.picked.box) && isObject(x.picked.view);

/**
 * What the user said about the pages of each project and didn't send yet. There are pictures of these pages in it, so
 * each project has a file of its own, which only the user may read and which goes with the last note.
 */
export class NoteFiles {
  constructor(private readonly folder: string) {}

  read(project: string): Note[] {
    const kept = readJson<unknown>(this.of(project));
    return Array.isArray(kept) ? kept.filter(isNote) : [];
  }

  write(project: string, notes: Note[]): void {
    if (notes.length) writeJson(this.of(project), notes);
    else fs.rmSync(this.of(project), { force: true });
  }

  private of(project: string): string {
    return path.join(this.folder, `${createHash('sha256').update(project).digest('hex').slice(0, 32)}.json`);
  }
}
